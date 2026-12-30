import multer from 'multer';

const ALLOWED_MIME_TYPES = new Map([
  // Images
  ['image/jpeg', { mediaType: 'image', ext: '.jpg', maxBytes: 15 * 1024 * 1024 }],
  ['image/png', { mediaType: 'image', ext: '.png', maxBytes: 15 * 1024 * 1024 }],
  ['image/webp', { mediaType: 'image', ext: '.webp', maxBytes: 15 * 1024 * 1024 }],
  ['image/gif', { mediaType: 'image', ext: '.gif', maxBytes: 15 * 1024 * 1024 }],
  // Videos
  ['video/mp4', { mediaType: 'video', ext: '.mp4', maxBytes: 50 * 1024 * 1024 }],
  ['video/webm', { mediaType: 'video', ext: '.webm', maxBytes: 50 * 1024 * 1024 }],
  ['video/quicktime', { mediaType: 'video', ext: '.mov', maxBytes: 50 * 1024 * 1024 }],
  ['video/ogg', { mediaType: 'video', ext: '.ogv', maxBytes: 50 * 1024 * 1024 }],
  // Audio / Voice notes (includes Android MediaRecorder MIME variants)
  ['audio/mpeg', { mediaType: 'audio', ext: '.mp3', maxBytes: 20 * 1024 * 1024 }],
  ['audio/mp4', { mediaType: 'audio', ext: '.m4a', maxBytes: 20 * 1024 * 1024 }],
  ['audio/x-m4a', { mediaType: 'audio', ext: '.m4a', maxBytes: 20 * 1024 * 1024 }],
  ['audio/mp4a-latm', { mediaType: 'audio', ext: '.m4a', maxBytes: 20 * 1024 * 1024 }],
  ['audio/aac', { mediaType: 'audio', ext: '.aac', maxBytes: 20 * 1024 * 1024 }],
  ['audio/ogg', { mediaType: 'audio', ext: '.ogg', maxBytes: 20 * 1024 * 1024 }],
  ['audio/webm', { mediaType: 'audio', ext: '.weba', maxBytes: 20 * 1024 * 1024 }],
  ['audio/wav', { mediaType: 'audio', ext: '.wav', maxBytes: 20 * 1024 * 1024 }],
  ['audio/x-wav', { mediaType: 'audio', ext: '.wav', maxBytes: 20 * 1024 * 1024 }],
  ['audio/3gpp', { mediaType: 'audio', ext: '.3gp', maxBytes: 20 * 1024 * 1024 }],
  ['audio/amr', { mediaType: 'audio', ext: '.amr', maxBytes: 20 * 1024 * 1024 }],
  // Documents
  ['application/pdf', { mediaType: 'file', ext: '.pdf', maxBytes: 20 * 1024 * 1024 }],
  ['text/plain', { mediaType: 'file', ext: '.txt', maxBytes: 5 * 1024 * 1024 }],
]);

const MAX_UPLOAD_BYTES = 50 * 1024 * 1024; // 50 MB hard cap

const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: MAX_UPLOAD_BYTES,
    files: 1,
  },
  fileFilter(_req, file, cb) {
    if (!ALLOWED_MIME_TYPES.has(file.mimetype)) {
      const err = new Error(
        `Unsupported file type (${file.mimetype}). Allowed: images (jpg, png, webp, gif), videos (mp4, webm, mov, ogv), audio (mp3, m4a, ogg, wav, webm), PDF, and TXT.`
      );
      err.statusCode = 400;
      return cb(err, false);
    }
    return cb(null, true);
  },
});

/**
 * Accepts a single media upload from field name `file` (or aliases `media`, `photo`, `video`, `image`).
 */
function uploadSingleMedia(req, res, next) {
  const middleware = upload.fields([
    { name: 'file', maxCount: 1 },
    { name: 'media', maxCount: 1 },
    { name: 'photo', maxCount: 1 },
    { name: 'video', maxCount: 1 },
    { name: 'image', maxCount: 1 },
    { name: 'audio', maxCount: 1 },
    { name: 'voice', maxCount: 1 },
  ]);

  middleware(req, res, (err) => {
    if (err) {
      if (err instanceof multer.MulterError) {
        if (err.code === 'LIMIT_FILE_SIZE') {
          return res.status(413).json({ message: 'File exceeds the 50 MB maximum upload size.' });
        }
        return res.status(400).json({ message: err.message });
      }
      return res.status(err.statusCode || 400).json({ message: err.message || 'Upload failed.' });
    }

    const files = req.files || {};
    const file =
      files.file?.[0] ||
      files.media?.[0] ||
      files.photo?.[0] ||
      files.video?.[0] ||
      files.image?.[0] ||
      files.audio?.[0] ||
      files.voice?.[0] ||
      null;

    if (!file) {
      return res.status(400).json({
        message: 'Please attach a file using the "file" field.',
      });
    }

    const rule = ALLOWED_MIME_TYPES.get(file.mimetype);
    if (rule && file.size > rule.maxBytes) {
      const maxMb = Math.round(rule.maxBytes / (1024 * 1024));
      return res.status(413).json({
        message: `${rule.mediaType.toUpperCase()} files cannot exceed ${maxMb} MB.`,
      });
    }

    req.uploadedFile = file;
    req.uploadedMediaRule = rule;
    return next();
  });
}

export { ALLOWED_MIME_TYPES, MAX_UPLOAD_BYTES, uploadSingleMedia };
export default uploadSingleMedia;
