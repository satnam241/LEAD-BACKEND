"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.getCampaignQueue = getCampaignQueue;
exports.enqueueCampaignBroadcast = enqueueCampaignBroadcast;
const queueRegistry_1 = require("./queueRegistry");
const campaignService_1 = require("../services/campaignService");
const redis_1 = require("../config/redis");
function getCampaignQueue() {
    return (0, queueRegistry_1.getOrCreateQueue)(queueRegistry_1.QUEUE_NAMES.CAMPAIGN, {
        attempts: 2,
        backoff: { type: 'exponential', delay: 10000 },
    });
}
async function enqueueCampaignBroadcast(payload) {
    const queue = getCampaignQueue();
    if (queue && (0, redis_1.isRedisReady)()) {
        await queue.add('send-campaign', payload, {
            jobId: `campaign-${payload.campaignId}`,
        });
        return 'queued';
    }
    // Non-blocking fallback when Redis is disabled/unavailable in local dev
    setImmediate(() => {
        (0, campaignService_1.processCampaignBroadcast)(payload).catch((err) => {
            console.error(`[CampaignFallback] Failed campaign ${payload.campaignId}:`, err?.message || err);
        });
    });
    return 'fallback';
}
//# sourceMappingURL=campaign.queue.js.map