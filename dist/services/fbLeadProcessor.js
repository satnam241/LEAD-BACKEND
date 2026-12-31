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
const fbFieldExtractor_1 = require("../utils/fbFieldExtractor");
const fetchWithRetry_1 = __importDefault(require("./fetchWithRetry"));
const messageService_1 = require("./messageService");
const leadAssignmentService_1 = require("./leadAssignmentService");
const leadScoringService_1 = require("./leadScoringService");
const FB_VERSION = process.env.FB_GRAPH_VERSION || 'v23.0';
const PAGE_TOKEN = process.env.FB_PAGE_ACCESS_TOKEN;
async function fetchFormDisplayName(formId) {
    try {
        const formUrl = `https://graph.facebook.com/${FB_VERSION}/${formId}?fields=name&access_token=${PAGE_TOKEN}`;
        const formData = await (0, fetchWithRetry_1.default)(formUrl, 3, 800);
        let originalName = formData?.name || '';
        originalName = originalName
            .replace(/'s form created.*/i, '')
            .replace(/form created.*/i, '')
            .replace(/Messenger\s*-\s*\d+/i, 'Messenger')
            .trim();
        return originalName.split(/\s+/).slice(0, 3).join(' ');
    }
    catch (err) {
        console.error('❌ Form fetch failed:', err?.message || err);
        return '';
    }
}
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
    let formName = formId ? await fetchFormDisplayName(formId) : '';
    const url = `https://graph.facebook.com/${FB_VERSION}/${leadgenId}?access_token=${PAGE_TOKEN}`;
    const leadData = await (0, fetchWithRetry_1.default)(url, 3, 800);
    if (!leadData || typeof leadData !== 'object') {
        console.warn(`⚠️ FB lead ${leadgenId} returned empty response, skipping.`);
        return null;
    }
    const resolvedFormId = formId || (leadData?.form_id ? String(leadData.form_id) : undefined);
    if (!formName && resolvedFormId) {
        formName = await fetchFormDisplayName(resolvedFormId);
    }
    if (!Array.isArray(leadData.field_data) || leadData.field_data.length === 0) {
        console.warn(`⚠️ FB lead ${leadgenId} has missing/empty field_data — saving rawData anyway.`);
    }
    const extracted = (0, fbFieldExtractor_1.extractLeadFields)(leadData);
    const fullName = extracted.fullName || 'Unknown';
    const email = extracted.email;
    const phone = extracted.phone;
    const message = extracted.message || 'No message provided';
    let matchedProjectId = null;
    let matchedTenantId = null;
    if (resolvedFormId) {
        try {
            let fbForm = await fbForm_model_1.default.findOne({ formId: resolvedFormId });
            if (fbForm) {
                if (fbForm.projectId)
                    matchedProjectId = fbForm.projectId;
                if (fbForm.tenantId)
                    matchedTenantId = fbForm.tenantId;
            }
            else {
                const Tenant = (await Promise.resolve().then(() => __importStar(require('../models/tenant.model')))).default;
                const matchingTenant = await Tenant.findOne({ 'facebookConfig.formIds': resolvedFormId });
                if (matchingTenant) {
                    matchedTenantId = matchingTenant._id;
                }
                fbForm = await fbForm_model_1.default.create({
                    formId: resolvedFormId,
                    tenantId: matchedTenantId,
                    name: formName || 'Untitled Form',
                    locale: 'en_US',
                    status: 'ACTIVE',
                    projectId: null,
                    suggestedProject: null,
                    lastSyncedAt: new Date(),
                });
                console.log(`📋 Auto-registered new FB Form for mapping: ${resolvedFormId} (${formName || 'Untitled'})`);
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
    const budgetVal = extracted.whatIsYourBudget;
    const timelineVal = extracted.whenAreYouPlanningToPurchase;
    const phoneVerified = extracted.phoneVerified;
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
        fullName,
        email,
        phone,
        phoneVerified,
        whenAreYouPlanningToPurchase: timelineVal,
        whatIsYourBudget: budgetVal,
        message,
        source: 'facebook',
        tenantId: matchedTenantId,
        formId: resolvedFormId || null,
        formName,
        projectId: matchedProjectId,
        assignedTo: assignment.assignedTo,
        assignedBy: assignment.assignedBy,
        assignedAt: assignment.assignedAt,
        leadScore: initialScore.score,
        scoreFactors: initialScore.factors,
        extraFields: extracted.extraFields,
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