import { Request, Response } from 'express';
import Project from '../models/project.model';
import { getTenantFilter } from '../middleware/adminAuth';
import { cleanupTempFiles } from '../middleware/upload';
import { invalidateProjectAiCache } from '../services/aiCacheService';
import {
  deleteFromCloudinaryByUrl,
  ensureMediaOnCloudinary,
  fetchPdfBufferFromMediaUrl,
  getProjectCloudinaryFolder,
  inferCloudinaryResourceType,
  isCloudinaryConfigured,
  uploadLocalFileToCloudinary,
} from '../services/cloudinaryService';

function collectUploadedFiles(req: Request): Express.Multer.File[] {
  if (Array.isArray(req.files)) {
    return req.files;
  }
  if (req.files && typeof req.files === 'object') {
    return Object.values(req.files).flat();
  }
  return [];
}

function normalizeUrlArrayInput(value: unknown): string[] {
  if (!value) return [];
  const rawList = Array.isArray(value) ? value : [value];
  return rawList
    .flatMap(item => (typeof item === 'string' ? item.split(/\r?\n/) : []))
    .map(s => s.trim())
    .filter(Boolean);
}

// GET /api/projects - List all projects for authenticated tenant
export async function listProjects(req: Request, res: Response): Promise<void> {
  try {
    const filter = getTenantFilter(req as any);
    const projects = await Project.find(filter).sort({ createdAt: -1 }).lean();
    res.json({ success: true, projects });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message || 'Failed to list projects' });
  }
}

// GET /api/projects/:id - Get single project by ID (tenant scoped)
export async function getProjectById(req: Request, res: Response): Promise<void> {
  try {
    const filter = { _id: req.params.id, ...getTenantFilter(req as any) };
    const project = await Project.findOne(filter).lean();
    if (!project) {
      res.status(404).json({ success: false, error: 'Project not found' });
      return;
    }
    res.json({ success: true, project });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message || 'Failed to get project' });
  }
}

// POST /api/projects - Create a new project with subscription limit verification
export async function createProject(req: Request, res: Response): Promise<void> {
  try {
    const tenantId = (req as any).tenantId;

    if (tenantId) {
      const { canTenantAddProject } = await import("../services/tenantLimitService");
      const check = await canTenantAddProject(tenantId);
      if (!check.allowed) {
        res.status(403).json({
          success: false,
          error: check.error,
        });
        return;
      }
    }

    const {
      name,
      slug,
      keywords,
      summary,
      location,
      locationUrl,
      locationLink,
      googleMapsUrl,
      developer,
      priceRange,
      unitTypes,
      amenities,
      possession,
      reraNumber,
      paymentPlan,
      siteVisitInfo,
      currentOffers,
      doNotSay,
      faqs,
      welcomeMessage,
      images,
      videos,
      map,
      brochure,
      isActive,
    } = req.body;

    if (!name || !name.trim()) {
      res.status(400).json({ success: false, error: 'Project name is required' });
      return;
    }

    const finalSlug = slug && slug.trim()
      ? slug.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-')
      : name.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-');

    const tenantFilter = getTenantFilter(req as any);
    const existing = await Project.findOne({ slug: finalSlug, ...tenantFilter });
    if (existing) {
      res.status(400).json({ success: false, error: 'A project with this slug or name already exists in your account' });
      return;
    }

    const finalLocationUrl = (locationUrl || locationLink || googleMapsUrl || '').toString().trim();

    const rawImages = normalizeUrlArrayInput(images);
    const rawVideos = normalizeUrlArrayInput(videos);
    const cloudImages = await Promise.all(
      rawImages.map(url =>
        ensureMediaOnCloudinary(url, {
          folder: getProjectCloudinaryFolder(finalSlug, 'images'),
          resourceType: 'image',
          allowExternalFallback: true,
        })
      )
    );
    const cloudVideos = await Promise.all(
      rawVideos.map(url =>
        ensureMediaOnCloudinary(url, {
          folder: getProjectCloudinaryFolder(finalSlug, 'videos'),
          resourceType: 'video',
          allowExternalFallback: true,
        })
      )
    );
    const cloudMap = map
      ? await ensureMediaOnCloudinary(String(map), {
          folder: getProjectCloudinaryFolder(finalSlug, 'map'),
          allowExternalFallback: true,
        })
      : '';
    const cloudBrochure = brochure
      ? await ensureMediaOnCloudinary(String(brochure), {
          folder: getProjectCloudinaryFolder(finalSlug, 'brochure'),
          resourceType: 'raw',
          allowExternalFallback: true,
        })
      : '';

    const project = await Project.create({
      name: name.trim(),
      slug: finalSlug,
      tenantId: tenantId || null,
      keywords: Array.isArray(keywords) ? keywords.map((k: string) => k.trim()) : [],
      summary: summary || '',
      location: location || '',
      locationUrl: finalLocationUrl,
      developer: developer || '',
      priceRange: priceRange || '',
      unitTypes: Array.isArray(unitTypes) ? unitTypes : [],
      amenities: Array.isArray(amenities) ? amenities.map((a: string) => a.trim()) : [],
      possession: possession || '',
      reraNumber: reraNumber || '',
      paymentPlan: paymentPlan || '',
      siteVisitInfo: siteVisitInfo || '',
      currentOffers: currentOffers || '',
      doNotSay: Array.isArray(doNotSay) ? doNotSay.map((d: string) => d.trim()) : [],
      faqs: Array.isArray(faqs) ? faqs : [],
      welcomeMessage: welcomeMessage || '',
      images: cloudImages,
      videos: cloudVideos,
      map: cloudMap,
      brochure: cloudBrochure,
      isActive: isActive !== undefined ? Boolean(isActive) : true,
    });

    res.status(201).json({ success: true, project });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message || 'Failed to create project' });
  }
}

