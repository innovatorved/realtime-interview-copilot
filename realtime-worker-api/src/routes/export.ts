/** /api/export — streaming markdown / printable-HTML export of saved notes. */

import { and, desc, eq, inArray, lt, or } from "drizzle-orm";
import { getDb } from "../db";
import { savedNote } from "../db/schema";
import type { Env } from "../env";
import { chunkArray } from "../lib/collections";
import { escapeHtml } from "../lib/html";
import { jsonResponse } from "../lib/http";
import { SAFE_RESOURCE_ID_RE } from "../lib/ids";
import { renderMarkdownToHtml } from "../lib/markdown-to-html";
import {
  authErrorResponse,
  getAuthenticatedUser,
  isAuthed,
} from "../middleware/auth";

export const MAX_NOTE_IDS_PER_EXPORT = 500;
export const EXPORT_PAGE_SIZE = 50;
export const MAX_EXPORT_BYTES = 16 * 1024 * 1024;

const EXPORT_HEADER_DATE_FORMATTER = new Intl.DateTimeFormat("en-US", {
  dateStyle: "long",
});

const EXPORT_NOTE_DATE_FORMATTER = new Intl.DateTimeFormat("en-US", {
  dateStyle: "medium",
  timeStyle: "short",
});

const TEXT_ENCODER = new TextEncoder();
const EMPTY_BYTES = new Uint8Array(0);

const EXPORT_HTML_SUFFIX = "\n</body>\n</html>";

const EXPORT_TRUNCATION_NOTICE_MARKDOWN =
  "\n> **Export truncated:** This export reached the 16 MB size limit. Some older notes were omitted. Export a smaller selection of notes to include the remaining items.\n";

const EXPORT_TRUNCATION_NOTICE_HTML = `\n${renderMarkdownToHtml(
  EXPORT_TRUNCATION_NOTICE_MARKDOWN,
)}`;

export interface ExportNote {
  id: string;
  content: string;
  tag: string;
  createdAt: Date;
}

export interface ExportCursor {
  createdAt: Date;
  id: string;
}

type ExportDb = ReturnType<typeof getDb>;

interface ExportRequestBody {
  format: "markdown" | "pdf";
  noteIds?: string[];
}

export async function fetchExportNotesPage(
  db: ExportDb,
  userId: string,
  cursor?: ExportCursor,
  pageSize: number = EXPORT_PAGE_SIZE,
): Promise<ExportNote[]> {
  const whereClause = cursor
    ? and(
        eq(savedNote.userId, userId),
        or(
          lt(savedNote.createdAt, cursor.createdAt),
          and(
            eq(savedNote.createdAt, cursor.createdAt),
            lt(savedNote.id, cursor.id),
          ),
        ),
      )
    : eq(savedNote.userId, userId);

  return db
    .select({
      id: savedNote.id,
      content: savedNote.content,
      tag: savedNote.tag,
      createdAt: savedNote.createdAt,
    })
    .from(savedNote)
    .where(whereClause)
    .orderBy(desc(savedNote.createdAt), desc(savedNote.id))
    .limit(pageSize);
}

