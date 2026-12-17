"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.getVapidPublicKey = getVapidPublicKey;
exports.resolveAdminWhatsAppPhones = resolveAdminWhatsAppPhones;
exports.dispatchRealtimeAlert = dispatchRealtimeAlert;
const web_push_1 = __importDefault(require("web-push"));
const mongoose_1 = __importDefault(require("mongoose"));
const pushSubscription_model_1 = __importDefault(require("../models/pushSubscription.model"));
const admin_model_1 = __importDefault(require("../models/admin.model"));
const tenant_model_1 = __importDefault(require("../models/tenant.model"));
const redis_1 = require("../config/redis");
const realtimeService_1 = require("./realtimeService");
const baileysService_1 = require("./baileysService");
const whatsappService_1 = require("./whatsappService");
const VAPID_CACHE_KEY = 'config:vapid:keypair';
let vapidConfigured = false;
let resolvedVapidPublicKey = '';
async function ensureVapidConfigured() {
    if (vapidConfigured && resolvedVapidPublicKey) {
        return resolvedVapidPublicKey;
    }
    let publicKey = (process.env.VAPID_PUBLIC_KEY || '').trim();
    let privateKey = (process.env.VAPID_PRIVATE_KEY || '').trim();
    const subject = (process.env.VAPID_SUBJECT || 'mailto:support@sharesampatti.com').trim();
    if (!publicKey || !privateKey) {
        const client = (0, redis_1.getRedisClient)();
        if (client && (0, redis_1.isRedisReady)()) {
            try {
                const stored = await client.get(VAPID_CACHE_KEY);
                if (stored) {
                    const parsed = JSON.parse(stored);
                    publicKey = parsed.publicKey;
                    privateKey = parsed.privateKey;
                }
                else {
                    const keys = web_push_1.default.generateVAPIDKeys();
                    publicKey = keys.publicKey;
                    privateKey = keys.privateKey;
                    await client.set(VAPID_CACHE_KEY, JSON.stringify(keys));
                    console.log('[WebPush] 🔑 Generated & persisted VAPID keys in Redis.');
                }
            }
            catch { }
        }
    }
    if (!publicKey || !privateKey) {
        const keys = web_push_1.default.generateVAPIDKeys();
        publicKey = keys.publicKey;
        privateKey = keys.privateKey;
        console.warn('[WebPush] ⚠️ VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY not in .env; using ephemeral keys (set them in .env for persistent push across restarts).');
    }
    try {
        web_push_1.default.setVapidDetails(subject, publicKey, privateKey);
        resolvedVapidPublicKey = publicKey;
        vapidConfigured = true;
        return resolvedVapidPublicKey;
    }
    catch (err) {
        console.error('[WebPush] Failed to configure VAPID details:', err?.message || err);
        return null;
    }
}
async function getVapidPublicKey() {
    return ensureVapidConfigured();
}
async function resolveAdminWhatsAppPhones(tenantId) {
    const phones = new Set();
    const envPhones = [
        process.env.ADMIN_WHATSAPP_PHONE,
        process.env.SUPPORT_PHONE,
        process.env.WHATSAPP_PHONE,
    ]
        .map((p) => (p || '').trim())
        .filter((p) => p.replace(/\D/g, '').length >= 10);
    for (const p of envPhones)
        phones.add(p);
    try {
        if (tenantId && mongoose_1.default.Types.ObjectId.isValid(tenantId)) {
            const [tenant, admins] = await Promise.all([
                tenant_model_1.default.findById(tenantId).select('phone').lean(),
                admin_model_1.default.find({ tenantId, status: { $ne: 'suspended' } }).select('phone').lean(),
            ]);
            if (tenant?.phone && tenant.phone.replace(/\D/g, '').length >= 10) {
                phones.add(tenant.phone.trim());
            }
            for (const adm of admins) {
                if (adm.phone && adm.phone.replace(/\D/g, '').length >= 10) {
                    phones.add(adm.phone.trim());
                }
            }
        }
        else {
            const admin = await admin_model_1.default.findOne({ phone: { $exists: true, $ne: '' } }).select('phone').lean();
            if (admin?.phone && admin.phone.replace(/\D/g, '').length >= 10) {
                phones.add(admin.phone.trim());
            }
        }
    }
    catch { }
    return Array.from(phones);
}
async function shouldSendAdminWhatsApp(tenantId, leadId, category) {
    // Cooldown prevents spamming Admin WhatsApp when a hot user sends multiple messages in seconds
    const cooldownSeconds = category === 'hot_lead' ? 15 * 60 :
        category === 'callback_requested' ? 10 * 60 :
            category === 'followup_due' ? 5 * 60 :
                60; // 60s dedup for visit_booked / followup_scheduled
    const client = (0, redis_1.getRedisClient)();
    if (!client || !(0, redis_1.isRedisReady)())
        return true;
    try {
        const key = `notify:wa:cooldown:${tenantId || 'master'}:${leadId || 'general'}:${category}`;
        const res = await client.set(key, '1', 'EX', cooldownSeconds, 'NX');
        return res === 'OK';
    }
    catch {
        return true;
    }
}
async function sendWebPushToTenant(tenantId, payload) {
    const pubKey = await ensureVapidConfigured();
    if (!pubKey)
        return { sent: 0, removed: 0 };
    const query = { isActive: true };
    if (tenantId && mongoose_1.default.Types.ObjectId.isValid(tenantId)) {
        query.$or = [{ tenantId: new mongoose_1.default.Types.ObjectId(tenantId) }, { tenantId: null }];
    }
    const subs = await pushSubscription_model_1.default.find(query).lean();
    if (!subs.length)
        return { sent: 0, removed: 0 };
    let sent = 0;
    let removed = 0;
    const serialized = JSON.stringify(payload);
    await Promise.all(subs.map(async (sub) => {
        try {
            await web_push_1.default.sendNotification({
                endpoint: sub.endpoint,
                keys: sub.keys,
            }, serialized, { TTL: 3600, urgency: 'high' });
            sent++;
        }
        catch (err) {
            const status = err?.statusCode;
            if (status === 404 || status === 410) {
                await pushSubscription_model_1.default.deleteOne({ _id: sub._id }).catch(() => { });
                removed++;
            }
            else {
                console.warn(`[WebPush] Failed to push to subscription ${sub._id}:`, err?.message || err);
            }
        }
    }));
    return { sent, removed };
}
async function sendWhatsAppAlertToAdmin(alert) {
    const allowed = await shouldSendAdminWhatsApp(alert.tenantId, alert.leadId, alert.category);
    if (!allowed)
        return;
    const adminPhones = await resolveAdminWhatsAppPhones(alert.tenantId);
    if (!adminPhones.length)
        return;
    const tenantStr = alert.tenantId || undefined;
    const lines = [
        `*${alert.title}*`,
        alert.body,
        alert.leadName ? `👤 *Lead:* ${alert.leadName}` : '',
        alert.phone ? `📞 *Phone:* ${alert.phone}` : '',
    ].filter(Boolean);
    const waText = lines.join('\n');
    const { status } = (0, baileysService_1.getConnectionStatus)(tenantStr);
    for (const targetPhone of adminPhones) {
        // Avoid sending admin alert to the customer's own number if somehow identical
        if (alert.phone && targetPhone.replace(/\D/g, '').slice(-10) === alert.phone.replace(/\D/g, '').slice(-10)) {
            continue;
        }
        try {
            if (status === 'open') {
                await (0, baileysService_1.sendText)(targetPhone, waText, tenantStr);
            }
            else {
                await (0, whatsappService_1.sendWhatsAppUnified)(targetPhone, waText);
            }
        }
        catch (err) {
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
async function dispatchRealtimeAlert(alert) {
    const targetUrl = alert.url ||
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
    (0, realtimeService_1.emitToTenant)(alert.tenantId, 'notification:new', eventPayload);
    if (alert.category === 'hot_lead' || alert.category === 'callback_requested') {
        (0, realtimeService_1.emitToTenant)(alert.tenantId, 'lead:hot', eventPayload);
    }
    else if (alert.category === 'visit_booked' ||
        alert.category === 'followup_scheduled' ||
        alert.category === 'followup_due') {
        (0, realtimeService_1.emitToTenant)(alert.tenantId, 'followup:updated', eventPayload);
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
//# sourceMappingURL=notificationDispatcher.js.map