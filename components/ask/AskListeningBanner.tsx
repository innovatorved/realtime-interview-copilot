"use client";

import { useEffect, useRef } from "react";
import type { useAskMic } from "@/hooks/useAskMic";
import type { useMicPushToTalk } from "@/hooks/useMicPushToTalk";
import { formatShortcut } from "@/components/ui/Kbd";
import { LevelMeter } from "@/components/ui/LevelMeter";
import { useLiveAnnouncement } from "@/components/ui/LiveAnnouncer";
import { cn } from "@/lib/utils";

interface AskListeningBannerProps {
  askMic: ReturnType<typeof useAskMic>;
  ptt: ReturnType<typeof useMicPushToTalk>;
  density: "default" | "compact";
}

export function AskListeningBanner({
  askMic,
  ptt,
  density,
}: AskListeningBannerProps) {
  const announce = useLiveAnnouncement();
  const prevStateRef = useRef(askMic.state);

  useEffect(() => {
    const prev = prevStateRef.current;
    const next = askMic.state;
    prevStateRef.current = next;
    if (prev === next) return;

    if (next === "fetching-key") {
      announce("Requesting microphone");
    } else if (next === "connecting") {
      announce("Connecting microphone");
    } else if (next === "recording") {
      announce("Listening");
    } else if (
      prev === "recording" ||
      prev === "connecting" ||
      prev === "fetching-key"
    ) {
      announce("Dictation stopped");
    }
  }, [announce, askMic.state]);

  if (
    askMic.state !== "fetching-key" &&
    askMic.state !== "connecting" &&
    askMic.state !== "recording"
  ) {
    return null;
  }

  const message =
    askMic.state === "recording"
      ? ptt.isTapLocked
        ? `Listening… tap mic or ${formatShortcut(["Ctrl", "Space"])} again to send`
        : "Listening… release to send"
      : askMic.state === "connecting"
        ? "Connecting…"
        : "Requesting mic…";

  return (
    <div
      className={cn(
        "flex items-center gap-2 rounded-md border border-destructive/25 bg-destructive-muted",
        density === "compact"
          ? "px-2 py-1"
          : "mb-2 px-3 py-1.5 animate-fade-in-scale",
      )}
    >
      <span
        aria-hidden
        className="relative flex h-1.5 w-1.5 shrink-0 md:h-2 md:w-2"
      >
        <span className="absolute inline-flex h-full w-full animate-recording-pulse rounded-full bg-destructive opacity-60 motion-reduce:animate-none motion-reduce:ring-2 motion-reduce:ring-destructive/40" />
        <span className="relative inline-flex h-full w-full rounded-full bg-destructive" />
      </span>
      <span
        role="status"
        aria-live="polite"
        aria-atomic="true"
        className={cn(
          "font-medium text-destructive",
          density === "compact" ? "text-[10px]" : "text-[11px]",
        )}
      >
        {message}
      </span>
      {askMic.state === "recording" && (
        <LevelMeter
          level={askMic.level}
          bars={density === "compact" ? 5 : 6}
          activeClassName="bg-destructive"
          inactiveClassName="bg-destructive/20"
          className="h-3"
        />
      )}
      <span
        aria-live="off"
        className={cn(
          "ml-auto max-w-[40%] truncate text-destructive/80 text-[10px]",
        )}
      >
        {askMic.transcript || "say something…"}
      </span>
    </div>
  );
}
