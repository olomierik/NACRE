import type {
  ChatCompletion,
  ChatCompletionChunk,
  ChatCompletionRequest,
  ChatMessage,
  FinishReason,
  Usage,
} from '@nacre/shared';
import { EventSourceParserStream } from 'eventsource-parser/stream';
import { z } from 'zod';
import { badResponse, fromHttpStatus, mapUnknownError } from './errors.js';
import { CallController } from './timeouts.js';
import {
  UpstreamError,
  type ProviderAdapter,
  type UpstreamCtx,
  type UpstreamModel,
} from './types.js';

/**
 * Native adapter for the Gemini API (`generateContent` / `streamGenerateContent?alt=sse`,
 * REST, `x-goog-api-key` header). Field names and enums from the API reference, fetched
 * 2026-12-02:
 *   https://aistudio.google.com/api-reference/generate-content/generate-content.md.txt
 *   https://aistudio.google.com/api-reference/generate-content.md.txt  (FinishReason, UsageMetadata)
 *   https://aistudio.google.com/docs/function-calling.md.txt
 *   https://aistudio.google.com/docs/thinking.md.txt  (thought parts and signatures)
 * Base URL: https://generativelanguage.googleapis.com/v1beta
 */

const DEFAULT_IDLE_MS = 120_000;
const DEFAULT_TOTAL_MS = 600_000;

// --- Gemini wire types (subset we use) -----------------------------------------------

interface GPart {
  text?: string;
  thought?: boolean;
  thoughtSignature?: string;
  inlineData?: { mimeType: string; data: string };
  functionCall?: { name: string; args?: Record<string, unknown>; id?: string };
  functionResponse?: { name: string; response: Record<string, unknown>; id?: string };
}
interface GContent {
  role: 'user' | 'model';
  parts: GPart[];
}

const usageSchema = z
  .object({
    promptTokenCount: z.number().optional(),
    cachedContentTokenCount: z.number().optional(),
    candidatesTokenCount: z.number().optional(),
    toolUsePromptTokenCount: z.number().optional(),
    thoughtsTokenCount: z.number().optional(),
  })
  .loose();

const responseSchema = z
  .object({
    candidates: z
      .array(
        z
          .object({
            content: z
              .object({ parts: z.array(z.looseObject({})).optional() })
              .loose()
              .optional(),
            finishReason: z.string().optional(),
          })
          .loose(),
      )
      .optional(),
    promptFeedback: z.object({ blockReason: z.string().optional() }).loose().optional(),
    usageMetadata: usageSchema.optional(),
    responseId: z.string().optional(),
    modelVersion: z.string().optional(),
  })
  .loose();
type GResponse = z.infer<typeof responseSchema>;

// --- Tool call ids carry the Gemini function name and thought signature ---------------

/**
 * Gemini needs each function call's `thoughtSignature` back on later turns
 * (MISSING_THOUGHT_SIGNATURE otherwise), and function responses need the function
 * name. OpenAI clients echo only the tool call `id`, so we pack both into it.
 */
const ID_PREFIX = 'call_g1_';

export function encodeCallId(call: {
  name: string;
  id?: string;
  thoughtSignature?: string;
}): string {
  const payload = JSON.stringify({
    n: call.name,
    ...(call.id ? { i: call.id } : {}),
    ...(call.thoughtSignature ? { s: call.thoughtSignature } : {}),
  });
  return ID_PREFIX + Buffer.from(payload, 'utf8').toString('base64url');
}

export function decodeCallId(
  id: string,
): { name: string; id?: string; thoughtSignature?: string } | null {
  if (!id.startsWith(ID_PREFIX)) return null;
  try {
    const v = JSON.parse(Buffer.from(id.slice(ID_PREFIX.length), 'base64url').toString('utf8')) as {
      n?: unknown;
      i?: unknown;
      s?: unknown;
    };
    if (typeof v.n !== 'string') return null;
    return {
      name: v.n,
      ...(typeof v.i === 'string' ? { id: v.i } : {}),
      ...(typeof v.s === 'string' ? { thoughtSignature: v.s } : {}),
    };
  } catch {
    return null;
  }
}

// --- Request ---------------------------------------------------------------------------

