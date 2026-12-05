import Anthropic from '@anthropic-ai/sdk';
import type {
  ChatCompletion,
  ChatCompletionChunk,
  ChatCompletionRequest,
  ChatMessage,
  FinishReason,
  Usage,
} from '@nacre/shared';
import { badResponse, fromHttpStatus, mapUnknownError } from './errors.js';
import { CallController } from './timeouts.js';
import {
  UpstreamError,
  type ProviderAdapter,
  type UpstreamCtx,
  type UpstreamModel,
} from './types.js';

/**
 * Native adapter for the Claude Messages API, using the official SDK (@anthropic-ai/sdk
 * 1.16.0, which sends `anthropic-version: 2026-10-21`). Translates OpenAI Chat Completions
 * ↔ Messages. Sources (fetched 2026-12-02):
 *   https://platform.claude.com/docs/en/api/messages/create.md   (params, usage, stop reasons)
 *   https://platform.claude.com/docs/en/build-with-claude/streaming.md   (event types, error events)
 *   https://platform.claude.com/docs/en/build-with-claude/structured-outputs.md   (output_config.format)
 *   https://platform.claude.com/docs/en/agents-and-tools/tool-use/overview.md   (tools, tool_choice)
 *   https://platform.claude.com/docs/en/build-with-claude/vision.md   (image sources)
 *   https://platform.claude.com/docs/en/api/migration-2026-10-21   (sampling params removed)
 */

const DEFAULT_MAX_TOKENS_NONSTREAM = 16_000;
const DEFAULT_MAX_TOKENS_STREAM = 64_000;
const DEFAULT_IDLE_MS = 120_000;
const DEFAULT_TOTAL_MS = 600_000;

/** Added to `system` for OpenAI `json_object` mode, which has no schema to enforce. */
export const JSON_OBJECT_INSTRUCTION = 'Respond with a single valid JSON object and nothing else.';

const IMAGE_TYPES = new Set(['image/jpeg', 'image/png', 'image/gif', 'image/webp']);
type ImageMedia = 'image/jpeg' | 'image/png' | 'image/gif' | 'image/webp';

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

