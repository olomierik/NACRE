'use client';

import { useQueryClient } from '@tanstack/react-query';
import { CodeIcon, EraserIcon, Loader2Icon, SendIcon, SquareIcon } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { FormAlert } from '@/components/auth/form-bits';
import { SignInDialog } from '@/components/auth/sign-in-gate';
import { PageHeader } from '@/components/dashboard/page-header';
import { CodeWindow } from '@/components/marketing/code-window';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { publicEnv } from '@/env';
import { ApiError, apiStream } from '@/lib/api';
import { emptyReplyNote, finishLabel } from '@/lib/playground';
import { queryKeys, useCatalog, useViewer } from '@/lib/queries';
import { requestSnippets, type ChatRequestSpec } from '@/lib/request-code';
import { readChunk, takeSseEvents } from '@/lib/sse';
import { cn } from '@/lib/utils';

interface Message {
  role: 'user' | 'assistant';
  content: string;
  /** Shown instead of an empty reply (e.g. the token budget ran out); never sent upstream. */
  note?: string;
}

interface RunInfo {
  model: string | null;
  promptTokens: number | null;
  completionTokens: number | null;
  ms: number;
  requestId: string | null;
  finishReason: string | null;
}

interface RunError {
  message: string;
  code: string | null;
}

const DEFAULT_MODEL = 'auto-cheap';

