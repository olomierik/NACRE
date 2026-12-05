package pool

import (
	"bufio"
	"context"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"math/big"
	"net"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/pearl-research-labs/pearl/node/blockchain"
	"github.com/pearl-research-labs/pearl/node/wire"

	"nacre/pool/internal/chain"
	"nacre/pool/internal/config"
	"nacre/pool/internal/payout"
	"nacre/pool/internal/store"
)

const (
	// A submit carries a ZK certificate (≤ 65,000 bytes, node/wire/certificate.go) as hex.
	maxLine      = 1 << 20
	idleTimeout  = time.Hour
	writeTimeout = 10 * time.Second
	maxJobs      = 8
	maxInvalid   = 10
	// Accept shares at the previous difficulty this long after a change.
	difficultyGrace = time.Minute
)

// Stratum error codes (Stratum v1 convention: [code, message, null]).
const (
	errOther        = 20
	errStale        = 21
	errDuplicate    = 22
	errLowDiff      = 23
	errUnauthorized = 24
	errNotSubscribe = 25
)

var workerName = regexp.MustCompile(`^[A-Za-z0-9._-]{1,64}$`)

// sessionJob is a job as one connection received it (its coinbase may be its own).
type sessionJob struct {
	job   *job
	cb    chain.Coinbase
	split payout.Split
}

type session struct {
	p    *Pool
	conn net.Conn
	ip   string
	en1  []byte

	wmu sync.Mutex

	mu         sync.Mutex
	subscribed bool
	user       string
	address    string
	worker     string
	script     []byte
	jobs       map[string]*sessionJob
	jobOrder   []string
	target     *big.Int
	bits       uint32
	prevBits   uint32
	prevUntil  time.Time
	since      time.Time // start of the current vardiff period
	count      int       // shares in the current period
	lastShare  time.Time
	invalid    int
}

// Serve accepts miners on ln until it is closed.
func (p *Pool) Serve(ctx context.Context, ln net.Listener) error {
	for {
		conn, err := ln.Accept()
		if err != nil {
			if ctx.Err() != nil || errors.Is(err, net.ErrClosed) {
				return nil
			}
			var ne net.Error
			if errors.As(err, &ne) && ne.Timeout() {
				time.Sleep(100 * time.Millisecond)
				continue
			}
			return err
		}
		ip, _, _ := net.SplitHostPort(conn.RemoteAddr().String())
		s := &session{p: p, conn: conn, ip: ip, jobs: map[string]*sessionJob{}}
		if !p.admit(s) {
			_ = conn.Close()
			continue
		}
		if tc, ok := conn.(*net.TCPConn); ok {
			_ = tc.SetKeepAlive(true)
			_ = tc.SetKeepAlivePeriod(time.Minute)
		}
		go s.run(ctx)
	}
}

func (p *Pool) admit(s *session) bool {
	p.mu.Lock()
	defer p.mu.Unlock()
	if len(p.sessions) >= p.set.MaxConnections || p.perIP[s.ip] >= p.set.MaxPerIP {
		return false
	}
	p.sessions[s] = struct{}{}
	p.perIP[s.ip]++
	return true
}

func (p *Pool) drop(s *session) {
	p.mu.Lock()
	defer p.mu.Unlock()
	if _, ok := p.sessions[s]; !ok {
		return
	}
	delete(p.sessions, s)
	if p.perIP[s.ip]--; p.perIP[s.ip] <= 0 {
		delete(p.perIP, s.ip)
	}
}

type message struct {
	ID     json.RawMessage `json:"id"`
	Method string          `json:"method"`
	Params json.RawMessage `json:"params"`
}

func (s *session) run(ctx context.Context) {
	defer func() {
		s.p.drop(s)
		_ = s.conn.Close()
	}()
	r := bufio.NewReaderSize(s.conn, maxLine)
	for {
		_ = s.conn.SetReadDeadline(time.Now().Add(idleTimeout))
		line, err := r.ReadSlice('\n')
		if err != nil {
			return // EOF, timeout, or a line over maxLine
		}
		var m message
		if json.Unmarshal(line, &m) != nil || m.Method == "" {
			return
		}
		var params []json.RawMessage
		if len(m.Params) > 0 && json.Unmarshal(m.Params, &params) != nil {
			s.reply(m.ID, nil, errOther, "params must be a list")
			continue
		}
		if !s.handle(ctx, m.ID, m.Method, params) {
			return
		}
	}
}

