/**
 * Markets (Robinhood stock tokens and major crypto coins) and the Chainlink price reader.
 *
 * Sources (checked 2026-12-11):
 * - Token addresses: https://docs.robinhood.com/chain/contracts ("Stock Tokens & Tokenized
 *   ETFs", generated from the on-chain asset registry). A token with the same ticker at a
 *   different address is not a Robinhood Stock Token.
 * - Feed proxies: https://docs.chain.link/data-feeds/price-feeds/addresses?network=robinhood
 *   (Robinhood Chain Mainnet, "Standard Proxy"). The Robinhood docs name Chainlink's page as
 *   the source of truth (https://docs.robinhood.com/chain/oracles-and-price-feeds); feeds
 *   implement AggregatorV3Interface and update 24/5 in market hours. The feed price is the
 *   share price times the token's multiplier.
 * - Each pair was read on chain (chain id 4663) before it was added: token `symbol()` equals
 *   the ticker with 18 decimals, and the feed's `description()` names the same stock
 *   ("Robinhood NVDA / USD" or "RHNVDA / USD") with 8 decimals.
 *
 * Crypto coins (checked 2026-12-11): only major coins with a Chainlink feed; no meme coins.
 * - BTC, ETH, LINK, ENA: Robinhood Chain feeds, same page as above.
 * - The rest: Arbitrum One feeds, https://docs.chain.link/data-feeds/price-feeds/addresses?network=arbitrum
 *   (Robinhood Chain has no feed for them). For AAVE the plain "AAVE / USD" feed is used,
 *   not the "Aave SVR" one, which the page reserves for the Aave protocol.
 * - Each feed was read on chain: `description()` is "<SYMBOL> / USD", 8 decimals, live answer.
 * Crypto prices update around the clock (on deviation or heartbeat), unlike stocks (24/5).
 *
 * These lists only seed the `Market` table; admins enable, disable or add markets there.
 */

export const ROBINHOOD_CHAIN_ID = 4663;
/** Rate-limited public endpoint (docs: not for production); set ROBINHOOD_RPC_URL instead. */
export const ROBINHOOD_PUBLIC_RPC = 'https://rpc.mainnet.chain.robinhood.com';

export const ARBITRUM_CHAIN_ID = 42161;
/** Rate-limited public endpoint; set ARBITRUM_RPC_URL instead. */
export const ARBITRUM_PUBLIC_RPC = 'https://arb1.arbitrum.io/rpc';

export type MarketKind = 'stock' | 'crypto';

export interface MarketSeed {
  symbol: string;
  name: string;
  kind: MarketKind;
  /** Chain the Chainlink feed is read from. */
  priceChainId: number;
  feed: string;
  /** Robinhood Chain token, when one exists (stocks). Paper trading does not need it. */
  token: string | null;
}

interface StockEntry {
  symbol: string;
  name: string;
  token: string;
  feed: string;
}

