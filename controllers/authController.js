import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import User from '../models/User.js';
import Message from '../models/Message.js';
import {
  generateOtp,
  hashValue,
  hashesMatch,
  getOtpExpiryMinutes,
  sendOtpEmail,
  sendPasswordResetOtpEmail,
} from '../utils/sendEmail.js';

const AVATAR_COLORS = [
  '#4F46E5', // Indigo
  '#0EA5E9', // Sky
  '#10B981', // Emerald
  '#F59E0B', // Amber
  '#EF4444', // Red
  '#8B5CF6', // Violet
  '#EC4899', // Pink
  '#14B8A6', // Teal
  '#F97316', // Orange
  '#6366F1', // Periwinkle
];

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const OTP_REGEX = /^\d{6}$/;
const SALT_ROUNDS = 10;
const MAX_OTP_ATTEMPTS = 5;
const OTP_RESEND_COOLDOWN_MS = 60 * 1000; // 60 seconds
const REFRESH_COOKIE_NAME = 'refreshToken';
const REFRESH_COOKIE_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000; // 7 days

const getRefreshSecret = () =>
  process.env.JWT_REFRESH_SECRET || `${process.env.JWT_SECRET}_refresh`;

const getRefreshCookieOptions = () => {
  const isProd = process.env.NODE_ENV === 'production';
  return {
    httpOnly: true,
    secure: isProd,
    // Cross-site frontend <-> backend requires SameSite=None with Secure in production
    sameSite: isProd ? 'none' : 'lax',
    path: '/api/v1/auth',
    maxAge: REFRESH_COOKIE_MAX_AGE_MS,
  };
};

const getClearRefreshCookieOptions = () => {
  const { maxAge: _unused, ...options } = getRefreshCookieOptions();
  return options;
};

function pickRandomAvatarColor() {
  return AVATAR_COLORS[Math.floor(Math.random() * AVATAR_COLORS.length)];
}

function formatUserResponse(user) {
  return {
    id: (user._id || user.id).toString(),
    username: user.username,
    email: user.email,
    avatarColor: user.avatarColor,
    bio: user.bio || '',
    isEmailVerified: user.isEmailVerified !== false,
    isPrivateAccount: Boolean(user.isPrivateAccount),
    isOnline: Boolean(user.isOnline),
    lastSeen: user.lastSeen || null,
  };
}

/**
 * Simple password validation (no uppercase/lowercase/number/special complexity rules).
 * @param {any} password
 * @returns {string | null} Error message or null if valid
 */
function validateSimplePassword(password, label = 'Password') {
  if (typeof password !== 'string' || !password) {
    return `${label} is required.`;
  }
  if (password.length < 6) {
    return `${label} must be at least 6 characters long.`;
  }
  return null;
}

/**
 * Reads a cookie value from `req.cookies` (if cookie-parser is mounted) or parses `req.headers.cookie`.
 */
function getCookieValue(req, name) {
  if (req.cookies && typeof req.cookies[name] === 'string') {
    return req.cookies[name];
  }
  const cookieHeader = req.headers?.cookie;
  if (!cookieHeader || typeof cookieHeader !== 'string') {
    return null;
  }
  const parts = cookieHeader.split(';');
  for (const part of parts) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    if (key === name) {
      return decodeURIComponent(part.slice(idx + 1).trim());
    }
  }
  return null;
}

/**
 * Generate a short-lived signed access JWT.
 */
function generateAccessToken(userId) {
  const secret = process.env.JWT_SECRET;
  if (!secret) {
    throw new Error('JWT_SECRET environment variable is not configured.');
  }
  return jwt.sign({ id: userId.toString(), type: 'access' }, secret, {
    expiresIn: process.env.JWT_EXPIRES_IN || '15m',
  });
}

/**
 * Generate a signed refresh JWT with a unique jti so every rotation is distinct.
 */
