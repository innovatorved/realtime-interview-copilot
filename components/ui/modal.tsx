"use client";

import * as Dialog from "@radix-ui/react-dialog";
import { X } from "lucide-react";
import * as React from "react";
import { cn } from "@/lib/utils";

const MODAL_SIZES = {
  sm: "max-w-sm",
  md: "max-w-md",
  lg: "max-w-lg",
} as const;

type ModalSize = keyof typeof MODAL_SIZES;

interface ModalProps {
  isOpen: boolean;
  onClose?: () => void;
  title?: string;
  children: React.ReactNode;
  className?: string;
  size?: ModalSize;
  /** When false, Escape key, backdrop click, and the top-right close button are disabled. Defaults to true. */
  dismissible?: boolean;
  /** Optional custom aria-labelledby ID when the title is rendered inside children. */
  ariaLabelledBy?: string;
  panelRef?: React.Ref<HTMLDivElement>;
}

export function useDialogFocusRestore() {
  const previousFocusRef = React.useRef<HTMLElement | null>(null);

  const onOpenAutoFocus = React.useCallback(() => {
    const active = document.activeElement;
    previousFocusRef.current = active instanceof HTMLElement ? active : null;
  }, []);

  const onCloseAutoFocus = React.useCallback((event: Event) => {
    event.preventDefault();
    const target = previousFocusRef.current;
    previousFocusRef.current = null;
    if (target?.isConnected) {
      target.focus();
    }
  }, []);

  return { onOpenAutoFocus, onCloseAutoFocus };
}

export function Modal({
  isOpen,
  onClose,
  title,
  children,
  className,
  size = "sm",
  dismissible = true,
  ariaLabelledBy,
  panelRef,
}: ModalProps) {
  const showHeader = Boolean(title) || (dismissible && Boolean(onClose));
  const { onOpenAutoFocus, onCloseAutoFocus } = useDialogFocusRestore();

  return (
    <Dialog.Root
      open={isOpen}
      onOpenChange={(nextOpen) => {
        if (!nextOpen && dismissible) {
          onClose?.();
        }
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay
          data-clickable
          className="fixed inset-0 z-[110] flex items-center justify-center bg-surface-base/80 p-4 backdrop-blur-sm animate-fade-in-scale"
        >
          <Dialog.Content
            ref={panelRef}
            data-clickable
            {...(!title && ariaLabelledBy
              ? { "aria-labelledby": ariaLabelledBy }
              : {})}
            aria-describedby={undefined}
            onOpenAutoFocus={onOpenAutoFocus}
            onCloseAutoFocus={onCloseAutoFocus}
            onEscapeKeyDown={(event) => {
              if (!dismissible) {
                event.preventDefault();
              }
            }}
            onPointerDownOutside={(event) => {
              if (!dismissible) {
                event.preventDefault();
              }
            }}
            onInteractOutside={(event) => {
              if (!dismissible) {
                event.preventDefault();
              }
            }}
            className={cn(
              "relative w-full rounded-xl border border-border-default bg-surface-raised p-5 shadow-2xl focus:outline-none",
              MODAL_SIZES[size],
              className,
            )}
          >
            {!title && !ariaLabelledBy && (
              <Dialog.Title className="sr-only">Dialog</Dialog.Title>
            )}
            {showHeader && (
              <div className="mb-2 flex items-start justify-between gap-3">
                {title && (
                  <Dialog.Title className="m-0 text-sm font-semibold leading-snug tracking-tight text-text-primary">
                    {title}
                  </Dialog.Title>
                )}
                {dismissible && onClose && (
                  <Dialog.Close asChild>
                    <button
                      type="button"
                      aria-label="Close"
                      className="ml-auto -mr-1.5 -mt-1.5 inline-flex h-7 w-7 items-center justify-center rounded-md text-text-tertiary transition-colors hover:bg-surface-overlay hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </Dialog.Close>
                )}
              </div>
            )}
            <div className="text-[13px] leading-relaxed text-text-secondary">
              {children}
            </div>
          </Dialog.Content>
        </Dialog.Overlay>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
