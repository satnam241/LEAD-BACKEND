"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.isRedisConfigured = isRedisConfigured;
exports.parseRedisOptions = parseRedisOptions;
exports.getRedisClient = getRedisClient;
exports.initRedis = initRedis;
exports.isRedisReady = isRedisReady;
exports.getBullMQConnectionOptions = getBullMQConnectionOptions;
exports.cacheGetJson = cacheGetJson;
exports.cacheSetJson = cacheSetJson;
exports.cacheDel = cacheDel;
exports.cacheDelPattern = cacheDelPattern;
exports.acquireDistributedLock = acquireDistributedLock;
exports.releaseDistributedLock = releaseDistributedLock;
exports.closeRedis = closeRedis;
const ioredis_1 = __importDefault(require("ioredis"));
let sharedClient = null;
let redisHealthy = false;
let lastErrorLogAt = 0;
function logRedisErrorThrottled(context, err) {
    const now = Date.now();
    if (now - lastErrorLogAt < 15000)
        return;
    lastErrorLogAt = now;
    const msg = err instanceof Error ? err.message : String(err);
    console.warn(`[Redis] ${context}: ${msg}`);
}
function isRedisConfigured() {
    if (process.env.REDIS_ENABLED === 'false')
        return false;
    return Boolean(process.env.REDIS_URL?.trim() || process.env.REDIS_HOST?.trim());
}
function parseRedisOptions() {
    if (!isRedisConfigured())
        return null;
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
        }
        catch (err) {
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
function getRedisClient() {
    if (sharedClient)
        return sharedClient;
    const opts = parseRedisOptions();
    if (!opts)
        return null;
    sharedClient = new ioredis_1.default({
        ...opts,
        maxRetriesPerRequest: 2,
        enableOfflineQueue: false,
        lazyConnect: true,
        retryStrategy: (times) => Math.min(times * 500, 15000),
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
async function initRedis() {
    if (!isRedisConfigured()) {
        console.log('[Redis] ℹ️ Not configured (REDIS_URL/REDIS_HOST missing or REDIS_ENABLED=false) — running with in-memory fallbacks.');
        return false;
    }
    const client = getRedisClient();
    if (!client)
        return false;
    try {
        if (client.status === 'wait') {
            await client.connect();
        }
        const pong = await client.ping();
        redisHealthy = pong === 'PONG';
        return redisHealthy;
    }
    catch (err) {
        redisHealthy = false;
        logRedisErrorThrottled('Startup ping failed (falling back until Redis is reachable)', err);
        return false;
    }
}
function isRedisReady() {
    return Boolean(sharedClient && sharedClient.status === 'ready' && redisHealthy);
}
/**
 * BullMQ requires maxRetriesPerRequest: null for blocking commands.
 */
function getBullMQConnectionOptions() {
    const opts = parseRedisOptions();
    if (!opts)
        return null;
    return {
        ...opts,
        maxRetriesPerRequest: null,
        enableReadyCheck: false,
        retryStrategy: (times) => Math.min(times * 500, 15000),
    };
}
async function cacheGetJson(key) {
    const client = getRedisClient();
    if (!client || !isRedisReady())
        return null;
    try {
        const raw = await client.get(key);
        if (!raw)
            return null;
        return JSON.parse(raw);
    }
    catch (err) {
        logRedisErrorThrottled(`cacheGetJson(${key})`, err);
        return null;
    }
}
async function cacheSetJson(key, value, ttlSeconds) {
    const client = getRedisClient();
    if (!client || !isRedisReady())
        return;
    try {
        await client.set(key, JSON.stringify(value), 'EX', Math.max(1, Math.floor(ttlSeconds)));
    }
    catch (err) {
        logRedisErrorThrottled(`cacheSetJson(${key})`, err);
    }
}
async function cacheDel(...keys) {
    const client = getRedisClient();
    if (!client || !isRedisReady() || keys.length === 0)
        return;
    try {
        await client.del(...keys);
    }
    catch (err) {
        logRedisErrorThrottled(`cacheDel(${keys.join(',')})`, err);
    }
}
/**
 * Non-blocking pattern invalidation using SCAN.
 */
async function cacheDelPattern(pattern) {
    const client = getRedisClient();
    if (!client || !isRedisReady())
        return;
    try {
        let cursor = '0';
        do {
            const [nextCursor, keys] = await client.scan(cursor, 'MATCH', pattern, 'COUNT', 100);
            cursor = nextCursor;
            if (keys.length > 0) {
                await client.del(...keys);
            }
        } while (cursor !== '0');
    }
    catch (err) {
        logRedisErrorThrottled(`cacheDelPattern(${pattern})`, err);
    }
}
async function acquireDistributedLock(key, ttlSeconds) {
    const client = getRedisClient();
    if (!client || !isRedisReady())
        return true; // Single-process fallback allows execution
    try {
        const result = await client.set(key, '1', 'EX', Math.max(1, Math.floor(ttlSeconds)), 'NX');
        return result === 'OK';
    }
    catch (err) {
        logRedisErrorThrottled(`acquireDistributedLock(${key})`, err);
        return true;
    }
}
async function releaseDistributedLock(key) {
    await cacheDel(key);
}
async function closeRedis() {
    if (!sharedClient)
        return;
    const client = sharedClient;
    sharedClient = null;
    redisHealthy = false;
    try {
        await Promise.race([
            client.quit(),
            new Promise((resolve) => setTimeout(resolve, 2000)),
        ]);
    }
    catch {
        client.disconnect();
    }
}
//# sourceMappingURL=redis.js.map