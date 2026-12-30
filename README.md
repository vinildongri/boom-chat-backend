# BoomChat Backend

Production-ready **Node.js (ESM), Express.js, Socket.io, and MongoDB** backend powering **BoomChat** — a WhatsApp/Telegram-inspired real-time chat & calling platform.

- **Interactive API Docs (Swagger UI):** `http://localhost:5000/api-docs`
- **Raw OpenAPI 3.0 JSON:** `http://localhost:5000/api-docs.json`
- **Detailed Architecture Docs:** [PROJECT_DOCUMENTATION.md](./PROJECT_DOCUMENTATION.md)

---

## Key Features

- **Real Email OTP Authentication (Brevo HTTP API)** — Signup/register, email OTP verification, resend cooldown, login (email or username), forgot/reset/update password.
- **Short-lived Access JWT + Rotating HttpOnly Refresh Cookies** — With token reuse detection & `passwordChangedAt` revocation.
- **AES-256-GCM Encryption at Rest** — Messages & media captions are stored as unreadable `enc:v1:...` ciphertext in MongoDB and decrypted transparently for authorized users (`npm run decrypt -- "enc:v1:..."` demo helper).
- **WhatsApp-Style Groups & Permissions** — Public (instant join) and private groups (Owner/Admin approval), discover/search groups, admin-only chat toggle, promote/demote admins, add member as admin, remove/leave (auto ownership transfer), delete group, clear chat (`me` / `everyone`), and centered system notification pills.
- **Private & Public Accounts + Block/Unblock** — Direct message public accounts immediately; private accounts require approval via DM requests. Blocking stops DMs, media, and calls in both directions.
- **Read Receipts, Typing & Presence** — Single gray tick (`sent`), double gray tick (`delivered`), double blue tick (`read`), unread counts, `lastMessage` previews, global online & `lastSeen`, and live typing indicators.
- **Rich Messaging & Reactions** — Photo/video/audio/PDF/TXT uploads (Cloudinary HTTP API or local `/uploads` fallback), reply-to/quote, edit own message, delete for me / for everyone, and emoji reaction toggles.
- **1-to-1 & Group Audio/Video Calling (WebRTC Signaling)** — Full Socket.io signaling for audio & video calls, screen share state sync, 45s auto-miss timeout, ongoing call join banner, and call log pills.

---

## Tech Stack

| Layer | Technology |
| --- | --- |
| Runtime / Module | Node.js (>= 18), ES Modules (`"type": "module"`) |
| Server / API | Express.js 4, OpenAPI 3.0 (Swagger UI at `/api-docs`) |
| Real-Time & Calls | Socket.io 4 + WebRTC signaling (STUN / optional TURN) |
| Database | MongoDB + Mongoose 8 |
| Security & Auth | JWT (`jsonwebtoken`), `bcryptjs`, `node:crypto` (AES-256-GCM, SHA-256) |
| Email OTP | Brevo HTTP API (`v3/smtp/email` — Render-safe, no SMTP ports) |
| Media Uploads | `multer` + Cloudinary REST API (or local `/uploads` fallback) |
| Testing | Node.js built-in test runner (`node:test`) |

---

## Folder Structure

