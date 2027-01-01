import { downloadTextFile } from "@/lib/browser-utils";
import type { ArchivedSessionSnapshot } from "@/lib/interview-memory";
import { getSegmentSpeakerLabel } from "@/lib/transcription/speakerRoles";

const NULL_CHAR = String.fromCharCode(0);
const PLACEHOLDER_RE = new RegExp(`${NULL_CHAR}(\\d+)${NULL_CHAR}`, "g");
const DEFAULT_PRINT_CLEANUP_TIMEOUT_MS = 60_000;
const MAX_FILENAME_SLUG_LENGTH = 64;

export interface PrintIframeOptions {
  timeoutMs?: number;
  onRegisterCleanup?: (cleanup: () => void) => void;
  onUnregisterCleanup?: (cleanup: () => void) => void;
}

/** Minimal HTML-entity escaper matching the worker export route. */
export function escapeHtml(input: string): string {
  return input
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/**
 * Conservative, HTML-escaped Markdown-to-HTML renderer for printable PDF export.
 * Mirrors `realtime-worker-api/src/lib/markdown-to-html.ts`: escapes all input
 * first, then converts safe Markdown constructs without allowing raw HTML or images.
 */
export function renderMarkdownToHtml(md: string): string {
  const escaped = escapeHtml(md.replaceAll(NULL_CHAR, ""));
  const lines = escaped.split(/\r?\n/);
  const out: string[] = [];

  let inCodeBlock = false;
  let listType: "ul" | "ol" | null = null;

  const closeList = () => {
    if (listType) {
      out.push(`</${listType}>`);
      listType = null;
    }
  };

  const renderInline = (s: string): string => {
    const tokens: string[] = [];
    const stash = (html: string) => {
      const idx = tokens.length;
      tokens.push(html);
      return `${NULL_CHAR}${idx}${NULL_CHAR}`;
    };
    const processed = s
      .replace(/`([^`]+)`/g, (_m, code: string) =>
        stash(`<code>${code}</code>`),
      )
      .replace(
        /\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g,
        (_m, label: string, href: string) =>
          stash(
            `<a href="${href}" rel="noopener noreferrer nofollow">${label}</a>`,
          ),
      )
      .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
      .replace(/__([^_]+)__/g, "<strong>$1</strong>")
      .replace(/(^|[\s(])\*([^*\n]+)\*/g, "$1<em>$2</em>")
      .replace(/(^|[\s(])_([^_\n]+)_/g, "$1<em>$2</em>");
    return processed.replace(PLACEHOLDER_RE, (_m, idx: string) => {
      return tokens[Number(idx)] ?? "";
    });
  };

  for (const line of lines) {
    if (/^\s*```/.test(line)) {
      closeList();
      if (inCodeBlock) {
        out.push("</code></pre>");
        inCodeBlock = false;
      } else {
        out.push("<pre><code>");
        inCodeBlock = true;
      }
      continue;
    }

    if (inCodeBlock) {
      out.push(line);
      continue;
    }

    if (/^\s*$/.test(line)) {
      closeList();
      continue;
    }

    if (
      /^---+\s*$/.test(line) ||
      /^___+\s*$/.test(line) ||
      /^\*\*\*+\s*$/.test(line)
    ) {
      closeList();
      out.push("<hr />");
      continue;
    }

    const heading = /^(#{1,6})\s+(.*)$/.exec(line);
    if (heading) {
      closeList();
      const level = heading[1].length;
      out.push(`<h${level}>${renderInline(heading[2])}</h${level}>`);
      continue;
    }

    const ul = /^\s*[-*+]\s+(.*)$/.exec(line);
    if (ul) {
      if (listType !== "ul") {
        closeList();
        out.push("<ul>");
        listType = "ul";
      }
      out.push(`<li>${renderInline(ul[1])}</li>`);
      continue;
    }

    const ol = /^\s*\d+\.\s+(.*)$/.exec(line);
    if (ol) {
      if (listType !== "ol") {
        closeList();
        out.push("<ol>");
        listType = "ol";
      }
      out.push(`<li>${renderInline(ol[1])}</li>`);
      continue;
    }

    const blockquote = /^&gt;\s+(.*)$/.exec(line);
    if (blockquote) {
      closeList();
      out.push(`<blockquote>${renderInline(blockquote[1])}</blockquote>`);
      continue;
    }

    closeList();
    out.push(`<p>${renderInline(line)}</p>`);
  }

  closeList();
  if (inCodeBlock) out.push("</code></pre>");

  return out.join("\n");
}

function formatClock(seconds: number): string {
  const safe = Number.isFinite(seconds) ? seconds : 0;
  const total = Math.max(0, Math.floor(safe));
  const mins = Math.floor(total / 60);
  const secs = total % 60;
  return `${mins.toString().padStart(2, "0")}:${secs.toString().padStart(2, "0")}`;
}

