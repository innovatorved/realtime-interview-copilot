"use client";

import { useSyncExternalStore } from "react";

const noopSubscribe = () => () => {};

export function useClientReady(): boolean {
  return useSyncExternalStore(
    noopSubscribe,
    () => true,
    () => false,
  );
}
