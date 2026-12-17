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
exports.listProjects = listProjects;
exports.getProjectById = getProjectById;
exports.createProject = createProject;
exports.uploadProjectMedia = uploadProjectMedia;
exports.deleteProjectMedia = deleteProjectMedia;
exports.updateProject = updateProject;
exports.deactivateProject = deactivateProject;
exports.previewProjectPdf = previewProjectPdf;
const project_model_1 = __importDefault(require("../models/project.model"));
const adminAuth_1 = require("../middleware/adminAuth");
const upload_1 = require("../middleware/upload");
const aiCacheService_1 = require("../services/aiCacheService");
const cloudinaryService_1 = require("../services/cloudinaryService");
function collectUploadedFiles(req) {
    if (Array.isArray(req.files)) {
        return req.files;
    }
    if (req.files && typeof req.files === 'object') {
        return Object.values(req.files).flat();
    }
    return [];
}
function normalizeUrlArrayInput(value) {
    if (!value)
        return [];
    const rawList = Array.isArray(value) ? value : [value];
    return rawList
        .flatMap(item => (typeof item === 'string' ? item.split(/\r?\n/) : []))
        .map(s => s.trim())
        .filter(Boolean);
}
// GET /api/projects - List all projects for authenticated tenant
async function listProjects(req, res) {
    try {
        const filter = (0, adminAuth_1.getTenantFilter)(req);
        const projects = await project_model_1.default.find(filter).sort({ createdAt: -1 }).lean();
        res.json({ success: true, projects });
    }
    catch (err) {
        res.status(500).json({ success: false, error: err.message || 'Failed to list projects' });
    }
}
// GET /api/projects/:id - Get single project by ID (tenant scoped)
async function getProjectById(req, res) {
    try {
        const filter = { _id: req.params.id, ...(0, adminAuth_1.getTenantFilter)(req) };
        const project = await project_model_1.default.findOne(filter).lean();
        if (!project) {
            res.status(404).json({ success: false, error: 'Project not found' });
            return;
        }
        res.json({ success: true, project });
    }
    catch (err) {
        res.status(500).json({ success: false, error: err.message || 'Failed to get project' });
    }
}
// POST /api/projects - Create a new project with subscription limit verification
async function createProject(req, res) {
    try {
        const tenantId = req.tenantId;
        if (tenantId) {
            const { canTenantAddProject } = await Promise.resolve().then(() => __importStar(require("../services/tenantLimitService")));
            const check = await canTenantAddProject(tenantId);
            if (!check.allowed) {
                res.status(403).json({
                    success: false,
                    error: check.error,
                });
                return;
            }
        }
        const { name, slug, keywords, summary, location, locationUrl, locationLink, googleMapsUrl, developer, priceRange, unitTypes, amenities, possession, reraNumber, paymentPlan, siteVisitInfo, currentOffers, doNotSay, faqs, welcomeMessage, images, videos, map, brochure, isActive, } = req.body;
        if (!name || !name.trim()) {
            res.status(400).json({ success: false, error: 'Project name is required' });
            return;
        }
        const finalSlug = slug && slug.trim()
            ? slug.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-')
            : name.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-');
        const tenantFilter = (0, adminAuth_1.getTenantFilter)(req);
        const existing = await project_model_1.default.findOne({ slug: finalSlug, ...tenantFilter });
        if (existing) {
            res.status(400).json({ success: false, error: 'A project with this slug or name already exists in your account' });
            return;
        }
        const finalLocationUrl = (locationUrl || locationLink || googleMapsUrl || '').toString().trim();
        const rawImages = normalizeUrlArrayInput(images);
        const rawVideos = normalizeUrlArrayInput(videos);
        const cloudImages = await Promise.all(rawImages.map(url => (0, cloudinaryService_1.ensureMediaOnCloudinary)(url, {
            folder: (0, cloudinaryService_1.getProjectCloudinaryFolder)(finalSlug, 'images'),
            resourceType: 'image',
            allowExternalFallback: true,
        })));
        const cloudVideos = await Promise.all(rawVideos.map(url => (0, cloudinaryService_1.ensureMediaOnCloudinary)(url, {
            folder: (0, cloudinaryService_1.getProjectCloudinaryFolder)(finalSlug, 'videos'),
            resourceType: 'video',
            allowExternalFallback: true,
        })));
        const cloudMap = map
            ? await (0, cloudinaryService_1.ensureMediaOnCloudinary)(String(map), {
                folder: (0, cloudinaryService_1.getProjectCloudinaryFolder)(finalSlug, 'map'),
                allowExternalFallback: true,
            })
            : '';
        const cloudBrochure = brochure
            ? await (0, cloudinaryService_1.ensureMediaOnCloudinary)(String(brochure), {
                folder: (0, cloudinaryService_1.getProjectCloudinaryFolder)(finalSlug, 'brochure'),
                resourceType: 'raw',
                allowExternalFallback: true,
            })
            : '';
        const project = await project_model_1.default.create({
            name: name.trim(),
            slug: finalSlug,
            tenantId: tenantId || null,
            keywords: Array.isArray(keywords) ? keywords.map((k) => k.trim()) : [],
            summary: summary || '',
            location: location || '',
            locationUrl: finalLocationUrl,
            developer: developer || '',
            priceRange: priceRange || '',
            unitTypes: Array.isArray(unitTypes) ? unitTypes : [],
            amenities: Array.isArray(amenities) ? amenities.map((a) => a.trim()) : [],
            possession: possession || '',
            reraNumber: reraNumber || '',
            paymentPlan: paymentPlan || '',
            siteVisitInfo: siteVisitInfo || '',
            currentOffers: currentOffers || '',
            doNotSay: Array.isArray(doNotSay) ? doNotSay.map((d) => d.trim()) : [],
            faqs: Array.isArray(faqs) ? faqs : [],
            welcomeMessage: welcomeMessage || '',
            images: cloudImages,
            videos: cloudVideos,
            map: cloudMap,
            brochure: cloudBrochure,
            isActive: isActive !== undefined ? Boolean(isActive) : true,
        });
        res.status(201).json({ success: true, project });
    }
    catch (err) {
        res.status(500).json({ success: false, error: err.message || 'Failed to create project' });
    }
}
// POST /api/projects/:id/media - Upload any number of images, videos, layout/map & brochure to Cloudinary for a project
async function uploadProjectMedia(req, res) {
    const allFiles = collectUploadedFiles(req);
    try {
        const { id } = req.params;
        const filter = { _id: id, ...(0, adminAuth_1.getTenantFilter)(req) };
        const project = await project_model_1.default.findOne(filter);
        if (!project) {
            res.status(404).json({ success: false, error: 'Project not found' });
            return;
        }
        if (allFiles.length > 0 && !(0, cloudinaryService_1.isCloudinaryConfigured)()) {
            res.status(500).json({ success: false, error: 'Cloudinary is not configured on the server' });
            return;
        }
        const projectKey = project.slug || String(project._id);
        const uploadedImages = [];
        const uploadedVideos = [];
        let uploadedMapUrl = '';
        let uploadedBrochureUrl = '';
        for (const file of allFiles) {
            const field = (file.fieldname || '').toLowerCase();
            const inferredType = (0, cloudinaryService_1.inferCloudinaryResourceType)(file.originalname || file.path, file.mimetype);
            if (field === 'map' || field === 'layout') {
                const uploaded = await (0, cloudinaryService_1.uploadLocalFileToCloudinary)(file.path, {
                    folder: (0, cloudinaryService_1.getProjectCloudinaryFolder)(projectKey, 'map'),
                    resourceType: inferredType === 'video' ? 'image' : inferredType,
                    originalFilename: file.originalname,
                    mimetype: file.mimetype,
                });
                uploadedMapUrl = uploaded.secureUrl;
            }
            else if (field === 'brochure') {
                const uploaded = await (0, cloudinaryService_1.uploadLocalFileToCloudinary)(file.path, {
                    folder: (0, cloudinaryService_1.getProjectCloudinaryFolder)(projectKey, 'brochure'),
                    resourceType: inferredType === 'image' ? 'image' : 'raw',
                    originalFilename: file.originalname,
                    mimetype: file.mimetype,
                });
                uploadedBrochureUrl = uploaded.secureUrl;
            }
            else if (field === 'videos' || field === 'video' || inferredType === 'video') {
                const uploaded = await (0, cloudinaryService_1.uploadLocalFileToCloudinary)(file.path, {
                    folder: (0, cloudinaryService_1.getProjectCloudinaryFolder)(projectKey, 'videos'),
                    resourceType: 'video',
                    originalFilename: file.originalname,
                    mimetype: file.mimetype,
                });
                uploadedVideos.push(uploaded.secureUrl);
            }
            else {
                const uploaded = await (0, cloudinaryService_1.uploadLocalFileToCloudinary)(file.path, {
                    folder: (0, cloudinaryService_1.getProjectCloudinaryFolder)(projectKey, 'images'),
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
                await (0, cloudinaryService_1.deleteFromCloudinaryByUrl)(project.map).catch(() => false);
            }
            project.map = uploadedMapUrl;
        }
        if (uploadedBrochureUrl) {
            if (project.brochure && project.brochure !== uploadedBrochureUrl) {
                await (0, cloudinaryService_1.deleteFromCloudinaryByUrl)(project.brochure).catch(() => false);
            }
            project.brochure = uploadedBrochureUrl;
        }
        const { images, image, videos, video, map, layout, brochure, locationUrl, locationLink, googleMapsUrl } = req.body;
        const directImages = normalizeUrlArrayInput(images || image);
        if (directImages.length > 0) {
            const mirroredImages = await Promise.all(directImages.map(url => (0, cloudinaryService_1.ensureMediaOnCloudinary)(url, {
                folder: (0, cloudinaryService_1.getProjectCloudinaryFolder)(projectKey, 'images'),
                resourceType: 'image',
                allowExternalFallback: true,
            })));
            project.images = [...(project.images || []), ...mirroredImages.filter(Boolean)];
        }
        const directVideos = normalizeUrlArrayInput(videos || video);
        if (directVideos.length > 0) {
            const mirroredVideos = await Promise.all(directVideos.map(url => (0, cloudinaryService_1.ensureMediaOnCloudinary)(url, {
                folder: (0, cloudinaryService_1.getProjectCloudinaryFolder)(projectKey, 'videos'),
                resourceType: 'video',
                allowExternalFallback: true,
            })));
            project.videos = [...(project.videos || []), ...mirroredVideos.filter(Boolean)];
        }
        const directMap = map || layout;
        if (directMap && String(directMap).trim()) {
            const nextMap = await (0, cloudinaryService_1.ensureMediaOnCloudinary)(String(directMap).trim(), {
                folder: (0, cloudinaryService_1.getProjectCloudinaryFolder)(projectKey, 'map'),
                allowExternalFallback: true,
            });
            if (project.map && project.map !== nextMap) {
                await (0, cloudinaryService_1.deleteFromCloudinaryByUrl)(project.map).catch(() => false);
            }
            project.map = nextMap;
        }
        if (brochure && String(brochure).trim()) {
            const nextBrochure = await (0, cloudinaryService_1.ensureMediaOnCloudinary)(String(brochure).trim(), {
                folder: (0, cloudinaryService_1.getProjectCloudinaryFolder)(projectKey, 'brochure'),
                resourceType: 'raw',
                allowExternalFallback: true,
            });
            if (project.brochure && project.brochure !== nextBrochure) {
                await (0, cloudinaryService_1.deleteFromCloudinaryByUrl)(project.brochure).catch(() => false);
            }
            project.brochure = nextBrochure;
        }
        const finalLocLink = locationUrl || locationLink || googleMapsUrl;
        if (finalLocLink !== undefined) {
            project.locationUrl = finalLocLink ? String(finalLocLink).trim() : '';
        }
        await project.save();
        await (0, aiCacheService_1.invalidateProjectAiCache)(String(project._id), project.tenantId ? String(project.tenantId) : null);
        res.json({
            success: true,
            message: 'Project media uploaded to Cloudinary and saved successfully',
            project,
        });
    }
    catch (err) {
        res.status(500).json({ success: false, error: err.message || 'Failed to upload project media' });
    }
    finally {
        (0, upload_1.cleanupTempFiles)(allFiles);
    }
}
// DELETE /api/projects/:id/media - Delete a specific media asset from a project & Cloudinary
async function deleteProjectMedia(req, res) {
    try {
        const { id } = req.params;
        const { type, url } = req.body;
        const filter = { _id: id, ...(0, adminAuth_1.getTenantFilter)(req) };
        const project = await project_model_1.default.findOne(filter);
        if (!project) {
            res.status(404).json({ success: false, error: 'Project not found' });
            return;
        }
        let urlToDelete = typeof url === 'string' ? url : '';
        if (type === 'image' || type === 'images') {
            project.images = (project.images || []).filter(img => img !== url);
        }
        else if (type === 'video' || type === 'videos') {
            project.videos = (project.videos || []).filter(vid => vid !== url);
        }
        else if (type === 'map' || type === 'layout') {
            urlToDelete = urlToDelete || project.map || '';
            project.map = '';
        }
        else if (type === 'brochure') {
            urlToDelete = urlToDelete || project.brochure || '';
            project.brochure = '';
        }
        if (urlToDelete) {
            await (0, cloudinaryService_1.deleteFromCloudinaryByUrl)(urlToDelete).catch(() => false);
        }
        await project.save();
        res.json({ success: true, message: 'Media removed successfully', project });
    }
    catch (err) {
        res.status(500).json({ success: false, error: err.message || 'Failed to delete media' });
    }
}
// PUT /api/projects/:id - Update an existing project
async function updateProject(req, res) {
    try {
        const { id } = req.params;
        const updateData = { ...req.body };
        const tenantFilter = (0, adminAuth_1.getTenantFilter)(req);
        const existingProject = await project_model_1.default.findOne({ _id: id, ...tenantFilter });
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
            const conflict = await project_model_1.default.findOne({ slug: updateData.slug, _id: { $ne: id }, ...tenantFilter });
            if (conflict) {
                res.status(400).json({ success: false, error: 'Slug is already used by another project' });
                return;
            }
        }
        const projectKey = updateData.slug || existingProject.slug || String(existingProject._id);
        if (updateData.images !== undefined) {
            const imgs = normalizeUrlArrayInput(updateData.images);
            updateData.images = await Promise.all(imgs.map(url => (0, cloudinaryService_1.ensureMediaOnCloudinary)(url, {
                folder: (0, cloudinaryService_1.getProjectCloudinaryFolder)(projectKey, 'images'),
                resourceType: 'image',
                allowExternalFallback: true,
            })));
        }
        if (updateData.videos !== undefined) {
            const vids = normalizeUrlArrayInput(updateData.videos);
            updateData.videos = await Promise.all(vids.map(url => (0, cloudinaryService_1.ensureMediaOnCloudinary)(url, {
                folder: (0, cloudinaryService_1.getProjectCloudinaryFolder)(projectKey, 'videos'),
                resourceType: 'video',
                allowExternalFallback: true,
            })));
        }
        if (updateData.map !== undefined && String(updateData.map).trim()) {
            updateData.map = await (0, cloudinaryService_1.ensureMediaOnCloudinary)(String(updateData.map).trim(), {
                folder: (0, cloudinaryService_1.getProjectCloudinaryFolder)(projectKey, 'map'),
                allowExternalFallback: true,
            });
        }
        if (updateData.brochure !== undefined && String(updateData.brochure).trim()) {
            updateData.brochure = await (0, cloudinaryService_1.ensureMediaOnCloudinary)(String(updateData.brochure).trim(), {
                folder: (0, cloudinaryService_1.getProjectCloudinaryFolder)(projectKey, 'brochure'),
                resourceType: 'raw',
                allowExternalFallback: true,
            });
        }
        const project = await project_model_1.default.findOneAndUpdate({ _id: id, ...tenantFilter }, updateData, { new: true });
        if (project) {
            await (0, aiCacheService_1.invalidateProjectAiCache)(String(project._id), project.tenantId ? String(project.tenantId) : null);
        }
        res.json({ success: true, project });
    }
    catch (err) {
        res.status(500).json({ success: false, error: err.message || 'Failed to update project' });
    }
}
// PATCH /api/projects/:id/deactivate - Toggle or deactivate project
async function deactivateProject(req, res) {
    try {
        const { id } = req.params;
        const tenantFilter = (0, adminAuth_1.getTenantFilter)(req);
        const project = await project_model_1.default.findOne({ _id: id, ...tenantFilter });
        if (!project) {
            res.status(404).json({ success: false, error: 'Project not found' });
            return;
        }
        project.isActive = !project.isActive;
        await project.save();
        await (0, aiCacheService_1.invalidateProjectAiCache)(String(project._id), project.tenantId ? String(project.tenantId) : null);
        res.json({ success: true, project, message: `Project ${project.isActive ? 'activated' : 'deactivated'}` });
    }
    catch (err) {
        res.status(500).json({ success: false, error: err.message || 'Failed to change project status' });
    }
}
// GET /api/projects/pdf-preview?url=... - Inline PDF proxy for Cloudinary raw/restricted PDFs
async function previewProjectPdf(req, res) {
    try {
        const rawUrl = typeof req.query.url === 'string' ? req.query.url.trim() : '';
        if (!rawUrl) {
            res.status(400).json({ success: false, error: 'Missing url query parameter' });
            return;
        }
        const pdfBuffer = await (0, cloudinaryService_1.fetchPdfBufferFromMediaUrl)(rawUrl);
        res.setHeader('Content-Type', 'application/pdf');
        res.setHeader('Content-Disposition', 'inline; filename="brochure.pdf"');
        res.setHeader('Cache-Control', 'private, max-age=300');
        res.send(pdfBuffer);
    }
    catch (err) {
        console.warn('[Project PDF Preview] Error:', err?.message || err);
        res.status(502).json({ success: false, error: err?.message || 'Failed to load PDF preview' });
    }
}
//# sourceMappingURL=project.controller.js.map