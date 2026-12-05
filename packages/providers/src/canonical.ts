import type { ChatCompletion, ChatCompletionChunk, Usage } from '@nacre/shared';

/**
 * Reduce an OpenAI-compatible upstream payload to the fields of the OpenAI Chat Completions
 * format, so nothing provider-specific reaches our customers. OpenRouter, for example, adds
 * `provider` (the upstream host), `usage.cost` / `usage.cost_details` (what we pay) and
 * `usage.is_byok` — relayed as-is these reveal our routing and margins. Payloads have already
 * passed `chatCompletionShape` / `chatCompletionChunkShape` (they have a `choices` array).
 */

type Obj = Record<string, unknown>;

const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const num = (v: unknown): number | undefined =>
  typeof v === 'number' && Number.isFinite(v) ? v : undefined;

/** Copy only the listed keys whose values are present (not undefined). */
function pick(src: Obj, keys: readonly string[]): Obj {
  const out: Obj = {};
  for (const k of keys) if (src[k] !== undefined) out[k] = src[k];
  return out;
}

function numericDetails(v: unknown, keys: readonly string[]): Obj | undefined {
  if (!isObj(v)) return undefined;
  const out: Obj = {};
  for (const k of keys) {
    const n = num(v[k]);
    if (n !== undefined) out[k] = n;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

export function canonicalUsage(v: unknown): Usage | undefined {
  if (!isObj(v)) return undefined;
  const prompt = num(v.prompt_tokens) ?? 0;
  const completion = num(v.completion_tokens) ?? 0;
  const usage: Usage = {
    prompt_tokens: prompt,
    completion_tokens: completion,
    total_tokens: num(v.total_tokens) ?? prompt + completion,
  };
  const pd = numericDetails(v.prompt_tokens_details, ['cached_tokens', 'audio_tokens']);
  if (pd) usage.prompt_tokens_details = pd;
  const cd = numericDetails(v.completion_tokens_details, ['reasoning_tokens', 'audio_tokens']);
  if (cd) usage.completion_tokens_details = cd;
  return usage;
}

const TOP = ['id', 'object', 'created', 'model', 'system_fingerprint'] as const;
const CHOICE = ['index', 'finish_reason', 'logprobs'] as const;
const MESSAGE = ['role', 'content', 'refusal', 'tool_calls'] as const;

export function canonicalCompletion(json: unknown): ChatCompletion {
  const src = json as Obj;
  const out = pick(src, TOP);
  out.choices = (src.choices as unknown[]).map((c) => {
    const choice = c as Obj;
    const picked = pick(choice, CHOICE);
    picked.message = isObj(choice.message)
      ? pick(choice.message, MESSAGE)
      : { role: 'assistant', content: null };
    return picked;
  });
  const usage = canonicalUsage(src.usage);
  if (usage) out.usage = usage;
  return out as unknown as ChatCompletion;
}

export function canonicalChunk(json: unknown): ChatCompletionChunk {
  const src = json as Obj;
  const out = pick(src, TOP);
  out.choices = (src.choices as unknown[]).map((c) => {
    const choice = c as Obj;
    const picked = pick(choice, CHOICE);
    picked.delta = isObj(choice.delta) ? pick(choice.delta, MESSAGE) : {};
    return picked;
  });
  // Streams send `usage: null` on every chunk but the last when include_usage is on.
  if (src.usage === null) out.usage = null;
  else {
    const usage = canonicalUsage(src.usage);
    if (usage) out.usage = usage;
  }
  return out as unknown as ChatCompletionChunk;
}