function generateRefreshToken(userId) {
  return jwt.sign(
    { id: userId.toString(), type: 'refresh', jti: crypto.randomUUID() },
    getRefreshSecret(),
    {
      expiresIn: process.env.JWT_REFRESH_EXPIRES_IN || '7d',
    }
  );
}

/**
 * Issue a new access token + rotated HttpOnly refresh cookie and persist its hash.
 */
async function issueAuthSession(user, res) {
  const accessToken = generateAccessToken(user._id || user.id);
  const refreshToken = generateRefreshToken(user._id || user.id);

  user.refreshTokenHash = hashValue(refreshToken);
  await user.save();

  if (typeof res.cookie === 'function') {
    res.cookie(REFRESH_COOKIE_NAME, refreshToken, getRefreshCookieOptions());
  }

  return accessToken;
}

/**
 * Generates a unique lowercase username from an email address if username is omitted.
 */
async function generateUniqueUsername(email) {
  const emailPrefix = email.split('@')[0] || 'user';
  let baseUsername = emailPrefix
    .toLowerCase()
    .replace(/[^a-z0-9._]/g, '')
    .replace(/[._]{2,}/g, '.')
    .replace(/^[._]+|[._]+$/g, '');

  if (baseUsername.length < 2) {
    baseUsername = `${baseUsername || 'user'}user`.slice(0, 24);
  }
  baseUsername = baseUsername.slice(0, 24).replace(/[._]+$/, '') || 'user';

  let candidate = baseUsername;
  let counter = 1;

  while (await User.exists({ username: candidate })) {
    const suffix = String(counter);
    candidate = `${baseUsername.slice(0, 30 - suffix.length)}${suffix}`;
    counter += 1;
  }

  return candidate;
}

function getCooldownRemainingSeconds(lastSentAt) {
  if (!lastSentAt) return 0;
  const elapsed = Date.now() - new Date(lastSentAt).getTime();
  if (elapsed >= OTP_RESEND_COOLDOWN_MS) return 0;
  return Math.ceil((OTP_RESEND_COOLDOWN_MS - elapsed) / 1000);
}

function checkStoredOtp({ user, otp, hashField, expiresField, attemptsField }) {
  const storedHash = user[hashField];
  const expiresAt = user[expiresField];
  const attempts = user[attemptsField] || 0;

  if (!storedHash || !expiresAt) {
    return {
      ok: false,
      status: 400,
      message: 'No active OTP found. Please request a new code.',
      shouldSave: false,
    };
  }

  if (new Date(expiresAt).getTime() < Date.now()) {
    user[hashField] = null;
    user[expiresField] = null;
    user[attemptsField] = 0;
    return {
      ok: false,
      status: 400,
      message: 'OTP has expired. Please request a new code.',
      shouldSave: true,
    };
  }

  if (attempts >= MAX_OTP_ATTEMPTS) {
    user[hashField] = null;
    user[expiresField] = null;
    user[attemptsField] = 0;
    return {
      ok: false,
      status: 429,
      message: 'Too many invalid OTP attempts. Please request a new code.',
      shouldSave: true,
    };
  }

  if (!hashesMatch(hashValue(otp), storedHash)) {
    user[attemptsField] = attempts + 1;
    const remaining = MAX_OTP_ATTEMPTS - user[attemptsField];
    if (remaining <= 0) {
      user[hashField] = null;
      user[expiresField] = null;
      user[attemptsField] = 0;
      return {
        ok: false,
        status: 429,
        message: 'Too many invalid OTP attempts. Please request a new code.',
        shouldSave: true,
      };
    }
    return {
      ok: false,
      status: 400,
      message: `Invalid OTP. ${remaining} attempt${remaining === 1 ? '' : 's'} remaining.`,
      shouldSave: true,
    };
  }

  return { ok: true };
}

/**
 * @desc    Register a new user and send a 6-digit verification OTP to their email
 * @route   POST /api/v1/auth/signup  (alias: POST /api/v1/auth/register)
 * @access  Public
 */
