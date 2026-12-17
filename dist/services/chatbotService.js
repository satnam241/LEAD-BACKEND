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
exports.renderStepAsText = renderStepAsText;
exports.sendStepQuestion = sendStepQuestion;
exports.matchOption = matchOption;
exports.upgradeInterest = upgradeInterest;
exports.persistLeadInterest = persistLeadInterest;
exports.calculateInterest = calculateInterest;
exports.findLeadByPhone = findLeadByPhone;
exports.getActiveFlowSteps = getActiveFlowSteps;
exports.sendReadWelcomeWithButtons = sendReadWelcomeWithButtons;
exports.registerChatbot = registerChatbot;
const conversationState_model_1 = __importDefault(require("../models/conversationState.model"));
const conversationMessage_model_1 = __importDefault(require("../models/conversationMessage.model"));
const campaign_model_1 = __importDefault(require("../models/campaign.model"));
const botFlow_model_1 = __importDefault(require("../models/botFlow.model"));
const project_model_1 = __importDefault(require("../models/project.model"));
const fbForm_model_1 = __importDefault(require("../models/fbForm.model"));
const baileysService_1 = require("./baileysService");
const lead_model_1 = __importDefault(require("../models/lead.model"));
const aiChatService_1 = require("./aiChatService");
const llmService_1 = require("./llmService");
const aiLearningService_1 = require("./aiLearningService");
const projectKnowledgeService_1 = require("./projectKnowledgeService");
const mongoose_1 = __importDefault(require("mongoose"));
const READ_TRIGGER_DELAY_MS = 2500;
// Format question and button options for text fallback
function renderStepAsText(question, options) {
    const optionLines = options.map(o => `👉 [ ${o.title} ]`).join('\n');
    return `${question}\n\n${optionLines}\n\nTap an option or reply with your choice.`;
}
// Send question with interactive buttons (WhatsApp UI)
async function sendStepQuestion(phone, step, isFirstStep = false, headerText, tenantId) {
    const header = headerText || (isFirstStep ? 'Real Estate Assistant 🏡✨' : undefined);
    return (0, baileysService_1.sendInteractiveButtons)(phone, step.question, step.options, header, 'Tap an option button below', tenantId);
}
// Robust option matching by number (1, 2, 3), title keywords, or option id
function matchOption(options, replyText) {
    if (!replyText)
        return null;
    const trimmed = replyText.trim();
    // 1. Direct number match (e.g. 1, 2, 3)
    const asNumber = parseInt(trimmed, 10);
    if (!isNaN(asNumber) && asNumber >= 1 && asNumber <= options.length) {
        return options[asNumber - 1];
    }
    // 2. Word / title / id match
    const lower = trimmed.toLowerCase();
    const byTitle = options.find(o => {
        const optTitle = (o.title || '').toLowerCase();
        const optId = (o.id || '').toLowerCase();
        return (lower === optTitle ||
            lower === optId ||
            lower.includes(optTitle) ||
            optTitle.includes(lower) ||
            (optId && lower.includes(optId)));
    });
    return byTitle || null;
}
// Permanent interest retention: status only upgrades (cold -> warm -> hot), never downgrades
function upgradeInterest(current, candidate) {
    if (current === 'hot')
        return 'hot';
    if (current === 'warm')
        return candidate === 'hot' ? 'hot' : 'warm';
    return candidate;
}
async function persistLeadInterest(leadId, candidateInterest, extraUpdates = {}) {
    if (!leadId)
        return null;
    const currentLead = await lead_model_1.default.findById(leadId).select('interestLevel').lean();
    const finalInterest = upgradeInterest(currentLead?.interestLevel, candidateInterest);
    const updated = await lead_model_1.default.findByIdAndUpdate(leadId, {
        ...extraUpdates,
        interestLevel: finalInterest,
        updatedAt: new Date(),
    }, { new: true });
    if (updated) {
        Promise.resolve().then(() => __importStar(require('./leadScoringService'))).then(({ recalculateAndSaveLeadScore }) => {
            recalculateAndSaveLeadScore(updated._id).catch(() => { });
        }).catch(() => { });
    }
    return updated;
}
// Compute lead interest - anyone who chats or answers is HOT
function calculateInterest(attemptCount, isCompleted = false, hasCampaignContext = false) {
    if (attemptCount === 0)
        return 'cold';
    if (hasCampaignContext || isCompleted || attemptCount >= 1)
        return 'hot';
    return 'warm';
}
// Normalizes and searches lead across all common phone formats + whatsappLid + ConversationState mapping
async function findLeadByPhone(rawPhone, tenantId, lidJid) {
    const cleanLid = lidJid && (0, baileysService_1.isLidJid)(lidJid) ? (0, baileysService_1.cleanJid)(lidJid) : ((0, baileysService_1.isLidJid)(rawPhone) ? (0, baileysService_1.cleanJid)(rawPhone) : '');
    const norm = (0, baileysService_1.isLidJid)(rawPhone) ? '' : (0, baileysService_1.normalizePhone)(rawPhone);
    if (!norm && !cleanLid)
        return null;
    if (norm) {
        const last10 = norm.slice(-10);
        const phoneQuery = {
            $or: [
                { phone: norm },
                { phone: `+${norm}` },
                { phone: last10 },
                { phone: `+91${last10}` },
                { phone: `91${last10}` },
                { phone: `0${last10}` },
                { phone: { $regex: last10 } },
            ],
        };
        if (tenantId) {
            phoneQuery.tenantId = tenantId;
        }
        // 1. Direct phone matches with exact or regex on last 10 digits
        let lead = await lead_model_1.default.findOne(phoneQuery).sort({ updatedAt: -1 });
        if (lead)
            return lead;
    }
    // 2. Check Lead by whatsappLid if available
    if (cleanLid) {
        const lidQuery = { whatsappLid: cleanLid };
        if (tenantId)
            lidQuery.tenantId = tenantId;
        const lidLead = await lead_model_1.default.findOne(lidQuery).sort({ updatedAt: -1 });
        if (lidLead)
            return lidLead;
    }
    // 3. Check ConversationState for mapped leadId (handles WhatsApp privacy @lid or alternative JIDs)
    const convOr = [];
    if (norm)
        convOr.push({ phone: norm });
    if (rawPhone)
        convOr.push({ phone: rawPhone });
    if (cleanLid) {
        convOr.push({ whatsappLid: cleanLid });
        convOr.push({ phone: cleanLid });
    }
    if (convOr.length > 0) {
        const convQuery = { $or: convOr };
        if (tenantId) {
            convQuery.tenantId = tenantId;
        }
        const conv = await conversationState_model_1.default.findOne(convQuery).sort({ updatedAt: -1 }).populate('leadId');
        if (conv && conv.leadId && typeof conv.leadId === 'object' && '_id' in conv.leadId) {
            return conv.leadId;
        }
    }
    // 4. Check Campaign recipient history (only when we have a real phone)
    if (norm) {
        const last10 = norm.slice(-10);
        const camp = await campaign_model_1.default.findOne({
            $or: [
                { 'recipientStatuses.phone': norm },
                { 'recipientStatuses.phone': { $regex: last10 } },
            ],
        }).lean();
        if (camp) {
            const rec = camp.recipientStatuses.find((r) => r.phone && ((0, baileysService_1.normalizePhone)(r.phone) === norm || r.phone.includes(last10)));
            if (rec?.leadId) {
                const campLead = await lead_model_1.default.findById(rec.leadId);
                if (campLead)
                    return campLead;
            }
        }
    }
    return null;
}
async function getActiveFlowSteps() {
    const steps = await botFlow_model_1.default.find({ isActive: true }).sort({ stepOrder: 1 }).lean();
    if (steps && steps.length > 0)
        return steps;
    const anySteps = await botFlow_model_1.default.find().sort({ stepOrder: 1 }).lean();
    return anySteps || [];
}
/**
 * Resolve project for a lead in priority order:
 * 1) conversationState.activeProjectId (if already chosen)
 * 2) lead.projectId (set from Facebook form mapping)
 * 3) Campaign's projectId (from recent campaign sent to this lead)
 * 4) Form's projectId (if lead submitted an FB form mapped to a project)
 */
