"use client";

import { useCallback, useEffect, useLayoutEffect, useState } from "react";
import { AppBackdrop, useAppBackdrop } from "@/components/AppBackdropContext";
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
import { AppSidebar } from "@/components/shell/AppSidebar";
import { useTab } from "@/components/TabContext";
import { useCaptureAndAsk } from "@/hooks/useCaptureAndAsk";
import { useClickThrough } from "@/hooks/useClickThrough";
import {
  COMPACT_HEIGHT_IDLE,
  useCompactWindowSize,
} from "@/hooks/useCompactWindowSize";
import { useExport } from "@/hooks/useExport";
import { useNotes } from "@/hooks/useNotes";
import { authClient, signOutAndTrack } from "@/lib/auth-client";
import { getByokStatus, isByokReady } from "@/lib/byok-local";
import { trackEvent } from "@/lib/session-tracking";
import { cn } from "@/lib/utils";

export default function MainPage() {
  const { activeTab, setActiveTab, compactMode, setCompactMode } = useTab();
  const { backdropOpacity } = useAppBackdrop();
  const { saveContext } = useInterviewContext();
  const { data: session } = authClient.useSession();
  const [isElectron, setIsElectron] = useState(false);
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
    saveNoteError ?? captureError ?? notesError ?? exportError ?? null;
  const visibleTopError =
    topError && topError !== dismissedErrorText ? topError : null;
  const handleDismissTopError = useCallback(() => {
    setSaveNoteError(null);
    setCaptureError(null);
    setDismissedErrorText(topError);
  }, [topError]);

  useLayoutEffect(() => {
    if (typeof window !== "undefined" && window.electronAPI) {
      setIsElectron(true);
    }
  }, []);

  useCaptureAndAsk({
    compactMode,
    setActiveTab,
    onError: setCaptureError,
  });
  useCompactWindowSize(compactMode, compactHeight);

  useEffect(() => {
    if (!compactMode) setCompactHeight(COMPACT_HEIGHT_IDLE);
  }, [compactMode]);

  useClickThrough(compactMode, isElectron, backdropOpacity);

  useEffect(() => {
    if (isElectron && !compactMode) {
      window.electronAPI?.windowSetIgnoreMouseEvents?.(false)?.catch(() => {});
    }
  }, [isElectron, compactMode]);

  const setCompactModePersisted = useCallback(
    (next: boolean) => {
      setCompactMode(next);
      void saveContext();
    },
    [saveContext, setCompactMode],
  );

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
          if (!isByokReady(status)) {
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
    async (content: string, tag: string) => {
      setSaveNoteError(null);
      const saved = await createNote(content, tag);
      if (!saved) {
        setSaveNoteError("Failed to save note. Please try again.");
      }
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

      <main className="min-h-0 flex-1 overflow-hidden">
        <div
          className={cn(
            "flex h-full min-h-0 flex-col",
            isElectron ? "pt-9" : "",
          )}
        >
          {!compactMode && visibleTopError && (
            <AlertBanner
              message={visibleTopError}
              onDismiss={handleDismissTopError}
              className="mx-3 mt-2 shrink-0 rounded-md"
            />
          )}

          <div
            className={cn(
              "flex min-h-0 flex-1 overflow-hidden",
              compactMode && "hidden",
            )}
            aria-hidden={compactMode}
          >
            <AppSidebar
              activeTab={activeTab}
              onTabChange={setActiveTab}
              onEnterCompact={() => setCompactModePersisted(true)}
              user={session?.user}
              onLogout={() => void handleLogout()}
              isElectron={isElectron}
            />

            <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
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
                <div className="min-h-0 flex-1 overflow-hidden px-3 py-3 sm:px-4 sm:py-4">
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
                aria-labelledby="tab-settings"
                className={cn(
                  "h-full min-h-0 overflow-hidden transition-opacity duration-150",
                  activeTab === "settings"
                    ? "flex flex-col opacity-100"
                    : "hidden opacity-0",
                )}
              >
                <div className="min-h-0 flex-1 overflow-y-auto custom-scrollbar px-3 py-3 sm:px-4 sm:py-4">
                  <SettingsPanel />
                </div>
              </div>
            </div>
          </div>

          <div
            className={cn(
              "flex h-full min-h-0 flex-col",
              !compactMode && "hidden",
            )}
            aria-hidden={!compactMode}
          >
            <CompactCopilot
              addInSavedData={({ data, tag }) => handleSaveNote(data, tag)}
              onExitCompact={() => setCompactModePersisted(false)}
              onCompactHeightChange={setCompactHeight}
            />
          </div>
        </div>
      </main>

      <ScreenRecordingOnboard />
    </div>
  );
}
