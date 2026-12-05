// Package pool runs the Nacre mining pool: it turns pearld templates into Stratum jobs whose
// coinbase pays miners by their share of recent work (PPLNS) plus Nacre's fee, checks each
// share with pearld's verifier, and submits blocks.
package pool

import (
	"context"
	"crypto/rand"
	"encoding/binary"
	"errors"
	"fmt"
	"log/slog"
	"math/big"
	"strings"
	"sync"
	"time"

	"github.com/pearl-research-labs/pearl/node/blockchain"
	"github.com/pearl-research-labs/pearl/node/btcjson"
	"github.com/pearl-research-labs/pearl/node/chaincfg"
	"github.com/pearl-research-labs/pearl/node/wire"

	"nacre/pool/internal/chain"
	"nacre/pool/internal/config"
	"nacre/pool/internal/payout"
	"nacre/pool/internal/share"
	"nacre/pool/internal/store"
)

// Node is the part of pearld the pool uses (internal/rpc.Client).
type Node interface {
	BestBlockHash(ctx context.Context) (string, error)
	BlockTemplate(ctx context.Context) (*btcjson.GetBlockTemplateResult, error)
	SubmitBlock(ctx context.Context, blockHex string) (string, error)
	BlockHashAt(ctx context.Context, height int64) (string, error)
	BlockCount(ctx context.Context) (int64, error)
}

// Settings are the pool rules (from config.Config).
type Settings struct {
	Params          *chaincfg.Params
	FeeScript       []byte
	FeeBps          int64
	ShareInterval   time.Duration
	StartDifficulty uint64
	WindowFactor    int64
	MinPayoutGrains int64
	MaxOutputs      int
	JobRefresh      time.Duration
	ShareRetention  time.Duration
	MaxConnections  int
	MaxPerIP        int
	VerifyWorkers   int
	CoinbaseTag     string
}

// SettingsFrom copies the pool rules out of the boot config.
func SettingsFrom(c *config.Config) Settings {
	return Settings{
		Params: c.Network, FeeScript: c.FeeScript, FeeBps: c.FeeBps,
		ShareInterval: c.ShareInterval, StartDifficulty: c.StartDifficulty,
		WindowFactor: c.WindowFactor, MinPayoutGrains: c.MinPayoutGrains, MaxOutputs: c.MaxOutputs,
		JobRefresh: c.JobRefresh, ShareRetention: c.ShareRetention,
		MaxConnections: c.MaxConnections, MaxPerIP: c.MaxPerIP,
		VerifyWorkers: c.VerifyWorkers, CoinbaseTag: c.CoinbaseTag,
	}
}

// job is one piece of work on the current tip.
type job struct {
	id  string
	tpl *chain.Template
	// Coinbase shared by every connection; nil while the PPLNS window is empty, in which
	// case each connection's coinbase pays its own miner (bootstrap).
	shared *chain.Coinbase
	split  payout.Split
}

// Pool is the running pool.
type Pool struct {
	set      Settings
	node     Node
	store    store.Store
	verifier share.Verifier
	log      *slog.Logger
	now      func() time.Time

	verifySem chan struct{}

	mu       sync.Mutex
	tpl      *chain.Template
	tplAt    time.Time
	polledAt time.Time
	paused   string // why no work is served, if any
	seq      uint64
	current  *job
	sessions map[*session]struct{}
	perIP    map[string]int
	en1      uint32
	scripts  map[string][]byte
}

// New builds a pool. now may be nil (time.Now).
func New(set Settings, node Node, st store.Store, v share.Verifier, log *slog.Logger, now func() time.Time) *Pool {
	if now == nil {
		now = time.Now
	}
	workers := set.VerifyWorkers
	if workers <= 0 {
		workers = 4
	}
	var seed [4]byte
	_, _ = rand.Read(seed[:])
	return &Pool{
		set: set, node: node, store: st, verifier: v, log: log, now: now,
		verifySem: make(chan struct{}, workers),
		sessions:  map[*session]struct{}{},
		perIP:     map[string]int{},
		en1:       binary.BigEndian.Uint32(seed[:]),
		scripts:   map[string][]byte{},
	}
}

// Run polls the node for new tips and runs the housekeeping loops until ctx ends.
func (p *Pool) Run(ctx context.Context) {
	poll := time.NewTicker(time.Second)
	minute := time.NewTicker(time.Minute)
	defer poll.Stop()
	defer minute.Stop()
	var lastErr string
	lastPrune := time.Time{}
	for {
		if err := p.Refresh(ctx); err != nil {
			if err.Error() != lastErr {
				p.log.Error("template refresh failed", "err", err)
			}
			lastErr = err.Error()
		} else {
			lastErr = ""
		}
		select {
		case <-ctx.Done():
			return
		case <-poll.C:
		case <-minute.C:
			p.idleRetarget()
			if err := p.TrackBlocks(ctx); err != nil {
				p.log.Warn("block tracking failed", "err", err)
			}
			if p.now().Sub(lastPrune) > 24*time.Hour {
				if n, err := p.store.Prune(ctx, p.now().Add(-p.set.ShareRetention)); err != nil {
					p.log.Warn("share prune failed", "err", err)
				} else {
					p.log.Info("pruned old shares", "rows", n)
					lastPrune = p.now()
				}
			}
		}
	}
}

