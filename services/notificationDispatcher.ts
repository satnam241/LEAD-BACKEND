import webpush from 'web-push';
import mongoose from 'mongoose';
import PushSubscription from '../models/pushSubscription.model';
import Admin from '../models/admin.model';
import Tenant from '../models/tenant.model';
import { getRedisClient, isRedisReady } from '../config/redis';
import { emitToTenant } from './realtimeService';
import { getConnectionStatus, sendText } from './baileysService';
import { sendWhatsAppUnified } from './whatsappService';

export type AlertCategory =
  | 'visit_booked'
  | 'followup_scheduled'
  | 'followup_due'
  | 'hot_lead'
  | 'callback_requested'
  | 'new_lead'
  | 'system_test';

export interface RealtimeAlertInput {
  tenantId?: string | null;
  leadId?: string;
  leadName?: string;
  phone?: string | null;
  title: string;
  body: string;
  category: AlertCategory;
  priority?: 'critical' | 'high' | 'medium';
  url?: string;
  sendWhatsAppToAdmin?: boolean;
  metadata?: Record<string, unknown>;
}

const VAPID_CACHE_KEY = 'config:vapid:keypair';
let vapidConfigured = false;
let resolvedVapidPublicKey = '';

async function ensureVapidConfigured(): Promise<string | null> {
  if (vapidConfigured && resolvedVapidPublicKey) {
    return resolvedVapidPublicKey;
  }

  let publicKey = (process.env.VAPID_PUBLIC_KEY || '').trim();
  let privateKey = (process.env.VAPID_PRIVATE_KEY || '').trim();
  const subject = (process.env.VAPID_SUBJECT || 'mailto:support@sharesampatti.com').trim();

  if (!publicKey || !privateKey) {
    const client = getRedisClient();
    if (client && isRedisReady()) {
      try {
        const stored = await client.get(VAPID_CACHE_KEY);
        if (stored) {
          const parsed = JSON.parse(stored);
          publicKey = parsed.publicKey;
          privateKey = parsed.privateKey;
        } else {
          const keys = webpush.generateVAPIDKeys();
          publicKey = keys.publicKey;
          privateKey = keys.privateKey;
          await client.set(VAPID_CACHE_KEY, JSON.stringify(keys));
          console.log('[WebPush] 🔑 Generated & persisted VAPID keys in Redis.');
        }
      } catch {}
    }
  }

  if (!publicKey || !privateKey) {
    const keys = webpush.generateVAPIDKeys();
    publicKey = keys.publicKey;
    privateKey = keys.privateKey;
    console.warn('[WebPush] ⚠️ VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY not in .env; using ephemeral keys (set them in .env for persistent push across restarts).');
  }

  try {
    webpush.setVapidDetails(subject, publicKey, privateKey);
    resolvedVapidPublicKey = publicKey;
    vapidConfigured = true;
    return resolvedVapidPublicKey;
  } catch (err: any) {
    console.error('[WebPush] Failed to configure VAPID details:', err?.message || err);
    return null;
  }
}

export async function getVapidPublicKey(): Promise<string | null> {
  return ensureVapidConfigured();
}

export async function resolveAdminWhatsAppPhones(tenantId?: string | null): Promise<string[]> {
  const phones = new Set<string>();

  const envPhones = [
    process.env.ADMIN_WHATSAPP_PHONE,
    process.env.SUPPORT_PHONE,
    process.env.WHATSAPP_PHONE,
  ]
    .map((p) => (p || '').trim())
    .filter((p) => p.replace(/\D/g, '').length >= 10);

  for (const p of envPhones) phones.add(p);

  try {
    if (tenantId && mongoose.Types.ObjectId.isValid(tenantId)) {
      const [tenant, admins] = await Promise.all([
        Tenant.findById(tenantId).select('phone').lean(),
        Admin.find({ tenantId, status: { $ne: 'suspended' } }).select('phone').lean(),
      ]);
      if (tenant?.phone && tenant.phone.replace(/\D/g, '').length >= 10) {
        phones.add(tenant.phone.trim());
      }
      for (const adm of admins) {
        if (adm.phone && adm.phone.replace(/\D/g, '').length >= 10) {
          phones.add(adm.phone.trim());
        }
      }
    } else {
      const admin = await Admin.findOne({ phone: { $exists: true, $ne: '' } }).select('phone').lean();
      if (admin?.phone && admin.phone.replace(/\D/g, '').length >= 10) {
        phones.add(admin.phone.trim());
      }
    }
  } catch {}

  return Array.from(phones);
}

async function shouldSendAdminWhatsApp(
  tenantId: string | null | undefined,
  leadId: string | undefined,
  category: AlertCategory
): Promise<boolean> {
  // Cooldown prevents spamming Admin WhatsApp when a hot user sends multiple messages in seconds
  const cooldownSeconds =
    category === 'hot_lead' ? 15 * 60 :
    category === 'callback_requested' ? 10 * 60 :
    category === 'followup_due' ? 5 * 60 :
    60; // 60s dedup for visit_booked / followup_scheduled

  const client = getRedisClient();
  if (!client || !isRedisReady()) return true;

  try {
    const key = `notify:wa:cooldown:${tenantId || 'master'}:${leadId || 'general'}:${category}`;
    const res = await client.set(key, '1', 'EX', cooldownSeconds, 'NX');
    return res === 'OK';
  } catch {
    return true;
  }
}