const STOCKS: readonly StockEntry[] = [
  {
    symbol: 'AAPL',
    name: 'Apple',
    token: '0xaF3D76f1834A1d425780943C99Ea8A608f8a93f9',
    feed: '0x6B22A786bAa607d76728168703a39Ea9C99f2cD0',
  },
  {
    symbol: 'AMD',
    name: 'AMD',
    token: '0x86923f96303D656E4aa86D9d42D1e57ad2023fdC',
    feed: '0x943A29E7ae51A4798823ca9eEd2ed533B2A22C72',
  },
  {
    symbol: 'AMZN',
    name: 'Amazon',
    token: '0x12f190a9F9d7D37a250758b26824B97CE941bF54',
    feed: '0xD5a1508ceD74c084eBf3cBe853e2C968fB2a651C',
  },
  {
    symbol: 'ANT',
    name: 'Anthropic, PBC Class A',
    token: '0xbbB6c29bCc3a1028A2B54310DF73F4F7A3bcB373',
    feed: '0x2CE18e8D24018b6d25FD8d920FB4A9915f3a233f',
  },
  {
    symbol: 'ASML',
    name: 'ASML Holding',
    token: '0x47F93d52cBeC7C6D2CfC080e154002370a60dAEA',
    feed: '0xB4106147E8cce40b7d46124090d373A71b70f87D',
  },
  {
    symbol: 'BABA',
    name: 'Alibaba',
    token: '0xad25Ac6C84D497db898fa1E8387bf6Af3532a1c4',
    feed: '0x62Cc8F9b5f56a33c9C8A60c8B92779f523c4E984',
  },
  {
    symbol: 'CLSK',
    name: 'CleanSpark',
    token: '0xcBB95BBF36099d34dA091dc6Fa6F49EfA257Cee3',
    feed: '0x810c12D3a554Bc47fd39597Fe3b3AAC4941F50eF',
  },
  {
    symbol: 'COIN',
    name: 'Coinbase',
    token: '0x6330D8C3178a418788dF01a47479c0ce7CCF450b',
    feed: '0xA3a468A452940B7D6b69991207B508c609a98Ef2',
  },
  {
    symbol: 'CRCL',
    name: 'Circle Internet Group',
    token: '0xdF0992E440dD0be65BD8439b609d6D4366bf1CB5',
    feed: '0x6652eDf64bA3731C4F2D3ce821A0Fb1f1f6b482a',
  },
  {
    symbol: 'CRWV',
    name: 'CoreWeave',
    token: '0x5f10A1C971B69e47e059e1dC91901B59b3fB49C3',
    feed: '0xe1b3aABCAFAd1c94708dc1367dcfF8Aa4407487C',
  },
  {
    symbol: 'EWY',
    name: 'iShares MSCI South Korea',
    token: '0x7f0aBeF0C07280F82c6a08ead09dEd6BAE2C13Fc',
    feed: '0xEFdf54610B62A7753Ec30bDc380847c12D32e1D1',
  },
  {
    symbol: 'GME',
    name: 'GameStop',
    token: '0x1b0E319c6A659F002271B69dB8A7df2F911c153E',
    feed: '0x27C71df6A64fB476468EdF256CF72c038baB5B67',
  },
  {
    symbol: 'GOOGL',
    name: 'Alphabet Class A',
    token: '0x2e0847E8910a9732eB3fb1bb4b70a580ADAD4FE3',
    feed: '0xF6f373a037c30F0e5010d854385cA89185AE638b',
  },
  {
    symbol: 'INTC',
    name: 'Intel',
    token: '0xc72b96e0E48ecd4DC75E1e45396e26300BC39681',
    feed: '0x3f390C5C24628Ac7C489515402235FeAD71D1913',
  },
  {
    symbol: 'IONQ',
    name: 'IonQ',
    token: '0x558378E000D634A36593E338eBacdd6207640EfE',
    feed: '0x22EfeC4919baf55F360E0EDee4AbEB26DE4971eb',
  },
  {
    symbol: 'META',
    name: 'Meta Platforms',
    token: '0xc0D6457C16Cc70d6790Dd43521C899C87ce02f35',
    feed: '0x7C38C00C30BEe9378381E7B6135d7283356D71b1',
  },
  {
    symbol: 'MSFT',
    name: 'Microsoft',
    token: '0xe93237C50D904957Cf27E7B1133b510C669c2e74',
    feed: '0x45C3C877C15E6BA2EBB19eA114Ea508d14C1Af2E',
  },
  {
    symbol: 'MSTR',
    name: 'Strategy',
    token: '0xec262a75e413fAfD0dF80480274532C79D42da09',
    feed: '0x396118bdFB181e6240E74D243F266B061c0edc3D',
  },
  {
    symbol: 'MU',
    name: 'Micron Technology',
    token: '0xfF080c8ce2E5feadaCa0Da81314Ae59D232d4afD',
    feed: '0x425EEFdCf05ed6526C3cE61Af99429A228a6d596',
  },
  {
    symbol: 'NBIS',
    name: 'Nebius Group',
    token: '0x9D9c6684F596F66a64C030B93A886D51Fd4D7931',
    feed: '0xE1D87B116Ba0fe898998f1D140339D1fA1E09705',
  },
  {
    symbol: 'NVDA',
    name: 'NVIDIA',
    token: '0xd0601CE157Db5bdC3162BbaC2a2C8aF5320D9EEC',
    feed: '0x379EC4f7C378F34a1B47E4F3cbeBCbAC3E8E9F15',
  },
  {
    symbol: 'ORCL',
    name: 'Oracle',
    token: '0xb0992820E760d836549ba69BC7598b4af75dEE03',
    feed: '0x0e6a64a2B58A6693a531E6c555f3A5d042eEA844',
  },
  {
    symbol: 'PLTR',
    name: 'Palantir Technologies',
    token: '0x894E1EC2D74FFE5AEF8Dc8A9e84686acCB964F2A',
    feed: '0x820ABedFF239034956B7A9d2F0a331f9F075eB4c',
  },
  {
    symbol: 'QQQ',
    name: 'Invesco QQQ',
    token: '0xD5f3879160bc7c32ebb4dC785F8a4F505888de68',
    feed: '0x80901d846d5D7B030F26B480776EE3b29374C2ae',
  },
  {
    symbol: 'RGTI',
    name: 'Rigetti Computing',
    token: '0x284358abc07F9359f19f4b5b4aC91901Be2597Ba',
    feed: '0x2A045cF1C49c61c166C036d2f06FA2D2d984f765',
  },
  {
    symbol: 'RKLB',
    name: 'Rocket Lab',
    token: '0x3b14C39E89D60D627b42a1A4CA45b5bb45Fc12e2',
    feed: '0x045477BF65Aef6f4F2386ad0164579e48381CC74',
  },
  {
    symbol: 'SLV',
    name: 'iShares Silver Trust',
    token: '0x411eFb0E7f985935DAec3D4C3ebaEa0d0AD7D89f',
    feed: '0x209b73908e92Ae021826eD79609845451Ecba2ce',
  },
  {
    symbol: 'SNDK',
    name: 'Sandisk',
    token: '0xB90A19fF0Af67f7779afF50A882A9CfF42446400',
    feed: '0xfb133Fa4B7b385802B693a293606682Df47109A3',
  },
  {
    symbol: 'SPCX',
    name: 'Space Exploration Technologies Class A',
    token: '0x4a0E65A3EcceC6dBe60AE065F2e7bb85Fae35eEa',
    feed: '0xB265810950ba6c5C0Ff821c9963014a56fD8Bffb',
  },
  {
    symbol: 'TSLA',
    name: 'Tesla',
    token: '0x322F0929c4625eD5bAd873c95208D54E1c003b2d',
    feed: '0x4A1166a659A55625345e9515b32adECea5547C38',
  },
];

