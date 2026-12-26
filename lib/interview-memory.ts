/**
 * Barrel re-exporting interview memory modules:
 *  - `lib/memory/turn-store.ts`        (IndexedDB turn persistence)
 *  - `lib/memory/question-detector.ts` (diarization + question heuristics)
 *  - `lib/memory/prompt-builder.ts`    (rolling token-budgeted prompt assembly)
 */

export {
  buildAskLiveContext,
  buildDebriefPromptMessages,
  buildSmartCopilotMessages,
  buildTranscriptContextWindow,
  COMPACT_CONTEXT_TOKENS,
  DEBRIEF_SYSTEM_PROMPT,
  isContextLengthError,
  type BuildDebriefPromptMessagesArgs,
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
  createSessionSnapshot,
  createUndoRollbackManager,
  deleteArchivedSession,
  deserializeSessionSnapshot,
  hasSessionSnapshotData,
  loadArchivedSessions,
  loadPersistedTurns,
  parseDebriefMarkdown,
  persistTurns,
  saveArchivedSession,
  serializeSessionSnapshot,
  SESSION_UNDO_WINDOW_MS,
  updateArchivedSession,
  type ArchivedAskMessage,
  type ArchivedSessionSnapshot,
  type ArchiveReason,
  type ArchiveSaveResult,
  type CopilotTurn,
  type DebriefFollowUpItem,
  type PendingUndoRecord,
  type SessionDebrief,
  type SessionSnapshotInput,
  type SessionStorageAdapter,
  type UndoRollbackManager,
} from "./memory/turn-store";
