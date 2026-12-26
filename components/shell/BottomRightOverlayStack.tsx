"use client";

import {
  createContext,
  type ReactNode,
  useContext,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { useTab } from "@/components/TabContext";
import { cn } from "@/lib/utils";

const BottomRightOverlayContext = createContext<HTMLDivElement | null>(null);

export function BottomRightOverlayProvider({
  children,
}: {
  children: ReactNode;
}) {
  const { compactMode } = useTab();
  const [container, setContainer] = useState<HTMLDivElement | null>(null);

  return (
    <BottomRightOverlayContext.Provider value={container}>
      {children}
      <div
        ref={setContainer}
        data-overlay-stack="bottom-right"
        className={cn(
          "pointer-events-none fixed z-[85] flex w-[min(calc(100vw-2rem),22.5rem)] flex-col items-end gap-2",
          compactMode ? "bottom-2 right-2" : "bottom-4 right-4",
        )}
      />
    </BottomRightOverlayContext.Provider>
  );
}

export function BottomRightOverlayPortal({
  children,
}: {
  children: ReactNode;
}) {
  const container = useContext(BottomRightOverlayContext);
  if (!container) return null;
  return createPortal(children, container);
}
