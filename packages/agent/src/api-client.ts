/**
 * Minimal client for the AetherPay API endpoints an agent uses. The agent key is only
 * ever sent in the Authorization header, to the configured API origin.
 */
import {
  AetherPayError,
  agentMeResponseSchema,
  authorizeResponseSchema,
  type AgentMeResponse,
  type AuthorizeRequest,
  type AuthorizeResponse,
  type CompleteRequest,
} from '@aetherpay/core';

export interface ApiClientOptions {
  apiUrl: string;
  apiKey: string;
  timeoutMs?: number;
  fetch?: typeof fetch;
}

export class AgentApiClient {
  private readonly base: string;
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;

  constructor(private readonly opts: ApiClientOptions) {
    const url = new URL(opts.apiUrl);
    const local = url.hostname === 'localhost' || url.hostname === '127.0.0.1';
    if (url.protocol !== 'https:' && !local) {
      throw new AetherPayError('INSECURE_API_URL', 'AetherPay API URL must use https');
    }
    this.base = url.toString().replace(/\/+$/, '');
    this.fetchImpl = opts.fetch ?? fetch;
    this.timeoutMs = opts.timeoutMs ?? 10_000;
  }

  async authorize(body: AuthorizeRequest): Promise<AuthorizeResponse> {
    const json = await this.request('POST', '/v1/agent/authorize', body);
    return authorizeResponseSchema.parse(json);
  }

  async complete(authorizationId: string, body: CompleteRequest): Promise<void> {
    await this.request(
      'POST',
      `/v1/agent/payments/${encodeURIComponent(authorizationId)}/complete`,
      body,
    );
  }

  async me(): Promise<AgentMeResponse> {
    return agentMeResponseSchema.parse(await this.request('GET', '/v1/agent/me'));
  }

  private async request(method: string, path: string, body?: unknown): Promise<unknown> {
    let res: Response;
    try {
      res = await this.fetchImpl(`${this.base}${path}`, {
        method,
        headers: {
          Authorization: `Bearer ${this.opts.apiKey}`,
          ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: AbortSignal.timeout(this.timeoutMs),
        redirect: 'error',
      });
    } catch (err) {
      throw new AetherPayError(
        'API_UNREACHABLE',
        `AetherPay API unreachable: ${(err as Error).message}`,
      );
    }
    const text = await res.text();
    let json: unknown;
    try {
      json = text ? JSON.parse(text) : {};
    } catch {
      throw new AetherPayError(
        'API_BAD_RESPONSE',
        `AetherPay API returned non-JSON (${res.status})`,
      );
    }
    if (!res.ok) {
      const err = (json as { error?: { code?: string; message?: string } }).error;
      throw new AetherPayError(
        err?.code ?? `HTTP_${res.status}`,
        err?.message ?? `AetherPay API error ${res.status}`,
        { status: res.status },
      );
    }
    return json;
  }
}
