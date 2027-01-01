"use client";

import { AlertTriangle, Check, Copy } from "lucide-react";
import { memo, useEffect, useMemo, useRef, useState } from "react";
import {
  overlayBubbleAssistant,
  overlayTextShadow,
  overlayBubbleUser,
} from "@/components/compact/compactTextStyles";
import SafeMarkdown from "@/components/SafeMarkdown";
import { AnswerRefinementBar } from "@/components/ui/AnswerRefinementBar";
import { useLiveAnnouncement } from "@/components/ui/LiveAnnouncer";
import type { ChatMessage } from "@/hooks/useAskChat";
import { copyToClipboard } from "@/lib/browser-utils";
import type { RefinementPreset } from "@/lib/refinement-presets";
import { cn } from "@/lib/utils";

interface ChatThreadProps {
  messages: ChatMessage[];
  userLabel?: string;
  density?: "default" | "compact";
  className?: string;
  onRefine?: (preset: RefinementPreset) => void;
  onRegenerate?: () => void;
  canRegenerate?: boolean;
  isBusy?: boolean;
}

export const ChatThread = memo(function ChatThread({
  messages,
  userLabel,
  density = "default",
  className,
  onRefine,
  onRegenerate,
  canRegenerate = false,
  isBusy = false,
}: ChatThreadProps) {
  const announce = useLiveAnnouncement();
  // Newest-first display; memoized so streaming updates to the tail
  // message don't re-allocate the array (and re-render every bubble)
  // per throttled flush.
  const newestFirst = useMemo(() => [...messages].reverse(), [messages]);
  const hasPending = messages.some((msg) => Boolean(msg.pending));
  const hadPendingRef = useRef(hasPending);
  const tailMessage = messages[messages.length - 1];
  const latestCompletedAssistantId =
    !hasPending &&
    !isBusy &&
    tailMessage?.role === "assistant" &&
    !tailMessage.pending &&
    tailMessage.text.trim().length > 0
      ? tailMessage.id
      : null;

  useEffect(() => {
    if (hadPendingRef.current && !hasPending) {
      const latestAssistant = newestFirst.find(
        (msg) => msg.role === "assistant" && msg.text.trim().length > 0,
      );
      if (latestAssistant) {
        announce(
          latestAssistant.interrupted ? "Answer interrupted" : "Answer ready",
        );
      }
    }
    hadPendingRef.current = hasPending;
  }, [announce, hasPending, newestFirst]);

  return (
    <div
      role="log"
      aria-live="polite"
      aria-relevant="additions"
      aria-label="Conversation"
      aria-busy={hasPending ? "true" : undefined}
      className={cn(
        "flex flex-col",
        density === "compact" ? "gap-2" : "gap-3",
        className,
      )}
    >
      {newestFirst.map((msg) => {
        const isLatestAssistant = msg.id === latestCompletedAssistantId;
        return (
          <ChatBubble
            key={msg.id}
            message={msg}
            userLabel={userLabel}
            density={density}
            onRefine={isLatestAssistant ? onRefine : undefined}
            onRegenerate={isLatestAssistant ? onRegenerate : undefined}
            canRegenerate={isLatestAssistant && canRegenerate}
            isBusy={hasPending || isBusy}
          />
        );
      })}
    </div>
  );
});

