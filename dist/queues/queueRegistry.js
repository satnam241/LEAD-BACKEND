"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.DEFAULT_JOB_OPTIONS = exports.QUEUE_NAMES = void 0;
exports.getOrCreateQueue = getOrCreateQueue;
exports.createRegisteredWorker = createRegisteredWorker;
exports.getActiveQueueCounts = getActiveQueueCounts;
exports.closeAllQueuesAndWorkers = closeAllQueuesAndWorkers;
const bullmq_1 = require("bullmq");
const redis_1 = require("../config/redis");
exports.QUEUE_NAMES = {
    CAMPAIGN: 'campaign-broadcast',
    FOLLOWUP: 'followup-jobs',
    WEBHOOK: 'webhook-ingest',
    TRAINING: 'llm-training-sync',
};
exports.DEFAULT_JOB_OPTIONS = {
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
const queues = new Map();
const workers = [];
function getOrCreateQueue(name, defaultJobOptions) {
    if (!(0, redis_1.isRedisReady)())
        return null;
    const existing = queues.get(name);
    if (existing)
        return existing;
    const connection = (0, redis_1.getBullMQConnectionOptions)();
    if (!connection)
        return null;
    const queue = new bullmq_1.Queue(name, {
        connection,
        defaultJobOptions: {
            ...exports.DEFAULT_JOB_OPTIONS,
            ...defaultJobOptions,
        },
    });
    queue.on('error', (err) => {
        console.error(`[BullMQ Queue:${name}] Error:`, err.message);
    });
    queues.set(name, queue);
    return queue;
}
function createRegisteredWorker(name, processor, options = {}) {
    if (!(0, redis_1.isRedisReady)())
        return null;
    const connection = (0, redis_1.getBullMQConnectionOptions)();
    if (!connection)
        return null;
    const worker = new bullmq_1.Worker(name, processor, {
        connection,
        ...options,
    });
    worker.on('completed', (job) => {
        console.log(`[BullMQ Worker:${name}] ✅ Job ${job.id} (${job.name}) completed`);
    });
    worker.on('failed', (job, err) => {
        console.error(`[BullMQ Worker:${name}] ❌ Job ${job?.id ?? 'unknown'} (${job?.name ?? 'unknown'}) failed (attempt ${job?.attemptsMade ?? 0}):`, err.message);
    });
    worker.on('error', (err) => {
        console.error(`[BullMQ Worker:${name}] Worker error:`, err.message);
    });
    workers.push(worker);
    return worker;
}
async function getActiveQueueCounts() {
    const stats = {};
    for (const [name, queue] of queues.entries()) {
        try {
            const counts = await queue.getJobCounts('waiting', 'active', 'delayed');
            stats[name] = {
                waiting: counts.waiting || 0,
                active: counts.active || 0,
                delayed: counts.delayed || 0,
            };
        }
        catch { }
    }
    return stats;
}
async function closeAllQueuesAndWorkers() {
    await Promise.allSettled(workers.map((w) => w.close()));
    workers.length = 0;
    await Promise.allSettled(Array.from(queues.values()).map((q) => q.close()));
    queues.clear();
}
//# sourceMappingURL=queueRegistry.js.map