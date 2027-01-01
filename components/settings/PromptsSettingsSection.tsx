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
    <section className="w-full space-y-6">
      <header className="flex flex-wrap items-start justify-between gap-2 border-b border-border-subtle pb-4">
        <div>
          <h2 className="text-[15px] font-semibold text-text-primary">
            System Prompts
          </h2>
          <p className="mt-0.5 text-xs text-text-secondary">
            Configure answer style, languages, and local prompt templates.
          </p>
        </div>
        <span className="eco-pill">
          <span
            aria-hidden
            className={cn(
              "h-1.5 w-1.5 rounded-full",
              currentPromptValue.trim() ? "bg-accent" : "bg-text-tertiary",
            )}
          />
          {currentPromptValue.trim() ? "Custom override" : "Built-in default"}
        </span>
      </header>

      {/* Response Style & Languages */}
      <div className="space-y-3">
        <div>
          <h3 className="text-xs font-semibold uppercase tracking-[0.06em] text-text-secondary">
            Response Style &amp; Languages
          </h3>
          <p className="mt-0.5 text-[11px] text-text-tertiary">
            Tune answer pacing, tone, and language defaults across live replies.
          </p>
        </div>

        <div className="overflow-hidden rounded-md border border-border-default bg-surface-elevated">
          <div className="divide-y divide-border-subtle">
            <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
              <div className="min-w-0 flex-1">
                <p className="text-xs font-medium text-text-primary">
                  Answer Length
                </p>
                <p className="mt-0.5 text-[11px] text-text-tertiary">
                  {activeLengthOption.hint}
                </p>
              </div>
              <div
                role="group"
                aria-label="Answer Length"
                className="grid shrink-0 grid-cols-3 gap-1 rounded-md border border-border-default bg-surface-inset p-0.5"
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
                        "rounded px-2.5 py-1 text-xs font-medium transition-colors cursor-pointer whitespace-nowrap",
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

            <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
              <div className="min-w-0 flex-1">
                <p className="text-xs font-medium text-text-primary">Tone</p>
                <p className="mt-0.5 text-[11px] text-text-tertiary">
                  Adjust the phrasing and delivery style of generated answers.
                </p>
              </div>
              <div
                role="group"
                aria-label="Tone"
                className="grid shrink-0 grid-cols-3 gap-1 rounded-md border border-border-default bg-surface-inset p-0.5"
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
                        "rounded px-2.5 py-1 text-xs font-medium transition-colors cursor-pointer whitespace-nowrap",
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

            <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
              <div className="min-w-0 flex-1">
                <Label
                  htmlFor="answer-language"
                  className="text-xs font-medium text-text-primary"
                >
                  Answer Language
                </Label>
                <p className="mt-0.5 text-[11px] text-text-tertiary">
                  Auto matches interview transcript
                </p>
              </div>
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
                className="flex h-8 w-full min-w-[180px] shrink-0 rounded-md border border-border-default bg-surface-inset px-2.5 text-xs text-text-primary focus-visible:border-border-strong focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:w-52"
              >
                {ANSWER_LANGUAGE_OPTIONS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
              <div className="min-w-0 flex-1">
                <Label
                  htmlFor="coding-language"
                  className="text-xs font-medium text-text-primary"
                >
                  Coding Language
                </Label>
                <p className="mt-0.5 text-[11px] text-text-tertiary">
                  For code solutions and complexity walkthroughs
                </p>
              </div>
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
                className="flex h-8 w-full min-w-[180px] shrink-0 rounded-md border border-border-default bg-surface-inset px-2.5 text-xs text-text-primary focus-visible:border-border-strong focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:w-52"
              >
                {CODING_LANGUAGE_OPTIONS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
            </div>
          </div>
        </div>
      </div>

      {/* Advanced Prompt Templates */}
      <div className="space-y-3">
        <div>
          <h3 className="text-xs font-semibold uppercase tracking-[0.06em] text-text-secondary">
            Advanced Prompt Templates
          </h3>
          <p className="mt-0.5 text-[11px] text-text-tertiary">
            Leave empty to use the built-in prompt for each mode.
          </p>
        </div>

        <div className="overflow-hidden rounded-md border border-border-default bg-surface-elevated">
          <Tabs
            value={activeTab}
            onValueChange={(next) => setActiveTab(next as PromptMode)}
            idPrefix="prompt-template"
            panelId="prompt-template-panel"
            className="divide-y divide-border-subtle"
          >
            <div className="flex flex-wrap items-center justify-between gap-2.5 px-4 py-3">
              <TabsList
                aria-label="Prompt Template Type"
                className="inline-flex gap-1 rounded-md border border-border-default bg-surface-inset p-0.5"
              >
                {TEMPLATE_TABS.map((tab) => {
                  const selected = activeTab === tab.id;
                  return (
                    <TabsTrigger
                      key={tab.id}
                      value={tab.id}
                      className={cn(
                        "rounded px-2.5 py-1 text-xs font-medium transition-colors cursor-pointer",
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

              <div className="flex shrink-0 items-center gap-2">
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

            <TabsContent value={activeTab} className="px-4 py-3">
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

          <details className="group border-t border-border-subtle bg-surface-inset/40">
            <summary className="flex cursor-pointer list-none items-center justify-between px-4 py-2.5 text-xs font-medium text-text-secondary transition-colors hover:text-text-primary">
              <span>Preview built-in {currentTab.label} template</span>
              <ChevronDown className="h-3.5 w-3.5 text-text-tertiary transition-transform group-open:rotate-180" />
            </summary>
            <div className="border-t border-border-subtle px-4 py-3">
              <pre className="max-h-56 overflow-y-auto whitespace-pre-wrap font-mono text-[11px] leading-relaxed text-text-secondary custom-scrollbar">
                {currentTab.defaultTemplate}
              </pre>
            </div>
          </details>
        </div>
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
