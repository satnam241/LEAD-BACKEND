import { Router } from 'express';
import {
  listCampaigns,
  getStats,
  getAudienceCounts,
  getTemplates,
  getCampaignById,
  createCampaign,
  getPacingSettings,
  updatePacingSettings,
  getCampaignAnalytics,
  resumeCampaign,
} from '../controllers/campaign.controller';
import { adminAuth } from '../middleware/adminAuth';

const router = Router();

router.use(adminAuth);

router.get('/stats', getStats);
router.get('/audiences', getAudienceCounts);
router.get('/templates', getTemplates);
router.get('/pacing', getPacingSettings);
router.put('/pacing', updatePacingSettings);

router.get('/', listCampaigns);
router.post('/', createCampaign);
router.get('/:id/analytics', getCampaignAnalytics);
router.post('/:id/resume', resumeCampaign);
router.get('/:id', getCampaignById);

export default router;
