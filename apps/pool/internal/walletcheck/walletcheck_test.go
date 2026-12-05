package walletcheck_test

import (
	"bytes"
	"encoding/hex"
	"encoding/json"
	"os"
	"path/filepath"
	"strconv"
	"testing"

	"github.com/pearl-research-labs/pearl/node/blockchain"
	"github.com/pearl-research-labs/pearl/node/btcutil"
	"github.com/pearl-research-labs/pearl/node/txscript"
	"github.com/pearl-research-labs/pearl/node/wire"
)

type prevout struct {
	ScriptHex   string `json:"scriptHex"`
	ValueGrains string `json:"valueGrains"`
}

type vector struct {
	Hex      string    `json:"hex"`
	Txid     string    `json:"txid"`
	Prevouts []prevout `json:"prevouts"`
}

const vectors = "../../../../packages/wallet-core/test/vectors"

func load(t *testing.T, name string) (*wire.MsgTx, *txscript.MultiPrevOutFetcher, vector) {
	t.Helper()
	raw, err := os.ReadFile(filepath.Join(vectors, name))
	if err != nil {
		t.Fatal(err)
	}
	var v vector
	if err := json.Unmarshal(raw, &v); err != nil {
		t.Fatal(err)
	}
	txBytes, err := hex.DecodeString(v.Hex)
	if err != nil {
		t.Fatal(err)
	}
	tx := wire.NewMsgTx(1)
	if err := tx.Deserialize(bytes.NewReader(txBytes)); err != nil {
		t.Fatal(err)
	}
	if len(v.Prevouts) != len(tx.TxIn) {
		t.Fatalf("%d prevouts for %d inputs", len(v.Prevouts), len(tx.TxIn))
	}
	prev := make(map[wire.OutPoint]*wire.TxOut, len(tx.TxIn))
	for i, in := range tx.TxIn {
		script, err := hex.DecodeString(v.Prevouts[i].ScriptHex)
		if err != nil {
			t.Fatal(err)
		}
		value, err := strconv.ParseInt(v.Prevouts[i].ValueGrains, 10, 64)
		if err != nil {
			t.Fatal(err)
		}
		prev[in.PreviousOutPoint] = wire.NewTxOut(value, script)
	}
	return tx, txscript.NewMultiPrevOutFetcher(prev), v
}

// verify runs the same checks a node applies to a relayed transaction's scripts.
func verify(tx *wire.MsgTx, fetcher *txscript.MultiPrevOutFetcher) error {
	if err := blockchain.CheckTransactionSanity(btcutil.NewTx(tx)); err != nil {
		return err
	}
	hashes := txscript.NewTxSigHashes(tx, fetcher)
	for i, in := range tx.TxIn {
		out := fetcher.FetchPrevOutput(in.PreviousOutPoint)
		vm, err := txscript.NewEngine(out.PkScript, tx, i, txscript.StandardVerifyFlags,
			nil, hashes, out.Value, fetcher)
		if err != nil {
			return err
		}
		if err := vm.Execute(); err != nil {
			return err
		}
	}
	return nil
}

func TestWalletTransactionsPassConsensus(t *testing.T) {
	for _, name := range []string{"signed-tx.json", "signed-p2mr-tx.json"} {
		t.Run(name, func(t *testing.T) {
			tx, fetcher, v := load(t, name)
			if got := tx.TxHash().String(); got != v.Txid {
				t.Fatalf("txid %s, vector says %s", got, v.Txid)
			}
			if err := verify(tx, fetcher); err != nil {
				t.Fatalf("Pearl rejects the wallet's transaction: %v", err)
			}
		})
	}
}

// copyWitness deep-copies decoded items: they share memory with the TxIn.
func copyWitness(w wire.TxWitness) wire.TxWitness {
	out := make(wire.TxWitness, len(w))
	for i, item := range w {
		out[i] = append([]byte(nil), item...)
	}
	return out
}

func TestP2mrSpendsAreScriptPathOnly(t *testing.T) {
	tx, fetcher, _ := load(t, "signed-p2mr-tx.json")
	var p2mr []int
	for i, in := range tx.TxIn {
		out := fetcher.FetchPrevOutput(in.PreviousOutPoint)
		if txscript.GetScriptClass(out.PkScript) == txscript.WitnessV2MerkleRootTy {
			p2mr = append(p2mr, i)
			if w := in.DecodeWitness(); len(w) != 3 || len(w[2]) != 1 {
				t.Fatalf("input %d: witness is not [sig, leaf, 1-byte control block]", i)
			}
		}
	}
	if len(p2mr) != 2 {
		t.Fatalf("expected 2 P2MR inputs, found %d", len(p2mr))
	}

	cases := map[string]func(w wire.TxWitness){
		"flipped signature byte": func(w wire.TxWitness) { w[0][10] ^= 0x01 },
		"control block parity 0": func(w wire.TxWitness) { w[2][0] &^= 0x01 },
		"different leaf key":     func(w wire.TxWitness) { w[1][5] ^= 0x01 },
	}
	for name, tamper := range cases {
		t.Run(name, func(t *testing.T) {
			tx, fetcher, _ := load(t, "signed-p2mr-tx.json")
			in := tx.TxIn[p2mr[0]]
			w := copyWitness(in.DecodeWitness())
			tamper(w)
			in.SetWitness(w)
			if err := verify(tx, fetcher); err == nil {
				t.Fatal("Pearl accepted a tampered P2MR spend")
			}
		})
	}

	t.Run("key-path spend refused", func(t *testing.T) {
		tx, fetcher, _ := load(t, "signed-p2mr-tx.json")
		in := tx.TxIn[p2mr[0]]
		in.SetWitness(wire.TxWitness{in.DecodeWitness()[0]})
		if err := verify(tx, fetcher); err == nil {
			t.Fatal("Pearl accepted a key-path spend of a P2MR output")
		}
	})
}
