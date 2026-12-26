"use client";

/**
 * Shared interview context (notes, resume, JD) for the full Copilot and
 * CompactCopilot surfaces. Lifting this above the compact ↔ full boundary
 * keeps draft fields intact when toggling modes without re-fetching.
 */

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { trackAnalyticsEvent } from "@/lib/analytics";
import {
  asAppSessionUser,
  authClient,
  isApprovedSessionUser,
} from "@/lib/auth-client";
import { onLogout } from "@/lib/auth-events";
import { humanizeError } from "@/lib/api-errors";
import {
  APP_SESSION_KEYS,
  readAppSession,
  writeAppSession,
} from "@/lib/app-session-storage";
import { ricFetch } from "@/lib/ric-fetch";
import type { UserInterviewContext } from "@/lib/types";

interface InterviewContextFields {
  interviewNotes?: string | null;
  resumeText?: string | null;
  resumeFileName?: string | null;
  jobDescription?: string | null;
}

const EMPTY: UserInterviewContext = {
  interviewNotes: null,
  resumeText: null,
  resumeFileName: null,
  jobDescription: null,
  updatedAt: null,
};

type InterviewContextValue = {
  context: UserInterviewContext;
  interviewNotes: string;
  resumeText: string | null;
  resumeFileName: string | null;
  jobDescription: string;
  setInterviewNotes: (value: string) => void;
  setJobDescription: (value: string) => void;
  setResumeParsed: (text: string, fileName: string) => void;
  clearResume: () => void;
  isLoading: boolean;
  isSaving: boolean;
  isHydrated: boolean;
  error: string | null;
  fetchContext: () => Promise<void>;
  saveContext: () => Promise<boolean>;
  updateContext: (fields: InterviewContextFields) => Promise<boolean>;
};

const InterviewContext = createContext<InterviewContextValue | null>(null);

interface DraftFields {
  interviewNotes: string;
  resumeText: string | null;
  resumeFileName: string | null;
  jobDescription: string;
}

const EMPTY_DRAFT: DraftFields = {
  interviewNotes: "",
  resumeText: null,
  resumeFileName: null,
  jobDescription: "",
};

function buildContextSnapshot(fields: DraftFields): string {
  return JSON.stringify({
    interviewNotes: fields.interviewNotes.trim(),
    resumeText: fields.resumeText,
    resumeFileName: fields.resumeFileName,
    jobDescription: fields.jobDescription.trim(),
  });
}

function hasDraftContent(fields: DraftFields): boolean {
  return Boolean(
    fields.interviewNotes.trim() ||
      fields.resumeText?.trim() ||
      fields.resumeFileName?.trim() ||
      fields.jobDescription.trim(),
  );
}

function applyServerContext(
  server: UserInterviewContext,
  setters: {
    setContext: (c: UserInterviewContext) => void;
    setInterviewNotes: (v: string) => void;
    setResumeText: (v: string | null) => void;
    setResumeFileName: (v: string | null) => void;
    setJobDescription: (v: string) => void;
  },
) {
  setters.setContext(server);
  setters.setInterviewNotes(server.interviewNotes ?? "");
  setters.setResumeText(server.resumeText);
  setters.setResumeFileName(server.resumeFileName);
  setters.setJobDescription(server.jobDescription ?? "");
}

