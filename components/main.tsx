"use client";

import { Minimize2, Settings } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { AppAnnouncements } from "@/components/announcements/AppAnnouncements";
import { AppBackdrop, useAppBackdrop } from "@/components/AppBackdropContext";
import { LogoMark } from "@/components/brand/v-logo";
import { CompactCopilot } from "@/components/CompactCopilot";
import { Copilot } from "@/components/copilot";
import History from "@/components/History";
import { useInterviewContext } from "@/components/InterviewContextProvider";
import {
  CURRENT_TERMS_VERSION,
  hasAcceptedCurrentTerms,
  hasTrackedCurrentTerms,
  markCurrentTermsTracked,
} from "@/components/legal/TermsPrivacyModal";
import { QuestionAssistant } from "@/components/QuestionAssistant";
import { ScreenRecordingOnboard } from "@/components/ScreenRecordingOnboard";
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
import { authClient, signOutAndTrack } from "@/lib/auth-client";
import { getByokStatus, isByokReady } from "@/lib/byok-local";
import { APP_DISPLAY_NAME } from "@/lib/constant";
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
  const { isElectron } = useAppBackdrop();
  const { saveContext } = useInterviewContext();
  const { errorMessage: sttError, dismissError: dismissSttError } =
    useTranscription();
  const { data: session } = authClient.useSession();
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
          const ready = isByokReady(status);
          setByokReady(ready);
          if (!ready) {
            setCompactMode(false);
            setActiveTab("settings");
          }
        })
        .catch(() => {
          /* ignore */
        });
    };
    syncByokGate();

    if (hasAcceptedCurrentTerms() && !hasTrackedCurrentTerms()) {
      trackEvent("terms_accepted", {
        metadata: { termsVersion: CURRENT_TERMS_VERSION },
      });
      markCurrentTermsTracked();
    }

    window.addEventListener("byok:updated", syncByokGate);
    return () => {
      cancelled = true;
      window.removeEventListener("byok:updated", syncByokGate);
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

  const handleLogout = useCallback(() => signOutAndTrack(), []);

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
              {session?.user && (
                <UserMenu
                  user={session.user}
                  onLogout={() => void handleLogout()}
                  variant="header"
                  className="hidden sm:flex"
                />
              )}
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
                    pagination={pagination}
                    isLoading={notesLoading}
                    onPageChange={(page) => fetchNotes(page)}
                    onSearch={(q, tag) => fetchNotes(1, q, tag)}
                    onDelete={deleteNote}
                    onExport={exportNotes}
                    isExporting={isExporting}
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
                  <SettingsPanel onBack={exitSettings} />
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

      <ScreenRecordingOnboard />
    </div>
  );
}