const invalid = (message: string, param: string | null = 'messages') =>
  new UpstreamError({
    status: 400,
    type: 'invalid_request_error',
    message,
    code: 'invalid_request',
    param,
    retryable: false,
  });

function textOf(
  content: string | { type: string; text?: string; refusal?: string }[] | null | undefined,
): string {
  if (content == null) return '';
  if (typeof content === 'string') return content;
  return content.map((p) => p.text ?? p.refusal ?? '').join('');
}

function imagePart(url: string): GPart {
  const m = /^data:([^;,]+);base64,(.*)$/s.exec(url);
  if (!m) {
    // Gemini takes images inline or as uploaded files; we don't fetch remote URLs
    // server-side (that would be an SSRF vector).
    throw invalid('This model needs images as base64 data URLs (data:image/png;base64,…).');
  }
  return { inlineData: { mimeType: m[1] ?? '', data: m[2] ?? '' } };
}

function parseArgs(args: string, name: string): Record<string, unknown> {
  if (args.trim() === '') return {};
  try {
    const v: unknown = JSON.parse(args);
    if (typeof v === 'object' && v !== null && !Array.isArray(v))
      return v as Record<string, unknown>;
  } catch {
    // fall through
  }
  throw invalid(`The arguments of tool call "${name}" must be a JSON object.`);
}

/** A function result must be an object; JSON objects pass through, anything else is wrapped. */
function responseObject(content: string): Record<string, unknown> {
  try {
    const v: unknown = JSON.parse(content);
    if (typeof v === 'object' && v !== null && !Array.isArray(v))
      return v as Record<string, unknown>;
  } catch {
    // not JSON
  }
  return { result: content };
}

export function toGeminiContents(messages: ChatMessage[]): {
  system: string[];
  contents: GContent[];
} {
  const system: string[] = [];
  const contents: GContent[] = [];
  const callNames = new Map<string, string>();
  const push = (role: GContent['role'], parts: GPart[]) => {
    if (parts.length === 0) return;
    const prev = contents.at(-1);
    // Merge consecutive same-role turns (e.g. several tool results).
    if (prev?.role === role) prev.parts.push(...parts);
    else contents.push({ role, parts });
  };

  for (const m of messages) {
    switch (m.role) {
      case 'system':
      case 'developer':
        system.push(textOf(m.content));
        break;
      case 'user':
        push(
          'user',
          typeof m.content === 'string'
            ? [{ text: m.content }]
            : m.content.map((p) =>
                p.type === 'text' ? { text: p.text } : imagePart(p.image_url.url),
              ),
        );
        break;
      case 'assistant': {
        const parts: GPart[] = [];
        const text = textOf(m.content);
        if (text) parts.push({ text });
        for (const tc of m.tool_calls ?? []) {
          const decoded = decodeCallId(tc.id);
          callNames.set(tc.id, tc.function.name);
          parts.push({
            functionCall: {
              name: tc.function.name,
              args: parseArgs(tc.function.arguments, tc.function.name),
              ...(decoded?.id ? { id: decoded.id } : {}),
            },
            ...(decoded?.thoughtSignature ? { thoughtSignature: decoded.thoughtSignature } : {}),
          });
        }
        push('model', parts);
        break;
      }
      case 'tool': {
        const decoded = decodeCallId(m.tool_call_id);
        const name = decoded?.name ?? callNames.get(m.tool_call_id);
        if (!name)
          throw invalid(`No assistant tool call matches tool_call_id "${m.tool_call_id}".`);
        push('user', [
          {
            functionResponse: {
              name,
              response: responseObject(textOf(m.content)),
              ...(decoded?.id ? { id: decoded.id } : {}),
            },
          },
        ]);
        break;
      }
    }
  }
  return { system, contents };
}

const THINKING_LEVEL: Record<string, string> = {
  none: 'MINIMAL',
  minimal: 'MINIMAL',
  low: 'LOW',
  medium: 'MEDIUM',
  high: 'HIGH',
  xhigh: 'XHIGH',
  max: 'XHIGH',
};

