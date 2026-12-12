import {
  botConfigSchema,
  runBacktest,
  STRATEGIES,
  parseSpendVaultRules,
  parseTradeVaultRules,
  replaySpend,
  vaultPhase,
  type Check,
  marketLogo,
} from '@aetherpay/core';
import {
  getUsage,
  LIVE_SYMBOLS,
  LIVE_TOKENS,
  LIVE_VENUES,
  tradeVaultStatus,
  VAULT_FEEDS,
  type LiveSwapPlan,
} from '@aetherpay/db';
import type { Metadata } from 'next';
import Link from 'next/link';
import { AssetIcon } from '@/components/asset-icon';
import { notFound } from 'next/navigation';
import {
  confirmOwnerSwap,
  deleteDraftVault,
  ownerSell,
  saveBot,
  saveVaultContract,
  sealVault,
  setVaultMode,
  updateVaultRules,
} from '@/actions/vaults';
import { BotForm, LiveSigner, ModeForm } from '@/components/live-trading';
import { VaultContractPanel, type VenueProps } from '@/components/vault-contract';
import { marketSeries, toPricePoints } from '@/lib/series';
import {
  Badge,
  Button,
  Card,
  CardDescription,
  CardTitle,
  PageHeader,
  Table,
  Td,
  Th,
} from '@/components/ui';
import { RulesForm, SealForm, SellButton } from '@/components/vault-forms';
import { canEdit, requireProject } from '@/lib/access';
import { prisma } from '@/lib/db';
import { timeAgo, usd } from '@/lib/format';
import { describeSpendRules, describeTradeRules, prices } from '@/lib/vaults';

export const metadata: Metadata = { title: 'Vault' };
export const dynamic = 'force-dynamic';

const PHASE_TONE = { draft: 'neutral', sealed: 'good', ended: 'info' } as const;
const money = (v: string) => (v.startsWith('-') ? `-$${v.slice(1)}` : `$${v}`);

function Stat({ label, value, tone }: { label: string; value: string; tone?: 'good' | 'bad' }) {
  return (
    <div>
      <p className="text-xs text-muted-foreground">{label}</p>
      <p
        className={`text-lg font-semibold tabular-nums ${tone === 'good' ? 'text-good' : tone === 'bad' ? 'text-critical' : ''}`}
      >
        {value}
      </p>
    </div>
  );
}

function haltReason(data: unknown): string {
  if (data && typeof data === 'object' && 'reason' in data && typeof data.reason === 'string') {
    return data.reason;
  }
  return '';
}

function Trace({ checks }: { checks: Check[] }) {
  return (
    <ol className="mt-1 space-y-0.5 text-xs">
      {checks.map((c, i) => (
        <li
          key={`${c.code}-${String(i)}`}
          className={c.pass ? 'text-muted-foreground' : 'text-critical'}
        >
          {c.pass ? '✓' : '✗'} {c.label}: {c.detail}
        </li>
      ))}
    </ol>
  );
}

