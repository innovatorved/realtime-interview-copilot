"use client";

/**
 * Compact surface context drawer hosting the full shared InterviewContextEditor
 * (profile switcher, notes, resume upload/clear, job description) inside a
 * height-capped scrollable container so live answers remain readable.
 */

import { InterviewContextEditor } from "@/components/InterviewContextEditor";

export function CompactContextDrawer() {
  return (
    <div
      data-clickable
      className="app-toolbar shrink-0 max-h-[240px] overflow-y-auto border-t border-border-subtle px-3 py-2 custom-scrollbar"
    >
      <InterviewContextEditor variant="compact" />
    </div>
  );
}
