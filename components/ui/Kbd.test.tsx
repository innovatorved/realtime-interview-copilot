import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { formatAccessibleShortcut, Kbd } from "./Kbd";

describe("formatAccessibleShortcut", () => {
  it("formats macOS modifier tokens and glyphs into spoken names", () => {
    assert.equal(
      formatAccessibleShortcut(["Mod", "Shift", "E"], { isMac: true }),
      "Command + Shift + E",
    );
    assert.equal(
      formatAccessibleShortcut(["Alt", "1"], { isMac: true }),
      "Option + 1",
    );
    assert.equal(
      formatAccessibleShortcut(["Ctrl", "Space"], { isMac: true }),
      "Control + Space",
    );
    assert.equal(
      formatAccessibleShortcut(["⌘", "⇧", "⌥", "↵"], { isMac: true }),
      "Command + Shift + Option + Enter",
    );
  });

  it("formats Windows/Linux modifier tokens into spoken names", () => {
    assert.equal(
      formatAccessibleShortcut(["Mod", "Shift", "E"], { isMac: false }),
      "Control + Shift + E",
    );
    assert.equal(
      formatAccessibleShortcut(["Alt", "1"], { isMac: false }),
      "Alt + 1",
    );
    assert.equal(
      formatAccessibleShortcut(["Ctrl", "Space"], { isMac: false }),
      "Control + Space",
    );
  });

  it("translates arrows, Escape, Backspace, and omits ellipsis placeholders", () => {
    assert.equal(
      formatAccessibleShortcut(["↑", "↓", "←", "→"], { isMac: false }),
      "Up Arrow + Down Arrow + Left Arrow + Right Arrow",
    );
    assert.equal(formatAccessibleShortcut("Esc", { isMac: false }), "Escape");
    assert.equal(
      formatAccessibleShortcut("Backspace", { isMac: true }),
      "Backspace",
    );
    assert.equal(
      formatAccessibleShortcut(["Mod", "Shift", "…"], { isMac: true }),
      "Command + Shift",
    );
    assert.equal(
      formatAccessibleShortcut(["Mod", "Shift", "…"], { isMac: false }),
      "Control + Shift",
    );
  });
});

