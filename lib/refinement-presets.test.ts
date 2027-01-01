import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  buildCopilotRefinementPrompt,
  formatRefinementDisplayQuestion,
  REFINEMENT_PRESETS,
} from "./refinement-presets";

describe("refinement presets", () => {
  it("defines Shorter, Complexity, Debug code, and Edge cases presets", () => {
    assert.deepEqual(
      REFINEMENT_PRESETS.map((preset) => preset.label),
      ["Shorter", "Complexity", "Debug code", "Edge cases"],
    );
    for (const preset of REFINEMENT_PRESETS) {
      assert.ok(preset.askPrompt.trim().length > 10);
      assert.ok(preset.copilotInstruction.trim().length > 10);
    }
  });

  it("formats display questions cleanly with and without a base question", () => {
    const complexity = REFINEMENT_PRESETS[1];
    assert.equal(
      formatRefinementDisplayQuestion(
        complexity,
        "How would you detect a cycle in a linked list?",
      ),
      "Complexity: How would you detect a cycle in a linked list?",
    );
    assert.equal(
      formatRefinementDisplayQuestion(complexity, "   "),
      "Complexity",
    );
  });

  it("builds contextual Copilot refinement prompts referencing the active question", () => {
    const edgeCases = REFINEMENT_PRESETS[3];
    const withQuestion = buildCopilotRefinementPrompt(
      edgeCases,
      "Implement an LRU cache",
    );
    assert.match(withQuestion, /Edge cases/);
    assert.match(withQuestion, /Implement an LRU cache/);
    assert.match(withQuestion, /edge cases/i);

    const withoutQuestion = buildCopilotRefinementPrompt(edgeCases, "");
    assert.match(withoutQuestion, /Follow-up \(Edge cases\)/);
  });
});
