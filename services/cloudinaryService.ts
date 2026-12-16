import { v2 as cloudinary, UploadApiResponse } from 'cloudinary';
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';

const CLOUD_NAME = (process.env.CLOUDINARY_CLOUD_NAME || '').trim();
const API_KEY = (process.env.CLOUDINARY_API_KEY || '').trim();
const API_SECRET = (process.env.CLOUDINARY_API_SECRET || '').trim();
const BASE_FOLDER = (
  process.env.CLOUDINARY_FOLDER ||
  process.env.CLOUDINARY_KEY_NAME ||
  'leads'
).trim();

if (CLOUD_NAME && API_KEY && API_SECRET) {
  cloudinary.config({
    cloud_name: CLOUD_NAME,
    api_key: API_KEY,
    api_secret: API_SECRET,
    secure: true,
  });
}

export function isCloudinaryConfigured(): boolean {
  return Boolean(CLOUD_NAME && API_KEY && API_SECRET);
}

export function isCloudinaryUrl(url?: string): boolean {
  if (!url) return false;
  return /^https?:\/\/res\.cloudinary\.com\//i.test(url.trim());
}

export function isGoogleMapsWebLink(url?: string): boolean {
  if (!url) return false;
  const lower = url.trim().toLowerCase();
  return (
    lower.includes('maps.google.') ||
    lower.includes('google.com/maps') ||
    lower.includes('goo.gl/maps') ||
    lower.includes('maps.app.goo.gl')
  );
}

export function sanitizeFolderSegment(value: string): string {
  return (
    value
      .toLowerCase()
      .trim()
      .replace(/[^a-z0-9_-]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'default'
  );
}

export type ProjectMediaCategory = 'images' | 'videos' | 'map' | 'brochure';

export function getProjectCloudinaryFolder(
  projectSlugOrId: string,
  category: ProjectMediaCategory
): string {
  return `${BASE_FOLDER}/projects/${sanitizeFolderSegment(projectSlugOrId)}/${category}`;
}

export function getTemplateCloudinaryFolder(): string {
  return `${BASE_FOLDER}/templates`;
}

export function inferCloudinaryResourceType(
  filenameOrUrl: string,
  mimetype?: string
): 'image' | 'video' | 'raw' {
  const mime = (mimetype || '').toLowerCase();
  if (mime.startsWith('video/')) return 'video';
  if (mime === 'application/pdf') return 'raw';
  if (mime.startsWith('image/')) return 'image';

  const clean = filenameOrUrl.toLowerCase().split('?')[0].split('#')[0];
  if (/\.(mp4|webm|mov|mkv|mpeg|mpg|3gp|avi)$/i.test(clean)) return 'video';
  if (clean.endsWith('.pdf')) return 'raw';
  return 'image';
}

function resolveLocalUploadPath(mediaUrl: string): string | null {
  const cleanUrl = mediaUrl.trim();
  let filename = '';
  if (cleanUrl.includes('/public/uploads/')) {
    filename = cleanUrl.split('/public/uploads/')[1]?.split('?')[0]?.split('#')[0] || '';
  } else if (cleanUrl.includes('/uploads/')) {
    filename = cleanUrl.split('/uploads/')[1]?.split('?')[0]?.split('#')[0] || '';
  } else if (cleanUrl.startsWith('/public/') || cleanUrl.startsWith('public/')) {
    filename = path.basename(cleanUrl.split('?')[0]);
  }

  const candidates: string[] = [];
  if (filename) {
    candidates.push(
      path.join(process.cwd(), 'public', 'uploads', filename),
      path.resolve(__dirname, '..', 'public', 'uploads', filename),
      path.resolve(__dirname, '..', '..', 'public', 'uploads', filename)
    );
  }
  if (fs.existsSync(cleanUrl)) {
    candidates.unshift(cleanUrl);
  }

  for (const candidate of candidates) {
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
      return candidate;
    }
  }
  return null;
}

export interface CloudinaryUploadResult {
  secureUrl: string;
  publicId: string;
  resourceType: 'image' | 'video' | 'raw';
  bytes: number;
}

const LARGE_FILE_THRESHOLD_BYTES = 95 * 1024 * 1024; // 95MB (use upload_large only above 95MB)

/**
 * Uploads a local file on disk to Cloudinary under the specified folder.
 */
