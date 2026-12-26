# Self-Hosting Guide

This guide explains how to deploy your own private instance of `realtime-worker-api` on Cloudflare Workers and point a self-built **Realtime Interview Copilot** desktop client to it.

> [!NOTE]
> Self-hosting preserves VedGupta SSO authentication and manual account approval (`isApproved`). You act as the administrator for your own instance via `ADMIN_EMAILS` and the self-hosted admin control plane (`/api/auth/self-hosted-admin/*`).

---

## Architecture Overview

The repository contains two packages:

1. **Desktop & Web Client (root directory)**: Next.js 16 static-export UI wrapped in an Electron desktop shell. All AI completions and Speech-to-Text requests run client-side using each user's own BYOK API keys.
2. **Backend Worker (`realtime-worker-api/`)**: Cloudflare Worker using D1 (SQLite), KV, and Better Auth. It handles VedGupta SSO OAuth 2.1 + PKCE desktop sign-in, account approval (`isApproved`), cloud-synced interview contexts and notes, announcements, and metadata-only BYOK usage telemetry.

For the full endpoint list and backend overview, see [`realtime-worker-api/README.md`](../realtime-worker-api/README.md).

---

## Prerequisites

- **Bun** `1.3.10+` (`bun install` is required — do not use npm or yarn)
- **Node.js** `22+`
- A **Cloudflare account** with Workers, D1, and KV enabled (authenticate via `bunx wrangler login`)
- An **OAuth 2.1 client** configured for your SSO base URL (defaults to `https://sso.vedgupta.in`)

---

## 1. Clone and Install Dependencies

```bash
git clone https://github.com/innovatorved/realtime-interview-copilot.git
cd realtime-interview-copilot

# Install root client dependencies
bun install

# Install backend worker dependencies
cd realtime-worker-api
bun install
```

---

## 2. Configure `realtime-worker-api`

### 2.1 Create Cloudflare D1 & KV Resources

Create your own D1 database and KV namespace, then update [`realtime-worker-api/wrangler.toml`](../realtime-worker-api/wrangler.toml) with the generated IDs:

```bash
cd realtime-worker-api
bunx wrangler d1 create realtime-interview-copilot-db
bunx wrangler kv namespace create CONFIG_KV
```

In `realtime-worker-api/wrangler.toml`:

- Replace `database_id` under `[[d1_databases]]` with your new D1 database ID.
- Replace `id` under `[[kv_namespaces]]` with your new KV namespace ID.
- Update `name` and set `workers_dev = true` (or configure your own custom route/domain).
- Remove the `[[services]]` block for `SSO_SERVICE` unless you also host a `vedgupta-sso` worker on the same Cloudflare account (when omitted, the worker falls back to HTTPS requests against `SSO_BASE_URL`).
- Update `[vars]` (`ADMIN_EMAILS`, `SSO_BASE_URL`, `SSO_CLIENT_ID`) to match your deployment.

### 2.2 Configure Worker Environment Variables

Copy [`realtime-worker-api/.dev.vars.example`](../realtime-worker-api/.dev.vars.example) to `realtime-worker-api/.dev.vars` for local development:

```bash
cp .dev.vars.example .dev.vars
```

| Variable                   | Required    | Description                                                                                                             |
| -------------------------- | ----------- | ----------------------------------------------------------------------------------------------------------------------- |
| `BETTER_AUTH_SECRET`       | Yes         | Random high-entropy secret used by Better Auth to sign sessions (e.g. `openssl rand -base64 32`).                       |
| `BETTER_AUTH_URL`          | Yes         | Public base URL of your worker (e.g. `http://localhost:8787` locally, `https://your-worker.example.com` in production). |
| `ADMIN_EMAILS`             | Recommended | Comma-separated admin emails allowed to access `/api/auth/self-hosted-admin/*` to manage and approve users.             |
| `SSO_BASE_URL`             | No          | OAuth 2.1 SSO base URL (default: `https://sso.vedgupta.in`).                                                            |
| `SSO_CLIENT_ID`            | No          | OAuth 2.1 client ID (default: `realtime-interview-copilot-app`).                                                        |
| `SSO_CLIENT_SECRET`        | No          | Optional OAuth 2.1 client secret if your SSO client is confidential.                                                    |
| `POSTHOG_API_KEY`          | No          | Optional PostHog project API key for server-side audit event capture.                                                   |
| `POSTHOG_HOST`             | No          | Optional PostHog ingest host (default: `https://eu.i.posthog.com`).                                                     |
| `POSTHOG_PERSONAL_API_KEY` | No          | Optional PostHog personal API key for admin HogQL audit queries.                                                        |
| `POSTHOG_PROJECT_ID`       | No          | Optional PostHog numeric project ID.                                                                                    |
| `POSTHOG_QUERY_HOST`       | No          | Optional PostHog query host (default: `https://eu.posthog.com`).                                                        |

