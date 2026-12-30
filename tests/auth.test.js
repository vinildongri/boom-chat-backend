import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';

process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-jwt-secret-key-for-unit-tests';
process.env.JWT_REFRESH_SECRET = 'test-refresh-secret-key-for-unit-tests';
process.env.JWT_EXPIRES_IN = '15m';
process.env.JWT_REFRESH_EXPIRES_IN = '7d';
process.env.BREVO_API_KEY = 'xkeysib-test-api-key';
process.env.EMAIL_FROM = 'noreply@boomchat.test';
process.env.EMAIL_FROM_NAME = 'BoomChat';
process.env.OTP_EXPIRES_MINUTES = '10';

import User from '../models/User.js';
import Message from '../models/Message.js';
import generateToken from '../utils/generateToken.js';
import { generateOtp, hashValue, hashesMatch } from '../utils/sendEmail.js';
import protect from '../middleware/authMiddleware.js';
import {
  signup,
  verifyOtp,
  resendOtp,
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
} from '../controllers/authController.js';

function createMockRes() {
  return {
    statusCode: 200,
    body: null,
    cookies: {},
    clearedCookies: [],
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.body = payload;
      return this;
    },
    cookie(name, val, options) {
      this.cookies[name] = { value: val, options };
      return this;
    },
    clearCookie(name, options) {
      delete this.cookies[name];
      this.clearedCookies.push({ name, options });
      return this;
    },
  };
}

function mockQueryResult(value) {
  return {
    select() {
      return Promise.resolve(value);
    },
  };
}

function extractOtpFromBrevoBody(fetchCallBody) {
  const parsed = JSON.parse(fetchCallBody);
  const match = parsed.textContent.match(/\b(\d{6})\b/);
  return match ? match[1] : null;
}

describe('generateToken & OTP hash utilities', () => {
  it('signs a valid JWT containing user claims', () => {
    const token = generateToken({
      _id: '507f1f77bcf86cd799439011',
      username: 'alice',
      email: 'alice@example.com',
      avatarColor: '#4F46E5',
    });
    const decoded = jwt.verify(token, process.env.JWT_SECRET);
    assert.equal(decoded.id, '507f1f77bcf86cd799439011');
  });

  it('generates 6-digit OTPs and verifies SHA-256 hashes timing-safely', () => {
    const otp = generateOtp();
    assert.match(otp, /^\d{6}$/);
    const hash = hashValue(otp);
    assert.equal(hashesMatch(hashValue(otp), hash), true);
    assert.equal(hashesMatch(hashValue('000000'), hash), otp === '000000');
  });
});

