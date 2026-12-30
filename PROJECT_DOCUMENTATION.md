# BoomChat Backend — Project Documentation

## 1. Executive Summary

`boomchat-backend` is a production-ready **ES Modules (ESM)** Node.js, Express.js, Socket.io, and MongoDB backend for **BoomChat**, a real-time chat and calling application inspired by WhatsApp and Telegram.

It provides:
- Real email OTP verification & password recovery via **Brevo HTTP API**
- Short-lived access JWTs + rotating `HttpOnly` refresh cookies with reuse detection
- **AES-256-GCM encryption at rest** for all user messages and media captions
- Public & private groups with Owner/Admin roles, join requests, and `adminsOnlyChat`
- Public & private user accounts with DM approval requests and mutual block/unblock
- Delivery/read receipts (`sent` / `delivered` / `read` ticks), unread counters, global presence (`isOnline` / `lastSeen`), and live notifications
- Photo, video, audio/voice, PDF, and TXT uploads (Cloudinary REST API or local `/uploads`)
- Message reactions, reply-to quoting, message editing, clear chat, delete for me/everyone, and system activity pills
- **1-to-1 and Group WebRTC Audio/Video Calling** signaling over Socket.io
- Interactive **Swagger UI (OpenAPI 3.0.3)** at `/api-docs` and raw spec at `/api-docs.json`

---

## 2. High-Level Architecture

```mermaid
flowchart LR
  Client["React Frontend (Web / Mobile)"]
  API["Express.js REST API (/api/v1/*)"]
  Docs["Swagger UI (/api-docs)"]
  WS["Socket.io Server (chat + presence + WebRTC)"]
  Crypto["AES-256-GCM (messageCrypto.js)"]
  DB["MongoDB (Mongoose)"]
  Brevo["Brevo HTTP API (v3/smtp/email)"]
  Media["Cloudinary REST API / Local /uploads"]

  Client -->|"HTTP + Bearer JWT + Refresh Cookie"| API
  Client -->|"Browse Docs"| Docs
  Client <-->|"WebSocket (auth.token)"| WS
  API --> Crypto
  WS --> Crypto
  Crypto --> DB
  API --> DB
  WS --> DB
  API -->|"OTP Emails"| Brevo
  API -->|"Media Uploads"| Media
```

---

## 3. Authentication & Token Rotation Flow

```mermaid
sequenceDiagram
  participant U as User / Client
  participant A as Auth API (/api/v1/auth)
  participant B as Brevo HTTP API
  participant M as MongoDB

  U->>A: POST /signup { email, username?, password }
  A->>M: Create User (isEmailVerified: false, SHA-256 otp)
  A->>B: Send 6-digit verification OTP
  A-->>U: 201 { requiresVerification: true }
  U->>A: POST /verify-otp { email, otp }
  A->>M: Timing-safe hash verify, save refreshTokenHash
  A-->>U: 200 { token (15m access JWT), user } + Set-Cookie: refreshToken (7d HttpOnly)
  U->>A: POST /refresh (when access JWT expires)
  A->>M: Verify & rotate refreshTokenHash (reuse detection)
  A-->>U: 200 { token (new access JWT), user } + rotated cookie
```

### Security Highlights
- **Simple password policy** (`>= 6` chars) hashed with `bcryptjs` (`10` salt rounds).
- **OTP hashing & brute-force protection**: SHA-256 + `crypto.timingSafeEqual`, 10-minute expiry, 5-attempt cap, 60-second resend cooldown, rollback on Brevo failure.
- **Session revocation**: Refresh token reuse detection revokes `refreshTokenHash`; `passwordChangedAt` invalidates access JWTs issued before password change/reset.
- **Anti-enumeration**: `POST /api/v1/auth/forgot-password` returns a generic `200` message regardless of whether the email exists.

---

## 4. Data Models