```text
boomchat-backend/
├── config/
│   ├── db.js                   # MongoDB connection & default "General" room seeding
│   └── swagger.js              # OpenAPI 3.0.3 spec & Swagger UI HTML
├── controllers/
│   ├── authController.js       # OTP auth, refresh rotation, passwords & profile
│   ├── roomController.js       # Groups, DMs, permissions, media, reactions, calls
│   └── userController.js       # User search, privacy, blocks, DM requests, badges
├── middleware/
│   ├── authMiddleware.js       # Bearer JWT guard & passwordChangedAt check
│   └── uploadMiddleware.js     # Multer MIME & size validation
├── models/
│   ├── User.js                 # Account, privacy, OTP, refresh hash, blocks, presence
│   ├── Room.js                 # Public/private groups, DMs, roles, joinRequests
│   └── Message.js              # Encrypted text, media, reactions, replyTo, receipts, callInfo
├── routes/
│   ├── authRoutes.js           # /api/v1/auth/*
│   ├── roomRoutes.js           # /api/v1/rooms/*
│   └── userRoutes.js           # /api/v1/users/*
├── tests/
│   └── auth.test.js            # Unit tests (20 tests)
├── utils/
│   ├── chatSocket.js           # Socket.io auth, presence, ticks, reactions & WebRTC signaling
│   ├── decrypt.js              # CLI helper to decrypt ciphertext for demos
│   ├── generateToken.js        # JWT signing helper
│   ├── mediaUpload.js          # Cloudinary signed REST API + local disk fallback
│   ├── messageCrypto.js        # AES-256-GCM encrypt/decrypt helpers
│   └── sendEmail.js            # Brevo HTTP API client & OTP templates
├── .env.example
├── .gitignore
├── app.js                      # Express + HTTP + Socket.io bootstrap & Swagger mount
├── package.json
├── PROJECT_DOCUMENTATION.md
└── README.md
```

---

## Quick Start

```bash
# 1. Install dependencies
npm install

# 2. Configure environment variables
cp .env.example .env

# 3. Generate strong secrets for .env
node -e "import('node:crypto').then(c => console.log(c.randomBytes(48).toString('hex')))" # JWT_SECRET
node -e "import('node:crypto').then(c => console.log(c.randomBytes(32).toString('hex')))" # MESSAGE_ENCRYPTION_KEY

# 4. Run development server (auto-reload)
npm run dev

# 5. Open Swagger UI
# http://localhost:5000/api-docs
```

### Scripts

| Command | Description |
| --- | --- |
| `npm start` | Run server in production mode (`node app.js`) |
| `npm run dev` | Run server with `nodemon` auto-reload |
| `npm test` | Run unit test suite (`node --test tests/auth.test.js`) |
| `npm run decrypt -- "enc:v1:..."` | Decrypt a MongoDB message ciphertext using `.env` key |

---

## Environment Variables

| Variable | Required | Default | Description |
| --- | --- | --- | --- |
| `PORT` | No | `5000` | HTTP & Socket.io server port |
| `NODE_ENV` | No | `development` | `development` or `production` |
| `MONGO_URI` | **Yes** | — | MongoDB connection string |
| `JWT_SECRET` | **Yes** | — | Access JWT signing secret |
| `JWT_EXPIRES_IN` | No | `15m` | Access JWT lifetime |
| `JWT_REFRESH_SECRET` | No | `${JWT_SECRET}_refresh` | Refresh cookie JWT secret |
| `JWT_REFRESH_EXPIRES_IN` | No | `7d` | Refresh cookie lifetime |
| `MESSAGE_ENCRYPTION_KEY` | Recommended | Derived from `JWT_SECRET` | 64-char hex key for AES-256-GCM encryption at rest |
| `CLIENT_URL` | **Yes** | `http://localhost:5173` | Allowed frontend origin(s), comma-separated (exact URL for cookies) |
| `BREVO_API_KEY` | **Yes** | — | Brevo v3 HTTP API key for OTP emails |
| `EMAIL_FROM` | **Yes** | — | Verified sender email in Brevo |
| `EMAIL_FROM_NAME` | No | `BoomChat` | Sender display name |
| `OTP_EXPIRES_MINUTES` | No | `10` | OTP expiration window |
| `CLOUDINARY_CLOUD_NAME` | Optional | — | Enables persistent cloud media storage |
| `CLOUDINARY_API_KEY` | Optional | — | Cloudinary API key |
| `CLOUDINARY_API_SECRET` | Optional | — | Cloudinary API secret |
| `CLOUDINARY_FOLDER` | Optional | `boomchat/media` | Cloudinary upload folder |
| `TURN_URL` / `TURN_USERNAME` / `TURN_CREDENTIAL` | Optional | Google STUN | TURN relay for strict NAT/firewalls |