describe('authController.signup / register', () => {
  let originalFindOne;
  let originalCreate;
  let originalFindByIdAndDelete;
  let originalExists;
  let originalFetch;

  beforeEach(() => {
    originalFindOne = User.findOne;
    originalCreate = User.create;
    originalFindByIdAndDelete = User.findByIdAndDelete;
    originalExists = User.exists;
    originalFetch = global.fetch;
  });

  afterEach(() => {
    User.findOne = originalFindOne;
    User.create = originalCreate;
    User.findByIdAndDelete = originalFindByIdAndDelete;
    User.exists = originalExists;
    global.fetch = originalFetch;
  });

  it('returns 400 for short password (< 6 chars)', async () => {
    const req = { body: { email: 'alice@example.com', password: '12345' } };
    const res = createMockRes();
    await signup(req, res, () => {});
    assert.equal(res.statusCode, 400);
    assert.match(res.body.message, /at least 6 characters/i);
  });

  it('accepts simple 6+ char password without uppercase/number/special rules & auto-generates username', async () => {
    let createdDoc = null;
    let sentOtp = null;

    User.findOne = () => mockQueryResult(null);
    User.exists = async () => false;
    User.create = async (data) => {
      createdDoc = data;
      return { _id: '507f1f77bcf86cd799439022', ...data };
    };
    global.fetch = async (_url, options) => {
      sentOtp = extractOtpFromBrevoBody(options.body);
      return { ok: true, json: async () => ({ messageId: '<msg-1>' }) };
    };

    const req = { body: { email: 'ALICE@Example.com', password: 'abcdef' } };
    const res = createMockRes();
    await signup(req, res, () => {});

    assert.equal(res.statusCode, 201);
    assert.equal(res.body.requiresVerification, true);
    assert.equal(res.body.token, undefined);
    assert.equal(res.body.email, 'alice@example.com');
    assert.equal(res.body.user.username, 'alice');
    assert.ok(AVATAR_COLORS.includes(res.body.user.avatarColor));
    assert.equal(hashesMatch(hashValue(sentOtp), createdDoc.otp), true);
    assert.equal(await bcrypt.compare('abcdef', createdDoc.passwordHash), true);
  });

  it('returns 409 for duplicate email or username', async () => {
    User.findOne = (q) => mockQueryResult(q.email ? { _id: '1', isEmailVerified: true } : null);
    const emailRes = createMockRes();
    await signup({ body: { email: 'taken@example.com', password: 'abcdef' } }, emailRes, () => {});
    assert.equal(emailRes.statusCode, 409);

    User.findOne = (q) => mockQueryResult(q.username ? { _id: '2' } : null);
    const userRes = createMockRes();
    await signup(
      { body: { username: 'takenuser', email: 'fresh@example.com', password: 'abcdef' } },
      userRes,
      () => {}
    );
    assert.equal(userRes.statusCode, 409);
  });

  it('rolls back user creation and returns 502 if Brevo fails', async () => {
    let deletedId = null;
    User.findOne = () => mockQueryResult(null);
    User.create = async (data) => ({ _id: '507f1f77bcf86cd799439099', ...data });
    User.findByIdAndDelete = async (id) => {
      deletedId = id;
    };
    global.fetch = async () => ({
      ok: false,
      status: 401,
      json: async () => ({ message: 'Key not found' }),
    });

    const res = createMockRes();
    await signup({ body: { username: 'alice', email: 'alice@example.com', password: 'abcdef' } }, res, () => {});
    assert.equal(res.statusCode, 502);
    assert.equal(deletedId, '507f1f77bcf86cd799439099');
  });
});