function imageBlock(url: string): Anthropic.ImageBlockParam {
  const m = /^data:([^;,]+);base64,(.*)$/s.exec(url);
  if (m) {
    const media = m[1] ?? '';
    if (!IMAGE_TYPES.has(media))
      throw invalid(`Unsupported image type ${media}. Use JPEG, PNG, GIF or WebP.`);
    return {
      type: 'image',
      source: { type: 'base64', media_type: media as ImageMedia, data: m[2] ?? '' },
    };
  }
  if (/^https?:\/\//i.test(url)) return { type: 'image', source: { type: 'url', url } };
  throw invalid('image_url must be an https URL or a base64 data URL.');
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

/** OpenAI messages → Claude `system` + `messages`. */
export function toClaudeMessages(messages: ChatMessage[]): {
  system: string[];
  messages: Anthropic.MessageParam[];
} {
  const system: string[] = [];
  const out: Anthropic.MessageParam[] = [];

  for (const m of messages) {
    switch (m.role) {
      case 'system':
      case 'developer':
        // Claude takes one top-level system prompt; OpenAI allows them anywhere.
        system.push(textOf(m.content));
        break;
      case 'user': {
        const content: Anthropic.ContentBlockParam[] | string =
          typeof m.content === 'string'
            ? m.content
            : m.content.map((p) =>
                p.type === 'text'
                  ? { type: 'text' as const, text: p.text }
                  : imageBlock(p.image_url.url),
              );
        out.push({ role: 'user', content });
        break;
      }
      case 'assistant': {
        const blocks: Anthropic.ContentBlockParam[] = [];
        const text = textOf(m.content);
        if (text) blocks.push({ type: 'text', text });
        for (const tc of m.tool_calls ?? []) {
          blocks.push({
            type: 'tool_use',
            id: tc.id,
            name: tc.function.name,
            input: parseArgs(tc.function.arguments, tc.function.name),
          });
        }
        if (blocks.length > 0) out.push({ role: 'assistant', content: blocks });
        break;
      }
      case 'tool': {
        const result: Anthropic.ToolResultBlockParam = {
          type: 'tool_result',
          tool_use_id: m.tool_call_id,
          content: textOf(m.content),
        };
        // All results for one assistant turn go in a single user message, so parallel
        // tool calls keep working (tool-use docs).
        const prev = out.at(-1);
        if (
          prev?.role === 'user' &&
          Array.isArray(prev.content) &&
          prev.content.every((b) => b.type === 'tool_result')
        ) {
          prev.content.push(result);
        } else {
          out.push({ role: 'user', content: [result] });
        }
        break;
      }
    }
  }
  return { system, messages: out };
}

function toolChoice(req: ChatCompletionRequest): Anthropic.ToolChoice | undefined {
  const noParallel = req.parallel_tool_calls === false ? { disable_parallel_tool_use: true } : {};
  const c = req.tool_choice;
  if (c === undefined)
    return req.parallel_tool_calls === false ? { type: 'auto', ...noParallel } : undefined;
  if (c === 'none') return { type: 'none' };
  if (c === 'auto') return { type: 'auto', ...noParallel };
  // Newer Claude models reject forced tool use (`any`/`tool`) with a 400; we pass it on
  // unchanged rather than silently weakening the request.
  if (c === 'required') return { type: 'any', ...noParallel };
  return { type: 'tool', name: c.function.name, ...noParallel };
}

const EFFORT: Record<string, Anthropic.OutputConfig['effort']> = {
  none: 'low',
  minimal: 'low',
  low: 'low',
  medium: 'medium',
  high: 'high',
  xhigh: 'xhigh',
  max: 'max',
};

/**
 * Build the Messages request. Dropped on purpose: `temperature`, `top_p` (API version
 * 2026-10-21 rejects sampling params on every model), `presence_penalty`,
 * `frequency_penalty`, `logit_bias`, `logprobs`, `top_logprobs`, `seed` (no equivalent).
 */
export function buildClaudeBody(
  req: ChatCompletionRequest,
  ctx: UpstreamCtx,
  stream: boolean,
): Anthropic.MessageCreateParamsNonStreaming {
  const { system, messages } = toClaudeMessages(req.messages);
  if (req.response_format?.type === 'json_object') system.push(JSON_OBJECT_INSTRUCTION);

  const requested = req.max_completion_tokens ?? req.max_tokens ?? null;
  const fallback = stream ? DEFAULT_MAX_TOKENS_STREAM : DEFAULT_MAX_TOKENS_NONSTREAM;
  const max_tokens = requested ?? Math.min(fallback, ctx.maxOutputTokens ?? fallback);

  const outputConfig: Anthropic.OutputConfig = {};
  if (req.response_format?.type === 'json_schema') {
    outputConfig.format = {
      type: 'json_schema',
      schema: req.response_format.json_schema.schema ?? { type: 'object' },
    };
  }
  if (req.reasoning_effort) outputConfig.effort = EFFORT[req.reasoning_effort] ?? null;

  const body: Anthropic.MessageCreateParamsNonStreaming = {
    model: ctx.upstreamModelName,
    max_tokens,
    messages,
  };
  if (system.length > 0) body.system = system.filter(Boolean).join('\n\n');
  if (req.stop != null) body.stop_sequences = Array.isArray(req.stop) ? req.stop : [req.stop];
  if (req.user) body.metadata = { user_id: req.user };
  if (req.tools?.length) {
    body.tools = req.tools.map((t) => ({
      name: t.function.name,
      ...(t.function.description ? { description: t.function.description } : {}),
      input_schema: (t.function.parameters ?? {
        type: 'object',
        properties: {},
      }) as Anthropic.Tool.InputSchema,
      ...(t.function.strict ? { strict: true } : {}),
    }));
  }
  const choice = toolChoice(req);
  if (choice) body.tool_choice = choice;
  if (Object.keys(outputConfig).length > 0) body.output_config = outputConfig;
  const drop = new Set(ctx.unsupportedParams ?? []);
  if (drop.size === 0) return body;
  return Object.fromEntries(
    Object.entries(body).filter(([k]) => !drop.has(k)),
  ) as unknown as Anthropic.MessageCreateParamsNonStreaming;
}

export function finishReason(stop: Anthropic.StopReason | null): FinishReason {
  switch (stop) {
    case 'max_tokens':
    case 'model_context_window_exceeded':
      return 'length';
    case 'tool_use':
      return 'tool_calls';
    case 'refusal':
      return 'content_filter';
    default:
      return 'stop';
  }
}

/** Claude usage → OpenAI usage. Prompt tokens include cache reads and writes. */
export function toUsage(u: {
  input_tokens?: number | null;
  output_tokens?: number | null;
  cache_read_input_tokens?: number | null;
  cache_creation_input_tokens?: number | null;
}): Usage {
  const cacheRead = u.cache_read_input_tokens ?? 0;
  const prompt = (u.input_tokens ?? 0) + cacheRead + (u.cache_creation_input_tokens ?? 0);
  const completion = u.output_tokens ?? 0;
  return {
    prompt_tokens: prompt,
    completion_tokens: completion,
    total_tokens: prompt + completion,
    prompt_tokens_details: { cached_tokens: cacheRead },
  };
}

export function toChatCompletion(msg: Anthropic.Message): ChatCompletion {
  let text = '';
  const toolCalls: NonNullable<ChatCompletion['choices'][number]['message']['tool_calls']> = [];
  for (const b of msg.content) {
    if (b.type === 'text') text += b.text;
    else if (b.type === 'tool_use') {
      toolCalls.push({
        id: b.id,
        type: 'function',
        function: { name: b.name, arguments: JSON.stringify(b.input) },
      });
    }
    // thinking / redacted_thinking and server-tool blocks have no Chat Completions form.
  }
  return {
    id: msg.id,
    object: 'chat.completion',
    created: Math.floor(Date.now() / 1000),
    model: msg.model,
    choices: [
      {
        index: 0,
        message: {
          role: 'assistant',
          content: text || (toolCalls.length > 0 ? null : ''),
          ...(toolCalls.length > 0 ? { tool_calls: toolCalls } : {}),
        },
        finish_reason: finishReason(msg.stop_reason),
      },
    ],
    usage: toUsage(msg.usage),
  };
}

const TYPE_STATUS: Record<string, number> = {
  invalid_request_error: 400,
  authentication_error: 401,
  billing_error: 402,
  permission_error: 403,
  not_found_error: 404,
  request_too_large: 413,
  rate_limit_error: 429,
  api_error: 500,
  overloaded_error: 529,
};

/** SDK error (HTTP or in-stream `error` event) → canonical error. */
export function mapClaudeError(e: unknown, call?: CallController): UpstreamError {
  if (e instanceof UpstreamError) return e;
  const translated = call ? call.translate(e) : e;
  if (translated !== e) return new UpstreamError(mapUnknownError(translated), { cause: e });
  if (e instanceof Anthropic.APIUserAbortError || e instanceof Anthropic.APIConnectionError) {
    return new UpstreamError(mapUnknownError(e), { cause: e });
  }
  if (e instanceof Anthropic.APIError) {
    // The SDK types the error body as `any`; narrow it before use.
    const body: unknown = e.error;
    const errType =
      typeof body === 'object' &&
      body !== null &&
      typeof (body as { error?: { type?: unknown } }).error?.type === 'string'
        ? (body as { error: { type: string } }).error.type
        : '';
    // Undefined for errors raised from an in-stream `error` event.
    const httpStatus: unknown = e.status;
    const status = typeof httpStatus === 'number' ? httpStatus : (TYPE_STATUS[errType] ?? 500);
    return new UpstreamError(fromHttpStatus(status, body), { cause: e });
  }
  return new UpstreamError(mapUnknownError(e), { cause: e });
}

function client(ctx: UpstreamCtx, timeoutMs: number): Anthropic {
  return new Anthropic({
    apiKey: ctx.apiKey,
    baseURL: ctx.baseUrl,
    // The gateway owns retries (falls back across providers) and timeouts.
    maxRetries: 0,
    timeout: timeoutMs,
    ...(ctx.extraHeaders ? { defaultHeaders: ctx.extraHeaders } : {}),
    ...(ctx.fetch ? { fetch: ctx.fetch } : {}),
  });
}

/** Stateful Claude stream event → OpenAI chunk translator. */
export function createChunkTranslator(fallbackId: string) {
  let id = fallbackId;
  let model = '';
  const created = Math.floor(Date.now() / 1000);
  const toolIndex = new Map<number, number>();
  let usage: Usage = toUsage({});
  let rawUsage: Parameters<typeof toUsage>[0] = {};
  let stop: Anthropic.StopReason | null = null;

  const chunk = (
    delta: ChatCompletionChunk['choices'][number]['delta'],
    finish: FinishReason | null = null,
  ): ChatCompletionChunk => ({
    id,
    object: 'chat.completion.chunk',
    created,
    model,
    choices: [{ index: 0, delta, finish_reason: finish }],
  });

  return function translate(ev: Anthropic.RawMessageStreamEvent): ChatCompletionChunk[] {
    switch (ev.type) {
      case 'message_start':
        id = ev.message.id;
        model = ev.message.model;
        rawUsage = { ...ev.message.usage };
        return [chunk({ role: 'assistant', content: '' })];
      case 'content_block_start': {
        const b = ev.content_block;
        if (b.type === 'text') return b.text ? [chunk({ content: b.text })] : [];
        if (b.type === 'tool_use') {
          const index = toolIndex.size;
          toolIndex.set(ev.index, index);
          return [
            chunk({
              tool_calls: [
                { index, id: b.id, type: 'function', function: { name: b.name, arguments: '' } },
              ],
            }),
          ];
        }
        return [];
      }
      case 'content_block_delta': {
        const d = ev.delta;
        if (d.type === 'text_delta') return [chunk({ content: d.text })];
        if (d.type === 'input_json_delta') {
          const index = toolIndex.get(ev.index);
          return index === undefined
            ? []
            : [chunk({ tool_calls: [{ index, function: { arguments: d.partial_json } }] })];
        }
        return []; // thinking, signature, citations
      }
      case 'message_delta':
        stop = ev.delta.stop_reason;
        // Usage in message_delta is cumulative; keep earlier values for fields it omits.
        rawUsage = {
          ...rawUsage,
          // The SDK types `usage` as always present, but documented streams omit it.
          ...Object.fromEntries(
            Object.entries((ev.usage as typeof ev.usage | undefined) ?? {}).filter(
              ([, v]) => v != null,
            ),
          ),
        };
        return [];
      case 'message_stop': {
        usage = toUsage(rawUsage);
        return [
          chunk({}, finishReason(stop)),
          { id, object: 'chat.completion.chunk', created, model, choices: [], usage },
        ];
      }
      default:
        return []; // content_block_stop
    }
  };
}

export const anthropicAdapter: ProviderAdapter = {
  kind: 'anthropic',

  mapError: (e) => mapClaudeError(e).error,

  async chat(req, ctx) {
    const call = new CallController(ctx.signal);
    const total = ctx.totalTimeoutMs ?? DEFAULT_TOTAL_MS;
    call.arm(total, 'total_timeout');
    try {
      const msg = await client(ctx, total).messages.create(buildClaudeBody(req, ctx, false), {
        signal: call.signal,
      });
      if (!Array.isArray(msg.content)) throw badResponse('missing content');
      return toChatCompletion(msg);
    } catch (e) {
      throw mapClaudeError(e, call);
    } finally {
      call.dispose();
    }
  },

  async chatStream(req, ctx) {
    const call = new CallController(ctx.signal);
    call.arm(ctx.firstTokenTimeoutMs, 'first_token_timeout');
    let stream: AsyncIterable<Anthropic.RawMessageStreamEvent> & { controller: AbortController };
    try {
      stream = await client(ctx, ctx.totalTimeoutMs ?? DEFAULT_TOTAL_MS).messages.create(
        { ...buildClaudeBody(req, ctx, true), stream: true },
        { signal: call.signal },
      );
    } catch (e) {
      call.dispose();
      throw mapClaudeError(e, call);
    }
    const translate = createChunkTranslator(`msg_${Date.now().toString(36)}`);

    async function* iterate(): AsyncGenerator<ChatCompletionChunk> {
      let finished = false;
      let sawStop = false;
      try {
        for await (const ev of stream) {
          call.arm(ctx.idleTimeoutMs ?? DEFAULT_IDLE_MS, 'idle_timeout');
          if (ev.type === 'message_stop') sawStop = true;
          for (const c of translate(ev)) yield c;
        }
        // The SDK ends iteration quietly when the request is aborted, so check whether we
        // (timeout / client gone) aborted it, and never treat a truncated stream as done.
        if (call.signal.aborted) throw mapClaudeError(new Error('aborted'), call);
        if (!sawStop) throw badResponse('stream ended before message_stop');
        finished = true;
      } catch (e) {
        throw mapClaudeError(e, call);
      } finally {
        call.dispose();
        // Consumer stopped early or we failed: stop the upstream generating.
        if (!finished) stream.controller.abort();
      }
    }
    return iterate();
  },

  async listModels(ctx): Promise<UpstreamModel[]> {
    const call = new CallController(ctx.signal);
    call.arm(ctx.firstTokenTimeoutMs, 'first_token_timeout');
    try {
      const out: UpstreamModel[] = [];
      for await (const m of client(ctx, ctx.firstTokenTimeoutMs).models.list(
        {},
        { signal: call.signal },
      ))
        out.push({ id: m.id });
      return out;
    } catch (e) {
      throw mapClaudeError(e, call);
    } finally {
      call.dispose();
    }
  },
};
