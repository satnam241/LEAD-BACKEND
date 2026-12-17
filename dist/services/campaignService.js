"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.resolveEligibleLeads = resolveEligibleLeads;
exports.fillTemplate = fillTemplate;
exports.buildFullMessage = buildFullMessage;
exports.processCampaignBroadcast = processCampaignBroadcast;
const mongoose_1 = __importDefault(require("mongoose"));
const campaign_model_1 = __importDefault(require("../models/campaign.model"));
const template_model_1 = __importDefault(require("../models/template.model"));
const lead_model_1 = __importDefault(require("../models/lead.model"));
const audienceMap_1 = require("../config/audienceMap");
const baileysService_1 = require("./baileysService");
const realtimeService_1 = require("./realtimeService");
const campaignPacingService_1 = require("./campaignPacingService");
const Lead = lead_model_1.default;
async function resolveEligibleLeads(audience, filters, tenantFilter = {}) {
    const query = { isDeleted: { $ne: true }, ...tenantFilter };
    const now = new Date();
    if (audience === 'Follow-up Leads') {
        query['followUp.active'] = true;
    }
    else if (audience === 'Due Follow-up Leads') {
        query['followUp.active'] = true;
        query['followUp.date'] = { $lte: now };
    }
    else if (audience === 'Hot Leads') {
        query.interestLevel = 'hot';
    }
    else if (audience === 'Warm Leads') {
        query.interestLevel = 'warm';
    }
    else if (audience === 'Cold Leads') {
        query.interestLevel = 'cold';
    }
    else {
        const statusValue = audienceMap_1.audienceMap[audience];
        if (statusValue !== null && statusValue !== undefined)
            query.status = statusValue;
    }
    if (filters.source && filters.source !== 'All sources')
        query.source = filters.source;
    if (filters.assignedTo && filters.assignedTo !== 'All assignees')
        query.assignedTo = filters.assignedTo;
    if (filters.dateFrom || filters.dateTo) {
        const createdAt = {};
        if (filters.dateFrom)
            createdAt.$gte = new Date(filters.dateFrom);
        if (filters.dateTo)
            createdAt.$lte = new Date(filters.dateTo);
        query.createdAt = createdAt;
    }
    return Lead.find(query).lean();
}
function fillTemplate(bodyText, variables, lead) {
    const source = {
        name: lead.fullName || lead.name || '',
        property: lead.property || lead.propertyInterest || lead.extraFields?.property || '',
    };
    let result = bodyText;
    variables.forEach((v, i) => {
        result = result.split(`{{${i + 1}}}`).join(source[v] ?? '');
    });
    return result;
}
function buildFullMessage(template, lead) {
    const body = fillTemplate(template.bodyText, template.variables || [], lead);
    const parts = [];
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
async function processCampaignBroadcast(payload) {
    const { campaignId, tenantId, templateName, leadIds } = payload;
    const campaign = await campaign_model_1.default.findById(campaignId);
    if (!campaign) {
        console.warn(`[CampaignRunner] Campaign ${campaignId} not found, skipping.`);
        return { sentCount: 0, failedCount: 0, status: 'Missing' };
    }
    const tenantFilter = tenantId
        ? { tenantId: mongoose_1.default.Types.ObjectId.isValid(tenantId) ? new mongoose_1.default.Types.ObjectId(tenantId) : tenantId }
        : {};
    const templateData = await template_model_1.default.findOne({ name: templateName, ...tenantFilter }).lean();
    if (!templateData) {
        campaign.status = 'Failed';
        await campaign.save();
        throw new Error(`Template "${templateName}" not found for campaign ${campaignId}`);
    }
    const { status: waStatus } = (0, baileysService_1.getConnectionStatus)(tenantId || undefined);
    if (waStatus !== 'open') {
        campaign.status = 'Failed';
        await campaign.save();
        console.warn(`[CampaignRunner] WhatsApp not connected for tenant ${tenantId || 'master'} — campaign ${campaignId} marked Failed.`);
        return { sentCount: 0, failedCount: leadIds.length, status: 'Failed' };
    }
    const objectIds = leadIds
        .filter((id) => mongoose_1.default.Types.ObjectId.isValid(id))
        .map((id) => new mongoose_1.default.Types.ObjectId(id));
    const leads = await Lead.find({ _id: { $in: objectIds }, isDeleted: { $ne: true } }).lean();
    const alreadyProcessedIds = new Set((campaign.recipientStatuses || []).map((r) => String(r.leadId || '')));
    let sentCount = campaign.sent || 0;
    let failedCount = campaign.failed || 0;
    let pausedForCap = false;
    let pausedReasonText = null;
    for (const lead of leads) {
        if (alreadyProcessedIds.has(String(lead._id))) {
            continue; // Idempotent retry safety: skip leads already processed in an interrupted attempt
        }
        const pacing = await (0, campaignPacingService_1.getPacingStatus)(tenantId || null);
        if (pacing.remainingToday <= 0) {
            pausedForCap = true;
            pausedReasonText = `Daily anti-ban cap reached (${pacing.sentToday}/${pacing.effectiveDailyCap}). Resume tomorrow or adjust pacing.`;
            console.warn(`[CampaignRunner] ⏸️ Campaign ${campaignId} paused: ${pausedReasonText}`);
            break;
        }
        const message = buildFullMessage(templateData, lead);
        let outcome;
        if (templateData.imageUrl?.trim()) {
            outcome = await (0, baileysService_1.sendMedia)(lead.phone, templateData.imageUrl.trim(), message, tenantId || undefined);
        }
        else {
            outcome = await (0, baileysService_1.sendText)(lead.phone, message, tenantId || undefined);
        }
        const recipientRecord = {
            leadId: lead._id,
            name: lead.fullName || lead.name || '',
            phone: lead.phone,
            status: (outcome.success ? 'sent' : 'failed'),
            waMessageId: outcome.waMessageId,
            error: outcome.error,
        };
        if (outcome.success) {
            sentCount++;
            await (0, campaignPacingService_1.incrementDailySentCount)(tenantId || null);
        }
        else {
            failedCount++;
        }
        await campaign_model_1.default.findByIdAndUpdate(campaign._id, {
            $push: { recipientStatuses: recipientRecord },
            $inc: { sent: outcome.success ? 1 : 0, failed: outcome.success ? 0 : 1 },
        });
        (0, realtimeService_1.emitToTenant)(tenantId || null, 'campaign:progress', {
            campaignId: String(campaign._id),
            sent: sentCount,
            failed: failedCount,
            total: leads.length,
            status: 'Running',
        });
        if (outcome.success && lead._id) {
            const existing = await lead_model_1.default.findById(lead._id).select('interestLevel').lean();
            if (!existing?.interestLevel) {
                await lead_model_1.default.findByIdAndUpdate(lead._id, { interestLevel: 'cold' }).catch(() => { });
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
    await campaign_model_1.default.findByIdAndUpdate(campaign._id, {
        $set: {
            status: finalStatus,
            pausedReason: pausedReasonText,
            sent: sentCount,
            failed: failedCount,
        },
    });
    (0, realtimeService_1.emitToTenant)(tenantId || null, 'campaign:progress', {
        campaignId: String(campaign._id),
        sent: sentCount,
        failed: failedCount,
        total: leads.length,
        status: finalStatus,
        pausedReason: pausedReasonText,
    });
    return { sentCount, failedCount, status: finalStatus };
}
//# sourceMappingURL=campaignService.js.map