'use client';

/**
 * On-chain vault (AetherVault, UNAUDITED): the owner deploys it from their own browser wallet,
 * funds it, and can pause it or withdraw at any time. The agent wallet can only swap inside it
 * within the limits written into the contract. AetherPay never holds the keys or the funds.
 */
import { BRAND } from '@aetherpay/core/brand';
import {
  AETHER_VAULT_MAX_SEAL_SEC,
  aetherVaultAbi,
  aetherVaultBytecode,
} from '@aetherpay/contracts';
import { ExternalLink, Loader2 } from 'lucide-react';
import { useState } from 'react';
import {
  createPublicClient,
  createWalletClient,
  custom,
  erc20Abi,
  getAddress,
  isAddress,
  zeroAddress,
} from 'viem';
import { arbitrum, robinhood } from 'viem/chains';
import { switchChain, type Eip1193 } from '@/components/live-trading';
import { Button, Input, Label } from '@/components/ui';

export interface VenueProps {
  chainId: number;
  name: string;
  cashSymbol: string;
  cash: `0x${string}`;
  router: `0x${string}`;
  explorer: string;
  tokens: { symbol: string; address: `0x${string}`; feed: `0x${string}` }[];
  registered: `0x${string}` | null;
}

type Save = (chainId: number, txHash: string | null) => Promise<{ ok?: string; error?: string }>;

const micros = (usd: string) => {
  const n = Number(usd.replace(/[$,\s]/g, ''));
  if (!Number.isFinite(n) || n <= 0) throw new Error(`Enter a dollar amount, not "${usd}"`);
  return BigInt(Math.round(n * 1_000_000));
};

function wallet(): Eip1193 {
  const eth = (window as unknown as { ethereum?: Eip1193 }).ethereum;
  if (!eth) throw new Error('No browser wallet found. Install or unlock one (MetaMask, Rabby…).');
  return eth;
}

async function clients(chainId: number) {
  const eth = wallet();
  const [account] = (await eth.request({ method: 'eth_requestAccounts' })) as `0x${string}`[];
  if (!account) throw new Error('Connect a wallet account');
  await switchChain(eth, chainId);
  const chain = chainId === robinhood.id ? robinhood : arbitrum;
  const transport = custom(eth);
  return {
    account: getAddress(account),
    walletClient: createWalletClient({ chain, transport, account: getAddress(account) }),
    publicClient: createPublicClient({ chain, transport }),
  };
}

function errorText(e: unknown): string {
  const code = (e as { code?: number }).code;
  if (code === 4001) return 'You cancelled in the wallet.';
  const short = (e as { shortMessage?: string }).shortMessage;
  return short ?? (e instanceof Error ? e.message : 'Failed');
}

export function VaultContractPanel({
  venues,
  agent,
  defaults,
  save,
}: {
  venues: VenueProps[];
  agent: string | null;
  defaults: {
    maxBuyUsd: string;
    maxExposureUsd: string;
    agentMaySell: boolean;
    maxOracleAgeSec: number;
    /** The vault's seal end (unix seconds), written into the contract; 0 = not sealed. */
    sealUntilSec: number;
    /** AetherPay swap fee on agent swaps, or null for none. */
    fee: { recipient: `0x${string}`; bps: number } | null;
  };
  save: Save;
}) {
  return (
    <div className="space-y-4">
      <p className="rounded-md border border-[#fbbf24]/40 bg-[#fbbf24]/10 p-3 text-xs text-[#fde68a]">
        Unaudited contract. It has unit tests but no independent security audit yet; only deposit
        what you can afford to lose. You own it: you can pause it and withdraw everything at any
        time from the wallet that deployed it.
      </p>
      {venues.map((v) => (
        <VenueRow key={v.chainId} venue={v} agent={agent} defaults={defaults} save={save} />
      ))}
    </div>
  );
}

