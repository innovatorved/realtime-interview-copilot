import { ChevronDown } from "lucide-react";
import * as React from "react";

import { cn } from "@/lib/utils";

type SelectProps = React.ComponentProps<"select"> & {
  /** Render a trailing ChevronDown icon inside a relative wrapper (defaults to true). */
  showChevron?: boolean;
  /** Optional className for the outer relative wrapper when `showChevron` is enabled. */
  wrapperClassName?: string;
  /** Optional className for the trailing ChevronDown icon. */
  chevronClassName?: string;
};

function Select({
  className,
  showChevron = true,
  wrapperClassName,
  chevronClassName,
  ref,
  ...props
}: SelectProps) {
  const selectElement = (
    <select
      className={cn(
        "flex h-9 w-full cursor-pointer rounded-md border border-border-default bg-surface-elevated px-3 text-[13px] text-text-primary transition-colors focus-visible:border-border-strong focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-surface-base aria-invalid:border-destructive aria-invalid:focus-visible:border-destructive aria-invalid:focus-visible:ring-destructive/40 disabled:cursor-not-allowed disabled:opacity-50",
        showChevron && "appearance-none pr-8",
        className,
      )}
      ref={ref}
      {...props}
    />
  );

  if (!showChevron) {
    return selectElement;
  }

  return (
    <div className={cn("relative", wrapperClassName)}>
      {selectElement}
      <ChevronDown
        className={cn(
          "pointer-events-none absolute right-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-text-secondary",
          chevronClassName,
        )}
        aria-hidden
      />
    </div>
  );
}

export { Select };
export type { SelectProps };
