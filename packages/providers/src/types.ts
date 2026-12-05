import type {
  ApiErrorType,
  ChatCompletion,
  ChatCompletionChunk,
  ChatCompletionRequest,
} from '@nacre/shared';

export type AdapterKind = 'openai_compat' | 'anthropic' | 'gemini';

/** Everything an adapter needs to call one upstream for one request. */
export interface UpstreamCtx {
  baseUrl: string;
  /** Platform key or decrypted BYOK key. Never log or echo it. */
  apiKey: string;
  upstreamModelName: string;
  extraHeaders?: Record<string, string>;
  /** The model's output-token ceiling; native adapters need a max_tokens default. */
  maxOutputTokens?: number;
  /** Request params to drop before forwarding (provider doesn't accept them). */
  unsupportedParams?: string[];
  /** Max wait for response headers and, when streaming, the first chunk. */
  firstTokenTimeoutMs: number;
  /** Streaming: max silence between chunks after the first. */
  idleTimeoutMs?: number;
  /** Non-streaming: max total request time. */
  totalTimeoutMs?: number;
  /** Aborts the upstream call (e.g. the client disconnected). */
  signal?: AbortSignal;
  /** Injectable for tests. Defaults to global fetch. */
  fetch?: typeof fetch;
}

/** An upstream failure, already translated to the OpenAI error shape. */
export interface CanonicalError {
  status: number;
  type: ApiErrorType;
  message: string;
  code: string | null;
  param: string | null;
  /** Safe to retry on another provider (only before the first token is sent). */
  retryable: boolean;
}

export class UpstreamError extends Error {
  override readonly name = 'UpstreamError';
  constructor(
    readonly error: CanonicalError,
    options?: { cause?: unknown },
  ) {
    super(error.message, options);
  }
}

export interface UpstreamModel {
  id: string;
}

export interface ProviderAdapter {
  readonly kind: AdapterKind;
  chat(req: ChatCompletionRequest, ctx: UpstreamCtx): Promise<ChatCompletion>;
  /**
   * Resolves once the upstream accepted the request (HTTP 2xx); rejects with UpstreamError
   * otherwise. Errors while iterating are UpstreamErrors too.
   */
  chatStream(
    req: ChatCompletionRequest,
    ctx: UpstreamCtx,
  ): Promise<AsyncIterable<ChatCompletionChunk>>;
  listModels?(ctx: UpstreamCtx): Promise<UpstreamModel[]>;
  mapError(e: unknown): CanonicalError;
}
