"use client";

import { X } from "lucide-react";
import * as React from "react";
import { cn } from "@/lib/utils";

interface ModalProps {
  isOpen: boolean;
  onClose: () => void;
  title?: string;
  children: React.ReactNode;
  className?: string;
  /** When false, Escape key, backdrop click, and the top-right close button are disabled. Defaults to true. */
  dismissable?: boolean;
  /** Optional custom aria-labelledby ID when the title is rendered inside children. */
  ariaLabelledBy?: string;
}

export function Modal({
  isOpen,
  onClose,
  title,
  children,
  className,
  dismissable = true,
  ariaLabelledBy,
}: ModalProps) {
  const titleId = React.useId();

  React.useEffect(() => {
    if (!isOpen || !dismissable) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        onClose();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [isOpen, dismissable, onClose]);

  if (!isOpen) return null;

  return (
    <div
      data-clickable
      role="dialog"
      aria-modal="true"
      aria-labelledby={title ? titleId : ariaLabelledBy}
      onClick={(e) => {
        if (dismissable && e.target === e.currentTarget) onClose();
      }}
      className="fixed inset-0 z-[110] flex items-center justify-center bg-surface-base/80 p-4 backdrop-blur-sm animate-fade-in-scale"
    >
      <div
        className={cn(
          "relative w-full max-w-sm rounded-xl border border-border-default bg-surface-raised p-5 shadow-2xl",
          className,
        )}
      >
        {title ? (
          <div className="mb-2 flex items-start justify-between gap-3">
            <h2
              id={titleId}
              className="m-0 text-sm font-semibold leading-snug tracking-tight text-text-primary"
            >
              {title}
            </h2>
            {dismissable && (
              <button
                type="button"
                aria-label="Close"
                onClick={onClose}
                className="-mr-1.5 -mt-1.5 inline-flex h-7 w-7 items-center justify-center rounded-md text-text-tertiary transition-colors hover:bg-surface-overlay hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
        ) : (
          dismissable && (
            <button
              type="button"
              aria-label="Close"
              onClick={onClose}
              className="absolute right-3.5 top-3.5 inline-flex h-7 w-7 items-center justify-center rounded-md text-text-tertiary transition-colors hover:bg-surface-overlay hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )
        )}
        <div className="text-[13px] leading-relaxed text-text-secondary">
          {children}
        </div>
      </div>
    </div>
  );
}
