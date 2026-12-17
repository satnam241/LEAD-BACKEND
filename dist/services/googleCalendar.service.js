"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.deleteCalendarEvent = exports.updateCalendarEvent = exports.createCalendarEvent = void 0;
exports.resolveCalendarRefreshToken = resolveCalendarRefreshToken;
exports.getCalendarBusySlots = getCalendarBusySlots;
exports.checkCalendarAvailability = checkCalendarAvailability;
const googleapis_1 = require("googleapis");
const google_1 = require("../config/google");
const admin_model_1 = __importDefault(require("../models/admin.model"));
const tenant_model_1 = __importDefault(require("../models/tenant.model"));
const mongoose_1 = __importDefault(require("mongoose"));
const getCalendarClient = async (refreshToken) => {
    google_1.oauth2Client.setCredentials({
        refresh_token: refreshToken,
    });
    await google_1.oauth2Client.getAccessToken();
    return googleapis_1.google.calendar({
        version: "v3",
        auth: google_1.oauth2Client,
    });
};
// ✅ FIX — sirf us specific admin ka token clear/disconnect karo jiska refreshToken
// invalid nikla, na ki `updateMany({}, ...)` se sabhi admins ka. Saath hi
// refreshToken bhi clear kiya taaki controllers ka `if (admin?.googleCalendar?.refreshToken)`
// check false ho jaye aur dobara-dobara retry na ho, log spam na ho.
async function handleInvalidGrant(refreshToken) {
    try {
        await admin_model_1.default.findOneAndUpdate({ "googleCalendar.refreshToken": refreshToken }, {
            $set: { "googleCalendar.isConnected": false },
            $unset: { "googleCalendar.refreshToken": "" },
        });
        console.log("Google Calendar: invalid/expired refresh token cleared for affected admin");
    }
    catch (cleanupErr) {
        console.error("Failed to clear invalid Google refresh token:", cleanupErr);
    }
}
function isInvalidGrantError(err) {
    return (err?.message?.includes("invalid_grant") ||
        err?.response?.data?.error === "invalid_grant");
}
const createCalendarEvent = async (refreshToken, lead) => {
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
                    dateTime: new Date(new Date(lead.followUp.date).getTime() + 30 * 60000).toISOString(),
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
    }
    catch (err) {
        console.log("Google Calendar Error:", err?.message);
        if (isInvalidGrantError(err)) {
            await handleInvalidGrant(refreshToken);
        }
        throw err;
    }
};
exports.createCalendarEvent = createCalendarEvent;
const updateCalendarEvent = async (refreshToken, eventId, lead) => {
    try {
        const calendar = await getCalendarClient(refreshToken);
        // ✅ FIX — pehle .split('T')[0] se sirf date (e.g. "2026-07-23") bhej rahe the,
        // jo `dateTime` field ke liye invalid hai (Google ko poora RFC3339 datetime
        // chahiye). Ab poora ISO datetime bhejte hain, aur start/end alag time
        // (30 min gap) rakhte hain — jaisa createCalendarEvent mein hai.
        const startDateTime = new Date(lead.followUp.date).toISOString();
        const endDateTime = new Date(new Date(lead.followUp.date).getTime() + 30 * 60000).toISOString();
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
    }
    catch (err) {
        console.log("UPDATE ERROR:", err?.message ?? err);
        // ✅ FIX — invalid_grant handling yahan bhi add ki, pehle missing thi
        if (isInvalidGrantError(err)) {
            await handleInvalidGrant(refreshToken);
        }
        throw err;
    }
};
exports.updateCalendarEvent = updateCalendarEvent;
const deleteCalendarEvent = async (refreshToken, eventId) => {
    try {
        const calendar = await getCalendarClient(refreshToken);
        await calendar.events.delete({
            calendarId: "primary",
            eventId,
        });
        console.log("EVENT DELETED");
        return true;
    }
    catch (err) {
        console.log("DELETE ERROR:", err?.message ?? err);
        // ✅ FIX — invalid_grant handling yahan bhi add ki, pehle missing thi
        if (isInvalidGrantError(err)) {
            await handleInvalidGrant(refreshToken);
        }
        throw err;
    }
};
exports.deleteCalendarEvent = deleteCalendarEvent;
async function resolveCalendarRefreshToken(tenantId) {
    try {
        if (tenantId && mongoose_1.default.Types.ObjectId.isValid(String(tenantId))) {
            const tenant = await tenant_model_1.default.findById(tenantId).lean();
            if (tenant?.googleConfig?.isConnected && tenant.googleConfig?.refreshToken) {
                return tenant.googleConfig.refreshToken;
            }
            const tenantAdmin = await admin_model_1.default.findOne({
                tenantId,
                "googleCalendar.isConnected": true,
                "googleCalendar.refreshToken": { $exists: true, $ne: "" },
            }).lean();
            if (tenantAdmin?.googleCalendar?.refreshToken) {
                return tenantAdmin.googleCalendar.refreshToken;
            }
        }
        const admin = await admin_model_1.default.findOne({
            "googleCalendar.isConnected": true,
            "googleCalendar.refreshToken": { $exists: true, $ne: "" },
        }).lean();
        return admin?.googleCalendar?.refreshToken || null;
    }
    catch {
        return null;
    }
}
async function getCalendarBusySlots(refreshToken, timeMin, timeMax) {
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
        const busy = [];
        for (const ev of items) {
            if (ev.status === "cancelled" || ev.transparency === "transparent")
                continue;
            const startRaw = ev.start?.dateTime || ev.start?.date;
            const endRaw = ev.end?.dateTime || ev.end?.date;
            if (!startRaw || !endRaw)
                continue;
            busy.push({
                start: new Date(startRaw),
                end: new Date(endRaw),
                summary: ev.summary || undefined,
            });
        }
        return busy;
    }
    catch (err) {
        console.warn("Google Calendar availability check warning:", err?.message || err);
        if (isInvalidGrantError(err)) {
            await handleInvalidGrant(refreshToken);
        }
        return [];
    }
}
async function checkCalendarAvailability(refreshToken, slotStart, durationMins = 30) {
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
//# sourceMappingURL=googleCalendar.service.js.map