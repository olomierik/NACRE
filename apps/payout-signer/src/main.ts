import { WalletAccount } from '@nacre/wallet-core';
import { createApiClient } from './client.js';
import { parseSignerEnv } from './env.js';
import { openJournal } from './journal.js';
import { runOnce, type SignerDeps } from './run.js';
import { hotWalletAddresses } from './sign.js';

/**
 * The payout signer process: polls the API for approved batches and pays them from the hot
 * wallet. Run it on its own host or container with no inbound ports. Logs never contain the
 * mnemonic or keys: only batch ids, txids and amounts.
 */
const log = (msg: string, fields: Record<string, string> = {}) => {
  process.stdout.write(`${JSON.stringify({ time: new Date().toISOString(), msg, ...fields })}\n`);
};

function main(): void {
  const env = parseSignerEnv();
  const account = WalletAccount.fromMnemonic(env.mnemonic, env.PEARL_NETWORK);
  const deps: SignerDeps = {
    api: createApiClient({ baseUrl: env.SIGNER_API_URL, token: env.SIGNER_API_TOKEN }),
    account,
    network: env.PEARL_NETWORK,
    publicKey: new Uint8Array(Buffer.from(env.SIGNER_BATCH_PUBLIC_KEY, 'base64')),
    caps: {
      maxPayoutGrains: env.SIGNER_MAX_PAYOUT_PRL,
      maxBatchGrains: env.SIGNER_MAX_BATCH_PRL,
      maxDailyGrains: env.SIGNER_MAX_DAILY_PRL,
    },
    maxFeeRate: env.SIGNER_MAX_FEE_RATE,
    journal: openJournal(env.SIGNER_STATE_DIR),
    log,
  };
  const { receive, change } = hotWalletAddresses(account);
  // Public addresses only: fund the first; give both to the API as PAYOUT_HOT_WALLET_ADDRESSES.
  log('payout signer started', {
    network: env.PEARL_NETWORK,
    fundAddress: receive.address,
    changeAddress: change.address,
  });

  let stopping = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const tick = async () => {
    try {
      // Drain everything waiting before sleeping.
      while (!stopping && (await runOnce(deps)) !== 'idle');
    } catch (err) {
      log('poll failed', { error: err instanceof Error ? err.message : String(err) });
    }
    if (!stopping) timer = setTimeout(() => void tick(), env.SIGNER_POLL_MS);
  };
  const stop = () => {
    stopping = true;
    if (timer) clearTimeout(timer);
    account.wipe();
    log('payout signer stopped');
  };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  void tick();
}

try {
  main();
} catch (err) {
  process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(1);
}
