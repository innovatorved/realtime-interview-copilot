import assert from "node:assert/strict";
import { beforeEach, describe, it } from "node:test";
import {
  buildContextBlock,
  clearTruncateContextCache,
  formatSupportingDocMarker,
  hasAttachedContext,
  truncateContextForBudget,
} from "@/lib/prompt-context";
import type { SupportingDocument } from "@/lib/types";

function makeDoc(
  overrides: Partial<SupportingDocument> = {},
): SupportingDocument {
  return {
    id: overrides.id ?? "doc-1",
    title: overrides.title ?? "STAR_Leadership_Stories.md",
    fileName: overrides.fileName ?? "STAR_Leadership_Stories.md",
    category: overrides.category ?? "STAR Stories",
    content:
      overrides.content ??
      "Situation: Payment ledger outage. Action: Built idempotent retry pipeline. Result: 99.99% SLA.",
    enabled: overrides.enabled ?? true,
  };
}

describe("prompt-context supporting materials", () => {
  beforeEach(() => {
    clearTruncateContextCache();
  });

  it("formats enabled supporting docs under labeled markers and excludes disabled docs", () => {
    const enabledDoc = makeDoc({
      id: "doc-1",
      title: "STAR Leadership Stories",
      category: "STAR Stories",
      content: "Led cross-team migration with zero downtime.",
      enabled: true,
    });
    const disabledDoc = makeDoc({
      id: "doc-2",
      title: "Distributed Systems Playbook",
      category: "Playbook",
      content: "SECRET_DISABLED_CONTENT_SHOULD_NOT_APPEAR",
      enabled: false,
    });

    const block = buildContextBlock({
      existingBg: "Emphasize idempotency keys.",
      resumeText: "Staff Engineer at Acme Corp.",
      jobDescription: "Core Payments Infrastructure role.",
      supportingDocs: [enabledDoc, disabledDoc],
    });

    assert.ok(block.includes("Emphasize idempotency keys."));
    assert.ok(block.includes("--- RESUME ---\nStaff Engineer at Acme Corp."));
    assert.ok(
      block.includes(
        "--- JOB DESCRIPTION ---\nCore Payments Infrastructure role.",
      ),
    );
    assert.ok(
      block.includes(
        `${formatSupportingDocMarker(enabledDoc)}\nLed cross-team migration with zero downtime.`,
      ),
    );
    assert.equal(
      block.includes("SECRET_DISABLED_CONTENT_SHOULD_NOT_APPEAR"),
      false,
    );
    assert.equal(block.includes("Distributed Systems Playbook"), false);
  });

  it("treats enabled supporting docs as attached context and ignores disabled ones", () => {
    assert.equal(
      hasAttachedContext({
        resumeText: null,
        jobDescription: "",
        supportingDocs: [makeDoc({ enabled: false })],
      }),
      false,
    );
    assert.equal(
      hasAttachedContext({
        resumeText: null,
        jobDescription: "",
        supportingDocs: [makeDoc({ enabled: true })],
      }),
      true,
    );
  });

  it("proportionally trims oversized context while keeping notes, resume, JD, and enabled supporting docs represented", () => {
    const longNotes = `INTERVIEW_NOTES_MARKER ${"Distributed systems talking points. ".repeat(80)}`;
    const longResume = `RESUME_START_MARKER ${"Built global payments infrastructure and led teams. ".repeat(140)}`;
    const longJd = `JD_START_MARKER ${"Architect high-throughput financial ledgers and APIs. ".repeat(100)}`;
    const starDoc = makeDoc({
      id: "doc-star",
      title: "STAR Stories",
      category: "STAR Stories",
      content: `STAR_DOC_MARKER ${"Resolved critical replication lag across regions. ".repeat(100)}`,
      enabled: true,
    });
    const briefDoc = makeDoc({
      id: "doc-brief",
      title: "Stripe Architecture Brief",
      category: "Company Brief",
      content: `BRIEF_DOC_MARKER ${"Double-entry ledger and card rail settlement flows. ".repeat(100)}`,
      enabled: true,
    });

    const full = buildContextBlock({
      existingBg: longNotes,
      resumeText: longResume,
      jobDescription: longJd,
      supportingDocs: [starDoc, briefDoc],
    });

    const trimmed = truncateContextForBudget(full, 600);
    assert.ok(trimmed.length < full.length);
    assert.ok(
      trimmed.includes("INTERVIEW_NOTES_MARKER"),
      "expected interview notes to remain represented",
    );
    assert.ok(
      trimmed.includes("--- RESUME ---") &&
        trimmed.includes("RESUME_START_MARKER"),
      "expected resume section to remain represented",
    );
    assert.ok(
      trimmed.includes("--- JOB DESCRIPTION ---") &&
        trimmed.includes("JD_START_MARKER"),
      "expected job description section to remain represented",
    );
    assert.ok(
      trimmed.includes(
        "--- SUPPORTING MATERIAL [STAR Stories]: STAR Stories ---",
      ) && trimmed.includes("STAR_DOC_MARKER"),
      "expected first supporting doc to remain represented",
    );
    assert.ok(
      trimmed.includes(
        "--- SUPPORTING MATERIAL [Company Brief]: Stripe Architecture Brief ---",
      ) && trimmed.includes("BRIEF_DOC_MARKER"),
      "expected second supporting doc to remain represented",
    );
  });
});