// handle answers one request; false closes the connection.
func (s *session) handle(ctx context.Context, id json.RawMessage, method string, params []json.RawMessage) bool {
	switch method {
	case "mining.subscribe":
		s.mu.Lock()
		if s.en1 == nil {
			s.en1 = s.p.nextExtranonce1()
		}
		s.subscribed = true
		en1 := hex.EncodeToString(s.en1)
		s.mu.Unlock()
		return s.reply(id, []any{[][]string{{"mining.notify", en1}}, en1, chain.Extranonce2Size}, 0, "")
	case "mining.extranonce.subscribe":
		return s.reply(id, true, 0, "")
	case "mining.authorize":
		return s.authorize(id, params)
	case "mining.submit":
		return s.submit(ctx, id, params)
	default:
		return s.reply(id, nil, errOther, "unknown method")
	}
}

func str(raw json.RawMessage) (string, bool) {
	var v string
	return v, json.Unmarshal(raw, &v) == nil
}

func (s *session) authorize(id json.RawMessage, params []json.RawMessage) bool {
	s.mu.Lock()
	subscribed := s.subscribed
	s.mu.Unlock()
	if !subscribed {
		return s.reply(id, nil, errNotSubscribe, "subscribe first")
	}
	if len(params) < 1 {
		return s.reply(id, nil, errUnauthorized, "missing user")
	}
	user, ok := str(params[0])
	if !ok {
		return s.reply(id, nil, errUnauthorized, "user must be a string")
	}
	address, worker, _ := strings.Cut(user, ".")
	if worker == "" {
		worker = "default"
	}
	if !workerName.MatchString(worker) {
		return s.reply(id, nil, errUnauthorized, "worker name: 1-64 letters, digits, dots, _ or -")
	}
	script, err := config.PayoutScript(address, s.p.set.Params)
	if err != nil {
		return s.reply(id, nil, errUnauthorized, "user must be <Pearl address>.<worker>: "+err.Error())
	}
	var difficulty uint64
	if len(params) > 1 {
		if pass, ok := str(params[1]); ok {
			difficulty = passwordDifficulty(pass)
		}
	}

	s.mu.Lock()
	if s.user != "" && s.user != user {
		s.mu.Unlock()
		return s.reply(id, nil, errUnauthorized, "one user per connection")
	}
	first := s.user == ""
	s.user, s.address, s.worker, s.script = user, address, worker, script
	if first {
		if difficulty == 0 {
			difficulty = s.p.set.StartDifficulty
		}
		s.setTargetLocked(new(big.Int).Quo(s.p.set.Params.PowLimit, new(big.Int).SetUint64(difficulty)))
		s.since = s.p.now()
	}
	bits := s.bits
	s.mu.Unlock()

	if !s.reply(id, true, 0, "") {
		return false
	}
	if first {
		s.notify("mining.set_difficulty", []any{bits})
		if j := s.p.currentJob(); j != nil {
			s.sendJob(j, true)
		}
	}
	return true
}

// passwordDifficulty reads the start difficulty from a password like "x;d=128" (the
// convention Pearl's gateway sends POOL_DIFFICULTY in, pool_stratum_client.py). Difficulty
// 1 is the network's proof-of-work limit (chaincfg PowLimit).
func passwordDifficulty(pass string) uint64 {
	for _, part := range strings.FieldsFunc(pass, func(r rune) bool { return r == ';' || r == ',' }) {
		if v, ok := strings.CutPrefix(strings.TrimSpace(part), "d="); ok {
			if d, err := strconv.ParseUint(v, 10, 64); err == nil && d > 0 {
				return d
			}
		}
	}
	return 0
}

// setTargetLocked clamps target between the network target and the PoW limit and stores
// it with its compact form. Caller holds s.mu.
func (s *session) setTargetLocked(target *big.Int) {
	limit := s.p.set.Params.PowLimit
	if target.Cmp(limit) > 0 {
		target = new(big.Int).Set(limit)
	}
	if t := s.p.template(); t != nil {
		if network := blockchain.CompactToBig(t.Bits); target.Cmp(network) < 0 {
			target = network
		}
	}
	if target.Sign() <= 0 {
		target = big.NewInt(1)
	}
	bits := blockchain.BigToCompact(target)
	if s.bits != 0 && bits != s.bits {
		s.prevBits, s.prevUntil = s.bits, s.p.now().Add(difficultyGrace)
	}
	s.bits = bits
	s.target = blockchain.CompactToBig(bits)
}

