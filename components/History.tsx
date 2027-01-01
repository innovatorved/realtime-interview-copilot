"use client";

import {
  BookOpen,
  Check,
  ChevronLeft,
  ChevronRight,
  Copy,
  Download,
  FileDown,
  Loader2,
  Search,
  Trash2,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { trackAnalyticsEvent } from "@/lib/analytics";
import { SessionDetailPane } from "@/components/history/SessionDetailPane";
import SafeMarkdown from "@/components/SafeMarkdown";
import {
  ResponsiveSplitView,
  type SplitViewPane,
} from "@/components/shell/ResponsiveSplitView";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useLiveAnnouncement } from "@/components/ui/LiveAnnouncer";
import { Modal } from "@/components/ui/modal";
import { copyToClipboard } from "@/lib/browser-utils";
import type {
  ArchivedSessionMeta,
  ArchivedSessionSnapshot,
  SessionDebrief,
} from "@/lib/interview-memory";
import type { PaginationInfo, SavedNote } from "@/lib/types";
import { cn } from "@/lib/utils";

interface HistoryProps {
  notes: SavedNote[];
  archivedSessions?: ArchivedSessionMeta[];
  archivedSessionDetails?: Record<string, ArchivedSessionSnapshot>;
  isActive?: boolean;
  pagination: PaginationInfo;
  isLoading: boolean;
  onPageChange: (page: number) => void;
  /** `tag` is `""` when no tag filter. */
  onSearch: (query: string, tag: string) => void;
  onDelete: (noteId: string) => void;
  onDeleteSession?: (sessionId: string) => Promise<void> | void;
  onLoadSessionDetail?: (
    sessionId: string,
  ) => Promise<ArchivedSessionSnapshot | null>;
  onResumeSession?: (session: ArchivedSessionSnapshot) => void;
  onUpdateSessionDebrief?: (
    sessionId: string,
    debrief: SessionDebrief | null,
  ) => Promise<void> | void;
  onExport: (format: "markdown" | "pdf", noteIds?: string[]) => void;
  onExportSessions?: (
    format: "markdown" | "pdf",
    sessions: ArchivedSessionSnapshot[],
  ) => void;
  isExporting: boolean;
}

type PendingDeleteTarget =
  | { kind: "note"; id: string }
  | { kind: "session"; id: string };

