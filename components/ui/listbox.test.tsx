import assert from "node:assert/strict";
import { describe, it } from "node:test";
import React, { act, useState } from "react";
import type { Root } from "react-dom/client";
import { Listbox, ListboxOption } from "@/components/ui/listbox";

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

describe("Listbox compound primitive", () => {
  it("supports vertical ArrowDown, ArrowUp, Home, End with roving tabIndex and selection", async () => {
    await withDom(async ({ doc, container, render, pressKey }) => {
      function Harness() {
        const [selected, setSelected] = useState("p1");
        return (
          <Listbox
            value={selected}
            onValueChange={setSelected}
            aria-label="Interview profiles"
          >
            <ListboxOption id="opt-p1" value="p1">
              Profile 1
            </ListboxOption>
            <ListboxOption id="opt-p2" value="p2">
              Profile 2
            </ListboxOption>
            <ListboxOption id="opt-p3" value="p3">
              Profile 3
            </ListboxOption>
          </Listbox>
        );
      }

      await render(<Harness />);

      const listbox = container.findAll(
        (el) => el.getAttribute("role") === "listbox",
      )[0];
      assert.ok(listbox);
      assert.equal(listbox.getAttribute("aria-orientation"), "vertical");
      assert.equal(listbox.getAttribute("aria-label"), "Interview profiles");

      const getOptions = () =>
        container.findAll((el) => el.getAttribute("role") === "option");

      const assertSelected = (expectedId: string) => {
        const options = getOptions();
        const tabbable = options.filter((o) => o.tabIndex === 0);
        assert.equal(tabbable.length, 1);
        assert.equal(tabbable[0].id, expectedId);
        for (const opt of options) {
          assert.equal(
            opt.getAttribute("aria-selected"),
            opt.id === expectedId ? "true" : "false",
          );
        }
      };

      assertSelected("opt-p1");

      // ArrowDown: p1 -> p2
      await pressKey(getOptions()[0], "ArrowDown");
      assert.equal(doc.activeElement?.id, "opt-p2");
      assertSelected("opt-p2");

      // End: p2 -> p3
      await pressKey(getOptions()[1], "End");
      assert.equal(doc.activeElement?.id, "opt-p3");
      assertSelected("opt-p3");

      // ArrowDown wraps: p3 -> p1
      await pressKey(getOptions()[2], "ArrowDown");
      assert.equal(doc.activeElement?.id, "opt-p1");
      assertSelected("opt-p1");

      // ArrowUp wraps: p1 -> p3
      await pressKey(getOptions()[0], "ArrowUp");
      assert.equal(doc.activeElement?.id, "opt-p3");
      assertSelected("opt-p3");

      // Home: p3 -> p1
      await pressKey(getOptions()[2], "Home");
      assert.equal(doc.activeElement?.id, "opt-p1");
      assertSelected("opt-p1");

      // Horizontal arrows ignored in vertical orientation
      const res = await pressKey(getOptions()[0], "ArrowRight");
      assert.equal(res.defaultPrevented, false);
      assertSelected("opt-p1");
    });
  });

  it("skips disabled options and supports selectOnFocus={false}", async () => {
    await withDom(async ({ doc, container, render, pressKey }) => {
      let selectedValue = "a";
      function Harness() {
        const [selected, setSelected] = useState("a");
        selectedValue = selected;
        return (
          <Listbox
            value={selected}
            onValueChange={setSelected}
            selectOnFocus={false}
            orientation="both"
            aria-label="Profiles"
          >
            <ListboxOption id="opt-a" value="a">
              Alpha
            </ListboxOption>
            <ListboxOption id="opt-b" value="b" disabled>
              Beta
            </ListboxOption>
            <ListboxOption id="opt-c" value="c">
              Gamma
            </ListboxOption>
          </Listbox>
        );
      }

      await render(<Harness />);
      const getOptions = () =>
        container.findAll((el) => el.getAttribute("role") === "option");

      assert.equal(getOptions()[0].tabIndex, 0);
      assert.equal(getOptions()[1].tabIndex, -1);
      assert.equal(getOptions()[2].tabIndex, -1);

      // ArrowRight skips disabled Beta and focuses Gamma without changing selection
      await pressKey(getOptions()[0], "ArrowRight");
      assert.equal(doc.activeElement?.id, "opt-c");
      assert.equal(selectedValue, "a");
      assert.equal(getOptions()[0].tabIndex, -1);
      assert.equal(getOptions()[2].tabIndex, 0);

      // ArrowLeft wraps back to Alpha, still skipping disabled Beta
      await pressKey(getOptions()[2], "ArrowLeft");
      assert.equal(doc.activeElement?.id, "opt-a");
      assert.equal(selectedValue, "a");
      assert.equal(getOptions()[0].tabIndex, 0);
    });
  });
});
