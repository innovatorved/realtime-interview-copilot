"use client";

import { ListChecks, PictureInPicture2, Settings } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { AppAnnouncements } from "@/components/announcements/AppAnnouncements";
import { AppBackdrop, useAppBackdrop } from "@/components/AppBackdropContext";
import { LogoMark } from "@/components/brand/v-logo";
import {
  CompactCopilot,
  type TopErrorSource,
} from "@/components/CompactCopilot";
import { Copilot } from "@/components/copilot";
import { useCopilotSession } from "@/components/CopilotSessionProvider";
import History from "@/components/History";
import { useInterviewContextSelector } from "@/components/InterviewContextProvider";
import {
  CURRENT_TERMS_VERSION,
  hasAcceptedCurrentTerms,
  hasTrackedCurrentTerms,
  markCurrentTermsTracked,
} from "@/components/legal/TermsPrivacyModal";
import { PreflightDrawer } from "@/components/PreflightDrawer";
import { MockInterviewWorkspace } from "@/components/MockInterviewWorkspace";
import { QuestionAssistant } from "@/components/QuestionAssistant";
import { ScreenRecordingOnboard } from "@/components/ScreenRecordingOnboard";
import { SessionUndoToast } from "@/components/SessionUndoToast";
import type { SettingsSection } from "@/components/settings/constants";
import SettingsPanel from "@/components/SettingsPanel";
import { AlertBanner } from "@/components/shell/AlertBanner";
import { PageMain } from "@/components/shell/PageMain";
import { SignalStrip } from "@/components/shell/SignalStrip";
import { UserMenu } from "@/components/shell/UserMenu";
import { WorkspaceTabs } from "@/components/shell/WorkspaceTabs";
import { useTab } from "@/components/TabContext";
import {
  useTranscriptionActions,
  useTranscriptionSession,
} from "@/components/TranscriptionContext";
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
import { authClient, signOutAndTrack } from "@/lib/auth-client";
import { type ByokStatus, getByokStatus, isByokReady } from "@/lib/byok-local";
import { APP_DISPLAY_NAME } from "@/lib/constant";
import type { ArchivedSessionSnapshot } from "@/lib/interview-memory";
import {
  detectPreflightPlatform,
  isPreflightDismissed,
  isPreflightVerified,
  PREFLIGHT_OPEN_EVENT,
  savePreflightDismissed,
} from "@/lib/preflight";
import { trackEvent } from "@/lib/session-tracking";
import type { HistoryData } from "@/lib/types";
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
  const [byokReady, setByokReady] = useState<boolean | null>(null);
  const [byokStatus, setByokStatus] = useState<ByokStatus | null>(null);
  const [preflightOpen, setPreflightOpen] = useState(false);
  const [preflightVerified, setPreflightVerified] = useState(true);
  const [settingsSection, setSettingsSection] =
    useState<SettingsSection>("llm");
  const preflightDismissedRef = useRef(false);
  const activeTabRef = useRef(activeTab);
  activeTabRef.current = activeTab;
  const { isElectron, compactWidthPreset } = useAppBackdrop();
  const saveContext = useInterviewContextSelector((s) => s.saveContext);
  const { errorMessage: sttError, isActive: isTranscribing } =
    useTranscriptionSession();
  const {
    dismissError: dismissSttError,
    startSession,
    stopSession,
  } = useTranscriptionActions();
  const {
    archivedSessions,
    archivedSessionDetails,
    ensureArchiveIndexLoaded,
    loadArchivedSessionDetail,
    restoreSessionSnapshot,
    updateSessionDebrief,
    deleteSessionArchive,
  } = useCopilotSession();
  const { data: session } = authClient.useSession();
  const [compactHeight, setCompactHeight] = useState(COMPACT_HEIGHT_IDLE);

  const {
    notes,
    pagination,
    isLoading: notesLoading,
    error: notesError,
    clearError: clearNotesError,
    fetchNotes,
    createNote,
    deleteNote,
  } = useNotes({ initialLimit: 8 });

  const {
    isExporting,
    error: exportError,
    clearError: clearExportError,
    exportNotes,
    exportSessions,
  } = useExport();
  const [saveNoteError, setSaveNoteError] = useState<string | null>(null);
  const [captureError, setCaptureError] = useState<string | null>(null);
  const topError =
    sttError ??
    saveNoteError ??
    captureError ??
    notesError ??
    exportError ??
    null;
  const topErrorSource: TopErrorSource = sttError
    ? "stt"
    : saveNoteError
      ? "saveNote"
      : captureError
        ? "capture"
        : notesError
          ? "notes"
          : exportError
            ? "export"
            : null;
  const handleDismissTopError = useCallback(() => {
    if (sttError) dismissSttError();
    setSaveNoteError(null);
    setCaptureError(null);
    clearNotesError();
    clearExportError();
  }, [clearExportError, clearNotesError, dismissSttError, sttError]);

  useCaptureAndAsk({
    compactMode,
    setActiveTab,
    onError: setCaptureError,
  });
  useGlobalShortcuts({
    compactMode,
    byokReady: byokReady === true,
    activeTab,
    setActiveTab,
  });
  useCompactWindowSize(compactMode, compactHeight, compactWidthPreset);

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
    setSettingsSection("llm");
    setActiveTab("settings");
  }, [setActiveTab, setCompactModePersisted]);

  const handleOpenLlmSettings = useCallback(() => {
    setSettingsSection("llm");
    setActiveTab("settings");
  }, [setActiveTab]);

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
    if (activeTab === "notes" && !compactMode) {
      void ensureArchiveIndexLoaded();
    }
  }, [activeTab, compactMode, ensureArchiveIndexLoaded]);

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
            !ready &&
            !preflightDismissedRef.current &&
            !isPreflightDismissed() &&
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

    if (hasAcceptedCurrentTerms() && !hasTrackedCurrentTerms()) {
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
  }, [setActiveTab, setCompactMode]);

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

  const addInSavedData = useCallback(
    ({ data, tag }: HistoryData) => handleSaveNote(data, tag),
    [handleSaveNote],
  );

  const handleLogout = useCallback(() => signOutAndTrack(), []);

  const handleResumeSession = useCallback(
    (snapshot: ArchivedSessionSnapshot) => {
      if (
        snapshot.sessionKind === "practice" ||
        snapshot.reason === "mock-complete"
      ) {
        setActiveTab("mock");
        return;
      }
      void restoreSessionSnapshot(snapshot);
      setActiveTab("copilot");
    },
    [restoreSessionSnapshot, setActiveTab],
  );

  return (
    <div
      className={cn(
        compactMode
          ? "flex h-screen flex-col overflow-hidden"
          : "flex min-h-dvh flex-col overflow-x-clip overflow-y-auto md:h-screen md:overflow-hidden",
        isElectron ? "bg-transparent" : "app-page-bg",
      )}
    >
      <AppBackdrop clipToNavbar={compactMode} />

      {!isElectron && !compactMode && (
        <header className="sticky top-0 z-40 border-b border-border-default bg-surface-raised">
          <SignalStrip activeTab={activeTab} />
          <nav
            className="mx-auto flex min-h-12 max-w-6xl flex-wrap items-center gap-x-2 gap-y-1.5 px-3 py-1.5 sm:gap-x-4 sm:px-6"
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
              className="min-w-0 flex-1 flex-wrap justify-center"
            />

            <div className="ml-auto flex shrink-0 flex-wrap items-center gap-1 sm:gap-2">
              {session?.user && (
                <UserMenu
                  user={session.user}
                  onLogout={() => void handleLogout()}
                  variant="header"
                />
              )}
              <Button
                type="button"
                variant={preflightOpen ? "secondary" : "ghost"}
                size="sm"
                onClick={() => setPreflightOpen(true)}
                title="Preflight Check — verify keys and system audio"
                aria-label="Open Preflight Check"
                className="relative h-7 w-7 gap-1.5 px-0 sm:h-8 sm:w-auto sm:px-2.5"
              >
                <ListChecks className="h-3.5 w-3.5 shrink-0" aria-hidden />
                <span className="hidden md:inline">Preflight</span>
                {(byokReady === false || !preflightVerified) &&
                  !preflightOpen && (
                    <span
                      aria-hidden
                      className="absolute right-1 top-1 h-1.5 w-1.5 rounded-full bg-warning sm:static"
                    />
                  )}
              </Button>
              <Button
                type="button"
                variant={activeTab === "settings" ? "secondary" : "ghost"}
                size="sm"
                onClick={toggleSettings}
                title={
                  byokReady !== false
                    ? "Settings (⌥S / Alt+S)"
                    : "Configure API keys in Settings (⌥S / Alt+S)"
                }
                aria-label="Open Settings"
                className="relative h-7 w-7 gap-1.5 px-0 sm:h-8 sm:w-auto sm:px-2.5"
              >
                <Settings className="h-3.5 w-3.5 shrink-0" aria-hidden />
                <span className="hidden md:inline">Settings</span>
                {byokReady === false && activeTab !== "settings" && (
                  <span
                    aria-hidden
                    className="absolute right-1 top-1 h-1.5 w-1.5 rounded-full bg-warning sm:static"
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
                className="h-7 w-7 gap-1.5 px-0 sm:h-8 sm:w-auto sm:px-2.5"
              >
                <PictureInPicture2
                  className="h-3.5 w-3.5 shrink-0"
                  aria-hidden
                />
                <span className="hidden lg:inline">Compact</span>
              </Button>
            </div>
          </nav>
        </header>
      )}

      <div
        className={cn(
          "flex min-h-0 flex-1 flex-col md:overflow-hidden",
          isElectron && "pt-[var(--titlebar-height,2rem)]",
        )}
      >
        <AppAnnouncements hideBanners={compactMode} hidePopups={compactMode} />

        {!compactMode && topError && (
          <AlertBanner
            message={topError}
            onDismiss={handleDismissTopError}
            className="mx-3 mt-2 shrink-0 rounded-lg"
          />
        )}

        <PageMain className="flex min-h-0 flex-1 flex-col md:overflow-hidden">
          <div className="flex min-h-0 flex-1 flex-col md:h-full">
            <div
              className={cn(
                "flex min-h-0 flex-1 flex-col md:h-full",
                compactMode && "hidden",
              )}
              aria-hidden={compactMode}
            >
              <div
                id="panel-copilot"
                role="tabpanel"
                aria-labelledby="tab-copilot"
                className={cn(
                  "min-h-0 flex-1 transition-opacity duration-150 md:h-full",
                  activeTab === "copilot"
                    ? "flex flex-col opacity-100"
                    : "hidden opacity-0",
                )}
              >
                <Copilot
                  addInSavedData={addInSavedData}
                  isActive={activeTab === "copilot" && !compactMode}
                  onOpenLlmSettings={handleOpenLlmSettings}
                />
              </div>

              <div
                id="panel-mock"
                role="tabpanel"
                aria-labelledby="tab-mock"
                className={cn(
                  "min-h-0 flex-1 transition-opacity duration-150 md:h-full md:overflow-hidden",
                  activeTab === "mock"
                    ? "flex flex-col opacity-100"
                    : "hidden opacity-0",
                )}
              >
                <MockInterviewWorkspace
                  addInSavedData={addInSavedData}
                  isActive={activeTab === "mock" && !compactMode}
                  onOpenNotes={() => setActiveTab("notes")}
                  onOpenSettings={() => {
                    setSettingsSection("llm");
                    setActiveTab("settings");
                  }}
                />
              </div>

              <div
                id="panel-ask-ai"
                role="tabpanel"
                aria-labelledby="tab-ask-ai"
                className={cn(
                  "min-h-0 flex-1 transition-opacity duration-150 md:h-full",
                  activeTab === "ask-ai"
                    ? "flex flex-col opacity-100"
                    : "hidden opacity-0",
                )}
              >
                <QuestionAssistant
                  addInSavedData={addInSavedData}
                  isActive={activeTab === "ask-ai" && !compactMode}
                />
              </div>

              <div
                id="panel-notes"
                role="tabpanel"
                aria-labelledby="tab-notes"
                className={cn(
                  "min-h-0 flex-1 transition-opacity duration-150 md:h-full md:overflow-hidden",
                  activeTab === "notes"
                    ? "flex flex-col opacity-100"
                    : "hidden opacity-0",
                )}
              >
                <div className="flex min-h-0 flex-1 flex-col md:h-full md:overflow-hidden">
                  <History
                    notes={notes}
                    archivedSessions={archivedSessions}
                    archivedSessionDetails={archivedSessionDetails}
                    isActive={activeTab === "notes" && !compactMode}
                    pagination={pagination}
                    isLoading={notesLoading}
                    onPageChange={(page) => fetchNotes(page)}
                    onSearch={(q, tag) => fetchNotes(1, q, tag)}
                    onDelete={deleteNote}
                    onDeleteSession={deleteSessionArchive}
                    onLoadSessionDetail={loadArchivedSessionDetail}
                    onResumeSession={handleResumeSession}
                    onUpdateSessionDebrief={updateSessionDebrief}
                    onExport={exportNotes}
                    onExportSessions={exportSessions}
                    isExporting={isExporting}
                  />
                </div>
              </div>

              <div
                id="panel-settings"
                role="region"
                aria-label="Settings"
                className={cn(
                  "min-h-0 flex-1 transition-opacity duration-150 md:h-full md:overflow-hidden",
                  activeTab === "settings"
                    ? "flex flex-col opacity-100"
                    : "hidden opacity-0",
                )}
              >
                <div className="flex min-h-0 flex-1 flex-col md:h-full md:overflow-hidden">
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
                  addInSavedData={addInSavedData}
                  onExitCompact={() => setCompactModePersisted(false)}
                  onCompactHeightChange={setCompactHeight}
                  topError={topError}
                  topErrorSource={topErrorSource}
                  onDismissTopError={handleDismissTopError}
                  onOpenSettings={handleOpenSettingsFromCompact}
                />
              </div>
            )}
          </div>
        </PageMain>
      </div>

      <PreflightDrawer
        open={preflightOpen}
        status={byokStatus}
        isElectron={isElectron}
        isTranscribing={isTranscribing}
        onClose={() => {
          preflightDismissedRef.current = true;
          savePreflightDismissed();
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
        onTryMockInterview={() => {
          preflightDismissedRef.current = true;
          setPreflightOpen(false);
          setActiveTab("mock");
        }}
        onVerified={() => setPreflightVerified(true)}
      />

      {byokReady === true && (
        <ScreenRecordingOnboard
          suppressed={preflightOpen}
          suppressPassive={activeTab === "settings"}
        />
      )}
      <SessionUndoToast />
    </div>
  );
}
