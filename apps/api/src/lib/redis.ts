import { Redis } from 'ioredis';

export type RedisClient = Redis;

export function createRedis(url: string, keyPrefix = 'nacre:'): RedisClient {
  return new Redis(url, {
    keyPrefix,
    connectTimeout: 5_000,
    commandTimeout: 2_000,
    maxRetriesPerRequest: 2,
    enableOfflineQueue: true,
    lazyConnect: false,
  });
}
