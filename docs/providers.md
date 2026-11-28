# Provider Setup Guide

Meeting Copilot connects directly from your computer to OpenAI, any OpenAI-compatible API, or Deepgram using keys stored locally in Settings (⌥S on macOS or Alt+S on Windows).

## OpenAI (Default)

- **LLM:** Select OpenAI (Base URL https://api.openai.com/v1) and pick a model such as gpt-4o-mini or gpt-4o.
- **Speech-to-Text:** Select OpenAI / Compatible and keep "Use same OpenAI API key & Base URL as LLM" enabled to use OpenAI Realtime transcription (gpt-4o-mini-transcribe).

## Trying for Free (Groq + Deepgram)

Because OpenAI-Compatible mode works with any standard endpoint, you can try the app for free:

1. Create a free API key at [console.groq.com/keys](https://console.groq.com/keys).
2. Under **LLM → OpenAI-Compatible**, set Base URL to https://api.groq.com/openai/v1 and Model to llama-3.3-70b-versatile (or meta-llama/llama-4-scout-17b-16e-instruct if you use screenshot capture).
3. For **Speech-to-Text**, claim Deepgram's free credit at [console.deepgram.com](https://console.deepgram.com) and choose Deepgram (Nova-3) for instant streaming — or under **OpenAI / Compatible**, reuse your LLM key and pick Custom with model whisper-large-v3-turbo.

## Other OpenAI-Compatible Endpoints

- **OpenRouter:** Base URL https://openrouter.ai/api/v1
- **Together:** Base URL https://api.together.xyz/v1
- **Local Ollama:** Base URL http://localhost:11434/v1
- **LM Studio:** Base URL http://localhost:1234/v1
