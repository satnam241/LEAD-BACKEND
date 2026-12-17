"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.startCampaignWorker = startCampaignWorker;
const queueRegistry_1 = require("../queues/queueRegistry");
const campaignService_1 = require("../services/campaignService");
const campaign_controller_1 = require("../controllers/campaign.controller");
function startCampaignWorker() {
    return (0, queueRegistry_1.createRegisteredWorker)(queueRegistry_1.QUEUE_NAMES.CAMPAIGN, async (job) => {
        const result = await (0, campaignService_1.processCampaignBroadcast)(job.data);
        await (0, campaign_controller_1.invalidateAudienceCache)(job.data.tenantId || undefined);
        return result;
    }, {
        concurrency: 3,
    });
}
//# sourceMappingURL=campaign.worker.js.map