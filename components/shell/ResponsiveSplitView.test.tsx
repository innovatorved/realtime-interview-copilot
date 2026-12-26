import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { ResponsiveSplitView } from "@/components/shell/ResponsiveSplitView";
import { UserMenu } from "@/components/shell/UserMenu";

// ---------------------------------------------------------------------------
// Minimal DOM harness for React 19 createRoot in Bun test
// ---------------------------------------------------------------------------
class MiniNode {
  nodeType: number;
  nodeName: string;
  parentNode: MiniElement | null = null;
  ownerDocument: MiniDocument;

  constructor(nodeType: number, nodeName: string, doc: MiniDocument) {
    this.nodeType = nodeType;
    this.nodeName = nodeName;
    this.ownerDocument = doc;
  }
}

class MiniText extends MiniNode {
  data: string;

  constructor(text: string, doc: MiniDocument) {
    super(3, "#text", doc);
    this.data = text;
  }

  get nodeValue(): string {
    return this.data;
  }

  set nodeValue(v: string) {
    this.data = v;
  }

  get textContent(): string {
    return this.data;
  }

  set textContent(v: string) {
    this.data = v;
  }
}

class MiniElement extends MiniNode {
  tagName: string;
  childNodes: MiniNode[] = [];
  attributes = new Map<string, string>();
  style: Record<string, string> = {};
  private listeners = new Map<string, Set<(e: unknown) => void>>();

  constructor(tag: string, doc: MiniDocument) {
    super(1, tag.toUpperCase(), doc);
    this.tagName = tag.toUpperCase();
  }

  get children(): MiniElement[] {
    return this.childNodes.filter(
      (n): n is MiniElement => n instanceof MiniElement,
    );
  }

  get className(): string {
    return this.attributes.get("class") ?? "";
  }

  set className(value: string) {
    this.attributes.set("class", value);
  }

  get id(): string {
    return this.attributes.get("id") ?? "";
  }

  set id(value: string) {
    this.attributes.set("id", value);
  }

  get tabIndex(): number {
    const raw = this.attributes.get("tabindex");
    return raw !== undefined ? Number(raw) : -1;
  }

  set tabIndex(value: number) {
    this.attributes.set("tabindex", String(value));
  }

  get textContent(): string {
    return this.childNodes
      .map((child) =>
        child instanceof MiniText
          ? child.data
          : child instanceof MiniElement
            ? child.textContent
            : "",
      )
      .join("");
  }

  set textContent(value: string) {
    this.childNodes = [];
    if (value) {
      this.appendChild(new MiniText(value, this.ownerDocument));
    }
  }

  appendChild(child: MiniNode): MiniNode {
    if (child.parentNode) {
      child.parentNode.removeChild(child);
    }
    child.parentNode = this;
    this.childNodes.push(child);
    return child;
  }

  insertBefore(child: MiniNode, ref: MiniNode | null): MiniNode {
    if (!ref) return this.appendChild(child);
    if (child.parentNode) {
      child.parentNode.removeChild(child);
    }
    const idx = this.childNodes.indexOf(ref);
    if (idx === -1) return this.appendChild(child);
    child.parentNode = this;
    this.childNodes.splice(idx, 0, child);
    return child;
  }

  removeChild(child: MiniNode): MiniNode {
    const idx = this.childNodes.indexOf(child);
    if (idx !== -1) {
      this.childNodes.splice(idx, 1);
      child.parentNode = null;
    }
    return child;
  }

  setAttribute(name: string, value: string): void {
    this.attributes.set(name.toLowerCase(), String(value));
  }

  getAttribute(name: string): string | null {
    return this.attributes.get(name.toLowerCase()) ?? null;
  }

  removeAttribute(name: string): void {
    this.attributes.delete(name.toLowerCase());
  }

