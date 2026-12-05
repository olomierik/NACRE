package pool

import (
	"bufio"
	"bytes"
	"context"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net"
	"sync"
	"testing"
	"time"

	"github.com/pearl-research-labs/pearl/node/blockchain"
	"github.com/pearl-research-labs/pearl/node/btcjson"
	"github.com/pearl-research-labs/pearl/node/chaincfg/chainhash"
	"github.com/pearl-research-labs/pearl/node/wire"

	"nacre/pool/internal/config"
	"nacre/pool/internal/store"
	"nacre/pool/internal/testutil"
)

type fakeNode struct {
	mu        sync.Mutex
	tip       string
	height    int64
	certVer   uint32
	submitted []string
	count     int64
	hashes    map[int64]string
}

func (n *fakeNode) BestBlockHash(context.Context) (string, error) {
	n.mu.Lock()
	defer n.mu.Unlock()
	return n.tip, nil
}

func (n *fakeNode) BlockTemplate(context.Context) (*btcjson.GetBlockTemplateResult, error) {
	n.mu.Lock()
	defer n.mu.Unlock()
	return testutil.GBT(testingT, n.height, n.tip, 2, n.certVer), nil
}

func (n *fakeNode) SubmitBlock(_ context.Context, h string) (string, error) {
	n.mu.Lock()
	defer n.mu.Unlock()
	n.submitted = append(n.submitted, h)
	return "", nil
}

func (n *fakeNode) BlockHashAt(_ context.Context, h int64) (string, error) {
	n.mu.Lock()
	defer n.mu.Unlock()
	return n.hashes[h], nil
}

func (n *fakeNode) BlockCount(context.Context) (int64, error) {
	n.mu.Lock()
	defer n.mu.Unlock()
	return n.count, nil
}

// fakeVerifier accepts certificates whose first public-data byte is not 0xff; a cert
// filled with 0xbb is also a block.
type fakeVerifier struct {
	mu   sync.Mutex
	bits []uint32
}

func (v *fakeVerifier) Share(h *wire.BlockHeader, c wire.BlockCertificate, _ int32, bits uint32) error {
	v.mu.Lock()
	v.bits = append(v.bits, bits)
	v.mu.Unlock()
	if c.ProofCommitment() != h.ProofCommitment {
		return errors.New("commitment mismatch")
	}
	if c.PublicDataBytes()[0] == 0xff {
		return errors.New("jackpot condition not satisfied")
	}
	return nil
}

func (v *fakeVerifier) Block(_ *wire.BlockHeader, c wire.BlockCertificate, _ int32) error {
	if c.PublicDataBytes()[0] == 0xbb {
		return nil
	}
	return errors.New("not a block")
}

var testingT testing.TB

type client struct {
	t    *testing.T
	conn net.Conn
	r    *bufio.Reader
	id   int
}

type msg struct {
	ID     *int            `json:"id"`
	Method string          `json:"method"`
	Params []any           `json:"params"`
	Result json.RawMessage `json:"result"`
	Error  []any           `json:"error"`
}

func (c *client) read() msg {
	c.t.Helper()
	_ = c.conn.SetReadDeadline(time.Now().Add(5 * time.Second))
	line, err := c.r.ReadBytes('\n')
	if err != nil {
		c.t.Fatalf("read: %v", err)
	}
	var m msg
	if err := json.Unmarshal(line, &m); err != nil {
		c.t.Fatalf("bad line %s", line)
	}
	return m
}

func (c *client) call(method string, params ...any) msg {
	c.t.Helper()
	c.id++
	b, _ := json.Marshal(map[string]any{"id": c.id, "method": method, "params": params})
	if _, err := c.conn.Write(append(b, '\n')); err != nil {
		c.t.Fatal(err)
	}
	for {
		m := c.read()
		if m.ID != nil && *m.ID == c.id {
			return m
		}
	}
}

func (c *client) expect(method string) msg {
	c.t.Helper()
	for {
		m := c.read()
		if m.Method == method {
			return m
		}
	}
}

// testClock runs from the test template's curtime (testutil.GBT), so ntime checks pass
// whatever the real date is.
func testClock() func() time.Time {
	start := time.Now()
	return func() time.Time { return time.Unix(1_800_000_000, 0).Add(time.Since(start)) }
}

