"use client";

import { Trash2 } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";

const AUTO_CANCEL_MS = 5_000;

interface InlineConfirmDeleteProfileProps {
  profileId: string | null;
  profileName: string;
  onConfirm: (profileId: string) => void;
  disabled?: boolean;
}

export function InlineConfirmDeleteProfile({
  profileId,
  profileName,
  onConfirm,
  disabled = false,
}: InlineConfirmDeleteProfileProps) {
  const [confirmingProfileId, setConfirmingProfileId] = useState<string | null>(
    null,
  );
  const groupRef = useRef<HTMLDivElement>(null);

  const confirming = Boolean(
    profileId && !disabled && confirmingProfileId === profileId,
  );

  const cancel = useCallback(() => {
    setConfirmingProfileId(null);
  }, []);

  useEffect(() => {
    if (
      confirmingProfileId !== null &&
      (disabled || confirmingProfileId !== profileId)
    ) {
      setConfirmingProfileId(null);
    }
  }, [confirmingProfileId, disabled, profileId]);

  useEffect(() => {
    if (!confirming) return;

    groupRef.current?.focus();

    const timer = window.setTimeout(() => {
      setConfirmingProfileId(null);
    }, AUTO_CANCEL_MS);

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        setConfirmingProfileId(null);
      }
    };

    window.addEventListener("keydown", handleKeyDown, true);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("keydown", handleKeyDown, true);
    };
  }, [confirming]);

  if (confirming && profileId) {
    return (
      <div
        ref={groupRef}
        tabIndex={-1}
        role="group"
        aria-label={`Confirm deleting ${profileName}`}
        onBlur={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
            cancel();
          }
        }}
        className="inline-flex shrink-0 items-center gap-1 outline-none"
      >
        <Button
          type="button"
          variant="destructive"
          size="sm"
          onClick={() => {
            setConfirmingProfileId(null);
            onConfirm(profileId);
          }}
          className="h-7 shrink-0 whitespace-nowrap px-2 text-[11px] cursor-pointer"
        >
          Confirm delete
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={cancel}
          className="h-7 shrink-0 whitespace-nowrap px-1.5 text-[11px] text-text-secondary hover:text-text-primary cursor-pointer"
        >
          Cancel
        </Button>
      </div>
    );
  }

  return (
    <button
      type="button"
      onClick={() => {
        if (profileId && !disabled) {
          setConfirmingProfileId(profileId);
        }
      }}
      disabled={disabled || !profileId}
      title="Delete profile"
      aria-label="Delete profile"
      className="inline-flex h-7 w-7 items-center justify-center rounded-md border border-border-default bg-surface-overlay/70 text-text-secondary transition-colors hover:border-destructive/40 hover:bg-destructive-muted hover:text-destructive disabled:cursor-not-allowed disabled:opacity-45 cursor-pointer"
    >
      <Trash2 className="h-3.5 w-3.5" />
    </button>
  );
}
