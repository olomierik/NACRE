# @nacre/wallet-core

Non-custodial Pearl (PRL) wallet library: recovery phrases, BIP-86 keys, addresses,
transaction building and signing. Pure TypeScript with no network calls and no logging.
Keys never leave the caller's device. Compatible with Pearl's official wallet; see
`docs/DECISIONS.md` ("Wallet library (M8)") for sources.

```ts
import { CHANGE, RECEIVE, WalletAccount, createMnemonic, parsePrl, planTransaction } from '@nacre/wallet-core';

const phrase = createMnemonic();                         // show once, have the user confirm it
const account = WalletAccount.fromMnemonic(phrase, 'mainnet');
const receive = account.address(RECEIVE, 0).address;     // prl1p…

// utxos from POST /wallet/utxos (map each to the chain/index that derived its address),
// feeRate from GET /wallet/fee-estimate
const plan = planTransaction({
  network: 'mainnet', utxos, feeRate,
  recipients: [{ address: 'prl1p…', grains: parsePrl('12.5') }],
  change: { ...account.address(CHANGE, nextChange), chain: CHANGE },
});
const { hex } = account.signTransaction(plan);           // POST /wallet/broadcast { rawTxHex: hex }
account.wipe();                                          // on lock
```

Test vectors in `test/vectors/` come from Pearl's own code; see `tools/pearl-go/README.md`.