export const ROBINHOOD_STOCK_MARKETS: readonly MarketSeed[] = STOCKS.map((m) => ({
  ...m,
  kind: 'stock' as const,
  priceChainId: ROBINHOOD_CHAIN_ID,
}));

const RH = ROBINHOOD_CHAIN_ID;
const ARB = ARBITRUM_CHAIN_ID;
const coin = (symbol: string, name: string, priceChainId: number, feed: string): MarketSeed => ({
  symbol,
  name,
  kind: 'crypto',
  priceChainId,
  feed,
  token: null,
});

export const CRYPTO_MARKETS: readonly MarketSeed[] = [
  coin('BTC', 'Bitcoin', RH, '0xa2c5184bF03d373Dc9dE4876eb4Bce595B460251'),
  coin('ETH', 'Ethereum', RH, '0x78F3556b67E17Df817D51Ef5a990cDaF09E8d3A9'),
  coin('LINK', 'Chainlink', RH, '0xe86e3422Aa9B5e8ee9f3E41a63975bC387A8bce9'),
  coin('ENA', 'Ethena', RH, '0x2A291496b3aa19d8948e442Ef28Ee952f3Ee97E8'),
  coin('SOL', 'Solana', ARB, '0x24ceA4b8ce57cdA5058b924B9B9987992450590c'),
  coin('XRP', 'XRP', ARB, '0xB4AD57B52aB9141de9926a3e0C8dc6264c2ef205'),
  coin('BNB', 'BNB', ARB, '0x6970460aabF80C5BE983C6b74e5D06dEDCA95D4A'),
  coin('ADA', 'Cardano', ARB, '0xD9f615A9b820225edbA2d821c4A696a0924051c6'),
  coin('AVAX', 'Avalanche', ARB, '0x8bf61728eeDCE2F32c456454d87B5d6eD6150208'),
  coin('DOT', 'Polkadot', ARB, '0xa6bC5bAF2000424e90434bA7104ee399dEe80DEc'),
  coin('LTC', 'Litecoin', ARB, '0x5698690a7B7B84F6aa985ef7690A8A7288FBc9c8'),
  coin('UNI', 'Uniswap', ARB, '0x9C917083fDb403ab5ADbEC26Ee294f6EcAda2720'),
  coin('AAVE', 'Aave', ARB, '0xaD1d5344AaDE45F43E596773Bcc4c423EAbdD034'),
  coin('NEAR', 'NEAR Protocol', ARB, '0xBF5C3fB2633e924598A46B9D07a174a9DBcF57C0'),
  coin('ATOM', 'Cosmos', ARB, '0xCDA67618e51762235eacA373894F0C79256768fa'),
  coin('SUI', 'Sui', ARB, '0x4a85B128EBDaFC24d5CB611e161376ffDECeB289'),
  coin('TON', 'Toncoin', ARB, '0x0301e5D0A8f7490444ebd1921E3d0f0fe7722786'),
];

