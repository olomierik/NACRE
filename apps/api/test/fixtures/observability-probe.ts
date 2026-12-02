// Child process for observability.test.ts: loads the real instrumentation, then does the
// two things that could leak secrets — an outgoing provider call and an error report.
import { shutdownObservability } from '../../src/observability/instrument.js';
import { reportError } from '../../src/observability/report.js';

const upstream = process.env.PROBE_UPSTREAM ?? '';
await fetch(`${upstream}/v1/chat/completions`, {
  method: 'POST',
  headers: {
    authorization: 'Bearer sk-probe-PROVIDER-KEY-123456',
    'content-type': 'application/json',
  },
  body: JSON.stringify({ messages: [{ role: 'user', content: 'PROBE-SECRET-PROMPT' }] }),
});
reportError(
  new Error('upstream rejected key sk-probe-PROVIDER-KEY-123456 for nk_live_PROBEPROBEPROBE1234'),
  'req_probe',
);
await shutdownObservability();
