# AGENTS.md

## Commands

- Package manager is **Bun** (`bun@1.3.10`); Node 22+ required. Use `bun install`, not npm/yarn.
- **Pre-commit hooks (Lefthook)**: `bun install` automatically runs the `prepare` script to install `.git/hooks/pre-commit` locally (skipped when `CI` is set or `.git` is absent). On `git commit`, Lefthook runs in parallel on staged files:
  - Biome format check on staged root files (excluding `realtime-worker-api/**` and `electron/**/*.js`).
  - ESLint on staged root JS/TS files (excluding `realtime-worker-api/**` and `electron/**/*.js`).
  - Electron typecheck (`bun run build:electron`) when `electron/**/*.ts` files are staged.
  - Worker typecheck (`bun x tsc -p tsconfig.json --noEmit` in `realtime-worker-api/`) when `realtime-worker-api/**/*.ts` files are staged.
  - Worker Biome lint and format check (`bun x @biomejs/biome check --no-errors-on-unmatched` in `realtime-worker-api/`) on staged `realtime-worker-api/` files.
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
- Production package: `bun run electron:build` (must run in this order internally: `build:electron` → `next build` → `scripts/apply-app-constants.js` → `electron-builder`). `clean` removes `.next`, `out`, `dist`, and recursively deletes `*.js` and `*.js.map` files under `electron/`.

## Architecture

Two packages in one repo:

1. **Root** — Next.js 16 static-export UI (`output: "export"`, relative `assetPrefix: "./"` for Electron file:// loading) wrapped in an Electron desktop shell (macOS + Windows).
2. **`realtime-worker-api/`** — separate Cloudflare Worker backend (own `package.json`, own lockfile, D1 + Drizzle + KV, Better Auth + VedGupta SSO, user notes, interview context and profiles, announcements, and BYOK metadata telemetry). Run local wrangler commands from that directory (`bun run dev`, `bun run build:check`); production deploys are handled by Cloudflare Workers Builds, and remote D1 migrations are applied via Wrangler (`bunx wrangler d1 migrations apply realtime-interview-copilot-db --remote`). Migrations live in `realtime-worker-api/drizzle/` managed by drizzle-kit.

Key wiring:

- **Electron sources are TypeScript** in `electron/**/*.ts`; the compiled `*.js` files next to them are gitignored build artifacts. Always edit `.ts`, never `.js`.
- **CSP has a single source of truth**: `lib/csp.mjs` (plain JS so both TS and Electron can import). `lib/csp.ts` and `electron/security/csp.ts` re-import from it — edit `lib/csp.mjs` only.
- `scripts/apply-app-constants.js` reads `APP_DISPLAY_NAME` from `lib/constant.ts` and rewrites `productName` / macOS permission strings in `package.json`. Change display name in `lib/constant.ts`, not `package.json`.
- Backend API URL appears in CSP allowlists; adding a new API host requires updating `lib/csp.mjs` (dev + prod).

## Env & secrets

- Root: `.env` holds optional public client config (`NEXT_PUBLIC_POSTHOG_PROJECT_TOKEN`, `NEXT_PUBLIC_POSTHOG_HOST`, `NEXT_PUBLIC_APPROVAL_CONTACT_EMAIL`; see `.env.example`; `NEXT_PUBLIC_POSTHOG_KEY` is supported only as a legacy fallback). Never commit real values.
- Worker: `realtime-worker-api/.dev.vars` (gitignored; see `realtime-worker-api/.dev.vars.example`) supplies local wrangler dev secrets (`BETTER_AUTH_SECRET`, `BETTER_AUTH_URL`, `SSO_CLIENT_SECRET`, and optional `POSTHOG_*` keys).

## Release flow

- **Desktop app**: Pushing a tag `v*` (or manually triggering via `workflow_dispatch`) runs `.github/workflows/release.yml`, which first executes the `verify` pre-release CI gate by calling the reusable `.github/workflows/ci.yml` workflow (`check` and `worker` jobs). Only after `verify` passes does it build macOS + Windows with electron-builder (unsigned, `CSC_IDENTITY_AUTO_DISCOVERY=false`), publish to GitHub Releases, and sync Homebrew/WinGet distribution hubs. Version bumps happen in root `package.json`; artifact filenames are pinned for Homebrew/WinGet compatibility — don't change `artifactName` casually.
- **Worker API (`realtime-worker-api`)**: Deployed automatically via Cloudflare Workers Builds (`realtime-worker-api-prod`). Apply pending remote D1 migrations manually with `cd realtime-worker-api && bunx wrangler d1 migrations apply realtime-interview-copilot-db --remote`.

<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

<!-- BEGIN:nextjs-agent-upgrade -->

## Next.js upgrade reminders

Upgrade reminders emitted by this project's installed Next.js CLI during `next dev` or `next build` are part of the `experimental.agentUpgrade` workflow. Follow these reminders' instructions while respecting user instructions declining upgrades.

<!-- END:nextjs-agent-upgrade -->
