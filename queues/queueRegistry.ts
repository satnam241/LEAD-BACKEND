import { Queue, Worker, Processor, JobsOptions, WorkerOptions } from 'bullmq';
import { getBullMQConnectionOptions, isRedisReady } from '../config/redis';

export const QUEUE_NAMES = {
  CAMPAIGN: 'campaign-broadcast',
  FOLLOWUP: 'followup-jobs',
  WEBHOOK: 'webhook-ingest',
  TRAINING: 'llm-training-sync',
} as const;

export const DEFAULT_JOB_OPTIONS: JobsOptions = {
  attempts: 3,
  backoff: {
    type: 'exponential',
    delay: 5000,
  },
  removeOnComplete: {
    count: 200,
    age: 24 * 3600,
  },
  removeOnFail: {
    count: 500,
    age: 7 * 24 * 3600,
  },
};

const queues = new Map<string, Queue<any, any, string>>();
const workers: Worker<any, any, string>[] = [];

export function getOrCreateQueue<T = any>(name: string, defaultJobOptions?: JobsOptions): Queue<T> | null {
  if (!isRedisReady()) return null;

  const existing = queues.get(name);
  if (existing) return existing as Queue<T>;

  const connection = getBullMQConnectionOptions();
  if (!connection) return null;

  const queue = new Queue<T>(name, {
    connection,
    defaultJobOptions: {
      ...DEFAULT_JOB_OPTIONS,
      ...defaultJobOptions,
    },
  });

  queue.on('error', (err) => {
    console.error(`[BullMQ Queue:${name}] Error:`, err.message);
  });

  queues.set(name, queue);
  return queue;
}

export function createRegisteredWorker<T = any, R = any>(
  name: string,
  processor: Processor<T, R>,
  options: Omit<WorkerOptions, 'connection'> = {}
): Worker<T, R> | null {
  if (!isRedisReady()) return null;

  const connection = getBullMQConnectionOptions();
  if (!connection) return null;

  const worker = new Worker<T, R>(name, processor, {
    connection,
    ...options,
  });

  worker.on('completed', (job) => {
    console.log(`[BullMQ Worker:${name}] ✅ Job ${job.id} (${job.name}) completed`);
  });

  worker.on('failed', (job, err) => {
    console.error(
      `[BullMQ Worker:${name}] ❌ Job ${job?.id ?? 'unknown'} (${job?.name ?? 'unknown'}) failed (attempt ${job?.attemptsMade ?? 0}):`,
      err.message
    );
  });

  worker.on('error', (err) => {
    console.error(`[BullMQ Worker:${name}] Worker error:`, err.message);
  });

  workers.push(worker);
  return worker;
}

export async function getActiveQueueCounts(): Promise<Record<string, { waiting: number; active: number; delayed: number }>> {
  const stats: Record<string, { waiting: number; active: number; delayed: number }> = {};
  for (const [name, queue] of queues.entries()) {
    try {
      const counts = await queue.getJobCounts('waiting', 'active', 'delayed');
      stats[name] = {
        waiting: counts.waiting || 0,
        active: counts.active || 0,
        delayed: counts.delayed || 0,
      };
    } catch {}
  }
  return stats;
}

export async function closeAllQueuesAndWorkers(): Promise<void> {
  await Promise.allSettled(workers.map((w) => w.close()));
  workers.length = 0;

  await Promise.allSettled(Array.from(queues.values()).map((q) => q.close()));
  queues.clear();
}
