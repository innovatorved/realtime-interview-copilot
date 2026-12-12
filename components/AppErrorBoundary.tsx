"use client";

import { AlertTriangle } from "lucide-react";
import { ErrorBoundary, type FallbackProps } from "react-error-boundary";
import { trackAnalyticsException } from "@/lib/analytics";
import { scrubSecrets } from "@/lib/api-errors";
import { Button } from "@/components/ui/button";

function Fallback({ error, resetErrorBoundary }: FallbackProps) {
  const rawMsg = error instanceof Error ? error.message : String(error);
  const safeMsg = scrubSecrets(rawMsg) || "An unexpected error occurred.";
  return (
    <div className="flex min-h-screen flex-col items-center justify-center gap-3 px-6 text-text-primary app-page-bg">
      <div className="flex h-11 w-11 items-center justify-center rounded-xl border border-destructive/30 bg-destructive-muted text-destructive">
        <AlertTriangle className="h-5 w-5" aria-hidden />
      </div>
      <h1 className="text-lg font-semibold tracking-tight">
        Something went wrong
      </h1>
      <p className="max-w-md text-center text-xs leading-relaxed text-text-secondary">
        {safeMsg}
      </p>
      <div className="mt-1 flex gap-2">
        <Button type="button" size="sm" onClick={resetErrorBoundary}>
          Try again
        </Button>
        <Button
          type="button"
          variant="secondary"
          size="sm"
          onClick={() => window.location.reload()}
        >
          Reload app
        </Button>
      </div>
    </div>
  );
}

export default function AppErrorBoundary({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <ErrorBoundary
      FallbackComponent={Fallback}
      onError={(err) => {
        const rawMsg = err instanceof Error ? err.message : String(err);
        const safeMsg = scrubSecrets(rawMsg);
        console.error("[App] unhandled render error:", safeMsg);
        const safeErr = new Error(safeMsg);
        if (err instanceof Error && err.name) safeErr.name = err.name;
        trackAnalyticsException(safeErr, { source: "AppErrorBoundary" });
      }}
    >
      {children}
    </ErrorBoundary>
  );
}