// Healthy reports whether the pool has fresh work from the node.
func (p *Pool) Healthy() (bool, string) {
	p.mu.Lock()
	defer p.mu.Unlock()
	switch {
	case p.paused != "":
		return false, p.paused
	case p.tpl == nil:
		return false, "no block template yet"
	case p.now().Sub(p.polledAt) > 2*time.Minute:
		return false, "node not reachable"
	}
	return true, ""
}

// Stats is a snapshot for /health.
func (p *Pool) Stats() map[string]any {
	p.mu.Lock()
	defer p.mu.Unlock()
	out := map[string]any{"sessions": len(p.sessions)}
	if p.tpl != nil {
		out["height"] = p.tpl.Height
	}
	return out
}

func supportedCert(v wire.CertificateVersion) bool {
	// pearld's share-target verifier covers V2 and V3 (node/zkpow/verify.go); Pearl's
	// gateway cannot make V4 ZK proofs yet, and V1 predates mainnet's MoE fork.
	return v == wire.CertificateVersionV2 || v == wire.CertificateVersionV3
}

// Refresh fetches a new template when the tip moved or the job is older than JobRefresh,
// and sends the new job to every miner.
func (p *Pool) Refresh(ctx context.Context) error {
	tip, err := p.node.BestBlockHash(ctx)
	if err != nil {
		return err
	}
	now := p.now()
	p.mu.Lock()
	p.polledAt = now
	cur := p.tpl
	fresh := cur != nil && cur.PrevHashHex == tip && now.Sub(p.tplAt) < p.set.JobRefresh
	p.mu.Unlock()
	if fresh {
		return nil
	}

	r, err := p.node.BlockTemplate(ctx)
	if err != nil {
		return err
	}
	t, err := chain.FromGBT(r)
	if err != nil {
		return err
	}
	if !supportedCert(t.CertVersion) {
		p.mu.Lock()
		p.paused = fmt.Sprintf("template needs certificate version %d, which the pool cannot verify", t.CertVersion)
		p.tpl, p.current = nil, nil
		p.mu.Unlock()
		return errors.New(p.paused)
	}
	j, err := p.buildJob(ctx, t)
	if err != nil {
		return err
	}
	clean := cur == nil || cur.PrevHash != t.PrevHash

	p.mu.Lock()
	p.seq++
	j.id = fmt.Sprintf("%x", p.seq)
	p.tpl, p.tplAt, p.current, p.paused = t, now, j, ""
	sessions := make([]*session, 0, len(p.sessions))
	for s := range p.sessions {
		sessions = append(sessions, s)
	}
	p.mu.Unlock()

	p.log.Info("new job", "job", j.id, "height", t.Height, "clean", clean,
		"miners_paid", len(j.split.Miners), "txs", len(t.Txs))
	for _, s := range sessions {
		s.sendJob(j, clean)
	}
	return nil
}

// script returns the payout script for an address (cached; nil if invalid).
func (p *Pool) script(addr string) []byte {
	p.mu.Lock()
	s, ok := p.scripts[addr]
	p.mu.Unlock()
	if ok {
		return s
	}
	s, err := config.PayoutScript(addr, p.set.Params)
	if err != nil {
		s = nil
	}
	p.mu.Lock()
	if len(p.scripts) > 100_000 {
		p.scripts = map[string][]byte{}
	}
	p.scripts[addr] = s
	p.mu.Unlock()
	return s
}

func (p *Pool) buildJob(ctx context.Context, t *chain.Template) (*job, error) {
	need := new(big.Int).Mul(big.NewInt(p.set.WindowFactor), blockchain.CalcWork(t.Bits))
	window, err := p.store.Window(ctx, need)
	if err != nil {
		return nil, fmt.Errorf("PPLNS window: %w", err)
	}
	weights := make([]payout.Weight, 0, len(window))
	for _, w := range window {
		if s := p.script(w.Address); s != nil {
			weights = append(weights, payout.Weight{Address: w.Address, Script: s, Work: w.Work})
		}
	}
	split := payout.Compute(t.CoinbaseValue, p.set.FeeBps, weights, p.set.MinPayoutGrains, p.set.MaxOutputs)
	j := &job{tpl: t, split: split}
	if len(split.Miners) > 0 {
		cb, err := chain.BuildCoinbase(t, p.outputs(split), p.set.CoinbaseTag)
		if err != nil {
			return nil, err
		}
		j.shared = &cb
	}
	return j, nil
}