  addEventListener(type: string, listener: (e: unknown) => void): void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(listener);
  }

  removeEventListener(type: string, listener: (e: unknown) => void): void {
    this.listeners.get(type)?.delete(listener);
  }

  dispatchEvent(event: {
    type: string;
    bubbles?: boolean;
    cancelable?: boolean;
    key?: string;
    target?: unknown;
    currentTarget?: unknown;
    defaultPrevented?: boolean;
    preventDefault?: () => void;
    stopPropagation?: () => void;
  }): boolean {
    const ev = event;
    ev.target = ev.target ?? this;
    ev.defaultPrevented = false;
    ev.preventDefault =
      ev.preventDefault ??
      (() => {
        ev.defaultPrevented = true;
      });
    let stopped = false;
    ev.stopPropagation = () => {
      stopped = true;
    };

    let current: MiniElement | null = this;
    while (current && !stopped) {
      ev.currentTarget = current;
      const listeners = current.listeners.get(ev.type);
      if (listeners) {
        for (const fn of listeners) fn(ev);
      }
      current = ev.bubbles ? current.parentNode : null;
    }

    if (!stopped && ev.bubbles) {
      this.ownerDocument.dispatchEvent(ev);
    }
    return !ev.defaultPrevented;
  }

  focus(): void {
    this.ownerDocument.activeElement = this;
  }

  click(): void {
    this.dispatchEvent({ type: "click", bubbles: true, cancelable: true });
  }
}

class MiniDocument {
  nodeType = 9;
  nodeName = "#document";
  documentElement: MiniElement;
  body: MiniElement;
  activeElement: MiniElement | null = null;
  defaultView: unknown = null;
  private listeners = new Map<string, Set<(e: unknown) => void>>();

  constructor() {
    this.documentElement = new MiniElement("html", this);
    this.body = new MiniElement("body", this);
    this.documentElement.appendChild(this.body);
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

  addEventListener(type: string, listener: (e: unknown) => void): void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(listener);
  }

  removeEventListener(type: string, listener: (e: unknown) => void): void {
    this.listeners.get(type)?.delete(listener);
  }

  dispatchEvent(ev: { type: string }): boolean {
    const listeners = this.listeners.get(ev.type);
    if (listeners) {
      for (const fn of listeners) fn(ev);
    }
    return true;
  }
}

function findAll(
  root: MiniElement,
  predicate: (el: MiniElement) => boolean,
): MiniElement[] {
  const results: MiniElement[] = [];
  const visit = (node: MiniNode) => {
    if (node instanceof MiniElement) {
      if (predicate(node)) results.push(node);
      for (const child of node.childNodes) visit(child);
    }
  };
  visit(root);
  return results;
}

