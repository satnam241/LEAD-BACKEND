"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.getTrainingQueue = getTrainingQueue;
exports.registerTrainingScheduler = registerTrainingScheduler;
const queueRegistry_1 = require("./queueRegistry");
const redis_1 = require("../config/redis");
function getTrainingQueue() {
    return (0, queueRegistry_1.getOrCreateQueue)(queueRegistry_1.QUEUE_NAMES.TRAINING, {
        attempts: 2,
        backoff: { type: 'exponential', delay: 30000 },
    });
}
async function registerTrainingScheduler(intervalMs) {
    const queue = getTrainingQueue();
    if (!queue || !(0, redis_1.isRedisReady)())
        return false;
    await queue.upsertJobScheduler('llm-training-periodic-sync', { every: Math.max(60000, intervalMs) }, { name: 'sync-training-data', data: {} });
    // Trigger an initial sync check 15s after boot
    await queue.add('sync-training-data', {}, { jobId: `boot-sync-${Date.now()}`, delay: 15000 });
    return true;
}
//# sourceMappingURL=training.queue.js.map