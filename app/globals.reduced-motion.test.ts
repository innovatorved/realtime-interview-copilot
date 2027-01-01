import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";

function extractReducedMotionBlock(css: string): string {
  const start = css.indexOf("@media (prefers-reduced-motion: reduce)");
  if (start === -1) {
    throw new Error(
      "Missing @media (prefers-reduced-motion: reduce) block in app/globals.css",
    );
  }
  const openBrace = css.indexOf("{", start);
  if (openBrace === -1) {
    throw new Error("Malformed @media (prefers-reduced-motion: reduce) block");
  }
  let depth = 0;
  for (let i = openBrace; i < css.length; i += 1) {
    if (css[i] === "{") depth += 1;
    else if (css[i] === "}") {
      depth -= 1;
      if (depth === 0) {
        return css.slice(openBrace + 1, i);
      }
    }
  }
  throw new Error("Unterminated @media (prefers-reduced-motion: reduce) block");
}

describe("globals.css prefers-reduced-motion baseline (WCAG 2.2 C39)", () => {
  const css = readFileSync(join(process.cwd(), "app/globals.css"), "utf8");
  const reducedMotionBlock = extractReducedMotionBlock(css);

  it("overrides --animate-recording-pulse custom property to none", () => {
    assert.match(
      reducedMotionBlock,
      /--animate-recording-pulse\s*:\s*none\s*;/,
    );
  });

  it("disables continuous Tailwind and custom pulse/bounce animations", () => {
    assert.match(
      reducedMotionBlock,
      /\.animate-recording-pulse[\s\S]*?\.animate-pulse[\s\S]*?\.animate-bounce\s*\{[\s\S]*?animation\s*:\s*none\s*;/,
    );
  });

  it("replaces .animate-skeleton shimmer with static --color-surface-elevated fill", () => {
    const skeletonMatch = reducedMotionBlock.match(
      /\.animate-skeleton\s*\{([\s\S]*?)\}/,
    );
    assert.ok(
      skeletonMatch,
      "Expected .animate-skeleton rule inside prefers-reduced-motion block",
    );
    assert.match(skeletonMatch[1], /animation\s*:\s*none\s*;/);
    assert.match(
      skeletonMatch[1],
      /background\s*:\s*var\(--color-surface-elevated\)\s*;/,
    );
  });

  it("disables .animate-fade-in-scale and scroll-driven .scroll-fade-y animations", () => {
    assert.match(
      reducedMotionBlock,
      /\.animate-fade-in-scale\s*\{[\s\S]*?animation\s*:\s*none\s*;/,
    );
    const scrollFadeMatch = reducedMotionBlock.match(
      /\.scroll-fade-y\s*\{([\s\S]*?)\}/,
    );
    assert.ok(
      scrollFadeMatch,
      "Expected .scroll-fade-y rule inside prefers-reduced-motion block",
    );
    assert.match(scrollFadeMatch[1], /animation\s*:\s*none\s*;/);
    assert.match(scrollFadeMatch[1], /animation-timeline\s*:\s*auto\s*;/);
  });

  it("does not disable functional preload spinners (.animate-spin)", () => {
    assert.doesNotMatch(reducedMotionBlock, /\.animate-spin\b/);
  });
});
