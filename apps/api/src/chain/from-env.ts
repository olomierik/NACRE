import { readFileSync } from 'node:fs';
import type { Env } from '../config/env.js';
import { createPearlRpc, type PearlRpc } from './rpc.js';

/** Build the node client from env, or null when the chain is not configured. */
export function pearlRpcFromEnv(env: Env): PearlRpc | null {
  if (!env.PEARL_RPC_URL) return null;
  if (!env.PEARL_RPC_USER || !env.PEARL_RPC_PASS) {
    throw new Error('PEARL_RPC_USER and PEARL_RPC_PASS are required with PEARL_RPC_URL');
  }
  return createPearlRpc({
    url: env.PEARL_RPC_URL,
    user: env.PEARL_RPC_USER,
    pass: env.PEARL_RPC_PASS,
    ca: env.PEARL_RPC_CERT ? readFileSync(env.PEARL_RPC_CERT, 'utf8') : undefined,
  });
}
