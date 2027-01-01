"use client";

import { ChevronDown, Copy, RotateCcw, Save } from "lucide-react";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { trackAnalyticsEvent } from "@/lib/analytics";
import {
  ASK_SYSTEM_PROMPT_PLACEHOLDER,
  DEFAULT_ASK_SYSTEM_PROMPT,
  DEFAULT_COPILOT_PROMPT,
  DEFAULT_SUMMARIZER_PROMPT,
} from "@/lib/openai-stream";
import {
  ANSWER_LANGUAGE_OPTIONS,
  ANSWER_LENGTH_OPTIONS,
  ASK_SYSTEM_PROMPT_KEY,
  CODING_LANGUAGE_OPTIONS,
  COPILOT_SYSTEM_PROMPT_KEY,
  DEFAULT_RESPONSE_PREFERENCES,
  type PromptMode,
  RESPONSE_PREFERENCES_UPDATED_EVENT,
  RESPONSE_TONE_OPTIONS,
  type ResponsePreferences,
  readPrompt,
  readResponsePreferences,
  SUMMARIZER_SYSTEM_PROMPT_KEY,
  writePrompt,
  writeResponsePreferences,
} from "@/lib/prompt-storage";
import { cn } from "@/lib/utils";

interface PromptsSettingsSectionProps {
  onError: (message: string | null) => void;
  onInfo: (message: string | null) => void;
}

const TEMPLATE_TABS: ReadonlyArray<{
  id: PromptMode;
  label: string;
  placeholder: string;
  defaultTemplate: string;
}> = [
  {
    id: "copilot",
    label: "Copilot",
    placeholder:
      "Leave empty to use the built-in first-person interview copilot prompt.",
    defaultTemplate: DEFAULT_COPILOT_PROMPT,
  },
  {
    id: "summarizer",
    label: "Summarizer",
    placeholder:
      "Leave empty to use the built-in structured discussion summary prompt.",
    defaultTemplate: DEFAULT_SUMMARIZER_PROMPT,
  },
  {
    id: "ask",
    label: "Ask AI",
    placeholder: ASK_SYSTEM_PROMPT_PLACEHOLDER,
    defaultTemplate: DEFAULT_ASK_SYSTEM_PROMPT,
  },
];