async function signup(req, res, next) {
  let createdUserId = null;

  try {
    const rawUsername = typeof req.body?.username === 'string' ? req.body.username.trim() : '';
    const rawEmail = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
    const password = req.body?.password;

    if (!rawEmail || !password) {
      return res.status(400).json({
        message: 'Email and password are required.',
      });
    }

    if (!EMAIL_REGEX.test(rawEmail)) {
      return res.status(400).json({
        message: 'Please provide a valid email address.',
      });
    }

    const passwordError = validateSimplePassword(password, 'Password');
    if (passwordError) {
      return res.status(400).json({ message: passwordError });
    }

    const existingEmail = await User.findOne({ email: rawEmail }).select('_id isEmailVerified');
    if (existingEmail) {
      const msg = existingEmail.isEmailVerified
        ? 'Email is already registered.'
        : 'An account with this email already exists but is not verified. Please verify using the OTP or request a new one.';
      return res.status(409).json({ message: msg });
    }

    let finalUsername;
    if (rawUsername) {
      if (rawUsername.length < 2 || rawUsername.length > 30) {
        return res.status(400).json({
          message: 'Username must be between 2 and 30 characters.',
        });
      }
      const existingUsername = await User.findOne({ username: rawUsername }).select('_id');
      if (existingUsername) {
        return res.status(409).json({ message: 'Username is already taken.' });
      }
      finalUsername = rawUsername;
    } else {
      finalUsername = await generateUniqueUsername(rawEmail);
    }

    const passwordHash = await bcrypt.hash(password, SALT_ROUNDS);
    const avatarColor = pickRandomAvatarColor();
    const otp = generateOtp();
    const otpExpiresMinutes = getOtpExpiryMinutes();
    const now = new Date();

    const user = await User.create({
      username: finalUsername,
      email: rawEmail,
      passwordHash,
      avatarColor,
      isEmailVerified: false,
      otp: hashValue(otp),
      otpExpires: new Date(now.getTime() + otpExpiresMinutes * 60 * 1000),
      emailOtpAttempts: 0,
      emailOtpLastSentAt: now,
    });
    createdUserId = user._id;

    try {
      await sendOtpEmail({
        to: user.email,
        name: user.username,
        otp,
        purpose: 'verify_email',
        expiresMinutes: otpExpiresMinutes,
      });
    } catch (emailErr) {
      // Roll back the unverified user if sending the OTP email failed
      await User.findByIdAndDelete(createdUserId).catch(() => {});
      createdUserId = null;
      console.error('Brevo verification email failed during signup:', emailErr.message);
      return res.status(502).json({
        message: 'Could not send verification OTP email. Please check email configuration and try again.',
      });
    }

    return res.status(201).json({
      message: `Account created. A 6-digit verification OTP has been sent to your email. It expires in ${otpExpiresMinutes} minutes.`,
      email: user.email,
      requiresVerification: true,
      user: formatUserResponse(user),
    });
  } catch (err) {
    if (createdUserId) {
      await User.findByIdAndDelete(createdUserId).catch(() => {});
    }
    if (err && err.code === 11000) {
      const duplicateField = Object.keys(err.keyPattern || {})[0];
      if (duplicateField === 'email') {
        return res.status(409).json({ message: 'Email is already registered.' });
      }
      if (duplicateField === 'username') {
        return res.status(409).json({ message: 'Username is already taken.' });
      }
      return res.status(409).json({ message: 'Email or username is already registered.' });
    }
    return next(err);
  }
}

/**
 * @desc    Verify signup OTP, activate account, and issue access JWT + refresh cookie
 * @route   POST /api/v1/auth/verify-otp  (alias: POST /api/v1/auth/verify-email)
 * @access  Public
 */
