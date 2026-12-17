"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.startFollowupWorker = startFollowupWorker;
const lead_model_1 = __importDefault(require("../models/lead.model"));
const queueRegistry_1 = require("../queues/queueRegistry");
const followupNotifier_1 = require("../services/followupNotifier");
const dailySummaryService_1 = require("../services/dailySummaryService");
function startFollowupWorker() {
    return (0, queueRegistry_1.createRegisteredWorker)(queueRegistry_1.QUEUE_NAMES.FOLLOWUP, async (job) => {
        switch (job.name) {
            case 'daily-digest':
                await (0, followupNotifier_1.checkAndNotify)();
                break;
            case 'exact-time-sweep':
                await (0, followupNotifier_1.checkExactTimeAlerts)();
                break;
            case 'inactive-nudges':
                await (0, followupNotifier_1.checkAndNudgeInactiveLeads)();
                break;
            case 'daily-owner-summary':
                await (0, dailySummaryService_1.sendAllDailyOwnerSummaries)();
                break;
            case 'exact-followup-alert': {
                const leadId = job.data?.leadId;
                if (!leadId)
                    return;
                const lead = await lead_model_1.default.findOne({
                    _id: leadId,
                    isDeleted: false,
                    'followUp.active': true,
                    'followUp.notifiedAt': null,
                    'followUp.overdueStatus': { $ne: 'resolved' },
                }).select('fullName phone email followUp tenantId');
                if (!lead)
                    return;
                await (0, followupNotifier_1.sendExactAlertForLead)(lead);
                break;
            }
            default:
                console.warn(`[FollowupWorker] Unknown job name: ${job.name}`);
        }
    }, {
        concurrency: 2,
    });
}
//# sourceMappingURL=followup.worker.js.map