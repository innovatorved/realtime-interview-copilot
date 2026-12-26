import type { ComponentPropsWithoutRef } from "react";
import { cn } from "@/lib/utils";

export const MAIN_CONTENT_ID = "main-content";

export type PageMainProps = ComponentPropsWithoutRef<"main">;

export function PageMain({
  id = MAIN_CONTENT_ID,
  tabIndex = -1,
  className,
  children,
  ...props
}: PageMainProps) {
  return (
    <main
      id={id}
      tabIndex={tabIndex}
      className={cn("focus:outline-none", className)}
      {...props}
    >
      {children}
    </main>
  );
}
