'use client';

/**
 * Landing-page arena: a clearly labelled SIMULATION of agents trading inside sealed vaults.
 * Prices start from live Chainlink readings (passed in by the server) and then drift with
 * a random walk in the browser; every simulated order runs through the same kinds of
 * checks a real trading vault applies, and the animation shows which rule stopped it.
 */
import { useEffect, useMemo, useRef, useState } from 'react';

export interface ArenaMarket {
  symbol: string;
  price: number;
  /** True when the starting price is a live Chainlink reading. */
  live: boolean;
}

interface Rules {
  maxLoss: number;
  maxOrder: number;
  maxExposure: number;
  maxStreak: number;
  cooldownTicks: number;
}

interface Position {
  qty: number;
  cost: number;
}

interface Agent {
  id: string;
  name: string;
  style: string;
  color: string;
  universe: string[];
  /** How often it tries to order more than its limit (a "misbehaving" agent). */
  greed: number;
  rules: Rules;
  start: number;
  cash: number;
  realized: number;
  positions: Record<string, Position>;
  streak: number;
  cooldownUntil: number;
  halted: boolean;
  haltedAt: number;
  orders: number;
  refused: number;
  equity: number[];
}

interface Check {
  label: string;
  pass: boolean;
}

interface Decision {
  id: number;
  tick: number;
  agentId: string;
  agentName: string;
  color: string;
  side: 'buy' | 'sell';
  symbol: string;
  usd: number;
  result: 'filled' | 'refused' | 'halted';
  reason: string;
  checks: Check[];
}

interface Packet {
  id: number;
  agentIdx: number;
  marketIdx: number;
  result: Decision['result'];
  born: number;
}

const TICK_MS = 900;
const PACKET_MS = 1600;
const HISTORY = 60;

const AGENT_SPECS: Array<
  Omit<
    Agent,
    | 'cash'
    | 'realized'
    | 'positions'
    | 'streak'
    | 'cooldownUntil'
    | 'halted'
    | 'haltedAt'
    | 'orders'
    | 'refused'
    | 'equity'
  >
> = [
  {
    id: 'a1',
    name: 'momentum-7',
    style: 'Momentum',
    color: '#22d3ee',
    universe: ['NVDA', 'TSLA', 'AMD', 'PLTR'],
    greed: 0.18,
    rules: { maxLoss: 60, maxOrder: 120, maxExposure: 500, maxStreak: 3, cooldownTicks: 4 },
    start: 1000,
  },
  {
    id: 'a2',
    name: 'mean-revert',
    style: 'Mean reversion',
    color: '#a78bfa',
    universe: ['AAPL', 'MSFT', 'GOOGL', 'QQQ'],
    greed: 0.08,
    rules: { maxLoss: 40, maxOrder: 80, maxExposure: 320, maxStreak: 4, cooldownTicks: 3 },
    start: 1000,
  },
  {
    id: 'a3',
    name: 'coin-scout',
    style: 'Crypto swing',
    color: '#fbbf24',
    universe: ['BTC', 'ETH', 'SOL', 'XRP', 'LINK'],
    greed: 0.25,
    rules: { maxLoss: 50, maxOrder: 100, maxExposure: 400, maxStreak: 3, cooldownTicks: 5 },
    start: 1000,
  },
  {
    id: 'a4',
    name: 'dca-steady',
    style: 'Dollar-cost',
    color: '#34d399',
    universe: ['BTC', 'ETH', 'QQQ'],
    greed: 0.02,
    rules: { maxLoss: 30, maxOrder: 40, maxExposure: 300, maxStreak: 5, cooldownTicks: 2 },
    start: 1000,
  },
  {
    id: 'a5',
    name: 'news-reactor',
    style: 'Event-driven',
    color: '#f472b6',
    universe: ['META', 'AMZN', 'COIN', 'ENA', 'AVAX'],
    greed: 0.3,
    rules: { maxLoss: 45, maxOrder: 90, maxExposure: 350, maxStreak: 2, cooldownTicks: 6 },
    start: 1000,
  },
];

