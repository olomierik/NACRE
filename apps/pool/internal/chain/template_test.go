package chain_test

import (
	"bytes"
	"encoding/hex"
	"testing"

	"github.com/pearl-research-labs/pearl/node/blockchain"
	"github.com/pearl-research-labs/pearl/node/btcutil"
	"github.com/pearl-research-labs/pearl/node/chaincfg/chainhash"
	"github.com/pearl-research-labs/pearl/node/txscript"
	"github.com/pearl-research-labs/pearl/node/wire"

	"nacre/pool/internal/chain"
	"nacre/pool/internal/config"
	"nacre/pool/internal/testutil"
)

var prev = chainhash.DoubleHashH([]byte("tip")).String()

func payTo(t *testing.T, b byte, value int64) *wire.TxOut {
	t.Helper()
	s, err := config.PayoutScript(testutil.Address(t, b), testutil.Net)
	if err != nil {
		t.Fatal(err)
	}
	return wire.NewTxOut(value, s)
}

func TestMerkleBranchMatchesPearl(t *testing.T) {
	for n := 0; n <= 9; n++ {
		tpl, err := chain.FromGBT(testutil.GBT(t, 120, prev, n, 3))
		if err != nil {
			t.Fatal(err)
		}
		cb, err := chain.BuildCoinbase(tpl, []*wire.TxOut{payTo(t, 1, 5_000_000_000)}, "/ericacfo/")
		if err != nil {
			t.Fatal(err)
		}
		coinbase, raw, err := tpl.Assemble(cb, []byte{1, 2, 3, 4}, []byte{5, 6, 7, 8})
		if err != nil {
			t.Fatal(err)
		}
		txs := []*btcutil.Tx{btcutil.NewTx(coinbase)}
		for _, tx := range tpl.Txs {
			txs = append(txs, btcutil.NewTx(tx))
		}
		want := blockchain.CalcMerkleRoot(txs, false)
		got := chain.MerkleRoot(chainhash.DoubleHashH(raw), tpl.Branch)
		if got != want {
			t.Fatalf("%d txs: merkle root %s, pearld computes %s", n, got, want)
		}
		if coinbase.TxHash() != chainhash.DoubleHashH(raw) {
			t.Fatalf("raw coinbase hash is not its txid")
		}
	}
}

func TestCoinbaseLayout(t *testing.T) {
	tpl, err := chain.FromGBT(testutil.GBT(t, 70_000, prev, 2, 3))
	if err != nil {
		t.Fatal(err)
	}
	outs := []*wire.TxOut{payTo(t, 1, 3_000_000_000), payTo(t, 2, 1_500_000_000), payTo(t, 3, 500_000_000)}
	cb, err := chain.BuildCoinbase(tpl, outs, "/ericacfo/")
	if err != nil {
		t.Fatal(err)
	}
	if cb.Coinb1[len(cb.Coinb1)-1] != txscript.OP_DATA_8 {
		t.Fatal("coinb1 must end with the push opcode for the extranonce")
	}
	tx, _, err := tpl.Assemble(cb, []byte{0xaa, 0xbb, 0xcc, 0xdd}, []byte{0, 0, 0, 1})
	if err != nil {
		t.Fatal(err)
	}
	height, err := blockchain.ExtractCoinbaseHeight(btcutil.NewTx(tx))
	if err != nil || height != 70_000 {
		t.Fatalf("coinbase height %d (%v)", height, err)
	}
	sig := tx.TxIn[0].SignatureScript
	if len(sig) > 75 || !bytes.Contains(sig, []byte{0x08, 0xaa, 0xbb, 0xcc, 0xdd, 0, 0, 0, 1}) {
		t.Fatalf("script sig %x", sig)
	}
	if !txscript.IsPushOnlyScript(sig) {
		t.Fatal("script sig must be push-only so the gateway can parse it")
	}
	if len(tx.TxOut) != 4 || tx.TxOut[3].Value != 0 ||
		!bytes.Equal(tx.TxOut[3].PkScript, append(append([]byte{}, blockchain.WitnessMagicBytes...), tpl.WitnessCommitment...)) {
		t.Fatal("witness commitment output must come last")
	}
	if len(tx.TxIn[0].Witness) != 1 || len(tx.TxIn[0].Witness[0]) != 32 {
		t.Fatal("coinbase needs the 32-byte witness nonce")
	}
	if _, err := chain.BuildCoinbase(tpl, outs[:2], ""); err == nil {
		t.Fatal("outputs that do not add up must be refused")
	}
}

func TestBlockRoundTrip(t *testing.T) {
	tpl, err := chain.FromGBT(testutil.GBT(t, 500, prev, 3, 3))
	if err != nil {
		t.Fatal(err)
	}
	cb, err := chain.BuildCoinbase(tpl, []*wire.TxOut{payTo(t, 9, 5_000_000_000)}, "/ericacfo/")
	if err != nil {
		t.Fatal(err)
	}
	coinbase, raw, err := tpl.Assemble(cb, []byte{1, 1, 1, 1}, []byte{2, 2, 2, 2})
	if err != nil {
		t.Fatal(err)
	}
	cert, certHex := testutil.Cert(t, 7)
	certRaw, _ := hex.DecodeString(certHex)
	decoded, err := chain.DecodeCertificate(certRaw)
	if err != nil || decoded.ProofCommitment() != cert.ProofCommitment() {
		t.Fatalf("certificate round trip: %v", err)
	}
	if _, err := chain.DecodeCertificate(append(certRaw, 0)); err == nil {
		t.Fatal("trailing bytes must be refused")
	}
	header := tpl.Header(raw, uint32(tpl.CurTime), cert.ProofCommitment())
	blockHex, err := tpl.Block(header, cert, coinbase)
	if err != nil {
		t.Fatal(err)
	}
	blockRaw, _ := hex.DecodeString(blockHex)
	var block wire.MsgBlock
	if err := block.Deserialize(bytes.NewReader(blockRaw)); err != nil {
		t.Fatal(err)
	}
	if block.BlockHash() != header.BlockHash() || len(block.Transactions) != 4 {
		t.Fatal("block does not decode back to the same header and transactions")
	}
	if !block.Transactions[0].HasWitness() {
		t.Fatal("coinbase witness lost")
	}
	want := blockchain.CalcMerkleRoot([]*btcutil.Tx{
		btcutil.NewTx(block.Transactions[0]), btcutil.NewTx(block.Transactions[1]),
		btcutil.NewTx(block.Transactions[2]), btcutil.NewTx(block.Transactions[3]),
	}, false)
	if block.BlockHeader().MerkleRoot != want {
		t.Fatal("header merkle root does not match the block's transactions")
	}
}

func TestFromGBTRejectsBadTemplates(t *testing.T) {
	r := testutil.GBT(t, 10, prev, 1, 3)
	r.Transactions[0].TxID = prev
	if _, err := chain.FromGBT(r); err == nil {
		t.Fatal("txid mismatch must be refused")
	}
	r = testutil.GBT(t, 10, prev, 0, 3)
	r.CoinbaseValue = nil
	if _, err := chain.FromGBT(r); err == nil {
		t.Fatal("missing coinbase value must be refused")
	}
}
