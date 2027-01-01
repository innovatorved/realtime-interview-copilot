export type RefinementPresetId =
  | "shorter"
  | "complexity"
  | "debug-code"
  | "edge-cases";

export interface RefinementPreset {
  id: RefinementPresetId;
  label: string;
  /** Prompt sent as a follow-up in Ask AI chat threads. */
  askPrompt: string;
  /** Instruction appended when refining a Copilot answer turn. */
  copilotInstruction: string;
}

export const REFINEMENT_PRESETS: readonly RefinementPreset[] = [
  {
    id: "shorter",
    label: "Shorter",
    askPrompt:
      "Make the previous answer much more concise and direct—keep only the essential talking points and key code.",
    copilotInstruction:
      "Make your previous answer much shorter and more concise. Keep only the essential talking points and key code.",
  },
  {
    id: "complexity",
    label: "Complexity",
    askPrompt:
      "Analyze the time and space complexity of the previous solution, and mention any trade-offs or ways to optimize.",
    copilotInstruction:
      "Analyze the time and space complexity of your previous answer, including key trade-offs or optimizations.",
  },
  {
    id: "debug-code",
    label: "Debug code",
    askPrompt:
      "Review the code from the previous answer for bugs, off-by-one errors, or subtle issues, and provide a corrected version if needed.",
    copilotInstruction:
      "Debug and verify the code in your previous answer for bugs, off-by-one errors, or subtle issues, and provide a corrected version if needed.",
  },
  {
    id: "edge-cases",
    label: "Edge cases",
    askPrompt:
      "List the most important edge cases and failure modes for the previous answer and explain how to handle each.",
    copilotInstruction:
      "Cover the most important edge cases, boundary conditions, and failure modes for your previous answer and how to handle them.",
  },
] as const;

export function formatRefinementDisplayQuestion(
  preset: RefinementPreset,
  baseQuestion: string,
): string {
  const trimmed = baseQuestion.trim();
  if (!trimmed) return preset.label;
  return `${preset.label}: ${trimmed}`;
}

export function buildCopilotRefinementPrompt(
  preset: RefinementPreset,
  baseQuestion: string,
): string {
  const trimmed = baseQuestion.trim();
  if (!trimmed) {
    return `Follow-up (${preset.label}): ${preset.copilotInstruction}`;
  }
  return `Follow-up (${preset.label}) on "${trimmed}": ${preset.copilotInstruction}`;
}
