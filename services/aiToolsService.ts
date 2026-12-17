import mongoose from 'mongoose';
import Lead from '../models/lead.model';
import FollowUpLog from '../models/followupLog.model';
import { LLMToolDefinition } from './llmService';
import {
  resolveCalendarRefreshToken,
  getCalendarBusySlots,
  createCalendarEvent,
  updateCalendarEvent,
  BusySlotRange,
} from './googleCalendar.service';
import { scheduleExactFollowUpAlert } from '../queues/followup.queue';
import { dispatchRealtimeAlert } from './notificationDispatcher';
import { sendSupportAlert } from './emailService';

export const AI_CRM_TOOLS: LLMToolDefinition[] = [
  {
    type: 'function',
    function: {
      name: 'check_calendar_availability',
      description:
        'Checks Google Calendar and CRM schedule to see if a specific date/time slot is free for a site visit, call, or follow-up, and returns available free time slots for that date.',
      parameters: {
        type: 'object',
        properties: {
          date: {
            type: 'string',
            description: 'Target date in YYYY-MM-DD format (Asia/Kolkata IST).',
          },
          time: {
            type: 'string',
            description: 'Optional preferred time in 24-hour HH:mm format (e.g. "16:00" for 4 PM).',
          },
        },
        required: ['date'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'book_or_reschedule_site_visit',
      description:
        'Books or reschedules a property site visit for this lead in CRM and Google Calendar ONLY after verifying the slot is free. Never use without a specific date and time.',
      parameters: {
        type: 'object',
        properties: {
          dateTimeISO: {
            type: 'string',
            description: 'Exact visit date and time in ISO 8601 format with +05:30 IST offset, e.g. "2026-12-18T16:00:00+05:30".',
          },
          notes: {
            type: 'string',
            description: 'Short summary of visit purpose or project name.',
          },
        },
        required: ['dateTimeISO'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'schedule_followup_or_call',
      description:
        'Schedules a phone callback or CRM follow-up reminder for this lead at a requested date/time and alerts the team.',
      parameters: {
        type: 'object',
        properties: {
          type: {
            type: 'string',
            enum: ['call', 'followup'],
            description: '"call" if the buyer asked for a phone call, "followup" for a follow-up check-in.',
          },
          dateTimeISO: {
            type: 'string',
            description: 'Scheduled date and time in ISO 8601 format with +05:30 IST offset, e.g. "2026-12-18T11:00:00+05:30".',
          },
          notes: {
            type: 'string',
            description: 'Short topic or buyer request note.',
          },
        },
        required: ['type', 'dateTimeISO'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'get_lead_current_schedule',
      description:
        'Fetches this buyer’s currently active scheduled site visit, call, or follow-up from the CRM.',
      parameters: {
        type: 'object',
        properties: {},
      },
    },
  },
];

function formatISTDateTime(date: Date): string {
  return date.toLocaleString('en-IN', {
    timeZone: 'Asia/Kolkata',
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
  });
}

function getISTDateString(date: Date): string {
  // Returns YYYY-MM-DD in Asia/Kolkata
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(date);
}

function parseISTDateAndOptionalTime(dateInput: string, timeInput?: string): Date | null {
  const rawDate = (dateInput || '').trim();
  if (!rawDate) return null;

  // Handle full ISO timestamp directly
  if (rawDate.includes('T')) {
    const hasTz = /[+-]\d{2}:?\d{2}$|Z$/i.test(rawDate);
    const d = new Date(hasTz ? rawDate : `${rawDate}+05:30`);
    return isNaN(d.getTime()) ? null : d;
  }

  let datePart = rawDate;
  if (/^today$/i.test(rawDate)) {
    datePart = getISTDateString(new Date());
  } else if (/^tomorrow$/i.test(rawDate)) {
    datePart = getISTDateString(new Date(Date.now() + 24 * 3600 * 1000));
  }

  if (!/^\d{4}-\d{2}-\d{2}$/.test(datePart)) {
    const parsed = new Date(rawDate);
    if (isNaN(parsed.getTime())) return null;
    datePart = getISTDateString(parsed);
  }

  if (!timeInput || !timeInput.trim()) {
    const d = new Date(`${datePart}T00:00:00+05:30`);
    return isNaN(d.getTime()) ? null : d;
  }

  const t = timeInput.trim().toLowerCase();
  const match = t.match(/^(\d{1,2})(?::(\d{2}))?\s*(am|pm)?$/i);
  if (!match) return null;

  let hour = parseInt(match[1], 10);
  const minute = parseInt(match[2] || '0', 10);
  const meridiem = match[3];
  if (meridiem === 'pm' && hour < 12) hour += 12;
  if (meridiem === 'am' && hour === 12) hour = 0;

  if (hour < 0 || hour > 23 || minute < 0 || minute > 59) return null;
  const hh = String(hour).padStart(2, '0');
  const mm = String(minute).padStart(2, '0');
  const d = new Date(`${datePart}T${hh}:${mm}:00+05:30`);
  return isNaN(d.getTime()) ? null : d;
}

async function getDayBusyRanges(
  tenantId: string | null | undefined,
  dayYYYYMMDD: string,
  excludeLeadId?: string
): Promise<{ busy: BusySlotRange[]; calendarConnected: boolean }> {
  const dayStart = new Date(`${dayYYYYMMDD}T00:00:00+05:30`);
  const dayEnd = new Date(`${dayYYYYMMDD}T23:59:59+05:30`);

  const crmQuery: Record<string, any> = {
    isDeleted: { $ne: true },
    'followUp.active': true,
    'followUp.overdueStatus': { $ne: 'resolved' },
    'followUp.date': { $gte: dayStart, $lte: dayEnd },
  };
  if (tenantId && mongoose.Types.ObjectId.isValid(tenantId)) {
    crmQuery.tenantId = new mongoose.Types.ObjectId(tenantId);
  }
  if (excludeLeadId && mongoose.Types.ObjectId.isValid(excludeLeadId)) {
    crmQuery._id = { $ne: new mongoose.Types.ObjectId(excludeLeadId) };
  }

  const [crmLeads, refreshToken] = await Promise.all([
    Lead.find(crmQuery).select('followUp.date followUp.message fullName').lean(),
    resolveCalendarRefreshToken(tenantId || null),
  ]);

  const busy: BusySlotRange[] = crmLeads
    .filter((l) => l.followUp?.date)
    .map((l) => {
      const start = new Date(l.followUp!.date!);
      return {
        start,
        end: new Date(start.getTime() + 30 * 60000),
        summary: `CRM Booking (${l.fullName || 'Lead'})`,
      };
    });

  let calendarConnected = false;
  if (refreshToken) {
    calendarConnected = true;
    const calBusy = await getCalendarBusySlots(refreshToken, dayStart, dayEnd);
    busy.push(...calBusy);
  }

  return { busy, calendarConnected };
}

function isRangeFree(busy: BusySlotRange[], slotStart: Date, durationMins = 30): { free: boolean; reason?: string } {
  const slotEnd = new Date(slotStart.getTime() + durationMins * 60000);
  for (const b of busy) {
    if (b.start < slotEnd && b.end > slotStart) {
      return { free: false, reason: b.summary || 'Already booked' };
    }
  }
  return { free: true };
}

function computeFreeSlotsForDay(busy: BusySlotRange[], dayYYYYMMDD: string): string[] {
  const candidates = ['10:00', '11:30', '14:30', '16:00', '17:30'];
  const now = Date.now();
  const freeLabels: string[] = [];

  for (const hhmm of candidates) {
    const slotDate = new Date(`${dayYYYYMMDD}T${hhmm}:00+05:30`);
    if (slotDate.getTime() <= now + 15 * 60000) continue; // Skip past slots
    if (isRangeFree(busy, slotDate, 30).free) {
      freeLabels.push(
        slotDate.toLocaleTimeString('en-IN', {
          timeZone: 'Asia/Kolkata',
          hour: 'numeric',
          minute: '2-digit',
          hour12: true,
        })
      );
    }
  }
  return freeLabels;
}

export interface AIToolExecutionContext {
  lead: any;
  tenantId?: string | null;
  projectDoc?: any;
  agencyName: string;
}

export async function executeAICrmTool(
  toolName: string,
  args: Record<string, any>,
  ctx: AIToolExecutionContext
): Promise<string> {
  const leadIdStr = String(ctx.lead._id);
  const tenantIdStr = ctx.tenantId ? String(ctx.tenantId) : null;

  if (toolName === 'get_lead_current_schedule') {
    const fresh = await Lead.findById(ctx.lead._id).select('followUp status interestLevel').lean();
    if (!fresh?.followUp?.active || !fresh.followUp.date) {
      return JSON.stringify({ hasActiveSchedule: false });
    }
    return JSON.stringify({
      hasActiveSchedule: true,
      dateTimeIST: formatISTDateTime(new Date(fresh.followUp.date)),
      message: fresh.followUp.message || 'Scheduled Follow-up',
      overdueStatus: fresh.followUp.overdueStatus || 'pending',
    });
  }

  if (toolName === 'check_calendar_availability') {
    const dateRaw = String(args.date || '').trim();
    const timeRaw = args.time ? String(args.time).trim() : undefined;
    const parsedDay = parseISTDateAndOptionalTime(dateRaw);
    if (!parsedDay) {
      return JSON.stringify({ error: 'Invalid date format. Use YYYY-MM-DD.' });
    }

    const dayYYYYMMDD = getISTDateString(parsedDay);
    const { busy, calendarConnected } = await getDayBusyRanges(tenantIdStr, dayYYYYMMDD, leadIdStr);
    const suggestedFreeSlots = computeFreeSlotsForDay(busy, dayYYYYMMDD);

    if (timeRaw) {
      const requested = parseISTDateAndOptionalTime(dayYYYYMMDD, timeRaw);
      if (!requested) {
        return JSON.stringify({
          error: 'Could not parse requested time.',
          date: dayYYYYMMDD,
          suggestedFreeSlots,
        });
      }
      if (requested.getTime() <= Date.now()) {
        return JSON.stringify({
          available: false,
          reason: 'Requested time is in the past.',
          requestedSlotFormatted: formatISTDateTime(requested),
          suggestedFreeSlots,
        });
      }

      const check = isRangeFree(busy, requested, 30);
      return JSON.stringify({
        available: check.free,
        requestedSlotFormatted: formatISTDateTime(requested),
        requestedISO: requested.toISOString(),
        conflictReason: check.reason || null,
        suggestedFreeSlots,
        calendarConnected,
      });
    }

    return JSON.stringify({
      date: dayYYYYMMDD,
      suggestedFreeSlots,
      busyCount: busy.length,
      calendarConnected,
    });
  }

  if (toolName === 'book_or_reschedule_site_visit') {
    const slotDate = parseISTDateAndOptionalTime(String(args.dateTimeISO || ''));
    if (!slotDate) {
      return JSON.stringify({ booked: false, error: 'Invalid dateTimeISO. Ask user for a valid date and time.' });
    }
    if (slotDate.getTime() <= Date.now()) {
      return JSON.stringify({ booked: false, error: 'Cannot book a site visit in the past. Ask for a future slot.' });
    }

    const dayYYYYMMDD = getISTDateString(slotDate);
    const { busy } = await getDayBusyRanges(tenantIdStr, dayYYYYMMDD, leadIdStr);
    const check = isRangeFree(busy, slotDate, 30);
    if (!check.free) {
      return JSON.stringify({
        booked: false,
        conflict: true,
        conflictReason: check.reason,
        requestedSlotFormatted: formatISTDateTime(slotDate),
        suggestedFreeSlots: computeFreeSlotsForDay(busy, dayYYYYMMDD),
      });
    }

    const formattedSlot = formatISTDateTime(slotDate);
    const projectName = ctx.projectDoc?.name || 'Property';
    const visitMessage = args.notes
      ? `Site Visit (${projectName}): ${String(args.notes).slice(0, 120)}`
      : `Site Visit Booked via WhatsApp AI for ${projectName}`;

    const existingLead = await Lead.findById(ctx.lead._id).select('followUp fullName phone email whatIsYourBudget extraFields').lean();

    await Lead.findByIdAndUpdate(ctx.lead._id, {
      $set: {
        'followUp.date': slotDate,
        'followUp.recurrence': 'once',
        'followUp.message': visitMessage,
        'followUp.active': true,
        'followUp.whatsappOptIn': true,
        'followUp.overdueStatus': existingLead?.followUp?.active ? 'rescheduled' : 'pending',
        ...(existingLead?.followUp?.active ? { 'followUp.rescheduledAt': new Date() } : {}),
        'followUp.notifiedAt': null,
        interestLevel: 'hot',
        status: 'interested',
        updatedAt: new Date(),
      },
    });

    // Google Calendar Create/Update
    try {
      const refreshToken = await resolveCalendarRefreshToken(tenantIdStr);
      if (refreshToken) {
        const updatedLead = await Lead.findById(ctx.lead._id);
        if (updatedLead) {
          if (existingLead?.followUp?.googleEventId) {
            await updateCalendarEvent(refreshToken, existingLead.followUp.googleEventId, updatedLead);
          } else {
            const calEvent = await createCalendarEvent(refreshToken, updatedLead);
            if (calEvent?.id) {
              await Lead.findByIdAndUpdate(ctx.lead._id, { $set: { 'followUp.googleEventId': calEvent.id } });
            }
          }
        }
      }
    } catch (calErr: any) {
      console.warn('[AI Tool Visit] Google Calendar warning:', calErr?.message || calErr);
    }

    await FollowUpLog.create({
      leadId: ctx.lead._id,
      message: visitMessage,
      type: 'whatsapp',
      status: 'pending',
      scheduledAt: slotDate,
    }).catch(() => {});

    await scheduleExactFollowUpAlert(leadIdStr, slotDate);

    dispatchRealtimeAlert({
      tenantId: tenantIdStr,
      leadId: leadIdStr,
      leadName: existingLead?.fullName || ctx.lead.fullName || 'Prospective Buyer',
      phone: existingLead?.phone || ctx.lead.phone || null,
      title: '🏠 Site Visit Booked via AI Chat',
      body: `${existingLead?.fullName || 'Buyer'} booked a site visit for ${formattedSlot} (${projectName}).`,
      category: 'visit_booked',
      priority: 'critical',
      sendWhatsAppToAdmin: true,
    }).catch(() => {});

    sendSupportAlert({
      subject: `🏠 New Site Visit Booked: ${existingLead?.fullName || 'Lead'} • ${formattedSlot}`,
      badge: '🏠 Site Visit Booked',
      title: `Site Visit Booked for ${existingLead?.fullName || 'Prospective Buyer'}`,
      lead: existingLead || ctx.lead,
      project: ctx.projectDoc,
      details: {
        'Scheduled Slot': formattedSlot,
        'Property / Project': projectName,
        'Booking Channel': 'WhatsApp AI Tool',
      },
      ctaText: 'Open Lead in CRM →',
    }).catch(() => {});

    return JSON.stringify({
      booked: true,
      formattedSlot,
      projectName,
    });
  }

  if (toolName === 'schedule_followup_or_call') {
    const reqType = args.type === 'call' ? 'call' : 'followup';
    const targetDate = parseISTDateAndOptionalTime(String(args.dateTimeISO || ''));
    if (!targetDate) {
      return JSON.stringify({ scheduled: false, error: 'Invalid dateTimeISO. Ask user for a date and time.' });
    }
    if (targetDate.getTime() <= Date.now()) {
      return JSON.stringify({ scheduled: false, error: 'Cannot schedule in the past. Ask for a future date/time.' });
    }

    const formattedSlot = formatISTDateTime(targetDate);
    const label = reqType === 'call' ? '📞 Callback Requested via AI Chat' : '📅 Follow-up Scheduled via AI Chat';
    const message = args.notes
      ? `${label}: ${String(args.notes).slice(0, 140)}`
      : `${label} for ${formattedSlot}`;

    const existingLead = await Lead.findById(ctx.lead._id).select('followUp fullName phone').lean();

    await Lead.findByIdAndUpdate(ctx.lead._id, {
      $set: {
        'followUp.date': targetDate,
        'followUp.recurrence': 'once',
        'followUp.message': message,
        'followUp.active': true,
        'followUp.whatsappOptIn': true,
        'followUp.overdueStatus': existingLead?.followUp?.active ? 'rescheduled' : 'pending',
        'followUp.notifiedAt': null,
        interestLevel: 'hot',
        status: 'interested',
        updatedAt: new Date(),
      },
    });

    try {
      const refreshToken = await resolveCalendarRefreshToken(tenantIdStr);
      if (refreshToken) {
        const updatedLead = await Lead.findById(ctx.lead._id);
        if (updatedLead) {
          if (existingLead?.followUp?.googleEventId) {
            await updateCalendarEvent(refreshToken, existingLead.followUp.googleEventId, updatedLead);
          } else {
            const calEvent = await createCalendarEvent(refreshToken, updatedLead);
            if (calEvent?.id) {
              await Lead.findByIdAndUpdate(ctx.lead._id, { $set: { 'followUp.googleEventId': calEvent.id } });
            }
          }
        }
      }
    } catch {}

    await FollowUpLog.create({
      leadId: ctx.lead._id,
      message,
      type: reqType === 'call' ? 'call' : 'whatsapp',
      status: 'pending',
      scheduledAt: targetDate,
    }).catch(() => {});

    await scheduleExactFollowUpAlert(leadIdStr, targetDate);

    dispatchRealtimeAlert({
      tenantId: tenantIdStr,
      leadId: leadIdStr,
      leadName: existingLead?.fullName || ctx.lead.fullName || 'Lead',
      phone: existingLead?.phone || ctx.lead.phone || null,
      title: reqType === 'call' ? '📞 Callback Scheduled via AI' : '📅 Follow-up Scheduled via AI',
      body: `${existingLead?.fullName || 'Lead'} requested a ${reqType} on ${formattedSlot}.`,
      category: reqType === 'call' ? 'callback_requested' : 'followup_scheduled',
      priority: 'high',
      sendWhatsAppToAdmin: true,
    }).catch(() => {});

    return JSON.stringify({
      scheduled: true,
      type: reqType,
      formattedSlot,
    });
  }

  return JSON.stringify({ error: `Unknown tool: ${toolName}` });
}
