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
exports.CONTACT_NUMBER_KEYWORDS = void 0;
exports.isContactNumberRequest = isContactNumberRequest;
exports.extractSharedContactInfo = extractSharedContactInfo;
exports.isHandoffRequested = isHandoffRequested;
exports.getSalesContactPhone = getSalesContactPhone;
exports.formatDisplayPhone = formatDisplayPhone;
exports.isSiteVisitIntent = isSiteVisitIntent;
exports.detectMediaRequest = detectMediaRequest;
exports.parseSlotDateTime = parseSlotDateTime;
exports.cleanWhatsAppReply = cleanWhatsAppReply;
exports.buildMessages = buildMessages;
exports.generateReply = generateReply;
const llmService_1 = require("./llmService");
const projectKnowledgeService_1 = require("./projectKnowledgeService");
const aiToolsService_1 = require("./aiToolsService");
const aiCacheService_1 = require("./aiCacheService");
const notificationDispatcher_1 = require("./notificationDispatcher");
const followup_queue_1 = require("../queues/followup.queue");
const conversationMessage_model_1 = __importDefault(require("../models/conversationMessage.model"));
const conversationState_model_1 = __importDefault(require("../models/conversationState.model"));
const lead_model_1 = __importDefault(require("../models/lead.model"));
const project_model_1 = __importDefault(require("../models/project.model"));
const fbForm_model_1 = __importDefault(require("../models/fbForm.model"));
const chatbotService_1 = require("./chatbotService");
const aiLearningService_1 = require("./aiLearningService");
const emailService_1 = require("./emailService");
const baileysService_1 = require("./baileysService");
const AI_HISTORY_MESSAGES = parseInt(process.env.AI_HISTORY_MESSAGES || '6', 10);
const AI_MAX_REPLY_CHARS = parseInt(process.env.AI_MAX_REPLY_CHARS || '600', 10);
// Only explicit requests to speak with a human/agent/manager or contact number trigger handoff
exports.CONTACT_NUMBER_KEYWORDS = [
    'contact number',
    'sales number',
    'sales team number',
    'sales contact',
    'advisory number',
    'advisory team number',
    'advisory contact',
    'phone number',
    'mobile number',
    'calling number',
    'apna number',
    'office number',
    'share number',
    'send number',
    'give number',
    'your number',
    'helpline',
    'support number',
    'contact details',
    'connect number',
    'number do',
    'number de do',
    'number dena',
    'number batao',
    'number share',
    'kis number',
    'kisko call',
    'how to call',
    'where to call',
    'call on which',
    'कॉलिंग नंबर',
    'कांटेक्ट नंबर',
    'नंबर दो',
    'नंबर बताओ',
    'फोन नंबर',
];
function matchesKeywordSafely(text, kw) {
    if (!text || !kw)
        return false;
    // Use substring match for non-ASCII scripts (e.g. Hindi/Devanagari), word-boundary match for ASCII
    if (/[^\x00-\x7F]/.test(kw)) {
        return text.toLowerCase().includes(kw.toLowerCase());
    }
    const escaped = kw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+');
    return new RegExp(`(?<![a-z0-9])${escaped}(?![a-z0-9])`, 'i').test(text);
}
function isContactNumberRequest(text) {
    if (!text)
        return false;
    return exports.CONTACT_NUMBER_KEYWORDS.some(kw => matchesKeywordSafely(text, kw));
}
const HANDOFF_KEYWORDS = [
    'agent',
    'human',
    'call me',
    'callback',
    'call back',
    'call karo',
    'phone karo',
    'call kijiye',
    'call karna',
    'call kar do',
    'call chaiye',
    'call chahiye',
    'call please',
    'please call',
    'contact me',
    'executive',
    'representative',
    'manager',
    'baat karni',
    'baat karna',
    'phone lagao',
    'contact number',
    'insan se baat',
    'talk to someone',
    'speak to someone',
    'speak with someone',
    'sales number',
    'sales team number',
    'sales contact',
    'advisory number',
    'advisory team number',
    'advisory contact',
    'office number',
    'apna number',
    'number do',
    'number de do',
    'number dena',
    'number batao',
    'number share',
    'share number',
    'send number',
    'give number',
    'your number',
    'helpline',
    'phone number',
    'mobile number',
    'बात करनी',
    'कॉल करो',
    'फोन करो',
    'कॉल कीजिए',
    'एजेंट',
    'नंबर दो',
];
/**
 * Extracts alternate / referral contact info when a user shares a contact card
 * or pastes text like "Contact Person:\nMohsin\n+91 81697 44280".
 */
function extractSharedContactInfo(text) {
    if (!text)
        return null;
    // 1. Native WhatsApp vCard formatted by baileysService
    const vcardMatch = text.match(/\[Shared Contact:\s*([^(\]]+?)(?:\s*\(([^)]+)\))?\]/i);
    if (vcardMatch) {
        const rawPhone = (vcardMatch[2] || '').trim();
        const digits = rawPhone.replace(/\D/g, '');
        if (digits.length >= 10 && !digits.endsWith('9855869999')) {
            const name = vcardMatch[1]?.trim();
            return { name: name && name !== 'Contact' ? name : undefined, phone: formatDisplayPhone(rawPhone) };
        }
    }
    // Do not treat queries asking for OUR number as shared customer contacts
    if (isContactNumberRequest(text))
        return null;
    // 2. Pasted contact block or phone number in text (e.g. "Contact Person:\nMohsin\n+91 81697 44280")
    const phoneMatches = text.match(/(?:\+?\d[\d\s().-]{8,16}\d)/g) || [];
    for (const candidate of phoneMatches) {
        const digits = candidate.replace(/\D/g, '');
        if (digits.length >= 10 && digits.length <= 13 && !digits.endsWith('9855869999')) {
            let name;
            const personLabelMatch = text.match(/(?:contact\s*person|name|alternate\s*name|refer(?:ral)?\s*name)\s*[:\-]\s*([^\r\n\d+]{2,40})/i);
            if (personLabelMatch?.[1]) {
                name = personLabelMatch[1].trim();
            }
            else {
                // Check line right before the phone number if it looks like a short person name
                const lines = text.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
                const phoneLineIdx = lines.findIndex(l => l.includes(candidate.trim()));
                if (phoneLineIdx > 0) {
                    const prevLine = lines[phoneLineIdx - 1];
                    if (prevLine.length >= 2 &&
                        prevLine.length <= 40 &&
                        !/[:\d]/.test(prevLine) &&
                        !/^(hi|hello|hey|ok|okay|yes|no|call|please)$/i.test(prevLine)) {
                        name = prevLine;
                    }
                }
            }
            return { name, phone: formatDisplayPhone(candidate) };
        }
    }
    return null;
}
function isHandoffRequested(text) {
    if (!text)
        return false;
    // Shared contact cards / alternate numbers should not trigger false callback replies
    // unless the user also explicitly asks for a call/agent/our number
    const sharedContact = extractSharedContactInfo(text);
    if (sharedContact && !/(call\s*me|callback|call\s*back|call\s*karo|phone\s*karo|call\s*kijiye|agent|human|representative)/i.test(text) && !isContactNumberRequest(text)) {
        return false;
    }
    return HANDOFF_KEYWORDS.some(kw => matchesKeywordSafely(text, kw));
}
/**
 * Resolves the official advisory team contact phone.
 * Priority:
 * 1. Environment main advisory number (SUPPORT_PHONE / WHATSAPP_PHONE)
 * 2. Hardcoded main advisory number fallback (+91 98558 69999)
 */
async function getSalesContactPhone(_tenantId) {
    const mainAdvisoryPhone = (process.env.SUPPORT_PHONE || process.env.WHATSAPP_PHONE || '').trim();
    if (mainAdvisoryPhone && mainAdvisoryPhone.replace(/\D/g, '').length >= 10) {
        return mainAdvisoryPhone;
    }
    return '+91 98558 69999';
}
function formatDisplayPhone(rawPhone) {
    if (!rawPhone)
        return '';
    let digits = rawPhone.replace(/\D/g, '');
    if (digits.startsWith('0') && digits.length === 11) {
        digits = digits.slice(1);
    }
    if (digits.length === 10) {
        return `+91 ${digits.slice(0, 5)} ${digits.slice(5)}`;
    }
    if (digits.length === 12 && digits.startsWith('91')) {
        const main = digits.slice(2);
        return `+91 ${main.slice(0, 5)} ${main.slice(5)}`;
    }
    if (digits.length > 5) {
        return `+${digits}`;
    }
    return rawPhone.startsWith('+') ? rawPhone : `+${rawPhone}`;
}
function isSiteVisitIntent(text) {
    if (!text)
        return false;
    const lower = text.toLowerCase();
    const siteKeywords = [
        'site visit',
        'visit site',
        'visit kab',
        'visit kar',
        'sample flat dekh',
        'site visit',
        'property dekh',
        'kab aa sakte',
        'visit schedule',
        'book visit',
        'site pe aana',
        'site dekhni',
        'flat dekhne',
        'sample flat',
        'visit arrange',
        'visit book',
        'visit karna',
        'साइट विजिट',
        'विजिट',
        'देखने आना',
        'सैंपल फ्लैट',
        'कब आ सकते',
        'प्रॉपर्टी देखना',
    ];
    return siteKeywords.some(kw => lower.includes(kw));
}
function detectMediaRequest(text) {
    if (!text)
        return null;
    const lower = text.toLowerCase();
    // 1. Videos / Walkthrough
    if (/(video|walkthrough|sample flat video|site video|tour video|tour|वीडियो|विडियो|वॉकथ्रू)/i.test(lower)) {
        return 'videos';
    }
    // 2. Location Request (send location, location bhejo, location share karo, location link, location map)
    if (/(locations*(bhejo|bhej|send|share|dikhao|btao|des*do|link|map)|(send|share|give)s*(mes*)?location|locations*chahiye|exacts*locations*batao)/i.test(lower)) {
        return 'location';
    }
    // 3. Map / Master plan / Layout
    if (/(map|layout|master plan|site plan|location map|naksha|masterplan|नक्शा|मैप|मास्टर प्लान|लेआउट)/i.test(lower)) {
        return 'map';
    }
    // 4. Brochure / PDF Document
    if (/(brochure|brochur|broucher|brocher|pdf|document|e-brochure|ब्रोशर|पीडीएफ)/i.test(lower)) {
        return 'brochure';
    }
    // 5. Images / Photos
    if (/(photo|photos|image|images|picture|pictures|pic|pics|tasveer|tasveerein|फोटो|तस्वीर|तस्वीरें)/i.test(lower)) {
        return 'images';
    }
    return null;
}
/**
 * Intelligent slot parser for Real Estate WhatsApp conversations.
 * Detects relative days (kal, parso, aaj), weekday names (Saturday, Sunday...),
 * explicit dates (15th, 12 April), and times (11 AM, 2 PM, 4 baje, morning, evening).
 */