describe('verifyOtp, resendOtp, login, refreshSession & logout', () => {
  let originalFindOne;
  let originalFindById;
  let originalFindByIdAndUpdate;
  let originalFetch;

  beforeEach(() => {
    originalFindOne = User.findOne;
    originalFindById = User.findById;
    originalFindByIdAndUpdate = User.findByIdAndUpdate;
    originalFetch = global.fetch;
  });

  afterEach(() => {
    User.findOne = originalFindOne;
    User.findById = originalFindById;
    User.findByIdAndUpdate = originalFindByIdAndUpdate;
    global.fetch = originalFetch;
  });

  it('verifyOtp activates account, issues access JWT, and sets HttpOnly refreshToken cookie', async () => {
    const userDoc = {
      _id: '507f1f77bcf86cd799439055',
      username: 'alice',
      email: 'alice@example.com',
      avatarColor: '#4F46E5',
      isEmailVerified: false,
      otp: hashValue('654321'),
      otpExpires: new Date(Date.now() + 5 * 60 * 1000),
      emailOtpAttempts: 0,
      async save() {},
    };
    User.findOne = () => mockQueryResult(userDoc);

    const res = createMockRes();
    await verifyOtp({ body: { email: 'alice@example.com', otp: '654321' } }, res, () => {});

    assert.equal(res.statusCode, 200);
    assert.ok(res.body.token);
    const decoded = jwt.verify(res.body.token, process.env.JWT_SECRET);
    assert.equal(decoded.type, 'access');
    assert.ok(res.cookies.refreshToken);
    assert.equal(res.cookies.refreshToken.options.httpOnly, true);
    assert.equal(res.cookies.refreshToken.options.path, '/api/v1/auth');
    assert.equal(userDoc.refreshTokenHash, hashValue(res.cookies.refreshToken.value));
    assert.equal(userDoc.otp, null);
    assert.equal(userDoc.isEmailVerified, true);
  });

  it('resendOtp enforces cooldown and sends fresh OTP after cooldown', async () => {
    const cooldownUser = {
      username: 'alice',
      email: 'alice@example.com',
      isEmailVerified: false,
      emailOtpLastSentAt: new Date(Date.now() - 5 * 1000),
    };
    User.findOne = () => mockQueryResult(cooldownUser);
    const cdRes = createMockRes();
    await resendOtp({ body: { email: 'alice@example.com' } }, cdRes, () => {});
    assert.equal(cdRes.statusCode, 429);

    let sentOtp = null;
    const readyUser = {
      username: 'alice',
      email: 'alice@example.com',
      isEmailVerified: false,
      emailOtpLastSentAt: new Date(Date.now() - 90 * 1000),
      async save() {},
    };
    User.findOne = () => mockQueryResult(readyUser);
    global.fetch = async (_url, options) => {
      sentOtp = extractOtpFromBrevoBody(options.body);
      return { ok: true, json: async () => ({ messageId: '<msg-2>' }) };
    };
    const okRes = createMockRes();
    await resendOtp({ body: { email: 'alice@example.com' } }, okRes, () => {});
    assert.equal(okRes.statusCode, 200);
    assert.equal(hashesMatch(hashValue(sentOtp), readyUser.otp), true);
  });

  it('login supports both email and identifier, blocks unverified, and sets refresh cookie', async () => {
    const passwordHash = await bcrypt.hash('abcdef', 10);
    const userDoc = {
      _id: '507f1f77bcf86cd799439033',
      username: 'bob',
      email: 'bob@example.com',
      passwordHash,
      avatarColor: '#10B981',
      isEmailVerified: false,
      async save() {},
    };
    User.findOne = () => mockQueryResult(userDoc);

    // Unverified -> 403
    const unverifiedRes = createMockRes();
    await login({ body: { email: 'bob@example.com', password: 'abcdef' } }, unverifiedRes, () => {});
    assert.equal(unverifiedRes.statusCode, 403);
    assert.equal(unverifiedRes.body.requiresVerification, true);

    // Verified login with username identifier -> 200 + refresh cookie
    userDoc.isEmailVerified = true;
    const okRes = createMockRes();
    await login({ body: { identifier: 'bob', password: 'abcdef' } }, okRes, () => {});
    assert.equal(okRes.statusCode, 200);
    assert.ok(okRes.body.token);
    assert.ok(okRes.cookies.refreshToken);
  });

  it('refreshSession rotates token and detects reused/stolen refresh token', async () => {
    const refreshToken = jwt.sign(
      { id: '507f1f77bcf86cd799439033', type: 'refresh', jti: 'jti-1' },
      process.env.JWT_REFRESH_SECRET,
      { expiresIn: '7d' }
    );
    const userDoc = {
      _id: '507f1f77bcf86cd799439033',
      username: 'bob',
      email: 'bob@example.com',
      avatarColor: '#10B981',
      isEmailVerified: true,
      refreshTokenHash: hashValue(refreshToken),
      async save() {},
    };
    User.findById = () => mockQueryResult(userDoc);

    // Valid rotation
    const res1 = createMockRes();
    await refreshSession(
      { headers: { cookie: `refreshToken=${encodeURIComponent(refreshToken)}` } },
      res1,
      () => {}
    );
    assert.equal(res1.statusCode, 200);
    assert.ok(res1.body.token);
    const rotated = res1.cookies.refreshToken.value;
    assert.notEqual(rotated, refreshToken);

    // Reusing old token -> revokes session & returns 401
    const res2 = createMockRes();
    await refreshSession(
      { headers: { cookie: `refreshToken=${encodeURIComponent(refreshToken)}` } },
      res2,
      () => {}
    );
    assert.equal(res2.statusCode, 401);
    assert.equal(userDoc.refreshTokenHash, null);
    assert.equal(res2.clearedCookies[0].name, 'refreshToken');
  });

  it('logout clears refreshTokenHash in DB and clears cookie', async () => {
    const refreshToken = jwt.sign(
      { id: '507f1f77bcf86cd799439033', type: 'refresh', jti: 'jti-2' },
      process.env.JWT_REFRESH_SECRET,
      { expiresIn: '7d' }
    );
    let updatedArgs = null;
    User.findByIdAndUpdate = async (id, update) => {
      updatedArgs = { id, update };
    };

    const res = createMockRes();
    await logout({ headers: { cookie: `refreshToken=${refreshToken}` } }, res, () => {});
    assert.equal(res.statusCode, 200);
    assert.equal(updatedArgs.id, '507f1f77bcf86cd799439033');
    assert.equal(updatedArgs.update.$set.refreshTokenHash, null);
    assert.equal(res.clearedCookies[0].name, 'refreshToken');
  });
});

