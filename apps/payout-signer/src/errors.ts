/**
 * A batch the signer will not sign. Reported to the API as `refused`, which fails the batch
 * and gives the miners their balance back. Messages never contain keys or the mnemonic.
 */
export class SignerRefusal extends Error {
  override readonly name = 'SignerRefusal';
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}
