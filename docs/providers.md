# Provider Setup Guide

Meeting Copilot connects directly from your computer to OpenAI, any OpenAI-compatible API, or Deepgram using keys stored locally in **Settings** (`⌥S` on macOS or `Alt+S` on Windows).

---

## Option 1: OpenAI (Default)

1. Open [platform.openai.com/api-keys](https://platform.openai.com/api-keys) and create a new **API key** with **All** permissions (or at least **Model capabilities: Write**).
   - Note: OpenAI requires API billing credits at [platform.openai.com/settings/organization/billing](https://platform.openai.com/settings/organization/billing) — a ChatGPT Plus subscription does **not** include API credits.
2. In Meeting Copilot → **Settings → AI Provider**:
   - **Provider Mode:** `OpenAI`
   - **Base URL:** `https://api.openai.com/v1`
   - **Model:** `gpt-6-luna` (or `gpt-6.1-terra`, `gpt-6.2-sol`, `gpt-6.2-astra`)
   - **API Key:** paste your `sk-...` key
3. Click **Test Connection**, then **Save**.
4. For **Speech-to-Text**: select **OpenAI / Compatible** and keep **"Use same OpenAI API key & Base URL as LLM"** enabled (`gpt-live-transcribe`, or `gpt-transcribe` for file-based endpoints).

---

## Option 2: Free Setup (Groq + Deepgram)

You can run Meeting Copilot for free using Groq (LLM) + Deepgram (Speech-to-Text):

1. Create a free API key at [console.groq.com/keys](https://console.groq.com/keys) (starts with `gsk_...`).
2. In **Settings → AI Provider**:
   - Select **OpenAI-Compatible**, then click the **Groq (Free)** quick-fill button — or enter manually:
     - **Base URL:** `https://api.groq.com/openai/v1`
     - **Model:** `openai/gpt-oss-120b` (or `openai/gpt-oss-20b`)
   - Paste your `gsk_...` key, click **Test Connection**, then **Save**.
3. For **Speech-to-Text**:
   - Claim Deepgram's free credit at [console.deepgram.com](https://console.deepgram.com) and choose **Deepgram (Nova-3)** for real-time streaming, **or**
   - Under **OpenAI / Compatible**, reuse your Groq LLM key and choose **Custom…** with model `whisper-large-v3-turbo`.

---

## Other OpenAI-Compatible Endpoints

- **OpenRouter:** Base URL `https://openrouter.ai/api/v1` · Model e.g. `openai/gpt-6-luna`
- **Google Gemini (OpenAI-compatible):** Base URL `https://generativelanguage.googleapis.com/v1beta/openai` · Model `gemini-3.8-flash` (or `gemini-3.5-flash-lite`, `gemini-4-hydrogen`)
- **Together:** Base URL `https://api.together.xyz/v1`
- **Local Ollama:** Base URL `http://localhost:11434/v1` · Model e.g. `qwen2.5-coder`
- **LM Studio:** Base URL `http://localhost:1234/v1`

---

## Troubleshooting

| Error        | Most Common Cause                                                                                                       | Fix                                                                                 |
| ------------ | ----------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| **HTTP 401** | Wrong key, restricted OpenAI project key missing `model.request`, or using a Groq/OpenRouter key with OpenAI's Base URL | Verify the key matches the selected Base URL, or recreate with **All** permissions. |
| **HTTP 404** | Model name doesn't exist on that Base URL (e.g. `gpt-6-luna` sent to Groq), or Base URL typo                            | Use a **Quick fill** preset so Base URL and Model match.                            |
| **HTTP 429** | Rate limit hit or OpenAI account has `$0` API billing balance                                                           | Add API billing credits on OpenAI, or switch to **Groq (Free)**.                    |

---

## Stealth Mode Tips

- Click the **Eye** icon in the titlebar — or press **`Ctrl+Shift+E`** (Windows/Linux) / **`⌘⇧E`** (macOS) — to toggle Stealth Mode on or off at any time.
- While Stealth Mode is ON, the window won't steal focus when clicked, and you can still drag the titlebar to move the window or click **X** to close.
