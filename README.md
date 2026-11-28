# Realtime Interview Copilot

Desktop app for live interview assistance. It captures system audio, transcribes speech in real time, and answers questions using text or screenshots — powered by your own local API keys (BYOK).

## Direct Local Architecture

Every LLM and Speech-to-Text API call runs **directly from your machine** (executed in Electron's Node main process on desktop, with zero CORS issues) using your own locally stored keys encrypted with **AES-256-GCM** (`byok.enc`, protected via OS keychain `safeStorage` where supported).

Your API keys, audio streams, live transcripts, screenshots, and prompts **never pass through the backend Worker or Admin servers**. The hosted Worker handles only VedGupta SSO sign-in, account license/approval verification, optional cloud-saved Notes & Interview Context, and metadata-only usage telemetry.

## Configuration (Settings · `⌥S` / `Alt+S`)

1. **LLM (OpenAI or OpenAI-Compatible):**
   - **OpenAI:** Base URL `https://api.openai.com/v1` with presets for `gpt-4o-mini`, `gpt-4o`, `gpt-4.1-mini`, and `o4-mini`.
   - **OpenAI-Compatible:** Any OpenAI-format Base URL and model name (remote APIs or local runtimes such as Ollama `http://localhost:11434/v1` and LM Studio).
   - Click **Save LLM** → **Test LLM** to verify direct connectivity from your machine.
2. **Speech-to-Text (STT):**
   - **OpenAI / Compatible:** Uses OpenAI's Realtime WebSocket transcription API (`gpt-4o-mini-transcribe`, `gpt-4o-transcribe`, `whisper-1`) or `/audio/transcriptions` on custom hosts (with optional **Use same OpenAI API key & Base URL as LLM**).
   - **Deepgram:** Real-time WebSocket streaming (`nova-3`, `nova-2`, or custom model).

## Features

- **Hands-Free VAD Auto-Answer** — Toggle **Auto** in Copilot or Compact HUD to detect when an interviewer finishes speaking (STT utterance boundaries + WebAudio speech level detection) and automatically answer the latest unanswered question, or click **Answer this** on any transcript line.
- **3-Tier Rolling Conversation Memory** — Token-budgeted prompt assembly pins your context, compresses older history, retains recent Q&A turns (browseable with the `‹ Prev / Next ›` turn stepper and persisted locally in IndexedDB), and focuses on the latest unanswered question.
- **Live System Audio & Mic Dictation** — Captures system output (no virtual audio driver required on macOS) and Ask AI push-to-talk dictation.
- **Compact Mode** — Picture-in-picture overlay with click-through; toolbar stays interactive while empty space passes clicks to apps behind.
- **Backdrop Slider & Stealth** — Title bar **− / +** controls window transparency; hidden from normal screen sharing (`contentProtection` + macOS sharing settings).
- **In-App Updater** — Title bar download icon checks for releases (Homebrew and WinGet installs should use their package manager instead).

## Install

macOS:

```bash
brew tap innovatorved/tap
brew install --cask realtime-interview-copilot
```

To update or reinstall an existing Homebrew install:

```bash
brew update && brew upgrade --cask realtime-interview-copilot
# or if an older copy is present:
brew install --cask --force realtime-interview-copilot
```

Windows (WinGet, one command — re-run to update):

```powershell
irm https://raw.githubusercontent.com/innovatorved/winget/main/install-realtime-interview-copilot.ps1 | iex
```

To uninstall on Windows:

```powershell
winget uninstall -e --id Innovatorved.RealtimeInterviewCopilot
```

Windows builds are unsigned; SmartScreen may prompt on first launch (**More info → Run anyway**). Manual downloads are on [GitHub Releases](https://github.com/innovatorved/realtime-interview-copilot/releases/latest).

### Keyboard shortcuts

| Action                         | macOS                                          | Windows               |
| ------------------------------ | ---------------------------------------------- | --------------------- |
| Switch tab (full mode)         | ⌥C Copilot · ⌥A Ask AI · ⌥N Notes · ⌥S Settings | Alt+C / A / N / S     |
| Generate Copilot answer        | ⌘Enter                                         | Ctrl+Enter            |
| Summarize transcript           | ⌘⇧Enter                                        | Ctrl+Shift+Enter      |
| Toggle Ask drawer (compact)    | ⌥A                                             | Alt+A                 |
| New Ask chat                   | ⌘⇧N                                            | Ctrl+Shift+N          |
| Push-to-talk mic (empty input) | Space (hold)                                   | Space (hold)          |
| Attach screenshot              | ⌘⇧1 (global)                                   | Ctrl+Shift+1 (global) |
| Cancel mic / close drawer      | Esc                                            | Esc                   |

On first launch, macOS may prompt for **Screen Recording** (system audio) and **Microphone** (Ask AI dictation). In compact mode, a small **Screen access** chip opens System Settings without blocking the overlay.

## Using Free or Third-Party OpenAI-Compatible APIs (e.g., Groq, OpenRouter, Ollama)

Because the **OpenAI-Compatible** mode works with any standard OpenAI endpoint, you can plug in free-tier or local providers without modifying code:

- **Groq (Free Tier):**
  1. Create a key at [console.groq.com/keys](https://console.groq.com/keys).
  2. Under **LLM → OpenAI-Compatible**, set Base URL to `https://api.groq.com/openai/v1` and Model to `llama-3.3-70b-versatile` (or `meta-llama/llama-4-scout-17b-16e-instruct` if you use screenshot capture `⌘⇧1` / `Ctrl+Shift+1`).
  3. For live Speech-to-Text, pair it with **Deepgram** (`console.deepgram.com` free credit, `nova-3`) for fastest real-time streaming — or under **OpenAI / Compatible**, keep **Use same OpenAI API key & Base URL as LLM** checked and pick **Custom…** → `whisper-large-v3-turbo`.
- **OpenRouter / Together / Local Ollama:** Set Base URL to `https://openrouter.ai/api/v1`, `https://api.together.xyz/v1`, or `http://localhost:11434/v1` with any supported model name.

## Development

```bash
git clone https://github.com/innovatorved/realtime-interview-copilot.git
cd realtime-interview-copilot
bun install
bun run electron:dev
```

Build installers with:

```bash
bun run electron:build
```

## Requirements

Node 22+ and Bun 1.3+

## Links

- [Releases](https://github.com/innovatorved/realtime-interview-copilot/releases/latest)
- [Contributing](./CONTRIBUTING.md)
- [License](./LICENSE)
- [Terms of Service](./TERMS.md)
- [Privacy Policy](./PRIVACY.md)
- [Issues](https://github.com/innovatorved/realtime-interview-copilot/issues)
