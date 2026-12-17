"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.getFollowupQueue = getFollowupQueue;
exports.registerFollowupSchedulers = registerFollowupSchedulers;
exports.scheduleExactFollowUpAlert = scheduleExactFollowUpAlert;
exports.cancelExactFollowUpAlert = cancelExactFollowUpAlert;
const queueRegistry_1 = require("./queueRegistry");
const redis_1 = require("../config/redis");
function getFollowupQueue() {
    return (0, queueRegistry_1.getOrCreateQueue)(queueRegistry_1.QUEUE_NAMES.FOLLOWUP, {
        attempts: 3,
        backoff: { type: 'exponential', delay: 15000 },
    });
}
async function registerFollowupSchedulers() {
    const queue = getFollowupQueue();
    if (!queue || !(0, redis_1.isRedisReady)())
        return false;
    await queue.upsertJobScheduler('followup-daily-digest', { pattern: '0 9 * * *', tz: 'Asia/Kolkata' }, { name: 'daily-digest', data: {} });
    await queue.upsertJobScheduler('followup-exact-sweep', { pattern: '*/5 * * * *', tz: 'Asia/Kolkata' }, { name: 'exact-time-sweep', data: {} });
    await queue.upsertJobScheduler('followup-inactive-nudges', { pattern: '30 11,17 * * *', tz: 'Asia/Kolkata' }, { name: 'inactive-nudges', data: {} });
    await queue.upsertJobScheduler('followup-daily-owner-summary', { pattern: '0 20 * * *', tz: 'Asia/Kolkata' }, { name: 'daily-owner-summary', data: {} });
    return true;
}
/**
 * Schedules a delayed BullMQ job to fire at the exact follow-up timestamp.
 * Replaces any existing scheduled timer for the same leadId.
 */
async function scheduleExactFollowUpAlert(leadId, followUpDate) {
    const queue = getFollowupQueue();
    if (!queue || !(0, redis_1.isRedisReady)())
        return;
    const jobId = `exact-followup-${leadId}`;
    try {
        const existing = await queue.getJob(jobId);
        if (existing) {
            await existing.remove().catch(() => { });
        }
        const delayMs = Math.max(0, followUpDate.getTime() - Date.now());
        await queue.add('exact-followup-alert', { leadId }, { jobId, delay: delayMs });
    }
    catch (err) {
        console.warn(`[FollowupQueue] Could not schedule exact alert for lead ${leadId}:`, err?.message || err);
    }
}
async function cancelExactFollowUpAlert(leadId) {
    const queue = getFollowupQueue();
    if (!queue || !(0, redis_1.isRedisReady)())
        return;
    try {
        const existing = await queue.getJob(`exact-followup-${leadId}`);
        if (existing) {
            await existing.remove().catch(() => { });
        }
    }
    catch { }
}
//# sourceMappingURL=followup.queue.js.map