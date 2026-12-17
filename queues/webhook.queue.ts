import { getOrCreateQueue, QUEUE_NAMES } from './queueRegistry';
import { isRedisReady } from '../config/redis';
import {
  FbLeadWebhookEvent,
  processFacebookLeadEvent,
  dispatchFbAutoWelcome,
} from '../services/fbLeadProcessor';

export interface WebhookJobData {
  leadgenId?: string;
  formId?: string;
  leadId?: string;
}

export function getWebhookQueue() {
  return getOrCreateQueue<WebhookJobData>(QUEUE_NAMES.WEBHOOK, {
    attempts: 4,
    backoff: { type: 'exponential', delay: 5000 },
  });
}

export async function enqueueFbLeadWebhook(event: FbLeadWebhookEvent): Promise<void> {
  const queue = getWebhookQueue();
  if (queue && isRedisReady()) {
    await queue.add(
      'fb-lead-ingest',
      { leadgenId: event.leadgenId, formId: event.formId },
      { jobId: `fb-lead-${event.leadgenId}` }
    );
    return;
  }

  // Fallback when Redis is not configured/ready
  setImmediate(async () => {
    try {
      const leadId = await processFacebookLeadEvent(event);
      if (leadId) {
        await dispatchFbAutoWelcome(leadId).catch((err) => {
          console.error('⚠️ Auto message failed for FB lead:', err?.message || err);
        });
      }
    } catch (err: any) {
      console.error('❌ Webhook fallback error:', err?.message || err);
    }
  });
}

export async function enqueueFbAutoWelcome(leadId: string): Promise<void> {
  const queue = getWebhookQueue();
  if (queue && isRedisReady()) {
    await queue.add(
      'fb-auto-welcome',
      { leadId },
      { jobId: `fb-welcome-${leadId}`, delay: 1000 }
    );
    return;
  }

  dispatchFbAutoWelcome(leadId).catch((err) => {
    console.error('⚠️ Auto message failed for FB lead:', err?.message || err);
  });
}
