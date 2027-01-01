import assert from "node:assert/strict";
import { describe, it } from "node:test";
import React, { act, useState } from "react";
import type { Root } from "react-dom/client";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";

class MiniNode {
  nodeType: number;
  nodeName: string;
  parentNode: MiniNode | null = null;
  childNodes: MiniNode[] = [];
  ownerDocument: MiniDocument | null = null;
  private _text = "";

  constructor(nodeType: number, nodeName: string, doc: MiniDocument | null) {
    this.nodeType = nodeType;
    this.nodeName = nodeName;
    this.ownerDocument = doc;
  }

  get firstChild(): MiniNode | null {
    return this.childNodes[0] ?? null;
  }

  get lastChild(): MiniNode | null {
    return this.childNodes[this.childNodes.length - 1] ?? null;
  }

  get nextSibling(): MiniNode | null {
    if (!this.parentNode) return null;
    const idx = this.parentNode.childNodes.indexOf(this);
    return idx >= 0 ? (this.parentNode.childNodes[idx + 1] ?? null) : null;
  }

  get previousSibling(): MiniNode | null {
    if (!this.parentNode) return null;
    const idx = this.parentNode.childNodes.indexOf(this);
    return idx > 0 ? (this.parentNode.childNodes[idx - 1] ?? null) : null;
  }

  get nodeValue(): string | null {
    return this.nodeType === 3 || this.nodeType === 8 ? this._text : null;
  }

  set nodeValue(val: string | null) {
    this._text = val ?? "";
  }

  get textContent(): string {
    if (this.nodeType === 3 || this.nodeType === 8) return this._text;
    return this.childNodes.map((c) => c.textContent).join("");
  }

  set textContent(val: string) {
    this._text = String(val ?? "");
    if (this.nodeType === 1) {
      this.childNodes = [];
      if (this._text) {
        const tn = new MiniText(this._text, this.ownerDocument);
        tn.parentNode = this;
        this.childNodes.push(tn);
      }
    }
  }

  appendChild<T extends MiniNode>(child: T): T {
    if (child.parentNode) child.parentNode.removeChild(child);
    child.parentNode = this;
    this.childNodes.push(child);
    return child;
  }

  insertBefore<T extends MiniNode>(child: T, before: MiniNode | null): T {
    if (child.parentNode) child.parentNode.removeChild(child);
    child.parentNode = this;
    if (!before) {
      this.childNodes.push(child);
      return child;
    }
    const idx = this.childNodes.indexOf(before);
    if (idx === -1) this.childNodes.push(child);
    else this.childNodes.splice(idx, 0, child);
    return child;
  }

  removeChild<T extends MiniNode>(child: T): T {
    const idx = this.childNodes.indexOf(child);
    if (idx >= 0) {
      this.childNodes.splice(idx, 1);
      child.parentNode = null;
    }
    return child;
  }

  contains(other: MiniNode | null): boolean {
    let cur = other;
    while (cur) {
      if (cur === this) return true;
      cur = cur.parentNode;
    }
    return false;
  }
}

class MiniText extends MiniNode {
  constructor(text: string, doc: MiniDocument | null) {
    super(3, "#text", doc);
    this.nodeValue = text;
  }
}

class MiniComment extends MiniNode {
  constructor(text: string, doc: MiniDocument | null) {
    super(8, "#comment", doc);
    this.nodeValue = text;
  }
}

class MiniElement extends MiniNode {
  tagName: string;
  namespaceURI = "http://www.w3.org/1999/xhtml";
  attributes = new Map<string, string>();
  style: Record<string, string> = {};
  dataset: Record<string, string> = {};
  private listeners = new Map<string, Set<(e: unknown) => void>>();
  disabled = false;
  type = "";
  value = "";
  checked = false;
  hidden = false;

  constructor(tag: string, doc: MiniDocument | null) {
    super(1, tag.toUpperCase(), doc);
    this.tagName = tag.toUpperCase();
  }

  get id(): string {
    return this.attributes.get("id") ?? "";
  }

  set id(val: string) {
    this.attributes.set("id", val);
  }

  get className(): string {
    return this.attributes.get("class") ?? "";
  }

  set className(val: string) {
    this.attributes.set("class", val);
  }

  get tabIndex(): number {
    const attr = this.attributes.get("tabindex");
    return attr !== undefined ? Number(attr) : 0;
  }

  set tabIndex(val: number) {
    this.attributes.set("tabindex", String(val));
  }

  setAttribute(name: string, value: string): void {
    const lower = name.toLowerCase();
    this.attributes.set(lower, String(value));
    if (lower === "disabled") this.disabled = true;
    if (lower === "hidden") this.hidden = true;
  }

  setAttributeNS(_ns: string | null, name: string, value: string): void {
    this.setAttribute(name, value);
  }

  getAttribute(name: string): string | null {
    return this.attributes.get(name.toLowerCase()) ?? null;
  }

