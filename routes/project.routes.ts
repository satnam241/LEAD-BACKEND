import { Router } from 'express';
import { adminAuth } from '../middleware/adminAuth';
import {
  listProjects,
  getProjectById,
  createProject,
  updateProject,
  deactivateProject,
  uploadProjectMedia,
  deleteProjectMedia,
  previewProjectPdf,
} from '../controllers/project.controller';
import { uploadMedia } from '../middleware/upload';

const router = Router();

router.get('/', adminAuth, listProjects);
router.get('/pdf-preview', adminAuth, previewProjectPdf);
router.get('/:id', adminAuth, getProjectById);
router.post('/', adminAuth, createProject);
router.put('/:id', adminAuth, updateProject);
router.patch('/:id/deactivate', adminAuth, deactivateProject);

// Unlimited multi-file upload handler (images, videos, map/layout, brochure) backed by Cloudinary
const handleMediaUpload = (req: any, res: any, next: any) => {
  const uploadAny = uploadMedia.any();

  uploadAny(req, res, (err: any) => {
    if (err) {
      console.error('[UploadMedia Error]:', err.message);
      return res.status(400).json({
        success: false,
        error: err.message || 'File upload failed. Please check file format and size limit.',
      });
    }
    next();
  });
};

// Media Upload & Delete routes for Project (Images, Videos, Map/Layout, Brochure)
router.post('/:id/media', adminAuth, handleMediaUpload, uploadProjectMedia);
router.delete('/:id/media', adminAuth, deleteProjectMedia);

export default router;
