import { createRegisteredWorker, QUEUE_NAMES } from '../queues/queueRegistry';
import { CampaignBroadcastPayload, processCampaignBroadcast } from '../services/campaignService';
import { invalidateAudienceCache } from '../controllers/campaign.controller';

export function startCampaignWorker() {
  return createRegisteredWorker<CampaignBroadcastPayload>(
    QUEUE_NAMES.CAMPAIGN,
    async (job) => {
      const result = await processCampaignBroadcast(job.data);
      await invalidateAudienceCache(job.data.tenantId || undefined);
      return result;
    },
    {
      concurrency: 3,
    }
  );
}
