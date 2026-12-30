# BoomChat — Round 2 Task Submission Document

**Task Title:** Real-Time Chat Website (with Optional React Native CLI Android Mobile App)
**Candidate Name:** Vineel Dongri
**Email:** dongrivinil@gmail.com
**Submission Date:** December 30, 2026

---

## 1. Quick Submission Links

| Resource | Link |
| --- | --- |
| **Live Web Frontend (React CRA)** | `[PASTE_NETLIFY_OR_VERCEL_FRONTEND_URL]` |
| **Live Backend API (Node.js / Express)** | `[PASTE_RENDER_OR_RAILWAY_BACKEND_URL]` |
| **Swagger API Docs (OpenAPI 3.0)** | `[PASTE_BACKEND_URL]/api-docs` |
| **Health Check Endpoint** | `[PASTE_BACKEND_URL]/api/health` |
| **GitHub — Backend Repository (Public)** | `[PASTE_BACKEND_GITHUB_URL]` |
| **GitHub — Frontend Web Repository (Public)** | `[PASTE_FRONTEND_GITHUB_URL]` |
| **GitHub — Mobile App Repository (Public)** | `[PASTE_MOBILE_GITHUB_URL]` |
| **Android APK (Google Drive — Viewer Access)** | `[PASTE_GOOGLE_DRIVE_APK_LINK]` |
| **MongoDB Atlas (Cluster / Read-Only Info)** | `[PASTE_MONGODB_CLUSTER_INFO_OR_READ_ONLY_URI]` |

> **Security Tip for MongoDB Link:** Do **not** share a read/write admin URI with full delete permissions in a public doc. Create a dedicated **read-only** MongoDB Atlas database user (`read` role on your `boomchat` database) or provide the Atlas cluster info + MongoDB Compass screenshot.

---

## 2. Project Overview

**BoomChat** is a full-stack, WhatsApp/Telegram-inspired real-time messaging and calling platform built with **100% compliant tech stack** across three repositories:

1. **Backend (`boomchat-backend`)** — Node.js (ES Modules), Express.js, Socket.io, MongoDB (Mongoose), JWT, Brevo Email OTP, AES-256-GCM Encryption at Rest, Multer + Cloudinary/local uploads, WebRTC signaling, Firebase Cloud Messaging (FCM), and OpenAPI 3.0 Swagger UI.
2. **Web Frontend (`boomchat-frontend`)** — Pure **Create React App (React 18)** with native `fetch` API client (no Axios, no Next.js, no Tailwind CSS), Socket.io Client, WebRTC, and Web Audio API notification sounds & ringtones.
3. **Android Mobile App (`boom-chat-app`)** — Pure **React Native CLI (Android)** using `StyleSheet.create` (no Expo, no Tailwind/NativeWind, no Axios), AsyncStorage cache-first instant loading, Socket.io Client, WebRTC audio/video calling with screen share, voice messages, and Notifee + FCM push integration.

---

## 3. Compliance with Task PDF Requirements

| PDF Requirement | Status | Details |
| --- | --- | --- |
| Node.js (Express) backend | ✅ Completed | REST API (`/api/v1/*`) + Socket.io integrated on HTTP server |
| React.js (`create-react-app`) web frontend | ✅ Completed | Responsive WhatsApp Web-style layout with light/dark themes |
| Real-time communication via Socket.io | ✅ Completed | Exact required events: `joinRoom`, `chatMessage`, `typing`, `onlineUsers` + extended events |
| MongoDB database & history retention | ✅ Completed | Models: `User`, `Room`, `Message` with indexes and deterministic chronological history |
| No Next.js & No Tailwind CSS | ✅ Completed | Verified across web, mobile, and backend |
| Room-based & 1-to-1 messaging | ✅ Completed | Seeded `"General"`, multiple independent rooms, deduplicated 1-to-1 DMs (`directKey`) |
| Optional React Native CLI Android app | ✅ Completed | WhatsApp-inspired Android UI + APK ready |

---

## 4. Key Features Implemented (Beyond Basic Requirements)

### A. Authentication & Security (Backend + Web + Mobile)
- **Brevo Email OTP Verification** — Real 6-digit OTP verification on signup (`POST /api/v1/auth/signup`, `/verify-otp`, `/resend-otp` with 60s cooldown, SHA-256 hashing, timing-safe comparison, 5-attempt cap).
- **Access JWT + Rotating HttpOnly Refresh Cookies** — 15-minute access token + 7-day `HttpOnly` refresh cookie with reuse detection and `passwordChangedAt` invalidation.
- **Complete Password Flow** — Login by email or username, Forgot Password OTP, Verify Reset OTP, Reset Password, Update Password, Logout.
- **AES-256-GCM Encryption at Rest** — All user messages and media captions are encrypted into `enc:v1:<iv>:<authTag>:<ciphertext>` before saving in MongoDB and decrypted automatically for authorized users. Includes demo CLI: `npm run decrypt -- "enc:v1:..."`.
- **Unverified User Filtering** — Unverified accounts are blocked from login (`403`) and hidden from user discovery/search.

