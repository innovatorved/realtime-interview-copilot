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
  type InterviewProfile,
  MAX_INTERVIEW_PROFILES,
  type UserInterviewContext,
} from "@/lib/types";

interface InterviewContextFields {
  name?: string;
  company?: string | null;
  stage?: string | null;
  interviewNotes?: string | null;
  resumeText?: string | null;
  resumeFileName?: string | null;
  jobDescription?: string | null;
}

export interface CreateInterviewProfileInput extends InterviewContextFields {
  isActive?: boolean;
}

const DEFAULT_PROFILE_NAME = "Default Profile";
const UNTITLED_PROFILE_NAME = "Untitled Profile";
const MAX_PROFILE_NAME_CHARS = 120;

const EMPTY: UserInterviewContext = {
  interviewNotes: null,
  resumeText: null,
  resumeFileName: null,
  jobDescription: null,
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
  setProfileName: (value: string) => void;
  setCompany: (value: string) => void;
  setStage: (value: string) => void;
  setInterviewNotes: (value: string) => void;
  setJobDescription: (value: string) => void;
  setResumeParsed: (text: string, fileName: string) => void;
  clearResume: () => void;
  isLoading: boolean;
  isSaving: boolean;
  isSwitchingProfile: boolean;
  isHydrated: boolean;
  isSynced: boolean;
  maxProfiles: number;
  error: string | null;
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

function toLegacyContext(profile: InterviewProfile | null): UserInterviewContext {
  if (!profile) return EMPTY;
  return {
    interviewNotes: profile.interviewNotes,
    resumeText: profile.resumeText,
    resumeFileName: profile.resumeFileName,
    jobDescription: profile.jobDescription,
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

const LOCAL_INTERVIEW_CONTEXT_KEY = "ric.localInterviewContext.v1";

function readLocalInterviewContext(): UserInterviewContext {
  if (typeof window === "undefined") return EMPTY;
  try {
    const raw = window.localStorage.getItem(LOCAL_INTERVIEW_CONTEXT_KEY);
    if (!raw) return EMPTY;
    const parsed = JSON.parse(raw) as Partial<UserInterviewContext>;
    return {
      interviewNotes:
        typeof parsed.interviewNotes === "string"
          ? parsed.interviewNotes
          : null,
      resumeText:
        typeof parsed.resumeText === "string" ? parsed.resumeText : null,
      resumeFileName:
        typeof parsed.resumeFileName === "string"
          ? parsed.resumeFileName
          : null,
      jobDescription:
        typeof parsed.jobDescription === "string"
          ? parsed.jobDescription
          : null,
      updatedAt:
        typeof parsed.updatedAt === "string" ? parsed.updatedAt : null,
    };
  } catch {
    return EMPTY;
  }
}

function writeLocalInterviewContext(ctx: UserInterviewContext): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(
      LOCAL_INTERVIEW_CONTEXT_KEY,
      JSON.stringify(ctx),
    );
  } catch {
    /* non-fatal */
  }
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
  const [profiles, setProfiles] = useState<InterviewProfile[]>([]);
  const [activeProfileId, setActiveProfileId] = useState<string | null>(null);
  const [context, setContext] = useState<UserInterviewContext>(EMPTY);
  const [profileName, setProfileName] = useState(DEFAULT_PROFILE_NAME);
  const [company, setCompany] = useState("");
  const [stage, setStage] = useState("");
  const [interviewNotes, setInterviewNotes] = useState("");
  const [resumeText, setResumeText] = useState<string | null>(null);
  const [resumeFileName, setResumeFileName] = useState<string | null>(null);
  const [jobDescription, setJobDescription] = useState("");
  const [isLoading, setIsLoading] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [isSwitchingProfile, setIsSwitchingProfile] = useState(false);
  const [isHydrated, setIsHydrated] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const abortRef = useRef<AbortController | null>(null);
  const debounceTimerRef = useRef<number | null>(null);
  const lastSavedSnapshotRef = useRef<string | null>(null);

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

    setActiveProfileId(nextId);
    setContext(toLegacyContext(profile));
    setProfileName(nextName);
    setCompany(nextCompany);
    setStage(nextStage);
    setInterviewNotes(nextNotes);
    setResumeText(nextResumeText);
    setResumeFileName(nextResumeFileName);
    setJobDescription(nextJd);

    lastSavedSnapshotRef.current = buildSnapshot({
      profileId: nextId,
      name: nextName,
      company: nextCompany,
      stage: nextStage,
      interviewNotes: nextNotes,
      resumeText: nextResumeText,
      resumeFileName: nextResumeFileName,
      jobDescription: nextJd,
    });
  }, []);

  const resetLocalState = useCallback(() => {
    abortRef.current?.abort();
    clearDebounceTimer();
    lastSavedSnapshotRef.current = null;
    setProfiles([]);
    setActiveProfileId(null);
    setContext(EMPTY);
    setProfileName(DEFAULT_PROFILE_NAME);
    setCompany("");
    setStage("");
    setInterviewNotes("");
    setResumeText(null);
    setResumeFileName(null);
    setJobDescription("");
    setIsHydrated(false);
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
    if (!isApprovedUser) {
      const localCtx = readLocalInterviewContext();
      syncDraftFromServer(localCtx);
      setIsHydrated(true);
      setIsLoading(false);
      setError(null);
      lastSavedSnapshotRef.current = JSON.stringify({
        interviewNotes: (localCtx.interviewNotes ?? "").trim(),
        resumeText: localCtx.resumeText ?? null,
        resumeFileName: localCtx.resumeFileName ?? null,
        jobDescription: (localCtx.jobDescription ?? "").trim(),
      });
      return;
    }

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
      applyActiveProfile(active);
      setIsHydrated(true);
    } catch (err: unknown) {
      if (err instanceof Error && err.name === "AbortError") return;
      setError(humanizeError(err));
    } finally {
      if (abortRef.current === controller) {
        setIsLoading(false);
      }
    }
  }, [isApprovedUser, applyActiveProfile, syncDraftFromServer]);

  useEffect(() => {
    if (!isHydrated) return;
    try {
      writeAppSession(
        APP_SESSION_KEYS.interviewDraft,
        JSON.stringify({
          activeProfileId,
          name: profileName,
          company,
          stage,
          interviewNotes,
          resumeText,
          resumeFileName,
          jobDescription,
        }),
      );
      if (!isApprovedUser) {
        const localCtx: UserInterviewContext = {
          interviewNotes: interviewNotes.trim() || null,
          resumeText,
          resumeFileName,
          jobDescription: jobDescription.trim() || null,
          updatedAt: new Date().toISOString(),
        };
        writeLocalInterviewContext(localCtx);
        setContext(localCtx);
        lastSavedSnapshotRef.current = JSON.stringify({
          interviewNotes: interviewNotes.trim(),
          resumeText,
          resumeFileName,
          jobDescription: jobDescription.trim(),
        });
      }
    } catch {
      /* non-fatal */
    }
  }, [
    activeProfileId,
    profileName,
    company,
    stage,
    interviewNotes,
    resumeText,
    resumeFileName,
    jobDescription,
    isHydrated,
    isApprovedUser,
  ]);

  useEffect(() => {
    if (isApprovedUser) {
      const raw = readAppSession(APP_SESSION_KEYS.interviewDraft);
      if (raw) {
        try {
          const draft = JSON.parse(raw) as InterviewContextFields & {
            activeProfileId?: string | null;
          };
          if (typeof draft.activeProfileId === "string") {
            setActiveProfileId(draft.activeProfileId);
          }
          if (typeof draft.name === "string" && draft.name.trim()) {
            setProfileName(draft.name);
          }
          if (typeof draft.company === "string") {
            setCompany(draft.company);
          }
          if (typeof draft.stage === "string") {
            setStage(draft.stage);
          }
          if (typeof draft.interviewNotes === "string") {
            setInterviewNotes(draft.interviewNotes);
          }
          if (draft.resumeText !== undefined) setResumeText(draft.resumeText);
          if (draft.resumeFileName !== undefined) {
            setResumeFileName(draft.resumeFileName);
          }
          if (typeof draft.jobDescription === "string") {
            setJobDescription(draft.jobDescription);
          }
        } catch {
          /* ignore corrupt draft */
        }
      }
      setIsHydrated(false);
      void fetchContext();
    } else {
      const localCtx = readLocalInterviewContext();
      syncDraftFromServer(localCtx);
      lastSavedSnapshotRef.current = JSON.stringify({
        interviewNotes: (localCtx.interviewNotes ?? "").trim(),
        resumeText: localCtx.resumeText ?? null,
        resumeFileName: localCtx.resumeFileName ?? null,
        jobDescription: (localCtx.jobDescription ?? "").trim(),
      });
      setIsHydrated(true);
      setIsLoading(false);
      setError(null);
    }
  }, [extendedUser?.id, isApprovedUser, fetchContext, syncDraftFromServer]);

  const updateContext = useCallback(
    async (fields: InterviewContextFields): Promise<boolean> => {
      if (!isApprovedUser) {
        const nextLocal: UserInterviewContext = {
          interviewNotes:
            fields.interviewNotes !== undefined
              ? fields.interviewNotes
              : context.interviewNotes,
          resumeText:
            fields.resumeText !== undefined
              ? fields.resumeText
              : context.resumeText,
          resumeFileName:
            fields.resumeFileName !== undefined
              ? fields.resumeFileName
              : context.resumeFileName,
          jobDescription:
            fields.jobDescription !== undefined
              ? fields.jobDescription
              : context.jobDescription,
          updatedAt: new Date().toISOString(),
        };
        writeLocalInterviewContext(nextLocal);
        setContext(nextLocal);
        setIsHydrated(true);
        setError(null);
        lastSavedSnapshotRef.current = JSON.stringify({
          interviewNotes: (nextLocal.interviewNotes ?? "").trim(),
          resumeText: nextLocal.resumeText ?? null,
          resumeFileName: nextLocal.resumeFileName ?? null,
          jobDescription: (nextLocal.jobDescription ?? "").trim(),
        });
        return true;
      }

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
            lastSavedSnapshotRef.current = buildSnapshot({
              profileId: data.profile.id,
              name: data.profile.name,
              company: data.profile.company ?? "",
              stage: data.profile.stage ?? "",
              interviewNotes: data.profile.interviewNotes ?? "",
              resumeText: data.profile.resumeText,
              resumeFileName: data.profile.resumeFileName,
              jobDescription: data.profile.jobDescription ?? "",
        });
            trackAnalyticsEvent("interview_context_updated", {
              has_resume: Boolean(data.profile.resumeText?.trim()),
              has_jd: Boolean(data.profile.jobDescription?.trim()),
              has_notes: Boolean(data.profile.interviewNotes?.trim()),
              has_company: Boolean(data.profile.company?.trim()),
              has_stage: Boolean(data.profile.stage?.trim()),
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
          lastSavedSnapshotRef.current = buildSnapshot({
            profileId: data.profile.id,
            name: data.profile.name,
            company: data.profile.company ?? "",
            stage: data.profile.stage ?? "",
            interviewNotes: data.profile.interviewNotes ?? "",
            resumeText: data.profile.resumeText,
            resumeFileName: data.profile.resumeFileName,
            jobDescription: data.profile.jobDescription ?? "",
          });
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
    [activeProfileId, fetchContext, isApprovedUser],
  );

  const saveContext = useCallback(async () => {
    if (!isHydrated) return false;
    clearDebounceTimer();
    if (!isApprovedUser) {
      return updateContext({
        interviewNotes: interviewNotes.trim() || null,
        resumeText,
        resumeFileName,
        jobDescription: jobDescription.trim() || null,
      });
    }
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
  ]);

  // Debounced server sync — drafts already persist to sessionStorage on change.
  useEffect(() => {
    if (!isApprovedUser || !isHydrated || isLoading || isSwitchingProfile) {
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

  const setResumeParsed = useCallback((text: string, fileName: string) => {
    setResumeText(text);
    setResumeFileName(fileName);
  }, []);

  const clearResume = useCallback(() => {
    setResumeText(null);
    setResumeFileName(null);
  }, []);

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
      setProfileName,
      setCompany,
      setStage,
      setInterviewNotes,
      setJobDescription,
      setResumeParsed,
      clearResume,
      isLoading,
      isSaving,
      isSwitchingProfile,
      isHydrated,
      isSynced,
      maxProfiles: MAX_INTERVIEW_PROFILES,
      error,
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
      setResumeParsed,
      clearResume,
      isLoading,
      isSaving,
      isSwitchingProfile,
      isHydrated,
      isSynced,
      error,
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
