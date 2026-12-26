import type { NotesResponse, SavedNote } from "@/lib/types";

export const LOCAL_NOTES_STORAGE_KEY = "ric.localNotes.v1";

function readAllLocalNotes(): SavedNote[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = window.localStorage.getItem(LOCAL_NOTES_STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is SavedNote =>
        Boolean(item) &&
        typeof item === "object" &&
        typeof (item as SavedNote).id === "string" &&
        typeof (item as SavedNote).content === "string" &&
        typeof (item as SavedNote).tag === "string" &&
        typeof (item as SavedNote).createdAt === "string",
    );
  } catch {
    return [];
  }
}

function writeAllLocalNotes(notes: SavedNote[]): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(LOCAL_NOTES_STORAGE_KEY, JSON.stringify(notes));
  } catch {
    /* ignore quota/storage errors */
  }
}

function generateLocalNoteId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return `local_${crypto.randomUUID()}`;
  }
  return `local_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

export function listLocalNotes(
  page = 1,
  limit = 10,
  search = "",
  tag = "",
): NotesResponse {
  const safeLimit = Math.max(1, Math.floor(limit));
  const query = search.trim().toLowerCase();
  const tagFilter = tag.trim();

  const filtered = readAllLocalNotes().filter((note) => {
    if (tagFilter && note.tag !== tagFilter) return false;
    if (query && !note.content.toLowerCase().includes(query)) return false;
    return true;
  });

  const total = filtered.length;
  const totalPages = total === 0 ? 0 : Math.ceil(total / safeLimit);
  const safePage =
    totalPages === 0 ? 1 : Math.min(Math.max(1, Math.floor(page)), totalPages);
  const start = (safePage - 1) * safeLimit;
  const notes = filtered.slice(start, start + safeLimit);

  return {
    notes,
    pagination: {
      page: safePage,
      limit: safeLimit,
      total,
      totalPages,
    },
  };
}

export function createLocalNote(content: string, tag: string): SavedNote {
  const note: SavedNote = {
    id: generateLocalNoteId(),
    userId: "local",
    content,
    tag,
    createdAt: new Date().toISOString(),
  };
  const existing = readAllLocalNotes();
  writeAllLocalNotes([note, ...existing]);
  return note;
}

export function deleteLocalNote(noteId: string): boolean {
  const existing = readAllLocalNotes();
  const next = existing.filter((note) => note.id !== noteId);
  if (next.length === existing.length) return false;
  writeAllLocalNotes(next);
  return true;
}

export function getLocalNotesByIds(noteIds?: string[]): SavedNote[] {
  const all = readAllLocalNotes();
  if (!noteIds || noteIds.length === 0) return all;
  const idSet = new Set(noteIds);
  return all.filter((note) => idSet.has(note.id));
}

function escapeHtml(input: string): string {
  return input
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function formatNotesAsMarkdown(notes: SavedNote[]): string {
  const header = `# Interview Notes\n\nExported ${new Date().toISOString()}\n`;
  if (notes.length === 0) {
    return `${header}\n_No saved notes._\n`;
  }
  const sections = notes.map((note) => {
    const date = new Date(note.createdAt);
    const stamp = Number.isNaN(date.getTime())
      ? note.createdAt
      : date.toLocaleString("en-US");
    return `## [${note.tag}] ${stamp}\n\n${note.content.trim()}`;
  });
  return `${header}\n---\n\n${sections.join("\n\n---\n\n")}\n`;
}

export function formatNotesAsPrintableHtml(notes: SavedNote[]): string {
  const items = notes
    .map((note) => {
      const date = new Date(note.createdAt);
      const stamp = Number.isNaN(date.getTime())
        ? note.createdAt
        : date.toLocaleString("en-US");
      const body = escapeHtml(note.content).replace(/\n/g, "<br/>");
      return `<article class="note"><header><span class="tag">${escapeHtml(note.tag)}</span><time>${escapeHtml(stamp)}</time></header><div class="content">${body}</div></article>`;
    })
    .join("\n");

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>Interview Notes</title>
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; color: #18181b; max-width: 780px; margin: 32px auto; padding: 0 20px; line-height: 1.55; }
    h1 { font-size: 20px; margin: 0 0 20px; border-bottom: 1px solid #e4e4e7; padding-bottom: 10px; }
    .note { margin-bottom: 20px; padding-bottom: 16px; border-bottom: 1px solid #e4e4e7; page-break-inside: avoid; }
    .note header { display: flex; gap: 10px; align-items: center; margin-bottom: 8px; font-size: 12px; color: #52525b; }
    .tag { font-weight: 600; color: #065f46; background: #d1fae5; padding: 2px 8px; border-radius: 4px; }
    .content { font-size: 13.5px; white-space: pre-wrap; word-break: break-word; }
  </style>
</head>
<body>
  <h1>Interview Notes</h1>
  ${items || "<p>No saved notes.</p>"}
</body>
</html>`;
}
