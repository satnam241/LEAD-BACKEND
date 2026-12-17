"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.DEFAULT_PACING_CONFIG = void 0;
exports.getCampaignPacingConfig = getCampaignPacingConfig;
exports.updateCampaignPacingConfig = updateCampaignPacingConfig;
exports.getDailySentCount = getDailySentCount;
exports.incrementDailySentCount = incrementDailySentCount;
exports.getEffectiveLimits = getEffectiveLimits;
exports.getPacingStatus = getPacingStatus;
const redis_1 = require("../config/redis");
exports.DEFAULT_PACING_CONFIG = {
    dailyCap: 250,
    minDelayMs: 3000,
    maxDelayMs: 6000,
    warmUpMode: false,
};
const fallbackConfigMap = new Map();
const fallbackDailyCountMap = new Map();
function getISTDayKey() {
    return new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Asia/Kolkata',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
    }).format(new Date());
}
function normalizeConfig(input = {}, base = exports.DEFAULT_PACING_CONFIG) {
    const dailyCap = Math.min(2000, Math.max(10, Number(input.dailyCap ?? base.dailyCap) || base.dailyCap));
    const minDelayMs = Math.min(30000, Math.max(1500, Number(input.minDelayMs ?? base.minDelayMs) || base.minDelayMs));
    const maxDelayMs = Math.min(60000, Math.max(minDelayMs, Number(input.maxDelayMs ?? base.maxDelayMs) || base.maxDelayMs));
    const warmUpMode = typeof input.warmUpMode === 'boolean' ? input.warmUpMode : base.warmUpMode;
    return { dailyCap, minDelayMs, maxDelayMs, warmUpMode };
}
async function getCampaignPacingConfig(tenantId) {
    const key = `config:campaign:pacing:${tenantId || 'master'}`;
    const cached = await (0, redis_1.cacheGetJson)(key);
    if (cached)
        return normalizeConfig(cached);
    return fallbackConfigMap.get(tenantId || 'master') || { ...exports.DEFAULT_PACING_CONFIG };
}
async function updateCampaignPacingConfig(tenantId, updates) {
    const current = await getCampaignPacingConfig(tenantId);
    const next = normalizeConfig(updates, current);
    const tKey = tenantId || 'master';
    fallbackConfigMap.set(tKey, next);
    await (0, redis_1.cacheSetJson)(`config:campaign:pacing:${tKey}`, next, 365 * 24 * 3600);
    return next;
}
async function getDailySentCount(tenantId) {
    const tKey = tenantId || 'master';
    const dayKey = getISTDayKey();
    const redisKey = `campaign:daily:sent:${tKey}:${dayKey}`;
    const client = (0, redis_1.getRedisClient)();
    if (client && (0, redis_1.isRedisReady)()) {
        try {
            const val = await client.get(redisKey);
            return val ? parseInt(val, 10) || 0 : 0;
        }
        catch { }
    }
    return fallbackDailyCountMap.get(`${tKey}:${dayKey}`) || 0;
}
async function incrementDailySentCount(tenantId) {
    const tKey = tenantId || 'master';
    const dayKey = getISTDayKey();
    const redisKey = `campaign:daily:sent:${tKey}:${dayKey}`;
    const client = (0, redis_1.getRedisClient)();
    if (client && (0, redis_1.isRedisReady)()) {
        try {
            const next = await client.incr(redisKey);
            if (next === 1) {
                await client.expire(redisKey, 48 * 3600);
            }
            return next;
        }
        catch { }
    }
    const memKey = `${tKey}:${dayKey}`;
    const next = (fallbackDailyCountMap.get(memKey) || 0) + 1;
    fallbackDailyCountMap.set(memKey, next);
    return next;
}
function getEffectiveLimits(config) {
    if (config.warmUpMode) {
        return {
            effectiveDailyCap: Math.min(config.dailyCap, 60),
            minDelayMs: Math.max(config.minDelayMs, 5000),
            maxDelayMs: Math.max(config.maxDelayMs, 9000),
        };
    }
    return {
        effectiveDailyCap: config.dailyCap,
        minDelayMs: config.minDelayMs,
        maxDelayMs: config.maxDelayMs,
    };
}
async function getPacingStatus(tenantId) {
    const [config, sentToday] = await Promise.all([
        getCampaignPacingConfig(tenantId),
        getDailySentCount(tenantId),
    ]);
    const effective = getEffectiveLimits(config);
    const remainingToday = Math.max(0, effective.effectiveDailyCap - sentToday);
    return {
        config,
        sentToday,
        effectiveDailyCap: effective.effectiveDailyCap,
        effectiveMinDelayMs: effective.minDelayMs,
        effectiveMaxDelayMs: effective.maxDelayMs,
        remainingToday,
    };
}
//# sourceMappingURL=campaignPacingService.js.map