/** Dropped (no Gemini equivalent in generateContent): logit_bias, user, parallel_tool_calls. */
export function buildGeminiBody(
  req: ChatCompletionRequest,
  ctx: UpstreamCtx,
): Record<string, unknown> {
  const { system, contents } = toGeminiContents(req.messages);
  const generationConfig: Record<string, unknown> = {};
  const maxTokens = req.max_completion_tokens ?? req.max_tokens;
  if (maxTokens != null) generationConfig.maxOutputTokens = maxTokens;
  if (req.temperature != null) generationConfig.temperature = req.temperature;
  if (req.top_p != null) generationConfig.topP = req.top_p;
  if (req.stop != null)
    generationConfig.stopSequences = Array.isArray(req.stop) ? req.stop : [req.stop];
  if (req.seed != null) generationConfig.seed = req.seed;
  if (req.presence_penalty != null) generationConfig.presencePenalty = req.presence_penalty;
  if (req.frequency_penalty != null) generationConfig.frequencyPenalty = req.frequency_penalty;
  if (req.response_format?.type === 'json_object')
    generationConfig.responseMimeType = 'application/json';
  if (req.response_format?.type === 'json_schema') {
    generationConfig.responseMimeType = 'application/json';
    if (req.response_format.json_schema.schema)
      generationConfig.responseJsonSchema = req.response_format.json_schema.schema;
  }
  if (req.reasoning_effort)
    generationConfig.thinkingConfig = { thinkingLevel: THINKING_LEVEL[req.reasoning_effort] };

  const body: Record<string, unknown> = { contents };
  if (system.length > 0)
    body.systemInstruction = { parts: [{ text: system.filter(Boolean).join('\n\n') }] };
  if (req.tools?.length) {
    body.tools = [
      {
        functionDeclarations: req.tools.map((t) => ({
          name: t.function.name,
          ...(t.function.description ? { description: t.function.description } : {}),
          ...(t.function.parameters ? { parametersJsonSchema: t.function.parameters } : {}),
        })),
      },
    ];
  }
  const c = req.tool_choice;
  if (c !== undefined) {
    const functionCallingConfig =
      c === 'none'
        ? { mode: 'NONE' }
        : c === 'auto'
          ? { mode: 'AUTO' }
          : c === 'required'
            ? { mode: 'ANY' }
            : { mode: 'ANY', allowedFunctionNames: [c.function.name] };
    body.toolConfig = { functionCallingConfig };
  }
  if (Object.keys(generationConfig).length > 0) body.generationConfig = generationConfig;
  const drop = new Set(ctx.unsupportedParams ?? []);
  if (drop.size === 0) return body;
  const keep = (o: Record<string, unknown>) =>
    Object.fromEntries(Object.entries(o).filter(([k]) => !drop.has(k)));
  const kept = keep(body);
  if (kept.generationConfig) kept.generationConfig = keep(generationConfig);
  return kept;
}

// --- Response --------------------------------------------------------------------------

const FILTERED = new Set([
  'SAFETY',
  'RECITATION',
  'LANGUAGE',
  'BLOCKLIST',
  'PROHIBITED_CONTENT',
  'SPII',
  'IMAGE_SAFETY',
  'IMAGE_PROHIBITED_CONTENT',
  'IMAGE_RECITATION',
  'ESCALATION',
]);

export function finishReason(reason: string | undefined, hasToolCalls: boolean): FinishReason {
  if (reason === 'MAX_TOKENS') return 'length';
  if (reason && FILTERED.has(reason)) return 'content_filter';
  return hasToolCalls ? 'tool_calls' : 'stop';
}

export function toUsage(u: z.infer<typeof usageSchema> | undefined): Usage {
  // Thinking tokens are billed as output; tool-use prompt tokens as input.
  const prompt = (u?.promptTokenCount ?? 0) + (u?.toolUsePromptTokenCount ?? 0);
  const completion = (u?.candidatesTokenCount ?? 0) + (u?.thoughtsTokenCount ?? 0);
  return {
    prompt_tokens: prompt,
    completion_tokens: completion,
    total_tokens: prompt + completion,
    prompt_tokens_details: { cached_tokens: u?.cachedContentTokenCount ?? 0 },
    ...(u?.thoughtsTokenCount
      ? { completion_tokens_details: { reasoning_tokens: u.thoughtsTokenCount } }
      : {}),
  };
}