async function verifyOtp(req, res, next) {
  try {
    const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
    const otp =
      req.body?.otp !== undefined && req.body?.otp !== null ? String(req.body.otp).trim() : '';

    if (!email || !EMAIL_REGEX.test(email)) {
      return res.status(400).json({ message: 'Please provide a valid email address.' });
    }

    if (!OTP_REGEX.test(otp)) {
      return res.status(400).json({ message: 'OTP must be a 6-digit number.' });
    }

    const user = await User.findOne({ email }).select(
      '+otp +otpExpires +emailOtpAttempts +emailOtpLastSentAt +refreshTokenHash'
    );

    if (!user) {
      return res.status(404).json({ message: 'No account found with this email.' });
    }

    if (user.isEmailVerified === true) {
      return res.status(400).json({
        message: 'Account is already verified. Please log in.',
      });
    }

    const check = checkStoredOtp({
      user,
      otp,
      hashField: 'otp',
      expiresField: 'otpExpires',
      attemptsField: 'emailOtpAttempts',
    });

    if (!check.ok) {
      if (check.shouldSave) {
        await user.save();
      }
      return res.status(check.status).json({ message: check.message });
    }

    user.isEmailVerified = true;
    user.otp = null;
    user.otpExpires = null;
    user.emailOtpAttempts = 0;
    user.emailOtpLastSentAt = null;

    const token = await issueAuthSession(user, res);

    return res.status(200).json({
      message: 'Email verified successfully.',
      token,
      user: formatUserResponse(user),
    });
  } catch (err) {
    return next(err);
  }
}

/**
 * @desc    Resend a fresh 6-digit verification OTP to an unverified user's email
 * @route   POST /api/v1/auth/resend-otp  (alias: POST /api/v1/auth/resend-verification-otp)
 * @access  Public
 */
async function resendOtp(req, res, next) {
  try {
    const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';

    if (!email || !EMAIL_REGEX.test(email)) {
      return res.status(400).json({ message: 'Please provide a valid email address.' });
    }

    const user = await User.findOne({ email }).select(
      '+otp +otpExpires +emailOtpAttempts +emailOtpLastSentAt'
    );

    if (!user) {
      return res.status(404).json({ message: 'No account found with this email.' });
    }

    if (user.isEmailVerified === true) {
      return res.status(400).json({
        message: 'Account is already verified. Please log in.',
      });
    }

    const retryAfter = getCooldownRemainingSeconds(user.emailOtpLastSentAt);
    if (retryAfter > 0) {
      return res.status(429).json({
        message: `Please wait ${retryAfter} seconds before requesting a new OTP.`,
        retryAfterSeconds: retryAfter,
      });
    }

    const otp = generateOtp();
    const otpExpiresMinutes = getOtpExpiryMinutes();
    const now = new Date();
    const previousState = {
      otp: user.otp,
      otpExpires: user.otpExpires,
      attempts: user.emailOtpAttempts,
      lastSentAt: user.emailOtpLastSentAt,
    };

    user.otp = hashValue(otp);
    user.otpExpires = new Date(now.getTime() + otpExpiresMinutes * 60 * 1000);
    user.emailOtpAttempts = 0;
    user.emailOtpLastSentAt = now;
    await user.save();

    try {
      await sendOtpEmail({
        to: user.email,
        name: user.username,
        otp,
        purpose: 'verify_email',
        expiresMinutes: otpExpiresMinutes,
      });
    } catch (emailErr) {
      user.otp = previousState.otp;
      user.otpExpires = previousState.otpExpires;
      user.emailOtpAttempts = previousState.attempts;
      user.emailOtpLastSentAt = previousState.lastSentAt;
      await user.save().catch(() => {});
      console.error('Brevo resend OTP failed:', emailErr.message);
      return res.status(502).json({
        message: 'Could not send verification OTP email. Please try again later.',
      });
    }

    return res.status(200).json({
      message: `A new 6-digit OTP has been sent to your email. It expires in ${otpExpiresMinutes} minutes.`,
      email: user.email,
    });
  } catch (err) {
    return next(err);
  }
}

/**
 * @desc    Authenticate user (via `identifier` or `email`) and issue access JWT + rotating HttpOnly refresh cookie
 * @route   POST /api/v1/auth/login
 * @access  Public
 */
