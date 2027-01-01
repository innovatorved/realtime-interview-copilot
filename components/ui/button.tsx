import { cva, type VariantProps } from "class-variance-authority";
import * as React from "react";

import {
  formatAccessibleShortcut,
  formatAriaKeyShortcuts,
  formatShortcut,
  Kbd,
  useIsMac,
} from "@/components/ui/Kbd";
import { cn } from "@/lib/utils";

const buttonVariants = cva(
  "inline-flex min-h-6 min-w-6 items-center justify-center whitespace-nowrap rounded-md text-[13px] font-medium transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-surface-base disabled:pointer-events-none disabled:opacity-50",
  {
    variants: {
      variant: {
        default:
          "bg-accent text-accent-foreground font-medium hover:bg-accent-hover",
        secondary:
          "border border-border-subtle bg-surface-overlay text-text-primary hover:bg-surface-raised",
        destructive:
          "bg-destructive text-accent-foreground font-medium hover:opacity-90",
        outline:
          "border border-border-default bg-transparent text-text-primary hover:bg-surface-overlay",
        ghost:
          "text-text-secondary hover:bg-surface-overlay hover:text-text-primary",
      },
      size: {
        default: "h-9 px-3.5 py-2",
        sm: "h-8 rounded-md px-2.5 text-xs",
        icon: "h-8 w-8",
        "icon-sm": "h-6 w-6",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  },
);

type ButtonBaseProps = React.ComponentProps<"button"> &
  Omit<VariantProps<typeof buttonVariants>, "size">;

type AccessibleIconLabelProps =
  | { "aria-label": string; "aria-labelledby"?: string }
  | { "aria-labelledby": string; "aria-label"?: string };

type StandardButtonProps = ButtonBaseProps & {
  size?: Exclude<
    VariantProps<typeof buttonVariants>["size"],
    "icon" | "icon-sm"
  >;
};

type IconButtonProps = Omit<ButtonBaseProps, "aria-label" | "aria-labelledby"> &
  AccessibleIconLabelProps;

type IconSizedButtonProps = IconButtonProps & {
  size: "icon" | "icon-sm";
};

type ButtonProps = StandardButtonProps | IconSizedButtonProps;

function Button({ className, variant, size, ref, ...props }: ButtonProps) {
  return (
    <button
      className={cn(buttonVariants({ variant, size, className }))}
      ref={ref}
      {...props}
    />
  );
}

function IconButton({
  className,
  variant,
  type = "button",
  ref,
  ...props
}: IconButtonProps) {
  return (
    <button
      type={type}
      className={cn(buttonVariants({ variant, size: "icon", className }))}
      ref={ref}
      {...props}
    />
  );
}

type ActionButtonProps = Omit<
  React.ComponentProps<"button">,
  "aria-label" | "aria-labelledby" | "children"
> &
  VariantProps<typeof buttonVariants> & {
    /**
     * Primary button text. Always leads the accessible name so WCAG 2.2 SC
     * 2.5.3 Label in Name is satisfied by construction.
     */
    label: string;
    /**
     * Optional additional context appended after `label` in a visually hidden
     * `sr-only` span (e.g. `label="Export .md"` + `labelContext="transcript as Markdown"`).
     */
    labelContext?: string;
    /**
     * Controls how `label` is visually rendered while keeping it present in the
     * accessibility tree at all viewport widths (WCAG Technique ARIA14):
     * - `"visible"` (default): always visible
     * - `"sm"`: visually hidden below `sm` via `sr-only sm:not-sr-only`
     * - `"sr-only"`: icon-only button; `label` is visually hidden in `sr-only`
     */
    labelVisibility?: "visible" | "sm" | "sr-only";
    /** Optional className applied to the `label` span. */
    labelClassName?: string;
    /** Optional leading icon rendered inside the `<button>`. */
    icon?: React.ReactNode;
    /** Optional trailing visual content (e.g. a live LevelMeter or status dot). */
    trailing?: React.ReactNode;
    /**
     * Optional supplementary description bound via `aria-describedby`
     * (WCAG Technique ARIA1).
     */
    description?: string;
    /**
     * Optional keyboard shortcut chord (e.g. `["Ctrl", "Space"]`).
     * Sets `aria-keyshortcuts`, appends spoken shortcut text to
     * `aria-describedby` for broad AT compatibility, ensures `title` includes
     * the formatted shortcut, and renders `<Kbd>`.
     */
    shortcut?: string | string[];
    /**
     * Where to render the visual `<Kbd>` pill when `shortcut` is provided:
     * - `"outside"` (default when `labelVisibility === "sr-only"`): renders
     *   `<Kbd>` outside `<button>` in a non-interactive wrapper so icon-only
     *   buttons never nest visible `<kbd>` text.
     * - `"inside"` (default for labeled buttons): renders `<Kbd>` inside
     *   `<button>`.
     * - `"none"`: sets `aria-keyshortcuts`, `title`, and `aria-describedby`
     *   without rendering `<Kbd>`.
     */
    shortcutPlacement?: "outside" | "inside" | "none";
    /** Size of the rendered `<Kbd>` pill. Defaults to `"xs"`. */
    shortcutSize?: "xs" | "sm";
    /** Optional className applied to the rendered `<Kbd>` pill. */
    shortcutClassName?: string;
    /** Optional className applied to the outer wrapper when `shortcutPlacement` is `"outside"`. */
    wrapperClassName?: string;
    /**
     * Forbidden on ActionButton so callers cannot override the visible `label`
     * with a mismatched `aria-label` (WCAG 2.2 SC 2.5.3).
     */
    "aria-label"?: never;
    "aria-labelledby"?: never;
  };

function ActionButton({
  className,
  variant,
  size,
  type = "button",
  ref,
  label,
  labelContext,
  labelVisibility = "visible",
  labelClassName,
  icon,
  trailing,
  description,
  shortcut,
  shortcutPlacement,
  shortcutSize = "xs",
  shortcutClassName,
  wrapperClassName,
  title,
  "aria-describedby": ariaDescribedBy,
  "aria-keyshortcuts": ariaKeyShortcutsProp,
  ...props
}: ActionButtonProps) {
  const descriptionId = React.useId();
  const isMac = useIsMac();

  const resolvedShortcutPlacement =
    shortcutPlacement ?? (labelVisibility === "sr-only" ? "outside" : "inside");

  const ariaKeyShortcuts =
    ariaKeyShortcutsProp ??
    (shortcut
      ? formatAriaKeyShortcuts(shortcut, { isMac }) || undefined
      : undefined);

  const spokenShortcut = shortcut
    ? formatAccessibleShortcut(shortcut, { isMac })
    : "";
  const visualShortcut = shortcut ? formatShortcut(shortcut, { isMac }) : "";

  const descriptionParts: string[] = [];
  if (description?.trim()) {
    descriptionParts.push(description.trim().replace(/\.$/, ""));
  }
  if (spokenShortcut) {
    descriptionParts.push(`Shortcut: ${spokenShortcut}`);
  }
  const fullDescription = descriptionParts.join(". ");

  const mergedDescribedBy =
    [ariaDescribedBy, fullDescription ? descriptionId : undefined]
      .filter(Boolean)
      .join(" ") || undefined;

  const resolvedTitle = title
    ? visualShortcut && !title.includes(visualShortcut)
      ? `${title} (${visualShortcut})`
      : title
    : visualShortcut
      ? `${label} (${visualShortcut})`
      : undefined;

  const labelSpanClass =
    labelVisibility === "sr-only"
      ? "sr-only"
      : labelVisibility === "sm"
        ? cn("sr-only sm:not-sr-only", labelClassName)
        : labelClassName;

  const buttonEl = (
    <button
      type={type}
      className={cn(buttonVariants({ variant, size, className }))}
      ref={ref}
      title={resolvedTitle}
      aria-describedby={mergedDescribedBy}
      aria-keyshortcuts={ariaKeyShortcuts}
      {...props}
    >
      {icon}
      <span className={labelSpanClass}>{label}</span>
      {labelContext ? <span className="sr-only"> {labelContext}</span> : null}
      {shortcut && resolvedShortcutPlacement === "inside" ? (
        <Kbd
          keys={shortcut}
          size={shortcutSize}
          className={shortcutClassName}
        />
      ) : null}
      {trailing}
    </button>
  );

  const descriptionNode = fullDescription ? (
    <span id={descriptionId} className="sr-only">
      {fullDescription}
    </span>
  ) : null;

  if (shortcut && resolvedShortcutPlacement === "outside") {
    return (
      <span
        className={cn(
          "inline-flex shrink-0 items-center gap-1",
          wrapperClassName,
        )}
      >
        {buttonEl}
        <Kbd
          keys={shortcut}
          size={shortcutSize}
          className={shortcutClassName}
        />
        {descriptionNode}
      </span>
    );
  }

  if (descriptionNode) {
    return (
      <>
        {buttonEl}
        {descriptionNode}
      </>
    );
  }

  return buttonEl;
}

export { ActionButton, Button, IconButton, buttonVariants };
export type { ActionButtonProps, ButtonProps, IconButtonProps };
