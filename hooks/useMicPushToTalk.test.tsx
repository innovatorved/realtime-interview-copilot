import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { useAskMic } from "@/hooks/useAskMic";
import { useMicPushToTalk } from "./useMicPushToTalk";

type AskMicHandle = ReturnType<typeof useAskMic>;

class MiniElement {
  nodeType = 1;
  nodeName: string;
  tagName: string;
  childNodes: MiniElement[] = [];
  children: MiniElement[] = [];
  parentNode: MiniElement | null = null;
  ownerDocument: MiniDocument;
  attributes = new Map<string, string>();
  textContent = "";
  style: Record<string, string> = {};
  isContentEditable = false;
  value = "";

  constructor(tag: string, doc: MiniDocument) {
    this.tagName = tag.toUpperCase();
    this.nodeName = this.tagName;
    this.ownerDocument = doc;
  }

  get parentElement(): MiniElement | null {
    return this.parentNode;
  }

  appendChild(child: MiniElement): MiniElement {
    child.parentNode = this;
    this.childNodes.push(child);
    if (child.nodeType === 1) this.children.push(child);
    return child;
  }

  removeChild(child: MiniElement): MiniElement {
    this.childNodes = this.childNodes.filter((c) => c !== child);
    this.children = this.children.filter((c) => c !== child);
    child.parentNode = null;
    return child;
  }

  insertBefore(child: MiniElement): MiniElement {
    return this.appendChild(child);
  }

  setAttribute(name: string, value: string): void {
    this.attributes.set(name.toLowerCase(), value);
  }

  getAttribute(name: string): string | null {
    return this.attributes.get(name.toLowerCase()) ?? null;
  }

  removeAttribute(name: string): void {
    this.attributes.delete(name.toLowerCase());
  }

  addEventListener(): void {}
  removeEventListener(): void {}

  matchesSingle(selector: string): boolean {
    const trimmed = selector.trim();
    if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
      const inner = trimmed.slice(1, -1);
      const eq = inner.indexOf("=");
      if (eq === -1) return this.getAttribute(inner) !== null;
      const attrName = inner.slice(0, eq).trim();
      const attrVal = inner
        .slice(eq + 1)
        .trim()
        .replace(/^["']|["']$/g, "");
      return this.getAttribute(attrName) === attrVal;
    }
    return this.tagName === trimmed.toUpperCase();
  }

  closest(selectorList: string): MiniElement | null {
    const selectors = selectorList.split(",").map((s) => s.trim());
    let curr: MiniElement | null = this;
    while (curr) {
      if (selectors.some((sel) => curr?.matchesSingle(sel))) return curr;
      curr = curr.parentElement;
    }
    return null;
  }
}

class MiniText {
  nodeType = 3;
  nodeName = "#text";
  data: string;
  parentNode: MiniElement | null = null;
  ownerDocument: MiniDocument;

  constructor(data: string, doc: MiniDocument) {
    this.data = data;
    this.ownerDocument = doc;
  }

  set nodeValue(value: string) {
    this.data = value;
  }
  get nodeValue(): string {
    return this.data;
  }
}

class MiniDocument {
  nodeType = 9;
  documentElement: MiniElement;
  body: MiniElement;
  defaultView: unknown;

  constructor() {
    this.documentElement = new MiniElement("html", this);
    this.body = new MiniElement("body", this);
    this.documentElement.appendChild(this.body);
  }

  createElement(tag: string): MiniElement {
    return new MiniElement(tag, this);
  }

  createTextNode(data: string): MiniText {
    return new MiniText(data, this);
  }

