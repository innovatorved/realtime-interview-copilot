# Contributing to Realtime Interview Copilot

Thank you for your interest in contributing to Realtime Interview Copilot! We welcome contributions from anyone who wants to improve the project.

## Getting Started

- Install **Bun** (`1.3.10`) and **Node.js 22+**.
- Fork and clone the repository, then install dependencies with Bun:
  - Root app: `bun install` (automatically installs Lefthook pre-commit hooks via the `prepare` script).
  - Worker API (if editing `realtime-worker-api/`): `cd realtime-worker-api && bun install`.
- Create a branch for your changes: `git checkout -b your-branch-name`.
- Make your changes and commit them: `git commit -m "your commit message"`.
- Push your changes to your fork: `git push origin your-branch-name`.
- Submit a pull request.

## Contribution Guidelines

- **Pre-commit hooks**: Running `bun install` in the repository root installs [Lefthook](https://github.com/evilmartians/lefthook) git hooks (`.git/hooks/pre-commit`) automatically. On every commit, Lefthook runs parallel read-only checks on staged files:
  - Biome formatting check on staged root files (excluding `realtime-worker-api/**` and `electron/**/*.js`).
  - ESLint on staged root JS/TS files (excluding `realtime-worker-api/**` and `electron/**/*.js`).
  - Electron TypeScript check (`bun run build:electron`) when `electron/**/*.ts` files are staged.
  - Worker TypeScript check (`bun x tsc -p tsconfig.json --noEmit` in `realtime-worker-api/`) when `realtime-worker-api/**/*.ts` files are staged.
- **Manual check commands**:
  - Format check (root): `bun run format:check`
  - Auto-format (root): `bun run fix`
  - Lint (root): `bun run lint`
  - Typecheck Next.js UI: `bun x tsc -p tsconfig.json --noEmit`
  - Typecheck Electron: `bun run build:electron`
  - Typecheck Worker API: `cd realtime-worker-api && bun x tsc -p tsconfig.json --noEmit`
  - Run tests: `bun test lib/interview-memory.test.ts` (root) and `cd realtime-worker-api && bun run test` (worker)
- **Changelog**: Record notable user-facing changes (features, bug fixes, security improvements, or upgrade notes) under `## [Unreleased]` in [CHANGELOG.md](./CHANGELOG.md). The release workflow extracts the matching version section automatically when publishing a tag.
- **Documentation**: Update the README and other documentation as needed.
- **Issue tracking**: If you find a bug or have a feature request, please create an issue.

## Code of Conduct

Please be respectful and courteous to other contributors.

## Additional Notes

- We use TypeScript for type safety.
- We use Tailwind CSS for styling.
- We use Next.js with static export for the desktop UI.

We appreciate your contributions!