// sendJob sends a job, building this connection's own coinbase if the job has none.
func (s *session) sendJob(j *job, clean bool) {
	s.mu.Lock()
	if s.user == "" {
		s.mu.Unlock()
		return
	}
	sj := &sessionJob{job: j, split: j.split}
	if j.shared != nil {
		sj.cb = *j.shared
	} else {
		cb, split, err := s.p.bootstrap(j.tpl, s.address, s.script)
		if err != nil {
			s.mu.Unlock()
			s.p.log.Error("building coinbase failed", "err", err)
			return
		}
		sj.cb, sj.split = cb, split
	}
	if clean {
		s.jobs, s.jobOrder = map[string]*sessionJob{}, nil
	}
	s.jobs[j.id] = sj
	s.jobOrder = append(s.jobOrder, j.id)
	if len(s.jobOrder) > maxJobs {
		delete(s.jobs, s.jobOrder[0])
		s.jobOrder = s.jobOrder[1:]
	}
	s.mu.Unlock()
	s.notify("mining.notify", notifyParams(j, sj.cb, clean))
}

// notifyParams: [job_id, prev_hash, coinb1, coinb2, merkle_branch, version, bits, ntime,
// clean_jobs, cert_version] (pearl-gateway comm/dataclasses.py StratumNotify).
func notifyParams(j *job, cb chain.Coinbase, clean bool) []any {
	t := j.tpl
	branch := make([]string, len(t.Branch))
	for i, h := range t.Branch {
		branch[i] = h.String()
	}
	return []any{
		j.id, t.PrevHashHex, hex.EncodeToString(cb.Coinb1), hex.EncodeToString(cb.Coinb2), branch,
		fmt.Sprintf("%08x", uint32(t.Version)), fmt.Sprintf("%08x", t.Bits),
		fmt.Sprintf("%08x", uint32(t.CurTime)), clean, uint32(t.CertVersion),
	}
}

func (s *session) submit(ctx context.Context, id json.RawMessage, params []json.RawMessage) bool {
	s.mu.Lock()
	user := s.user
	s.mu.Unlock()
	if user == "" {
		return s.reply(id, nil, errUnauthorized, "authorize first")
	}
	if len(params) != 5 {
		return s.reply(id, nil, errOther, "submit takes [user, job_id, extranonce2, ntime, zkcert]")
	}
	var fields [5]string
	for i := range fields {
		v, ok := str(params[i])
		if !ok {
			return s.reply(id, nil, errOther, "submit params must be strings")
		}
		fields[i] = v
	}
	if fields[0] != user {
		return s.reply(id, nil, errUnauthorized, "user does not match this connection")
	}
	code, msg := s.checkShare(ctx, fields[1], fields[2], fields[3], fields[4])
	if code != 0 {
		s.mu.Lock()
		s.invalid++
		tooMany := s.invalid >= maxInvalid
		s.mu.Unlock()
		if !s.reply(id, nil, code, msg) || tooMany {
			return false
		}
		return true
	}
	if !s.reply(id, true, 0, "") {
		return false
	}
	s.afterShare()
	return true
}

// checkShare validates and records a share; it returns 0 when accepted.
func (s *session) checkShare(ctx context.Context, jobID, en2Hex, ntimeHex, certHex string) (int, string) {
	s.mu.Lock()
	sj := s.jobs[jobID]
	en1 := s.en1
	bits := s.bits
	if s.prevBits != 0 && s.p.now().Before(s.prevUntil) &&
		blockchain.CompactToBig(s.prevBits).Cmp(blockchain.CompactToBig(bits)) > 0 {
		bits = s.prevBits // the easier of the two while the change settles
	}
	address, worker := s.address, s.worker
	s.mu.Unlock()

	cur := s.p.template()
	if sj == nil || cur == nil || sj.job.tpl.PrevHash != cur.PrevHash {
		return errStale, "stale job"
	}
	t := sj.job.tpl
	en2, err := hex.DecodeString(en2Hex)
	if err != nil || len(en2) != chain.Extranonce2Size {
		return errOther, "extranonce2 must be 4 bytes of hex"
	}
	ntime64, err := strconv.ParseUint(ntimeHex, 16, 32)
	if err != nil || len(ntimeHex) != 8 {
		return errOther, "ntime must be 4 bytes of hex"
	}
	ntime := uint32(ntime64)
	if int64(ntime) < t.MinTime || int64(ntime) > s.p.now().Unix()+7200 {
		return errOther, "ntime out of range"
	}
	if len(certHex) > 2*wire.CertificateMaxSize {
		return errOther, "certificate too large"
	}
	raw, err := hex.DecodeString(certHex)
	if err != nil {
		return errOther, "certificate must be hex"
	}
	cert, err := chain.DecodeCertificate(raw)
	if err != nil {
		return errOther, err.Error()
	}
	if cert.Version() != t.CertVersion {
		return errOther, fmt.Sprintf("job needs certificate version %d", t.CertVersion)
	}
	coinbase, coinbaseRaw, err := t.Assemble(sj.cb, en1, en2)
	if err != nil {
		return errOther, err.Error()
	}
	header := t.Header(coinbaseRaw, ntime, cert.ProofCommitment())

	select {
	case s.p.verifySem <- struct{}{}:
	case <-ctx.Done():
		return errOther, "pool shutting down"
	}
	err = s.p.verifier.Share(&header, cert, t.Height, bits)
	isBlock := err == nil && s.p.verifier.Block(&header, cert, t.Height) == nil
	<-s.p.verifySem
	if err != nil {
		return errLowDiff, "share rejected: " + short(err.Error())
	}

	hash := header.BlockHash().String()
	inserted, err := s.p.store.AddShare(ctx, store.Share{
		Address: address, Worker: worker, Work: blockchain.CalcWork(bits), Bits: bits,
		Height: t.Height, Hash: hash, IsBlock: isBlock,
	})
	if err != nil {
		s.p.log.Error("recording share failed", "err", err)
		return errOther, "pool could not record the share; try again"
	}
	if !inserted {
		return errDuplicate, "duplicate share"
	}
	if isBlock {
		go s.p.submitBlock(context.WithoutCancel(ctx), sj, header, cert, coinbase, address, worker)
	}
	return 0, ""
}