export function InterviewContextProvider({
  children,
}: {
  children: ReactNode;
}) {
  const { data: session } = authClient.useSession();
  const [context, setContext] = useState<UserInterviewContext>(EMPTY);
  const [interviewNotes, setInterviewNotesState] = useState("");
  const [resumeText, setResumeText] = useState<string | null>(null);
  const [resumeFileName, setResumeFileName] = useState<string | null>(null);
  const [jobDescription, setJobDescriptionState] = useState("");
  const [isLoading, setIsLoading] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [isHydrated, setIsHydrated] = useState(false);
  const [isLocalDraftReady, setIsLocalDraftReady] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const lastSavedSnapshotRef = useRef<string | null>(null);
  const hasDirtyLocalDraftRef = useRef(false);
  const draftFieldsRef = useRef<DraftFields>(EMPTY_DRAFT);

  const extendedUser = asAppSessionUser(session?.user);
  const isApprovedUser = isApprovedSessionUser(session?.user);

  const resetLocalState = useCallback(() => {
    abortRef.current?.abort();
    lastSavedSnapshotRef.current = null;
    hasDirtyLocalDraftRef.current = false;
    draftFieldsRef.current = EMPTY_DRAFT;
    setContext(EMPTY);
    setInterviewNotesState("");
    setResumeText(null);
    setResumeFileName(null);
    setJobDescriptionState("");
    setIsHydrated(false);
    setIsLocalDraftReady(false);
    setError(null);
    writeAppSession(APP_SESSION_KEYS.interviewDraft, "");
  }, []);

  useEffect(() => {
    return onLogout(() => resetLocalState());
  }, [resetLocalState]);

  const fieldsSnapshot = useCallback(
    () =>
      buildContextSnapshot({
        interviewNotes,
        resumeText,
        resumeFileName,
        jobDescription,
      }),
    [interviewNotes, resumeText, resumeFileName, jobDescription],
  );

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
    };
  }, []);

  const syncDraftFromServer = useCallback((server: UserInterviewContext) => {
    draftFieldsRef.current = {
      interviewNotes: server.interviewNotes ?? "",
      resumeText: server.resumeText ?? null,
      resumeFileName: server.resumeFileName ?? null,
      jobDescription: server.jobDescription ?? "",
    };
    applyServerContext(server, {
      setContext,
      setInterviewNotes: setInterviewNotesState,
      setResumeText,
      setResumeFileName,
      setJobDescription: setJobDescriptionState,
    });
  }, []);

  const fetchContext = useCallback(async () => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setIsLoading(true);
    setError(null);
    try {
      const res = await ricFetch("/api/interview-context", {
        signal: controller.signal,
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = (await res.json()) as { context: UserInterviewContext };
      const serverContext = data.context ?? EMPTY;
      const serverSnapshot = buildContextSnapshot({
        interviewNotes: serverContext.interviewNotes ?? "",
        resumeText: serverContext.resumeText ?? null,
        resumeFileName: serverContext.resumeFileName ?? null,
        jobDescription: serverContext.jobDescription ?? "",
      });
      setContext(serverContext);
      lastSavedSnapshotRef.current = serverSnapshot;

      if (!hasDirtyLocalDraftRef.current) {
        syncDraftFromServer(serverContext);
      } else if (
        buildContextSnapshot(draftFieldsRef.current) === serverSnapshot
      ) {
        hasDirtyLocalDraftRef.current = false;
      }

      setIsHydrated(true);
    } catch (err: unknown) {
      if (err instanceof Error && err.name === "AbortError") return;
      setError(humanizeError(err));
    } finally {
      if (abortRef.current === controller) {
        setIsLoading(false);
      }
    }
  }, [syncDraftFromServer]);

  useEffect(() => {
    if (!isApprovedUser || !isLocalDraftReady) return;
    try {
      writeAppSession(
        APP_SESSION_KEYS.interviewDraft,
        JSON.stringify({
          interviewNotes,
          resumeText,
          resumeFileName,
          jobDescription,
        }),
      );
    } catch {
      /* non-fatal */
    }
  }, [
    interviewNotes,
    resumeText,
    resumeFileName,
    jobDescription,
    isApprovedUser,
    isLocalDraftReady,
  ]);

  useEffect(() => {
    if (isApprovedUser) {
      const restored: DraftFields = { ...EMPTY_DRAFT };
      const raw = readAppSession(APP_SESSION_KEYS.interviewDraft);
      if (raw) {
        try {
          const draft = JSON.parse(raw) as InterviewContextFields;
          if (typeof draft.interviewNotes === "string") {
            restored.interviewNotes = draft.interviewNotes;
          }
          if (draft.resumeText !== undefined) {
            restored.resumeText = draft.resumeText;
          }
          if (draft.resumeFileName !== undefined) {
            restored.resumeFileName = draft.resumeFileName;
          }
          if (typeof draft.jobDescription === "string") {
            restored.jobDescription = draft.jobDescription;
          }
        } catch {
          /* ignore corrupt draft */
        }
      }
      draftFieldsRef.current = restored;
      hasDirtyLocalDraftRef.current = hasDraftContent(restored);
      setInterviewNotesState(restored.interviewNotes);
      setResumeText(restored.resumeText);
      setResumeFileName(restored.resumeFileName);
      setJobDescriptionState(restored.jobDescription);
      setIsLocalDraftReady(true);
      setIsHydrated(false);
      void fetchContext();
    } else {
      resetLocalState();
    }
  }, [extendedUser?.id, isApprovedUser, fetchContext, resetLocalState]);

  const updateContext = useCallback(
    async (fields: InterviewContextFields): Promise<boolean> => {
      setIsSaving(true);
      setError(null);
      try {
        const res = await ricFetch("/api/interview-context", {
          method: "PATCH",
          body: JSON.stringify(fields),
        });
        if (!res.ok) {
          let msg = `HTTP ${res.status}`;
          try {
            const data = (await res.json()) as { error?: string };
            if (data?.error) msg = data.error;
          } catch {
            /* ignore */
          }
          throw new Error(msg);
        }
        const data = (await res.json()) as { context: UserInterviewContext };
        if (data.context) {
          setContext(data.context);
          const savedSnapshot = buildContextSnapshot({
            interviewNotes: fields.interviewNotes ?? "",
            resumeText: fields.resumeText ?? null,
            resumeFileName: fields.resumeFileName ?? null,
            jobDescription: fields.jobDescription ?? "",
          });
          lastSavedSnapshotRef.current = savedSnapshot;
          if (buildContextSnapshot(draftFieldsRef.current) === savedSnapshot) {
            hasDirtyLocalDraftRef.current = false;
          }
        } else {
          hasDirtyLocalDraftRef.current = false;
          await fetchContext();
        }
        setIsHydrated(true);
        trackAnalyticsEvent("interview_context_updated", {
          has_resume: Boolean(data.context?.resumeText?.trim()),
          has_jd: Boolean(data.context?.jobDescription?.trim()),
          has_notes: Boolean(data.context?.interviewNotes?.trim()),
        });
        return true;
      } catch (err: unknown) {
        setError(humanizeError(err));
        return false;
      } finally {
        setIsSaving(false);
      }
    },
    [fetchContext],
  );

  const saveContext = useCallback(async () => {
    if (!isApprovedUser || (!isHydrated && !hasDirtyLocalDraftRef.current)) {
      return false;
    }
    if (fieldsSnapshot() === lastSavedSnapshotRef.current) return true;
    return updateContext({
      interviewNotes: interviewNotes.trim() || null,
      resumeText,
      resumeFileName,
      jobDescription: jobDescription.trim() || null,
    });
  }, [
    isApprovedUser,
    isHydrated,
    fieldsSnapshot,
    updateContext,
    interviewNotes,
    resumeText,
    resumeFileName,
    jobDescription,
  ]);

  // Debounced server sync — drafts already persist to sessionStorage on change.
  useEffect(() => {
    if (
      !isApprovedUser ||
      (!isHydrated && !hasDirtyLocalDraftRef.current) ||
      isLoading
    ) {
      return;
    }

    const snapshot = fieldsSnapshot();
    if (snapshot === lastSavedSnapshotRef.current) return;

    const timer = window.setTimeout(() => {
      void saveContext();
    }, 900);

    return () => window.clearTimeout(timer);
  }, [
    fieldsSnapshot,
    isHydrated,
    isLoading,
    saveContext,
    isApprovedUser,
  ]);

  const setInterviewNotes = useCallback((value: string) => {
    hasDirtyLocalDraftRef.current = true;
    draftFieldsRef.current = {
      ...draftFieldsRef.current,
      interviewNotes: value,
    };
    setInterviewNotesState(value);
  }, []);

  const setJobDescription = useCallback((value: string) => {
    hasDirtyLocalDraftRef.current = true;
    draftFieldsRef.current = {
      ...draftFieldsRef.current,
      jobDescription: value,
    };
    setJobDescriptionState(value);
  }, []);

  const setResumeParsed = useCallback((text: string, fileName: string) => {
    hasDirtyLocalDraftRef.current = true;
    draftFieldsRef.current = {
      ...draftFieldsRef.current,
      resumeText: text,
      resumeFileName: fileName,
    };
    setResumeText(text);
    setResumeFileName(fileName);
  }, []);

  const clearResume = useCallback(() => {
    hasDirtyLocalDraftRef.current = true;
    draftFieldsRef.current = {
      ...draftFieldsRef.current,
      resumeText: null,
      resumeFileName: null,
    };
    setResumeText(null);
    setResumeFileName(null);
  }, []);

  const value = useMemo<InterviewContextValue>(
    () => ({
      context,
      interviewNotes,
      resumeText,
      resumeFileName,
      jobDescription,
      setInterviewNotes,
      setJobDescription,
      setResumeParsed,
      clearResume,
      isLoading,
      isSaving,
      isHydrated,
      error,
      fetchContext,
      saveContext,
      updateContext,
    }),
    [
      context,
      interviewNotes,
      resumeText,
      resumeFileName,
      jobDescription,
      setInterviewNotes,
      setJobDescription,
      setResumeParsed,
      clearResume,
      isLoading,
      isSaving,
      isHydrated,
      error,
      fetchContext,
      saveContext,
      updateContext,
    ],
  );

  return (
    <InterviewContext.Provider value={value}>
      {children}
    </InterviewContext.Provider>
  );
}

export function useInterviewContext() {
  const ctx = useContext(InterviewContext);
  if (!ctx) {
    throw new Error(
      "useInterviewContext must be used within InterviewContextProvider",
    );
  }
  return ctx;
}
