import { Request, Response } from 'express';
import mongoose, { Model, FilterQuery } from 'mongoose';
import Campaign from '../models/campaign.model';
import Template from '../models/template.model';
import ConversationState from '../models/conversationState.model';
// ⚠️ Adjust this import to match your actual Lead model file/export.
import LeadModel from '../models/lead.model';
import { audienceMap } from '../config/audienceMap';
import { getConnectionStatus } from '../services/baileysService';
import { resolveEligibleLeads } from '../services/campaignService';
import { enqueueCampaignBroadcast } from '../queues/campaign.queue';
import { getPacingStatus, updateCampaignPacingConfig } from '../services/campaignPacingService';
import { cacheGetJson, cacheSetJson, cacheDel } from '../config/redis';
import type { CampaignFilters, LeadLike } from '../types/whatsapp.types';
import { getTenantFilter } from '../middleware/adminAuth';

const Lead = LeadModel as unknown as Model<LeadLike>;
const AUDIENCE_CACHE_TTL_SEC = 45;

export async function invalidateAudienceCache(tenantId?: string): Promise<void> {
  const key = `cache:campaign:audiences:${tenantId || 'master'}`;
  await cacheDel(key);
}

export async function listCampaigns(req: Request, res: Response): Promise<void> {
  try {
    const search = (req.query.search as string) || '';
    const status = (req.query.status as string) || 'All';
    const audience = (req.query.audience as string) || 'All';

    const query: Record<string, unknown> = {};
    if (status !== 'All') query.status = status;
    if (audience !== 'All') query.audience = audience;
    if (search.trim()) {
      const rx = new RegExp(search.trim(), 'i');
      query.$or = [{ name: rx }, { audience: rx }, { template: rx }];
    }

    const tenantFilter = getTenantFilter(req as any);
    const campaigns = await Campaign.find({ ...query, ...tenantFilter }).sort({ createdAt: -1 }).lean();
    res.json(campaigns);
  } catch (err) {
    res.status(500).json({ message: 'Failed to fetch campaigns', error: (err as Error).message });
  }
}

export async function getStats(req: Request, res: Response): Promise<void> {
  try {
    const tenantFilter = getTenantFilter(req as any);
    const campaigns = await Campaign.find(tenantFilter).lean();
    res.json({
      total: campaigns.length,
      active: campaigns.filter(c => c.status === 'Running').length,
      sent: campaigns.reduce((n, c) => n + c.sent, 0),
      failed: campaigns.reduce((n, c) => n + c.failed, 0),
    });
  } catch (err) {
    res.status(500).json({ message: 'Failed to compute stats', error: (err as Error).message });
  }
}

export async function getAudienceCounts(_req: Request, res: Response): Promise<void> {
  try {
    const tenantId = (_req as any).tenantId as string | undefined;
    const cacheKey = `cache:campaign:audiences:${tenantId || 'master'}`;
    const cached = await cacheGetJson<Record<string, number>>(cacheKey);
    if (cached) {
      res.json(cached);
      return;
    }

    const now = new Date();
    const tenantFilter = getTenantFilter(_req as any);
    const entries = await Promise.all(
      Object.entries(audienceMap).map(async ([label, statusValue]) => {
        let count: number;
        if (label === 'Follow-up Leads') {
          count = await Lead.countDocuments({ ...tenantFilter, 'followUp.active': true, isDeleted: { $ne: true } } as FilterQuery<LeadLike>);
        } else if (label === 'Due Follow-up Leads') {
          count = await Lead.countDocuments({ ...tenantFilter, 'followUp.active': true, 'followUp.date': { $lte: now }, isDeleted: { $ne: true } } as FilterQuery<LeadLike>);
        } else if (label === 'Hot Leads') {
          count = await Lead.countDocuments({ ...tenantFilter, interestLevel: 'hot', isDeleted: { $ne: true } } as FilterQuery<LeadLike>);
        } else if (label === 'Warm Leads') {
          count = await Lead.countDocuments({ ...tenantFilter, interestLevel: 'warm', isDeleted: { $ne: true } } as FilterQuery<LeadLike>);
        } else if (label === 'Cold Leads') {
          count = await Lead.countDocuments({ ...tenantFilter, interestLevel: 'cold', isDeleted: { $ne: true } } as FilterQuery<LeadLike>);
        } else if (statusValue === null) {
          count = await Lead.countDocuments({ ...tenantFilter, isDeleted: { $ne: true } });
        } else {
          count = await Lead.countDocuments({ ...tenantFilter, status: statusValue, isDeleted: { $ne: true } } as FilterQuery<LeadLike>);
        }
        return [label, count] as const;
      })
    );
    const result = Object.fromEntries(entries);
    await cacheSetJson(cacheKey, result, AUDIENCE_CACHE_TTL_SEC);
    res.json(result);
  } catch (err) {
    res.status(500).json({ message: 'Failed to compute audience counts', error: (err as Error).message });
  }
}

