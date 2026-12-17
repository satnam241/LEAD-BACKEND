"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.computeLeadScore = computeLeadScore;
exports.recalculateAndSaveLeadScore = recalculateAndSaveLeadScore;
const lead_model_1 = __importDefault(require("../models/lead.model"));
/**
 * Deterministic 0-100 Dynamic Lead Score engine based on buyer intent,
 * profile completeness, pipeline progression, and WhatsApp/AI engagement.
 */
function computeLeadScore(lead, signals = {}) {
    let score = 0;
    const factors = [];
    const status = String(lead?.status || 'new').toLowerCase();
    const interest = String(lead?.interestLevel || '').toLowerCase();
    const followUpMsg = String(lead?.followUp?.message || '');
    const hasActiveFollowUp = Boolean(lead?.followUp?.active && lead?.followUp?.overdueStatus !== 'resolved');
    const isSiteVisit = Boolean(signals.siteVisitBooked) ||
        status === 'visitor' ||
        (hasActiveFollowUp && /site\s*visit/i.test(followUpMsg));
    // 1. Temperature / Interest Level
    if (interest === 'hot') {
        score += 30;
        factors.push('🔥 Hot Interest (+30)');
    }
    else if (interest === 'warm') {
        score += 18;
        factors.push('🌤️ Warm Interest (+18)');
    }
    else if (interest === 'cold') {
        score += 5;
        factors.push('❄️ Cold Lead (+5)');
    }
    // 2. Site Visit or Active Follow-up
    if (isSiteVisit) {
        score += 25;
        factors.push('🏠 Site Visit Booked (+25)');
    }
    else if (hasActiveFollowUp) {
        score += 12;
        factors.push('📅 Active Follow-up (+12)');
    }
    // 3. Budget & Purchase Timeline
    const hasBudget = Boolean((lead?.whatIsYourBudget && String(lead.whatIsYourBudget).trim()) ||
        lead?.extraFields?.budgetRaw);
    if (hasBudget) {
        score += 15;
        factors.push('💰 Budget Shared (+15)');
    }
    const hasTimeline = Boolean(lead?.whenAreYouPlanningToPurchase && String(lead.whenAreYouPlanningToPurchase).trim());
    if (hasTimeline) {
        score += 10;
        factors.push('⏱️ Timeline Known (+10)');
    }
    // 4. Pipeline Stage
    if (status === 'closed') {
        score += 20;
        factors.push('✅ Deal Closed (+20)');
    }
    else if (status === 'negotiation') {
        score += 15;
        factors.push('🤝 In Negotiation (+15)');
    }
    else if (status === 'interested') {
        score += 10;
        factors.push('⭐ Interested Stage (+10)');
    }
    else if (status === 'contacted') {
        score += 5;
        factors.push('📞 Contacted (+5)');
    }
    else if (status === 'lost') {
        score -= 30;
        factors.push('❌ Marked Lost (-30)');
    }
    // 5. Verification & Contactability
    if (lead?.phoneVerified) {
        score += 5;
        factors.push('✓ Verified Phone (+5)');
    }
    else if (lead?.phone) {
        score += 3;
        factors.push('📱 Phone Available (+3)');
    }
    // 6. Real-time AI / WhatsApp Engagement Signals
    if (signals.mediaRequested) {
        score += 10;
        factors.push('📑 Brochure/Media Requested (+10)');
    }
    if (signals.callbackRequested) {
        score += 12;
        factors.push('📲 Callback Requested (+12)');
    }
    if ((signals.messageCount || 0) >= 3) {
        score += 8;
        factors.push('💬 High Chat Engagement (+8)');
    }
    const clamped = Math.max(0, Math.min(100, Math.round(score)));
    return { score: clamped, factors };
}
async function recalculateAndSaveLeadScore(leadId, signals = {}) {
    if (!leadId)
        return null;
    try {
        const lead = await lead_model_1.default.findById(leadId).lean();
        if (!lead)
            return null;
        const { score, factors } = computeLeadScore(lead, signals);
        await lead_model_1.default.findByIdAndUpdate(leadId, {
            $set: {
                leadScore: score,
                scoreFactors: factors,
            },
        });
        return { score, factors };
    }
    catch (err) {
        console.warn('[LeadScoring] Warning:', err?.message || err);
        return null;
    }
}
//# sourceMappingURL=leadScoringService.js.map