"use client";

import type * as React from "react";
import { useCallback, useMemo, useRef } from "react";

export interface RovingTabItem<T extends string = string> {
  id: T;
  disabled?: boolean;
}

export type RovingTabOrientation = "horizontal" | "vertical";
export type RovingTabDirection = "ltr" | "rtl";

export interface UseRovingTablistOptions<T extends string = string> {
  /** Ordered list of tab IDs or descriptors in visual/DOM order. */
  items: ReadonlyArray<T | RovingTabItem<T>>;
  /** Currently active/selected tab ID, or null/undefined when no tab is active. */
  activeId: T | null | undefined;
  /** Invoked when keyboard navigation moves selection to a tab. */
  onSelect: (id: T) => void;
  /** Orientation of the tablist. Defaults to "horizontal". */
  orientation?: RovingTabOrientation;
  /** Explicit reading direction. Defaults to auto-detected element direction or "ltr". */
  dir?: RovingTabDirection;
  /** Whether arrow navigation wraps from last to first and vice versa. Defaults to true. */
  loop?: boolean;
}

export interface RovingTabButtonProps {
  tabIndex: 0 | -1;
  onKeyDown: (event: React.KeyboardEvent<HTMLButtonElement>) => void;
  ref: (node: HTMLButtonElement | null) => void;
}

export interface UseRovingTablistResult<T extends string = string> {
  /** The single tab ID that should currently receive tabIndex={0}, or null if none. */
  tabbableId: T | null;
  /** Returns 0 for the single tabbable tab and -1 for all other tabs. */
  getTabIndex: (id: T, disabled?: boolean) => 0 | -1;
  /** Registers or clears a tab button DOM element ref by tab ID. */
  registerTabRef: (id: T, node: HTMLButtonElement | null) => void;
  /** Keyboard handler for ArrowLeft/ArrowRight (or ArrowUp/ArrowDown), Home, and End. */
  handleKeyDown: (
    currentId: T,
    event: React.KeyboardEvent<HTMLButtonElement>,
  ) => void;
  /** Convenience helper returning tabIndex, onKeyDown, and ref props for a tab button. */
  getTabProps: (id: T, disabled?: boolean) => RovingTabButtonProps;
}

export function normalizeRovingItems<T extends string>(
  items: ReadonlyArray<T | RovingTabItem<T>>,
): RovingTabItem<T>[] {
  return items.map((item) =>
    typeof item === "string" ? { id: item, disabled: false } : item,
  );
}

/**
 * Resolves which tab ID should have `tabIndex={0}`:
 * - The active tab if it exists in `items` and is not disabled.
 * - Otherwise the first enabled tab in `items`.
 * - Otherwise `null` (empty or all tabs disabled).
 */
export function resolveTabbableId<T extends string>(
  items: ReadonlyArray<T | RovingTabItem<T>>,
  activeId: T | null | undefined,
): T | null {
  const normalized = normalizeRovingItems(items);
  if (activeId != null) {
    const activeItem = normalized.find(
      (item) => item.id === activeId && !item.disabled,
    );
    if (activeItem) return activeItem.id;
  }
  const firstEnabled = normalized.find((item) => !item.disabled);
  return firstEnabled ? firstEnabled.id : null;
}

export interface ResolveNextTabIdOptions<T extends string = string> {
  items: ReadonlyArray<T | RovingTabItem<T>>;
  currentId: T;
  key: string;
  orientation?: RovingTabOrientation;
  dir?: RovingTabDirection;
  loop?: boolean;
}

/**
 * Pure key-to-next-tab resolver for WAI-ARIA tablist keyboard navigation.
 * Returns the next enabled tab ID, or `null` if the key is not a navigation key
 * or no enabled tabs exist.
 */
