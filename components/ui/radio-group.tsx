"use client";

import * as React from "react";
import {
  type RovingFocusDirection,
  type RovingFocusItem,
  type RovingFocusOrientation,
  useRovingFocus,
} from "@/hooks/useRovingTablist";
import { cn } from "@/lib/utils";

interface RadioGroupContextValue {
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

const RadioGroupContext = React.createContext<RadioGroupContextValue | null>(
  null,
);

function useRadioGroupContext(componentName: string): RadioGroupContextValue {
  const ctx = React.useContext(RadioGroupContext);
  if (!ctx) {
    throw new Error(
      `${componentName} must be used within a <RadioGroup> component.`,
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

export interface RadioGroupProps
  extends Omit<React.HTMLAttributes<HTMLDivElement>, "dir"> {
  /** Currently checked radio option value. */
  value: string | null | undefined;
  /** Called when a radio option is checked via pointer or keyboard. */
  onValueChange?: (value: string) => void;
  /** Orientation of arrow-key navigation. Defaults to "both" per WAI-ARIA Radio Group pattern. */
  orientation?: RovingFocusOrientation;
  /** Reading direction for horizontal arrow keys. */
  dir?: RovingFocusDirection;
  /** Whether arrow navigation wraps around. Defaults to true. */
  loop?: boolean;
  /** Whether arrow-key navigation immediately checks the focused option. Defaults to true. */
  selectOnFocus?: boolean;
  /** Optional explicit item order; automatically inferred from RadioGroupItem children when omitted. */
  items?: ReadonlyArray<string | RovingFocusItem<string>>;
}

function collectRadioItems(
  children: React.ReactNode,
  out: RovingFocusItem<string>[] = [],
): RovingFocusItem<string>[] {
  React.Children.forEach(children, (child) => {
    if (!React.isValidElement(child)) return;
    if (child.type === RadioGroupItem) {
      const props = child.props as RadioGroupItemProps;
      out.push({ id: props.value, disabled: Boolean(props.disabled) });
      return;
    }
    const childProps = child.props as { children?: React.ReactNode } | null;
    if (child.type === React.Fragment && childProps?.children) {
      collectRadioItems(childProps.children, out);
    }
  });
  return out;
}

export const RadioGroup = React.forwardRef<HTMLDivElement, RadioGroupProps>(
  function RadioGroup(
    {
      value,
      onValueChange,
      orientation = "both",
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
      () => items ?? collectRadioItems(children),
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

    const contextValue = React.useMemo<RadioGroupContextValue>(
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
      <RadioGroupContext.Provider value={contextValue}>
        <div
          ref={ref}
          role="radiogroup"
          aria-orientation={orientation === "both" ? undefined : orientation}
          dir={dir}
          className={className}
          {...props}
        >
          {children}
        </div>
      </RadioGroupContext.Provider>
    );
  },
);

export interface RadioGroupItemProps
  extends Omit<React.ButtonHTMLAttributes<HTMLButtonElement>, "value"> {
  /** Unique value identifying this radio option within the parent <RadioGroup>. */
  value: string;
}

export const RadioGroupItem = React.forwardRef<
  HTMLButtonElement,
  RadioGroupItemProps
>(function RadioGroupItem(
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
  const group = useRadioGroupContext("RadioGroupItem");
  const isChecked = group.value === value;

  const setRef = React.useMemo(
    () =>
      mergeRefs(forwardedRef, (node: HTMLButtonElement | null) =>
        group.registerItemRef(value, node),
      ),
    [forwardedRef, group, value],
  );

  const handleClick = (event: React.MouseEvent<HTMLButtonElement>) => {
    onClick?.(event);
    if (event.defaultPrevented || disabled) return;
    group.onValueChange?.(value);
  };

  const handleFocus = (event: React.FocusEvent<HTMLButtonElement>) => {
    onFocus?.(event);
    if (disabled) return;
    group.handleFocus(value, disabled);
  };

  const handleKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>) => {
    onKeyDown?.(event);
    if (event.defaultPrevented || disabled) return;
    group.handleKeyDown(value, event);
  };

  return (
    <button
      ref={setRef}
      type="button"
      role="radio"
      aria-checked={isChecked}
      tabIndex={group.getTabIndex(value, disabled)}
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
