"use client";

import * as React from "react";
import {
  type RovingTabDirection,
  type RovingTabItem,
  type RovingTabOrientation,
  useRovingTablist,
} from "@/hooks/useRovingTablist";
import { cn } from "@/lib/utils";

function sanitizeIdSegment(segment: string): string {
  return segment.replace(/[^a-zA-Z0-9_-]/g, "_");
}

interface TabsContextValue {
  value: string | null | undefined;
  onValueChange: (value: string) => void;
  orientation: RovingTabOrientation;
  dir?: RovingTabDirection;
  loop: boolean;
  getTabId: (value: string) => string;
  getPanelId: (value: string) => string;
  sharedPanelId?: string;
}

const TabsContext = React.createContext<TabsContextValue | null>(null);

function useTabsContext(componentName: string): TabsContextValue {
  const ctx = React.useContext(TabsContext);
  if (!ctx) {
    throw new Error(`${componentName} must be used within a <Tabs> component.`);
  }
  return ctx;
}

interface TabsListContextValue {
  getTabIndex: (id: string, disabled?: boolean) => 0 | -1;
  registerTabRef: (id: string, node: HTMLButtonElement | null) => void;
  handleKeyDown: (
    id: string,
    event: React.KeyboardEvent<HTMLButtonElement>,
  ) => void;
}

const TabsListContext = React.createContext<TabsListContextValue | null>(null);

export interface TabsProps {
  /** Currently active tab value. */
  value: string | null | undefined;
  /** Called when the user selects a tab via pointer or keyboard. */
  onValueChange: (value: string) => void;
  /**
   * Optional deterministic ID prefix used to construct `id`, `aria-controls`,
   * and `aria-labelledby`. Falls back to `React.useId()`.
   */
  idPrefix?: string;
  /**
   * Optional shared panel ID when all tabs in the tablist control a single
   * `role="tabpanel"` container whose content updates based on `value`.
   */
  panelId?: string;
  /** Orientation of the tablist. Defaults to "horizontal". */
  orientation?: RovingTabOrientation;
  /** Reading direction for horizontal arrow keys. */
  dir?: RovingTabDirection;
  /** Whether arrow navigation wraps around. Defaults to true. */
  loop?: boolean;
  /** Optional wrapper className; when omitted, renders children without an extra DOM node. */
  className?: string;
  children: React.ReactNode;
}

export function Tabs({
  value,
  onValueChange,
  idPrefix,
  panelId,
  orientation = "horizontal",
  dir,
  loop = true,
  className,
  children,
}: TabsProps) {
  const generatedId = React.useId();
  const baseId = idPrefix ?? generatedId;

  const getTabId = React.useCallback(
    (tabValue: string) => `${baseId}-tab-${sanitizeIdSegment(tabValue)}`,
    [baseId],
  );

  const getPanelId = React.useCallback(
    (tabValue: string) =>
      panelId ?? `${baseId}-panel-${sanitizeIdSegment(tabValue)}`,
    [baseId, panelId],
  );

  const contextValue = React.useMemo<TabsContextValue>(
    () => ({
      value,
      onValueChange,
      orientation,
      dir,
      loop,
      getTabId,
      getPanelId,
      sharedPanelId: panelId,
    }),
    [
      value,
      onValueChange,
      orientation,
      dir,
      loop,
      getTabId,
      getPanelId,
      panelId,
    ],
  );

  return (
    <TabsContext.Provider value={contextValue}>
      {className ? <div className={className}>{children}</div> : children}
    </TabsContext.Provider>
  );
}

export interface TabsListProps extends React.HTMLAttributes<HTMLDivElement> {
  /** Optional explicit item order; automatically inferred from TabsTrigger children when omitted. */
  items?: ReadonlyArray<string | RovingTabItem<string>>;
}

function collectTriggerItems(
  children: React.ReactNode,
  out: RovingTabItem<string>[] = [],
): RovingTabItem<string>[] {
  React.Children.forEach(children, (child) => {
    if (!React.isValidElement(child)) return;
    if (child.type === TabsTrigger) {
      const props = child.props as TabsTriggerProps;
      out.push({ id: props.value, disabled: Boolean(props.disabled) });
      return;
    }
    const childProps = child.props as { children?: React.ReactNode } | null;
    if (child.type === React.Fragment && childProps?.children) {
      collectTriggerItems(childProps.children, out);
    }
  });
  return out;
}

