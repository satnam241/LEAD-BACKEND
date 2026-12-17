# LEAD-BACKEND — Multi-Tenant AI Lead Management & WhatsApp Automation Engine

A production-ready **Node.js + Express 5 + TypeScript + MongoDB + Redis + BullMQ** backend powering a multi-tenant real estate / sales CRM with **WhatsApp AI sales automation**, **Facebook Lead Ads ingestion**, **Google Calendar visit scheduling**, **real-time WebSocket + Web Push alerts**, **dynamic lead scoring**, **auto round-robin assignment**, and **anti-ban WhatsApp campaign broadcasting**.

---

## Table of Contents

1. [System Architecture](#1-system-architecture)
2. [Core Concepts Explained](#2-core-concepts-explained)
   - [Multi-Tenant SaaS Model & Plan Limits](#21-multi-tenant-saas-model--plan-limits)
   - [Lead Ingestion & Auto Round-Robin Assignment](#22-lead-ingestion--auto-round-robin-assignment)
   - [Dynamic Lead Scoring (0–100)](#23-dynamic-lead-scoring-0100)
   - [WhatsApp Automation & Baileys Session Architecture](#24-whatsapp-automation--baileys-session-architecture)
   - [AI Sales Engine, CRM Function Calling & Query Caching](#25-ai-sales-engine-crm-function-calling--query-caching)
   - [Redis & BullMQ Queue Infrastructure](#26-redis--bullmq-queue-infrastructure)
   - [Real-Time Alerts: Socket.IO, Web Push & Admin WhatsApp](#27-real-time-alerts-socketio-web-push--admin-whatsapp)
   - [Campaign Funnel Analytics & Anti-Ban Pacing](#28-campaign-funnel-analytics--anti-ban-pacing)
3. [Project Structure](#3-project-structure)
4. [API Route Groups](#4-api-route-groups)
5. [Environment Variables](#5-environment-variables)
6. [Local Development Setup](#6-local-development-setup)
7. [Production VPS Deployment & CI/CD](#7-production-vps-deployment--cicd)

---

## 1. System Architecture

```mermaid
flowchart LR
    FB["Facebook Lead Ads Webhook"] -->|"POST /api/webhook"| Express["Express 5 API (:4520)"]
    WA["WhatsApp (Baileys / Twilio)"] <-->|"Messages & Receipts"| Chatbot["Chatbot & AI Chat Service"]
    UI["Frontend Dashboard (React)"] <-->|"REST + Socket.IO"| Express

    Express --> Mongo[("MongoDB\n(Mongoose)")]
    Express <--> Redis[("Redis 8\nCache, Locks, Counters")]
    Express --> Queues["BullMQ Queues"]

    Queues --> W1["campaign-broadcast"]
    Queues --> W2["followup-jobs"]
    Queues --> W3["webhook-ingest"]
    Queues --> W4["llm-training-sync"]

    Chatbot <-->|"Zero-Token Hit"| AICache["AI Reply Cache (Redis)"]
    Chatbot -->|"Cache Miss"| LLM["Multi-Provider LLM Pool\n(Gemini / OpenAI / Groq / Local)"]
    LLM <-->|"Function Calling"| Tools["AI CRM Tools\n(Google Calendar + Follow-ups)"]

    Express --> Realtime["Notification Dispatcher"]
    Realtime --> Socket["Socket.IO (+ Redis Adapter)"]
    Realtime --> Push["Web Push (VAPID)"]
    Realtime --> AdminWA["Admin WhatsApp Alert"]
```

### Design Principles
- **Graceful Degradation:** If Redis is disabled or unavailable in local development (`REDIS_ENABLED=false`), BullMQ queues, caching, and pacing fall back safely to in-memory / `setImmediate` execution without crashing the API.
- **Tenant Isolation:** Nearly every model (`Lead`, `Campaign`, `Assignee`, `Project`, `BotFlow`, `Template`, `Activity`, `PushSubscription`) is scoped by `tenantId`, resolved from JWT claims via `adminAuth` / `getTenantFilter`.
- **Non-Blocking Ingestion:** Webhooks and mass campaigns return immediately to callers and offload heavy work (Graph API lookups, welcome messages, delayed follow-up reminders, WhatsApp blasts) into durable Redis-backed BullMQ workers.

---

## 2. Core Concepts Explained

### 2.1 Multi-Tenant SaaS Model & Plan Limits
- **Tenants & Plans (`models/tenant.model.ts`, `models/plan.model.ts`):** Supports a master tenant plus self-serve SaaS tenants subscribed to tiered `Plan` quotas (e.g., monthly lead caps enforced via `services/tenantLimitService.ts`).
- **Role Hierarchy:** Supports `super_admin`, `tenant_admin` / `admin`, and `team_member`, enforced in `middleware/adminAuth.ts` and `services/realtimeService.ts`.
- **SaaS Billing & Onboarding:** `routes/saasAuth.routes.ts`, `routes/plan.routes.ts`, `routes/tenantSettings.routes.ts`, and `routes/superAdmin.routes.ts` manage signups, plan upgrades (Razorpay integration via `RAZORPAY_KEY_ID` / `RAZORPAY_KEY_SECRET`), per-tenant WhatsApp/Google Calendar credentials, and super-admin controls.

---

### 2.2 Lead Ingestion & Auto Round-Robin Assignment
Leads enter the CRM from **Facebook Lead Ads** (`routes/fbWebhook.ts`), **WhatsApp** (`services/chatbotService.ts`), **CSV/Excel bulk import** (`controllers/admin.controller.ts`), or **manual creation** (`controllers/leadController.ts`).

**How Auto Round-Robin Assignment works (`services/leadAssignmentService.ts`):**
1. When a new lead arrives without a manual `assignedTo`, `autoAssignLead()` fetches active agents (`Assignee` where `isActive !== false`) for that tenant.
2. **Rule Filtering:**
   - **Project match:** If agents specify `projectIds`, agents matching the lead's `projectId` are prioritized.
   - **Budget match:** `parseBudgetLakhs()` parses Indian real-estate budget strings (e.g., `"45L"`, `"1.2 Cr"`, `"50 Lakh"`) and filters agents whose `[minBudgetLakhs, maxBudgetLakhs]` range covers the lead.
   - If strict filters match zero agents, it gracefully falls back to all active agents for that tenant so no lead stays unassigned.
3. **Fair Pointer Selection:** Uses an atomic Redis counter (`rr:assign:<tenantId>`) for O(1) rotation across restarts, falling back to sorting by `lastAssignedAt` ascending if Redis is offline.
4. Stamps `assignedTo`, `assignedBy: 'Auto Round-Robin'`, and `assignedAt`. When an agent replies or updates status (`services/messageService.ts`, `controllers/leadController.ts`), `firstResponseAt` is recorded to power **Avg Response Time** and **Conversion Rate** in `GET /api/assignees/performance`.

---

### 2.3 Dynamic Lead Scoring (0–100)
`services/leadScoringService.ts` computes an objective **0–100 priority score** plus human-readable `scoreFactors` (stored on `Lead.leadScore` and `Lead.scoreFactors`):
- **Signals Scored:**
  - Buyer intent & WhatsApp temperature (`Hot` / `Warm` / `Cold`)
  - Site visit booked or requested (`Visitor` status / AI booking tool)
  - Active scheduled follow-up (`followUp.active`)
  - Budget provided (`whatIsYourBudget`) & verified phone (`phoneVerified`)
  - Purchase timeline urgency (`immediate` / `within 1 month` vs long-term)
  - Funnel progression (`Negotiation`, `Closed`, etc.)
  - Engagement signals (media/brochure requested, callback requested, multi-turn conversation count)
- **Where It Applies:**
  - `GET /api/admin/leads?sortBy=score` sorts leads highest-to-lowest priority.
  - All follow-up endpoints (`listFollowUps`, `getDueFollowUps`, `getOverdueFollowUps` in `controllers/followup.controller.ts`) prioritize higher-scoring leads first.

---

### 2.4 WhatsApp Automation & Baileys Session Architecture
- **Multi-Session Baileys (`services/baileysService.ts`, `routes/baileys.routes.ts`):**
  - Each tenant can connect their own WhatsApp Business / personal number via QR code (`qrcode`).
  - Auth credentials persist on disk (`auth_info_baileys` / `baileys_auth`) and restore automatically on server startup (`startAllConnectedTenantSessions()`).
- **Rule Bot + AI Hybrid (`services/chatbotService.ts`, `routes/botFlow.routes.ts`):**
  - Supports structured question-flow bots (`BotFlow`, `ConversationState`) as well as free-form conversational AI (`aiChatService.ts`).
  - Tracks message delivery & blue-tick read receipts from Baileys to feed real-time campaign analytics.
- **Voice & Media Support:** Supports voice-note transcription (`services/audioTranscriptionService.ts` using Gemini Audio / Groq Whisper) and rich project media delivery (Cloudinary PDF brochures, floor plans, photos via `services/cloudinaryService.ts`).

---

### 2.5 AI Sales Engine, CRM Function Calling & Query Caching

1. **Multi-Provider LLM Pool (`services/llmService.ts`):**
   - Rotates through a pool of `GEMINI_API_KEYS` with automatic per-key cooldown tracking on rate limits (`429`), and supports failover/selection across **Gemini**, **OpenAI**, **Groq**, and **Local Llamafile / Ollama** (`LLM_BASE_URL`).
   - Periodic knowledge synchronization & automated training (`services/automatedLlmTrainingService.ts`, `services/projectKnowledgeService.ts`).

2. **CRM & Google Calendar Tool Calling (`services/aiToolsService.ts`):**
   During a live WhatsApp conversation, the AI can invoke 4 verified tools on behalf of the lead:
   - `check_calendar_availability(date, time?)` — Checks Google Calendar busy slots (`services/googleCalendar.service.ts`) + CRM follow-ups in `Asia/Kolkata` (IST) and returns open slots.
   - `book_or_reschedule_site_visit(dateTimeISO, notes?)` — Verifies the slot is free, creates/updates the Google Calendar event, updates the CRM lead status/follow-up, schedules an exact BullMQ alert, and fires real-time admin alerts.
   - `schedule_followup_or_call(type, dateTimeISO, notes?)` — Schedules a phone callback or CRM follow-up reminder (`FollowUpLog` + BullMQ delayed job) and notifies the team.
   - `get_lead_current_schedule()` — Reads the buyer's currently booked visit, call, or follow-up directly from MongoDB.

3. **Zero-Token AI Reply Cache (`services/aiCacheService.ts`):**
   - Normalizes incoming buyer FAQs (strips filler words, sorts remaining tokens, hashes with SHA-1) into Redis keys `cache:ai:reply:<tenantId>:<projectId>:<lang>:<hash>` (TTL: **6 hours**).
   - **Safety Bypass:** Personal, time-sensitive, or action queries (`visit`, `book`, `kal`, `today`, `budget`, `brochure`, `callback`, `agent`, first turn, etc.) bypass the cache and always invoke live LLM + tools.
   - Project knowledge snippets are also cached for **15 minutes** (`PROJECT_FACTS_TTL_SEC`) and invalidated whenever project details are updated.

---

### 2.6 Redis & BullMQ Queue Infrastructure
Configured in `config/redis.ts` and `queues/queueRegistry.ts`, with 4 dedicated queues and workers (`workers/`):

| Queue Name (`QUEUE_NAMES`) | Worker | Responsibility |
| :--- | :--- | :--- |
| `campaign-broadcast` | `campaign.worker.ts` | Processes bulk WhatsApp campaign sends with pacing, retries (`attempts: 2`), and live Socket.IO progress. |
| `followup-jobs` | `followup.worker.ts` | Runs IST BullMQ cron schedulers (`0 9 * * *` daily digest, `*/5 * * * *` exact-time sweep, `30 11,17 * * *` inactive nudges, `0 20 * * *` owner summary) plus **exact-timestamp delayed alerts** (`scheduleExactFollowUpAlert`). |
| `webhook-ingest` | `webhook.worker.ts` | Ingests Facebook Lead Ads webhook payloads (`fb-lead-ingest`) and dispatches delayed auto-welcome messages (`fb-welcome`). |
| `llm-training-sync` | `training.worker.ts` | Periodically syncs CRM conversations & project data to the LLM training store. |

> **Important Redis Requirement:** Production Redis MUST run with `maxmemory-policy noeviction` and `appendonly yes` so BullMQ job keys and delayed timers are never silently evicted under memory pressure.

---

### 2.7 Real-Time Alerts: Socket.IO, Web Push & Admin WhatsApp
Managed by `services/realtimeService.ts` and `services/notificationDispatcher.ts`:
- **Authenticated Socket.IO:** Clients authenticate via JWT in handshake (`socket.handshake.auth.token`), join tenant rooms, and optionally scale horizontally using `@socket.io/redis-adapter`.
  - Emits `lead:alert` (hot leads, booked site visits, callbacks, due follow-ups) and `campaign:progress` (live sent/failed/paused counts).
- **Web Push (VAPID):** Browsers subscribe via `POST /api/notifications/subscribe` (`PushSubscription` model). Alerts arrive even when the CRM tab is closed. Uses `VAPID_PUBLIC_KEY` / `VAPID_PRIVATE_KEY` from `.env` (or auto-generates & persists keys in Redis under `config:vapid:keypair`).
- **Admin WhatsApp Alerts:** High-priority alerts (`visit_booked`, `callback_requested`, `hot_lead`, `followup_due`) can also be delivered directly to `ADMIN_WHATSAPP_PHONE` via connected Baileys/WhatsApp transport.

---

### 2.8 Campaign Funnel Analytics & Anti-Ban Pacing
- **Anti-Ban Pacing (`services/campaignPacingService.ts`):**
  - Per-tenant configuration (`GET/PUT /api/campaigns/pacing`) stored in Redis (`config:campaign:pacing:<tenantId>`) controls `dailyCap`, `minDelayMs`, `maxDelayMs`, and `warmUpMode` (halves daily cap and increases random inter-message delay for newer numbers).
  - Tracks daily volume in IST (`campaign:daily:sent:<tenantId>:<YYYY-MM-DD>`).
  - If a running campaign hits the daily cap mid-blast, it pauses gracefully (`status: 'Paused'`, `pausedReason`) rather than failing or risking a WhatsApp number ban, and can be resumed later via `POST /api/campaigns/:id/resume`.
- **Conversion Funnel (`GET /api/campaigns/:id/analytics`):**
  - Computes live `Sent -> Delivered -> Read -> Replied -> Visit Booked` (+ `Failed`) metrics per campaign using Baileys delivery/read acknowledgements and lead replies/status progression.

---

## 3. Project Structure

```text
LEAD-BACKEND/
├── server.ts                  # App bootstrap, Express security/CORS, DB/Redis/Workers/Socket.IO init, graceful shutdown
├── config/
│   ├── redis.ts               # Shared ioredis client, BullMQ connection builder, JSON cache helpers
│   ├── google.ts              # Google OAuth2 configuration
│   ├── audienceMap.ts         # Campaign audience query mappings
│   └── conversationFlow.ts    # Default rule-based chatbot flow steps
├── database/                  # MongoDB connection setup (DB.ts)
├── middleware/
│   ├── adminAuth.ts           # JWT auth + tenant scoping (getTenantFilter)
│   ├── security.middleware.ts # NoSQL injection sanitizer, CORS whitelist, startup security audit
│   ├── upload.ts              # Multer file upload handlers
│   └── reminder.ts            # Reminder middleware helpers
├── models/                    # Mongoose schemas (Lead, Campaign, Assignee, Tenant, Plan, Project, etc.)
├── queues/                    # BullMQ queue definitions & schedulers (campaign, followup, webhook, training)
├── workers/                   # BullMQ worker processors + startup/shutdown lifecycle
├── controllers/               # Route handlers for leads, admin stats, campaigns, follow-ups, AI, SaaS
├── routes/                    # Express routers mounted under /api/*
├── services/                  # Business logic (AI chat, tools, cache, Baileys, scoring, round-robin, pacing, Web Push)
├── cron-jobs/                 # Legacy local cron definitions (superseded by BullMQ job schedulers when Redis is active)
├── public/uploads/            # Static uploaded brochures/media served with permissive CORS & frame headers
└── .github/workflows/         # CI/CD GitHub Actions workflow (deploy-backend.yml)
```

---

## 4. API Route Groups

All routes are mounted in `server.ts`:

| Mount Path | Module | Purpose |
| :--- | :--- | :--- |
| `GET /` & `GET /health`, `/api/health` | `server.ts` | Uptime, timestamp, and Redis connection health (`connected` vs `fallback`). |
| `/api/webhook` | `routes/fbWebhook.ts` | Facebook Lead Ads webhook verification (`GET`) & leadgen ingestion (`POST`). |
| `/api/webhook/twilio` | `routes/whatsappWebhook.ts` | Twilio WhatsApp incoming webhook handler. |
| `/api/leads` | `routes/leads.route.ts` | Lead CRUD, bulk delete/restore, scoring triggers. |
| `/api/admin` | `routes/admin.routes.ts` | Admin auth, paginated/sorted leads (`?sortBy=score`), CSV/Excel import & export, `/stats/summary` (`byStatus` + `bySource`), daily reports. |
| `/api/assignees` | `routes/assigneeRoutes.ts` | Sales agent CRUD, round-robin project/budget rules (`PATCH /:id`), and `GET /performance`. |
| `/api/campaigns` | `routes/campaign.routes.ts` | Campaign create/send/resume, stats, audience counts, anti-ban pacing (`GET/PUT /pacing`), and funnel analytics (`GET /:id/analytics`). |
| `/api/followup` | `routes/followup.routes.ts` | Schedule, list, due, overdue (prioritized by `leadScore`), acknowledge, reschedule, and resolve follow-ups. |
| `/api/messages` | `routes/message.routes.ts` | Direct lead WhatsApp/Email messaging & first-response timestamping. |
| `/api/templates` | `routes/template.routes.ts` | WhatsApp text & media/ad campaign templates + image uploads. |
| `/api/baileys` | `routes/baileys.routes.ts` | WhatsApp QR connection status & session reset per tenant. |
| `/api/ai-chat` | `routes/aiChat.routes.ts` | AI conversation history, manual testing, and learning/training endpoints. |
| `/api/projects` | `routes/project.routes.ts` | Real-estate project knowledge base, brochures, PDF proxy preview, and media. |
| `/api/bot-flow` | `routes/botFlow.routes.ts` | Rule-based WhatsApp bot flow & settings configuration. |
| `/api/lead-interest` | `routes/leadInterest.routes.ts` | Hot / Warm / Cold temperature updates and analytics. |
| `/api/fb-forms` | `routes/fbForm.routes.ts` | Facebook Lead Form -> Project/Tenant mapping. |
| `/api/google` | `routes/google.routes.ts` | Google Calendar OAuth callback & availability/event sync. |
| `/api/activity` | `routes/activity.routes.ts` | Per-lead audit activity timeline. |
| `/api/notifications` | `routes/notification.routes.ts` | VAPID public key, Web Push browser subscribe/unsubscribe, and test alerts. |
| `/api/plans`, `/api/saas`, `/api/tenant`, `/api/super-admin` | SaaS Routers | Plan management, SaaS tenant auth/registration, tenant settings, and super-admin console. |

---

## 5. Environment Variables

Create a `.env` file in the project root (see `.env.example` for a starter template):

### Core, Database & Security
- `PORT` — HTTP server port (default: `4520`)
- `NODE_ENV` — `development` or `production`
- `MONGO_URI1` — MongoDB connection string
- `JWT_SECRET` — Secret used to sign/verify admin, SaaS, and Socket.IO JWT tokens
- `JWT_REFRESH_SECRET` — Refresh token secret
- `ALLOWED_ORIGINS`, `FRONTEND_URL`, `FRONTEND_URL1` — Allowed CORS origins in production

### Redis & BullMQ
- `REDIS_ENABLED` — Set to `false` to bypass Redis in local dev; omit or `true` in production
- `REDIS_URL` — Full connection URL, e.g. `redis://:password@127.0.0.1:6379/0` (or `rediss://` for TLS)
- `REDIS_HOST`, `REDIS_PORT`, `REDIS_USERNAME`, `REDIS_PASSWORD`, `REDIS_DB`, `REDIS_TLS` — Alternative discrete Redis settings

### AI / LLM & Training
- `GEMINI_API_KEYS`, `GEMINI_MODEL`, `GEMINI_AUDIO_MODEL` — Comma-separated Gemini API keys for automatic rotation/failover
- `OPENAI_API_KEY`, `OPENAI_BASE_URL`, `OPENAI_MODEL` — OpenAI credentials
- `GROQ_API_KEY`, `GROQ_MODEL`, `GROQ_WHISPER_MODEL` — Groq LLM & Whisper audio transcription
- `LLM_BASE_URL`, `LLM_MODEL`, `LLM_TIMEOUT_MS`, `LLM_MAX_TOKENS` — Local LLM server (e.g., Llamafile / Ollama)
- `AI_CHATBOT_ENABLED`, `AI_HISTORY_MESSAGES`, `AI_MAX_REPLY_CHARS` — Chatbot behavior & context tuning
- `SHARESAMPATTI_LLM_URL`, `SHARESAMPATTI_SYNC_INTERVAL_MINS` — Automated LLM training sync

### WhatsApp, Facebook & Media
- `BAILEYS_AUTH_FOLDER` — Folder for Baileys multi-device session files
- `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_WHATSAPP_NUMBER` — Twilio WhatsApp fallback
- `WHATSAPP_API_URL`, `WHATSAPP_CLOUD_API`, `WHATSAPP_TOKEN`, `WHATSAPP_PHONE` — WhatsApp Cloud API config
- `FB_VERIFY_TOKEN`, `FB_PAGE_ACCESS_TOKEN`, `FB_GRAPH_VERSION`, `META_GRAPH_API_VERSION` — Facebook Lead Ads webhook & Graph API
- `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, `CLOUDINARY_API_SECRET`, `CLOUDINARY_FOLDER`, `CLOUDINARY_KEY_NAME`, `CLOUDINARY_URL` — Brochure & media uploads

### Notifications, Email, Google Calendar & Payments
- `VAPID_SUBJECT`, `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` — Web Push notification keys
- `ADMIN_WHATSAPP_PHONE`, `SUPPORT_PHONE` — Default admin alert phone numbers
- `EMAIL_GOOGLE_USER`, `EMAIL_GOOGLE_CLIENT_ID`, `EMAIL_GOOGLE_CLIENT_SECRET`, `EMAIL_GOOGLE_REFRESH_TOKEN`, `GMAIL_APP_PASSWORD`, `EMAIL_PASS`, `EMAIL_PASSWORD`, `SMTP_PASS`, `SUPPORT_EMAIL`, `SUPPORT_EMAIL1` — Email alerts & password resets
- `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REDIRECT_URI` — Google Calendar OAuth
- `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET` — SaaS plan checkout

---

## 6. Local Development Setup

```bash
# 1. Install dependencies
npm install

# 2. Configure environment
cp .env.example .env
# Fill in MongoDB URI, JWT_SECRET, LLM keys, Cloudinary, etc.

# 3. Start development server with hot reload (runs server.ts via ts-node-dev)
npm run dev

# 4. Build TypeScript -> dist/
npm run build

# 5. Run compiled production bundle
npm start
```

Verify server & Redis status:
```bash
curl http://localhost:4520/health
# {"status":"ok","uptime":...,"redis":"connected","timestamp":"..."}
```

---

## 7. Production VPS Deployment & CI/CD

### Required Server Components
1. **Node.js 20** (via NVM) + **PM2** (`pm2 start dist/server.js --name backend`)
2. **MongoDB**
3. **Redis 6.2+ / 8.x** configured for BullMQ persistence:
   - `bind 127.0.0.1`
   - `daemonize no` & `supervised systemd`
   - `appendonly yes`
   - `maxmemory-policy noeviction`
4. **Nginx Reverse Proxy** forwarding HTTP **and WebSocket (`Upgrade` / `Connection`)** headers to `127.0.0.1:4520`, with `client_max_body_size 250M;` for brochure/PDF/media uploads.

### Automated Deployment (`.github/workflows/deploy-backend.yml`)
Every push to `main` triggers GitHub Actions over SSH:
1. Connects to `/var/www/LEAD-BACKEND` on the VPS and resets to `origin/main`
2. Runs `npm ci` and `npm run build`
3. Reloads PM2 process `backend` (`pm2 restart backend --update-env && pm2 save`)
4. Ensures Nginx `client_max_body_size 250M;` is active
5. Polls `http://127.0.0.1:4520/health` to verify healthy startup before completing
