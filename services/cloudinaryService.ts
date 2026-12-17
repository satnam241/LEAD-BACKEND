import { v2 as cloudinary, UploadApiResponse } from 'cloudinary';
import axios from 'axios';
import dotenv from 'dotenv';
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';

function loadEnvFallbackIfNeeded(): void {
  if (
    process.env.CLOUDINARY_CLOUD_NAME &&
    process.env.CLOUDINARY_API_KEY &&
    process.env.CLOUDINARY_API_SECRET
  ) {
    return;
  }
  const candidateEnvPaths = [
    path.resolve(process.cwd(), '.env'),
    path.resolve(__dirname, '..', '.env'),
    path.resolve(__dirname, '..', '..', '.env'),
  ];
  for (const envPath of candidateEnvPaths) {
    if (fs.existsSync(envPath)) {
      dotenv.config({ path: envPath });
      if (
        process.env.CLOUDINARY_CLOUD_NAME &&
        process.env.CLOUDINARY_API_KEY &&
        process.env.CLOUDINARY_API_SECRET
      ) {
        return;
      }
    }
  }
}

function getCloudinaryCredentials(): {
  cloudName: string;
  apiKey: string;
  apiSecret: string;
  baseFolder: string;
} {
  loadEnvFallbackIfNeeded();

  let cloudName = (process.env.CLOUDINARY_CLOUD_NAME || '').trim();
  let apiKey = (process.env.CLOUDINARY_API_KEY || '').trim();
  let apiSecret = (process.env.CLOUDINARY_API_SECRET || '').trim();

  // Also support standard CLOUDINARY_URL=cloudinary://api_key:api_secret@cloud_name
  if ((!cloudName || !apiKey || !apiSecret) && process.env.CLOUDINARY_URL) {
    try {
      const parsed = new URL(process.env.CLOUDINARY_URL.trim());
      cloudName = cloudName || parsed.hostname;
      apiKey = apiKey || decodeURIComponent(parsed.username);
      apiSecret = apiSecret || decodeURIComponent(parsed.password);
    } catch {
      // Ignore malformed CLOUDINARY_URL
    }
  }

  const baseFolder = (
    process.env.CLOUDINARY_FOLDER ||
    process.env.CLOUDINARY_KEY_NAME ||
    'leads'
  ).trim();

  if (cloudName && apiKey && apiSecret) {
    cloudinary.config({
      cloud_name: cloudName,
      api_key: apiKey,
      api_secret: apiSecret,
      secure: true,
    });
  }

  return { cloudName, apiKey, apiSecret, baseFolder };
}

export function isCloudinaryConfigured(): boolean {
  const { cloudName, apiKey, apiSecret } = getCloudinaryCredentials();
  return Boolean(cloudName && apiKey && apiSecret);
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
  const { baseFolder } = getCloudinaryCredentials();
  return `${baseFolder}/projects/${sanitizeFolderSegment(projectSlugOrId)}/${category}`;
}

export function getTemplateCloudinaryFolder(): string {
  const { baseFolder } = getCloudinaryCredentials();
  return `${baseFolder}/templates`;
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

/**
 * Fetches a PDF buffer from local uploads or Cloudinary (with signed URL fallback
 * if direct delivery is blocked for raw/pdf assets).
 */
export async function fetchPdfBufferFromMediaUrl(rawUrl: string): Promise<Buffer> {
  const cleanUrl = rawUrl.trim();
  const localPath = resolveLocalUploadPath(cleanUrl);
  if (localPath) {
    return fs.readFileSync(localPath);
  }

  if (!isCloudinaryUrl(cleanUrl)) {
    throw new Error('Only Cloudinary or local upload PDFs are allowed for inline preview');
  }

  try {
    const directRes = await axios.get(cleanUrl, {
      responseType: 'arraybuffer',
      timeout: 30000,
      maxContentLength: 50 * 1024 * 1024,
    });
    if (directRes.data && directRes.data.byteLength > 0) {
      return Buffer.from(directRes.data);
    }
  } catch (directErr: any) {
    // Fallback to signed Cloudinary download URL if direct PDF/raw delivery is restricted
    if (isCloudinaryConfigured()) {
      const parsed = new URL(cleanUrl);
      const match = parsed.pathname.match(/^\/[^/]+\/(image|video|raw)\/upload\/(?:v\d+\/)?(.+)$/i);
      if (match) {
        const resourceType = match[1].toLowerCase() as 'image' | 'video' | 'raw';
        let publicId = decodeURIComponent(match[2]);
        if (resourceType !== 'raw') {
          publicId = publicId.replace(/\.[^/.]+$/, '');
        }
        const format = resourceType === 'raw' ? '' : 'pdf';
        const signedUrl = cloudinary.utils.private_download_url(publicId, format, {
          resource_type: resourceType,
          type: 'upload',
          expires_at: Math.floor(Date.now() / 1000) + 300,
        });
        const signedRes = await axios.get(signedUrl, {
          responseType: 'arraybuffer',
          timeout: 30000,
          maxContentLength: 50 * 1024 * 1024,
        });
        if (signedRes.data && signedRes.data.byteLength > 0) {
          return Buffer.from(signedRes.data);
        }
      }
    }
    throw directErr;
  }

  throw new Error('Empty PDF response received');
}