/** Every seeded market: stocks first, then coins. */
export const MARKET_SEEDS: readonly MarketSeed[] = [...ROBINHOOD_STOCK_MARKETS, ...CRYPTO_MARKETS];

/**
 * Free, keyless RPC endpoints per price chain, fastest first. Picked by a benchmark on
 * 2026-12-11 (median of 5 eth_blockNumber calls, plus a 30-call JSON-RPC batch, which the
 * history reads need): Arbitrum publicnode 216 ms, official arb1 283 ms; Robinhood official
 * 299 ms, publicnode 600 ms. dRPC's free tier rejects batches; Ankr now needs a key.
 * See docs/DECISIONS.md. An env URL (ROBINHOOD_RPC_URL / ARBITRUM_RPC_URL) goes first.
 */
export const PUBLIC_RPCS_BY_CHAIN: Readonly<Record<number, readonly string[]>> = {
  [ROBINHOOD_CHAIN_ID]: [ROBINHOOD_PUBLIC_RPC, 'https://robinhood-rpc.publicnode.com'],
  [ARBITRUM_CHAIN_ID]: ['https://arbitrum-one-rpc.publicnode.com', ARBITRUM_PUBLIC_RPC],
};

/** The primary public RPC per price chain. */
export const PUBLIC_RPC_BY_CHAIN: Readonly<Record<number, string>> = Object.fromEntries(
  Object.entries(PUBLIC_RPCS_BY_CHAIN).flatMap(([id, urls]) => (urls[0] ? [[id, urls[0]]] : [])),
);

/** Endpoints to try for a chain: the configured one first, then the public ones. */
export function rpcUrlsFor(chainId: number, configured?: string): string[] {
  const list = [...(configured ? [configured] : []), ...(PUBLIC_RPCS_BY_CHAIN[chainId] ?? [])];
  return [...new Set(list)];
}

/**
 * A fetch for JSON-RPC that fails over: a request to one of `urls` that errors, times out
 * or gets a 429/5xx is sent to the next one. Requests to other URLs pass through.
 */
export function rpcFallbackFetch(
  urls: readonly string[],
  base: typeof fetch = fetch,
): typeof fetch {
  return (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const start = urls.indexOf(url);
    if (start < 0) return base(input, init);
    let last: unknown;
    for (let i = start; i < urls.length; i++) {
      const target = urls[i] ?? url;
      try {
        const res = await base(target, init);
        if (res.status !== 429 && res.status < 500) return res;
        last = new Error(`RPC ${target} answered ${String(res.status)}`);
      } catch (e) {
        last = e;
      }
    }
    throw last instanceof Error ? last : new Error('All RPC endpoints failed');
  }) as typeof fetch;
}

// AggregatorV3Interface selectors (keccak-256 of the signatures).
const LATEST_ROUND_DATA = '0xfeaf968c'; // latestRoundData()
const DECIMALS = '0x313ce567'; // decimals()

export class PriceFeedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PriceFeedError';
  }
}

export interface FeedReading {
  /** Answer scaled to 8 decimals. */
  priceE8: bigint;
  updatedAt: Date;
}

export interface ReadFeedOptions {
  rpcUrl: string;
  timeoutMs?: number;
  retries?: number;
  fetchImpl?: typeof fetch;
}

async function ethCall(opts: ReadFeedOptions, to: string, data: string): Promise<string> {
  const f = opts.fetchImpl ?? fetch;
  const attempts = (opts.retries ?? 2) + 1;
  let last: unknown;
  for (let i = 0; i < attempts; i++) {
    try {
      const res = await f(opts.rpcUrl, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'eth_call',
          params: [{ to, data }, 'latest'],
        }),
        signal: AbortSignal.timeout(opts.timeoutMs ?? 5_000),
      });
      if (!res.ok) throw new PriceFeedError(`RPC answered HTTP ${res.status}`);
      const body = (await res.json()) as { result?: string; error?: { message?: string } };
      if (body.error) throw new PriceFeedError(`RPC error: ${body.error.message ?? 'unknown'}`);
      if (typeof body.result !== 'string' || !/^0x[0-9a-fA-F]*$/.test(body.result)) {
        throw new PriceFeedError('RPC returned no result');
      }
      return body.result;
    } catch (err) {
      last = err;
      // Back off 200 ms, 400 ms… (reads are safe to retry).
      if (i < attempts - 1) await new Promise((r) => setTimeout(r, 200 * 2 ** i));
    }
  }
  throw last instanceof Error ? last : new PriceFeedError('RPC call failed');
}

