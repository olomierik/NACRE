// Package walletcheck verifies transactions signed by the Nacre wallet
// (packages/wallet-core) with Pearl's own consensus code. It lives in the pool's Go
// module because that module already pins pearld's packages; the wallet itself is
// TypeScript and has no Go toolchain.
package walletcheck
