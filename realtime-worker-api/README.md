# Realtime Worker API

> Cloudflare Worker backend for Realtime Interview Copilot (BYOK + VedGupta SSO).  
> **Production URL**: `https://realtime-worker-api-prod.vedgupta.in`

---

## Overview

The `realtime-worker-api` is a Cloudflare Worker (D1 + KV + Better Auth) that handles:

- **Authentication**: VedGupta SSO (`sso.vedgupta.in`) OAuth 2.1 + PKCE + desktop deep-link ticket exchange (`realtime-copilot://auth-callback`)
- **User Data**: Saved notes (`/api/notes`), Markdown/HTML note export (`/api/export`), and interview context (`/api/interview-context`)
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

Production releases for `realtime-worker-api` are automated through GitHub Actions — routine deploys and remote D1 migrations do not need to be run from a local machine.

- **Pull Request & Push CI (`.github/workflows/ci.yml`)**: Runs `bunx tsc -p tsconfig.json --noEmit`, `bun run test`, and `bun run build:check` (`wrangler deploy --dry-run`) without requiring Cloudflare credentials.
- **Automated Production CD (`.github/workflows/deploy-worker.yml`)**:
  - Triggers automatically on pushes to `main` touching `realtime-worker-api/**`, or manually via **Actions → Deploy Worker (Production) → Run workflow** (`workflow_dispatch`).
  - Re-runs typecheck, unit tests, and `bun run build:check` before requesting deployment approval.
  - Serializes runs with `cancel-in-progress: false` so D1 migrations and Worker uploads never overlap or abort mid-run.
  - Gates the `deploy` job behind the protected GitHub **`production`** environment, then applies pending remote D1 migrations (`bunx wrangler d1 migrations apply realtime-interview-copilot-db --remote`), runs `bun run deploy`, and verifies `GET https://realtime-worker-api-prod.vedgupta.in/api/health` returns HTTP `200`.

### GitHub Environment Setup

Configure the `production` environment in **Repository Settings → Environments → `production`**:

1. Enable **Required reviewers** so production deploys require explicit maintainer approval.
2. Add the following environment-scoped secrets:
   - `CLOUDFLARE_API_TOKEN` — API token with permissions to apply D1 migrations and deploy Workers.
   - `CLOUDFLARE_ACCOUNT_ID` — Cloudflare account ID hosting `realtime-worker-api-prod` and `realtime-interview-copilot-db`.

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

| Method & Path                                                          | Description                                             |
| ---------------------------------------------------------------------- | ------------------------------------------------------- |
| `GET /api/health`                                                      | Liveness + D1 connectivity check (`mode: "byok_local"`) |
| `GET /api/sso/desktop/start`                                           | Start VedGupta SSO OAuth flow                           |
| `GET /api/sso/desktop/complete`                                        | OAuth landing page; mints single-use desktop ticket     |
| `GET / POST /api/sso/desktop/exchange`                                 | Poll or consume single-use desktop SSO ticket           |
| `GET / POST /api/notes`, `DELETE /api/notes/:id`                       | Per-user saved notes CRUD                               |
| `GET / PATCH /api/interview-context`                                   | Per-user resume, job description, and interview notes   |
| `POST /api/export`                                                     | Export saved notes as Markdown or printable HTML        |
| `GET /api/usage/me`, `POST /api/usage/report`                          | User usage summary and BYOK metadata telemetry          |
| `POST /api/events/track`                                               | Compliance event tracking (`terms_accepted`)            |
| `GET /api/announcements/active`, `POST /api/announcements/:id/dismiss` | Active announcements and dismissals                     |
| `* /api/auth/*`                                                        | Better Auth + `/api/auth/self-hosted-admin/*` endpoints |

Retired endpoints (`/api/completion`, `/api/deepgram`, `/api/deepgram/ask`) return `410 BYOK_REQUIRED`. Legacy email/password auth routes and `/api/support/messages*` return `403`.