function word(hex: string, i: number): bigint {
  const w = hex.slice(2 + i * 64, 2 + (i + 1) * 64);
  if (w.length !== 64) throw new PriceFeedError('Short RPC result');
  return BigInt(`0x${w}`);
}

function signed(v: bigint): bigint {
  return v >= 1n << 255n ? v - (1n << 256n) : v;
}

/** Reads a Chainlink feed's latest answer, scaled to 8 decimals. */
export async function readFeed(feed: string, opts: ReadFeedOptions): Promise<FeedReading> {
  const [round, dec] = await Promise.all([
    ethCall(opts, feed, LATEST_ROUND_DATA),
    ethCall(opts, feed, DECIMALS),
  ]);
  const decimals = Number(word(dec, 0));
  const answer = signed(word(round, 1));
  const updatedAt = Number(word(round, 3));
  if (answer <= 0n) throw new PriceFeedError('Feed answer is not positive');
  if (updatedAt === 0) throw new PriceFeedError('Feed round is incomplete');
  const priceE8 =
    decimals === 8
      ? answer
      : decimals > 8
        ? answer / 10n ** BigInt(decimals - 8)
        : answer * 10n ** BigInt(8 - decimals);
  return { priceE8, updatedAt: new Date(updatedAt * 1000) };
}

// getRoundData(uint80): keccak-256 selector, checked with viem's toFunctionSelector.
const GET_ROUND_DATA = '0x9a6fc8f5';

export interface FeedPoint {
  roundId: bigint;
  /** Answer scaled to 8 decimals. */
  priceE8: bigint;
  updatedAt: Date;
}

function scaleTo8(answer: bigint, decimals: number): bigint {
  if (decimals === 8) return answer;
  return decimals > 8 ? answer / 10n ** BigInt(decimals - 8) : answer * 10n ** BigInt(8 - decimals);
}

/**
 * The feed's last `points` answers, oldest first: real oracle updates, not samples.
 *
 * A proxy round id is (phaseId << 64) | aggregatorRoundId, and earlier rounds of the same
 * phase are aggregatorRoundId - 1, - 2, … (Chainlink, "Getting Historical Data":
 * https://docs.chain.link/data-feeds/historical-data). History stops at the phase start.
 * All past rounds are read in one JSON-RPC batch request; rounds the node cannot return
 * are skipped.
 */
export async function readFeedHistory(
  feed: string,
  opts: ReadFeedOptions & { points?: number },
): Promise<FeedPoint[]> {
  const [round, dec] = await Promise.all([
    ethCall(opts, feed, LATEST_ROUND_DATA),
    ethCall(opts, feed, DECIMALS),
  ]);
  const decimals = Number(word(dec, 0));
  const latestId = word(round, 0);
  const latest: FeedPoint = {
    roundId: latestId,
    priceE8: scaleTo8(signed(word(round, 1)), decimals),
    updatedAt: new Date(Number(word(round, 3)) * 1000),
  };
  const phase = latestId >> 64n;
  const aggRound = latestId & ((1n << 64n) - 1n);
  const want = BigInt(Math.max(0, Math.min((opts.points ?? 24) - 1, 200)));
  const ids: bigint[] = [];
  for (let r = aggRound - 1n; r >= 1n && BigInt(ids.length) < want; r--) {
    ids.push((phase << 64n) | r);
  }
  if (ids.length === 0) return [latest];

  const f = opts.fetchImpl ?? fetch;
  let past: FeedPoint[] = [];
  // Public RPCs rate-limit bursts (HTTP 429 or per-call errors), so retry with backoff
  // until most rounds came back. Reads are safe to retry.
  const attempts = (opts.retries ?? 2) + 1;
  for (let attempt = 0; attempt < attempts; attempt++) {
    if (attempt > 0) await new Promise((r) => setTimeout(r, 400 * 2 ** (attempt - 1)));
    past = await readRounds(f, opts, feed, ids, decimals);
    if (past.length * 2 >= ids.length) break;
  }
  return [...past.sort((a, b) => (a.roundId < b.roundId ? -1 : 1)), latest];
}