describe("ResponsiveSplitView & UserMenu", () => {
  let doc: MiniDocument;
  let container: MiniElement;
  let root: Root;
  let prevWindow: unknown;
  let prevDocument: unknown;
  let prevActEnv: unknown;
  let prevNode: unknown;
  let prevHTMLElement: unknown;

  beforeEach(() => {
    prevWindow = (globalThis as Record<string, unknown>).window;
    prevDocument = (globalThis as Record<string, unknown>).document;
    prevActEnv = (globalThis as Record<string, unknown>)
      .IS_REACT_ACT_ENVIRONMENT;
    prevNode = (globalThis as Record<string, unknown>).Node;
    prevHTMLElement = (globalThis as Record<string, unknown>).HTMLElement;

    doc = new MiniDocument();
    const fakeWindow = {
      document: doc,
      HTMLIFrameElement: class {},
      matchMedia: (query: string) => ({
        matches: query.includes("max-width: 767px"),
        media: query,
        addEventListener: () => {},
        removeEventListener: () => {},
      }),
      addEventListener: () => {},
      removeEventListener: () => {},
    };
    doc.defaultView = fakeWindow;

    (globalThis as Record<string, unknown>).window = fakeWindow;
    (globalThis as Record<string, unknown>).document = doc;
    (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
    (globalThis as Record<string, unknown>).Node = MiniNode;
    (globalThis as Record<string, unknown>).HTMLElement = MiniElement;

    container = doc.createElement("div");
    doc.body.appendChild(container);
    root = createRoot(container as unknown as Element);
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    (globalThis as Record<string, unknown>).window = prevWindow;
    (globalThis as Record<string, unknown>).document = prevDocument;
    (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT =
      prevActEnv;
    (globalThis as Record<string, unknown>).Node = prevNode;
    (globalThis as Record<string, unknown>).HTMLElement = prevHTMLElement;
  });

  it("master-detail preserves <aside> landmark, switches panes, and hands off keyboard focus", async () => {
    await act(async () => {
      root.render(
        React.createElement(ResponsiveSplitView, {
          mode: "master-detail",
          defaultActivePane: "secondary",
          primaryAriaLabel: "Saved notes list",
          backLabel: "Back to notes",
          detailTitle: "Copilot",
          primaryPane: React.createElement("div", null, "Notes List"),
          secondaryPane: React.createElement("div", null, "Note Content"),
        }),
      );
    });

    const asides = findAll(container, (el) => el.tagName === "ASIDE");
    assert.equal(asides.length, 1);
    assert.equal(asides[0].getAttribute("aria-label"), "Saved notes list");
    assert.ok(
      asides[0].className.includes("hidden") &&
        asides[0].className.includes("md:flex"),
      "primary aside should be hidden on narrow viewports when secondary is active",
    );

    const backButtons = findAll(
      container,
      (el) =>
        el.tagName === "BUTTON" && el.textContent.includes("Back to notes"),
    );
    assert.equal(backButtons.length, 1);

    // Click Back to notes -> switches to primary and focuses <aside>
    await act(async () => {
      backButtons[0].click();
    });

    assert.ok(
      !asides[0].className.split(/\s+/).includes("hidden"),
      "primary aside should be visible after clicking Back",
    );
    assert.equal(
      doc.activeElement,
      asides[0],
      "focus should move to primary <aside> on switching back to primary pane",
    );
  });

  it("switcher mode exposes accessible tablist and supports ArrowRight/ArrowLeft switching", async () => {
    await act(async () => {
      root.render(
        React.createElement(ResponsiveSplitView, {
          mode: "switcher",
          defaultActivePane: "secondary",
          switcherAriaLabel: "Copilot workspace pane",
          primaryLabel: "Live transcript",
          secondaryLabel: "Answer",
          primaryPane: React.createElement("div", null, "Transcript Content"),
          secondaryPane: React.createElement("div", null, "Answer Content"),
        }),
      );
    });

    const tablists = findAll(
      container,
      (el) => el.getAttribute("role") === "tablist",
    );
    assert.equal(tablists.length, 1);
    assert.equal(
      tablists[0].getAttribute("aria-label"),
      "Copilot workspace pane",
    );

    const tabs = findAll(container, (el) => el.getAttribute("role") === "tab");
    assert.equal(tabs.length, 2);
    assert.equal(tabs[0].getAttribute("aria-selected"), "false");
    assert.equal(tabs[1].getAttribute("aria-selected"), "true");

    // Press ArrowLeft on Answer tab -> switches to Live transcript and focuses it
    await act(async () => {
      tabs[1].dispatchEvent({
        type: "keydown",
        key: "ArrowLeft",
        bubbles: true,
        cancelable: true,
      });
    });

    assert.equal(tabs[0].getAttribute("aria-selected"), "true");
    assert.equal(tabs[1].getAttribute("aria-selected"), "false");
    assert.equal(doc.activeElement, tabs[0]);
  });

  it("UserMenu keeps Sign out button visible at all widths and hides only display name below sm", async () => {
    let signedOut = false;

    await act(async () => {
      root.render(
        React.createElement(UserMenu, {
          user: { name: "Ada Lovelace", email: "ada@example.com" },
          onLogout: () => {
            signedOut = true;
          },
          variant: "header",
        }),
      );
    });

    const signOutButtons = findAll(
      container,
      (el) =>
        el.tagName === "BUTTON" && el.getAttribute("aria-label") === "Sign out",
    );
    assert.equal(signOutButtons.length, 1);
    assert.ok(
      !signOutButtons[0].className.split(/\s+/).includes("hidden"),
      "Sign out button must never have hidden class",
    );

    const nameSpans = findAll(
      container,
      (el) => el.tagName === "SPAN" && el.textContent.includes("Ada Lovelace"),
    );
    assert.equal(nameSpans.length, 1);
    assert.ok(
      nameSpans[0].className.includes("hidden") &&
        nameSpans[0].className.includes("sm:inline"),
      "Display name should hide below sm",
    );

    await act(async () => {
      signOutButtons[0].click();
    });
    assert.equal(signedOut, true);
  });
});
