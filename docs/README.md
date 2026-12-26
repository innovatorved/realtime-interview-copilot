# Documentation

Welcome to the **Realtime Interview Copilot** (Meeting Copilot) documentation. These versioned guides cover first-time setup, AI and speech-to-text provider configuration, troubleshooting, and self-hosting the backend worker.

## Guides

| Guide                                   | What it covers                                                                                                                                                                                  |
| --------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [Getting Started](./getting-started.md) | Installation, VedGupta SSO sign-in and manual account approval (`isApproved`), BYOK setup, live-interview preflight checks, multi-profile interview contexts, and Copilot vs. Ask AI workflows. |
| [Provider Setup Guide](./providers.md)  | Single source of truth for OpenAI, free Groq + Deepgram, OpenRouter, Gemini, Together, Ollama, and LM Studio presets.                                                                           |
| [Troubleshooting](./troubleshooting.md) | Fixes for HTTP 401, 404, and 429 provider errors, model/Base URL mismatches, Stealth Lock recovery shortcuts, empty Copilot transcripts, and OS audio/screen permissions.                       |
| [Self-Hosting Guide](./self-hosting.md) | Deploying your own `realtime-worker-api` Cloudflare Worker, configuring environment variables, running Wrangler D1 migrations, and updating the client CSP allowlist in `lib/csp.mjs`.          |

## Quick Links

- [Project Overview & Global Shortcuts](../README.md)
- [Worker API Reference](../realtime-worker-api/README.md)
- [Contributing](../CONTRIBUTING.md)
- [Privacy Policy](../PRIVACY.md) · [Terms of Service](../TERMS.md)
- [GitHub Issues](https://github.com/innovatorved/realtime-interview-copilot/issues) · Contact: [contact@vedgupta.in](mailto:contact@vedgupta.in)

## Maintaining Docs & Optional GitHub Wiki Sync

All documentation lives in `docs/` so updates are version-controlled alongside code changes.

- **Optional Wiki Sync**: This repository includes a guarded workflow at [`.github/workflows/sync-wiki.yml`](../.github/workflows/sync-wiki.yml) that syncs `docs/*.md` into the GitHub Wiki on pushes to `main` or via manual **Actions → Sync Docs to Wiki → Run workflow**. If the GitHub Wiki has not been initialized yet, the workflow exits cleanly without failing CI.
- **In-Repo Docs Only**: If you prefer not to maintain a GitHub Wiki, disable the empty Wiki tab in GitHub under **Settings → General → Features → Wikis**.
