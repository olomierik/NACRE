'use client';

/**
 * Trade vault controls: PAPER/LIVE switch, trading bot settings, and signing a pending
 * LIVE swap with the browser wallet (when it is the vault wallet). Keys never leave the
 * wallet: the page only asks the wallet to send the exact transactions the server built.
 */
import type { StrategyInfo } from '@aetherpay/core';
import { Loader2 } from 'lucide-react';
import { useActionState, useState } from 'react';
import type { ActionState } from '@/actions/state';
import { Button, FormMessage, Input, Label, Select } from '@/components/ui';

type Action = (prev: ActionState, form: FormData) => Promise<ActionState>;

export function ModeForm({
  action,
  mode,
  wallet,
  liveSymbols,
}: {
  action: Action;
  mode: 'paper' | 'live';
  wallet: string | null;
  liveSymbols: string[];
}) {
  const [state, formAction, pending] = useActionState(action, {});
  const [target, setTarget] = useState<'PAPER' | 'LIVE'>(mode === 'live' ? 'PAPER' : 'LIVE');
  return (
    <form action={formAction} className="space-y-4">
      <div
        className="inline-flex rounded-lg border p-1"
        role="radiogroup"
        aria-label="Trading mode"
      >
        {(['PAPER', 'LIVE'] as const).map((m) => {
          const current = (mode === 'live' ? 'LIVE' : 'PAPER') === m;
          return (
            <span
              key={m}
              className={`rounded-md px-4 py-1.5 text-sm font-semibold ${
                current
                  ? m === 'LIVE'
                    ? 'bg-[#f87171]/20 text-[#fca5a5]'
                    : 'bg-primary/15 text-primary'
                  : 'text-muted-foreground'
              }`}
            >
              {m}
              {current ? ' · on' : ''}
            </span>
          );
        })}
      </div>
      <input type="hidden" name="mode" value={target} />
      {mode === 'paper' ? (
        <>
          <p className="text-sm text-muted-foreground">
            LIVE makes real Uniswap swaps: crypto with USDC on Arbitrum, stock tokens with USDG on
            Robinhood Chain ({liveSymbols.join(', ')}). Every order still passes the sealed rules
            first; the agent&apos;s own wallet signs each swap, and the fill is recorded from the
            chain. Other markets stay refused in LIVE. Robinhood stock tokens are not offered to US
            persons; check you are eligible where you live.
          </p>
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="wallet">Agent wallet (same address on both chains)</Label>
              <Input
                id="wallet"
                name="wallet"
                placeholder="0x…"
                defaultValue={wallet ?? ''}
                required
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="budget">Dollar budget for the rules</Label>
              <Input id="budget" name="budget" placeholder="500" inputMode="decimal" required />
            </div>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="confirm">Type LIVE to confirm real funds will move</Label>
            <Input id="confirm" name="confirm" autoComplete="off" required />
          </div>
          <p className="text-xs text-muted-foreground">
            We check the wallet holds at least the budget in USDC on Arbitrum plus USDG on Robinhood
            Chain, and each swap is refused if that chain&apos;s balance cannot cover it. The wallet
            also needs a little ETH on each chain for gas. Not investment advice; trading can lose
            money.
          </p>
          <Button
            disabled={pending}
            onClick={() => {
              setTarget('LIVE');
            }}
            className="bg-[#f87171] text-[#04060c] hover:bg-[#fca5a5]"
          >
            {pending ? 'Checking…' : 'Switch to LIVE'}
          </Button>
        </>
      ) : (
        <>
          <p className="text-sm text-muted-foreground">
            LIVE with wallet <span className="font-mono">{wallet}</span>. Switching back to PAPER
            stops new swaps at once; tokens already bought stay in that wallet.
          </p>
          <Button
            variant="outline"
            disabled={pending}
            onClick={() => {
              setTarget('PAPER');
            }}
          >
            {pending ? 'Switching…' : 'Switch to PAPER'}
          </Button>
        </>
      )}
      <FormMessage state={state} />
    </form>
  );
}

