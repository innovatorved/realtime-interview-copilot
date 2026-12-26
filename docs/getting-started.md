# Getting Started

This guide walks you through installing **Realtime Interview Copilot** (Meeting Copilot), signing in with VedGupta SSO, configuring your own AI and Speech-to-Text keys (BYOK), verifying audio with the live-interview preflight check, and using Copilot and Ask AI workflows.

---

## 1. Install the Desktop App

### macOS (Homebrew)

```bash
brew tap innovatorved/tap
brew install --cask realtime-interview-copilot
```

To update later:

```bash
brew update && brew upgrade --cask realtime-interview-copilot
```

### Windows (WinGet)

```powershell
irm https://raw.githubusercontent.com/innovatorved/winget/main/install-realtime-interview-copilot.ps1 | iex
```

Re-run the same command to update.

### Manual Downloads & Verification

Installers (`.dmg`, `.zip`, `.exe`) are also published on [GitHub Releases](https://github.com/innovatorved/realtime-interview-copilot/releases/latest) along with a `SHA256SUMS.txt` manifest and GitHub build provenance attestations.

```bash
# macOS checksum verification
shasum -a 256 --ignore-missing -c SHA256SUMS.txt

# GitHub build provenance verification
gh attestation verify <downloaded-installer> --repo innovatorved/realtime-interview-copilot
```

```powershell
# Windows (PowerShell) — compare output with SHA256SUMS.txt
Get-FileHash .\Realtime.Interview.Copilot.Beta-*.exe -Algorithm SHA256
```

---

## 2. Sign In & Manual Account Approval

Meeting Copilot uses **VedGupta SSO** (`sso.vedgupta.in`) with OAuth 2.1 + PKCE and a desktop deep-link callback (`realtime-copilot://auth-callback`).

1. Launch the app and click **Sign in** to open the VedGupta SSO flow in your browser.
2. Complete sign-in and allow the browser to redirect back to the desktop app.
3. **Manual account approval (`isApproved`)**:
   - Hosted accounts are reviewed and approved manually in batches.
   - Until your account is approved (`isApproved: true`), the app displays the **Waiting for admin approval** screen.
   - Click **Check status** on that screen after receiving an approval email to refresh your session without restarting.
   - For urgent hosted access questions, email [contact@vedgupta.in](mailto:contact@vedgupta.in).
   - If you prefer to run your own backend and manage user approvals yourself, follow the [Self-Hosting Guide](./self-hosting.md).

---

## 3. Configure Your AI & Speech-to-Text Providers (BYOK)

All AI completions and speech-to-text requests run directly from your computer using your own API keys. In the desktop app, keys are encrypted locally on disk (AES-256-GCM) and kept inside Electron's main process.

1. Open **Settings** (`⌥S` on macOS or `Alt+S` on Windows).
2. Configure **AI Provider** (OpenAI or OpenAI-Compatible) and **Speech-to-Text** (OpenAI / Compatible or Deepgram).
3. Click **Test Connection**, then **Save**.

For exact Base URLs, model IDs, one-click **Quick fill** presets, and free-tier options (Groq + Deepgram), see the [Provider Setup Guide](./providers.md).

> [!TIP]
> If **Test Connection** returns HTTP 401, 404, or 429, check the [Troubleshooting Guide](./troubleshooting.md) for direct fixes.

---

## 4. Run a Live-Interview Preflight Check

Before joining a real call, open the **Preflight** drawer to confirm audio capture and provider connectivity end-to-end:

1. **OS Audio Setup**:
   - **macOS (CoreAudio System Capture)**: Open **System Settings → Privacy & Security → Screen & System Audio Recording**, enable **Meeting Copilot**, and relaunch the app if prompted. No virtual audio driver is required.
   - **Windows (WASAPI Loopback)**: Confirm your speakers or headphones are set as the default Windows playback device and are not muted.
   - **Linux (PipeWire / PulseAudio)**: Confirm your default output sink monitor is active and unmuted in Sound Settings or `pavucontrol`.
   - **Browser dev mode**: Select the meeting tab or window in the share picker and check **"Share tab audio"**.
2. **Audio Loopback Self-Test**: Play a short video or audio clip in your browser and run the 5-second self-test. Verify the live level meter responds above silence.
3. **Provider Connectivity**: Confirm both **LLM** and **Speech-to-Text** checks pass. Preflight verification is remembered for your current provider configuration and platform.

---

## 5. Set Up Multi-Profile Interview Contexts

You can maintain separate interview profiles (for example, different companies, roles, or interview stages) so answers stay tailored to the active call:

1. Open the **Interview Context** panel in the workspace (also accessible from Compact mode).
2. Create, duplicate, or switch profiles using the profile selector. Each profile stores:
   - **Profile name** and optional **stage** (e.g., `Acme Corp (System Design)`).
   - **Resume** (upload a supported file; parsed text is attached and automatically trimmed if it exceeds prompt limits).
   - **Job description**.
   - **Interview notes** (key stories, metrics, or reminders).
3. Switching profiles updates **Copilot**, **Ask AI**, and **Compact mode** automatically, with debounced auto-save and cloud sync.

---

## 6. Copilot vs. Ask AI Workflows

Meeting Copilot provides two complementary workflows that share your active interview profile and can be used in either Full or Compact overlay mode:

| Workflow    | Best for                                                               | How to use                                                                                                                                                                                                                                                                                                                                                                                   |
| ----------- | ---------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Copilot** | Live spoken questions from an interviewer over system audio            | Start Live Listen (`⌘⇧L` on macOS / `Ctrl+Shift+L` on Windows). Toggle **Auto-Answer** (`ON` / `OFF`) to answer automatically when the speaker pauses, or trigger on-demand answers (`⌘⇧G` / `Ctrl+Shift+G` or click **Answer** / any transcript line). Generate structured call notes anytime with **Summarize** (`⌘⇧S` / `Ctrl+Shift+S`, or `⌘⇧Enter` / `Ctrl+Shift+Enter` while focused). |
| **Ask AI**  | Typed questions, voice dictation, coding problems, or screen questions | Switch to **Ask AI** (`⌥A` / `Alt+A`), type a prompt, hold `Ctrl+Space` for Push-to-Talk dictation (or use global Voice Ask `⌘⇧M` / `Ctrl+Shift+M`), or capture the screen with **Screenshot & Ask AI** (`⌘⇧1` / `Ctrl+Shift+1`). Supports multi-turn follow-ups and quick resets (`⌘⇧N` / `Ctrl+Shift+N`).                                                                                  |

### Key Global Shortcuts (Zero Focus Steal)

Check live OS registration status and remap bindings anytime in **Settings → Shortcuts**:

- **Generate / stop answer**: `⌘⇧G` (macOS) · `Ctrl+Shift+G` (Windows)
- **Summarize / stop**: `⌘⇧S` (macOS) · `Ctrl+Shift+S` (Windows)
- **Screenshot & Ask AI**: `⌘⇧1` (macOS) · `Ctrl+Shift+1` (Windows)
- **Voice Ask (start / stop & send)**: `⌘⇧M` (macOS) · `Ctrl+Shift+M` (Windows)
- **Live Listen (start / stop transcription)**: `⌘⇧L` (macOS) · `Ctrl+Shift+L` (Windows)
- **Show / hide overlay**: `⌘⇧H` (macOS) · `Ctrl+Shift+H` (Windows)
- **Toggle Stealth Lock (click-through & no focus)**: `⌘⇧E` (macOS) · `Ctrl+Shift+E` (Windows)

---

## Next Steps

- [Provider Setup Guide](./providers.md) — OpenAI, free Groq + Deepgram, OpenRouter, Gemini, Ollama, and LM Studio settings.
- [Troubleshooting Guide](./troubleshooting.md) — Resolve HTTP 401/404/429 errors, Stealth Lock traps, and audio permission issues.
- [Self-Hosting Guide](./self-hosting.md) — Deploy your own `realtime-worker-api` backend.
