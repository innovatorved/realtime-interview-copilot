# Realtime Interview Copilot

Desktop app for live interview assistance. Captures system audio, transcribes speech in real time, and answers questions from live transcripts or screenshots using your own local API keys.

> [!IMPORTANT]
> Check the [Shortcuts](#shortcuts) first for the best results. Before joining a live session, open **Settings → Shortcuts** (or review the table below) and get comfortable with the OS-level global shortcuts.
>
> Using global shortcuts lets you control everything smoothly without ever clicking away or taking focus from your browser.

## Privacy & Local Keys

All AI and speech-to-text requests run directly from your computer to your chosen provider. In the desktop app, API keys are encrypted locally on disk (AES-256-GCM), stay strictly inside Electron's main process (never exposed to the renderer or our servers), and require no macOS Keychain password prompts.

The backend handles only sign-in, account approval, optional cloud notes/context, and anonymized usage counts.

## Install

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

# Linux
sha256sum --ignore-missing -c SHA256SUMS.txt
```

```powershell
# Windows (PowerShell) — compare the Hash output with the matching entry in SHA256SUMS.txt
Get-FileHash .\Realtime.Interview.Copilot.Beta-*.exe -Algorithm SHA256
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

- **LLM** — Choose OpenAI or OpenAI-Compatible (works with any OpenAI-format API or local runtime), enter your key and model, then click Save and Test.
- **Speech-to-Text** — Choose OpenAI / Compatible (reuses your LLM key if you want) or Deepgram for live streaming transcription.

See the [Provider Setup Guide](./docs/providers.md) for OpenAI-compatible examples and free-tier options.

## Key Features

- **Hands-Free Auto-Answer** — Toggle **Auto-Answer** (`OFF` / `ON`) in Full or Compact mode to detect when the speaker pauses and answer the latest question automatically, or click **Answer** / any transcript line to reply on demand.
- **One-Shot Call Summary** — Click **Summarize** in the Live Transcript header (or **Summary** in Compact mode, or press `⌘⇧Enter` / `Ctrl+Shift+Enter`) anytime to turn the full call into structured notes without leaving Answer mode.
- **Smart Conversation Memory** — Keeps your resume/notes pinned, summarizes older history automatically, lets you browse past answers with Prev / Next, and focuses on the latest unanswered question.
- **System Audio & Push-to-Talk** — Captures system audio directly (no virtual audio driver needed on macOS) plus Spacebar dictation in Ask AI.
- **Compact Overlay & Fullscreen Follow** — Picture-in-picture floating bar with click-through empty space, transparency controls, screen-share hiding, and native macOS accessory-overlay support so pinned windows follow you onto fullscreen apps without ever switching Spaces.
- **OS-Level Global Shortcuts** — Intercepted by macOS/Windows before your browser sees the keystroke, so you can generate answers, summarize, capture screenshots, dictate questions, scroll, or hide/show without stealing focus from your browser.

## Shortcuts

### Global Shortcuts (Desktop App — OS-level, zero focus steal)

These shortcuts are registered with macOS/Windows directly, so they fire even while you are clicking or typing in a browser or fullscreen app without taking focus away from it. Check live OS registration status anytime in **Settings → Shortcuts**.

| Action                                         | macOS     | Windows                     |
| ---------------------------------------------- | --------- | --------------------------- |
| Generate / stop answer                         | ⌘⇧G       | Ctrl+Shift+G                |
| Summarize / stop                               | ⌘⇧S       | Ctrl+Shift+S                |
| Screenshot & Ask AI                            | ⌘⇧1       | Ctrl+Shift+1                |
| Voice Ask (start / stop & send)                | ⌘⇧M       | Ctrl+Shift+M                |
| Live Listen (start / stop transcription)       | ⌘⇧L       | Ctrl+Shift+L                |
| Show / hide overlay (without stealing focus)   | ⌘⇧H       | Ctrl+Shift+H                |
| Toggle Stealth Lock (click-through & no focus) | ⌘⇧E       | Ctrl+Shift+E                |
| Scroll answer up / down                        | ⌘⇧U · ⌘⇧D | Ctrl+Shift+U · Ctrl+Shift+D |

## Links

- [Getting Started](./docs/getting-started.md)
- [Provider Setup Guide](./docs/providers.md)
- [Releases](https://github.com/innovatorved/realtime-interview-copilot/releases/latest)
- [Contributing](./CONTRIBUTING.md)
- [Terms of Service](./TERMS.md)
- [Privacy Policy](./PRIVACY.md)
- [License](./LICENSE)
- [Issues](https://github.com/innovatorved/realtime-interview-copilot/issues)
- Contact: [contact@vedgupta.in](mailto:contact@vedgupta.in)
