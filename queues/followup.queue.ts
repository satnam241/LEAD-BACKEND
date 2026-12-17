import { getOrCreateQueue, QUEUE_NAMES } from './queueRegistry';
import { isRedisReady } from '../config/redis';

export interface FollowupJobData {
  leadId?: string;
}

export function getFollowupQueue() {
  return getOrCreateQueue<FollowupJobData>(QUEUE_NAMES.FOLLOWUP, {
    attempts: 3,
    backoff: { type: 'exponential', delay: 15000 },
  });
}

export async function registerFollowupSchedulers(): Promise<boolean> {
  const queue = getFollowupQueue();
  if (!queue || !isRedisReady()) return false;

  await queue.upsertJobScheduler(
    'followup-daily-digest',
    { pattern: '0 9 * * *', tz: 'Asia/Kolkata' },
    { name: 'daily-digest', data: {} }
  );

  await queue.upsertJobScheduler(
    'followup-exact-sweep',
    { pattern: '*/5 * * * *', tz: 'Asia/Kolkata' },
    { name: 'exact-time-sweep', data: {} }
  );

  await queue.upsertJobScheduler(
    'followup-inactive-nudges',
    { pattern: '30 11,17 * * *', tz: 'Asia/Kolkata' },
    { name: 'inactive-nudges', data: {} }
  );

  await queue.upsertJobScheduler(
    'followup-daily-owner-summary',
    { pattern: '0 20 * * *', tz: 'Asia/Kolkata' },
    { name: 'daily-owner-summary', data: {} }
  );

  return true;
}

/**
 * Schedules a delayed BullMQ job to fire at the exact follow-up timestamp.
 * Replaces any existing scheduled timer for the same leadId.
 */
export async function scheduleExactFollowUpAlert(leadId: string, followUpDate: Date): Promise<void> {
  const queue = getFollowupQueue();
  if (!queue || !isRedisReady()) return;

  const jobId = `exact-followup-${leadId}`;
  try {
    const existing = await queue.getJob(jobId);
    if (existing) {
      await existing.remove().catch(() => {});
    }
    const delayMs = Math.max(0, followUpDate.getTime() - Date.now());
    await queue.add('exact-followup-alert', { leadId }, { jobId, delay: delayMs });
  } catch (err: any) {
    console.warn(`[FollowupQueue] Could not schedule exact alert for lead ${leadId}:`, err?.message || err);
  }
}

export async function cancelExactFollowUpAlert(leadId: string): Promise<void> {
  const queue = getFollowupQueue();
  if (!queue || !isRedisReady()) return;

  try {
    const existing = await queue.getJob(`exact-followup-${leadId}`);
    if (existing) {
      await existing.remove().catch(() => {});
    }
  } catch {}
}
