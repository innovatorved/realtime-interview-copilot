# Getting Started Guide

This guide walks you through installing and setting up **Meeting Copilot** (Realtime Interview Copilot) in execution order—from downloading and verifying the installer, signing in with VedGupta SSO and account approval, enabling OS audio permissions, configuring BYOK providers, running the preflight check, and setting up multi-profile contexts to running your first live Copilot or Ask AI session.

Browse the [Documentation Index](./README.md) or jump to the [Provider Setup Guide](./providers.md) for API presets, billing details, and HTTP error fixes.

---

## Install & Verify the Desktop App

Prebuilt releases install the desktop app as **Meeting Copilot** and support **macOS 11+ (Apple Silicon)** and **Windows x64**.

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
# Windows (PowerShell) — compare the Hash output with the matching entry in SHA256SUMS.txt
# Use '.\Meeting Copilot-*.exe' instead if your downloaded installer preserves spaces
Get-FileHash .\Meeting.Copilot-*.exe -Algorithm SHA256
```

---

## Stage 1: Sign In with VedGupta SSO & Account Approval

Meeting Copilot uses **VedGupta SSO** (`sso.vedgupta.in`) with OAuth 2.1 + PKCE and a desktop deep-link callback (`realtime-copilot://auth-callback`). An authorized account is required before you can access **Settings** or the main workspace.

1. Launch the desktop app.
2. Review and check **I agree to the Terms & Data Policy** (click **Read policy** to view the full terms, or read [PRIVACY.md](../PRIVACY.md)). Local API keys, audio, transcripts, prompts, and generated answers stay on your computer or go directly to your configured provider in default builds.
3. Click **Sign in with VedGupta SSO** to complete sign-in in your browser. Once finished, your browser redirects back to the app automatically.
   - If the browser redirect does not return automatically, click **Use one-time SSO code instead**, paste the one-time code, and click **Verify**.
