# Troubleshooting Guide

Use this guide to diagnose and fix common setup, API provider, Stealth Lock, audio capture, and sign-in issues.

## Quick Symptom Index

- [HTTP 401: API Key Rejected](#http-401-api-key-rejected)
- [HTTP 404: Endpoint or Model Not Found](#http-404-endpoint-or-model-not-found)
- [HTTP 429: Rate Limit or Quota Reached](#http-429-rate-limit-or-quota-reached)
- [Model and Base URL Mismatches](#model-and-base-url-mismatches)
- [Stealth Lock: Unable to Move, Click, or Close the Window](#stealth-lock-unable-to-move-click-or-close-the-window)
- [Empty Transcript in Copilot Mode](#empty-transcript-in-copilot-mode)
- [Audio and Screen Capture Permissions](#audio-and-screen-capture-permissions)
- [Unable to Sign In or Account Pending Approval](#unable-to-sign-in-or-account-pending-approval)
- [Collecting Diagnostics for a Bug Report](#collecting-diagnostics-for-a-bug-report)

---

## HTTP 401: API Key Rejected

**Typical messages:**

- `AI provider rejected your API key (HTTP 401). Check your API key in Settings.`
- `Invalid API key. Double-check your key and try again.`

**Causes and fixes:**

1. **Key does not match the selected provider / Base URL**: For example, pasting a Groq key (`gsk_...`) while **Provider Mode** is still set to `OpenAI` (`https://api.openai.com/v1`), or using an OpenAI key (`sk-...`) against Groq/OpenRouter. Verify both fields against the [Provider Setup Guide](./providers.md).
2. **Restricted OpenAI project key**: If you created a scoped OpenAI API key, ensure it has **All** permissions (or at least **Model capabilities: Write** / `model.request`).
3. **Extra whitespace or revoked key**: Re-copy the key directly from your provider console, paste it into **Settings → AI Provider**, click **Test Connection**, and then click **Save**.
4. **Session sign-out (app 401 vs. BYOK 401)**: If the message says `You're signed out. Please sign in again.`, your VedGupta SSO session expired rather than your AI API key — sign in again via the prompt.

---

## HTTP 404: Endpoint or Model Not Found

**Typical messages:**

- `AI endpoint or model not found (HTTP 404). Check your Base URL and Model in Settings.`
- `The model 'meta-llama/llama-4-scout-17b-16e-instruct' does not exist or you do not have access to it.`
- `The model 'llama-3.3-70b-versatile' does not exist or you do not have access to it.`

**Causes and fixes:**

1. **Model ID belongs to a different provider**: This is the most common cause of HTTP 404. For example, sending a Groq Llama model ID (such as `meta-llama/llama-4-scout-17b-16e-instruct` or `llama-3.3-70b-versatile`) while **Provider Mode** is still set to `OpenAI`, or sending an OpenAI model ID to Groq.
2. **Use Quick Fill presets**: In **Settings → AI Provider**, select **OpenAI-Compatible** and click a **Quick fill** preset (such as **Groq (Free)**) so Base URL and Model are updated together.
3. **Check Base URL format**: Ensure the Base URL ends at the API version root (for example, `.../v1` or `.../openai/v1`) without extra path segments like `/chat/completions`.
4. **Verify model availability on your account**: Confirm the model ID is listed in the [Provider Setup Guide](./providers.md) or currently active in your provider's dashboard, then run **Test Connection** and **Save**.

---

## HTTP 429: Rate Limit or Quota Reached

**Typical messages:**

- `Too many requests — please wait a moment and try again.`
- `Rate limit or quota reached. Wait a moment or check your provider billing.`

**Causes and fixes:**

1. **OpenAI `$0` API billing balance**: A ChatGPT Plus subscription does **not** include OpenAI API credits. Add API billing credits in the OpenAI billing dashboard, or switch to a free-tier provider.
2. **Free-tier rate limit**: Wait a few seconds before sending the next request, or switch to a lighter/faster model on your provider.
3. **Free alternative**: Follow the **Free Setup (Groq + Deepgram)** section in the [Provider Setup Guide](./providers.md).

---

## Model and Base URL Mismatches

Before debugging further, run through this 4-point checklist in **Settings → AI Provider**:

1. **Provider Mode** matches your host (`OpenAI` for OpenAI's official API, `OpenAI-Compatible` for Groq, OpenRouter, Gemini, Together, Ollama, or LM Studio).
2. **API Key prefix** matches the provider (e.g., `sk-...` for OpenAI, `gsk_...` for Groq).
3. **Base URL** matches the exact endpoint listed in the [Provider Setup Guide](./providers.md) (no typos, no trailing `/chat/completions`).
4. **Model** is a valid model ID served by that exact Base URL — click **Test Connection** and confirm it passes before clicking **Save**.

---

## Stealth Lock: Unable to Move, Click, or Close the Window

When **Stealth Lock** is enabled, the overlay body becomes click-through and non-focusable so it never steals focus from your browser or meeting app.

**How to exit Stealth Lock anytime:**

- Press **`Ctrl+Shift+E`** on Windows/Linux or **`⌘⇧E`** on macOS.
- Or click the **Eye** icon in the window titlebar.

**Moving and closing while Stealth Lock is ON:**

- The titlebar remains interactive: drag the titlebar to reposition the window or click **X** to close cleanly.
- If you are on an older release where Windows Stealth Mode blocked dragging or closing, update to the latest release from [GitHub Releases](https://github.com/innovatorved/realtime-interview-copilot/releases/latest) (fixed in `v0.24.4+`).
- If `Ctrl+Shift+E` / `⌘⇧E` does not respond, open **Settings → Shortcuts** to check whether another app claimed the shortcut and remap it if needed.

---

## Empty Transcript in Copilot Mode

**Typical messages:**

- `No transcript yet. Start listening to capture audio.`
- `Listening, but no speech captured yet. Check your audio source or wait for speech.`
- `Nothing to send — start transcription or type a question first.`

**Why this happens and how to fix it:**

1. **Live Listen is not running**: Copilot answers are generated from captured transcript text. Click **Listen** or press `⌘⇧L` (macOS) / `Ctrl+Shift+L` (Windows) before requesting an answer.
2. **No system audio is reaching the app**: Open the **Preflight** drawer and run the 5-second audio loopback self-test while playing speech in your browser or meeting app. If the level meter stays flat, check your OS audio permissions below.
3. **STT key or provider not configured**: Open **Settings → Speech-to-Text** and verify your OpenAI/Compatible STT key or Deepgram key passes connection testing (see the [Provider Setup Guide](./providers.md)).
4. **Want to ask a question without waiting for system audio?** Switch to **Ask AI** (`⌥A` / `Alt+A`) to type a question, use Push-to-Talk mic dictation (`Ctrl+Space`), or capture a screenshot (`⌘⇧1` / `Ctrl+Shift+1`).

---

## Audio and Screen Capture Permissions

### macOS

- **System audio & screenshots (Screen Recording)**: Open **System Settings → Privacy & Security → Screen & System Audio Recording**, enable **Meeting Copilot**, and **relaunch the app** so macOS applies the permission. You can also check status from **Settings → Help & Support → Check Access**.
- **Voice Ask / Push-to-Talk (Microphone)**: Open **System Settings → Privacy & Security → Microphone** and enable **Meeting Copilot**.
- Confirm macOS system output is not muted.

### Windows

- **System audio (WASAPI Loopback)**: Confirm your active speakers or headphones are set as the **default Windows playback device** and are not muted in Windows Sound Settings.
- **Exclusive mode**: If WASAPI loopback stays silent while audio is playing, open your playback device's **Properties → Advanced** in Windows Sound Settings and disable **"Allow applications to take exclusive control of this device"**.
- **Microphone (Ask AI dictation)**: Confirm desktop apps are allowed to access the microphone in **Windows Settings → Privacy & security → Microphone**.

### Linux

- Open Sound Settings or `pavucontrol` and confirm your output sink's **monitor** source is unmuted.
- Make sure your browser or meeting app outputs to the active default audio sink.

### Browser Dev Mode

- When the browser share dialog opens, select the specific meeting tab or window and enable **"Share tab audio"** before clicking **Share**.

---

## Unable to Sign In or Account Pending Approval

- **Pending approval (`isApproved`)**: Hosted accounts require manual approval after VedGupta SSO sign-in. Wait for your approval email and click **Check status** on the waiting screen, or reach out to [contact@vedgupta.in](mailto:contact@vedgupta.in).
- **Session verification error**: Click **Retry** or **Sign in again** on the session screen, and ensure `sso.vedgupta.in` and the backend worker URL are not blocked by a firewall or VPN.
- **Need immediate independent access?** Deploy your own backend worker and manage approvals yourself using the [Self-Hosting Guide](./self-hosting.md).

---

## Collecting Diagnostics for a Bug Report

If you still need help:

1. Open **Settings → Help & Support**.
2. Click **Copy diagnostics** (copies a secret-free diagnostic snapshot including app version, platform, screen permission state, and global shortcut registration).
3. Click **Report issue on GitHub** and paste the diagnostics along with the exact error message.
