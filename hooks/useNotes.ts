"use client";

import { useState, useCallback, useEffect, useRef } from "react";
import { trackAnalyticsEvent } from "@/lib/analytics";
import { humanizeError } from "@/lib/api-errors";
import { authClient, isApprovedSessionUser } from "@/lib/auth-client";
import {
  createLocalNote,
  deleteLocalNote,
  listLocalNotes,
} from "@/lib/local-notes";
import { ricFetch } from "@/lib/ric-fetch";
import type { SavedNote, NotesResponse, PaginationInfo } from "@/lib/types";

interface UseNotesOptions {
  initialLimit?: number;
}

export function useNotes({ initialLimit = 10 }: UseNotesOptions = {}) {
  const { data: session } = authClient.useSession();
  const cloudEnabled = isApprovedSessionUser(session?.user);
  const [notes, setNotes] = useState<SavedNote[]>([]);
  const [pagination, setPagination] = useState<PaginationInfo>({
    page: 1,
    limit: initialLimit,
    total: 0,
    totalPages: 0,
  });
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  // Cancel any in-flight list fetch if the consumer unmounts so we don't
  // setState on a dead component.
  useEffect(() => {
    return () => {
      abortRef.current?.abort();
    };
  }, []);
  const paginationRef = useRef(pagination);
  paginationRef.current = pagination;
  const listFiltersRef = useRef<{ search: string; tag: string }>({
    search: "",
    tag: "",
  });

  const fetchNotes = useCallback(
    async (page = 1, search?: string, tag?: string) => {
      if (search !== undefined) {
        listFiltersRef.current.search = search;
      }
      if (tag !== undefined) {
        listFiltersRef.current.tag = tag;
      }
      const { search: q, tag: t } = listFiltersRef.current;

      abortRef.current?.abort();

      if (!cloudEnabled) {
        setError(null);
        setIsLoading(false);
        const localData = listLocalNotes(page, initialLimit, q, t);
        setNotes(localData.notes);
        setPagination(localData.pagination);
        return;
      }

      const controller = new AbortController();
      abortRef.current = controller;

      setIsLoading(true);
      setError(null);

      const params = new URLSearchParams({
        page: String(page),
        limit: String(initialLimit),
      });
      if (q) params.set("q", q);
      if (t) params.set("tag", t);

      try {
        const res = await ricFetch(`/api/notes?${params.toString()}`, {
          signal: controller.signal,
        });

        if (!res.ok) throw new Error(`HTTP ${res.status}`);

        const data = (await res.json()) as NotesResponse;
        setNotes(data.notes);
        setPagination(data.pagination);
      } catch (err: unknown) {
        if (err instanceof Error && err.name === "AbortError") return;
        setError(humanizeError(err));
      } finally {
        if (abortRef.current === controller) {
          setIsLoading(false);
        }
      }
    },
    [cloudEnabled, initialLimit],
  );

  const createNote = useCallback(
    async (content: string, tag: string) => {
      setError(null);
      if (!cloudEnabled) {
        const note = createLocalNote(content, tag);
        const { search: q, tag: activeTag } = listFiltersRef.current;
        const localData = listLocalNotes(1, initialLimit, q, activeTag);
        setNotes(localData.notes);
        setPagination(localData.pagination);
        trackAnalyticsEvent("note_created", {
          tag,
          content_length: content.length,
          storage: "local",
        });
        return note;
      }

      try {
        const res = await ricFetch("/api/notes", {
          method: "POST",
          body: JSON.stringify({ content, tag }),
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = (await res.json()) as { note: SavedNote };
        const { search: q, tag: activeTag } = listFiltersRef.current;
        const matchesFilter =
          (!activeTag || activeTag === data.note.tag) &&
          (!q || data.note.content.toLowerCase().includes(q.toLowerCase()));
        if (matchesFilter && paginationRef.current.page === 1) {
          setNotes((prev) =>
            [data.note, ...prev].slice(0, Math.max(1, initialLimit)),
          );
          setPagination((p) => {
            const nextTotal = p.total + 1;
            return {
              ...p,
              total: nextTotal,
              totalPages: Math.max(
                1,
                Math.ceil(nextTotal / Math.max(1, p.limit)),
              ),
            };
          });
        } else if (matchesFilter) {
          void fetchNotes(1);
        }
        trackAnalyticsEvent("note_created", {
          tag,
          content_length: content.length,
          storage: "cloud",
        });
        return data.note;
      } catch (err: unknown) {
        setError(humanizeError(err));
        return null;
      }
    },
    [cloudEnabled, fetchNotes, initialLimit],
  );

  const deleteNote = useCallback(
    async (noteId: string) => {
      setError(null);
      if (!cloudEnabled) {
        deleteLocalNote(noteId);
        const { search: q, tag: activeTag } = listFiltersRef.current;
        const curPage = paginationRef.current.page;
        const localData = listLocalNotes(curPage, initialLimit, q, activeTag);
        setNotes(localData.notes);
        setPagination(localData.pagination);
        trackAnalyticsEvent("note_deleted", { storage: "local" });
        return;
      }

      try {
        const res = await ricFetch(`/api/notes/${encodeURIComponent(noteId)}`, {
          method: "DELETE",
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const curPage = paginationRef.current.page;
        let remainingOnPage = 0;
        setNotes((prev) => {
          const next = prev.filter((n) => n.id !== noteId);
          remainingOnPage = next.length;
          return next;
        });
        setPagination((p) => {
          const nextTotal = Math.max(0, p.total - 1);
          return {
            ...p,
            total: nextTotal,
            totalPages:
              nextTotal === 0
                ? 0
                : Math.max(1, Math.ceil(nextTotal / Math.max(1, p.limit))),
          };
        });
        if (remainingOnPage === 0 && curPage > 1) {
          void fetchNotes(curPage - 1);
        }
        trackAnalyticsEvent("note_deleted", { storage: "cloud" });
      } catch (err: unknown) {
        setError(humanizeError(err));
      }
    },
    [cloudEnabled, fetchNotes, initialLimit],
  );

  return {
    notes,
    pagination,
    isLoading,
    error,
    fetchNotes,
    createNote,
    deleteNote,
  };
}
