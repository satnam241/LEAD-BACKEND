import mongoose, { Model, FilterQuery } from 'mongoose';
import Campaign from '../models/campaign.model';
import Template from '../models/template.model';
import LeadModel from '../models/lead.model';
import { audienceMap } from '../config/audienceMap';
import { sendText, sendMedia, getConnectionStatus } from './baileysService';
import { emitToTenant } from './realtimeService';
import { getPacingStatus, incrementDailySentCount } from './campaignPacingService';
import type { CampaignFilters, LeadLike } from '../types/whatsapp.types';

const Lead = LeadModel as unknown as Model<LeadLike>;

export async function resolveEligibleLeads(
  audience: string,
  filters: CampaignFilters,
  tenantFilter: any = {}
): Promise<LeadLike[]> {
  const query: FilterQuery<LeadLike> = { isDeleted: { $ne: true }, ...tenantFilter };
  const now = new Date();

  if (audience === 'Follow-up Leads') {
    (query as Record<string, unknown>)['followUp.active'] = true;
  } else if (audience === 'Due Follow-up Leads') {
    (query as Record<string, unknown>)['followUp.active'] = true;
    (query as Record<string, unknown>)['followUp.date'] = { $lte: now };
  } else if (audience === 'Hot Leads') {
    (query as Record<string, unknown>).interestLevel = 'hot';
  } else if (audience === 'Warm Leads') {
    (query as Record<string, unknown>).interestLevel = 'warm';
  } else if (audience === 'Cold Leads') {
    (query as Record<string, unknown>).interestLevel = 'cold';
  } else {
    const statusValue = audienceMap[audience];
    if (statusValue !== null && statusValue !== undefined) query.status = statusValue;
  }

  if (filters.source && filters.source !== 'All sources') query.source = filters.source;
  if (filters.assignedTo && filters.assignedTo !== 'All assignees') query.assignedTo = filters.assignedTo;
  if (filters.dateFrom || filters.dateTo) {
    const createdAt: Record<string, Date> = {};
    if (filters.dateFrom) createdAt.$gte = new Date(filters.dateFrom);
    if (filters.dateTo) createdAt.$lte = new Date(filters.dateTo);
    (query as Record<string, unknown>).createdAt = createdAt;
  }

  return Lead.find(query).lean();
}

export function fillTemplate(bodyText: string, variables: string[], lead: LeadLike): string {
  const source: Record<string, string> = {
    name: lead.fullName || lead.name || '',
    property: lead.property || lead.propertyInterest || (lead.extraFields?.property as string) || '',
  };
  let result = bodyText;
  variables.forEach((v, i) => {
    result = result.split(`{{${i + 1}}}`).join(source[v] ?? '');
  });
  return result;
}

export function buildFullMessage(
  template: {
    header?: string | null;
    bodyText: string;
    footer?: string | null;
    variables: string[];
    options?: string[];
  },
  lead: LeadLike
): string {
  const body = fillTemplate(template.bodyText, template.variables || [], lead);
  const parts: string[] = [];
  if (template.header?.trim()) {
    parts.push(`*${template.header.trim()}*`);
  }
  parts.push(body);

  if (template.options && template.options.length > 0) {
    const validOpts = template.options.filter(Boolean);
    if (validOpts.length > 0) {
      const optLines = validOpts.map((opt, i) => `${i + 1}️⃣  ${opt}`).join('\n');
      parts.push(`*Choose an option:*\n${optLines}\n\n_Reply with the number (e.g. 1, 2) or option text_`);
    }
  }

  if (template.footer?.trim()) {
    parts.push(`_${template.footer.trim()}_`);
  }
  return parts.join('\n\n');
}

export interface CampaignBroadcastPayload {
  campaignId: string;
  tenantId?: string | null;
  templateName: string;
  leadIds: string[];
}

