# Networks (CAIP-2)

Privex Labs names every chain by its [CAIP-2](https://chainagnostic.org/CAIPs/caip-2)
id, the same ids x402 v2 uses on the wire. Wherever a network is accepted you can also
use a short slug, which is turned into the CAIP-2 id at startup.

| Network          | Slug               | CAIP-2                                    | USDC          |                  |
| ---------------- | ------------------ | ----------------------------------------- | ------------- | ---------------- |
| Base             | `base`             | `eip155:8453`                             | `0x8335…2913` | mainnet          |
| Base Sepolia     | `base-sepolia`     | `eip155:84532`                            | `0x036C…CF7e` | testnet, default |
| Arbitrum One     | `arbitrum`         | `eip155:42161`                            | `0xaf88…5831` | mainnet          |
| Arbitrum Sepolia | `arbitrum-sepolia` | `eip155:421614`                           | `0x75fa…AA4d` | testnet          |
| Polygon PoS      | `polygon`          | `eip155:137`                              | `0x3c49…3359` | mainnet          |
| Polygon Amoy     | `polygon-amoy`     | `eip155:80002`                            | `0x41E9…7582` | testnet          |
| Solana           | `solana`           | `solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp` | `EPjF…Dt1v`   | mainnet          |
| Solana Devnet    | `solana-devnet`    | `solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1` | `4zMM…ncDU`   | testnet          |

The full addresses, decimals, EIP-712 domain data and block explorer links are in
`packages/core/src/chains.ts` (`CHAINS`). Import it from `@aetherpay/core/chains`, which
is safe to use in the browser.

## Wildcards

Policies and agent preferences accept patterns: `eip155:*` matches every EVM chain and
`solana:*` every Solana cluster. Use exact ids where the amount of money matters.

## Signing

- **EVM** payments use x402's `exact` scheme with EIP-3009 `transferWithAuthorization`.
  The agent signs typed data, and the facilitator submits it and pays the gas. The agent
  needs USDC, not ETH.
- **Solana** payments use x402's `exact` SVM scheme: a partially signed SPL transfer that
  the facilitator co-signs as fee payer.

## Adding a chain

Add an entry to `CHAINS` (CAIP-2 id, slug, USDC address and decimals, EIP-712 name and
version for EVM, explorer URL). Make sure at least one facilitator you use supports it.
The router only sends a payment to a facilitator whose `/supported` lists that network.
