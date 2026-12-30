import crypto from 'node:crypto';

const ALGORITHM = 'aes-256-gcm';
const IV_LENGTH = 12; // 96-bit IV recommended for GCM
const AUTH_TAG_LENGTH = 16; // 128-bit GCM auth tag
const ENCRYPTED_PREFIX = 'enc:v1:';
const HEX_64_REGEX = /^[0-9a-fA-F]{64}$/;

let warnedFallbackKey = false;

/**
 * Resolves a 32-byte AES-256 key from `MESSAGE_ENCRYPTION_KEY` (preferred)
 * or derives a domain-separated fallback key from `JWT_SECRET`.
 * @returns {Buffer}
 */
function getEncryptionKey() {
  const dedicatedKey = process.env.MESSAGE_ENCRYPTION_KEY?.trim();
  if (dedicatedKey) {
    if (HEX_64_REGEX.test(dedicatedKey)) {
      return Buffer.from(dedicatedKey, 'hex');
    }
    return crypto.createHash('sha256').update(dedicatedKey).digest();
  }

  const jwtSecret = process.env.JWT_SECRET?.trim();
  if (!jwtSecret) {
    throw new Error(
      'MESSAGE_ENCRYPTION_KEY (or JWT_SECRET fallback) environment variable is required.'
    );
  }

  if (!warnedFallbackKey && process.env.NODE_ENV === 'production') {
    warnedFallbackKey = true;
    console.warn(
      'Warning: MESSAGE_ENCRYPTION_KEY is not set; deriving message encryption key from JWT_SECRET.'
    );
  }

  return crypto
    .createHash('sha256')
    .update(`roomtalk:message-encryption:v1:${jwtSecret}`)
    .digest();
}

/**
 * Returns true if the given string already uses our versioned ciphertext format.
 * @param {any} value
 * @returns {boolean}
 */
function isEncrypted(value) {
  return typeof value === 'string' && value.startsWith(ENCRYPTED_PREFIX);
}

/**
 * Encrypts plaintext into `enc:v1:<iv_b64>:<tag_b64>:<cipher_b64>` using AES-256-GCM.
 * Empty strings and already-encrypted strings are returned unchanged.
 * @param {string} plainText
 * @returns {string}
 */
function encryptText(plainText) {
  if (typeof plainText !== 'string' || plainText.length === 0) {
    return plainText || '';
  }
  if (isEncrypted(plainText)) {
    return plainText;
  }

  const key = getEncryptionKey();
  const iv = crypto.randomBytes(IV_LENGTH);
  const cipher = crypto.createCipheriv(ALGORITHM, key, iv, {
    authTagLength: AUTH_TAG_LENGTH,
  });

  const encrypted = Buffer.concat([cipher.update(plainText, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();

  return `${ENCRYPTED_PREFIX}${iv.toString('base64')}:${authTag.toString('base64')}:${encrypted.toString('base64')}`;
}

/**
 * Decrypts a versioned AES-256-GCM ciphertext string back to plaintext.
 * Non-encrypted legacy plaintext strings are returned unchanged (backward compatible).
 * @param {string} value
 * @returns {string}
 */
function decryptText(value) {
  if (typeof value !== 'string' || value.length === 0) {
    return value || '';
  }
  if (!isEncrypted(value)) {
    return value;
  }

  try {
    const rest = value.slice(ENCRYPTED_PREFIX.length);
    const parts = rest.split(':');
    if (parts.length !== 3) {
      return '[Unable to decrypt message]';
    }

    const [ivB64, tagB64, cipherB64] = parts;
    const iv = Buffer.from(ivB64, 'base64');
    const authTag = Buffer.from(tagB64, 'base64');
    const ciphertext = Buffer.from(cipherB64, 'base64');

    if (iv.length !== IV_LENGTH || authTag.length !== AUTH_TAG_LENGTH) {
      return '[Unable to decrypt message]';
    }

    const key = getEncryptionKey();
    const decipher = crypto.createDecipheriv(ALGORITHM, key, iv, {
      authTagLength: AUTH_TAG_LENGTH,
    });
    decipher.setAuthTag(authTag);

    const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    return decrypted.toString('utf8');
  } catch (_err) {
    return '[Unable to decrypt message]';
  }
}

export { ENCRYPTED_PREFIX, isEncrypted, encryptText, decryptText };
