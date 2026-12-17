"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.getLeadsController = exports.bulkRestoreLeadsController = exports.bulkDeleteLeadsController = exports.restoreLeadController = exports.deleteLeadController = exports.updateLeadController = exports.createLeadController = void 0;
const lead_model_1 = __importDefault(require("../models/lead.model"));
const messageService_1 = require("../services/messageService");
const adminAuth_1 = require("../middleware/adminAuth");
const tenantLimitService_1 = require("../services/tenantLimitService");
const leadAssignmentService_1 = require("../services/leadAssignmentService");
const leadScoringService_1 = require("../services/leadScoringService");
function extractFields(rawData) {
    const extracted = {
        fullName: null,
        email: null,
        phone: null,
        message: null,
        source: "facebook",
        extraFields: {},
    };
    if (!rawData)
        return extracted;
    const messageKeys = [
        "message",
        "description",
        "query",
        "requirement",
        "comment",
        "details",
        "note",
        "feedback",
    ];
    if (Array.isArray(rawData.field_data)) {
        for (const f of rawData.field_data) {
            const key = (f.name || "").toLowerCase();
            const val = f.values?.[0];
            if (!val)
                continue;
            if (key.includes("name"))
                extracted.fullName || (extracted.fullName = val);
            else if (key.includes("email"))
                extracted.email || (extracted.email = val);
            else if (key.includes("phone") || key.includes("mobile"))
                extracted.phone || (extracted.phone = val);
            else if (messageKeys.some((k) => key.includes(k)))
                extracted.message || (extracted.message = val);
            else
                extracted.extraFields[key] = val;
        }
    }
    for (const [key, val] of Object.entries(rawData)) {
        const k = key.toLowerCase();
        if (!val)
            continue;
        if (k.includes("name"))
            extracted.fullName || (extracted.fullName = val);
        else if (k.includes("email"))
            extracted.email || (extracted.email = val);
        else if (k.includes("phone"))
            extracted.phone || (extracted.phone = val);
        else if (messageKeys.some((m) => k.includes(m)))
            extracted.message || (extracted.message = val);
        else
            extracted.extraFields[k] = val;
    }
    if (!extracted.message) {
        const possibleMessage = Object.values(rawData).find((v) => typeof v === "string" && v.length > 10);
        if (possibleMessage)
            extracted.message = possibleMessage;
    }
    return extracted;
}
// ── Create Lead ───────────────────────────────────────────────────────────────
const createLeadController = async (req, res) => {
    try {
        const tenantId = req.tenantId || req.body.tenantId;
        // Real-time monthly limit check
        if (tenantId) {
            const check = await (0, tenantLimitService_1.canTenantAddLeads)(tenantId, 1);
            if (!check.allowed) {
                return res.status(403).json({
                    success: false,
                    error: check.error,
                    limitReached: true,
                    currentCount: check.currentCount,
                    maxLeads: check.maxLeads,
                });
            }
        }
        const { fullName: bodyFullName, email: bodyEmail, phone: bodyPhone, phoneVerified, whenAreYouPlanningToPurchase, whatIsYourBudget, source: bodySource, status: bodyStatus, followUp: bodyFollowUp, rawData, message: bodyMessage, note: bodyNote, assignedTo, assignedBy, interestLevel: bodyInterestLevel, interest: bodyInterest, projectId, } = req.body;
        const extracted = extractFields(rawData || {});
        const fullName = bodyFullName || extracted.fullName || "Unknown User";
        const email = bodyEmail || extracted.email || null;
        const phone = bodyPhone || extracted.phone || null;
        const message = bodyMessage ||
            extracted.message ||
            rawData?.message ||
            "No message provided";
        const finalBudget = whatIsYourBudget ||
            extracted.extraFields?.["what_is_your_budget_"] ||
            null;
        const finalTimeline = whenAreYouPlanningToPurchase ||
            extracted.extraFields?.["when_are_you_planning_to_purchase_"] ||
            null;
        const source = bodySource || extracted.source || "import";
        const rawInterest = bodyInterestLevel || bodyInterest || null;
        const finalInterest = rawInterest && ["hot", "warm", "cold"].includes(String(rawInterest).toLowerCase().trim())
            ? String(rawInterest).toLowerCase().trim()
            : null;
        if (!fullName && !email && !phone) {
            return res.status(400).json({ error: "Lead must include at least one of: fullName, email, or phone." });
        }
        const isContacted = bodyStatus && String(bodyStatus).toLowerCase() === "contacted";
        let finalAssignedTo = assignedTo || null;
        let finalAssignedBy = assignedBy || null;
        let finalAssignedAt = finalAssignedTo ? new Date() : null;
        if (!finalAssignedTo) {
            const autoAssigned = await (0, leadAssignmentService_1.autoAssignLead)({
                tenantId,
                projectId,
                whatIsYourBudget: finalBudget,
            });
            finalAssignedTo = autoAssigned.assignedTo;
            finalAssignedBy = autoAssigned.assignedBy;
            finalAssignedAt = autoAssigned.assignedAt;
        }
        const initialScore = (0, leadScoringService_1.computeLeadScore)({
            status: bodyStatus ? String(bodyStatus).toLowerCase() : "new",
            interestLevel: finalInterest,
            whatIsYourBudget: finalBudget,
            whenAreYouPlanningToPurchase: finalTimeline,
            phoneVerified: phoneVerified || false,
            phone,
            followUp: bodyFollowUp,
        });
        const lead = new lead_model_1.default({
            tenantId: tenantId || null,
            projectId: projectId || null,
            fullName,
            email,
            phone,
            phoneVerified: phoneVerified || false,
            whenAreYouPlanningToPurchase: finalTimeline,
            whatIsYourBudget: finalBudget,
            message,
            source,
            status: bodyStatus ? String(bodyStatus).toLowerCase() : "new",
            contactedAt: isContacted ? new Date() : null,
            firstResponseAt: isContacted ? new Date() : null,
            statusUpdatedAt: new Date(),
            interestLevel: finalInterest,
            followUp: bodyFollowUp || undefined,
            note: bodyNote || null,
            assignedTo: finalAssignedTo,
            assignedBy: finalAssignedBy,
            assignedAt: finalAssignedAt,
            leadScore: initialScore.score,
            scoreFactors: initialScore.factors,
            extraFields: extracted.extraFields,
            rawData: { ...rawData, extractedMessage: message, extraFields: extracted.extraFields },
        });
        await lead.save();
        console.log("🆕 New Lead Created:", String(lead._id), tenantId ? `(Tenant: ${tenantId})` : "");
        // Real-time limit threshold notification check (80% / 100%)
        if (tenantId) {
            (0, tenantLimitService_1.checkAndSendLeadLimitNotification)(tenantId).catch(console.error);
        }
        // Auto message (non-blocking)
        (async () => {
            try {
                await (0, messageService_1.sendMessageToLead)({ leadId: lead._id.toString(), messageType: "both" });
                console.log("📩 Auto message sent:", String(lead._id));
            }
            catch (err) {
                console.error("⚠️ Auto message failed:", err);
            }
        })();
        return res.status(201).json({ success: true, data: lead });
    }
    catch (err) {
        console.error("💥 Error createLeadController:", err);
        return res.status(500).json({
            success: false,
            error: err.message || "Failed to create lead",
        });
    }
};
exports.createLeadController = createLeadController;
// ── Update Lead ───────────────────────────────────────────────────────────────
const updateLeadController = async (req, res) => {
    try {
        const { id } = req.params;
        const updates = { ...req.body };
        const tenantFilter = (0, adminAuth_1.getTenantFilter)(req);
        if (updates.status) {
            updates.status = updates.status.toLowerCase();
            if (updates.status === "contacted") {
                updates.contactedAt = new Date();
            }
            updates.statusUpdatedAt = new Date();
        }
        if (Object.prototype.hasOwnProperty.call(updates, "interestLevel") ||
            Object.prototype.hasOwnProperty.call(updates, "interest")) {
            const raw = updates.interestLevel !== undefined ? updates.interestLevel : updates.interest;
            updates.interestLevel =
                raw && ["hot", "warm", "cold"].includes(String(raw).toLowerCase().trim())
                    ? String(raw).toLowerCase().trim()
                    : null;
        }
        const existingLead = await lead_model_1.default.findOne({ _id: id, ...tenantFilter });
        if (!existingLead)
            return res.status(404).json({ error: "Lead not found" });
        if (updates.status && updates.status !== "new" && !existingLead.firstResponseAt) {
            updates.firstResponseAt = new Date();
        }
        if (updates.assignedTo && updates.assignedTo !== existingLead.assignedTo) {
            updates.assignedAt = new Date();
        }
        const followUpSync = {};
        if (Object.prototype.hasOwnProperty.call(updates, "note")) {
            followUpSync["followUp.message"] = updates.note;
        }
        const updatedLead = await lead_model_1.default.findOneAndUpdate({ _id: id, ...tenantFilter }, {
            $set: {
                ...updates,
                ...followUpSync,
                rawData: updates.rawData
                    ? {
                        ...existingLead.rawData,
                        ...updates.rawData,
                        extraFields: {
                            ...existingLead.rawData?.extraFields,
                            ...updates.rawData?.extraFields,
                        },
                    }
                    : existingLead.rawData,
            },
        }, { new: true });
        if (updatedLead) {
            await (0, leadScoringService_1.recalculateAndSaveLeadScore)(updatedLead._id);
        }
        const refreshedLead = updatedLead ? await lead_model_1.default.findById(updatedLead._id).lean() : updatedLead;
        return res.status(200).json({ success: true, lead: refreshedLead, data: refreshedLead });
    }
    catch (err) {
        console.error("💥 Error updateLeadController:", err);
        return res.status(500).json({ error: "Failed to update lead" });
    }
};
exports.updateLeadController = updateLeadController;
// ── Delete Lead (soft) ────────────────────────────────────────────────────────
const deleteLeadController = async (req, res) => {
    try {
        const { id } = req.params;
        const tenantFilter = (0, adminAuth_1.getTenantFilter)(req);
        const lead = await lead_model_1.default.findOneAndUpdate({ _id: id, ...tenantFilter }, { isDeleted: true, deletedAt: new Date() }, { new: true });
        if (!lead)
            return res.status(404).json({ error: "Lead not found" });
        console.log("🗑️ Soft deleted lead:", String(lead._id));
        return res.status(200).json({
            success: true,
            message: "Lead moved to trash",
            data: { id: lead._id, deletedAt: lead.deletedAt },
        });
    }
    catch (err) {
        console.error("💥 Error delete Lead:", err);
        return res.status(500).json({ success: false, error: "Failed to delete lead" });
    }
};
exports.deleteLeadController = deleteLeadController;
// ── Restore Lead ──────────────────────────────────────────────────────────────
const restoreLeadController = async (req, res) => {
    try {
        const { id } = req.params;
        const tenantFilter = (0, adminAuth_1.getTenantFilter)(req);
        const lead = await lead_model_1.default.findOneAndUpdate({ _id: id, ...tenantFilter }, { isDeleted: false, deletedAt: null }, { new: true });
        if (!lead)
            return res.status(404).json({ error: "Lead not found" });
        return res.json({ success: true, message: "Lead restored successfully", data: lead });
    }
    catch (err) {
        console.error("Restore error:", err);
        return res.status(500).json({ error: "Failed to restore lead" });
    }
};
exports.restoreLeadController = restoreLeadController;
// ── Bulk Delete ───────────────────────────────────────────────────────────────
const bulkDeleteLeadsController = async (req, res) => {
    try {
        const { ids } = req.body;
        if (!Array.isArray(ids) || ids.length === 0) {
            return res.status(400).json({ success: false, error: "ids array is required" });
        }
        const tenantFilter = (0, adminAuth_1.getTenantFilter)(req);
        const result = await lead_model_1.default.updateMany({ _id: { $in: ids }, ...tenantFilter }, { isDeleted: true, deletedAt: new Date() });
        return res.json({
            success: true,
            message: "Leads moved to trash",
            modifiedCount: result.modifiedCount,
        });
    }
    catch (err) {
        console.error("💥 Bulk delete error:", err);
        return res.status(500).json({ success: false, error: "Bulk delete failed" });
    }
};
exports.bulkDeleteLeadsController = bulkDeleteLeadsController;
// ── Bulk Restore ──────────────────────────────────────────────────────────────
const bulkRestoreLeadsController = async (req, res) => {
    try {
        const { ids } = req.body;
        const tenantFilter = (0, adminAuth_1.getTenantFilter)(req);
        const result = await lead_model_1.default.updateMany({ _id: { $in: ids }, ...tenantFilter }, { isDeleted: false, deletedAt: null });
        return res.json({
            success: true,
            message: "Leads restored",
            modifiedCount: result.modifiedCount,
        });
    }
    catch (err) {
        console.error("Bulk restore error:", err);
        return res.status(500).json({ error: "Failed to restore" });
    }
};
exports.bulkRestoreLeadsController = bulkRestoreLeadsController;
// ── Get Leads ─────────────────────────────────────────────────────────────────
const getLeadsController = async (req, res) => {
    try {
        const { id, email, phone, source, followupFilter, interest, interestLevel } = req.query;
        const tenantFilter = (0, adminAuth_1.getTenantFilter)(req);
        if (id) {
            const lead = await lead_model_1.default.findOne({ _id: id, ...tenantFilter }).lean();
            if (!lead)
                return res.status(404).json({ error: "Lead not found" });
            return res.status(200).json(lead);
        }
        const filters = { isDeleted: false, ...tenantFilter };
        if (email && email !== "null" && email !== "")
            filters.email = String(email).trim().toLowerCase();
        if (phone && phone !== "null" && phone !== "")
            filters.phone = String(phone).trim();
        if (source && source !== "null" && source !== "")
            filters.source = source;
        const rawInterest = String(interest || interestLevel || "").toLowerCase().trim();
        if (rawInterest && rawInterest !== "all" && ["hot", "warm", "cold"].includes(rawInterest)) {
            filters.interestLevel = rawInterest;
        }
        if (followupFilter) {
            const now = new Date();
            if (followupFilter === "today") {
                const start = new Date();
                start.setHours(0, 0, 0, 0);
                const end = new Date();
                end.setHours(23, 59, 59, 999);
                filters["followUp.date"] = { $gte: start, $lte: end };
                filters["followUp.active"] = true;
            }
            if (followupFilter === "missed") {
                filters["followUp.date"] = { $lt: now };
                filters["followUp.active"] = true;
            }
            if (followupFilter === "week") {
                const start = new Date();
                start.setDate(start.getDate() - start.getDay());
                const end = new Date();
                end.setDate(end.getDate() + (6 - end.getDay()));
                end.setHours(23, 59, 59, 999);
                filters["followUp.date"] = { $gte: start, $lte: end };
                filters["followUp.active"] = true;
            }
            if (followupFilter === "next24") {
                const next24 = new Date(now.getTime() + 24 * 60 * 60 * 1000);
                filters["followUp.date"] = { $gte: now, $lte: next24 };
                filters["followUp.active"] = true;
            }
        }
        const sortMode = String(req.query.sortBy || "").toLowerCase();
        const sortSpec = sortMode === "score"
            ? { leadScore: -1, createdAt: -1 }
            : { createdAt: -1, receivedAt: -1 };
        const leads = await lead_model_1.default.find(filters).sort(sortSpec).lean();
        return res.status(200).json(leads);
    }
    catch (err) {
        console.error("💥 Error in getLeadsController:", err);
        return res.status(500).json({ error: "Failed to fetch leads" });
    }
};
exports.getLeadsController = getLeadsController;
//# sourceMappingURL=leadController.js.map