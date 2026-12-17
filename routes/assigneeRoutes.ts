import { Router } from "express";
import {
  getAssignees,
  createAssignee,
  updateAssignee,
  deleteAssignee,
  getAgentPerformance,
} from "../controllers/assigneeController";
import { adminAuth } from "../middleware/adminAuth";

const router = Router();

router.get("/", adminAuth, getAssignees);
router.get("/performance", adminAuth, getAgentPerformance);
router.post("/", adminAuth, createAssignee);
router.patch("/:id", adminAuth, updateAssignee);
router.delete("/:id", adminAuth, deleteAssignee);

export default router;