func short(msg string) string {
	if len(msg) > 200 {
		return msg[:200]
	}
	return msg
}

// afterShare counts the share for vardiff and retargets when there is enough evidence.
func (s *session) afterShare() {
	now := s.p.now()
	s.mu.Lock()
	s.invalid = 0
	s.count++
	s.lastShare = now
	elapsed := now.Sub(s.since)
	changed := false
	if s.count >= 4 || (s.count >= 1 && elapsed >= 4*s.p.set.ShareInterval) {
		changed = s.retargetLocked(elapsed / time.Duration(s.count))
		s.since, s.count = now, 0
	}
	bits := s.bits
	s.mu.Unlock()
	if changed {
		s.notify("mining.set_difficulty", []any{bits})
	}
}

// idleCheck makes shares easier for a connection that has gone quiet.
func (s *session) idleCheck() {
	now := s.p.now()
	s.mu.Lock()
	if s.user == "" || s.target == nil {
		s.mu.Unlock()
		return
	}
	last := s.lastShare
	if s.since.After(last) {
		last = s.since
	}
	changed := false
	if now.Sub(last) >= 4*s.p.set.ShareInterval {
		changed = s.retargetLocked(4 * s.p.set.ShareInterval)
		s.since, s.count = now, 0
	}
	bits := s.bits
	s.mu.Unlock()
	if changed {
		s.notify("mining.set_difficulty", []any{bits})
	}
}

// retargetLocked scales the target by observed/wanted share interval, at most 4x either
// way, ignoring changes under 20%. Caller holds s.mu.
func (s *session) retargetLocked(observed time.Duration) bool {
	want := s.p.set.ShareInterval
	if observed <= 0 {
		observed = time.Second
	}
	if observed > 4*want {
		observed = 4 * want
	}
	if observed < want/4 {
		observed = want / 4
	}
	ratio := float64(observed) / float64(want)
	if ratio > 0.8 && ratio < 1.25 {
		return false
	}
	next := new(big.Int).Mul(s.target, big.NewInt(int64(observed/time.Millisecond)))
	next.Quo(next, big.NewInt(int64(want/time.Millisecond)))
	before := s.bits
	s.setTargetLocked(next)
	return s.bits != before
}

type rpcReply struct {
	ID     json.RawMessage `json:"id"`
	Result any             `json:"result"`
	Error  any             `json:"error"`
}

type rpcNotify struct {
	ID     any    `json:"id"`
	Method string `json:"method"`
	Params []any  `json:"params"`
}

func (s *session) reply(id json.RawMessage, result any, code int, msg string) bool {
	if len(id) == 0 {
		id = json.RawMessage("null")
	}
	r := rpcReply{ID: id, Result: result}
	if code != 0 {
		r.Result = nil
		r.Error = []any{code, msg, nil}
	}
	return s.write(r)
}

func (s *session) notify(method string, params []any) {
	if !s.write(rpcNotify{ID: nil, Method: method, Params: params}) {
		_ = s.conn.Close()
	}
}

func (s *session) write(v any) bool {
	b, err := json.Marshal(v)
	if err != nil {
		return false
	}
	b = append(b, '\n')
	s.wmu.Lock()
	defer s.wmu.Unlock()
	_ = s.conn.SetWriteDeadline(time.Now().Add(writeTimeout))
	_, err = s.conn.Write(b)
	return err == nil
}
