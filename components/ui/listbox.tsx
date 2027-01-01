"use client";

import * as React from "react";
import {
  type RovingFocusDirection,
  type RovingFocusItem,
  type RovingFocusOrientation,
  useRovingFocus,
} from "@/hooks/useRovingTablist";
import { cn } from "@/lib/utils";

interface ListboxContextValue {
  value: string | null | undefined;
  onValueChange?: (value: string) => void;
  getTabIndex: (id: string, disabled?: boolean) => 0 | -1;
  registerItemRef: (id: string, node: HTMLButtonElement | null) => void;
  handleFocus: (id: string, disabled?: boolean) => void;
  handleKeyDown: (
    id: string,
    event: React.KeyboardEvent<HTMLButtonElement>,
  ) => void;
}

const ListboxContext = React.createContext<ListboxContextValue | null>(null);

function useListboxContext(componentName: string): ListboxContextValue {
  const ctx = React.useContext(ListboxContext);
  if (!ctx) {
    throw new Error(
      `${componentName} must be used within a <Listbox> component.`,
    );
  }
  return ctx;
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

export interface ListboxProps
  extends Omit<React.HTMLAttributes<HTMLDivElement>, "dir"> {
  /** Currently selected option value. */
  value: string | null | undefined;
  /** Called when an option is selected via pointer or keyboard. */
  onValueChange?: (value: string) => void;
  /** Orientation of arrow-key navigation. Defaults to "vertical". */
  orientation?: RovingFocusOrientation;
  /** Reading direction for horizontal arrow keys. */
  dir?: RovingFocusDirection;
  /** Whether arrow navigation wraps around. Defaults to true. */
  loop?: boolean;
  /** Whether arrow-key navigation immediately updates selection. Defaults to true. */
  selectOnFocus?: boolean;
  /** Optional explicit item order; automatically inferred from ListboxOption children when omitted. */
  items?: ReadonlyArray<string | RovingFocusItem<string>>;
}

function collectOptionItems(
  children: React.ReactNode,
  out: RovingFocusItem<string>[] = [],
): RovingFocusItem<string>[] {
  React.Children.forEach(children, (child) => {
    if (!React.isValidElement(child)) return;
    if (child.type === ListboxOption) {
      const props = child.props as ListboxOptionProps;
      out.push({ id: props.value, disabled: Boolean(props.disabled) });
      return;
    }
    const childProps = child.props as { children?: React.ReactNode } | null;
    if (child.type === React.Fragment && childProps?.children) {
      collectOptionItems(childProps.children, out);
    }
  });
  return out;
}

export const Listbox = React.forwardRef<HTMLDivElement, ListboxProps>(
  function Listbox(
    {
      value,
      onValueChange,
      orientation = "vertical",
      dir,
      loop = true,
      selectOnFocus = true,
      items,
      className,
      children,
      ...props
    },
    ref,
  ) {
    const resolvedItems = React.useMemo(
      () => items ?? collectOptionItems(children),
      [items, children],
    );

    const { getTabIndex, registerItemRef, handleFocus, handleKeyDown } =
      useRovingFocus({
        items: resolvedItems,
        activeId: value,
        onSelect: onValueChange,
        orientation,
        dir,
        loop,
        selectOnFocus,
      });

    const contextValue = React.useMemo<ListboxContextValue>(
      () => ({
        value,
        onValueChange,
        getTabIndex,
        registerItemRef,
        handleFocus,
        handleKeyDown,
      }),
      [
        value,
        onValueChange,
        getTabIndex,
        registerItemRef,
        handleFocus,
        handleKeyDown,
      ],
    );

    return (
      <ListboxContext.Provider value={contextValue}>
        <div
          ref={ref}
          role="listbox"
          aria-orientation={orientation === "both" ? undefined : orientation}
          dir={dir}
          className={className}
          {...props}
        >
          {children}
        </div>
      </ListboxContext.Provider>
    );
  },
);

export interface ListboxOptionProps
  extends Omit<React.ButtonHTMLAttributes<HTMLButtonElement>, "value"> {
  /** Unique value identifying this option within the parent <Listbox>. */
  value: string;
}

export const ListboxOption = React.forwardRef<
  HTMLButtonElement,
  ListboxOptionProps
>(function ListboxOption(
  {
    value,
    disabled,
    className,
    onClick,
    onFocus,
    onKeyDown,
    children,
    ...props
  },
  forwardedRef,
) {
  const listbox = useListboxContext("ListboxOption");
  const isSelected = listbox.value === value;

  const setRef = React.useMemo(
    () =>
      mergeRefs(forwardedRef, (node: HTMLButtonElement | null) =>
        listbox.registerItemRef(value, node),
      ),
    [forwardedRef, listbox, value],
  );

  const handleClick = (event: React.MouseEvent<HTMLButtonElement>) => {
    onClick?.(event);
    if (event.defaultPrevented || disabled) return;
    listbox.onValueChange?.(value);
  };

  const handleFocus = (event: React.FocusEvent<HTMLButtonElement>) => {
    onFocus?.(event);
    if (disabled) return;
    listbox.handleFocus(value, disabled);
  };

  const handleKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>) => {
    onKeyDown?.(event);
    if (event.defaultPrevented || disabled) return;
    listbox.handleKeyDown(value, event);
  };

  return (
    <button
      ref={setRef}
      type="button"
      role="option"
      aria-selected={isSelected}
      tabIndex={listbox.getTabIndex(value, disabled)}
      disabled={disabled}
      onClick={handleClick}
      onFocus={handleFocus}
      onKeyDown={handleKeyDown}
      className={cn(
        "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
        className,
      )}
      {...props}
    >
      {children}
    </button>
  );
});