export async function uploadLocalFileToCloudinary(
  filePath: string,
  options: {
    folder: string;
    resourceType?: 'image' | 'video' | 'raw';
    originalFilename?: string;
    mimetype?: string;
  }
): Promise<CloudinaryUploadResult> {
  if (!isCloudinaryConfigured()) {
    throw new Error('Cloudinary is not configured in .env');
  }

  const ext = path
    .extname(options.originalFilename || filePath)
    .toLowerCase();
  const resourceType =
    options.resourceType ||
    inferCloudinaryResourceType(options.originalFilename || filePath, options.mimetype);

  const uniqueToken = `${Date.now()}-${crypto.randomBytes(6).toString('hex')}`;
  const baseName = path
    .basename(options.originalFilename || filePath, ext)
    .replace(/[^a-zA-Z0-9_-]+/g, '_')
    .slice(0, 40) || 'media';

  // For raw files (like PDFs), keeping the extension in public_id preserves .pdf in the secure_url
  const publicId =
    resourceType === 'raw' ? `${baseName}_${uniqueToken}${ext || '.pdf'}` : `${baseName}_${uniqueToken}`;

  const uploadOpts: Record<string, any> = {
    folder: options.folder,
    public_id: publicId,
    resource_type: resourceType,
    overwrite: false,
  };

  const stat = fs.statSync(filePath);
  let result: UploadApiResponse;

  if (stat.size > LARGE_FILE_THRESHOLD_BYTES) {
    result = await new Promise<UploadApiResponse>((resolve, reject) => {
      cloudinary.uploader.upload_large(
        filePath,
        { ...uploadOpts, chunk_size: 20 * 1024 * 1024 },
        (err, res) => {
          if (err || !res) {
            return reject(err || new Error('Cloudinary upload_large returned empty response'));
          }
          resolve(res);
        }
      );
    });
  } else {
    result = await cloudinary.uploader.upload(filePath, uploadOpts);
  }

  return {
    secureUrl: result.secure_url,
    publicId: result.public_id,
    resourceType,
    bytes: result.bytes,
  };
}

/**
 * Ensures a media URL or local path is hosted on Cloudinary.
 * - If already a Cloudinary URL, returns it unchanged.
 * - If a Google Maps navigation link, returns it unchanged.
 * - If a local /public/uploads/... path, uploads the local file to Cloudinary.
 * - If an external HTTP(S) URL, uploads/mirrors it to Cloudinary.
 */
export async function ensureMediaOnCloudinary(
  urlOrPath: string,
  options: {
    folder: string;
    resourceType?: 'image' | 'video' | 'raw';
    allowExternalFallback?: boolean;
  }
): Promise<string> {
  const trimmed = (urlOrPath || '').trim();
  if (!trimmed) return '';
  if (isCloudinaryUrl(trimmed)) return trimmed;
  if (isGoogleMapsWebLink(trimmed)) return trimmed;
  if (!isCloudinaryConfigured()) return trimmed;

  // 1. Check if it points to a local file in public/uploads
  const localPath = resolveLocalUploadPath(trimmed);
  if (localPath) {
    const uploaded = await uploadLocalFileToCloudinary(localPath, {
      folder: options.folder,
      resourceType: options.resourceType,
      originalFilename: path.basename(localPath),
    });
    return uploaded.secureUrl;
  }

  // 2. External http(s) URL -> ingest into Cloudinary
  if (trimmed.startsWith('http://') || trimmed.startsWith('https://')) {
    const resourceType =
      options.resourceType || inferCloudinaryResourceType(trimmed);
    const ext = path.extname(trimmed.split('?')[0].split('#')[0]).toLowerCase();
    const uniqueToken = `${Date.now()}-${crypto.randomBytes(6).toString('hex')}`;
    const publicId =
      resourceType === 'raw'
        ? `remote_${uniqueToken}${ext || '.pdf'}`
        : `remote_${uniqueToken}`;

    try {
      const result = await cloudinary.uploader.upload(trimmed, {
        folder: options.folder,
        public_id: publicId,
        resource_type: resourceType,
      });
      return result.secure_url;
    } catch (err: any) {
      if (options.allowExternalFallback) {
        console.warn(
          `[Cloudinary] Could not mirror external URL (${trimmed}): ${err?.message || err}. Keeping original URL.`
        );
        return trimmed;
      }
      throw new Error(
        `Failed to import URL into Cloudinary (${trimmed}): ${err?.message || 'Invalid or unreachable media URL'}`
      );
    }
  }

  return trimmed;
}

/**
 * Parses a Cloudinary delivery URL into { resourceType, publicId } and deletes it.
 * Safe no-op if the URL is not a Cloudinary asset.
 */
export async function deleteFromCloudinaryByUrl(url?: string): Promise<boolean> {
  if (!url || !isCloudinaryUrl(url) || !isCloudinaryConfigured()) return false;

  try {
    const parsed = new URL(url.trim());
    // Example pathname: /dvi8pmk1c/image/upload/v1734345678/leads/projects/prisma/images/photo_123.png
    const match = parsed.pathname.match(
      /^\/[^/]+\/(image|video|raw)\/upload\/(?:v\d+\/)?(.+)$/i
    );
    if (!match) return false;

    const resourceType = match[1].toLowerCase() as 'image' | 'video' | 'raw';
    let publicId = decodeURIComponent(match[2]);

    // For image and video, Cloudinary public_id excludes file extension; for raw, it includes extension
    if (resourceType !== 'raw') {
      publicId = publicId.replace(/\.[^/.]+$/, '');
    }

    const res = await cloudinary.uploader.destroy(publicId, {
      resource_type: resourceType,
      invalidate: true,
    });
    console.log(`[Cloudinary] Destroy (${resourceType}) ${publicId}:`, res?.result);
    return res?.result === 'ok' || res?.result === 'not found';
  } catch (err: any) {
    console.warn(`[Cloudinary] Failed to delete asset (${url}):`, err?.message || err);
    return false;
  }
}