// POST /api/projects/:id/media - Upload any number of images, videos, layout/map & brochure to Cloudinary for a project
export async function uploadProjectMedia(req: Request, res: Response): Promise<void> {
  const allFiles = collectUploadedFiles(req);
  try {
    const { id } = req.params;
    const filter = { _id: id, ...getTenantFilter(req as any) };
    const project = await Project.findOne(filter);
    if (!project) {
      res.status(404).json({ success: false, error: 'Project not found' });
      return;
    }

    if (allFiles.length > 0 && !isCloudinaryConfigured()) {
      res.status(500).json({ success: false, error: 'Cloudinary is not configured on the server' });
      return;
    }

    const projectKey = project.slug || String(project._id);
    const uploadedImages: string[] = [];
    const uploadedVideos: string[] = [];
    let uploadedMapUrl = '';
    let uploadedBrochureUrl = '';

    for (const file of allFiles) {
      const field = (file.fieldname || '').toLowerCase();
      const inferredType = inferCloudinaryResourceType(file.originalname || file.path, file.mimetype);

      if (field === 'map' || field === 'layout') {
        const uploaded = await uploadLocalFileToCloudinary(file.path, {
          folder: getProjectCloudinaryFolder(projectKey, 'map'),
          resourceType: inferredType === 'video' ? 'image' : inferredType,
          originalFilename: file.originalname,
          mimetype: file.mimetype,
        });
        uploadedMapUrl = uploaded.secureUrl;
      } else if (field === 'brochure') {
        const uploaded = await uploadLocalFileToCloudinary(file.path, {
          folder: getProjectCloudinaryFolder(projectKey, 'brochure'),
          resourceType: inferredType === 'image' ? 'image' : 'raw',
          originalFilename: file.originalname,
          mimetype: file.mimetype,
        });
        uploadedBrochureUrl = uploaded.secureUrl;
      } else if (field === 'videos' || field === 'video' || inferredType === 'video') {
        const uploaded = await uploadLocalFileToCloudinary(file.path, {
          folder: getProjectCloudinaryFolder(projectKey, 'videos'),
          resourceType: 'video',
          originalFilename: file.originalname,
          mimetype: file.mimetype,
        });
        uploadedVideos.push(uploaded.secureUrl);
      } else {
        const uploaded = await uploadLocalFileToCloudinary(file.path, {
          folder: getProjectCloudinaryFolder(projectKey, 'images'),
          resourceType: inferredType === 'raw' ? 'raw' : 'image',
          originalFilename: file.originalname,
          mimetype: file.mimetype,
        });
        uploadedImages.push(uploaded.secureUrl);
      }
    }

    if (uploadedImages.length > 0) {
      project.images = [...(project.images || []), ...uploadedImages];
    }
    if (uploadedVideos.length > 0) {
      project.videos = [...(project.videos || []), ...uploadedVideos];
    }
    if (uploadedMapUrl) {
      if (project.map && project.map !== uploadedMapUrl) {
        await deleteFromCloudinaryByUrl(project.map).catch(() => false);
      }
      project.map = uploadedMapUrl;
    }
    if (uploadedBrochureUrl) {
      if (project.brochure && project.brochure !== uploadedBrochureUrl) {
        await deleteFromCloudinaryByUrl(project.brochure).catch(() => false);
      }
      project.brochure = uploadedBrochureUrl;
    }

    const { images, image, videos, video, map, layout, brochure, locationUrl, locationLink, googleMapsUrl } = req.body;
    const directImages = normalizeUrlArrayInput(images || image);
    if (directImages.length > 0) {
      const mirroredImages = await Promise.all(
        directImages.map(url =>
          ensureMediaOnCloudinary(url, {
            folder: getProjectCloudinaryFolder(projectKey, 'images'),
            resourceType: 'image',
            allowExternalFallback: true,
          })
        )
      );
      project.images = [...(project.images || []), ...mirroredImages.filter(Boolean)];
    }

    const directVideos = normalizeUrlArrayInput(videos || video);
    if (directVideos.length > 0) {
      const mirroredVideos = await Promise.all(
        directVideos.map(url =>
          ensureMediaOnCloudinary(url, {
            folder: getProjectCloudinaryFolder(projectKey, 'videos'),
            resourceType: 'video',
            allowExternalFallback: true,
          })
        )
      );
      project.videos = [...(project.videos || []), ...mirroredVideos.filter(Boolean)];
    }

    const directMap = map || layout;
    if (directMap && String(directMap).trim()) {
      const nextMap = await ensureMediaOnCloudinary(String(directMap).trim(), {
        folder: getProjectCloudinaryFolder(projectKey, 'map'),
        allowExternalFallback: true,
      });
      if (project.map && project.map !== nextMap) {
        await deleteFromCloudinaryByUrl(project.map).catch(() => false);
      }
      project.map = nextMap;
    }

    if (brochure && String(brochure).trim()) {
      const nextBrochure = await ensureMediaOnCloudinary(String(brochure).trim(), {
        folder: getProjectCloudinaryFolder(projectKey, 'brochure'),
        resourceType: 'raw',
        allowExternalFallback: true,
      });
      if (project.brochure && project.brochure !== nextBrochure) {
        await deleteFromCloudinaryByUrl(project.brochure).catch(() => false);
      }
      project.brochure = nextBrochure;
    }

    const finalLocLink = locationUrl || locationLink || googleMapsUrl;
    if (finalLocLink !== undefined) {
      project.locationUrl = finalLocLink ? String(finalLocLink).trim() : '';
    }

    await project.save();
    await invalidateProjectAiCache(String(project._id), project.tenantId ? String(project.tenantId) : null);
    res.json({
      success: true,
      message: 'Project media uploaded to Cloudinary and saved successfully',
      project,
    });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message || 'Failed to upload project media' });
  } finally {
    cleanupTempFiles(allFiles);
  }
}