async function login(req, res, next) {
  try {
    const rawIdentifier =
      typeof req.body?.identifier === 'string' && req.body.identifier.trim()
        ? req.body.identifier.trim()
        : typeof req.body?.email === 'string'
          ? req.body.email.trim()
          : '';
    const password = typeof req.body?.password === 'string' ? req.body.password : '';

    if (!rawIdentifier || !password) {
      return res.status(400).json({
        message: 'Email or username (identifier) and password are required.',
      });
    }

    const user = await User.findOne({
      $or: [{ email: rawIdentifier.toLowerCase() }, { username: rawIdentifier }],
    }).select('+refreshTokenHash');

    if (!user) {
      return res.status(401).json({
        message: 'Invalid credentials.',
      });
    }

    const isPasswordValid = await bcrypt.compare(password, user.passwordHash);
    if (!isPasswordValid) {
      return res.status(401).json({
        message: 'Invalid credentials.',
      });
    }

    if (user.isEmailVerified === false) {
      return res.status(403).json({
        message: 'Please verify your email with the OTP before logging in.',
        requiresVerification: true,
        email: user.email,
      });
    }

    const token = await issueAuthSession(user, res);

    return res.status(200).json({
      token,
      user: formatUserResponse(user),
    });
  } catch (err) {
    return next(err);
  }
}

/**
 * @desc    Rotate HttpOnly refresh token cookie and return a new access JWT
 * @route   POST /api/v1/auth/refresh
 * @access  Public (requires valid refreshToken cookie)
 */
async function refreshSession(req, res, next) {
  try {
    const incomingToken = getCookieValue(req, REFRESH_COOKIE_NAME);

    if (!incomingToken) {
      return res.status(401).json({
        message: 'Refresh token missing. Please log in again.',
      });
    }

    let decoded;
    try {
      decoded = jwt.verify(incomingToken, getRefreshSecret());
    } catch (_err) {
      if (typeof res.clearCookie === 'function') {
        res.clearCookie(REFRESH_COOKIE_NAME, getClearRefreshCookieOptions());
      }
      return res.status(401).json({
        message: 'Invalid or expired refresh token. Please log in again.',
      });
    }

    if (decoded.type !== 'refresh' || !decoded.id) {
      if (typeof res.clearCookie === 'function') {
        res.clearCookie(REFRESH_COOKIE_NAME, getClearRefreshCookieOptions());
      }
      return res.status(401).json({
        message: 'Invalid refresh token.',
      });
    }

    const user = await User.findById(decoded.id).select('+refreshTokenHash');
    if (!user || !user.refreshTokenHash) {
      if (typeof res.clearCookie === 'function') {
        res.clearCookie(REFRESH_COOKIE_NAME, getClearRefreshCookieOptions());
      }
      return res.status(401).json({
        message: 'Session expired. Please log in again.',
      });
    }

    // Reuse detection: if cookie doesn't match the latest stored hash, revoke session
    if (!hashesMatch(hashValue(incomingToken), user.refreshTokenHash)) {
      user.refreshTokenHash = null;
      await user.save();
      if (typeof res.clearCookie === 'function') {
        res.clearCookie(REFRESH_COOKIE_NAME, getClearRefreshCookieOptions());
      }
      return res.status(401).json({
        message: 'Refresh token has been revoked. Please log in again.',
      });
    }

    const token = await issueAuthSession(user, res);

    return res.status(200).json({
      token,
      user: formatUserResponse(user),
    });
  } catch (err) {
    return next(err);
  }
}

/**
 * @desc    Log out user, revoke stored refresh token hash, and clear cookie
 * @route   POST /api/v1/auth/logout
 * @access  Public
 */