export default function History({
  notes,
  archivedSessions = [],
  archivedSessionDetails = {},
  isActive = true,
  pagination,
  isLoading,
  onPageChange,
  onSearch,
  onDelete,
  onDeleteSession,
  onLoadSessionDetail,
  onResumeSession,
  onUpdateSessionDebrief,
  onExport,
  onExportSessions,
  isExporting,
}: HistoryProps) {
  const announce = useLiveAnnouncement();
  const [searchQuery, setSearchQuery] = useState("");
  const [activeSelection, setActiveSelection] = useState<{
    kind: "note" | "session";
    id: string;
  } | null>(null);
  const [activePane, setActivePane] = useState<SplitViewPane>("secondary");
  const [selectedNotes, setSelectedNotes] = useState<Set<string>>(new Set());
  const [activeTag, setActiveTag] = useState<string>("");
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [pendingDelete, setPendingDelete] =
    useState<PendingDeleteTarget | null>(null);
  const [failedSessionId, setFailedSessionId] = useState<string | null>(null);
  const searchTimeout = useRef<ReturnType<typeof setTimeout> | null>(null);

  const showSessions =
    activeTag === "" || activeTag === "Sessions" || activeTag === "Practice";
  const showNotes = activeTag !== "Sessions";

  const filteredSessions = useMemo(() => {
    if (!showSessions) return [];
    const base =
      activeTag === "Practice"
        ? archivedSessions.filter(
            (s) => s.sessionKind === "practice" || s.reason === "mock-complete",
          )
        : archivedSessions;
    const q = searchQuery.trim().toLowerCase();
    if (!q) return base;
    return base.filter((s) => {
      if (s.title.toLowerCase().includes(q)) return true;
      if (s.searchSnippet.toLowerCase().includes(q)) return true;
      if (s.practiceMeta?.roundType.toLowerCase().includes(q)) return true;
      const detail = archivedSessionDetails[s.id];
      if (!detail) return false;
      if (detail.segments.some((seg) => seg.text.toLowerCase().includes(q))) {
        return true;
      }
      if (
        detail.turns.some(
          (t) =>
            t.question.toLowerCase().includes(q) ||
            t.answer.toLowerCase().includes(q),
        )
      ) {
        return true;
      }
      if (detail.askMessages.some((m) => m.text.toLowerCase().includes(q))) {
        return true;
      }
      if (detail.debrief?.rawMarkdown?.toLowerCase().includes(q)) return true;
      return false;
    });
  }, [
    activeTag,
    archivedSessionDetails,
    archivedSessions,
    searchQuery,
    showSessions,
  ]);

  const visibleNotes = useMemo(
    () => (showNotes ? notes : []),
    [notes, showNotes],
  );

  const activeSession = useMemo(() => {
    if (activeSelection?.kind === "session") {
      return filteredSessions.find((s) => s.id === activeSelection.id) ?? null;
    }
    if (activeTag === "Sessions") {
      return filteredSessions[0] ?? null;
    }
    if (visibleNotes.length === 0 && filteredSessions.length > 0) {
      return filteredSessions[0];
    }
    return null;
  }, [activeSelection, activeTag, filteredSessions, visibleNotes.length]);

  const activeSessionDetail = activeSession
    ? (archivedSessionDetails[activeSession.id] ?? null)
    : null;

  useEffect(() => {
    if (
      !isActive ||
      !activeSession ||
      activeSessionDetail ||
      !onLoadSessionDetail
    ) {
      return;
    }
    let cancelled = false;
    const targetId = activeSession.id;
    setFailedSessionId((prev) => (prev === targetId ? null : prev));
    void onLoadSessionDetail(targetId)
      .then((loaded) => {
        if (!cancelled && !loaded) {
          setFailedSessionId(targetId);
        }
      })
      .catch(() => {
        if (!cancelled) setFailedSessionId(targetId);
      });
    return () => {
      cancelled = true;
    };
  }, [activeSession, activeSessionDetail, isActive, onLoadSessionDetail]);

  const activeNote = useMemo(() => {
    if (activeSession) return null;
    if (activeSelection?.kind === "note") {
      return (
        visibleNotes.find((n) => n.id === activeSelection.id) ??
        visibleNotes[0] ??
        null
      );
    }
    return visibleNotes[0] ?? null;
  }, [activeSelection, activeSession, visibleNotes]);

  const handleSearchChange = useCallback(
    (value: string) => {
      setSearchQuery(value);
      if (searchTimeout.current) clearTimeout(searchTimeout.current);
      if (activeTag === "Sessions") return;
      searchTimeout.current = setTimeout(() => {
        onSearch(value, activeTag);
      }, 300);
    },
    [onSearch, activeTag],
  );

  useEffect(() => {
    return () => {
      if (searchTimeout.current) clearTimeout(searchTimeout.current);
    };
  }, []);

  const toggleSelect = (id: string) => {
    setSelectedNotes((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const exportingSessions =
    activeTag === "Sessions" ||
    activeTag === "Practice" ||
    (notes.length === 0 && filteredSessions.length > 0);
  const canExportFooter = exportingSessions
    ? filteredSessions.length > 0
    : notes.length > 0;

  const handleExport = async (format: "markdown" | "pdf") => {
    if (exportingSessions) {
      if (filteredSessions.length === 0 || !onExportSessions) return;
      const loaded: ArchivedSessionSnapshot[] = [];
      for (const meta of filteredSessions) {
        const cached = archivedSessionDetails[meta.id];
        if (cached) {
          loaded.push(cached);
        } else if (onLoadSessionDetail) {
          const detail = await onLoadSessionDetail(meta.id);
          if (detail) loaded.push(detail);
        }
      }
      if (loaded.length === 0) return;
      onExportSessions(format, loaded);
      return;
    }
    const ids = selectedNotes.size > 0 ? Array.from(selectedNotes) : undefined;
    onExport(format, ids);
  };

  const handleCopy = async (note: SavedNote) => {
    if (await copyToClipboard(note.content)) {
      trackAnalyticsEvent("note_copied", { note_type: note.tag });
      setCopiedId(note.id);
      announce("Note copied to clipboard");
      setTimeout(() => {
        setCopiedId((prev) => (prev === note.id ? null : prev));
      }, 1500);
    }
  };

  const formatDate = (dateInput: string | number) => {
    const d = new Date(dateInput);
    if (Number.isNaN(d.getTime())) return String(dateInput);
    const now = new Date();
    const diff = now.getTime() - d.getTime();
    const mins = Math.floor(diff / 60000);
    if (mins < 1) return "Just now";
    if (mins < 60) return `${mins}m ago`;
    const hours = Math.floor(mins / 60);
    if (hours < 24) return `${hours}h ago`;
    const days = Math.floor(hours / 24);
    if (days === 1) return "Yesterday";
    if (days < 7) return `${days}d ago`;
    return d.toLocaleDateString("en-US", { month: "short", day: "numeric" });
  };

  const tagColors: Record<string, string> = {
    Sessions: "bg-info/10 text-info border-info/25",
    Practice: "bg-accent-muted text-accent-text border-accent/30",
    Copilot: "bg-accent-muted text-accent-text border-accent/20",
    Summarizer: "bg-info/10 text-info border-info/20",
    "Ask AI": "bg-warning/10 text-warning border-warning/20",
  };

  const tags = ["Sessions", "Practice", "Copilot", "Summarizer", "Ask AI"];
  const totalSavedCount = pagination.total + archivedSessions.length;
  const hasAnyItems = filteredSessions.length > 0 || visibleNotes.length > 0;
  const hasInteractedFilterRef = useRef(false);

  useEffect(() => {
    if (searchQuery.trim() || activeTag) {
      hasInteractedFilterRef.current = true;
    }
    if (!hasInteractedFilterRef.current || isLoading) return;

    const timer = setTimeout(() => {
      const totalVisible = filteredSessions.length + visibleNotes.length;
      if (totalVisible === 0) {
        announce(
          activeTag === "Sessions"
            ? "No archived sessions"
            : "No matching notes",
        );
      } else if (activeTag === "Sessions") {
        announce(
          `${filteredSessions.length} archived ${filteredSessions.length === 1 ? "session" : "sessions"} shown`,
        );
      } else {
        announce(
          `${totalVisible} ${totalVisible === 1 ? "item" : "items"} shown`,
        );
      }
    }, 350);

    return () => clearTimeout(timer);
  }, [
    activeTag,
    announce,
    filteredSessions.length,
    isLoading,
    searchQuery,
    visibleNotes.length,
  ]);

  const activeDetailTitle = activeSession
    ? activeSession.title
    : activeNote
      ? activeNote.tag
      : undefined;

  return (
    <div className="flex min-h-0 w-full flex-1 flex-col bg-surface-base text-text-primary md:h-full md:overflow-hidden">
      <ResponsiveSplitView
        mode="master-detail"
        activePane={activePane}
        onActivePaneChange={setActivePane}
        primaryAriaLabel="Saved notes list"
        backLabel="Back to notes"
        detailTitle={activeDetailTitle}
        primaryClassName="border-border-default bg-surface-raised md:w-[280px] md:border-r"
        primaryPane={
          <>
            <div className="shrink-0 space-y-2.5 border-b border-border-subtle px-3.5 py-3.5">
              <div className="flex items-center justify-between gap-2">
                <h1 className="text-[15px] font-semibold tracking-[-0.02em] text-text-primary">
                  Notes
                </h1>
                <span
                  role="status"
                  aria-live="polite"
                  className="font-mono text-[10px] text-text-tertiary"
                >
                  {totalSavedCount} saved
                </span>
              </div>

              <search className="relative">
                <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-text-tertiary" />
                <Input
                  id="notes-search"
                  name="notesSearch"
                  type="search"
                  aria-label="Search saved notes"
                  value={searchQuery}
                  onChange={(e) => handleSearchChange(e.target.value)}
                  placeholder="Search notes…"
                  className="h-8 pl-8 text-xs"
                />
              </search>

              <div className="flex flex-wrap items-center gap-1">
                <button
                  type="button"
                  aria-pressed={activeTag === ""}
                  onClick={() => {
                    setActiveTag("");
                    onSearch(searchQuery, "");
                  }}
                  className={cn(
                    "shrink-0 rounded-md border px-2 py-1 text-[10px] font-medium transition-colors cursor-pointer",
                    activeTag === ""
                      ? "border-border-default bg-surface-active text-text-primary"
                      : "border-transparent text-text-tertiary hover:bg-surface-overlay hover:text-text-secondary",
                  )}
                >
                  All
                </button>
                {tags.map((tag) => (
                  <button
                    key={tag}
                    type="button"
                    aria-pressed={activeTag === tag}
                    onClick={() => {
                      const next = activeTag === tag ? "" : tag;
                      setActiveTag(next);
                      if (next === "Sessions") {
                        if (archivedSessions[0]) {
                          setActiveSelection({
                            kind: "session",
                            id: archivedSessions[0].id,
                          });
                        }
                      } else {
                        onSearch(searchQuery, next);
                      }
                    }}
                    className={cn(
                      "shrink-0 rounded-md border px-2 py-1 text-[10px] font-medium transition-colors cursor-pointer",
                      activeTag === tag
                        ? (tagColors[tag] ??
                            "border-border-default bg-surface-active text-text-primary")
                        : "border-transparent text-text-tertiary hover:bg-surface-overlay hover:text-text-secondary",
                    )}
                  >
                    {tag}
                  </button>
                ))}
              </div>
            </div>

            {/* Scrollable Note & Session List */}
            <div className="flex-1 overflow-y-auto custom-scrollbar divide-y divide-border-subtle">
              {isLoading && !hasAnyItems && showNotes ? (
                <div
                  role="status"
                  aria-live="polite"
                  className="space-y-3 p-3.5"
                >
                  <span className="sr-only">Loading saved notes…</span>
                  {[0, 1, 2, 3].map((i) => (
                    <div
                      key={i}
                      aria-hidden
                      className="animate-skeleton space-y-2 rounded-md p-2.5"
                    >
                      <div className="h-3 w-16 rounded bg-surface-active/70" />
                      <div className="h-3 w-full rounded bg-surface-overlay/70" />
                      <div className="h-3 w-3/4 rounded bg-surface-overlay/70" />
                    </div>
                  ))}
                </div>
              ) : !hasAnyItems ? (
                searchQuery.trim() || activeTag ? (
                  <div
                    role="status"
                    aria-live="polite"
                    className="px-4 py-8 text-center"
                  >
                    <p className="text-xs font-medium text-text-secondary">
                      {activeTag === "Sessions"
                        ? "No archived sessions"
                        : "No matching notes"}
                    </p>
                    <p className="mt-1 text-[11px] text-text-tertiary">
                      {activeTag === "Sessions"
                        ? "Sessions are automatically archived here when you click New or Clear."
                        : "Try clearing your search or tag filter."}
                    </p>
                  </div>
                ) : null
              ) : (
                <>
                  {filteredSessions.map((session) => {
                    const isActive = activeSession?.id === session.id;
                    const isPractice =
                      session.sessionKind === "practice" ||
                      session.reason === "mock-complete";
                    const turnCount = session.turnCount;
                    const metaParts = [
                      isPractice
                        ? (session.practiceMeta?.roundType ?? "Mock Interview")
                        : "Session",
                      formatDate(session.archivedAt),
                      turnCount > 0
                        ? `${turnCount} ${isPractice ? "Q" : "turn"}${turnCount === 1 || isPractice ? "" : "s"}`
                        : session.segmentCount > 0
                          ? `${session.segmentCount} lines`
                          : null,
                    ].filter(Boolean);

                    return (
                      <div
                        key={`session-${session.id}`}
                        className={cn(
                          "relative group flex items-start gap-2 px-3.5 py-3 transition-colors",
                          isActive
                            ? "bg-surface-active before:absolute before:left-0 before:top-2 before:bottom-2 before:w-0.5 before:rounded-full before:bg-accent"
                            : "hover:bg-surface-overlay",
                        )}
                      >
                        <button
                          type="button"
                          aria-current={isActive ? "true" : undefined}
                          onClick={() => {
                            setActiveSelection({
                              kind: "session",
                              id: session.id,
                            });
                            setActivePane("secondary");
                          }}
                          className="min-w-0 flex-1 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring rounded cursor-pointer"
                        >
                          <div className="mb-1 flex items-center gap-1.5">
                            <span
                              className={cn(
                                "inline-flex shrink-0 items-center rounded border px-1.5 py-0.5 text-[10px] font-medium",
                                isPractice
                                  ? "border-accent/30 bg-accent-muted text-accent-text"
                                  : "border-info/25 bg-info/10 text-info",
                              )}
                            >
                              {isPractice ? "Practice" : "Session"}
                            </span>
                            {session.hasDebrief && (
                              <span className="truncate font-mono text-[10px] text-text-tertiary">
                                Debrief
                              </span>
                            )}
                          </div>
                          <p className="truncate text-xs font-medium text-text-primary">
                            {session.title}
                          </p>
                          <p className="mt-1 truncate font-mono text-[10px] text-text-tertiary">
                            {metaParts.join(" · ")}
                          </p>
                        </button>
                      </div>
                    );
                  })}

                  {visibleNotes.map((note) => {
                    const isActive = activeNote?.id === note.id;
                    const isSelected = selectedNotes.has(note.id);
                    const firstLine =
                      note.content
                        .split("\n")
                        .map((l) => l.replace(/^#+\s*/, "").trim())
                        .find(Boolean) ?? "Untitled note";

                    return (
                      <div
                        key={note.id}
                        className={cn(
                          "relative group flex items-start gap-2 px-3.5 py-3 transition-colors",
                          isActive
                            ? "bg-surface-active before:absolute before:left-0 before:top-2 before:bottom-2 before:w-0.5 before:rounded-full before:bg-accent"
                            : "hover:bg-surface-overlay",
                        )}
                      >
                        <button
                          type="button"
                          aria-current={isActive ? "true" : undefined}
                          onClick={() => {
                            setActiveSelection({ kind: "note", id: note.id });
                            setActivePane("secondary");
                          }}
                          className="min-w-0 flex-1 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring rounded cursor-pointer"
                        >
                          <div className="mb-1.5 flex items-center gap-1.5">
                            <span
                              className={cn(
                                "inline-flex shrink-0 items-center rounded border px-1.5 py-0.5 text-[10px] font-medium",
                                tagColors[note.tag] ??
                                  "border-border-default bg-surface-overlay text-text-secondary",
                              )}
                            >
                              {note.tag}
                            </span>
                            <span className="truncate font-mono text-[10px] text-text-tertiary">
                              {formatDate(note.createdAt)}
                            </span>
                          </div>
                          <p className="line-clamp-2 text-xs leading-relaxed text-text-primary">
                            {firstLine}
                          </p>
                        </button>
                        <label
                          title="Select for export"
                          className={cn(
                            "-mr-1 -mt-0.5 inline-flex min-h-6 min-w-6 shrink-0 cursor-pointer items-center justify-center rounded transition-opacity focus-within:ring-2 focus-within:ring-ring",
                            isSelected
                              ? "opacity-100"
                              : "opacity-0 group-hover:opacity-100 focus-within:opacity-100",
                          )}
                        >
                          <input
                            type="checkbox"
                            checked={isSelected}
                            onChange={() => toggleSelect(note.id)}
                            aria-label={`Select note for export: ${firstLine}`}
                            className="h-3.5 w-3.5 cursor-pointer accent-accent focus-visible:outline-none"
                          />
                        </label>
                      </div>
                    );
                  })}
                </>
              )}
            </div>

            {/* Footer: Pagination + Export */}
            <div className="mt-auto shrink-0 space-y-2 border-t border-border-subtle px-3.5 py-2.5">
              {showNotes && pagination.totalPages > 1 && (
                <div className="flex items-center justify-between gap-2">
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="h-7 w-7 p-0"
                    disabled={pagination.page <= 1}
                    onClick={() => onPageChange(pagination.page - 1)}
                    aria-label="Previous page"
                  >
                    <ChevronLeft className="h-3.5 w-3.5" />
                  </Button>
                  <span className="font-mono text-[10px] text-text-tertiary">
                    {pagination.page} / {pagination.totalPages}
                  </span>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="h-7 w-7 p-0"
                    disabled={pagination.page >= pagination.totalPages}
                    onClick={() => onPageChange(pagination.page + 1)}
                    aria-label="Next page"
                  >
                    <ChevronRight className="h-3.5 w-3.5" />
                  </Button>
                </div>
              )}

              {(notes.length > 0 || archivedSessions.length > 0) && (
                <div className="flex items-center gap-1.5">
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    className="h-7 flex-1 gap-1.5 text-[11px]"
                    onClick={() => handleExport("markdown")}
                    disabled={isExporting || !canExportFooter}
                    title={
                      exportingSessions
                        ? filteredSessions.length === 0
                          ? "No archived sessions to export"
                          : filteredSessions.length === 1
                            ? "Export 1 archived session as Markdown (.md)"
                            : `Export ${filteredSessions.length} archived sessions as Markdown (.md)`
                        : selectedNotes.size > 0
                          ? `Export ${selectedNotes.size} selected notes as Markdown (.md)`
                          : "Export all cloud notes as Markdown (.md)"
                    }
                  >
                    <FileDown className="h-3.5 w-3.5 shrink-0" />
                    <span>
                      {!exportingSessions && selectedNotes.size > 0
                        ? `.md (${selectedNotes.size})`
                        : "Export .md"}
                    </span>
                  </Button>
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    className="h-7 flex-1 gap-1.5 text-[11px]"
                    onClick={() => handleExport("pdf")}
                    disabled={isExporting || !canExportFooter}
                    title={
                      exportingSessions
                        ? filteredSessions.length === 0
                          ? "No archived sessions to export"
                          : filteredSessions.length === 1
                            ? "Export 1 archived session as PDF"
                            : `Export ${filteredSessions.length} archived sessions as PDF`
                        : selectedNotes.size > 0
                          ? `Export ${selectedNotes.size} selected notes as PDF`
                          : "Export all cloud notes as PDF"
                    }
                  >
                    <Download className="h-3.5 w-3.5 shrink-0" />
                    <span>
                      {!exportingSessions && selectedNotes.size > 0
                        ? `PDF (${selectedNotes.size})`
                        : "Export PDF"}
                    </span>
                  </Button>
                </div>
              )}
            </div>
          </>
        }
        secondaryPane={
          <div className="min-h-0 min-w-0 flex-1 overflow-y-auto custom-scrollbar md:h-full">
            {activeSession ? (
              activeSessionDetail ? (
                <SessionDetailPane
                  session={activeSessionDetail}
                  formatRelativeTime={formatDate}
                  onResumeSession={(s) => onResumeSession?.(s)}
                  onUpdateDebrief={(id, debrief) =>
                    onUpdateSessionDebrief?.(id, debrief)
                  }
                  onRequestDelete={(id) =>
                    setPendingDelete({ kind: "session", id })
                  }
                  onExportSession={
                    onExportSessions
                      ? (format, session) => onExportSessions(format, [session])
                      : undefined
                  }
                  isExporting={isExporting}
                />
              ) : failedSessionId === activeSession.id ? (
                <div className="flex h-full flex-col items-center justify-center gap-3 px-6 text-center">
                  <p className="text-sm font-medium text-text-secondary">
                    Session details could not be loaded
                  </p>
                  <p className="text-xs text-text-tertiary">
                    The stored payload for &ldquo;{activeSession.title}&rdquo;
                    is unavailable on this device.
                  </p>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="h-7 gap-1.5 text-xs text-destructive hover:bg-destructive-muted hover:text-destructive"
                    onClick={() =>
                      setPendingDelete({
                        kind: "session",
                        id: activeSession.id,
                      })
                    }
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    Delete
                  </Button>
                </div>
              ) : (
                <div
                  role="status"
                  aria-live="polite"
                  className="flex h-full flex-col items-center justify-center gap-2 px-6 text-center"
                >
                  <Loader2 className="h-4 w-4 animate-spin text-text-tertiary" />
                  <p className="text-xs text-text-tertiary">Loading session…</p>
                </div>
              )
            ) : activeNote ? (
              <div className="mx-auto w-full max-w-3xl space-y-6 px-4 py-4 sm:px-7 sm:py-6 md:px-10 md:py-7">
                <header className="flex flex-wrap items-center justify-between gap-3 border-b border-border-subtle pb-4">
                  <div className="flex items-center gap-2.5">
                    <span
                      className={cn(
                        "inline-flex items-center rounded border px-2 py-0.5 text-[11px] font-medium",
                        tagColors[activeNote.tag] ??
                          "border-border-default bg-surface-overlay text-text-secondary",
                      )}
                    >
                      {activeNote.tag}
                    </span>
                    <span className="font-mono text-xs text-text-tertiary">
                      {formatDate(activeNote.createdAt)}
                    </span>
                  </div>

                  <div className="flex items-center gap-1.5">
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      className="h-7 gap-1.5 text-xs"
                      onClick={() => void handleCopy(activeNote)}
                    >
                      {copiedId === activeNote.id ? (
                        <>
                          <Check className="h-3.5 w-3.5 text-accent-text" />
                          Copied
                        </>
                      ) : (
                        <>
                          <Copy className="h-3.5 w-3.5" />
                          Copy
                        </>
                      )}
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      className="h-7 gap-1.5 text-xs text-destructive hover:bg-destructive-muted hover:text-destructive"
                      onClick={() =>
                        setPendingDelete({ kind: "note", id: activeNote.id })
                      }
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                      Delete
                    </Button>
                  </div>
                </header>

                <article className="prose prose-invert prose-sm max-w-3xl leading-relaxed text-text-primary">
                  <SafeMarkdown>{activeNote.content}</SafeMarkdown>
                </article>
              </div>
            ) : (
              <div className="flex h-full flex-col items-center justify-center px-6 text-center">
                <div className="mb-3 flex h-10 w-10 items-center justify-center rounded-lg border border-border-default bg-surface-raised">
                  <BookOpen className="h-4 w-4 text-text-tertiary" />
                </div>
                <p className="text-sm font-medium text-text-secondary">
                  {totalSavedCount === 0
                    ? "Your saved notes & archived sessions appear here"
                    : "No item selected"}
                </p>
                <p className="mt-1 text-xs text-text-tertiary">
                  {totalSavedCount === 0
                    ? "Click Save note on any Copilot or Ask AI answer, or start a New session to auto-archive your transcript."
                    : "Select a note or archived session on the left to read, resume, copy, or export."}
                </p>
              </div>
            )}
          </div>
        }
      />

      <Modal
        isOpen={pendingDelete !== null}
        onClose={() => setPendingDelete(null)}
        title={
          pendingDelete?.kind === "session"
            ? "Delete archived session?"
            : "Delete note?"
        }
      >
        <p className="text-xs leading-relaxed text-text-secondary">
          {pendingDelete?.kind === "session"
            ? "This permanently removes the archived session, its transcript, and any generated debrief from this device."
            : "This permanently removes the saved note from your account."}
        </p>
        <div className="mt-5 flex justify-end gap-2">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => setPendingDelete(null)}
          >
            Cancel
          </Button>
          <Button
            type="button"
            variant="destructive"
            size="sm"
            onClick={() => {
              if (pendingDelete?.kind === "session") {
                void onDeleteSession?.(pendingDelete.id);
              } else if (pendingDelete?.kind === "note") {
                setSelectedNotes((prev) => {
                  if (!prev.has(pendingDelete.id)) return prev;
                  const next = new Set(prev);
                  next.delete(pendingDelete.id);
                  return next;
                });
                onDelete(pendingDelete.id);
              }
              setPendingDelete(null);
            }}
          >
            Delete
          </Button>
        </div>
      </Modal>
    </div>
  );
}
