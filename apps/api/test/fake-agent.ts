import WebSocket from 'ws';
import type { AgentInfo } from '../src/modules/agents/protocol.js';

/**
 * A stand-in for the Nacre agent (apps/agent): connects out to the API, says hello, and
 * forwards each `req` frame to a local vLLM server with its own key, streaming the answer
 * back. Tests can hold responses, disconnect mid-request and see cancels.
 */
export interface FakeAgentOpts {
  connectUrl: string;
  token: string;
  vllmUrl: string;
  vllmKey: string;
  info?: Partial<AgentInfo>;
}

interface ReqFrame {
  t: 'req';
  id: string;
  method: string;
  path: string;
  headers: Record<string, string>;
  body?: string;
}

export const DEFAULT_INFO: AgentInfo = {
  version: '0.1.0-test',
  gpus: [{ name: 'NVIDIA H100 80GB HBM3', memoryMiB: 81559, computeCap: '9.0' }],
  model: 'pearl-ai/Test-8B-Instruct-pearl',
  node: { height: 10, headers: 10, synced: true, peers: 8 },
  pool: false,
  vllmHealthy: true,
  images: {},
};

export async function startFakeAgent(opts: FakeAgentOpts) {
  const ws = new WebSocket(opts.connectUrl, {
    headers: { authorization: `Bearer ${opts.token}` },
  });
  const received: ReqFrame[] = [];
  const cancels: string[] = [];
  const controllers = new Map<string, AbortController>();
  let hold: Promise<void> | null = null;
  let welcome: Record<string, unknown> | null = null;
  const closed = new Promise<{ code: number; reason: string }>((resolve) => {
    ws.on('close', (code, reason) => {
      resolve({ code, reason: reason.toString() });
    });
  });

  const send = (f: object) => {
    ws.send(JSON.stringify(f));
  };

  async function forward(f: ReqFrame) {
    const ac = new AbortController();
    controllers.set(f.id, ac);
    try {
      if (hold) await hold;
      const res = await fetch(`${opts.vllmUrl}${f.path}`, {
        method: f.method,
        headers: { ...f.headers, authorization: `Bearer ${opts.vllmKey}` },
        ...(f.body ? { body: f.body } : {}),
        signal: ac.signal,
      });
      send({
        t: 'res',
        id: f.id,
        status: res.status,
        headers: { 'content-type': res.headers.get('content-type') ?? '' },
      });
      if (res.body) {
        for await (const chunk of res.body) {
          send({ t: 'data', id: f.id, b64: Buffer.from(chunk).toString('base64') });
        }
      }
      send({ t: 'end', id: f.id });
    } catch (e) {
      if (!ac.signal.aborted) send({ t: 'err', id: f.id, message: String(e) });
    } finally {
      controllers.delete(f.id);
    }
  }

  ws.on('message', (raw: Buffer) => {
    const f = JSON.parse(raw.toString()) as { t: string; id?: string } & Record<string, unknown>;
    if (f.t === 'welcome') welcome = f;
    if (f.t === 'req') {
      received.push(f as unknown as ReqFrame);
      void forward(f as unknown as ReqFrame);
    }
    if (f.t === 'cancel' && f.id) {
      cancels.push(f.id);
      controllers.get(f.id)?.abort();
    }
  });

  const opened = await new Promise<{ ok: true } | { ok: false; status: number }>((resolve) => {
    ws.on('open', () => {
      resolve({ ok: true });
    });
    ws.on('unexpected-response', (_req, res) => {
      resolve({ ok: false, status: res.statusCode ?? 0 });
    });
    ws.on('error', () => {
      resolve({ ok: false, status: 0 });
    });
  });

  const info: AgentInfo = { ...DEFAULT_INFO, ...opts.info };
  return {
    opened,
    received,
    cancels,
    closed,
    get welcome() {
      return welcome;
    },
    hello(protocol = 1) {
      send({ t: 'hello', protocol, info });
    },
    async ready() {
      for (let i = 0; i < 200 && !welcome; i++) await new Promise((r) => setTimeout(r, 10));
      if (!welcome) throw new Error('no welcome from the API');
    },
    heartbeat(vllmHealthy = true) {
      send({ t: 'hb', vllmHealthy, node: info.node, inflight: controllers.size });
    },
    sendRaw(text: string) {
      ws.send(text);
    },
    /** Delay every response until the returned function is called. */
    holdResponses() {
      let release!: () => void;
      hold = new Promise<void>((r) => {
        release = r;
      });
      return () => {
        hold = null;
        release();
      };
    },
    close() {
      ws.close();
      return closed;
    },
    terminate() {
      ws.terminate();
    },
  };
}
