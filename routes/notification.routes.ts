import { Router, Response } from 'express';
import mongoose from 'mongoose';
import { adminAuth, AuthenticatedRequest } from '../middleware/adminAuth';
import { getNotifications } from '../controllers/admin.controller';
import PushSubscription from '../models/pushSubscription.model';
import { dispatchRealtimeAlert, getVapidPublicKey } from '../services/notificationDispatcher';
import { dispatchDailySummaryForTenant } from '../services/dailySummaryService';

const router = Router();

router.get('/', adminAuth, getNotifications);

router.get('/vapid-public-key', adminAuth, async (_req: AuthenticatedRequest, res: Response) => {
  try {
    const publicKey = await getVapidPublicKey();
    if (!publicKey) {
      res.status(503).json({ success: false, error: 'Web Push VAPID key unavailable' });
      return;
    }
    res.json({ success: true, publicKey });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err?.message || 'Failed to get VAPID public key' });
  }
});

router.post('/subscribe', adminAuth, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const { subscription } = req.body || {};
    const endpoint = subscription?.endpoint;
    const p256dh = subscription?.keys?.p256dh;
    const auth = subscription?.keys?.auth;

    if (!endpoint || !p256dh || !auth) {
      res.status(400).json({ success: false, error: 'Valid PushSubscription object is required' });
      return;
    }

    const tenantObjectId =
      req.tenantId && mongoose.Types.ObjectId.isValid(req.tenantId)
        ? new mongoose.Types.ObjectId(req.tenantId)
        : null;
    const adminObjectId =
      req.adminId && mongoose.Types.ObjectId.isValid(req.adminId)
        ? new mongoose.Types.ObjectId(req.adminId)
        : null;

    await PushSubscription.findOneAndUpdate(
      { endpoint },
      {
        $set: {
          tenantId: tenantObjectId,
          adminId: adminObjectId,
          keys: { p256dh, auth },
          userAgent: String(req.headers['user-agent'] || '').slice(0, 250),
          isActive: true,
          lastUsedAt: new Date(),
        },
      },
      { upsert: true, new: true }
    );

    res.status(201).json({ success: true, message: 'Device subscribed for real-time push alerts' });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err?.message || 'Failed to save push subscription' });
  }
});

router.delete('/unsubscribe', adminAuth, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const endpoint = req.body?.endpoint;
    if (!endpoint) {
      res.status(400).json({ success: false, error: 'endpoint is required' });
      return;
    }
    await PushSubscription.deleteOne({ endpoint });
    res.json({ success: true, message: 'Device unsubscribed from push alerts' });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err?.message || 'Failed to unsubscribe' });
  }
});

router.post('/test', adminAuth, async (req: AuthenticatedRequest, res: Response) => {
  try {
    await dispatchRealtimeAlert({
      tenantId: req.tenantId || null,
      title: '🔔 CRM Push Alerts Active',
      body: 'Real-time notifications (Browser Push + Socket.IO + Admin WhatsApp) are connected!',
      category: 'system_test',
      priority: 'high',
      url: '/dashboard',
      sendWhatsAppToAdmin: Boolean(req.body?.includeWhatsApp),
    });
    res.json({ success: true, message: 'Test notification dispatched' });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err?.message || 'Test dispatch failed' });
  }
});

router.post('/daily-summary/test', adminAuth, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const agencyName = req.tenant?.name || 'Lead CRM';
    const result = await dispatchDailySummaryForTenant(req.tenantId || null, agencyName);
    res.json({ success: true, ...result });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err?.message || 'Daily summary dispatch failed' });
  }
});

export default router;
