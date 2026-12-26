/**
 * Barrel re-exporting interview memory modules:
 *  - `lib/memory/turn-store.ts`        (IndexedDB turn persistence)
 *  - `lib/memory/question-detector.ts` (diarization + question heuristics)
 *  - `lib/memory/prompt-builder.ts`    (rolling token-budgeted prompt assembly)
 */

export {
  buildAskLiveContext,
  buildSmartCopilotMessages,
  buildTranscriptContextWindow,
  COMPACT_CONTEXT_TOKENS,
  isContextLengthError,
  type BuildSmartCopilotMessagesArgs,
  type SmartMemoryMessage,
  type TranscriptContextWindow,
} from "./memory/prompt-builder";
export {
  countFinalizedPrefix,
  detectInterviewQuestion,
  extractAutoAnswerQuestion,
  extractFocusQuestion,
  formatDiarizedTranscript,
  isSameInterviewQuestion,
} from "./memory/question-detector";
export {
  clearPersistedTurns,
  loadPersistedTurns,
  persistTurns,
  type CopilotTurn,
} from "./memory/turn-store";
