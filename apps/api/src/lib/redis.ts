import { Redis } from 'ioredis';

export type RedisClient = Redis;

export interface RedisTimeouts {
  connectTimeoutMs?: number;
  commandTimeoutMs?: number;
}

export function createRedis(
  url: string,
  keyPrefix = 'nacre:',
  timeouts: RedisTimeouts = {},
): RedisClient {
  return new Redis(url, {
    keyPrefix,
    connectTimeout: timeouts.connectTimeoutMs ?? 5_000,
    commandTimeout: timeouts.commandTimeoutMs ?? 2_000,
    maxRetriesPerRequest: 2,
    enableOfflineQueue: true,
    lazyConnect: false,
  });
}
