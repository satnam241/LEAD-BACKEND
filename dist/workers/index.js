"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.startAllWorkers = startAllWorkers;
exports.stopAllWorkers = stopAllWorkers;
const redis_1 = require("../config/redis");
const queueRegistry_1 = require("../queues/queueRegistry");
const campaign_worker_1 = require("./campaign.worker");
const followup_worker_1 = require("./followup.worker");
const webhook_worker_1 = require("./webhook.worker");
const training_worker_1 = require("./training.worker");
function startAllWorkers() {
    if (!(0, redis_1.isRedisReady)()) {
        console.log('[Workers] ℹ️ Redis not ready — BullMQ workers skipped (using graceful local fallbacks).');
        return false;
    }
    (0, campaign_worker_1.startCampaignWorker)();
    (0, followup_worker_1.startFollowupWorker)();
    (0, webhook_worker_1.startWebhookWorker)();
    (0, training_worker_1.startTrainingWorker)();
    console.log('[Workers] 🚀 BullMQ workers started: campaign, followup, webhook, training');
    return true;
}
async function stopAllWorkers() {
    await (0, queueRegistry_1.closeAllQueuesAndWorkers)();
}
//# sourceMappingURL=index.js.map