export function PromptsSettingsSection({
  onError,
  onInfo,
}: PromptsSettingsSectionProps) {
  const [preferences, setPreferences] = useState<ResponsePreferences>(
    DEFAULT_RESPONSE_PREFERENCES,
  );
  const [prompts, setPrompts] = useState<Record<PromptMode, string>>({
    copilot: "",
    summarizer: "",
    ask: "",
  });
  const [activeTab, setActiveTab] = useState<PromptMode>("copilot");
  const [savedNotice, setSavedNotice] = useState(false);

  useEffect(() => {
    setPreferences(readResponsePreferences());
    setPrompts({
      copilot: readPrompt(COPILOT_SYSTEM_PROMPT_KEY),
      summarizer: readPrompt(SUMMARIZER_SYSTEM_PROMPT_KEY),
      ask: readPrompt(ASK_SYSTEM_PROMPT_KEY),
    });

    const syncPreferences = () => {
      setPreferences(readResponsePreferences());
    };
    const onStorage = (event: StorageEvent) => {
      if (event.key === null || event.key === "rcl-response-preferences") {
        syncPreferences();
      }
    };

    window.addEventListener(
      RESPONSE_PREFERENCES_UPDATED_EVENT,
      syncPreferences,
    );
    window.addEventListener("storage", onStorage);
    return () => {
      window.removeEventListener(
        RESPONSE_PREFERENCES_UPDATED_EVENT,
        syncPreferences,
      );
      window.removeEventListener("storage", onStorage);
    };
  }, []);

  const currentTab =
    TEMPLATE_TABS.find((tab) => tab.id === activeTab) ?? TEMPLATE_TABS[0];
  const currentPromptValue = prompts[activeTab];
  const activeLengthOption =
    ANSWER_LENGTH_OPTIONS.find(
      (opt) => opt.value === preferences.answerLength,
    ) ?? ANSWER_LENGTH_OPTIONS[1];

  const handleLoadDefault = () => {
    setPrompts((prev) => ({
      ...prev,
      [activeTab]: currentTab.defaultTemplate,
    }));
  };

  const handleResetDefault = () => {
    setPrompts((prev) => ({
      ...prev,
      [activeTab]: "",
    }));
  };

  const handleSave = () => {
    onError(null);
    onInfo(null);
    try {
      writeResponsePreferences(preferences);
      writePrompt(COPILOT_SYSTEM_PROMPT_KEY, prompts.copilot);
      writePrompt(SUMMARIZER_SYSTEM_PROMPT_KEY, prompts.summarizer);
      writePrompt(ASK_SYSTEM_PROMPT_KEY, prompts.ask);
      trackAnalyticsEvent("system_prompts_saved", {
        has_copilot_prompt: Boolean(prompts.copilot.trim()),
        has_summarizer_prompt: Boolean(prompts.summarizer.trim()),
        has_ask_prompt: Boolean(prompts.ask.trim()),
        answer_length: preferences.answerLength,
        response_tone: preferences.tone,
        answer_language: preferences.answerLanguage,
        coding_language: preferences.codingLanguage,
      });
      setSavedNotice(true);
      onInfo("System prompts and response preferences saved locally.");
    } catch (err) {
      onError(err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <section className="w-full space-y-5">
      <header className="border-b border-border-subtle pb-4">
        <h2 className="text-[15px] font-semibold text-text-primary">
          System Prompts
        </h2>
        <p className="mt-0.5 text-xs text-text-secondary">
          Configure answer style, languages, and local prompt templates.
        </p>
      </header>

      {/* Response Style & Languages Card */}
      <div className="space-y-4 rounded-xl border border-border-default bg-surface-raised p-5">
        <div className="border-b border-border-subtle pb-3">
          <h3 className="text-[13px] font-semibold text-text-primary">
            Response Style &amp; Languages
          </h3>
        </div>

        <div className="grid grid-cols-1 gap-5 md:grid-cols-2">
          <div className="space-y-2">
            <Label>Answer Length</Label>
            <div
              role="group"
              aria-label="Answer Length"
              className="grid grid-cols-3 gap-1 rounded-lg border border-border-default bg-surface-inset p-1"
            >
              {ANSWER_LENGTH_OPTIONS.map((option) => {
                const selected = preferences.answerLength === option.value;
                return (
                  <button
                    key={option.value}
                    type="button"
                    aria-pressed={selected}
                    onClick={() =>
                      setPreferences((prev) => ({
                        ...prev,
                        answerLength: option.value,
                      }))
                    }
                    className={cn(
                      "rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors cursor-pointer",
                      selected
                        ? "bg-accent text-accent-foreground"
                        : "text-text-secondary hover:text-text-primary",
                    )}
                  >
                    {option.label}
                  </button>
                );
              })}
            </div>
            <p className="text-[11px] text-text-tertiary">
              {activeLengthOption.hint}
            </p>
          </div>

          <div className="space-y-2">
            <Label>Tone</Label>
            <div
              role="group"
              aria-label="Tone"
              className="grid grid-cols-3 gap-1 rounded-lg border border-border-default bg-surface-inset p-1"
            >
              {RESPONSE_TONE_OPTIONS.map((option) => {
                const selected = preferences.tone === option.value;
                return (
                  <button
                    key={option.value}
                    type="button"
                    aria-pressed={selected}
                    onClick={() =>
                      setPreferences((prev) => ({
                        ...prev,
                        tone: option.value,
                      }))
                    }
                    className={cn(
                      "rounded-md px-2 py-1.5 text-xs font-medium transition-colors cursor-pointer",
                      selected
                        ? "bg-accent text-accent-foreground"
                        : "text-text-secondary hover:text-text-primary",
                    )}
                  >
                    {option.label}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="space-y-2">
            <Label htmlFor="answer-language">Answer Language</Label>
            <select
              id="answer-language"
              name="answerLanguage"
              value={preferences.answerLanguage}
              onChange={(e) =>
                setPreferences((prev) => ({
                  ...prev,
                  answerLanguage: e.target.value,
                }))
              }
              className="flex h-9 w-full rounded-md border border-border-default bg-surface-inset px-3 text-[13px] text-text-primary focus-visible:border-border-strong focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              {ANSWER_LANGUAGE_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
            <p className="text-[11px] text-text-tertiary">
              Auto matches interview transcript
            </p>
          </div>

          <div className="space-y-2">
            <Label htmlFor="coding-language">Coding Language</Label>
            <select
              id="coding-language"
              name="codingLanguage"
              value={preferences.codingLanguage}
              onChange={(e) =>
                setPreferences((prev) => ({
                  ...prev,
                  codingLanguage: e.target.value,
                }))
              }
              className="flex h-9 w-full rounded-md border border-border-default bg-surface-inset px-3 text-[13px] text-text-primary focus-visible:border-border-strong focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              {CODING_LANGUAGE_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
            <p className="text-[11px] text-text-tertiary">
              For code solutions and complexity walkthroughs
            </p>
          </div>
        </div>
      </div>

      {/* Advanced Prompt Templates Card */}
      <div className="space-y-4 rounded-xl border border-border-default bg-surface-raised p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-[13px] font-semibold text-text-primary">
            Advanced Prompt Templates
          </h3>
          <span className="eco-pill">
            {currentPromptValue.trim() ? "Custom override" : "Built-in default"}
          </span>
        </div>

        <Tabs
          value={activeTab}
          onValueChange={(next) => setActiveTab(next as PromptMode)}
          idPrefix="prompt-template"
          panelId="prompt-template-panel"
        >
          <div className="flex flex-wrap items-center justify-between gap-2.5">
            <TabsList
              aria-label="Prompt Template Type"
              className="inline-flex gap-1 rounded-lg border border-border-default bg-surface-inset p-1"
            >
              {TEMPLATE_TABS.map((tab) => {
                const selected = activeTab === tab.id;
                return (
                  <TabsTrigger
                    key={tab.id}
                    value={tab.id}
                    className={cn(
                      "rounded-md px-3 py-1.5 text-xs font-medium transition-colors cursor-pointer",
                      selected
                        ? "bg-accent text-accent-foreground"
                        : "text-text-secondary hover:text-text-primary",
                    )}
                  >
                    {tab.label}
                  </TabsTrigger>
                );
              })}
            </TabsList>

            <div className="flex items-center gap-2">
              <Button
                type="button"
                size="sm"
                variant="secondary"
                onClick={handleLoadDefault}
              >
                <Copy className="mr-1.5 h-3 w-3" />
                Load Default
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={handleResetDefault}
              >
                <RotateCcw className="mr-1.5 h-3 w-3" />
                Reset to Default
              </Button>
            </div>
          </div>

          <TabsContent value={activeTab} className="space-y-1.5">
            <Label htmlFor="prompt-editor" className="sr-only">
              {currentTab.label} System Prompt
            </Label>
            <Textarea
              id="prompt-editor"
              name={`${activeTab}Prompt`}
              value={currentPromptValue}
              onChange={(e) =>
                setPrompts((prev) => ({
                  ...prev,
                  [activeTab]: e.target.value,
                }))
              }
              placeholder={currentTab.placeholder}
              rows={7}
              spellCheck={false}
              className="min-h-[160px] bg-surface-inset font-mono text-xs leading-relaxed"
            />
          </TabsContent>
        </Tabs>

        <details className="group rounded-lg border border-border-subtle bg-surface-inset/70">
          <summary className="flex cursor-pointer list-none items-center justify-between px-3 py-2 text-xs font-medium text-text-secondary transition-colors hover:text-text-primary">
            <span>Preview built-in {currentTab.label} template</span>
            <ChevronDown className="h-3.5 w-3.5 text-text-tertiary transition-transform group-open:rotate-180" />
          </summary>
          <div className="border-t border-border-subtle px-3 py-2.5">
            <pre className="max-h-56 overflow-y-auto whitespace-pre-wrap font-mono text-[11px] leading-relaxed text-text-secondary custom-scrollbar">
              {currentTab.defaultTemplate}
            </pre>
          </div>
        </details>
      </div>

      <footer className="flex flex-wrap items-center gap-3 pt-1">
        <Button type="button" size="sm" onClick={handleSave}>
          <Save className="mr-1.5 h-3.5 w-3.5" />
          Save Prompts
        </Button>
        <span
          className={cn(
            "text-xs transition-colors",
            savedNotice ? "text-accent-text" : "text-text-tertiary",
          )}
        >
          Saved locally on this device
        </span>
      </footer>
    </section>
  );
}