  removeAttribute(name: string): void {
    const lower = name.toLowerCase();
    this.attributes.delete(lower);
    if (lower === "disabled") this.disabled = false;
    if (lower === "hidden") this.hidden = false;
  }

  hasAttribute(name: string): boolean {
    return this.attributes.has(name.toLowerCase());
  }

  closest(selector: string): MiniElement | null {
    if (selector === "[dir]") {
      let cur: MiniNode | null = this;
      while (cur) {
        if (cur instanceof MiniElement && cur.hasAttribute("dir")) {
          return cur;
        }
        cur = cur.parentNode;
      }
    }
    return null;
  }

  addEventListener(type: string, fn: (e: unknown) => void): void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(fn);
  }

  removeEventListener(type: string, fn: (e: unknown) => void): void {
    this.listeners.get(type)?.delete(fn);
  }

  dispatchEvent(event: Record<string, unknown>): boolean {
    event.target = event.target ?? this;
    let cur: MiniNode | null = this;
    while (cur) {
      if (cur instanceof MiniElement) {
        event.currentTarget = cur;
        const handlers = cur.listeners.get(String(event.type));
        if (handlers) {
          for (const fn of handlers) fn(event);
        }
      }
      if (!event.bubbles) break;
      cur = cur.parentNode;
    }
    return !event.defaultPrevented;
  }

  focus(): void {
    if (this.ownerDocument) {
      this.ownerDocument.activeElement = this;
    }
  }

  findAll(
    predicate: (el: MiniElement) => boolean,
    out: MiniElement[] = [],
  ): MiniElement[] {
    if (predicate(this)) out.push(this);
    for (const child of this.childNodes) {
      if (child instanceof MiniElement) child.findAll(predicate, out);
    }
    return out;
  }
}

class MiniDocument extends MiniNode {
  documentElement: MiniElement;
  body: MiniElement;
  head: MiniElement;
  activeElement: MiniElement | null = null;
  defaultView: unknown = null;
  private listeners = new Map<string, Set<(e: unknown) => void>>();

  constructor() {
    super(9, "#document", null);
    this.ownerDocument = this;
    this.documentElement = new MiniElement("html", this);
    this.head = new MiniElement("head", this);
    this.body = new MiniElement("body", this);
    this.documentElement.appendChild(this.head);
    this.documentElement.appendChild(this.body);
    this.appendChild(this.documentElement);
  }

  createElement(tag: string): MiniElement {
    return new MiniElement(tag, this);
  }

  createElementNS(_ns: string, tag: string): MiniElement {
    return new MiniElement(tag, this);
  }

  createTextNode(text: string): MiniText {
    return new MiniText(text, this);
  }

  createComment(text: string): MiniComment {
    return new MiniComment(text, this);
  }

  addEventListener(type: string, fn: (e: unknown) => void): void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(fn);
  }

  removeEventListener(type: string, fn: (e: unknown) => void): void {
    this.listeners.get(type)?.delete(fn);
  }
}

