/**
 * Anthropic (Claude) provider, using the official SDK with structured outputs
 * (`output_config.format`). Server-side refusal fallback is enabled by default:
 * if the primary model declines, the API re-runs the request on a fallback model.
 */
import Anthropic from '@anthropic-ai/sdk';
import { ProviderError, type JsonRequest, type LLMProvider } from './types.js';

export interface AnthropicProviderOptions {
  /** Defaults to the SDK's credential resolution (ANTHROPIC_API_KEY, ...). */
  apiKey?: string;
  model?: string;
  /** Reasoning effort; policy compilation is a short extraction task (default "low"). */
  effort?: 'low' | 'medium' | 'high' | 'xhigh' | 'max';
  /** Set false to disable the server-side refusal fallback. */
  fallback?: boolean;
  /** Inject a client (tests, custom base URL, proxies). */
  client?: Anthropic;
}

export const DEFAULT_ANTHROPIC_MODEL = 'claude-opus-5-5';

export class AnthropicProvider implements LLMProvider {
  readonly name = 'anthropic';
  readonly model: string;
  private readonly client: Anthropic;

  constructor(private readonly opts: AnthropicProviderOptions = {}) {
    this.model = opts.model ?? DEFAULT_ANTHROPIC_MODEL;
    this.client = opts.client ?? new Anthropic(opts.apiKey ? { apiKey: opts.apiKey } : {});
  }

  async generateJson(req: JsonRequest): Promise<unknown> {
    let response: Anthropic.Beta.BetaMessage;
    try {
      response = await this.client.beta.messages.create({
        model: this.model,
        max_tokens: 16000,
        system: req.system,
        messages: [{ role: 'user', content: req.prompt }],
        output_config: {
          effort: this.opts.effort ?? 'low',
          format: { type: 'json_schema', schema: req.schema },
        },
        ...(this.opts.fallback === false
          ? {}
          : { betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' as const }),
      });
    } catch (err) {
      if (err instanceof Anthropic.RateLimitError || err instanceof Anthropic.InternalServerError) {
        throw new ProviderError(this.name, err.message, true);
      }
      if (err instanceof Anthropic.APIError)
        throw new ProviderError(this.name, `API error ${String(err.status)}: ${err.message}`);
      throw new ProviderError(
        this.name,
        err instanceof Error ? err.message : 'request failed',
        true,
      );
    }

    if (response.stop_reason === 'refusal') {
      throw new ProviderError(this.name, 'The model declined to compile this policy');
    }
    if (response.stop_reason === 'max_tokens') {
      throw new ProviderError(this.name, 'Response was cut off (max_tokens)', true);
    }
    const text = response.content
      .filter((b): b is Anthropic.Beta.BetaTextBlock => b.type === 'text')
      .map((b) => b.text)
      .join('');
    try {
      return JSON.parse(text) as unknown;
    } catch {
      throw new ProviderError(this.name, 'Model returned invalid JSON', true);
    }
  }
}