async function resolveProjectForLead(lead, phone, state) {
    if (state?.activeProjectId) {
        const p = await project_model_1.default.findOne({ _id: state.activeProjectId, isActive: true }).lean();
        if (p)
            return p;
    }
    if (lead?.projectId) {
        const p = await project_model_1.default.findOne({ _id: lead.projectId, isActive: true }).lean();
        if (p)
            return p;
    }
    const campaign = await campaign_model_1.default.findOne({
        'recipientStatuses.phone': { $regex: phone.slice(-10) },
        projectId: { $ne: null },
    })
        .sort({ createdAt: -1 })
        .lean();
    if (campaign?.projectId) {
        const p = await project_model_1.default.findOne({ _id: campaign.projectId, isActive: true }).lean();
        if (p)
            return p;
    }
    if (lead?.formId) {
        const fbForm = await fbForm_model_1.default.findOne({ formId: lead.formId, projectId: { $ne: null } }).lean();
        if (fbForm?.projectId) {
            const p = await project_model_1.default.findOne({ _id: fbForm.projectId, isActive: true }).lean();
            if (p) {
                await lead_model_1.default.findByIdAndUpdate(lead._id, { projectId: fbForm.projectId }).catch(() => { });
                return p;
            }
        }
    }
    return null;
}
/**
 * Detect if user message clearly mentions another active project
 */
