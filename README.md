# Realtime Interview Copilot

Desktop app for live interview assistance. It captures system audio, transcribes speech in real time, and answers questions using text or screenshots — powered by your own local API keys (BYOK).

## Direct Local Architecture

Every LLM and Speech-to-Text API call runs **directly from your machine** (executed in Electron's Node main process on desktop, with zero CORS issues) using your own locally stored keys encrypted with **AES-256-GCM** (`byok.enc`).

Your API keys, audio streams, live transcripts, screenshots, and prompts **never pass through the backend Worker or Admin servers**. The hosted Worker handles only VedGupta SSO sign-in, account license/approval verification, optional cloud-saved Notes & Interview Context, and metadata-only usage counts.

## Try for Free ($0 Setup — Groq + Deepgram)

Open **Settings** (`⌥S` / `Alt+S`) after signing in:

1. **Free LLM via Groq:**
   - Create a free API key at [console.groq.com/keys](https://console.groq.com/keys).
   - Select the **Groq · Free Tier** preset (`https://api.groq.com/openai/v1`).
   - Pick **`llama-3.3-70b-versatile`** for fast text answers, or **`meta-llama/llama-4-scout-17b-16e-instruct`** if you use screenshot capture (`⌘⇧1` / `Ctrl+Shift+1`), paste your key, and click **Save LLM** → **Test LLM**.
2. **Free Speech-to-Text (pick either option):**
   - **Option A — Deepgram ($200 free credit, fastest streaming):** Create a free key at [console.deepgram.com](https://console.deepgram.com), switch Speech-to-Text to **Deepgram**, keep **`nova-3`**, paste your key, and save.
   - **Option B — 1-Key Setup (Groq Whisper):** Switch Speech-to-Text to **OpenAI Speech-to-Text**, keep **Use same OpenAI API key & Base URL as LLM** checked, and save — it automatically uses **`whisper-large-v3-turbo`** on Groq.

Prefer **OpenAI** or a local model? Choose the **OpenAI** preset (`gpt-4o-mini`, `gpt-4o`, `gpt-4.1-mini`, `o4-mini` + `gpt-4o-mini-transcribe` Realtime WebSocket) or **Custom / Local** (OpenRouter, Together, Ollama `http://localhost:11434/v1`, LM Studio).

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
