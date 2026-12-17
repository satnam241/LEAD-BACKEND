import Lead from '../models/lead.model';
import FbForm from '../models/fbForm.model';
import { normalizePhone } from './phone';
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

  let formName = '';
  if (formId) {
    try {
      const formUrl = `https://graph.facebook.com/${FB_VERSION}/${formId}?fields=name&access_token=${PAGE_TOKEN}`;
      const formData: any = await fetchWithRetry(formUrl, 3, 800);
      let originalName = formData?.name || '';

      originalName = originalName
        .replace(/'s form created.*/i, '')
        .replace(/form created.*/i, '')
        .replace(/Messenger\s*-\s*\d+/i, 'Messenger')
        .trim();

      formName = originalName.split(/\s+/).slice(0, 3).join(' ');
    } catch (err: any) {
      console.error('❌ Form fetch failed:', err?.message || err);
    }
  }

  const url = `https://graph.facebook.com/${FB_VERSION}/${leadgenId}?access_token=${PAGE_TOKEN}`;
  const leadData: any = await fetchWithRetry(url, 3, 800);
  if (!leadData?.field_data) {
    console.warn(`⚠️ FB lead ${leadgenId} returned without field_data, skipping.`);
    return null;
  }

  const fields: Record<string, any> = {};
  for (const f of leadData.field_data) {
    const key = (f.name || '').trim().replace(/[^\w]/g, '_').toLowerCase();
    fields[key] = f.values?.[0] ?? '';
  }

  const messageKeys = ['message', 'description', 'query', 'requirement', 'comment', 'details'];
  let message: string | null = null;
  for (const key of Object.keys(fields)) {
    if (messageKeys.some((m) => key.includes(m))) {
      message = fields[key];
      break;
    }
  }
  if (!message) {
    const possible = Object.values(fields).find((v) => typeof v === 'string' && v.length > 10);
    message = (possible as string) || 'No message provided';
  }

  const email = fields.email || null;
  const rawPhone = fields.phone_number || fields.phone || null;
  const phone = rawPhone ? normalizePhone(rawPhone) : null;

  let matchedProjectId = null;
  let matchedTenantId = null;
  if (formId) {
    try {
      let fbForm = await FbForm.findOne({ formId });
      if (fbForm) {
        if (fbForm.projectId) matchedProjectId = fbForm.projectId;
        if (fbForm.tenantId) matchedTenantId = fbForm.tenantId;
      } else {
        const Tenant = (await import('../models/tenant.model')).default;
        const matchingTenant = await Tenant.findOne({ 'facebookConfig.formIds': formId });
        if (matchingTenant) {
          matchedTenantId = matchingTenant._id;
        }
        fbForm = await FbForm.create({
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

  const budgetVal = fields.what_is_your_budget || fields.budget || null;
  const timelineVal = fields.when_are_you_planning_to_purchase || fields.timeline || null;
  const phoneVerified = fields.phone_number_verified === 'true';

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
