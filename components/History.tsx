"use client";

import {
  BookOpen,
  Check,
  ChevronLeft,
  ChevronRight,
  Copy,
  Download,
  FileDown,
  LogIn,
  Search,
  Trash2,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { trackAnalyticsEvent } from "@/lib/analytics";
import SafeMarkdown from "@/components/SafeMarkdown";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Modal } from "@/components/ui/modal";
import { copyToClipboard } from "@/lib/browser-utils";
import type { PaginationInfo, SavedNote } from "@/lib/types";
import { cn } from "@/lib/utils";

interface HistoryProps {
  notes: SavedNote[];
  pagination: PaginationInfo;
  isLoading: boolean;
  onPageChange: (page: number) => void;
  /** `tag` is `""` when no tag filter. */
  onSearch: (query: string, tag: string) => void;
  onDelete: (noteId: string) => void;
  onExport: (format: "markdown" | "pdf", noteIds?: string[]) => void;
  isExporting: boolean;
  isCloudSyncEnabled?: boolean;
  isPendingApproval?: boolean;
  onSignIn?: () => void;
}

export default function History({
  notes,
  pagination,
  isLoading,
  onPageChange,
  onSearch,
  onDelete,
  onExport,
  isExporting,
  isCloudSyncEnabled = true,
  isPendingApproval = false,
  onSignIn,
}: HistoryProps) {
  const [searchQuery, setSearchQuery] = useState("");
  const [activeNoteId, setActiveNoteId] = useState<string | null>(null);
  const [selectedNotes, setSelectedNotes] = useState<Set<string>>(new Set());
  const [activeTag, setActiveTag] = useState<string>("");
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [notePendingDelete, setNotePendingDelete] = useState<string | null>(
    null,
  );
  const searchTimeout = useRef<ReturnType<typeof setTimeout> | null>(null);

  const activeNote =
    notes.find((n) => n.id === activeNoteId) ?? notes[0] ?? null;

  useEffect(() => {
    if (notes.length === 0) {
      setActiveNoteId(null);
      return;
    }
    if (!activeNoteId || !notes.some((n) => n.id === activeNoteId)) {
      setActiveNoteId(notes[0].id);
    }
  }, [notes, activeNoteId]);

  const handleSearchChange = useCallback(
    (value: string) => {
      setSearchQuery(value);
      if (searchTimeout.current) clearTimeout(searchTimeout.current);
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

  const handleExport = (format: "markdown" | "pdf") => {
    const ids = selectedNotes.size > 0 ? Array.from(selectedNotes) : undefined;
    onExport(format, ids);
  };

  const handleCopy = async (note: SavedNote) => {
    if (await copyToClipboard(note.content)) {
      trackAnalyticsEvent("note_copied", { note_type: note.tag });
      setCopiedId(note.id);
      setTimeout(() => {
        setCopiedId((prev) => (prev === note.id ? null : prev));
      }, 1500);
    }
  };

  const formatDate = (dateStr: string) => {
    const d = new Date(dateStr);
    if (Number.isNaN(d.getTime())) return dateStr;
    const now = new Date();
    const diff = now.getTime() - d.getTime();
    const mins = Math.floor(diff / 60000);
    if (mins < 1) return "Just now";
    if (mins < 60) return `${mins}m ago`;
    const hours = Math.floor(mins / 60);
    if (hours < 24) return `${hours}h ago`;
    const days = Math.floor(hours / 24);
    if (days < 7) return `${days}d ago`;
    return d.toLocaleDateString("en-US", { month: "short", day: "numeric" });
  };

  const tagColors: Record<string, string> = {
    Copilot: "bg-accent-muted text-accent-text border-accent/20",
    Summarizer: "bg-info/10 text-info border-info/20",
  };

  const tags = ["Copilot", "Summarizer"];

  return (
    <div className="flex h-full min-h-0 w-full overflow-hidden bg-surface-base text-text-primary">
      {/* Full-Height Fixed Left Notes Sidebar */}
      <aside
        aria-label="Saved notes list"
        className="flex h-full w-[280px] shrink-0 flex-col border-r border-border-default bg-surface-raised"
      >
        <div className="shrink-0 space-y-2.5 border-b border-border-subtle px-3.5 py-3.5">
          <div className="flex items-center justify-between gap-2">
            <h1 className="text-[15px] font-semibold tracking-[-0.02em] text-text-primary">
              Notes
            </h1>
            <span className="font-mono text-[10px] text-text-tertiary">
              {pagination.total} {isCloudSyncEnabled ? "saved" : "local"}
            </span>
          </div>

          {!isCloudSyncEnabled && (
            <div className="flex items-center justify-between gap-2 rounded-md border border-border-subtle bg-surface-base/70 px-2.5 py-1.5 text-[11px] text-text-secondary">
              <span className="truncate">
                {isPendingApproval
                  ? "Saved locally (sync pending)"
                  : "Saved on this device"}
              </span>
              {!isPendingApproval && onSignIn && (
                <button
                  type="button"
                  onClick={onSignIn}
                  className="inline-flex shrink-0 items-center gap-1 font-medium text-accent-text hover:underline cursor-pointer"
                >
                  <LogIn className="h-3 w-3" />
                  Sync
                </button>
              )}
            </div>
          )}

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

          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => {
                setActiveTag("");
                onSearch(searchQuery, "");
              }}
              className={cn(
                "rounded-md border px-2 py-1 text-[10px] font-medium transition-colors cursor-pointer",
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
                onClick={() => {
                  const next = activeTag === tag ? "" : tag;
                  setActiveTag(next);
                  onSearch(searchQuery, next);
                }}
                className={cn(
                  "rounded-md border px-2 py-1 text-[10px] font-medium transition-colors cursor-pointer",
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

        {/* Scrollable Note List */}
        <div className="flex-1 overflow-y-auto custom-scrollbar divide-y divide-border-subtle">
          {isLoading && notes.length === 0 ? (
            <div className="space-y-3 p-3.5">
              {[0, 1, 2, 3].map((i) => (
                <div
                  key={i}
                  className="animate-skeleton space-y-2 rounded-md p-2.5"
                >
                  <div className="h-3 w-16 rounded bg-white/[0.06]" />
                  <div className="h-3 w-full rounded bg-white/[0.04]" />
                  <div className="h-3 w-3/4 rounded bg-white/[0.04]" />
                </div>
              ))}
            </div>
          ) : notes.length === 0 ? (
            searchQuery.trim() || activeTag ? (
              <div className="px-4 py-8 text-center">
                <p className="text-xs font-medium text-text-secondary">
                  No matching notes
                </p>
                <p className="mt-1 text-[11px] text-text-tertiary">
                  Try clearing your search or tag filter.
                </p>
              </div>
            ) : null
          ) : (
            notes.map((note) => {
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
                    onClick={() => setActiveNoteId(note.id)}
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
                  <input
                    type="checkbox"
                    checked={isSelected}
                    onChange={() => toggleSelect(note.id)}
                    aria-label="Select note for export"
                    title="Select for export"
                    className={cn(
                      "mt-0.5 h-3.5 w-3.5 shrink-0 cursor-pointer accent-accent transition-opacity",
                      isSelected
                        ? "opacity-100"
                        : "opacity-0 group-hover:opacity-100 focus:opacity-100",
                    )}
                  />
                </div>
              );
            })
          )}
        </div>

        {/* Footer: Pagination + Export */}
        <div className="mt-auto shrink-0 space-y-2 border-t border-border-subtle px-3.5 py-2.5">
          {pagination.totalPages > 1 && (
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

          {notes.length > 0 && (
            <div className="flex items-center gap-1.5">
              <Button
                type="button"
                variant="secondary"
                size="sm"
                className="h-7 flex-1 gap-1.5 text-[11px]"
                onClick={() => handleExport("markdown")}
                disabled={isExporting}
                title={
                  selectedNotes.size > 0
                    ? `Export ${selectedNotes.size} selected as Markdown`
                    : "Export all as Markdown"
                }
              >
                <FileDown className="h-3 w-3" />
                <span>
                  {selectedNotes.size > 0
                    ? `MD (${selectedNotes.size})`
                    : "Markdown"}
                </span>
              </Button>
              <Button
                type="button"
                variant="secondary"
                size="sm"
                className="h-7 flex-1 gap-1.5 text-[11px]"
                onClick={() => handleExport("pdf")}
                disabled={isExporting}
                title={
                  selectedNotes.size > 0
                    ? `Export ${selectedNotes.size} selected as PDF`
                    : "Export all as PDF"
                }
              >
                <Download className="h-3 w-3" />
                <span>
                  {selectedNotes.size > 0
                    ? `PDF (${selectedNotes.size})`
                    : "PDF"}
                </span>
              </Button>
            </div>
          )}
        </div>
      </aside>

      {/* Full-Height Full-Width Borderless Reading Pane */}
      <div className="h-full min-h-0 min-w-0 flex-1 overflow-y-auto custom-scrollbar">
        {activeNote ? (
          <div className="mx-auto w-full max-w-3xl space-y-6 px-7 py-6 sm:px-10 sm:py-7">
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
                  onClick={() => setNotePendingDelete(activeNote.id)}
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
              {notes.length === 0
                ? "Your saved notes appear here"
                : "No note selected"}
            </p>
            <p className="mt-1 text-xs text-text-tertiary">
              {notes.length === 0
                ? "Click Save note on any Copilot answer to keep it for review or export."
                : "Select a note on the left to read, copy, or export."}
            </p>
          </div>
        )}
      </div>

      <Modal
        isOpen={notePendingDelete !== null}
        onClose={() => setNotePendingDelete(null)}
        title="Delete note?"
      >
        <p className="text-xs leading-relaxed text-text-secondary">
          {isCloudSyncEnabled
            ? "This permanently removes the saved note from your account."
            : "This permanently removes the saved note from this device."}
        </p>
        <div className="mt-5 flex justify-end gap-2">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => setNotePendingDelete(null)}
          >
            Cancel
          </Button>
          <Button
            type="button"
            variant="destructive"
            size="sm"
            onClick={() => {
              if (notePendingDelete) {
                setSelectedNotes((prev) => {
                  if (!prev.has(notePendingDelete)) return prev;
                  const next = new Set(prev);
                  next.delete(notePendingDelete);
                  return next;
                });
                onDelete(notePendingDelete);
              }
              setNotePendingDelete(null);
            }}
          >
            Delete
          </Button>
        </div>
      </Modal>
    </div>
  );
}
