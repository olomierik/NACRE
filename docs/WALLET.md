# Nacre Wallet — spec and security requirements

## Principles
1. **Non-custodial.** The user alone holds the keys. Nacre servers never receive a seed
   phrase, private key, or xprv — not even encrypted.
2. **Boring, audited crypto.** `@scure/bip39`, `@scure/bip32`, `@noble/curves`,
   `@noble/hashes`, `@scure/base` (bech32/bech32m), `@scure/btc-signer` only if Pearl tx
   format is compatible (VERIFY). No hand-written cryptographic primitives.
3. **Mistake-proof UX.** Most losses come from user mistakes, not hackers: wrong network,
   fake tokens, address poisoning, clipboard hijacking.

## VERIFY before writing `packages/wallet-core` (stop and ask if unclear)
Sources disagree publicly, so confirm from the official Pearl GitHub repo (wallet code,
chaincfg/params) and record findings with links in `docs/DECISIONS.md`:
1. **Signature scheme**: Schnorr/Taproot (secp256k1) as in Bitcoin, or something else
   (one third-party guide claims XMSS)? This decides the whole library.
2. **Address format**: bech32m with HRP `prl`, Taproot-only (`prl1p…`)? Any other types?
   *Answered:* Taproot (`prl1p…`) and P2MR (`prl1z…`). Since 2026-12-05 the wallet receives on
   P2MR (quantum-resistant at rest); see DECISIONS.md, "Wallet quantum exposure".
3. **Derivation**: Does the official wallet use BIP39 + BIP32/BIP86-style paths? Which
   coin type / path? We must be compatible so users can restore in the official wallet.
4. **Transaction format & sighash**: same as Bitcoin segwit v1? Any Pearl-specific fields?
5. **Units**: 1 PRL = 10^8 grains? Dust limit? Min relay fee?
6. **Network params** for mainnet / testnet / regtest.
If the scheme is not secp256k1/Taproot, re-plan the library with me before coding.

## Features
**Phase 2 (web, inside dashboard)**
- Create wallet: generate 12/24-word BIP39 mnemonic (VERIFY standard), show once, force
  user to confirm 3 random words before continuing.
- Import wallet from mnemonic.
- Lock with a password; encrypted vault stored locally (IndexedDB).
- Receive: show next unused address + QR + copy button; label "Pearl (PRL) native network
  only".
- Send: address input, amount (PRL + approximate USD), fee options (slow/normal/fast from
  `/wallet/fee-estimate`), review screen, sign locally, broadcast via `/wallet/broadcast`.
- Balance and history (from `/wallet/utxos` and `/wallet/history`), confirmations.
- Address book with labels.
- Miner integration: "Use my Nacre wallet as payout address" (sends only the public
  address to the API).
- Auto-lock after 5 min inactivity; re-enter password to send.

**Phase 4 (mobile, Expo)** — `apps/mobile`, built in M14
- Same `wallet-core` and `wallet-app` (vault format, session, guards, scan) as the web.
- Vault in `expo-secure-store` (Keychain / Keystore), device-only; biometric unlock with a
  key kept behind Face ID / Touch ID / fingerprint, password always available (see
  "Vault encryption (mobile)").
- Auto-lock after 5 min inactivity and after 60 s in the background; screenshots blocked
  while a recovery phrase is on screen.
- Optional PRL ↔ WPRL/USDT conversion via licensed third-party provider (VERIFY bridge
  and legal).

## Vault encryption (web)
- Key derivation: password → scrypt (N=2^17, r=8, p=1) or Argon2id (WASM) with random
  16-byte salt → 32-byte key.
- Encrypt mnemonic with AES-256-GCM (`@noble/ciphers`; until M14 WebCrypto, same format),
  random 12-byte IV.
- Store `{version, kdf, kdfParams, salt, iv, ciphertext}` in IndexedDB.
- Decrypted mnemonic/keys exist in memory only while unlocked; zero buffers on lock where
  possible; never in React state that could be serialised, never in localStorage, never
  in URLs, logs, Sentry, analytics.

## Vault encryption (mobile)
- The same encrypted record as the web (`packages/wallet-app/src/vault.ts`), stored in
  `expo-secure-store` with `WHEN_UNLOCKED_THIS_DEVICE_ONLY`.
- Biometric unlock: the 32-byte key the password derives is stored in a separate
  secure-store item with `requireAuthentication: true` (iOS `biometryCurrentSet`, Android
  Keystore user authentication) and `WHEN_PASSCODE_SET_THIS_DEVICE_ONLY`. A biometric change
  invalidates it; the app then turns biometrics off and asks for the password.
- Settings that are not secret (address book, limit) are a JSON file in the app's private
  documents folder. Android backups are disabled.

## Mistake-proofing rules (must implement)
1. Validate address checksum and HRP; reject anything not a valid mainnet PRL address
   with a specific message: "This looks like an Ethereum address (0x…). Pearl uses
   addresses starting with prl1…". Detect and name common wrong formats (0x, bc1, T…,
   Solana base58).
2. Warn that WPRL (Ethereum) and other "PRL" tickers (e.g. Perle on Solana, Oyster
   Pearl) are not native Pearl.
3. Address-poisoning guard: when the pasted address matches the first+last 4 chars of an
   address in history but differs in the middle, show a red warning.
4. Clipboard check: after paste, show the full address with middle characters highlighted
   for visual comparison.
5. Large send (> 25% of balance or > user-set limit) → extra confirmation.
6. Fee sanity: block fees > 10% of amount unless user confirms.
7. Testnet wallets visually distinct (orange banner) and cannot use mainnet addresses.

## Web security requirements for wallet pages
- Served from the same origin but on a route with a strict CSP: `script-src 'self'`,
  no inline scripts, no third-party scripts/analytics/chat widgets.
- Subresource Integrity on any static assets from CDNs (prefer none).
- Dependencies for `wallet-core` pinned to exact versions; lockfile committed;
  `pnpm audit` in CI.
- No browser extensions APIs, no `eval`, no dynamic imports from remote URLs.

## Testing
- Test vectors: mnemonic → seed → keys → addresses, compared with the official Pearl wallet
  output (generate vectors with `prlwallet` on regtest and commit them).
- Round-trip: build tx in `wallet-core`, broadcast on regtest node, confirm accepted.
- Property tests for amount parsing (no float rounding errors).
- Before mobile launch: independent external security audit of `wallet-core` and wallet UI.
