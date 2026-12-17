import { createRegisteredWorker, QUEUE_NAMES } from '../queues/queueRegistry';
import { enqueueFbAutoWelcome, WebhookJobData } from '../queues/webhook.queue';
import { processFacebookLeadEvent, dispatchFbAutoWelcome } from '../services/fbLeadProcessor';

export function startWebhookWorker() {
  return createRegisteredWorker<WebhookJobData>(
    QUEUE_NAMES.WEBHOOK,
    async (job) => {
      if (job.name === 'fb-lead-ingest') {
        const { leadgenId, formId } = job.data;
        if (!leadgenId) return null;
        const leadId = await processFacebookLeadEvent({ leadgenId, formId });
        if (leadId) {
          await enqueueFbAutoWelcome(leadId);
        }
        return { leadId };
      }

      if (job.name === 'fb-auto-welcome') {
        const { leadId } = job.data;
        if (!leadId) return null;
        await dispatchFbAutoWelcome(leadId);
        return { delivered: true };
      }

      console.warn(`[WebhookWorker] Unknown job name: ${job.name}`);
      return null;
    },
    {
      concurrency: 5,
    }
  );
}