// bootstrap is the coinbase for one miner while the window is empty: the miner's part of
// the reward goes to them.
func (p *Pool) bootstrap(t *chain.Template, address string, script []byte) (chain.Coinbase, payout.Split, error) {
	split := payout.Compute(t.CoinbaseValue, p.set.FeeBps,
		[]payout.Weight{{Address: address, Script: script, Work: big.NewInt(1)}},
		p.set.MinPayoutGrains, p.set.MaxOutputs)
	cb, err := chain.BuildCoinbase(t, p.outputs(split), p.set.CoinbaseTag)
	return cb, split, err
}

func (p *Pool) outputs(split payout.Split) []*wire.TxOut {
	outs := make([]*wire.TxOut, 0, len(split.Miners)+1)
	for _, m := range split.Miners {
		outs = append(outs, wire.NewTxOut(m.Grains, m.Script))
	}
	if split.Fee > 0 {
		outs = append(outs, wire.NewTxOut(split.Fee, p.set.FeeScript))
	}
	return outs
}

// template returns the current template, or nil.
func (p *Pool) template() *chain.Template {
	p.mu.Lock()
	defer p.mu.Unlock()
	return p.tpl
}

// currentJob returns the newest job, or nil.
func (p *Pool) currentJob() *job {
	p.mu.Lock()
	defer p.mu.Unlock()
	return p.current
}

// submitBlock sends a found block to pearld and records it with its payouts.
func (p *Pool) submitBlock(ctx context.Context, sj *sessionJob, header wire.BlockHeader,
	cert wire.BlockCertificate, coinbase *wire.MsgTx, finder, worker string) {
	t := sj.job.tpl
	hash := header.BlockHash().String()
	blockHex, err := t.Block(header, cert, coinbase)
	status, reason := "rejected", ""
	if err != nil {
		reason = "serialize: " + err.Error()
	} else {
		ctx, cancel := context.WithTimeout(ctx, 30*time.Second)
		reason, err = p.node.SubmitBlock(ctx, blockHex)
		cancel()
		switch {
		case err != nil:
			status, reason = "submitted", err.Error()
		case reason == "" || strings.Contains(strings.ToLower(reason), "duplicate"):
			status, reason = "accepted", ""
		}
	}
	p.log.Info("block found", "height", t.Height, "hash", hash, "status", status, "reason", reason,
		"finder", finder, "worker", worker)
	rec := store.Block{
		Height: t.Height, Hash: hash, Reward: t.CoinbaseValue, Fee: sj.split.Fee,
		Finder: finder, Worker: worker, Status: status, Reason: reason, Payouts: sj.split.Miners,
	}
	if err := p.store.AddBlock(ctx, rec); err != nil {
		p.log.Error("recording block failed", "hash", hash, "err", err)
	}
	if status == "accepted" {
		if err := p.Refresh(ctx); err != nil {
			p.log.Warn("refresh after block failed", "err", err)
		}
	}
}

// TrackBlocks marks accepted blocks mature after coinbase maturity (chaincfg
// CoinbaseMaturity, 100 on mainnet) or orphaned when they left the main chain.
func (p *Pool) TrackBlocks(ctx context.Context) error {
	open, err := p.store.OpenBlocks(ctx)
	if err != nil || len(open) == 0 {
		return err
	}
	count, err := p.node.BlockCount(ctx)
	if err != nil {
		return err
	}
	for _, b := range open {
		if int64(b.Height) > count {
			// The node is behind (restart or reorg in progress): look again later.
			continue
		}
		h, err := p.node.BlockHashAt(ctx, int64(b.Height))
		if err != nil {
			return err
		}
		switch {
		case h != b.Hash:
			err = p.store.SetBlockStatus(ctx, b.Hash, "orphaned")
			p.log.Warn("pool block orphaned", "height", b.Height, "hash", b.Hash)
		case count-int64(b.Height) >= int64(p.set.Params.CoinbaseMaturity):
			err = p.store.SetBlockStatus(ctx, b.Hash, "mature")
		}
		if err != nil {
			return err
		}
	}
	return nil
}

func (p *Pool) idleRetarget() {
	p.mu.Lock()
	sessions := make([]*session, 0, len(p.sessions))
	for s := range p.sessions {
		sessions = append(sessions, s)
	}
	p.mu.Unlock()
	for _, s := range sessions {
		s.idleCheck()
	}
}

// nextExtranonce1 hands out a fresh 4-byte extranonce1.
func (p *Pool) nextExtranonce1() []byte {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.en1++
	out := make([]byte, chain.Extranonce1Size)
	binary.BigEndian.PutUint32(out, p.en1)
	return out
}