export async function processCampaignBroadcast(payload: CampaignBroadcastPayload): Promise<{
  sentCount: number;
  failedCount: number;
  status: string;
}> {
  const { campaignId, tenantId, templateName, leadIds } = payload;

  const campaign = await Campaign.findById(campaignId);
  if (!campaign) {
    console.warn(`[CampaignRunner] Campaign ${campaignId} not found, skipping.`);
    return { sentCount: 0, failedCount: 0, status: 'Missing' };
  }

  const tenantFilter = tenantId
    ? { tenantId: mongoose.Types.ObjectId.isValid(tenantId) ? new mongoose.Types.ObjectId(tenantId) : tenantId }
    : {};

  const templateData = await Template.findOne({ name: templateName, ...tenantFilter }).lean();
  if (!templateData) {
    campaign.status = 'Failed';
    await campaign.save();
    throw new Error(`Template "${templateName}" not found for campaign ${campaignId}`);
  }

  const { status: waStatus } = getConnectionStatus(tenantId || undefined);
  if (waStatus !== 'open') {
    campaign.status = 'Failed';
    await campaign.save();
    console.warn(`[CampaignRunner] WhatsApp not connected for tenant ${tenantId || 'master'} — campaign ${campaignId} marked Failed.`);
    return { sentCount: 0, failedCount: leadIds.length, status: 'Failed' };
  }

  const objectIds = leadIds
    .filter((id) => mongoose.Types.ObjectId.isValid(id))
    .map((id) => new mongoose.Types.ObjectId(id));

  const leads = await Lead.find({ _id: { $in: objectIds }, isDeleted: { $ne: true } }).lean();
  const alreadyProcessedIds = new Set(
    (campaign.recipientStatuses || []).map((r) => String(r.leadId || ''))
  );

  let sentCount = campaign.sent || 0;
  let failedCount = campaign.failed || 0;
  let pausedForCap = false;
  let pausedReasonText: string | null = null;

  for (const lead of leads) {
    if (alreadyProcessedIds.has(String(lead._id))) {
      continue; // Idempotent retry safety: skip leads already processed in an interrupted attempt
    }

    const pacing = await getPacingStatus(tenantId || null);
    if (pacing.remainingToday <= 0) {
      pausedForCap = true;
      pausedReasonText = `Daily anti-ban cap reached (${pacing.sentToday}/${pacing.effectiveDailyCap}). Resume tomorrow or adjust pacing.`;
      console.warn(`[CampaignRunner] ⏸️ Campaign ${campaignId} paused: ${pausedReasonText}`);
      break;
    }

    const message = buildFullMessage(templateData as any, lead);
    let outcome;
    if (templateData.imageUrl?.trim()) {
      outcome = await sendMedia(lead.phone, templateData.imageUrl.trim(), message, tenantId || undefined);
    } else {
      outcome = await sendText(lead.phone, message, tenantId || undefined);
    }

    const recipientRecord = {
      leadId: lead._id,
      name: lead.fullName || lead.name || '',
      phone: lead.phone,
      status: (outcome.success ? 'sent' : 'failed') as any,
      waMessageId: outcome.waMessageId,
      error: outcome.error,
    };

    if (outcome.success) {
      sentCount++;
      await incrementDailySentCount(tenantId || null);
    } else {
      failedCount++;
    }

    await Campaign.findByIdAndUpdate(campaign._id, {
      $push: { recipientStatuses: recipientRecord },
      $inc: { sent: outcome.success ? 1 : 0, failed: outcome.success ? 0 : 1 },
    });

    emitToTenant(tenantId || null, 'campaign:progress', {
      campaignId: String(campaign._id),
      sent: sentCount,
      failed: failedCount,
      total: leads.length,
      status: 'Running',
    });

    if (outcome.success && lead._id) {
      const existing = await LeadModel.findById(lead._id).select('interestLevel').lean();
      if (!existing?.interestLevel) {
        await LeadModel.findByIdAndUpdate(lead._id, { interestLevel: 'cold' }).catch(() => {});
      }
    }

    // Anti-Ban Shield: Dynamic configurable randomized delay (widened automatically in Warm-up Mode)
    const minMs = pacing.effectiveMinDelayMs;
    const maxMs = Math.max(minMs, pacing.effectiveMaxDelayMs);
    const jitterDelay = minMs + Math.floor(Math.random() * (maxMs - minMs + 1));
    await new Promise((r) => setTimeout(r, jitterDelay));
  }

  const finalStatus = pausedForCap
    ? 'Paused'
    : leads.length > 0 && failedCount >= leads.length
    ? 'Failed'
    : 'Completed';

  await Campaign.findByIdAndUpdate(campaign._id, {
    $set: {
      status: finalStatus,
      pausedReason: pausedReasonText,
      sent: sentCount,
      failed: failedCount,
    },
  });

  emitToTenant(tenantId || null, 'campaign:progress', {
    campaignId: String(campaign._id),
    sent: sentCount,
    failed: failedCount,
    total: leads.length,
    status: finalStatus,
    pausedReason: pausedReasonText,
  });

  return { sentCount, failedCount, status: finalStatus };
}