async function sendWebPushToTenant(
  tenantId: string | null | undefined,
  payload: Record<string, unknown>
): Promise<{ sent: number; removed: number }> {
  const pubKey = await ensureVapidConfigured();
  if (!pubKey) return { sent: 0, removed: 0 };

  const query: Record<string, unknown> = { isActive: true };
  if (tenantId && mongoose.Types.ObjectId.isValid(tenantId)) {
    query.$or = [{ tenantId: new mongoose.Types.ObjectId(tenantId) }, { tenantId: null }];
  }

  const subs = await PushSubscription.find(query).lean();
  if (!subs.length) return { sent: 0, removed: 0 };

  let sent = 0;
  let removed = 0;
  const serialized = JSON.stringify(payload);

  await Promise.all(
    subs.map(async (sub) => {
      try {
        await webpush.sendNotification(
          {
            endpoint: sub.endpoint,
            keys: sub.keys,
          },
          serialized,
          { TTL: 3600, urgency: 'high' }
        );
        sent++;
      } catch (err: any) {
        const status = err?.statusCode;
        if (status === 404 || status === 410) {
          await PushSubscription.deleteOne({ _id: sub._id }).catch(() => {});
          removed++;
        } else {
          console.warn(`[WebPush] Failed to push to subscription ${sub._id}:`, err?.message || err);
        }
      }
    })
  );

  return { sent, removed };
}

async function sendWhatsAppAlertToAdmin(alert: RealtimeAlertInput): Promise<void> {
  const allowed = await shouldSendAdminWhatsApp(alert.tenantId, alert.leadId, alert.category);
  if (!allowed) return;

  const adminPhones = await resolveAdminWhatsAppPhones(alert.tenantId);
  if (!adminPhones.length) return;

  const tenantStr = alert.tenantId || undefined;
  const lines = [
    `*${alert.title}*`,
    alert.body,
    alert.leadName ? `👤 *Lead:* ${alert.leadName}` : '',
    alert.phone ? `📞 *Phone:* ${alert.phone}` : '',
  ].filter(Boolean);

  const waText = lines.join('\n');
  const { status } = getConnectionStatus(tenantStr);

  for (const targetPhone of adminPhones) {
    // Avoid sending admin alert to the customer's own number if somehow identical
    if (alert.phone && targetPhone.replace(/\D/g, '').slice(-10) === alert.phone.replace(/\D/g, '').slice(-10)) {
      continue;
    }

    try {
      if (status === 'open') {
        await sendText(targetPhone, waText, tenantStr);
      } else {
        await sendWhatsAppUnified(targetPhone, waText);
      }
    } catch (err: any) {
      console.warn(`[AdminWA] Failed sending alert to ${targetPhone}:`, err?.message || err);
    }
  }
}

/**
 * Central real-time alert dispatcher:
 * 1. Socket.IO (when CRM site is OPEN)
 * 2. Web Push VAPID (even when CRM site/browser is CLOSED)
 * 3. Admin WhatsApp via Baileys/Unified (when enabled & outside cooldown)
 */
export async function dispatchRealtimeAlert(alert: RealtimeAlertInput): Promise<void> {
  const targetUrl =
    alert.url ||
    (alert.leadId ? `/leads?leadId=${alert.leadId}` : '/followups');

  const eventPayload = {
    id: `${alert.category}-${alert.leadId || 'sys'}-${Date.now()}`,
    category: alert.category,
    priority: alert.priority || 'high',
    title: alert.title,
    body: alert.body,
    leadId: alert.leadId,
    leadName: alert.leadName,
    phone: alert.phone,
    url: targetUrl,
    timestamp: new Date().toISOString(),
    metadata: alert.metadata,
  };

  // 1. Socket.IO (open site)
  emitToTenant(alert.tenantId, 'notification:new', eventPayload);
  if (alert.category === 'hot_lead' || alert.category === 'callback_requested') {
    emitToTenant(alert.tenantId, 'lead:hot', eventPayload);
  } else if (
    alert.category === 'visit_booked' ||
    alert.category === 'followup_scheduled' ||
    alert.category === 'followup_due'
  ) {
    emitToTenant(alert.tenantId, 'followup:updated', eventPayload);
  }

  // 2. Web Push (closed site / background device notification)
  sendWebPushToTenant(alert.tenantId, {
    title: alert.title,
    body: alert.body,
    url: targetUrl,
    tag: `crm-${alert.category}-${alert.leadId || 'general'}`,
    category: alert.category,
    leadId: alert.leadId,
  }).catch((err) => {
    console.warn('[NotificationDispatcher] WebPush error:', err?.message || err);
  });

  // 3. Admin WhatsApp
  if (alert.sendWhatsAppToAdmin !== false) {
    sendWhatsAppAlertToAdmin(alert).catch((err) => {
      console.warn('[NotificationDispatcher] Admin WhatsApp error:', err?.message || err);
    });
  }
}
