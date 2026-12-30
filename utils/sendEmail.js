import crypto from 'node:crypto';

const BREVO_API_URL = 'https://api.brevo.com/v3/smtp/email';
const OTP_EXPIRY_DEFAULT_MINUTES = 10;

/**
 * Generates a cryptographically secure 6-digit numeric OTP string.
 * @returns {string}
 */
function generateOtp() {
  return crypto.randomInt(100000, 1000000).toString();
}

/**
 * Hashes a secret value (OTP or refresh token) with SHA-256 before storing in MongoDB.
 * @param {string} value
 * @returns {string}
 */
function hashValue(value) {
  return crypto.createHash('sha256').update(String(value).trim()).digest('hex');
}

/**
 * Timing-safe comparison of two hex hash strings.
 * @param {string} a
 * @param {string} b
 * @returns {boolean}
 */
function hashesMatch(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) {
    return false;
  }
  return crypto.timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex'));
}

/**
 * Verifies a plaintext OTP against a stored SHA-256 hex hash in constant time.
 * @param {string} otp
 * @param {string} storedHash
 * @returns {boolean}
 */
function verifyOtpHash(otp, storedHash) {
  if (!otp || !storedHash) return false;
  return hashesMatch(hashValue(otp), storedHash);
}

/**
 * Returns configured OTP expiration window in minutes.
 * @returns {number}
 */
function getOtpExpiryMinutes() {
  const parsed = Number.parseInt(process.env.OTP_EXPIRES_MINUTES, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : OTP_EXPIRY_DEFAULT_MINUTES;
}

/**
 * Sends a transactional email through Brevo's HTTP API (v3/smtp/email).
 * Uses Node's native fetch — works reliably on cloud hosts (e.g. Render) where SMTP ports are blocked.
 * @param {{ to: string, toName?: string, subject: string, htmlContent: string, textContent: string }} params
 * @returns {Promise<{ messageId?: string }>}
 */
async function sendEmail({ to, toName, subject, htmlContent, textContent }) {
  const apiKey = process.env.BREVO_API_KEY?.trim();
  const senderEmail = process.env.EMAIL_FROM?.trim();
  const senderName = process.env.EMAIL_FROM_NAME?.trim() || 'BoomChat';

  if (!apiKey) {
    throw new Error('BREVO_API_KEY environment variable is not configured.');
  }
  if (!senderEmail) {
    throw new Error('EMAIL_FROM environment variable is not configured.');
  }

  const payload = {
    sender: {
      name: senderName,
      email: senderEmail,
    },
    to: [
      {
        email: to,
        ...(toName ? { name: toName } : {}),
      },
    ],
    subject,
    htmlContent,
    textContent,
  };

  const response = await fetch(BREVO_API_URL, {
    method: 'POST',
    headers: {
      'api-key': apiKey,
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify(payload),
  });

  if (!response.ok) {
    let detail = `Brevo API error (${response.status})`;
    try {
      const errorBody = await response.json();
      if (errorBody?.message) {
        detail = `${detail}: ${errorBody.message}`;
      }
    } catch (_err) {
      // Ignore JSON parse failure on error body
    }
    const err = new Error(detail);
    err.statusCode = 502;
    throw err;
  }

  try {
    return await response.json();
  } catch (_err) {
    return {};
  }
}

function escapeHtml(value) {
  return String(value || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function buildOtpTemplate({ recipientName, otp, purpose, ttl }) {
  const safeName = escapeHtml(recipientName);
  const safeOtp = escapeHtml(otp);
  const isReset = purpose === 'forgot_password';

  const subject = isReset
    ? `BoomChat Password Reset Code: ${otp}`
    : `Verify Your BoomChat Email: ${otp}`;
  const heading = isReset ? 'Reset your password' : 'Verify your email address';
  const intro = isReset
    ? 'We received a request to reset your BoomChat account password. Use the one-time code below to continue:'
    : 'Welcome to BoomChat! Use the one-time verification code below to confirm your email address and activate your account:';
  const ignoreNote = isReset
    ? 'If you did not request a password reset, you can safely ignore this email. Your password will remain unchanged.'
    : 'If you did not create a BoomChat account, you can safely ignore this email.';

  const textContent = [
    `Hi ${recipientName},`,
    '',
    intro,
    '',
    `Your OTP code: ${otp}`,
    `This code expires in ${ttl} minutes.`,
    '',
    ignoreNote,
    '',
    '— The BoomChat Team',
  ].join('\n');

  const htmlContent = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <title>${escapeHtml(subject)}</title>
</head>
<body style="margin:0;padding:0;background-color:#f4f4f5;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#18181b;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="padding:32px 16px;">
    <tr>
      <td align="center">
        <table role="presentation" width="100%" style="max-width:480px;background-color:#ffffff;border-radius:12px;padding:32px;box-shadow:0 1px 3px rgba(0,0,0,0.08);">
          <tr>
            <td>
              <div style="font-size:20px;font-weight:700;color:#4f46e5;margin-bottom:20px;">BoomChat</div>
              <h1 style="font-size:22px;margin:0 0 12px;color:#111827;">${heading}</h1>
              <p style="font-size:15px;line-height:1.6;margin:0 0 16px;color:#3f3f46;">Hi ${safeName},</p>
              <p style="font-size:15px;line-height:1.6;margin:0 0 24px;color:#3f3f46;">${intro}</p>
              <div style="background-color:#eef2ff;border:1px solid #c7d2fe;border-radius:10px;padding:18px;text-align:center;margin:0 0 24px;">
                <span style="font-size:32px;font-weight:700;letter-spacing:8px;color:#3730a3;font-family:monospace;">${safeOtp}</span>
              </div>
              <p style="font-size:14px;line-height:1.5;margin:0 0 12px;color:#52525b;">
                This code will expire in <strong>${ttl} minutes</strong>. Do not share this code with anyone.
              </p>
              <p style="font-size:13px;line-height:1.5;margin:0;color:#71717a;">${ignoreNote}</p>
              <hr style="border:none;border-top:1px solid #e4e4e7;margin:24px 0 16px;" />
              <p style="font-size:12px;margin:0;color:#a1a1aa;">Sent by BoomChat</p>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;

  return { subject, htmlContent, textContent };
}

/**
 * Sends a 6-digit OTP email for email verification (or password reset if purpose='forgot_password').
 * @param {{ to: string, name?: string, username?: string, otp: string, purpose?: 'verify_email' | 'forgot_password', expiresMinutes?: number }} params
 */
async function sendOtpEmail({
  to,
  name,
  username,
  otp,
  purpose = 'verify_email',
  expiresMinutes,
}) {
  const recipientName = name || username || 'there';
  const ttl = expiresMinutes || getOtpExpiryMinutes();
  const { subject, htmlContent, textContent } = buildOtpTemplate({
    recipientName,
    otp,
    purpose,
    ttl,
  });

  return sendEmail({ to, toName: recipientName, subject, htmlContent, textContent });
}

/**
 * Sends a 6-digit password reset OTP email.
 * @param {{ to: string, name?: string, username?: string, otp: string, expiresMinutes?: number }} params
 */
async function sendPasswordResetOtpEmail({ to, name, username, otp, expiresMinutes }) {
  return sendOtpEmail({
    to,
    name,
    username,
    otp,
    purpose: 'forgot_password',
    expiresMinutes,
  });
}

export {
  generateOtp,
  hashValue,
  hashesMatch,
  hashValue as hashOtp,
  verifyOtpHash,
  getOtpExpiryMinutes,
  sendEmail,
  sendOtpEmail,
  sendPasswordResetOtpEmail,
};
