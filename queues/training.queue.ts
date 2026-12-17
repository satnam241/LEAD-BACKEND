import { getOrCreateQueue, QUEUE_NAMES } from './queueRegistry';
import { isRedisReady } from '../config/redis';

export function getTrainingQueue() {
  return getOrCreateQueue<Record<string, never>>(QUEUE_NAMES.TRAINING, {
    attempts: 2,
    backoff: { type: 'exponential', delay: 30000 },
  });
}

export async function registerTrainingScheduler(intervalMs: number): Promise<boolean> {
  const queue = getTrainingQueue();
  if (!queue || !isRedisReady()) return false;

  await queue.upsertJobScheduler(
    'llm-training-periodic-sync',
    { every: Math.max(60000, intervalMs) },
    { name: 'sync-training-data', data: {} }
  );

  // Trigger an initial sync check 15s after boot
  await queue.add('sync-training-data', {}, { jobId: `boot-sync-${Date.now()}`, delay: 15000 });
  return true;
}