interface Extracted {
  text: string;
  toolCalls: { id: string; type: 'function'; function: { name: string; arguments: string } }[];
}

function extractParts(parts: GPart[] | undefined): Extracted {
  const out: Extracted = { text: '', toolCalls: [] };
  for (const p of parts ?? []) {
    if (p.thought) continue; // thought summaries aren't part of the answer
    if (typeof p.text === 'string') out.text += p.text;
    if (p.functionCall) {
      out.toolCalls.push({
        id: encodeCallId({
          name: p.functionCall.name,
          ...(p.functionCall.id ? { id: p.functionCall.id } : {}),
          ...(p.thoughtSignature ? { thoughtSignature: p.thoughtSignature } : {}),
        }),
        type: 'function',
        function: {
          name: p.functionCall.name,
          arguments: JSON.stringify(p.functionCall.args ?? {}),
        },
      });
    }
  }
  return out;
}

function parseResponse(json: unknown): GResponse {
  const r = responseSchema.safeParse(json);
  if (!r.success) throw badResponse('unexpected shape');
  return r.data;
}

export function toChatCompletion(r: GResponse, fallbackModel: string): ChatCompletion {
  const cand = r.candidates?.[0];
  const { text, toolCalls } = extractParts(cand?.content?.parts);
  const blocked = !cand && r.promptFeedback?.blockReason;
  return {
    id: r.responseId ?? `gen-${Date.now().toString(36)}`,
    object: 'chat.completion',
    created: Math.floor(Date.now() / 1000),
    model: r.modelVersion ?? fallbackModel,
    choices: [
      {
        index: 0,
        message: {
          role: 'assistant',
          content: text || (toolCalls.length > 0 ? null : ''),
          ...(toolCalls.length > 0 ? { tool_calls: toolCalls } : {}),
        },
        finish_reason: blocked
          ? 'content_filter'
          : finishReason(cand?.finishReason, toolCalls.length > 0),
      },
    ],
    usage: toUsage(r.usageMetadata),
  };
}

// --- HTTP ------------------------------------------------------------------------------

const endpoint = (ctx: UpstreamCtx, method: string) =>
  `${ctx.baseUrl.replace(/\/+$/, '')}/models/${encodeURIComponent(ctx.upstreamModelName)}:${method}`;

function headers(ctx: UpstreamCtx): Record<string, string> {
  return { ...ctx.extraHeaders, 'x-goog-api-key': ctx.apiKey, 'content-type': 'application/json' };
}

async function readErrorBody(res: Response): Promise<unknown> {
  try {
    return await res.json();
  } catch {
    return null;
  }
}

async function send(
  ctx: UpstreamCtx,
  call: CallController,
  url: string,
  init: RequestInit,
): Promise<Response> {
  let res: Response;
  try {
    res = await (ctx.fetch ?? fetch)(url, { ...init, signal: call.signal });
  } catch (e) {
    throw new UpstreamError(mapUnknownError(call.translate(e)), { cause: e });
  }
  if (!res.ok) throw new UpstreamError(fromHttpStatus(res.status, await readErrorBody(res)));
  return res;
}

