"use client";

/**
 * Shared cloud-synced multi-profile interview context (name, company, stage,
 * notes, resume, JD) for the full Copilot and CompactCopilot surfaces.
 * Lifting this above the compact ↔ full boundary keeps draft fields and
 * active profile selection intact when toggling modes without re-fetching.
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
import { humanizeError } from "@/lib/api-errors";
import {
  APP_SESSION_KEYS,
  readAppSession,
  writeAppSession,
} from "@/lib/app-session-storage";
import {
  asAppSessionUser,
  authClient,
  isApprovedSessionUser,
} from "@/lib/auth-client";
import { onLogout } from "@/lib/auth-events";
import { ricFetch } from "@/lib/ric-fetch";
import {
  createDebouncedDraftWriter,
  DRAFT_PERSIST_DEBOUNCE_MS,
  type DebouncedDraftWriter,
} from "@/lib/session-persist";
import {
  type InterviewProfile,
  MAX_INTERVIEW_PROFILES,
  MAX_SUPPORTING_DOC_CHARS,
  MAX_SUPPORTING_DOC_TITLE_CHARS,
  MAX_SUPPORTING_DOCS,
  MAX_SUPPORTING_DOCS_TOTAL_CHARS,
  SUPPORTING_DOC_CATEGORIES,
  type SupportingDocCategory,
  type SupportingDocument,
  type UserInterviewContext,
} from "@/lib/types";

interface InterviewContextFields {
  activeProfileId?: string | null;
  name?: string;
  company?: string | null;
  stage?: string | null;
  interviewNotes?: string | null;
  resumeText?: string | null;
  resumeFileName?: string | null;
  jobDescription?: string | null;
  supportingDocs?: SupportingDocument[];
}

export interface CreateInterviewProfileInput extends InterviewContextFields {
  isActive?: boolean;
}

const DEFAULT_PROFILE_NAME = "Default Profile";
const UNTITLED_PROFILE_NAME = "Untitled Profile";
const MAX_PROFILE_NAME_CHARS = 120;
const SUPPORTING_CATEGORY_SET = new Set<string>(SUPPORTING_DOC_CATEGORIES);

function generateSupportingDocId(): string {
  if (
    typeof crypto !== "undefined" &&
    typeof crypto.randomUUID === "function"
  ) {
    return crypto.randomUUID();
  }
  return `doc-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function normalizeSupportingDocs(input: unknown): SupportingDocument[] {
  if (!Array.isArray(input)) return [];
  const result: SupportingDocument[] = [];
  const seenIds = new Set<string>();
  let totalChars = 0;

  for (const raw of input) {
    if (result.length >= MAX_SUPPORTING_DOCS) break;
    if (!raw || typeof raw !== "object") continue;
    const item = raw as Record<string, unknown>;
    const fileName =
      typeof item.fileName === "string" ? item.fileName.trim() : "";
    const content =
      typeof item.content === "string"
        ? item.content.slice(0, MAX_SUPPORTING_DOC_CHARS)
        : "";
    if (!fileName || !content) continue;

    const remaining = MAX_SUPPORTING_DOCS_TOTAL_CHARS - totalChars;
    if (remaining <= 0) break;
    const boundedContent = content.slice(0, remaining);
    if (!boundedContent) break;

    const rawId = typeof item.id === "string" ? item.id.trim() : "";
    const id = rawId && !seenIds.has(rawId) ? rawId : generateSupportingDocId();
    seenIds.add(id);

    const rawTitle = typeof item.title === "string" ? item.title.trim() : "";
    const title = (rawTitle || fileName).slice(
      0,
      MAX_SUPPORTING_DOC_TITLE_CHARS,
    );
    const category: SupportingDocCategory =
      typeof item.category === "string" &&
      SUPPORTING_CATEGORY_SET.has(item.category)
        ? (item.category as SupportingDocCategory)
        : "Other";

    result.push({
      id,
      title,
      fileName: fileName.slice(0, 255),
      category,
      content: boundedContent,
      enabled: item.enabled !== false,
    });
    totalChars += boundedContent.length;
  }

  return result;
}

function prepareSupportingDocsForSave(
  docs: SupportingDocument[],
): SupportingDocument[] {
  return docs.slice(0, MAX_SUPPORTING_DOCS).map((doc) => ({
    ...doc,
    title: (
      doc.title.trim() ||
      doc.fileName.trim() ||
      "Untitled material"
    ).slice(0, MAX_SUPPORTING_DOC_TITLE_CHARS),
    fileName: doc.fileName.trim().slice(0, 255) || "material.txt",
    content: doc.content.slice(0, MAX_SUPPORTING_DOC_CHARS),
  }));
}

interface DraftFields {
  activeProfileId: string | null;
  name: string;
  company: string;
  stage: string;
  interviewNotes: string;
  resumeText: string | null;
  resumeFileName: string | null;
  jobDescription: string;
  supportingDocs: SupportingDocument[];
}

const EMPTY_DRAFT: DraftFields = {
  activeProfileId: null,
  name: DEFAULT_PROFILE_NAME,
  company: "",
  stage: "",
  interviewNotes: "",
  resumeText: null,
  resumeFileName: null,
  jobDescription: "",
  supportingDocs: [],
};

function hasDraftContent(fields: DraftFields): boolean {
  return Boolean(
    fields.interviewNotes.trim() ||
      fields.jobDescription.trim() ||
      fields.resumeText?.trim() ||
      fields.resumeFileName ||
      fields.supportingDocs.length > 0 ||
      fields.company.trim() ||
      fields.stage.trim() ||
      (fields.name.trim() && fields.name.trim() !== DEFAULT_PROFILE_NAME),
  );
}

const EMPTY: UserInterviewContext = {
  interviewNotes: null,
  resumeText: null,
  resumeFileName: null,
  jobDescription: null,
  supportingDocs: [],
  updatedAt: null,
};

type InterviewContextValue = {
  context: UserInterviewContext;
  profiles: InterviewProfile[];
  activeProfile: InterviewProfile | null;
  activeProfileId: string | null;
  profileName: string;
  company: string;
  stage: string;
  interviewNotes: string;
  resumeText: string | null;
  resumeFileName: string | null;
  jobDescription: string;
  supportingDocs: SupportingDocument[];
  setProfileName: (value: string) => void;
  setCompany: (value: string) => void;
  setStage: (value: string) => void;
  setInterviewNotes: (value: string) => void;
  setJobDescription: (value: string) => void;
  setResumeParsed: (text: string, fileName: string) => void;
  clearResume: () => void;
  addSupportingDoc: (
    doc: Omit<SupportingDocument, "id"> & { id?: string },
  ) => SupportingDocument | null;
  updateSupportingDoc: (
    id: string,
    patch: Partial<Pick<SupportingDocument, "title" | "category" | "enabled">>,
  ) => void;
  toggleSupportingDoc: (id: string) => void;
  removeSupportingDoc: (id: string) => void;
  isLoading: boolean;
  isSaving: boolean;
  isSwitchingProfile: boolean;
  isHydrated: boolean;
  isSynced: boolean;
  maxProfiles: number;
  error: string | null;
  clearError: () => void;
  fetchContext: () => Promise<void>;
  saveContext: () => Promise<boolean>;
  updateContext: (fields: InterviewContextFields) => Promise<boolean>;
  selectProfile: (profileId: string) => Promise<boolean>;
  createProfile: (
    input?: CreateInterviewProfileInput,
  ) => Promise<InterviewProfile | null>;
  duplicateProfile: (profileId?: string) => Promise<InterviewProfile | null>;
  deleteProfile: (profileId: string) => Promise<boolean>;
};

const InterviewContext = createContext<InterviewContextValue | null>(null);

function toLegacyContext(
  profile: InterviewProfile | null,
): UserInterviewContext {
  if (!profile) return EMPTY;
  return {
    interviewNotes: profile.interviewNotes,
    resumeText: profile.resumeText,
    resumeFileName: profile.resumeFileName,
    jobDescription: profile.jobDescription,
    supportingDocs: normalizeSupportingDocs(profile.supportingDocs),
    updatedAt: profile.updatedAt,
  };
}

function buildSnapshot(fields: {
  profileId: string | null;
  name: string;
  company: string;
  stage: string;
  interviewNotes: string;
  resumeText: string | null;
  resumeFileName: string | null;
  jobDescription: string;
  supportingDocs: SupportingDocument[];
}): string {
  return JSON.stringify({
    profileId: fields.profileId,
    name: fields.name.trim(),
    company: fields.company.trim(),
    stage: fields.stage.trim(),
    interviewNotes: fields.interviewNotes.trim(),
    resumeText: fields.resumeText,
    resumeFileName: fields.resumeFileName,
    jobDescription: fields.jobDescription.trim(),
    supportingDocs: prepareSupportingDocsForSave(fields.supportingDocs),
  });
}

async function readErrorMessage(res: Response): Promise<string> {
  let msg = `HTTP ${res.status}`;
  try {
    const data = (await res.json()) as { error?: string };
    if (data?.error) msg = data.error;
  } catch {
    /* ignore */
  }
  return msg;
}

