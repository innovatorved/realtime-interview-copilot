# Realtime Interview Copilot

Desktop app for live interview assistance. Captures system audio, transcribes speech in real time, and answers questions from live transcripts or screenshots using your own local API keys.

## Privacy & Local Keys

All AI and speech-to-text requests run directly from your computer to your chosen provider. Your API keys are encrypted locally on disk and never leave your machine to our servers.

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

## Quick Setup

Open Settings (⌥S on macOS or Alt+S on Windows) and configure:

- **LLM** — Choose OpenAI or OpenAI-Compatible (works with any OpenAI-format API or local runtime like Ollama or LM Studio), enter your key and model, then click Save and Test.
- **Speech-to-Text** — Choose OpenAI / Compatible (reuses your LLM key if you want) or Deepgram (Nova-3 / Nova-2) for live streaming transcription.

### Trying for Free (Groq + Deepgram)

Because OpenAI-Compatible mode supports any standard endpoint, you can try the app for free:

1. Create a free API key at [console.groq.com/keys](https://console.groq.com/keys).
2. In Settings under LLM → OpenAI-Compatible, set Base URL to https://api.groq.com/openai/v1 and Model to llama-3.3-70b-versatile (or meta-llama/llama-4-scout-17b-16e-instruct if you use screenshots).
3. For speech-to-text, claim Deepgram's free credit at [console.deepgram.com](https://console.deepgram.com) and select Deepgram (Nova-3) — or reuse your Groq key under OpenAI / Compatible with custom model whisper-large-v3-turbo.

## Key Features

- **Hands-Free Auto-Answer** — Toggle Auto in Copilot or Compact mode to detect when the interviewer finishes speaking and answer the latest question automatically, or click Answer this on any transcript line.
- **Smart Conversation Memory** — Keeps your resume/notes pinned, summarizes older history automatically, lets you browse past answers with Prev / Next, and focuses on the latest unanswered question.
- **System Audio & Push-to-Talk** — Captures system audio directly (no virtual audio driver needed on macOS) plus Spacebar dictation in Ask AI.
- **Compact Overlay** — Picture-in-picture floating bar with click-through empty space, transparency controls, and screen-share hiding.

## Shortcuts

| Action | macOS | Windows |
| --- | --- | --- |
| Switch tabs | ⌥C · ⌥A · ⌥N · ⌥S | Alt+C · A · N · S |
| Generate answer | ⌘Enter | Ctrl+Enter |
| Summarize | ⌘⇧Enter | Ctrl+Shift+Enter |
| Attach screenshot | ⌘⇧1 (global) | Ctrl+Shift+1 (global) |
| Push-to-talk mic | Space (hold) | Space (hold) |
| Toggle Ask drawer (compact) | ⌥A | Alt+A |
| Cancel / close | Esc | Esc |

## Development

Requires Node 22+ and Bun 1.3+.

```bash
git clone https://github.com/innovatorved/realtime-interview-copilot.git
cd realtime-interview-copilot
bun install
bun run electron:dev
```

Build installers:

```bash
bun run electron:build
```

## Links

- [Releases](https://github.com/innovatorved/realtime-interview-copilot/releases/latest)
- [Contributing](./CONTRIBUTING.md)
- [Terms of Service](./TERMS.md)
- [Privacy Policy](./PRIVACY.md)
- [License](./LICENSE)
- [Issues](https://github.com/innovatorved/realtime-interview-copilot/issues)
