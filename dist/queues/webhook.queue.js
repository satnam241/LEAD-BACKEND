"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.getWebhookQueue = getWebhookQueue;
exports.enqueueFbLeadWebhook = enqueueFbLeadWebhook;
exports.enqueueFbAutoWelcome = enqueueFbAutoWelcome;
const queueRegistry_1 = require("./queueRegistry");
const redis_1 = require("../config/redis");
const fbLeadProcessor_1 = require("../services/fbLeadProcessor");
function getWebhookQueue() {
    return (0, queueRegistry_1.getOrCreateQueue)(queueRegistry_1.QUEUE_NAMES.WEBHOOK, {
        attempts: 4,
        backoff: { type: 'exponential', delay: 5000 },
    });
}
async function enqueueFbLeadWebhook(event) {
    const queue = getWebhookQueue();
    if (queue && (0, redis_1.isRedisReady)()) {
        await queue.add('fb-lead-ingest', { leadgenId: event.leadgenId, formId: event.formId }, { jobId: `fb-lead-${event.leadgenId}` });
        return;
    }
    // Fallback when Redis is not configured/ready
    setImmediate(async () => {
        try {
            const leadId = await (0, fbLeadProcessor_1.processFacebookLeadEvent)(event);
            if (leadId) {
                await (0, fbLeadProcessor_1.dispatchFbAutoWelcome)(leadId).catch((err) => {
                    console.error('⚠️ Auto message failed for FB lead:', err?.message || err);
                });
            }
        }
        catch (err) {
            console.error('❌ Webhook fallback error:', err?.message || err);
        }
    });
}
async function enqueueFbAutoWelcome(leadId) {
    const queue = getWebhookQueue();
    if (queue && (0, redis_1.isRedisReady)()) {
        await queue.add('fb-auto-welcome', { leadId }, { jobId: `fb-welcome-${leadId}`, delay: 1000 });
        return;
    }
    (0, fbLeadProcessor_1.dispatchFbAutoWelcome)(leadId).catch((err) => {
        console.error('⚠️ Auto message failed for FB lead:', err?.message || err);
    });
}
//# sourceMappingURL=webhook.queue.js.map