  addEventListener(): void {}
  removeEventListener(): void {}
}

interface FakeKeyEvent {
  code: string;
  key: string;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  repeat: boolean;
  target: EventTarget | null;
  defaultPrevented: boolean;
  propagationStopped: boolean;
  preventDefault: () => void;
  stopPropagation: () => void;
}

function createKeyEvent(
  overrides: Partial<
    Omit<
      FakeKeyEvent,
      | "defaultPrevented"
      | "preventDefault"
      | "propagationStopped"
      | "stopPropagation"
    >
  >,
): FakeKeyEvent {
  const ev: FakeKeyEvent = {
    code: "Space",
    key: " ",
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    shiftKey: false,
    repeat: false,
    target: null,
    defaultPrevented: false,
    propagationStopped: false,
    preventDefault() {
      ev.defaultPrevented = true;
    },
    stopPropagation() {
      ev.propagationStopped = true;
    },
    ...overrides,
  };
  return ev;
}

describe("useMicPushToTalk keyboard interception", () => {
  let doc: MiniDocument;
  let container: MiniElement;
  let root: Root;
  let listeners: Map<string, Set<(e: unknown) => void>>;
  let origWindow: unknown;
  let origDocument: unknown;
  let origActEnv: unknown;
  let origPerfNow: () => number;
  let nowMs: number;

  function dispatchWindow(type: string, event: FakeKeyEvent): void {
    const handlers = listeners.get(type);
    if (!handlers) return;
    for (const fn of [...handlers]) {
      fn(event);
    }
  }

  beforeEach(() => {
    origWindow = (globalThis as Record<string, unknown>).window;
    origDocument = (globalThis as Record<string, unknown>).document;
    origActEnv = (globalThis as Record<string, unknown>)
      .IS_REACT_ACT_ENVIRONMENT;
    origPerfNow = performance.now.bind(performance);
    nowMs = 1000;
    performance.now = () => nowMs;

    doc = new MiniDocument();
    listeners = new Map();
    const fakeWindow = {
      document: doc,
      HTMLIFrameElement: class {},
      addEventListener(type: string, fn: (e: unknown) => void) {
        let set = listeners.get(type);
        if (!set) {
          set = new Set();
          listeners.set(type, set);
        }
        set.add(fn);
      },
      removeEventListener(type: string, fn: (e: unknown) => void) {
        listeners.get(type)?.delete(fn);
      },
    };
    doc.defaultView = fakeWindow;

    (globalThis as Record<string, unknown>).window = fakeWindow;
    (globalThis as Record<string, unknown>).document = doc;
    (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

    container = doc.createElement("div");
    doc.body.appendChild(container);
    root = createRoot(container as unknown as Element);
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    performance.now = origPerfNow;
    (globalThis as Record<string, unknown>).window = origWindow;
    (globalThis as Record<string, unknown>).document = origDocument;
    (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT =
      origActEnv;
  });

  function createFakeAskMic() {
    let state: AskMicHandle["state"] = "idle";
    const calls = { start: 0, stop: 0, cancel: 0 };
    let rerender: (() => void) | null = null;

    const handle: AskMicHandle = {
      get state() {
        return state;
      },
      get isActive() {
        return state !== "idle";
      },
      transcript: "",
      level: 0,
      error: null,
      start: async () => {
        calls.start += 1;
        state = "recording";
        rerender?.();
      },
      stop: async () => {
        calls.stop += 1;
        state = "idle";
        rerender?.();
        return "";
      },
      cancel: async () => {
        calls.cancel += 1;
        state = "idle";
        rerender?.();
      },
    };

    return {
      handle,
      calls,
      setRerender(fn: () => void) {
        rerender = fn;
      },
    };
  }

  async function mountPtt(enableHotkey = true) {
    const mic = createFakeAskMic();
    let latestPtt: ReturnType<typeof useMicPushToTalk> | null = null;

    function Harness() {
      const [, forceUpdate] = React.useReducer((n: number) => n + 1, 0);
      mic.setRerender(forceUpdate);
      latestPtt = useMicPushToTalk(mic.handle, { enableHotkey });
      return React.createElement("div");
    }

    await act(async () => {
      root.render(React.createElement(Harness));
    });

    return {
      mic,
      get ptt() {
        assert.ok(latestPtt, "expected hook to be mounted");
        return latestPtt;
      },
    };
  }

  it("does not intercept plain Space on interactive controls or empty inputs", async () => {
    const { mic } = await mountPtt(true);

    const targets: Array<[string, MiniElement]> = [
      ["button", doc.createElement("button")],
      ["a", doc.createElement("a")],
      ["select", doc.createElement("select")],
      ["summary", doc.createElement("summary")],
      ["empty input", doc.createElement("input")],
      ["empty textarea", doc.createElement("textarea")],
    ];

    for (const role of ["button", "switch", "tab", "checkbox"]) {
      const el = doc.createElement("div");
      el.setAttribute("role", role);
      targets.push([`[role="${role}"]`, el]);
    }

    const editable = doc.createElement("div");
    editable.setAttribute("contenteditable", "true");
    editable.isContentEditable = true;
    targets.push(["[contenteditable]", editable]);

    const btn = doc.createElement("button");
    const nestedIcon = doc.createElement("span");
    btn.appendChild(nestedIcon);
    targets.push(["nested span inside button", nestedIcon]);

    for (const [label, target] of targets) {
      const ev = createKeyEvent({
        code: "Space",
        key: " ",
        target: target as unknown as EventTarget,
      });
      await act(async () => {
        dispatchWindow("keydown", ev);
      });
      assert.equal(
        ev.defaultPrevented,
        false,
        `expected plain Space on ${label} NOT to call preventDefault()`,
      );
      assert.equal(
        mic.calls.start,
        0,
        `expected plain Space on ${label} NOT to start recording`,
      );
    }
  });

  it("intercepts plain Space on non-interactive regions", async () => {
    const { mic } = await mountPtt(true);
    const region = doc.createElement("div");
    const down = createKeyEvent({
      code: "Space",
      key: " ",
      target: region as unknown as EventTarget,
    });

    await act(async () => {
      dispatchWindow("keydown", down);
    });
    assert.equal(down.defaultPrevented, true);
    assert.equal(mic.calls.start, 1);

    nowMs += 300;
    const up = createKeyEvent({
      code: "Space",
      key: " ",
      target: region as unknown as EventTarget,
    });
    await act(async () => {
      dispatchWindow("keyup", up);
    });
    assert.equal(up.defaultPrevented, true);
    assert.equal(mic.calls.stop, 1);
  });

  it("arms and commits with Ctrl+Space even when focus is on an interactive control", async () => {
    const { mic } = await mountPtt(true);
    const input = doc.createElement("input");
    input.value = "hello";

    const down = createKeyEvent({
      code: "Space",
      key: " ",
      ctrlKey: true,
      target: input as unknown as EventTarget,
    });
    await act(async () => {
      dispatchWindow("keydown", down);
    });
    assert.equal(down.defaultPrevented, true);
    assert.equal(mic.calls.start, 1);

    nowMs += 250;
    const up = createKeyEvent({
      code: "Space",
      key: " ",
      ctrlKey: true,
      target: input as unknown as EventTarget,
    });
    await act(async () => {
      dispatchWindow("keyup", up);
    });
    assert.equal(up.defaultPrevented, true);
    assert.equal(mic.calls.stop, 1);
  });

  it("does not let tap-lock override interactive controls for plain Space, while Ctrl+Space stops tap-lock", async () => {
    const harness = await mountPtt(true);
    const input = doc.createElement("input");
    const button = doc.createElement("button");

    // Quick tap Ctrl+Space (<200ms) enters tap-lock mode.
    await act(async () => {
      dispatchWindow(
        "keydown",
        createKeyEvent({
          code: "Space",
          key: " ",
          ctrlKey: true,
          target: input as unknown as EventTarget,
        }),
      );
    });
    nowMs += 50;
    await act(async () => {
      dispatchWindow(
        "keyup",
        createKeyEvent({
          code: "Space",
          key: " ",
          ctrlKey: true,
          target: input as unknown as EventTarget,
        }),
      );
    });
    assert.equal(harness.ptt.isTapLocked, true);
    assert.equal(harness.mic.calls.start, 1);
    assert.equal(harness.mic.calls.stop, 0);

    // Plain Space on a focused button while tap-locked must NOT be intercepted on keydown or keyup.
    const btnDown = createKeyEvent({
      code: "Space",
      key: " ",
      target: button as unknown as EventTarget,
    });
    const btnUp = createKeyEvent({
      code: "Space",
      key: " ",
      target: button as unknown as EventTarget,
    });
    await act(async () => {
      dispatchWindow("keydown", btnDown);
      dispatchWindow("keyup", btnUp);
    });
    assert.equal(btnDown.defaultPrevented, false);
    assert.equal(btnUp.defaultPrevented, false);
    assert.equal(harness.mic.calls.stop, 0);
    assert.equal(harness.ptt.isTapLocked, true);

    // Ctrl+Space stops tap-locked recording from anywhere.
    const stopDown = createKeyEvent({
      code: "Space",
      key: " ",
      ctrlKey: true,
      target: button as unknown as EventTarget,
    });
    await act(async () => {
      dispatchWindow("keydown", stopDown);
    });
    assert.equal(stopDown.defaultPrevented, true);
    assert.equal(harness.mic.calls.stop, 1);
    assert.equal(harness.ptt.isTapLocked, false);
  });

  it("operates tap-toggle and hold-to-talk via keyboardHandlers on the focused mic button", async () => {
    const harness = await mountPtt(true);

    // Tap with Enter (<200ms) enters tap-lock.
    const enterDown = createKeyEvent({ code: "Enter", key: "Enter" });
    const enterUp = createKeyEvent({ code: "Enter", key: "Enter" });
    await act(async () => {
      harness.ptt.keyboardHandlers.onKeyDown(
        enterDown as unknown as React.KeyboardEvent<HTMLElement>,
      );
    });
    assert.equal(enterDown.defaultPrevented, true);
    assert.equal(enterDown.propagationStopped, true);
    assert.equal(harness.mic.calls.start, 1);

    nowMs += 60;
    await act(async () => {
      harness.ptt.keyboardHandlers.onKeyUp(
        enterUp as unknown as React.KeyboardEvent<HTMLElement>,
      );
    });
    assert.equal(harness.ptt.isTapLocked, true);

    // Second tap with Space stops and commits.
    const spaceDown = createKeyEvent({ code: "Space", key: " " });
    await act(async () => {
      harness.ptt.keyboardHandlers.onKeyDown(
        spaceDown as unknown as React.KeyboardEvent<HTMLElement>,
      );
    });
    assert.equal(spaceDown.defaultPrevented, true);
    assert.equal(spaceDown.propagationStopped, true);
    assert.equal(harness.mic.calls.stop, 1);
    assert.equal(harness.ptt.isTapLocked, false);
  });
});