export function BotForm({
  action,
  strategies,
  markets,
  current,
}: {
  action: Action;
  strategies: StrategyInfo[];
  markets: { symbol: string; name: string }[];
  current: {
    strategy: string;
    params: Record<string, number>;
    symbol: string;
    orderUsd: string;
    enabled: boolean;
  } | null;
}) {
  const [state, formAction, pending] = useActionState(action, {});
  const [strategy, setStrategy] = useState(current?.strategy ?? 'sma_cross');
  const info = strategies.find((s) => s.id === strategy);
  return (
    <form action={formAction} className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-3">
        <div className="space-y-1.5">
          <Label htmlFor="strategy">Strategy</Label>
          <Select
            id="strategy"
            name="strategy"
            value={strategy}
            onChange={(e) => {
              setStrategy(e.target.value);
            }}
          >
            {strategies
              .filter((s) => s.id !== 'buy_hold')
              .map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
          </Select>
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="symbol">Market</Label>
          <Select id="symbol" name="symbol" defaultValue={current?.symbol ?? 'BTC'}>
            {markets.map((m) => (
              <option key={m.symbol} value={m.symbol}>
                {m.symbol} · {m.name}
              </option>
            ))}
          </Select>
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="orderUsd">USD per buy</Label>
          <Input
            id="orderUsd"
            name="orderUsd"
            defaultValue={current?.orderUsd ?? '100'}
            inputMode="decimal"
          />
        </div>
      </div>
      {info ? (
        <div className="space-y-2">
          <p className="text-xs text-muted-foreground">
            {info.summary} <span className="opacity-80">({info.source})</span>
          </p>
          <div className="flex flex-wrap gap-3">
            {Object.entries(info.params).map(([k, spec]) => (
              <div key={`${strategy}-${k}`} className="space-y-1.5">
                <Label htmlFor={`p_${k}`}>{spec.label}</Label>
                <Input
                  id={`p_${k}`}
                  name={`p_${k}`}
                  type="number"
                  min={spec.min}
                  max={spec.max}
                  defaultValue={
                    current?.strategy === strategy
                      ? (current.params[k] ?? spec.default)
                      : spec.default
                  }
                  className="w-32"
                />
              </div>
            ))}
          </div>
        </div>
      ) : null}
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" name="enabled" defaultChecked={current?.enabled ?? false} />
        Run the bot (checks the signal every 5 minutes while the vault is sealed)
      </label>
      <Button disabled={pending}>{pending ? 'Saving…' : 'Save bot'}</Button>
      <FormMessage state={state} />
    </form>
  );
}

export interface Eip1193 {
  request(args: { method: string; params?: unknown[] }): Promise<unknown>;
}

interface PendingTx {
  to: string;
  data: string;
  description: string;
}

/** Wallet parameters for the LIVE chains (wallet_addEthereumChain, EIP-3085). */
const CHAINS: Record<number, { name: string; rpc: string; explorer: string }> = {
  42161: {
    name: 'Arbitrum One',
    rpc: 'https://arb1.arbitrum.io/rpc',
    explorer: 'https://arbiscan.io',
  },
  4663: {
    name: 'Robinhood Chain',
    rpc: 'https://rpc.mainnet.chain.robinhood.com',
    explorer: 'https://robinhoodchain.blockscout.com',
  },
};

export async function switchChain(eth: Eip1193, chainId: number) {
  const hex = `0x${chainId.toString(16)}`;
  const c = CHAINS[chainId];
  try {
    await eth.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: hex }] });
  } catch (e) {
    // 4902: the wallet does not know this chain yet.
    if ((e as { code?: number }).code !== 4902 || !c) throw e;
    await eth.request({
      method: 'wallet_addEthereumChain',
      params: [
        {
          chainId: hex,
          chainName: c.name,
          nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 },
          rpcUrls: [c.rpc],
          blockExplorerUrls: [c.explorer],
        },
      ],
    });
  }
}

async function waitForReceipt(p: Eip1193, hash: string): Promise<boolean> {
  for (let i = 0; i < 90; i++) {
    const r = (await p.request({ method: 'eth_getTransactionReceipt', params: [hash] })) as {
      status?: string;
    } | null;
    if (r?.status) return r.status === '0x1';
    await new Promise((res) => setTimeout(res, 2000));
  }
  throw new Error('The transaction was not mined in 3 minutes');
}

/** Sends the pending order's transactions from the browser wallet, then confirms the swap. */
export function LiveSigner({
  wallet,
  chainId,
  transactions,
  confirm,
}: {
  wallet: string;
  chainId: number;
  transactions: PendingTx[];
  confirm: (txHash: string) => Promise<{ ok?: string; error?: string }>;
}) {
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ ok?: string; error?: string }>({});
  async function run() {
    setMsg({});
    const eth = (window as unknown as { ethereum?: Eip1193 }).ethereum;
    if (!eth) {
      setMsg({ error: 'No browser wallet found. Sign with the agent instead.' });
      return;
    }
    try {
      setBusy('Connecting wallet…');
      const [account] = (await eth.request({ method: 'eth_requestAccounts' })) as string[];
      if (account?.toLowerCase() !== wallet.toLowerCase()) {
        throw new Error(
          `Switch your wallet to the vault wallet ${wallet.slice(0, 6)}…${wallet.slice(-4)}`,
        );
      }
      try {
        await switchChain(eth, chainId);
      } catch {
        throw new Error(
          `Switch your wallet to ${CHAINS[chainId]?.name ?? `chain ${String(chainId)}`}`,
        );
      }
      let last = '';
      for (const [i, tx] of transactions.entries()) {
        setBusy(`Step ${String(i + 1)} of ${String(transactions.length)}: ${tx.description}`);
        last = (await eth.request({
          method: 'eth_sendTransaction',
          params: [{ from: account, to: tx.to, data: tx.data, value: '0x0' }],
        })) as string;
        if (!(await waitForReceipt(eth, last))) throw new Error('The transaction failed on chain');
      }
      setBusy('Recording the fill…');
      setMsg(await confirm(last));
    } catch (e) {
      const code = (e as { code?: number }).code;
      setMsg({
        error:
          code === 4001
            ? 'You cancelled in the wallet.'
            : e instanceof Error
              ? e.message
              : 'Failed',
      });
    } finally {
      setBusy(null);
    }
  }
  return (
    <div className="space-y-2">
      <Button size="sm" onClick={() => void run()} disabled={busy !== null}>
        {busy ? <Loader2 className="mr-1.5 size-3.5 animate-spin" aria-hidden /> : null}
        {busy ?? 'Sign with connected wallet'}
      </Button>
      {msg.ok ? <p className="text-sm text-good">{msg.ok}</p> : null}
      {msg.error ? (
        <p role="alert" className="text-sm text-critical">
          {msg.error}
        </p>
      ) : null}
    </div>
  );
}