// DELETE /api/projects/:id/media - Delete a specific media asset from a project & Cloudinary
export async function deleteProjectMedia(req: Request, res: Response): Promise<void> {
  try {
    const { id } = req.params;
    const { type, url } = req.body;
    const filter = { _id: id, ...getTenantFilter(req as any) };
    const project = await Project.findOne(filter);
    if (!project) {
      res.status(404).json({ success: false, error: 'Project not found' });
      return;
    }

    let urlToDelete = typeof url === 'string' ? url : '';

    if (type === 'image' || type === 'images') {
      project.images = (project.images || []).filter(img => img !== url);
    } else if (type === 'video' || type === 'videos') {
      project.videos = (project.videos || []).filter(vid => vid !== url);
    } else if (type === 'map' || type === 'layout') {
      urlToDelete = urlToDelete || project.map || '';
      project.map = '';
    } else if (type === 'brochure') {
      urlToDelete = urlToDelete || project.brochure || '';
      project.brochure = '';
    }

    if (urlToDelete) {
      await deleteFromCloudinaryByUrl(urlToDelete).catch(() => false);
    }

    await project.save();
    res.json({ success: true, message: 'Media removed successfully', project });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message || 'Failed to delete media' });
  }
}

// PUT /api/projects/:id - Update an existing project
export async function updateProject(req: Request, res: Response): Promise<void> {
  try {
    const { id } = req.params;
    const updateData = { ...req.body };
    const tenantFilter = getTenantFilter(req as any);

    const existingProject = await Project.findOne({ _id: id, ...tenantFilter });
    if (!existingProject) {
      res.status(404).json({ success: false, error: 'Project not found' });
      return;
    }

    const locLink = updateData.locationUrl || updateData.locationLink || updateData.googleMapsUrl;
    if (locLink !== undefined) {
      updateData.locationUrl = locLink ? String(locLink).trim() : '';
    }

    if (updateData.slug) {
      updateData.slug = updateData.slug.toLowerCase().trim().replace(/[^a-z0-9]+/g, '-');
      const conflict = await Project.findOne({ slug: updateData.slug, _id: { $ne: id }, ...tenantFilter });
      if (conflict) {
        res.status(400).json({ success: false, error: 'Slug is already used by another project' });
        return;
      }
    }

    const projectKey = updateData.slug || existingProject.slug || String(existingProject._id);

    if (updateData.images !== undefined) {
      const imgs = normalizeUrlArrayInput(updateData.images);
      updateData.images = await Promise.all(
        imgs.map(url =>
          ensureMediaOnCloudinary(url, {
            folder: getProjectCloudinaryFolder(projectKey, 'images'),
            resourceType: 'image',
            allowExternalFallback: true,
          })
        )
      );
    }

    if (updateData.videos !== undefined) {
      const vids = normalizeUrlArrayInput(updateData.videos);
      updateData.videos = await Promise.all(
        vids.map(url =>
          ensureMediaOnCloudinary(url, {
            folder: getProjectCloudinaryFolder(projectKey, 'videos'),
            resourceType: 'video',
            allowExternalFallback: true,
          })
        )
      );
    }

    if (updateData.map !== undefined && String(updateData.map).trim()) {
      updateData.map = await ensureMediaOnCloudinary(String(updateData.map).trim(), {
        folder: getProjectCloudinaryFolder(projectKey, 'map'),
        allowExternalFallback: true,
      });
    }

    if (updateData.brochure !== undefined && String(updateData.brochure).trim()) {
      updateData.brochure = await ensureMediaOnCloudinary(String(updateData.brochure).trim(), {
        folder: getProjectCloudinaryFolder(projectKey, 'brochure'),
        resourceType: 'raw',
        allowExternalFallback: true,
      });
    }

    const project = await Project.findOneAndUpdate({ _id: id, ...tenantFilter }, updateData, { new: true });
    if (project) {
      await invalidateProjectAiCache(String(project._id), project.tenantId ? String(project.tenantId) : null);
    }
    res.json({ success: true, project });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message || 'Failed to update project' });
  }
}

