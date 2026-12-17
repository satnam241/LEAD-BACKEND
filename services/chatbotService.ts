import ConversationState, { ConversationStateDoc } from '../models/conversationState.model';
import ConversationMessage from '../models/conversationMessage.model';
import Campaign from '../models/campaign.model';
import BotFlow, { FlowOption, BotFlowDoc } from '../models/botFlow.model';
import Project, { IProject } from '../models/project.model';
import FbForm from '../models/fbForm.model';
import {
  sendText,
  sendInteractiveButtons,
  sendTyping,
  onIncomingMessage,
  onMessageStatus,
  normalizePhone,
  isLidJid,
  cleanJid,
  toJid,
  MessageStatusType,
} from './baileysService';
import LeadModel, { ILead } from '../models/lead.model';
import { generateReply } from './aiChatService';
import { getLLMQueueLength, getActiveLLMClient } from './llmService';
import { extractAndSaveLeadPreferences } from './aiLearningService';
import {
  buildIntelligentRealEstateResponse,
  detectLanguage,
} from './projectKnowledgeService';
import mongoose from 'mongoose';

const READ_TRIGGER_DELAY_MS = 2500;

// Format question and button options for text fallback
export function renderStepAsText(question: string, options: FlowOption[]): string {
  const optionLines = options.map(o => `👉 [ ${o.title} ]`).join('\n');
  return `${question}\n\n${optionLines}\n\nTap an option or reply with your choice.`;
}

// Send question with interactive buttons (WhatsApp UI)
export async function sendStepQuestion(
  phone: string,
  step: { question: string; options: FlowOption[] },
  isFirstStep = false,
  headerText?: string,
  tenantId?: string
) {
  const header = headerText || (isFirstStep ? 'Real Estate Assistant 🏡✨' : undefined);
  return sendInteractiveButtons(
    phone,
    step.question,
    step.options,
    header,
    'Tap an option button below',
    tenantId
  );
}

// Robust option matching by number (1, 2, 3), title keywords, or option id
export function matchOption(options: FlowOption[], replyText: string | undefined): FlowOption | null {
  if (!replyText) return null;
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
    return (
      lower === optTitle ||
      lower === optId ||
      lower.includes(optTitle) ||
      optTitle.includes(lower) ||
      (optId && lower.includes(optId))
    );
  });

  return byTitle || null;
}

// Permanent interest retention: status only upgrades (cold -> warm -> hot), never downgrades
export function upgradeInterest(
  current: 'hot' | 'warm' | 'cold' | null | undefined,
  candidate: 'hot' | 'warm' | 'cold'
): 'hot' | 'warm' | 'cold' {
  if (current === 'hot') return 'hot';
  if (current === 'warm') return candidate === 'hot' ? 'hot' : 'warm';
  return candidate;
}

export async function persistLeadInterest(
  leadId: any,
  candidateInterest: 'hot' | 'warm' | 'cold',
  extraUpdates: Record<string, any> = {}
) {
  if (!leadId) return null;
  const currentLead = await LeadModel.findById(leadId).select('interestLevel').lean();
  const finalInterest = upgradeInterest(currentLead?.interestLevel, candidateInterest);
  const updated = await LeadModel.findByIdAndUpdate(
    leadId,
    {
      ...extraUpdates,
      interestLevel: finalInterest,
      updatedAt: new Date(),
    },
    { new: true }
  );
  if (updated) {
    import('./leadScoringService').then(({ recalculateAndSaveLeadScore }) => {
      recalculateAndSaveLeadScore(updated._id).catch(() => {});
    }).catch(() => {});
  }
  return updated;
}

// Compute lead interest - anyone who chats or answers is HOT
export function calculateInterest(
  attemptCount: number,
  isCompleted: boolean = false,
  hasCampaignContext: boolean = false
): 'hot' | 'warm' | 'cold' {
  if (attemptCount === 0) return 'cold';
  if (hasCampaignContext || isCompleted || attemptCount >= 1) return 'hot';
  return 'warm';
}