describe("Kbd component", () => {
  const originalWindow = globalThis.window;
  const originalDocument = globalThis.document;
  const originalNavigator = globalThis.navigator;
  let root: Root | null = null;

  afterEach(() => {
    if (root) {
      act(() => {
        root?.unmount();
      });
      root = null;
    }
    if (originalWindow === undefined) {
      Reflect.deleteProperty(globalThis, "window");
    } else {
      globalThis.window = originalWindow;
    }
    if (originalDocument === undefined) {
      Reflect.deleteProperty(globalThis, "document");
    } else {
      globalThis.document = originalDocument;
    }
    if (originalNavigator === undefined) {
      Reflect.deleteProperty(globalThis, "navigator");
    } else {
      Object.defineProperty(globalThis, "navigator", {
        value: originalNavigator,
        configurable: true,
      });
    }
  });

  it("preserves outer aria-hidden='true' by default without sr-only text", () => {
    const html = renderToStaticMarkup(<Kbd keys={["Mod", "Shift", "E"]} />);
    assert.match(html, /^<span aria-hidden="true"/);
    assert.doesNotMatch(html, /sr-only/);
    assert.doesNotMatch(html, /<kbd[^>]*aria-hidden=/);
  });

  it("removes outer aria-hidden, hides visual kbd pills, and renders sr-only text when accessible={true}", () => {
    const html = renderToStaticMarkup(
      <Kbd keys={["Mod", "Shift", "E"]} accessible />,
    );
    assert.doesNotMatch(html, /^<span[^>]*aria-hidden=/);
    const kbdMatches = html.match(/<kbd[^>]*aria-hidden="true"[^>]*>/g) ?? [];
    assert.equal(kbdMatches.length, 3);
    assert.match(html, /<span class="sr-only">Control \+ Shift \+ E<\/span>/);
  });

  it("hydrates macOS spoken labels and glyphs when Electron platform is darwin", () => {
    class SimpleNode {
      nodeType = 1;
      nodeName: string;
      tagName: string;
      childNodes: Array<SimpleNode | SimpleText> = [];
      parentNode: SimpleNode | null = null;
      ownerDocument: SimpleDoc;
      attributes = new Map<string, string>();
      style: Record<string, string> = {};
      constructor(tag: string, doc: SimpleDoc) {
        this.tagName = tag.toUpperCase();
        this.nodeName = this.tagName;
        this.ownerDocument = doc;
      }
      appendChild<T extends SimpleNode | SimpleText>(child: T): T {
        child.parentNode = this;
        this.childNodes.push(child);
        return child;
      }
      removeChild<T extends SimpleNode | SimpleText>(child: T): T {
        this.childNodes = this.childNodes.filter((c) => c !== child);
        child.parentNode = null;
        return child;
      }
      insertBefore<T extends SimpleNode | SimpleText>(
        child: T,
        before: SimpleNode | SimpleText | null,
      ): T {
        child.parentNode = this;
        const idx = before ? this.childNodes.indexOf(before) : -1;
        if (idx >= 0) this.childNodes.splice(idx, 0, child);
        else this.childNodes.push(child);
        return child;
      }
      setAttribute(k: string, v: string) {
        this.attributes.set(k, String(v));
      }
      removeAttribute(k: string) {
        this.attributes.delete(k);
      }
      getAttribute(k: string) {
        return this.attributes.get(k) ?? null;
      }
      addEventListener() {}
      removeEventListener() {}
      get textContent(): string {
        return this.childNodes.map((c) => c.textContent).join("");
      }
      set textContent(v: string) {
        this.childNodes = v ? [new SimpleText(v, this.ownerDocument)] : [];
      }
    }
    class SimpleText {
      nodeType = 3;
      nodeName = "#text";
      parentNode: SimpleNode | null = null;
      ownerDocument: SimpleDoc;
      data: string;
      constructor(text: string, doc: SimpleDoc) {
        this.data = text;
        this.ownerDocument = doc;
      }
      get nodeValue() {
        return this.data;
      }
      set nodeValue(v: string) {
        this.data = v;
      }
      get textContent() {
        return this.data;
      }
      set textContent(v: string) {
        this.data = v;
      }
    }
    class SimpleDoc {
      nodeType = 9;
      defaultView: unknown;
      documentElement: SimpleNode;
      body: SimpleNode;
      constructor() {
        this.documentElement = new SimpleNode("html", this);
        this.body = new SimpleNode("body", this);
      }
      createElement(tag: string) {
        return new SimpleNode(tag, this);
      }
      createTextNode(text: string) {
        return new SimpleText(text, this);
      }
      addEventListener() {}
      removeEventListener() {}
    }

    const doc = new SimpleDoc();
    const win = {
      document: doc,
      HTMLIFrameElement: class {},
      electronAPI: { platform: "darwin" },
      addEventListener() {},
      removeEventListener() {},
    };
    doc.defaultView = win;
    (globalThis as unknown as { window: unknown }).window = win;
    (globalThis as unknown as { document: unknown }).document = doc;
    (
      globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }
    ).IS_REACT_ACT_ENVIRONMENT = true;

    const container = doc.createElement("div");
    doc.body.appendChild(container);
    root = createRoot(container as unknown as Element);

    act(() => {
      root?.render(<Kbd keys={["Mod", "Shift", "E"]} accessible />);
    });

    const outer = container.childNodes[0] as SimpleNode;
    assert.equal(outer.getAttribute("aria-hidden"), null);

    const kbdNodes = outer.childNodes.filter(
      (n): n is SimpleNode => n instanceof SimpleNode && n.tagName === "KBD",
    );
    assert.deepEqual(
      kbdNodes.map((n) => n.textContent),
      ["⌘", "⇧", "E"],
    );
    for (const kbdNode of kbdNodes) {
      assert.equal(kbdNode.getAttribute("aria-hidden"), "true");
    }

    const srNode = outer.childNodes.find(
      (n): n is SimpleNode =>
        n instanceof SimpleNode && n.getAttribute("class") === "sr-only",
    );
    assert.ok(srNode, "expected sr-only span");
    assert.equal(srNode.textContent, "Command + Shift + E");
  });
});
