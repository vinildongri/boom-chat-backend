import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const UPLOADS_DIR = path.resolve(__dirname, '..', 'uploads');

function isCloudinaryConfigured() {
  return Boolean(
    process.env.CLOUDINARY_CLOUD_NAME?.trim() &&
      process.env.CLOUDINARY_API_KEY?.trim() &&
      process.env.CLOUDINARY_API_SECRET?.trim()
  );
}

function getCloudinaryResourceType(mediaType) {
  if (mediaType === 'image') return 'image';
  if (mediaType === 'video' || mediaType === 'audio') return 'video'; // Cloudinary serves audio under 'video'
  return 'raw';
}

function sanitizeFileName(name) {
  return String(name || 'file')
    .replace(/[^\w.\- ]+/g, '_')
    .trim()
    .slice(0, 120) || 'file';
}

/**
 * Uploads a buffer to Cloudinary using its signed HTTP REST API (zero extra SDK dependencies).
 */
async function uploadToCloudinary(file, mediaType) {
  const cloudName = process.env.CLOUDINARY_CLOUD_NAME.trim();
  const apiKey = process.env.CLOUDINARY_API_KEY.trim();
  const apiSecret = process.env.CLOUDINARY_API_SECRET.trim();
  const folder = process.env.CLOUDINARY_FOLDER?.trim() || 'boomchat/media';
  const resourceType = getCloudinaryResourceType(mediaType);
  const timestamp = Math.floor(Date.now() / 1000);

  const signBase = `folder=${folder}&timestamp=${timestamp}${apiSecret}`;
  const signature = crypto.createHash('sha1').update(signBase).digest('hex');

  const form = new FormData();
  const blob = new Blob([file.buffer], { type: file.mimetype });
  form.append('file', blob, sanitizeFileName(file.originalname));
  form.append('api_key', apiKey);
  form.append('timestamp', String(timestamp));
  form.append('folder', folder);
  form.append('signature', signature);

  const response = await fetch(
    `https://api.cloudinary.com/v1_1/${encodeURIComponent(cloudName)}/${resourceType}/upload`,
    { method: 'POST', body: form }
  );

  if (!response.ok) {
    let detail = `Cloudinary upload failed (${response.status})`;
    try {
      const body = await response.json();
      if (body?.error?.message) detail = `${detail}: ${body.error.message}`;
    } catch (_err) {
      // Ignore parse error
    }
    const err = new Error(detail);
    err.statusCode = 502;
    throw err;
  }

  const data = await response.json();
  return {
    url: data.secure_url || data.url,
    publicId: data.public_id || '',
    storage: 'cloudinary',
    mimeType: file.mimetype,
    fileName: sanitizeFileName(file.originalname),
    fileSize: file.size,
    width: data.width || null,
    height: data.height || null,
    duration: data.duration || null,
  };
}

/**
 * Saves a buffer safely to the local `/uploads` directory with a random UUID filename.
 */
async function uploadToLocalDisk(file, ext, req) {
  await fs.mkdir(UPLOADS_DIR, { recursive: true });
  const safeName = `${crypto.randomUUID()}${ext}`;
  const targetPath = path.join(UPLOADS_DIR, safeName);
  await fs.writeFile(targetPath, file.buffer);

  const relativeUrl = `/uploads/${safeName}`;
  const origin = req ? `${req.protocol}://${req.get('host')}` : '';

  return {
    url: origin ? `${origin}${relativeUrl}` : relativeUrl,
    publicId: safeName,
    storage: 'local',
    mimeType: file.mimetype,
    fileName: sanitizeFileName(file.originalname),
    fileSize: file.size,
    width: null,
    height: null,
    duration: null,
  };
}

/**
 * Uploads chat media to Cloudinary (if configured) or falls back to local disk `/uploads`.
 */
async function saveUploadedMedia(file, mediaRule, req) {
  if (isCloudinaryConfigured()) {
    return uploadToCloudinary(file, mediaRule.mediaType);
  }
  return uploadToLocalDisk(file, mediaRule.ext, req);
}

/**
 * Best-effort cleanup of deleted media files (for "delete for everyone").
 */
async function deleteUploadedMedia(media, msgType = 'image') {
  if (!media || !media.publicId) return;

  try {
    if (media.storage === 'local') {
      const safeBase = path.basename(media.publicId);
      await fs.unlink(path.join(UPLOADS_DIR, safeBase)).catch(() => {});
      return;
    }

    if (media.storage === 'cloudinary' && isCloudinaryConfigured()) {
      const cloudName = process.env.CLOUDINARY_CLOUD_NAME.trim();
      const apiKey = process.env.CLOUDINARY_API_KEY.trim();
      const apiSecret = process.env.CLOUDINARY_API_SECRET.trim();
      const resourceType = getCloudinaryResourceType(msgType);
      const timestamp = Math.floor(Date.now() / 1000);
      const signBase = `public_id=${media.publicId}&timestamp=${timestamp}${apiSecret}`;
      const signature = crypto.createHash('sha1').update(signBase).digest('hex');

      const form = new FormData();
      form.append('public_id', media.publicId);
      form.append('api_key', apiKey);
      form.append('timestamp', String(timestamp));
      form.append('signature', signature);

      await fetch(
        `https://api.cloudinary.com/v1_1/${encodeURIComponent(cloudName)}/${resourceType}/destroy`,
        { method: 'POST', body: form }
      ).catch(() => {});
    }
  } catch (_err) {
    // Non-fatal cleanup
  }
}

export { UPLOADS_DIR, isCloudinaryConfigured, saveUploadedMedia, deleteUploadedMedia };
