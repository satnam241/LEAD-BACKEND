"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.buildDailySummaryForTenant = buildDailySummaryForTenant;
exports.dispatchDailySummaryForTenant = dispatchDailySummaryForTenant;
exports.sendAllDailyOwnerSummaries = sendAllDailyOwnerSummaries;
const mongoose_1 = __importDefault(require("mongoose"));
const lead_model_1 = __importDefault(require("../models/lead.model"));
const tenant_model_1 = __importDefault(require("../models/tenant.model"));
const campaign_model_1 = __importDefault(require("../models/campaign.model"));
const baileysService_1 = require("./baileysService");
const whatsappService_1 = require("./whatsappService");
const notificationDispatcher_1 = require("./notificationDispatcher");
function getISTDayBounds(referenceDate = new Date()) {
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
async function buildDailySummaryForTenant(tenantId, agencyName) {
    const { dayStart, dayEnd, tomorrowStart, tomorrowEnd, dateLabel } = getISTDayBounds();
    const scope = {};
    if (tenantId && mongoose_1.default.Types.ObjectId.isValid(tenantId)) {
        scope.tenantId = new mongoose_1.default.Types.ObjectId(tenantId);
    }
    const [newLeadsToday, hotLeadsToday, siteVisitsBookedToday, tomorrowScheduled, overdueFollowUps, todayCampaigns,] = await Promise.all([
        lead_model_1.default.countDocuments({
            ...scope,
            isDeleted: { $ne: true },
            createdAt: { $gte: dayStart, $lte: dayEnd },
        }),
        lead_model_1.default.countDocuments({
            ...scope,
            isDeleted: { $ne: true },
            interestLevel: 'hot',
            updatedAt: { $gte: dayStart, $lte: dayEnd },
        }),
        lead_model_1.default.countDocuments({
            ...scope,
            isDeleted: { $ne: true },
            'followUp.active': true,
            'followUp.message': /site\s*visit/i,
            updatedAt: { $gte: dayStart, $lte: dayEnd },
        }),
        lead_model_1.default.countDocuments({
            ...scope,
            isDeleted: { $ne: true },
            'followUp.active': true,
            'followUp.overdueStatus': { $ne: 'resolved' },
            'followUp.date': { $gte: tomorrowStart, $lte: tomorrowEnd },
        }),
        lead_model_1.default.countDocuments({
            ...scope,
            isDeleted: { $ne: true },
            'followUp.active': true,
            'followUp.overdueStatus': { $ne: 'resolved' },
            'followUp.date': { $lt: dayStart },
        }),
        campaign_model_1.default.find({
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
function formatSummaryWhatsAppText(stats) {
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
async function dispatchDailySummaryForTenant(tenantId, agencyName) {
    const stats = await buildDailySummaryForTenant(tenantId, agencyName);
    const message = formatSummaryWhatsAppText(stats);
    const phones = await (0, notificationDispatcher_1.resolveAdminWhatsAppPhones)(tenantId);
    const sentTo = [];
    const tenantStr = tenantId || undefined;
    const { status } = (0, baileysService_1.getConnectionStatus)(tenantStr);
    for (const phone of phones) {
        try {
            if (status === 'open') {
                const res = await (0, baileysService_1.sendText)(phone, message, tenantStr);
                if (res.success)
                    sentTo.push(phone);
            }
            else {
                await (0, whatsappService_1.sendWhatsAppUnified)(phone, message);
                sentTo.push(phone);
            }
        }
        catch (err) {
            console.warn(`[DailySummary] Failed WhatsApp send to ${phone}:`, err?.message || err);
        }
    }
    // Also send browser Push + Socket.IO summary card (without duplicating WhatsApp)
    await (0, notificationDispatcher_1.dispatchRealtimeAlert)({
        tenantId,
        title: `📊 Daily Summary (${stats.dateLabel})`,
        body: `${stats.newLeadsToday} New • ${stats.hotLeadsToday} Hot • ${stats.siteVisitsBookedToday} Visits • ${stats.overdueFollowUps} Overdue`,
        category: 'followup_due',
        priority: stats.overdueFollowUps > 0 ? 'high' : 'medium',
        url: '/dashboard',
        sendWhatsAppToAdmin: false,
        metadata: stats,
    }).catch(() => { });
    console.log(`[DailySummary] ✅ Dispatched 8 PM summary for "${agencyName}" to [${sentTo.join(', ') || 'dashboard/push only'}]`);
    return { sentTo, stats };
}
/**
 * Runs at 8:00 PM IST daily across all active tenants (or master fallback).
 */
async function sendAllDailyOwnerSummaries() {
    try {
        const activeTenants = await tenant_model_1.default.find({ status: 'active' }).select('_id name isMaster').lean();
        if (!activeTenants.length) {
            await dispatchDailySummaryForTenant(null, 'Lead CRM');
            return;
        }
        for (const t of activeTenants) {
            await dispatchDailySummaryForTenant(String(t._id), t.name || 'Lead CRM').catch((err) => {
                console.error(`[DailySummary] Error for tenant ${t._id}:`, err?.message || err);
            });
        }
    }
    catch (err) {
        console.error('[DailySummary] Top-level error:', err?.message || err);
    }
}
//# sourceMappingURL=dailySummaryService.js.map