export async function getTemplates(req: Request, res: Response): Promise<void> {
  try {
    const tenantFilter = getTenantFilter(req as any);
    const templates = await Template.find(tenantFilter).sort({ createdAt: -1 }).lean();
    res.json(templates);
  } catch (err) {
    res.status(500).json({ message: 'Failed to fetch templates', error: (err as Error).message });
  }
}

export async function getCampaignById(req: Request, res: Response): Promise<void> {
  try {
    const tenantFilter = getTenantFilter(req as any);
    const campaign = await Campaign.findOne({ _id: req.params.id, ...tenantFilter }).lean();
    if (!campaign) {
      res.status(404).json({ message: 'Campaign not found' });
      return;
    }
    res.json(campaign);
  } catch (err) {
    res.status(500).json({ message: 'Failed to fetch campaign', error: (err as Error).message });
  }
}

interface CreateCampaignBody {
  name: string;
  audience: string;
  template: string;
  filters?: CampaignFilters;
  action?: 'draft' | 'send';
}

export async function createCampaign(
  req: Request<unknown, unknown, CreateCampaignBody>,
  res: Response
): Promise<void> {
  try {
    const { name, audience, template, filters = {}, action = 'draft' } = req.body;

    if (!name?.trim() || !audience || !template) {
      res.status(400).json({ message: 'name, audience and template are required' });
      return;
    }

    const tenantFilter = getTenantFilter(req as any);
    const tenantId = (req as any).tenantId;

    const templateData = await Template.findOne({ name: template, ...tenantFilter });
    if (!templateData) {
      res.status(400).json({ message: `Template "${template}" not found` });
      return;
    }

    const eligibleLeads = await resolveEligibleLeads(audience, filters, tenantFilter);

    const campaign = await Campaign.create({
      tenantId: tenantId ? (mongoose.Types.ObjectId.isValid(tenantId) ? new mongoose.Types.ObjectId(tenantId) : tenantId) : null,
      name: name.trim(),
      audience,
      template,
      recipients: eligibleLeads.length,
      status: action === 'send' ? (eligibleLeads.length === 0 ? 'Completed' : 'Running') : 'Draft',
    });

    if (action === 'draft' || eligibleLeads.length === 0) {
      res.status(201).json(campaign);
      return;
    }

    const { status } = getConnectionStatus(tenantId);
    if (status !== 'open') {
      campaign.status = 'Failed';
      await campaign.save();
      res.status(503).json({ message: 'WhatsApp is not connected — scan the QR code first, then retry.' });
      return;
    }

    const dispatchMode = await enqueueCampaignBroadcast({
      campaignId: String(campaign._id),
      tenantId: tenantId || null,
      templateName: template,
      leadIds: eligibleLeads.map((l) => String(l._id)),
    });

    res.status(201).json({
      ...campaign.toObject(),
      queued: dispatchMode === 'queued',
    });
  } catch (err) {
    res.status(500).json({ message: 'Failed to create campaign', error: (err as Error).message });
  }
}

export async function getPacingSettings(req: Request, res: Response): Promise<void> {
  try {
    const tenantId = (req as any).tenantId as string | undefined;
    const pacing = await getPacingStatus(tenantId || null);
    res.json({ success: true, ...pacing });
  } catch (err) {
    res.status(500).json({ message: 'Failed to load pacing settings', error: (err as Error).message });
  }
}

