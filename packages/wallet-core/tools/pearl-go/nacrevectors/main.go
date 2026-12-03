// Test-vector generator for Nacre wallet-core, using Pearl's own packages exactly as
// the official wallet does (wallet/walletsetup.go, wallet/waddrmgr/address.go).
package main

import (
	"encoding/hex"
	"encoding/json"
	"os"

	bip39 "github.com/tyler-smith/go-bip39"

	"github.com/pearl-research-labs/pearl/node/btcec/schnorr"
	"github.com/pearl-research-labs/pearl/node/btcutil"
	"github.com/pearl-research-labs/pearl/node/btcutil/hdkeychain"
	"github.com/pearl-research-labs/pearl/node/chaincfg"
	"github.com/pearl-research-labs/pearl/node/txscript"
)

type addr struct {
	Path        string `json:"path"`
	Chain       uint32 `json:"chain"`
	Index       uint32 `json:"index"`
	Address     string `json:"address"`
	InternalKey string `json:"internalKey"`
	ScriptHex   string `json:"scriptHex"`
}

type vector struct {
	Mnemonic  string `json:"mnemonic"`
	SeedHex   string `json:"seedHex"`
	Network   string `json:"network"`
	CoinType  uint32 `json:"coinType"`
	Addresses []addr `json:"addresses"`
}

func must[T any](v T, err error) T {
	if err != nil {
		panic(err)
	}
	return v
}

func main() {
	mnemonics := []string{
		"abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about",
		"legal winner thank year wave sausage worth useful legal winner thank yellow",
		"abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon art",
	}
	nets := []struct {
		name   string
		params *chaincfg.Params
	}{
		{"mainnet", &chaincfg.MainNetParams},
		{"testnet", &chaincfg.TestNetParams},
		{"testnet2", &chaincfg.TestNet2Params},
		{"regtest", &chaincfg.RegressionNetParams},
	}
	const h = hdkeychain.HardenedKeyStart
	out := []vector{}
	for _, m := range mnemonics {
		if !bip39.IsMnemonicValid(m) {
			panic("invalid mnemonic")
		}
		seed := bip39.NewSeed(m, "") // empty passphrase, as walletsetup.go
		for _, n := range nets {
			master := must(hdkeychain.NewMaster(seed, n.params))
			acct := must(must(must(master.Derive(h + 86)).Derive(h + n.params.HDCoinType)).Derive(h + 0))
			v := vector{Mnemonic: m, SeedHex: hex.EncodeToString(seed), Network: n.name, CoinType: n.params.HDCoinType}
			for _, chain := range []uint32{0, 1} {
				branch := must(acct.Derive(chain))
				for _, i := range []uint32{0, 1, 2, 19, 1000} {
					k := must(branch.Derive(i))
					pub := must(k.ECPubKey())
					tapKey := txscript.ComputeTaprootKeyNoScript(pub)
					a := must(btcutil.NewAddressTaproot(schnorr.SerializePubKey(tapKey), n.params))
					script := must(txscript.PayToAddrScript(a))
					v.Addresses = append(v.Addresses, addr{
						Path:        "m/86'/" + itoa(n.params.HDCoinType) + "'/0'/" + itoa(chain) + "/" + itoa(i),
						Chain:       chain,
						Index:       i,
						Address:     a.EncodeAddress(),
						InternalKey: hex.EncodeToString(schnorr.SerializePubKey(pub)),
						ScriptHex:   hex.EncodeToString(script),
					})
				}
			}
			out = append(out, v)
		}
	}
	enc := json.NewEncoder(os.Stdout)
	enc.SetIndent("", "  ")
	if err := enc.Encode(out); err != nil {
		panic(err)
	}
}

func itoa(u uint32) string {
	b, _ := json.Marshal(u)
	return string(b)
}
