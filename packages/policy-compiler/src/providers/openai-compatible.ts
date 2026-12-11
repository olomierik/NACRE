/**
 * OpenAI-compatible Chat Completions provider. Covers OpenAI, xAI Grok and local servers
 * that speak the same API (Ollama, vLLM, LM Studio, llama.cpp server).
 */
import { ProviderError, type JsonRequest, type LLMProvider } from './types.js';

export type JsonMode = 'json_schema' | 'json_object' | 'none';

export interface OpenAICompatibleOptions {
  /** Provider id used in logs and results, e.g. "openai", "xai", "local". */
  name: string;
  baseUrl: string;
  model: string;
  apiKey?: string;
  /**
   * How to ask for JSON: `json_schema` (strict structured outputs), `json_object` (valid
   * JSON, schema described in the prompt), or `none` (prompt only, for minimal servers).
   */
  jsonMode?: JsonMode;
  timeoutMs?: number;
  fetch?: typeof fetch;
  extraHeaders?: Record<string, string>;
}

interface ChatCompletion {
  choices?: Array<{
    message?: { content?: string | null; refusal?: string | null };
    finish_reason?: string;
  }>;
  error?: { message?: string };
}

export class OpenAICompatibleProvider implements LLMProvider {
  readonly name: string;
  readonly model: string;
  private readonly url: string;
  private readonly fetchImpl: typeof fetch;

  constructor(private readonly opts: OpenAICompatibleOptions) {
    if (!opts.model) throw new Error(`${opts.name}: a model name is required`);
    const base = new URL(opts.baseUrl);
    const local = ['localhost', '127.0.0.1', '::1', 'host.docker.internal'].includes(base.hostname);
    if (base.protocol !== 'https:' && !local) {
      throw new Error(`${opts.name}: base URL must use https (got ${base.protocol})`);
    }
    this.name = opts.name;
    this.model = opts.model;
    this.url = `${base.toString().replace(/\/+$/, '')}/chat/completions`;
    this.fetchImpl = opts.fetch ?? fetch;
  }

  async generateJson(req: JsonRequest): Promise<unknown> {
    const mode = this.opts.jsonMode ?? 'json_schema';
    const system =
      mode === 'json_schema'
        ? req.system
        : `${req.system}\n\nReply with only a JSON object matching this JSON Schema:\n${JSON.stringify(req.schema)}`;
    const body: Record<string, unknown> = {
      model: this.model,
      messages: [
        { role: 'system', content: system },
        { role: 'user', content: req.prompt },
      ],
    };
    if (mode === 'json_schema') {
      body.response_format = {
        type: 'json_schema',
        json_schema: { name: req.schemaName, schema: req.schema, strict: true },
      };
    } else if (mode === 'json_object') {
      body.response_format = { type: 'json_object' };
    }

    let res: Response;
    try {
      res = await this.fetchImpl(this.url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(this.opts.apiKey ? { Authorization: `Bearer ${this.opts.apiKey}` } : {}),
          ...this.opts.extraHeaders,
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(this.opts.timeoutMs ?? 60_000),
      });
    } catch (err) {
      throw new ProviderError(this.name, `request failed: ${(err as Error).message}`, true);
    }
    let json: ChatCompletion;
    try {
      json = (await res.json()) as ChatCompletion;
    } catch {
      throw new ProviderError(
        this.name,
        `non-JSON response (HTTP ${res.status})`,
        res.status >= 500,
      );
    }
    if (!res.ok) {
      throw new ProviderError(
        this.name,
        `HTTP ${res.status}: ${json.error?.message ?? 'error'}`,
        res.status === 429 || res.status >= 500,
      );
    }
    const choice = json.choices?.[0];
    if (choice?.message?.refusal)
      throw new ProviderError(this.name, 'The model declined to compile this policy');
    if (choice?.finish_reason === 'length')
      throw new ProviderError(this.name, 'Response was cut off', true);
    const content = choice?.message?.content ?? '';
    try {
      return JSON.parse(stripFences(content)) as unknown;
    } catch {
      throw new ProviderError(this.name, 'Model returned invalid JSON', true);
    }
  }
}

/** Local models sometimes wrap JSON in ``` fences even when asked not to. */
function stripFences(s: string): string {
  const m = /^\s*```(?:json)?\s*([\s\S]*?)\s*```\s*$/.exec(s);
  return m?.[1] ?? s;
}

export function openAIProvider(opts: {
  apiKey: string;
  model: string;
  baseUrl?: string;
  fetch?: typeof fetch;
}) {
  return new OpenAICompatibleProvider({
    name: 'openai',
    baseUrl: opts.baseUrl ?? 'https://api.openai.com/v1',
    apiKey: opts.apiKey,
    model: opts.model,
    ...(opts.fetch ? { fetch: opts.fetch } : {}),
  });
}

export function xaiProvider(opts: {
  apiKey: string;
  model: string;
  baseUrl?: string;
  fetch?: typeof fetch;
}) {
  return new OpenAICompatibleProvider({
    name: 'xai',
    baseUrl: opts.baseUrl ?? 'https://api.x.ai/v1',
    apiKey: opts.apiKey,
    model: opts.model,
    ...(opts.fetch ? { fetch: opts.fetch } : {}),
  });
}

/** Ollama by default (`http://localhost:11434/v1`); any OpenAI-compatible local server works. */
export function localProvider(opts: {
  model: string;
  baseUrl?: string;
  apiKey?: string;
  jsonMode?: JsonMode;
  fetch?: typeof fetch;
}) {
  return new OpenAICompatibleProvider({
    name: 'local',
    baseUrl: opts.baseUrl ?? 'http://localhost:11434/v1',
    model: opts.model,
    jsonMode: opts.jsonMode ?? 'json_schema',
    ...(opts.apiKey ? { apiKey: opts.apiKey } : {}),
    ...(opts.fetch ? { fetch: opts.fetch } : {}),
  });
}
