// Package testutil builds Pearl test fixtures: addresses, templates and certificates.
package testutil

import (
	"bytes"
	"encoding/hex"
	"fmt"
	"testing"

	"github.com/pearl-research-labs/pearl/node/btcjson"
	"github.com/pearl-research-labs/pearl/node/btcutil"
	"github.com/pearl-research-labs/pearl/node/chaincfg"
	"github.com/pearl-research-labs/pearl/node/chaincfg/chainhash"
	"github.com/pearl-research-labs/pearl/node/wire"
)

// Net is the network tests use.
var Net = &chaincfg.RegressionNetParams

// Address returns a regtest Taproot address whose program is 32 copies of b.
func Address(t testing.TB, b byte) string {
	t.Helper()
	addr, err := btcutil.NewAddressTaproot(bytes.Repeat([]byte{b}, 32), Net)
	if err != nil {
		t.Fatal(err)
	}
	return addr.EncodeAddress()
}

// Tx returns a small non-coinbase transaction, distinct per n.
func Tx(n int) *wire.MsgTx {
	tx := wire.NewMsgTx(2)
	prev := chainhash.DoubleHashH([]byte(fmt.Sprintf("prev-%d", n)))
	tx.AddTxIn(wire.NewTxIn(wire.NewOutPoint(&prev, uint32(n)), nil, wire.TxWitness{bytes.Repeat([]byte{byte(n)}, 64)}))
	tx.AddTxOut(wire.NewTxOut(int64(1000+n), append([]byte{0x51, 0x20}, bytes.Repeat([]byte{byte(n)}, 32)...)))
	return tx
}

// GBT returns a getblocktemplate result with n transactions, as pearld fills it.
func GBT(t testing.TB, height int64, prev string, n int, certVersion uint32) *btcjson.GetBlockTemplateResult {
	t.Helper()
	value := int64(5_000_000_000)
	r := &btcjson.GetBlockTemplateResult{
		Bits:                     "1e010000",
		CurTime:                  1_800_000_000,
		MinTime:                  1_799_999_000,
		Height:                   height,
		PreviousHash:             prev,
		Version:                  0x20000000,
		CoinbaseValue:            &value,
		CoinbaseAux:              &btcjson.GetBlockTemplateResultAux{Flags: "0d2f503253482f706561726c642f"},
		DefaultWitnessCommitment: hex.EncodeToString(bytes.Repeat([]byte{0xc0}, 32)),
		RequiredCertVersion:      certVersion,
	}
	for i := 0; i < n; i++ {
		tx := Tx(i + 1)
		var buf bytes.Buffer
		if err := tx.Serialize(&buf); err != nil {
			t.Fatal(err)
		}
		r.Transactions = append(r.Transactions, btcjson.GetBlockTemplateResultTx{
			Data: hex.EncodeToString(buf.Bytes()),
			TxID: tx.TxHash().String(),
			Hash: tx.WitnessHash().String(),
		})
	}
	return r
}

// Cert returns a V3 certificate with the given public data byte (not a valid proof: the
// tests use a fake verifier) and its wire hex.
func Cert(t testing.TB, fill byte) (wire.BlockCertificate, string) {
	t.Helper()
	c := &wire.CertificateV3{}
	c.PublicDataLen = wire.PublicDataSizeDenseV2
	for i := 0; i < int(c.PublicDataLen); i++ {
		c.PublicData[i] = fill
	}
	c.ProofData = bytes.Repeat([]byte{fill}, 100)
	var buf bytes.Buffer
	mc := wire.MsgCertificate{Certificate: c}
	if err := mc.PrlEncode(&buf, 0); err != nil {
		t.Fatal(err)
	}
	return c, hex.EncodeToString(buf.Bytes())
}