async function logout(req, res, next) {
  try {
    const incomingToken = getCookieValue(req, REFRESH_COOKIE_NAME);

    if (incomingToken) {
      try {
        const decoded = jwt.verify(incomingToken, getRefreshSecret());
        if (decoded?.id) {
          await User.findByIdAndUpdate(decoded.id, {
            $set: { refreshTokenHash: null },
          });
        }
      } catch (_err) {
        // Ignore invalid/expired token on logout — still clear cookie below
      }
    }

    if (typeof res.clearCookie === 'function') {
      res.clearCookie(REFRESH_COOKIE_NAME, getClearRefreshCookieOptions());
    }

    return res.status(200).json({
      message: 'Logged out successfully.',
    });
  } catch (err) {
    return next(err);
  }
}

/**
 * @desc    Send a 6-digit password reset OTP to the user's email
 * @route   POST /api/v1/auth/forgot-password
 * @access  Public
 */
async function forgotPassword(req, res, next) {
  try {
    const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';

    if (!email || !EMAIL_REGEX.test(email)) {
      return res.status(400).json({ message: 'Please provide a valid email address.' });
    }

    const otpExpiresMinutes = getOtpExpiryMinutes();
    const genericResponse = {
      message: `If an account with that email exists, a 6-digit password reset OTP has been sent. It expires in ${otpExpiresMinutes} minutes.`,
    };

    const user = await User.findOne({ email }).select(
      '+resetOtp +resetOtpExpires +resetOtpAttempts +resetOtpLastSentAt'
    );

    if (!user) {
      return res.status(200).json(genericResponse);
    }

    const retryAfter = getCooldownRemainingSeconds(user.resetOtpLastSentAt);
    if (retryAfter > 0) {
      return res.status(429).json({
        message: `Please wait ${retryAfter} seconds before requesting another reset OTP.`,
        retryAfterSeconds: retryAfter,
      });
    }

    const otp = generateOtp();
    const now = new Date();
    const previousState = {
      resetOtp: user.resetOtp,
      resetOtpExpires: user.resetOtpExpires,
      attempts: user.resetOtpAttempts,
      lastSentAt: user.resetOtpLastSentAt,
    };

    user.resetOtp = hashValue(otp);
    user.resetOtpExpires = new Date(now.getTime() + otpExpiresMinutes * 60 * 1000);
    user.resetOtpAttempts = 0;
    user.resetOtpLastSentAt = now;
    await user.save();

    try {
      await sendPasswordResetOtpEmail({
        to: user.email,
        name: user.username,
        otp,
        expiresMinutes: otpExpiresMinutes,
      });
    } catch (emailErr) {
      user.resetOtp = previousState.resetOtp;
      user.resetOtpExpires = previousState.resetOtpExpires;
      user.resetOtpAttempts = previousState.attempts;
      user.resetOtpLastSentAt = previousState.lastSentAt;
      await user.save().catch(() => {});
      console.error('Brevo forgot-password email failed:', emailErr.message);
      return res.status(502).json({
        message: 'Could not send password reset email. Please try again later.',
      });
    }

    return res.status(200).json(genericResponse);
  } catch (err) {
    return next(err);
  }
}

/**
 * @desc    Validate a password reset OTP without consuming it
 * @route   POST /api/v1/auth/verify-reset-otp
 * @access  Public
 */
async function verifyResetOtp(req, res, next) {
  try {
    const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
    const otp =
      req.body?.otp !== undefined && req.body?.otp !== null ? String(req.body.otp).trim() : '';

    if (!email || !EMAIL_REGEX.test(email)) {
      return res.status(400).json({ message: 'Please provide a valid email address.' });
    }

    if (!OTP_REGEX.test(otp)) {
      return res.status(400).json({ message: 'OTP must be a 6-digit number.' });
    }

    const user = await User.findOne({ email }).select(
      '+resetOtp +resetOtpExpires +resetOtpAttempts +resetOtpLastSentAt'
    );

    if (!user) {
      return res.status(400).json({ message: 'Invalid or expired password reset OTP.' });
    }

    const check = checkStoredOtp({
      user,
      otp,
      hashField: 'resetOtp',
      expiresField: 'resetOtpExpires',
      attemptsField: 'resetOtpAttempts',
    });

    if (!check.ok) {
      if (check.shouldSave) {
        await user.save();
      }
      return res.status(check.status).json({ message: check.message });
    }

    return res.status(200).json({
      message: 'OTP verified successfully.',
      valid: true,
    });
  } catch (err) {
    return next(err);
  }
}