function detectMentionedOtherProject(text, currentProjectId, activeProjects) {
    if (!text)
        return null;
    const lower = text.toLowerCase();
    for (const proj of activeProjects) {
        if (String(proj._id) === String(currentProjectId))
            continue;
        const projName = proj.name.toLowerCase();
        if (projName.length >= 3 && lower.includes(projName)) {
            return proj;
        }
        for (const kw of proj.keywords || []) {
            const cleanKw = kw.toLowerCase().trim();
            if (cleanKw.length >= 3 && lower.includes(cleanKw)) {
                return proj;
            }
        }
    }
    return null;
}
const debounceMap = new Map();
const processingPhones = new Set();
// 🛡️ WhatsApp Anti-Flood Protection: Max 5 messages per 10 seconds per phone number
const phoneFloodTimestamps = new Map();
function isFlooding(phone) {
    const now = Date.now();
    const timestamps = (phoneFloodTimestamps.get(phone) || []).filter((t) => now - t < 10000);
    timestamps.push(now);
    phoneFloodTimestamps.set(phone, timestamps);
    return timestamps.length > 5;
}
/**
 * Send the first message with buttons when campaign message is READ
 */
async function sendReadWelcomeWithButtons(phone, lead) {
    try {
        const steps = await getActiveFlowSteps();
        const existingConv = await conversationState_model_1.default.findOne({
            $or: [{ phone }, { leadId: lead._id }],
        }).sort({ updatedAt: -1 });
        let project = await resolveProjectForLead(lead, phone, existingConv);
        if (!project) {
            const activeProjects = await project_model_1.default.find({ isActive: true }).lean();
            if (activeProjects && activeProjects.length > 0) {
                project = activeProjects[0];
            }
        }
        // Retrieve dynamic first welcome message (project-specific or universal) configured by admin
        const { getResolvedDefaultMessage } = await Promise.resolve().then(() => __importStar(require('../utils/messageTemplates')));
        const greeting = await getResolvedDefaultMessage({ ...lead, projectId: project?._id, project });
        // Always set state to completed (natural simple chat mode)
        await conversationState_model_1.default.findOneAndUpdate({ leadId: lead._id }, {
            $set: {
                phone,
                activeProjectId: project?._id || null,
                currentStep: 'completed',
                deliveryStatus: 'read',
                lastActiveAt: new Date(),
            },
            $setOnInsert: { startedAt: new Date(), attemptCount: 0 },
        }, { upsert: true });
        // Send purely as simple text chat - NO BUTTONS!
        // (Buttons will only be sent when an admin dispatches a WhatsApp campaign)
        if (greeting) {
            console.log(`[Chatbot] Sending simple first welcome text to ${phone} (No buttons): "${greeting.slice(0, 60)}..."`);
            await (0, baileysService_1.sendText)(phone, greeting, lead?.tenantId?.toString());
            await conversationMessage_model_1.default.create({
                tenantId: lead?.tenantId || null,
                leadId: lead._id,
                phone,
                role: 'assistant',
                content: greeting,
                createdAt: new Date(),
            }).catch(() => { });
        }
    }
    catch (err) {
        console.error('[Chatbot] Error sending read welcome with buttons:', err?.message || err);
    }
}
/**
 * Main interaction handler: Handles button choices, free-text questions during flow,
 * and ongoing free-text querying once questions are complete
 */