export default async function VaultPage({
  params,
}: {
  params: Promise<{ projectId: string; vaultId: string }>;
}) {
  const { projectId, vaultId } = await params;
  const { role } = await requireProject(projectId);
  const vault = await prisma.vault.findFirst({
    where: { id: vaultId, projectId },
    include: { agent: { select: { id: true, name: true } } },
  });
  if (!vault) notFound();
  const now = new Date();
  const phase = vaultPhase(vault, now);
  const editable = canEdit(role) && phase !== 'ended';
  const [events, markets] = await Promise.all([
    prisma.vaultEvent.findMany({ where: { vaultId }, orderBy: { createdAt: 'desc' }, take: 50 }),
    prisma.market.findMany({
      where: { enabled: true },
      select: { symbol: true, name: true, kind: true },
      orderBy: [{ kind: 'desc' }, { symbol: 'asc' }],
    }),
  ]);
  const base = `/projects/${projectId}/vaults`;
  const spendRules = vault.kind === 'SPEND' ? parseSpendVaultRules(vault.rules) : undefined;
  const tradeRules = vault.kind === 'TRADE' ? parseTradeVaultRules(vault.rules) : undefined;
  const lines = spendRules
    ? describeSpendRules(spendRules)
    : tradeRules
      ? describeTradeRules(tradeRules)
      : [];

  return (
    <div className="space-y-6">
      <PageHeader
        title={vault.name}
        description={`${vault.kind === 'SPEND' ? 'Spending vault' : vault.mode === 'LIVE' ? 'Trading vault · LIVE (real swaps on Arbitrum)' : 'Trading vault · PAPER (virtual balance, live Chainlink prices)'} for ${vault.agent.name}`}
        actions={
          <div className="flex items-center gap-2">
            <Badge tone={PHASE_TONE[phase]}>{phase}</Badge>
            <Link href={base} className="text-sm text-muted-foreground hover:underline">
              All vaults
            </Link>
          </div>
        }
      />

      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <CardTitle>Rules</CardTitle>
          <CardDescription>
            {phase === 'draft'
              ? 'Draft: not enforced yet.'
              : phase === 'sealed'
                ? `Locked until ${vault.sealedUntil?.toUTCString() ?? ''}. They can only get stricter.`
                : `Session ended ${vault.sealedUntil?.toUTCString() ?? ''}.`}
          </CardDescription>
          <ul className="mt-3 list-disc space-y-1 pl-5 text-sm">
            {lines.map((l) => (
              <li key={l}>{l}</li>
            ))}
          </ul>
        </Card>
        {phase === 'draft' && canEdit(role) ? (
          <Card>
            <CardTitle>Seal</CardTitle>
            <CardDescription>
              Once sealed, the rules are enforced on every request and can only be tightened until
              the time runs out. There is no early unlock.
            </CardDescription>
            <div className="mt-4">
              <SealForm action={sealVault.bind(null, projectId, vault.id)} />
            </div>
            <form action={deleteDraftVault.bind(null, projectId, vault.id)} className="mt-4">
              <Button size="sm" variant="outline">
                Delete draft
              </Button>
            </form>
          </Card>
        ) : (
          <ConnectCard vaultId={vault.id} kind={vault.kind} />
        )}
      </div>

      {tradeRules ? (
        <TradeSection
          projectId={projectId}
          vault={vault}
          editable={canEdit(role)}
          markets={markets.map((m) => ({ symbol: m.symbol, name: m.name }))}
        />
      ) : null}
      {spendRules ? (
        <SpendSection projectId={projectId} vault={vault} rules={spendRules} phase={phase} />
      ) : null}

      {editable ? (
        <Card>
          <CardTitle>{phase === 'sealed' ? 'Tighten' : 'Edit rules'}</CardTitle>
          <div className="mt-4">
            <RulesForm
              action={updateVaultRules.bind(null, projectId, vault.id)}
              kind={vault.kind}
              {...(spendRules ? { spend: spendRules } : {})}
              {...(tradeRules ? { trade: tradeRules } : {})}
              markets={markets.map((m) => ({ ...m, logo: marketLogo(m.symbol) }))}
              sealed={phase === 'sealed'}
            />
          </div>
        </Card>
      ) : null}

      <Card>
        <CardTitle>History</CardTitle>
        <ul className="mt-3 space-y-1 text-sm">
          {events.map((e) => (
            <li key={e.id} className="flex gap-3">
              <span className="w-24 shrink-0 text-muted-foreground">
                {timeAgo(e.createdAt, now)}
              </span>
              <span className="font-medium">{e.type.toLowerCase().replace('_', ' ')}</span>
              {e.type === 'HALTED' ? (
                <span className="text-muted-foreground">{haltReason(e.data)}</span>
              ) : null}
            </li>
          ))}
        </ul>
      </Card>
    </div>
  );
}

function ConnectCard({ vaultId, kind }: { vaultId: string; kind: 'SPEND' | 'TRADE' }) {
  return (
    <Card>
      <CardTitle>Connect the agent</CardTitle>
      <CardDescription>
        {kind === 'SPEND'
          ? 'Nothing to change: every payment the agent authorizes with its agent key now passes through this vault.'
          : 'The agent trades with its agent key. Every order runs through the rules above.'}
      </CardDescription>
      {kind === 'TRADE' ? (
        <pre className="mt-3 overflow-x-auto rounded bg-muted p-3 font-mono text-xs">
          {`GET  /v1/agent/markets
GET  /v1/agent/markets/NVDA/quote
GET  /v1/agent/vaults/${vaultId}
POST /v1/agent/vaults/${vaultId}/orders/preview
POST /v1/agent/vaults/${vaultId}/orders
     {"side":"buy","symbol":"NVDA","amountUsd":"25"}`}
        </pre>
      ) : null}
      <p className="mt-3 text-xs text-muted-foreground">
        Using Claude Code, Cursor or Codex? Add the remote MCP server with the agent key:
      </p>
      <pre className="mt-2 overflow-x-auto rounded bg-muted p-3 font-mono text-xs">
        {`claude mcp add --transport http aetherpay https://api.ericacfo.com/mcp \
  --header "Authorization: Bearer ap_ak_…"`}
      </pre>
    </Card>
  );
}

