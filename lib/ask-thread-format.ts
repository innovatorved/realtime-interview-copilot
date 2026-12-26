/** Maximum note body length accepted by `/api/notes`. */
export const MAX_SAVED_NOTE_CHARS = 50_000;

const TRUNCATION_SUFFIX = "\n\n…\n\n_(Truncated to fit note limit)_";

export interface AskThreadMessage {
  role: "user" | "assistant";
  text: string;
  pending?: boolean;
}

/**
 * Returns true when the thread contains at least one completed, non-empty
 * assistant reply so users do not save empty placeholders or unanswered turns.
 */
export function hasSaveableAskAnswer(
  messages: readonly AskThreadMessage[],
): boolean {
  return messages.some(
    (m) => m.role === "assistant" && !m.pending && m.text.trim().length > 0,
  );
}

/**
 * Formats non-empty Ask AI thread messages into consistent Markdown with
 * `### Question` and `### Answer` sections separated by horizontal rules.
 */
export function formatAskThreadMarkdown(
  messages: readonly AskThreadMessage[],
): string {
  return messages
    .filter((m) => m.text.trim())
    .map(
      (m) =>
        `### ${m.role === "user" ? "Question" : "Answer"}\n\n${m.text.trim()}`,
    )
    .join("\n\n---\n\n");
}

/**
 * Formats an Ask AI thread for saving to `/api/notes`, truncating cleanly if
 * a long multi-turn conversation exceeds the backend's 50,000-character limit.
 */
export function formatAskThreadForNote(
  messages: readonly AskThreadMessage[],
  maxChars: number = MAX_SAVED_NOTE_CHARS,
): string {
  const formatted = formatAskThreadMarkdown(messages);
  if (!formatted || formatted.length <= maxChars) {
    return formatted;
  }
  if (maxChars <= TRUNCATION_SUFFIX.length) {
    return formatted.slice(0, Math.max(0, maxChars));
  }
  const head = formatted
    .slice(0, maxChars - TRUNCATION_SUFFIX.length)
    .trimEnd();
  return `${head}${TRUNCATION_SUFFIX}`;
}
