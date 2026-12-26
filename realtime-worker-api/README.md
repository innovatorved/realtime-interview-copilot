# Realtime Worker API

> Cloudflare Worker backend for Realtime Interview Copilot (BYOK + VedGupta SSO).  
> **Production URL**: `https://realtime-worker-api-prod.vedgupta.in`

---

## Overview

The `realtime-worker-api` is a Cloudflare Worker (D1 + KV + Better Auth) that handles:

- **Authentication**: VedGupta SSO (`sso.vedgupta.in`) OAuth 2.1 + PKCE + desktop deep-link ticket exchange (`realtime-copilot://auth-callback`)
- **User Data**: Saved notes (`/api/notes`), Markdown/HTML note export (`/api/export`), interview context (`/api/interview-context`), and interview profiles (`/api/interview-profiles`)
- **BYOK Telemetry**: Metadata-only usage reporting (`/api/usage/report`, `/api/usage/me`) and compliance events (`/api/events/track`) — AI completions and STT run client-side with user-supplied keys
- **Announcements**: Version- and platform-targeted banners/popups (`/api/announcements/*`)
- **Admin Control Plane**: Self-hosted Better Auth plugin at `/api/auth/self-hosted-admin/*`
- **Scheduled Maintenance**: Daily cron (`0 0 * * *`) cleaning expired sessions and verification tickets

---

## Quick Start

```bash
cd realtime-worker-api
bun install
cp .dev.vars.example .dev.vars
# Fill in BETTER_AUTH_SECRET and SSO_CLIENT_SECRET (if confidential)

# Apply D1 migrations locally
bunx wrangler d1 migrations apply realtime-interview-copilot-db --local

# Run dev server
bun run dev

# Local verification (matches CI — no Cloudflare credentials required)
bun run lint
bun run fix
bunx tsc -p tsconfig.json --noEmit
bun run test
bun run build:check
```

---

## CI/CD & Production Deployment

- **Pull Request & Push CI (`.github/workflows/ci.yml`)**: Runs Biome lint, `bunx tsc -p tsconfig.json --noEmit`, `bun run test`, and `bun run build:check` (`wrangler deploy --dry-run`) without requiring Cloudflare credentials.
- **Production Deployment**: Managed automatically by **Cloudflare Workers Builds** (`realtime-worker-api-prod`).
- **Remote D1 Migrations**: Apply pending migrations before or during release via Wrangler:

  ```bash
  cd realtime-worker-api
  bunx wrangler d1 migrations apply realtime-interview-copilot-db --remote
  ```

---

## Environment Variables (`src/env.ts`)

| Variable                              | Required | Description                                                                   |
| ------------------------------------- | -------- | ----------------------------------------------------------------------------- |
| `BETTER_AUTH_SECRET`                  | Yes      | Secret for Better Auth session signing                                        |
| `BETTER_AUTH_URL`                     | Yes      | Public base URL of this worker                                                |
| `ADMIN_EMAILS`                        | No       | Comma-separated admin emails (`admin@vedgupta.in` always included)            |
| `SSO_BASE_URL`                        | No       | VedGupta SSO base URL (default: `https://sso.vedgupta.in`)                    |
| `SSO_CLIENT_ID`                       | No       | OAuth 2.1 client ID (default: `realtime-interview-copilot-app`)               |
| `SSO_CLIENT_SECRET`                   | No       | Optional OAuth 2.1 client secret                                              |
| `DB`                                  | Yes      | Cloudflare D1 binding (`realtime-interview-copilot-db`)                       |
| `CONFIG_KV`                           | No       | Cloudflare KV binding (activity throttle)                                     |
| `SSO_SERVICE`                         | No       | Cloudflare Service Binding to `vedgupta-sso`                                  |
| `COMPLETION_LIMITER`                  | No       | Cloudflare Rate Limiter binding for `/api/events/track` & `/api/usage/report` |
| `POSTHOG_API_KEY`                     | No       | PostHog project API key for server-side audit event capture                   |
| `POSTHOG_PERSONAL_API_KEY`            | No       | PostHog personal API key for admin HogQL audit & insights queries             |
| `POSTHOG_PROJECT_ID`                  | No       | PostHog project ID for admin HogQL queries                                    |
| `POSTHOG_HOST` / `POSTHOG_QUERY_HOST` | No       | Optional PostHog ingest / query host overrides (default EU)                   |

---

## Active Endpoints

| Method & Path                                                                                                                   | Description                                             |
| ------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------- |
| `GET /api/health`                                                                                                               | Liveness + D1 connectivity check (`mode: "byok_local"`) |
| `GET /api/sso/desktop/start`                                                                                                    | Start VedGupta SSO OAuth flow                           |
| `GET /api/sso/desktop/complete`                                                                                                 | OAuth landing page; mints single-use desktop ticket     |
| `GET / POST /api/sso/desktop/exchange`                                                                                          | Poll or consume single-use desktop SSO ticket           |
| `GET / POST /api/notes`, `DELETE /api/notes/:id`                                                                                | Per-user saved notes CRUD                               |
| `GET / PATCH /api/interview-context`                                                                                            | Per-user resume, job description, and interview notes   |
| `GET / POST /api/interview-profiles`, `PATCH / DELETE /api/interview-profiles/:id`, `POST /api/interview-profiles/:id/activate` | Per-user interview profiles CRUD and activation         |
| `POST /api/export`                                                                                                              | Export saved notes as Markdown or printable HTML        |
| `GET /api/usage/me`, `POST /api/usage/report`                                                                                   | User usage summary and BYOK metadata telemetry          |
| `POST /api/events/track`                                                                                                        | Compliance event tracking (`terms_accepted`)            |
| `GET /api/announcements/active`, `POST /api/announcements/:id/dismiss`, `POST /api/announcements/:id/ack`                       | Active announcements, dismissals, and acknowledgements  |
| `* /api/auth/*`                                                                                                                 | Better Auth + `/api/auth/self-hosted-admin/*` endpoints |

Retired endpoints (`/api/completion`, `/api/deepgram`, `/api/deepgram/ask`) return `410 BYOK_REQUIRED`. Legacy email/password auth routes and `/api/support/messages*` return `403`. Retired session tracking endpoints (`POST /api/sessions/start`, `/api/sessions/end`, `/api/sessions/end-all`, and `/api/sessions/heartbeat`) remain as zero-D1, zero-auth HTTP `200` no-op stubs for older desktop clients.