export const TabsList = React.forwardRef<HTMLDivElement, TabsListProps>(
  function TabsList({ items, className, children, ...props }, ref) {
    const { value, onValueChange, orientation, dir, loop } =
      useTabsContext("TabsList");

    const resolvedItems = React.useMemo(
      () => items ?? collectTriggerItems(children),
      [items, children],
    );

    const { getTabIndex, registerTabRef, handleKeyDown } = useRovingTablist({
      items: resolvedItems,
      activeId: value,
      onSelect: onValueChange,
      orientation,
      dir,
      loop,
    });

    const listContext = React.useMemo<TabsListContextValue>(
      () => ({ getTabIndex, registerTabRef, handleKeyDown }),
      [getTabIndex, registerTabRef, handleKeyDown],
    );

    return (
      <TabsListContext.Provider value={listContext}>
        <div
          ref={ref}
          role="tablist"
          aria-orientation={orientation}
          dir={dir}
          className={className}
          {...props}
        >
          {children}
        </div>
      </TabsListContext.Provider>
    );
  },
);

export interface TabsTriggerProps
  extends Omit<React.ButtonHTMLAttributes<HTMLButtonElement>, "value"> {
  /** Unique value identifying this tab within the parent <Tabs>. */
  value: string;
}

function mergeRefs<T>(
  ...refs: Array<React.Ref<T> | undefined>
): React.RefCallback<T> {
  return (node) => {
    for (const ref of refs) {
      if (!ref) continue;
      if (typeof ref === "function") {
        ref(node);
      } else {
        (ref as React.MutableRefObject<T | null>).current = node;
      }
    }
  };
}

export const TabsTrigger = React.forwardRef<
  HTMLButtonElement,
  TabsTriggerProps
>(function TabsTrigger(
  { value, disabled, id, className, onClick, onKeyDown, children, ...props },
  forwardedRef,
) {
  const tabs = useTabsContext("TabsTrigger");
  const list = React.useContext(TabsListContext);
  if (!list) {
    throw new Error("TabsTrigger must be used within a <TabsList> component.");
  }

  const isSelected = tabs.value === value;
  const tabId = id ?? tabs.getTabId(value);
  const panelId = tabs.getPanelId(value);

  const setRef = React.useMemo(
    () =>
      mergeRefs(forwardedRef, (node: HTMLButtonElement | null) =>
        list.registerTabRef(value, node),
      ),
    [forwardedRef, list, value],
  );

  const handleClick = (event: React.MouseEvent<HTMLButtonElement>) => {
    onClick?.(event);
    if (event.defaultPrevented || disabled) return;
    tabs.onValueChange(value);
  };

  const handleKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>) => {
    onKeyDown?.(event);
    if (event.defaultPrevented || disabled) return;
    list.handleKeyDown(value, event);
  };

  return (
    <button
      ref={setRef}
      type="button"
      role="tab"
      id={tabId}
      aria-selected={isSelected}
      aria-controls={panelId}
      tabIndex={list.getTabIndex(value, disabled)}
      disabled={disabled}
      onClick={handleClick}
      onKeyDown={handleKeyDown}
      className={cn(
        "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
        className,
      )}
      {...props}
    >
      {children}
    </button>
  );
});

export interface TabsContentProps extends React.HTMLAttributes<HTMLDivElement> {
  /** Tab value that this panel corresponds to. */
  value: string;
  /**
   * When true, keeps the tabpanel element mounted in the DOM with `hidden`
   * while inactive so inactive tabs' `aria-controls` targets remain valid.
   */
  forceMount?: boolean;
}

export const TabsContent = React.forwardRef<HTMLDivElement, TabsContentProps>(
  function TabsContent(
    { value, forceMount = false, id, className, hidden, children, ...props },
    ref,
  ) {
    const tabs = useTabsContext("TabsContent");
    const isActive = tabs.value === value;

    if (!isActive && !forceMount) {
      return null;
    }

    const panelId = id ?? tabs.getPanelId(value);
    const labelledBy = tabs.getTabId(value);

    return (
      <div
        ref={ref}
        id={panelId}
        role="tabpanel"
        aria-labelledby={labelledBy}
        hidden={hidden ?? (!isActive || undefined)}
        className={className}
        {...props}
      >
        {children}
      </div>
    );
  },
);