// PATCH /api/projects/:id/deactivate - Toggle or deactivate project
export async function deactivateProject(req: Request, res: Response): Promise<void> {
  try {
    const { id } = req.params;
    const tenantFilter = getTenantFilter(req as any);
    const project = await Project.findOne({ _id: id, ...tenantFilter });
    if (!project) {
      res.status(404).json({ success: false, error: 'Project not found' });
      return;
    }

    project.isActive = !project.isActive;
    await project.save();
    await invalidateProjectAiCache(String(project._id), project.tenantId ? String(project.tenantId) : null);

    res.json({ success: true, project, message: `Project ${project.isActive ? 'activated' : 'deactivated'}` });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message || 'Failed to change project status' });
  }
}

// GET /api/projects/pdf-preview?url=... - Inline PDF proxy for Cloudinary raw/restricted PDFs
export async function previewProjectPdf(req: Request, res: Response): Promise<void> {
  try {
    const rawUrl = typeof req.query.url === 'string' ? req.query.url.trim() : '';
    if (!rawUrl) {
      res.status(400).json({ success: false, error: 'Missing url query parameter' });
      return;
    }

    const pdfBuffer = await fetchPdfBufferFromMediaUrl(rawUrl);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', 'inline; filename="brochure.pdf"');
    res.setHeader('Cache-Control', 'private, max-age=300');
    res.send(pdfBuffer);
  } catch (err: any) {
    console.warn('[Project PDF Preview] Error:', err?.message || err);
    res.status(502).json({ success: false, error: err?.message || 'Failed to load PDF preview' });
  }
}
