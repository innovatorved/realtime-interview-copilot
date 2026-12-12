/** IndexedDB persistence for completed Copilot Q&A and Summarizer turns. */

import { del, get, set } from "idb-keyval";

export interface CopilotTurn {
  id: string;
  question: string;
  answer: string;
  createdAt: number;
  sessionId?: string;
  kind?: "copilot" | "summarizer";
}

const TURN_STORE_PREFIX = "ric.turns.v1.";
const MAX_PERSISTED_TURNS = 200;

function turnStorageKey(sessionId: string): string {
  return `${TURN_STORE_PREFIX}${sessionId || "default"}`;
}

export async function loadPersistedTurns(
  sessionId: string,
): Promise<CopilotTurn[]> {
  if (typeof window === "undefined") return [];
  try {
    const raw = await get<unknown>(turnStorageKey(sessionId));
    if (!Array.isArray(raw)) return [];
    return raw
      .filter(
        (t): t is CopilotTurn =>
          !!t &&
          typeof t === "object" &&
          typeof (t as CopilotTurn).id === "string" &&
          typeof (t as CopilotTurn).question === "string" &&
          typeof (t as CopilotTurn).answer === "string" &&
          typeof (t as CopilotTurn).createdAt === "number",
      )
      .slice(-MAX_PERSISTED_TURNS);
  } catch {
    return [];
  }
}

export async function persistTurns(
  sessionId: string,
  turns: CopilotTurn[],
): Promise<void> {
  if (typeof window === "undefined") return;
  try {
    await set(turnStorageKey(sessionId), turns.slice(-MAX_PERSISTED_TURNS));
  } catch {
    /* non-fatal IDB failure */
  }
}

export async function clearPersistedTurns(sessionId: string): Promise<void> {
  if (typeof window === "undefined") return;
  try {
    await del(turnStorageKey(sessionId));
  } catch {
    /* non-fatal IDB failure */
  }
}
