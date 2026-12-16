"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
require("dotenv/config");
const mongoose_1 = __importDefault(require("mongoose"));
const fs_1 = __importDefault(require("fs"));
const path_1 = __importDefault(require("path"));
const DB_1 = require("../database/DB");
const project_model_1 = __importDefault(require("../models/project.model"));
const template_model_1 = __importDefault(require("../models/template.model"));
const cloudinaryService_1 = require("../services/cloudinaryService");
async function migrateMedia() {
    if (!(0, cloudinaryService_1.isCloudinaryConfigured)()) {
        throw new Error('Cloudinary credentials missing in .env');
    }
    await (0, DB_1.connectDB)();
    console.log('🚀 Starting Cloudinary media migration...');
    const projects = await project_model_1.default.find({});
    for (const project of projects) {
        const projectKey = project.slug || String(project._id);
        let changed = false;
        if (Array.isArray(project.images) && project.images.length > 0) {
            const updatedImages = [];
            for (const img of project.images) {
                if (!img)
                    continue;
                if ((0, cloudinaryService_1.isCloudinaryUrl)(img)) {
                    updatedImages.push(img);
                    continue;
                }
                const newUrl = await (0, cloudinaryService_1.ensureMediaOnCloudinary)(img, {
                    folder: (0, cloudinaryService_1.getProjectCloudinaryFolder)(projectKey, 'images'),
                    resourceType: 'image',
                    allowExternalFallback: true,
                });
                console.log(`✅ [Project: ${project.name}] Image: ${img} -> ${newUrl}`);
                updatedImages.push(newUrl);
                if (newUrl !== img)
                    changed = true;
            }
            project.images = updatedImages;
        }
        if (Array.isArray(project.videos) && project.videos.length > 0) {
            const updatedVideos = [];
            for (const vid of project.videos) {
                if (!vid)
                    continue;
                if ((0, cloudinaryService_1.isCloudinaryUrl)(vid)) {
                    updatedVideos.push(vid);
                    continue;
                }
                const newUrl = await (0, cloudinaryService_1.ensureMediaOnCloudinary)(vid, {
                    folder: (0, cloudinaryService_1.getProjectCloudinaryFolder)(projectKey, 'videos'),
                    resourceType: 'video',
                    allowExternalFallback: true,
                });
                console.log(`✅ [Project: ${project.name}] Video: ${vid} -> ${newUrl}`);
                updatedVideos.push(newUrl);
                if (newUrl !== vid)
                    changed = true;
            }
            project.videos = updatedVideos;
        }
        if (project.map && !(0, cloudinaryService_1.isCloudinaryUrl)(project.map) && !(0, cloudinaryService_1.isGoogleMapsWebLink)(project.map)) {
            const newMap = await (0, cloudinaryService_1.ensureMediaOnCloudinary)(project.map, {
                folder: (0, cloudinaryService_1.getProjectCloudinaryFolder)(projectKey, 'map'),
                allowExternalFallback: true,
            });
            console.log(`✅ [Project: ${project.name}] Map: ${project.map} -> ${newMap}`);
            if (newMap !== project.map) {
                project.map = newMap;
                changed = true;
            }
        }
        if (project.brochure && !(0, cloudinaryService_1.isCloudinaryUrl)(project.brochure)) {
            const newBrochure = await (0, cloudinaryService_1.ensureMediaOnCloudinary)(project.brochure, {
                folder: (0, cloudinaryService_1.getProjectCloudinaryFolder)(projectKey, 'brochure'),
                resourceType: 'raw',
                allowExternalFallback: true,
            });
            console.log(`✅ [Project: ${project.name}] Brochure: ${project.brochure} -> ${newBrochure}`);
            if (newBrochure !== project.brochure) {
                project.brochure = newBrochure;
                changed = true;
            }
        }
        if (changed) {
            await project.save();
            console.log(`💾 Saved updated media URLs for project "${project.name}"`);
        }
    }
    const templates = await template_model_1.default.find({});
    for (const tpl of templates) {
        if (!tpl.imageUrl || (0, cloudinaryService_1.isCloudinaryUrl)(tpl.imageUrl))
            continue;
        const isLocalHostUpload = tpl.imageUrl.includes('/public/uploads/') || tpl.imageUrl.includes('/uploads/');
        if (!isLocalHostUpload)
            continue;
        const newUrl = await (0, cloudinaryService_1.ensureMediaOnCloudinary)(tpl.imageUrl, {
            folder: (0, cloudinaryService_1.getTemplateCloudinaryFolder)(),
            resourceType: 'image',
            allowExternalFallback: true,
        });
        if (newUrl !== tpl.imageUrl) {
            console.log(`✅ [Template: ${tpl.name}] Image: ${tpl.imageUrl} -> ${newUrl}`);
            tpl.imageUrl = newUrl;
            await tpl.save();
        }
    }
    // Upload any orphan files remaining in public/uploads so nothing local is left behind
    const uploadsDir = path_1.default.join(process.cwd(), 'public', 'uploads');
    if (fs_1.default.existsSync(uploadsDir)) {
        const files = fs_1.default.readdirSync(uploadsDir).filter(f => !f.startsWith('.'));
        for (const file of files) {
            const fullPath = path_1.default.join(uploadsDir, file);
            if (!fs_1.default.statSync(fullPath).isFile())
                continue;
            // Check if referenced in DB anymore
            const refInProject = await project_model_1.default.findOne({
                $or: [
                    { images: { $regex: file } },
                    { videos: { $regex: file } },
                    { map: { $regex: file } },
                    { brochure: { $regex: file } },
                ],
            }).lean();
            const refInTemplate = await template_model_1.default.findOne({
                imageUrl: { $regex: file },
            }).lean();
            if (!refInProject && !refInTemplate) {
                // Already migrated or unreferenced; remove local copy after confirming DB has no refs
                fs_1.default.unlinkSync(fullPath);
                console.log(`🧹 Cleaned up migrated local file: ${file}`);
            }
            else {
                // Upload fallback if still referenced
                const uploaded = await (0, cloudinaryService_1.uploadLocalFileToCloudinary)(fullPath, {
                    folder: `${process.env.CLOUDINARY_FOLDER || 'leads'}/unassigned`,
                    originalFilename: file,
                });
                console.log(`⚠️ Uploaded remaining referenced file ${file} -> ${uploaded.secureUrl}`);
            }
        }
    }
    console.log('🎉 Cloudinary migration completed!');
    await mongoose_1.default.disconnect();
}
migrateMedia().catch(async (err) => {
    console.error('❌ Migration failed:', err);
    await mongoose_1.default.disconnect().catch(() => { });
    process.exit(1);
});
//# sourceMappingURL=migrateMediaToCloudinary.js.map