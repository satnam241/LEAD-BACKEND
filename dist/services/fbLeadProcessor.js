"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.processFacebookLeadEvent = processFacebookLeadEvent;
exports.dispatchFbAutoWelcome = dispatchFbAutoWelcome;
const lead_model_1 = __importDefault(require("../models/lead.model"));
const fbForm_model_1 = __importDefault(require("../models/fbForm.model"));
const phone_1 = require("./phone");
const fetchWithRetry_1 = __importDefault(require("./fetchWithRetry"));
const messageService_1 = require("./messageService");
const leadAssignmentService_1 = require("./leadAssignmentService");
const leadScoringService_1 = require("./leadScoringService");
const FB_VERSION = process.env.FB_GRAPH_VERSION || 'v23.0';
const PAGE_TOKEN = process.env.FB_PAGE_ACCESS_TOKEN;
/**
 * Processes a single Facebook leadgen webhook event and returns the newly created leadId (or null if skipped).
 * Throws on transient Graph API errors so BullMQ can retry with exponential backoff.
 */
async function processFacebookLeadEvent(event) {
    const { leadgenId, formId } = event;
    if (!leadgenId)
        return null;
    console.log('📥 New FB Lead:', leadgenId);
    const already = await lead_model_1.default.findOne({ 'rawData.id': leadgenId }).select('_id').lean();
    if (already) {
        console.log('↩️ Duplicate skipped');
        return null;
    }
    let formName = '';
    if (formId) {
        try {
            const formUrl = `https://graph.facebook.com/${FB_VERSION}/${formId}?fields=name&access_token=${PAGE_TOKEN}`;
            const formData = await (0, fetchWithRetry_1.default)(formUrl, 3, 800);
            let originalName = formData?.name || '';
            originalName = originalName
                .replace(/'s form created.*/i, '')
                .replace(/form created.*/i, '')
                .replace(/Messenger\s*-\s*\d+/i, 'Messenger')
                .trim();
            formName = originalName.split(/\s+/).slice(0, 3).join(' ');
        }
        catch (err) {
            console.error('❌ Form fetch failed:', err?.message || err);
        }
    }
    const url = `https://graph.facebook.com/${FB_VERSION}/${leadgenId}?access_token=${PAGE_TOKEN}`;
    const leadData = await (0, fetchWithRetry_1.default)(url, 3, 800);
    if (!leadData?.field_data) {
        console.warn(`⚠️ FB lead ${leadgenId} returned without field_data, skipping.`);
        return null;
    }
    const fields = {};
    for (const f of leadData.field_data) {
        const key = (f.name || '').trim().replace(/[^\w]/g, '_').toLowerCase();
        fields[key] = f.values?.[0] ?? '';
    }
    const messageKeys = ['message', 'description', 'query', 'requirement', 'comment', 'details'];
    let message = null;
    for (const key of Object.keys(fields)) {
        if (messageKeys.some((m) => key.includes(m))) {
            message = fields[key];
            break;
        }
    }
    if (!message) {
        const possible = Object.values(fields).find((v) => typeof v === 'string' && v.length > 10);
        message = possible || 'No message provided';
    }
    const email = fields.email || null;
    const rawPhone = fields.phone_number || fields.phone || null;
    const phone = rawPhone ? (0, phone_1.normalizePhone)(rawPhone) : null;
    let matchedProjectId = null;
    let matchedTenantId = null;
    if (formId) {
        try {
            let fbForm = await fbForm_model_1.default.findOne({ formId });
            if (fbForm) {
                if (fbForm.projectId)
                    matchedProjectId = fbForm.projectId;
                if (fbForm.tenantId)
                    matchedTenantId = fbForm.tenantId;
            }
            else {
                const Tenant = (await Promise.resolve().then(() => __importStar(require('../models/tenant.model')))).default;
                const matchingTenant = await Tenant.findOne({ 'facebookConfig.formIds': formId });
                if (matchingTenant) {
                    matchedTenantId = matchingTenant._id;
                }
                fbForm = await fbForm_model_1.default.create({
                    formId,
                    tenantId: matchedTenantId,
                    name: formName || 'Untitled Form',
                    locale: 'en_US',
                    status: 'ACTIVE',
                    projectId: null,
                    suggestedProject: null,
                    lastSyncedAt: new Date(),
                });
                console.log(`📋 Auto-registered new FB Form for mapping: ${formId} (${formName || 'Untitled'})`);
            }
        }
        catch (formErr) {
            console.error('⚠️ Error checking/upserting FbForm in webhook:', formErr?.message || formErr);
        }
    }
    if (!matchedTenantId) {
        try {
            const Tenant = (await Promise.resolve().then(() => __importStar(require('../models/tenant.model')))).default;
            const masterTenant = await Tenant.findOne({ isMaster: true });
            if (masterTenant)
                matchedTenantId = masterTenant._id;
        }
        catch { }
    }
    if (matchedTenantId) {
        try {
            const { canTenantAddLeads, checkAndSendLeadLimitNotification } = await Promise.resolve().then(() => __importStar(require('./tenantLimitService')));
            const limitCheck = await canTenantAddLeads(matchedTenantId, 1);
            if (!limitCheck.allowed) {
                console.warn(`⚠️ [FB Webhook] Tenant ${matchedTenantId} reached monthly lead limit (${limitCheck.currentCount}/${limitCheck.maxLeads}). Ingestion paused.`);
                checkAndSendLeadLimitNotification(matchedTenantId).catch(console.error);
                return null;
            }
        }
        catch (limErr) {
            console.error('⚠️ Error checking tenant limit in FB webhook:', limErr?.message || limErr);
        }
    }
    const budgetVal = fields.what_is_your_budget || fields.budget || null;
    const timelineVal = fields.when_are_you_planning_to_purchase || fields.timeline || null;
    const phoneVerified = fields.phone_number_verified === 'true';
    const assignment = await (0, leadAssignmentService_1.autoAssignLead)({
        tenantId: matchedTenantId,
        projectId: matchedProjectId,
        whatIsYourBudget: budgetVal,
    });
    const initialScore = (0, leadScoringService_1.computeLeadScore)({
        status: 'new',
        phoneVerified,
        phone,
        whatIsYourBudget: budgetVal,
        whenAreYouPlanningToPurchase: timelineVal,
    });
    const newLead = await lead_model_1.default.create({
        fullName: fields.full_name || fields.name || 'Unknown',
        email,
        phone,
        phoneVerified,
        whenAreYouPlanningToPurchase: timelineVal,
        whatIsYourBudget: budgetVal,
        message,
        source: 'facebook',
        tenantId: matchedTenantId,
        formId,
        formName,
        projectId: matchedProjectId,
        assignedTo: assignment.assignedTo,
        assignedBy: assignment.assignedBy,
        assignedAt: assignment.assignedAt,
        leadScore: initialScore.score,
        scoreFactors: initialScore.factors,
        extraFields: fields,
        rawData: leadData,
        status: 'new',
        receivedAt: new Date(),
    });
    const leadIdStr = String(newLead._id);
    console.log('🆕 New lead saved:', leadIdStr);
    if (matchedTenantId) {
        (async () => {
            try {
                const { checkAndSendLeadLimitNotification } = await Promise.resolve().then(() => __importStar(require('./tenantLimitService')));
                await checkAndSendLeadLimitNotification(matchedTenantId);
            }
            catch { }
        })();
    }
    return leadIdStr;
}
async function dispatchFbAutoWelcome(leadId) {
    await (0, messageService_1.sendMessageToLead)({ leadId });
    console.log('📩 Auto message sent to new FB lead:', leadId);
}
//# sourceMappingURL=fbLeadProcessor.js.map