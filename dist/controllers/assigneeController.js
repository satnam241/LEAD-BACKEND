"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.deleteAssignee = exports.createAssignee = exports.getAgentPerformance = exports.updateAssignee = exports.getAssignees = void 0;
const mongoose_1 = __importDefault(require("mongoose"));
const assignee_model_1 = __importDefault(require("../models/assignee.model"));
const lead_model_1 = __importDefault(require("../models/lead.model"));
const adminAuth_1 = require("../middleware/adminAuth");
const getAssignees = async (req, res) => {
    try {
        const tenantFilter = (0, adminAuth_1.getTenantFilter)(req);
        const assignees = await assignee_model_1.default.find(tenantFilter).sort({ name: 1 });
        return res.json({ success: true, data: assignees });
    }
    catch (err) {
        console.error("Get assignees error:", err);
        return res.status(500).json({ success: false, error: "Server error" });
    }
};
exports.getAssignees = getAssignees;
const updateAssignee = async (req, res) => {
    try {
        const tenantFilter = (0, adminAuth_1.getTenantFilter)(req);
        const { isActive, projectIds, minBudgetLakhs, maxBudgetLakhs } = req.body;
        const updates = {};
        if (typeof isActive === "boolean")
            updates.isActive = isActive;
        if (Array.isArray(projectIds)) {
            updates.projectIds = projectIds
                .filter((pid) => mongoose_1.default.Types.ObjectId.isValid(String(pid)))
                .map((pid) => new mongoose_1.default.Types.ObjectId(String(pid)));
        }
        if (minBudgetLakhs !== undefined)
            updates.minBudgetLakhs = Math.max(0, Number(minBudgetLakhs) || 0);
        if (maxBudgetLakhs !== undefined)
            updates.maxBudgetLakhs = Math.max(0, Number(maxBudgetLakhs) || 0);
        const updated = await assignee_model_1.default.findOneAndUpdate({ _id: req.params.id, ...tenantFilter }, { $set: updates }, { new: true });
        if (!updated) {
            return res.status(404).json({ success: false, error: "Assignee not found" });
        }
        return res.json({ success: true, data: updated });
    }
    catch (err) {
        console.error("Update assignee error:", err);
        return res.status(500).json({ success: false, error: "Server error" });
    }
};
exports.updateAssignee = updateAssignee;
const getAgentPerformance = async (req, res) => {
    try {
        const tenantFilter = (0, adminAuth_1.getTenantFilter)(req);
        const [assignees, leads] = await Promise.all([
            assignee_model_1.default.find(tenantFilter).lean(),
            lead_model_1.default.find({ ...tenantFilter, isDeleted: { $ne: true } })
                .select("assignedTo assignedAt createdAt firstResponseAt contactedAt status interestLevel leadScore followUp")
                .lean(),
        ]);
        const map = new Map();
        for (const a of assignees) {
            map.set(a.name.toLowerCase(), {
                name: a.name,
                isActive: a.isActive !== false,
                totalAssigned: 0,
                contacted: 0,
                interested: 0,
                visitors: 0,
                closed: 0,
                lost: 0,
                hotLeads: 0,
                responseMinutesSum: 0,
                responseCount: 0,
                scoreSum: 0,
            });
        }
        for (const l of leads) {
            const agentName = (l.assignedTo || "").trim();
            if (!agentName)
                continue;
            const key = agentName.toLowerCase();
            let bucket = map.get(key);
            if (!bucket) {
                bucket = {
                    name: agentName,
                    isActive: true,
                    totalAssigned: 0,
                    contacted: 0,
                    interested: 0,
                    visitors: 0,
                    closed: 0,
                    lost: 0,
                    hotLeads: 0,
                    responseMinutesSum: 0,
                    responseCount: 0,
                    scoreSum: 0,
                };
                map.set(key, bucket);
            }
            bucket.totalAssigned++;
            bucket.scoreSum += Number(l.leadScore || 0);
            if (l.interestLevel === "hot")
                bucket.hotLeads++;
            const st = String(l.status || "new").toLowerCase();
            if (st !== "new")
                bucket.contacted++;
            if (st === "interested" || st === "negotiation")
                bucket.interested++;
            if (st === "visitor" || (l.followUp?.active && /site\s*visit/i.test(String(l.followUp?.message || "")))) {
                bucket.visitors++;
            }
            if (st === "closed")
                bucket.closed++;
            if (st === "lost")
                bucket.lost++;
            const startTime = l.assignedAt || l.createdAt;
            const respTime = l.firstResponseAt || l.contactedAt;
            if (startTime && respTime) {
                const diffMin = (new Date(respTime).getTime() - new Date(startTime).getTime()) / 60000;
                if (diffMin >= 0 && diffMin < 60 * 24 * 30) {
                    bucket.responseMinutesSum += diffMin;
                    bucket.responseCount++;
                }
            }
        }
        const performance = Array.from(map.values())
            .map((b) => ({
            name: b.name,
            isActive: b.isActive,
            totalAssigned: b.totalAssigned,
            contacted: b.contacted,
            interested: b.interested,
            visitors: b.visitors,
            closed: b.closed,
            lost: b.lost,
            hotLeads: b.hotLeads,
            conversionRate: b.totalAssigned > 0 ? Math.round((b.closed / b.totalAssigned) * 100) : 0,
            avgResponseMinutes: b.responseCount > 0 ? Math.round(b.responseMinutesSum / b.responseCount) : null,
            avgLeadScore: b.totalAssigned > 0 ? Math.round(b.scoreSum / b.totalAssigned) : 0,
        }))
            .sort((a, b) => b.closed - a.closed || b.totalAssigned - a.totalAssigned);
        return res.json({ success: true, data: performance });
    }
    catch (err) {
        console.error("Get agent performance error:", err);
        return res.status(500).json({ success: false, error: "Server error" });
    }
};
exports.getAgentPerformance = getAgentPerformance;
const createAssignee = async (req, res) => {
    try {
        const { name } = req.body;
        if (!name || !name.trim()) {
            return res.status(400).json({ success: false, error: "Name is required" });
        }
        const trimmed = name.trim();
        const tenantFilter = (0, adminAuth_1.getTenantFilter)(req);
        const tenantId = req.tenantId;
        const existing = await assignee_model_1.default.findOne({ ...tenantFilter, name: trimmed }).collation({
            locale: "en",
            strength: 2,
        });
        if (existing)
            return res.json({ success: true, data: existing });
        const assignee = await assignee_model_1.default.create({
            tenantId: tenantId ? (mongoose_1.default.Types.ObjectId.isValid(tenantId) ? new mongoose_1.default.Types.ObjectId(tenantId) : tenantId) : null,
            name: trimmed,
        });
        return res.status(201).json({ success: true, data: assignee });
    }
    catch (err) {
        if (err.code === 11000) {
            const tenantFilter = (0, adminAuth_1.getTenantFilter)(req);
            const existing = await assignee_model_1.default.findOne({ ...tenantFilter, name: req.body.name?.trim() }).collation({
                locale: "en",
                strength: 2,
            });
            return res.json({ success: true, data: existing });
        }
        console.error("Create assignee error:", err);
        return res.status(500).json({ success: false, error: "Server error" });
    }
};
exports.createAssignee = createAssignee;
const deleteAssignee = async (req, res) => {
    try {
        const tenantFilter = (0, adminAuth_1.getTenantFilter)(req);
        const deleted = await assignee_model_1.default.findOneAndDelete({ _id: req.params.id, ...tenantFilter });
        if (!deleted) {
            return res.status(404).json({ success: false, error: "Assignee not found" });
        }
        return res.json({ success: true, message: "Assignee removed" });
    }
    catch (err) {
        console.error("Delete assignee error:", err);
        return res.status(500).json({ success: false, error: "Server error" });
    }
};
exports.deleteAssignee = deleteAssignee;
//# sourceMappingURL=assigneeController.js.map