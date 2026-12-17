import { google } from "googleapis";
import { oauth2Client } from "../config/google";
import Admin from "../models/admin.model";
import Tenant from "../models/tenant.model";
import mongoose from "mongoose";

const getCalendarClient = async (refreshToken: string) => {
  oauth2Client.setCredentials({
    refresh_token: refreshToken,
  });

  await oauth2Client.getAccessToken();

  return google.calendar({
    version: "v3",
    auth: oauth2Client,
  });
};

// ✅ FIX — sirf us specific admin ka token clear/disconnect karo jiska refreshToken
// invalid nikla, na ki `updateMany({}, ...)` se sabhi admins ka. Saath hi
// refreshToken bhi clear kiya taaki controllers ka `if (admin?.googleCalendar?.refreshToken)`
// check false ho jaye aur dobara-dobara retry na ho, log spam na ho.
async function handleInvalidGrant(refreshToken: string) {
  try {
    await Admin.findOneAndUpdate(
      { "googleCalendar.refreshToken": refreshToken },
      {
        $set: { "googleCalendar.isConnected": false },
        $unset: { "googleCalendar.refreshToken": "" },
      }
    );
    console.log("Google Calendar: invalid/expired refresh token cleared for affected admin");
  } catch (cleanupErr) {
    console.error("Failed to clear invalid Google refresh token:", cleanupErr);
  }
}

function isInvalidGrantError(err: any): boolean {
  return (
    err?.message?.includes("invalid_grant") ||
    err?.response?.data?.error === "invalid_grant"
  );
}

export const createCalendarEvent = async (refreshToken: string, lead: any) => {
  try {
    const calendar = await getCalendarClient(refreshToken);
    const isSiteVisit = (lead.followUp?.message || '').toLowerCase().includes('site visit');
    const summaryPrefix = isSiteVisit ? '🏡 Site Visit' : '📅 Lead Follow-up';
    const frontendBaseUrl = process.env.FRONTEND_URL1 || process.env.FRONTEND_URL || 'http://localhost:3000';
    const crmLink = lead._id ? `${frontendBaseUrl.replace(/\/$/, '')}/leads?leadId=${lead._id}` : frontendBaseUrl;

    const response = await calendar.events.insert({
      calendarId: "primary",

      requestBody: {
        summary: `${summaryPrefix} • ${lead.fullName || 'Lead'}`,

        description: `Lead Details:
Name: ${lead.fullName || '—'}
Phone: ${lead.phone || '—'}
Email: ${lead.email || '—'}
Budget: ${lead.whatIsYourBudget || '—'}
Note / Purpose: ${lead.followUp?.message || '—'}

CRM Profile: ${crmLink}
`,

        start: {
          dateTime: new Date(lead.followUp.date).toISOString(),
          timeZone: "Asia/Kolkata",
        },

        end: {
          dateTime: new Date(
            new Date(lead.followUp.date).getTime() + 30 * 60000,
          ).toISOString(),
          timeZone: "Asia/Kolkata",
        },

        reminders: {
          useDefault: false,

          overrides: [
            {
              method: "email",
              minutes: 1440,
            },

            {
              method: "popup",
              minutes: 60,
            },
          ],
        },
      },
    });

    console.log("EVENT CREATED:", response.data);

    return response.data;
  } catch (err: any) {
    console.log("Google Calendar Error:", err?.message);

    if (isInvalidGrantError(err)) {
      await handleInvalidGrant(refreshToken);
    }

    throw err;
  }
};

export const updateCalendarEvent = async (
  refreshToken: string,
  eventId: string,
  lead: any,
) => {
  try {
    const calendar = await getCalendarClient(refreshToken);

    // ✅ FIX — pehle .split('T')[0] se sirf date (e.g. "2026-07-23") bhej rahe the,
    // jo `dateTime` field ke liye invalid hai (Google ko poora RFC3339 datetime
    // chahiye). Ab poora ISO datetime bhejte hain, aur start/end alag time
    // (30 min gap) rakhte hain — jaisa createCalendarEvent mein hai.
    const startDateTime = new Date(lead.followUp.date).toISOString();
    const endDateTime = new Date(
      new Date(lead.followUp.date).getTime() + 30 * 60000,
    ).toISOString();

    const response = await calendar.events.update({
      calendarId: "primary",
      eventId,

      requestBody: {
        summary: `Lead Follow-up • ${lead.fullName}`,

        description: `

Phone:
${lead.phone}

Email:
${lead.email}

Message:
${lead.followUp?.message}

`,

        start: {
          dateTime: startDateTime,
          timeZone: "Asia/Kolkata",
        },
        end: {
          dateTime: endDateTime,
          timeZone: "Asia/Kolkata",
        },
      },
    });

    console.log("EVENT UPDATED:", response.data);

    return response.data;
  } catch (err: any) {
    console.log("UPDATE ERROR:", err?.message ?? err);

    // ✅ FIX — invalid_grant handling yahan bhi add ki, pehle missing thi
    if (isInvalidGrantError(err)) {
      await handleInvalidGrant(refreshToken);
    }

    throw err;
  }
};