For production deployments, set secrets via Wrangler instead of committing them:

```bash
bunx wrangler secret put BETTER_AUTH_SECRET
bunx wrangler secret put BETTER_AUTH_URL
# Optional if using a confidential SSO client or PostHog:
bunx wrangler secret put SSO_CLIENT_SECRET
```

---

## 3. Apply Wrangler D1 Migrations & Deploy

### Local Development

```bash
cd realtime-worker-api

# Apply D1 migrations locally
bunx wrangler d1 migrations apply realtime-interview-copilot-db --local

# Start local worker on http://localhost:8787
bun run dev
```

Verify locally with `curl http://localhost:8787/api/health` — it should return a JSON payload including `"mode": "byok_local"`.

### Production Deployment

```bash
cd realtime-worker-api

# Verify lint, types, tests, and bundle
bun run lint
bunx tsc -p tsconfig.json --noEmit
bun run test
bun run build:check

# Apply remote D1 migrations before serving traffic
bunx wrangler d1 migrations apply realtime-interview-copilot-db --remote

# Deploy to Cloudflare Workers
bunx wrangler deploy
```

Verify your deployed worker by requesting `GET https://<your-worker-host>/api/health`.

### Approving Users on Your Self-Hosted Instance

New users signing in through SSO start with `isApproved: false` until approved by an administrator listed in `ADMIN_EMAILS`. Use the self-hosted admin endpoints under `/api/auth/self-hosted-admin/*` to review and approve accounts on your deployment.

---

## 4. Point the Desktop Client to Your Worker

### 4.1 Configure Root Client Environment Variables

From the repository root, copy [`.env.example`](../.env.example) to `.env`:

```bash
cp .env.example .env
```

| Variable                             | Required | Description                                                                                                                        |
| ------------------------------------ | -------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| `NEXT_PUBLIC_POSTHOG_PROJECT_TOKEN`  | No       | Optional PostHog browser analytics token (leave blank to disable).                                                                 |
| `NEXT_PUBLIC_POSTHOG_HOST`           | No       | PostHog browser host (default: `https://eu.i.posthog.com`).                                                                        |
| `NEXT_PUBLIC_APPROVAL_CONTACT_EMAIL` | No       | Contact email displayed on the **Waiting for admin approval** screen and **Help & Support** page (default: `contact@vedgupta.in`). |

### 4.2 Update `BACKEND_API_URL`

In [`lib/constant.ts`](../lib/constant.ts), update `BACKEND_API_URL` to your deployed worker URL:

```ts
export const BACKEND_API_URL = "https://your-worker.example.com";
```

### 4.3 Update the Client CSP Allowlist (`lib/csp.mjs`)

[`lib/csp.mjs`](../lib/csp.mjs) is the **single source of truth** for Content Security Policy rules (`lib/csp.ts` and `electron/security/csp.ts` both re-import from it).

Add your deployed worker origin (and custom SSO origin, if different from `https://sso.vedgupta.in`) to the `connect-src` directive in all three exported policies in `lib/csp.mjs`:

- `DEV_CSP`
- `PROD_ELECTRON_CSP`
- `PROD_CSP` (which also derives `PROD_META_CSP`)

For example, replace or add `https://your-worker.example.com` alongside `https://realtime-worker-api-prod.vedgupta.in` in each `connect-src` list. Without this update, Electron will block requests from the renderer to your self-hosted worker.

---

## 5. Run or Package the Desktop App

From the repository root:

```bash
# Run in development mode (Next.js + Electron)
bun run electron:dev

# Verify formatting, linting, types, tests, and static build
bun run format:check
bun run lint
bunx tsc -p tsconfig.json --noEmit
bun run build:electron
bun run test
bun run build

# Package production macOS / Windows installers
bun run electron:build
```

Once launched, sign in with SSO, approve your user via your worker admin account, and configure your BYOK provider keys using the [Provider Setup Guide](./providers.md).
