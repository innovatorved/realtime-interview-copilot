import { cva, type VariantProps } from "class-variance-authority";
import {
  AudioLines,
  Check,
  Circle,
  CircleDot,
  Download,
  type LucideIcon,
  Radio,
  Sparkles,
  TriangleAlert,
} from "lucide-react";
import type * as React from "react";

import { cn } from "@/lib/utils";

const statusIndicatorVariants = cva(
  "inline-flex shrink-0 items-center justify-center leading-none",
  {
    variants: {
      variant: {
        ready: "text-accent-text",
        downloaded: "text-accent-text",
        missing: "text-warning",
        updating: "text-info",
        off: "text-text-tertiary",
        listening: "text-accent-text",
        speaking: "text-accent-text",
        thinking: "text-info",
        recording: "text-signal-copilot",
      },
      size: {
        xs: "[&>svg]:h-2.5 [&>svg]:w-2.5",
        sm: "[&>svg]:h-3 [&>svg]:w-3",
        md: "[&>svg]:h-3.5 [&>svg]:w-3.5",
      },
      pulse: {
        none: "",
        subtle: "motion-safe:animate-pulse",
        recording: "motion-safe:animate-recording-pulse",
      },
    },
    defaultVariants: {
      size: "sm",
      pulse: "none",
    },
  },
);

type StatusIndicatorVariant = NonNullable<
  VariantProps<typeof statusIndicatorVariants>["variant"]
>;

const STATUS_INDICATOR_ICONS: Record<StatusIndicatorVariant, LucideIcon> = {
  ready: Check,
  downloaded: Check,
  missing: TriangleAlert,
  updating: Download,
  off: Circle,
  listening: CircleDot,
  speaking: AudioLines,
  thinking: Sparkles,
  recording: Radio,
};

const STATUS_INDICATOR_GLYPH_NAME: Record<StatusIndicatorVariant, string> = {
  ready: "check",
  downloaded: "check",
  missing: "triangle-alert",
  updating: "download",
  off: "circle",
  listening: "circle-dot",
  speaking: "audio-lines",
  thinking: "sparkles",
  recording: "radio",
};

type StatusIndicatorBaseProps = Omit<React.ComponentProps<"span">, "children"> &
  Omit<VariantProps<typeof statusIndicatorVariants>, "variant"> & {
    /** Semantic status variant that maps to both a theme color token and a distinct icon glyph. */
    variant: StatusIndicatorVariant;
  };

type StatusIndicatorAccessibilityProps =
  | {
      /** Screen-reader text describing the status (WCAG 2.2 G14). */
      label: string;
      decorative?: false;
    }
  | {
      /**
       * Mark decorative ONLY when the parent control already exposes the same
       * status via visible text or `aria-label`.
       */
      decorative: true;
      label?: never;
    };

type StatusIndicatorProps = StatusIndicatorBaseProps &
  StatusIndicatorAccessibilityProps;

function StatusIndicator({
  variant,
  size,
  pulse,
  label,
  decorative,
  className,
  ...props
}: StatusIndicatorProps) {
  const Icon = STATUS_INDICATOR_ICONS[variant];

  return (
    <span
      data-slot="status-indicator"
      data-status={variant}
      data-glyph={STATUS_INDICATOR_GLYPH_NAME[variant]}
      aria-hidden={decorative ? "true" : undefined}
      className={cn(
        statusIndicatorVariants({ variant, size, pulse }),
        className,
      )}
      {...props}
    >
      <Icon aria-hidden="true" strokeWidth={2.25} className="shrink-0" />
      {!decorative && <span className="sr-only">{label}</span>}
    </span>
  );
}

export {
  StatusIndicator,
  STATUS_INDICATOR_GLYPH_NAME,
  STATUS_INDICATOR_ICONS,
  statusIndicatorVariants,
};
export type { StatusIndicatorProps, StatusIndicatorVariant };