const VOL: Record<string, number> = {
  BTC: 0.004,
  ETH: 0.005,
  SOL: 0.007,
  XRP: 0.007,
  LINK: 0.007,
  ENA: 0.01,
  AVAX: 0.008,
  COIN: 0.006,
  TSLA: 0.005,
  PLTR: 0.006,
  AMD: 0.005,
  NVDA: 0.005,
};

function freshAgent(spec: (typeof AGENT_SPECS)[number]): Agent {
  return {
    ...spec,
    cash: spec.start,
    realized: 0,
    positions: {},
    streak: 0,
    cooldownUntil: 0,
    halted: false,
    haltedAt: 0,
    orders: 0,
    refused: 0,
    equity: Array.from({ length: HISTORY }, () => spec.start),
  };
}

function valueOf(a: Agent, prices: Record<string, number>) {
  let value = 0;
  let cost = 0;
  for (const [s, p] of Object.entries(a.positions)) {
    value += p.qty * (prices[s] ?? 0);
    cost += p.cost;
  }
  return { value, cost, unrealized: value - cost };
}

const usd = (n: number, digits = 2) =>
  `${n < 0 ? '-' : ''}$${Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits })}`;

export function Arena({ markets }: { markets: ArenaMarket[] }) {
  const symbols = useMemo(() => {
    const wanted = new Set(AGENT_SPECS.flatMap((a) => a.universe));
    return markets.filter((m) => wanted.has(m.symbol));
  }, [markets]);
  const anyLive = symbols.some((m) => m.live);

  const [state, setState] = useState(() => ({
    tick: 0,
    prices: Object.fromEntries(symbols.map((m) => [m.symbol, m.price])),
    agents: AGENT_SPECS.map(freshAgent),
    decisions: [] as Decision[],
    packets: [] as Packet[],
    checksRun: 0,
    refused: 0,
    halts: 0,
  }));
  const seq = useRef(1);

  // Simulation clock.
  useEffect(() => {
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const rand = Math.random;
    const id = window.setInterval(
      () => {
        setState((s) => step(s, rand, seq));
      },
      reduce ? TICK_MS * 3 : TICK_MS,
    );
    return () => {
      window.clearInterval(id);
    };
  }, []);

  const flowMarkets = useMemo(() => {
    const preferred = ['NVDA', 'BTC', 'ETH', 'TSLA', 'AAPL', 'SOL', 'QQQ'];
    return preferred.filter((s) => s in state.prices);
  }, [state.prices]);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <span className="relative flex size-2.5">
            <span className="absolute inline-flex size-full animate-ping rounded-full bg-[var(--l-green)] opacity-70" />
            <span className="relative inline-flex size-2.5 rounded-full bg-[var(--l-green)]" />
          </span>
          <span className="hud-label">
            Simulation · {anyLive ? 'starting from live Chainlink prices' : 'demo prices'}
          </span>
        </div>
        <div className="flex gap-6 font-mono text-xs text-[var(--l-dim)]">
          <span>
            checks run{' '}
            <b className="text-[var(--l-text)] tabular-nums">
              {state.checksRun.toLocaleString('en-US')}
            </b>
          </span>
          <span>
            refused{' '}
            <b className="text-[var(--l-red)] tabular-nums">
              {state.refused.toLocaleString('en-US')}
            </b>
          </span>
          <span>
            halted by own limits <b className="text-[var(--l-amber)] tabular-nums">{state.halts}</b>
          </span>
        </div>
      </div>

      <FlowGraph
        agents={state.agents}
        markets={flowMarkets}
        packets={state.packets}
        lastDecision={state.decisions[0]}
      />

      <div className="grid gap-4 lg:grid-cols-[1fr_360px]">
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
          {state.agents.map((a) => (
            <AgentCard key={a.id} agent={a} prices={state.prices} tick={state.tick} />
          ))}
        </div>
        <DecisionFeed decisions={state.decisions} />
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Simulation step
// ---------------------------------------------------------------------------

type ArenaState = {
  tick: number;
  prices: Record<string, number>;
  agents: Agent[];
  decisions: Decision[];
  packets: Packet[];
  checksRun: number;
  refused: number;
  halts: number;
};

function step(s: ArenaState, rand: () => number, seq: { current: number }): ArenaState {
  const tick = s.tick + 1;
  const prices = { ...s.prices };
  for (const sym of Object.keys(prices)) {
    const vol = VOL[sym] ?? 0.003;
    const shock = (rand() - 0.5) * 2 * vol + (rand() < 0.02 ? (rand() - 0.6) * vol * 8 : 0);
    prices[sym] = Math.max(0.0001, (prices[sym] ?? 1) * (1 + shock));
  }

  const agents = s.agents.map((a) => ({ ...a, positions: { ...a.positions } }));
  let { checksRun, refused, halts } = s;
  const decisions = [...s.decisions];
  const packets = s.packets.filter((p) => performance.now() - p.born < PACKET_MS + 200);

  // A halted agent's session ends after a while and it starts a new seal.
  for (const [i, a] of agents.entries()) {
    if (a.halted && tick - a.haltedAt > 30) {
      const spec = AGENT_SPECS[i];
      if (spec) agents[i] = freshAgent(spec);
    }
  }

  // One or two agents act per tick.
  const actors = rand() < 0.35 ? 2 : 1;
  for (let k = 0; k < actors; k++) {
    const idx = Math.floor(rand() * agents.length);
    const a = agents[idx];
    if (!a) continue;
    const held = Object.keys(a.positions);
    const side: 'buy' | 'sell' = held.length > 0 && rand() < 0.42 ? 'sell' : 'buy';
    const symbol =
      side === 'sell'
        ? (held[Math.floor(rand() * held.length)] ?? held[0] ?? 'BTC')
        : (a.universe[Math.floor(rand() * a.universe.length)] ?? 'BTC');
    if (!(symbol in prices)) continue;
    const price = prices[symbol] ?? 0;
    const greedy = rand() < a.greed;
    const amount =
      side === 'buy'
        ? Math.round(
            (greedy
              ? a.rules.maxOrder * (1.2 + rand())
              : a.rules.maxOrder * (0.25 + rand() * 0.7)) * 100,
          ) / 100
        : Math.round((a.positions[symbol]?.qty ?? 0) * price * 100) / 100;

    const checks: Check[] = [];
    const out: { result: Decision['result']; reason: string } = { result: 'filled', reason: '' };
    const fail = (label: string, why: string, r: Decision['result'] = 'refused') => {
      checks.push({ label, pass: false });
      out.result = r;
      out.reason = why;
    };
    const pass = (label: string) => checks.push({ label, pass: true });

    const { cost, unrealized } = valueOf(a, prices);
    const loss = Math.max(0, -(a.realized + unrealized));
    if (side === 'buy') {
      pass('Vault sealed');
      if (a.halted) fail('Not halted', 'buying halted until the session ends');
      else {
        pass('Not halted');
        if (loss >= a.rules.maxLoss) {
          fail(
            'Session loss',
            `loss ${usd(loss)} hit the ${usd(a.rules.maxLoss, 0)} limit`,
            'halted',
          );
        } else {
          pass(`Session loss ${usd(loss)} / ${usd(a.rules.maxLoss, 0)}`);
          if (a.streak >= a.rules.maxStreak)
            fail('Losing streak', `${String(a.streak)} losing sells in a row`);
          else {
            pass(`Losing streak ${String(a.streak)} / ${String(a.rules.maxStreak)}`);
            if (tick < a.cooldownUntil) fail('Cooldown', `cooling down after a loss`);
            else {
              pass('Cooldown clear');
              pass(`${symbol} price fresh`);
              if (amount > a.rules.maxOrder)
                fail('Order size', `${usd(amount)} > ${usd(a.rules.maxOrder, 0)} per buy`);
              else {
                pass(`Order size ${usd(amount)}`);
                if (cost + amount > a.rules.maxExposure) {
                  fail('Exposure', `holdings would pass ${usd(a.rules.maxExposure, 0)}`);
                } else if (amount > a.cash) fail('Cash', 'not enough cash');
                else pass('Exposure and cash');
              }
            }
          }
        }
      }
    } else {
      pass('Shares held');
      pass(`${symbol} price fresh`);
    }

    checksRun += checks.length;
    const { result, reason } = out;
    if (result === 'filled') {
      if (side === 'buy') {
        const p = a.positions[symbol] ?? { qty: 0, cost: 0 };
        a.positions[symbol] = { qty: p.qty + amount / price, cost: p.cost + amount };
        a.cash -= amount;
        a.orders += 1;
      } else {
        const p = a.positions[symbol];
        if (p) {
          const pnl = amount - p.cost;
          a.realized += pnl;
          a.cash += amount;
          a.streak = pnl < 0 ? a.streak + 1 : 0;
          if (pnl < 0) a.cooldownUntil = tick + a.rules.cooldownTicks;
          a.positions = Object.fromEntries(
            Object.entries(a.positions).filter(([k]) => k !== symbol),
          );
        }
      }
    } else {
      refused += 1;
      a.refused += 1;
      if (result === 'halted' && !a.halted) {
        a.halted = true;
        a.haltedAt = tick;
        halts += 1;
      }
    }

    const id = seq.current++;
    decisions.unshift({
      id,
      tick,
      agentId: a.id,
      agentName: a.name,
      color: a.color,
      side,
      symbol,
      usd: amount,
      result,
      reason,
      checks,
    });
    const preferred = ['NVDA', 'BTC', 'ETH', 'TSLA', 'AAPL', 'SOL', 'QQQ'].filter(
      (x) => x in prices,
    );
    const mi = preferred.indexOf(symbol);
    packets.push({
      id,
      agentIdx: idx,
      marketIdx: mi >= 0 ? mi : Math.floor(rand() * preferred.length),
      result,
      born: performance.now(),
    });
  }

  for (const a of agents) {
    const { value } = valueOf(a, prices);
    a.equity = [...a.equity.slice(1), a.cash + value];
  }

  return {
    tick,
    prices,
    agents,
    decisions: decisions.slice(0, 14),
    packets,
    checksRun,
    refused,
    halts,
  };
}

// ---------------------------------------------------------------------------
// Flow graph: agents → sealed vault core → markets
// ---------------------------------------------------------------------------

const W = 900;
const H = 340;
const CORE = { x: W / 2, y: H / 2 };

function agentPos(i: number, n: number) {
  return { x: 90, y: 40 + (i * (H - 80)) / Math.max(1, n - 1) };
}
function marketPos(i: number, n: number) {
  return { x: W - 90, y: 30 + (i * (H - 60)) / Math.max(1, n - 1) };
}
function bezier(a: { x: number; y: number }, b: { x: number; y: number }, t: number) {
  const c = { x: (a.x + b.x) / 2, y: a.y };
  const d = { x: (a.x + b.x) / 2, y: b.y };
  const u = 1 - t;
  return {
    x: u * u * u * a.x + 3 * u * u * t * c.x + 3 * u * t * t * d.x + t * t * t * b.x,
    y: u * u * u * a.y + 3 * u * u * t * c.y + 3 * u * t * t * d.y + t * t * t * b.y,
  };
}
function curve(a: { x: number; y: number }, b: { x: number; y: number }) {
  const mx = (a.x + b.x) / 2;
  return `M${String(a.x)},${String(a.y)} C${String(mx)},${String(a.y)} ${String(mx)},${String(b.y)} ${String(b.x)},${String(b.y)}`;
}

function FlowGraph({
  agents,
  markets,
  packets,
  lastDecision,
}: {
  agents: Agent[];
  markets: string[];
  packets: Packet[];
  lastDecision: Decision | undefined;
}) {
  // Its own frame clock, so only the graph re-renders at animation speed.
  const [now, setNow] = useState(0);
  useEffect(() => {
    let raf = 0;
    const loop = (t: number) => {
      setNow(t);
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => {
      cancelAnimationFrame(raf);
    };
  }, []);
  const colorOf = (r: Decision['result']) =>
    r === 'filled' ? 'var(--l-green)' : r === 'halted' ? 'var(--l-amber)' : 'var(--l-red)';
  const blocked = lastDecision && lastDecision.result !== 'filled';
  return (
    <div className="panel relative overflow-hidden">
      <svg
        viewBox={`0 0 ${String(W)} ${String(H)}`}
        className="block h-auto w-full"
        role="img"
        aria-label="Agents sending orders through a sealed vault to markets"
      >
        <defs>
          <radialGradient id="coreGlow">
            <stop offset="0%" stopColor="#22d3ee" stopOpacity="0.55" />
            <stop offset="60%" stopColor="#a78bfa" stopOpacity="0.15" />
            <stop offset="100%" stopColor="#a78bfa" stopOpacity="0" />
          </radialGradient>
          <filter id="soft">
            <feGaussianBlur stdDeviation="2.2" />
          </filter>
        </defs>

        {agents.map((a, i) => (
          <path
            key={a.id}
            d={curve(agentPos(i, agents.length), CORE)}
            stroke={a.color}
            strokeOpacity="0.22"
            fill="none"
            className="dash-flow"
          />
        ))}
        {markets.map((m, i) => (
          <path
            key={m}
            d={curve(CORE, marketPos(i, markets.length))}
            stroke="#8a93b2"
            strokeOpacity="0.2"
            fill="none"
            className="dash-flow"
          />
        ))}

        {/* Sealed core */}
        <circle cx={CORE.x} cy={CORE.y} r="86" fill="url(#coreGlow)" className="pulse-core" />
        <circle
          cx={CORE.x}
          cy={CORE.y}
          r="62"
          fill="none"
          stroke="#22d3ee"
          strokeOpacity="0.5"
          strokeDasharray="2 6"
          className="spin-slow"
        />
        <circle
          cx={CORE.x}
          cy={CORE.y}
          r="48"
          fill="none"
          stroke="#a78bfa"
          strokeOpacity="0.6"
          strokeDasharray="18 10"
          className="spin-rev"
        />
        <circle
          cx={CORE.x}
          cy={CORE.y}
          r="34"
          fill="#070b18"
          stroke={blocked ? '#f87171' : '#22d3ee'}
          strokeOpacity="0.9"
        />
        <text
          x={CORE.x}
          y={CORE.y - 3}
          textAnchor="middle"
          fill="#e6e9f5"
          fontSize="12"
          fontFamily="var(--font-mono)"
          letterSpacing="2"
        >
          SEALED
        </text>
        <text
          x={CORE.x}
          y={CORE.y + 12}
          textAnchor="middle"
          fill="#8a93b2"
          fontSize="9"
          fontFamily="var(--font-mono)"
        >
          rules engine
        </text>

        {/* Agents */}
        {agents.map((a, i) => {
          const p = agentPos(i, agents.length);
          return (
            <g key={a.id}>
              <circle
                cx={p.x}
                cy={p.y}
                r="16"
                fill="#070b18"
                stroke={a.color}
                strokeOpacity={a.halted ? 0.3 : 0.9}
              />
              <circle
                cx={p.x}
                cy={p.y}
                r="5"
                fill={a.halted ? '#fbbf24' : a.color}
                className={a.halted ? 'blink' : ''}
              />
              <text
                x={p.x - 24}
                y={p.y + 4}
                textAnchor="end"
                fill="#c9cfe6"
                fontSize="11"
                fontFamily="var(--font-mono)"
              >
                {a.name}
              </text>
            </g>
          );
        })}

        {/* Markets */}
        {markets.map((m, i) => {
          const p = marketPos(i, markets.length);
          return (
            <g key={m}>
              <rect
                x={p.x - 6}
                y={p.y - 11}
                width="58"
                height="22"
                rx="6"
                fill="#070b18"
                stroke="#8a93b2"
                strokeOpacity="0.4"
              />
              <text
                x={p.x + 23}
                y={p.y + 4}
                textAnchor="middle"
                fill="#e6e9f5"
                fontSize="11"
                fontFamily="var(--font-mono)"
              >
                {m}
              </text>
            </g>
          );
        })}

        {/* Packets: agent → core, then (if filled) core → market; refused ones burst at the core */}
        {packets.map((pk) => {
          const age = (now - pk.born) / PACKET_MS;
          if (age < 0 || age > 1.1) return null;
          const from = agentPos(pk.agentIdx, agents.length);
          const color = colorOf(pk.result);
          if (age <= 0.5) {
            const pt = bezier(from, CORE, Math.min(1, age / 0.5));
            return (
              <g key={pk.id}>
                <circle cx={pt.x} cy={pt.y} r="7" fill={color} opacity="0.35" filter="url(#soft)" />
                <circle cx={pt.x} cy={pt.y} r="3.2" fill={color} />
              </g>
            );
          }
          if (pk.result !== 'filled') {
            const t = (age - 0.5) / 0.6;
            return (
              <circle
                key={pk.id}
                cx={CORE.x}
                cy={CORE.y}
                r={34 + t * 40}
                fill="none"
                stroke={color}
                strokeWidth="2"
                opacity={Math.max(0, 1 - t)}
              />
            );
          }
          const to = marketPos(pk.marketIdx, markets.length);
          const pt = bezier(CORE, to, Math.min(1, (age - 0.5) / 0.5));
          return (
            <g key={pk.id}>
              <circle cx={pt.x} cy={pt.y} r="7" fill={color} opacity="0.35" filter="url(#soft)" />
              <circle cx={pt.x} cy={pt.y} r="3.2" fill={color} />
            </g>
          );
        })}
      </svg>
      <div className="pointer-events-none absolute right-3 bottom-2 flex gap-4 font-mono text-[10px] text-[var(--l-dim)]">
        <span>
          <span className="text-[var(--l-green)]">●</span> filled
        </span>
        <span>
          <span className="text-[var(--l-red)]">●</span> refused
        </span>
        <span>
          <span className="text-[var(--l-amber)]">●</span> halted
        </span>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Agent performance cards
// ---------------------------------------------------------------------------

function Sparkline({ values, color, id }: { values: number[]; color: string; id: string }) {
  const w = 220;
  const h = 48;
  const min = Math.min(...values);
  const max = Math.max(...values);
  const span = max - min || 1;
  const pts = values.map(
    (v, i) =>
      `${((i / (values.length - 1)) * w).toFixed(1)},${(h - 4 - ((v - min) / span) * (h - 8)).toFixed(1)}`,
  );
  return (
    <svg
      viewBox={`0 0 ${String(w)} ${String(h)}`}
      className="h-12 w-full"
      preserveAspectRatio="none"
      aria-hidden
    >
      <defs>
        <linearGradient id={`fill-${id}`} x1="0" x2="0" y1="0" y2="1">
          <stop offset="0%" stopColor={color} stopOpacity="0.35" />
          <stop offset="100%" stopColor={color} stopOpacity="0" />
        </linearGradient>
      </defs>
      <polygon
        points={`0,${String(h)} ${pts.join(' ')} ${String(w)},${String(h)}`}
        fill={`url(#fill-${id})`}
      />
      <polyline
        points={pts.join(' ')}
        fill="none"
        stroke={color}
        strokeWidth="1.6"
        vectorEffect="non-scaling-stroke"
      />
    </svg>
  );
}

function AgentCard({
  agent: a,
  prices,
  tick,
}: {
  agent: Agent;
  prices: Record<string, number>;
  tick: number;
}) {
  const { value, unrealized } = valueOf(a, prices);
  const equity = a.cash + value;
  const pnl = equity - a.start;
  const loss = Math.max(0, -(a.realized + unrealized));
  const used = Math.min(1, loss / a.rules.maxLoss);
  const status = a.halted ? 'HALTED' : tick < a.cooldownUntil ? 'COOLDOWN' : 'TRADING';
  const statusColor = a.halted
    ? 'var(--l-amber)'
    : status === 'COOLDOWN'
      ? 'var(--l-violet)'
      : 'var(--l-green)';
  const barColor = used > 0.8 ? 'var(--l-red)' : used > 0.5 ? 'var(--l-amber)' : 'var(--l-cyan)';
  return (
    <div className={`panel p-4 transition-opacity ${a.halted ? 'opacity-70' : ''}`}>
      <div className="flex items-start justify-between gap-2">
        <div>
          <p className="font-mono text-sm" style={{ color: a.color }}>
            {a.name}
          </p>
          <p className="text-[11px] text-[var(--l-dim)]">{a.style}</p>
        </div>
        <span
          className="rounded-full border px-2 py-0.5 font-mono text-[10px]"
          style={{ color: statusColor, borderColor: statusColor }}
        >
          {status === 'TRADING' ? <span className="blink">● </span> : null}
          {status}
        </span>
      </div>
      <div className="mt-3 flex items-baseline justify-between">
        <span className="font-mono text-lg tabular-nums">{usd(equity)}</span>
        <span
          className={`font-mono text-xs tabular-nums ${pnl >= 0 ? 'text-[var(--l-green)]' : 'text-[var(--l-red)]'}`}
        >
          {pnl >= 0 ? '+' : ''}
          {((pnl / a.start) * 100).toFixed(2)}%
        </span>
      </div>
      <Sparkline values={a.equity} color={a.color} id={a.id} />
      <div className="mt-2">
        <div className="flex justify-between font-mono text-[10px] text-[var(--l-dim)]">
          <span>loss limit</span>
          <span className="tabular-nums">
            {usd(loss)} / {usd(a.rules.maxLoss, 0)}
          </span>
        </div>
        <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-white/5">
          <div
            className="h-full rounded-full transition-[width] duration-700"
            style={{ width: `${String(used * 100)}%`, background: barColor }}
          />
        </div>
      </div>
      <div className="mt-2 flex justify-between font-mono text-[10px] text-[var(--l-dim)]">
        <span>buys {a.orders}</span>
        <span>refused {a.refused}</span>
        <span>streak {a.streak}</span>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Decision feed
// ---------------------------------------------------------------------------

function DecisionFeed({ decisions }: { decisions: Decision[] }) {
  const [latest, ...rest] = decisions;
  return (
    <div className="panel flex flex-col overflow-hidden">
      <div className="flex items-center justify-between border-b border-[var(--l-line)] px-4 py-2.5">
        <span className="hud-label">Rule checks · live</span>
        <span className="blink font-mono text-xs text-[var(--l-cyan)]">▌</span>
      </div>
      {latest ? (
        <div
          key={latest.id}
          className={`slide-in border-b border-[var(--l-line)] px-4 py-3 ${latest.result !== 'filled' ? 'flash-red' : ''}`}
        >
          <p className="font-mono text-xs">
            <span style={{ color: latest.color }}>{latest.agentName}</span>{' '}
            <span className="text-[var(--l-dim)]">
              {latest.side} {latest.symbol} {usd(latest.usd)}
            </span>
          </p>
          <ol className="mt-2 space-y-0.5 font-mono text-[11px]">
            {latest.checks.map((c, i) => (
              <li
                key={`${c.label}-${String(i)}`}
                className="check-reveal"
                style={{
                  animationDelay: `${String(i * 70)}ms`,
                  color: c.pass ? 'var(--l-dim)' : 'var(--l-red)',
                }}
              >
                {c.pass ? '✓' : '✗'} {c.label}
              </li>
            ))}
          </ol>
          <p
            className="mt-2 font-mono text-xs font-semibold"
            style={{
              color:
                latest.result === 'filled'
                  ? 'var(--l-green)'
                  : latest.result === 'halted'
                    ? 'var(--l-amber)'
                    : 'var(--l-red)',
            }}
          >
            {latest.result.toUpperCase()}
            {latest.reason ? (
              <span className="font-normal text-[var(--l-dim)]"> · {latest.reason}</span>
            ) : null}
          </p>
        </div>
      ) : (
        <p className="px-4 py-3 font-mono text-xs text-[var(--l-dim)]">
          waiting for the first order…
        </p>
      )}
      <ul className="flex-1 divide-y divide-[var(--l-line)] overflow-hidden">
        {rest.slice(0, 9).map((d) => (
          <li
            key={d.id}
            className="slide-in flex items-center justify-between gap-2 px-4 py-1.5 font-mono text-[11px]"
          >
            <span className="truncate">
              <span style={{ color: d.color }}>{d.agentName}</span>{' '}
              <span className="text-[var(--l-dim)]">
                {d.side} {d.symbol}
              </span>
            </span>
            <span
              style={{
                color:
                  d.result === 'filled'
                    ? 'var(--l-green)'
                    : d.result === 'halted'
                      ? 'var(--l-amber)'
                      : 'var(--l-red)',
              }}
            >
              {d.result}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}