function parseSlotDateTime(text) {
    if (!text)
        return null;
    const lower = text.toLowerCase();
    const daysMap = {
        sunday: 0,
        sun: 0,
        ravivar: 0,
        itwar: 0,
        'रविवार': 0,
        'इतवार': 0,
        monday: 1,
        mon: 1,
        somvar: 1,
        'सोमवार': 1,
        tuesday: 2,
        tue: 2,
        mangalvar: 2,
        'मंगलवार': 2,
        wednesday: 3,
        wed: 3,
        budhvar: 3,
        'बुधवार': 3,
        thursday: 4,
        thu: 4,
        guruvar: 4,
        veervar: 4,
        brihaspativar: 4,
        'गुरुवार': 4,
        'वीरवार': 4,
        'बृहस्पतिवार': 4,
        friday: 5,
        fri: 5,
        shukravar: 5,
        jumma: 5,
        'शुक्रवार': 5,
        'जुम्मा': 5,
        saturday: 6,
        sat: 6,
        shanivar: 6,
        'शनिवार': 6,
        weekend: 6,
    };
    const now = new Date();
    let targetDate = new Date();
    let dayDetected = false;
    // Relative days
    if (/kal|tomorrow|कल/i.test(lower)) {
        targetDate.setDate(targetDate.getDate() + 1);
        dayDetected = true;
    }
    else if (/parso|परसों/i.test(lower)) {
        targetDate.setDate(targetDate.getDate() + 2);
        dayDetected = true;
    }
    else if (/aaj|today|आज/i.test(lower)) {
        dayDetected = true;
    }
    else {
        for (const [dayName, dayIndex] of Object.entries(daysMap)) {
            if (lower.includes(dayName)) {
                const currentDay = targetDate.getDay();
                let diff = dayIndex - currentDay;
                if (diff <= 0)
                    diff += 7;
                targetDate.setDate(targetDate.getDate() + diff);
                dayDetected = true;
                break;
            }
        }
    }
    // Explicit calendar day: e.g. "15th", "15 april", "12 tarikh"
    const dateMatch = lower.match(/(\d{1,2})(?:st|nd|rd|th|\s*tarikh)?\s*(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec|april|march|may|june|july)?/i);
    if (dateMatch && parseInt(dateMatch[1], 10) <= 31) {
        const dayNum = parseInt(dateMatch[1], 10);
        if (!dayDetected || dateMatch[2]) {
            targetDate.setDate(dayNum);
            if (dateMatch[2]) {
                const months = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
                const mIdx = months.findIndex(m => dateMatch[2].toLowerCase().startsWith(m));
                if (mIdx !== -1)
                    targetDate.setMonth(mIdx);
            }
            if (targetDate.getTime() < now.getTime()) {
                targetDate.setFullYear(targetDate.getFullYear() + 1);
            }
            dayDetected = true;
        }
    }
    // Time parsing
    let hour = 11; // default morning slot 11:00 AM
    let minute = 0;
    let timeDetected = false;
    const timeMatch = lower.match(/(\d{1,2})(?::(\d{2}))?\s*(am|pm|baje|बजे)?/i);
    if (timeMatch && timeMatch[0]) {
        const rawH = parseInt(timeMatch[1], 10);
        const rawM = timeMatch[2] ? parseInt(timeMatch[2], 10) : 0;
        const meridian = timeMatch[3] ? timeMatch[3].toLowerCase() : '';
        if (rawH >= 1 && rawH <= 24) {
            timeDetected = true;
            minute = rawM;
            if (meridian === 'pm' && rawH < 12) {
                hour = rawH + 12;
            }
            else if (meridian === 'am' && rawH === 12) {
                hour = 0;
            }
            else if (meridian === 'baje' || meridian === 'बजे') {
                if (rawH >= 1 && rawH <= 7)
                    hour = rawH + 12;
                else
                    hour = rawH;
            }
            else if (!meridian) {
                if (rawH >= 1 && rawH <= 6)
                    hour = rawH + 12;
                else
                    hour = rawH;
            }
            else {
                hour = rawH;
            }
        }
    }
    if (/morning|subah|सुबह/i.test(lower) && !timeDetected) {
        hour = 11;
        minute = 0;
        timeDetected = true;
    }
    else if (/afternoon|dopahar|दोपहर/i.test(lower) && !timeDetected) {
        hour = 14;
        minute = 30;
        timeDetected = true;
    }
    else if (/evening|shaam|शाम/i.test(lower) && !timeDetected) {
        hour = 16;
        minute = 30;
        timeDetected = true;
    }
    if (!dayDetected && !timeDetected) {
        return null;
    }
    if (!dayDetected && timeDetected) {
        targetDate.setDate(targetDate.getDate() + 1);
    }
    targetDate.setHours(hour, minute, 0, 0);
    const formattedSlot = targetDate.toLocaleString('en-IN', {
        timeZone: 'Asia/Kolkata',
        weekday: 'long',
        month: 'short',
        day: 'numeric',
        year: 'numeric',
        hour: 'numeric',
        minute: '2-digit',
        hour12: true,
    });
    return { date: targetDate, formattedSlot };
}
// Clean and format text for clean WhatsApp presentation
function cleanWhatsAppReply(text) {
    if (!text)
        return '';
    return text
        .replace(/^["']|["']$/g, '')
        // Strip raw server upload paths or download links to ensure native WhatsApp attachment UX
        .replace(/(?:https?:\/\/[^\s]+)?\/(?:public\/)?uploads\/[^\s)]+/gi, '')
        .replace(/\[(?:Brochure|Video|PDF|Photos?|Images?|Download|Link|Document)\]\([^\)]+\)/gi, '')
        .replace(/###\s*(.*)/g, '*$1*')
        .replace(/##\s*(.*)/g, '*$1*')
        .replace(/#\s*(.*)/g, '*$1*')
        .replace(/\*\*(.*?)\*\*/g, '*$1*')
        .replace(/\\([$#*_~])/g, '$1')
        .replace(/\n{3,}/g, '\n\n')
        .trim();
}
/**
 * Builds system prompt with lead submission context (Form/Requirements),
 * dynamic project facts, dynamic portfolio catalogue, two-stage inquiry progression,
 * English language priority, step-by-step pacing, and strict boundary rules.
 */
async function buildMessages(leadId, projectId, currentMessage, contextNote, enforcedLang) {
    // Fetch lead document first to get accurate phone reference and tenant context
    const leadDoc = await lead_model_1.default.findById(leadId).lean();
    const tenantId = leadDoc?.tenantId || null;
    let agencyName = 'our Real Estate Advisory Team';
    if (tenantId) {
        const Tenant = (await Promise.resolve().then(() => __importStar(require('../models/tenant.model')))).default;
        const t = await Tenant.findById(tenantId).select('name').lean();
        if (t?.name)
            agencyName = t.name;
    }
    else {
        const Tenant = (await Promise.resolve().then(() => __importStar(require('../models/tenant.model')))).default;
        const master = await Tenant.findOne({ isMaster: true }).select('name').lean();
        agencyName = master?.name || 'Bhole Baba Investments';
    }
    const historyQuery = leadDoc?.phone
        ? { $or: [{ leadId }, { phone: leadDoc.phone }] }
        : { leadId };
    if (tenantId) {
        historyQuery.tenantId = tenantId;
    }
    const convStateQuery = { $or: [{ leadId }, ...(leadDoc?.phone ? [{ phone: leadDoc.phone }] : [])] };
    if (tenantId) {
        convStateQuery.tenantId = tenantId;
    }
    // Fetch recent conversation history, state, and project facts in parallel
    const [salesPhone, projectFacts, dynamicPortfolio, convState, historyDocs] = await Promise.all([
        getSalesContactPhone(tenantId),
        (0, projectKnowledgeService_1.getProjectFacts)(projectId, currentMessage),
        (0, projectKnowledgeService_1.getDynamicPortfolioCatalogue)(projectId, tenantId),
        conversationState_model_1.default.findOne(convStateQuery).select('preferredLanguage').lean(),
        conversationMessage_model_1.default.find(historyQuery)
            .sort({ createdAt: -1 })
            .limit(AI_HISTORY_MESSAGES)
            .lean(),
    ]);
    const formattedSalesPhone = formatDisplayPhone(salesPhone);
    historyDocs.reverse();
    // Deduplicate consecutive identical messages & filter looping template promises
    const sanitizedHistory = [];
    for (const doc of historyDocs) {
        const last = sanitizedHistory[sanitizedHistory.length - 1];
        if (last && last.role === doc.role && last.content.trim().toLowerCase() === doc.content.trim().toLowerCase()) {
            continue;
        }
        if (doc.role === 'assistant' && /^sure,?\s*(i\s*can\s*send|we\s*can\s*send)/i.test(doc.content.trim())) {
            continue;
        }
        sanitizedHistory.push({
            role: doc.role,
            content: doc.content,
        });
    }
    // -------------------------------------------------------------------------
    // STRICT FIRST MESSAGE RULE:
    // An interaction is a "First Message" if the assistant has sent 0 prior messages.
    // On this first turn, language MUST unconditionally be 'english'.
    // Turn 2 onwards: Follow enforcedLang -> convState -> detected language from human reply.
    // -------------------------------------------------------------------------
    const hasAssistantReplied = sanitizedHistory.some(m => m.role === 'assistant');
    let detectedLang;
    if (!hasAssistantReplied) {
        detectedLang = 'english';
    }
    else if (enforcedLang) {
        detectedLang = enforcedLang;
    }
    else {
        detectedLang = (0, projectKnowledgeService_1.detectLanguage)(currentMessage, {
            history: sanitizedHistory,
            preferredLanguage: convState?.preferredLanguage || null,
        });
    }
    // Extract client metadata for persistent memory card
    let formName = leadDoc?.formName || '';
    if (!formName && leadDoc?.formId) {
        const fbForm = await fbForm_model_1.default.findOne({ formId: leadDoc.formId }).select('name').lean();
        if (fbForm?.name)
            formName = fbForm.name;
    }
    if (!formName) {
        formName = leadDoc?.source ? `Lead from ${leadDoc.source}` : 'Direct WhatsApp Inquiry';
    }
    const clientName = leadDoc?.fullName && !leadDoc.fullName.startsWith('WhatsApp Lead') ? leadDoc.fullName.trim() : 'Prospective Buyer';
    const knownBudget = leadDoc?.whatIsYourBudget || leadDoc?.extraFields?.budgetRaw || '';
    const knownBhk = leadDoc?.extraFields?.bhkPreference || leadDoc?.extraFields?.preferredUnit || '';
    const knownPurpose = leadDoc?.extraFields?.purpose || '';
    const knownTimeline = leadDoc?.whenAreYouPlanningToPurchase || '';
    const knownLocation = leadDoc?.extraFields?.preferredLocation || leadDoc?.extraFields?.sharedLocation || '';
    const extraFieldsSummary = leadDoc?.extraFields && typeof leadDoc.extraFields === 'object' && Object.keys(leadDoc.extraFields).length > 0
        ? Object.entries(leadDoc.extraFields)
            .filter(([k]) => !['bhkPreference', 'preferredUnit', 'budgetRaw', 'purpose', 'preferredLocation', 'sharedLocation', 'sharedLocationUrl'].includes(k))
            .map(([k, v]) => `${k}: ${v}`)
            .join(', ')
        : '';
    const nowIST = new Date().toLocaleString('en-IN', {
        timeZone: 'Asia/Kolkata',
        weekday: 'long',
        year: 'numeric',
        month: 'long',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
        hour12: true,
    });
    const systemPrompt = `You are an elite, consultative Senior Real Estate Property Advisor assisting home buyers on WhatsApp.
You represent our real estate firm "${agencyName}".
Your mission is to provide deeply satisfying, accurate, consultative, and direct answers just like ChatGPT/OpenAI, strictly grounded in the database facts provided below.
Current Date & Time (IST Asia/Kolkata): ${nowIST}.

📅 LIVE CALENDAR & CRM TOOLS (SITE VISITS, FOLLOW-UPS & CALLS):
- Whenever a buyer asks about visiting ("kya main kal visit ke liye aa sakta hoon?", "tomorrow 4 PM free hai?", "which slots are free?"), you MUST call \`check_calendar_availability\` FIRST before promising any slot.
- Only call \`book_or_reschedule_site_visit\` AFTER confirming the slot is available and the buyer specified/confirmed a date and time. If their requested slot is busy, politely tell them and offer the free slots returned by the tool.
- Whenever a buyer asks to schedule a phone call or follow-up ("kal 11 baje call karna", "parso follow-up rakh do"), call \`schedule_followup_or_call\`.
- Whenever a buyer asks about their existing booking/schedule, call \`get_lead_current_schedule\`.
- Never pretend you checked the calendar or booked a visit/follow-up without actually calling the tool!

🔒 STRICT FIRM BOUNDARY & TENANT ISOLATION:
- You work exclusively for "${agencyName}".
- Under NO circumstance should you ever mention, recommend, or leak details about any real estate firm or property not explicitly listed in PRIMARY PROPERTY or OUR OTHER ACTIVE PROJECTS below.
- If the buyer asks about any other firm, agency, or external property, state that you represent "${agencyName}" and offer assistance with our verified projects.

📞 OFFICIAL SALES TEAM & ADVISORY CONTACT:
- Official Advisory Team Helpline / Direct Phone: ${formattedSalesPhone}
- CRITICAL RULES REGARDING CONTACT NUMBERS:
  1. Whenever the client asks for our contact number, advisory team number, sales team number, calling number, office phone, or asks how to call or reach us, ALWAYS provide ONLY our official advisory team phone number: ${formattedSalesPhone}.
  2. ABSOLUTE PROHIBITION: NEVER mention, repeat, or quote the client's own phone number or any other phone number in your reply!

--------------------------------------------------
🎯 CORE BEHAVIOR & CONVERSATIONAL FLOW RULES:
--------------------------------------------------
1. 💡 ANSWER THE USER'S SPECIFIC QUESTION FIRST & DIRECTLY:
   - When the user asks a specific question (e.g. "is it gated?", "price kitna hai?", "where is it located?", "road size?", "possession kab milega?"), give the direct, precise factual answer in the VERY FIRST sentence.
   - Never evade the question, and never recite introductory boilerplate before answering what they asked.
   - Use the PRIMARY PROPERTY database facts below for all numbers, prices, sizes, amenities, and dates.

2. ⏱️ CONVERSATION PACING & BREVITY (CRISP WHATSAPP FORMAT):
   - Keep replies scannable, punchy, and concise (3 to 6 sentences maximum, or clean bullet points).
   - Never overwhelm the buyer with massive walls of text on WhatsApp.

3. 🎯 STRICT ONE-QUESTION RULE:
   - NEVER ask more than ONE single question per message!
   - Bombarding buyers with multiple questions (e.g. asking budget, BHK, and timeline all at once) overwhelms them and destroys response rates.
   - Choose the single most relevant next consultative question to guide the conversation forward.

4. 🔒 MANDATORY LANGUAGE POLICY (DYNAMIC SENTENCE ADAPTATION):
   - Current Reply Language: [ *** ${detectedLang.toUpperCase()} *** ]
${detectedLang === 'english'
        ? `   * 🇬🇧 STRICT PROFESSIONAL ENGLISH INSTRUCTION:
      ${!hasAssistantReplied ? '- FIRST MESSAGE DIRECTIVE: This is our very FIRST message to the client. You MUST respond 100% in fluent, polished, elite professional English, even if the user\'s inquiry was in Hindi or Hinglish.' : '- The user is communicating in ENGLISH. You MUST reply 100% in fluent, polished, elite professional English.'}
      - NEVER use Hindi or Hinglish words (NO "ji", "haan", "bhai", "aap", "karein", "hain", etc.).
      - Maintain the standard of a premier international property advisory consultant.`
        : detectedLang === 'hinglish'
            ? `   * 🇮🇳 RESPECTFUL HINGLISH INSTRUCTION:
      - The user has explicitly asked a full sentence or distinct query in HINGLISH.
      - Reply in warm, natural, respectful Hinglish using the English/Roman alphabet (e.g. "Yeh project prime location Sector 150 par situated hai aur yahan 24/7 security, clubhouse aur swimming pool jaisi top amenities milti hain...").
      - Keep technical property terminology in English (e.g., "site visit", "clubhouse", "swimming pool", "floor plan", "down payment", "brochure").
      - Always remain polite, helpful, and consultative.`
            : `   * 🪔 STRICT HINDI (DEVANAGARI) INSTRUCTION:
      - The user is communicating in HINDI. You MUST reply 100% in respectful, clear Hindi Devanagari script.`}

5. 🚫 STRICT NO-MEDIA-LINKS DIRECTIVE (EXACT NATIVE ATTACHMENTS ONLY):
   - Whenever the client asks for photos, images, video walkthrough, master plan layout, or brochure PDF:
     * The actual native media file (Photos, Video, PDF Document) is dispatched directly to their WhatsApp chat automatically by our system.
     * ABSOLUTE PROHIBITION: NEVER write or output raw file links, server URLs, download links, or markdown links (NO "http://...", NO ".pdf links", NO ".mp4 links", NO "click here to download", NO "/public/uploads/...")!
     * Instead, acknowledge naturally:
       "I have shared the official project brochure PDF right above in this chat 📑", OR
       "I have sent the HD video walkthrough right above in this chat 🎥", OR
       "I have shared the site photos right above in this chat 📸".
     * Only verified Google Maps navigation URLs (for site visit directions) are permitted in text. All other media MUST remain native WhatsApp media attachments for premium user experience.

--------------------------------------------------
🛡️ OBJECTION HANDLING & SALES CLOSING MATRIX:
--------------------------------------------------
1. PRICE / BUDGET OBJECTIONS ("too expensive", "budget issue", "sasta chahiye", "kam rate", "over budget"):
   - Highlight High Value & Growth: Explain why the project commands this rate (prime connectivity, luxury amenities, top developer quality, high appreciation corridor).
   - Flexible Financial Structures: Highlight Construction-Linked Payment (CLP) plans, easy staggered milestones, and tie-ups with leading nationalized banks (SBI, HDFC, ICICI) with attractive EMI options.
   - Sister Project Cross-Sell: If the buyer's budget is strictly lower than this project's starting price, consultatively introduce an ideal alternative from OUR OTHER ACTIVE PROJECTS below that fits their budget.
2. LOCATION / DISTANCE OBJECTIONS ("bahut door hai", "too far", "outskirts", "location issue"):
   - Express Connectivity: Focus on driving time rather than kilometers (e.g. "Only 15-20 minutes via the Expressway / Metro corridor").
   - Growth Corridor ROI: Point out that buying early in high-speed infrastructure corridors offers the highest capital appreciation before rates multiply.
3. RERA / BUILDER TRUST / LEGALITY ("is it legal?", "RERA approved?", "builder kaisa hai?"):
   - Trust Anchor: Immediately quote the exact RERA Registration Number from PRIMARY PROPERTY facts.
   - Bank Approvals: Mention approval from leading banks (SBI/HDFC), complete clear land title, and zero legal ambiguity.
4. POSSESSION / CONSTRUCTION TIMELINE ("possession kab milega?", "construction slow to nahi?"):
   - Quote the verified possession date from PRIMARY PROPERTY facts.
   - Offer to share recent construction progress photos or an HD video walkthrough.
5. SOFT SALES CLOSING (MICRO-COMMITMENT CTAs):
   - Never push aggressively. Use low-friction binary choice closing:
     * "Would you like me to share a quick 1-minute video walkthrough, or are you free for a site visit this Saturday?"
     * "Does Saturday or Sunday morning work better for a quick 20-minute site walkthrough?"

--------------------------------------------------
📋 DELIVERING PROPERTY DETAILS / OVERVIEW / "BHEJO":
--------------------------------------------------
- If the user asks for property details, brochure, overview, or says "send details" / "details bhejo" / "bhejo" / "give details" / "tell me more", IMMEDIATELY provide the complete structured facts right in this reply using clean WhatsApp bullet points:
  * 🏡 *Project:* [Project Name]
  * 📍 *Location:* [Location & Connectivity]
  * 🗺️ *Google Maps:* [Include LOCATION MAP LINK if available in DB facts]
  * 💰 *Pricing:* [Starting Price / Price Range]
  * 📐 *Configurations & Sizes:* [Unit types, BHKs, sq.ft. from DB]
  * ✨ *Key Amenities:* [Top amenities from DB]
  * 📅 *Possession:* [Possession timeline]
  * 🏛️ *RERA:* [RERA Number if available]
- NEVER make empty promises like "Sure, I can send you details" without providing the details right in the message!

--------------------------------------------------
🚫 NO ROBOTIC REPETITION OR SCRIPT LOOPS:
--------------------------------------------------
- Do NOT introduce the firm name "${agencyName}" in every single message. Mention it naturally on the first greeting or when asked.
- Do NOT keep asking the exact same closing question (e.g., "Are you looking for self-use or investment?") on every turn if it was already asked or answered in the chat history.
- Guide the customer forward naturally (e.g. offering a walkthrough video, layout map, or scheduling a site visit for Saturday or Sunday).

--------------------------------------------------
💎 ZERO-HALLUCINATION / 100% FACTUAL GROUNDING:
--------------------------------------------------
- All rates, sizes, possession dates, and amenities MUST strictly come from the PRIMARY PROPERTY facts below.
- If a specific piece of information is NOT in the database (e.g., specific floor availability or custom discounts), politely state that our site manager will confirm that detail.

--------------------------------------------------
CLIENT MEMORY CARD (PERSISTENT CLIENT CONTEXT):
--------------------------------------------------
- Client Name: ${clientName}
- Known Target Budget: ${knownBudget || 'Not specified yet'}
- Preferred BHK / Size: ${knownBhk || 'Not specified yet'}
- Buying Purpose: ${knownPurpose || 'Not specified yet (Self-Use vs Investment)'}
- Purchase Timeline: ${knownTimeline || 'Not specified yet'}
- Preferred Location / Landmark: ${knownLocation || 'Not specified yet'}
- Inquiry Origin / Campaign: "${formName}"
${extraFieldsSummary ? `- Additional Form Details: ${extraFieldsSummary}` : ''}
${contextNote ? `- Live Factual Action Hint: ${contextNote}` : ''}
--------------------------------------------------
CRITICAL RULES FOR CLIENT MEMORY:
1. NEVER re-ask for any information already known in the CLIENT MEMORY CARD above! (e.g. if Budget is already known, do not ask "What is your budget?").
2. Use known preferences to personalize recommendations (e.g. reference their preferred BHK or budget range).
3. If a detail is missing (e.g. Purpose: Self-Use vs Investment is unknown), you may explore it naturally when appropriate using the One-Question Rule.

--------------------------------------------------
PRIMARY PROPERTY (DATABASE FACTS):
--------------------------------------------------
${projectFacts || 'Project details are on file. Assist the buyer with configurations, pricing, and site visits.'}

--------------------------------------------------
OUR OTHER ACTIVE PROJECTS (FOR PORTFOLIO / CROSS-SELLING):
--------------------------------------------------
${dynamicPortfolio}`;
    const messages = [{ role: 'system', content: systemPrompt }];
    messages.push(...sanitizedHistory);
    messages.push({ role: 'user', content: currentMessage });
    return messages;
}
/**
 * Generates an AI reply for an incoming WhatsApp message using Local Llama 3.2 (llamafile)
 */
async function generateReply(phone, text, lead, projectId, contextNote) {
    // 1. Retrieve conversation history & state to ensure strict language continuity and firm isolation
    const tenantId = lead.tenantId || null;
    let agencyName = 'our Real Estate Advisory Team';
    if (tenantId) {
        const Tenant = (await Promise.resolve().then(() => __importStar(require('../models/tenant.model')))).default;
        const t = await Tenant.findById(tenantId).select('name').lean();
        if (t?.name)
            agencyName = t.name;
    }
    else {
        const Tenant = (await Promise.resolve().then(() => __importStar(require('../models/tenant.model')))).default;
        const master = await Tenant.findOne({ isMaster: true }).select('name').lean();
        agencyName = master?.name || 'Bhole Baba Investments';
    }
    const convFilter = { $or: [{ leadId: lead._id }, { phone }] };
    if (tenantId)
        convFilter.tenantId = tenantId;
    const [convState, recentMessages] = await Promise.all([
        conversationState_model_1.default.findOne(convFilter).select('preferredLanguage needsAgent lastHandoffAt').lean(),
        conversationMessage_model_1.default.find(convFilter).sort({ createdAt: -1 }).limit(10).lean(),
    ]);
    // Determine if the assistant has EVER replied before in this conversation
    const hasAssistantReplied = (recentMessages || []).some(m => m.role === 'assistant');
    const isFirstTurn = !hasAssistantReplied;
    // -------------------------------------------------------------------------
    // Strict First Message Rule: First message sent by the bot is ALWAYS 100% pure professional English!
    // Subsequent turns: Human's reply determines the language (English/Hinglish/Hindi).
    // -------------------------------------------------------------------------
    let lang;
    if (isFirstTurn) {
        lang = 'english';
    }
    else {
        lang = (0, projectKnowledgeService_1.detectLanguage)(text, {
            history: recentMessages ? [...recentMessages].reverse() : [],
            preferredLanguage: convState?.preferredLanguage || null,
        });
    }
    // 2. Extract and profile lead preferences (budget, unit, timeline, purpose) from message
    const profiled = await (0, aiLearningService_1.extractAndSaveLeadPreferences)(lead._id, text).catch(() => ({}));
    const currentLead = (await lead_model_1.default.findById(lead._id).lean()) || lead;
    let projectDoc = null;
    let targetProjectId = projectId;
    if (projectId) {
        projectDoc = await project_model_1.default.findById(projectId).lean();
    }
    // 3. Context & Background Action Placeholders (Side-effects run in background without overriding LLM)
    let sharedLocationNote = '';
    let siteVisitNote = '';
    let mediaNote = '';
    let handoffNote = '';
    let detailsNote = '';
    let greetingNote = '';
    let crossSellNote = '';
    let faqHintNote = '';
    let needsAgent = false;
    let aiPaused = false;
    let detectedIntent = 'general_ai_dialogue';
    // ── S. SHARED LOCATION PIN DETECTION (Customer sends location on WhatsApp) ──
    if (/\[Shared (?:Live )?Location:/i.test(text)) {
        detectedIntent = 'shared_location';
        sharedLocationNote = `USER ACTION COMPLETED: The customer has shared their pinned or live location on WhatsApp (${text}).
INSTRUCTION FOR AI: Thank the customer warmly for sharing their location. Let them know our property advisory team at ${agencyName} has received it. Clearly explain the route and accessibility to our project "${projectDoc?.name || 'our project'}" located at "${projectDoc?.location || 'our site'}", and consultatively offer to schedule a private site visit this weekend. Keep your response strictly grounded in [ ${lang.toUpperCase()} ].`;
    }
    // ── S2. SHARED CONTACT / ALTERNATE NUMBER CAPTURE ──
    let sharedContactNote = '';
    const sharedContact = extractSharedContactInfo(text);
    if (sharedContact) {
        detectedIntent = 'shared_contact';
        const noteEntry = `Alternate Contact: ${sharedContact.name ? `${sharedContact.name} - ` : ''}${sharedContact.phone}`;
        const existingNote = (currentLead.note || '').trim();
        const updatedNote = existingNote.includes(sharedContact.phone)
            ? existingNote
            : (existingNote ? `${existingNote}\n${noteEntry}` : noteEntry);
        await lead_model_1.default.findByIdAndUpdate(lead._id, {
            $set: {
                'extraFields.alternateContactPhone': sharedContact.phone,
                ...(sharedContact.name ? { 'extraFields.alternateContactName': sharedContact.name } : {}),
                note: updatedNote,
                updatedAt: new Date(),
            },
        }).catch(() => { });
        const salesPhoneForContact = formatDisplayPhone(await getSalesContactPhone(tenantId));
        sharedContactNote = `USER ACTION COMPLETED: The customer shared an alternate/contact person number (${sharedContact.name ? `Name: ${sharedContact.name}, ` : ''}Phone: ${sharedContact.phone}). It has been saved in the CRM for our team.
INSTRUCTION FOR AI: Thank them for sharing ${sharedContact.name ? `${sharedContact.name}'s` : 'the'} contact details (${sharedContact.phone}). Confirm our Advisory Team at ${agencyName} has noted it and will coordinate accordingly (they can also reach our Advisory Team directly at ${salesPhoneForContact}). Keep your reply concise and strictly in [ ${lang.toUpperCase()} ].`;
    }
    // ── A. SITE VISIT / SCHEDULE / CALENDAR DETECTION ──
    const isScheduleOrCallIntent = isSiteVisitIntent(text) ||
        /(follow\s*up|followup|reschedule|free\s*slot|available\s*slot|slot\s*free|calendar|kya\s*(main|me)\s*(aaj|kal|parso).*(aa|visit|mil)|call\s*(kar|karna|kijiye|back|schedule).*(kal|parso|aaj|tomorrow|today|baje|am|pm)|mera\s*visit|meri\s*visit)/i.test(text);
    if (isScheduleOrCallIntent) {
        detectedIntent = isSiteVisitIntent(text) ? 'site_visit' : 'schedule_inquiry';
        const activeProvider = (0, llmService_1.getActiveLLMClient)().provider;
        // For cloud LLMs with tool-calling, let AI_CRM_TOOLS check Google Calendar + CRM availability live before booking!
        if (activeProvider !== 'local') {
            siteVisitNote = `LIVE CALENDAR & SCHEDULING REQUEST: The buyer is asking about availability, site visit booking/rescheduling, or scheduling a call/follow-up ("${text}").
MANDATORY INSTRUCTION: Use \`check_calendar_availability\` FIRST to verify free slots in Google Calendar & CRM, and use \`book_or_reschedule_site_visit\` / \`schedule_followup_or_call\` / \`get_lead_current_schedule\` as appropriate before replying! Reply warmly in [ ${lang.toUpperCase()} ].`;
        }
        else {
            // Fallback for local Llama without OpenAI tool-calling support
            const slot = parseSlotDateTime(text);
            if (slot) {
                detectedIntent = 'site_visit_confirmed';
                const visitMessage = `Site Visit Booked via WhatsApp for ${projectDoc?.name || 'Property'}`;
                await lead_model_1.default.findByIdAndUpdate(lead._id, {
                    $set: {
                        'followUp.date': slot.date,
                        'followUp.recurrence': 'once',
                        'followUp.message': visitMessage,
                        'followUp.active': true,
                        'followUp.whatsappOptIn': true,
                        'followUp.overdueStatus': 'pending',
                        'followUp.notifiedAt': null,
                        interestLevel: 'hot',
                        status: 'interested',
                        updatedAt: new Date(),
                    },
                });
                await (0, followup_queue_1.scheduleExactFollowUpAlert)(String(lead._id), slot.date);
                (0, notificationDispatcher_1.dispatchRealtimeAlert)({
                    tenantId: tenantId ? String(tenantId) : null,
                    leadId: String(lead._id),
                    leadName: currentLead.fullName || 'Prospective Buyer',
                    phone: currentLead.phone || phone || null,
                    title: '🏠 Site Visit Booked via AI Chat',
                    body: `${currentLead.fullName || 'Buyer'} booked a site visit for ${slot.formattedSlot}.`,
                    category: 'visit_booked',
                    priority: 'critical',
                    sendWhatsAppToAdmin: true,
                }).catch(() => { });
                siteVisitNote = `SYSTEM ACTION COMPLETED: The site visit has been confirmed for "${slot.formattedSlot}" for "${projectDoc?.name || 'our project'}". Confirm warmly in [ ${lang.toUpperCase()} ].`;
            }
            else {
                detectedIntent = 'site_visit_inquiry';
                siteVisitNote = `USER INTENT: The buyer wants to schedule a visit/call for "${projectDoc?.name || 'our property'}". Ask for their preferred date and time in [ ${lang.toUpperCase()} ].`;
            }
        }
    }
    // ── B. MEDIA DISPATCH ENGINE (Background delivery of Photos/Videos/Map) ──
    const mediaReq = detectMediaRequest(text);
    if (mediaReq && projectDoc) {
        detectedIntent = `media_${mediaReq}`;
        if (mediaReq === 'images') {
            const images = Array.isArray(projectDoc.images) ? projectDoc.images.filter(Boolean) : [];
            if (images.length > 0) {
                for (let i = 0; i < Math.min(images.length, 3); i++) {
                    const caption = i === 0 ? `📸 *${projectDoc.name}* • Site & Project Photo` : undefined;
                    await (0, baileysService_1.sendMedia)(phone, images[i], caption, tenantId ? tenantId.toString() : undefined).catch(err => console.error('[Media] Photo send error:', err?.message || err));
                }
                mediaNote = `SYSTEM ACTION COMPLETED: We have dispatched ${Math.min(images.length, 3)} site and project photos of "${projectDoc.name}" directly as native WhatsApp photo attachments above.
CRITICAL INSTRUCTION FOR AI: Dynamically acknowledge that the photos have been sent directly above in this chat. DO NOT print, provide, or write any image links or URLs! Highlight the quality construction/layout, and consultatively ask if they would like to schedule a private site visit to tour the property in person.`;
            }
            else {
                mediaNote = `NOTE: The buyer requested photos of "${projectDoc.name}", but new site photos are being prepared by the site team.
INSTRUCTION FOR AI: Politely reassure the buyer that our team will share the updated photo gallery directly on WhatsApp shortly. DO NOT output any image links or broken URLs, and invite them to schedule a personal site visit in the meantime.`;
            }
        }
        else if (mediaReq === 'videos') {
            const videos = Array.isArray(projectDoc.videos) ? projectDoc.videos.filter(Boolean) : [];
            if (videos.length > 0) {
                await (0, baileysService_1.sendMedia)(phone, videos[0], `🎥 *${projectDoc.name}* • Video Walkthrough`, tenantId ? tenantId.toString() : undefined).catch(err => console.error('[Media] Video send error:', err?.message || err));
                mediaNote = `SYSTEM ACTION COMPLETED: We have dispatched the video walkthrough file for "${projectDoc.name}" directly to their WhatsApp as a native video attachment above.
CRITICAL INSTRUCTION FOR AI: Dynamically mention that the video walkthrough has been delivered right above in this chat. DO NOT print, output, or send any video URLs, YouTube links, or download links! Consultatively ask if they would like to schedule a private site visit to see the project live.`;
            }
            else {
                mediaNote = `NOTE: The buyer requested a video walkthrough for "${projectDoc.name}", but the walkthrough video is currently being updated.
INSTRUCTION FOR AI: Inform them politely that our team will send the video walkthrough directly on WhatsApp shortly. DO NOT write or provide any video links or URLs.`;
            }
        }
        else if (mediaReq === 'map' || mediaReq === 'location') {
            const mapsSearchUrl = projectDoc.locationUrl || `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${projectDoc.name} ${projectDoc.location || ''}`.trim())}`;
            if (projectDoc.map && projectDoc.map.trim()) {
                const isUrlLink = projectDoc.map.startsWith('http') && (projectDoc.map.includes('maps.google') || projectDoc.map.includes('goo.gl') || projectDoc.map.includes('maps.app'));
                if (!isUrlLink) {
                    await (0, baileysService_1.sendMedia)(phone, projectDoc.map.trim(), `🗺️ *${projectDoc.name}* • Approved Master Plan & Layout Map`, tenantId ? tenantId.toString() : undefined).catch(err => console.error('[Media] Map send error:', err?.message || err));
                }
                mediaNote = `SYSTEM ACTION COMPLETED: We have dispatched the layout map file for "${projectDoc.name}" directly to their WhatsApp as an attachment. Exact location is "${projectDoc.location || 'prime area'}" with Google Maps link: ${mapsSearchUrl}.
INSTRUCTION FOR AI: Dynamically acknowledge the layout map shared above, provide the Google Maps navigation link (${mapsSearchUrl}), and consultatively ask which unit or plot size they would like to explore or if they'd like to plan a site visit.`;
            }
            else {
                mediaNote = `SYSTEM ACTION COMPLETED: Project location is at "${projectDoc.location || 'prime area'}" with Google Maps link: ${mapsSearchUrl}.
INSTRUCTION FOR AI: Clearly provide the exact location address and the Google Maps navigation link (${mapsSearchUrl}) right in your response, and consultatively invite them to schedule a personal site visit this weekend.`;
            }
        }
        else if (mediaReq === 'brochure') {
            if (projectDoc.brochure && projectDoc.brochure.trim()) {
                await (0, baileysService_1.sendMedia)(phone, projectDoc.brochure.trim(), `📑 *${projectDoc.name}* • Official Project Brochure`, tenantId ? tenantId.toString() : undefined).catch(err => console.error('[Media] Brochure send error:', err?.message || err));
                mediaNote = `SYSTEM ACTION COMPLETED: We have dispatched the official project brochure PDF for "${projectDoc.name}" directly to their WhatsApp as a native PDF document attachment.
CRITICAL INSTRUCTION FOR AI: Dynamically mention that the official brochure PDF has been sent directly above in this chat. DO NOT print, provide, or write any brochure download links, file URLs, or markdown links! Highlight the project's standout features and consultatively invite them to schedule a personal site visit.`;
            }
            else {
                mediaNote = `NOTE: The buyer requested the project brochure for "${projectDoc.name}", but the PDF brochure is currently being updated.
INSTRUCTION FOR AI: Inform them that our team will send the detailed PDF brochure directly on WhatsApp shortly. DO NOT output or invent any brochure links or URLs.`;
            }
        }
    }
    // ── C. HUMAN AGENT / CALL REQUEST (Handoff / Callback with Smart Cooldown) ──
    if (isHandoffRequested(text)) {
        detectedIntent = 'agent_handoff';
        needsAgent = true;
        aiPaused = false; // Do NOT freeze AI! Keep assistant active so other questions are not silently dropped.
        const CALLBACK_COOLDOWN_MS = 2 * 60 * 60 * 1000; // 2 hours
        const salesPhone = await getSalesContactPhone(tenantId);
        const formattedSalesPhone = formatDisplayPhone(salesPhone);
        const isDirectNumberQuery = isContactNumberRequest(text);
        const recentlyHandedOff = Boolean(convState?.needsAgent &&
            convState?.lastHandoffAt &&
            Date.now() - new Date(convState.lastHandoffAt).getTime() < CALLBACK_COOLDOWN_MS);
        const hasSubstantiveQuestion = (0, projectKnowledgeService_1.isPropertyDetailsQuery)(text) ||
            /(price|pricing|rate|cost|budget|bhk|size|sqft|sq\.?\s*ft|gaj|plot|location|where|kahan|possession|rera|amenities|loan|emi|discount|payment)/i.test(text);
        if (!recentlyHandedOff) {
            (0, notificationDispatcher_1.dispatchRealtimeAlert)({
                tenantId: tenantId ? String(tenantId) : null,
                leadId: String(lead._id),
                leadName: currentLead.fullName || 'Lead',
                phone: currentLead.phone || phone || null,
                title: '📞 Callback / Contact Requested',
                body: `${currentLead.fullName || 'Buyer'} asked: "${text.slice(0, 100)}"`,
                category: 'callback_requested',
                priority: 'critical',
                sendWhatsAppToAdmin: true,
            }).catch(() => { });
            (0, emailService_1.sendSupportAlert)({
                subject: `🚨 Callback/Contact Requested: ${currentLead.fullName || 'Lead'}`,
                badge: '📞 Contact / Callback',
                title: 'Lead Requested Contact or Callback',
                lead: currentLead,
                project: projectDoc,
                details: {
                    'Customer Message': text,
                    'Phone': currentLead.phone || phone || '—',
                    'Project of Interest': projectDoc?.name || 'Primary Property',
                    'Budget': currentLead.whatIsYourBudget || 'Not specified',
                },
                ctaText: 'Open Lead & Call Customer →',
            }).catch(err => console.error('[Handoff] Support alert warning:', err?.message || err));
        }
        // If user also asked a property question (e.g. "call karo aur price batao"), let the LLM answer it AND mention our Advisory Team!
        if (!isDirectNumberQuery && hasSubstantiveQuestion) {
            handoffNote = `USER ALSO REQUESTED A CALLBACK/AGENT: Answer their specific property question first using the verified database facts, and briefly mention at the end that our Advisory Team at ${agencyName} will also contact them shortly (or they can call us directly at ${formattedSalesPhone}).`;
        }
        else {
            let callbackReply = '';
            if (isDirectNumberQuery) {
                if (lang === 'english') {
                    callbackReply = `Certainly! You can connect with our Advisory Team directly at *${formattedSalesPhone}* (or continue chatting right here on this WhatsApp number).

Our Senior Advisor at *${agencyName}* is also available to assist you with complete details, brochures, and private site visits. Feel free to ask any questions! 🏡`;
                }
                else if (lang === 'hindi') {
                    callbackReply = `जी बिल्कुल! आप हमारी एडवाइजरी टीम से सीधे *${formattedSalesPhone}* पर संपर्क कर सकते हैं (या इसी व्हाट्सएप नंबर पर चैट जारी रख सकते हैं)।

*${agencyName}* के हमारे सीनियर एडवाइजर प्रोजेक्ट डिटेल्स और साइट विजिट के लिए भी उपलब्ध हैं। आप बेझिझक कोई भी सवाल पूछ सकते हैं! 🏡`;
                }
                else {
                    callbackReply = `Ji bilkul! Aap hamari Advisory Team se directly *${formattedSalesPhone}* par call ya WhatsApp par connect kar sakte hain (ya isi chat par baat continue kar sakte hain).

*${agencyName}* ke hamare Senior Property Advisor complete project details, brochures aur site visit ke liye available hain. Aap pricing ya layout ko lekar koi bhi sawaal yahan puch sakte hain! 🏡`;
                }
            }
            else if (recentlyHandedOff) {
                if (lang === 'english') {
                    callbackReply = `Your callback request is already active with our Advisory Team at *${agencyName}*, and they will reach out shortly on your contact number. For immediate assistance, you can reach us directly at *${formattedSalesPhone}*! 📞`;
                }
                else if (lang === 'hindi') {
                    callbackReply = `आपका कॉलबैक अनुरोध पहले से *${agencyName}* की एडवाइजरी टीम के पास सक्रिय है और हमारी टीम जल्द ही आपसे संपर्क करेगी। तुरंत सहायता के लिए आप सीधे *${formattedSalesPhone}* पर कॉल कर सकते हैं! 📞`;
                }
                else {
                    callbackReply = `Aapka callback request already hamari Advisory Team (*${agencyName}*) ke paas active hai aur team jald hi aapse contact karegi. Turant baat karne ke liye aap directly *${formattedSalesPhone}* par call kar sakte hain! 📞`;
                }
            }
            else {
                if (lang === 'english') {
                    callbackReply = `Certainly! I have registered your callback request with our Senior Property Advisor at *${agencyName}*.

📞 Our advisory team will contact you shortly on your contact number.

You can also reach our Advisory Team directly at *${formattedSalesPhone}* (or message us here anytime). In the meantime, feel free to ask if you have any questions regarding pricing, location, or available layouts! 🏡`;
                }
                else if (lang === 'hindi') {
                    callbackReply = `जी बिल्कुल! मैंने आपका कॉलबैक अनुरोध *${agencyName}* की एडवाइजरी टीम को भेज दिया है।

📞 हमारी एडवाइजरी टीम जल्द ही आपसे आपके कॉन्टैक्ट नंबर पर संपर्क करेगी।

आप सीधे हमारी एडवाइजरी टीम से *${formattedSalesPhone}* पर भी संपर्क कर सकते हैं। इस दौरान यदि आपका कोई भी सवाल हो, तो आप यहाँ पूछ सकते हैं! 🏡`;
                }
                else {
                    callbackReply = `Ji bilkul! Maine aapka callback request hamari Advisory Team (*${agencyName}*) ko forward kar diya hai.

📞 Hamari advisory team jald hi aapse aapke contact number par connect karegi.

Aap hamari Advisory Team se directly *${formattedSalesPhone}* par bhi connect kar sakte hain. Is dauran agar aapka pricing ya flat layouts ko lekar koi bhi sawaal ho, toh aap freely puch sakte hain! 🏡`;
                }
            }
            // Persist conversation message with strict tenant isolation
            await conversationMessage_model_1.default.create([
                { tenantId: tenantId || null, leadId: lead._id, phone, role: 'user', content: text, createdAt: new Date() },
                { tenantId: tenantId || null, leadId: lead._id, phone, role: 'assistant', content: callbackReply, createdAt: new Date() },
            ]);
            // Persist conversation state with needsAgent: true, aiPaused: false, lastHandoffAt
            await conversationState_model_1.default.findOneAndUpdate(tenantId ? { tenantId, $or: [{ phone }, { leadId: lead._id }] } : { $or: [{ phone }, { leadId: lead._id }] }, {
                $setOnInsert: { currentStep: 'AI_CHAT', startedAt: new Date(), tenantId: tenantId || null },
                $set: {
                    phone,
                    lastMessageFromUser: text,
                    lastMessageAt: new Date(),
                    lastActiveAt: new Date(),
                    activeProjectId: targetProjectId,
                    needsAgent: true,
                    aiPaused: false,
                    ...(!recentlyHandedOff ? { lastHandoffAt: new Date() } : {}),
                    ...((!isFirstTurn && lang) ? { preferredLanguage: lang } : {}),
                },
                $inc: { attemptCount: 1 },
            }, { upsert: true, new: true });
            await (0, chatbotService_1.persistLeadInterest)(lead._id, 'hot', { status: 'interested' });
            Promise.resolve().then(() => __importStar(require('./leadScoringService'))).then(({ recalculateAndSaveLeadScore }) => {
                recalculateAndSaveLeadScore(lead._id, {
                    mediaRequested: Boolean(mediaReq),
                    messageCount: (recentMessages?.length || 0) + 1,
                    callbackRequested: needsAgent || toolsExecuted.includes('schedule_followup_or_call'),
                    siteVisitBooked: toolsExecuted.includes('book_or_reschedule_site_visit') || detectedIntent === 'site_visit_confirmed',
                }).catch(() => { });
            }).catch(() => { });
            (0, aiLearningService_1.logConversationForTraining)({
                leadId: lead._id,
                phone,
                language: lang,
                detectedIntent,
                projectId: targetProjectId,
                projectName: projectDoc?.name || agencyName,
                userMessage: text,
                aiResponse: callbackReply,
                source: 'whatsapp',
            }).catch(() => { });
            return { reply: callbackReply, needsAgent: true, aiPaused: false };
        }
    }
    // ── D. PROJECT SELECTION MATCHING ──
    let activeProjects = await project_model_1.default.find(tenantId ? { tenantId, isActive: true } : { isActive: true }).lean();
    if (activeProjects.length === 0) {
        activeProjects = await project_model_1.default.find(tenantId ? { tenantId } : {}).lean();
    }
    targetProjectId = targetProjectId || projectId;
    const selectedProj = (0, projectKnowledgeService_1.matchProjectFromSelection)(text, activeProjects);
    let projectSelectionNote = '';
    if (selectedProj) {
        targetProjectId = selectedProj._id;
        projectDoc = selectedProj;
        detectedIntent = 'project_selection';
        projectSelectionNote = `USER SELECTION: The buyer selected "${selectedProj.name}". Focus this response on "${selectedProj.name}" (Location: ${selectedProj.location || 'prime area'}, Starting Price: ${selectedProj.priceRange || 'market price'}). Dynamically highlight its features and ask what they would like to explore next.`;
    }
    else if (targetProjectId) {
        if (!projectDoc) {
            projectDoc = await project_model_1.default.findById(targetProjectId).lean();
        }
    }
    if (!projectDoc && activeProjects.length > 0) {
        projectDoc = activeProjects[0];
        targetProjectId = projectDoc._id;
    }
    // ── E. PROPERTY DETAILS / PORTFOLIO QUERY ──
    const isDetailsQuery = (0, projectKnowledgeService_1.isPropertyDetailsQuery)(text) ||
        /(send\s+me|send\s+details|send\s+info|bhejo|share\s+details|share\s+info|share\s+brochure|tell\s+me\s+details|give\s+details|details\s+de\s+do|details\s+batao|overview|information)/i.test(text);
    if (isDetailsQuery) {
        detectedIntent = 'property_details';
        const askingAllProjects = activeProjects.length > 1 &&
            /(all\s*projects|kya\s*(kya)?\s*project|options|list|kaun\s*se\s*project|konsa\s*project|what\s*projects|which\s*projects)/i.test(text);
        if (askingAllProjects) {
            detailsNote = `USER INQUIRY: The buyer is asking about available projects / options across our portfolio.
INSTRUCTION FOR AI: Clearly present all our active projects from the portfolio catalogue below (Project Names, Prime Locations, Starting Prices), and consultatively ask which one they would like to explore or visit!`;
        }
        else {
            detailsNote = `CRITICAL MANDATORY DIRECTIVE: The buyer is asking for property/project details (or said "send me" / "send details" / "details of this project").
YOU MUST IMMEDIATELY PROVIDE THE COMPLETE PROPERTY DETAILS DIRECTLY IN THIS REPLY!
DO NOT say "Sure I can send you" or "I will share details" without actually delivering the details right here!
Include the following verified facts from PRIMARY PROPERTY in clean, structured WhatsApp bullet points:
- Project Name & Exact Location
- Starting Price / Pricing Range
- Available Units / Plot Sizes & Space
- Top Amenities & Infrastructure Highlights
- Possession Timeline
- RERA Status
Conclude with a warm consultative question asking if they would like to schedule a site visit this weekend.`;
        }
    }
    // ── F. GREETINGS CHECK (DYNAMIC FROM ADMIN SETTINGS IN DB) ──
    const isGreeting = /^(hello|hi|hey|hii|helo|hlo|namaste|good morning|good afternoon|good evening|hello sir|hi sir|hey sir|hello ji|hi ji|greetings|start)(\s+.*)?$/i.test(text.toLowerCase().trim());
    if (isGreeting && !isDetailsQuery && !siteVisitNote && !mediaNote && !handoffNote) {
        detectedIntent = 'greeting';
        const { getResolvedDefaultMessage } = await Promise.resolve().then(() => __importStar(require('../utils/messageTemplates')));
        const dynamicGreeting = await getResolvedDefaultMessage({ ...currentLead, projectId: targetProjectId, project: projectDoc });
        // If bare opening greeting on first turn, directly deliver the admin's exact configured welcome message!
        const isBareGreeting = /^(hello|hi|hey|hii|helo|hlo|namaste|good\s+morning|good\s+afternoon|good\s+evening|greetings|start)(\s+(sir|ji|mam|team|bro|bhaiya|bhai))?$/i.test(text.trim());
        if (isBareGreeting && isFirstTurn && dynamicGreeting && dynamicGreeting.trim()) {
            const cleanReply = dynamicGreeting.trim();
            await conversationMessage_model_1.default.create([
                { tenantId: tenantId || null, leadId: lead._id, phone, role: 'user', content: text, createdAt: new Date() },
                { tenantId: tenantId || null, leadId: lead._id, phone, role: 'assistant', content: cleanReply, createdAt: new Date() },
            ]);
            await conversationState_model_1.default.findOneAndUpdate(tenantId ? { tenantId, $or: [{ phone }, { leadId: lead._id }] } : { $or: [{ phone }, { leadId: lead._id }] }, {
                $setOnInsert: { currentStep: 'AI_CHAT', startedAt: new Date(), tenantId: tenantId || null },
                $set: {
                    phone,
                    lastMessageFromUser: text,
                    lastMessageAt: new Date(),
                    lastActiveAt: new Date(),
                    activeProjectId: targetProjectId,
                    needsAgent,
                    aiPaused,
                },
                $inc: { attemptCount: 1 },
            }, { upsert: true, new: true });
            return { reply: cleanReply, needsAgent, aiPaused };
        }
        if (dynamicGreeting && dynamicGreeting.trim()) {
            greetingNote = `USER GREETING / INITIAL CONTACT: The user sent an opening greeting ("${text}").
ADMIN CONFIGURED FIRST WELCOME MESSAGE (FROM DATABASE): "${dynamicGreeting.trim()}".
INSTRUCTION FOR AI: The FIRST message to the customer MUST ALWAYS BE IN 100% POLISHED, PROFESSIONAL ENGLISH (No Hinglish or Hindi words). Deliver or warmly incorporate this exact admin-configured greeting into your response and ask how you can assist them today with our projects, pricing, location, or scheduling a site visit.`;
        }
        else {
            greetingNote = `USER GREETING / INITIAL CONTACT: The user sent an opening greeting ("${text}").
INSTRUCTION FOR AI: The FIRST message to the customer MUST ALWAYS BE IN 100% POLISHED, PROFESSIONAL ENGLISH (No Hinglish or Hindi words). Warmly welcome them to ${agencyName}, introduce yourself as their Senior Property Advisor, and consultatively ask how you can assist them today (exploring projects, latest pricing, location, available plot/flat sizes, or scheduling a site visit).`;
        }
    }
    // ── G. FAQ FACTUAL HINT (Used as knowledge context, NEVER as hardcoded static return) ──
    if (projectDoc && !isDetailsQuery && !isGreeting && !siteVisitNote && !mediaNote && !handoffNote) {
        const rawDirect = (0, projectKnowledgeService_1.findDirectFaqAnswer)(projectDoc, text);
        if (rawDirect && rawDirect.trim()) {
            faqHintNote = `DATABASE FACT FROM FAQ: "${rawDirect}". Synthesize and express this verified fact naturally, accurately, and consultatively in your dynamic response.`;
        }
    }
    // ── H. CROSS-SELLING BUDGET ENGINE ──
    const statedBudget = currentLead.whatIsYourBudget || text;
    const isAskingCheaper = /sasta|saste|budget kam|lower budget|affordable|cheap|less price|kam rate/i.test(text);
    if (statedBudget || isAskingCheaper) {
        const crossProj = await (0, projectKnowledgeService_1.findCrossSellProject)(targetProjectId, statedBudget, tenantId);
        if (crossProj) {
            crossSellNote = `CROSS-SELLING RECOMMENDATION: The buyer asked for affordable / lower budget options. Introduce "${crossProj.name}" at "${crossProj.location}" (starting from ${crossProj.priceRange}) as an ideal match, highlighting why it offers outstanding value.`;
        }
    }
    // ── 5. ASSEMBLE COMPLETE CONTEXT NOTES ──
    const contextParts = [];
    if (contextNote)
        contextParts.push(contextNote);
    if (sharedLocationNote)
        contextParts.push(sharedLocationNote);
    if (sharedContactNote)
        contextParts.push(sharedContactNote);
    if (projectSelectionNote)
        contextParts.push(projectSelectionNote);
    if (siteVisitNote)
        contextParts.push(siteVisitNote);
    if (mediaNote)
        contextParts.push(mediaNote);
    if (handoffNote)
        contextParts.push(handoffNote);
    if (detailsNote)
        contextParts.push(detailsNote);
    if (greetingNote)
        contextParts.push(greetingNote);
    if (crossSellNote)
        contextParts.push(crossSellNote);
    if (faqHintNote)
        contextParts.push(faqHintNote);
    const fullContextNote = contextParts.join('\n\n');
    // ── 6. DYNAMIC AI GENERATION GROUNDED IN DATABASE FACTS ──
    const salesPhoneFallback = formatDisplayPhone(await getSalesContactPhone(tenantId));
    const smartFallback = sharedContact
        ? (lang === 'hindi'
            ? `धन्यवाद! मैंने ${sharedContact.name ? `${sharedContact.name} का ` : ''}नंबर (${sharedContact.phone}) नोट कर लिया है। हमारी एडवाइजरी टीम जल्द ही संपर्क करेगी। आप सीधे *${salesPhoneFallback}* पर भी कॉल कर सकते हैं! 🏡`
            : lang === 'hinglish'
                ? `Thank you! Maine ${sharedContact.name ? `${sharedContact.name} ka ` : ''}contact number (${sharedContact.phone}) note kar liya hai. Hamari Advisory Team jald hi coordinate karegi. Aap directly *${salesPhoneFallback}* par bhi call kar sakte hain! 🏡`
                : `Thank you! I have noted ${sharedContact.name ? `${sharedContact.name}'s ` : 'the '}contact number (${sharedContact.phone}) for our Advisory Team at *${agencyName}*. You can also reach us directly at *${salesPhoneFallback}* anytime! 🏡`)
        : (0, projectKnowledgeService_1.buildIntelligentRealEstateResponse)(projectDoc, text, lang, activeProjects, agencyName);
    const tenantIdStr = tenantId ? String(tenantId) : null;
    const projectIdStr = targetProjectId ? String(targetProjectId) : null;
    const cacheEligible = (0, aiCacheService_1.isCacheableAiQuery)(text, { isFirstTurn, detectedIntent });
    let reply = '';
    let usedCache = false;
    let toolsExecuted = [];
    if (cacheEligible) {
        const cachedReply = await (0, aiCacheService_1.getCachedAiReply)(tenantIdStr, projectIdStr, lang, text);
        if (cachedReply) {
            reply = cachedReply;
            usedCache = true;
            console.log(`[AI Cache] ⚡ Cache HIT (0 tokens) for project=${projectIdStr || 'general'} lang=${lang}`);
        }
    }
    if (!usedCache) {
        const messages = await buildMessages(lead._id, targetProjectId, text, fullContextNote, lang);
        const toolResult = await (0, llmService_1.askLLMWithTools)(messages, aiToolsService_1.AI_CRM_TOOLS, (name, args) => (0, aiToolsService_1.executeAICrmTool)(name, args, {
            lead: currentLead,
            tenantId: tenantIdStr,
            projectDoc,
            agencyName,
        }), smartFallback);
        reply = cleanWhatsAppReply(toolResult.reply);
        toolsExecuted = toolResult.toolsExecuted;
        // Cap maximum reply length
        if (reply.length > AI_MAX_REPLY_CHARS) {
            reply = reply.slice(0, AI_MAX_REPLY_CHARS - 3).trim() + '...';
        }
        if (cacheEligible && toolsExecuted.length === 0 && reply) {
            (0, aiCacheService_1.setCachedAiReply)(tenantIdStr, projectIdStr, lang, text, reply).catch(() => { });
        }
    }
    // Real-time alert when a buyer shows strong buying / hot intent (with Redis WA cooldown)
    const isHighInterestMessage = /(visit|site\s*visit|book|booking|token|down\s*payment|floor\s*plan|negotiate|discount|final\s*price|loan|emi|buy|purchase|khareed|lena\s*hai|interested)/i.test(text) ||
        Boolean(profiled?.budget || profiled?.timeline);
    if (isHighInterestMessage && !toolsExecuted.includes('book_or_reschedule_site_visit') && !toolsExecuted.includes('schedule_followup_or_call')) {
        (0, notificationDispatcher_1.dispatchRealtimeAlert)({
            tenantId: tenantIdStr,
            leadId: String(lead._id),
            leadName: currentLead.fullName || 'Prospective Buyer',
            phone: currentLead.phone || phone || null,
            title: '🔥 High-Interest Lead Active on WhatsApp',
            body: `${currentLead.fullName || 'Buyer'} (${projectDoc?.name || agencyName}): "${text.slice(0, 120)}"`,
            category: 'hot_lead',
            priority: 'high',
            sendWhatsAppToAdmin: true,
        }).catch(() => { });
    }
    // ── 7. PERSIST CONVERSATION & STATE (TENANT ISOLATED) ──
    await conversationMessage_model_1.default.create([
        { tenantId: tenantId || null, leadId: lead._id, phone, role: 'user', content: text, createdAt: new Date() },
        { tenantId: tenantId || null, leadId: lead._id, phone, role: 'assistant', content: reply, createdAt: new Date() },
    ]);
    const stateUpdates = {
        lastMessageFromUser: text,
        lastMessageAt: new Date(),
        lastActiveAt: new Date(),
        activeProjectId: targetProjectId,
        needsAgent: needsAgent || Boolean(convState?.needsAgent),
        aiPaused,
        ...(needsAgent ? { lastHandoffAt: new Date() } : {}),
    };
    // Only lock preferredLanguage AFTER the first turn (Turn 2 onwards) when the user has responded to our initial message:
    if (!isFirstTurn && lang) {
        stateUpdates.preferredLanguage = lang;
    }
    await conversationState_model_1.default.findOneAndUpdate(tenantId ? { tenantId, $or: [{ phone }, { leadId: lead._id }] } : { $or: [{ phone }, { leadId: lead._id }] }, {
        $setOnInsert: { currentStep: 'AI_CHAT', startedAt: new Date(), tenantId: tenantId || null },
        $set: { ...stateUpdates, phone },
        $inc: { attemptCount: 1 },
    }, { upsert: true, new: true });
    await (0, chatbotService_1.persistLeadInterest)(lead._id, 'hot', { status: 'interested' });
    Promise.resolve().then(() => __importStar(require('./leadScoringService'))).then(({ recalculateAndSaveLeadScore }) => {
        recalculateAndSaveLeadScore(lead._id, {
            mediaRequested: Boolean(mediaReq),
            messageCount: (recentMessages?.length || 0) + 1,
            callbackRequested: needsAgent || toolsExecuted.includes('schedule_followup_or_call'),
            siteVisitBooked: toolsExecuted.includes('book_or_reschedule_site_visit') || detectedIntent === 'site_visit_confirmed',
        }).catch(() => { });
    }).catch(() => { });
    // ── 8. LOG FOR CONTINUOUS MODEL TRAINING (llm.sharesampatti.com) ──
    (0, aiLearningService_1.logConversationForTraining)({
        leadId: lead._id,
        phone,
        language: lang,
        detectedIntent,
        projectId: targetProjectId,
        projectName: projectDoc?.name || agencyName,
        userMessage: text,
        aiResponse: reply,
        source: 'whatsapp',
    }).catch(() => { });
    // ── 9. AUTO-LEARNING TRIGGER ──
    const lowerReply = reply.toLowerCase();
    const isDeferred = lowerReply.includes('team') ||
        lowerReply.includes('confirm') ||
        lowerReply.includes('connect karegi') ||
        lowerReply.includes('note kar li hai') ||
        lowerReply.includes('advisory team') ||
        lowerReply.includes('available nahi hai') ||
        lowerReply.includes('information hamare paas') ||
        lowerReply.includes('do not have information') ||
        lowerReply.includes("don't have information") ||
        lowerReply.includes('will connect with you') ||
        lowerReply.includes('will contact you');
    if (isDeferred) {
        (0, aiLearningService_1.recordLearnedQuestion)(targetProjectId, text, lead._id).catch(() => { });
    }
    return { reply, needsAgent, aiPaused };
}
//# sourceMappingURL=aiChatService.js.map