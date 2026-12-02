/* global __ENV */
// k6 load test (BUILD_PLAN M6): 50 streaming chat completions per second, first straight to
// the mock upstream ("direct"), then through the Nacre gateway ("gateway"). The gateway's
// overhead is the difference between the two. Run via loadtest/run.sh.
import http from 'k6/http';
import { check } from 'k6';

const RATE = Number(__ENV.RATE || 50);
const DURATION = __ENV.DURATION || '60s';
const SECONDS = Number(DURATION.replace('s', ''));
const body = JSON.stringify({
  model: __ENV.MODEL || 'load/echo',
  stream: true,
  stream_options: { include_usage: true },
  max_tokens: 64,
  messages: [{ role: 'user', content: 'Say hello in a few words.' }],
});

const scenario = (exec, startTime) => ({
  executor: 'constant-arrival-rate',
  rate: RATE,
  timeUnit: '1s',
  duration: DURATION,
  preAllocatedVUs: RATE * 2,
  maxVUs: RATE * 6,
  exec,
  startTime,
});

export const options = {
  scenarios: {
    // Unmeasured warm-up (JIT, connection pools, catalogue cache), like a server in service.
    warmup: { ...scenario('gateway', '0s'), rate: 10, duration: '5s', preAllocatedVUs: 10 },
    direct: scenario('direct', '6s'),
    // A pause between phases so the first doesn't spill into the second.
    gateway: scenario('gateway', `${SECONDS + 11}s`),
  },
  // Thresholds on per-scenario sub-metrics also make k6 report them in the summary.
  thresholds: {
    'checks{scenario:gateway}': ['rate>0.99'],
    'checks{scenario:direct}': ['rate>0.99'],
    'http_req_duration{scenario:direct}': ['p(95)<5000'],
    'http_req_duration{scenario:gateway}': ['p(95)<5000'],
    'http_req_waiting{scenario:direct}': ['p(95)<5000'],
    'http_req_waiting{scenario:gateway}': ['p(95)<5000'],
  },
  summaryTrendStats: ['avg', 'med', 'p(90)', 'p(95)', 'p(99)', 'max'],
};

const ok = (res) =>
  check(res, {
    'status 200': (r) => r.status === 200,
    'stream finished': (r) => typeof r.body === 'string' && r.body.includes('data: [DONE]'),
  });

export function direct() {
  ok(
    http.post(`${__ENV.UPSTREAM_URL}/v1/chat/completions`, body, {
      headers: { 'content-type': 'application/json' },
    }),
  );
}

export function gateway() {
  ok(
    http.post(`${__ENV.GATEWAY_URL}/v1/chat/completions`, body, {
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${__ENV.NACRE_API_KEY}`,
      },
    }),
  );
}

export function handleSummary(data) {
  const v = (name) => data.metrics[name]?.values ?? {};
  const report = {
    rate: RATE,
    duration: DURATION,
    direct: {
      total: v('http_req_duration{scenario:direct}'),
      ttfb: v('http_req_waiting{scenario:direct}'),
    },
    gateway: {
      total: v('http_req_duration{scenario:gateway}'),
      ttfb: v('http_req_waiting{scenario:gateway}'),
    },
    checks: {
      direct: v('checks{scenario:direct}').rate,
      gateway: v('checks{scenario:gateway}').rate,
    },
    requests: v('http_reqs').count,
  };
  report.overheadMs = {
    p95Total: report.gateway.total['p(95)'] - report.direct.total['p(95)'],
    p95Ttfb: report.gateway.ttfb['p(95)'] - report.direct.ttfb['p(95)'],
    medianTotal: report.gateway.total.med - report.direct.total.med,
  };
  const f = (n) => `${n.toFixed(1)} ms`;
  const text = [
    `Nacre gateway load test: ${RATE} streaming req/s for ${DURATION} per phase (${report.requests} requests)`,
    `                 p50 total   p95 total   p95 first byte`,
    `direct upstream  ${f(report.direct.total.med).padEnd(11)} ${f(report.direct.total['p(95)']).padEnd(11)} ${f(report.direct.ttfb['p(95)'])}`,
    `through gateway  ${f(report.gateway.total.med).padEnd(11)} ${f(report.gateway.total['p(95)']).padEnd(11)} ${f(report.gateway.ttfb['p(95)'])}`,
    `gateway overhead p95 total ${f(report.overheadMs.p95Total)}, p95 first byte ${f(report.overheadMs.p95Ttfb)} (target < 50 ms)`,
    `checks passed: direct ${(report.checks.direct * 100).toFixed(2)}%, gateway ${(report.checks.gateway * 100).toFixed(2)}%`,
    '',
  ].join('\n');
  return {
    stdout: text,
    [__ENV.SUMMARY_FILE || 'loadtest-summary.json']: JSON.stringify(report, null, 2),
  };
}
