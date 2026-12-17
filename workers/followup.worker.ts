import Lead from '../models/lead.model';
import { createRegisteredWorker, QUEUE_NAMES } from '../queues/queueRegistry';
import type { FollowupJobData } from '../queues/followup.queue';
import {
  checkAndNotify,
  checkExactTimeAlerts,
  checkAndNudgeInactiveLeads,
  sendExactAlertForLead,
} from '../services/followupNotifier';
import { sendAllDailyOwnerSummaries } from '../services/dailySummaryService';

export function startFollowupWorker() {
  return createRegisteredWorker<FollowupJobData>(
    QUEUE_NAMES.FOLLOWUP,
    async (job) => {
      switch (job.name) {
        case 'daily-digest':
          await checkAndNotify();
          break;

        case 'exact-time-sweep':
          await checkExactTimeAlerts();
          break;

        case 'inactive-nudges':
          await checkAndNudgeInactiveLeads();
          break;

        case 'daily-owner-summary':
          await sendAllDailyOwnerSummaries();
          break;

        case 'exact-followup-alert': {
          const leadId = job.data?.leadId;
          if (!leadId) return;
          const lead = await Lead.findOne({
            _id: leadId,
            isDeleted: false,
            'followUp.active': true,
            'followUp.notifiedAt': null,
            'followUp.overdueStatus': { $ne: 'resolved' },
          }).select('fullName phone email followUp tenantId');

          if (!lead) return;
          await sendExactAlertForLead(lead);
          break;
        }

        default:
          console.warn(`[FollowupWorker] Unknown job name: ${job.name}`);
      }
    },
    {
      concurrency: 2,
    }
  );
}
