import type * as React from "react";
import { cn } from "@/lib/utils";

type VLogoProps = React.SVGProps<SVGSVGElement> & {
  size?: number;
};

/**
 * Meeting Copilot 3-bar waveform mark — matches the desktop app icon
 * (SayItDev-style rounded 3-bar waveform in the signature forest-green theme).
 */
export function VLogo({ size = 20, className, ...props }: VLogoProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 64 64"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden="true"
      className={cn("shrink-0", className)}
      {...props}
    >
      <rect x="11" y="21" width="10" height="22" rx="5" fill="currentColor" />
      <rect x="27" y="10" width="10" height="44" rx="5" fill="currentColor" />
      <rect x="43" y="17" width="10" height="30" rx="5" fill="currentColor" />
    </svg>
  );
}

type LogoMarkProps = React.HTMLAttributes<HTMLSpanElement> & {
  size?: "xs" | "sm" | "md" | "lg";
  inverted?: boolean;
};

const BOX: Record<
  NonNullable<LogoMarkProps["size"]>,
  { box: string; icon: number }
> = {
  xs: { box: "h-5 w-5 rounded-[5px]", icon: 14 },
  sm: { box: "h-7 w-7 rounded-[6px]", icon: 18 },
  md: { box: "h-9 w-9 rounded-[7px]", icon: 22 },
  lg: { box: "h-10 w-10 rounded-[8px]", icon: 24 },
};

export function LogoMark({
  size = "md",
  inverted = false,
  className,
  ...props
}: LogoMarkProps) {
  const { box, icon } = BOX[size];
  return (
    <span
      className={cn(
        "inline-flex items-center justify-center shrink-0 select-none border transition-colors",
        box,
        inverted
          ? "bg-accent text-accent-foreground border-accent"
          : "bg-accent-muted text-accent-text border-accent/30",
        className,
      )}
      {...props}
    >
      <VLogo size={icon} />
    </span>
  );
}
