"use client";

import {
  Clock,
  ListChecks,
  Minimize2,
  RefreshCw,
  Settings,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { AppAnnouncements } from "@/components/announcements/AppAnnouncements";
import { AppBackdrop, useAppBackdrop } from "@/components/AppBackdropContext";
import { LogoMark } from "@/components/brand/v-logo";
import { CompactCopilot } from "@/components/CompactCopilot";
import { Copilot } from "@/components/copilot";
import { useCopilotSession } from "@/components/CopilotSessionProvider";
import History from "@/components/History";
import { useInterviewContext } from "@/components/InterviewContextProvider";
import {
  CURRENT_TERMS_VERSION,
  hasAcceptedCurrentTerms,
  hasTrackedCurrentTerms,
  markCurrentTermsTracked,
} from "@/components/legal/TermsPrivacyModal";
import { PreflightDrawer } from "@/components/PreflightDrawer";
import { QuestionAssistant } from "@/components/QuestionAssistant";
import { ScreenRecordingOnboard } from "@/components/ScreenRecordingOnboard";
<<<<<<< HEAD
import type { SettingsSection } from "@/components/settings/constants";
=======
import { SessionUndoToast } from "@/components/SessionUndoToast";
>>>>>>> origin/stitch/safe-session-reset-undo-archive-debrief-jm0-f1a99e60-a8fb-4f2d-a26c-8d111a9c2ef5
import SettingsPanel from "@/components/SettingsPanel";
import { AlertBanner } from "@/components/shell/AlertBanner";
import { SignalStrip } from "@/components/shell/SignalStrip";
import { UserMenu } from "@/components/shell/UserMenu";
import { WorkspaceTabs } from "@/components/shell/WorkspaceTabs";
import { useTab } from "@/components/TabContext";
import { useTranscription } from "@/components/TranscriptionContext";
import { Button } from "@/components/ui/button";
import { useCaptureAndAsk } from "@/hooks/useCaptureAndAsk";
import { useClickThrough } from "@/hooks/useClickThrough";
import { useGlobalShortcuts } from "@/hooks/useGlobalShortcuts";
import {
  COMPACT_HEIGHT_IDLE,
  useCompactWindowSize,
} from "@/hooks/useCompactWindowSize";
import { useExport } from "@/hooks/useExport";
import { useNotes } from "@/hooks/useNotes";
import {
  asAppSessionUser,
  authClient,
  isApprovedSessionUser,
  signOutAndTrack,
} from "@/lib/auth-client";
import { requestSignIn } from "@/lib/auth-events";
import { type ByokStatus, getByokStatus, isByokReady } from "@/lib/byok-local";
import { APP_DISPLAY_NAME } from "@/lib/constant";
import {
  detectPreflightPlatform,
  isPreflightVerified,
  PREFLIGHT_OPEN_EVENT,
} from "@/lib/preflight";
import { trackEvent } from "@/lib/session-tracking";
import { cn } from "@/lib/utils";

export default function MainPage() {
  const {
    activeTab,
    setActiveTab,
    toggleSettings,
    exitSettings,
    compactMode,
    setCompactMode,
  } = useTab();
  const [byokReady, setByokReady] = useState(true);
  const [byokStatus, setByokStatus] = useState<ByokStatus | null>(null);
  const [preflightOpen, setPreflightOpen] = useState(false);
  const [preflightVerified, setPreflightVerified] = useState(true);
  const [settingsSection, setSettingsSection] =
    useState<SettingsSection>("llm");
  const preflightDismissedRef = useRef(false);
  const activeTabRef = useRef(activeTab);
  activeTabRef.current = activeTab;
  const { isElectron } = useAppBackdrop();
  const { saveContext } = useInterviewContext();
  const {
    errorMessage: sttError,
    dismissError: dismissSttError,
    startSession,
    stopSession,
    isActive: isTranscribing,
  } = useTranscription();
  const {
    archivedSessions,
    restoreSessionSnapshot,
    updateSessionDebrief,
    deleteSessionArchive,
  } = useCopilotSession();
  const { data: session, refetch: refetchSession } = authClient.useSession();
  const extendedUser = asAppSessionUser(session?.user);
  const isApprovedUser = isApprovedSessionUser(session?.user);
  const isPendingApproval = Boolean(
    extendedUser?.id && !extendedUser.isBanned && !extendedUser.isApproved,
  );
  const [checkingApproval, setCheckingApproval] = useState(false);
  const [compactHeight, setCompactHeight] = useState(COMPACT_HEIGHT_IDLE);

  const {
    notes,
    pagination,
    isLoading: notesLoading,
    error: notesError,
    fetchNotes,
    createNote,
    deleteNote,
  } = useNotes({ initialLimit: 8 });

  const { isExporting, error: exportError, exportNotes } = useExport();
  const [saveNoteError, setSaveNoteError] = useState<string | null>(null);
  const [captureError, setCaptureError] = useState<string | null>(null);
  const [dismissedErrorText, setDismissedErrorText] = useState<string | null>(
    null,
  );
  const topError =
    sttError ??
    saveNoteError ??
    captureError ??
    notesError ??
    exportError ??
    null;
  const visibleTopError =
    topError && topError !== dismissedErrorText ? topError : null;
  const isTopErrorStt = Boolean(
    visibleTopError && sttError && visibleTopError === sttError,
  );
  useEffect(() => {
    if (!topError && dismissedErrorText !== null) {
      setDismissedErrorText(null);
    }
  }, [topError, dismissedErrorText]);
  const handleDismissTopError = useCallback(() => {
    if (sttError) dismissSttError();
    setSaveNoteError(null);
    setCaptureError(null);
    setDismissedErrorText(topError);
  }, [dismissSttError, sttError, topError]);

  useCaptureAndAsk({
    compactMode,
    setActiveTab,
    onError: setCaptureError,
  });
  useGlobalShortcuts({
    compactMode,
    byokReady,
    activeTab,
    setActiveTab,
  });
  useCompactWindowSize(compactMode, compactHeight);

  useEffect(() => {
    if (!compactMode) setCompactHeight(COMPACT_HEIGHT_IDLE);
  }, [compactMode]);

  useClickThrough(compactMode, isElectron);

  const setCompactModePersisted = useCallback(
    (next: boolean) => {
      setCompactMode(next);
      void saveContext();
    },
    [saveContext, setCompactMode],
  );

  const handleOpenSettingsFromCompact = useCallback(() => {
    setCompactModePersisted(false);
    setActiveTab("settings");
  }, [setActiveTab, setCompactModePersisted]);

  useEffect(() => {
    const onExitCompactHotkey = (e: KeyboardEvent) => {
      if (!compactMode) return;
      if (e.altKey && e.shiftKey && e.code === "KeyF") {
        e.preventDefault();
        setCompactModePersisted(false);
      }
    };
    window.addEventListener("keydown", onExitCompactHotkey);
    return () => window.removeEventListener("keydown", onExitCompactHotkey);
  }, [compactMode, setCompactModePersisted]);

  useEffect(() => {
    fetchNotes(1);
  }, [fetchNotes]);

  useEffect(() => {
    let cancelled = false;
    const syncByokGate = () => {
      void getByokStatus()
        .then((status) => {
          if (cancelled) return;
          setByokStatus(status);
          const ready = isByokReady(status);
          const platform = detectPreflightPlatform();
          const verified = isPreflightVerified(status, platform);
          setByokReady(ready);
          setPreflightVerified(verified);
          if (!ready) {
            setCompactMode(false);
          }
          if (
            (!ready || !verified) &&
            !preflightDismissedRef.current &&
            activeTabRef.current !== "settings"
          ) {
            setPreflightOpen(true);
          }
        })
        .catch(() => {
          /* ignore */
        });
    };
    syncByokGate();

    const onOpenPreflight = () => {
      setCompactMode(false);
      setPreflightOpen(true);
    };

    if (isApprovedUser && hasAcceptedCurrentTerms() && !hasTrackedCurrentTerms()) {
      trackEvent("terms_accepted", {
        metadata: { termsVersion: CURRENT_TERMS_VERSION },
      });
      markCurrentTermsTracked();
    }

    window.addEventListener("byok:updated", syncByokGate);
    window.addEventListener(PREFLIGHT_OPEN_EVENT, onOpenPreflight);
    return () => {
      cancelled = true;
      window.removeEventListener("byok:updated", syncByokGate);
      window.removeEventListener(PREFLIGHT_OPEN_EVENT, onOpenPreflight);
    };
  }, [isApprovedUser, setActiveTab, setCompactMode]);

  const handleSaveNote = useCallback(
    async (content: string, tag: string): Promise<boolean> => {
      setSaveNoteError(null);
      const saved = await createNote(content, tag);
      if (!saved) {
        setSaveNoteError("Failed to save note. Please try again.");
        return false;
      }
      return true;
    },
    [createNote],
  );

  const handleLogout = useCallback(() => signOutAndTrack(), []);
  const handleRequestSignIn = useCallback(() => requestSignIn(), []);
  const handleCheckApprovalStatus = useCallback(async () => {
    if (checkingApproval) return;
    setCheckingApproval(true);
    try {
      await refetchSession({ query: { disableCookieCache: true } });
    } catch {
      /* ignore */
    } finally {
      setCheckingApproval(false);
    }
  }, [checkingApproval, refetchSession]);

  const handleResumeSession = useCallback(
    (snapshot: (typeof archivedSessions)[number]) => {
      restoreSessionSnapshot(snapshot);
      setActiveTab("copilot");
    },
    [restoreSessionSnapshot, setActiveTab],
  );

  return (
    <div
      className={cn(
        "flex h-screen flex-col overflow-hidden",
        isElectron ? "bg-transparent" : "app-page-bg",
      )}
    >
      <AppBackdrop clipToNavbar={compactMode} />

      {!isElectron && !compactMode && (
        <header className="sticky top-0 z-40 border-b border-border-default bg-surface-raised">
          <SignalStrip activeTab={activeTab} />
          <nav
            className="mx-auto flex h-12 max-w-6xl items-center gap-3 px-4 sm:gap-4 sm:px-6"
            aria-label="Primary navigation"
          >
            <div className="flex min-w-0 shrink-0 items-center gap-2">
              <LogoMark size="sm" />
              <p className="hidden truncate text-sm font-semibold tracking-tight text-text-primary sm:block">
                {APP_DISPLAY_NAME}
              </p>
            </div>

            <WorkspaceTabs
              activeTab={activeTab}
              onTabChange={setActiveTab}
              variant="header"
              className="min-w-0 flex-1 justify-center"
            />

            <div className="ml-auto flex shrink-0 items-center gap-1.5 sm:gap-2">
                <UserMenu
                user={session?.user ?? null}
                pendingApproval={isPendingApproval}
                  onLogout={() => void handleLogout()}
                onSignIn={handleRequestSignIn}
                  variant="header"
                className="flex"
                />
              <Button
                type="button"
                variant={preflightOpen ? "secondary" : "ghost"}
                size="sm"
                onClick={() => setPreflightOpen(true)}
                title="Preflight Check — verify keys and system audio"
                aria-label="Open Preflight Check"
                className="relative gap-1.5"
              >
                <ListChecks className="h-3.5 w-3.5 shrink-0" aria-hidden />
                <span className="hidden md:inline">Preflight</span>
                {(!byokReady || !preflightVerified) && !preflightOpen && (
                  <span
                    aria-hidden
                    className="h-1.5 w-1.5 rounded-full bg-warning"
                  />
                )}
              </Button>
              <Button
                type="button"
                variant={activeTab === "settings" ? "secondary" : "ghost"}
                size="sm"
                onClick={toggleSettings}
                title={
                  byokReady
                    ? "Settings (⌥S / Alt+S)"
                    : "Configure API keys in Settings (⌥S / Alt+S)"
                }
                aria-label="Open Settings"
                className="relative gap-1.5"
              >
                <Settings className="h-3.5 w-3.5 shrink-0" aria-hidden />
                <span className="hidden md:inline">Settings</span>
                {!byokReady && activeTab !== "settings" && (
                  <span
                    aria-hidden
                    className="h-1.5 w-1.5 rounded-full bg-warning"
                  />
                )}
              </Button>
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={() => setCompactModePersisted(true)}
                title="Compact layout (picture-in-picture style)"
                aria-label="Switch to compact mode"
                className="gap-1.5"
              >
                <Minimize2 className="h-3.5 w-3.5 shrink-0" aria-hidden />
                <span className="hidden lg:inline">Compact</span>
              </Button>
            </div>
          </nav>
        </header>
      )}

      <div
        className={cn(
          "flex min-h-0 flex-1 flex-col overflow-hidden",
          isElectron && "pt-8",
        )}
      >
        <AppAnnouncements hideBanners={compactMode} />

        {!compactMode && isPendingApproval && (
          <div
            role="status"
            className="mx-3 mt-2 flex shrink-0 flex-wrap items-center justify-between gap-2 rounded-md border border-info/25 bg-info/10 px-3 py-1.5 text-xs text-text-secondary"
          >
            <div className="flex min-w-0 items-center gap-2">
              <Clock className="h-3.5 w-3.5 shrink-0 text-info" aria-hidden />
              <span className="truncate">
                Cloud sync is pending approval — running in local BYOK mode.
              </span>
            </div>
            <div className="flex shrink-0 items-center gap-1.5">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="h-6 gap-1 px-2 text-[11px] text-info hover:bg-info/15 hover:text-info"
                onClick={() => void handleCheckApprovalStatus()}
                disabled={checkingApproval}
              >
                <RefreshCw
                  className={cn("h-3 w-3", checkingApproval && "animate-spin")}
                />
                {checkingApproval ? "Checking…" : "Check status"}
              </Button>
            </div>
          </div>
        )}

        {!compactMode && visibleTopError && (
          <AlertBanner
            message={visibleTopError}
            onDismiss={handleDismissTopError}
            className="mx-3 mt-2 shrink-0 rounded-md"
          />
        )}

        <main className="min-h-0 flex-1 overflow-hidden">
          <div className="h-full min-h-0">
            <div
              className={cn(
                "flex h-full min-h-0 flex-col",
                compactMode && "hidden",
              )}
              aria-hidden={compactMode}
            >
              <div
                id="panel-copilot"
                role="tabpanel"
                aria-labelledby="tab-copilot"
                className={cn(
                  "h-full min-h-0 transition-opacity duration-150",
                  activeTab === "copilot"
                    ? "flex flex-col opacity-100"
                    : "hidden opacity-0",
                )}
              >
                <Copilot
                  addInSavedData={({ data, tag }) => handleSaveNote(data, tag)}
                  isActive={activeTab === "copilot" && !compactMode}
                />
              </div>

              <div
                id="panel-ask-ai"
                role="tabpanel"
                aria-labelledby="tab-ask-ai"
                className={cn(
                  "h-full min-h-0 transition-opacity duration-150",
                  activeTab === "ask-ai"
                    ? "flex flex-col opacity-100"
                    : "hidden opacity-0",
                )}
              >
                <QuestionAssistant
                  isActive={activeTab === "ask-ai" && !compactMode}
                onSaveToNotes={handleSaveNote}
                />
              </div>

              <div
                id="panel-notes"
                role="tabpanel"
                aria-labelledby="tab-notes"
                className={cn(
                  "h-full min-h-0 overflow-hidden transition-opacity duration-150",
                  activeTab === "notes"
                    ? "flex flex-col opacity-100"
                    : "hidden opacity-0",
                )}
              >
                <div className="h-full min-h-0 flex-1 overflow-hidden">
                  <History
                    notes={notes}
                  archivedSessions={archivedSessions}
                    pagination={pagination}
                    isLoading={notesLoading}
                    onPageChange={(page) => fetchNotes(page)}
                    onSearch={(q, tag) => fetchNotes(1, q, tag)}
                    onDelete={deleteNote}
                  onDeleteSession={deleteSessionArchive}
                  onResumeSession={handleResumeSession}
                  onUpdateSessionDebrief={updateSessionDebrief}
                    onExport={exportNotes}
                    isExporting={isExporting}
                  isCloudSyncEnabled={isApprovedUser}
                  isPendingApproval={isPendingApproval}
                  onSignIn={handleRequestSignIn}
                  />
                </div>
              </div>

              <div
                id="panel-settings"
                role="tabpanel"
                aria-label="Settings"
                className={cn(
                  "h-full min-h-0 overflow-hidden transition-opacity duration-150",
                  activeTab === "settings"
                    ? "flex flex-col opacity-100"
                    : "hidden opacity-0",
                )}
              >
                <div className="h-full min-h-0 flex-1 overflow-hidden">
                <SettingsPanel
                  onBack={exitSettings}
                  initialSection={settingsSection}
                  onOpenPreflight={() => setPreflightOpen(true)}
                />
                </div>
              </div>
            </div>

            {compactMode && (
              <div className="flex h-full min-h-0 flex-col">
                <CompactCopilot
                  addInSavedData={({ data, tag }) => handleSaveNote(data, tag)}
                  onExitCompact={() => setCompactModePersisted(false)}
                  onCompactHeightChange={setCompactHeight}
                topError={visibleTopError}
                isSttError={isTopErrorStt}
                onDismissTopError={handleDismissTopError}
                onOpenSettings={handleOpenSettingsFromCompact}
                />
              </div>
            )}
          </div>
        </main>
      </div>

      <PreflightDrawer
        open={preflightOpen}
        status={byokStatus}
        isElectron={isElectron}
        isTranscribing={isTranscribing}
        onClose={() => {
          preflightDismissedRef.current = true;
          setPreflightOpen(false);
        }}
        onEditSettings={(section) => {
          preflightDismissedRef.current = true;
          setSettingsSection(section);
          setActiveTab("settings");
        }}
        onStartLiveCopilot={async () => {
          preflightDismissedRef.current = true;
          setActiveTab("copilot");
          await startSession();
        }}
        onStopLiveCopilot={stopSession}
        onVerified={() => setPreflightVerified(true)}
      />

      <ScreenRecordingOnboard suppressed={preflightOpen} />
      <SessionUndoToast />
    </div>
  );
}
