# Privacy Policy

**Effective / Policy Version:** `2026-11`

Meeting Copilot (Realtime Interview Copilot) is an open-source desktop
application maintained by Ved Gupta. This document explains what stays strictly
on your device, what goes directly to your chosen AI and transcription
providers, and what platform/telemetry data is collected by the backend.

---

## 1. Summary (Direct Local BYOK Architecture)

- **Bring Your Own Keys (BYOK):** You enter your own **OpenAI**,
  **OpenAI-compatible**, or **Deepgram** API keys in **Settings** (`⌥S` / `Alt+S`).
- **Local Key Storage:** In the desktop app, keys are encrypted at rest on
  your machine using **AES-256-GCM** + `scrypt` (`byok.enc` + `byok.key` in
  Electron's `userData` directory with `0600` permissions — wrapped by Windows
  DPAPI via Electron `safeStorage` on Windows, and stored as a `0600` local
  master key on unsigned macOS builds to avoid repeated macOS Keychain
  prompts). Plaintext keys stay strictly inside Electron's main process and
  never enter the renderer. In browser mode, keys are stored in
  `localStorage`. Keys **never** go to Worker or Admin servers.
- **Direct-to-Provider AI & Audio:** Audio streams, live transcripts,
  screenshots, prompts, and AI answers travel directly between your device
  (via Electron's Node main process for both HTTP completions and streaming
  STT WebSockets) and the **OpenAI**, **OpenAI-compatible**, or **Deepgram**
  endpoints you configure.
- **Platform Access & Telemetry:** The platform backend
  (`realtime-worker-api`) handles only VedGupta SSO authentication, account
  license/approval and ban enforcement, session revocation, optional
  cloud-saved Notes & Interview Context, and metadata-only usage telemetry.

---

## 2. What Stays 100% Local (Never Sent to Worker / Admin Servers)

The following never leave your machine to Worker or Admin servers:

- **API keys & tokens** (OpenAI, OpenAI-compatible, and Deepgram keys).
- **Live system audio and microphone audio** (streamed directly to your
  configured Speech-to-Text provider).
- **Live transcripts** generated during Copilot or Ask AI dictation.
- **Screenshots** captured via `⌘⇧1` / `Ctrl+Shift+1` or the camera button
  (sent only directly to your configured LLM endpoint when you submit a message).
- **Prompts & generated AI answers** (including custom system prompts and
  IndexedDB Q&A turn history stored locally).

---

## 3. Direct-to-Provider Traffic (Third-Party APIs)

When you run a session or send a prompt, your machine connects directly over
HTTPS / WSS to the provider you configured in **Settings**:

### 3.1 Speech-to-Text (OpenAI, OpenAI-Compatible, or Deepgram)

- **OpenAI Speech-to-Text (`api.openai.com`):** Uses OpenAI's Realtime
  WebSocket transcription API (24 kHz PCM16) with your own OpenAI key (or
  reuses your configured LLM key).
- **OpenAI-Compatible STT (custom `baseUrl`):** Uploads audio directly from
  Electron's main process to `/audio/transcriptions` using your configured
  model name.
- **Deepgram (`api.deepgram.com`):** Streams audio directly over WebSocket
  using your own Deepgram API key (`nova-3`, `nova-2`, or custom model).
- **Retention & Policies:** Governed by your chosen provider's terms and
  privacy policy:
  - OpenAI: https://openai.com/policies/privacy-policy and
    https://openai.com/policies/api-data-usage-policies
  - Deepgram: https://deepgram.com/privacy and
    https://deepgram.com/terms-of-service

### 3.2 LLM Completions (OpenAI or OpenAI-Compatible)

- **What:** Your question or transcript snippet, any interview context you
  provide, and any screenshot you explicitly attach.
- **To:** Your configured OpenAI or OpenAI-compatible `baseUrl` (e.g.
  `https://api.openai.com/v1` or any compatible third-party/local endpoint),
  authenticated directly from your device with your own key.
- **Retention & Policies:** Governed by the provider you configure.

---

## 4. What the Platform Collects (`realtime-worker-api` & Admin)

To manage access, licensing, and diagnostics, the hosted backend records:

1. **VedGupta SSO Identity & Access Control:**
   - User ID, email address, display name, IP address, user-agent / device
     metadata, and session tokens.
   - Account approval status, ban/suspension controls, and remote session
     revocation (enforced immediately mid-session when revoked).
2. **Session & Feature Usage Telemetry (`/api/sessions/*`, `/api/events/track`, `/api/usage/report`):**
   - Live session start/stop events (no continuous background heartbeats).
   - Feature event counts (`recording_start`, `recording_stop`,
     `screen_capture`, `question_asked`, `mode_switched`, `completion_saved`,
     `terms_accepted`, etc.).
   - Metadata-only usage records: action (`completion`, `stt_session`,
     `ask_mic`), provider (`openai`, `deepgram`, `openai_compatible`), model
     name, host name, prompt/response character counts, audio duration seconds,
     request duration ms, status (`ok`, `error`, `rate_limited`), and
     sanitized error codes.
   - **Secret Scrubbing:** API keys (`sk-...`, `gsk_...`, `Bearer ...`, etc.)
     are scrubbed client-side and rejected by `/api/usage/report` so keys are
     never logged.
3. **Cloud-Saved Workspace Data:**
   - **Notes** you explicitly save to the Notes tab (`/api/notes`).
   - **Interview Context** (resume text, job description, interview notes)
     synced to your account (`/api/interview-context`).
4. **Application Diagnostics & Analytics (PostHog):**
   - When `NEXT_PUBLIC_POSTHOG_PROJECT_TOKEN` (or `NEXT_PUBLIC_POSTHOG_KEY`)
     is configured in a build, PostHog receives pageviews, product events,
     session recordings, desktop lifecycle logs, AI generation observability
     telemetry, release version tags, and unhandled app errors
     (`eu.i.posthog.com` by default). API keys are never sent to PostHog.

---

## 5. Deleting Local & Platform Data

- **Local keys, turns & prompts:** Click **Clear all local keys** in
  **Settings** or delete the app's `userData` directory (on macOS,
  `brew uninstall --zap --cask realtime-interview-copilot` also removes app
  data).
- **Cloud-saved Notes & Interview Context:** Delete individual notes from the
  **Notes** tab or clear fields in the **Copilot** context panel.
- **Account deletion / inquiries:** Contact the maintainer or instance
  administrator at the address below.

---

## 6. Children

This project is not directed at children under 13 and knowingly collects no
personal information from them.

---

## 7. Security

- Releases are distributed via GitHub Releases, Homebrew (macOS), and the
  [innovatorved/winget](https://github.com/innovatorved/winget) hub for Windows.
- macOS builds are ad-hoc signed; Windows builds are currently unsigned
  (SmartScreen: "More info → Run anyway").
- All network traffic uses HTTPS / WSS (unless you explicitly configure a local
  `localhost` / `127.0.0.1` OpenAI-compatible server).
- Reporting security issues: please email the address below instead of opening
  a public GitHub issue.

---

## 8. Contact

Ved Gupta · contact@vedgupta.in ·
https://github.com/innovatorved/realtime-interview-copilot/issues