async function BotBacktest({ bot }: { bot: ReturnType<typeof botConfigSchema.parse> }) {
  const series = await marketSeries(bot.symbol);
  if (!series) return null;
  const pts = toPricePoints(series);
  if (pts.length < 10) return null;
  const r = runBacktest(pts, bot.strategy, bot.params);
  const hold = runBacktest(pts, 'buy_hold', {});
  const pct = (b: number) => `${b >= 0 ? '+' : ''}${(b / 100).toFixed(1)}%`;
  return (
    <p className="mt-3 rounded-md border p-3 text-sm">
      Backtest on {pts.length} real oracle rounds of {bot.symbol}: <b>{pct(r.returnBps)}</b> after
      fees (buy and hold {pct(hold.returnBps)}), max drawdown -{(r.maxDrawdownBps / 100).toFixed(1)}
      %, {r.roundTrips} round trips. Signal now:{' '}
      <b>{r.holdingNow ? `hold ${bot.symbol}` : 'cash'}</b>.{' '}
      <Link
        className="text-primary hover:underline"
        href={`/backtest?symbol=${bot.symbol}&strategy=${bot.strategy}${Object.entries(bot.params)
          .map(([k, v]) => `&p_${k}=${String(v)}`)
          .join('')}`}
      >
        Full backtest
      </Link>
    </p>
  );
}

