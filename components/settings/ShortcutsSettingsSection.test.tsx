import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { GlobalShortcutsStatus } from "@/electron";
import { ShortcutsSettingsSection } from "./ShortcutsSettingsSection";

class MiniText {
  nodeType = 3;
  nodeName = "#text";
  parentNode: MiniElement | null = null;
  ownerDocument: MiniDocument;
  data: string;

  constructor(text: string, doc: MiniDocument) {
    this.data = text;
    this.ownerDocument = doc;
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

class MiniElement {
  nodeType = 1;
  nodeName: string;
  tagName: string;
  childNodes: Array<MiniElement | MiniText> = [];
  parentNode: MiniElement | null = null;
  ownerDocument: MiniDocument;
  attributes = new Map<string, string>();
  style: Record<string, string> = {};
  disabled = false;
  focused = false;
  listeners = new Map<string, Set<(event: unknown) => void>>();

  constructor(tag: string, doc: MiniDocument) {
    this.tagName = tag.toUpperCase();
    this.nodeName = this.tagName;
    this.ownerDocument = doc;
  }

  appendChild<T extends MiniElement | MiniText>(child: T): T {
    if (child.parentNode) {
      child.parentNode.removeChild(child);
    }
    child.parentNode = this;
    this.childNodes.push(child);
    return child;
  }

  removeChild<T extends MiniElement | MiniText>(child: T): T {
    this.childNodes = this.childNodes.filter((c) => c !== child);
    child.parentNode = null;
    return child;
  }

  insertBefore<T extends MiniElement | MiniText>(
    child: T,
    before: MiniElement | MiniText | null,
  ): T {
    if (child.parentNode) {
      child.parentNode.removeChild(child);
    }
    child.parentNode = this;
    const idx = before ? this.childNodes.indexOf(before) : -1;
    if (idx >= 0) this.childNodes.splice(idx, 0, child);
    else this.childNodes.push(child);
    return child;
  }

  setAttribute(k: string, v: string) {
    this.attributes.set(k, String(v));
  }

  setAttributeNS(_ns: string | null, k: string, v: string) {
    this.attributes.set(k, String(v));
  }

  removeAttribute(k: string) {
    this.attributes.delete(k);
  }

  getAttribute(k: string): string | null {
    return this.attributes.get(k) ?? null;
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

  get textContent(): string {
    return this.childNodes.map((c) => c.textContent).join("");
  }

  set textContent(v: string) {
    this.childNodes = v ? [new MiniText(v, this.ownerDocument)] : [];
  }

  focus() {
    this.focused = true;
    this.ownerDocument.activeElement = this;
  }

  addEventListener(type: string, cb: (event: unknown) => void) {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(cb);
  }

  removeEventListener(type: string, cb: (event: unknown) => void) {
    this.listeners.get(type)?.delete(cb);
  }

  dispatchEvent(event: {
    type: string;
    target?: unknown;
    currentTarget?: unknown;
    bubbles?: boolean;
  }) {
    event.target = event.target ?? this;
    let node: MiniElement | null = this;
    while (node) {
      event.currentTarget = node;
      for (const cb of node.listeners.get(event.type) ?? []) {
        cb(event);
      }
      if (!event.bubbles) break;
      node = node.parentNode;
    }
    return true;
  }

  click() {
    this.dispatchEvent({ type: "click", bubbles: true });
  }
}

class MiniDocument {
  nodeType = 9;
  defaultView: unknown;
  documentElement: MiniElement;
  body: MiniElement;
  activeElement: MiniElement | null = null;
  listeners = new Map<string, Set<(event: unknown) => void>>();

  constructor() {
    this.documentElement = new MiniElement("html", this);
    this.body = new MiniElement("body", this);
    this.documentElement.appendChild(this.body);
  }

  createElement(tag: string) {
    return new MiniElement(tag, this);
  }

  createElementNS(_ns: string, tag: string) {
    return new MiniElement(tag, this);
  }

  createTextNode(text: string) {
    return new MiniText(text, this);
  }

  addEventListener(type: string, cb: (event: unknown) => void) {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(cb);
  }

  removeEventListener(type: string, cb: (event: unknown) => void) {
    this.listeners.get(type)?.delete(cb);
  }
}

function findAll(
  root: MiniElement,
  predicate: (el: MiniElement) => boolean,
): MiniElement[] {
  const results: MiniElement[] = [];
  const walk = (node: MiniElement) => {
    if (predicate(node)) results.push(node);
    for (const child of node.childNodes) {
      if (child instanceof MiniElement) walk(child);
    }
  };
  walk(root);
  return results;
}

function findFirst(
  root: MiniElement,
  predicate: (el: MiniElement) => boolean,
): MiniElement | undefined {
  return findAll(root, predicate)[0];
}

const MOCK_STATUS: GlobalShortcutsStatus = {
  enabled: true,
  shortcuts: [
    {
      action: "generate-answer",
      label: "Generate / Stop Answer",
      description: "Answer the latest transcript question.",
      accelerator: "CommandOrControl+Shift+G",
      defaultAccelerator: "CommandOrControl+Shift+G",
      isCustom: false,
      registered: true,
    },
    {
      action: "toggle-stealth",
      label: "Toggle Stealth Lock",
      description: "Enable click-through stealth mode.",
      accelerator: "CommandOrControl+Shift+E",
      defaultAccelerator: "CommandOrControl+Shift+E",
      isCustom: false,
      registered: false,
    },
  ],
};

describe("ShortcutsSettingsSection accessibility", () => {
  const originalWindow = globalThis.window;
  const originalDocument = globalThis.document;
  const originalNavigator = globalThis.navigator;
  let root: Root | null = null;

  function setupDom(platform: "darwin" | "win32") {
    const doc = new MiniDocument();
    const windowListeners = new Map<string, Set<(event: unknown) => void>>();
    const win = {
      document: doc,
      HTMLIFrameElement: class {},
      electronAPI: {
        platform,
        shortcuts: {
          getStatus: async () => MOCK_STATUS,
          onStatusChanged: () => () => {},
          setRecording: async () => {},
          setShortcut: async () => ({ ok: true as const, status: MOCK_STATUS }),
          setEnabled: async () => MOCK_STATUS,
          reregister: async () => MOCK_STATUS,
          resetShortcut: async () => ({
            ok: true as const,
            status: MOCK_STATUS,
          }),
          resetAll: async () => MOCK_STATUS,
          onAction: () => () => {},
        },
      },
      addEventListener(type: string, cb: (event: unknown) => void) {
        let set = windowListeners.get(type);
        if (!set) {
          set = new Set();
          windowListeners.set(type, set);
        }
        set.add(cb);
      },
      removeEventListener(type: string, cb: (event: unknown) => void) {
        windowListeners.get(type)?.delete(cb);
      },
      dispatchWindowEvent(type: string, event: Record<string, unknown>) {
        for (const cb of windowListeners.get(type) ?? []) {
          cb({
            preventDefault() {},
            stopPropagation() {},
            ...event,
          });
        }
      },
    };
    doc.defaultView = win;
    (globalThis as unknown as { window: unknown }).window = win;
    (globalThis as unknown as { document: unknown }).document = doc;
    Object.defineProperty(globalThis, "navigator", {
      value: {
        platform: platform === "darwin" ? "MacIntel" : "Win32",
        userAgent: "",
      },
      configurable: true,
    });
    (
      globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }
    ).IS_REACT_ACT_ENVIRONMENT = true;

    const container = doc.createElement("div");
    doc.body.appendChild(container);
    root = createRoot(container as unknown as Element);
    return { doc, win, container };
  }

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

  it("renders semantic tables, accessible inline and in-app shortcuts, remap button labels, and inline conflict text", async () => {
    const { container } = setupDom("darwin");

    await act(async () => {
      root?.render(
        <ShortcutsSettingsSection
          isElectron={true}
          onError={() => {}}
          onInfo={() => {}}
        />,
      );
      await Promise.resolve();
    });

    // Both Global and In-App lists are semantic tables with sr-only headers
    const tables = findAll(container, (el) => el.tagName === "TABLE");
    assert.equal(tables.length, 2);
    for (const table of tables) {
      const thead = findFirst(table, (el) => el.tagName === "THEAD");
      assert.ok(thead);
      assert.ok(thead.className.includes("sr-only"));
      const colHeaders = findAll(
        thead,
        (el) => el.tagName === "TH" && el.getAttribute("scope") === "col",
      );
      assert.deepEqual(
        colHeaders.map((th) => th.textContent),
        ["Action", "Shortcut"],
      );
      const rowHeaders = findAll(
        table,
        (el) => el.tagName === "TH" && el.getAttribute("scope") === "row",
      );
      assert.ok(rowHeaders.length > 0);
    }

    // Inline Stealth Lock Kbd is exposed with spoken macOS label
    const stealthParagraph = findFirst(
      container,
      (el) => el.tagName === "P" && el.textContent.includes("Turn on Stealth"),
    );
    assert.ok(stealthParagraph);
    const stealthSr = findFirst(
      stealthParagraph,
      (el) => el.className === "sr-only",
    );
    assert.ok(stealthSr);
    assert.equal(stealthSr.textContent, "Command + Shift + E");

    // Remap button exposes current spoken shortcut; inner Kbd stays decorative; Edit hint is aria-hidden
    const remapGenerate = findFirst(
      container,
      (el) =>
        el.tagName === "BUTTON" &&
        (el.getAttribute("aria-label") ?? "").startsWith(
          "Remap Generate / Stop Answer",
        ),
    );
    assert.ok(remapGenerate);
    assert.equal(
      remapGenerate.getAttribute("aria-label"),
      "Remap Generate / Stop Answer shortcut, currently Command + Shift + G",
    );
    const innerKbdWrapper = findFirst(
      remapGenerate,
      (el) => el.tagName === "SPAN",
    );
    assert.equal(innerKbdWrapper?.getAttribute("aria-hidden"), "true");

    const editSpans = findAll(
      container,
      (el) => el.tagName === "SPAN" && el.textContent === "Edit",
    );
    assert.equal(editSpans.length, 2);
    for (const editSpan of editSpans) {
      assert.equal(editSpan.getAttribute("aria-hidden"), "true");
    }

    // Conflict badge has no hover-only title; inline conflict text is linked via aria-describedby
    const conflictBadge = findFirst(
      container,
      (el) => el.tagName === "SPAN" && el.textContent.includes("Conflict"),
    );
    assert.ok(conflictBadge);
    assert.equal(conflictBadge.getAttribute("title"), null);

    const remapStealth = findFirst(
      container,
      (el) =>
        el.tagName === "BUTTON" &&
        (el.getAttribute("aria-label") ?? "").startsWith(
          "Remap Toggle Stealth Lock",
        ),
    );
    assert.ok(remapStealth);
    const describedById = remapStealth.getAttribute("aria-describedby");
    assert.equal(describedById, "shortcut-conflict-toggle-stealth");
    const conflictMessage = findFirst(
      container,
      (el) => el.getAttribute("id") === describedById,
    );
    assert.ok(conflictMessage);
    assert.match(
      conflictMessage.textContent,
      /another application has already registered/i,
    );

    // In-App shortcuts table exposes accessible Kbd pills with sr-only comma separators
    const inAppTable = tables[1];
    const tabsRow = findFirst(
      inAppTable,
      (el) =>
        el.tagName === "TR" && el.textContent.includes("Switch Workspace Tabs"),
    );
    assert.ok(tabsRow);
    const tabsCell = findFirst(tabsRow, (el) => el.tagName === "TD");
    assert.ok(tabsCell);
    const srSpans = findAll(tabsCell, (el) => el.className === "sr-only");
    assert.equal(
      srSpans.map((s) => s.textContent).join(""),
      "Option + C, Option + A, Option + N, Option + S",
    );
  });

  it("exposes live capture preview, error description, and polite live-region announcements", async () => {
    const { container, win } = setupDom("win32");

    await act(async () => {
      root?.render(
        <ShortcutsSettingsSection
          isElectron={true}
          onError={() => {}}
          onInfo={() => {}}
        />,
      );
      await Promise.resolve();
    });

    const remapGenerate = findFirst(
      container,
      (el) =>
        el.tagName === "BUTTON" &&
        (el.getAttribute("aria-label") ?? "").includes(
          "Remap Generate / Stop Answer",
        ),
    );
    assert.ok(remapGenerate);
    assert.equal(
      remapGenerate.getAttribute("aria-label"),
      "Remap Generate / Stop Answer shortcut, currently Control + Shift + G",
    );

    // Enter recording mode
    act(() => {
      remapGenerate.click();
    });

    const capturePill = findFirst(
      container,
      (el) => el.getAttribute("role") === "textbox",
    );
    assert.ok(capturePill);
    assert.equal(capturePill.getAttribute("aria-readonly"), "true");
    assert.equal(
      capturePill.getAttribute("aria-describedby"),
      "shortcut-capture-hint-generate-answer",
    );
    assert.ok(
      capturePill.className.includes("focus-visible:outline-none") &&
        capturePill.className.includes("focus-visible:ring-2") &&
        capturePill.className.includes("focus-visible:ring-ring") &&
        capturePill.className.includes("focus-visible:ring-offset-1") &&
        capturePill.className.includes(
          "focus-visible:ring-offset-surface-base",
        ) &&
        capturePill.className.includes("border-accent"),
      "Shortcut capture box should use WCAG 2.2 AA focus-visible ring tokens",
    );
    assert.ok(
      !capturePill.className.includes("ring-accent/20"),
      "Shortcut capture box must not use low-contrast static ring-accent/20",
    );
    assert.ok(
      !/(^|\s)focus:outline-none(\s|$)/.test(capturePill.className),
      "Shortcut capture box must not use bare focus:outline-none",
    );

    const liveRegion = findFirst(
      container,
      (el) =>
        el.getAttribute("aria-live") === "polite" &&
        el.getAttribute("aria-atomic") === "true",
    );
    assert.ok(liveRegion);
    assert.equal(liveRegion.textContent, "");

    // Hold Ctrl + Shift for modifier-only preview (ellipsis must be omitted from spoken text)
    act(() => {
      win.dispatchWindowEvent("keydown", {
        key: "Shift",
        code: "ShiftLeft",
        ctrlKey: true,
        shiftKey: true,
        altKey: false,
        metaKey: false,
      });
    });
    const previewSr = findFirst(
      capturePill,
      (el) => el.className === "sr-only",
    );
    assert.ok(previewSr);
    assert.equal(previewSr.textContent, "Control + Shift");

    // Press invalid bare key -> aria-describedby points to error alert
    act(() => {
      win.dispatchWindowEvent("keydown", {
        key: "a",
        code: "KeyA",
        ctrlKey: false,
        shiftKey: false,
        altKey: false,
        metaKey: false,
      });
    });
    assert.equal(
      capturePill.getAttribute("aria-describedby"),
      "shortcut-capture-error-generate-answer",
    );

    // Capture valid shortcut Ctrl + Alt + 1 -> spoken value + polite live announcement
    act(() => {
      win.dispatchWindowEvent("keydown", {
        key: "1",
        code: "Digit1",
        ctrlKey: true,
        shiftKey: false,
        altKey: true,
        metaKey: false,
      });
    });
    const capturedSr = findFirst(
      capturePill,
      (el) => el.className === "sr-only",
    );
    assert.ok(capturedSr);
    assert.equal(capturedSr.textContent, "Control + Alt + 1");
    assert.equal(
      liveRegion.textContent,
      "Captured Control + Alt + 1. Press Enter to save or Escape to cancel.",
    );
  });
});