### User (`models/User.js`)
- Core: `username` (unique, 2–30), `email` (unique, lowercase), `passwordHash`, `avatarColor`, `bio` (max 160)
- Account & presence: `isEmailVerified`, `isPrivateAccount`, `isOnline`, `lastSeen`
- Hidden (`select: false` & stripped in `toJSON`): `otp`, `otpExpires`, `emailOtpAttempts`, `emailOtpLastSentAt`, `resetOtp`, `resetOtpExpires`, `resetOtpAttempts`, `resetOtpLastSentAt`, `refreshTokenHash`, `passwordChangedAt`, `blockedUsers`, `dmRequests`, `approvedDmUsers`

### Room (`models/Room.js`)
- Core: `name`, `description`, `isPrivate`, `isGroup` (`true` for groups, `false` for DMs), `adminsOnlyChat`
- Membership & roles: `members[]`, `admins[]`, `joinRequests[{ user, requestedAt }]`, `createdBy`
- Deduplication: `directKey` (`<smallerId>:<largerId>`, unique sparse index) prevents duplicate 1-to-1 DMs under concurrency.

### Message (`models/Message.js`)
- Core: `room`, `sender`, `senderUsername`, `text` (encrypted at rest via `pre('save')`), `type` (`'user' | 'system' | 'image' | 'video' | 'audio' | 'file' | 'call'`), `systemEvent`
- Rich features: `media`, `callInfo`, `reactions[]`, `replyTo`, `isEdited`, `editedAt`
- Deletion & receipts: `deletedFor[]`, `isDeletedForEveryone`, `deletedBy`, `deletedAt`, `deliveredTo[]`, `readBy[]`, `createdAt`
- Indexes: `{ room: 1, createdAt: 1, _id: 1 }` and `{ room: 1, sender: 1, readBy: 1 }`

---

## 5. AES-256-GCM Encryption at Rest

Implemented in [utils/messageCrypto.js](./utils/messageCrypto.js):
- **Format:** `enc:v1:<iv_base64>:<authTag_base64>:<ciphertext_base64>`
- **Algorithm:** `aes-256-gcm` with a fresh random 12-byte IV per message and 16-byte authentication tag (tamper-evident).
- **Hook placement:** Encrypts inside `messageSchema.pre('save')` **after** Mongoose `maxlength: 2000` validation so full 2000-character messages never fail validation due to base64 expansion.
- **Transparent decryption:** Performed in `formatMessagePayload` (covers REST history, live Socket broadcasts, `replyTo` previews, and aggregated `lastMessage` previews) and `Message.toJSON`.
- **Backward compatibility:** Non-prefixed legacy plaintext messages remain readable.
- **Demo CLI:** `npm run decrypt -- "enc:v1:..."` ([utils/decrypt.js](./utils/decrypt.js)).

---

## 6. Media Storage Strategy

Implemented in [middleware/uploadMiddleware.js](./middleware/uploadMiddleware.js) and [utils/mediaUpload.js](./utils/mediaUpload.js):
- **Allowed MIME types & limits:**
  - Images (`jpg`, `png`, `webp`, `gif`): **15 MB**
  - Videos (`mp4`, `webm`, `mov`, `ogv`): **50 MB**
  - Audio (`mp3`, `m4a`, `ogg`, `wav`, `webm`): **20 MB**
  - Documents (`pdf`: **20 MB**, `txt`: **5 MB**)
- **Storage selection:** Automatically uses Cloudinary's signed HTTP REST API when `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, and `CLOUDINARY_API_SECRET` are configured; otherwise writes UUID-named files to `/uploads` served with `X-Content-Type-Options: nosniff`.
- **Cleanup:** Deleting a media message for everyone triggers best-effort file/asset deletion.

---

## 7. WebRTC Audio / Video Call Signaling

Implemented in [utils/chatSocket.js](./utils/chatSocket.js) using a **mesh topology** (ideal for 1-to-1 and small/medium group calls):

