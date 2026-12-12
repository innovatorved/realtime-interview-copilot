"use client";

import { RotateCcw, Save } from "lucide-react";
import { useEffect, useState } from "react";
import { trackAnalyticsEvent } from "@/lib/analytics";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { ASK_SYSTEM_PROMPT_PLACEHOLDER } from "@/lib/openai-stream";
import {
  ASK_SYSTEM_PROMPT_KEY,
  COPILOT_SYSTEM_PROMPT_KEY,
  readPrompt,
  writePrompt,
} from "@/lib/prompt-storage";

interface PromptsSettingsSectionProps {
  onError: (message: string | null) => void;
  onInfo: (message: string | null) => void;
}

export function PromptsSettingsSection({
  onError,
  onInfo,
}: PromptsSettingsSectionProps) {
  const [copilotPrompt, setCopilotPrompt] = useState("");
  const [askPrompt, setAskPrompt] = useState("");

  useEffect(() => {
    setCopilotPrompt(readPrompt(COPILOT_SYSTEM_PROMPT_KEY));
    setAskPrompt(readPrompt(ASK_SYSTEM_PROMPT_KEY));
  }, []);

  const handleSave = () => {
    onError(null);
    onInfo(null);
    try {
      writePrompt(COPILOT_SYSTEM_PROMPT_KEY, copilotPrompt);
      writePrompt(ASK_SYSTEM_PROMPT_KEY, askPrompt);
      trackAnalyticsEvent("system_prompts_saved", {
        has_copilot_prompt: Boolean(copilotPrompt.trim()),
        has_ask_prompt: Boolean(askPrompt.trim()),
      });
      onInfo("System prompts saved locally.");
    } catch (err) {
      onError(err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <section className="w-full">
      <header className="mb-5 border-b border-border-subtle pb-4">
        <h2 className="text-[15px] font-semibold text-text-primary">
          System Prompts
        </h2>
        <p className="mt-0.5 text-xs text-text-secondary">
          Custom instructions stored locally on your device. Leave blank to use
          built-in defaults.
        </p>
      </header>

      <div className="space-y-5">
        <div className="space-y-1.5">
          <div className="flex items-center justify-between gap-2">
            <Label htmlFor="copilot-prompt">Copilot System Prompt</Label>
            <button
              type="button"
              onClick={() => setCopilotPrompt("")}
              className="inline-flex items-center gap-1 text-[11px] text-text-tertiary transition-colors hover:text-text-primary cursor-pointer"
            >
              <RotateCcw className="h-3 w-3" />
              Reset to Default
            </button>
          </div>
          <Textarea
            id="copilot-prompt"
            name="copilotPrompt"
            value={copilotPrompt}
            onChange={(e) => setCopilotPrompt(e.target.value)}
            placeholder="Leave empty to use the built-in first-person interview copilot prompt."
            className="min-h-[130px] font-mono text-xs"
          />
        </div>

        <div className="space-y-1.5">
          <div className="flex items-center justify-between gap-2">
            <Label htmlFor="ask-prompt">Ask AI System Prompt (optional)</Label>
            <button
              type="button"
              onClick={() => setAskPrompt("")}
              className="inline-flex items-center gap-1 text-[11px] text-text-tertiary transition-colors hover:text-text-primary cursor-pointer"
            >
              <RotateCcw className="h-3 w-3" />
              Reset to Default
            </button>
          </div>
          <Textarea
            id="ask-prompt"
            name="askPrompt"
            value={askPrompt}
            onChange={(e) => setAskPrompt(e.target.value)}
            placeholder={ASK_SYSTEM_PROMPT_PLACEHOLDER}
            className="min-h-[110px] font-mono text-xs"
          />
        </div>

        <div className="border-t border-border-subtle pt-4">
          <Button type="button" size="sm" onClick={handleSave}>
            <Save className="mr-1.5 h-3.5 w-3.5" />
            Save Prompts
          </Button>
        </div>
      </div>
    </section>
  );
}
