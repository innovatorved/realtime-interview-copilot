import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { isInteractiveTarget } from "./browser-utils";

interface MockElOptions {
  tag: string;
  attrs?: Record<string, string>;
  isContentEditable?: boolean;
  parent?: MockEl | null;
}

class MockEl {
  tagName: string;
  attributes: Record<string, string>;
  isContentEditable: boolean;
  parentElement: MockEl | null;

  constructor({
    tag,
    attrs = {},
    isContentEditable = false,
    parent = null,
  }: MockElOptions) {
    this.tagName = tag.toUpperCase();
    this.attributes = Object.fromEntries(
      Object.entries(attrs).map(([k, v]) => [k.toLowerCase(), v]),
    );
    this.isContentEditable = isContentEditable;
    this.parentElement = parent;
  }

  getAttribute(name: string): string | null {
    const key = name.toLowerCase();
    return key in this.attributes ? this.attributes[key] : null;
  }

  matchesSingle(selector: string): boolean {
    const trimmed = selector.trim();
    if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
      const inner = trimmed.slice(1, -1);
      const eq = inner.indexOf("=");
      if (eq === -1) {
        return this.getAttribute(inner) !== null;
      }
      const attrName = inner.slice(0, eq).trim();
      const attrVal = inner
        .slice(eq + 1)
        .trim()
        .replace(/^["']|["']$/g, "");
      return this.getAttribute(attrName) === attrVal;
    }
    return this.tagName === trimmed.toUpperCase();
  }

  closest(selectorList: string): MockEl | null {
    const selectors = selectorList.split(",").map((s) => s.trim());
    let curr: MockEl | null = this;
    while (curr) {
      if (selectors.some((sel) => curr?.matchesSingle(sel))) {
        return curr;
      }
      curr = curr.parentElement;
    }
    return null;
  }
}

describe("isInteractiveTarget", () => {
  it("returns false for null and non-interactive elements", () => {
    assert.equal(isInteractiveTarget(null), false);
    const body = new MockEl({ tag: "body" });
    const div = new MockEl({ tag: "div", parent: body });
    const span = new MockEl({ tag: "span", parent: div });
    assert.equal(isInteractiveTarget(body as unknown as EventTarget), false);
    assert.equal(isInteractiveTarget(div as unknown as EventTarget), false);
    assert.equal(isInteractiveTarget(span as unknown as EventTarget), false);
  });

  it("returns true for native interactive controls", () => {
    for (const tag of [
      "button",
      "a",
      "input",
      "textarea",
      "select",
      "summary",
    ]) {
      const el = new MockEl({ tag });
      assert.equal(
        isInteractiveTarget(el as unknown as EventTarget),
        true,
        `expected <${tag}> to be interactive`,
      );
    }
  });

  it("returns true for ARIA interactive roles", () => {
    for (const role of ["button", "switch", "tab", "checkbox"]) {
      const el = new MockEl({ tag: "div", attrs: { role } });
      assert.equal(
        isInteractiveTarget(el as unknown as EventTarget),
        true,
        `expected [role="${role}"] to be interactive`,
      );
    }
  });

  it("returns true for nested children inside interactive controls via closest()", () => {
    const button = new MockEl({ tag: "button" });
    const svg = new MockEl({ tag: "svg", parent: button });
    const path = new MockEl({ tag: "path", parent: svg });
    assert.equal(isInteractiveTarget(path as unknown as EventTarget), true);

    const link = new MockEl({ tag: "a", attrs: { href: "#" } });
    const linkSpan = new MockEl({ tag: "span", parent: link });
    assert.equal(isInteractiveTarget(linkSpan as unknown as EventTarget), true);

    const switchEl = new MockEl({ tag: "div", attrs: { role: "switch" } });
    const thumb = new MockEl({ tag: "span", parent: switchEl });
    assert.equal(isInteractiveTarget(thumb as unknown as EventTarget), true);
  });

  it("handles contenteditable elements and rejects contenteditable='false'", () => {
    const editableTrue = new MockEl({
      tag: "div",
      attrs: { contenteditable: "true" },
      isContentEditable: true,
    });
    const editableChild = new MockEl({
      tag: "span",
      parent: editableTrue,
      isContentEditable: true,
    });
    const editableBare = new MockEl({
      tag: "div",
      attrs: { contenteditable: "" },
    });
    const editableFalse = new MockEl({
      tag: "div",
      attrs: { contenteditable: "false" },
      isContentEditable: false,
    });
    const nestedFalseInsideTrue = new MockEl({
      tag: "div",
      attrs: { contenteditable: "false" },
      isContentEditable: false,
      parent: editableTrue,
    });

    assert.equal(
      isInteractiveTarget(editableTrue as unknown as EventTarget),
      true,
    );
    assert.equal(
      isInteractiveTarget(editableChild as unknown as EventTarget),
      true,
    );
    assert.equal(
      isInteractiveTarget(editableBare as unknown as EventTarget),
      true,
    );
    assert.equal(
      isInteractiveTarget(editableFalse as unknown as EventTarget),
      false,
    );
    assert.equal(
      isInteractiveTarget(nestedFalseInsideTrue as unknown as EventTarget),
      false,
    );
  });

  it("resolves text-node-like targets via parentElement", () => {
    const button = new MockEl({ tag: "button" });
    const textNode = { parentElement: button } as unknown as EventTarget;
    assert.equal(isInteractiveTarget(textNode), true);
  });
});
