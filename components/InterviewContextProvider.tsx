"use client";

/**
 * Shared cloud-synced multi-profile interview context (name, company, stage,
 * notes, resume, JD) for the full Copilot and CompactCopilot surfaces.
 * Backed by a ref-held external store + `useSyncExternalStore` so editing any
 * field only re-renders subscribers whose selected slice actually changed and
 * never runs synchronous `JSON.stringify` over full resume text on keystrokes.
 */

import {
  createContext,
  useContext,
  useEffect,
  useRef,
  useSyncExternalStore,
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

function areSupportingDocsEqual(
  current: SupportingDocument[],
  saved: SupportingDocument[],
): boolean {
  const prepared = prepareSupportingDocsForSave(current);
  if (prepared.length !== saved.length) return false;
  for (let i = 0; i < prepared.length; i++) {
    const a = prepared[i];
    const b = saved[i];
    if (
      a.id !== b.id ||
      a.title !== b.title ||
      a.fileName !== b.fileName ||
      a.category !== b.category ||
      a.content !== b.content ||
      a.enabled !== b.enabled
    ) {
      return false;
    }
  }
  return true;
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

interface SavedFields {
  profileId: string | null;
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

export type InterviewContextValue = {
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

export interface InterviewContextStoreHandle {
  subscribe: (listener: () => void) => () => void;
  getSnapshot: () => InterviewContextValue;
}

const InterviewStoreContext = createContext<InterviewContextStore | null>(null);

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

function resolveActiveProfile(
  profiles: InterviewProfile[],
  activeProfileId: string | null,
): InterviewProfile | null {
  return (
    profiles.find((p) => p.id === activeProfileId) ??
    profiles.find((p) => p.isActive) ??
    profiles[0] ??
    null
  );
}

function normalizeSavedFields(fields: SavedFields): SavedFields {
  return {
    profileId: fields.profileId,
    name: fields.name.trim(),
    company: fields.company.trim(),
    stage: fields.stage.trim(),
    interviewNotes: fields.interviewNotes.trim(),
    resumeText: fields.resumeText,
    resumeFileName: fields.resumeFileName,
    jobDescription: fields.jobDescription.trim(),
    supportingDocs: prepareSupportingDocsForSave(fields.supportingDocs),
  };
}

function profileToSavedFields(profile: InterviewProfile | null): SavedFields {
  return normalizeSavedFields({
    profileId: profile?.id ?? null,
    name: profile?.name ?? DEFAULT_PROFILE_NAME,
    company: profile?.company ?? "",
    stage: profile?.stage ?? "",
    interviewNotes: profile?.interviewNotes ?? "",
    resumeText: profile?.resumeText ?? null,
    resumeFileName: profile?.resumeFileName ?? null,
    jobDescription: profile?.jobDescription ?? "",
    supportingDocs: normalizeSupportingDocs(profile?.supportingDocs),
  });
}

function areFieldsEqual(
  current: SavedFields,
  saved: SavedFields | null,
): boolean {
  if (!saved) return false;
  return (
    current.profileId === saved.profileId &&
    current.name.trim() === saved.name &&
    current.company.trim() === saved.company &&
    current.stage.trim() === saved.stage &&
    current.interviewNotes.trim() === saved.interviewNotes &&
    current.resumeText === saved.resumeText &&
    current.resumeFileName === saved.resumeFileName &&
    current.jobDescription.trim() === saved.jobDescription &&
    areSupportingDocsEqual(current.supportingDocs, saved.supportingDocs)
  );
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

type MutableStateFields = {
  context: UserInterviewContext;
  profiles: InterviewProfile[];
  activeProfileId: string | null;
  profileName: string;
  company: string;
  stage: string;
  interviewNotes: string;
  resumeText: string | null;
  resumeFileName: string | null;
  jobDescription: string;
  supportingDocs: SupportingDocument[];
  isLoading: boolean;
  isSaving: boolean;
  isSwitchingProfile: boolean;
  isHydrated: boolean;
  error: string | null;
};

class InterviewContextStore implements InterviewContextStoreHandle {
  private listeners = new Set<() => void>();
  private state: InterviewContextValue;
  private lastSavedFields: SavedFields | null = null;
  private hasDirtyLocalDraft = false;
  private isLocalDraftReady = false;
  private isApprovedUser = false;
  private abortController: AbortController | null = null;
  private debounceTimer: number | null = null;
  private draftWriter: DebouncedDraftWriter<InterviewContextFields>;

  constructor() {
    this.draftWriter = createDebouncedDraftWriter<InterviewContextFields>({
      delayMs: DRAFT_PERSIST_DEBOUNCE_MS,
      write: (payload) =>
        writeAppSession(APP_SESSION_KEYS.interviewDraft, payload),
    });

    this.state = {
      context: EMPTY,
      profiles: [],
      activeProfile: null,
      activeProfileId: null,
      profileName: DEFAULT_PROFILE_NAME,
      company: "",
      stage: "",
      interviewNotes: "",
      resumeText: null,
      resumeFileName: null,
      jobDescription: "",
      supportingDocs: [],
      isLoading: false,
      isSaving: false,
      isSwitchingProfile: false,
      isHydrated: false,
      isSynced: false,
      maxProfiles: MAX_INTERVIEW_PROFILES,
      error: null,
      setProfileName: this.setProfileName,
      setCompany: this.setCompany,
      setStage: this.setStage,
      setInterviewNotes: this.setInterviewNotes,
      setJobDescription: this.setJobDescription,
      setResumeParsed: this.setResumeParsed,
      clearResume: this.clearResume,
      addSupportingDoc: this.addSupportingDoc,
      updateSupportingDoc: this.updateSupportingDoc,
      toggleSupportingDoc: this.toggleSupportingDoc,
      removeSupportingDoc: this.removeSupportingDoc,
      clearError: this.clearError,
      fetchContext: this.fetchContext,
      saveContext: this.saveContext,
      updateContext: this.updateContext,
      selectProfile: this.selectProfile,
      createProfile: this.createProfile,
      duplicateProfile: this.duplicateProfile,
      deleteProfile: this.deleteProfile,
    };
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  getSnapshot = (): InterviewContextValue => {
    return this.state;
  };

  setApprovedUser(isApproved: boolean) {
    this.isApprovedUser = isApproved;
  }

  flushDraft = () => {
    this.draftWriter.flush();
  };

  dispose = () => {
    this.abortController?.abort();
    this.clearDebounceTimer();
  };

  private notify() {
    for (const listener of this.listeners) {
      listener();
    }
  }

  private getCurrentSavedFields(
    state: Pick<
      InterviewContextValue,
      | "activeProfileId"
      | "profileName"
      | "company"
      | "stage"
      | "interviewNotes"
      | "resumeText"
      | "resumeFileName"
      | "jobDescription"
      | "supportingDocs"
    > = this.state,
  ): SavedFields {
    return {
      profileId: state.activeProfileId,
      name: state.profileName,
      company: state.company,
      stage: state.stage,
      interviewNotes: state.interviewNotes,
      resumeText: state.resumeText,
      resumeFileName: state.resumeFileName,
      jobDescription: state.jobDescription,
      supportingDocs: state.supportingDocs,
    };
  }

  private computeIsSynced(
    next: Pick<
      InterviewContextValue,
      | "isHydrated"
      | "isSaving"
      | "isSwitchingProfile"
      | "activeProfileId"
      | "profileName"
      | "company"
      | "stage"
      | "interviewNotes"
      | "resumeText"
      | "resumeFileName"
      | "jobDescription"
      | "supportingDocs"
    >,
  ): boolean {
    return (
      next.isHydrated &&
      !next.isSaving &&
      !next.isSwitchingProfile &&
      this.lastSavedFields !== null &&
      areFieldsEqual(this.getCurrentSavedFields(next), this.lastSavedFields)
    );
  }

  private commit(
    patch: Partial<MutableStateFields>,
    options?: {
      persistDraft?: boolean;
      rescheduleSync?: boolean;
    },
  ) {
    const prev = this.state;
    const profilesChanged =
      patch.profiles !== undefined && patch.profiles !== prev.profiles;
    const activeProfileIdChanged =
      patch.activeProfileId !== undefined &&
      patch.activeProfileId !== prev.activeProfileId;

    const nextProfiles = patch.profiles ?? prev.profiles;
    const nextActiveProfileId =
      patch.activeProfileId !== undefined
        ? patch.activeProfileId
        : prev.activeProfileId;

    const nextActiveProfile =
      profilesChanged || activeProfileIdChanged
        ? resolveActiveProfile(nextProfiles, nextActiveProfileId)
        : prev.activeProfile;

    const candidate: InterviewContextValue = {
      ...prev,
      ...patch,
      profiles: nextProfiles,
      activeProfileId: nextActiveProfileId,
      activeProfile: nextActiveProfile,
      isSynced: prev.isSynced,
    };
    candidate.isSynced = this.computeIsSynced(candidate);

    const changed =
      candidate.context !== prev.context ||
      candidate.profiles !== prev.profiles ||
      candidate.activeProfile !== prev.activeProfile ||
      candidate.activeProfileId !== prev.activeProfileId ||
      candidate.profileName !== prev.profileName ||
      candidate.company !== prev.company ||
      candidate.stage !== prev.stage ||
      candidate.interviewNotes !== prev.interviewNotes ||
      candidate.resumeText !== prev.resumeText ||
      candidate.resumeFileName !== prev.resumeFileName ||
      candidate.jobDescription !== prev.jobDescription ||
      candidate.supportingDocs !== prev.supportingDocs ||
      candidate.isLoading !== prev.isLoading ||
      candidate.isSaving !== prev.isSaving ||
      candidate.isSwitchingProfile !== prev.isSwitchingProfile ||
      candidate.isHydrated !== prev.isHydrated ||
      candidate.isSynced !== prev.isSynced ||
      candidate.error !== prev.error;

    if (changed) {
      this.state = candidate;
    }

    if (options?.persistDraft) {
      this.scheduleDraftWrite();
    }
    if (options?.rescheduleSync) {
      this.syncDebounceTimer();
    }
    if (changed) {
      this.notify();
    }
  }

  private clearDebounceTimer = () => {
    if (this.debounceTimer !== null) {
      if (typeof window !== "undefined") {
        window.clearTimeout(this.debounceTimer);
      }
      this.debounceTimer = null;
    }
  };

  private scheduleDraftWrite() {
    if (!this.isApprovedUser || !this.isLocalDraftReady) {
      this.draftWriter.cancel();
      return;
    }
    const s = this.state;
    this.draftWriter.schedule({
      activeProfileId: s.activeProfileId,
      name: s.profileName,
      company: s.company,
      stage: s.stage,
      interviewNotes: s.interviewNotes,
      resumeText: s.resumeText,
      resumeFileName: s.resumeFileName,
      jobDescription: s.jobDescription,
      supportingDocs: s.supportingDocs,
    });
  }

  private syncDebounceTimer() {
    const s = this.state;
    if (
      !this.isApprovedUser ||
      (!s.isHydrated && !this.hasDirtyLocalDraft) ||
      s.isLoading ||
      s.isSwitchingProfile
    ) {
      this.clearDebounceTimer();
      return;
    }
    if (areFieldsEqual(this.getCurrentSavedFields(s), this.lastSavedFields)) {
      this.clearDebounceTimer();
      return;
    }
    if (typeof window === "undefined") return;
    this.clearDebounceTimer();
    this.debounceTimer = window.setTimeout(() => {
      this.debounceTimer = null;
      void this.saveContext();
    }, 900);
  }

  private applyActiveProfile(
    profile: InterviewProfile | null,
    extraPatch?: Partial<MutableStateFields>,
  ) {
    const nextId = profile?.id ?? null;
    const nextName = profile?.name ?? DEFAULT_PROFILE_NAME;
    const nextCompany = profile?.company ?? "";
    const nextStage = profile?.stage ?? "";
    const nextNotes = profile?.interviewNotes ?? "";
    const nextResumeText = profile?.resumeText ?? null;
    const nextResumeFileName = profile?.resumeFileName ?? null;
    const nextJd = profile?.jobDescription ?? "";
    const nextSupportingDocs = normalizeSupportingDocs(profile?.supportingDocs);

    this.hasDirtyLocalDraft = false;
    this.lastSavedFields = normalizeSavedFields({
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

    this.commit(
      {
        ...extraPatch,
        activeProfileId: nextId,
        context: toLegacyContext(profile),
        profileName: nextName,
        company: nextCompany,
        stage: nextStage,
        interviewNotes: nextNotes,
        resumeText: nextResumeText,
        resumeFileName: nextResumeFileName,
        jobDescription: nextJd,
        supportingDocs: nextSupportingDocs,
      },
      { persistDraft: true, rescheduleSync: true },
    );
  }

  resetLocalState = () => {
    this.abortController?.abort();
    this.clearDebounceTimer();
    this.lastSavedFields = null;
    this.hasDirtyLocalDraft = false;
    this.isLocalDraftReady = false;
    this.draftWriter.cancel();
    writeAppSession(APP_SESSION_KEYS.interviewDraft, "");
    this.commit({
      profiles: [],
      activeProfileId: null,
      context: EMPTY,
      profileName: DEFAULT_PROFILE_NAME,
      company: "",
      stage: "",
      interviewNotes: "",
      resumeText: null,
      resumeFileName: null,
      jobDescription: "",
      supportingDocs: [],
      isHydrated: false,
      isSwitchingProfile: false,
      error: null,
    });
  };

  handleAuthChange(isApproved: boolean) {
    this.isApprovedUser = isApproved;
    if (isApproved) {
      const restored: DraftFields = { ...EMPTY_DRAFT, supportingDocs: [] };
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
      this.hasDirtyLocalDraft = hasDraftContent(restored);
      this.isLocalDraftReady = true;
      this.commit(
        {
          activeProfileId: restored.activeProfileId,
          profileName: restored.name,
          company: restored.company,
          stage: restored.stage,
          interviewNotes: restored.interviewNotes,
          resumeText: restored.resumeText,
          resumeFileName: restored.resumeFileName,
          jobDescription: restored.jobDescription,
          supportingDocs: restored.supportingDocs,
          isHydrated: false,
        },
        { persistDraft: true, rescheduleSync: true },
      );
      void this.fetchContext();
    } else {
      this.resetLocalState();
    }
  }

  fetchContext = async (): Promise<void> => {
    this.abortController?.abort();
    const controller = new AbortController();
    this.abortController = controller;
    this.commit({ isLoading: true, error: null }, { rescheduleSync: true });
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

      const serverSaved = profileToSavedFields(active);
      this.lastSavedFields = serverSaved;

      if (!this.hasDirtyLocalDraft) {
        this.applyActiveProfile(active, {
          profiles: serverProfiles,
          isHydrated: true,
        });
      } else {
        const resolvedId = active?.id ?? null;
        const nextActiveId = this.state.activeProfileId ?? resolvedId;
        const localCurrent: SavedFields = {
          ...this.getCurrentSavedFields(),
          profileId: nextActiveId,
        };
        if (areFieldsEqual(localCurrent, serverSaved)) {
          this.hasDirtyLocalDraft = false;
        }
        this.commit(
          {
            profiles: serverProfiles,
            context: toLegacyContext(active),
            activeProfileId: nextActiveId,
            isHydrated: true,
          },
          {
            persistDraft: nextActiveId !== this.state.activeProfileId,
            rescheduleSync: true,
          },
        );
      }
    } catch (err: unknown) {
      if (err instanceof Error && err.name === "AbortError") return;
      this.commit({ error: humanizeError(err) });
    } finally {
      if (this.abortController === controller) {
        this.commit({ isLoading: false }, { rescheduleSync: true });
      }
    }
  };

  updateContext = async (fields: InterviewContextFields): Promise<boolean> => {
    this.commit({ isSaving: true, error: null });
    try {
      const currentActiveProfileId = this.state.activeProfileId;
      if (currentActiveProfileId) {
        const payload: InterviewContextFields = { ...fields };
        if (payload.name !== undefined && !payload.name.trim()) {
          delete payload.name;
        }
        const res = await ricFetch(
          `/api/interview-profiles/${encodeURIComponent(currentActiveProfileId)}`,
          {
            method: "PATCH",
            body: JSON.stringify(payload),
          },
        );
        if (!res.ok) throw new Error(await readErrorMessage(res));
        const data = (await res.json()) as { profile: InterviewProfile };
        if (data.profile) {
          const savedFields = profileToSavedFields(data.profile);
          this.lastSavedFields = savedFields;
          const localCurrent: SavedFields = {
            ...this.getCurrentSavedFields(),
            profileId: this.state.activeProfileId ?? data.profile.id,
          };
          if (areFieldsEqual(localCurrent, savedFields)) {
            this.hasDirtyLocalDraft = false;
          }
          this.commit(
            {
              profiles: this.state.profiles.map((p) =>
                p.id === data.profile.id ? data.profile : p,
              ),
              context: toLegacyContext(data.profile),
              isHydrated: true,
            },
            { rescheduleSync: true },
          );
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
          await this.fetchContext();
          this.commit({ isHydrated: true }, { rescheduleSync: true });
        }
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
        const savedFields = profileToSavedFields(data.profile);
        this.lastSavedFields = savedFields;
        const localCurrent: SavedFields = {
          ...this.getCurrentSavedFields(),
          profileId: data.profile.id,
        };
        if (areFieldsEqual(localCurrent, savedFields)) {
          this.hasDirtyLocalDraft = false;
        }
        this.commit(
          {
            profiles: [
              data.profile,
              ...this.state.profiles.map((p) => ({ ...p, isActive: false })),
            ],
            activeProfileId: data.profile.id,
            context: toLegacyContext(data.profile),
            isHydrated: true,
          },
          { persistDraft: true, rescheduleSync: true },
        );
      } else {
        this.commit({ isHydrated: true }, { rescheduleSync: true });
      }
      return true;
    } catch (err: unknown) {
      this.commit({ error: humanizeError(err) });
      return false;
    } finally {
      this.commit({ isSaving: false });
    }
  };

  saveContext = async (): Promise<boolean> => {
    if (
      !this.isApprovedUser ||
      (!this.state.isHydrated && !this.hasDirtyLocalDraft)
    ) {
      return false;
    }
    this.clearDebounceTimer();
    const s = this.state;
    if (areFieldsEqual(this.getCurrentSavedFields(s), this.lastSavedFields)) {
      return true;
    }
    const trimmedName = s.profileName.trim();
    return this.updateContext({
      name: trimmedName || undefined,
      company: s.company.trim() || null,
      stage: s.stage.trim() || null,
      interviewNotes: s.interviewNotes.trim() || null,
      resumeText: s.resumeText,
      resumeFileName: s.resumeFileName,
      jobDescription: s.jobDescription.trim() || null,
      supportingDocs: prepareSupportingDocsForSave(s.supportingDocs),
    });
  };

  selectProfile = async (profileId: string): Promise<boolean> => {
    if (!this.isApprovedUser) return false;
    if (profileId === this.state.activeProfileId) return true;

    this.commit(
      { isSwitchingProfile: true, error: null },
      { rescheduleSync: true },
    );
    try {
      // Flush pending debounced edits on the current profile before switching.
      await this.saveContext();

      const res = await ricFetch(
        `/api/interview-profiles/${encodeURIComponent(profileId)}/activate`,
        { method: "POST" },
      );
      if (!res.ok) throw new Error(await readErrorMessage(res));
      const data = (await res.json()) as {
        profile: InterviewProfile;
        activeProfileId: string;
      };

      const nextProfiles = this.state.profiles.map((p) =>
        p.id === data.profile.id
          ? { ...data.profile, isActive: true }
          : { ...p, isActive: false },
      );
      this.applyActiveProfile(
        { ...data.profile, isActive: true },
        { profiles: nextProfiles },
      );
      trackAnalyticsEvent("interview_profile_switched", {
        profile_count: nextProfiles.length,
      });
      return true;
    } catch (err: unknown) {
      this.commit({ error: humanizeError(err) });
      return false;
    } finally {
      this.commit({ isSwitchingProfile: false }, { rescheduleSync: true });
    }
  };

  createProfile = async (
    input?: CreateInterviewProfileInput,
  ): Promise<InterviewProfile | null> => {
    if (!this.isApprovedUser) return null;
    if (this.state.profiles.length >= MAX_INTERVIEW_PROFILES) {
      this.commit({
        error: `You can save up to ${MAX_INTERVIEW_PROFILES} interview profiles.`,
      });
      return null;
    }

    this.commit(
      { isSwitchingProfile: true, error: null },
      { rescheduleSync: true },
    );
    try {
      await this.saveContext();

      const profileCount = this.state.profiles.length;
      const fallbackName =
        profileCount === 0
          ? DEFAULT_PROFILE_NAME
          : `${UNTITLED_PROFILE_NAME} ${profileCount + 1}`;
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
      const nextProfiles = [
        created,
        ...this.state.profiles.map((p) =>
          created.isActive ? { ...p, isActive: false } : p,
        ),
      ];
      if (created.isActive) {
        this.applyActiveProfile(created, { profiles: nextProfiles });
      } else {
        this.commit({ profiles: nextProfiles });
      }
      trackAnalyticsEvent("interview_profile_created", {
        profile_count: nextProfiles.length,
      });
      return created;
    } catch (err: unknown) {
      this.commit({ error: humanizeError(err) });
      return null;
    } finally {
      this.commit({ isSwitchingProfile: false }, { rescheduleSync: true });
    }
  };

  duplicateProfile = async (
    profileId?: string,
  ): Promise<InterviewProfile | null> => {
    if (!this.isApprovedUser) return null;
    const s = this.state;
    const targetId = profileId ?? s.activeProfileId;

    // Flush edits first if duplicating the active profile so the copy includes latest text.
    if (!targetId || targetId === s.activeProfileId) {
      await this.saveContext();
    }

    const latest = this.state;
    const source =
      latest.profiles.find((p) => p.id === targetId) ??
      latest.activeProfile ??
      null;
    const isActiveSource = targetId === latest.activeProfileId || !source;

    const baseName = isActiveSource
      ? latest.profileName.trim() || DEFAULT_PROFILE_NAME
      : source.name;
    const copyName = `${baseName} (Copy)`.slice(0, MAX_PROFILE_NAME_CHARS);

    const sourceDocs = isActiveSource
      ? latest.supportingDocs
      : normalizeSupportingDocs(source.supportingDocs);
    const clonedDocs = sourceDocs.map((doc) => ({
      ...doc,
      id: generateSupportingDocId(),
    }));

    return this.createProfile({
      name: copyName,
      company: isActiveSource ? latest.company.trim() || null : source.company,
      stage: isActiveSource ? latest.stage.trim() || null : source.stage,
      interviewNotes: isActiveSource
        ? latest.interviewNotes.trim() || null
        : source.interviewNotes,
      resumeText: isActiveSource ? latest.resumeText : source.resumeText,
      resumeFileName: isActiveSource
        ? latest.resumeFileName
        : source.resumeFileName,
      jobDescription: isActiveSource
        ? latest.jobDescription.trim() || null
        : source.jobDescription,
      supportingDocs: clonedDocs,
      isActive: true,
    });
  };

  deleteProfile = async (profileId: string): Promise<boolean> => {
    if (!this.isApprovedUser) return false;
    const deletingActive = profileId === this.state.activeProfileId;

    this.commit(
      { isSwitchingProfile: true, error: null },
      { rescheduleSync: true },
    );
    try {
      if (deletingActive) {
        this.clearDebounceTimer();
      } else {
        await this.saveContext();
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
      if (deletingActive || !this.state.activeProfileId) {
        const nextActive =
          nextProfiles.find((p) => p.id === data.activeProfileId) ??
          nextProfiles.find((p) => p.isActive) ??
          nextProfiles[0] ??
          null;
        this.applyActiveProfile(nextActive, { profiles: nextProfiles });
      } else {
        this.commit({ profiles: nextProfiles });
      }

      trackAnalyticsEvent("interview_profile_deleted", {
        profile_count: nextProfiles.length,
      });
      return true;
    } catch (err: unknown) {
      this.commit({ error: humanizeError(err) });
      return false;
    } finally {
      this.commit({ isSwitchingProfile: false }, { rescheduleSync: true });
    }
  };

  setProfileName = (value: string) => {
    this.hasDirtyLocalDraft = true;
    this.commit(
      { profileName: value },
      { persistDraft: true, rescheduleSync: true },
    );
  };

  setCompany = (value: string) => {
    this.hasDirtyLocalDraft = true;
    this.commit(
      { company: value },
      { persistDraft: true, rescheduleSync: true },
    );
  };

  setStage = (value: string) => {
    this.hasDirtyLocalDraft = true;
    this.commit({ stage: value }, { persistDraft: true, rescheduleSync: true });
  };

  setInterviewNotes = (value: string) => {
    this.hasDirtyLocalDraft = true;
    this.commit(
      { interviewNotes: value },
      { persistDraft: true, rescheduleSync: true },
    );
  };

  setJobDescription = (value: string) => {
    this.hasDirtyLocalDraft = true;
    this.commit(
      { jobDescription: value },
      { persistDraft: true, rescheduleSync: true },
    );
  };

  setResumeParsed = (text: string, fileName: string) => {
    this.hasDirtyLocalDraft = true;
    this.commit(
      { resumeText: text, resumeFileName: fileName },
      { persistDraft: true, rescheduleSync: true },
    );
  };

  clearResume = () => {
    this.hasDirtyLocalDraft = true;
    this.commit(
      { resumeText: null, resumeFileName: null },
      { persistDraft: true, rescheduleSync: true },
    );
  };

  addSupportingDoc = (
    input: Omit<SupportingDocument, "id"> & { id?: string },
  ): SupportingDocument | null => {
    const current = this.state.supportingDocs;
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
    this.hasDirtyLocalDraft = true;
    this.commit(
      { supportingDocs: [...current, doc] },
      { persistDraft: true, rescheduleSync: true },
    );
    return doc;
  };

  updateSupportingDoc = (
    id: string,
    patch: Partial<Pick<SupportingDocument, "title" | "category" | "enabled">>,
  ) => {
    const next = this.state.supportingDocs.map((doc) => {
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
    this.hasDirtyLocalDraft = true;
    this.commit(
      { supportingDocs: next },
      { persistDraft: true, rescheduleSync: true },
    );
  };

  toggleSupportingDoc = (id: string) => {
    const next = this.state.supportingDocs.map((doc) =>
      doc.id === id ? { ...doc, enabled: !doc.enabled } : doc,
    );
    this.hasDirtyLocalDraft = true;
    this.commit(
      { supportingDocs: next },
      { persistDraft: true, rescheduleSync: true },
    );
  };

  removeSupportingDoc = (id: string) => {
    const next = this.state.supportingDocs.filter((doc) => doc.id !== id);
    this.hasDirtyLocalDraft = true;
    this.commit(
      { supportingDocs: next },
      { persistDraft: true, rescheduleSync: true },
    );
  };

  clearError = () => {
    this.commit({ error: null });
  };
}

export function InterviewContextProvider({
  children,
}: {
  children: ReactNode;
}) {
  const { data: session } = authClient.useSession();
  const storeRef = useRef<InterviewContextStore | null>(null);
  if (!storeRef.current) {
    storeRef.current = new InterviewContextStore();
  }

  const extendedUser = asAppSessionUser(session?.user);
  const isApprovedUser = isApprovedSessionUser(session?.user);
  storeRef.current.setApprovedUser(isApprovedUser);

  useEffect(() => {
    const store = storeRef.current;
    if (!store) return;
    return onLogout(() => store.resetLocalState());
  }, []);

  useEffect(() => {
    const store = storeRef.current;
    return () => {
      store?.dispose();
    };
  }, []);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const store = storeRef.current;
    if (!store) return;
    const flush = () => {
      store.flushDraft();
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
    storeRef.current?.handleAuthChange(isApprovedUser);
  }, [extendedUser?.id, isApprovedUser]);

  return (
    <InterviewStoreContext.Provider value={storeRef.current}>
      {children}
    </InterviewStoreContext.Provider>
  );
}

export function useInterviewContextStore(): InterviewContextStoreHandle {
  const store = useContext(InterviewStoreContext);
  if (!store) {
    throw new Error(
      "useInterviewContextStore must be used within InterviewContextProvider",
    );
  }
  return store;
}

export function useOptionalInterviewContextStore(): InterviewContextStoreHandle | null {
  return useContext(InterviewStoreContext);
}

export function useInterviewContextSelector<T>(
  selector: (state: InterviewContextValue) => T,
): T {
  const store = useContext(InterviewStoreContext);
  if (!store) {
    throw new Error(
      "useInterviewContextSelector must be used within InterviewContextProvider",
    );
  }
  return useSyncExternalStore(
    store.subscribe,
    () => selector(store.getSnapshot()),
    () => selector(store.getSnapshot()),
  );
}

export function useInterviewContext(): InterviewContextValue {
  const store = useContext(InterviewStoreContext);
  if (!store) {
    throw new Error(
      "useInterviewContext must be used within InterviewContextProvider",
    );
  }
  return useSyncExternalStore(
    store.subscribe,
    store.getSnapshot,
    store.getSnapshot,
  );
}

const noopSubscribe = () => () => {};
const getNullSnapshot = () => null;

export function useOptionalInterviewContext(): InterviewContextValue | null {
  const store = useContext(InterviewStoreContext);
  return useSyncExternalStore(
    store ? store.subscribe : noopSubscribe,
    store ? store.getSnapshot : getNullSnapshot,
    store ? store.getSnapshot : getNullSnapshot,
  );
}
