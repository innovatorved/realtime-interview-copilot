import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { TurnStepper } from "@/components/copilot/TurnStepper";
import { Button, buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/utils";

describe("WCAG 2.2 SC 2.5.8 minimum 24x24px target sizes", () => {
  it("enforces min-h-6 min-w-6 and defines icon-sm (h-6 w-6) in buttonVariants", () => {
    const iconSm = buttonVariants({ size: "icon-sm" });
    assert.match(iconSm, /\bmin-h-6\b/);
    assert.match(iconSm, /\bmin-w-6\b/);
    assert.match(iconSm, /\bh-6\b/);
    assert.match(iconSm, /\bw-6\b/);

    for (const size of ["default", "sm", "icon", "icon-sm"] as const) {
      const classes = buttonVariants({ size });
      assert.match(classes, /\bmin-h-6\b/);
      assert.match(classes, /\bmin-w-6\b/);
    }
  });

  it("preserves min-h-6 min-w-6 floor even when a caller passes h-5 w-5", () => {
    const merged = cn(
      buttonVariants({ size: "icon-sm", className: "h-5 w-5" }),
    );
    assert.match(merged, /\bmin-h-6\b/);
    assert.match(merged, /\bmin-w-6\b/);

    const html = renderToStaticMarkup(
      <Button size="icon-sm" className="h-5 w-5" aria-label="Compact action">
        x
      </Button>,
    );
    assert.match(html, /\bmin-h-6\b/);
    assert.match(html, /\bmin-w-6\b/);
  });

  it("renders TurnStepper compact and standard buttons with min-h-6 min-w-6 and focus rings", () => {
    const compactHtml = renderToStaticMarkup(
      <TurnStepper
        turnsCount={3}
        activeTurnIndex={1}
        canGoPrev
        canGoNext
        onPrev={() => {}}
        onNext={() => {}}
        compact
      />,
    );
    const compactButtons = compactHtml.match(/<button\b[^>]*>/g) ?? [];
    assert.equal(compactButtons.length, 2);
    for (const btn of compactButtons) {
      assert.match(btn, /\bmin-h-6\b/);
      assert.match(btn, /\bmin-w-6\b/);
      assert.match(btn, /\bfocus-visible:ring-2\b/);
    }

    const standardHtml = renderToStaticMarkup(
      <TurnStepper
        turnsCount={3}
        activeTurnIndex={1}
        canGoPrev
        canGoNext
        onPrev={() => {}}
        onNext={() => {}}
      />,
    );
    const standardButtons = standardHtml.match(/<button\b[^>]*>/g) ?? [];
    assert.equal(standardButtons.length, 2);
    for (const btn of standardButtons) {
      assert.match(btn, /\bmin-h-6\b/);
      assert.match(btn, /\bmin-w-6\b/);
      assert.match(btn, /\bfocus-visible:ring-2\b/);
    }
  });
});