4. **Wait for manual admin approval (`isApproved`)**: New accounts land on the **Waiting for admin approval** (`PENDING`) screen. Access is reviewed and approved manually in batches by the maintainer—this is an intentional product gate, and you will receive an email notification as soon as your account is approved.
   - Click **Check status** in the app to refresh your approval status without restarting.
   - Click **SSO Portal** to open [sso.vedgupta.in](https://sso.vedgupta.in) in your browser.
   - Need urgent access or have questions? Email [contact@vedgupta.in](mailto:contact@vedgupta.in).
   - Prefer to run your own backend and manage user approvals yourself? Follow the [Self-Hosting Guide](./self-hosting.md).

---

## Stage 2: Enable OS Audio Permissions

To transcribe the interviewer's voice in real time, the desktop app captures system audio directly—no virtual audio driver is required.

### macOS (CoreAudio System Capture)

On macOS, capturing system audio (and screenshots when triggered) requires **Screen & System Audio Recording** permission:

1. In the in-app **Enable system audio capture** prompt, click **Enable Screen Recording** (or open **System Settings → Privacy & Security → Screen & System Audio Recording** manually).
2. Toggle the switch **ON** next to **Meeting Copilot**.
3. **Relaunch the app** so macOS applies the new permission:
   - Accept macOS's **Quit & Reopen** prompt, **or**
   - Click **Relaunch app** in the in-app banner if you already toggled it on.

> [!NOTE]
> Screen Recording permission is used only to capture system audio locally (and on-demand screenshots when you trigger Screenshot & Ask AI). Your screen is never uploaded or streamed to our servers. **Ask AI** and microphone input still work without this permission.

### Windows (WASAPI Loopback)

Windows captures system audio via **WASAPI Loopback** without extra drivers:

1. Confirm your speakers or headphones are set as the **default Windows playback device** and are not muted.
2. If audio capture fails or stays flat, click **Open Sound Settings** in the in-app audio guidance (or **Preflight Check**) to verify Windows Sound permissions and active output device.
3. If WASAPI loopback still stays silent, disable **Exclusive Mode** on your playback device in Windows Sound device properties.

### Linux & Browser Dev Mode

- **Linux (PipeWire / PulseAudio)**: Confirm your PipeWire or PulseAudio output sink monitor is active and unmuted (for example in Sound Settings or `pavucontrol`), and keep your meeting app routed to the default audio sink.
- **Browser dev mode**: Select the meeting tab or window in the share picker and check **"Share tab audio"**.

---

## Stage 3: Configure BYOK Providers in Settings

Once your account is approved, open **Settings** (`⌥S` on macOS or `Alt+S` on Windows) to configure your local Bring-Your-Own-Key (BYOK) providers. In the desktop app, keys are encrypted locally on disk (AES-256-GCM), stay inside Electron's main process, and are sent directly from your computer to your chosen provider.

1. **AI Provider**: Choose **OpenAI** or **OpenAI-Compatible**, enter your API key (and optional Base URL / model under **Advanced provider options** in OpenAI mode, or via **Quick fill** in OpenAI-Compatible mode), then click **Test Connection** and **Save**.
2. **Speech-to-Text**: Choose **OpenAI / Compatible** (can reuse your **AI Provider** key) or select the **Deepgram** tab and choose **Nova-3** from the **Model** dropdown for real-time streaming transcription.

See the [Provider Setup Guide](./providers.md) for:

- **OpenAI** setup and API billing credit requirements (a ChatGPT Plus subscription does not include API credits).
- **Free Setup (Groq + Deepgram)** quick-fill steps.
- Other OpenAI-compatible endpoints (OpenRouter, Gemini, Together, local Ollama / LM Studio).

> [!TIP]
> If **Test Connection** returns HTTP `401`, `404`, or `429`, check the [Troubleshooting Guide](./troubleshooting.md) for direct fixes.

---

## Stage 4: Run the In-App Preflight Check

Before joining a live call, open **Preflight** from the top bar (or click **Preflight Check** inside **Settings**) to verify all four readiness checks in one place:

1. **AI Provider** — Confirm your LLM is configured and click **Test** to verify connectivity and latency (or **Configure** / **Edit** to update keys).
2. **Speech-to-Text** — Confirm your STT provider connects cleanly (**Test** / **Retest**, or **Configure** if missing).
3. **OS Audio Setup** — Confirm macOS Screen Recording is granted or Windows WASAPI playback guidance is clear.
4. **System Audio Self-Test** — Play any audio in your browser or meeting app, then click **Run 5s Audio Check**. Watch the 16-segment audio level meter confirm `System audio verified`.
   - If you see `Fix before starting: No system audio detected`, follow the recovery tips shown in the drawer before joining your call.
5. Click **Start Live Copilot** when all checks pass (or **Skip for now** to return to the workspace). Preflight verification is remembered for your current provider configuration and platform.

---

## Stage 5: Set Up Multi-Profile Interview Contexts

You can maintain separate interview profiles (for example, different companies, roles, or interview stages) so answers stay tailored to the active call:

1. Open the **Interview Context** panel in the workspace (also accessible from Compact mode).
2. Create, duplicate, or switch profiles using the profile selector. Each profile stores:
   - **Profile name** and optional **stage** (e.g., `Acme Corp (System Design)`).
   - **Resume** (upload a supported file; parsed text is attached and automatically trimmed if it exceeds prompt limits).
   - **Job description**.
   - **Interview notes** (key stories, metrics, or reminders).
3. Switching profiles updates **Copilot**, **Ask AI**, and **Compact mode** automatically, with debounced auto-save and cloud sync.

---

## Stage 6: Copilot Mode vs. Ask AI

Understanding the difference between **Copilot** and **Ask AI** avoids the most common first-session surprise. Both workflows share your active interview profile and work in either Full or Compact overlay mode:

| Mode        | Requires Live Listen?            | Best For                                                                       | How to Trigger                                                                                                                                                                                                                                                             |
| ----------- | -------------------------------- | ------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Copilot** | **Yes** (`⌘⇧L` / `Ctrl+Shift+L`) | Answering live interviewer questions from system audio transcripts             | Start **Live Listen** (`⌘⇧L` / `Ctrl+Shift+L`), toggle **Auto-Answer** (`ON` / `OFF`) or press **Generate / stop answer** (`⌘⇧G` / `Ctrl+Shift+G`), click **Answer** or any transcript line, and generate call notes anytime with **Summarize** (`⌘⇧S` / `Ctrl+Shift+S`).  |
| **Ask AI**  | **No** (works standalone)        | Testing your setup, typed prompts, voice dictation, or coding/screen questions | Switch to **Ask AI** (`⌥A` / `Alt+A`), type a prompt, use Push-to-Talk (`Ctrl+Space` or plain `Space` on non-interactive areas), press **Voice Ask** (`⌘⇧M` / `Ctrl+Shift+M`), or capture and solve screenshots (`⌘⇧1` / `Ctrl+Shift+1`, then `⌘⇧↵` / `Ctrl+Shift+Enter`). |

- **Copilot** only generates answers from active live transcript data. If **Live Listen** is off or no system audio is being transcribed, Copilot has nothing to answer yet.
- **Ask AI** works immediately even without Live Listen or system audio capture enabled, and supports multi-turn follow-ups and quick thread resets (`⌘⇧N` / `Ctrl+Shift+N`).

### Key Global Shortcuts (Zero Focus Steal)

Check live OS registration status and remap bindings anytime in **Settings → Shortcuts** (or review the full [Shortcuts table in README.md](../README.md#shortcuts)):

- **Generate / stop answer**: `⌘⇧G` (macOS) · `Ctrl+Shift+G` (Windows)
- **Summarize / stop**: `⌘⇧S` (macOS) · `Ctrl+Shift+S` (Windows)
- **Screenshot & Ask AI**: `⌘⇧1` (macOS) · `Ctrl+Shift+1` (Windows)
- **Solve Screenshots**: `⌘⇧↵` (macOS) · `Ctrl+Shift+Enter` (Windows)
- **Clear Screenshots**: `⌘⇧⌫` (macOS) · `Ctrl+Shift+Backspace` (Windows)
- **Voice Ask (start / stop & send)**: `⌘⇧M` (macOS) · `Ctrl+Shift+M` (Windows)
- **Live Listen (start / stop transcription)**: `⌘⇧L` (macOS) · `Ctrl+Shift+L` (Windows)
- **Show / hide overlay**: `⌘⇧H` (macOS) · `Ctrl+Shift+H` (Windows)
- **Toggle Stealth Lock (click-through & no focus)**: `⌘⇧E` (macOS) · `Ctrl+Shift+E` (Windows)

---

## Troubleshooting Checklist

### Still seeing "Waiting for admin approval"

- Access is approved manually in batches, and you will receive an email once approved.
- Click **Check status** on the waiting screen to refresh your account status immediately.
- Visit **SSO Portal** ([sso.vedgupta.in](https://sso.vedgupta.in)) to verify your VedGupta SSO account.
- For urgent access or questions, email [contact@vedgupta.in](mailto:contact@vedgupta.in).

### Copilot is not responding, but Ask AI works

- **Confirm Live Listen is active**: Press `⌘⇧L` (macOS) or `Ctrl+Shift+L` (Windows) and verify live transcript lines appear as audio plays. Copilot requires active live transcription to generate responses.
- **Run the 5-second audio check**: Open **Preflight** and click **Run 5s Audio Check** while playing audio in a browser or meeting app.
- **Verify OS audio permissions**:
  - **macOS**: Confirm **Screen & System Audio Recording** is enabled for Meeting Copilot and that you **relaunched the app** after toggling it on.
  - **Windows**: Confirm your active speakers/headphones are the default playback device, unmuted, and not locked by Exclusive Mode.
- **Verify Speech-to-Text**: Click **Test** on the **Speech-to-Text** card in **Preflight Check** and consult [Provider Setup Guide](./providers.md#troubleshooting) or [Troubleshooting Guide](./troubleshooting.md) if you see HTTP `401`, `404`, or `429` errors.

### Window won't accept clicks or Stealth Lock is stuck on

- Press **`⌘⇧E`** (macOS) or **`Ctrl+Shift+E`** (Windows)—or click the **Eye** icon in the titlebar—to toggle **Stealth Lock** (click-through & no focus) on or off.
- Turning on **Stealth Lock** passes clicks through the window body without stealing focus, while keeping the top bar clickable and draggable; it does **not** automatically start **Live Listen**, so make sure Live Listen (`⌘⇧L` / `Ctrl+Shift+L`) is also active when using Copilot mode.

---

## Next Steps

- [Documentation Index](./README.md) — Overview of all guides and quick links.
- [Provider Setup Guide](./providers.md) — OpenAI, free Groq + Deepgram, OpenRouter, Gemini, Together, Ollama, and LM Studio settings.
- [Troubleshooting Guide](./troubleshooting.md) — Resolve HTTP 401/404/429 errors, Stealth Lock recovery, empty transcripts, and audio permission issues.
- [Self-Hosting Guide](./self-hosting.md) — Deploy your own `realtime-worker-api` backend.