export async function updatePacingSettings(req: Request, res: Response): Promise<void> {
  try {
    const tenantId = (req as any).tenantId as string | undefined;
    await updateCampaignPacingConfig(tenantId || null, req.body || {});
    const pacing = await getPacingStatus(tenantId || null);
    res.json({ success: true, ...pacing });
  } catch (err) {
    res.status(500).json({ message: 'Failed to update pacing settings', error: (err as Error).message });
  }
}

export async function getCampaignAnalytics(req: Request, res: Response): Promise<void> {
  try {
    const tenantFilter = getTenantFilter(req as any);
    const campaign = await Campaign.findOne({ _id: req.params.id, ...tenantFilter }).lean();
    if (!campaign) {
      res.status(404).json({ message: 'Campaign not found' });
      return;
    }

    const recipients = campaign.recipientStatuses || [];
    const leadIds = recipients.map((r) => r.leadId).filter(Boolean);

    const sent = recipients.filter((r) => r.status === 'sent' || r.status === 'delivered' || r.status === 'read').length;
    const delivered = recipients.filter((r) => r.status === 'delivered' || r.status === 'read').length;
    const read = recipients.filter((r) => r.status === 'read').length;
    const failed = recipients.filter((r) => r.status === 'failed').length;

    let replied = 0;
    let visitBooked = 0;

    if (leadIds.length > 0) {
      const [convStates, leads] = await Promise.all([
        ConversationState.find({
          leadId: { $in: leadIds },
          lastMessageAt: { $gte: campaign.createdAt },
          attemptCount: { $gt: 0 },
        })
          .select('leadId')
          .lean(),
        LeadModel.find({
          _id: { $in: leadIds },
          isDeleted: { $ne: true },
        })
          .select('status followUp')
          .lean(),
      ]);

      replied = new Set(convStates.map((c) => String(c.leadId))).size;
      visitBooked = leads.filter(
        (l: any) =>
          String(l.status || '').toLowerCase() === 'visitor' ||
          (l.followUp?.active && /site\s*visit/i.test(String(l.followUp?.message || '')))
      ).length;
    }

    res.json({
      success: true,
      campaignId: String(campaign._id),
      name: campaign.name,
      status: campaign.status,
      pausedReason: campaign.pausedReason || null,
      funnel: {
        totalRecipients: campaign.recipients || recipients.length,
        sent,
        delivered,
        read,
        replied,
        visitBooked,
        failed,
      },
    });
  } catch (err) {
    res.status(500).json({ message: 'Failed to compute campaign analytics', error: (err as Error).message });
  }
}

export async function resumeCampaign(req: Request, res: Response): Promise<void> {
  try {
    const tenantFilter = getTenantFilter(req as any);
    const tenantId = (req as any).tenantId as string | undefined;
    const campaign = await Campaign.findOne({ _id: req.params.id, ...tenantFilter });
    if (!campaign) {
      res.status(404).json({ message: 'Campaign not found' });
      return;
    }
    if (campaign.status !== 'Paused' && campaign.status !== 'Failed') {
      res.status(400).json({ message: `Campaign is currently "${campaign.status}" and cannot be resumed` });
      return;
    }

    const pacing = await getPacingStatus(tenantId || null);
    if (pacing.remainingToday <= 0) {
      res.status(429).json({
        message: `Daily anti-ban cap (${pacing.sentToday}/${pacing.effectiveDailyCap}) already reached today. Increase cap or resume tomorrow.`,
      });
      return;
    }

    const { status } = getConnectionStatus(tenantId);
    if (status !== 'open') {
      res.status(503).json({ message: 'WhatsApp is not connected — scan QR first.' });
      return;
    }

    const eligibleLeads = await resolveEligibleLeads(campaign.audience, {}, tenantFilter);
    campaign.status = 'Running';
    campaign.pausedReason = null;
    await campaign.save();

    await enqueueCampaignBroadcast({
      campaignId: String(campaign._id),
      tenantId: tenantId || null,
      templateName: campaign.template,
      leadIds: eligibleLeads.map((l) => String(l._id)),
    });

    res.json({ success: true, campaign });
  } catch (err) {
    res.status(500).json({ message: 'Failed to resume campaign', error: (err as Error).message });
  }
}