"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.startWebhookWorker = startWebhookWorker;
const queueRegistry_1 = require("../queues/queueRegistry");
const webhook_queue_1 = require("../queues/webhook.queue");
const fbLeadProcessor_1 = require("../services/fbLeadProcessor");
function startWebhookWorker() {
    return (0, queueRegistry_1.createRegisteredWorker)(queueRegistry_1.QUEUE_NAMES.WEBHOOK, async (job) => {
        if (job.name === 'fb-lead-ingest') {
            const { leadgenId, formId } = job.data;
            if (!leadgenId)
                return null;
            const leadId = await (0, fbLeadProcessor_1.processFacebookLeadEvent)({ leadgenId, formId });
            if (leadId) {
                await (0, webhook_queue_1.enqueueFbAutoWelcome)(leadId);
            }
            return { leadId };
        }
        if (job.name === 'fb-auto-welcome') {
            const { leadId } = job.data;
            if (!leadId)
                return null;
            await (0, fbLeadProcessor_1.dispatchFbAutoWelcome)(leadId);
            return { delivered: true };
        }
        console.warn(`[WebhookWorker] Unknown job name: ${job.name}`);
        return null;
    }, {
        concurrency: 5,
    });
}
//# sourceMappingURL=webhook.worker.js.map