---

## API Overview

Full interactive request/response schemas are available at **`/api-docs`**.

- **Health:** `GET /api/health`
- **Docs:** `GET /api-docs`, `GET /api-docs.json`
- **Auth (`/api/v1/auth`):** `POST /signup` (`/register`), `POST /verify-otp` (`/verify-email`), `POST /resend-otp` (`/resend-verification-otp`), `POST /login`, `POST /refresh`, `POST /logout`, `POST /forgot-password`, `POST /verify-reset-otp`, `POST /reset-password`, `PATCH /update-password`, `GET /me`, `PUT /profile`, `GET /users/:username`
- **Users (`/api/v1/users`):** `GET /`, `GET /search`, `GET /notifications`, `PATCH /privacy`, `GET /blocked`, `POST /:userId/block`, `DELETE /:userId/block`, `GET /dm-requests`, `POST /dm-requests/:fromUserId`
- **Rooms (`/api/v1/rooms`):** `GET /`, `GET /discover`, `POST /`, `POST /direct`, `POST /:roomId/join`, `POST /:roomId/leave`, `DELETE /:roomId`, `PATCH /:roomId/settings`, `GET /:roomId/requests`, `POST /:roomId/requests/:userId`, `POST /:roomId/members`, `PATCH /:roomId/members/:userId/role`, `DELETE /:roomId/members/:userId`
- **Messages & Media (`/api/v1/rooms/:roomId/messages`):** `GET /`, `POST /media`, `PATCH /:messageId`, `DELETE /` (clear chat), `DELETE /:messageId`, `POST /:messageId/reactions`, `POST /:roomId/read`
- **Calls (`/api/v1/rooms`):** `GET /call/ice-servers`, `GET /:roomId/call`

---

## Socket.io Events

Connect to the base server URL (`http://localhost:5000`, **without** `/api/v1`) with `auth: { token: accessJwt }`.

| Category | Client → Server | Server → Client |
| --- | --- | --- |
| Rooms & Presence | `joinRoom`, `leaveRoom`, `markAsRead`, `typing` | `onlineUsers`, `typing`, `userPresenceUpdated`, `roomCreated`, `roomUpdated`, `roomDeleted` |
| Messaging & Ticks | `chatMessage` (supports `replyTo`), `reactMessage` | `chatMessage`, `systemMessage`, `messageEdited`, `messageDeleted`, `messageReactionUpdated`, `chatCleared`, `messagesDelivered`, `messagesRead`, `newMessageNotification` |
| Requests & Blocks | — | `joinRequestReceived`, `joinRequestResolved`, `memberRemoved`, `dmRequestReceived`, `dmRequestResolved`, `userBlockUpdated` |
| WebRTC Calling | `call:start`, `call:join`, `call:decline`, `call:leave`, `call:offer`, `call:answer`, `call:iceCandidate`, `call:mediaState` | `call:incoming`, `call:activeUpdated`, `call:participantJoined`, `call:participantLeft`, `call:mediaStateUpdated`, `call:offer`, `call:answer`, `call:iceCandidate`, `call:declined`, `call:ended` |

---

## Deployment Checklist (Render / Railway)

> Use **Render**, **Railway**, or a Node VPS — **not** Vercel serverless, because Socket.io requires persistent WebSocket connections.

1. Push repo to GitHub (ensure `.env` and `uploads/` are git-ignored).
2. Create a Web Service with Build: `npm install`, Start: `npm start`.
3. Add all required env vars (`MONGO_URI`, `JWT_SECRET`, `MESSAGE_ENCRYPTION_KEY`, `CLIENT_URL` exact frontend URL, `BREVO_API_KEY`, `EMAIL_FROM`, `NODE_ENV=production`).
4. Add `CLOUDINARY_*` env vars so uploaded photos/videos persist across restarts.
5. Verify `https://<your-backend>/api/health` and `https://<your-backend>/api-docs`.
