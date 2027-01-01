import { FLAGS } from "./types";

export type OutputCardViewState =
  | { kind: "content" }
  | { kind: "loading"; label: "Generating summary…" | "Generating answer…" }
  | { kind: "empty" };

export interface OutputCardViewStateInput {
  completion: string;
  isLoading?: boolean;
  isSummary?: boolean;
}

export function resolveOutputCardViewState({
  completion,
  isLoading = false,
  isSummary = false,
}: OutputCardViewStateInput): OutputCardViewState {
  if (completion) {
    return { kind: "content" };
  }
  if (isLoading) {
    return {
      kind: "loading",
      label: isSummary ? "Generating summary…" : "Generating answer…",
    };
  }
  return { kind: "empty" };
}

export type OutputPanelChatBodyState = "chat-thread" | "loading" | "empty";

export type OutputPanelViewState =
  | {
      kind: "chat";
      inlineError: string | null;
      body: OutputPanelChatBodyState;
    }
  | { kind: "error"; message: string }
  | { kind: "completion"; inlineError: string | null }
  | { kind: "loading"; label: "Generating summary…" | "Generating answer…" }
  | { kind: "chat-thread" }
  | { kind: "empty" };

export interface OutputPanelViewStateInput {
  outputMode: "transcript" | "chat";
  completion: string;
  error: string | null;
  chatError: string | null;
  isLoading?: boolean;
  chatIsStreaming: boolean;
  activeFlag: FLAGS | null;
  hasChatMessages: boolean;
}

export function resolveOutputPanelViewState({
  outputMode,
  completion,
  error,
  chatError,
  isLoading = false,
  chatIsStreaming,
  activeFlag,
  hasChatMessages,
}: OutputPanelViewStateInput): OutputPanelViewState {
  if (outputMode === "chat") {
    const body: OutputPanelChatBodyState = hasChatMessages
      ? "chat-thread"
      : chatIsStreaming
        ? "loading"
        : "empty";
    return {
      kind: "chat",
      inlineError: chatError ?? error,
      body,
    };
  }

  if (completion.trim()) {
    return { kind: "completion", inlineError: error };
  }

  if (error) {
    return { kind: "error", message: error };
  }

  if (isLoading) {
    return {
      kind: "loading",
      label:
        activeFlag === FLAGS.SUMMARIZER
          ? "Generating summary…"
          : "Generating answer…",
    };
  }

  if (hasChatMessages) {
    return { kind: "chat-thread" };
  }

  return { kind: "empty" };
}
