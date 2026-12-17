import Redis, { RedisOptions } from 'ioredis';
import type { ConnectionOptions } from 'bullmq';

let sharedClient: Redis | null = null;
let redisHealthy = false;
let lastErrorLogAt = 0;

function logRedisErrorThrottled(context: string, err: unknown): void {
  const now = Date.now();
  if (now - lastErrorLogAt < 15000) return;
  lastErrorLogAt = now;
  const msg = err instanceof Error ? err.message : String(err);
  console.warn(`[Redis] ${context}: ${msg}`);
}

export function isRedisConfigured(): boolean {
  if (process.env.REDIS_ENABLED === 'false') return false;
  return Boolean(process.env.REDIS_URL?.trim() || process.env.REDIS_HOST?.trim());
}

export function parseRedisOptions(): RedisOptions | null {
  if (!isRedisConfigured()) return null;

  const rawUrl = process.env.REDIS_URL?.trim();
  if (rawUrl) {
    try {
      const parsed = new URL(rawUrl);
      const dbStr = parsed.pathname.replace(/^\//, '');
      const db = dbStr ? parseInt(dbStr, 10) : 0;
      const isTls = parsed.protocol === 'rediss:';

      return {
        host: parsed.hostname || '127.0.0.1',
        port: parsed.port ? parseInt(parsed.port, 10) : 6379,
        ...(parsed.username ? { username: decodeURIComponent(parsed.username) } : {}),
        ...(parsed.password ? { password: decodeURIComponent(parsed.password) } : {}),
        db: Number.isNaN(db) ? 0 : db,
        ...(isTls ? { tls: {} } : {}),
      };
    } catch (err) {
      logRedisErrorThrottled('Invalid REDIS_URL format', err);
      return null;
    }
  }

  return {
    host: process.env.REDIS_HOST?.trim() || '127.0.0.1',
    port: parseInt(process.env.REDIS_PORT || '6379', 10),
    ...(process.env.REDIS_USERNAME ? { username: process.env.REDIS_USERNAME } : {}),
    ...(process.env.REDIS_PASSWORD ? { password: process.env.REDIS_PASSWORD } : {}),
    db: parseInt(process.env.REDIS_DB || '0', 10) || 0,
    ...(process.env.REDIS_TLS === 'true' ? { tls: {} } : {}),
  };
}

/**
 * Returns the shared ioredis client for caching, rate limiting, locks, and spam checks.
 * Returns null if Redis is not configured.
 */
export function getRedisClient(): Redis | null {
  if (sharedClient) return sharedClient;
  const opts = parseRedisOptions();
  if (!opts) return null;

  sharedClient = new Redis({
    ...opts,
    maxRetriesPerRequest: 2,
    enableOfflineQueue: false,
    lazyConnect: true,
    retryStrategy: (times: number) => Math.min(times * 500, 15000),
  });

  sharedClient.on('ready', () => {
    redisHealthy = true;
    console.log(`[Redis] ✅ Connected (${opts.host}:${opts.port})`);
  });

  sharedClient.on('close', () => {
    redisHealthy = false;
  });

  sharedClient.on('error', (err) => {
    redisHealthy = false;
    logRedisErrorThrottled('Connection error', err);
  });

  return sharedClient;
}

/**
 * Connects and verifies the shared Redis client at server startup.
 * Never throws so local dev without Redis degrades gracefully.
 */
export async function initRedis(): Promise<boolean> {
  if (!isRedisConfigured()) {
    console.log('[Redis] ℹ️ Not configured (REDIS_URL/REDIS_HOST missing or REDIS_ENABLED=false) — running with in-memory fallbacks.');
    return false;
  }

  const client = getRedisClient();
  if (!client) return false;

  try {
    if (client.status === 'wait') {
      await client.connect();
    }
    const pong = await client.ping();
    redisHealthy = pong === 'PONG';
    return redisHealthy;
  } catch (err) {
    redisHealthy = false;
    logRedisErrorThrottled('Startup ping failed (falling back until Redis is reachable)', err);
    return false;
  }
}

export function isRedisReady(): boolean {
  return Boolean(sharedClient && sharedClient.status === 'ready' && redisHealthy);
}

/**
 * BullMQ requires maxRetriesPerRequest: null for blocking commands.
 */
export function getBullMQConnectionOptions(): ConnectionOptions | null {
  const opts = parseRedisOptions();
  if (!opts) return null;

  return {
    ...opts,
    maxRetriesPerRequest: null,
    enableReadyCheck: false,
    retryStrategy: (times: number) => Math.min(times * 500, 15000),
  };
}

export async function cacheGetJson<T>(key: string): Promise<T | null> {
  const client = getRedisClient();
  if (!client || !isRedisReady()) return null;
  try {
    const raw = await client.get(key);
    if (!raw) return null;
    return JSON.parse(raw) as T;
  } catch (err) {
    logRedisErrorThrottled(`cacheGetJson(${key})`, err);
    return null;
  }
}

export async function cacheSetJson(key: string, value: unknown, ttlSeconds: number): Promise<void> {
  const client = getRedisClient();
  if (!client || !isRedisReady()) return;
  try {
    await client.set(key, JSON.stringify(value), 'EX', Math.max(1, Math.floor(ttlSeconds)));
  } catch (err) {
    logRedisErrorThrottled(`cacheSetJson(${key})`, err);
  }
}

export async function cacheDel(...keys: string[]): Promise<void> {
  const client = getRedisClient();
  if (!client || !isRedisReady() || keys.length === 0) return;
  try {
    await client.del(...keys);
  } catch (err) {
    logRedisErrorThrottled(`cacheDel(${keys.join(',')})`, err);
  }
}

/**
 * Non-blocking pattern invalidation using SCAN.
 */
export async function cacheDelPattern(pattern: string): Promise<void> {
  const client = getRedisClient();
  if (!client || !isRedisReady()) return;
  try {
    let cursor = '0';
    do {
      const [nextCursor, keys] = await client.scan(cursor, 'MATCH', pattern, 'COUNT', 100);
      cursor = nextCursor;
      if (keys.length > 0) {
        await client.del(...keys);
      }
    } while (cursor !== '0');
  } catch (err) {
    logRedisErrorThrottled(`cacheDelPattern(${pattern})`, err);
  }
}

export async function acquireDistributedLock(key: string, ttlSeconds: number): Promise<boolean> {
  const client = getRedisClient();
  if (!client || !isRedisReady()) return true; // Single-process fallback allows execution
  try {
    const result = await client.set(key, '1', 'EX', Math.max(1, Math.floor(ttlSeconds)), 'NX');
    return result === 'OK';
  } catch (err) {
    logRedisErrorThrottled(`acquireDistributedLock(${key})`, err);
    return true;
  }
}

export async function releaseDistributedLock(key: string): Promise<void> {
  await cacheDel(key);
}

export async function closeRedis(): Promise<void> {
  if (!sharedClient) return;
  const client = sharedClient;
  sharedClient = null;
  redisHealthy = false;
  try {
    await Promise.race([
      client.quit(),
      new Promise((resolve) => setTimeout(resolve, 2000)),
    ]);
  } catch {
    client.disconnect();
  }
}
