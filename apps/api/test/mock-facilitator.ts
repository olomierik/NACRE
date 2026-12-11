/**
 * In-process x402 facilitator for tests (copied from @aetherpay/server tests): really
 * checks EIP-3009 signatures with viem, amount, recipient, time window and nonce replay.
 */
import type { FacilitatorClient } from '@x402/core/server';
import type {
  PaymentPayload,
  PaymentRequirements,
  SettleResponse,
  SupportedResponse,
  VerifyResponse,
} from '@x402/core/types';
import { authorizationTypes } from '@x402/evm';
import { getAddress, recoverTypedDataAddress } from 'viem';

export const NETWORK = 'eip155:84532' as const;
export const PAY_TO = '0x2222222222222222222222222222222222222222';

interface Auth {
  from: `0x${string}`;
  to: `0x${string}`;
  value: string;
  validAfter: string;
  validBefore: string;
  nonce: `0x${string}`;
}

export class MockFacilitator implements FacilitatorClient {
  constructor(private readonly networks: `${string}:${string}`[] = [NETWORK]) {}

  readonly usedNonces = new Set<string>();
  readonly calls = { verify: 0, settle: 0 };
  settled: Array<{ from: string; to: string; value: string; tx: string }> = [];

  getSupported(): Promise<SupportedResponse> {
    return Promise.resolve({
      kinds: this.networks.map((network) => ({ x402Version: 2, scheme: 'exact', network })),
      extensions: [],
      signers: { 'eip155:*': ['0x0000000000000000000000000000000000000fac'] },
    });
  }

  async verify(payload: PaymentPayload, reqs: PaymentRequirements): Promise<VerifyResponse> {
    this.calls.verify++;
    const problem = await this.check(payload, reqs);
    if (problem) return { isValid: false, invalidReason: problem };
    const auth = (payload.payload as { authorization: Auth }).authorization;
    return { isValid: true, payer: auth.from };
  }

  async settle(payload: PaymentPayload, reqs: PaymentRequirements): Promise<SettleResponse> {
    this.calls.settle++;
    const problem = await this.check(payload, reqs);
    const auth = (payload.payload as { authorization: Auth }).authorization;
    if (problem) {
      return {
        success: false,
        errorReason: problem,
        transaction: '',
        network: reqs.network,
        payer: auth.from,
      };
    }
    this.usedNonces.add(auth.nonce);
    const tx = `0x${(this.settled.length + 1).toString(16).padStart(64, '0')}`;
    this.settled.push({ from: auth.from, to: auth.to, value: auth.value, tx });
    return { success: true, transaction: tx, network: reqs.network, payer: auth.from };
  }

  private async check(
    payload: PaymentPayload,
    reqs: PaymentRequirements,
  ): Promise<string | undefined> {
    const p = payload.payload as { signature?: `0x${string}`; authorization?: Auth };
    if (!p.signature || !p.authorization) return 'invalid_payload';
    const auth = p.authorization;
    if (this.usedNonces.has(auth.nonce)) return 'nonce_already_used';
    if (getAddress(auth.to) !== getAddress(reqs.payTo)) return 'wrong_recipient';
    if (BigInt(auth.value) < BigInt(reqs.amount)) return 'insufficient_amount';
    const now = BigInt(Math.floor(Date.now() / 1000));
    if (BigInt(auth.validBefore) <= now || BigInt(auth.validAfter) > now) return 'expired';
    const extra = reqs.extra as { name?: string; version?: string };
    const signer = await recoverTypedDataAddress({
      domain: {
        name: extra.name ?? '',
        version: extra.version ?? '',
        chainId: Number(reqs.network.split(':')[1]),
        verifyingContract: reqs.asset as `0x${string}`,
      },
      types: authorizationTypes,
      primaryType: 'TransferWithAuthorization',
      message: {
        from: auth.from,
        to: auth.to,
        value: BigInt(auth.value),
        validAfter: BigInt(auth.validAfter),
        validBefore: BigInt(auth.validBefore),
        nonce: auth.nonce,
      },
      signature: p.signature,
    });
    if (getAddress(signer) !== getAddress(auth.from)) return 'invalid_signature';
    return undefined;
  }
}
