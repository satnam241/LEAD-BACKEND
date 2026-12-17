import { getRedisClient, isRedisReady, cacheGetJson, cacheSetJson } from '../config/redis';

export interface CampaignPacingConfig {
  dailyCap: number;
  minDelayMs: number;
  maxDelayMs: number;
  warmUpMode: boolean;
}

export const DEFAULT_PACING_CONFIG: CampaignPacingConfig = {
  dailyCap: 250,
  minDelayMs: 3000,
  maxDelayMs: 6000,
  warmUpMode: false,
};

const fallbackConfigMap = new Map<string, CampaignPacingConfig>();
const fallbackDailyCountMap = new Map<string, number>();

function getISTDayKey(): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}

function normalizeConfig(input: Partial<CampaignPacingConfig> = {}, base = DEFAULT_PACING_CONFIG): CampaignPacingConfig {
  const dailyCap = Math.min(2000, Math.max(10, Number(input.dailyCap ?? base.dailyCap) || base.dailyCap));
  const minDelayMs = Math.min(30000, Math.max(1500, Number(input.minDelayMs ?? base.minDelayMs) || base.minDelayMs));
  const maxDelayMs = Math.min(60000, Math.max(minDelayMs, Number(input.maxDelayMs ?? base.maxDelayMs) || base.maxDelayMs));
  const warmUpMode = typeof input.warmUpMode === 'boolean' ? input.warmUpMode : base.warmUpMode;
  return { dailyCap, minDelayMs, maxDelayMs, warmUpMode };
}

export async function getCampaignPacingConfig(tenantId?: string | null): Promise<CampaignPacingConfig> {
  const key = `config:campaign:pacing:${tenantId || 'master'}`;
  const cached = await cacheGetJson<CampaignPacingConfig>(key);
  if (cached) return normalizeConfig(cached);
  return fallbackConfigMap.get(tenantId || 'master') || { ...DEFAULT_PACING_CONFIG };
}

export async function updateCampaignPacingConfig(
  tenantId: string | null | undefined,
  updates: Partial<CampaignPacingConfig>
): Promise<CampaignPacingConfig> {
  const current = await getCampaignPacingConfig(tenantId);
  const next = normalizeConfig(updates, current);
  const tKey = tenantId || 'master';
  fallbackConfigMap.set(tKey, next);
  await cacheSetJson(`config:campaign:pacing:${tKey}`, next, 365 * 24 * 3600);
  return next;
}

export async function getDailySentCount(tenantId?: string | null): Promise<number> {
  const tKey = tenantId || 'master';
  const dayKey = getISTDayKey();
  const redisKey = `campaign:daily:sent:${tKey}:${dayKey}`;

  const client = getRedisClient();
  if (client && isRedisReady()) {
    try {
      const val = await client.get(redisKey);
      return val ? parseInt(val, 10) || 0 : 0;
    } catch {}
  }

  return fallbackDailyCountMap.get(`${tKey}:${dayKey}`) || 0;
}

export async function incrementDailySentCount(tenantId?: string | null): Promise<number> {
  const tKey = tenantId || 'master';
  const dayKey = getISTDayKey();
  const redisKey = `campaign:daily:sent:${tKey}:${dayKey}`;

  const client = getRedisClient();
  if (client && isRedisReady()) {
    try {
      const next = await client.incr(redisKey);
      if (next === 1) {
        await client.expire(redisKey, 48 * 3600);
      }
      return next;
    } catch {}
  }

  const memKey = `${tKey}:${dayKey}`;
  const next = (fallbackDailyCountMap.get(memKey) || 0) + 1;
  fallbackDailyCountMap.set(memKey, next);
  return next;
}

export function getEffectiveLimits(config: CampaignPacingConfig): {
  effectiveDailyCap: number;
  minDelayMs: number;
  maxDelayMs: number;
} {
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

export async function getPacingStatus(tenantId?: string | null) {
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
