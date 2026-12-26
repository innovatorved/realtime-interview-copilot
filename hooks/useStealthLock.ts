"use client";

import { useEffect, useRef, useState } from "react";

/** Tracks Electron's Stealth Lock state (`windowIsStealth` + live change events)
 *  so renderer components never fight a non-focusable window with `.focus()`. */
export function useStealthLock(): {
  isStealth: boolean;
  isStealthRef: React.RefObject<boolean>;
} {
  const [isStealth, setIsStealth] = useState(false);
  const isStealthRef = useRef(false);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const api = window.electronAPI;
    if (!api) return;

    let cancelled = false;
    void api.windowIsStealth?.().then((locked) => {
      if (cancelled) return;
      const active = Boolean(locked);
      isStealthRef.current = active;
      setIsStealth(active);
    });

    const unsub = api.onWindowStealthChanged?.((locked) => {
      const active = Boolean(locked);
      isStealthRef.current = active;
      setIsStealth(active);
    });

    return () => {
      cancelled = true;
      unsub?.();
    };
  }, []);

  return { isStealth, isStealthRef };
}
