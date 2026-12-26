# Terms of Service

**Effective / Terms Version:** `2026-11`

By signing in to or using **Meeting Copilot** (Realtime Interview Copilot), you
agree to these Terms of Service and our [Privacy Policy](./PRIVACY.md).

---

## 1. Bring Your Own Keys (BYOK) & Third-Party Billing

- Meeting Copilot operates in **Direct Local BYOK mode**. Server-managed AI and
  transcription keys are not provided.
- You are responsible for supplying your own valid API keys (**OpenAI**,
  **OpenAI-compatible providers**, or **Deepgram**), keeping them secure on
  your device, and paying any usage fees, taxes, and overage charges billed by
  your chosen providers.
- All AI completion and speech-to-text calls connect directly from your device
  to your chosen providers. You must comply with the terms of service,
  acceptable use policies, and rate limits of every provider you connect.

---

## 2. Lawful Recording & Consent

- Meeting Copilot captures system audio and microphone input on your device to
  transcribe speech in real time.
- **You are solely responsible** for complying with all applicable local,
  state, national, and international laws regarding audio recording,
  transcription, wiretapping, privacy, and workplace or interview policies.
- Where required by law or participant policy, you must obtain clear consent
  from all participants before capturing or transcribing audio.

---

## 3. Platform Access, Accounts & Acceptable Use

- Access to the hosted platform backend requires an authorized **VedGupta SSO**
  account (`sso.vedgupta.in`).
- Administrators may approve, suspend, or revoke accounts and active sessions
  at any time to protect platform integrity or enforce usage policies.
- You agree not to:
  - Bypass or attempt to bypass authentication, approval gates, or rate
    limits.
  - Reverse-engineer or abuse backend APIs (`realtime-worker-api`) or send
    automated traffic designed to disrupt service.
  - Share, resell, or transfer your SSO access to unauthorized third parties.

---

## 4. Data & Privacy

- As detailed in [PRIVACY.md](./PRIVACY.md):
  - **Local Only:** Your API keys (AES-256-GCM encrypted in `byok.enc` /
    `byok.key`), live audio streams, live transcripts, screenshots, Q&A turn
    history, prompts, and generated AI answers stay on your device or go
    directly from your device to the OpenAI, OpenAI-compatible, or Deepgram
    providers you configure (and are not sent to Worker, Admin, or PostHog
    servers in default builds).
  - **Platform Visibility:** The platform collects VedGupta SSO
    identity/IP/device metadata, terms acceptance records (`/api/events/track`;
    legacy `/api/sessions/*` routes are retired no-ops), account-linked
    metadata-only usage telemetry (`/api/usage/report`: user ID/email, IP,
    user-agent, provider/model/host names, character/duration counts, latency,
    sanitized error codes), PostHog analytics and diagnostics (identified by
    user ID, email, and name when signed in; metadata-only AI observability
    without prompt or answer content; session recordings disabled by default),
    and cloud-saved Notes & Interview Context.

---

## 5. Open-Source License & Disclaimers

- The application source code is licensed under the repository [LICENSE](./LICENSE).
- Meeting Copilot is provided **"AS IS"**, without warranty of any kind,
  express or implied, including warranties of accuracy, availability, fitness
  for a particular purpose, or non-infringement. AI outputs and transcripts may
  contain errors or omissions and should always be reviewed by you.
- To the maximum extent permitted by law, the maintainer and contributors shall
  not be liable for any indirect, incidental, special, consequential, or
  data-loss damages arising from your use of the application or third-party AI
  providers.

---

## 6. Changes & Contact

- Material updates to these Terms will increment the version identifier
  (`CURRENT_TERMS_VERSION`) and require renewed acceptance on sign-in.
- Questions: Ved Gupta · `contact@vedgupta.in` ·
  https://github.com/innovatorved/realtime-interview-copilot/issues
