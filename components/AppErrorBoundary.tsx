"use client";

import { AlertTriangle, Check, Copy, ExternalLink } from "lucide-react";
import { ErrorBoundary, type FallbackProps } from "react-error-boundary";
import { Button } from "@/components/ui/button";
import { useCrashDiagnostics } from "@/hooks/useCrashDiagnostics";
import { trackAnalyticsException } from "@/lib/analytics";
import { scrubSecrets } from "@/lib/api-errors";

function Fallback({ error, resetErrorBoundary }: FallbackProps) {
  const rawMsg = error instanceof Error ? error.message : String(error);
  const safeMsg = scrubSecrets(rawMsg) || "An unexpected error occurred.";
  const { copyState, handleCopyDiagnostics, handleReportIssue } =
    useCrashDiagnostics(error);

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
      <div className="mt-1 flex flex-wrap items-center justify-center gap-2">
        <Button
          type="button"
          size="sm"
          onClick={resetErrorBoundary}
          className="cursor-pointer"
        >
          Try again
        </Button>
        <Button
          type="button"
          variant="secondary"
          size="sm"
          onClick={() => window.location.reload()}
          className="cursor-pointer"
        >
          Reload app
        </Button>
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => void handleCopyDiagnostics()}
          className="cursor-pointer"
        >
          {copyState === "copied" ? (
            <>
              <Check className="mr-1.5 h-3.5 w-3.5" aria-hidden />
              Copied
            </>
          ) : (
            <>
              <Copy className="mr-1.5 h-3.5 w-3.5" aria-hidden />
              Copy diagnostics
            </>
          )}
        </Button>
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => void handleReportIssue()}
          className="cursor-pointer"
        >
          <ExternalLink className="mr-1.5 h-3.5 w-3.5" aria-hidden />
          Report issue
        </Button>
      </div>
      {copyState === "error" && (
        <p role="status" className="text-[11px] text-destructive">
          Could not copy diagnostics to clipboard.
        </p>
      )}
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