### B. Groups, Accounts & Permissions (WhatsApp-Style)
- **Public & Private Groups** — Public groups allow instant join (`POST /api/v1/rooms/:roomId/join`); private groups require Owner/Admin approval (`GET/POST /api/v1/rooms/:roomId/requests`).
- **Role Management** — Owner & Admin roles, promote/demote admins, add member with search & direct `"Admin"` toggle, remove member (evicts active sockets), leave group (auto ownership transfer), delete group (default `"General"` protected).
- **Admins-Only Chat Toggle** — Restrict sending to Owner & Admins in real time.
- **Public & Private User Accounts** — Direct message public users immediately; private accounts require DM request approval.
- **Block & Unblock** — Blocks DMs, media, and calls in both directions.
- **System Activity Pills** — Centered notices persisted & broadcasted to everyone (e.g., `"vinil added appi"`, `"bob left the group"`, `"alice made bob an admin"`).

### C. Rich Messaging, Media & Calls
- **Single / Double / Blue Double Ticks** — Live `sent` (`✓`), `delivered` (`✓✓`), and `read` (blue `✓✓`) receipts + unread badges + `lastMessage` previews + global `online` / `last seen`.
- **Photo, Video, Audio/Voice Notes & Documents** — Multipart upload via Multer (Cloudinary HTTP API or local `/uploads` fallback with `X-Content-Type-Options: nosniff`).
- **Voice Message Recording & Playback** — Built-in `MediaRecorder` on web and native Android recorder on mobile, with duration saved and single-active playback.
- **Emoji Reactions, Reply-to, Edit, Clear Chat, Delete (Me / Everyone)** — Full interactive message lifecycle with safe clickable links.
- **1-to-1 & Group Audio/Video Calling (WebRTC Mesh)** — Signaling over Socket.io (`call:start`, `call:join`, `call:offer`, `call:answer`, `call:iceCandidate`, `call:mediaState`, `call:leave`, `call:decline`), tap-to-swap PiP & group spotlight, screen sharing, 45s missed-call timeout, and persistent call log pills.
- **Notifications & Sounds** — Message chimes, incoming ringtone, outgoing ringback caller tune, browser notifications (web), Notifee + FCM high-priority data-only push support (mobile).
- **Instant Cache-First Loading** — In-memory/AsyncStorage caching so switching chats renders instantly with silent background sync.

---

## 5. Screenshots

*(Insert your screenshots here before exporting to PDF!)*

1. **Web App — Auth / Email OTP Verification Screen**
2. **Web App — Group Chat & Direct Messages (Light / Dark Mode)**
3. **Web App — Group Info / Admin Settings & Live Video Call**
4. **Mobile App (Android) — WhatsApp-Style Chat List, Chat Screen & Video Call**
5. **Backend — Swagger UI (`/api-docs`)**
6. **Database — MongoDB Compass showing `enc:v1:...` encrypted messages**

---

## 6. How to Run Locally

### Backend (`boomchat-backend`)
```bash
git clone [PASTE_BACKEND_GITHUB_URL]
cd boomchat-backend
npm install
cp .env.example .env   # Fill MONGO_URI, JWT_SECRET, MESSAGE_ENCRYPTION_KEY, BREVO_API_KEY, EMAIL_FROM, CLIENT_URL
npm run dev            # Runs at http://localhost:5000 | Swagger: http://localhost:5000/api-docs
npm test               # Runs 20 automated unit tests
```

### Web Frontend (`boomchat-frontend`)
```bash
git clone [PASTE_FRONTEND_GITHUB_URL]
cd boomchat-frontend
npm install
cp .env.example .env   # Set REACT_APP_API_URL=http://localhost:5000/api/v1 & REACT_APP_SOCKET_URL=http://localhost:5000
npm start              # Runs at http://localhost:3000
```

### Android Mobile App (`boom-chat-app`)
```bash
git clone [PASTE_MOBILE_GITHUB_URL]
cd boom-chat-app
npm install
# Update API_BASE_URL & SOCKET_URL in src/config.ts
npx react-native run-android
```

---

## 7. API & Real-Time Summary

- **Interactive Swagger Docs:** `[PASTE_BACKEND_URL]/api-docs`
- **REST Groups:** `/api/v1/auth/*`, `/api/v1/users/*`, `/api/v1/rooms/*`, `/api/health`
- **Core Socket.io Events:** `joinRoom`, `leaveRoom`, `chatMessage`, `typing`, `onlineUsers`, `markAsRead`, `reactMessage`, `call:start`, `call:join`, `call:offer`, `call:answer`, `call:iceCandidate`, `call:mediaState`, `call:decline`, `call:leave`