export const geminiAdapter: ProviderAdapter = {
  kind: 'gemini',

  mapError: mapUnknownError,

  async chat(req, ctx) {
    const call = new CallController(ctx.signal);
    call.arm(ctx.totalTimeoutMs ?? DEFAULT_TOTAL_MS, 'total_timeout');
    try {
      const res = await send(ctx, call, endpoint(ctx, 'generateContent'), {
        method: 'POST',
        headers: headers(ctx),
        body: JSON.stringify(buildGeminiBody(req, ctx)),
      });
      let json: unknown;
      try {
        json = await res.json();
      } catch (e) {
        if (call.signal.aborted)
          throw new UpstreamError(mapUnknownError(call.translate(e)), { cause: e });
        throw badResponse('not JSON');
      }
      return toChatCompletion(parseResponse(json), ctx.upstreamModelName);
    } finally {
      call.dispose();
    }
  },

  async chatStream(req, ctx) {
    const call = new CallController(ctx.signal);
    call.arm(ctx.firstTokenTimeoutMs, 'first_token_timeout');
    let res: Response;
    try {
      res = await send(ctx, call, `${endpoint(ctx, 'streamGenerateContent')}?alt=sse`, {
        method: 'POST',
        headers: { ...headers(ctx), accept: 'text/event-stream' },
        body: JSON.stringify(buildGeminiBody(req, ctx)),
      });
    } catch (e) {
      call.dispose();
      throw e;
    }
    const upstreamBody = res.body;
    if (!upstreamBody) {
      call.dispose();
      throw badResponse('empty body');
    }
    const events = upstreamBody
      .pipeThrough(new TextDecoderStream())
      .pipeThrough(new EventSourceParserStream());
    const created = Math.floor(Date.now() / 1000);
    const fallbackId = `gen-${Date.now().toString(36)}`;

    async function* iterate(): AsyncGenerator<ChatCompletionChunk> {
      const reader = events.getReader();
      let finished = false;
      let id = fallbackId;
      let model = ctx.upstreamModelName;
      let started = false;
      let toolIndex = 0;
      let finish: string | undefined;
      let usage: z.infer<typeof usageSchema> | undefined;
      const chunk = (
        delta: ChatCompletionChunk['choices'][number]['delta'],
        reason: FinishReason | null = null,
      ): ChatCompletionChunk => ({
        id,
        object: 'chat.completion.chunk',
        created,
        model,
        choices: [{ index: 0, delta, finish_reason: reason }],
      });
      try {
        for (;;) {
          let next: Awaited<ReturnType<typeof reader.read>>;
          try {
            next = await reader.read();
          } catch (e) {
            throw new UpstreamError(mapUnknownError(call.translate(e)), { cause: e });
          }
          if (next.done) break;
          let json: unknown;
          try {
            json = JSON.parse(next.value.data);
          } catch {
            throw badResponse('malformed stream event');
          }
          if (typeof json === 'object' && json !== null && 'error' in json) {
            const code = Number((json as { error?: { code?: unknown } }).error?.code) || 500;
            throw new UpstreamError(fromHttpStatus(code >= 400 ? code : 500, json));
          }
          const r = parseResponse(json);
          call.arm(ctx.idleTimeoutMs ?? DEFAULT_IDLE_MS, 'idle_timeout');
          if (r.responseId) id = r.responseId;
          if (r.modelVersion) model = r.modelVersion;
          if (r.usageMetadata) usage = r.usageMetadata;
          if (!started) {
            started = true;
            yield chunk({ role: 'assistant', content: '' });
          }
          const cand = r.candidates?.[0];
          const { text, toolCalls } = extractParts(cand?.content?.parts);
          if (text) yield chunk({ content: text });
          for (const tc of toolCalls) {
            // Gemini emits each function call whole, not as argument fragments.
            yield chunk({ tool_calls: [{ index: toolIndex++, ...tc }] });
          }
          if (cand?.finishReason) finish = cand.finishReason;
          else if (!cand && r.promptFeedback?.blockReason) finish = 'PROHIBITED_CONTENT';
        }
        // No [DONE] in Gemini SSE: a stream that closes without a finish reason was cut off.
        if (finish === undefined) throw badResponse('stream ended without a finish reason');
        yield chunk({}, finishReason(finish, toolIndex > 0));
        yield {
          id,
          object: 'chat.completion.chunk',
          created,
          model,
          choices: [],
          usage: toUsage(usage),
        };
        finished = true;
      } finally {
        call.dispose();
        if (!finished) {
          call.controller.abort();
          await reader.cancel().catch(() => undefined);
        }
        reader.releaseLock();
      }
    }
    return iterate();
  },

  async listModels(ctx): Promise<UpstreamModel[]> {
    const call = new CallController(ctx.signal);
    call.arm(ctx.firstTokenTimeoutMs, 'first_token_timeout');
    try {
      const res = await send(ctx, call, `${ctx.baseUrl.replace(/\/+$/, '')}/models`, {
        headers: headers(ctx),
      });
      const json = (await res.json()) as { models?: { name?: unknown }[] };
      return (json.models ?? []).flatMap((m) =>
        typeof m.name === 'string' ? [{ id: m.name.replace(/^models\//, '') }] : [],
      );
    } finally {
      call.dispose();
    }
  },
};
