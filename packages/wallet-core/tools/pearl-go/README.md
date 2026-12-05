# Pearl reference tools for wallet-core test vectors

These Go programs use Pearl's **own** packages (not ours) to produce and check the
fixtures in `test/vectors/`. They must be built inside a checkout of
[pearl-research-labs/pearl](https://github.com/pearl-research-labs/pearl) at commit
`88b0d21d078979265b869a3397c9ece76defcb08` (Go 1.26, Rust for the zk-pow cgo build):

```bash
git clone https://github.com/pearl-research-labs/pearl && cd pearl
git checkout 88b0d21d078979265b869a3397c9ece76defcb08
cp -r <nacre>/packages/wallet-core/tools/pearl-go/* .
go run -tags xmss,zkpow ./nacrevectors > pearl-bip86-raw.json
go run -tags xmss,zkpow ./nacreverify < <nacre>/packages/wallet-core/test/vectors/signed-tx.json
```

- `nacrevectors`: BIP-39 → BIP-32 → `m/86'/coin'/0'/{0,1}/i` → Taproot address, for every
  network, exactly as Oyster derives them (`wallet/waddrmgr/address.go`).
- `nacreverify`: runs `blockchain.CheckTransactionSanity` and the script engine with
  `StandardVerifyFlags` on every input of a signed transaction.