describe('forgotPassword, verifyResetOtp, resetPassword, updatePassword & profile', () => {
  let originalFindOne;
  let originalFindById;
  let originalFindByIdAndUpdate;
  let originalExists;
  let originalMsgUpdateMany;
  let originalMsgCount;
  let originalFetch;

  beforeEach(() => {
    originalFindOne = User.findOne;
    originalFindById = User.findById;
    originalFindByIdAndUpdate = User.findByIdAndUpdate;
    originalExists = User.exists;
    originalMsgUpdateMany = Message.updateMany;
    originalMsgCount = Message.countDocuments;
    originalFetch = global.fetch;
  });

  afterEach(() => {
    User.findOne = originalFindOne;
    User.findById = originalFindById;
    User.findByIdAndUpdate = originalFindByIdAndUpdate;
    User.exists = originalExists;
    Message.updateMany = originalMsgUpdateMany;
    Message.countDocuments = originalMsgCount;
    global.fetch = originalFetch;
  });

  it('forgotPassword returns generic 200 when email does not exist', async () => {
    User.findOne = () => mockQueryResult(null);
    const res = createMockRes();
    await forgotPassword({ body: { email: 'ghost@example.com' } }, res, () => {});
    assert.equal(res.statusCode, 200);
    assert.match(res.body.message, /if an account/i);
  });

  it('forgotPassword sends reset OTP and verifyResetOtp validates without consuming', async () => {
    let sentOtp = null;
    const userDoc = {
      _id: '507f1f77bcf86cd799439077',
      username: 'bob',
      email: 'bob@example.com',
      resetOtpLastSentAt: null,
      async save() {},
    };
    User.findOne = () => mockQueryResult(userDoc);
    global.fetch = async (_url, options) => {
      sentOtp = extractOtpFromBrevoBody(options.body);
      return { ok: true, json: async () => ({ messageId: '<reset-1>' }) };
    };

    const fRes = createMockRes();
    await forgotPassword({ body: { email: 'bob@example.com' } }, fRes, () => {});
    assert.equal(fRes.statusCode, 200);
    assert.equal(hashesMatch(hashValue(sentOtp), userDoc.resetOtp), true);

    const vRes = createMockRes();
    await verifyResetOtp({ body: { email: 'bob@example.com', otp: sentOtp } }, vRes, () => {});
    assert.equal(vRes.statusCode, 200);
    assert.equal(vRes.body.valid, true);
    assert.ok(userDoc.resetOtp);
  });

  it('resetPassword accepts simple password, revokes refreshTokenHash, and clears cookie', async () => {
    const oldHash = await bcrypt.hash('oldpass', 10);
    const userDoc = {
      _id: '507f1f77bcf86cd799439077',
      email: 'bob@example.com',
      passwordHash: oldHash,
      isEmailVerified: false,
      resetOtp: hashValue('246810'),
      resetOtpExpires: new Date(Date.now() + 5 * 60 * 1000),
      resetOtpAttempts: 0,
      refreshTokenHash: 'old-hash',
      async save() {},
    };
    User.findOne = () => mockQueryResult(userDoc);

    const res = createMockRes();
    await resetPassword(
      { body: { email: 'bob@example.com', otp: '246810', newPassword: 'simple' } },
      res,
      () => {}
    );
    assert.equal(res.statusCode, 200);
    assert.equal(userDoc.resetOtp, null);
    assert.equal(userDoc.refreshTokenHash, null);
    assert.equal(userDoc.isEmailVerified, true);
    assert.equal(res.clearedCookies[0].name, 'refreshToken');
    assert.equal(await bcrypt.compare('simple', userDoc.passwordHash), true);
  });

  it('updatePassword verifies currentPassword and rotates session', async () => {
    const userDoc = {
      _id: '507f1f77bcf86cd799439077',
      username: 'bob',
      email: 'bob@example.com',
      avatarColor: '#10B981',
      isEmailVerified: true,
      passwordHash: await bcrypt.hash('oldpass', 10),
      async save() {},
    };
    User.findById = () => mockQueryResult(userDoc);

    const okRes = createMockRes();
    await updatePassword(
      { user: userDoc, body: { currentPassword: 'oldpass', newPassword: 'newpass' } },
      okRes,
      () => {}
    );
    assert.equal(okRes.statusCode, 200);
    assert.ok(okRes.body.token);
    assert.ok(okRes.cookies.refreshToken);
    assert.equal(await bcrypt.compare('newpass', userDoc.passwordHash), true);
  });

  it('updateProfile updates username/bio and syncs senderUsername on Message documents', async () => {
    let synced = null;
    User.exists = async () => false;
    User.findByIdAndUpdate = () =>
      mockQueryResult({
        _id: '507f1f77bcf86cd799439077',
        username: 'bobby',
        email: 'bob@example.com',
        avatarColor: '#10B981',
        bio: 'Hello chat!',
        isEmailVerified: true,
      });
    Message.updateMany = async (filter, update) => {
      synced = { filter, update };
    };

    const res = createMockRes();
    await updateProfile(
      {
        user: { _id: '507f1f77bcf86cd799439077', username: 'bob' },
        body: { username: 'bobby', bio: 'Hello chat!' },
      },
      res,
      () => {}
    );
    assert.equal(res.statusCode, 200);
    assert.equal(res.body.user.username, 'bobby');
    assert.equal(synced.update.$set.senderUsername, 'bobby');
  });

  it('getPublicProfile returns safe fields and messagesCount', async () => {
    User.findOne = () => ({
      select() {
        return {
          lean: async () => ({
            _id: '507f1f77bcf86cd799439077',
            username: 'bobby',
            avatarColor: '#10B981',
            bio: 'Hi',
            createdAt: new Date(),
          }),
        };
      },
    });
    Message.countDocuments = async () => 12;

    const res = createMockRes();
    await getPublicProfile({ params: { username: 'bobby' } }, res, () => {});
    assert.equal(res.statusCode, 200);
    assert.equal(res.body.user.messagesCount, 12);
    assert.equal(res.body.user.email, undefined);
  });
});