// Normalizes and searches lead across all common phone formats + whatsappLid + ConversationState mapping
export async function findLeadByPhone(rawPhone: string, tenantId?: any, lidJid?: string): Promise<ILead | null> {
  const cleanLid = lidJid && isLidJid(lidJid) ? cleanJid(lidJid) : (isLidJid(rawPhone) ? cleanJid(rawPhone) : '');
  const norm = isLidJid(rawPhone) ? '' : normalizePhone(rawPhone);
  if (!norm && !cleanLid) return null;

  if (norm) {
    const last10 = norm.slice(-10);

    const phoneQuery: any = {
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
    let lead = await LeadModel.findOne(phoneQuery).sort({ updatedAt: -1 });
    if (lead) return lead;
  }

  // 2. Check Lead by whatsappLid if available
  if (cleanLid) {
    const lidQuery: any = { whatsappLid: cleanLid };
    if (tenantId) lidQuery.tenantId = tenantId;
    const lidLead = await LeadModel.findOne(lidQuery).sort({ updatedAt: -1 });
    if (lidLead) return lidLead;
  }

  // 3. Check ConversationState for mapped leadId (handles WhatsApp privacy @lid or alternative JIDs)
  const convOr: any[] = [];
  if (norm) convOr.push({ phone: norm });
  if (rawPhone) convOr.push({ phone: rawPhone });
  if (cleanLid) {
    convOr.push({ whatsappLid: cleanLid });
    convOr.push({ phone: cleanLid });
  }
  if (convOr.length > 0) {
    const convQuery: any = { $or: convOr };
    if (tenantId) {
      convQuery.tenantId = tenantId;
    }
    const conv = await ConversationState.findOne(convQuery).sort({ updatedAt: -1 }).populate('leadId');
    if (conv && conv.leadId && typeof conv.leadId === 'object' && '_id' in (conv.leadId as any)) {
      return conv.leadId as unknown as ILead;
    }
  }

  // 4. Check Campaign recipient history (only when we have a real phone)
  if (norm) {
    const last10 = norm.slice(-10);
    const camp = await Campaign.findOne({
      $or: [
        { 'recipientStatuses.phone': norm },
        { 'recipientStatuses.phone': { $regex: last10 } },
      ],
    }).lean();
    if (camp) {
      const rec = camp.recipientStatuses.find(
        (r: any) => r.phone && (normalizePhone(r.phone) === norm || r.phone.includes(last10))
      );
      if (rec?.leadId) {
        const campLead = await LeadModel.findById(rec.leadId);
        if (campLead) return campLead;
      }
    }
  }

  return null;
}

export async function getActiveFlowSteps() {
  const steps = await BotFlow.find({ isActive: true }).sort({ stepOrder: 1 }).lean();
  if (steps && steps.length > 0) return steps;
  const anySteps = await BotFlow.find().sort({ stepOrder: 1 }).lean();
  return anySteps || [];
}

/**
 * Resolve project for a lead in priority order:
 * 1) conversationState.activeProjectId (if already chosen)
 * 2) lead.projectId (set from Facebook form mapping)
 * 3) Campaign's projectId (from recent campaign sent to this lead)
 * 4) Form's projectId (if lead submitted an FB form mapped to a project)
 */
async function resolveProjectForLead(lead: any, phone: string, state?: any): Promise<any | null> {
  if (state?.activeProjectId) {
    const p = await Project.findOne({ _id: state.activeProjectId, isActive: true }).lean();
    if (p) return p;
  }

  if (lead?.projectId) {
    const p = await Project.findOne({ _id: lead.projectId, isActive: true }).lean();
    if (p) return p;
  }

  const campaign = await Campaign.findOne({
    'recipientStatuses.phone': { $regex: phone.slice(-10) },
    projectId: { $ne: null },
  })
    .sort({ createdAt: -1 })
    .lean();

  if (campaign?.projectId) {
    const p = await Project.findOne({ _id: campaign.projectId, isActive: true }).lean();
    if (p) return p;
  }

  if (lead?.formId) {
    const fbForm = await FbForm.findOne({ formId: lead.formId, projectId: { $ne: null } }).lean();
    if (fbForm?.projectId) {
      const p = await Project.findOne({ _id: fbForm.projectId, isActive: true }).lean();
      if (p) {
        await LeadModel.findByIdAndUpdate(lead._id, { projectId: fbForm.projectId }).catch(() => {});
        return p;
      }
    }
  }

  return null;
}

/**
 * Detect if user message clearly mentions another active project
 */
function detectMentionedOtherProject(text: string, currentProjectId: any, activeProjects: any[]): any | null {
  if (!text) return null;
  const lower = text.toLowerCase();

  for (const proj of activeProjects) {
    if (String(proj._id) === String(currentProjectId)) continue;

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

//
// ── DEBOUNCE & SERIALIZATION QUEUE ──
//
interface DebounceEntry {
  texts: string[];
  timer: NodeJS.Timeout;
  lead: any;
  phone: string;
}

const debounceMap = new Map<string, DebounceEntry>();
const processingPhones = new Set<string>();

// 🛡️ WhatsApp Anti-Flood Protection: Max 5 messages per 10 seconds per phone number
const phoneFloodTimestamps = new Map<string, number[]>();

function isFlooding(phone: string): boolean {
  const now = Date.now();
  const timestamps = (phoneFloodTimestamps.get(phone) || []).filter((t) => now - t < 10000);
  timestamps.push(now);
  phoneFloodTimestamps.set(phone, timestamps);
  return timestamps.length > 5;
}

/**
 * Send the first message with buttons when campaign message is READ
 */
export async function sendReadWelcomeWithButtons(phone: string, lead: any): Promise<void> {
  try {
    const steps = await getActiveFlowSteps();
    const existingConv = await ConversationState.findOne({
      $or: [{ phone }, { leadId: lead._id }],
    }).sort({ updatedAt: -1 });

    let project = await resolveProjectForLead(lead, phone, existingConv);
    if (!project) {
      const activeProjects = await Project.find({ isActive: true }).lean();
      if (activeProjects && activeProjects.length > 0) {
        project = activeProjects[0];
      }
    }

    // Retrieve dynamic first welcome message (project-specific or universal) configured by admin
    const { getResolvedDefaultMessage } = await import('../utils/messageTemplates');
    const greeting = await getResolvedDefaultMessage({ ...lead, projectId: project?._id, project });

    // Always set state to completed (natural simple chat mode)
    await ConversationState.findOneAndUpdate(
      { leadId: lead._id },
      {
        $set: {
          phone,
          activeProjectId: project?._id || null,
          currentStep: 'completed',
          deliveryStatus: 'read',
          lastActiveAt: new Date(),
        },
        $setOnInsert: { startedAt: new Date(), attemptCount: 0 },
      },
      { upsert: true }
    );

    // Send purely as simple text chat - NO BUTTONS!
    // (Buttons will only be sent when an admin dispatches a WhatsApp campaign)
    if (greeting) {
      console.log(`[Chatbot] Sending simple first welcome text to ${phone} (No buttons): "${greeting.slice(0, 60)}..."`);
      await sendText(phone, greeting, lead?.tenantId?.toString());
      await ConversationMessage.create({
        tenantId: lead?.tenantId || null,
        leadId: lead._id,
        phone,
        role: 'assistant',
        content: greeting,
        createdAt: new Date(),
      }).catch(() => {});
    }
  } catch (err: any) {
    console.error('[Chatbot] Error sending read welcome with buttons:', err?.message || err);
  }
}

/**
 * Main interaction handler: Handles button choices, free-text questions during flow,
 * and ongoing free-text querying once questions are complete
 */
async function handleUserInteraction(phone: string, text: string, lead: any): Promise<void> {
  try {
    let state = await ConversationState.findOne({
      $or: [{ phone }, { leadId: lead._id }],
    }).sort({ updatedAt: -1 });

    // Resolve agency name dynamically for this tenant
    let agencyName = 'our Real Estate Advisory Team';
    if (lead?.tenantId) {
      const Tenant = (await import('../models/tenant.model')).default;
      const tenantDoc = await Tenant.findById(lead.tenantId).select('name').lean();
      if (tenantDoc?.name) agencyName = tenantDoc.name;
    } else {
      const Tenant = (await import('../models/tenant.model')).default;
      const masterTenant = await Tenant.findOne({ isMaster: true }).select('name').lean();
      agencyName = masterTenant?.name || 'Bhole Baba Investments';
    }

    // 1. Check if AI is paused for human agent handoff
    if (state?.aiPaused) {
      const { isHandoffRequested, isContactNumberRequest, getSalesContactPhone, formatDisplayPhone } = await import('./aiChatService');
      if (isHandoffRequested(text)) {
        console.log(`[Chatbot] Lead ${phone} requested callback/contact again while AI is paused. Sending reassurance...`);
        const lang = detectLanguage(text, { preferredLanguage: state?.preferredLanguage });
        const salesPhone = await getSalesContactPhone(lead?.tenantId);
        const formattedSalesPhone = formatDisplayPhone(salesPhone);
        const isNumReq = isContactNumberRequest(text);

        let reassureMsg = '';
        if (isNumReq) {
          reassureMsg = (lang === 'english')
            ? `You can reach our Advisory Team directly at *${formattedSalesPhone}* (or message us right here). Our Senior Advisor at *${agencyName}* is also ready to assist you! 📞`
            : `Aap hamari Advisory Team se directly *${formattedSalesPhone}* par call ya WhatsApp kar sakte hain. *${agencyName}* ke senior advisor bhi aapse jald connect karenge! 📞`;
        } else {
          reassureMsg = (lang === 'english')
            ? `Certainly! Your callback request is already registered with our Senior Property Advisor at *${agencyName}*. Our advisory team will contact you shortly on your contact number. You can also reach our Advisory Team directly at *${formattedSalesPhone}* anytime! 📞`
            : `Ji, aapka callback request already hamari advisory team (*${agencyName}*) ko assign kiya hua hai. Hamari advisory team jald hi aapse aapke contact number par connect karegi. Aap hamari Advisory Team ko direct *${formattedSalesPhone}* par bhi call kar sakte hain! 📞`;
        }
        await sendText(phone, reassureMsg, lead?.tenantId?.toString());
        await ConversationMessage.create([
          { tenantId: lead?.tenantId || null, leadId: lead._id, phone, role: 'user', content: text, createdAt: new Date() },
          { tenantId: lead?.tenantId || null, leadId: lead._id, phone, role: 'assistant', content: reassureMsg, createdAt: new Date() },
        ]).catch(() => {});
        return;
      }
      // If customer asks a question or says hello, auto-unpause so customer is NEVER ignored!
      console.log(`[Chatbot] Lead ${phone} messaged with a new question while AI was paused. Auto-resuming AI...`);
      state.aiPaused = false;
      await state.save();
    }

    const activeProjects = await Project.find(lead?.tenantId ? { tenantId: lead.tenantId, isActive: true } : { isActive: true }).lean();
    let project = await resolveProjectForLead(lead, phone, state);
    if (!project && activeProjects.length > 0) {
      project = activeProjects[0];
    }

    // 2. Check for Project Switch Confirmation
    if (state?.pendingProjectSwitchId) {
      const switchTarget = activeProjects.find(p => String(p._id) === String(state!.pendingProjectSwitchId));
      const lower = text.toLowerCase().trim();
      const isAffirmative = ['haan', 'ha', 'yes', 'y', 'sahi', 'sure', '1'].includes(lower);

      if (isAffirmative && switchTarget) {
        state.activeProjectId = switchTarget._id as any;
        state.pendingProjectSwitchId = null;
        state.lastActiveAt = new Date();
        await state.save();

        await sendText(
          phone,
          `Sure! We are now exploring *${switchTarget.name}* 🏡✨`,
          lead?.tenantId?.toString()
        );
        return;
      } else {
        state.pendingProjectSwitchId = null;
        await state.save();
      }
    }

    // 3. Project Switch Detection: If user explicitly mentions another property
    if (project && activeProjects.length > 1) {
      const otherMentioned = detectMentionedOtherProject(text, project._id, activeProjects);
      if (otherMentioned) {
        if (state) {
          state.pendingProjectSwitchId = otherMentioned._id as any;
          state.lastActiveAt = new Date();
          await state.save();
        }
        await sendText(
          phone,
          `You were previously inquiring about *${project.name}*. Would you like to explore *${otherMentioned.name}* instead?\n\nPlease reply with *Yes* or *No*.`,
          lead?.tenantId?.toString()
        );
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

        extractAndSaveLeadPreferences(lead._id, matched.title).catch(() => {});

        if (matched.detailText && matched.detailText.trim()) {
          await sendText(phone, matched.detailText.trim(), lead?.tenantId?.toString());
        }

        if (isLastStep) {
          state.currentStep = 'completed';
          state.completedAt = new Date();
          await state.save();

          console.log(`[Chatbot] Lead ${phone} completed all BotFlow questions! Interest: ${interest.toUpperCase()}`);
          const lang = detectLanguage(text, { preferredLanguage: state?.preferredLanguage });
          const completionMsg = (lang === 'english')
            ? `Thank you! We've noted your preferences. Our property advisory team at *${agencyName}* will connect with you shortly.`
            : `Thanks! Humne aapki preference note kar li hai. Hamari team *${agencyName}* se jald hi connect karegi.`;
          await sendText(phone, completionMsg, lead?.tenantId?.toString());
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
      state = await ConversationState.create({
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
    } else if (state.currentStep !== 'completed') {
      state.currentStep = 'completed';
      state.lastActiveAt = new Date();
      await state.save();
    }

    const activeLLM = getActiveLLMClient();
    console.log(`[Chatbot] ${activeLLM.provider.toUpperCase()} (${activeLLM.model}) processing query from ${phone}: "${text}"`);
    await sendTyping(phone, 'composing', lead?.tenantId?.toString());

    try {
      const aiResult = await generateReply(phone, text, lead, project?._id as any);
      await sendTyping(phone, 'paused', lead?.tenantId?.toString());

      if (aiResult.reply && aiResult.reply.trim()) {
        await sendText(phone, aiResult.reply.trim(), lead?.tenantId?.toString());
        console.log(`[Chatbot] Sent LLM reply to ${phone}`);
      }
    } catch (err: any) {
      console.error('[Chatbot] Error generating LLM reply:', err?.message || err);
      await sendTyping(phone, 'paused', lead?.tenantId?.toString());
      const lang = detectLanguage(text, { preferredLanguage: state?.preferredLanguage });
      const smartFallback = buildIntelligentRealEstateResponse(project, text, lang, activeProjects);
      await sendText(phone, smartFallback, lead?.tenantId?.toString());
    }
  } catch (err: any) {
    console.error('[Chatbot] Unhandled error in handleUserInteraction:', err?.message || err);
  }
}

//
// ── MAIN CHATBOT INITIALIZATION ──
//
export function registerChatbot(): void {
  console.log('[Chatbot] Initializing Chatbot listeners for Delivery, Read, and Incoming messages...');

  const readTriggerDebounce = new Map<string, number>();

  // 1. Trigger on Message Status (Delivered or Read)
  onMessageStatus(async (fromJid, waMessageId, status: MessageStatusType, tenantId?: string) => {
    try {
      console.log(`[Chatbot][${tenantId || 'master'}] Message status update: "${status}" for JID: ${fromJid} (ID: ${waMessageId || 'N/A'})`);

      let lead: any = null;
      let targetPhone = '';

      if (waMessageId) {
        await Campaign.updateOne(
          { 'recipientStatuses.waMessageId': waMessageId },
          { $set: { 'recipientStatuses.$.status': status } }
        ).catch(() => {});

        const campaign = await Campaign.findOne({ 'recipientStatuses.waMessageId': waMessageId });
        if (campaign) {
          const recipient = campaign.recipientStatuses.find(r => r.waMessageId === waMessageId);
          if (recipient) {
            if (recipient.phone) targetPhone = normalizePhone(recipient.phone);
            if (recipient.leadId) {
              lead = await LeadModel.findById(recipient.leadId);
            }
          }
        }
      }

      if (!targetPhone && fromJid && !isLidJid(fromJid)) {
        targetPhone = normalizePhone(fromJid);
      }

      const resolvedTenantId = (tenantId && tenantId !== 'master') ? tenantId : undefined;
      const lidFromStatus = isLidJid(fromJid) ? cleanJid(fromJid) : undefined;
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
            const { canTenantAddLeads, checkAndSendLeadLimitNotification } = await import("./tenantLimitService");
            const limitCheck = await canTenantAddLeads(resolvedTenantId, 1);
            if (!limitCheck.allowed) {
              console.warn(`⚠️ [Chatbot] Tenant ${resolvedTenantId} reached monthly lead limit (${limitCheck.currentCount}/${limitCheck.maxLeads}). Skipping auto lead on delivery.`);
              checkAndSendLeadLimitNotification(resolvedTenantId).catch(console.error);
              return;
            }
          } catch {}
        }

        lead = await LeadModel.create({
          fullName: `WhatsApp Lead (${targetPhone.slice(-4)})`,
          phone: targetPhone,
          source: 'whatsapp',
          status: 'new',
          interestLevel: 'cold',
          tenantId: resolvedTenantId ? new mongoose.Types.ObjectId(resolvedTenantId) : null,
        });

        if (resolvedTenantId) {
          import("./tenantLimitService").then(({ checkAndSendLeadLimitNotification }) => {
            checkAndSendLeadLimitNotification(resolvedTenantId).catch(() => {});
          }).catch(() => {});
        }
      }

      await ConversationState.updateMany(
        { $or: [...(convTarget ? [{ phone: convTarget }] : []), ...(lidFromStatus ? [{ whatsappLid: lidFromStatus }] : []), { leadId: lead._id }] },
        { $set: { deliveryStatus: status, lastActiveAt: new Date() } }
      ).catch(() => {});

      // ── When message is READ (Blue ticks) ──
      // "user ke read pe mera next msg chla jaye buttons ke sath"
      if (status === 'read' && convTarget) {
        if (!lead.interestLevel) {
          await LeadModel.findByIdAndUpdate(lead._id, { interestLevel: 'cold' });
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
        const existingConv = await ConversationState.findOne({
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
    } catch (err: any) {
      console.error('[Chatbot] Error in onMessageStatus handler:', err.message || err);
    }
  });

  // 2. Trigger on Incoming User Messages (Tenant Isolated)
  onIncomingMessage(async (fromJid, text, _raw, tenantId) => {
    try {
      const rawRemoteJid = _raw?.key?.remoteJid || '';
      const lidJid = isLidJid(rawRemoteJid)
        ? cleanJid(rawRemoteJid)
        : (isLidJid(fromJid) ? cleanJid(fromJid) : undefined);

      const normPhone = isLidJid(fromJid) ? '' : normalizePhone(fromJid);
      const chatKey = normPhone || (isLidJid(fromJid) ? cleanJid(fromJid) : '');
      if (!chatKey) return;

      if (isFlooding(chatKey)) {
        console.warn(`[Security Alert] Throttled incoming message from WhatsApp ${chatKey} due to rapid message flooding.`);
        return;
      }

      console.log(`[Chatbot][${tenantId || 'master'}] Incoming message from ${chatKey}${lidJid ? ` (LID: ${lidJid})` : ''}: "${text ?? ''}"`);

      if (text === '[Voice Note - Unclear Audio]') {
        await sendText(
          chatKey,
          'Sorry, I could not hear that voice note clearly. Could you please type your question or send a clearer audio message? 🙏',
          tenantId
        );
        return;
      }

      const resolvedTenantId = (tenantId && tenantId !== 'master') ? tenantId : undefined;
      let lead = await findLeadByPhone(normPhone || chatKey, resolvedTenantId, lidJid);

      if (!lead) {
        if (resolvedTenantId) {
          try {
            const { canTenantAddLeads, checkAndSendLeadLimitNotification } = await import("./tenantLimitService");
            const limitCheck = await canTenantAddLeads(resolvedTenantId, 1);
            if (!limitCheck.allowed) {
              console.warn(`⚠️ [Chatbot] Tenant ${resolvedTenantId} reached monthly lead limit (${limitCheck.currentCount}/${limitCheck.maxLeads}). Skipping new lead registration.`);
              checkAndSendLeadLimitNotification(resolvedTenantId).catch(console.error);
              return;
            }
          } catch {}
        }

        console.log(`[Chatbot][${tenantId || 'master'}] ${normPhone ? `Number ${normPhone}` : `LID ${lidJid}`} is not registered in CRM. Creating active lead...`);
        const { autoAssignLead } = await import('./leadAssignmentService');
        const { computeLeadScore } = await import('./leadScoringService');
        const assignment = await autoAssignLead({ tenantId: resolvedTenantId || null });
        const initScore = computeLeadScore({ status: 'interested', interestLevel: 'hot', phone: normPhone || null });

        lead = await LeadModel.create({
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
          tenantId: resolvedTenantId ? new mongoose.Types.ObjectId(resolvedTenantId) : null,
        });

        if (resolvedTenantId) {
          import("./tenantLimitService").then(({ checkAndSendLeadLimitNotification }) => {
            checkAndSendLeadLimitNotification(resolvedTenantId).catch(() => {});
          }).catch(() => {});
        }
      }

      // 🎯 GUARANTEED IMMEDIATE HOT UPGRADE + Backfill real phone / whatsappLid if missing
      const leadSetUpdates: Record<string, any> = {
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
      lead = (await LeadModel.findByIdAndUpdate(lead._id, { $set: leadSetUpdates }, { new: true })) || lead;

      // Ensure ConversationState is in free conversational mode (currentStep: 'completed')
      await ConversationState.findOneAndUpdate(
        { $or: [{ phone: chatKey }, ...(lidJid ? [{ whatsappLid: lidJid }] : []), { leadId: lead._id }] },
        {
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
        },
        { upsert: true, new: true }
      ).catch(() => {});

// ── Per-Phone 3-Second Debounce Protection ──
      if (processingPhones.has(chatKey)) {
        console.log(`[Chatbot] Already processing reply for ${chatKey}. Buffering message...`);
      }

      const existing = debounceMap.get(chatKey);
      if (existing) {
        clearTimeout(existing.timer);
        if (text) existing.texts.push(text);
        existing.timer = setTimeout(async () => {
          const entry = debounceMap.get(chatKey);
          debounceMap.delete(chatKey);
          if (!entry || entry.texts.length === 0) return;

          processingPhones.add(chatKey);
          try {
            const combinedText = entry.texts.join('. ');
            await handleUserInteraction(chatKey, combinedText, entry.lead);
          } catch (err: any) {
            console.error('[Chatbot] Error processing debounced interaction:', err.message || err);
          } finally {
            processingPhones.delete(chatKey);
          }
        }, 3000);
      } else {
        const texts = text ? [text] : [];
        const timer = setTimeout(async () => {
          const entry = debounceMap.get(chatKey);
          debounceMap.delete(chatKey);
          if (!entry || entry.texts.length === 0) return;

          processingPhones.add(chatKey);
          try {
            const combinedText = entry.texts.join('. ');
            await handleUserInteraction(chatKey, combinedText, entry.lead);
          } catch (err: any) {
            console.error('[Chatbot] Error processing debounced interaction:', err.message || err);
          } finally {
            processingPhones.delete(chatKey);
          }
        }, 3000);

        debounceMap.set(chatKey, { texts, timer, lead, phone: chatKey });
      }
    } catch (err: any) {
      console.error('[Chatbot] Error handling incoming user message:', err.message || err);
    }
  });
}