# AGENTS.md

## Commands

- Package manager is **Bun** (`bun@1.3.10`); Node 22+ required. Use `bun install`, not npm/yarn.
- **Pre-commit hooks (Lefthook)**: `bun install` automatically runs the `prepare` script to install `.git/hooks/pre-commit` locally (skipped when `CI` is set or `.git` is absent). On `git commit`, Lefthook runs in parallel on staged files:
  - Biome format check on staged root files (excluding `realtime-worker-api/**` and `electron/**/*.js`).
  - ESLint on staged root JS/TS files (excluding `realtime-worker-api/**` and `electron/**/*.js`).
  - Electron typecheck (`bun run build:electron`) when `electron/**/*.ts` files are staged.
  - Worker typecheck (`bun x tsc -p tsconfig.json --noEmit` in `realtime-worker-api/`) when `realtime-worker-api/**/*.ts` files are staged.
- **Manual root checks**:
  - `bun run format:check` — Biome read-only format check (strict, exits non-zero on formatting diffs).
  - `bun run fix` — Biome format/write.
  - `bun run lint` — ESLint (root).
  - `bunx tsc -p tsconfig.json --noEmit` — Typecheck Next.js UI.
  - `bun run build:electron` — Typecheck/compile Electron code (`tsc -p tsconfig.electron.json`).
  - `bun run test` — Root unit tests (discovers tests across root source directories, excluding `realtime-worker-api/`).
  - `bun run build` — Production UI build (Next.js static export).
- **Manual worker checks (`realtime-worker-api/`)**:
  - `cd realtime-worker-api && bun install` — Install worker dependencies.
  - `cd realtime-worker-api && bun run lint` — Biome check (and `bun run fix` to auto-fix).
  - `cd realtime-worker-api && bunx tsc -p tsconfig.json --noEmit` — Typecheck Cloudflare Worker.
  - `cd realtime-worker-api && bun run test` — Worker tests (Node test runner + tsx).
  - `cd realtime-worker-api && bun run build:check` — Bundle dry-run (`wrangler deploy --dry-run`, no Cloudflare credentials required).
- Dev app: `bun run electron:dev` (builds electron, starts Next dev on PORT=3000, waits for it, then launches Electron).
- Production package: `bun run electron:build` (must run in this order internally: `build:electron` → `next build` → `scripts/apply-app-constants.js` → `electron-builder`). `clean` removes `.next out dist electron/*.js`.

## Architecture

Two packages in one repo:

1. **Root** — Next.js 16 static-export UI (`output: "export"`, relative `assetPrefix: "./"` for Electron file:// loading) wrapped in an Electron desktop shell (macOS + Windows).
2. **`realtime-worker-api/`** — separate Cloudflare Worker backend (own `package.json`, own lockfile, D1 + Drizzle, Better Auth, Gemini streaming, Deepgram keys). Run local wrangler commands from that directory (`bun run dev`, `bun run build:check`); production deploys and remote D1 migrations are automated via `.github/workflows/deploy-worker.yml`. Migrations live in `realtime-worker-api/drizzle/` managed by drizzle-kit.

Key wiring:

- **Electron sources are TypeScript** in `electron/*.ts`; the compiled `*.js` files next to them are gitignored build artifacts. Always edit `.ts`, never `.js`.
- **CSP has a single source of truth**: `lib/csp.mjs` (plain JS so both TS and Electron can import). `lib/csp.ts` and `electron/security/csp.ts` re-import from it — edit `lib/csp.mjs` only.
- `scripts/apply-app-constants.js` reads `APP_DISPLAY_NAME` from `lib/constant.ts` and rewrites `productName` / macOS permission strings in `package.json`. Change display name in `lib/constant.ts`, not `package.json`.
- Backend API URL appears in CSP allowlists; adding a new API host requires updating `lib/csp.mjs` (dev + prod).

## Env & secrets

- Root: `.env` holds optional public client config (`NEXT_PUBLIC_POSTHOG_KEY`, `NEXT_PUBLIC_POSTHOG_HOST`, `NEXT_PUBLIC_APPROVAL_CONTACT_EMAIL`; see `.env.example`). Never commit real values.
- Worker: `realtime-worker-api/.dev.vars` (gitignored) supplies local wrangler dev secrets (e.g. `DEEPGRAM_API_KEY`, `GOOGLE_GENERATIVE_AI_API_KEY`).

## Release flow

- **Desktop app**: Pushing a tag `v*` (or manually triggering via `workflow_dispatch`) runs `.github/workflows/release.yml`, which first executes the `verify` pre-release CI gate by calling the reusable `.github/workflows/ci.yml` workflow (`check` and `worker` jobs). Only after `verify` passes does it build macOS + Windows with electron-builder (unsigned, `CSC_IDENTITY_AUTO_DISCOVERY=false`), publish to GitHub Releases, and sync Homebrew/WinGet distribution hubs. Version bumps happen in root `package.json`; artifact filenames are pinned for Homebrew/WinGet compatibility — don't change `artifactName` casually.
- **Worker API (`realtime-worker-api`)**: Pushing to `main` with changes under `realtime-worker-api/**` (or manually triggering `workflow_dispatch`) runs `.github/workflows/deploy-worker.yml`. It re-runs typecheck, unit tests, and `bun run build:check`, waits for approval on the protected GitHub `production` environment (with `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` secrets), applies pending remote D1 migrations to `realtime-interview-copilot-db`, deploys `realtime-worker-api-prod`, and verifies `GET /api/health` returns HTTP 200.

<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

<!-- BEGIN:nextjs-agent-upgrade -->

## Next.js upgrade reminders

Upgrade reminders emitted by this project's installed Next.js CLI during `next dev` or `next build` are part of the `experimental.agentUpgrade` workflow. Follow these reminders' instructions while respecting user instructions declining upgrades.

<!-- END:nextjs-agent-upgrade -->