/**
 * @desc    Reset password using a valid 6-digit OTP and revoke active sessions
 * @route   POST /api/v1/auth/reset-password
 * @access  Public
 */
async function resetPassword(req, res, next) {
  try {
    const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
    const otp =
      req.body?.otp !== undefined && req.body?.otp !== null ? String(req.body.otp).trim() : '';
    const newPassword = req.body?.newPassword;

    if (!email || !EMAIL_REGEX.test(email)) {
      return res.status(400).json({ message: 'Please provide a valid email address.' });
    }

    if (!OTP_REGEX.test(otp)) {
      return res.status(400).json({ message: 'OTP must be a 6-digit number.' });
    }

    const passwordError = validateSimplePassword(newPassword, 'New password');
    if (passwordError) {
      return res.status(400).json({ message: passwordError });
    }

    const user = await User.findOne({ email }).select(
      '+resetOtp +resetOtpExpires +resetOtpAttempts +resetOtpLastSentAt +refreshTokenHash'
    );

    if (!user) {
      return res.status(400).json({ message: 'Invalid or expired password reset OTP.' });
    }

    const check = checkStoredOtp({
      user,
      otp,
      hashField: 'resetOtp',
      expiresField: 'resetOtpExpires',
      attemptsField: 'resetOtpAttempts',
    });

    if (!check.ok) {
      if (check.shouldSave) {
        await user.save();
      }
      return res.status(check.status).json({ message: check.message });
    }

    user.passwordHash = await bcrypt.hash(newPassword, SALT_ROUNDS);
    user.passwordChangedAt = new Date();
    user.isEmailVerified = true;
    user.resetOtp = null;
    user.resetOtpExpires = null;
    user.resetOtpAttempts = 0;
    user.resetOtpLastSentAt = null;
    // Revoke existing refresh session after password change
    user.refreshTokenHash = null;
    await user.save();

    if (typeof res.clearCookie === 'function') {
      res.clearCookie(REFRESH_COOKIE_NAME, getClearRefreshCookieOptions());
    }

    return res.status(200).json({
      message: 'Password reset successfully. Please log in with your new password.',
    });
  } catch (err) {
    return next(err);
  }
}

/**
 * @desc    Update logged-in user's password and rotate session
 * @route   PATCH /api/v1/auth/update-password
 * @access  Protected
 */
async function updatePassword(req, res, next) {
  try {
    const currentPassword =
      typeof req.body?.currentPassword === 'string' ? req.body.currentPassword : '';
    const newPassword = req.body?.newPassword;

    if (!currentPassword) {
      return res.status(400).json({ message: 'currentPassword is required.' });
    }

    const passwordError = validateSimplePassword(newPassword, 'New password');
    if (passwordError) {
      return res.status(400).json({ message: passwordError });
    }

    if (newPassword === currentPassword) {
      return res.status(400).json({
        message: 'New password must be different from your current password.',
      });
    }

    const user = await User.findById(req.user._id).select('+refreshTokenHash');
    if (!user) {
      return res.status(404).json({ message: 'User not found.' });
    }

    const isCurrentValid = await bcrypt.compare(currentPassword, user.passwordHash);
    if (!isCurrentValid) {
      return res.status(401).json({ message: 'Current password is incorrect.' });
    }

    user.passwordHash = await bcrypt.hash(newPassword, SALT_ROUNDS);
    // Offset by 1s so the newly issued token's `iat` is always >= passwordChangedAt
    user.passwordChangedAt = new Date(Date.now() - 1000);

    const token = await issueAuthSession(user, res);

    return res.status(200).json({
      message: 'Password updated successfully.',
      token,
      user: formatUserResponse(user),
    });
  } catch (err) {
    return next(err);
  }
}