async function TradeSection({
  projectId,
  vault,
  editable,
  markets,
}: {
  projectId: string;
  vault: Parameters<typeof tradeVaultStatus>[2] & { id: string; bot: unknown };
  editable: boolean;
  markets: { symbol: string; name: string }[];
}) {
  const bot = botConfigSchema.safeParse(vault.bot);
  const rules = parseTradeVaultRules(vault.rules);
  const pendingOrder = await prisma.tradeOrder.findFirst({
    where: { vaultId: vault.id, result: 'PENDING', expiresAt: { gt: new Date() } },
    orderBy: { createdAt: 'desc' },
  });
  const pendingPlan = pendingOrder?.live as unknown as LiveSwapPlan | null | undefined;
  let status: Awaited<ReturnType<typeof tradeVaultStatus>> | undefined;
  try {
    status = await tradeVaultStatus(prisma, prices(), vault);
  } catch {
    status = undefined;
  }
  const orders = await prisma.tradeOrder.findMany({
    where: { vaultId: vault.id },
    orderBy: { createdAt: 'desc' },
    take: 50,
  });
  if (!status) {
    return (
      <Card>
        <CardTitle>Account</CardTitle>
        <CardDescription>This vault's stored rules are invalid; it cannot trade.</CardDescription>
      </Card>
    );
  }
  const pnl = Number(status.realizedUsd) + Number(status.unrealizedUsd);
  return (
    <>
      <Card>
        <CardTitle>Account</CardTitle>
        {status.halted ? (
          <p className="mt-2 rounded-md bg-critical/10 p-2 text-sm">
            Buying is halted for the rest of this session: {status.haltReason}. Selling stays open.
          </p>
        ) : null}
        <div className="mt-4 grid grid-cols-2 gap-4 sm:grid-cols-4">
          <Stat label="Equity" value={money(status.equityUsd)} />
          <Stat label="Cash" value={money(status.cashUsd)} />
          <Stat
            label="Session P&L"
            value={`${pnl >= 0 ? '+' : ''}${pnl.toFixed(2)}`}
            {...(pnl !== 0 ? { tone: pnl > 0 ? ('good' as const) : ('bad' as const) } : {})}
          />
          <Stat
            label="Loss limit used"
            value={`${money(status.sessionLossUsd)} / ${money(status.maxSessionLossUsd)}`}
          />
          <Stat label="Buys this session" value={String(status.buysThisSession)} />
          <Stat label="Losing streak" value={String(status.losingStreak)} />
          <Stat label="Starting balance" value={money(status.startingCashUsd)} />
        </div>
      </Card>
      {pendingOrder && pendingPlan ? (
        <Card className="border-[#f87171]/50">
          <CardTitle>LIVE swap waiting for a signature</CardTitle>
          <CardDescription>
            {pendingOrder.side} {pendingOrder.symbol}: the rules passed and the swap is built. The
            vault wallet <span className="font-mono">{pendingPlan.wallet}</span> must sign it before{' '}
            {pendingOrder.expiresAt?.toUTCString()}. The agent can fetch it from{' '}
            <code>GET /v1/agent/vaults/{vault.id}/orders/pending</code>.
          </CardDescription>
          <ol className="mt-3 list-decimal space-y-1 pl-5 text-sm">
            {pendingPlan.transactions.map((t) => (
              <li key={t.data.slice(0, 40)}>{t.description}</li>
            ))}
          </ol>
          {editable ? (
            <div className="mt-4">
              <LiveSigner
                wallet={pendingPlan.wallet}
                chainId={pendingPlan.chainId}
                transactions={pendingPlan.transactions}
                confirm={confirmOwnerSwap.bind(null, projectId, vault.id, pendingOrder.id)}
              />
            </div>
          ) : null}
        </Card>
      ) : null}
      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <CardTitle>Trading mode</CardTitle>
          <CardDescription>
            {status.mode === 'live'
              ? 'LIVE: orders become real Uniswap swaps signed by the agent wallet.'
              : 'PAPER: orders fill at the Chainlink price on a virtual balance.'}
          </CardDescription>
          <div className="mt-4">
            {editable ? (
              <ModeForm
                action={setVaultMode.bind(null, projectId, vault.id)}
                mode={status.mode}
                wallet={status.liveWallet}
                liveSymbols={LIVE_SYMBOLS}
              />
            ) : (
              <Badge>{status.mode}</Badge>
            )}
          </div>
        </Card>
        <Card>
          <CardTitle>Trading bot</CardTitle>
          <CardDescription>
            A proven strategy runs on the market&apos;s real oracle history and places the
            agent&apos;s orders when its signal changes. Every bot order passes the same sealed
            rules.
          </CardDescription>
          {bot.success ? <BotBacktest bot={bot.data} /> : null}
          <div className="mt-4">
            {editable ? (
              <BotForm
                action={saveBot.bind(null, projectId, vault.id)}
                strategies={[...STRATEGIES]}
                markets={markets}
                current={bot.success ? bot.data : null}
              />
            ) : (
              <p className="text-sm text-muted-foreground">
                {bot.success ? `${bot.data.strategy} on ${bot.data.symbol}` : 'No bot'}
              </p>
            )}
          </div>
        </Card>
      </div>
      <Card>
        <CardTitle>On-chain vault (unaudited)</CardTitle>
        <CardDescription>
          Optional. Deploy a vault contract from your own wallet and fund it instead of the agent
          wallet: the agent can then only swap inside it, near the Chainlink price and within the
          caps written into the contract, even outside AetherPay. It can never withdraw.
        </CardDescription>
        <div className="mt-4">
          {editable ? (
            <VaultContractPanel
              venues={Object.values(LIVE_VENUES).map((venue): VenueProps => ({
                chainId: venue.chainId,
                name: venue.name,
                cashSymbol: venue.cashSymbol,
                cash: venue.cash.address,
                router: venue.router,
                explorer: venue.explorer,
                tokens: Object.entries(LIVE_TOKENS)
                  .filter(
                    ([sym, t]) =>
                      (t.chainId ?? 42161) === venue.chainId &&
                      VAULT_FEEDS[sym] !== undefined &&
                      (!rules.symbols || rules.symbols.includes(sym)),
                  )
                  .map(([sym, t]) => ({
                    symbol: sym,
                    address: t.address,
                    feed: VAULT_FEEDS[sym] as `0x${string}`,
                  })),
                registered:
                  (status.liveContracts[venue.chainId] as `0x${string}` | undefined) ?? null,
              }))}
              agent={status.liveWallet}
              defaults={{
                maxBuyUsd: rules.maxOrder,
                maxExposureUsd: rules.maxExposure,
                agentMaySell: rules.agentMaySell,
                maxOracleAgeSec: rules.maxPriceAgeSec,
              }}
              save={saveVaultContract.bind(null, projectId, vault.id)}
            />
          ) : Object.keys(status.liveContracts).length ? (
            <p className="font-mono text-sm">
              {Object.entries(status.liveContracts)
                .map(([c, a]) => `${LIVE_VENUES[Number(c)]?.name ?? c}: ${a}`)
                .join(' · ')}
            </p>
          ) : (
            <p className="text-sm text-muted-foreground">No vault contract.</p>
          )}
        </div>
      </Card>
      <Card className="p-0">
        <div className="p-4 pb-0">
          <CardTitle>Positions</CardTitle>
        </div>
        {status.positions.length === 0 ? (
          <p className="p-4 text-sm text-muted-foreground">No open positions.</p>
        ) : (
          <Table>
            <thead>
              <tr>
                <Th>Market</Th>
                <Th className="text-right">Units</Th>
                <Th className="text-right">Cost</Th>
                <Th className="text-right">Price</Th>
                <Th className="text-right">Value</Th>
                <Th className="text-right">P&L</Th>
                <Th />
              </tr>
            </thead>
            <tbody>
              {status.positions.map((p) => (
                <tr key={p.symbol}>
                  <Td className="font-medium">
                    <span className="flex items-center gap-2">
                      <AssetIcon src={marketLogo(p.symbol)} symbol={p.symbol} size={20} />
                      {p.symbol}
                    </span>
                  </Td>
                  <Td className="text-right tabular-nums">{p.shares}</Td>
                  <Td className="text-right tabular-nums">{money(p.costUsd)}</Td>
                  <Td className="text-right tabular-nums">
                    {p.priceUsd ? money(p.priceUsd) : 'no price'}
                  </Td>
                  <Td className="text-right tabular-nums">{money(p.valueUsd)}</Td>
                  <Td
                    className={`text-right tabular-nums ${p.pnlUsd.startsWith('-') ? 'text-critical' : ''}`}
                  >
                    {money(p.pnlUsd)}
                  </Td>
                  <Td className="text-right">
                    {editable ? (
                      <SellButton
                        action={ownerSell.bind(null, projectId, vault.id, p.symbol)}
                        label="Sell all"
                      />
                    ) : null}
                  </Td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
      </Card>
      <Card className="p-0">
        <div className="p-4 pb-0">
          <CardTitle>Orders</CardTitle>
          <CardDescription>Every attempt, with the rule checks it went through.</CardDescription>
        </div>
        {orders.length === 0 ? (
          <p className="p-4 text-sm text-muted-foreground">No orders yet.</p>
        ) : (
          <Table>
            <thead>
              <tr>
                <Th>When</Th>
                <Th>By</Th>
                <Th>Order</Th>
                <Th>Result</Th>
                <Th>Checks</Th>
              </tr>
            </thead>
            <tbody>
              {orders.map((o) => (
                <tr key={o.id}>
                  <Td className="text-muted-foreground">{timeAgo(o.createdAt)}</Td>
                  <Td>{o.actor}</Td>
                  <Td>
                    <span className="inline-flex items-center gap-1.5 align-middle">
                      <AssetIcon src={marketLogo(o.symbol)} symbol={o.symbol} size={16} />
                      {o.side} {o.symbol}
                    </span>
                    {o.micros !== null ? ` · ${usd(o.micros)}` : ''}
                  </Td>
                  <Td>
                    <Badge
                      tone={
                        o.result === 'FILLED'
                          ? 'good'
                          : o.result === 'HALTED'
                            ? 'critical'
                            : o.result === 'PENDING'
                              ? 'info'
                              : 'warning'
                      }
                    >
                      {o.result.toLowerCase()}
                    </Badge>
                    {o.mode === 'LIVE' ? <Badge className="ml-1">live</Badge> : null}
                    {o.txHash ? (
                      <a
                        href={`https://arbiscan.io/tx/${o.txHash}`}
                        target="_blank"
                        rel="noreferrer"
                        className="ml-1 text-xs text-primary hover:underline"
                      >
                        tx
                      </a>
                    ) : null}
                    {o.reason ? (
                      <p className="mt-1 text-xs text-muted-foreground">{o.reason}</p>
                    ) : null}
                  </Td>
                  <Td>
                    <details>
                      <summary className="cursor-pointer text-xs text-muted-foreground">
                        {(o.checks as unknown as Check[]).length} checks
                      </summary>
                      <Trace checks={o.checks as unknown as Check[]} />
                    </details>
                  </Td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
      </Card>
    </>
  );
}

async function SpendSection({
  projectId,
  vault,
  rules,
  phase,
}: {
  projectId: string;
  vault: { id: string; agentId: string; sealedAt: Date | null };
  rules: ReturnType<typeof parseSpendVaultRules>;
  phase: 'draft' | 'sealed' | 'ended';
}) {
  const pending = await prisma.paymentApproval.count({
    where: { vaultId: vault.id, status: 'PENDING', expiresAt: { gt: new Date() } },
  });
  if (phase !== 'draft' && vault.sealedAt) {
    const usage = await getUsage(prisma, {
      projectId,
      agentId: vault.agentId,
      since: vault.sealedAt,
    });
    return (
      <Card>
        <CardTitle>Spending since the seal</CardTitle>
        <div className="mt-4 grid grid-cols-2 gap-4 sm:grid-cols-4">
          <Stat label="Total" value={usd(usage.spentMicros.total ?? 0n)} />
          <Stat label="Last 24 h" value={usd(usage.spentMicros.daily ?? 0n)} />
          <Stat label="Last hour" value={usd(usage.spentMicros.hourly ?? 0n)} />
          <Stat label="Waiting for approval" value={String(pending)} />
        </div>
        {pending > 0 ? (
          <Link
            href={`/projects/${projectId}/approvals`}
            className="mt-3 inline-block text-sm text-primary hover:underline"
          >
            Review approvals
          </Link>
        ) : null}
      </Card>
    );
  }

  // Draft: replay the agent's last 30 days against these rules.
  const since = new Date(Date.now() - 30 * 86_400_000);
  const past = await prisma.payment.findMany({
    where: {
      projectId,
      agentId: vault.agentId,
      direction: 'OUTBOUND',
      status: { in: ['AUTHORIZED', 'SETTLED'] },
      createdAt: { gte: since },
    },
    orderBy: { createdAt: 'asc' },
    take: 5_000,
    select: {
      createdAt: true,
      url: true,
      network: true,
      asset: true,
      payTo: true,
      amountMicros: true,
    },
  });
  const r = replaySpend(
    rules,
    past.map((p) => ({
      at: p.createdAt,
      url: p.url,
      network: p.network,
      asset: p.asset,
      payTo: p.payTo,
      amountMicros: p.amountMicros ?? undefined,
    })),
  );
  return (
    <Card>
      <CardTitle>Replay: the last 30 days under these rules</CardTitle>
      <CardDescription>
        The agent&apos;s real payments, run through this draft as if it had been sealed. Tune the
        rules until the result looks right, then seal.
      </CardDescription>
      {r.total === 0 ? (
        <p className="mt-3 text-sm text-muted-foreground">
          No payments in the last 30 days to replay.
        </p>
      ) : (
        <>
          <div className="mt-4 grid grid-cols-2 gap-4 sm:grid-cols-4">
            <Stat label="Payments" value={String(r.total)} />
            <Stat
              label="Would go through"
              value={`${String(r.allowed)} (${usd(r.allowedMicros)})`}
            />
            <Stat label="Would need approval" value={String(r.needingApproval)} />
            <Stat
              label="Would be blocked"
              value={`${String(r.denied)} (${usd(r.deniedMicros)})`}
              {...(r.denied > 0 ? { tone: 'bad' as const } : {})}
            />
          </div>
          {r.examples.length > 0 ? (
            <ul className="mt-4 space-y-1 text-xs text-muted-foreground">
              {r.examples.map((e) => (
                <li key={`${e.at.toISOString()}-${e.url}`}>
                  {e.at.toISOString().slice(0, 16).replace('T', ' ')} · {e.code} · {e.url}
                </li>
              ))}
            </ul>
          ) : null}
        </>
      )}
    </Card>
  );
}
