import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  OPEN_MODAL_SELECTOR,
  shouldDismissOverlayOnEscape,
} from "./useDismissOnEscape";

describe("shouldDismissOverlayOnEscape", () => {
  const emptyDoc = {
    querySelector: () => null,
  };

  it("returns true on unhandled Escape when no modal dialog is open", () => {
    assert.equal(
      shouldDismissOverlayOnEscape(
        { key: "Escape", defaultPrevented: false },
        emptyDoc,
      ),
      true,
    );
  });

  it("returns false for non-Escape keys", () => {
    assert.equal(
      shouldDismissOverlayOnEscape(
        { key: "Enter", defaultPrevented: false },
        emptyDoc,
      ),
      false,
    );
    assert.equal(
      shouldDismissOverlayOnEscape(
        { key: "Tab", defaultPrevented: false },
        emptyDoc,
      ),
      false,
    );
  });

  it("returns false when Escape was already handled (defaultPrevented)", () => {
    assert.equal(
      shouldDismissOverlayOnEscape(
        { key: "Escape", defaultPrevented: true },
        emptyDoc,
      ),
      false,
    );
  });

  it("returns false when a modal dialog is open in the DOM", () => {
    let queriedSelector = "";
    const modalDoc = {
      querySelector: (selector: string) => {
        queriedSelector = selector;
        return {} as Element;
      },
    };

    assert.equal(
      shouldDismissOverlayOnEscape(
        { key: "Escape", defaultPrevented: false },
        modalDoc,
      ),
      false,
    );
    assert.equal(queriedSelector, OPEN_MODAL_SELECTOR);
  });
});
