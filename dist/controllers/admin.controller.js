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
exports.resetPasswordWithToken = exports.adminExportMonthlyReport = exports.getNotifications = exports.adminAdvancedMonthlyReport = exports.getPendingReminderCount = exports.markAsContacted = exports.getReminderLeads = exports.adminUpdateProfile = exports.adminGetProfile = exports.importLeadsController = exports.adminStatsSummary = exports.adminDailyStats = exports.adminDeleteLead = exports.adminUpdateLead = exports.adminExportLeads = exports.adminGetLeads = exports.changePasswordLoggedIn = exports.forgotPassword = exports.adminLogin = exports.adminSignup = void 0;
const bcryptjs_1 = __importDefault(require("bcryptjs"));
const jsonwebtoken_1 = __importDefault(require("jsonwebtoken"));
const json2csv_1 = require("json2csv");
const admin_model_1 = __importDefault(require("../models/admin.model"));
const tenant_model_1 = __importDefault(require("../models/tenant.model"));
const lead_model_1 = __importDefault(require("../models/lead.model"));
const exceljs_1 = __importDefault(require("exceljs"));
const xlsx_1 = __importDefault(require("xlsx"));
const adminAuth_1 = require("../middleware/adminAuth");
const getEmail = (row) => {
    const possibleKeys = [
        "email", "Email", "EMAIL", "email_address", "Email Address",
        "E-mail", "e-mail", "Mail", "mail", "contact_email", "Contact Email",
    ];
    for (const key of possibleKeys) {
        if (row[key] && row[key] !== "null" && row[key] !== "")
            return String(row[key]).trim();
    }
    return null;
};
const getPhone = (row) => {
    const possibleKeys = [
        "phone", "Phone", "PHONE", "mobile", "Mobile", "MOBILE",
        "contact", "Contact", "Phone Number", "Mobile Number", "Contact Number",
    ];
    for (const key of possibleKeys) {
        if (row[key] && row[key] !== "null" && row[key] !== "")
            return String(row[key]).trim();
    }
    return null;
};
const JWT_SECRET = process.env.JWT_SECRET || "supersecret";
const FRONTEND_URL = process.env.FRONTEND_URL;
const FRONTEND_URL1 = process.env.FRONTEND_URL1;
// ── Admin Signup ──────────────────────────────────────────────────────────────
const adminSignup = async (req, res) => {
    try {
        const { email, password, name } = req.body;
        if (!name || name.trim().length === 0)
            return res.status(400).json({ success: false, error: "Name is required" });
        const existingAdmin = await admin_model_1.default.findOne();
        if (existingAdmin)
            return res.status(400).json({ success: false, error: "Admin already exists. Signup disabled." });
        const hashedPassword = await bcryptjs_1.default.hash(password, 10);
        const admin = new admin_model_1.default({ email, password: hashedPassword, name: name.trim() });
        await admin.save();
        res.status(201).json({ success: true, message: "Admin created successfully" });
    }
    catch (err) {
        console.error("Admin signup error:", err);
        res.status(500).json({ success: false, error: "Server error" });
    }
};
exports.adminSignup = adminSignup;
// ── Admin Login ───────────────────────────────────────────────────────────────
const adminLogin = async (req, res) => {
    try {
        const { email, password } = req.body;
        const admin = await admin_model_1.default.findOne({ email });
        if (!admin)
            return res.status(400).json({ success: false, error: "Invalid credentials" });
        const isMatch = await bcryptjs_1.default.compare(password, admin.password);
        if (!isMatch)
            return res.status(400).json({ success: false, error: "Invalid credentials" });
        let rawTenantId = admin.tenantId;
        if (!rawTenantId) {
            const masterTenant = await tenant_model_1.default.findOne({ isMaster: true });
            if (masterTenant) {
                rawTenantId = masterTenant._id;
                admin.tenantId = masterTenant._id;
                await admin.save();
            }
        }
        let role = admin.role;
        if (!role) {
            role = admin.tenantId ? "tenant_admin" : "super_admin";
        }
        const tenantId = rawTenantId ? String(rawTenantId) : undefined;
        const token = jsonwebtoken_1.default.sign({
            id: admin._id,
            userId: admin._id,
            role,
            tenantId,
            email: admin.email,
        }, JWT_SECRET, { expiresIn: "24h" });
        res.json({
            success: true,
            token,
            admin: {
                id: admin._id,
                _id: admin._id,
                email: admin.email,
                name: admin.name,
                role,
                tenantId,
                companyName: admin.companyName || null,
                status: admin.status || "active",
            },
        });
    }
    catch (err) {
        console.error("Admin login error:", err);
        res.status(500).json({ success: false, error: "Server error" });
    }
};
exports.adminLogin = adminLogin;
// ── Forgot Password ────────────────────────
const emailService_1 = require("../services/emailService");
// forgotPassword function ko ye replace karo
const forgotPassword = async (req, res) => {
    try {
        const { email } = req.body;
        const admin = await admin_model_1.default.findOne({ email });
        if (!admin)
            return res.status(404).json({ success: false, error: "Admin not found" });
        const token = jsonwebtoken_1.default.sign({ id: admin._id }, JWT_SECRET, { expiresIn: "15m" });
        const resetLink = `${FRONTEND_URL1}/reset-password/${token}`;
        await (0, emailService_1.sendEmail)(admin.email, "Password Reset Request", `<p>Click the link to reset your password (valid 15 mins):</p><a href="${resetLink}">${resetLink}</a>`);
        res.json({ success: true, message: "Reset link sent to email" });
    }
    catch (err) {
        console.error("Forgot password error:", err);
        res.status(500).json({ success: false, error: "Server error" });
    }
};
exports.forgotPassword = forgotPassword;
// ── Change Password (logged in) ───────────────────────────────────────────────
const changePasswordLoggedIn = async (req, res) => {
    try {
        const authHeader = req.headers.authorization;
        if (!authHeader?.startsWith("Bearer "))
            return res.status(401).json({ success: false, error: "Unauthorized" });
        const token = authHeader.split(" ")[1];
        let decoded;
        try {
            decoded = jsonwebtoken_1.default.verify(token, JWT_SECRET);
        }
        catch {
            return res.status(401).json({ success: false, error: "Invalid token" });
        }
        const { currentPassword, newPassword } = req.body;
        if (!currentPassword || !newPassword)
            return res.status(400).json({ success: false, error: "Current and new password required" });
        const admin = await admin_model_1.default.findById(decoded.id);
        if (!admin)
            return res.status(404).json({ success: false, error: "Admin not found" });
        const isMatch = await bcryptjs_1.default.compare(currentPassword, admin.password);
        if (!isMatch)
            return res.status(400).json({ success: false, error: "Current password incorrect" });
        admin.password = await bcryptjs_1.default.hash(newPassword, 10);
        await admin.save();
        res.json({ success: true, message: "Password changed successfully" });
    }
    catch (err) {
        console.error("Change password error:", err);
        res.status(500).json({ success: false, error: "Server error" });
    }
};
exports.changePasswordLoggedIn = changePasswordLoggedIn;
// ── Get All Leads ─────────────────────────────────────────────────────────────
const adminGetLeads = async (req, res) => {
    try {
        const { page = "1", limit = "10", status, source, search, dateFrom, dateTo, interest, interestLevel, followupFilter, followup, sortBy, } = req.query;
        const tenantFilter = (0, adminAuth_1.getTenantFilter)(req);
        const filter = { isDeleted: false, ...tenantFilter };
        const andConditions = [];
        // ✅ FIX: Status filter — accept any case, store lowercase
        if (status)
            filter.status = status.toLowerCase();
        if (source)
            filter.source = source;
        // 🎯 Filter by Lead Temperature (Hot, Warm, Cold)
        const rawInterest = (interest || interestLevel || "").toLowerCase().trim();
        if (rawInterest && rawInterest !== "all" && ["hot", "warm", "cold"].includes(rawInterest)) {
            let matchedLeadIds = [];
            try {
                const ConversationState = (await Promise.resolve().then(() => __importStar(require("../models/conversationState.model")))).default;
                const states = await ConversationState.find(tenantFilter).lean();
                for (const s of states) {
                    const comp = s.attemptCount === 0 ? 'cold' : (s.completedAt || s.attemptCount >= 1) ? 'hot' : 'warm';
                    if (comp === rawInterest && s.leadId) {
                        matchedLeadIds.push(s.leadId);
                    }
                }
            }
            catch (e) {
                // ignore
            }
            if (matchedLeadIds.length > 0) {
                andConditions.push({
                    $or: [
                        { interestLevel: rawInterest },
                        { _id: { $in: matchedLeadIds } },
                    ],
                });
            }
            else {
                filter.interestLevel = rawInterest;
            }
        }
        // 📅 Filter by Follow-up status
        const rawFollowup = (followupFilter || followup || "").toLowerCase().trim();
        if (rawFollowup && rawFollowup !== "all") {
            const now = new Date();
            const startOfDay = new Date(now);
            startOfDay.setHours(0, 0, 0, 0);
            const endOfDay = new Date(now);
            endOfDay.setHours(23, 59, 59, 999);
            if (rawFollowup === "active" || rawFollowup === "scheduled") {
                filter["followUp.active"] = true;
                filter["followUp.date"] = { $ne: null };
            }
            else if (rawFollowup === "today") {
                filter["followUp.active"] = true;
                filter["followUp.date"] = { $gte: startOfDay, $lte: endOfDay };
            }
            else if (rawFollowup === "overdue" || rawFollowup === "missed") {
                filter["followUp.active"] = true;
                filter["followUp.date"] = { $ne: null, $lt: now };
                filter["followUp.overdueStatus"] = { $ne: "resolved" };
            }
            else if (rawFollowup === "upcoming") {
                filter["followUp.active"] = true;
                filter["followUp.date"] = { $gte: now };
            }
            else if (rawFollowup === "done" || rawFollowup === "resolved") {
                andConditions.push({
                    $or: [
                        { "followUp.overdueStatus": "resolved" },
                        { "followUp.active": false, "followUp.date": { $ne: null } },
                    ],
                });
            }
            else if (rawFollowup === "none") {
                andConditions.push({
                    $or: [
                        { "followUp.date": null },
                        { "followUp.date": { $exists: false } },
                    ],
                });
            }
        }
        if (search) {
            const q = search.trim();
            andConditions.push({
                $or: [
                    { fullName: { $regex: q, $options: "i" } },
                    { phone: { $regex: q, $options: "i" } },
                    { email: { $regex: q, $options: "i" } },
                ],
            });
        }
        if (andConditions.length > 0) {
            filter.$and = andConditions;
        }
        if (dateFrom || dateTo) {
            filter.receivedAt = {};
            if (dateFrom)
                filter.receivedAt.$gte = new Date(dateFrom);
            if (dateTo) {
                const end = new Date(dateTo);
                end.setHours(23, 59, 59, 999);
                filter.receivedAt.$lte = end;
            }
        }
        const pageNum = Math.max(1, parseInt(page));
        const limitNum = Math.min(100, parseInt(limit));
        const skip = (pageNum - 1) * limitNum;
        // Always keep newest/last lead on top by default (ignore updatedAt jumps)
        const sortOrder = sortBy === "followup"
            ? { "followUp.date": 1, createdAt: -1 }
            : sortBy === "updated"
                ? { updatedAt: -1, createdAt: -1 }
                : { createdAt: -1, receivedAt: -1 };
        const [leads, totalLeads] = await Promise.all([
            lead_model_1.default.find(filter).sort(sortOrder).skip(skip).limit(limitNum),
            lead_model_1.default.countDocuments(filter),
        ]);
        // Ensure interestLevel is preserved and displayed in the frontend
        const mappedLeads = leads.map(l => {
            const doc = l.toObject ? l.toObject() : { ...l };
            if (!doc.interestLevel && rawInterest) {
                doc.interestLevel = rawInterest;
            }
            return doc;
        });
        // Status counts (tenant-scoped, unfiltered — for stat cards)
        const statusAgg = await lead_model_1.default.aggregate([
            { $match: { isDeleted: false, ...tenantFilter } },
            { $group: { _id: "$status", count: { $sum: 1 } } },
        ]);
        const byStatus = {};
        statusAgg.forEach(({ _id, count }) => {
            if (_id)
                byStatus[_id] = count;
        });
        res.json({
            success: true,
            leads: mappedLeads,
            totalLeads,
            // legacy fields (frontend purana code ke liye)
            newLeadsCount: byStatus["new"] ?? 0,
            contactedCount: byStatus["contacted"] ?? 0,
            interestedCount: byStatus["interested"] ?? 0,
            convertedCount: byStatus["closed"] ?? 0,
            lostCount: byStatus["lost"] ?? 0,
            // 🆕 new statuses
            negotiationCount: byStatus["negotiation"] ?? 0,
            visitorCount: byStatus["visitor"] ?? 0,
            page: pageNum,
            totalPages: Math.ceil(totalLeads / limitNum),
        });
    }
    catch (err) {
        console.error("Get leads error:", err);
        res.status(500).json({ success: false, error: "Server error" });
    }
};
exports.adminGetLeads = adminGetLeads;
// ── Export Leads ──────────────────────────────────────────────────────────────
const adminExportLeads = async (req, res) => {
    try {
        const { format = "xlsx", status, interest, interestLevel } = req.query;
        const tenantFilter = (0, adminAuth_1.getTenantFilter)(req);
        const filter = { isDeleted: false, ...tenantFilter };
        if (status && status !== "all")
            filter.status = status.toLowerCase();
        const rawInterest = (interest || interestLevel || "").toLowerCase().trim();
        if (rawInterest && rawInterest !== "all" && ["hot", "warm", "cold"].includes(rawInterest)) {
            filter.interestLevel = rawInterest;
        }
        const leads = await lead_model_1.default.find(filter).sort({ receivedAt: -1 });
        if (!leads.length)
            return res.status(404).json({ success: false, error: "No leads found" });
        const rows = leads.map((l) => ({
            "Full Name": l.fullName ?? "",
            "Email": l.email ?? "",
            "Phone": l.phone ?? "",
            "Source": l.source ?? "",
            "Status": l.status ?? "",
            "Budget": l.extraFields?.what_is_your_budget_
                ?? l.whatIsYourBudget ?? "",
            "Purchase Timeline": l.extraFields?.when_are_you_planning_to_purchase_
                ?? l.whenAreYouPlanningToPurchase ?? "",
            "Message": l.message ?? "",
            "Received At": l.receivedAt ? new Date(l.receivedAt).toLocaleString("en-IN") : "",
        }));
        const statusLabel = status && status !== "all"
            ? status.charAt(0).toUpperCase() + status.slice(1)
            : "All";
        const filename = `leads-${statusLabel.toLowerCase()}-${Date.now()}`;
        if (format === "xlsx") {
            const wb = new exceljs_1.default.Workbook();
            const ws = wb.addWorksheet(`${statusLabel} Leads`);
            const headers = Object.keys(rows[0]);
            ws.addRow(headers);
            const headerRow = ws.getRow(1);
            headerRow.font = { bold: true, color: { argb: "FFFFFFFF" } };
            headerRow.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF1E3A5F" } };
            headerRow.alignment = { vertical: "middle", horizontal: "center" };
            headerRow.height = 20;
            rows.forEach((row, i) => {
                const r = ws.addRow(Object.values(row));
                r.fill = {
                    type: "pattern", pattern: "solid",
                    fgColor: { argb: i % 2 === 0 ? "FFFFFFFF" : "FFF1F5F9" },
                };
            });
            ws.columns.forEach((col) => {
                let max = 12;
                col.eachCell?.({ includeEmpty: true }, (cell) => {
                    const len = cell.value ? String(cell.value).length : 0;
                    if (len > max)
                        max = len;
                });
                col.width = Math.min(max + 4, 40);
            });
            res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
            res.setHeader("Content-Disposition", `attachment; filename="${filename}.xlsx"`);
            await wb.xlsx.write(res);
            return res.end();
        }
        const parser = new json2csv_1.Parser({ fields: Object.keys(rows[0]) });
        const csv = parser.parse(rows);
        res.setHeader("Content-Type", "text/csv");
        res.setHeader("Content-Disposition", `attachment; filename="${filename}.csv"`);
        return res.send(csv);
    }
    catch (err) {
        console.error("Export leads error:", err);
        res.status(500).json({ success: false, error: "Server error" });
    }
};
exports.adminExportLeads = adminExportLeads;
// ── Update Lead ───────────────────────────────────────────────────────────────
const adminUpdateLead = async (req, res) => {
    try {
        const { id } = req.params;
        const { status, interestLevel, interest } = req.body;
        const setFields = {};
        if (status) {
            setFields.status = String(status).toLowerCase();
            if (setFields.status === "contacted") {
                setFields.contactedAt = new Date();
            }
            setFields.statusUpdatedAt = new Date();
        }
        if (interestLevel !== undefined || interest !== undefined) {
            const raw = interestLevel !== undefined ? interestLevel : interest;
            setFields.interestLevel = raw && ["hot", "warm", "cold"].includes(String(raw).toLowerCase().trim())
                ? String(raw).toLowerCase().trim()
                : null;
        }
        if (Object.keys(setFields).length === 0) {
            return res.status(400).json({ success: false, error: "No fields provided to update" });
        }
        const tenantFilter = (0, adminAuth_1.getTenantFilter)(req);
        const lead = await lead_model_1.default.findOneAndUpdate({ _id: id, ...tenantFilter }, setFields, { new: true });
        if (!lead)
            return res.status(404).json({ success: false, error: "Lead not found" });
        res.json({ success: true, lead });
    }
    catch (err) {
        console.error("Update lead error:", err);
        res.status(500).json({ success: false, error: "Server error" });
    }
};
exports.adminUpdateLead = adminUpdateLead;
// ── Delete Lead ───────────────────────────────────────────────────────────────
const adminDeleteLead = async (req, res) => {
    try {
        const { id } = req.params;
        const tenantFilter = (0, adminAuth_1.getTenantFilter)(req);
        const lead = await lead_model_1.default.findOneAndDelete({ _id: id, ...tenantFilter });
        if (!lead)
            return res.status(404).json({ success: false, error: "Lead not found" });
        res.json({ success: true, message: "Lead deleted successfully" });
    }
    catch (err) {
        console.error("Delete lead error:", err);
        res.status(500).json({ success: false, error: "Server error" });
    }
};
exports.adminDeleteLead = adminDeleteLead;
// ── Daily Stats ───────────────────────────────────────────────────────────────
const adminDailyStats = async (req, res) => {
    try {
        const tenantFilter = (0, adminAuth_1.getTenantFilter)(req);
        const stats = await lead_model_1.default.aggregate([
            { $match: { isDeleted: false, ...tenantFilter } },
            {
                $group: {
                    _id: {
                        year: { $year: "$createdAt" },
                        month: { $month: "$createdAt" },
                        day: { $dayOfMonth: "$createdAt" },
                    },
                    count: { $sum: 1 },
                },
            },
            { $sort: { "_id.year": -1, "_id.month": -1, "_id.day": -1 } },
        ]);
        res.json({ success: true, stats });
    }
    catch (err) {
        console.error("Daily stats error:", err);
        res.status(500).json({ success: false, error: "Server error" });
    }
};
exports.adminDailyStats = adminDailyStats;
// ── Stats Summary ─────────────────────────────────────────────────────────────
const adminStatsSummary = async (req, res) => {
    try {
        const tenantFilter = (0, adminAuth_1.getTenantFilter)(req);
        const [counts, sourceCounts] = await Promise.all([
            lead_model_1.default.aggregate([
                { $match: { isDeleted: false, ...tenantFilter } },
                { $group: { _id: "$status", count: { $sum: 1 } } },
            ]),
            lead_model_1.default.aggregate([
                { $match: { isDeleted: false, ...tenantFilter } },
                { $group: { _id: "$source", count: { $sum: 1 } } },
            ]),
        ]);
        const normalize = (s) => {
            const lower = (s || "").toLowerCase();
            if (lower === "new")
                return "New";
            if (lower === "contacted")
                return "Contacted";
            if (lower === "interested")
                return "Interested";
            if (lower === "negotiation")
                return "Negotiation";
            if (lower === "visitor")
                return "Visitor";
            if (lower === "closed" || lower === "converted")
                return "Closed";
            if (lower === "lost")
                return "Lost";
            return "New";
        };
        const normalizeSource = (s) => {
            const raw = (s || "").trim();
            const lower = raw.toLowerCase();
            if (!lower)
                return "Other";
            if (lower === "facebook" || lower === "fb" || lower === "facebook_lead_ads")
                return "Facebook";
            if (lower === "whatsapp" || lower === "wa" || lower.startsWith("whatsapp"))
                return "WhatsApp";
            if (lower === "meta ads" || lower === "meta_ads" || lower === "metaads" || lower === "meta")
                return "Meta Ads";
            if (lower === "manual" || lower === "admin-manual" || lower === "admin")
                return "Manual";
            if (lower === "import" || lower === "imported" || lower === "csv" || lower === "excel")
                return "Imported";
            return raw;
        };
        const byStatus = {
            New: 0,
            Contacted: 0,
            Interested: 0,
            Negotiation: 0,
            Visitor: 0,
            Closed: 0,
            Lost: 0,
        };
        let total = 0;
        for (const c of counts) {
            const key = normalize(c._id);
            byStatus[key] = (byStatus[key] || 0) + c.count;
            total += c.count;
        }
        const bySource = {
            Facebook: 0,
            WhatsApp: 0,
            "Meta Ads": 0,
            Manual: 0,
            Imported: 0,
        };
        for (const s of sourceCounts) {
            const key = normalizeSource(s._id);
            bySource[key] = (bySource[key] || 0) + s.count;
        }
        res.json({ success: true, total, byStatus, bySource });
    }
    catch (err) {
        console.error("Stats summary error:", err);
        res.status(500).json({ success: false, error: "Server error" });
    }
};
exports.adminStatsSummary = adminStatsSummary;
// ── Import Leads ──────────────────────────────────────────────────────────────
const importLeadsController = async (req, res) => {
    try {
        if (!req.file)
            return res.status(400).json({ error: "Please upload a file" });
        const filePath = req.file.path;
        const cleanUTF16 = (value) => {
            if (value == null)
                return null;
            if (typeof value !== "string")
                return value;
            let str = value.replace(/\u0000/g, "").replace(/^"|"$/g, "").trim();
            return str || null;
        };
        const workbook = xlsx_1.default.readFile(filePath, { cellDates: true });
        const sheetName = workbook.SheetNames[0];
        const data = xlsx_1.default.utils.sheet_to_json(workbook.Sheets[sheetName], { defval: null, raw: true });
        const cleanedData = data.map((row) => {
            const cleanedRow = {};
            for (const [key, val] of Object.entries(row))
                cleanedRow[key] = cleanUTF16(val);
            return cleanedRow;
        });
        const tenantId = req.tenantId;
        if (tenantId) {
            const { canTenantAddLeads } = await Promise.resolve().then(() => __importStar(require("../services/tenantLimitService")));
            const check = await canTenantAddLeads(tenantId, cleanedData.length);
            if (!check.allowed) {
                return res.status(403).json({
                    success: false,
                    error: `Cannot import ${cleanedData.length} leads. Your plan only has ${check.remaining} leads remaining this month (${check.currentCount}/${check.maxLeads}). Please upgrade your plan.`,
                    remaining: check.remaining,
                    currentCount: check.currentCount,
                    maxLeads: check.maxLeads,
                });
            }
        }
        for (const row of cleanedData) {
            await lead_model_1.default.create({
                tenantId: tenantId || null,
                fullName: row.fullName || row.name || row["Full Name"] || row["full_name"] || "Unknown User",
                email: getEmail(row),
                phone: getPhone(row),
                message: row.message || row.Message || null,
                whenAreYouPlanningToPurchase: row.whenAreYouPlanningToPurchase || row.PurchaseTime || null,
                whatIsYourBudget: row.whatIsYourBudget || row.Budget || null,
                source: "import",
                extraFields: row,
                rawData: row,
                receivedAt: new Date(),
            });
        }
        if (tenantId) {
            (async () => {
                try {
                    const { checkAndSendLeadLimitNotification } = await Promise.resolve().then(() => __importStar(require("../services/tenantLimitService")));
                    await checkAndSendLeadLimitNotification(tenantId);
                }
                catch { }
            })();
        }
        return res.json({
            message: "Leads imported successfully",
            total: cleanedData.length,
            sample: cleanedData[0],
        });
    }
    catch (error) {
        console.error(error);
        return res.status(500).json({ error: "Import failed" });
    }
};
exports.importLeadsController = importLeadsController;
const adminGetProfile = async (req, res) => {
    try {
        const authHeader = req.headers.authorization;
        const token = authHeader && authHeader.startsWith("Bearer ") ? authHeader.split(" ")[1] : null;
        let admin = null;
        if (token) {
            try {
                const decoded = jsonwebtoken_1.default.verify(token, JWT_SECRET);
                const targetId = decoded.userId || decoded.id;
                if (targetId)
                    admin = await admin_model_1.default.findById(targetId).select("-password");
            }
            catch { }
        }
        if (!admin)
            admin = await admin_model_1.default.findOne().select("-password");
        if (!admin)
            return res.status(404).json({ success: false, error: "Admin not found" });
        res.json({
            _id: admin._id,
            id: admin._id,
            name: admin.name || "",
            email: admin.email || "",
            role: admin.role || "super_admin",
            tenantId: admin.tenantId || null,
            companyName: admin.companyName || null,
            status: admin.status || "active",
            // ✅ Google Calendar status frontend ko bhejna zaroori hai
            googleCalendar: {
                isConnected: !!(admin.googleCalendar?.refreshToken),
                refreshToken: admin.googleCalendar?.refreshToken ? "EXISTS" : null, // token expose mat karo
            },
        });
    }
    catch (err) {
        console.error("Get admin profile error:", err);
        res.status(500).json({ success: false, error: "Server error" });
    }
};
exports.adminGetProfile = adminGetProfile;
// ── Update Admin Profile ──────────────────────────────────────────────────────
const adminUpdateProfile = async (req, res) => {
    try {
        const { name } = req.body;
        if (!name || name.trim().length === 0) {
            return res.status(400).json({ success: false, error: "Name is required" });
        }
        const adminId = req.adminId;
        const filter = adminId ? { _id: adminId } : {};
        const admin = await admin_model_1.default.findOneAndUpdate(filter, { $set: { name: name.trim() } }, { new: true }).select("-password");
        if (!admin) {
            return res.status(404).json({ success: false, error: "Admin not found" });
        }
        return res.json({
            success: true,
            message: "Admin name updated successfully",
            admin: {
                id: admin._id,
                name: admin.name,
                email: admin.email,
                role: admin.role || "admin",
            },
        });
    }
    catch (err) {
        console.error("Update admin profile error:", err);
        return res.status(500).json({ success: false, error: "Server error" });
    }
};
exports.adminUpdateProfile = adminUpdateProfile;
// ── Reminder Leads ────────────────────────────────────────────────────────────
const getReminderLeads = async (req, res) => {
    try {
        const tenantFilter = (0, adminAuth_1.getTenantFilter)(req);
        const leads = await lead_model_1.default.find({
            ...tenantFilter,
            reminderCount: { $gt: 0, $lte: 5 },
            status: { $ne: "closed" },
        }).sort({ lastReminderSent: -1 });
        return res.json({ success: true, leads });
    }
    catch (error) {
        console.error("Get reminder leads error:", error);
        return res.status(500).json({ success: false, error: "Server error" });
    }
};
exports.getReminderLeads = getReminderLeads;
// ── Mark As Contacted ─────────────────────────────────────────────────────────
const markAsContacted = async (req, res) => {
    try {
        const { id } = req.params;
        const tenantFilter = (0, adminAuth_1.getTenantFilter)(req);
        const lead = await lead_model_1.default.findOneAndUpdate({ _id: id, ...tenantFilter }, { status: "contacted", reminderCount: 0 }, { new: true });
        if (!lead)
            return res.status(404).json({ success: false, error: "Lead not found" });
        return res.json({ success: true, message: "Lead marked as contacted" });
    }
    catch (error) {
        console.error("Mark contacted error:", error);
        return res.status(500).json({ success: false, error: "Server error" });
    }
};
exports.markAsContacted = markAsContacted;
// ── Pending Reminder Count ────────────────────────────────────────────────────
const getPendingReminderCount = async (req, res) => {
    try {
        const tenantFilter = (0, adminAuth_1.getTenantFilter)(req);
        const count = await lead_model_1.default.countDocuments({
            ...tenantFilter,
            status: { $ne: "closed" },
            reminderCount: { $gte: 1, $lte: 5 },
        });
        return res.json({ success: true, pendingReminders: count });
    }
    catch (error) {
        console.error("Pending reminder count error:", error);
        return res.status(500).json({ success: false, error: "Server error" });
    }
};
exports.getPendingReminderCount = getPendingReminderCount;
const adminAdvancedMonthlyReport = async (req, res) => {
    try {
        const month = Number(req.query.month);
        const year = Number(req.query.year);
        if (!month || !year) {
            return res.status(400).json({ success: false, error: 'month and year are required' });
        }
        // ── DATE RANGES ───────────────────────────────────────────────
        const startDate = new Date(year, month - 1, 1, 0, 0, 0, 0);
        const endDate = new Date(year, month, 0, 23, 59, 59, 999);
        const prevStartDate = new Date(year, month - 2, 1, 0, 0, 0, 0);
        const prevEndDate = new Date(year, month - 1, 0, 23, 59, 59, 999);
        const tenantFilter = (0, adminAuth_1.getTenantFilter)(req);
        // ── QUERIES ───────────────────────────────────────────────────
        // Current month total
        const totalLeadsPromise = lead_model_1.default.countDocuments({
            ...tenantFilter,
            isDeleted: false,
            createdAt: { $gte: startDate, $lte: endDate },
        });
        // Previous month total
        const previousMonthLeadsPromise = lead_model_1.default.countDocuments({
            ...tenantFilter,
            isDeleted: false,
            createdAt: { $gte: prevStartDate, $lte: prevEndDate },
        });
        // Current month status breakdown
        const statusCountsPromise = lead_model_1.default.aggregate([
            { $match: { ...tenantFilter, isDeleted: false, createdAt: { $gte: startDate, $lte: endDate } } },
            { $group: { _id: '$status', count: { $sum: 1 } } },
        ]);
        // ✅ NEW — Previous month status breakdown (for ring chart comparison)
        const prevStatusCountsPromise = lead_model_1.default.aggregate([
            { $match: { ...tenantFilter, isDeleted: false, createdAt: { $gte: prevStartDate, $lte: prevEndDate } } },
            { $group: { _id: '$status', count: { $sum: 1 } } },
        ]);
        // Source wise
        const sourceWisePromise = lead_model_1.default.aggregate([
            { $match: { ...tenantFilter, isDeleted: false, createdAt: { $gte: startDate, $lte: endDate } } },
            { $group: { _id: '$source', count: { $sum: 1 } } },
            { $sort: { count: -1 } },
        ]);
        // Daily growth
        const dailyGrowthPromise = lead_model_1.default.aggregate([
            { $match: { ...tenantFilter, isDeleted: false, createdAt: { $gte: startDate, $lte: endDate } } },
            { $group: { _id: { day: { $dayOfMonth: '$createdAt' } }, count: { $sum: 1 } } },
            { $sort: { '_id.day': 1 } },
        ]);
        // Follow-up completion
        const followupCompletionPromise = lead_model_1.default.aggregate([
            {
                $match: {
                    ...tenantFilter,
                    isDeleted: false,
                    'followUp.active': true,
                    createdAt: { $gte: startDate, $lte: endDate },
                },
            },
            { $group: { _id: '$followUp.overdueStatus', count: { $sum: 1 } } },
        ]);
        // Lead temperature
        const leadTemperaturePromise = lead_model_1.default.aggregate([
            { $match: { ...tenantFilter, isDeleted: false, createdAt: { $gte: startDate, $lte: endDate } } },
            { $group: { _id: '$leadTemperature', count: { $sum: 1 } } },
        ]);
        // ── ALL-TIME STATS (across all leads in DB) ──────────────────
        const allTimeClosedPromise = lead_model_1.default.countDocuments({
            ...tenantFilter,
            isDeleted: false,
            status: { $regex: /^(closed|converted)$/i },
        });
        const now = new Date();
        const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0, 0);
        // Overdue follow-ups (day-based: strictly before today, not resolved)
        const allTimeDueFollowupsPromise = lead_model_1.default.countDocuments({
            ...tenantFilter,
            isDeleted: false,
            'followUp.date': { $ne: null, $lt: startOfToday },
            'followUp.overdueStatus': { $ne: 'resolved' },
        });
        const allTimeTotalLeadsPromise = lead_model_1.default.countDocuments({
            ...tenantFilter,
            isDeleted: false,
        });
        // ── CONTACTED IN MONTH (action-based: whether lead is old or new) ──
        const contactedInMonthPromise = lead_model_1.default.countDocuments({
            ...tenantFilter,
            isDeleted: false,
            $or: [
                { contactedAt: { $gte: startDate, $lte: endDate } },
                {
                    contactedAt: null,
                    status: { $regex: /^contacted$/i },
                    $or: [
                        { updatedAt: { $gte: startDate, $lte: endDate } },
                        { createdAt: { $gte: startDate, $lte: endDate } },
                    ],
                },
            ],
        });
        const prevContactedInMonthPromise = lead_model_1.default.countDocuments({
            ...tenantFilter,
            isDeleted: false,
            $or: [
                { contactedAt: { $gte: prevStartDate, $lte: prevEndDate } },
                {
                    contactedAt: null,
                    status: { $regex: /^contacted$/i },
                    $or: [
                        { updatedAt: { $gte: prevStartDate, $lte: prevEndDate } },
                        { createdAt: { $gte: prevStartDate, $lte: prevEndDate } },
                    ],
                },
            ],
        });
        // ── EXECUTE ALL ───────────────────────────────────────────────
        const [totalLeads, previousMonthLeads, statusCounts, prevStatusCounts, // ✅ NEW
        sourceWise, dailyGrowth, followupCompletion, leadTemperature, allTimeClosed, allTimeDueFollowups, allTimeTotalLeads, contactedInMonth, prevContactedInMonth,] = await Promise.all([
            totalLeadsPromise,
            previousMonthLeadsPromise,
            statusCountsPromise,
            prevStatusCountsPromise, // ✅ NEW
            sourceWisePromise,
            dailyGrowthPromise,
            followupCompletionPromise,
            leadTemperaturePromise,
            allTimeClosedPromise,
            allTimeDueFollowupsPromise,
            allTimeTotalLeadsPromise,
            contactedInMonthPromise,
            prevContactedInMonthPromise,
        ]);
        // ── GROWTH % ──────────────────────────────────────────────────
        const growthPercentage = previousMonthLeads > 0
            ? ((totalLeads - previousMonthLeads) / previousMonthLeads) * 100
            : 0;
        // ── STATUS FORMAT HELPER ──────────────────────────────────────
        const normalizeStatus = (raw) => {
            const base = {
                New: 0, Contacted: 0, Interested: 0,
                Negotiation: 0, Visitor: 0, Closed: 0, Lost: 0,
            };
            raw.forEach(({ _id, count }) => {
                if (!_id)
                    return;
                const key = _id.charAt(0).toUpperCase() + _id.slice(1).toLowerCase();
                base[key] = count;
            });
            return base;
        };
        const byStatus = normalizeStatus(statusCounts);
        const prevByStatus = normalizeStatus(prevStatusCounts); // ✅ NEW
        // ✅ Action-based contact counts: includes both old and new leads contacted in this month
        byStatus['Contacted'] = contactedInMonth;
        prevByStatus['Contacted'] = prevContactedInMonth;
        // ── FOLLOW-UP STATS ───────────────────────────────────────────
        const followupStats = { pending: 0, overdue: 0, resolved: 0 };
        let totalFollowups = 0;
        followupCompletion.forEach(({ _id, count }) => {
            if (!_id)
                return;
            followupStats[_id] = count;
            totalFollowups += count;
        });
        const completionRate = totalFollowups > 0
            ? ((followupStats.resolved / totalFollowups) * 100).toFixed(2)
            : 0;
        // ── TEMPERATURE STATS ─────────────────────────────────────────
        const leadTemperatureStats = { hot: 0, warm: 0, cold: 0 };
        leadTemperature.forEach(({ _id, count }) => {
            if (!_id)
                return;
            leadTemperatureStats[_id] = count;
        });
        // ── RESPONSE ──────────────────────────────────────────────────
        return res.json({
            success: true,
            filters: { month, year },
            analytics: {
                // Current month
                totalLeads,
                byStatus,
                contactedInMonth,
                // All-time / DB-wide stats
                allTimeClosed,
                allTimeDueFollowups,
                allTimeTotalLeads,
                // ✅ Previous month — used by ring chart comparison
                previousMonthLeads,
                prevByStatus,
                // Growth
                growthPercentage,
                // Charts
                sourceWise: sourceWise.map(item => ({
                    source: item._id || 'Unknown',
                    count: item.count,
                })),
                dailyGrowth: dailyGrowth.map(item => ({
                    day: item._id.day,
                    count: item.count,
                })),
                // Follow-ups
                followupStats,
                followupCompletionRate: `${completionRate}%`,
                // Temperature
                leadTemperatureStats,
            },
        });
    }
    catch (err) {
        console.error('Advanced report error:', err);
        return res.status(500).json({ success: false, error: 'Server error' });
    }
};
exports.adminAdvancedMonthlyReport = adminAdvancedMonthlyReport;
const getNotifications = async (req, res) => {
    try {
        const now = new Date();
        // ── Time boundaries ───────────────────────────────────────
        const in30min = new Date(now.getTime() + 30 * 60 * 1000);
        const in1day = new Date(now.getTime() + 24 * 60 * 60 * 1000);
        const in2days = new Date(now.getTime() + 48 * 60 * 60 * 1000);
        // ── Fetch all relevant leads in one query ─────────────────
        const tenantFilter = (0, adminAuth_1.getTenantFilter)(req);
        const leads = await lead_model_1.default.find({
            ...tenantFilter,
            isDeleted: false,
            "followUp.active": true,
            "followUp.date": { $ne: null },
            "followUp.overdueStatus": { $ne: "resolved" },
        })
            .select("fullName phone email followUp status")
            .lean();
        const notifications = [];
        for (const lead of leads) {
            const followDate = lead.followUp?.date ? new Date(lead.followUp.date) : null;
            if (!followDate)
                continue;
            const diffMs = followDate.getTime() - now.getTime();
            const diffMins = Math.floor(diffMs / 60000);
            const diffHrs = Math.floor(diffMins / 60);
            const diffDays = Math.floor(diffHrs / 24);
            const leadId = String(lead._id);
            const leadName = lead.fullName ?? "Unknown";
            const phone = lead.phone ?? null;
            // ── OVERDUE ──────────────────────────────────────────────
            if (diffMs < 0) {
                const overdueMs = Math.abs(diffMs);
                const overdueMins = Math.floor(overdueMs / 60000);
                const overdueHrs = Math.floor(overdueMins / 60);
                const overdueDays = Math.floor(overdueHrs / 24);
                const overdueLabel = overdueDays > 0 ? `${overdueDays}d overdue` :
                    overdueHrs > 0 ? `${overdueHrs}h overdue` :
                        `${overdueMins}m overdue`;
                notifications.push({
                    id: `overdue-${leadId}`,
                    leadId,
                    leadName,
                    phone,
                    message: `Follow-up overdue — ${overdueLabel}`,
                    type: "overdue",
                    priority: "critical",
                    followUpDate: followDate.toISOString(),
                    overdueLabel,
                });
            }
            // ── UPCOMING in 30 mins ───────────────────────────────────
            else if (diffMs <= 30 * 60 * 1000) {
                notifications.push({
                    id: `30min-${leadId}`,
                    leadId,
                    leadName,
                    phone,
                    message: `Follow-up in ${diffMins} min`,
                    type: "upcoming_30min",
                    priority: "high",
                    followUpDate: followDate.toISOString(),
                });
            }
            // ── UPCOMING today (30min - 24hr) ─────────────────────────
            else if (diffMs <= 24 * 60 * 60 * 1000) {
                const label = diffHrs > 0 ? `${diffHrs}h ${diffMins % 60}m` : `${diffMins}m`;
                notifications.push({
                    id: `today-${leadId}`,
                    leadId,
                    leadName,
                    phone,
                    message: `Follow-up due in ${label}`,
                    type: "due_today",
                    priority: "medium",
                    followUpDate: followDate.toISOString(),
                });
            }
            // ── UPCOMING tomorrow (24hr - 48hr) ──────────────────────
            else if (diffMs <= 48 * 60 * 60 * 1000) {
                notifications.push({
                    id: `1day-${leadId}`,
                    leadId,
                    leadName,
                    phone,
                    message: `Follow-up tomorrow`,
                    type: "upcoming_1day",
                    priority: "low",
                    followUpDate: followDate.toISOString(),
                });
            }
        }
        // ── Sort: critical first ───────────────────────────────────
        const priorityOrder = { critical: 0, high: 1, medium: 2, low: 3 };
        notifications.sort((a, b) => priorityOrder[a.priority] - priorityOrder[b.priority]);
        return res.json({
            success: true,
            count: notifications.length,
            data: notifications,
        });
    }
    catch (err) {
        console.error("Notifications error:", err);
        return res.status(500).json({ success: false, error: "Server error" });
    }
};
exports.getNotifications = getNotifications;
// ── Monthly Report Export (Excel) ──────────────────────────────────────────
const adminExportMonthlyReport = async (req, res) => {
    try {
        const month = Number(req.query.month);
        const year = Number(req.query.year);
        if (!month || !year) {
            return res.status(400).json({ success: false, error: "month and year are required" });
        }
        const startDate = new Date(year, month - 1, 1, 0, 0, 0, 0);
        const endDate = new Date(year, month, 0, 23, 59, 59, 999);
        const tenantFilter = (0, adminAuth_1.getTenantFilter)(req);
        const leads = await lead_model_1.default.find({
            ...tenantFilter,
            isDeleted: false,
            createdAt: { $gte: startDate, $lte: endDate },
        }).sort({ createdAt: -1 });
        // ── Summary counts ──────────────────────────────────────────
        const summary = {
            total: leads.length,
            new: 0,
            contacted: 0,
            interested: 0,
            negotiation: 0,
            visitor: 0,
            closed: 0,
            lost: 0,
        };
        leads.forEach((l) => {
            const s = (l.status || "new");
            if (s in summary)
                summary[s]++;
        });
        const monthLabel = startDate.toLocaleString("en-IN", { month: "long", year: "numeric" });
        // ── Single workbook, single sheet ────────────────────────────
        const wb = new exceljs_1.default.Workbook();
        const sheet = wb.addWorksheet("Monthly Report");
        const headers = [
            "Full Name", "Email", "Phone", "Source",
            "Budget", "Purchase Timeline", "Message", "Note", "Received At",
        ];
        // ── Title ─────────────────────────────────────────────────────
        const titleRow = sheet.addRow([`Monthly Report — ${monthLabel}`]);
        sheet.mergeCells(titleRow.number, 1, titleRow.number, headers.length);
        titleRow.font = { bold: true, size: 14 };
        sheet.addRow([]);
        // ── Summary section ──────────────────────────────────────────
        const summaryHeaderRow = sheet.addRow(["Metric", "Count"]);
        summaryHeaderRow.font = { bold: true, color: { argb: "FFFFFFFF" } };
        summaryHeaderRow.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF1E3A5F" } };
        const summaryRows = [
            ["Total Leads", summary.total],
            ["New", summary.new],
            ["Contacted", summary.contacted],
            ["Interested", summary.interested],
            ["Negotiation", summary.negotiation],
            ["Visitor", summary.visitor],
            ["Closed (Won)", summary.closed],
            ["Lost", summary.lost],
        ];
        summaryRows.forEach(([label, count]) => sheet.addRow([label, count]));
        sheet.addRow([]);
        sheet.addRow([]);
        // ── Lead details, grouped by status ──────────────────────────
        const detailsTitleRow = sheet.addRow(["Lead Details"]);
        sheet.mergeCells(detailsTitleRow.number, 1, detailsTitleRow.number, headers.length);
        detailsTitleRow.font = { bold: true, size: 13 };
        sheet.addRow([]);
        const statusOrder = [
            { key: "new", label: "New" },
            { key: "contacted", label: "Contacted" },
            { key: "interested", label: "Interested" },
            { key: "negotiation", label: "Negotiation" },
            { key: "visitor", label: "Visitor" },
            { key: "closed", label: "Closed (Won)" },
            { key: "lost", label: "Lost" },
        ];
        for (const { key, label } of statusOrder) {
            const groupLeads = leads.filter((l) => (l.status ?? "new") === key);
            if (groupLeads.length === 0)
                continue;
            const headingRow = sheet.addRow([`${label} (${groupLeads.length})`]);
            sheet.mergeCells(headingRow.number, 1, headingRow.number, headers.length);
            headingRow.font = { bold: true, size: 12, color: { argb: "FFFFFFFF" } };
            headingRow.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF1E3A5F" } };
            headingRow.height = 20;
            const colHeaderRow = sheet.addRow(headers);
            colHeaderRow.font = { bold: true };
            colHeaderRow.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFE2E8F0" } };
            groupLeads.forEach((l, i) => {
                const row = sheet.addRow([
                    l.fullName ?? "",
                    l.email ?? "",
                    l.phone ?? "",
                    l.source ?? "",
                    l.extraFields?.what_is_your_budget_ ?? l.whatIsYourBudget ?? "",
                    l.extraFields?.when_are_you_planning_to_purchase_ ?? l.whenAreYouPlanningToPurchase ?? "",
                    l.message && l.message !== "No message provided" ? l.message : "",
                    l.note ?? "",
                    l.createdAt ? new Date(l.createdAt).toLocaleString("en-IN") : "",
                ]);
                row.fill = {
                    type: "pattern", pattern: "solid",
                    fgColor: { argb: i % 2 === 0 ? "FFFFFFFF" : "FFF8FAFC" },
                };
            });
            sheet.addRow([]);
        }
        sheet.columns.forEach((col) => {
            let max = 12;
            col.eachCell?.({ includeEmpty: true }, (cell) => {
                const len = cell.value ? String(cell.value).length : 0;
                if (len > max)
                    max = len;
            });
            col.width = Math.min(max + 4, 40);
        });
        const filename = `monthly-report-${monthLabel.replace(" ", "-")}`;
        res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
        res.setHeader("Content-Disposition", `attachment; filename="${filename}.xlsx"`);
        await wb.xlsx.write(res);
        return res.end();
    }
    catch (err) {
        console.error("Monthly report export error:", err);
        res.status(500).json({ success: false, error: "Server error" });
    }
};
exports.adminExportMonthlyReport = adminExportMonthlyReport;
// ── Reset Password via Email Token ────────────────────────────────────────────
const resetPasswordWithToken = async (req, res) => {
    try {
        const { token, newPassword } = req.body;
        if (!token || !newPassword)
            return res.status(400).json({ success: false, error: "Token and new password required" });
        let decoded;
        try {
            decoded = jsonwebtoken_1.default.verify(token, JWT_SECRET);
        }
        catch {
            return res.status(400).json({ success: false, error: "Reset link expired or invalid" });
        }
        const admin = await admin_model_1.default.findById(decoded.id);
        if (!admin)
            return res.status(404).json({ success: false, error: "Admin not found" });
        admin.password = await bcryptjs_1.default.hash(newPassword, 10);
        await admin.save();
        res.json({ success: true, message: "Password reset successfully" });
    }
    catch (err) {
        console.error("Reset password error:", err);
        res.status(500).json({ success: false, error: "Server error" });
    }
};
exports.resetPasswordWithToken = resetPasswordWithToken;
//# sourceMappingURL=admin.controller.js.map