import crypto from 'crypto';
import { cacheGetJson, cacheSetJson, cacheDel, cacheDelPattern } from '../config/redis';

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

export function normalizeQueryForCache(text: string): string {
  const cleaned = (text || '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (!cleaned) return '';

  const tokens = cleaned
    .split(' ')
    .filter((t) => t.length > 1 && !FILLER_WORDS.has(t));

  const uniqueSorted = Array.from(new Set(tokens)).sort();
  return uniqueSorted.join('_');
}

export function isCacheableAiQuery(
  text: string,
  opts: { isFirstTurn: boolean; detectedIntent: string }
): boolean {
  if (opts.isFirstTurn) return false;
  if (!text || text.trim().length < 4 || text.trim().length > 140) return false;
  if (NON_CACHEABLE_PATTERN.test(text)) return false;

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

function buildReplyCacheKey(
  tenantId: string | null | undefined,
  projectId: string | null | undefined,
  lang: string,
  text: string
): string | null {
  const normalized = normalizeQueryForCache(text);
  if (!normalized) return null;
  const hash = crypto.createHash('sha1').update(normalized).digest('hex').slice(0, 16);
  return `cache:ai:reply:${tenantId || 'master'}:${projectId || 'general'}:${lang}:${hash}`;
}

export async function getCachedAiReply(
  tenantId: string | null | undefined,
  projectId: string | null | undefined,
  lang: string,
  text: string
): Promise<string | null> {
  const key = buildReplyCacheKey(tenantId, projectId, lang, text);
  if (!key) return null;
  const cached = await cacheGetJson<{ reply: string }>(key);
  return cached?.reply || null;
}

export async function setCachedAiReply(
  tenantId: string | null | undefined,
  projectId: string | null | undefined,
  lang: string,
  text: string,
  reply: string
): Promise<void> {
  if (!reply || !reply.trim()) return;
  const key = buildReplyCacheKey(tenantId, projectId, lang, text);
  if (!key) return;
  await cacheSetJson(key, { reply, cachedAt: Date.now() }, AI_REPLY_TTL_SEC);
}

export async function getCachedProjectFacts(
  projectId: string,
  querySignature: string
): Promise<string | null> {
  const hash = crypto.createHash('sha1').update(querySignature || 'default').digest('hex').slice(0, 12);
  const cached = await cacheGetJson<{ facts: string }>(`cache:project:facts:${projectId}:${hash}`);
  return cached?.facts || null;
}

export async function setCachedProjectFacts(
  projectId: string,
  querySignature: string,
  facts: string
): Promise<void> {
  const hash = crypto.createHash('sha1').update(querySignature || 'default').digest('hex').slice(0, 12);
  await cacheSetJson(`cache:project:facts:${projectId}:${hash}`, { facts }, PROJECT_FACTS_TTL_SEC);
}

export async function invalidateProjectAiCache(
  projectId?: string,
  tenantId?: string | null
): Promise<void> {
  if (projectId) {
    await cacheDelPattern(`cache:project:facts:${projectId}:*`);
    await cacheDelPattern(`cache:ai:reply:*:${projectId}:*`);
  }
  if (tenantId) {
    await cacheDel(`cache:tenant:projects:${tenantId}`);
    await cacheDelPattern(`cache:ai:reply:${tenantId}:*`);
  } else {
    await cacheDelPattern('cache:ai:reply:*');
    await cacheDelPattern('cache:tenant:projects:*');
  }
}