func setup(t *testing.T) (*Pool, *fakeNode, *store.Memory, *fakeVerifier, string) {
	testingT = t
	fee, _ := config.PayoutScript(testutil.Address(t, 0xfe), testutil.Net)
	node := &fakeNode{tip: chainhash.DoubleHashH([]byte("tip-1")).String(), height: 101, certVer: 3, hashes: map[int64]string{}}
	st := store.NewMemory()
	v := &fakeVerifier{}
	p := New(Settings{
		Params: testutil.Net, FeeScript: fee, FeeBps: 1000, ShareInterval: time.Minute,
		StartDifficulty: 16, WindowFactor: 8, MinPayoutGrains: 1, MaxOutputs: 10,
		JobRefresh: time.Hour, ShareRetention: time.Hour, MaxConnections: 10, MaxPerIP: 10,
		CoinbaseTag: "/test/",
	}, node, st, v, slog.New(slog.NewTextHandler(io.Discard, nil)), testClock())
	if err := p.Refresh(context.Background()); err != nil {
		t.Fatal(err)
	}
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	t.Cleanup(func() { cancel(); _ = ln.Close() })
	go func() { _ = p.Serve(ctx, ln) }()
	return p, node, st, v, ln.Addr().String()
}

func dial(t *testing.T, addr string) *client {
	conn, err := net.Dial("tcp", addr)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = conn.Close() })
	return &client{t: t, conn: conn, r: bufio.NewReader(conn)}
}

// submitParams builds a certificate for the job as the gateway would, and its submit params.
func submitParams(t *testing.T, notify msg, en2 string, fill byte, user string) []any {
	t.Helper()
	_, certHex := testutil.Cert(t, fill)
	return []any{user, notify.Params[0], en2, notify.Params[7], certHex}
}

func TestStratumFlow(t *testing.T) {
	_, node, st, v, addr := setup(t)
	miner := testutil.Address(t, 0x11)
	c := dial(t, addr)

	sub := c.call("mining.subscribe", "pearl-gateway/1.0")
	var subResult []any
	if err := json.Unmarshal(sub.Result, &subResult); err != nil || len(subResult) != 3 {
		t.Fatalf("subscribe result %s", sub.Result)
	}
	en1 := subResult[1].(string)
	if len(en1) != 8 || subResult[2].(float64) != 4 {
		t.Fatalf("extranonce1 %q size %v", en1, subResult[2])
	}

	if bad := c.call("mining.authorize", "not-an-address.w1", "x"); bad.Error == nil {
		t.Fatal("invalid address must be refused")
	}
	auth := c.call("mining.authorize", miner+".rig-1", "x;d=4")
	if string(auth.Result) != "true" {
		t.Fatalf("authorize: %s %v", auth.Result, auth.Error)
	}
	diff := c.expect("mining.set_difficulty")
	bits := uint32(diff.Params[0].(float64))
	wantTarget := blockchain.CompactToBig(bits)
	if wantTarget.Cmp(testutil.Net.PowLimit) > 0 {
		t.Fatal("share target easier than the PoW limit")
	}
	notify := c.expect("mining.notify")
	if len(notify.Params) != 10 || notify.Params[8] != true || notify.Params[9].(float64) != 3 {
		t.Fatalf("notify params %v", notify.Params)
	}

	// Window empty: this connection's coinbase pays its own miner 90%.
	coinb2, _ := hex.DecodeString(notify.Params[3].(string))
	if !bytes.Contains(coinb2, mustScript(t, miner)) {
		t.Fatal("bootstrap coinbase must pay the connected miner")
	}

	user := miner + ".rig-1"
	ok := c.call("mining.submit", submitParams(t, notify, "00000001", 0x01, user)...)
	if string(ok.Result) != "true" {
		t.Fatalf("share refused: %v", ok.Error)
	}
	shares, _ := st.Snapshot()
	if len(shares) != 1 || shares[0].Address != miner || shares[0].Worker != "rig-1" ||
		shares[0].Work.Cmp(blockchain.CalcWork(bits)) != 0 {
		t.Fatalf("share recorded as %+v", shares)
	}
	if v.bits[0] != bits {
		t.Fatal("share must be judged at the connection's share target")
	}

	dup := c.call("mining.submit", submitParams(t, notify, "00000001", 0x01, user)...)
	if dup.Error == nil || dup.Error[0].(float64) != errDuplicate {
		t.Fatalf("duplicate: %v", dup.Error)
	}
	low := c.call("mining.submit", submitParams(t, notify, "00000002", 0xff, user)...)
	if low.Error == nil || low.Error[0].(float64) != errLowDiff {
		t.Fatalf("low difficulty: %v", low.Error)
	}
	wrongUser := c.call("mining.submit", submitParams(t, notify, "00000003", 0x02, testutil.Address(t, 0x22)+".x")...)
	if wrongUser.Error == nil {
		t.Fatal("another user's share must be refused")
	}

	// A block: submitted to pearld and recorded with the coinbase payouts.
	blk := c.call("mining.submit", submitParams(t, notify, "00000004", 0xbb, user)...)
	if string(blk.Result) != "true" {
		t.Fatalf("block share refused: %v", blk.Error)
	}
	waitFor(t, func() bool { node.mu.Lock(); defer node.mu.Unlock(); return len(node.submitted) == 1 })
	raw, _ := hex.DecodeString(node.submitted[0])
	var block wire.MsgBlock
	if err := block.Deserialize(bytes.NewReader(raw)); err != nil {
		t.Fatal(err)
	}
	outs := block.Transactions[0].TxOut
	if outs[0].Value != 4_500_000_000 || outs[1].Value != 500_000_000 {
		t.Fatalf("coinbase pays %d to the miner and %d fee", outs[0].Value, outs[1].Value)
	}
	waitFor(t, func() bool { _, blocks := st.Snapshot(); return len(blocks) == 1 })
	_, blocks := st.Snapshot()
	if b := blocks[0]; b.Status != "accepted" || b.Fee != 500_000_000 || len(b.Payouts) != 1 || b.Payouts[0].Address != miner {
		t.Fatalf("block recorded as %+v", b)
	}
}

