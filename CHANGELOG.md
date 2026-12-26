# Changelog

All notable user-facing changes to **Realtime Interview Copilot** are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html). Full release installers and verification assets are published on [GitHub Releases](https://github.com/innovatorved/realtime-interview-copilot/releases).

## [Unreleased]

- _No unreleased changes yet._

## [v0.31.2] - 2026-12-27

### Bug Fixes

- **Preflight Check Auto-Open**: Only auto-open `PreflightDrawer` when BYOK keys are not configured, and persist dismissal (`preflight.dismissed.v1`) when skipped or closed so it does not prompt again on launch (`lib/preflight.ts`, `components/main.tsx`).
- **Launch in Full Mode**: Stop auto-restoring compact mode from `localStorage` so the app always launches in full mode (`components/TabContext.tsx`).
- **Announcements Refresh & Filtering**: Refresh announcements on `visibilitychange` so admin resets/new announcements appear immediately when switching back to the app, and hide version-gated update popups in web browser mode (`hooks/useAnnouncements.ts`).

## [v0.31.1] - 2026-12-27

### Bug Fixes

- **Restore Softer UI Palette & Borders**: Reverted high-contrast OKLCH border, text, accent-foreground, and focus-ring tokens in `app/globals.css`, `app/global-error.tsx`, and `components/QuestionAssistant.tsx` back to the previous translucent dark theme palette (while keeping scroll-padding tokens).
- **Default Audio Channels**: Changed transcription defaults so **System / Interviewer** audio starts ON (`true`) and **Mic / Me** audio starts OFF (`false`) in `components/TranscriptionContext.tsx` and `lib/transcription/deepgramSession.ts`.

## [v0.31.0] - 2026-12-27

### Privacy & Security

- **Local Prompt Privacy by Default**: Enforced local AI observability privacy defaults in `lib/ai-observability.ts` so prompts and responses are not logged unless explicitly opted in.
- **Session Recording Disabled by Default**: Disabled PostHog session recording by default in `instrumentation-client.ts`.
- **Aligned Policy Disclosures**: Updated `PRIVACY.md`, `TERMS.md`, `README.md`, and the in-app **Terms & Privacy** modal to match the shipped privacy defaults.

### Bug Fixes

- **Shortcut Cleanup & Alignment**: Removed shadowed `Mod+Shift+Enter` Summarize listeners in full and compact Copilot modes, extracted shared shortcut specs into `electron/ipc/shortcut-specs.ts`, and aligned shortcut labels in Settings and the Transcription card.

### Documentation

- **Getting Started & Guides**: Added First-Run Setup to `README.md` along with `docs/README.md`, `docs/getting-started.md`, `docs/troubleshooting.md`, and `docs/self-hosting.md`.
- **Install Verification & UI Labels**: Aligned `README.md` and `docs/providers.md` with macOS 11+ Apple Silicon and Windows x64 release artifacts, PowerShell `Get-FileHash` checks, and current desktop UI labels.
- **Contributor, Worker & Release Docs**: Updated `CONTRIBUTING.md`, `AGENTS.md`, and `realtime-worker-api/README.md`, and added curated changelog / release-notes automation (`.github/release.yml`, `CHANGELOG.md`, `scripts/prepare-release-notes.js`).

## [v0.30.0]

### New Features

- **Shortcut Key Recorder & Remapping**: Rebind global and in-app shortcuts directly in **Settings → Shortcuts** with live conflict detection.
- **Dual-Channel Audio & Speaker Filtering**: Capture both system audio and your microphone simultaneously with speaker filtering so your own voice does not trigger unnecessary answers.
- **Preflight Checklist & Audio Self-Test**: Run an interactive preflight checklist and loopback audio test before joining a live session.
- **Safe Session Resets & Debrief**: Reset sessions safely with an 8-second undo toast, local session archiving, session resume, and post-session debrief summaries.
- **Multi-Profile Interview Contexts**: Save and switch between multiple cloud-synced interview profiles (resumes, role notes, and instructions) from a unified switcher.
- **Response Controls & Prompt Templates**: Customize answer length and style, inspect prompt templates, and pick your preferred Deepgram transcription language.
- **Global Screenshot Hotkeys & Display Picker**: Trigger Solve / Clear screenshot actions globally and choose which display to capture in Settings.
- **Stealth Capture Self-Test & Windows Taskbar Hiding**: Verify screen-share hiding with a built-in capture test, hide the overlay from the Windows taskbar, and use the clickable Stealth Lock bar.
- **In-App Help & Diagnostics**: Access built-in diagnostics and one-click recovery actions from Help & Support when audio, transcription, or provider connections need attention.

### Security & Release Verification

- **SHA-256 Checksums & Build Provenance Attestations**: Starting with `v0.30.0`, every GitHub Release includes a `SHA256SUMS.txt` manifest and GitHub build provenance attestations for all `.dmg`, `.zip`, and `.exe` installers (see the verification steps in [README.md](./README.md)). Releases `v0.29.0` and earlier do not include `SHA256SUMS.txt` or attestations.
- **Provider-Origin Key Binding**: Locally encrypted BYOK API keys are now bound to their configured main-process provider origins so keys cannot be sent to untrusted hosts.
- **Hardened Desktop Sign-In**: Desktop SSO flows now enforce PKCE (S256), OAuth state cookie binding, and single-use sign-in callbacks.
- **Stricter Electron & Auth Guardrails**: Electron permission handlers fail closed on empty origins, and privileged Better Auth user fields are locked down as non-input.

### Accessibility

- **Accessible Dialogs & Overlays**: Migrated modal dialogs to Radix UI dialog primitives with proper focus trapping and `Escape` key dismissal.
- **Keyboard Navigation & Screen-Reader Announcements**: Added roving keyboard navigation across all tablists, skip-to-content landmarks, and throttled ARIA live announcements.
- **Contrast, Focus, & Target Sizes**: Rebalanced UI contrast tokens, restored visible keyboard focus rings, standardized form error alerts, and enforced `24×24px` minimum interactive target sizes.
- **Safer Push-to-Talk & Shortcut Docs**: Guarded Spacebar push-to-talk when interacting with buttons or inputs, switched quick focus to `Mod+K`, and exposed accessible shortcut labels in Settings.

### Performance & Reliability

- **Smoother Live Streaming**: Split streaming and transcription state into dedicated React contexts, added incremental Markdown rendering, bounded token caching, and deferred background persistence.
- **Faster Startup & Lower IPC Overhead**: Decoupled BYOK initialization from app startup with async file I/O and switched Electron transcription WebSocket sends to one-way IPC.

### Bug Fixes

- Surfaced Compact-mode errors with actionable recovery prompts, suppressed disruptive background toasts in Compact mode, and prevented permanent speech-to-text retry loops.
- Added clear feedback and recovery steps when triggering an answer on an empty transcript.

### Upgrade Notes

- **Installer Verification**: `SHA256SUMS.txt` checksum checks and `gh attestation verify` apply starting with `v0.30.0`.
- **Shortcuts**: You can customize global shortcuts in **Settings → Shortcuts**; quick focus now uses `Mod+K` (`⌘K` on macOS / `Ctrl+K` on Windows), and Spacebar push-to-talk no longer triggers while typing in inputs or activating buttons.

## [v0.29.0] - 2026-12-19

### New Features

- **Multi-Provider AI Switching**: Configure and switch smoothly between OpenAI and OpenAI-compatible AI providers directly in **Settings → LLM**.
- **Expanded Reasoning Effort Options**: Choose from expanded reasoning effort levels for supported reasoning models to balance response speed and depth.

### Documentation

- Highlighted reviewing global shortcuts first in `README.md` so users can control the overlay without taking focus away from their browser.

### Upgrade Notes

- `v0.29.0` predates `SHA256SUMS.txt` checksum manifests and GitHub build provenance attestations, which begin in `v0.30.0`.

[Unreleased]: https://github.com/innovatorved/realtime-interview-copilot/compare/v0.31.0...HEAD
[v0.31.0]: https://github.com/innovatorved/realtime-interview-copilot/compare/v0.30.0...v0.31.0
[v0.30.0]: https://github.com/innovatorved/realtime-interview-copilot/compare/v0.29.0...v0.30.0
[v0.29.0]: https://github.com/innovatorved/realtime-interview-copilot/compare/v0.28.1...v0.29.0
