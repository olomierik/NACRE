/**
 * The one thing the compiler needs from an LLM: given a system prompt, a user prompt and
 * a JSON Schema, return a JSON value (the compiler validates it, so providers need not).
 */
export interface JsonRequest {
  system: string;
  prompt: string;
  schemaName: string;
  schema: Record<string, unknown>;
}

export interface LLMProvider {
  /** Short id, e.g. "anthropic", "openai", "xai", "local", "heuristic". */
  readonly name: string;
  readonly model: string;
  generateJson(req: JsonRequest): Promise<unknown>;
}

export class ProviderError extends Error {
  constructor(
    readonly provider: string,
    message: string,
    readonly retryable = false,
  ) {
    super(`[${provider}] ${message}`);
    this.name = 'ProviderError';
  }
}
