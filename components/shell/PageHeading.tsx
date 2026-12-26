import type { ComponentPropsWithoutRef } from "react";
import { cn } from "@/lib/utils";

export interface PageHeadingProps extends ComponentPropsWithoutRef<"h1"> {
  srOnly?: boolean;
}

export function PageHeading({
  srOnly = false,
  className,
  children,
  ...props
}: PageHeadingProps) {
  return (
    <h1 className={cn(srOnly && "sr-only", className)} {...props}>
      {children}
    </h1>
  );
}
