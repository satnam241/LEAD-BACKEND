"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const express_1 = require("express");
const mongoose_1 = __importDefault(require("mongoose"));
const adminAuth_1 = require("../middleware/adminAuth");
const admin_controller_1 = require("../controllers/admin.controller");
const pushSubscription_model_1 = __importDefault(require("../models/pushSubscription.model"));
const notificationDispatcher_1 = require("../services/notificationDispatcher");
const dailySummaryService_1 = require("../services/dailySummaryService");
const router = (0, express_1.Router)();
router.get('/', adminAuth_1.adminAuth, admin_controller_1.getNotifications);
router.get('/vapid-public-key', adminAuth_1.adminAuth, async (_req, res) => {
    try {
        const publicKey = await (0, notificationDispatcher_1.getVapidPublicKey)();
        if (!publicKey) {
            res.status(503).json({ success: false, error: 'Web Push VAPID key unavailable' });
            return;
        }
        res.json({ success: true, publicKey });
    }
    catch (err) {
        res.status(500).json({ success: false, error: err?.message || 'Failed to get VAPID public key' });
    }
});
router.post('/subscribe', adminAuth_1.adminAuth, async (req, res) => {
    try {
        const { subscription } = req.body || {};
        const endpoint = subscription?.endpoint;
        const p256dh = subscription?.keys?.p256dh;
        const auth = subscription?.keys?.auth;
        if (!endpoint || !p256dh || !auth) {
            res.status(400).json({ success: false, error: 'Valid PushSubscription object is required' });
            return;
        }
        const tenantObjectId = req.tenantId && mongoose_1.default.Types.ObjectId.isValid(req.tenantId)
            ? new mongoose_1.default.Types.ObjectId(req.tenantId)
            : null;
        const adminObjectId = req.adminId && mongoose_1.default.Types.ObjectId.isValid(req.adminId)
            ? new mongoose_1.default.Types.ObjectId(req.adminId)
            : null;
        await pushSubscription_model_1.default.findOneAndUpdate({ endpoint }, {
            $set: {
                tenantId: tenantObjectId,
                adminId: adminObjectId,
                keys: { p256dh, auth },
                userAgent: String(req.headers['user-agent'] || '').slice(0, 250),
                isActive: true,
                lastUsedAt: new Date(),
            },
        }, { upsert: true, new: true });
        res.status(201).json({ success: true, message: 'Device subscribed for real-time push alerts' });
    }
    catch (err) {
        res.status(500).json({ success: false, error: err?.message || 'Failed to save push subscription' });
    }
});
router.delete('/unsubscribe', adminAuth_1.adminAuth, async (req, res) => {
    try {
        const endpoint = req.body?.endpoint;
        if (!endpoint) {
            res.status(400).json({ success: false, error: 'endpoint is required' });
            return;
        }
        await pushSubscription_model_1.default.deleteOne({ endpoint });
        res.json({ success: true, message: 'Device unsubscribed from push alerts' });
    }
    catch (err) {
        res.status(500).json({ success: false, error: err?.message || 'Failed to unsubscribe' });
    }
});
router.post('/test', adminAuth_1.adminAuth, async (req, res) => {
    try {
        await (0, notificationDispatcher_1.dispatchRealtimeAlert)({
            tenantId: req.tenantId || null,
            title: '🔔 CRM Push Alerts Active',
            body: 'Real-time notifications (Browser Push + Socket.IO + Admin WhatsApp) are connected!',
            category: 'system_test',
            priority: 'high',
            url: '/dashboard',
            sendWhatsAppToAdmin: Boolean(req.body?.includeWhatsApp),
        });
        res.json({ success: true, message: 'Test notification dispatched' });
    }
    catch (err) {
        res.status(500).json({ success: false, error: err?.message || 'Test dispatch failed' });
    }
});
router.post('/daily-summary/test', adminAuth_1.adminAuth, async (req, res) => {
    try {
        const agencyName = req.tenant?.name || 'Lead CRM';
        const result = await (0, dailySummaryService_1.dispatchDailySummaryForTenant)(req.tenantId || null, agencyName);
        res.json({ success: true, ...result });
    }
    catch (err) {
        res.status(500).json({ success: false, error: err?.message || 'Daily summary dispatch failed' });
    }
});
exports.default = router;
//# sourceMappingURL=notification.routes.js.map