const ChatBubble = memo(function ChatBubble({
  message,
  userLabel,
  density,
  onRefine,
  onRegenerate,
  canRegenerate = false,
  isBusy = false,
}: {
  message: ChatMessage;
  userLabel?: string;
  density: "default" | "compact";
  onRefine?: (preset: RefinementPreset) => void;
  onRegenerate?: () => void;
  canRegenerate?: boolean;
  isBusy?: boolean;
}) {
  const isUser = message.role === "user";
  const showImages = message.images && message.images.length > 0;

  return (
    <div
      className={cn(
        "flex flex-col gap-1.5",
        isUser ? "items-end" : "items-start",
      )}
    >
      {isUser && userLabel && userLabel.length > 0 && (
        <span className="max-w-[88%] truncate pr-0.5 text-right text-[10px] font-medium text-text-tertiary">
          {userLabel}
        </span>
      )}
      {showImages && message.images && (
        <div
          className={cn(
            "flex flex-wrap gap-2",
            density === "compact" ? "max-w-[90%]" : "max-w-[85%]",
            isUser ? "justify-end" : "justify-start",
          )}
        >
          {message.images.map((src) => (
            <div
              key={`${src.length}-${src.slice(-32)}`}
              className="block overflow-hidden rounded-md border border-border-subtle"
            >
              {/* biome-ignore lint/performance/noImgElement: data URLs from screen capture */}
              {/* eslint-disable-next-line @next/next/no-img-element -- data URLs from screen capture */}
              <img
                src={src}
                alt={isUser ? "Attached by user" : "Attached"}
                className={cn(
                  "object-contain",
                  density === "compact"
                    ? "max-h-24 max-w-[140px]"
                    : "max-h-32 max-w-[180px]",
                )}
              />
            </div>
          ))}
        </div>
      )}
      {(message.text || (message.pending && !showImages)) && (
        <div
          className={cn(
            "max-w-[88%] rounded-lg leading-relaxed text-text-primary",
            density === "compact"
              ? "px-2.5 py-1.5 text-xs"
              : "px-3.5 py-2.5 text-sm",
            overlayTextShadow,
            isUser ? overlayBubbleUser : overlayBubbleAssistant,
          )}
        >
          {isUser ? (
            <p className="m-0 whitespace-pre-wrap break-words">
              {message.text}
            </p>
          ) : message.pending && !message.text ? (
            <TypingIndicator />
          ) : (
            <div
              aria-live={message.pending ? "off" : undefined}
              className={cn(
                "prose prose-invert max-w-none break-words prose-sm",
                "prose-p:my-1.5 prose-ul:my-1.5 prose-ol:my-1.5",
                "prose-pre:my-2 prose-pre:rounded-md",
                "prose-headings:my-2 prose-headings:font-semibold",
                "prose-code:text-accent-text prose-code:before:content-none prose-code:after:content-none",
                "prose-a:text-accent-text",
              )}
            >
              <SafeMarkdown>{message.text}</SafeMarkdown>
              {message.pending && <CursorBlink />}
            </div>
          )}
        </div>
      )}
      {!isUser &&
        ((!message.pending && message.text.length > 0) ||
          message.interrupted) && (
          <div className="flex w-full flex-col gap-1">
            <div className="flex items-center gap-2">
              {message.interrupted && (
                <span className="inline-flex items-center gap-1 rounded border border-warning/35 bg-warning/10 px-1.5 py-0.5 font-mono text-[9px] font-semibold uppercase tracking-[0.05em] text-warning">
                  <AlertTriangle className="h-2.5 w-2.5" aria-hidden />
                  {message.pending ? "Retrying…" : "Interrupted"}
                </span>
              )}
              {!message.pending && message.text.length > 0 && (
                <CopyButton text={message.text} />
              )}
            </div>
            {!message.pending &&
              message.text.length > 0 &&
              (onRefine || (onRegenerate && canRegenerate)) && (
                <AnswerRefinementBar
                  density="compact"
                  onRefine={onRefine}
                  onRegenerate={onRegenerate}
                  canRegenerate={canRegenerate}
                  disabled={isBusy}
                  className="mt-0.5 max-w-[88%] border-t-0 pt-0"
                />
              )}
          </div>
        )}
    </div>
  );
});

function TypingIndicator() {
  return (
    <div
      role="status"
      aria-label="Assistant typing"
      className="flex items-center gap-1 py-1"
    >
      <span className="h-1.5 w-1.5 animate-recording-pulse motion-reduce:animate-none motion-reduce:opacity-100 rounded-full bg-accent" />
      <span className="h-1.5 w-1.5 animate-recording-pulse motion-reduce:animate-none motion-reduce:opacity-100 rounded-full bg-accent [animation-delay:120ms]" />
      <span className="h-1.5 w-1.5 animate-recording-pulse motion-reduce:animate-none motion-reduce:opacity-100 rounded-full bg-accent [animation-delay:240ms]" />
    </div>
  );
}

function CursorBlink() {
  return (
    <span
      aria-hidden="true"
      className="-mb-[2px] ml-0.5 inline-block h-[14px] w-[7px] animate-recording-pulse motion-reduce:animate-none motion-reduce:opacity-100 bg-accent-text align-middle"
    />
  );
}

function CopyButton({ text }: { text: string }) {
  const announce = useLiveAnnouncement();
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const t = setTimeout(() => setCopied(false), 1500);
    return () => clearTimeout(t);
  }, [copied]);
  return (
    <button
      type="button"
      onClick={() => {
        void copyToClipboard(text).then((ok) => {
          if (ok) {
            setCopied(true);
            announce("Answer copied to clipboard");
          }
        });
      }}
      className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] text-text-tertiary transition-colors hover:text-text-secondary"
      title="Copy answer"
      aria-label={copied ? "Copied to clipboard" : "Copy answer to clipboard"}
    >
      {copied ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
      <span>{copied ? "Copied" : "Copy"}</span>
    </button>
  );
}