/**
 * @desc    Update logged-in user's profile (username, bio) & sync username onto messages
 * @route   PUT /api/v1/auth/profile
 * @access  Protected
 */
async function updateProfile(req, res, next) {
  try {
    const { username, bio, isPrivateAccount } = req.body || {};
    const updates = {};

    if (username !== undefined) {
      if (typeof username !== 'string' || username.trim().length < 2 || username.trim().length > 30) {
        return res.status(400).json({ message: 'Username must be between 2 and 30 characters.' });
      }
      const trimmedUsername = username.trim();
      if (trimmedUsername !== req.user.username) {
        const existing = await User.exists({
          username: trimmedUsername,
          _id: { $ne: req.user._id },
        });
        if (existing) {
          return res.status(409).json({ message: 'Username is already taken.' });
        }
      }
      updates.username = trimmedUsername;
    }

    if (bio !== undefined) {
      if (typeof bio !== 'string') {
        return res.status(400).json({ message: 'Bio must be a string.' });
      }
      const trimmedBio = bio.trim();
      if (trimmedBio.length > 160) {
        return res.status(400).json({ message: 'Bio cannot exceed 160 characters.' });
      }
      updates.bio = trimmedBio;
    }

    if (isPrivateAccount !== undefined) {
      updates.isPrivateAccount = Boolean(isPrivateAccount);
    }

    if (Object.keys(updates).length === 0) {
      return res.status(400).json({
        message: 'Provide at least one field to update (username, bio, or isPrivateAccount).',
      });
    }

    const updatedUser = await User.findByIdAndUpdate(
      req.user._id,
      { $set: updates },
      { new: true, runValidators: true }
    ).select('-passwordHash');

    if (updates.username) {
      await Message.updateMany(
        { sender: req.user._id },
        { $set: { senderUsername: updates.username } }
      );
    }

    return res.status(200).json({
      message: 'Profile updated successfully.',
      user: formatUserResponse(updatedUser),
    });
  } catch (err) {
    return next(err);
  }
}

/**
 * @desc    Get a user's public profile by username (safe fields + messagesCount)
 * @route   GET /api/v1/auth/users/:username
 * @access  Public
 */
async function getPublicProfile(req, res, next) {
  try {
    const username = (req.params.username || '').trim();
    if (!username) {
      return res.status(400).json({ message: 'Username is required.' });
    }

    const user = await User.findOne({ username })
      .select('username avatarColor bio isPrivateAccount isOnline lastSeen createdAt')
      .lean();

    if (!user) {
      return res.status(404).json({ message: 'User not found.' });
    }

    const messagesCount = await Message.countDocuments({ sender: user._id, type: { $ne: 'system' } });

    return res.status(200).json({
      user: {
        id: user._id.toString(),
        username: user.username,
        avatarColor: user.avatarColor,
        bio: user.bio || '',
        isPrivateAccount: Boolean(user.isPrivateAccount),
        isOnline: Boolean(user.isOnline),
        lastSeen: user.lastSeen || null,
        createdAt: user.createdAt,
        messagesCount,
      },
    });
  } catch (err) {
    return next(err);
  }
}

/**
 * @desc    Get the currently logged-in user's profile
 * @route   GET /api/v1/auth/me
 * @access  Protected
 */
async function getMe(req, res) {
  return res.status(200).json({
    user: formatUserResponse(req.user),
  });
}

export {
  signup,
  signup as register,
  verifyOtp,
  verifyOtp as verifyEmail,
  resendOtp,
  resendOtp as resendVerificationOtp,
  login,
  refreshSession,
  logout,
  forgotPassword,
  verifyResetOtp,
  resetPassword,
  updatePassword,
  updateProfile,
  getPublicProfile,
  getMe,
  AVATAR_COLORS,
};
