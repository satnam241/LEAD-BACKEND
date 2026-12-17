"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.normalizeQueryForCache = normalizeQueryForCache;
exports.isCacheableAiQuery = isCacheableAiQuery;
exports.getCachedAiReply = getCachedAiReply;
exports.setCachedAiReply = setCachedAiReply;
exports.getCachedProjectFacts = getCachedProjectFacts;
exports.setCachedProjectFacts = setCachedProjectFacts;
exports.invalidateProjectAiCache = invalidateProjectAiCache;
const crypto_1 = __importDefault(require("crypto"));
const redis_1 = require("../config/redis");
const AI_REPLY_TTL_SEC = 6 * 3600; // 6 hours
const PROJECT_FACTS_TTL_SEC = 15 * 60; // 15 minutes
const FILLER_WORDS = new Set([
    'please', 'plz', 'pls', 'sir', 'ji', 'mam', 'madam', 'bhai', 'bro', 'team',
    'hello', 'hi', 'hey', 'hii', 'namaste',
    'btao', 'batao', 'bataye', 'batayein', 'batana', 'dijye', 'dijiye', 'do', 'dena',
    'kya', 'hai', 'hain', 'ho', 'h', 'ka', 'ki', 'ke', 'ko', 'me', 'mein', 'pe', 'par', 'se',
    'the', 'is', 'are', 'am', 'was', 'were', 'a', 'an', 'of', 'for', 'to', 'in', 'on', 'at',
    'what', 'which', 'how', 'tell', 'about', 'can', 'you', 'give', 'share', 'send', 'know',
    'iska', 'iski', 'iske', 'yeh', 'ye', 'wo', 'woh', 'project', 'property',
]);
const NON_CACHEABLE_PATTERN = /\b(visit|book|booking|schedule|reschedule|cancel|slot|free|available|availability|kal|parso|aaj|today|tomorrow|weekend|saturday|sunday|monday|tuesday|wednesday|thursday|friday|baje|am|pm|call|callback|follow\s*up|followup|agent|human|manager|mera|meri|mere|my|mine|budget|lakh|crore|cr|photo|photos|image|images|pic|pics|video|videos|brochure|pdf|map|discount|negotiable|shared|location:|contact:)\b/i;
function normalizeQueryForCache(text) {
    const cleaned = (text || '')
        .toLowerCase()
        .replace(/[^\p{L}\p{N}\s]/gu, ' ')
        .replace(/\s+/g, ' ')
        .trim();
    if (!cleaned)
        return '';
    const tokens = cleaned
        .split(' ')
        .filter((t) => t.length > 1 && !FILLER_WORDS.has(t));
    const uniqueSorted = Array.from(new Set(tokens)).sort();
    return uniqueSorted.join('_');
}
function isCacheableAiQuery(text, opts) {
    if (opts.isFirstTurn)
        return false;
    if (!text || text.trim().length < 4 || text.trim().length > 140)
        return false;
    if (NON_CACHEABLE_PATTERN.test(text))
        return false;
    const blockedIntents = new Set([
        'greeting',
        'site_visit',
        'site_visit_confirmed',
        'site_visit_inquiry',
        'agent_handoff',
        'shared_location',
        'shared_contact',
    ]);
    if (blockedIntents.has(opts.detectedIntent) || opts.detectedIntent.startsWith('media_')) {
        return false;
    }
    const normalized = normalizeQueryForCache(text);
    return normalized.length >= 3;
}
function buildReplyCacheKey(tenantId, projectId, lang, text) {
    const normalized = normalizeQueryForCache(text);
    if (!normalized)
        return null;
    const hash = crypto_1.default.createHash('sha1').update(normalized).digest('hex').slice(0, 16);
    return `cache:ai:reply:${tenantId || 'master'}:${projectId || 'general'}:${lang}:${hash}`;
}
async function getCachedAiReply(tenantId, projectId, lang, text) {
    const key = buildReplyCacheKey(tenantId, projectId, lang, text);
    if (!key)
        return null;
    const cached = await (0, redis_1.cacheGetJson)(key);
    return cached?.reply || null;
}
async function setCachedAiReply(tenantId, projectId, lang, text, reply) {
    if (!reply || !reply.trim())
        return;
    const key = buildReplyCacheKey(tenantId, projectId, lang, text);
    if (!key)
        return;
    await (0, redis_1.cacheSetJson)(key, { reply, cachedAt: Date.now() }, AI_REPLY_TTL_SEC);
}
async function getCachedProjectFacts(projectId, querySignature) {
    const hash = crypto_1.default.createHash('sha1').update(querySignature || 'default').digest('hex').slice(0, 12);
    const cached = await (0, redis_1.cacheGetJson)(`cache:project:facts:${projectId}:${hash}`);
    return cached?.facts || null;
}
async function setCachedProjectFacts(projectId, querySignature, facts) {
    const hash = crypto_1.default.createHash('sha1').update(querySignature || 'default').digest('hex').slice(0, 12);
    await (0, redis_1.cacheSetJson)(`cache:project:facts:${projectId}:${hash}`, { facts }, PROJECT_FACTS_TTL_SEC);
}
async function invalidateProjectAiCache(projectId, tenantId) {
    if (projectId) {
        await (0, redis_1.cacheDelPattern)(`cache:project:facts:${projectId}:*`);
        await (0, redis_1.cacheDelPattern)(`cache:ai:reply:*:${projectId}:*`);
    }
    if (tenantId) {
        await (0, redis_1.cacheDel)(`cache:tenant:projects:${tenantId}`);
        await (0, redis_1.cacheDelPattern)(`cache:ai:reply:${tenantId}:*`);
    }
    else {
        await (0, redis_1.cacheDelPattern)('cache:ai:reply:*');
        await (0, redis_1.cacheDelPattern)('cache:tenant:projects:*');
    }
}
//# sourceMappingURL=aiCacheService.js.map