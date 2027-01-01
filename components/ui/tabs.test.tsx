import assert from "node:assert/strict";
import { describe, it } from "node:test";
import React, { act, useState } from "react";
import type { Root } from "react-dom/client";
import type { TabType } from "@/components/TabContext";
import { WorkspaceTabs } from "@/components/shell/WorkspaceTabs";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";

// ---------------------------------------------------------------------------
// Minimal DOM shim for React 19 (react-dom/client) in bun:test without
// adding third-party DOM dependencies to package.json.
// ---------------------------------------------------------------------------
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

  getBoundingClientRect() {
    return { top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0 };
  }

  focus(): void {
    if (this.ownerDocument) {
      this.ownerDocument.activeElement = this;
    }
  }

  blur(): void {
    if (this.ownerDocument && this.ownerDocument.activeElement === this) {
      this.ownerDocument.activeElement = null;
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

  findById(id: string): MiniElement | null {
    return this.findAll((el) => el.id === id)[0] ?? null;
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

function getAccessibleText(node: MiniNode): string {
  if (node.nodeType === 3) return node.nodeValue ?? "";
  if (node instanceof MiniElement) {
    const ariaHidden = node.getAttribute("aria-hidden");
    if (ariaHidden === "true" || ariaHidden === "") return "";
    return node.childNodes.map(getAccessibleText).join("");
  }
  return "";
}

async function withDom<T>(
  run: (ctx: {
    doc: MiniDocument;
    container: MiniElement;
    render: (element: React.ReactElement) => Promise<void>;
    pressKey: (
      target: MiniElement,
      key: string,
      modifiers?: {
        altKey?: boolean;
        ctrlKey?: boolean;
        metaKey?: boolean;
        shiftKey?: boolean;
      },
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

  const pressKey = async (
    target: MiniElement,
    key: string,
    modifiers: {
      altKey?: boolean;
      ctrlKey?: boolean;
      metaKey?: boolean;
      shiftKey?: boolean;
    } = {},
  ) => {
    let defaultPrevented = false;
    const event = {
      type: "keydown",
      key,
      bubbles: true,
      cancelable: true,
      altKey: Boolean(modifiers.altKey),
      ctrlKey: Boolean(modifiers.ctrlKey),
      metaKey: Boolean(modifiers.metaKey),
      shiftKey: Boolean(modifiers.shiftKey),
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

describe("Tabs compound primitive", () => {
  it("supports ArrowRight, ArrowLeft, Home, End with wrap-around and maintains a single tabIndex=0", async () => {
    await withDom(async ({ doc, container, render, pressKey }) => {
      function Harness() {
        const [active, setActive] = useState("first");
        return (
          <Tabs value={active} onValueChange={setActive} idPrefix="demo">
            <TabsList aria-label="Demo tabs">
              <TabsTrigger value="first">First</TabsTrigger>
              <TabsTrigger value="second">Second</TabsTrigger>
              <TabsTrigger value="third">Third</TabsTrigger>
            </TabsList>
            <TabsContent value="first" forceMount>
              Panel 1
            </TabsContent>
            <TabsContent value="second" forceMount>
              Panel 2
            </TabsContent>
            <TabsContent value="third" forceMount>
              Panel 3
            </TabsContent>
          </Tabs>
        );
      }

      await render(<Harness />);

      const getTabs = () =>
        container.findAll((el) => el.getAttribute("role") === "tab");
      const getPanels = () =>
        container.findAll((el) => el.getAttribute("role") === "tabpanel");

      const assertSingleTabStop = (expectedId: string) => {
        const tabs = getTabs();
        const tabbable = tabs.filter((t) => t.tabIndex === 0);
        assert.equal(tabbable.length, 1);
        assert.equal(tabbable[0].id, expectedId);
        for (const t of tabs) {
          assert.equal(
            t.getAttribute("aria-selected"),
            t.id === expectedId ? "true" : "false",
          );
          const panelId = t.getAttribute("aria-controls");
          assert.ok(panelId, "every tab must expose aria-controls");
          const panel = container.findById(panelId);
          assert.ok(panel, `aria-controls target #${panelId} must exist`);
          assert.equal(panel.getAttribute("role"), "tabpanel");
          assert.equal(panel.getAttribute("aria-labelledby"), t.id);
        }
      };

      assert.equal(getPanels().length, 3);
      assertSingleTabStop("demo-tab-first");

      // ArrowRight: first -> second
      await pressKey(getTabs()[0], "ArrowRight");
      assert.equal(doc.activeElement?.id, "demo-tab-second");
      assertSingleTabStop("demo-tab-second");

      // End: second -> third
      await pressKey(getTabs()[1], "End");
      assert.equal(doc.activeElement?.id, "demo-tab-third");
      assertSingleTabStop("demo-tab-third");

      // ArrowRight wraps: third -> first
      await pressKey(getTabs()[2], "ArrowRight");
      assert.equal(doc.activeElement?.id, "demo-tab-first");
      assertSingleTabStop("demo-tab-first");

      // ArrowLeft wraps: first -> third
      await pressKey(getTabs()[0], "ArrowLeft");
      assert.equal(doc.activeElement?.id, "demo-tab-third");
      assertSingleTabStop("demo-tab-third");

      // Home: third -> first
      await pressKey(getTabs()[2], "Home");
      assert.equal(doc.activeElement?.id, "demo-tab-first");
      assertSingleTabStop("demo-tab-first");

      // Modified arrow keys are ignored
      const modified = await pressKey(getTabs()[0], "ArrowRight", {
        altKey: true,
      });
      assert.equal(modified.defaultPrevented, false);
      assertSingleTabStop("demo-tab-first");
    });
  });

  it("handles dynamic tab additions/deletions, disabled tabs, and RTL direction", async () => {
    await withDom(async ({ doc, container, render, pressKey }) => {
      let updateItems:
        | ((next: Array<{ id: string; disabled?: boolean }>) => void)
        | null = null;

      function DynamicHarness() {
        const [items, setItems] = useState<
          Array<{ id: string; disabled?: boolean }>
        >([{ id: "p1" }, { id: "p2", disabled: true }, { id: "p3" }]);
        const [active, setActive] = useState("p1");
        updateItems = setItems;

        return (
          <Tabs
            value={active}
            onValueChange={setActive}
            idPrefix="dyn"
            panelId="dyn-panel"
            dir="rtl"
          >
            <TabsList aria-label="Dynamic providers">
              {items.map((item) => (
                <TabsTrigger
                  key={item.id}
                  value={item.id}
                  disabled={item.disabled}
                >
                  {item.id}
                </TabsTrigger>
              ))}
            </TabsList>
            <TabsContent value={active}>Active: {active}</TabsContent>
          </Tabs>
        );
      }

      await render(<DynamicHarness />);

      const getTabs = () =>
        container.findAll((el) => el.getAttribute("role") === "tab");

      // In RTL, ArrowLeft advances forward and skips disabled p2 -> lands on p3
      await pressKey(getTabs()[0], "ArrowLeft");
      assert.equal(doc.activeElement?.id, "dyn-tab-p3");
      assert.equal(getTabs()[1].tabIndex, -1);
      assert.equal(getTabs()[2].tabIndex, 0);

      // Shared panelId is always valid and labelled by the active tab
      const panel = container.findById("dyn-panel");
      assert.ok(panel);
      assert.equal(panel.getAttribute("role"), "tabpanel");
      assert.equal(panel.getAttribute("aria-labelledby"), "dyn-tab-p3");

      // Remove currently active tab p3 -> fallback to first enabled tab (p1)
      await act(async () => {
        updateItems?.([{ id: "p1" }, { id: "p4" }]);
      });
      const updatedTabs = getTabs();
      assert.equal(updatedTabs.length, 2);
      assert.equal(updatedTabs[0].tabIndex, 0);
      assert.equal(updatedTabs[1].tabIndex, -1);
    });
  });
});

describe("WorkspaceTabs accessibility and roving focus", () => {
  it("computes accessible names matching visible labels and supports roving keyboard navigation", async () => {
    await withDom(async ({ doc, container, render, pressKey }) => {
      function Harness({ initial = "copilot" }: { initial?: TabType }) {
        const [activeTab, setActiveTab] = useState<TabType>(initial);
        return (
          <WorkspaceTabs
            activeTab={activeTab}
            onTabChange={setActiveTab}
            variant="header"
          />
        );
      }

      await render(<Harness />);

      const copilot = container.findById("tab-copilot");
      const mock = container.findById("tab-mock");
      const askAi = container.findById("tab-ask-ai");
      const notes = container.findById("tab-notes");
      assert.ok(copilot && mock && askAi && notes);

      // No mismatched aria-label overrides
      assert.equal(copilot.getAttribute("aria-label"), null);
      assert.equal(mock.getAttribute("aria-label"), null);
      assert.equal(askAi.getAttribute("aria-label"), null);
      assert.equal(notes.getAttribute("aria-label"), null);

      // Accessible text (ignoring aria-hidden icons and Kbd) equals visible label
      assert.equal(getAccessibleText(copilot).trim(), "Copilot");
      assert.equal(getAccessibleText(mock).trim(), "Mock");
      assert.equal(getAccessibleText(askAi).trim(), "Ask AI");
      assert.equal(getAccessibleText(notes).trim(), "Notes");

      // Shortcut hints exposed via aria-keyshortcuts and title
      assert.equal(copilot.getAttribute("aria-keyshortcuts"), "Alt+C");
      assert.equal(mock.getAttribute("aria-keyshortcuts"), "Alt+M");
      assert.equal(askAi.getAttribute("aria-keyshortcuts"), "Alt+A");
      assert.equal(notes.getAttribute("aria-keyshortcuts"), "Alt+N");
      assert.ok(copilot.getAttribute("title")?.includes("Copilot"));

      // Responsive label spans use sr-only instead of hidden
      const labelSpans = [copilot, mock, askAi, notes].map(
        (btn) =>
          btn.findAll(
            (el) => el.tagName === "SPAN" && el.className.includes("sr-only"),
          )[0],
      );
      for (const span of labelSpans) {
        assert.ok(span, "label span must use sr-only responsive class");
        assert.ok(span.className.includes("sm:not-sr-only"));
        assert.equal(span.className.includes("hidden"), false);
      }

      // Roving focus navigation
      assert.equal(copilot.tabIndex, 0);
      assert.equal(mock.tabIndex, -1);
      assert.equal(askAi.tabIndex, -1);
      assert.equal(notes.tabIndex, -1);

      await pressKey(copilot, "ArrowRight");
      assert.equal(doc.activeElement?.id, "tab-mock");
      assert.equal(mock.getAttribute("aria-selected"), "true");
      assert.equal(mock.tabIndex, 0);
      assert.equal(copilot.tabIndex, -1);

      await pressKey(mock, "ArrowRight");
      assert.equal(doc.activeElement?.id, "tab-ask-ai");
      assert.equal(askAi.getAttribute("aria-selected"), "true");
      assert.equal(askAi.tabIndex, 0);
      assert.equal(mock.tabIndex, -1);

      await pressKey(askAi, "End");
      assert.equal(doc.activeElement?.id, "tab-notes");
      assert.equal(notes.getAttribute("aria-selected"), "true");
      assert.equal(notes.tabIndex, 0);
    });
  });

  it("falls back to tabIndex=0 on #tab-copilot when activeTab is settings", async () => {
    await withDom(async ({ doc, container, render, pressKey }) => {
      let latestTab: TabType = "settings";
      function SettingsHarness() {
        const [activeTab, setActiveTab] = useState<TabType>("settings");
        latestTab = activeTab;
        return (
          <WorkspaceTabs
            activeTab={activeTab}
            onTabChange={setActiveTab}
            variant="titlebar"
          />
        );
      }

      await render(<SettingsHarness />);

      const copilot = container.findById("tab-copilot");
      const askAi = container.findById("tab-ask-ai");
      const notes = container.findById("tab-notes");
      assert.ok(copilot && askAi && notes);

      assert.equal(copilot.getAttribute("aria-selected"), "false");
      assert.equal(askAi.getAttribute("aria-selected"), "false");
      assert.equal(notes.getAttribute("aria-selected"), "false");

      // First tab is focusable via Tab key even while Settings is open
      assert.equal(copilot.tabIndex, 0);
      assert.equal(askAi.tabIndex, -1);
      assert.equal(notes.tabIndex, -1);

      // Titlebar uses sr-only md:not-sr-only
      const labelSpan = copilot.findAll(
        (el) => el.tagName === "SPAN" && el.className.includes("sr-only"),
      )[0];
      assert.ok(labelSpan?.className.includes("md:not-sr-only"));

      // Pressing ArrowRight from #tab-copilot activates #tab-mock
      await pressKey(copilot, "ArrowRight");
      assert.equal(latestTab, "mock");
      assert.equal(doc.activeElement?.id, "tab-mock");
    });
  });
});
