# Getting Started Guide

This guide walks you through first-run setup for **Meeting Copilot** (Realtime Interview Copilot) in execution order—from initial sign-in and account approval to verifying audio capture and running your first live session.

For provider presets, API billing details, and HTTP error fixes, see the [Provider Setup Guide](./providers.md).

---

## Stage 1: Sign In with VedGupta SSO & Account Approval

Meeting Copilot requires an authorized **VedGupta SSO** account before you can access **Settings** or the main workspace.

1. Launch the desktop app.
2. Review and check **I agree to the Terms & Data Policy** (click **Read policy** to view the full terms). Local API keys, audio, and transcripts never leave your computer to admin servers.
3. Click **Sign in with VedGupta SSO** to complete sign-in in your browser. Once finished, your browser redirects back to the app automatically.
   - If the browser redirect does not return automatically, click **Use one-time SSO code instead**, paste the one-time code, and click **Verify**.
4. **Wait for manual admin approval**: New accounts land on the **Waiting for admin approval** (`PENDING`) screen. Access is reviewed and approved manually in batches by the maintainer—this is an intentional product gate, and you will receive an email notification as soon as your account is approved.
   - Click **Check status** in the app to refresh your approval status without restarting.
   - Click **SSO Portal** to open [sso.vedgupta.in](https://sso.vedgupta.in) in your browser.
   - Need urgent access or have questions? Email [contact@vedgupta.in](mailto:contact@vedgupta.in).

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

### Linux (PipeWire / PulseAudio)

Confirm your PipeWire or PulseAudio output sink monitor is active and unmuted (for example in Sound Settings or `pavucontrol`), and keep your meeting app routed to the default audio sink.

---

## Stage 3: Configure BYOK Providers in Settings

Once your account is approved, open **Settings** (`⌥S` on macOS or `Alt+S` on Windows) to configure your local Bring-Your-Own-Key (BYOK) providers. Keys are encrypted locally on disk (AES-256-GCM) and sent directly from your computer to your chosen provider.

1. **AI Provider (LLM)**: Choose **OpenAI** or **OpenAI-Compatible**, enter your API key, Base URL, and model, then click **Test Connection** and **Save**.
2. **Speech-to-Text (STT)**: Choose **OpenAI / Compatible** (can reuse your LLM key) or **Deepgram (Nova-3)** for real-time streaming transcription.

See the [Provider Setup Guide](./providers.md) for:

- **OpenAI** setup and API billing credit requirements (a ChatGPT Plus subscription does not include API credits).
- **Free Setup (Groq + Deepgram)** quick-fill steps.
- Other OpenAI-compatible endpoints (OpenRouter, Gemini, Together, local Ollama / LM Studio).
- Fixes for **HTTP 401**, **HTTP 404**, and **HTTP 429** errors.

---

## Stage 4: Run the In-App Preflight Check

Before joining a live call, open **Preflight** from the top bar (or click **Preflight Check** inside **Settings**) to verify all four readiness checks in one place:

1. **AI Provider** — Confirm your LLM is configured and click **Test** to verify connectivity and latency (or **Configure** / **Edit** to update keys).
2. **Speech-to-Text** — Confirm your STT provider connects cleanly (**Test** / **Retest**, or **Configure** if missing).
3. **OS Audio Setup** — Confirm macOS Screen Recording is granted or Windows WASAPI playback guidance is clear.
4. **System Audio Self-Test** — Play any audio in your browser or meeting app, then click **Run 5s Audio Check**. Watch the 16-segment audio level meter confirm `System audio verified`.
   - If you see `Fix before starting: No system audio detected`, follow the recovery tips shown in the drawer before joining your call.
5. Click **Start Live Copilot** when all checks pass (or **Skip for now** to return to the workspace).

---

## Stage 5: Copilot Mode vs. Ask AI

Understanding the difference between **Copilot** and **Ask AI** avoids the most common first-session surprise:

| Mode        | Requires Live Listen?            | Best For                                                                       | How to Trigger                                                                                                                                                                             |
| ----------- | -------------------------------- | ------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Copilot** | **Yes** (`⌘⇧L` / `Ctrl+Shift+L`) | Answering live interviewer questions from system audio transcripts             | Start **Live Listen** (`⌘⇧L` / `Ctrl+Shift+L`), then press **Generate / stop answer** (`⌘⇧G` / `Ctrl+Shift+G`), click **Answer** or any transcript line, or toggle **Auto-Answer** (`ON`). |
| **Ask AI**  | **No** (works standalone)        | Testing your setup, typed prompts, voice dictation, or coding/screen questions | Type a prompt in **Ask AI**, hold **Spacebar** / press **Voice Ask** (`⌘⇧M` / `Ctrl+Shift+M`), or press **Screenshot & Ask AI** (`⌘⇧1` / `Ctrl+Shift+1`).                                  |

- **Copilot** only generates answers from active live transcript data. If **Live Listen** is off or no system audio is being transcribed, Copilot has nothing to answer yet.
- **Ask AI** works immediately even without Live Listen or system audio capture enabled.

See the full [Shortcuts table in README.md](../README.md#shortcuts) (or **Settings → Shortcuts**) for all OS-level global shortcuts.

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
- **Verify Speech-to-Text**: Click **Test** on the **Speech-to-Text** card in **Preflight Check** and consult [Provider Setup Guide](./providers.md#troubleshooting) if you see HTTP `401`, `404`, or `429` errors.

### Window won't accept clicks or Stealth Lock is stuck on

- Press **`⌘⇧E`** (macOS) or **`Ctrl+Shift+E`** (Windows)—or click the **Eye** icon in the titlebar—to toggle **Stealth Lock** (click-through & no focus) on or off.
- Turning on Stealth Mode hides the overlay from screen share and prevents focus stealing, but it does **not** automatically start **Live Listen**; make sure Live Listen (`⌘⇧L` / `Ctrl+Shift+L`) is also active when using Copilot mode.