export async function handleExport(
  request: Request,
  env: Env,
  ctx: ExecutionContext,
): Promise<Response> {
  const auth = await getAuthenticatedUser(request, env, ctx);
  if (!isAuthed(auth)) return authErrorResponse(auth.error);
  const user = auth;

  let body: ExportRequestBody;
  try {
    body = (await request.json()) as ExportRequestBody;
  } catch {
    return jsonResponse({ error: "Invalid JSON" }, 400);
  }
  if (!body || typeof body !== "object") {
    return jsonResponse({ error: "Invalid body" }, 400);
  }

  const format = body.format;
  if (format !== "markdown" && format !== "pdf") {
    return jsonResponse({ error: "format must be 'markdown' or 'pdf'" }, 400);
  }

  if (body.noteIds !== undefined) {
    if (!Array.isArray(body.noteIds)) {
      return jsonResponse({ error: "noteIds must be an array" }, 400);
    }
    if (body.noteIds.length > MAX_NOTE_IDS_PER_EXPORT) {
      return jsonResponse(
        { error: `noteIds must be <= ${MAX_NOTE_IDS_PER_EXPORT}` },
        400,
      );
    }
    for (const id of body.noteIds) {
      if (typeof id !== "string" || !SAFE_RESOURCE_ID_RE.test(id)) {
        return jsonResponse({ error: "noteIds contains an invalid id" }, 400);
      }
    }
  }

  const db = getDb(env);
  let firstPage: ExportNote[];
  let fetchNextPage: () => Promise<ExportNote[]>;

  if (body.noteIds !== undefined) {
    const uniqueIds = Array.from(new Set(body.noteIds));
    if (uniqueIds.length === 0) {
      return jsonResponse({ error: "No notes found to export" }, 404);
    }
    const chunks = chunkArray(uniqueIds);
    const chunkResults = await Promise.all(
      chunks.map((chunk) =>
        db
          .select({
            id: savedNote.id,
            content: savedNote.content,
            tag: savedNote.tag,
            createdAt: savedNote.createdAt,
          })
          .from(savedNote)
          .where(
            and(eq(savedNote.userId, user.id), inArray(savedNote.id, chunk)),
          )
          .limit(chunk.length),
      ),
    );
    const selectedNotes = chunkResults
      .flat()
      .sort(
        (a, b) =>
          b.createdAt.getTime() - a.createdAt.getTime() ||
          (a.id < b.id ? 1 : a.id > b.id ? -1 : 0),
      );
    firstPage = selectedNotes.slice(0, EXPORT_PAGE_SIZE);
    let offset = firstPage.length;
    fetchNextPage = async () => {
      if (offset >= selectedNotes.length) return [];
      const slice = selectedNotes.slice(offset, offset + EXPORT_PAGE_SIZE);
      offset += slice.length;
      return slice;
    };
  } else {
    firstPage = await fetchExportNotesPage(
      db,
      user.id,
      undefined,
      EXPORT_PAGE_SIZE,
    );
    let hasMore = firstPage.length === EXPORT_PAGE_SIZE;
    let cursor: ExportCursor | undefined =
      firstPage.length > 0
        ? {
            createdAt: firstPage[firstPage.length - 1].createdAt,
            id: firstPage[firstPage.length - 1].id,
          }
        : undefined;

    fetchNextPage = async () => {
      if (!hasMore || !cursor) return [];
      const next = await fetchExportNotesPage(
        db,
        user.id,
        cursor,
        EXPORT_PAGE_SIZE,
      );
      if (next.length < EXPORT_PAGE_SIZE) {
        hasMore = false;
      }
      if (next.length > 0) {
        const last = next[next.length - 1];
        cursor = { createdAt: last.createdAt, id: last.id };
      }
      return next;
    };
  }

  if (firstPage.length === 0) {
    return jsonResponse({ error: "No notes found to export" }, 404);
  }

  const exportedAt = new Date();
  const stream = createExportStream({
    firstPage,
    fetchNextPage,
    format,
    userName: user.name,
    exportedAt,
    maxBytes: MAX_EXPORT_BYTES,
  });

  if (format === "markdown") {
    return new Response(stream, {
      headers: {
        "Content-Type": "text/markdown; charset=utf-8",
        "Content-Disposition": `attachment; filename="interview-notes-${exportedAt.toISOString().split("T")[0]}.md"`,
      },
    });
  }

  return new Response(stream, {
    headers: {
      "Content-Type": "text/html; charset=utf-8",
    },
  });
}

export function formatExportMarkdownHeader(
  userName: string,
  exportedAt: Date = new Date(),
): string {
  return [
    `# Interview Notes — ${userName}`,
    `_Exported on ${EXPORT_HEADER_DATE_FORMATTER.format(exportedAt)}_`,
    "",
    "---",
    "",
  ].join("\n");
}

export function formatExportNoteMarkdown(note: ExportNote): string {
  const createdDate =
    note.createdAt instanceof Date ? note.createdAt : new Date(note.createdAt);
  const date = EXPORT_NOTE_DATE_FORMATTER.format(createdDate);
  return [
    "",
    `## ${note.tag} · ${note.id.slice(0, 8)}`,
    `**${note.tag}** · ${date}`,
    "",
    note.content,
    "",
    "---",
    "",
  ].join("\n");
}

export function buildExportMarkdown(
  notes: ExportNote[],
  userName: string,
  exportedAt: Date = new Date(),
): string {
  const parts: string[] = [formatExportMarkdownHeader(userName, exportedAt)];
  for (const note of notes) {
    parts.push(formatExportNoteMarkdown(note));
  }
  return parts.join("");
}

