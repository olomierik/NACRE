// Package chain turns a pearld block template into Stratum work and back into a block.
//
// Everything here follows Pearl's own code at commit 81327bd (docs/DECISIONS.md "Nacre
// mining pool (M20)"):
//   - getblocktemplate fields: node/btcjson/chainsvrresults.go GetBlockTemplateResult,
//     filled in node/rpcserver.go (default_witness_commitment is the bare 32-byte
//     commitment; coinbaseaux.flags is a script push of mining.CoinbaseFlags).
//   - coinbase layout: BIP34 height first (node/blockchain/validate.go
//     ExtractCoinbaseHeight), script 2..100 bytes, witness commitment output
//     OP_RETURN 0xaa21a9ed‖commitment with a 32-byte zero coinbase witness
//     (node/mining/mining.go AddWitnessCommitment).
//   - Stratum: coinbase = coinb1 ‖ extranonce1 ‖ extranonce2 ‖ coinb2, witness-free, its
//     double-SHA256 is the txid; merkle branch hashes in display order; prev_hash as the
//     template's display hex (miner/pearl-gateway comm/dataclasses.py StratumNotify and
//     BlockTemplate.from_stratum_notify).
//   - block wire format: certificate, header, transactions (node/wire/msgblock.go).
package chain

import (
	"bytes"
	"encoding/hex"
	"errors"
	"fmt"
	"strconv"
	"time"

	"github.com/pearl-research-labs/pearl/node/blockchain"
	"github.com/pearl-research-labs/pearl/node/btcjson"
	"github.com/pearl-research-labs/pearl/node/chaincfg/chainhash"
	"github.com/pearl-research-labs/pearl/node/txscript"
	"github.com/pearl-research-labs/pearl/node/wire"
)

const (
	// Extranonce1Size is the per-connection part the pool assigns at subscribe.
	Extranonce1Size = 4
	// Extranonce2Size is the part the miner (gateway) picks per job.
	Extranonce2Size = 4
	extranonceSize  = Extranonce1Size + Extranonce2Size
	// The gateway parses the coinbase with python-bitcoinutils, whose Script.from_raw
	// mishandles OP_PUSHDATA1; keep the whole script under 76 bytes so every push is a
	// single-byte opcode (miner/pearl-gateway comm/dataclasses.py from_stratum_notify).
	maxScriptSig = 75
)

// Template is one getblocktemplate result, parsed and checked.
type Template struct {
	Height        int32
	PrevHash      chainhash.Hash
	PrevHashHex   string
	Version       int32
	Bits          uint32
	CurTime       int64
	MinTime       int64
	CoinbaseValue int64
	CertVersion   wire.CertificateVersion
	Txs           []*wire.MsgTx
	// Merkle branch for the coinbase (index 0), internal byte order.
	Branch            []chainhash.Hash
	WitnessCommitment []byte
	CoinbaseFlags     []byte
}

// FromGBT parses and checks a template.
func FromGBT(r *btcjson.GetBlockTemplateResult) (*Template, error) {
	if r.CoinbaseValue == nil || *r.CoinbaseValue <= 0 {
		return nil, errors.New("template has no coinbase value")
	}
	if r.Height <= 0 || r.Height > 1<<31-1 {
		return nil, fmt.Errorf("template height %d out of range", r.Height)
	}
	prev, err := chainhash.NewHashFromStr(r.PreviousHash)
	if err != nil {
		return nil, fmt.Errorf("previousblockhash: %w", err)
	}
	bits, err := strconv.ParseUint(r.Bits, 16, 32)
	if err != nil {
		return nil, fmt.Errorf("bits: %w", err)
	}
	t := &Template{
		Height:        int32(r.Height),
		PrevHash:      *prev,
		PrevHashHex:   prev.String(),
		Version:       r.Version,
		Bits:          uint32(bits),
		CurTime:       r.CurTime,
		MinTime:       r.MinTime,
		CoinbaseValue: *r.CoinbaseValue,
		CertVersion:   wire.CertificateVersion(r.RequiredCertVersion),
	}
	if r.CoinbaseAux != nil && r.CoinbaseAux.Flags != "" {
		if t.CoinbaseFlags, err = hex.DecodeString(r.CoinbaseAux.Flags); err != nil {
			return nil, fmt.Errorf("coinbaseaux.flags: %w", err)
		}
	}
	if r.DefaultWitnessCommitment != "" {
		c, err := hex.DecodeString(r.DefaultWitnessCommitment)
		if err != nil || len(c) != 32 {
			return nil, errors.New("default_witness_commitment is not 32 bytes of hex")
		}
		t.WitnessCommitment = c
	}
	txids := make([]chainhash.Hash, 0, len(r.Transactions))
	for i, rt := range r.Transactions {
		raw, err := hex.DecodeString(rt.Data)
		if err != nil {
			return nil, fmt.Errorf("transaction %d: bad hex", i)
		}
		tx := new(wire.MsgTx)
		rd := bytes.NewReader(raw)
		if err := tx.Deserialize(rd); err != nil || rd.Len() != 0 {
			return nil, fmt.Errorf("transaction %d: does not decode", i)
		}
		id := tx.TxHash()
		if rt.TxID != "" && id.String() != rt.TxID {
			return nil, fmt.Errorf("transaction %d: txid mismatch", i)
		}
		t.Txs = append(t.Txs, tx)
		txids = append(txids, id)
	}
	t.Branch = MerkleBranch(txids)
	return t, nil
}

