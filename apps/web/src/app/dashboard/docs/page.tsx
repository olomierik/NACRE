'use client';

import Link from 'next/link';
import type { ReactNode } from 'react';
import { CopyButton } from '@/components/copy-button';
import { PageHeader } from '@/components/dashboard/page-header';
import { CodeWindow, type Snippet } from '@/components/marketing/code-window';
import { quickstartSnippets } from '@/components/marketing/snippets';
import { Card } from '@/components/ui/card';
import { publicEnv } from '@/env';

const SECTIONS = [
  ['quickstart', 'Quick start'],
  ['auth', 'Authentication'],
  ['models', 'Models & aliases'],
  ['streaming', 'Streaming'],
  ['parameters', 'Supported parameters'],
  ['billing', 'Credits & billing'],
  ['byok', 'Your own provider keys'],
  ['errors', 'Errors'],
  ['headers', 'Response headers'],
] as const;

function Section({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return (
    <section id={id} className="scroll-mt-20 border-t border-white/[0.06] pt-8">
      <h2 className="text-lg font-semibold tracking-tight">{title}</h2>
      <div className="mt-3 space-y-4 text-sm leading-6 text-muted-foreground [&_code]:rounded [&_code]:bg-white/[0.06] [&_code]:px-1 [&_code]:py-0.5 [&_code]:font-mono [&_code]:text-[12.5px] [&_code]:text-foreground">
        {children}
      </div>
    </section>
  );
}

function Table({ head, rows }: { head: string[]; rows: ReactNode[][] }) {
  return (
    <Card className="overflow-x-auto">
      <table className="w-full text-sm">
        <thead className="text-left text-xs text-muted-foreground">
          <tr className="border-b border-white/8">
            {head.map((h) => (
              <th key={h} className="px-4 py-2.5 font-medium">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="text-foreground/90">
          {rows.map((r, i) => (
            <tr key={i} className="border-b border-white/[0.04] align-top last:border-0">
              {r.map((c, j) => (
                <td key={j} className="px-4 py-2.5">
                  {c}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </Card>
  );
}

function streamingSnippets(v1: string): Snippet[] {
  return [
    {
      id: 'python',
      label: 'Python',
      code: `stream = client.chat.completions.create(
    model="auto-fast",
    messages=[{"role": "user", "content": "Write a haiku about pearls."}],
    stream=True,
    stream_options={"include_usage": True},  # final chunk carries token usage
)
for chunk in stream:
    if chunk.choices and chunk.choices[0].delta.content:
        print(chunk.choices[0].delta.content, end="")`,
    },
    {
      id: 'node',
      label: 'Node.js',
      code: `const stream = await client.chat.completions.create({
  model: "auto-fast",
  messages: [{ role: "user", content: "Write a haiku about pearls." }],
  stream: true,
  stream_options: { include_usage: true }, // final chunk carries token usage
});
for await (const chunk of stream) {
  process.stdout.write(chunk.choices[0]?.delta?.content ?? "");
}`,
    },
    {
      id: 'curl',
      label: 'curl',
      code: `curl -N ${v1}/chat/completions \\
  -H "Authorization: Bearer $NACRE_API_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{"model": "auto-fast", "stream": true,
       "messages": [{"role": "user", "content": "Write a haiku about pearls."}]}'`,
    },
  ];
}

export default function DocsPage() {
  const base = publicEnv.NEXT_PUBLIC_API_URL.replace(/\/+$/, '');
  const v1 = `${base}/v1`;

  return (
    <>
      <PageHeader
        title="Docs"
        description="Erica CFO Labs speaks the OpenAI Chat Completions API. Point any OpenAI SDK at Erica CFO Labs and use your Erica CFO Labs key."
      />
      <div className="grid gap-10 lg:grid-cols-[180px_1fr] [&>*]:min-w-0">
        <nav aria-label="On this page" className="hidden lg:block">
          <ul className="sticky top-6 space-y-1 text-sm">
            {SECTIONS.map(([id, label]) => (
              <li key={id}>
                <a
                  href={`#${id}`}
                  className="block rounded-md px-2 py-1 text-muted-foreground transition hover:bg-white/[0.04] hover:text-foreground"
                >
                  {label}
                </a>
              </li>
            ))}
          </ul>
        </nav>

        <div className="space-y-10">
          <Section id="quickstart" title="Quick start">
            <p>
              1. Create a key on the{' '}
              <Link href="/dashboard/keys" className="text-foreground underline">
                API keys
              </Link>{' '}
              page. 2. Add credits on{' '}
              <Link href="/dashboard/billing" className="text-foreground underline">
                Billing
              </Link>{' '}
              (or connect your own provider key). 3. Change two lines in your OpenAI client:
            </p>
            <div className="flex items-center gap-2 font-mono text-xs text-foreground">
              Base URL: <code>{v1}</code>
              <CopyButton value={v1} label="Copy base URL" iconOnly />
            </div>
            <CodeWindow snippets={quickstartSnippets(base)} />
          </Section>

          <Section id="auth" title="Authentication">
            <p>
              Send your key as a bearer token: <code>Authorization: Bearer nk_live_…</code>. Keys
              are shown once when created and stored only as a SHA-256 hash, so keep yours in an
              environment variable or secret manager. Revoking a key takes effect immediately.
            </p>
            <p>Never put a key in browser or mobile code — call Erica CFO Labs from your server.</p>
          </Section>

          <Section id="models" title="Models & aliases">
            <p>
              <code>GET /v1/models</code> lists the models your account can use right now. Model ids
              look like <code>vendor/model</code>; the{' '}
              <Link href="/dashboard/models" className="text-foreground underline">
                Models
              </Link>{' '}
              page shows each one&apos;s price, context length and capabilities.
            </p>
            <p>
              Aliases such as <code>auto-cheap</code>, <code>auto-fast</code> and{' '}
              <code>auto-best</code> pick the best available model from a group. If a provider fails
              before the first token, Erica CFO Labs retries on another provider or an equivalent model, so a
              single outage doesn&apos;t fail your request.
            </p>
          </Section>

          <Section id="streaming" title="Streaming">
            <p>
              Set <code>stream: true</code> for server-sent events in OpenAI&apos;s format, ending
              with <code>data: [DONE]</code>. Add <code>stream_options.include_usage</code> to get
              token counts in the final chunk. If a provider fails after the stream has started, you
              receive an <code>error</code> event in the stream (the SDKs raise it as an exception).
            </p>
            <CodeWindow snippets={streamingSnippets(v1)} />
          </Section>

          <Section id="parameters" title="Supported parameters">
            <p>
              <code>POST /v1/chat/completions</code> accepts the standard request body, including:{' '}
              <code>messages</code> (text and image parts), <code>temperature</code>,{' '}
              <code>top_p</code>, <code>max_tokens</code> / <code>max_completion_tokens</code>,{' '}
              <code>stop</code>, <code>presence_penalty</code>, <code>frequency_penalty</code>,{' '}
              <code>seed</code>, <code>tools</code>, <code>tool_choice</code>,{' '}
              <code>parallel_tool_calls</code>, <code>response_format</code> (JSON mode),{' '}
              <code>reasoning_effort</code>, <code>stream</code> and <code>stream_options</code>.
              Only <code>n = 1</code> is supported.
            </p>
            <p>
              Requests that need tools, images or JSON mode are only routed to models that support
              them; otherwise you get a clear <code>unsupported_capability</code> error. Parameters
              a particular provider doesn&apos;t accept are dropped before forwarding.
            </p>
          </Section>

          <Section id="billing" title="Credits & billing">
            <p>
              Requests on Erica CFO Labs&apos; provider keys are paid from prepaid credits at the per-token
              prices on the Models page. Before calling a provider, Erica CFO Labs reserves the most the
              request could cost (your prompt plus <code>max_tokens</code>, or the model&apos;s
              maximum output if you don&apos;t set it) and charges the actual usage afterwards. If
              your balance can&apos;t cover the reservation you get <code>402</code> — set{' '}
              <code>max_tokens</code> to reserve less, or add credits.
            </p>
            <p>
              Failed requests are not charged. Every charge appears on the{' '}
              <Link href="/dashboard/billing" className="text-foreground underline">
                Billing
              </Link>{' '}
              page, and each request&apos;s tokens and price in the{' '}
              <Link href="/dashboard/usage" className="text-foreground underline">
                Usage
              </Link>{' '}
              request log.
            </p>
          </Section>

          <Section id="byok" title="Your own provider keys">
            <p>
              Connect your own provider keys under{' '}
              <Link href="/dashboard/provider-keys" className="text-foreground underline">
                Provider keys
              </Link>
              . Requests that use them are billed by that provider to you; Erica CFO Labs charges only its
              platform fee. Keys are encrypted at rest and never shown again (only their last four
              characters). Some models are only available with your own key.
            </p>
            <p>
              If a provider rejects your key, the request fails with{' '}
              <code>provider_key_invalid</code> — Erica CFO Labs never silently switches you to paid platform
              keys unless you turned that on in your routing settings.
            </p>
          </Section>

          <Section id="errors" title="Errors">
            <p>
              Errors use OpenAI&apos;s shape —{' '}
              <code>{'{"error": {"message", "type", "param", "code"}}'}</code> — so SDK error
              handling works unchanged.
            </p>
            <Table
              head={['Status', 'code', 'Meaning']}
              rows={[
                [
                  '400',
                  <code key="c">unsupported_capability</code>,
                  'The model can’t do what the request needs (tools, images, JSON mode).',
                ],
                [
                  '400',
                  <code key="c">max_tokens_exceeded</code>,
                  'max_tokens is above the model’s output limit.',
                ],
                ['401', <code key="c">missing_api_key</code>, 'No Authorization header.'],
                ['401', <code key="c">invalid_api_key</code>, 'The key is wrong or revoked.'],
                [
                  '402',
                  <code key="c">insufficient_quota</code>,
                  'Not enough credits for this request’s reservation.',
                ],
                [
                  '403',
                  <code key="c">byok_required</code>,
                  'This model is only available with your own provider key.',
                ],
                [
                  '403',
                  <code key="c">provider_key_invalid</code>,
                  'Your saved provider key was rejected — update it.',
                ],
                ['403', <code key="c">account_suspended</code>, 'The account is suspended.'],
                [
                  '404',
                  <code key="c">model_not_found</code>,
                  'Unknown model id, or not available to your account.',
                ],
                [
                  '429',
                  <code key="c">rate_limit_exceeded</code>,
                  'Too many requests per minute (per key or account). Honour retry-after.',
                ],
                [
                  '429',
                  <code key="c">byok_quota_exceeded</code>,
                  'Your plan’s monthly own-key request quota is used up.',
                ],
                ['502', <code key="c">upstream_error</code>, 'The provider failed after retries.'],
                [
                  '503',
                  <code key="c">no_provider_available</code>,
                  'No provider can serve the model right now. Retry shortly.',
                ],
              ]}
            />
          </Section>

          <Section id="headers" title="Response headers">
            <Table
              head={['Header', 'Meaning']}
              rows={[
                [
                  <code key="h">x-request-id</code>,
                  'Unique id for the request; it appears in your request log. Include it when contacting support.',
                ],
                [
                  <code key="h">x-nacre-provider</code>,
                  'Anonymised id of the provider that served the request.',
                ],
                [<code key="h">x-ratelimit-limit-requests</code>, 'Requests allowed per minute.'],
                [
                  <code key="h">x-ratelimit-remaining-requests</code>,
                  'Requests left in the current minute.',
                ],
                [<code key="h">retry-after</code>, 'Seconds to wait, on 429 responses.'],
              ]}
            />
          </Section>
        </div>
      </div>
    </>
  );
}
