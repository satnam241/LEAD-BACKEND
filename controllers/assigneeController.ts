import { Request, Response } from "express";
import mongoose from "mongoose";
import Assignee from "../models/assignee.model";
import Lead from "../models/lead.model";
import { getTenantFilter, AuthenticatedRequest } from "../middleware/adminAuth";

export const getAssignees = async (req: Request, res: Response) => {
  try {
    const tenantFilter = getTenantFilter(req as AuthenticatedRequest);
    const assignees = await Assignee.find(tenantFilter).sort({ name: 1 });
    return res.json({ success: true, data: assignees });
  } catch (err) {
    console.error("Get assignees error:", err);
    return res.status(500).json({ success: false, error: "Server error" });
  }
};

export const updateAssignee = async (req: Request, res: Response) => {
  try {
    const tenantFilter = getTenantFilter(req as AuthenticatedRequest);
    const { isActive, projectIds, minBudgetLakhs, maxBudgetLakhs } = req.body;
    const updates: Record<string, any> = {};

    if (typeof isActive === "boolean") updates.isActive = isActive;
    if (Array.isArray(projectIds)) {
      updates.projectIds = projectIds
        .filter((pid) => mongoose.Types.ObjectId.isValid(String(pid)))
        .map((pid) => new mongoose.Types.ObjectId(String(pid)));
    }
    if (minBudgetLakhs !== undefined) updates.minBudgetLakhs = Math.max(0, Number(minBudgetLakhs) || 0);
    if (maxBudgetLakhs !== undefined) updates.maxBudgetLakhs = Math.max(0, Number(maxBudgetLakhs) || 0);

    const updated = await Assignee.findOneAndUpdate(
      { _id: req.params.id, ...tenantFilter },
      { $set: updates },
      { new: true }
    );
    if (!updated) {
      return res.status(404).json({ success: false, error: "Assignee not found" });
    }
    return res.json({ success: true, data: updated });
  } catch (err) {
    console.error("Update assignee error:", err);
    return res.status(500).json({ success: false, error: "Server error" });
  }
};

export const getAgentPerformance = async (req: Request, res: Response) => {
  try {
    const tenantFilter = getTenantFilter(req as AuthenticatedRequest);
    const [assignees, leads] = await Promise.all([
      Assignee.find(tenantFilter).lean(),
      Lead.find({ ...tenantFilter, isDeleted: { $ne: true } })
        .select("assignedTo assignedAt createdAt firstResponseAt contactedAt status interestLevel leadScore followUp")
        .lean(),
    ]);

    type Bucket = {
      name: string;
      isActive: boolean;
      totalAssigned: number;
      contacted: number;
      interested: number;
      visitors: number;
      closed: number;
      lost: number;
      hotLeads: number;
      responseMinutesSum: number;
      responseCount: number;
      scoreSum: number;
    };

    const map = new Map<string, Bucket>();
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
      if (!agentName) continue;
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
      if (l.interestLevel === "hot") bucket.hotLeads++;

      const st = String(l.status || "new").toLowerCase();
      if (st !== "new") bucket.contacted++;
      if (st === "interested" || st === "negotiation") bucket.interested++;
      if (st === "visitor" || (l.followUp?.active && /site\s*visit/i.test(String(l.followUp?.message || "")))) {
        bucket.visitors++;
      }
      if (st === "closed") bucket.closed++;
      if (st === "lost") bucket.lost++;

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
  } catch (err) {
    console.error("Get agent performance error:", err);
    return res.status(500).json({ success: false, error: "Server error" });
  }
};

export const createAssignee = async (req: Request, res: Response) => {
  try {
    const { name } = req.body;
    if (!name || !name.trim()) {
      return res.status(400).json({ success: false, error: "Name is required" });
    }
    const trimmed = name.trim();
    const tenantFilter = getTenantFilter(req as AuthenticatedRequest);
    const tenantId = (req as any).tenantId;

    const existing = await Assignee.findOne({ ...tenantFilter, name: trimmed }).collation({
      locale: "en",
      strength: 2,
    });
    if (existing) return res.json({ success: true, data: existing });

    const assignee = await Assignee.create({
      tenantId: tenantId ? (mongoose.Types.ObjectId.isValid(tenantId) ? new mongoose.Types.ObjectId(tenantId) : tenantId) : null,
      name: trimmed,
    });
    return res.status(201).json({ success: true, data: assignee });
  } catch (err: any) {
    if (err.code === 11000) {
      const tenantFilter = getTenantFilter(req as AuthenticatedRequest);
      const existing = await Assignee.findOne({ ...tenantFilter, name: req.body.name?.trim() }).collation({
        locale: "en",
        strength: 2,
      });
      return res.json({ success: true, data: existing });
    }
    console.error("Create assignee error:", err);
    return res.status(500).json({ success: false, error: "Server error" });
  }
};

export const deleteAssignee = async (req: Request, res: Response) => {
  try {
    const tenantFilter = getTenantFilter(req as AuthenticatedRequest);
    const deleted = await Assignee.findOneAndDelete({ _id: req.params.id, ...tenantFilter });
    if (!deleted) {
      return res.status(404).json({ success: false, error: "Assignee not found" });
    }
    return res.json({ success: true, message: "Assignee removed" });
  } catch (err) {
    console.error("Delete assignee error:", err);
    return res.status(500).json({ success: false, error: "Server error" });
  }
};
