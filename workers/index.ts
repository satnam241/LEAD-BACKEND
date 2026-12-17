import { isRedisReady } from '../config/redis';
import { closeAllQueuesAndWorkers } from '../queues/queueRegistry';
import { startCampaignWorker } from './campaign.worker';
import { startFollowupWorker } from './followup.worker';
import { startWebhookWorker } from './webhook.worker';
import { startTrainingWorker } from './training.worker';

export function startAllWorkers(): boolean {
  if (!isRedisReady()) {
    console.log('[Workers] ℹ️ Redis not ready — BullMQ workers skipped (using graceful local fallbacks).');
    return false;
  }

  startCampaignWorker();
  startFollowupWorker();
  startWebhookWorker();
  startTrainingWorker();

  console.log('[Workers] 🚀 BullMQ workers started: campaign, followup, webhook, training');
  return true;
}

export async function stopAllWorkers(): Promise<void> {
  await closeAllQueuesAndWorkers();
}