```mermaid
sequenceDiagram
  participant A as Caller
  participant S as BoomChat Socket.io
  participant B as Callee(s)

  A->>S: call:start { roomId, callType }
  S->>B: call:incoming { callId, roomId, callType, caller }
  S-->>A: ack { call } (45s auto-miss timer starts)
  B->>S: call:join { callId }
  S-->>B: ack { call, existingParticipants: [A] }
  S->>A: call:participantJoined { participant: B }
  B->>S: call:offer { callId, targetUserId: A, offer }
  S->>A: call:offer { fromUserId: B, offer }
  A->>S: call:answer { callId, targetUserId: B, answer }
  S->>B: call:answer { fromUserId: A, answer }
  A<<->>B: call:iceCandidate relay (direct P2P media begins)
  A->>S: call:leave { callId }
  S->>B: call:ended { reason, durationSeconds }
  S->>B: chatMessage { type: "call", text: "Video call ended • 2m 15s" }
```

- ICE servers fetched from `GET /api/v1/rooms/call/ice-servers` (Google STUN + optional `TURN_URL`/`TURN_USERNAME`/`TURN_CREDENTIAL`).
- Mid-call join supported via `GET /api/v1/rooms/:roomId/call` and `call:activeUpdated` banners.
- Auto-cleans up on disconnect and persists `type: 'call'` history pills (`ended`, `missed`, `declined`).

---

## 8. REST API Reference

Interactive Swagger UI with **Try It Out** and **Bearer JWT persistence** is hosted at:
- **`GET /api-docs`**
- **`GET /api-docs.json`**

Source specification: [config/swagger.js](./config/swagger.js).

---

## 9. Socket.io Protocol Reference

Every connection authenticates via `io.use()` using `socket.handshake.auth.token` (refresh tokens are rejected) and joins both its socket ID and personal room `user:<userId>`.

### Client → Server Events
- `joinRoom` `{ roomId }` — Leaves previous chat rooms, checks private access, emits `onlineUsers`, marks unread messages as read.
- `leaveRoom` `{ roomId }` — Leaves room, clears typing, updates `onlineUsers`.
- `markAsRead` `{ roomId }` — Triggers blue double ticks (`messagesRead`).
- `chatMessage` `{ roomId, text, replyTo? }` — Validates access, block, private-account approval, and `adminsOnlyChat`; encrypts & saves; broadcasts `chatMessage` & `newMessageNotification`.
- `reactMessage` `{ roomId, messageId, emoji }` — Toggle/replace emoji reaction.
- `typing` `{ roomId, isTyping }` — Broadcasts to others in room (auto-clears on send/leave/disconnect).
- `call:start`, `call:join`, `call:decline`, `call:leave`, `call:offer`, `call:answer`, `call:iceCandidate`, `call:mediaState`.

### Server → Client Events
- `onlineUsers`, `typing`, `userPresenceUpdated`
- `chatMessage`, `systemMessage`, `messageEdited`, `messageDeleted`, `messageReactionUpdated`, `chatCleared`
- `messagesDelivered`, `messagesRead`, `newMessageNotification`
- `roomCreated`, `roomUpdated`, `roomDeleted`, `memberRemoved`
- `joinRequestReceived`, `joinRequestResolved`, `dmRequestReceived`, `dmRequestResolved`, `userBlockUpdated`
- `call:incoming`, `call:activeUpdated`, `call:participantJoined`, `call:participantLeft`, `call:mediaStateUpdated`, `call:offer`, `call:answer`, `call:iceCandidate`, `call:declined`, `call:ended`
- `error` `{ event, message }`

---

## 10. Verification & Testing

- **Unit tests:** `npm test` runs [tests/auth.test.js](./tests/auth.test.js) (20 tests covering JWT signing, OTP hashing/expiry/cooldown, Brevo rollback, simple password validation, refresh token rotation & reuse detection, logout, forgot/reset/update password, profile sync, and middleware guards).
- **Production note on horizontal scaling:** In-memory presence (`onlineRoomUsers`, `onlineUsersGlobal`) and active call maps (`activeCalls`, `activeRoomCalls`) work for a single Node.js instance; for multi-instance scaling, attach the Socket.io Redis adapter and move ephemeral state into Redis.