async function handleUserInteraction(phone, text, lead) {
    try {
        let state = await conversationState_model_1.default.findOne({
            $or: [{ phone }, { leadId: lead._id }],
        }).sort({ updatedAt: -1 });
        // Resolve agency name dynamically for this tenant
        let agencyName = 'our Real Estate Advisory Team';
        if (lead?.tenantId) {
            const Tenant = (await Promise.resolve().then(() => __importStar(require('../models/tenant.model')))).default;
            const tenantDoc = await Tenant.findById(lead.tenantId).select('name').lean();
            if (tenantDoc?.name)
                agencyName = tenantDoc.name;
        }
        else {
            const Tenant = (await Promise.resolve().then(() => __importStar(require('../models/tenant.model')))).default;
            const masterTenant = await Tenant.findOne({ isMaster: true }).select('name').lean();
            agencyName = masterTenant?.name || 'Bhole Baba Investments';
        }
        // 1. Check if AI is paused for human agent handoff
        if (state?.aiPaused) {
            const { isHandoffRequested, isContactNumberRequest, getSalesContactPhone, formatDisplayPhone } = await Promise.resolve().then(() => __importStar(require('./aiChatService')));
            if (isHandoffRequested(text)) {
                console.log(`[Chatbot] Lead ${phone} requested callback/contact again while AI is paused. Sending reassurance...`);
                const lang = (0, projectKnowledgeService_1.detectLanguage)(text, { preferredLanguage: state?.preferredLanguage });
                const salesPhone = await getSalesContactPhone(lead?.tenantId);
                const formattedSalesPhone = formatDisplayPhone(salesPhone);
                const isNumReq = isContactNumberRequest(text);
                let reassureMsg = '';
                if (isNumReq) {
                    reassureMsg = (lang === 'english')
                        ? `You can reach our Advisory Team directly at *${formattedSalesPhone}* (or message us right here). Our Senior Advisor at *${agencyName}* is also ready to assist you! 📞`
                        : `Aap hamari Advisory Team se directly *${formattedSalesPhone}* par call ya WhatsApp kar sakte hain. *${agencyName}* ke senior advisor bhi aapse jald connect karenge! 📞`;
                }
                else {
                    reassureMsg = (lang === 'english')
                        ? `Certainly! Your callback request is already registered with our Senior Property Advisor at *${agencyName}*. Our advisory team will contact you shortly on your contact number. You can also reach our Advisory Team directly at *${formattedSalesPhone}* anytime! 📞`
                        : `Ji, aapka callback request already hamari advisory team (*${agencyName}*) ko assign kiya hua hai. Hamari advisory team jald hi aapse aapke contact number par connect karegi. Aap hamari Advisory Team ko direct *${formattedSalesPhone}* par bhi call kar sakte hain! 📞`;
                }
                await (0, baileysService_1.sendText)(phone, reassureMsg, lead?.tenantId?.toString());
                await conversationMessage_model_1.default.create([
                    { tenantId: lead?.tenantId || null, leadId: lead._id, phone, role: 'user', content: text, createdAt: new Date() },
                    { tenantId: lead?.tenantId || null, leadId: lead._id, phone, role: 'assistant', content: reassureMsg, createdAt: new Date() },
                ]).catch(() => { });
                return;
            }
            // If customer asks a question or says hello, auto-unpause so customer is NEVER ignored!
            console.log(`[Chatbot] Lead ${phone} messaged with a new question while AI was paused. Auto-resuming AI...`);
            state.aiPaused = false;
            await state.save();
        }
        const activeProjects = await project_model_1.default.find(lead?.tenantId ? { tenantId: lead.tenantId, isActive: true } : { isActive: true }).lean();
        let project = await resolveProjectForLead(lead, phone, state);
        if (!project && activeProjects.length > 0) {
            project = activeProjects[0];
        }
        // 2. Check for Project Switch Confirmation
        if (state?.pendingProjectSwitchId) {
            const switchTarget = activeProjects.find(p => String(p._id) === String(state.pendingProjectSwitchId));
            const lower = text.toLowerCase().trim();
            const isAffirmative = ['haan', 'ha', 'yes', 'y', 'sahi', 'sure', '1'].includes(lower);
            if (isAffirmative && switchTarget) {
                state.activeProjectId = switchTarget._id;
                state.pendingProjectSwitchId = null;
                state.lastActiveAt = new Date();
                await state.save();
                await (0, baileysService_1.sendText)(phone, `Sure! We are now exploring *${switchTarget.name}* 🏡✨`, lead?.tenantId?.toString());
                return;
            }
            else {
                state.pendingProjectSwitchId = null;
                await state.save();
            }
        }
        // 3. Project Switch Detection: If user explicitly mentions another property
        if (project && activeProjects.length > 1) {
            const otherMentioned = detectMentionedOtherProject(text, project._id, activeProjects);
            if (otherMentioned) {
                if (state) {
                    state.pendingProjectSwitchId = otherMentioned._id;
                    state.lastActiveAt = new Date();
                    await state.save();
                }
                await (0, baileysService_1.sendText)(phone, `You were previously inquiring about *${project.name}*. Would you like to explore *${otherMentioned.name}* instead?\n\nPlease reply with *Yes* or *No*.`, lead?.tenantId?.toString());
                return;
            }
        }
        // 4. Check if user selected an explicit BotFlow button option
        const steps = await getActiveFlowSteps();
        const currentStepIndex = steps.findIndex(s => s.stepKey === state?.currentStep);
        if (state && currentStepIndex !== -1 && state.currentStep !== 'completed') {
            const currentStep = steps[currentStepIndex];
            const matched = matchOption(currentStep.options, text);
            if (matched) {
                state.answers.push({
                    step: currentStep.stepKey,
                    optionId: matched.id,
                    optionTitle: matched.title,
                    answeredAt: new Date(),
                });
                state.attemptCount += 1;
                state.lastActiveAt = new Date();
                state.lastMessageFromUser = text;
                state.lastMessageAt = new Date();
                const isLastStep = currentStepIndex >= steps.length - 1;
                const interest = calculateInterest(state.attemptCount, isLastStep, true);
                await persistLeadInterest(lead._id, interest, { status: 'interested' });
                (0, aiLearningService_1.extractAndSaveLeadPreferences)(lead._id, matched.title).catch(() => { });
                if (matched.detailText && matched.detailText.trim()) {
                    await (0, baileysService_1.sendText)(phone, matched.detailText.trim(), lead?.tenantId?.toString());
                }
                if (isLastStep) {
                    state.currentStep = 'completed';
                    state.completedAt = new Date();
                    await state.save();
                    console.log(`[Chatbot] Lead ${phone} completed all BotFlow questions! Interest: ${interest.toUpperCase()}`);
                    const lang = (0, projectKnowledgeService_1.detectLanguage)(text, { preferredLanguage: state?.preferredLanguage });
                    const completionMsg = (lang === 'english')
                        ? `Thank you! We've noted your preferences. Our property advisory team at *${agencyName}* will connect with you shortly.`
                        : `Thanks! Humne aapki preference note kar li hai. Hamari team *${agencyName}* se jald hi connect karegi.`;
                    await (0, baileysService_1.sendText)(phone, completionMsg, lead?.tenantId?.toString());
                    return;
                }
                // Advance to next step
                const nextStep = steps[currentStepIndex + 1];
                state.currentStep = nextStep.stepKey;
                await state.save();
                console.log(`[Chatbot] Advancing ${phone} to Step ${currentStepIndex + 2}: "${nextStep.question}"`);
                await sendStepQuestion(phone, nextStep, false, undefined, lead?.tenantId?.toString());
                return;
            }
        }
        //
        // NATURAL CONVERSATIONAL AI MODE (NO REPEATING QUESTIONS OR BUTTONS)
        //
        if (!state) {
            state = await conversationState_model_1.default.create({
                tenantId: lead?.tenantId || null,
                leadId: lead._id,
                phone,
                activeProjectId: project?._id || null,
                currentStep: 'completed',
                answers: [],
                attemptCount: 1,
                startedAt: new Date(),
                lastActiveAt: new Date(),
            });
        }
        else if (state.currentStep !== 'completed') {
            state.currentStep = 'completed';
            state.lastActiveAt = new Date();
            await state.save();
        }
        const activeLLM = (0, llmService_1.getActiveLLMClient)();
        console.log(`[Chatbot] ${activeLLM.provider.toUpperCase()} (${activeLLM.model}) processing query from ${phone}: "${text}"`);
        await (0, baileysService_1.sendTyping)(phone, 'composing', lead?.tenantId?.toString());
        try {
            const aiResult = await (0, aiChatService_1.generateReply)(phone, text, lead, project?._id);
            await (0, baileysService_1.sendTyping)(phone, 'paused', lead?.tenantId?.toString());
            if (aiResult.reply && aiResult.reply.trim()) {
                await (0, baileysService_1.sendText)(phone, aiResult.reply.trim(), lead?.tenantId?.toString());
                console.log(`[Chatbot] Sent LLM reply to ${phone}`);
            }
        }
        catch (err) {
            console.error('[Chatbot] Error generating LLM reply:', err?.message || err);
            await (0, baileysService_1.sendTyping)(phone, 'paused', lead?.tenantId?.toString());
            const lang = (0, projectKnowledgeService_1.detectLanguage)(text, { preferredLanguage: state?.preferredLanguage });
            const smartFallback = (0, projectKnowledgeService_1.buildIntelligentRealEstateResponse)(project, text, lang, activeProjects);
            await (0, baileysService_1.sendText)(phone, smartFallback, lead?.tenantId?.toString());
        }
    }
    catch (err) {
        console.error('[Chatbot] Unhandled error in handleUserInteraction:', err?.message || err);
    }
}
//
// ── MAIN CHATBOT INITIALIZATION ──
//
function registerChatbot() {
    console.log('[Chatbot] Initializing Chatbot listeners for Delivery, Read, and Incoming messages...');
    const readTriggerDebounce = new Map();
    // 1. Trigger on Message Status (Delivered or Read)
    (0, baileysService_1.onMessageStatus)(async (fromJid, waMessageId, status, tenantId) => {
        try {
            console.log(`[Chatbot][${tenantId || 'master'}] Message status update: "${status}" for JID: ${fromJid} (ID: ${waMessageId || 'N/A'})`);
            let lead = null;
            let targetPhone = '';
            if (waMessageId) {
                await campaign_model_1.default.updateOne({ 'recipientStatuses.waMessageId': waMessageId }, { $set: { 'recipientStatuses.$.status': status } }).catch(() => { });
                const campaign = await campaign_model_1.default.findOne({ 'recipientStatuses.waMessageId': waMessageId });
                if (campaign) {
                    const recipient = campaign.recipientStatuses.find(r => r.waMessageId === waMessageId);
                    if (recipient) {
                        if (recipient.phone)
                            targetPhone = (0, baileysService_1.normalizePhone)(recipient.phone);
                        if (recipient.leadId) {
                            lead = await lead_model_1.default.findById(recipient.leadId);
                        }
                    }
                }
            }
            if (!targetPhone && fromJid && !(0, baileysService_1.isLidJid)(fromJid)) {
                targetPhone = (0, baileysService_1.normalizePhone)(fromJid);
            }
            const resolvedTenantId = (tenantId && tenantId !== 'master') ? tenantId : undefined;
            const lidFromStatus = (0, baileysService_1.isLidJid)(fromJid) ? (0, baileysService_1.cleanJid)(fromJid) : undefined;
            if (!lead && (targetPhone || lidFromStatus)) {
                lead = await findLeadByPhone(targetPhone || fromJid, resolvedTenantId, lidFromStatus);
            }
            if (!targetPhone && !lead) {
                console.warn(`[Chatbot] Could not determine real phone number for status: ${status} (JID: ${fromJid})`);
                return;
            }
            const convTarget = targetPhone || lidFromStatus || '';
            if (!lead && targetPhone) {
                if (resolvedTenantId) {
                    try {
                        const { canTenantAddLeads, checkAndSendLeadLimitNotification } = await Promise.resolve().then(() => __importStar(require("./tenantLimitService")));
                        const limitCheck = await canTenantAddLeads(resolvedTenantId, 1);
                        if (!limitCheck.allowed) {
                            console.warn(`⚠️ [Chatbot] Tenant ${resolvedTenantId} reached monthly lead limit (${limitCheck.currentCount}/${limitCheck.maxLeads}). Skipping auto lead on delivery.`);
                            checkAndSendLeadLimitNotification(resolvedTenantId).catch(console.error);
                            return;
                        }
                    }
                    catch { }
                }
                lead = await lead_model_1.default.create({
                    fullName: `WhatsApp Lead (${targetPhone.slice(-4)})`,
                    phone: targetPhone,
                    source: 'whatsapp',
                    status: 'new',
                    interestLevel: 'cold',
                    tenantId: resolvedTenantId ? new mongoose_1.default.Types.ObjectId(resolvedTenantId) : null,
                });
                if (resolvedTenantId) {
                    Promise.resolve().then(() => __importStar(require("./tenantLimitService"))).then(({ checkAndSendLeadLimitNotification }) => {
                        checkAndSendLeadLimitNotification(resolvedTenantId).catch(() => { });
                    }).catch(() => { });
                }
            }
            await conversationState_model_1.default.updateMany({ $or: [...(convTarget ? [{ phone: convTarget }] : []), ...(lidFromStatus ? [{ whatsappLid: lidFromStatus }] : []), { leadId: lead._id }] }, { $set: { deliveryStatus: status, lastActiveAt: new Date() } }).catch(() => { });
            // ── When message is READ (Blue ticks) ──
            // "user ke read pe mera next msg chla jaye buttons ke sath"
            if (status === 'read' && convTarget) {
                if (!lead.interestLevel) {
                    await lead_model_1.default.findByIdAndUpdate(lead._id, { interestLevel: 'cold' });
                }
                const debounceKey = `${convTarget}_${waMessageId || 'read'}`;
                const lastTrigger = readTriggerDebounce.get(debounceKey) || readTriggerDebounce.get(convTarget) || 0;
                if (Date.now() - lastTrigger < 45000) {
                    console.log(`[Chatbot] Read trigger already fired recently for ${convTarget}. Skipping duplicate.`);
                    return;
                }
                readTriggerDebounce.set(debounceKey, Date.now());
                readTriggerDebounce.set(convTarget, Date.now());
                // Check active conversation state
                const existingConv = await conversationState_model_1.default.findOne({
                    $or: [{ phone: convTarget }, ...(lidFromStatus ? [{ whatsappLid: lidFromStatus }] : []), { leadId: lead._id }],
                }).sort({ updatedAt: -1 });
                // If lead has ever engaged in conversation, do NOT trigger duplicate welcome messages!
                if (existingConv && (existingConv.attemptCount > 0 || (existingConv.answers && existingConv.answers.length > 0) || existingConv.currentStep === 'completed')) {
                    console.log(`[Chatbot] Lead ${convTarget} has already engaged in conversation. Skipping duplicate read trigger.`);
                    return;
                }
                console.log(`[Chatbot] Lead ${convTarget} READ campaign message. Triggering first welcome in ${READ_TRIGGER_DELAY_MS}ms...`);
                setTimeout(async () => {
                    await sendReadWelcomeWithButtons(convTarget, lead);
                }, READ_TRIGGER_DELAY_MS);
            }
        }
        catch (err) {
            console.error('[Chatbot] Error in onMessageStatus handler:', err.message || err);
        }
    });
    // 2. Trigger on Incoming User Messages (Tenant Isolated)
    (0, baileysService_1.onIncomingMessage)(async (fromJid, text, _raw, tenantId) => {
        try {
            const rawRemoteJid = _raw?.key?.remoteJid || '';
            const lidJid = (0, baileysService_1.isLidJid)(rawRemoteJid)
                ? (0, baileysService_1.cleanJid)(rawRemoteJid)
                : ((0, baileysService_1.isLidJid)(fromJid) ? (0, baileysService_1.cleanJid)(fromJid) : undefined);
            const normPhone = (0, baileysService_1.isLidJid)(fromJid) ? '' : (0, baileysService_1.normalizePhone)(fromJid);
            const chatKey = normPhone || ((0, baileysService_1.isLidJid)(fromJid) ? (0, baileysService_1.cleanJid)(fromJid) : '');
            if (!chatKey)
                return;
            if (isFlooding(chatKey)) {
                console.warn(`[Security Alert] Throttled incoming message from WhatsApp ${chatKey} due to rapid message flooding.`);
                return;
            }
            console.log(`[Chatbot][${tenantId || 'master'}] Incoming message from ${chatKey}${lidJid ? ` (LID: ${lidJid})` : ''}: "${text ?? ''}"`);
            if (text === '[Voice Note - Unclear Audio]') {
                await (0, baileysService_1.sendText)(chatKey, 'Sorry, I could not hear that voice note clearly. Could you please type your question or send a clearer audio message? 🙏', tenantId);
                return;
            }
            const resolvedTenantId = (tenantId && tenantId !== 'master') ? tenantId : undefined;
            let lead = await findLeadByPhone(normPhone || chatKey, resolvedTenantId, lidJid);
            if (!lead) {
                if (resolvedTenantId) {
                    try {
                        const { canTenantAddLeads, checkAndSendLeadLimitNotification } = await Promise.resolve().then(() => __importStar(require("./tenantLimitService")));
                        const limitCheck = await canTenantAddLeads(resolvedTenantId, 1);
                        if (!limitCheck.allowed) {
                            console.warn(`⚠️ [Chatbot] Tenant ${resolvedTenantId} reached monthly lead limit (${limitCheck.currentCount}/${limitCheck.maxLeads}). Skipping new lead registration.`);
                            checkAndSendLeadLimitNotification(resolvedTenantId).catch(console.error);
                            return;
                        }
                    }
                    catch { }
                }
                console.log(`[Chatbot][${tenantId || 'master'}] ${normPhone ? `Number ${normPhone}` : `LID ${lidJid}`} is not registered in CRM. Creating active lead...`);
                const { autoAssignLead } = await Promise.resolve().then(() => __importStar(require('./leadAssignmentService')));
                const { computeLeadScore } = await Promise.resolve().then(() => __importStar(require('./leadScoringService')));
                const assignment = await autoAssignLead({ tenantId: resolvedTenantId || null });
                const initScore = computeLeadScore({ status: 'interested', interestLevel: 'hot', phone: normPhone || null });
                lead = await lead_model_1.default.create({
                    fullName: normPhone ? `WhatsApp Lead (${normPhone.slice(-4)})` : 'WhatsApp Lead',
                    phone: normPhone || null,
                    whatsappLid: lidJid || null,
                    source: 'whatsapp',
                    status: 'interested',
                    interestLevel: 'hot',
                    assignedTo: assignment.assignedTo,
                    assignedBy: assignment.assignedBy,
                    assignedAt: assignment.assignedAt,
                    leadScore: initScore.score,
                    scoreFactors: initScore.factors,
                    tenantId: resolvedTenantId ? new mongoose_1.default.Types.ObjectId(resolvedTenantId) : null,
                });
                if (resolvedTenantId) {
                    Promise.resolve().then(() => __importStar(require("./tenantLimitService"))).then(({ checkAndSendLeadLimitNotification }) => {
                        checkAndSendLeadLimitNotification(resolvedTenantId).catch(() => { });
                    }).catch(() => { });
                }
            }
            // 🎯 GUARANTEED IMMEDIATE HOT UPGRADE + Backfill real phone / whatsappLid if missing
            const leadSetUpdates = {
                interestLevel: 'hot',
                status: 'interested',
                updatedAt: new Date(),
            };
            if (lidJid && !lead.whatsappLid) {
                leadSetUpdates.whatsappLid = lidJid;
            }
            if (normPhone && !lead.phone) {
                leadSetUpdates.phone = normPhone;
                if (!lead.fullName || lead.fullName === 'WhatsApp Lead') {
                    leadSetUpdates.fullName = `WhatsApp Lead (${normPhone.slice(-4)})`;
                }
            }
            lead = (await lead_model_1.default.findByIdAndUpdate(lead._id, { $set: leadSetUpdates }, { new: true })) || lead;
            // Ensure ConversationState is in free conversational mode (currentStep: 'completed')
            await conversationState_model_1.default.findOneAndUpdate({ $or: [{ phone: chatKey }, ...(lidJid ? [{ whatsappLid: lidJid }] : []), { leadId: lead._id }] }, {
                $set: {
                    phone: chatKey,
                    ...(lidJid ? { whatsappLid: lidJid } : {}),
                    deliveryStatus: 'replied',
                    lastMessageFromUser: text,
                    lastMessageAt: new Date(),
                    lastActiveAt: new Date(),
                    currentStep: 'completed',
                },
                $inc: { attemptCount: 1 },
                $setOnInsert: { startedAt: new Date() },
            }, { upsert: true, new: true }).catch(() => { });
            // ── Per-Phone 3-Second Debounce Protection ──
            if (processingPhones.has(chatKey)) {
                console.log(`[Chatbot] Already processing reply for ${chatKey}. Buffering message...`);
            }
            const existing = debounceMap.get(chatKey);
            if (existing) {
                clearTimeout(existing.timer);
                if (text)
                    existing.texts.push(text);
                existing.timer = setTimeout(async () => {
                    const entry = debounceMap.get(chatKey);
                    debounceMap.delete(chatKey);
                    if (!entry || entry.texts.length === 0)
                        return;
                    processingPhones.add(chatKey);
                    try {
                        const combinedText = entry.texts.join('. ');
                        await handleUserInteraction(chatKey, combinedText, entry.lead);
                    }
                    catch (err) {
                        console.error('[Chatbot] Error processing debounced interaction:', err.message || err);
                    }
                    finally {
                        processingPhones.delete(chatKey);
                    }
                }, 3000);
            }
            else {
                const texts = text ? [text] : [];
                const timer = setTimeout(async () => {
                    const entry = debounceMap.get(chatKey);
                    debounceMap.delete(chatKey);
                    if (!entry || entry.texts.length === 0)
                        return;
                    processingPhones.add(chatKey);
                    try {
                        const combinedText = entry.texts.join('. ');
                        await handleUserInteraction(chatKey, combinedText, entry.lead);
                    }
                    catch (err) {
                        console.error('[Chatbot] Error processing debounced interaction:', err.message || err);
                    }
                    finally {
                        processingPhones.delete(chatKey);
                    }
                }, 3000);
                debounceMap.set(chatKey, { texts, timer, lead, phone: chatKey });
            }
        }
        catch (err) {
            console.error('[Chatbot] Error handling incoming user message:', err.message || err);
        }
    });
}
//# sourceMappingURL=chatbotService.js.map