/**
 * A longer price series for backtests: `points` real oracle rounds spread evenly (by round
 * number) over roughly the last `days` days of the current phase, oldest first. Each
 * point is an actual round's answer and timestamp; nothing is interpolated. The round
 * spacing comes from probing a round `PROBE` rounds back. History stops at the phase
 * start (https://docs.chain.link/data-feeds/historical-data).
 */
export async function readFeedSeries(
  feed: string,
  opts: ReadFeedOptions & { days?: number; points?: number },
): Promise<FeedPoint[]> {
  const PROBE = 500n;
  const [round, dec] = await Promise.all([
    ethCall(opts, feed, LATEST_ROUND_DATA),
    ethCall(opts, feed, DECIMALS),
  ]);
  const decimals = Number(word(dec, 0));
  const latestId = word(round, 0);
  const latest: FeedPoint = {
    roundId: latestId,
    priceE8: scaleTo8(signed(word(round, 1)), decimals),
    updatedAt: new Date(Number(word(round, 3)) * 1000),
  };
  const phase = latestId >> 64n;
  const agg = latestId & ((1n << 64n) - 1n);
  if (agg <= 1n) return [latest];
  const f = opts.fetchImpl ?? fetch;

  // Seconds per round, measured.
  const probeAgg = agg > PROBE ? agg - PROBE : 1n;
  const [probe] = await readRounds(f, opts, feed, [(phase << 64n) | probeAgg], decimals);
  const secs =
    probe && agg > probeAgg
      ? Math.max(
          1,
          (latest.updatedAt.getTime() - probe.updatedAt.getTime()) / 1000 / Number(agg - probeAgg),
        )
      : 3600;
  const points = Math.max(10, Math.min(opts.points ?? 360, 1000));
  // Never spread wider than the phase actually goes back.
  const roundsWanted = Math.min(((opts.days ?? 180) * 86_400) / secs, Number(agg - 1n));
  const stride = BigInt(Math.max(1, Math.round(roundsWanted / (points - 1))));
  const ids: bigint[] = [];
  for (let k = 1n; ids.length < points - 1; k++) {
    const r = agg - k * stride;
    if (r < 1n) break;
    ids.push((phase << 64n) | r);
  }

  // Small paced batches; each retry asks again only for the rounds still missing.
  const out: FeedPoint[] = [];
  const attempts = (opts.retries ?? 2) + 2;
  for (let i = 0; i < ids.length; i += 30) {
    let missing = ids.slice(i, i + 30);
    for (let attempt = 0; attempt < attempts && missing.length > 0; attempt++) {
      await new Promise((r) => setTimeout(r, attempt === 0 ? 120 : 600 * 2 ** (attempt - 1)));
      const got = await readRounds(f, opts, feed, missing, decimals);
      out.push(...got);
      const have = new Set(got.map((p) => p.roundId));
      missing = missing.filter((id) => !have.has(id));
    }
  }
  out.push(latest);
  const seen = new Set<bigint>();
  return out
    .filter((p) => (seen.has(p.roundId) ? false : (seen.add(p.roundId), true)))
    .sort((a, b) => a.updatedAt.getTime() - b.updatedAt.getTime());
}

async function readRounds(
  f: typeof fetch,
  opts: ReadFeedOptions,
  feed: string,
  ids: bigint[],
  decimals: number,
): Promise<FeedPoint[]> {
  let past: FeedPoint[] = [];
  try {
    const res = await f(opts.rpcUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(
        ids.map((id, i) => ({
          jsonrpc: '2.0',
          id: i,
          method: 'eth_call',
          params: [
            { to: feed, data: GET_ROUND_DATA + id.toString(16).padStart(64, '0') },
            'latest',
          ],
        })),
      ),
      signal: AbortSignal.timeout(opts.timeoutMs ?? 8_000),
    });
    if (res.ok) {
      const body = await res.json();
      if (Array.isArray(body)) {
        past = (body as { result?: unknown }[]).flatMap((b) => {
          if (typeof b.result !== 'string' || !/^0x[0-9a-fA-F]{320,}$/.test(b.result)) return [];
          const answer = signed(word(b.result, 1));
          const updatedAt = Number(word(b.result, 3));
          if (answer <= 0n || updatedAt === 0) return [];
          return [
            {
              roundId: word(b.result, 0),
              priceE8: scaleTo8(answer, decimals),
              updatedAt: new Date(updatedAt * 1000),
            },
          ];
        });
      }
    }
  } catch {
    // History is best effort; the latest answer is still real.
  }
  return past;
}
