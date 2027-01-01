# Realtime Interview Copilot

Desktop app for live interview assistance. Captures system audio, transcribes speech in real time, and answers questions from live transcripts or screenshots using your own local API keys.

> [!IMPORTANT]
> Check the [Shortcuts](#shortcuts) first for the best results. Before joining a live session, open **Settings → Shortcuts** (or review the table below) and get comfortable with the OS-level global shortcuts.
>
> Using global shortcuts lets you control everything smoothly without ever clicking away or taking focus from your browser.

## Privacy & Local Keys

All AI and speech-to-text requests run directly from your computer to your chosen provider. In the desktop app, API keys are encrypted locally on disk (AES-256-GCM), stay strictly inside Electron's main process (never exposed to the renderer or our servers), and require no macOS Keychain password prompts.

The backend handles sign-in, account approval, terms acceptance, optional cloud notes/context, and account-linked metadata-only usage telemetry (no prompts, transcripts, or API keys). Release builds may also send identified PostHog diagnostics and non-content AI metrics with session recording disabled by default — see [PRIVACY.md](./PRIVACY.md) for details.

## Install

Prebuilt releases install the desktop app as **Meeting Copilot** and support **macOS 11+ (Apple Silicon)** and **Windows x64**.

**macOS (Homebrew)**

```bash
brew tap innovatorved/tap
brew install --cask realtime-interview-copilot
```

Update or reinstall:

```bash
brew update && brew upgrade --cask realtime-interview-copilot
```

**Windows (WinGet)**

```powershell
irm https://raw.githubusercontent.com/innovatorved/winget/main/install-realtime-interview-copilot.ps1 | iex
```

Re-run the same command to update. Manual downloads are available on [GitHub Releases](https://github.com/innovatorved/realtime-interview-copilot/releases/latest).

**Verify manual downloads**

Each GitHub Release publishes a `SHA256SUMS.txt` manifest and GitHub build provenance attestations for all `.dmg`, `.zip`, and `.exe` installers.

Verify file integrity against `SHA256SUMS.txt` (in the same directory as the downloaded installer):

```bash
# macOS
shasum -a 256 --ignore-missing -c SHA256SUMS.txt
```

```powershell
# Windows (PowerShell) — compare the Hash output with the matching entry in SHA256SUMS.txt
# Use '.\Meeting Copilot-*.exe' instead if your downloaded installer preserves spaces
Get-FileHash .\Meeting.Copilot-*.exe -Algorithm SHA256
```

Verify build provenance with the [GitHub CLI](https://cli.github.com/):

```bash
gh attestation verify <downloaded-installer> --repo innovatorved/realtime-interview-copilot
```

## First-Run Setup

Complete these four steps in order before your first live session:

1. **Sign in & account approval** — Accept the **Terms & Data Policy**, sign in with **VedGupta SSO**, and wait for manual admin approval (click **Check status** in-app or email [contact@vedgupta.in](mailto:contact@vedgupta.in)).
2. **OS audio permissions** — On macOS, enable **Screen & System Audio Recording** and relaunch the app; on Windows, verify your default WASAPI playback device is active and unmuted.
3. **Configure BYOK providers** — Open **Settings** (`⌥S` / `Alt+S`) to add your **AI Provider** and **Speech-to-Text** keys, then verify with **Preflight Check**.
4. **Start Live Listen for Copilot** — Press `⌘⇧L` (macOS) or `Ctrl+Shift+L` (Windows) before using **Copilot** mode, or use **Ask AI** standalone without live audio.

Follow the full [Getting Started Guide](./docs/getting-started.md) for step-by-step instructions and troubleshooting.

## Quick Setup

Open Settings (⌥S on macOS or Alt+S on Windows) and configure:

- **AI Provider** — Choose **OpenAI** or **OpenAI-Compatible** (works with any OpenAI-format API or local runtime), enter your API key (and optional model under **Advanced provider options** in OpenAI mode), then click **Test Connection** and **Save**.
- **Speech-to-Text** — Choose **OpenAI / Compatible** (can reuse your **AI Provider** key) or **Deepgram** for live streaming transcription.

See the [Provider Setup Guide](./docs/providers.md) for OpenAI-compatible examples and free-tier options.

## Documentation

Browse the full [Documentation Index](./docs/README.md) or jump directly to a guide:

- [Getting Started](./docs/getting-started.md) — Installation, VedGupta SSO sign-in & manual approval, BYOK setup, live-interview preflight checks, multi-profile contexts, and Copilot vs. Ask AI workflows.
- [Provider Setup Guide](./docs/providers.md) — OpenAI, free Groq + Deepgram, OpenRouter, Gemini, Together, Ollama, and LM Studio presets.
- [Troubleshooting](./docs/troubleshooting.md) — Fixes for HTTP 401/404/429 errors, model/Base URL mismatches, Stealth Lock recovery, empty transcripts, and audio permissions.
- [Self-Hosting Guide](./docs/self-hosting.md) — Deploy your own `realtime-worker-api` Cloudflare Worker, run D1 migrations, and configure the client CSP allowlist.

## Key Features

- **Hands-Free Auto-Answer** — Toggle **Auto-Answer** (`OFF` / `ON`) in Full or Compact mode to detect when the speaker pauses and answer the latest question automatically, or click **Answer** / any transcript line to reply on demand.
- **One-Shot Call Summary** — Click **Summarize** in the Live Transcript header (or **Summary** in Compact mode, or press `⌘⇧S` / `Ctrl+Shift+S`) anytime to turn the full call into structured notes without leaving Answer mode.
- **Smart Conversation Memory** — Keeps your resume/notes pinned, summarizes older history automatically, lets you browse past answers with Prev / Next, and focuses on the latest unanswered question.
- **System Audio & Push-to-Talk** — Captures system audio directly (no virtual audio driver needed on macOS) plus Ask AI voice dictation via `Ctrl+Space` from any focused control or plain `Space` on non-interactive areas (tap under 200ms to toggle, or hold and release to send).
- **Compact Overlay & Fullscreen Follow** — Picture-in-picture floating bar with click-through empty space, transparency controls, screen-share hiding, and native macOS accessory-overlay support so pinned windows follow you onto fullscreen apps without ever switching Spaces.
- **OS-Level Global Shortcuts** — Intercepted by macOS/Windows before your browser sees the keystroke, so you can generate answers, summarize, capture screenshots, dictate questions, scroll, or hide/show without stealing focus from your browser.

## Shortcuts

### Global Shortcuts (Desktop App — OS-level, zero focus steal)

These shortcuts are registered with macOS/Windows directly, so they fire even while you are clicking or typing in a browser or fullscreen app without taking focus away from it. Check live OS registration status anytime in **Settings → Shortcuts**.

| Action                                         | macOS                 | Windows                                                              |
| ---------------------------------------------- | --------------------- | -------------------------------------------------------------------- |
| Generate / stop answer                         | ⌘⇧G                   | Ctrl+Shift+G                                                         |
| Summarize / stop                               | ⌘⇧S                   | Ctrl+Shift+S                                                         |
| Screenshot & Ask AI                            | ⌘⇧1                   | Ctrl+Shift+1                                                         |
| Solve Screenshots                              | ⌘⇧↵                   | Ctrl+Shift+Enter                                                     |
| Clear Screenshots                              | ⌘⇧⌫                   | Ctrl+Shift+Backspace                                                 |
| Voice Ask (start / stop & send)                | ⌘⇧M                   | Ctrl+Shift+M                                                         |
| Live Listen (start / stop transcription)       | ⌘⇧L                   | Ctrl+Shift+L                                                         |
| Mute / unmute system audio                     | ⌥⇧S                   | Alt+Shift+S                                                          |
| Mute / unmute microphone                       | ⌥⇧M                   | Alt+Shift+M                                                          |
| Read aloud (speak / mute answer)               | ⌘⇧K                   | Ctrl+Shift+K                                                         |
| Show / hide overlay (without stealing focus)   | ⌘⇧H                   | Ctrl+Shift+H                                                         |
| Toggle Stealth Lock (click-through & no focus) | ⌘⇧E                   | Ctrl+Shift+E                                                         |
| Scroll answer up / down                        | ⌘⇧U · ⌘⇧D             | Ctrl+Shift+U · Ctrl+Shift+D                                          |
| Move overlay up / down / left / right          | ⌘⇧↑ · ⌘⇧↓ · ⌘⇧← · ⌘⇧→ | Ctrl+Shift+Up · Ctrl+Shift+Down · Ctrl+Shift+Left · Ctrl+Shift+Right |

## Links

- [Documentation](./docs/README.md)
- [Getting Started](./docs/getting-started.md)
- [Provider Setup Guide](./docs/providers.md)
- [Changelog](./CHANGELOG.md)
- [Releases](https://github.com/innovatorved/realtime-interview-copilot/releases/latest)
- [Contributing](./CONTRIBUTING.md)
- [Terms of Service](./TERMS.md)
- [Privacy Policy](./PRIVACY.md)
- [License](./LICENSE)
- [Issues](https://github.com/innovatorved/realtime-interview-copilot/issues)
- Contact: [contact@vedgupta.in](mailto:contact@vedgupta.in)
