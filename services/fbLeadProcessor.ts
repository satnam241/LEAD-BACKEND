import Lead from '../models/lead.model';
import FbForm from '../models/fbForm.model';
import { extractLeadFields } from '../utils/fbFieldExtractor';
import fetchWithRetry from './fetchWithRetry';
import { sendMessageToLead } from './messageService';
import { autoAssignLead } from './leadAssignmentService';
import { computeLeadScore } from './leadScoringService';

const FB_VERSION = process.env.FB_GRAPH_VERSION || 'v23.0';
const PAGE_TOKEN = process.env.FB_PAGE_ACCESS_TOKEN;

export interface FbLeadWebhookEvent {
  leadgenId: string;
  formId?: string;
}

async function fetchFormDisplayName(formId: string): Promise<string> {
  try {
    const formUrl = `https://graph.facebook.com/${FB_VERSION}/${formId}?fields=name&access_token=${PAGE_TOKEN}`;
    const formData: any = await fetchWithRetry(formUrl, 3, 800);
    let originalName = formData?.name || '';

    originalName = originalName
      .replace(/'s form created.*/i, '')
      .replace(/form created.*/i, '')
      .replace(/Messenger\s*-\s*\d+/i, 'Messenger')
      .trim();

    return originalName.split(/\s+/).slice(0, 3).join(' ');
  } catch (err: any) {
    console.error('❌ Form fetch failed:', err?.message || err);
    return '';
  }
}

/**
 * Processes a single Facebook leadgen webhook event and returns the newly created leadId (or null if skipped).
 * Throws on transient Graph API errors so BullMQ can retry with exponential backoff.
 */
export async function processFacebookLeadEvent(event: FbLeadWebhookEvent): Promise<string | null> {
  const { leadgenId, formId } = event;
  if (!leadgenId) return null;

  console.log('📥 New FB Lead:', leadgenId);

  const already = await Lead.findOne({ 'rawData.id': leadgenId }).select('_id').lean();
  if (already) {
    console.log('↩️ Duplicate skipped');
    return null;
  }

  let formName = formId ? await fetchFormDisplayName(formId) : '';

  const url = `https://graph.facebook.com/${FB_VERSION}/${leadgenId}?access_token=${PAGE_TOKEN}`;
  const leadData: any = await fetchWithRetry(url, 3, 800);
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

  const extracted = extractLeadFields(leadData);
  const fullName = extracted.fullName || 'Unknown';
  const email = extracted.email;
  const phone = extracted.phone;
  const message = extracted.message || 'No message provided';

  let matchedProjectId = null;
  let matchedTenantId = null;
  if (resolvedFormId) {
    try {
      let fbForm = await FbForm.findOne({ formId: resolvedFormId });
      if (fbForm) {
        if (fbForm.projectId) matchedProjectId = fbForm.projectId;
        if (fbForm.tenantId) matchedTenantId = fbForm.tenantId;
      } else {
        const Tenant = (await import('../models/tenant.model')).default;
        const matchingTenant = await Tenant.findOne({ 'facebookConfig.formIds': resolvedFormId });
        if (matchingTenant) {
          matchedTenantId = matchingTenant._id;
        }
        fbForm = await FbForm.create({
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
    } catch (formErr: any) {
      console.error('⚠️ Error checking/upserting FbForm in webhook:', formErr?.message || formErr);
    }
  }

  if (!matchedTenantId) {
    try {
      const Tenant = (await import('../models/tenant.model')).default;
      const masterTenant = await Tenant.findOne({ isMaster: true });
      if (masterTenant) matchedTenantId = masterTenant._id;
    } catch {}
  }

  if (matchedTenantId) {
    try {
      const { canTenantAddLeads, checkAndSendLeadLimitNotification } = await import('./tenantLimitService');
      const limitCheck = await canTenantAddLeads(matchedTenantId as any, 1);
      if (!limitCheck.allowed) {
        console.warn(
          `⚠️ [FB Webhook] Tenant ${matchedTenantId} reached monthly lead limit (${limitCheck.currentCount}/${limitCheck.maxLeads}). Ingestion paused.`
        );
        checkAndSendLeadLimitNotification(matchedTenantId as any).catch(console.error);
        return null;
      }
    } catch (limErr: any) {
      console.error('⚠️ Error checking tenant limit in FB webhook:', limErr?.message || limErr);
    }
  }

  const budgetVal = extracted.whatIsYourBudget;
  const timelineVal = extracted.whenAreYouPlanningToPurchase;
  const phoneVerified = extracted.phoneVerified;

  const assignment = await autoAssignLead({
    tenantId: matchedTenantId as any,
    projectId: matchedProjectId as any,
    whatIsYourBudget: budgetVal,
  });

  const initialScore = computeLeadScore({
    status: 'new',
    phoneVerified,
    phone,
    whatIsYourBudget: budgetVal,
    whenAreYouPlanningToPurchase: timelineVal,
  });

  const newLead = await Lead.create({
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
        const { checkAndSendLeadLimitNotification } = await import('./tenantLimitService');
        await checkAndSendLeadLimitNotification(matchedTenantId as any);
      } catch {}
    })();
  }

  return leadIdStr;
}

export async function dispatchFbAutoWelcome(leadId: string): Promise<void> {
  await sendMessageToLead({ leadId });
  console.log('📩 Auto message sent to new FB lead:', leadId);
}