describe('authMiddleware.protect & getMe', () => {
  let originalFindById;

  beforeEach(() => {
    originalFindById = User.findById;
  });

  afterEach(() => {
    User.findById = originalFindById;
  });

  it('rejects refresh tokens passed as Bearer access tokens', async () => {
    const refreshToken = jwt.sign(
      { id: '507f1f77bcf86cd799439044', type: 'refresh', jti: 'jti-x' },
      process.env.JWT_SECRET,
      { expiresIn: '7d' }
    );
    const res = createMockRes();
    let nextCalled = false;

    await protect(
      { headers: { authorization: `Bearer ${refreshToken}` } },
      res,
      () => {
        nextCalled = true;
      }
    );
    assert.equal(nextCalled, false);
    assert.equal(res.statusCode, 401);
  });

  it('rejects JWT issued before passwordChangedAt', async () => {
    const fakeUser = {
      _id: '507f1f77bcf86cd799439044',
      username: 'charlie',
      email: 'charlie@example.com',
      avatarColor: '#8B5CF6',
      passwordChangedAt: new Date(Date.now() + 60 * 1000),
    };
    const token = generateToken(fakeUser);
    User.findById = () => mockQueryResult(fakeUser);

    const res = createMockRes();
    let nextCalled = false;
    await protect({ headers: { authorization: `Bearer ${token}` } }, res, () => {
      nextCalled = true;
    });
    assert.equal(nextCalled, false);
    assert.equal(res.statusCode, 401);
  });

  it('attaches authenticated user and serves /api/v1/auth/me payload', async () => {
    const fakeUser = {
      _id: '507f1f77bcf86cd799439044',
      username: 'charlie',
      email: 'charlie@example.com',
      avatarColor: '#8B5CF6',
      bio: '',
      isEmailVerified: true,
    };
    const token = generateToken(fakeUser);
    User.findById = () => mockQueryResult(fakeUser);

    const req = { headers: { authorization: `Bearer ${token}` } };
    const res = createMockRes();
    let nextCalled = false;
    await protect(req, res, () => {
      nextCalled = true;
    });
    assert.equal(nextCalled, true);

    const meRes = createMockRes();
    await getMe(req, meRes);
    assert.equal(meRes.statusCode, 200);
    assert.deepEqual(meRes.body, {
      user: {
        id: fakeUser._id,
        username: 'charlie',
        email: 'charlie@example.com',
        avatarColor: '#8B5CF6',
        bio: '',
        isEmailVerified: true,
        isPrivateAccount: false,
        isOnline: false,
        lastSeen: null,
      },
    });
  });
});
