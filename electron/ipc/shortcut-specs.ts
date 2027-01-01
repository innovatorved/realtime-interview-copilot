import type { GlobalShortcutAction } from "../types";

export interface DefaultShortcutSpec {
  action: GlobalShortcutAction;
  accelerator: string;
  label: string;
  description: string;
}

/** Canonical OS-level global shortcut definitions shared by Electron registration and tests. */
export const DEFAULT_SHORTCUT_SPECS: readonly DefaultShortcutSpec[] = [
  {
    action: "generate-answer",
    accelerator: "CommandOrControl+Shift+G",
    label: "Generate / Stop Answer",
    description:
      "Answer the latest transcript question (or stop streaming) without focusing the copilot.",
  },
  {
    action: "generate-summary",
    accelerator: "CommandOrControl+Shift+S",
    label: "Summarize / Stop",
    description:
      "Summarize the live transcript into notes (or stop) without focusing the copilot.",
  },
  {
    action: "capture-and-ask",
    accelerator: "CommandOrControl+Shift+1",
    label: "Screenshot & Ask AI",
    description:
      "Capture the selected display and attach it to Ask AI (keeps browser focus in no-focus mode).",
  },
  {
    action: "solve-ask",
    accelerator: "CommandOrControl+Shift+Enter",
    label: "Solve Screenshots",
    description:
      "Submit queued screenshots to Ask AI (or stop streaming) without unlocking Stealth Lock.",
  },
  {
    action: "clear-ask-screenshots",
    accelerator: "CommandOrControl+Shift+Backspace",
    label: "Clear Screenshots",
    description:
      "Clear queued screenshots, or reset the Ask AI thread when no screenshots are queued.",
  },
  {
    action: "toggle-ask-mic",
    accelerator: "CommandOrControl+Shift+M",
    label: "Voice Ask (Start / Send)",
    description:
      "Press once to dictate a question to Ask AI; press again to stop and auto-submit.",
  },
  {
    action: "toggle-transcription",
    accelerator: "CommandOrControl+Shift+L",
    label: "Live Listen (Start / Stop)",
    description:
      "Start or stop live interview audio transcription from anywhere.",
  },
  {
    action: "toggle-system-audio",
    accelerator: "Alt+Shift+S",
    label: "System Audio (Mute / Unmute)",
    description:
      "Pause or resume interviewer system audio capture without focusing the copilot.",
  },
  {
    action: "toggle-mic-audio",
    accelerator: "Alt+Shift+M",
    label: "Microphone (Mute / Unmute)",
    description:
      "Mute or unmute your microphone channel without focusing the copilot.",
  },
  {
    action: "toggle-visibility",
    accelerator: "CommandOrControl+Shift+H",
    label: "Show / Hide Overlay",
    description:
      "Hide or reveal the copilot window without stealing focus from your browser.",
  },
  {
    action: "toggle-stealth",
    accelerator: "CommandOrControl+Shift+E",
    label: "Stealth Lock (Click-Through & No Focus)",
    description:
      "Pass all mouse hovers and clicks straight through to your browser so webpages never detect focus loss. Press again to unlock.",
  },
  {
    action: "scroll-up",
    accelerator: "CommandOrControl+Shift+U",
    label: "Scroll Answer Up",
    description:
      "Scroll the current answer or Ask AI thread up without clicking the overlay.",
  },
  {
    action: "scroll-down",
    accelerator: "CommandOrControl+Shift+D",
    label: "Scroll Answer Down",
    description:
      "Scroll the current answer or Ask AI thread down without clicking the overlay.",
  },
];
