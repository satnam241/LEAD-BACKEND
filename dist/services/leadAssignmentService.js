"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.parseBudgetLakhs = parseBudgetLakhs;
exports.autoAssignLead = autoAssignLead;
const mongoose_1 = __importDefault(require("mongoose"));
const assignee_model_1 = __importDefault(require("../models/assignee.model"));
const redis_1 = require("../config/redis");
/**
 * Extracts approximate budget in INR Lakhs from free-form text (e.g. "50 lakh", "1.2 cr", "4500000").
 */
function parseBudgetLakhs(raw) {
    if (!raw || typeof raw !== 'string')
        return null;
    const text = raw.toLowerCase().replace(/,/g, '').trim();
    const crMatch = text.match(/(\d+(?:\.\d+)?)\s*(?:cr|crore)/i);
    if (crMatch)
        return parseFloat(crMatch[1]) * 100;
    const lakhMatch = text.match(/(\d+(?:\.\d+)?)\s*(?:l|lac|lakh|lakhs)/i);
    if (lakhMatch)
        return parseFloat(lakhMatch[1]);
    const numMatch = text.match(/(\d+(?:\.\d+)?)/);
    if (numMatch) {
        const val = parseFloat(numMatch[1]);
        if (val >= 100000)
            return val / 100000;
        if (val >= 5 && val <= 5000)
            return val;
    }
    return null;
}
/**
 * Assigns a lead using Redis-backed Round-Robin across active sales agents
 * with optional project & budget matching rules.
 */
async function autoAssignLead(opts) {
    try {
        const scope = { isActive: { $ne: false } };
        if (opts.tenantId && mongoose_1.default.Types.ObjectId.isValid(String(opts.tenantId))) {
            scope.tenantId = new mongoose_1.default.Types.ObjectId(String(opts.tenantId));
        }
        else {
            scope.tenantId = null;
        }
        const allAgents = await assignee_model_1.default.find(scope)
            .sort({ lastAssignedAt: 1, name: 1 })
            .lean();
        if (!allAgents.length) {
            return { assignedTo: null, assignedBy: null, assignedAt: null };
        }
        let pool = allAgents;
        // 1. Project rule matching: prefer agents explicitly mapped to this project
        if (opts.projectId && mongoose_1.default.Types.ObjectId.isValid(String(opts.projectId))) {
            const pidStr = String(opts.projectId);
            const projectMatched = pool.filter((a) => Array.isArray(a.projectIds) && a.projectIds.some((p) => String(p) === pidStr));
            if (projectMatched.length > 0) {
                pool = projectMatched;
            }
            else {
                const generalAgents = pool.filter((a) => !a.projectIds || a.projectIds.length === 0);
                if (generalAgents.length > 0)
                    pool = generalAgents;
            }
        }
        // 2. Budget rule matching (in Lakhs)
        const budgetLakhs = parseBudgetLakhs(opts.whatIsYourBudget);
        if (budgetLakhs !== null) {
            const budgetMatched = pool.filter((a) => {
                const min = Number(a.minBudgetLakhs || 0);
                const max = Number(a.maxBudgetLakhs || 0);
                if (min === 0 && max === 0)
                    return false;
                if (min > 0 && budgetLakhs < min)
                    return false;
                if (max > 0 && budgetLakhs > max)
                    return false;
                return true;
            });
            if (budgetMatched.length > 0) {
                pool = budgetMatched;
            }
        }
        // Stable name sort before modular index selection
        const sortedPool = [...pool].sort((a, b) => a.name.localeCompare(b.name));
        let chosen = pool[0]; // Oldest lastAssignedAt fallback when Redis is off
        const client = (0, redis_1.getRedisClient)();
        if (client && (0, redis_1.isRedisReady)()) {
            try {
                const tenantKey = opts.tenantId ? String(opts.tenantId) : 'master';
                const rrKey = `rr:assign:${tenantKey}:${opts.projectId ? String(opts.projectId) : 'all'}`;
                const seq = await client.incr(rrKey);
                chosen = sortedPool[(seq - 1) % sortedPool.length];
            }
            catch {
                chosen = pool[0];
            }
        }
        const now = new Date();
        await assignee_model_1.default.findByIdAndUpdate(chosen._id, { $set: { lastAssignedAt: now } }).catch(() => { });
        return {
            assignedTo: chosen.name,
            assignedBy: 'Auto Round-Robin',
            assignedAt: now,
        };
    }
    catch (err) {
        console.warn('[AutoAssign] Non-fatal assignment warning:', err?.message || err);
        return { assignedTo: null, assignedBy: null, assignedAt: null };
    }
}
//# sourceMappingURL=leadAssignmentService.js.map