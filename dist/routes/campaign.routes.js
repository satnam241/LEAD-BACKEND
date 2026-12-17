"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
const express_1 = require("express");
const campaign_controller_1 = require("../controllers/campaign.controller");
const adminAuth_1 = require("../middleware/adminAuth");
const router = (0, express_1.Router)();
router.use(adminAuth_1.adminAuth);
router.get('/stats', campaign_controller_1.getStats);
router.get('/audiences', campaign_controller_1.getAudienceCounts);
router.get('/templates', campaign_controller_1.getTemplates);
router.get('/pacing', campaign_controller_1.getPacingSettings);
router.put('/pacing', campaign_controller_1.updatePacingSettings);
router.get('/', campaign_controller_1.listCampaigns);
router.post('/', campaign_controller_1.createCampaign);
router.get('/:id/analytics', campaign_controller_1.getCampaignAnalytics);
router.post('/:id/resume', campaign_controller_1.resumeCampaign);
router.get('/:id', campaign_controller_1.getCampaignById);
exports.default = router;
//# sourceMappingURL=campaign.routes.js.map