function VenueRow({
  venue,
  agent,
  defaults,
  save,
}: {
  venue: VenueProps;
  agent: string | null;
  defaults: {
    maxBuyUsd: string;
    maxExposureUsd: string;
    agentMaySell: boolean;
    maxOracleAgeSec: number;
    /** The vault's seal end (unix seconds), written into the contract; 0 = not sealed. */
    sealUntilSec: number;
    /** AetherPay swap fee on agent swaps, or null for none. */
    fee: { recipient: `0x${string}`; bps: number } | null;
  };
  save: Save;
}) {
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ ok?: string; error?: string }>({});
  const [agentAddr, setAgentAddr] = useState(agent ?? '');
  const [maxBuy, setMaxBuy] = useState(defaults.maxBuyUsd);
  const [maxExposure, setMaxExposure] = useState(defaults.maxExposureUsd);
  const [daily, setDaily] = useState(() => {
    const n = Number(defaults.maxBuyUsd) * 10;
    return Number.isFinite(n) && n > 0 ? String(n) : '1000';
  });
  const [slippage, setSlippage] = useState('1');
  const [lossPct, setLossPct] = useState('5');

  async function run(label: string, fn: () => Promise<{ ok?: string; error?: string }>) {
    setMsg({});
    setBusy(label);
    try {
      setMsg(await fn());
    } catch (e) {
      setMsg({ error: errorText(e) });
    } finally {
      setBusy(null);
    }
  }

  const deploy = () =>
    run('Deploying…', async () => {
      if (!isAddress(agentAddr)) throw new Error('Enter the agent wallet address (0x…)');
      const bps = Math.round(Number(slippage) * 100);
      if (!Number.isFinite(bps) || bps < 1 || bps > 1000)
        throw new Error('Slippage: between 0.01% and 10%');
      const lossBps = Math.round(Number(lossPct) * 100);
      if (!Number.isFinite(lossBps) || lossBps < 0 || lossBps > 10_000)
        throw new Error('Daily loss limit: between 0% (off) and 100%');
      if (venue.tokens.length === 0) throw new Error('None of this vault’s markets trade here');
      const now = Math.floor(Date.now() / 1000);
      const sealUntil =
        defaults.sealUntilSec > now + 60
          ? Math.min(defaults.sealUntilSec, now + AETHER_VAULT_MAX_SEAL_SEC - 3600)
          : 0;
      const { walletClient, publicClient } = await clients(venue.chainId);
      setBusy('Confirm the deployment in your wallet…');
      const hash = await walletClient.deployContract({
        abi: aetherVaultAbi,
        bytecode: aetherVaultBytecode,
        args: [
          getAddress(agentAddr),
          venue.router,
          venue.cash,
          {
            maxBuy: micros(maxBuy),
            maxExposure: micros(maxExposure),
            maxDailyVolume: micros(daily),
            maxSlippageBps: bps,
            agentMaySell: defaults.agentMaySell,
            maxDailyLossBps: lossBps,
          },
          venue.tokens.map((t) => t.address),
          venue.tokens.map((t) => t.feed),
          venue.tokens.map(() => defaults.maxOracleAgeSec),
          BigInt(sealUntil),
          defaults.fee?.recipient ?? zeroAddress,
          defaults.fee?.bps ?? 0,
        ],
      });
      setBusy('Waiting for the deployment to be mined…');
      const r = await publicClient.waitForTransactionReceipt({ hash, timeout: 180_000 });
      if (r.status !== 'success') throw new Error('The deployment failed on chain');
      setBusy('Verifying the contract…');
      return save(venue.chainId, hash);
    });

  const pause = (addr: `0x${string}`) =>
    run('Pausing…', async () => {
      const { walletClient, publicClient } = await clients(venue.chainId);
      const hash = await walletClient.writeContract({
        address: addr,
        abi: aetherVaultAbi,
        functionName: 'pause',
      });
      await publicClient.waitForTransactionReceipt({ hash, timeout: 180_000 });
      return { ok: 'Trading paused on chain. Only you can resume it.' };
    });

  const unpause = (addr: `0x${string}`) =>
    run('Resuming…', async () => {
      const { walletClient, publicClient } = await clients(venue.chainId);
      const hash = await walletClient.writeContract({
        address: addr,
        abi: aetherVaultAbi,
        functionName: 'unpause',
      });
      await publicClient.waitForTransactionReceipt({ hash, timeout: 180_000 });
      return { ok: 'Trading resumed.' };
    });

  const withdrawAll = (addr: `0x${string}`) =>
    run('Withdrawing…', async () => {
      const { account, walletClient, publicClient } = await clients(venue.chainId);
      const tokens = [venue.cash, ...venue.tokens.map((t) => t.address)];
      let sent = 0;
      for (const token of tokens) {
        const bal = await publicClient.readContract({
          address: token,
          abi: erc20Abi,
          functionName: 'balanceOf',
          args: [addr],
        });
        if (bal === 0n) continue;
        setBusy(
          `Withdrawing ${token === venue.cash ? venue.cashSymbol : (venue.tokens.find((t) => t.address === token)?.symbol ?? 'token')}…`,
        );
        const hash = await walletClient.writeContract({
          address: addr,
          abi: aetherVaultAbi,
          functionName: 'withdraw',
          args: [token, bal, account],
        });
        await publicClient.waitForTransactionReceipt({ hash, timeout: 180_000 });
        sent++;
      }
      return {
        ok: sent ? `Withdrew ${String(sent)} token(s) to ${account}.` : 'The vault is empty.',
      };
    });

  return (
    <div className="rounded-lg border p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="font-semibold">
          {venue.name}{' '}
          <span className="text-xs text-muted-foreground">· funded in {venue.cashSymbol}</span>
        </p>
        <p className="text-xs text-muted-foreground">
          Trades: {venue.tokens.map((t) => t.symbol).join(', ') || 'none of this vault’s markets'}
        </p>
      </div>
      {venue.registered ? (
        <div className="mt-3 space-y-3 text-sm">
          <p>
            Contract{' '}
            <a
              className="inline-flex items-center gap-1 font-mono text-primary hover:underline"
              href={`${venue.explorer}/address/${venue.registered}`}
              target="_blank"
              rel="noreferrer"
            >
              {venue.registered}
              <ExternalLink className="size-3" aria-hidden />
            </a>
          </p>
          <p className="text-xs text-muted-foreground">
            Fund it by sending {venue.cashSymbol} on {venue.name} to this address. LIVE orders on
            this chain swap inside it and the fills stay in it.
          </p>
          <div className="flex flex-wrap gap-2">
            <Button
              size="sm"
              variant="outline"
              disabled={busy !== null}
              onClick={() => void pause(venue.registered as `0x${string}`)}
            >
              Pause trading
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={busy !== null}
              onClick={() => void unpause(venue.registered as `0x${string}`)}
            >
              Resume
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={busy !== null}
              onClick={() => void withdrawAll(venue.registered as `0x${string}`)}
            >
              Withdraw everything to my wallet
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={busy !== null}
              onClick={() => void run('Unlinking…', () => save(venue.chainId, null))}
            >
              Unlink
            </Button>
          </div>
        </div>
      ) : (
        <div className="mt-3 space-y-3">
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5 sm:col-span-2">
              <Label htmlFor={`agent-${String(venue.chainId)}`}>
                Agent wallet (may trade, never withdraw)
              </Label>
              <Input
                id={`agent-${String(venue.chainId)}`}
                value={agentAddr}
                onChange={(e) => {
                  setAgentAddr(e.target.value.trim());
                }}
                placeholder="0x…"
              />
            </div>
            <Field
              id={`buy-${String(venue.chainId)}`}
              label="Largest buy (USD)"
              value={maxBuy}
              set={setMaxBuy}
            />
            <Field
              id={`exp-${String(venue.chainId)}`}
              label="Most held at once (USD)"
              value={maxExposure}
              set={setMaxExposure}
            />
            <Field
              id={`day-${String(venue.chainId)}`}
              label="Daily trading volume cap (USD)"
              value={daily}
              set={setDaily}
            />
            <Field
              id={`slip-${String(venue.chainId)}`}
              label="Worst fill vs Chainlink (%)"
              value={slippage}
              set={setSlippage}
            />
            <Field
              id={`loss-${String(venue.chainId)}`}
              label="Daily loss limit: stop buying at −% (0 = off)"
              value={lossPct}
              set={setLossPct}
            />
          </div>
          <p className="text-xs text-muted-foreground">
            Defaults come from this vault&apos;s rules. Your wallet deploys and owns the contract
            and pays the gas (ETH on {venue.name}).
            {defaults.sealUntilSec * 1000 > Date.now()
              ? ` The contract is sealed like this vault, until ${new Date(defaults.sealUntilSec * 1000).toUTCString().slice(5, 22)} UTC: until then its limits can only get stricter. Withdrawing always works.`
              : ''}
            {defaults.fee
              ? ` Agent swaps pay a ${(defaults.fee.bps / 100).toFixed(2)}% ${BRAND} fee, written into the contract.`
              : ''}
          </p>
          <Button size="sm" disabled={busy !== null} onClick={() => void deploy()}>
            Deploy on {venue.name}
          </Button>
        </div>
      )}
      {busy ? (
        <p className="mt-2 flex items-center gap-1.5 text-sm text-muted-foreground">
          <Loader2 className="size-3.5 animate-spin" aria-hidden />
          {busy}
        </p>
      ) : null}
      {msg.ok ? <p className="mt-2 text-sm text-good">{msg.ok}</p> : null}
      {msg.error ? (
        <p role="alert" className="mt-2 text-sm text-critical">
          {msg.error}
        </p>
      ) : null}
    </div>
  );
}

function Field({
  id,
  label,
  value,
  set,
}: {
  id: string;
  label: string;
  value: string;
  set: (v: string) => void;
}) {
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id}>{label}</Label>
      <Input
        id={id}
        value={value}
        inputMode="decimal"
        onChange={(e) => {
          set(e.target.value);
        }}
      />
    </div>
  );
}
