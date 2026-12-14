'use client';

import { startTransition, useActionState, useState } from 'react';
import { encodeFunctionData, erc20Abi, getAddress } from 'viem';
import type { ActionState } from '@/actions/state';
import { switchChain, waitForReceipt } from '@/lib/eip1193';
import { Button, FormMessage, Input, Label, Select } from '@/components/ui';
import { getWallet, walletError, type WalletKind } from '@/lib/browser-wallet';

type Action = (prev: ActionState, form: FormData) => Promise<ActionState>;

// ---------------------------------------------------------------- alerts

export function AlertForm({ action }: { action: Action }) {
  const [state, formAction, pending] = useActionState(action, {});
  const [format, setFormat] = useState<'slack' | 'discord' | 'telegram'>('telegram');
  return (
    <form action={formAction} className="space-y-3">
      <div className="grid gap-3 sm:grid-cols-3">
        <div className="space-y-1.5">
          <Label htmlFor="al-format">Channel</Label>
          <Select
            id="al-format"
            name="format"
            value={format}
            onChange={(e) => {
              setFormat(e.target.value as typeof format);
            }}
          >
            <option value="telegram">Telegram</option>
            <option value="slack">Slack</option>
            <option value="discord">Discord</option>
          </Select>
        </div>
        {format === 'telegram' ? (
          <>
            <div className="space-y-1.5">
              <Label htmlFor="al-token">Bot token</Label>
              <Input
                id="al-token"
                name="token"
                placeholder="123456:ABC…"
                autoComplete="off"
                required
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="al-chat">Chat id</Label>
              <Input id="al-chat" name="chatId" placeholder="123456789" required />
            </div>
          </>
        ) : (
          <div className="space-y-1.5 sm:col-span-2">
            <Label htmlFor="al-url">{format === 'slack' ? 'Slack' : 'Discord'} webhook URL</Label>
            <Input
              id="al-url"
              name="url"
              type="url"
              autoComplete="off"
              placeholder={
                format === 'slack'
                  ? 'https://hooks.slack.com/services/…'
                  : 'https://discord.com/api/webhooks/…'
              }
              required
            />
          </div>
        )}
      </div>
      <p className="text-xs text-muted-foreground">
        {format === 'telegram'
          ? 'Create a bot with @BotFather, send it any message, then read your chat id from https://api.telegram.org/bot<token>/getUpdates.'
          : format === 'slack'
            ? 'In Slack: Apps → Incoming Webhooks → Add to a channel, then copy the URL.'
            : 'In Discord: channel settings → Integrations → Webhooks → New webhook → Copy URL.'}{' '}
        Stored encrypted; never shown again.
      </p>
      <Button disabled={pending}>{pending ? 'Adding…' : 'Add channel'}</Button>
      <FormMessage state={state} />
    </form>
  );
}

// ---------------------------------------------------------------- plan

export interface PayChain {
  chainId: number;
  name: string;
  usdc: string;
}

