export type WalletErrorCode =
  | 'invalid_mnemonic'
  | 'invalid_amount'
  | 'invalid_address'
  | 'invalid_path'
  | 'invalid_utxo'
  | 'invalid_fee_rate'
  | 'dust_output'
  | 'insufficient_funds'
  | 'no_recipients'
  | 'key_mismatch'
  | 'invalid_transaction'
  | 'wallet_wiped';

/** Every error wallet-core throws. Messages never contain keys, seeds or mnemonics. */
export class WalletError extends Error {
  override readonly name = 'WalletError';
  constructor(
    readonly code: WalletErrorCode,
    message: string,
    readonly details?: Readonly<Record<string, string | number>>,
  ) {
    super(message);
  }
}