func TestNewTipMakesOldJobsStaleAndPaysTheWindow(t *testing.T) {
	p, node, st, _, addr := setup(t)
	a, b := testutil.Address(t, 0x0a), testutil.Address(t, 0x0b)
	ctx := context.Background()
	work := blockchain.CalcWork(0x1e010000)
	for i, who := range []string{a, a, a, b} {
		if _, err := st.AddShare(ctx, store.Share{Address: who, Worker: "w", Work: work, Hash: fmt.Sprint(i)}); err != nil {
			t.Fatal(err)
		}
	}
	c := dial(t, addr)
	sub := c.call("mining.subscribe")
	var subResult []any
	_ = json.Unmarshal(sub.Result, &subResult)
	c.call("mining.authorize", a+".w", "")
	c.expect("mining.set_difficulty")
	first := c.expect("mining.notify")

	node.mu.Lock()
	node.tip = chainhash.DoubleHashH([]byte("tip-2")).String()
	node.height = 102
	node.mu.Unlock()
	if err := p.Refresh(ctx); err != nil {
		t.Fatal(err)
	}
	second := c.expect("mining.notify")
	if second.Params[8] != true {
		t.Fatal("a new tip must clean old jobs")
	}
	coinb2, _ := hex.DecodeString(second.Params[3].(string))
	if !bytes.Contains(coinb2, mustScript(t, a)) || !bytes.Contains(coinb2, mustScript(t, b)) {
		t.Fatal("the job must pay both miners in the window")
	}
	stale := c.call("mining.submit", submitParams(t, first, "00000001", 0x01, a+".w")...)
	if stale.Error == nil || stale.Error[0].(float64) != errStale {
		t.Fatalf("old job: %v", stale.Error)
	}
}

func TestPausesOnUnsupportedCertificateVersion(t *testing.T) {
	p, node, _, _, _ := setup(t)
	node.mu.Lock()
	node.certVer = 4
	node.tip = chainhash.DoubleHashH([]byte("v4")).String()
	node.mu.Unlock()
	if err := p.Refresh(context.Background()); err == nil {
		t.Fatal("V4 templates cannot be served")
	}
	if ok, _ := p.Healthy(); ok {
		t.Fatal("pool must report unhealthy while paused")
	}
}

func TestTrackBlocks(t *testing.T) {
	p, node, st, _, _ := setup(t)
	ctx := context.Background()
	_ = st.AddBlock(ctx, store.Block{Height: 10, Hash: "aa", Status: "accepted"})
	_ = st.AddBlock(ctx, store.Block{Height: 11, Hash: "bb", Status: "accepted"})
	_ = st.AddBlock(ctx, store.Block{Height: 200, Hash: "cc", Status: "accepted"})
	node.mu.Lock()
	node.count = 150
	node.hashes[10] = "aa"
	node.hashes[11] = "other"
	node.mu.Unlock()
	if err := p.TrackBlocks(ctx); err != nil {
		t.Fatal(err)
	}
	if st.Status["aa"] != "mature" || st.Status["bb"] != "orphaned" || st.Status["cc"] != "accepted" {
		t.Fatalf("statuses %v", st.Status)
	}
}

func TestPasswordDifficulty(t *testing.T) {
	for in, want := range map[string]uint64{"x;d=128": 128, "d=7": 7, "x": 0, "x;d=0": 0, "x,d=9": 9} {
		if got := passwordDifficulty(in); got != want {
			t.Errorf("%q: %d", in, got)
		}
	}
}

func mustScript(t *testing.T, addr string) []byte {
	s, err := config.PayoutScript(addr, testutil.Net)
	if err != nil {
		t.Fatal(err)
	}
	return s
}

func waitFor(t *testing.T, cond func() bool) {
	t.Helper()
	for i := 0; i < 200; i++ {
		if cond() {
			return
		}
		time.Sleep(10 * time.Millisecond)
	}
	t.Fatal("condition not met in time")
}