export default function PlaygroundPage() {
  const catalog = useCatalog();
  const { guest } = useViewer();
  const [askSignIn, setAskSignIn] = useState(false);
  const qc = useQueryClient();
  const [picked, setModel] = useState('');
  const [system, setSystem] = useState('');
  const [temperature, setTemperature] = useState(1);
  const [maxTokens, setMaxTokens] = useState('');
  const [messages, setMessages] = useState<Message[]>([]);
  const [input, setInput] = useState('');
  const [running, setRunning] = useState(false);
  const [info, setInfo] = useState<RunInfo | null>(null);
  const [error, setError] = useState<RunError | null>(null);
  const [codeOpen, setCodeOpen] = useState(false);
  const abort = useRef<AbortController | null>(null);
  const bottom = useRef<HTMLDivElement | null>(null);

  const options = useMemo(() => {
    const usable = (catalog.data?.data ?? []).filter((m) => m.availableToYou);
    const usableIds = new Set(usable.map((m) => m.id));
    const aliases = (catalog.data?.aliases ?? []).filter((a) =>
      a.models.some((id) => usableIds.has(id)),
    );
    return { models: usable, aliases };
  }, [catalog.data]);

  // Until the user picks one: auto-cheap when available, else the first usable option.
  const model =
    picked ||
    (options.aliases.find((a) => a.id === DEFAULT_MODEL)?.id ??
      options.aliases[0]?.id ??
      options.models[0]?.id ??
      '');

  useEffect(() => {
    bottom.current?.scrollIntoView({ block: 'nearest' });
  }, [messages]);

  useEffect(() => () => abort.current?.abort(), []);

  const parsedMax = maxTokens.trim() === '' ? undefined : Number(maxTokens);
  const maxInvalid =
    parsedMax !== undefined &&
    (!Number.isInteger(parsedMax) || parsedMax < 1 || parsedMax > 1_000_000);

  function spec(history: Message[]): ChatRequestSpec {
    return {
      model,
      messages: [
        ...(system.trim() ? [{ role: 'system' as const, content: system.trim() }] : []),
        // Empty replies are display-only; notes never go upstream.
        ...history.filter((m) => m.content).map(({ role, content }) => ({ role, content })),
      ],
      ...(temperature !== 1 ? { temperature } : {}),
      ...(parsedMax !== undefined ? { maxTokens: parsedMax } : {}),
    };
  }

  async function send() {
    const text = input.trim();
    if (!text || !model || running || maxInvalid) return;
    // Requests are billed to an account: guests can compose, then sign in to send.
    if (guest) {
      setAskSignIn(true);
      return;
    }
    const history: Message[] = [...messages, { role: 'user', content: text }];
    setMessages([...history, { role: 'assistant', content: '' }]);
    setInput('');
    setError(null);
    setInfo(null);
    setRunning(true);
    const controller = new AbortController();
    abort.current = controller;
    const started = performance.now();
    const s = spec(history);
    const run: RunInfo = {
      model: null,
      promptTokens: null,
      completionTokens: null,
      ms: 0,
      requestId: null,
      finishReason: null,
    };
    let reply = '';

    try {
      const res = await apiStream(
        '/api/playground/chat/completions',
        {
          model: s.model,
          messages: s.messages,
          stream: true,
          stream_options: { include_usage: true },
          ...(s.temperature !== undefined ? { temperature: s.temperature } : {}),
          ...(s.maxTokens !== undefined ? { max_tokens: s.maxTokens } : {}),
        },
        controller.signal,
      );
      run.requestId = res.headers.get('x-request-id');
      const reader = res.body?.getReader();
      if (!reader) throw new Error('The browser could not read the response.');
      const decoder = new TextDecoder();
      let buffer = '';
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const { data, rest } = takeSseEvents(buffer);
        buffer = rest;
        for (const payload of data) {
          const d = readChunk(payload);
          if (d.error) throw new ApiError(d.error.message, 502, d.error.code);
          if (d.model) run.model = d.model;
          if (d.finishReason) run.finishReason = d.finishReason;
          if (d.usage) {
            run.promptTokens = d.usage.prompt_tokens;
            run.completionTokens = d.usage.completion_tokens;
          }
          if (d.content) {
            reply += d.content;
            const current = reply;
            setMessages((m) => [...m.slice(0, -1), { role: 'assistant', content: current }]);
          }
        }
      }
      if (!reply) {
        const note = emptyReplyNote(run.finishReason, run.completionTokens);
        setMessages((m) => [...m.slice(0, -1), { role: 'assistant', content: '', note }]);
      }
    } catch (e) {
      if (controller.signal.aborted) {
        run.finishReason = 'stopped';
      } else {
        setError({
          message: e instanceof Error ? e.message : 'Something went wrong.',
          code: e instanceof ApiError ? e.code : null,
        });
        // Drop an empty assistant bubble; keep partial text if some arrived.
        if (!reply) setMessages((m) => m.slice(0, -1));
      }
    } finally {
      run.ms = Math.round(performance.now() - started);
      setInfo(run);
      setRunning(false);
      abort.current = null;
      // Balance, usage and the request log all changed.
      void qc.invalidateQueries({ queryKey: queryKeys.billing });
      void qc.invalidateQueries({ queryKey: ['usage'] });
      void qc.invalidateQueries({ queryKey: ['usage-requests'] });
    }
  }

  function onKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      void send();
    }
  }

  const noModels = catalog.data && options.models.length === 0;

  return (
    <>
      <SignInDialog
        open={askSignIn}
        onOpenChange={setAskSignIn}
        title="Sign in to send"
        description="Playground requests run on real models and are billed to an account. Sign in, or create a free account, to send your message."
      />
      <PageHeader
        title="Playground"
        description="Chat with any model through the Erica CFO Labs API. Requests are billed to your account like any other."
        action={
          <Button
            variant="outline"
            disabled={!model}
            onClick={() => {
              setCodeOpen(true);
            }}
          >
            <CodeIcon /> Get code
          </Button>
        }
      />

      {noModels && (
        <div className="mb-6">
          <FormAlert>
            No models are available to your account yet. Add credits on the{' '}
            <Link href="/dashboard/billing" className="underline">
              Billing page
            </Link>{' '}
            or connect your own key under{' '}
            <Link href="/dashboard/provider-keys" className="underline">
              Provider keys
            </Link>
            .
          </FormAlert>
        </div>
      )}

      <div className="grid gap-6 lg:grid-cols-[280px_1fr] [&>*]:min-w-0">
        <Card className="self-start">
          <CardContent className="grid gap-5">
            <div className="grid gap-1.5">
              <Label htmlFor="pg-model">Model</Label>
              <select
                id="pg-model"
                value={model}
                onChange={(e) => {
                  setModel(e.target.value);
                }}
                className="h-10 rounded-md border border-input bg-white/[0.03] px-2 font-mono text-sm focus-visible:ring-[3px] focus-visible:ring-ring/30 focus-visible:outline-none"
              >
                {options.aliases.length > 0 && (
                  <optgroup label="Routing aliases">
                    {options.aliases.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.id}
                      </option>
                    ))}
                  </optgroup>
                )}
                <optgroup label="Models">
                  {options.models.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.id}
                    </option>
                  ))}
                </optgroup>
              </select>
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="pg-system">System prompt</Label>
              <Textarea
                id="pg-system"
                rows={4}
                placeholder="Optional instructions for the model"
                value={system}
                onChange={(e) => {
                  setSystem(e.target.value);
                }}
              />
            </div>
            <div className="grid gap-1.5">
              <div className="flex items-center justify-between">
                <Label htmlFor="pg-temp">Temperature</Label>
                <span className="font-mono text-xs text-muted-foreground">
                  {temperature.toFixed(1)}
                </span>
              </div>
              <input
                id="pg-temp"
                type="range"
                min={0}
                max={2}
                step={0.1}
                value={temperature}
                onChange={(e) => {
                  setTemperature(Number(e.target.value));
                }}
                className="accent-[var(--chart-1)]"
              />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="pg-max">Max output tokens</Label>
              <Input
                id="pg-max"
                inputMode="numeric"
                placeholder="Model default"
                value={maxTokens}
                aria-invalid={maxInvalid}
                onChange={(e) => {
                  setMaxTokens(e.target.value);
                }}
                className="font-mono"
              />
              <p className="text-xs text-muted-foreground">
                Credits reserved per request depend on this — lower it if you see “insufficient
                credits”.
              </p>
            </div>
          </CardContent>
        </Card>

        <Card className="flex min-h-[520px] flex-col">
          <div className="flex-1 space-y-4 overflow-y-auto p-5" aria-live="polite">
            {messages.length === 0 && (
              <p className="py-16 text-center text-sm text-muted-foreground">
                Send a message to start. Nothing you type here is stored by Erica CFO Labs.
              </p>
            )}
            {messages.map((m, i) => (
              <div
                key={i}
                className={cn('flex', m.role === 'user' ? 'justify-end' : 'justify-start')}
              >
                <div
                  className={cn(
                    'max-w-[85%] rounded-xl px-4 py-2.5 text-sm leading-6 whitespace-pre-wrap',
                    m.role === 'user'
                      ? 'bg-white/[0.08]'
                      : 'border border-white/[0.06] bg-white/[0.02]',
                  )}
                >
                  <span className="sr-only">{m.role === 'user' ? 'You: ' : 'Model: '}</span>
                  {/* Reasoning models often start their text with blank lines. */}
                  {m.content.trimStart() ||
                    (running && i === messages.length - 1 ? (
                      <Loader2Icon
                        className="size-4 animate-spin text-muted-foreground"
                        aria-label="Waiting for the model"
                      />
                    ) : m.note ? (
                      <span className="text-muted-foreground italic">{m.note}</span>
                    ) : (
                      ''
                    ))}
                </div>
              </div>
            ))}
            <div ref={bottom} />
          </div>

          <div className="border-t border-white/8 p-4">
            {error && (
              <div className="mb-3">
                <FormAlert>
                  {error.message}
                  {error.code === 'insufficient_quota' && (
                    <>
                      {' '}
                      <Link href="/dashboard/billing" className="underline">
                        Add credits
                      </Link>
                    </>
                  )}
                </FormAlert>
              </div>
            )}
            {info && !error && (
              <p className="mb-3 font-mono text-[11px] text-muted-foreground">
                {[
                  info.model,
                  info.promptTokens !== null
                    ? `${String(info.promptTokens)} in · ${String(info.completionTokens ?? 0)} out`
                    : null,
                  `${String(info.ms)} ms`,
                  finishLabel(info.finishReason),
                  info.requestId,
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </p>
            )}
            <div className="flex items-end gap-2">
              <Textarea
                aria-label="Message"
                rows={2}
                placeholder="Message the model (Ctrl/⌘ + Enter to send)"
                value={input}
                onChange={(e) => {
                  setInput(e.target.value);
                }}
                onKeyDown={onKeyDown}
                className="min-h-[52px] resize-none"
              />
              {running ? (
                <Button
                  variant="outline"
                  onClick={() => abort.current?.abort()}
                  aria-label="Stop generating"
                >
                  <SquareIcon /> Stop
                </Button>
              ) : (
                <Button
                  variant="nacre"
                  disabled={!input.trim() || !model || maxInvalid}
                  onClick={() => void send()}
                >
                  <SendIcon /> Send
                </Button>
              )}
              <Button
                variant="ghost"
                size="icon"
                aria-label="Clear conversation"
                disabled={running || messages.length === 0}
                onClick={() => {
                  setMessages([]);
                  setInfo(null);
                  setError(null);
                }}
              >
                <EraserIcon />
              </Button>
            </div>
          </div>
        </Card>
      </div>

      <Dialog open={codeOpen} onOpenChange={setCodeOpen}>
        <DialogContent className="sm:max-w-3xl">
          <DialogHeader>
            <DialogTitle>Use this in your code</DialogTitle>
            <DialogDescription>
              The same request with any OpenAI SDK. Create a key on the{' '}
              <Link href="/dashboard/keys" className="underline">
                API keys
              </Link>{' '}
              page and set it as <code className="font-mono">NACRE_API_KEY</code>.
            </DialogDescription>
          </DialogHeader>
          <CodeWindow
            className="max-h-[60vh] overflow-y-auto"
            snippets={requestSnippets(
              publicEnv.NEXT_PUBLIC_API_URL,
              spec(
                messages.length > 0
                  ? messages.filter((m) => m.content)
                  : [{ role: 'user', content: input.trim() || 'Hello!' }],
              ),
            )}
          />
        </DialogContent>
      </Dialog>
    </>
  );
}
