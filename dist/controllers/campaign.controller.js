"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.invalidateAudienceCache = invalidateAudienceCache;
exports.listCampaigns = listCampaigns;
exports.getStats = getStats;
exports.getAudienceCounts = getAudienceCounts;
exports.getTemplates = getTemplates;
exports.getCampaignById = getCampaignById;
exports.createCampaign = createCampaign;
exports.getPacingSettings = getPacingSettings;
exports.updatePacingSettings = updatePacingSettings;
exports.getCampaignAnalytics = getCampaignAnalytics;
exports.resumeCampaign = resumeCampaign;
const mongoose_1 = __importDefault(require("mongoose"));
const campaign_model_1 = __importDefault(require("../models/campaign.model"));
const template_model_1 = __importDefault(require("../models/template.model"));
const conversationState_model_1 = __importDefault(require("../models/conversationState.model"));
// ⚠️ Adjust this import to match your actual Lead model file/export.
const lead_model_1 = __importDefault(require("../models/lead.model"));
const audienceMap_1 = require("../config/audienceMap");
const baileysService_1 = require("../services/baileysService");
const campaignService_1 = require("../services/campaignService");
const campaign_queue_1 = require("../queues/campaign.queue");
const campaignPacingService_1 = require("../services/campaignPacingService");
const redis_1 = require("../config/redis");
const adminAuth_1 = require("../middleware/adminAuth");
const Lead = lead_model_1.default;
const AUDIENCE_CACHE_TTL_SEC = 45;
async function invalidateAudienceCache(tenantId) {
    const key = `cache:campaign:audiences:${tenantId || 'master'}`;
    await (0, redis_1.cacheDel)(key);
}
async function listCampaigns(req, res) {
    try {
        const search = req.query.search || '';
        const status = req.query.status || 'All';
        const audience = req.query.audience || 'All';
        const query = {};
        if (status !== 'All')
            query.status = status;
        if (audience !== 'All')
            query.audience = audience;
        if (search.trim()) {
            const rx = new RegExp(search.trim(), 'i');
            query.$or = [{ name: rx }, { audience: rx }, { template: rx }];
        }
        const tenantFilter = (0, adminAuth_1.getTenantFilter)(req);
        const campaigns = await campaign_model_1.default.find({ ...query, ...tenantFilter }).sort({ createdAt: -1 }).lean();
        res.json(campaigns);
    }
    catch (err) {
        res.status(500).json({ message: 'Failed to fetch campaigns', error: err.message });
    }
}
async function getStats(req, res) {
    try {
        const tenantFilter = (0, adminAuth_1.getTenantFilter)(req);
        const campaigns = await campaign_model_1.default.find(tenantFilter).lean();
        res.json({
            total: campaigns.length,
            active: campaigns.filter(c => c.status === 'Running').length,
            sent: campaigns.reduce((n, c) => n + c.sent, 0),
            failed: campaigns.reduce((n, c) => n + c.failed, 0),
        });
    }
    catch (err) {
        res.status(500).json({ message: 'Failed to compute stats', error: err.message });
    }
}
async function getAudienceCounts(_req, res) {
    try {
        const tenantId = _req.tenantId;
        const cacheKey = `cache:campaign:audiences:${tenantId || 'master'}`;
        const cached = await (0, redis_1.cacheGetJson)(cacheKey);
        if (cached) {
            res.json(cached);
            return;
        }
        const now = new Date();
        const tenantFilter = (0, adminAuth_1.getTenantFilter)(_req);
        const entries = await Promise.all(Object.entries(audienceMap_1.audienceMap).map(async ([label, statusValue]) => {
            let count;
            if (label === 'Follow-up Leads') {
                count = await Lead.countDocuments({ ...tenantFilter, 'followUp.active': true, isDeleted: { $ne: true } });
            }
            else if (label === 'Due Follow-up Leads') {
                count = await Lead.countDocuments({ ...tenantFilter, 'followUp.active': true, 'followUp.date': { $lte: now }, isDeleted: { $ne: true } });
            }
            else if (label === 'Hot Leads') {
                count = await Lead.countDocuments({ ...tenantFilter, interestLevel: 'hot', isDeleted: { $ne: true } });
            }
            else if (label === 'Warm Leads') {
                count = await Lead.countDocuments({ ...tenantFilter, interestLevel: 'warm', isDeleted: { $ne: true } });
            }
            else if (label === 'Cold Leads') {
                count = await Lead.countDocuments({ ...tenantFilter, interestLevel: 'cold', isDeleted: { $ne: true } });
            }
            else if (statusValue === null) {
                count = await Lead.countDocuments({ ...tenantFilter, isDeleted: { $ne: true } });
            }
            else {
                count = await Lead.countDocuments({ ...tenantFilter, status: statusValue, isDeleted: { $ne: true } });
            }
            return [label, count];
        }));
        const result = Object.fromEntries(entries);
        await (0, redis_1.cacheSetJson)(cacheKey, result, AUDIENCE_CACHE_TTL_SEC);
        res.json(result);
    }
    catch (err) {
        res.status(500).json({ message: 'Failed to compute audience counts', error: err.message });
    }
}
async function getTemplates(req, res) {
    try {
        const tenantFilter = (0, adminAuth_1.getTenantFilter)(req);
        const templates = await template_model_1.default.find(tenantFilter).sort({ createdAt: -1 }).lean();
        res.json(templates);
    }
    catch (err) {
        res.status(500).json({ message: 'Failed to fetch templates', error: err.message });
    }
}
async function getCampaignById(req, res) {
    try {
        const tenantFilter = (0, adminAuth_1.getTenantFilter)(req);
        const campaign = await campaign_model_1.default.findOne({ _id: req.params.id, ...tenantFilter }).lean();
        if (!campaign) {
            res.status(404).json({ message: 'Campaign not found' });
            return;
        }
        res.json(campaign);
    }
    catch (err) {
        res.status(500).json({ message: 'Failed to fetch campaign', error: err.message });
    }
}
async function createCampaign(req, res) {
    try {
        const { name, audience, template, filters = {}, action = 'draft' } = req.body;
        if (!name?.trim() || !audience || !template) {
            res.status(400).json({ message: 'name, audience and template are required' });
            return;
        }
        const tenantFilter = (0, adminAuth_1.getTenantFilter)(req);
        const tenantId = req.tenantId;
        const templateData = await template_model_1.default.findOne({ name: template, ...tenantFilter });
        if (!templateData) {
            res.status(400).json({ message: `Template "${template}" not found` });
            return;
        }
        const eligibleLeads = await (0, campaignService_1.resolveEligibleLeads)(audience, filters, tenantFilter);
        const campaign = await campaign_model_1.default.create({
            tenantId: tenantId ? (mongoose_1.default.Types.ObjectId.isValid(tenantId) ? new mongoose_1.default.Types.ObjectId(tenantId) : tenantId) : null,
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
        const { status } = (0, baileysService_1.getConnectionStatus)(tenantId);
        if (status !== 'open') {
            campaign.status = 'Failed';
            await campaign.save();
            res.status(503).json({ message: 'WhatsApp is not connected — scan the QR code first, then retry.' });
            return;
        }
        const dispatchMode = await (0, campaign_queue_1.enqueueCampaignBroadcast)({
            campaignId: String(campaign._id),
            tenantId: tenantId || null,
            templateName: template,
            leadIds: eligibleLeads.map((l) => String(l._id)),
        });
        res.status(201).json({
            ...campaign.toObject(),
            queued: dispatchMode === 'queued',
        });
    }
    catch (err) {
        res.status(500).json({ message: 'Failed to create campaign', error: err.message });
    }
}
async function getPacingSettings(req, res) {
    try {
        const tenantId = req.tenantId;
        const pacing = await (0, campaignPacingService_1.getPacingStatus)(tenantId || null);
        res.json({ success: true, ...pacing });
    }
    catch (err) {
        res.status(500).json({ message: 'Failed to load pacing settings', error: err.message });
    }
}
async function updatePacingSettings(req, res) {
    try {
        const tenantId = req.tenantId;
        await (0, campaignPacingService_1.updateCampaignPacingConfig)(tenantId || null, req.body || {});
        const pacing = await (0, campaignPacingService_1.getPacingStatus)(tenantId || null);
        res.json({ success: true, ...pacing });
    }
    catch (err) {
        res.status(500).json({ message: 'Failed to update pacing settings', error: err.message });
    }
}
async function getCampaignAnalytics(req, res) {
    try {
        const tenantFilter = (0, adminAuth_1.getTenantFilter)(req);
        const campaign = await campaign_model_1.default.findOne({ _id: req.params.id, ...tenantFilter }).lean();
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
                conversationState_model_1.default.find({
                    leadId: { $in: leadIds },
                    lastMessageAt: { $gte: campaign.createdAt },
                    attemptCount: { $gt: 0 },
                })
                    .select('leadId')
                    .lean(),
                lead_model_1.default.find({
                    _id: { $in: leadIds },
                    isDeleted: { $ne: true },
                })
                    .select('status followUp')
                    .lean(),
            ]);
            replied = new Set(convStates.map((c) => String(c.leadId))).size;
            visitBooked = leads.filter((l) => String(l.status || '').toLowerCase() === 'visitor' ||
                (l.followUp?.active && /site\s*visit/i.test(String(l.followUp?.message || '')))).length;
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
    }
    catch (err) {
        res.status(500).json({ message: 'Failed to compute campaign analytics', error: err.message });
    }
}
async function resumeCampaign(req, res) {
    try {
        const tenantFilter = (0, adminAuth_1.getTenantFilter)(req);
        const tenantId = req.tenantId;
        const campaign = await campaign_model_1.default.findOne({ _id: req.params.id, ...tenantFilter });
        if (!campaign) {
            res.status(404).json({ message: 'Campaign not found' });
            return;
        }
        if (campaign.status !== 'Paused' && campaign.status !== 'Failed') {
            res.status(400).json({ message: `Campaign is currently "${campaign.status}" and cannot be resumed` });
            return;
        }
        const pacing = await (0, campaignPacingService_1.getPacingStatus)(tenantId || null);
        if (pacing.remainingToday <= 0) {
            res.status(429).json({
                message: `Daily anti-ban cap (${pacing.sentToday}/${pacing.effectiveDailyCap}) already reached today. Increase cap or resume tomorrow.`,
            });
            return;
        }
        const { status } = (0, baileysService_1.getConnectionStatus)(tenantId);
        if (status !== 'open') {
            res.status(503).json({ message: 'WhatsApp is not connected — scan QR first.' });
            return;
        }
        const eligibleLeads = await (0, campaignService_1.resolveEligibleLeads)(campaign.audience, {}, tenantFilter);
        campaign.status = 'Running';
        campaign.pausedReason = null;
        await campaign.save();
        await (0, campaign_queue_1.enqueueCampaignBroadcast)({
            campaignId: String(campaign._id),
            tenantId: tenantId || null,
            templateName: campaign.template,
            leadIds: eligibleLeads.map((l) => String(l._id)),
        });
        res.json({ success: true, campaign });
    }
    catch (err) {
        res.status(500).json({ message: 'Failed to resume campaign', error: err.message });
    }
}
//# sourceMappingURL=campaign.controller.js.map