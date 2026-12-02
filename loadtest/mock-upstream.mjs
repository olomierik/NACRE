// Deterministic OpenAI-compatible upstream for load tests: the first token after
// FIRST_TOKEN_MS, then CHUNKS chunks CHUNK_INTERVAL_MS apart, then usage and [DONE].
// Both the "direct" and the "gateway" k6 scenarios hit this, so their difference is the
// overhead Nacre adds.
import { createServer } from 'node:http';

const PORT = Number(process.env.PORT ?? 18080);
const FIRST_TOKEN_MS = Number(process.env.FIRST_TOKEN_MS ?? 200);
const CHUNKS = Number(process.env.CHUNKS ?? 20);
const CHUNK_INTERVAL_MS = Number(process.env.CHUNK_INTERVAL_MS ?? 10);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

createServer((req, res) => {
  if (req.method !== 'POST' || !req.url.endsWith('/chat/completions')) {
    res.writeHead(404).end();
    return;
  }
  req.resume();
  req.on('end', async () => {
    const id = `chatcmpl-mock-${Date.now()}`;
    const chunk = (delta, finish = null, extra = {}) =>
      `data: ${JSON.stringify({ id, object: 'chat.completion.chunk', created: 0, model: 'mock', choices: delta === null ? [] : [{ index: 0, delta, finish_reason: finish }], ...extra })}\n\n`;
    await sleep(FIRST_TOKEN_MS);
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
    res.write(chunk({ role: 'assistant', content: 'tok ' }));
    for (let i = 1; i < CHUNKS; i++) {
      await sleep(CHUNK_INTERVAL_MS);
      res.write(chunk({ content: 'tok ' }));
    }
    res.write(chunk({}, 'stop'));
    res.write(
      chunk(null, null, {
        usage: { prompt_tokens: 12, completion_tokens: CHUNKS, total_tokens: 12 + CHUNKS },
      }),
    );
    res.end('data: [DONE]\n\n');
  });
}).listen(PORT, '127.0.0.1', () => {
  process.stdout.write(
    `mock upstream on http://127.0.0.1:${PORT} (first token ${FIRST_TOKEN_MS}ms, ${CHUNKS}×${CHUNK_INTERVAL_MS}ms)\n`,
  );
});
