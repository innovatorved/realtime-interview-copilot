import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  formatAskThreadForNote,
  formatAskThreadMarkdown,
  hasSaveableAskAnswer,
  MAX_SAVED_NOTE_CHARS,
} from "./ask-thread-format";

describe("ask-thread-format", () => {
  it("formats non-empty user and assistant messages with headings and horizontal rules", () => {
    const md = formatAskThreadMarkdown([
      { role: "user", text: "  Explain CAP theorem  " },
      {
        role: "assistant",
        text: "Consistency, Availability, Partition tolerance.",
      },
      { role: "user", text: "   " },
      { role: "assistant", text: "" },
    ]);

    assert.equal(
      md,
      "### Question\n\nExplain CAP theorem\n\n---\n\n### Answer\n\nConsistency, Availability, Partition tolerance.",
    );
  });

  it("detects when a thread has a saveable assistant answer", () => {
    assert.equal(hasSaveableAskAnswer([]), false);
    assert.equal(
      hasSaveableAskAnswer([{ role: "user", text: "Hello?" }]),
      false,
    );
    assert.equal(
      hasSaveableAskAnswer([
        { role: "user", text: "Hello?" },
        { role: "assistant", text: "   ", pending: false },
      ]),
      false,
    );
    assert.equal(
      hasSaveableAskAnswer([
        { role: "user", text: "Hello?" },
        { role: "assistant", text: "Streaming...", pending: true },
      ]),
      false,
    );
    assert.equal(
      hasSaveableAskAnswer([
        { role: "user", text: "Hello?" },
        { role: "assistant", text: "Done!", pending: false },
      ]),
      true,
    );
  });

  it("leaves notes within the character limit untouched", () => {
    const messages = [
      { role: "user" as const, text: "What is Raft?" },
      { role: "assistant" as const, text: "A consensus algorithm." },
    ];
    assert.equal(
      formatAskThreadForNote(messages),
      formatAskThreadMarkdown(messages),
    );
  });

  it("truncates long multi-turn threads to fit within the note limit", () => {
    const longAnswer = "A".repeat(MAX_SAVED_NOTE_CHARS + 500);
    const saved = formatAskThreadForNote([
      { role: "user", text: "Give me a very long explanation." },
      { role: "assistant", text: longAnswer },
    ]);

    assert.ok(saved.length <= MAX_SAVED_NOTE_CHARS);
    assert.ok(
      saved.startsWith("### Question\n\nGive me a very long explanation."),
    );
    assert.ok(saved.endsWith("_(Truncated to fit note limit)_"));
  });

  it("handles very small maxChars bounds safely", () => {
    const saved = formatAskThreadForNote(
      [
        { role: "user", text: "Question" },
        { role: "assistant", text: "Answer text" },
      ],
      10,
    );
    assert.equal(saved.length, 10);
  });
});
