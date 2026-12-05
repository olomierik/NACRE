import { z } from 'zod';
import type { AgentHub } from '../agents/hub.js';
import { agentMinerRequest } from '../agents/transport.js';
import { minerRequest, MinerNetError, type MinerResponse } from './net.js';
import { grade, ONBOARDING_MIN_CORRECT, SPOT_CHECK_SUITE, type SuitePrompt } from './suite.js';

/**
 * Checks run against a Pearl vLLM miner. The miner image ends with `vllm serve` (pearl@88b0d21
 * miner/vllm-miner/entrypoint.sh, vLLM 0.20.2 per miner/vllm-miner/pyproject.toml), so the
 * endpoint is vLLM's OpenAI-compatible server: GET /health, GET /v1/models,
 * POST /v1/chat/completions, with `--api-key` enforcing a Bearer token
 * (vllm v0.20.2 vllm/entrypoints/openai/cli_args.py, server_utils.py).
 */
export interface MinerTarget {
  /** OpenAI-compatible base, ending in /v1 (agent://<id>/v1 behind the Nacre agent). */
  baseUrl: string;
  /** Needed for agent:// endpoints. */
  agents?: AgentHub | null;
  apiKey: string;
  /** Exact model id the endpoint must serve (Model.minerModelName). */
  model: string;
  allowPrivate: boolean;
}

export type StepName = 'health' | 'auth_required' | 'models' | 'suite';

export interface StepResult {
  step: StepName;
  ok: boolean;
  message: string;
  latencyMs?: number;
  /** suite only: per-prompt outcome, never the full output. */
  answers?: { id: string; ok: boolean; latencyMs?: number }[];
}

const HEALTH_TIMEOUT_MS = 10_000;
const COMPLETION_TIMEOUT_MS = 60_000;

const modelsSchema = z.object({ data: z.array(z.object({ id: z.string() })) });
const completionSchema = z.object({
  model: z.string(),
  choices: z
    .array(z.object({ message: z.object({ content: z.string().nullable().optional() }) }))
    .min(1),
});

function rootOf(baseUrl: string): string {
  return baseUrl.replace(/\/v1$/, '');
}

function isAgentTarget(t: MinerTarget): boolean {
  return t.baseUrl.startsWith('agent://');
}

function failure(e: unknown): string {
  return e instanceof MinerNetError ? e.message : 'Unexpected error contacting the endpoint.';
}

async function call(
  t: MinerTarget,
  path: string,
  opts: { auth?: boolean; body?: unknown; timeoutMs?: number } = {},
): Promise<MinerResponse> {
  const url = path === '/health' ? `${rootOf(t.baseUrl)}/health` : `${t.baseUrl}${path}`;
  if (isAgentTarget(t)) {
    if (!t.agents) throw new MinerNetError('connection', 'Agent connections are not enabled.');
    // The agent adds its own vLLM key; Nacre's key is never sent to the box.
    return agentMinerRequest(t.agents, url, {
      method: opts.body === undefined ? 'GET' : 'POST',
      body: opts.body,
      timeoutMs: opts.timeoutMs ?? HEALTH_TIMEOUT_MS,
    });
  }
  return minerRequest({
    url,
    method: opts.body === undefined ? 'GET' : 'POST',
    ...(opts.auth === false ? {} : { apiKey: t.apiKey }),
    body: opts.body,
    timeoutMs: opts.timeoutMs ?? HEALTH_TIMEOUT_MS,
    allowPrivate: t.allowPrivate,
  });
}

/** Lists the endpoint's models; `mismatch` when it serves anything but the declared model. */
async function checkModels(t: MinerTarget): Promise<StepResult & { mismatch: boolean }> {
  try {
    const res = await call(t, '/models');
    if (res.status === 401 || res.status === 403) {
      return {
        step: 'models',
        ok: false,
        mismatch: false,
        message:
          'The endpoint rejected Erica CFO Labs’ key. Start vLLM with the key shown when you added it.',
        latencyMs: res.latencyMs,
      };
    }
    const parsed = modelsSchema.safeParse(res.json);
    if (res.status !== 200 || !parsed.success) {
      return {
        step: 'models',
        ok: false,
        mismatch: false,
        message: `GET /v1/models returned HTTP ${String(res.status)} without a model list.`,
        latencyMs: res.latencyMs,
      };
    }
    const ids = parsed.data.data.map((m) => m.id);
    const exact = ids.length === 1 && ids[0] === t.model;
    return {
      step: 'models',
      ok: exact,
      mismatch: !exact,
      message: exact
        ? `Serves ${t.model}.`
        : `Expected exactly ${t.model}, but the endpoint lists: ${ids.slice(0, 5).join(', ') || 'nothing'}.`,
      latencyMs: res.latencyMs,
    };
  } catch (e) {
    return { step: 'models', ok: false, mismatch: false, message: failure(e) };
  }
}

