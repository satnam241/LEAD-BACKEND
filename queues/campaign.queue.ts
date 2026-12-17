import { getOrCreateQueue, QUEUE_NAMES } from './queueRegistry';
import { CampaignBroadcastPayload, processCampaignBroadcast } from '../services/campaignService';
import { isRedisReady } from '../config/redis';

export function getCampaignQueue() {
  return getOrCreateQueue<CampaignBroadcastPayload>(QUEUE_NAMES.CAMPAIGN, {
    attempts: 2,
    backoff: { type: 'exponential', delay: 10000 },
  });
}

export async function enqueueCampaignBroadcast(payload: CampaignBroadcastPayload): Promise<'queued' | 'fallback'> {
  const queue = getCampaignQueue();
  if (queue && isRedisReady()) {
    await queue.add('send-campaign', payload, {
      jobId: `campaign-${payload.campaignId}`,
    });
    return 'queued';
  }

  // Non-blocking fallback when Redis is disabled/unavailable in local dev
  setImmediate(() => {
    processCampaignBroadcast(payload).catch((err) => {
      console.error(`[CampaignFallback] Failed campaign ${payload.campaignId}:`, err?.message || err);
    });
  });
  return 'fallback';
}