// MerkleBranch returns the sibling hashes from the coinbase (index 0) up to the root, for
// a block whose other transactions have the given txids (Bitcoin's merkle tree, as
// node/blockchain/merkle.go BuildMerkleTreeStore: an odd level repeats its last hash).
func MerkleBranch(txids []chainhash.Hash) []chainhash.Hash {
	// level[0] stands for the coinbase, whose hash is unknown here.
	level := make([]*chainhash.Hash, 0, len(txids)+1)
	level = append(level, nil)
	for i := range txids {
		level = append(level, &txids[i])
	}
	var branch []chainhash.Hash
	for len(level) > 1 {
		branch = append(branch, *level[1])
		if len(level)%2 == 1 {
			level = append(level, level[len(level)-1])
		}
		next := []*chainhash.Hash{nil}
		for i := 2; i < len(level); i += 2 {
			var buf [64]byte
			copy(buf[:32], level[i][:])
			copy(buf[32:], level[i+1][:])
			h := chainhash.DoubleHashH(buf[:])
			next = append(next, &h)
		}
		level = next
	}
	return branch
}

// MerkleRoot folds the branch onto the coinbase txid.
func MerkleRoot(coinbaseTxid chainhash.Hash, branch []chainhash.Hash) chainhash.Hash {
	cur := coinbaseTxid
	for _, b := range branch {
		var buf [64]byte
		copy(buf[:32], cur[:])
		copy(buf[32:], b[:])
		cur = chainhash.DoubleHashH(buf[:])
	}
	return cur
}

// Coinbase is the coinbase split around the extranonce, as mining.notify sends it.
type Coinbase struct {
	Coinb1 []byte
	Coinb2 []byte
}

// BuildCoinbase builds the coinbase paying outs (the witness commitment output is added
// last). Outputs must add up to the template's coinbase value.
func BuildCoinbase(t *Template, outs []*wire.TxOut, tag string) (Coinbase, error) {
	var sum int64
	for _, o := range outs {
		if o.Value <= 0 {
			return Coinbase{}, errors.New("coinbase output must be positive")
		}
		sum += o.Value
	}
	if sum != t.CoinbaseValue {
		return Coinbase{}, fmt.Errorf("outputs pay %d, template pays %d", sum, t.CoinbaseValue)
	}
	heightPush, err := txscript.NewScriptBuilder().AddInt64(int64(t.Height)).Script()
	if err != nil {
		return Coinbase{}, err
	}
	script := func(withTag bool) ([]byte, error) {
		s := append([]byte{}, heightPush...)
		// One push holding extranonce1 ‖ extranonce2, so the script stays push-only.
		s = append(s, txscript.OP_DATA_8)
		s = append(s, make([]byte, extranonceSize)...)
		s = append(s, t.CoinbaseFlags...)
		if withTag && tag != "" {
			tagPush, err := txscript.NewScriptBuilder().AddData([]byte(tag)).Script()
			if err != nil {
				return nil, err
			}
			s = append(s, tagPush...)
		}
		return s, nil
	}
	sig, err := script(true)
	if err != nil {
		return Coinbase{}, err
	}
	if len(sig) > maxScriptSig {
		if sig, err = script(false); err != nil {
			return Coinbase{}, err
		}
	}
	if len(sig) > maxScriptSig || len(sig) < blockchain.MinCoinbaseScriptLen {
		return Coinbase{}, fmt.Errorf("coinbase script is %d bytes", len(sig))
	}

	tx := wire.NewMsgTx(1)
	tx.AddTxIn(&wire.TxIn{
		PreviousOutPoint: wire.OutPoint{Index: wire.MaxPrevOutIndex},
		SignatureScript:  sig,
		Sequence:         wire.MaxTxInSequenceNum,
	})
	for _, o := range outs {
		tx.AddTxOut(wire.NewTxOut(o.Value, o.PkScript))
	}
	if t.WitnessCommitment != nil {
		commit := append(append([]byte{}, blockchain.WitnessMagicBytes...), t.WitnessCommitment...)
		tx.AddTxOut(wire.NewTxOut(0, commit))
	}
	var buf bytes.Buffer
	if err := tx.SerializeNoWitness(&buf); err != nil {
		return Coinbase{}, err
	}
	raw := buf.Bytes()
	// version(4) ‖ input count(1) ‖ outpoint(36) ‖ script length ‖ height push ‖ OP_DATA_8
	at := 4 + 1 + 36 + wire.VarIntSerializeSize(uint64(len(sig))) + len(heightPush) + 1
	if raw[at-1] != txscript.OP_DATA_8 || !bytes.Equal(raw[at:at+extranonceSize], make([]byte, extranonceSize)) {
		return Coinbase{}, errors.New("extranonce placeholder not where expected")
	}
	return Coinbase{
		Coinb1: append([]byte{}, raw[:at]...),
		Coinb2: append([]byte{}, raw[at+extranonceSize:]...),
	}, nil
}

