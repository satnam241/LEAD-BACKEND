import mongoose from 'mongoose';
import Lead from '../models/lead.model';
import Tenant from '../models/tenant.model';
import Campaign from '../models/campaign.model';
import { getConnectionStatus, sendText } from './baileysService';
import { sendWhatsAppUnified } from './whatsappService';
import { dispatchRealtimeAlert, resolveAdminWhatsAppPhones } from './notificationDispatcher';

function getISTDayBounds(referenceDate = new Date()): {
  dayStart: Date;
  dayEnd: Date;
  tomorrowStart: Date;
  tomorrowEnd: Date;
  dateLabel: string;
} {
  const istDateStr = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(referenceDate);

  const dayStart = new Date(`${istDateStr}T00:00:00+05:30`);
  const dayEnd = new Date(`${istDateStr}T23:59:59.999+05:30`);
  const tomorrowStart = new Date(dayStart.getTime() + 24 * 3600 * 1000);
  const tomorrowEnd = new Date(dayEnd.getTime() + 24 * 3600 * 1000);

  const dateLabel = referenceDate.toLocaleDateString('en-IN', {
    timeZone: 'Asia/Kolkata',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  });

  return { dayStart, dayEnd, tomorrowStart, tomorrowEnd, dateLabel };
}

export interface TenantDailySummaryStats {
  tenantId: string | null;
  agencyName: string;
  dateLabel: string;
  newLeadsToday: number;
  hotLeadsToday: number;
  siteVisitsBookedToday: number;
  tomorrowScheduled: number;
  overdueFollowUps: number;
  campaignSentToday: number;
}

export async function buildDailySummaryForTenant(
  tenantId: string | null,
  agencyName: string
): Promise<TenantDailySummaryStats> {
  const { dayStart, dayEnd, tomorrowStart, tomorrowEnd, dateLabel } = getISTDayBounds();
  const scope: Record<string, any> = {};
  if (tenantId && mongoose.Types.ObjectId.isValid(tenantId)) {
    scope.tenantId = new mongoose.Types.ObjectId(tenantId);
  }

  const [
    newLeadsToday,
    hotLeadsToday,
    siteVisitsBookedToday,
    tomorrowScheduled,
    overdueFollowUps,
    todayCampaigns,
  ] = await Promise.all([
    Lead.countDocuments({
      ...scope,
      isDeleted: { $ne: true },
      createdAt: { $gte: dayStart, $lte: dayEnd },
    }),
    Lead.countDocuments({
      ...scope,
      isDeleted: { $ne: true },
      interestLevel: 'hot',
      updatedAt: { $gte: dayStart, $lte: dayEnd },
    }),
    Lead.countDocuments({
      ...scope,
      isDeleted: { $ne: true },
      'followUp.active': true,
      'followUp.message': /site\s*visit/i,
      updatedAt: { $gte: dayStart, $lte: dayEnd },
    }),
    Lead.countDocuments({
      ...scope,
      isDeleted: { $ne: true },
      'followUp.active': true,
      'followUp.overdueStatus': { $ne: 'resolved' },
      'followUp.date': { $gte: tomorrowStart, $lte: tomorrowEnd },
    }),
    Lead.countDocuments({
      ...scope,
      isDeleted: { $ne: true },
      'followUp.active': true,
      'followUp.overdueStatus': { $ne: 'resolved' },
      'followUp.date': { $lt: dayStart },
    }),
    Campaign.find({
      ...scope,
      updatedAt: { $gte: dayStart, $lte: dayEnd },
    })
      .select('sent')
      .lean(),
  ]);

  const campaignSentToday = todayCampaigns.reduce((sum, c) => sum + (c.sent || 0), 0);

  return {
    tenantId,
    agencyName,
    dateLabel,
    newLeadsToday,
    hotLeadsToday,
    siteVisitsBookedToday,
    tomorrowScheduled,
    overdueFollowUps,
    campaignSentToday,
  };
}

function formatSummaryWhatsAppText(stats: TenantDailySummaryStats): string {
  return [
    `📊 *Daily Executive Summary* (${stats.dateLabel})`,
    `🏢 *${stats.agencyName}*`,
    '',
    `🆕 *New Leads Today:* ${stats.newLeadsToday}`,
    `🔥 *Hot Leads Active Today:* ${stats.hotLeadsToday}`,
    `🏠 *Site Visits Booked Today:* ${stats.siteVisitsBookedToday}`,
    `📅 *Tomorrow's Follow-ups/Visits:* ${stats.tomorrowScheduled}`,
    `🔴 *Overdue Follow-ups:* ${stats.overdueFollowUps}`,
    `📣 *Campaign Messages Sent:* ${stats.campaignSentToday}`,
    '',
    stats.overdueFollowUps > 0
      ? `⚠️ Please review ${stats.overdueFollowUps} overdue follow-up(s) in your CRM.`
      : `✅ All follow-ups are up to date. Great work today! 🚀`,
  ].join('\n');
}

export async function dispatchDailySummaryForTenant(
  tenantId: string | null,
  agencyName: string
): Promise<{ sentTo: string[]; stats: TenantDailySummaryStats }> {
  const stats = await buildDailySummaryForTenant(tenantId, agencyName);
  const message = formatSummaryWhatsAppText(stats);
  const phones = await resolveAdminWhatsAppPhones(tenantId);
  const sentTo: string[] = [];

  const tenantStr = tenantId || undefined;
  const { status } = getConnectionStatus(tenantStr);

  for (const phone of phones) {
    try {
      if (status === 'open') {
        const res = await sendText(phone, message, tenantStr);
        if (res.success) sentTo.push(phone);
      } else {
        await sendWhatsAppUnified(phone, message);
        sentTo.push(phone);
      }
    } catch (err: any) {
      console.warn(`[DailySummary] Failed WhatsApp send to ${phone}:`, err?.message || err);
    }
  }

  // Also send browser Push + Socket.IO summary card (without duplicating WhatsApp)
  await dispatchRealtimeAlert({
    tenantId,
    title: `📊 Daily Summary (${stats.dateLabel})`,
    body: `${stats.newLeadsToday} New • ${stats.hotLeadsToday} Hot • ${stats.siteVisitsBookedToday} Visits • ${stats.overdueFollowUps} Overdue`,
    category: 'followup_due',
    priority: stats.overdueFollowUps > 0 ? 'high' : 'medium',
    url: '/dashboard',
    sendWhatsAppToAdmin: false,
    metadata: stats as unknown as Record<string, unknown>,
  }).catch(() => {});

  console.log(`[DailySummary] ✅ Dispatched 8 PM summary for "${agencyName}" to [${sentTo.join(', ') || 'dashboard/push only'}]`);
  return { sentTo, stats };
}

/**
 * Runs at 8:00 PM IST daily across all active tenants (or master fallback).
 */
export async function sendAllDailyOwnerSummaries(): Promise<void> {
  try {
    const activeTenants = await Tenant.find({ status: 'active' }).select('_id name isMaster').lean();
    if (!activeTenants.length) {
      await dispatchDailySummaryForTenant(null, 'Lead CRM');
      return;
    }

    for (const t of activeTenants) {
      await dispatchDailySummaryForTenant(String(t._id), t.name || 'Lead CRM').catch((err) => {
        console.error(`[DailySummary] Error for tenant ${t._id}:`, err?.message || err);
      });
    }
  } catch (err: any) {
    console.error('[DailySummary] Top-level error:', err?.message || err);
  }
}
