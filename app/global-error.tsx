"use client";

import { useEffect } from "react";
import posthog from "posthog-js";
import { scrubSecrets } from "@/lib/api-errors";

export default function GlobalError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    const sanitized = new Error(
      scrubSecrets(error.message || "Unexpected error"),
    );
    sanitized.name = error.name || "Error";
    if (error.stack) sanitized.stack = scrubSecrets(error.stack);
    posthog.captureException(sanitized);
  }, [error]);

  return (
    <html lang="en">
      <body className="flex min-h-screen items-center justify-center bg-[#181715] px-4 text-[#ebe9e5] antialiased">
        <div className="w-full max-w-md rounded-xl border border-white/10 bg-[#22201d] p-6 text-center shadow-2xl">
          <h1 className="text-base font-semibold">Something went wrong</h1>
          <p className="mt-2 text-xs text-white/65">
            An unexpected error interrupted the workspace. Your saved keys and
            local notes are safe.
          </p>
          <button
            type="button"
            onClick={() => reset()}
            className="mt-5 inline-flex h-9 items-center justify-center rounded-md bg-[#3c9a6a] px-4 text-xs font-semibold text-white transition-opacity hover:opacity-90 cursor-pointer"
          >
            Reload workspace
          </button>
        </div>
      </body>
    </html>
  );
}
