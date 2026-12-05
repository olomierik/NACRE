// Verifies a wallet-core-signed transaction with Pearl's consensus code: transaction
// sanity checks plus the script engine with standard verify flags for every input.
package main

import (
	"bytes"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"os"
	"strconv"

	"github.com/pearl-research-labs/pearl/node/blockchain"
	"github.com/pearl-research-labs/pearl/node/btcutil"
	"github.com/pearl-research-labs/pearl/node/txscript"
	"github.com/pearl-research-labs/pearl/node/wire"
)

type input struct {
	Hex      string `json:"hex"`
	Txid     string `json:"txid"`
	Prevouts []struct {
		ScriptHex   string `json:"scriptHex"`
		ValueGrains string `json:"valueGrains"`
	} `json:"prevouts"`
}

func main() {
	var in input
	if err := json.NewDecoder(os.Stdin).Decode(&in); err != nil {
		panic(err)
	}
	raw, _ := hex.DecodeString(in.Hex)
	var tx wire.MsgTx
	if err := tx.Deserialize(bytes.NewReader(raw)); err != nil {
		panic(err)
	}
	if tx.TxHash().String() != in.Txid {
		panic("txid mismatch: " + tx.TxHash().String())
	}
	if err := blockchain.CheckTransactionSanity(btcutil.NewTx(&tx)); err != nil {
		panic(err)
	}
	prev := map[wire.OutPoint]*wire.TxOut{}
	for i, p := range in.Prevouts {
		s, _ := hex.DecodeString(p.ScriptHex)
		v, _ := strconv.ParseInt(p.ValueGrains, 10, 64)
		prev[tx.TxIn[i].PreviousOutPoint] = wire.NewTxOut(v, s)
	}
	fetcher := txscript.NewMultiPrevOutFetcher(prev)
	hashes := txscript.NewTxSigHashes(&tx, fetcher)
	for i, txIn := range tx.TxIn {
		po := prev[txIn.PreviousOutPoint]
		vm, err := txscript.NewEngine(po.PkScript, &tx, i, txscript.StandardVerifyFlags, nil, hashes, po.Value, fetcher)
		if err != nil {
			panic(err)
		}
		if err := vm.Execute(); err != nil {
			panic(fmt.Sprintf("input %d: %v", i, err))
		}
	}
	fmt.Printf("OK: %d inputs verified by Pearl's script engine (StandardVerifyFlags); version %d; %d outputs\n", len(tx.TxIn), tx.Version, len(tx.TxOut))
}