function formatArchiveReason(
  reason: ArchivedSessionSnapshot["reason"],
): string {
  if (reason === "clear-transcript") return "Auto-archived on Clear";
  if (reason === "manual") return "Saved session";
  return "Auto-archived on New Session";
}

function formatTranscriptDuration(
  session: ArchivedSessionSnapshot,
): string | null {
  if (session.segments.length === 0) return null;
  let maxEnd = 0;
  for (const s of session.segments) {
    const candidate = Number.isFinite(s.endTime) ? s.endTime : s.startTime;
    if (candidate > maxEnd) maxEnd = candidate;
  }
  const mins = Math.max(1, Math.round(maxEnd / 60));
  return `${mins}m transcript`;
}

function formatArchivedDate(timestamp: number): string {
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return String(timestamp);
  return date.toLocaleString("en-US", {
    dateStyle: "medium",
    timeStyle: "short",
  });
}

/** Sanitize a session title into a cross-platform safe filename slug. */
export function sanitizeSessionFilename(
  title: string,
  fallback = "interview-session",
): string {
  const cleaned = title
    .normalize("NFKD")
    .replace(/[\u0000-\u001f\u007f]/g, "")
    .replace(/[<>:"/\\|?*]+/g, " ")
    .replace(/[^a-zA-Z0-9\s_-]+/g, " ")
    .trim()
    .replace(/[\s_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .toLowerCase()
    .slice(0, MAX_FILENAME_SLUG_LENGTH)
    .replace(/-+$/g, "");

  return cleaned || fallback;
}

export function buildSessionExportFilename(
  sessions: readonly ArchivedSessionSnapshot[],
  ext: "md" = "md",
  now: Date = new Date(),
): string {
  const dateStamp = now.toISOString().split("T")[0];
  if (sessions.length === 1) {
    const slug = sanitizeSessionFilename(sessions[0].title);
    return `${slug}-${dateStamp}.${ext}`;
  }
  return `interview-sessions-${dateStamp}.${ext}`;
}

/** Format a single archived session snapshot as a complete Markdown document. */
export function formatArchivedSessionMarkdown(
  session: ArchivedSessionSnapshot,
): string {
  const title = session.title.trim() || "Untitled Session";
  const qaTurnCount = session.turns.filter(
    (t) => t.kind !== "summarizer",
  ).length;
  const durationLabel = formatTranscriptDuration(session);
  const metadataParts = [
    `Archived ${formatArchivedDate(session.archivedAt)}`,
    formatArchiveReason(session.reason),
    durationLabel,
    qaTurnCount > 0
      ? `${qaTurnCount} Q&A turn${qaTurnCount === 1 ? "" : "s"}`
      : null,
    session.askMessages.length > 0
      ? `${session.askMessages.length} Ask AI message${session.askMessages.length === 1 ? "" : "s"}`
      : null,
  ].filter(Boolean);

  const sections: string[] = [`# ${title}\n\n_${metadataParts.join(" · ")}_`];

  const debrief = session.debrief ?? null;
  if (debrief) {
    const debriefBlocks: string[] = ["## Interview Debrief"];
    let hasStructured = false;

    if (debrief.keyMoments.length > 0) {
      hasStructured = true;
      debriefBlocks.push(
        `### Key Moments\n\n${debrief.keyMoments.map((m) => `- ${m}`).join("\n")}`,
      );
    }
    if (debrief.strengths.length > 0) {
      hasStructured = true;
      debriefBlocks.push(
        `### Strengths\n\n${debrief.strengths.map((s) => `- ${s}`).join("\n")}`,
      );
    }
    if (debrief.gaps.length > 0) {
      hasStructured = true;
      debriefBlocks.push(
        `### Gaps\n\n${debrief.gaps.map((g) => `- ${g}`).join("\n")}`,
      );
    }
    if (debrief.followUpItems.length > 0) {
      hasStructured = true;
      debriefBlocks.push(
        `### Follow-Up Items\n\n${debrief.followUpItems
          .map((item) => `- [${item.checked ? "x" : " "}] ${item.text}`)
          .join("\n")}`,
      );
    }

    if (!hasStructured && debrief.rawMarkdown?.trim()) {
      debriefBlocks.push(debrief.rawMarkdown.trim());
    }

    if (debriefBlocks.length > 1) {
      sections.push(debriefBlocks.join("\n\n"));
    }
  }

  if (session.turns.length > 0) {
    const turnBlocks = session.turns.map((turn) => {
      const heading =
        turn.kind === "summarizer"
          ? `### Summary: ${turn.question}`
          : `### Q: ${turn.question}`;
      return `${heading}\n\n${turn.answer.trim()}`;
    });
    sections.push(`## Copilot Q&A Turns\n\n${turnBlocks.join("\n\n")}`);
  }

  if (session.askMessages.length > 0) {
    const askBlocks = session.askMessages.map((msg) => {
      const heading =
        msg.role === "user" ? "### Ask AI Question" : "### Ask AI Answer";
      return `${heading}\n\n${msg.text.trim()}`;
    });
    sections.push(`## Ask AI Thread\n\n${askBlocks.join("\n\n")}`);
  }

  const transcriptLines = session.segments
    .filter((seg) => seg.text.trim().length > 0)
    .map((seg) => {
      const label = getSegmentSpeakerLabel(seg);
      const prefix = label ? `**${label}**: ` : "";
      return `- \`${formatClock(seg.startTime)}\` ${prefix}${seg.text.trim()}`;
    });
  if (transcriptLines.length > 0) {
    sections.push(`## Transcript\n\n${transcriptLines.join("\n")}`);
  }

  if (
    transcriptLines.length === 0 &&
    session.turns.length === 0 &&
    session.askMessages.length === 0 &&
    session.completion.trim()
  ) {
    sections.push(`## Notes\n\n${session.completion.trim()}`);
  }

  return `${sections.join("\n\n")}\n`;
}

/** Format one or more archived sessions as Markdown for single or bulk export. */
export function formatArchivedSessionsMarkdown(
  sessions: readonly ArchivedSessionSnapshot[],
  exportedAt: Date = new Date(),
): string {
  if (sessions.length === 0) return "";
  if (sessions.length === 1) {
    return formatArchivedSessionMarkdown(sessions[0]);
  }

  const header = [
    "# Archived Interview Sessions",
    `_Exported on ${exportedAt.toLocaleDateString("en-US", { dateStyle: "long" })} · ${sessions.length} sessions_`,
  ].join("\n");

  const body = sessions
    .map((session) => formatArchivedSessionMarkdown(session).trim())
    .join("\n\n---\n\n");

  return `${header}\n\n---\n\n${body}\n`;
}

/**
 * Build a standalone printable HTML document from Markdown using the same
 * script-free CSP and print typography as `realtime-worker-api/src/routes/export.ts`.
 */
export function buildPrintableSessionHtml(
  markdown: string,
  title = "Archived Interview Session",
): string {
  const renderedBody = renderMarkdownToHtml(markdown);
  const escapedTitle = escapeHtml(title.trim() || "Archived Interview Session");

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'none'; style-src 'unsafe-inline'; img-src 'none'; connect-src 'none'; font-src 'none';">
  <title>${escapedTitle}</title>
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
  ${renderedBody}
</body>
</html>`;
}

/**
 * Print an HTML document through a hidden sandboxed iframe and guarantee cleanup
 * of the object URL and DOM node via `afterprint`, `onerror`, or a fallback timer.
 */
export function printHtmlInSandboxedIframe(
  html: string,
  options: PrintIframeOptions = {},
): () => void {
  if (typeof document === "undefined") {
    return () => {};
  }

  const blob = new Blob([html], { type: "text/html" });
  const url = URL.createObjectURL(blob);
  const iframe = document.createElement("iframe");
  iframe.setAttribute("sandbox", "allow-same-origin allow-modals");
  iframe.style.position = "fixed";
  iframe.style.right = "0";
  iframe.style.bottom = "0";
  iframe.style.width = "0";
  iframe.style.height = "0";
  iframe.style.border = "0";
  iframe.src = url;

  let cleaned = false;
  let timerId: ReturnType<typeof setTimeout> | null = null;

  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    if (timerId !== null) clearTimeout(timerId);
    options.onUnregisterCleanup?.(cleanup);
    URL.revokeObjectURL(url);
    iframe.remove();
  };

  options.onRegisterCleanup?.(cleanup);
  timerId = setTimeout(
    cleanup,
    options.timeoutMs ?? DEFAULT_PRINT_CLEANUP_TIMEOUT_MS,
  );

  iframe.onerror = cleanup;
  iframe.onload = () => {
    try {
      const win = iframe.contentWindow;
      win?.addEventListener("afterprint", cleanup, { once: true });
      win?.focus();
      win?.print();
    } catch {
      // Print may be blocked; the user can still save the .md export.
    }
  };

  document.body.appendChild(iframe);
  return cleanup;
}

/** Export one or more archived sessions locally as `.md` or printable PDF. */
export function exportArchivedSessions(
  format: "markdown" | "pdf",
  sessions: readonly ArchivedSessionSnapshot[],
  options: PrintIframeOptions = {},
): boolean {
  if (sessions.length === 0) return false;

  const markdown = formatArchivedSessionsMarkdown(sessions);
  if (!markdown.trim()) return false;

  if (format === "markdown") {
    downloadTextFile(markdown, buildSessionExportFilename(sessions, "md"));
    return true;
  }

  const title =
    sessions.length === 1
      ? sessions[0].title.trim() || "Archived Interview Session"
      : "Archived Interview Sessions";
  const html = buildPrintableSessionHtml(markdown, title);
  printHtmlInSandboxedIframe(html, options);
  return true;
}