export function resolveNextTabId<T extends string>({
  items,
  currentId,
  key,
  orientation = "horizontal",
  dir = "ltr",
  loop = true,
}: ResolveNextTabIdOptions<T>): T | null {
  const enabled = normalizeRovingItems(items).filter((item) => !item.disabled);
  if (enabled.length === 0) return null;

  if (key === "Home") {
    return enabled[0].id;
  }
  if (key === "End") {
    return enabled[enabled.length - 1].id;
  }

  let delta: -1 | 1 | 0 = 0;
  if (orientation === "horizontal") {
    if (key === "ArrowRight") {
      delta = dir === "rtl" ? -1 : 1;
    } else if (key === "ArrowLeft") {
      delta = dir === "rtl" ? 1 : -1;
    }
  } else {
    if (key === "ArrowDown") {
      delta = 1;
    } else if (key === "ArrowUp") {
      delta = -1;
    }
  }

  if (delta === 0) return null;

  const currentIndex = enabled.findIndex((item) => item.id === currentId);
  if (currentIndex === -1) {
    return delta === 1 ? enabled[0].id : enabled[enabled.length - 1].id;
  }

  const rawNext = currentIndex + delta;
  if (loop) {
    const wrapped = (rawNext + enabled.length) % enabled.length;
    return enabled[wrapped].id;
  }

  const clamped = Math.max(0, Math.min(enabled.length - 1, rawNext));
  return enabled[clamped].id;
}

function resolveElementDirection(
  explicitDir: RovingTabDirection | undefined,
  element: HTMLElement | null,
): RovingTabDirection {
  if (explicitDir) return explicitDir;
  if (!element) return "ltr";

  const closestDir = element.closest?.("[dir]")?.getAttribute("dir");
  if (closestDir === "rtl" || closestDir === "ltr") {
    return closestDir;
  }

  if (
    typeof window !== "undefined" &&
    typeof window.getComputedStyle === "function"
  ) {
    try {
      const computed = window.getComputedStyle(element).direction;
      if (computed === "rtl") return "rtl";
    } catch {
      /* ignore non-DOM test elements */
    }
  }

  return "ltr";
}

export function useRovingTablist<T extends string = string>({
  items,
  activeId,
  onSelect,
  orientation = "horizontal",
  dir,
  loop = true,
}: UseRovingTablistOptions<T>): UseRovingTablistResult<T> {
  const tabRefs = useRef<Map<T, HTMLButtonElement>>(new Map());

  const normalizedItems = useMemo(() => normalizeRovingItems(items), [items]);

  const tabbableId = useMemo(
    () => resolveTabbableId(normalizedItems, activeId),
    [normalizedItems, activeId],
  );

  const registerTabRef = useCallback(
    (id: T, node: HTMLButtonElement | null) => {
      if (node) {
        tabRefs.current.set(id, node);
      } else {
        tabRefs.current.delete(id);
      }
    },
    [],
  );

  const getTabIndex = useCallback(
    (id: T, disabled?: boolean): 0 | -1 => {
      if (disabled) return -1;
      return tabbableId === id ? 0 : -1;
    },
    [tabbableId],
  );

  const handleKeyDown = useCallback(
    (currentId: T, event: React.KeyboardEvent<HTMLButtonElement>) => {
      if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) {
        return;
      }

      const resolvedDir = resolveElementDirection(dir, event.currentTarget);
      const nextId = resolveNextTabId({
        items: normalizedItems,
        currentId,
        key: event.key,
        orientation,
        dir: resolvedDir,
        loop,
      });

      if (nextId === null) return;

      event.preventDefault();
      tabRefs.current.get(nextId)?.focus();
      if (nextId !== activeId) {
        onSelect(nextId);
      }
    },
    [activeId, dir, loop, normalizedItems, onSelect, orientation],
  );

  const getTabProps = useCallback(
    (id: T, disabled?: boolean): RovingTabButtonProps => ({
      tabIndex: getTabIndex(id, disabled),
      onKeyDown: (event) => handleKeyDown(id, event),
      ref: (node) => registerTabRef(id, node),
    }),
    [getTabIndex, handleKeyDown, registerTabRef],
  );

  return {
    tabbableId,
    getTabIndex,
    registerTabRef,
    handleKeyDown,
    getTabProps,
  };
}