/** One known-answer prompt at temperature 0. */
export async function askSuitePrompt(
  t: MinerTarget,
  p: SuitePrompt,
): Promise<{ ok: boolean; mismatch: boolean; latencyMs?: number; message: string }> {
  try {
    const res = await call(t, '/chat/completions', {
      timeoutMs: COMPLETION_TIMEOUT_MS,
      body: {
        model: t.model,
        messages: [{ role: 'user', content: p.prompt }],
        temperature: 0,
        seed: 0,
        max_tokens: 16,
        stream: false,
      },
    });
    const parsed = completionSchema.safeParse(res.json);
    if (res.status !== 200 || !parsed.success) {
      return {
        ok: false,
        mismatch: false,
        latencyMs: res.latencyMs,
        message: `Chat completion returned HTTP ${String(res.status)}.`,
      };
    }
    if (parsed.data.model !== t.model) {
      return {
        ok: false,
        mismatch: true,
        latencyMs: res.latencyMs,
        message: `Answered as ${parsed.data.model}, not ${t.model}.`,
      };
    }
    const ok = grade(p, parsed.data.choices[0]?.message.content);
    return {
      ok,
      mismatch: false,
      latencyMs: res.latencyMs,
      message: ok ? 'Correct answer.' : 'Wrong answer to a known-answer prompt.',
    };
  } catch (e) {
    return { ok: false, mismatch: false, message: failure(e) };
  }
}

export interface OnboardingResult {
  passed: boolean;
  steps: StepResult[];
  latencyMs: number;
}

/** Full onboarding: health, key enforced, exact model, known-answer suite. Stops at the first failed step. */
export async function runOnboarding(t: MinerTarget): Promise<OnboardingResult> {
  const started = performance.now();
  const steps: StepResult[] = [];
  const done = (passed: boolean): OnboardingResult => ({
    passed,
    steps,
    latencyMs: Math.round(performance.now() - started),
  });

  try {
    const res = await call(t, '/health', { auth: false });
    steps.push({
      step: 'health',
      ok: res.status === 200,
      message:
        res.status === 200 ? 'Server is up.' : `GET /health returned HTTP ${String(res.status)}.`,
      latencyMs: res.latencyMs,
    });
  } catch (e) {
    steps.push({ step: 'health', ok: false, message: failure(e) });
  }
  if (!steps.at(-1)?.ok) return done(false);

  // Without --api-key anyone could use (and bill against) the miner's GPU. Behind the agent
  // vLLM listens on 127.0.0.1 only and the agent holds its key, so there is nothing to probe.
  if (isAgentTarget(t)) {
    steps.push({
      step: 'auth_required',
      ok: true,
      message: 'Reached through the Erica CFO Labs agent; the GPU has no public port.',
    });
  } else {
    try {
      const res = await call(t, '/models', { auth: false });
      const ok = res.status === 401 || res.status === 403;
      steps.push({
        step: 'auth_required',
        ok,
        message: ok
          ? 'Requests without the key are refused.'
          : 'The endpoint answers without a key. Start vLLM with --api-key.',
        latencyMs: res.latencyMs,
      });
    } catch (e) {
      steps.push({ step: 'auth_required', ok: false, message: failure(e) });
    }
  }
  if (!steps.at(-1)?.ok) return done(false);

  const { mismatch: _m, ...models } = await checkModels(t);
  steps.push(models);
  if (!models.ok) return done(false);

  const answers: NonNullable<StepResult['answers']> = [];
  let firstProblem: string | null = null;
  for (const p of SPOT_CHECK_SUITE) {
    const a = await askSuitePrompt(t, p);
    answers.push({
      id: p.id,
      ok: a.ok,
      ...(a.latencyMs === undefined ? {} : { latencyMs: a.latencyMs }),
    });
    if (!a.ok) firstProblem ??= a.message;
    if (a.mismatch) break;
  }
  const correct = answers.filter((a) => a.ok).length;
  const ok = correct >= ONBOARDING_MIN_CORRECT && answers.length === SPOT_CHECK_SUITE.length;
  steps.push({
    step: 'suite',
    ok,
    answers,
    message: ok
      ? `${String(correct)} of ${String(SPOT_CHECK_SUITE.length)} test prompts answered correctly.`
      : `${String(correct)} of ${String(SPOT_CHECK_SUITE.length)} correct (need ${String(ONBOARDING_MIN_CORRECT)}). ${firstProblem ?? ''}`.trim(),
  });
  return done(ok);
}

export interface HealthResult {
  ok: boolean;
  /** The endpoint serves a different model than declared: grounds for suspension. */
  mismatch: boolean;
  message: string;
  latencyMs?: number;
}

/** Periodic health check: the model list must still be exactly the declared model. */
export async function runHealthCheck(t: MinerTarget): Promise<HealthResult> {
  const r = await checkModels(t);
  return {
    ok: r.ok,
    mismatch: r.mismatch,
    message: r.message,
    ...(r.latencyMs === undefined ? {} : { latencyMs: r.latencyMs }),
  };
}
