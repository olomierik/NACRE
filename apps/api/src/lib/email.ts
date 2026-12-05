/**
 * Transactional email through Resend's HTTP API.
 *
 * API (checked 2026-12-04): `POST https://api.resend.com/emails` with
 * `Authorization: Bearer re_…`, a required `User-Agent`, JSON `{ from, to, subject, text }`,
 * and an optional `Idempotency-Key` header (1–256 chars, honoured for 24 h), so retrying
 * with the same key never sends twice. 429 `rate_limit_exceeded`, 5xx and 409
 * `concurrent_idempotent_requests` are retryable; quota 429s and 4xx are not.
 * Sources: https://resend.com/docs/api-reference/emails/send-email,
 * https://resend.com/docs/dashboard/emails/idempotency-keys,
 * https://resend.com/docs/api-reference/errors
 *
 * The API key is only ever placed in the Authorization header; it is never logged and never
 * appears in errors thrown from here.
 */

export interface EmailMessage {
  to: string;
  subject: string;
  text: string;
  /** Stable per logical message, so a retry (ours or the caller's) cannot send twice. */
  idempotencyKey: string;
}

export interface EmailSender {
  send(message: EmailMessage): Promise<void>;
}

export class EmailError extends Error {
  override readonly name = 'EmailError';
  constructor(
    message: string,
    readonly status: number | null,
    readonly retryable: boolean,
  ) {
    super(message);
  }
}

export interface ResendOptions {
  apiKey: string;
  /** `Name <address>`; the domain must be verified in Resend. */
  from: string;
  baseUrl?: string;
  timeoutMs?: number;
  attempts?: number;
  /** Tests: replace fetch and the backoff sleep. */
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
}

const RETRYABLE_NAMES = new Set([
  'rate_limit_exceeded',
  'application_error',
  'service_unavailable',
  'dns_lookup_failed',
  'concurrent_idempotent_requests',
  'resource_locked',
]);

async function errorName(res: Response): Promise<string | null> {
  try {
    const body: unknown = await res.json();
    if (body && typeof body === 'object' && 'name' in body && typeof body.name === 'string') {
      return body.name;
    }
  } catch {
    // Not JSON; the status decides.
  }
  return null;
}

export function createResendSender(opts: ResendOptions): EmailSender {
  const doFetch = opts.fetch ?? fetch;
  const sleep = opts.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
  const url = `${(opts.baseUrl ?? 'https://api.resend.com').replace(/\/$/, '')}/emails`;
  const attempts = opts.attempts ?? 3;
  const timeoutMs = opts.timeoutMs ?? 10_000;

  async function once(message: EmailMessage): Promise<void> {
    let res: Response;
    try {
      res = await doFetch(url, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${opts.apiKey}`,
          'content-type': 'application/json',
          'user-agent': 'erica-cfo-labs-api/1.0',
          'idempotency-key': message.idempotencyKey.slice(0, 256),
        },
        body: JSON.stringify({
          from: opts.from,
          to: message.to,
          subject: message.subject,
          text: message.text,
        }),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (e) {
      const reason = e instanceof Error ? e.name : 'error';
      throw new EmailError(`email request failed (${reason})`, null, true);
    }
    if (res.ok) {
      await res.body?.cancel();
      return;
    }
    const name = await errorName(res);
    const retryable =
      (name !== null && RETRYABLE_NAMES.has(name)) ||
      (name === null && (res.status === 429 || res.status >= 500));
    throw new EmailError(
      `email rejected: ${res.status} ${name ?? ''}`.trim(),
      res.status,
      retryable,
    );
  }

  return {
    async send(message) {
      for (let attempt = 1; ; attempt++) {
        try {
          await once(message);
          return;
        } catch (e) {
          if (!(e instanceof EmailError) || !e.retryable || attempt >= attempts) throw e;
          await sleep(500 * 2 ** (attempt - 1));
        }
      }
    },
  };
}
