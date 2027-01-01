"use client";

/**
 * Inline microphone selector popover rendered in a portal so it is never
 * clipped by toolbar horizontal scroll containers (`ContextCard` / `CompactToolbar`).
 */

import { Check, Info, Loader2 } from "lucide-react";
import {
  type RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import {
  type AudioInputDevice,
  listAudioInputDevices,
  normalizeMicDeviceId,
} from "@/lib/transcription/audioDevices";
import { cn } from "@/lib/utils";

interface MicPickerPopoverProps {
  open: boolean;
  anchorRef: RefObject<HTMLElement | null>;
  selectedDeviceId: string | null;
  activeDeviceId: string | null;
  activeDeviceLabel: string | null;
  disconnectedDeviceLabel: string | null;
  recoveryNotice: string | null;
  onSelect: (deviceId: string | null) => Promise<void> | void;
  onClose: () => void;
}

export function MicPickerPopover({
  open,
  anchorRef,
  selectedDeviceId,
  activeDeviceId,
  activeDeviceLabel,
  disconnectedDeviceLabel,
  recoveryNotice,
  onSelect,
  onClose,
}: MicPickerPopoverProps) {
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const [devices, setDevices] = useState<AudioInputDevice[]>([]);
  const [loading, setLoading] = useState(false);
  const [switchingId, setSwitchingId] = useState<string | null>(null);
  const [coords, setCoords] = useState<{ top: number; left: number } | null>(
    null,
  );

  const refreshDevices = useCallback(async () => {
    setLoading(true);
    try {
      const list = await listAudioInputDevices();
      setDevices(list);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    void refreshDevices();

    const md =
      typeof navigator !== "undefined" ? navigator.mediaDevices : undefined;
    const handleDeviceChange = () => {
      void refreshDevices();
    };
    md?.addEventListener?.("devicechange", handleDeviceChange);
    return () => {
      md?.removeEventListener?.("devicechange", handleDeviceChange);
    };
  }, [open, refreshDevices]);

  const updatePosition = useCallback(() => {
    const anchor = anchorRef.current;
    if (!anchor || typeof window === "undefined") return;
    const rect = anchor.getBoundingClientRect();
    const popoverWidth = 312;
    const viewportWidth = window.innerWidth || 1024;
    const left = Math.max(
      8,
      Math.min(rect.left, viewportWidth - popoverWidth - 8),
    );
    const top = rect.bottom + 8;
    setCoords({ top, left });
  }, [anchorRef]);

  useLayoutEffect(() => {
    if (!open) return;
    updatePosition();
    window.addEventListener("resize", updatePosition);
    window.addEventListener("scroll", updatePosition, true);
    return () => {
      window.removeEventListener("resize", updatePosition);
      window.removeEventListener("scroll", updatePosition, true);
    };
  }, [open, updatePosition]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
        anchorRef.current?.focus();
      }
    };
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (!target) return;
      if (
        popoverRef.current?.contains(target) ||
        anchorRef.current?.contains(target)
      ) {
        return;
      }
      onClose();
    };
    document.addEventListener("keydown", onKeyDown);
    document.addEventListener("pointerdown", onPointerDown);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      document.removeEventListener("pointerdown", onPointerDown);
    };
  }, [anchorRef, onClose, open]);

  if (!open || typeof document === "undefined") {
    return null;
  }

  const normalizedSelected = normalizeMicDeviceId(selectedDeviceId);
  const normalizedActive = normalizeMicDeviceId(activeDeviceId);

  const isDeviceActive = (device: AudioInputDevice, index: number): boolean => {
    const devNorm = normalizeMicDeviceId(device.deviceId);
    if (normalizedActive) {
      return devNorm === normalizedActive;
    }
    if (normalizedSelected) {
      return devNorm === normalizedSelected;
    }
    if (activeDeviceLabel && device.label === activeDeviceLabel) {
      return true;
    }
    return (
      device.isDefault || (index === 0 && !devices.some((d) => d.isDefault))
    );
  };

  const showDisconnectedRow =
    Boolean(disconnectedDeviceLabel) &&
    !devices.some((d) => d.label === disconnectedDeviceLabel);

  const handlePick = async (deviceId: string) => {
    const normalized = normalizeMicDeviceId(deviceId);
    setSwitchingId(deviceId);
    try {
      await onSelect(normalized);
      onClose();
    } finally {
      setSwitchingId(null);
    }
  };

  const content = (
    <div
      ref={popoverRef}
      role="dialog"
      aria-label="Microphone input"
      data-clickable
      style={
        coords
          ? { top: `${coords.top}px`, left: `${coords.left}px` }
          : { top: "56px", left: "16px" }
      }
      className="fixed z-[80] w-[312px] overflow-hidden rounded-xl border border-border-default bg-surface-raised shadow-2xl"
    >
      {/* Popover Header */}
      <div className="flex items-center justify-between border-b border-border-subtle bg-surface-base/90 px-3.5 py-2.5">
        <span className="text-xs font-medium text-text-primary">
          Microphone input
        </span>
        <span className="inline-flex items-center gap-1.5 rounded-md border border-warning/30 bg-warning/15 px-2 py-0.5 text-[11px] font-medium text-warning">
          <span
            className="h-1.5 w-1.5 rounded-full bg-warning"
            aria-hidden="true"
          />
          Auto-recover on
        </span>
      </div>

      {/* Device List */}
      <div
        role="radiogroup"
        aria-label="Available microphones"
        className="flex max-h-60 flex-col gap-0.5 overflow-y-auto p-1.5 custom-scrollbar"
      >
        {loading && devices.length === 0 ? (
          <div className="flex items-center gap-2 px-2.5 py-3 text-xs text-text-secondary">
            <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
            <span>Loading microphones…</span>
          </div>
        ) : devices.length === 0 ? (
          <div className="px-2.5 py-3 text-xs text-text-secondary">
            No microphones detected. Check browser or OS microphone permissions.
          </div>
        ) : (
          devices.map((device, index) => {
            const active = isDeviceActive(device, index);
            const isSwitching = switchingId === device.deviceId;
            return (
              <button
                key={device.deviceId || `mic-${index}`}
                type="button"
                role="radio"
                aria-checked={active}
                disabled={switchingId !== null}
                onClick={() => void handlePick(device.deviceId)}
                className={cn(
                  "flex w-full items-center justify-between rounded-lg px-2.5 py-2 text-left transition-colors cursor-pointer disabled:opacity-60",
                  active
                    ? "border border-accent/30 bg-accent-muted"
                    : "border border-transparent hover:bg-surface-overlay/70",
                )}
              >
                <div className="flex min-w-0 items-center gap-2.5">
                  <span
                    className={cn(
                      "flex h-4 w-4 shrink-0 items-center justify-center rounded-full",
                      active
                        ? "bg-accent text-accent-foreground"
                        : "border border-border-default bg-surface-inset",
                    )}
                    aria-hidden="true"
                  >
                    {isSwitching ? (
                      <Loader2 className="h-2.5 w-2.5 animate-spin" />
                    ) : active ? (
                      <Check className="h-2.5 w-2.5 stroke-[3]" />
                    ) : null}
                  </span>
                  <div className="flex min-w-0 flex-col">
                    <span
                      className={cn(
                        "truncate text-[13px]",
                        active
                          ? "font-medium text-text-primary"
                          : "text-text-primary",
                      )}
                    >
                      {device.label}
                    </span>
                    {active && (
                      <span className="text-[11px] font-medium text-accent-text">
                        {device.isDefault ? "Active · Default" : "Active"}
                      </span>
                    )}
                  </div>
                </div>
              </button>
            );
          })
        )}

        {showDisconnectedRow && disconnectedDeviceLabel && (
          <div
            aria-disabled="true"
            className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left opacity-70"
          >
            <span
              className="h-4 w-4 shrink-0 rounded-full border border-border-default bg-surface-inset"
              aria-hidden="true"
            />
            <div className="flex min-w-0 flex-col">
              <span className="truncate text-[13px] text-text-secondary">
                {disconnectedDeviceLabel}
              </span>
              <span className="text-[11px] text-text-tertiary">
                Disconnected
              </span>
            </div>
          </div>
        )}
      </div>

      {/* Popover Footer (Automatic fallback notice) */}
      {recoveryNotice && (
        <div className="flex items-center gap-1.5 border-t border-border-subtle bg-surface-base/90 px-3.5 py-2">
          <Info
            className="h-3.5 w-3.5 shrink-0 text-warning"
            aria-hidden="true"
          />
          <span className="text-[11px] leading-snug text-text-secondary">
            {recoveryNotice}
          </span>
        </div>
      )}
    </div>
  );

  return createPortal(content, document.body);
}
