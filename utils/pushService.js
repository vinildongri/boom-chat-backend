import User from '../models/User.js';

let adminInstance = null;
let initAttempted = false;
let initWarningLogged = false;

const INVALID_TOKEN_CODES = new Set([
  'messaging/registration-token-not-registered',
  'messaging/invalid-registration-token',
]);

/**
 * Parses `FIREBASE_SERVICE_ACCOUNT_JSON` (accepts either raw JSON or base64-encoded JSON).
 */
function parseServiceAccount(raw) {
  const trimmed = raw.trim();
  if (trimmed.startsWith('{')) {
    return JSON.parse(trimmed);
  }
  const decoded = Buffer.from(trimmed, 'base64').toString('utf8');
  return JSON.parse(decoded);
}

/**
 * Lazily initializes `firebase-admin` when credentials and package are available.
 * Safe no-op when Firebase is not yet configured — never crashes the server.
 */
async function getMessagingClient() {
  if (adminInstance) {
    return adminInstance.messaging();
  }
  if (initAttempted) {
    return null;
  }
  initAttempted = true;

  const rawJson = process.env.FIREBASE_SERVICE_ACCOUNT_JSON?.trim();
  const credentialsPath = process.env.GOOGLE_APPLICATION_CREDENTIALS?.trim();

  if (!rawJson && !credentialsPath) {
    if (!initWarningLogged) {
      initWarningLogged = true;
      console.log(
        'FCM push disabled: set FIREBASE_SERVICE_ACCOUNT_JSON (or GOOGLE_APPLICATION_CREDENTIALS) to enable killed-app notifications & calls.'
      );
    }
    return null;
  }

  let firebaseAdminModule;
  try {
    firebaseAdminModule = await import('firebase-admin');
  } catch (_err) {
    console.warn(
      'FCM push disabled: run `npm install firebase-admin` in boomchat-backend to enable push notifications.'
    );
    return null;
  }

  const admin = firebaseAdminModule.default || firebaseAdminModule;
  try {
    if (!admin.apps || admin.apps.length === 0) {
      if (rawJson) {
        const serviceAccount = parseServiceAccount(rawJson);
        admin.initializeApp({
          credential: admin.credential.cert(serviceAccount),
        });
      } else {
        admin.initializeApp({
          credential: admin.credential.applicationDefault(),
        });
      }
    }
    adminInstance = admin;
    console.log('Firebase Admin FCM initialized for background/killed-app push notifications.');
    return adminInstance.messaging();
  } catch (err) {
    console.error('Failed to initialize Firebase Admin FCM:', err.message);
    return null;
  }
}

/**
 * FCM data payloads require all values to be strings.
 */
function stringifyDataPayload(data = {}) {
  const result = {};
  for (const [key, value] of Object.entries(data)) {
    if (value === undefined || value === null) continue;
    result[key] = typeof value === 'string' ? value : String(value);
  }
  return result;
}

/**
 * Sends a high-priority data-only FCM push to all registered devices of a single user.
 * Automatically prunes dead/unregistered tokens from MongoDB.
 */
async function sendDataPushToUser(userId, data, options = {}) {
  if (!userId) return;
  try {
    const messaging = await getMessagingClient();
    if (!messaging) return;

    const user = await User.findById(userId).select('+fcmTokens').lean();
    const tokens = Array.from(new Set((user?.fcmTokens || []).filter(Boolean)));
    if (tokens.length === 0) return;

    const ttlMs = options.ttlMs || (data?.kind === 'call' ? 45 * 1000 : 24 * 60 * 60 * 1000);
    const response = await messaging.sendEachForMulticast({
      tokens,
      android: {
        priority: 'high',
        ttl: ttlMs,
      },
      data: stringifyDataPayload(data),
    });

    const staleTokens = [];
    response.responses.forEach((resp, idx) => {
      if (!resp.success && INVALID_TOKEN_CODES.has(resp.error?.code)) {
        staleTokens.push(tokens[idx]);
      }
    });

    if (staleTokens.length > 0) {
      await User.updateOne(
        { _id: userId },
        { $pull: { fcmTokens: { $in: staleTokens } } }
      ).catch(() => {});
    }
  } catch (err) {
    console.error('FCM push error:', err.message);
  }
}

/**
 * Sends a high-priority data-only FCM push to multiple users in parallel.
 */
async function sendDataPushToUsers(userIds = [], data, options = {}) {
  const uniqueIds = Array.from(new Set(userIds.map((id) => String(id)).filter(Boolean)));
  if (uniqueIds.length === 0) return;
  await Promise.allSettled(uniqueIds.map((uid) => sendDataPushToUser(uid, data, options)));
}

export { getMessagingClient, sendDataPushToUser, sendDataPushToUsers };