export function InterviewContextProvider({
  children,
}: {
  children: ReactNode;
}) {
  const { data: session } = authClient.useSession();
  const [profiles, setProfiles] = useState<InterviewProfile[]>([]);
  const [activeProfileId, setActiveProfileId] = useState<string | null>(null);
  const [context, setContext] = useState<UserInterviewContext>(EMPTY);
  const [profileName, setProfileNameState] = useState(DEFAULT_PROFILE_NAME);
  const [company, setCompanyState] = useState("");
  const [stage, setStageState] = useState("");
  const [interviewNotes, setInterviewNotesState] = useState("");
  const [resumeText, setResumeText] = useState<string | null>(null);
  const [resumeFileName, setResumeFileName] = useState<string | null>(null);
  const [jobDescription, setJobDescriptionState] = useState("");
  const [supportingDocs, setSupportingDocsState] = useState<
    SupportingDocument[]
  >([]);
  const [isLoading, setIsLoading] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [isSwitchingProfile, setIsSwitchingProfile] = useState(false);
  const [isHydrated, setIsHydrated] = useState(false);
  const [isLocalDraftReady, setIsLocalDraftReady] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const abortRef = useRef<AbortController | null>(null);
  const debounceTimerRef = useRef<number | null>(null);
  const lastSavedSnapshotRef = useRef<string | null>(null);
  const hasDirtyLocalDraftRef = useRef(false);
  const draftFieldsRef = useRef<DraftFields>({ ...EMPTY_DRAFT });
  const draftWriterRef =
    useRef<DebouncedDraftWriter<InterviewContextFields> | null>(null);
  if (!draftWriterRef.current) {
    draftWriterRef.current = createDebouncedDraftWriter<InterviewContextFields>(
      {
        delayMs: DRAFT_PERSIST_DEBOUNCE_MS,
        write: (payload) =>
          writeAppSession(APP_SESSION_KEYS.interviewDraft, payload),
      },
    );
  }

  const extendedUser = asAppSessionUser(session?.user);
  const isApprovedUser = isApprovedSessionUser(session?.user);

  const activeProfile = useMemo(
    () =>
      profiles.find((p) => p.id === activeProfileId) ??
      profiles.find((p) => p.isActive) ??
      profiles[0] ??
      null,
    [profiles, activeProfileId],
  );

  const clearDebounceTimer = useCallback(() => {
    if (debounceTimerRef.current !== null) {
      window.clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }
  }, []);

  const applyActiveProfile = useCallback((profile: InterviewProfile | null) => {
    const nextId = profile?.id ?? null;
    const nextName = profile?.name ?? DEFAULT_PROFILE_NAME;
    const nextCompany = profile?.company ?? "";
    const nextStage = profile?.stage ?? "";
    const nextNotes = profile?.interviewNotes ?? "";
    const nextResumeText = profile?.resumeText ?? null;
    const nextResumeFileName = profile?.resumeFileName ?? null;
    const nextJd = profile?.jobDescription ?? "";
    const nextSupportingDocs = normalizeSupportingDocs(profile?.supportingDocs);

    draftFieldsRef.current = {
      activeProfileId: nextId,
      name: nextName,
      company: nextCompany,
      stage: nextStage,
      interviewNotes: nextNotes,
      resumeText: nextResumeText,
      resumeFileName: nextResumeFileName,
      jobDescription: nextJd,
      supportingDocs: nextSupportingDocs,
    };
    hasDirtyLocalDraftRef.current = false;

    setActiveProfileId(nextId);
    setContext(toLegacyContext(profile));
    setProfileNameState(nextName);
    setCompanyState(nextCompany);
    setStageState(nextStage);
    setInterviewNotesState(nextNotes);
    setResumeText(nextResumeText);
    setResumeFileName(nextResumeFileName);
    setJobDescriptionState(nextJd);
    setSupportingDocsState(nextSupportingDocs);

    lastSavedSnapshotRef.current = buildSnapshot({
      profileId: nextId,
      name: nextName,
      company: nextCompany,
      stage: nextStage,
      interviewNotes: nextNotes,
      resumeText: nextResumeText,
      resumeFileName: nextResumeFileName,
      jobDescription: nextJd,
      supportingDocs: nextSupportingDocs,
    });
  }, []);

  const resetLocalState = useCallback(() => {
    abortRef.current?.abort();
    clearDebounceTimer();
    lastSavedSnapshotRef.current = null;
    hasDirtyLocalDraftRef.current = false;
    draftFieldsRef.current = { ...EMPTY_DRAFT, supportingDocs: [] };
    draftWriterRef.current?.cancel();
    setProfiles([]);
    setActiveProfileId(null);
    setContext(EMPTY);
    setProfileNameState(DEFAULT_PROFILE_NAME);
    setCompanyState("");
    setStageState("");
    setInterviewNotesState("");
    setResumeText(null);
    setResumeFileName(null);
    setJobDescriptionState("");
    setSupportingDocsState([]);
    setIsHydrated(false);
    setIsLocalDraftReady(false);
    setIsSwitchingProfile(false);
    setError(null);
    writeAppSession(APP_SESSION_KEYS.interviewDraft, "");
  }, [clearDebounceTimer]);

  useEffect(() => {
    return onLogout(() => resetLocalState());
  }, [resetLocalState]);

  const currentSnapshot = useMemo(
    () =>
      buildSnapshot({
        profileId: activeProfileId,
        name: profileName,
        company,
        stage,
        interviewNotes,
        resumeText,
        resumeFileName,
        jobDescription,
        supportingDocs,
      }),
    [
      activeProfileId,
      profileName,
      company,
      stage,
      interviewNotes,
      resumeText,
      resumeFileName,
      jobDescription,
      supportingDocs,
    ],
  );

  const isSynced =
    isHydrated &&
    !isSaving &&
    !isSwitchingProfile &&
    lastSavedSnapshotRef.current !== null &&
    currentSnapshot === lastSavedSnapshotRef.current;

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
      clearDebounceTimer();
    };
  }, [clearDebounceTimer]);

  const fetchContext = useCallback(async () => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setIsLoading(true);
    setError(null);
    try {
      const res = await ricFetch("/api/interview-profiles", {
        signal: controller.signal,
      });
      if (!res.ok) throw new Error(await readErrorMessage(res));
      const data = (await res.json()) as {
        profiles: InterviewProfile[];
        activeProfileId: string | null;
      };
      const serverProfiles = Array.isArray(data.profiles) ? data.profiles : [];
      const active =
        serverProfiles.find((p) => p.id === data.activeProfileId) ??
        serverProfiles.find((p) => p.isActive) ??
        serverProfiles[0] ??
        null;

      setProfiles(serverProfiles);
      setContext(toLegacyContext(active));
      const serverSnapshot = buildSnapshot({
        profileId: active?.id ?? null,
        name: active?.name ?? DEFAULT_PROFILE_NAME,
        company: active?.company ?? "",
        stage: active?.stage ?? "",
        interviewNotes: active?.interviewNotes ?? "",
        resumeText: active?.resumeText ?? null,
        resumeFileName: active?.resumeFileName ?? null,
        jobDescription: active?.jobDescription ?? "",
        supportingDocs: normalizeSupportingDocs(active?.supportingDocs),
      });
      lastSavedSnapshotRef.current = serverSnapshot;

      if (!hasDirtyLocalDraftRef.current) {
        applyActiveProfile(active);
      } else {
        const resolvedId = active?.id ?? null;
        if (resolvedId && !draftFieldsRef.current.activeProfileId) {
          draftFieldsRef.current = {
            ...draftFieldsRef.current,
            activeProfileId: resolvedId,
          };
          setActiveProfileId(resolvedId);
        }
        const localSnapshot = buildSnapshot({
          profileId: draftFieldsRef.current.activeProfileId ?? resolvedId,
          name: draftFieldsRef.current.name,
          company: draftFieldsRef.current.company,
          stage: draftFieldsRef.current.stage,
          interviewNotes: draftFieldsRef.current.interviewNotes,
          resumeText: draftFieldsRef.current.resumeText,
          resumeFileName: draftFieldsRef.current.resumeFileName,
          jobDescription: draftFieldsRef.current.jobDescription,
          supportingDocs: draftFieldsRef.current.supportingDocs,
        });
        if (localSnapshot === serverSnapshot) {
          hasDirtyLocalDraftRef.current = false;
        }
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
  }, [applyActiveProfile]);

  useEffect(() => {
    if (!isApprovedUser || !isLocalDraftReady) {
      draftWriterRef.current?.cancel();
      return;
    }
    draftWriterRef.current?.schedule({
      activeProfileId,
      name: profileName,
      company,
      stage,
      interviewNotes,
      resumeText,
      resumeFileName,
      jobDescription,
      supportingDocs,
    });
  }, [
    activeProfileId,
    profileName,
    company,
    stage,
    interviewNotes,
    resumeText,
    resumeFileName,
    jobDescription,
    supportingDocs,
    isApprovedUser,
    isLocalDraftReady,
  ]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const flush = () => {
      draftWriterRef.current?.flush();
    };
    window.addEventListener("pagehide", flush);
    window.addEventListener("beforeunload", flush);
    return () => {
      window.removeEventListener("pagehide", flush);
      window.removeEventListener("beforeunload", flush);
      flush();
    };
  }, []);

  useEffect(() => {
    if (isApprovedUser) {
      const restored: DraftFields = { ...EMPTY_DRAFT };
      const raw = readAppSession(APP_SESSION_KEYS.interviewDraft);
      if (raw) {
        try {
          const draft = JSON.parse(raw) as InterviewContextFields & {
            activeProfileId?: string | null;
          };
          if (typeof draft.activeProfileId === "string") {
            restored.activeProfileId = draft.activeProfileId;
          }
          if (typeof draft.name === "string" && draft.name.trim()) {
            restored.name = draft.name;
          }
          if (typeof draft.company === "string") {
            restored.company = draft.company;
          }
          if (typeof draft.stage === "string") {
            restored.stage = draft.stage;
          }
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
          if (Array.isArray(draft.supportingDocs)) {
            restored.supportingDocs = normalizeSupportingDocs(
              draft.supportingDocs,
            );
          }
        } catch {
          /* ignore corrupt draft */
        }
      }
      draftFieldsRef.current = restored;
      hasDirtyLocalDraftRef.current = hasDraftContent(restored);
      setActiveProfileId(restored.activeProfileId);
      setProfileNameState(restored.name);
      setCompanyState(restored.company);
      setStageState(restored.stage);
      setInterviewNotesState(restored.interviewNotes);
      setResumeText(restored.resumeText);
      setResumeFileName(restored.resumeFileName);
      setJobDescriptionState(restored.jobDescription);
      setSupportingDocsState(restored.supportingDocs);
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
        if (activeProfileId) {
          const payload: InterviewContextFields = { ...fields };
          if (payload.name !== undefined && !payload.name.trim()) {
            delete payload.name;
          }
          const res = await ricFetch(
            `/api/interview-profiles/${encodeURIComponent(activeProfileId)}`,
            {
              method: "PATCH",
              body: JSON.stringify(payload),
            },
          );
          if (!res.ok) throw new Error(await readErrorMessage(res));
          const data = (await res.json()) as { profile: InterviewProfile };
          if (data.profile) {
            setProfiles((prev) =>
              prev.map((p) => (p.id === data.profile.id ? data.profile : p)),
            );
            setContext(toLegacyContext(data.profile));
            const savedSnapshot = buildSnapshot({
              profileId: data.profile.id,
              name: data.profile.name,
              company: data.profile.company ?? "",
              stage: data.profile.stage ?? "",
              interviewNotes: data.profile.interviewNotes ?? "",
              resumeText: data.profile.resumeText,
              resumeFileName: data.profile.resumeFileName,
              jobDescription: data.profile.jobDescription ?? "",
              supportingDocs: normalizeSupportingDocs(
                data.profile.supportingDocs,
              ),
            });
            lastSavedSnapshotRef.current = savedSnapshot;
            const localSnapshot = buildSnapshot({
              profileId:
                draftFieldsRef.current.activeProfileId ?? data.profile.id,
              name: draftFieldsRef.current.name,
              company: draftFieldsRef.current.company,
              stage: draftFieldsRef.current.stage,
              interviewNotes: draftFieldsRef.current.interviewNotes,
              resumeText: draftFieldsRef.current.resumeText,
              resumeFileName: draftFieldsRef.current.resumeFileName,
              jobDescription: draftFieldsRef.current.jobDescription,
              supportingDocs: draftFieldsRef.current.supportingDocs,
            });
            if (localSnapshot === savedSnapshot) {
              hasDirtyLocalDraftRef.current = false;
            }
            trackAnalyticsEvent("interview_context_updated", {
              has_resume: Boolean(data.profile.resumeText?.trim()),
              has_jd: Boolean(data.profile.jobDescription?.trim()),
              has_notes: Boolean(data.profile.interviewNotes?.trim()),
              has_company: Boolean(data.profile.company?.trim()),
              has_stage: Boolean(data.profile.stage?.trim()),
              supporting_docs_count: normalizeSupportingDocs(
                data.profile.supportingDocs,
              ).length,
            });
          } else {
            await fetchContext();
          }
          setIsHydrated(true);
          return true;
        }

        // Brand-new user with no profiles yet: create the initial active profile.
        const res = await ricFetch("/api/interview-profiles", {
          method: "POST",
          body: JSON.stringify({
            name: fields.name?.trim() || DEFAULT_PROFILE_NAME,
            company: fields.company ?? null,
            stage: fields.stage ?? null,
            interviewNotes: fields.interviewNotes ?? null,
            resumeText: fields.resumeText ?? null,
            resumeFileName: fields.resumeFileName ?? null,
            jobDescription: fields.jobDescription ?? null,
            supportingDocs: fields.supportingDocs
              ? prepareSupportingDocsForSave(fields.supportingDocs)
              : [],
            isActive: true,
          }),
        });
        if (!res.ok) throw new Error(await readErrorMessage(res));
        const data = (await res.json()) as {
          profile: InterviewProfile;
          activeProfileId: string;
        };
        if (data.profile) {
          setProfiles((prev) => [
            data.profile,
            ...prev.map((p) => ({ ...p, isActive: false })),
          ]);
          setActiveProfileId(data.profile.id);
          setContext(toLegacyContext(data.profile));
          const savedSnapshot = buildSnapshot({
            profileId: data.profile.id,
            name: data.profile.name,
            company: data.profile.company ?? "",
            stage: data.profile.stage ?? "",
            interviewNotes: data.profile.interviewNotes ?? "",
            resumeText: data.profile.resumeText,
            resumeFileName: data.profile.resumeFileName,
            jobDescription: data.profile.jobDescription ?? "",
            supportingDocs: normalizeSupportingDocs(
              data.profile.supportingDocs,
            ),
          });
          lastSavedSnapshotRef.current = savedSnapshot;
          draftFieldsRef.current = {
            ...draftFieldsRef.current,
            activeProfileId: data.profile.id,
          };
          const localSnapshot = buildSnapshot({
            profileId: data.profile.id,
            name: draftFieldsRef.current.name,
            company: draftFieldsRef.current.company,
            stage: draftFieldsRef.current.stage,
            interviewNotes: draftFieldsRef.current.interviewNotes,
            resumeText: draftFieldsRef.current.resumeText,
            resumeFileName: draftFieldsRef.current.resumeFileName,
            jobDescription: draftFieldsRef.current.jobDescription,
            supportingDocs: draftFieldsRef.current.supportingDocs,
          });
          if (localSnapshot === savedSnapshot) {
            hasDirtyLocalDraftRef.current = false;
          }
        }
        setIsHydrated(true);
        return true;
      } catch (err: unknown) {
        setError(humanizeError(err));
        return false;
      } finally {
        setIsSaving(false);
      }
    },
    [activeProfileId, fetchContext],
  );

  const saveContext = useCallback(async () => {
    if (!isApprovedUser || (!isHydrated && !hasDirtyLocalDraftRef.current)) {
      return false;
    }
    clearDebounceTimer();
    if (currentSnapshot === lastSavedSnapshotRef.current) return true;
    const trimmedName = profileName.trim();
    return updateContext({
      name: trimmedName || undefined,
      company: company.trim() || null,
      stage: stage.trim() || null,
      interviewNotes: interviewNotes.trim() || null,
      resumeText,
      resumeFileName,
      jobDescription: jobDescription.trim() || null,
      supportingDocs: prepareSupportingDocsForSave(supportingDocs),
    });
  }, [
    isApprovedUser,
    isHydrated,
    clearDebounceTimer,
    currentSnapshot,
    updateContext,
    profileName,
    company,
    stage,
    interviewNotes,
    resumeText,
    resumeFileName,
    jobDescription,
    supportingDocs,
  ]);

  // Debounced server sync — drafts already persist to sessionStorage on change.
  useEffect(() => {
    if (
      !isApprovedUser ||
      (!isHydrated && !hasDirtyLocalDraftRef.current) ||
      isLoading ||
      isSwitchingProfile
    ) {
      return;
    }
    if (currentSnapshot === lastSavedSnapshotRef.current) return;

    clearDebounceTimer();
    debounceTimerRef.current = window.setTimeout(() => {
      debounceTimerRef.current = null;
      void saveContext();
    }, 900);

    return () => clearDebounceTimer();
  }, [
    currentSnapshot,
    isHydrated,
    isLoading,
    isSwitchingProfile,
    saveContext,
    isApprovedUser,
    clearDebounceTimer,
  ]);

  const selectProfile = useCallback(
    async (profileId: string): Promise<boolean> => {
      if (!isApprovedUser) return false;
      if (profileId === activeProfileId) return true;

      setIsSwitchingProfile(true);
      setError(null);
      try {
        // Flush pending debounced edits on the current profile before switching.
        await saveContext();

        const res = await ricFetch(
          `/api/interview-profiles/${encodeURIComponent(profileId)}/activate`,
          { method: "POST" },
        );
        if (!res.ok) throw new Error(await readErrorMessage(res));
        const data = (await res.json()) as {
          profile: InterviewProfile;
          activeProfileId: string;
        };

        setProfiles((prev) =>
          prev.map((p) =>
            p.id === data.profile.id
              ? { ...data.profile, isActive: true }
              : { ...p, isActive: false },
          ),
        );
        applyActiveProfile({ ...data.profile, isActive: true });
        trackAnalyticsEvent("interview_profile_switched", {
          profile_count: profiles.length,
        });
        return true;
      } catch (err: unknown) {
        setError(humanizeError(err));
        return false;
      } finally {
        setIsSwitchingProfile(false);
      }
    },
    [
      isApprovedUser,
      activeProfileId,
      saveContext,
      applyActiveProfile,
      profiles.length,
    ],
  );

  const createProfile = useCallback(
    async (
      input?: CreateInterviewProfileInput,
    ): Promise<InterviewProfile | null> => {
      if (!isApprovedUser) return null;
      if (profiles.length >= MAX_INTERVIEW_PROFILES) {
        setError(
          `You can save up to ${MAX_INTERVIEW_PROFILES} interview profiles.`,
        );
        return null;
      }

      setIsSwitchingProfile(true);
      setError(null);
      try {
        await saveContext();

        const fallbackName =
          profiles.length === 0
            ? DEFAULT_PROFILE_NAME
            : `${UNTITLED_PROFILE_NAME} ${profiles.length + 1}`;
        const res = await ricFetch("/api/interview-profiles", {
          method: "POST",
          body: JSON.stringify({
            name: (input?.name?.trim() || fallbackName).slice(
              0,
              MAX_PROFILE_NAME_CHARS,
            ),
            company: input?.company ?? null,
            stage: input?.stage ?? null,
            interviewNotes: input?.interviewNotes ?? null,
            resumeText: input?.resumeText ?? null,
            resumeFileName: input?.resumeFileName ?? null,
            jobDescription: input?.jobDescription ?? null,
            supportingDocs: input?.supportingDocs
              ? prepareSupportingDocsForSave(input.supportingDocs)
              : [],
            isActive: input?.isActive ?? true,
          }),
        });
        if (!res.ok) throw new Error(await readErrorMessage(res));
        const data = (await res.json()) as {
          profile: InterviewProfile;
          activeProfileId: string;
        };
        const created = data.profile;
        setProfiles((prev) => [
          created,
          ...prev.map((p) =>
            created.isActive ? { ...p, isActive: false } : p,
          ),
        ]);
        if (created.isActive) {
          applyActiveProfile(created);
        }
        trackAnalyticsEvent("interview_profile_created", {
          profile_count: profiles.length + 1,
        });
        return created;
      } catch (err: unknown) {
        setError(humanizeError(err));
        return null;
      } finally {
        setIsSwitchingProfile(false);
      }
    },
    [isApprovedUser, profiles.length, saveContext, applyActiveProfile],
  );

  const duplicateProfile = useCallback(
    async (profileId?: string): Promise<InterviewProfile | null> => {
      if (!isApprovedUser) return null;
      const targetId = profileId ?? activeProfileId;
      const source =
        profiles.find((p) => p.id === targetId) ?? activeProfile ?? null;

      // Flush edits first if duplicating the active profile so the copy includes latest text.
      if (!targetId || targetId === activeProfileId) {
        await saveContext();
      }

      const baseName =
        targetId === activeProfileId || !source
          ? profileName.trim() || DEFAULT_PROFILE_NAME
          : source.name;
      const copyName = `${baseName} (Copy)`.slice(0, MAX_PROFILE_NAME_CHARS);

      const sourceDocs =
        targetId === activeProfileId || !source
          ? supportingDocs
          : normalizeSupportingDocs(source.supportingDocs);
      const clonedDocs = sourceDocs.map((doc) => ({
        ...doc,
        id: generateSupportingDocId(),
      }));

      return createProfile({
        name: copyName,
        company:
          targetId === activeProfileId || !source
            ? company.trim() || null
            : source.company,
        stage:
          targetId === activeProfileId || !source
            ? stage.trim() || null
            : source.stage,
        interviewNotes:
          targetId === activeProfileId || !source
            ? interviewNotes.trim() || null
            : source.interviewNotes,
        resumeText:
          targetId === activeProfileId || !source
            ? resumeText
            : source.resumeText,
        resumeFileName:
          targetId === activeProfileId || !source
            ? resumeFileName
            : source.resumeFileName,
        jobDescription:
          targetId === activeProfileId || !source
            ? jobDescription.trim() || null
            : source.jobDescription,
        supportingDocs: clonedDocs,
        isActive: true,
      });
    },
    [
      isApprovedUser,
      activeProfileId,
      profiles,
      activeProfile,
      saveContext,
      profileName,
      company,
      stage,
      interviewNotes,
      resumeText,
      resumeFileName,
      jobDescription,
      supportingDocs,
      createProfile,
    ],
  );

  const deleteProfile = useCallback(
    async (profileId: string): Promise<boolean> => {
      if (!isApprovedUser) return false;
      const deletingActive = profileId === activeProfileId;

      setIsSwitchingProfile(true);
      setError(null);
      try {
        if (deletingActive) {
          clearDebounceTimer();
        } else {
          await saveContext();
        }

        const res = await ricFetch(
          `/api/interview-profiles/${encodeURIComponent(profileId)}`,
          { method: "DELETE" },
        );
        if (!res.ok) throw new Error(await readErrorMessage(res));
        const data = (await res.json()) as {
          ok: boolean;
          deletedId: string;
          activeProfileId: string;
          profiles: InterviewProfile[];
        };

        const nextProfiles = Array.isArray(data.profiles) ? data.profiles : [];
        setProfiles(nextProfiles);

        if (deletingActive || !activeProfileId) {
          const nextActive =
            nextProfiles.find((p) => p.id === data.activeProfileId) ??
            nextProfiles.find((p) => p.isActive) ??
            nextProfiles[0] ??
            null;
          applyActiveProfile(nextActive);
        }

        trackAnalyticsEvent("interview_profile_deleted", {
          profile_count: nextProfiles.length,
        });
        return true;
      } catch (err: unknown) {
        setError(humanizeError(err));
        return false;
      } finally {
        setIsSwitchingProfile(false);
      }
    },
    [
      isApprovedUser,
      activeProfileId,
      clearDebounceTimer,
      saveContext,
      applyActiveProfile,
    ],
  );

  const setProfileName = useCallback((value: string) => {
    hasDirtyLocalDraftRef.current = true;
    draftFieldsRef.current = {
      ...draftFieldsRef.current,
      name: value,
    };
    setProfileNameState(value);
  }, []);

  const setCompany = useCallback((value: string) => {
    hasDirtyLocalDraftRef.current = true;
    draftFieldsRef.current = {
      ...draftFieldsRef.current,
      company: value,
    };
    setCompanyState(value);
  }, []);

  const setStage = useCallback((value: string) => {
    hasDirtyLocalDraftRef.current = true;
    draftFieldsRef.current = {
      ...draftFieldsRef.current,
      stage: value,
    };
    setStageState(value);
  }, []);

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

  const addSupportingDoc = useCallback(
    (
      input: Omit<SupportingDocument, "id"> & { id?: string },
    ): SupportingDocument | null => {
      const current = draftFieldsRef.current.supportingDocs;
      if (current.length >= MAX_SUPPORTING_DOCS) return null;
      const totalChars = current.reduce((sum, d) => sum + d.content.length, 0);
      const remaining = MAX_SUPPORTING_DOCS_TOTAL_CHARS - totalChars;
      if (remaining <= 0) return null;

      const content = input.content.slice(
        0,
        Math.min(MAX_SUPPORTING_DOC_CHARS, remaining),
      );
      if (!content.trim()) return null;

      const fileName = input.fileName.trim().slice(0, 255) || "material.txt";
      const title = (input.title.trim() || fileName).slice(
        0,
        MAX_SUPPORTING_DOC_TITLE_CHARS,
      );
      const category: SupportingDocCategory = SUPPORTING_CATEGORY_SET.has(
        input.category,
      )
        ? input.category
        : "Other";
      const doc: SupportingDocument = {
        id: input.id?.trim() || generateSupportingDocId(),
        title,
        fileName,
        category,
        content,
        enabled: input.enabled,
      };
      const next = [...current, doc];
      hasDirtyLocalDraftRef.current = true;
      draftFieldsRef.current = {
        ...draftFieldsRef.current,
        supportingDocs: next,
      };
      setSupportingDocsState(next);
      return doc;
    },
    [],
  );

  const updateSupportingDoc = useCallback(
    (
      id: string,
      patch: Partial<
        Pick<SupportingDocument, "title" | "category" | "enabled">
      >,
    ) => {
      const next = draftFieldsRef.current.supportingDocs.map((doc) => {
        if (doc.id !== id) return doc;
        return {
          ...doc,
          title:
            patch.title !== undefined
              ? patch.title.slice(0, MAX_SUPPORTING_DOC_TITLE_CHARS)
              : doc.title,
          category:
            patch.category !== undefined &&
            SUPPORTING_CATEGORY_SET.has(patch.category)
              ? patch.category
              : doc.category,
          enabled: patch.enabled !== undefined ? patch.enabled : doc.enabled,
        };
      });
      hasDirtyLocalDraftRef.current = true;
      draftFieldsRef.current = {
        ...draftFieldsRef.current,
        supportingDocs: next,
      };
      setSupportingDocsState(next);
    },
    [],
  );

  const toggleSupportingDoc = useCallback((id: string) => {
    const next = draftFieldsRef.current.supportingDocs.map((doc) =>
      doc.id === id ? { ...doc, enabled: !doc.enabled } : doc,
    );
    hasDirtyLocalDraftRef.current = true;
    draftFieldsRef.current = {
      ...draftFieldsRef.current,
      supportingDocs: next,
    };
    setSupportingDocsState(next);
  }, []);

  const removeSupportingDoc = useCallback((id: string) => {
    const next = draftFieldsRef.current.supportingDocs.filter(
      (doc) => doc.id !== id,
    );
    hasDirtyLocalDraftRef.current = true;
    draftFieldsRef.current = {
      ...draftFieldsRef.current,
      supportingDocs: next,
    };
    setSupportingDocsState(next);
  }, []);

  const clearError = useCallback(() => setError(null), []);

  const value = useMemo<InterviewContextValue>(
    () => ({
      context,
      profiles,
      activeProfile,
      activeProfileId,
      profileName,
      company,
      stage,
      interviewNotes,
      resumeText,
      resumeFileName,
      jobDescription,
      supportingDocs,
      setProfileName,
      setCompany,
      setStage,
      setInterviewNotes,
      setJobDescription,
      setResumeParsed,
      clearResume,
      addSupportingDoc,
      updateSupportingDoc,
      toggleSupportingDoc,
      removeSupportingDoc,
      isLoading,
      isSaving,
      isSwitchingProfile,
      isHydrated,
      isSynced,
      maxProfiles: MAX_INTERVIEW_PROFILES,
      error,
      clearError,
      fetchContext,
      saveContext,
      updateContext,
      selectProfile,
      createProfile,
      duplicateProfile,
      deleteProfile,
    }),
    [
      context,
      profiles,
      activeProfile,
      activeProfileId,
      profileName,
      company,
      stage,
      interviewNotes,
      resumeText,
      resumeFileName,
      jobDescription,
      supportingDocs,
      setProfileName,
      setCompany,
      setStage,
      setInterviewNotes,
      setJobDescription,
      setResumeParsed,
      clearResume,
      addSupportingDoc,
      updateSupportingDoc,
      toggleSupportingDoc,
      removeSupportingDoc,
      isLoading,
      isSaving,
      isSwitchingProfile,
      isHydrated,
      isSynced,
      error,
      clearError,
      fetchContext,
      saveContext,
      updateContext,
      selectProfile,
      createProfile,
      duplicateProfile,
      deleteProfile,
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
