import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  parseResumeFile,
  parseSupportingDocumentFile,
  RESUME_MAX_CHARS,
  SUPPORTING_DOC_MAX_CHARS,
} from "@/lib/resume-parser";

describe("resume-parser supporting documents", () => {
  it("parses .md and .txt supporting documents and trims cleanly to 4,000 chars", async () => {
    const mdContent = `# STAR Stories\n\n${"Led reliability initiative. ".repeat(300)}`;
    const mdFile = new File([mdContent], "STAR_Leadership_Stories.md", {
      type: "text/markdown",
    });

    const parsed = await parseSupportingDocumentFile(mdFile);
    assert.equal(parsed.fileName, "STAR_Leadership_Stories.md");
    assert.equal(parsed.truncated, true);
    assert.equal(parsed.text.length, SUPPORTING_DOC_MAX_CHARS);
    assert.equal(parsed.originalLength, mdContent.length);
  });

  it("respects custom maxChars cap when remaining profile budget is below 4,000", async () => {
    const txtFile = new File(["a".repeat(1500)], "company-brief.txt", {
      type: "text/plain",
    });
    const parsed = await parseSupportingDocumentFile(txtFile, {
      maxChars: 500,
    });
    assert.equal(parsed.truncated, true);
    assert.equal(parsed.text.length, 500);
    assert.equal(parsed.originalLength, 1500);
  });

  it("rejects unsupported file extensions for supporting documents", async () => {
    const pngFile = new File(["binary"], "diagram.png", { type: "image/png" });
    await assert.rejects(
      () => parseSupportingDocumentFile(pngFile),
      /Unsupported file type.*\.md/i,
    );
  });

  it("preserves 6,000-character limit for primary resume uploads", async () => {
    const resumeFile = new File(["r".repeat(7000)], "resume.txt", {
      type: "text/plain",
    });
    const parsed = await parseResumeFile(resumeFile);
    assert.equal(parsed.truncated, true);
    assert.equal(parsed.text.length, RESUME_MAX_CHARS);
  });
});
