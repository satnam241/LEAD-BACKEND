import 'dotenv/config';
import mongoose from 'mongoose';
import fs from 'fs';
import path from 'path';
import { connectDB } from '../database/DB';
import Project from '../models/project.model';
import Template from '../models/template.model';
import {
  ensureMediaOnCloudinary,
  getProjectCloudinaryFolder,
  getTemplateCloudinaryFolder,
  isCloudinaryConfigured,
  isCloudinaryUrl,
  isGoogleMapsWebLink,
  uploadLocalFileToCloudinary,
} from '../services/cloudinaryService';

async function migrateMedia() {
  if (!isCloudinaryConfigured()) {
    throw new Error('Cloudinary credentials missing in .env');
  }

  await connectDB();
  console.log('🚀 Starting Cloudinary media migration...');

  const projects = await Project.find({});
  for (const project of projects) {
    const projectKey = project.slug || String(project._id);
    let changed = false;

    if (Array.isArray(project.images) && project.images.length > 0) {
      const updatedImages: string[] = [];
      for (const img of project.images) {
        if (!img) continue;
        if (isCloudinaryUrl(img)) {
          updatedImages.push(img);
          continue;
        }
        const newUrl = await ensureMediaOnCloudinary(img, {
          folder: getProjectCloudinaryFolder(projectKey, 'images'),
          resourceType: 'image',
          allowExternalFallback: true,
        });
        console.log(`✅ [Project: ${project.name}] Image: ${img} -> ${newUrl}`);
        updatedImages.push(newUrl);
        if (newUrl !== img) changed = true;
      }
      project.images = updatedImages;
    }

    if (Array.isArray(project.videos) && project.videos.length > 0) {
      const updatedVideos: string[] = [];
      for (const vid of project.videos) {
        if (!vid) continue;
        if (isCloudinaryUrl(vid)) {
          updatedVideos.push(vid);
          continue;
        }
        const newUrl = await ensureMediaOnCloudinary(vid, {
          folder: getProjectCloudinaryFolder(projectKey, 'videos'),
          resourceType: 'video',
          allowExternalFallback: true,
        });
        console.log(`✅ [Project: ${project.name}] Video: ${vid} -> ${newUrl}`);
        updatedVideos.push(newUrl);
        if (newUrl !== vid) changed = true;
      }
      project.videos = updatedVideos;
    }

    if (project.map && !isCloudinaryUrl(project.map) && !isGoogleMapsWebLink(project.map)) {
      const newMap = await ensureMediaOnCloudinary(project.map, {
        folder: getProjectCloudinaryFolder(projectKey, 'map'),
        allowExternalFallback: true,
      });
      console.log(`✅ [Project: ${project.name}] Map: ${project.map} -> ${newMap}`);
      if (newMap !== project.map) {
        project.map = newMap;
        changed = true;
      }
    }

    if (project.brochure && !isCloudinaryUrl(project.brochure)) {
      const newBrochure = await ensureMediaOnCloudinary(project.brochure, {
        folder: getProjectCloudinaryFolder(projectKey, 'brochure'),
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

  const templates = await Template.find({});
  for (const tpl of templates) {
    if (!tpl.imageUrl || isCloudinaryUrl(tpl.imageUrl)) continue;
    const isLocalHostUpload =
      tpl.imageUrl.includes('/public/uploads/') || tpl.imageUrl.includes('/uploads/');
    if (!isLocalHostUpload) continue;

    const newUrl = await ensureMediaOnCloudinary(tpl.imageUrl, {
      folder: getTemplateCloudinaryFolder(),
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
  const uploadsDir = path.join(process.cwd(), 'public', 'uploads');
  if (fs.existsSync(uploadsDir)) {
    const files = fs.readdirSync(uploadsDir).filter(f => !f.startsWith('.'));
    for (const file of files) {
      const fullPath = path.join(uploadsDir, file);
      if (!fs.statSync(fullPath).isFile()) continue;
      // Check if referenced in DB anymore
      const refInProject = await Project.findOne({
        $or: [
          { images: { $regex: file } },
          { videos: { $regex: file } },
          { map: { $regex: file } },
          { brochure: { $regex: file } },
        ],
      }).lean();
      const refInTemplate = await Template.findOne({
        imageUrl: { $regex: file },
      }).lean();

      if (!refInProject && !refInTemplate) {
        // Already migrated or unreferenced; remove local copy after confirming DB has no refs
        fs.unlinkSync(fullPath);
        console.log(`🧹 Cleaned up migrated local file: ${file}`);
      } else {
        // Upload fallback if still referenced
        const uploaded = await uploadLocalFileToCloudinary(fullPath, {
          folder: `${process.env.CLOUDINARY_FOLDER || 'leads'}/unassigned`,
          originalFilename: file,
        });
        console.log(`⚠️ Uploaded remaining referenced file ${file} -> ${uploaded.secureUrl}`);
      }
    }
  }

  console.log('🎉 Cloudinary migration completed!');
  await mongoose.disconnect();
}

migrateMedia().catch(async (err) => {
  console.error('❌ Migration failed:', err);
  await mongoose.disconnect().catch(() => {});
  process.exit(1);
});