export function PlanPayment({
  action,
  chains,
  treasury,
  monthlyMicros,
}: {
  action: Action;
  chains: PayChain[];
  treasury: string;
  monthlyMicros: string;
}) {
  const [state, formAction, pending] = useActionState(action, {});
  const [chainId, setChainId] = useState(chains[0]?.chainId ?? 8453);
  const [months, setMonths] = useState(1);
  const [txHash, setTxHash] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const monthly = BigInt(monthlyMicros);
  const total = monthly * BigInt(months);
  const chain = chains.find((c) => c.chainId === chainId);

  async function pay(kind: WalletKind) {
    if (!chain) return;
    setError(null);
    setBusy(true);
    try {
      const eth = await getWallet(kind);
      const [from] = (await eth.request({ method: 'eth_requestAccounts' })) as string[];
      if (!from) throw new Error('Connect a wallet account');
      await switchChain(eth, chain.chainId);
      // USDC has 6 decimals, so micro-USD equals USDC base units.
      const data = encodeFunctionData({
        abi: erc20Abi,
        functionName: 'transfer',
        args: [getAddress(treasury), total],
      });
      const hash = (await eth.request({
        method: 'eth_sendTransaction',
        params: [{ from, to: chain.usdc, data }],
      })) as string;
      setTxHash(hash);
      if (!(await waitForReceipt(eth, hash))) throw new Error('The payment failed on chain.');
      const form = new FormData();
      form.set('chainId', String(chain.chainId));
      form.set('txHash', hash);
      startTransition(() => {
        formAction(form);
      });
    } catch (e) {
      setError(walletError(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="space-y-1.5">
          <Label htmlFor="pay-chain">Network</Label>
          <Select
            id="pay-chain"
            value={chainId}
            onChange={(e) => {
              setChainId(Number(e.target.value));
            }}
          >
            {chains.map((c) => (
              <option key={c.chainId} value={c.chainId}>
                {c.name} (USDC)
              </option>
            ))}
          </Select>
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="pay-months">Months</Label>
          <Select
            id="pay-months"
            value={months}
            onChange={(e) => {
              setMonths(Number(e.target.value));
            }}
          >
            {[1, 3, 6, 12].map((m) => (
              <option key={m} value={m}>
                {m} month{m === 1 ? '' : 's'} · ${(Number(monthly * BigInt(m)) / 1e6).toFixed(0)}
              </option>
            ))}
          </Select>
        </div>
      </div>
      <div className="flex flex-wrap gap-2">
        <Button
          disabled={busy || pending}
          onClick={() => {
            void pay('browser');
          }}
        >
          {busy ? 'Waiting for the wallet…' : `Pay $${(Number(total) / 1e6).toFixed(0)} USDC`}
        </Button>
        <Button
          variant="outline"
          disabled={busy || pending}
          onClick={() => {
            void pay('passkey');
          }}
        >
          Pay with passkey wallet
        </Button>
      </div>
      <p className="text-xs text-muted-foreground">
        Sends USDC from the wallet you signed in with to{' '}
        <span className="font-mono break-all">{treasury}</span>. Pay from that same wallet: payments from
        other addresses are not credited.
      </p>
      <form action={formAction} className="flex flex-wrap items-end gap-2 border-t pt-4">
        <input type="hidden" name="chainId" value={chainId} />
        <div className="min-w-[min(18rem,100%)] flex-1 space-y-1.5">
          <Label htmlFor="pay-hash">Already paid? Transaction hash</Label>
          <Input
            id="pay-hash"
            name="txHash"
            value={txHash}
            onChange={(e) => {
              setTxHash(e.target.value.trim());
            }}
            placeholder="0x…"
          />
        </div>
        <Button variant="outline" disabled={pending || !txHash}>
          {pending ? 'Checking…' : 'Check payment'}
        </Button>
      </form>
      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}
      <FormMessage state={state} />
    </div>
  );
}

// ---------------------------------------------------------------- marketplace listings

export function ListingForm({ action }: { action: Action }) {
  const [state, formAction, pending] = useActionState(action, {});
  return (
    <form action={formAction} className="space-y-3">
      <div className="space-y-1.5">
        <Label htmlFor="ls-url">Your API&apos;s address</Label>
        <Input id="ls-url" name="url" placeholder="https://api.example.com" required />
      </div>
      <p className="text-xs text-muted-foreground">
        We read <span className="font-mono">/.well-known/x402</span> on that host and list the
        endpoints that take USDC with the exact scheme. It is re-checked every hour; endpoints that
        stop answering are marked broken.
      </p>
      <Button disabled={pending}>{pending ? 'Checking the manifest…' : 'List my API'}</Button>
      <FormMessage state={state} />
    </form>
  );
}

// ---------------------------------------------------------------- ERC-8004

/** register(string agentURI) of the ERC-8004 Identity Registry (same as core erc8004RegistryAbi). */
const REGISTER_ABI = [
  {
    type: 'function',
    name: 'register',
    stateMutability: 'nonpayable',
    inputs: [{ name: 'agentURI', type: 'string' }],
    outputs: [{ name: 'agentId', type: 'uint256' }],
  },
] as const;

export function Erc8004Register({
  action,
  agentUri,
  registry,
  chains,
}: {
  action: Action;
  agentUri: string;
  registry: string;
  chains: { chainId: number; name: string }[];
}) {
  const [state, formAction, pending] = useActionState(action, {});
  const [chainId, setChainId] = useState(chains[0]?.chainId ?? 8453);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function register(kind: WalletKind) {
    setError(null);
    setBusy(true);
    try {
      const eth = await getWallet(kind);
      const [from] = (await eth.request({ method: 'eth_requestAccounts' })) as string[];
      if (!from) throw new Error('Connect a wallet account');
      await switchChain(eth, chainId);
      const data = encodeFunctionData({
        abi: REGISTER_ABI,
        functionName: 'register',
        args: [agentUri],
      });
      const hash = (await eth.request({
        method: 'eth_sendTransaction',
        params: [{ from, to: registry, data }],
      })) as string;
      if (!(await waitForReceipt(eth, hash))) throw new Error('The registration failed on chain.');
      const form = new FormData();
      form.set('chainId', String(chainId));
      form.set('txHash', hash);
      startTransition(() => {
        formAction(form);
      });
    } catch (e) {
      setError(walletError(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-end gap-2">
        <div className="space-y-1.5">
          <Label htmlFor="e8-chain">Network</Label>
          <Select
            id="e8-chain"
            value={chainId}
            onChange={(e) => {
              setChainId(Number(e.target.value));
            }}
          >
            {chains.map((c) => (
              <option key={c.chainId} value={c.chainId}>
                {c.name}
              </option>
            ))}
          </Select>
        </div>
        <Button
          disabled={busy || pending}
          onClick={() => {
            void register('browser');
          }}
        >
          {busy || pending ? 'Registering…' : 'Register on chain'}
        </Button>
        <Button
          variant="outline"
          disabled={busy || pending}
          onClick={() => {
            void register('passkey');
          }}
        >
          Use passkey wallet
        </Button>
      </div>
      <p className="text-xs text-muted-foreground">
        Mints an identity NFT in the ERC-8004 Identity Registry pointing at{' '}
        <span className="font-mono break-all">{agentUri}</span>. Costs a little ETH for gas.
      </p>
      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}
      <FormMessage state={state} />
    </div>
  );
}