async function withDom<T>(
  run: (ctx: {
    doc: MiniDocument;
    container: MiniElement;
    render: (element: React.ReactElement) => Promise<void>;
    pressKey: (
      target: MiniElement,
      key: string,
    ) => Promise<{ defaultPrevented: boolean }>;
  }) => Promise<T>,
): Promise<T> {
  const prevWindow = globalThis.window;
  const prevDocument = globalThis.document;
  const prevNavigator = globalThis.navigator;
  const prevActEnv = (globalThis as Record<string, unknown>)
    .IS_REACT_ACT_ENVIRONMENT;

  const doc = new MiniDocument();
  const win = {
    document: doc,
    navigator: { platform: "Linux x86_64", userAgent: "Mozilla/5.0" },
    addEventListener: () => {},
    removeEventListener: () => {},
    getComputedStyle: () => ({ direction: "ltr" }),
    HTMLElement: MiniElement,
    HTMLIFrameElement: class {},
    Element: MiniElement,
    Node: MiniNode,
  };
  doc.defaultView = win;

  (globalThis as Record<string, unknown>).window = win;
  (globalThis as Record<string, unknown>).document = doc;
  (globalThis as Record<string, unknown>).navigator = win.navigator;
  (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

  const { createRoot } = await import("react-dom/client");
  const container = doc.createElement("div");
  doc.body.appendChild(container);
  let root: Root | null = null;

  const render = async (element: React.ReactElement) => {
    await act(async () => {
      if (!root) {
        root = createRoot(container as unknown as Element);
      }
      root.render(element);
    });
  };

  const pressKey = async (target: MiniElement, key: string) => {
    let defaultPrevented = false;
    const event = {
      type: "keydown",
      key,
      bubbles: true,
      cancelable: true,
      altKey: false,
      ctrlKey: false,
      metaKey: false,
      shiftKey: false,
      get defaultPrevented() {
        return defaultPrevented;
      },
      preventDefault() {
        defaultPrevented = true;
      },
      stopPropagation() {},
    };
    await act(async () => {
      target.dispatchEvent(event);
    });
    return { defaultPrevented };
  };

  try {
    return await run({ doc, container, render, pressKey });
  } finally {
    if (root) {
      await act(async () => {
        root?.unmount();
      });
    }
    (globalThis as Record<string, unknown>).window = prevWindow;
    (globalThis as Record<string, unknown>).document = prevDocument;
    (globalThis as Record<string, unknown>).navigator = prevNavigator;
    (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT =
      prevActEnv;
  }
}

describe("RadioGroup compound primitive", () => {
  it("supports ArrowDown, ArrowUp, ArrowRight, ArrowLeft, Home, End with roving tabIndex and aria-checked", async () => {
    await withDom(async ({ doc, container, render, pressKey }) => {
      function Harness() {
        const [selected, setSelected] = useState("cursor");
        return (
          <RadioGroup
            value={selected}
            onValueChange={setSelected}
            aria-label="Capture Display"
          >
            <RadioGroupItem id="radio-cursor" value="cursor">
              Follow Cursor
            </RadioGroupItem>
            <RadioGroupItem id="radio-overlay" value="overlay">
              Overlay Display
            </RadioGroupItem>
            <RadioGroupItem id="radio-primary" value="display:1">
              Built-in Display
            </RadioGroupItem>
          </RadioGroup>
        );
      }

      await render(<Harness />);

      const group = container.findAll(
        (el) => el.getAttribute("role") === "radiogroup",
      )[0];
      assert.ok(group);
      assert.equal(group.getAttribute("aria-label"), "Capture Display");

      const getRadios = () =>
        container.findAll((el) => el.getAttribute("role") === "radio");

      const assertChecked = (expectedId: string) => {
        const radios = getRadios();
        const tabbable = radios.filter((r) => r.tabIndex === 0);
        assert.equal(tabbable.length, 1);
        assert.equal(tabbable[0].id, expectedId);
        for (const r of radios) {
          assert.equal(
            r.getAttribute("aria-checked"),
            r.id === expectedId ? "true" : "false",
          );
        }
      };

      assertChecked("radio-cursor");

      // ArrowDown: cursor -> overlay
      await pressKey(getRadios()[0], "ArrowDown");
      assert.equal(doc.activeElement?.id, "radio-overlay");
      assertChecked("radio-overlay");

      // ArrowRight: overlay -> primary
      await pressKey(getRadios()[1], "ArrowRight");
      assert.equal(doc.activeElement?.id, "radio-primary");
      assertChecked("radio-primary");

      // ArrowDown wraps: primary -> cursor
      await pressKey(getRadios()[2], "ArrowDown");
      assert.equal(doc.activeElement?.id, "radio-cursor");
      assertChecked("radio-cursor");

      // ArrowLeft wraps: cursor -> primary
      await pressKey(getRadios()[0], "ArrowLeft");
      assert.equal(doc.activeElement?.id, "radio-primary");
      assertChecked("radio-primary");

      // ArrowUp: primary -> overlay
      await pressKey(getRadios()[2], "ArrowUp");
      assert.equal(doc.activeElement?.id, "radio-overlay");
      assertChecked("radio-overlay");

      // Home: overlay -> cursor
      await pressKey(getRadios()[1], "Home");
      assert.equal(doc.activeElement?.id, "radio-cursor");
      assertChecked("radio-cursor");

      // End: cursor -> primary
      await pressKey(getRadios()[0], "End");
      assert.equal(doc.activeElement?.id, "radio-primary");
      assertChecked("radio-primary");
    });
  });

  it("skips disabled radio options and keeps tabIndex=-1 on disabled items", async () => {
    await withDom(async ({ doc, container, render, pressKey }) => {
      function Harness() {
        const [selected, setSelected] = useState("first");
        return (
          <RadioGroup
            value={selected}
            onValueChange={setSelected}
            aria-label="Displays"
          >
            <RadioGroupItem id="r-1" value="first">
              First
            </RadioGroupItem>
            <RadioGroupItem id="r-2" value="second" disabled>
              Second
            </RadioGroupItem>
            <RadioGroupItem id="r-3" value="third">
              Third
            </RadioGroupItem>
          </RadioGroup>
        );
      }

      await render(<Harness />);
      const getRadios = () =>
        container.findAll((el) => el.getAttribute("role") === "radio");

      assert.equal(getRadios()[0].tabIndex, 0);
      assert.equal(getRadios()[1].tabIndex, -1);
      assert.equal(getRadios()[2].tabIndex, -1);

      await pressKey(getRadios()[0], "ArrowDown");
      assert.equal(doc.activeElement?.id, "r-3");
      assert.equal(getRadios()[2].getAttribute("aria-checked"), "true");
      assert.equal(getRadios()[2].tabIndex, 0);
      assert.equal(getRadios()[1].tabIndex, -1);

      await pressKey(getRadios()[2], "ArrowUp");
      assert.equal(doc.activeElement?.id, "r-1");
      assert.equal(getRadios()[0].getAttribute("aria-checked"), "true");
    });
  });
});