// Assemble joins a coinbase and decodes it, adding the coinbase witness when the template
// carries a witness commitment.
func (t *Template) Assemble(cb Coinbase, extranonce1, extranonce2 []byte) (*wire.MsgTx, []byte, error) {
	if len(extranonce1) != Extranonce1Size || len(extranonce2) != Extranonce2Size {
		return nil, nil, errors.New("bad extranonce size")
	}
	raw := make([]byte, 0, len(cb.Coinb1)+extranonceSize+len(cb.Coinb2))
	raw = append(raw, cb.Coinb1...)
	raw = append(raw, extranonce1...)
	raw = append(raw, extranonce2...)
	raw = append(raw, cb.Coinb2...)
	tx := new(wire.MsgTx)
	rd := bytes.NewReader(raw)
	if err := tx.Deserialize(rd); err != nil || rd.Len() != 0 {
		return nil, nil, errors.New("coinbase does not decode")
	}
	if t.WitnessCommitment != nil {
		tx.TxIn[0].SetWitness(wire.TxWitness{make([]byte, blockchain.CoinbaseWitnessDataLen)})
	}
	return tx, raw, nil
}

// Header builds the block header a share commits to.
func (t *Template) Header(coinbaseRaw []byte, ntime uint32, proofCommitment chainhash.Hash) wire.BlockHeader {
	return wire.BlockHeader{
		Version:         t.Version,
		PrevBlock:       t.PrevHash,
		MerkleRoot:      MerkleRoot(chainhash.DoubleHashH(coinbaseRaw), t.Branch),
		Timestamp:       time.Unix(int64(ntime), 0),
		Bits:            t.Bits,
		ProofCommitment: proofCommitment,
	}
}

// Block serializes a full block for submitblock.
func (t *Template) Block(header wire.BlockHeader, cert wire.BlockCertificate, coinbase *wire.MsgTx) (string, error) {
	block := &wire.MsgBlock{
		MsgHeader: wire.MsgHeader{
			MsgCertificate: wire.MsgCertificate{Certificate: cert},
			BlockHeader:    header,
		},
		Transactions: append([]*wire.MsgTx{coinbase}, t.Txs...),
	}
	var buf bytes.Buffer
	if err := block.Serialize(&buf); err != nil {
		return "", err
	}
	return hex.EncodeToString(buf.Bytes()), nil
}

// DecodeCertificate parses a share's ZK certificate (version-prefixed, node/wire
// certificate.go MsgCertificate). Trailing bytes are refused.
func DecodeCertificate(raw []byte) (wire.BlockCertificate, error) {
	if len(raw) == 0 || len(raw) > wire.CertificateMaxSize {
		return nil, errors.New("certificate size out of range")
	}
	var mc wire.MsgCertificate
	rd := bytes.NewReader(raw)
	if err := mc.PrlDecode(rd, 0); err != nil {
		return nil, fmt.Errorf("certificate does not decode: %w", err)
	}
	if mc.Certificate == nil {
		return nil, errors.New("empty certificate")
	}
	if rd.Len() != 0 {
		return nil, errors.New("trailing bytes after certificate")
	}
	return mc.Certificate, nil
}