export const deleteCalendarEvent = async (
  refreshToken: string,
  eventId: string,
) => {
  try {
    const calendar = await getCalendarClient(refreshToken);

    await calendar.events.delete({
      calendarId: "primary",
      eventId,
    });

    console.log("EVENT DELETED");

    return true;
  } catch (err: any) {
    console.log("DELETE ERROR:", err?.message ?? err);

    // ✅ FIX — invalid_grant handling yahan bhi add ki, pehle missing thi
    if (isInvalidGrantError(err)) {
      await handleInvalidGrant(refreshToken);
    }

    throw err;
  }
};

export async function resolveCalendarRefreshToken(
  tenantId?: string | mongoose.Types.ObjectId | null
): Promise<string | null> {
  try {
    if (tenantId && mongoose.Types.ObjectId.isValid(String(tenantId))) {
      const tenant = await Tenant.findById(tenantId).lean();
      if (tenant?.googleConfig?.isConnected && tenant.googleConfig?.refreshToken) {
        return tenant.googleConfig.refreshToken;
      }
      const tenantAdmin = await Admin.findOne({
        tenantId,
        "googleCalendar.isConnected": true,
        "googleCalendar.refreshToken": { $exists: true, $ne: "" },
      }).lean();
      if (tenantAdmin?.googleCalendar?.refreshToken) {
        return tenantAdmin.googleCalendar.refreshToken;
      }
    }

    const admin = await Admin.findOne({
      "googleCalendar.isConnected": true,
      "googleCalendar.refreshToken": { $exists: true, $ne: "" },
    }).lean();
    return admin?.googleCalendar?.refreshToken || null;
  } catch {
    return null;
  }
}

export interface BusySlotRange {
  start: Date;
  end: Date;
  summary?: string;
}

export async function getCalendarBusySlots(
  refreshToken: string,
  timeMin: Date,
  timeMax: Date
): Promise<BusySlotRange[]> {
  try {
    const calendar = await getCalendarClient(refreshToken);
    const res = await calendar.events.list({
      calendarId: "primary",
      timeMin: timeMin.toISOString(),
      timeMax: timeMax.toISOString(),
      singleEvents: true,
      orderBy: "startTime",
      maxResults: 50,
    });

    const items = res.data.items || [];
    const busy: BusySlotRange[] = [];

    for (const ev of items) {
      if (ev.status === "cancelled" || ev.transparency === "transparent") continue;
      const startRaw = ev.start?.dateTime || ev.start?.date;
      const endRaw = ev.end?.dateTime || ev.end?.date;
      if (!startRaw || !endRaw) continue;
      busy.push({
        start: new Date(startRaw),
        end: new Date(endRaw),
        summary: ev.summary || undefined,
      });
    }

    return busy;
  } catch (err: any) {
    console.warn("Google Calendar availability check warning:", err?.message || err);
    if (isInvalidGrantError(err)) {
      await handleInvalidGrant(refreshToken);
    }
    return [];
  }
}

export async function checkCalendarAvailability(
  refreshToken: string,
  slotStart: Date,
  durationMins: number = 30
): Promise<{ available: boolean; conflictSummary?: string }> {
  const slotEnd = new Date(slotStart.getTime() + durationMins * 60000);
  const windowMin = new Date(slotStart.getTime() - 60 * 60000);
  const windowMax = new Date(slotEnd.getTime() + 60 * 60000);

  const busy = await getCalendarBusySlots(refreshToken, windowMin, windowMax);
  for (const b of busy) {
    if (b.start < slotEnd && b.end > slotStart) {
      return { available: false, conflictSummary: b.summary };
    }
  }
  return { available: true };
}