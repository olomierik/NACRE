import type { RedisClient } from '../../lib/redis.js';

/**
 * Token buckets per API key and per account, checked and consumed atomically in Redis
 * (Redis server time, so API instances' clocks don't matter). Capacity = one minute of
 * requests, refilled continuously.
 */
const SCRIPT = `
local t = redis.call('TIME')
local now = tonumber(t[1]) * 1000 + math.floor(tonumber(t[2]) / 1000)
local n = #KEYS
local tokens = {}
local ok = 1
local limiting = 0
for i = 1, n do
  local cap = tonumber(ARGV[i])
  local rate = cap / 60000
  local b = redis.call('HMGET', KEYS[i], 'tokens', 'ts')
  local tk = tonumber(b[1])
  local ts = tonumber(b[2])
  if tk == nil then tk = cap; ts = now end
  tk = math.min(cap, tk + (now - ts) * rate)
  tokens[i] = tk
  if tk < 1 and ok == 1 then ok = 0; limiting = i end
end
local result = {ok, limiting}
for i = 1, n do
  local cap = tonumber(ARGV[i])
  local tk = tokens[i]
  if ok == 1 then tk = tk - 1 end
  redis.call('HSET', KEYS[i], 'tokens', tostring(tk), 'ts', tostring(now))
  redis.call('PEXPIRE', KEYS[i], 61000)
  local wait = 0
  if tk < 1 then wait = math.ceil((1 - tk) / (cap / 60000)) end
  table.insert(result, math.floor(tk))
  table.insert(result, wait)
end
return result
`;

export interface Bucket {
  key: string;
  perMinute: number;
}

export interface RateLimitResult {
  allowed: boolean;
  /** Bucket that denied the request, if any. */
  limitedBy: string | null;
  /** Lowest remaining whole requests across buckets (after this request). */
  remaining: number;
  /** Limit of the most constraining bucket. */
  limit: number;
  /** Milliseconds until one more request would be allowed by the limiting bucket. */
  retryAfterMs: number;
}

export async function consume(redis: RedisClient, buckets: Bucket[]): Promise<RateLimitResult> {
  const raw = (await redis.eval(
    SCRIPT,
    buckets.length,
    ...buckets.map((b) => `rl:${b.key}`),
    ...buckets.map((b) => String(b.perMinute)),
  )) as number[];
  const allowed = raw[0] === 1;
  const limitingIdx = (raw[1] ?? 0) - 1;
  let remaining = Number.POSITIVE_INFINITY;
  let limit = Number.POSITIVE_INFINITY;
  buckets.forEach((b, i) => {
    const r = Math.max(0, raw[2 + i * 2] ?? 0);
    if (r < remaining || (r === remaining && b.perMinute < limit)) {
      remaining = r;
      limit = b.perMinute;
    }
  });
  const limiting = limitingIdx >= 0 ? buckets[limitingIdx] : undefined;
  return {
    allowed,
    limitedBy: limiting?.key ?? null,
    remaining,
    limit: limiting?.perMinute ?? limit,
    retryAfterMs: limiting ? (raw[3 + limitingIdx * 2] ?? 1000) : 0,
  };
}