export function buildExportHtmlPrefix(
  userName: string,
  headerMarkdown: string,
): string {
  const renderedHeader = renderMarkdownToHtml(headerMarkdown);
  const escapedName = escapeHtml(userName ?? "");

  // Tight script-free CSP: printing is triggered by the host app's sandboxed
  // iframe (`hooks/useExport.ts`), so no inline script or `unsafe-inline` is needed.
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'none'; style-src 'unsafe-inline'; img-src 'none'; connect-src 'none'; font-src 'none';">
  <title>Interview Notes — ${escapedName}</title>
  <style>
    body { font-family: 'Inter', -apple-system, sans-serif; max-width: 800px; margin: 2rem auto; padding: 0 1rem; color: #1a1a1a; line-height: 1.7; }
    h1 { font-size: 1.8rem; border-bottom: 2px solid #e5e7eb; padding-bottom: 0.5rem; }
    h2 { font-size: 1.3rem; margin-top: 2rem; color: #374151; }
    h3 { font-size: 1.1rem; margin-top: 1.4rem; color: #374151; }
    hr { border: none; border-top: 1px solid #e5e7eb; margin: 1.5rem 0; }
    p { margin: 0.6rem 0; }
    ul, ol { padding-left: 1.4rem; margin: 0.6rem 0; }
    li { margin: 0.2rem 0; }
    blockquote { border-left: 3px solid #d1d5db; margin: 0.6rem 0; padding: 0.2rem 0.8rem; color: #4b5563; }
    code { background: #f3f4f6; padding: 0.1rem 0.3rem; border-radius: 4px; font-family: ui-monospace, SFMono-Regular, monospace; font-size: 0.9em; }
    pre { background: #f3f4f6; padding: 0.8rem 1rem; border-radius: 6px; overflow-x: auto; }
    pre code { background: transparent; padding: 0; }
    a { color: #1d4ed8; text-decoration: underline; }
    @media print { body { margin: 0; } a { color: inherit; text-decoration: none; } }
  </style>
</head>
<body>
  ${renderedHeader}`;
}

export interface CreateExportStreamOptions {
  firstPage: ExportNote[];
  fetchNextPage: () => Promise<ExportNote[]>;
  format: "markdown" | "pdf";
  userName: string;
  exportedAt?: Date;
  maxBytes?: number;
}

export function createExportStream({
  firstPage,
  fetchNextPage,
  format,
  userName,
  exportedAt = new Date(),
  maxBytes = MAX_EXPORT_BYTES,
}: CreateExportStreamOptions): ReadableStream<Uint8Array> {
  const isPdf = format === "pdf";
  const headerMarkdown = formatExportMarkdownHeader(userName, exportedAt);
  const headerBytes = TEXT_ENCODER.encode(
    isPdf ? buildExportHtmlPrefix(userName, headerMarkdown) : headerMarkdown,
  );
  const truncationBytes = TEXT_ENCODER.encode(
    isPdf ? EXPORT_TRUNCATION_NOTICE_HTML : EXPORT_TRUNCATION_NOTICE_MARKDOWN,
  );
  const closingBytes = isPdf
    ? TEXT_ENCODER.encode(EXPORT_HTML_SUFFIX)
    : EMPTY_BYTES;
  const reservedTailBytes =
    truncationBytes.byteLength + closingBytes.byteLength;

  let headerSent = false;
  let currentPage: ExportNote[] = firstPage;
  let pageIndex = 0;
  let bytesWritten = 0;
  let finished = false;

  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      if (finished) {
        controller.close();
        return;
      }

      if (!headerSent) {
        headerSent = true;
        controller.enqueue(headerBytes);
        bytesWritten += headerBytes.byteLength;
        return;
      }

      if (pageIndex >= currentPage.length) {
        currentPage = [];
        const nextPage = await fetchNextPage();
        if (nextPage.length === 0) {
          if (closingBytes.byteLength > 0) {
            controller.enqueue(closingBytes);
          }
          finished = true;
          controller.close();
          return;
        }
        currentPage = nextPage;
        pageIndex = 0;
      }

      const note = currentPage[pageIndex++];
      const noteMarkdown = formatExportNoteMarkdown(note);
      const noteChunk = isPdf
        ? `\n${renderMarkdownToHtml(noteMarkdown)}`
        : noteMarkdown;
      const noteBytes = TEXT_ENCODER.encode(noteChunk);

      if (bytesWritten + noteBytes.byteLength + reservedTailBytes > maxBytes) {
        controller.enqueue(truncationBytes);
        if (closingBytes.byteLength > 0) {
          controller.enqueue(closingBytes);
        }
        currentPage = [];
        finished = true;
        controller.close();
        return;
      }

      controller.enqueue(noteBytes);
      bytesWritten += noteBytes.byteLength;
    },
  });
}
