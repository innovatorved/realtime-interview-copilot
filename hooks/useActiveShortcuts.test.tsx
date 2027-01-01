import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { AppBackdropProvider } from "@/components/AppBackdropContext";
import { CompactToolbar } from "@/components/compact/CompactToolbar";
import RecorderTranscriber from "@/components/recorder";
import {
  TranscriptionProvider,
  useTranscriptionSession,
} from "@/components/TranscriptionContext";
import type { GlobalShortcutAction, GlobalShortcutsStatus } from "@/electron";
import { useGlobalShortcuts } from "@/hooks/useGlobalShortcuts";
import { DEFAULT_GLOBAL_SHORTCUT_ACCELERATORS } from "@/lib/shortcut-recorder";

// ---------------------------------------------------------------------------
// Minimal DOM shim (same pattern as ShortcutsSettingsSection.test.tsx)
// ---------------------------------------------------------------------------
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
  style: {
    setProperty: (_name: string, _value: string) => void;
    removeProperty: (_name: string) => void;
    [key: string]: unknown;
  } = {
    setProperty: () => {},
    removeProperty: () => {},
  };
  disabled = false;
  listeners = new Map<string, Set<(event: unknown) => void>>();

  constructor(tag: string, doc: MiniDocument) {
    this.tagName = tag.toUpperCase();
    this.nodeName = this.tagName;
    this.ownerDocument = doc;
  }

  appendChild<T extends MiniElement | MiniText>(child: T): T {
    if (child.parentNode) child.parentNode.removeChild(child);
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
    if (child.parentNode) child.parentNode.removeChild(child);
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

  set className(v: string) {
    this.attributes.set("class", v);
  }

  get textContent(): string {
    return this.childNodes.map((c) => c.textContent).join("");
  }

  set textContent(v: string) {
    this.childNodes = v ? [new MiniText(v, this.ownerDocument)] : [];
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

class MiniDocument {
  nodeType = 9;
  defaultView: unknown;
  documentElement: MiniElement;
  body: MiniElement;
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

  querySelectorAll() {
    return [];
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

function makeStatus(
  overrides: Partial<Record<GlobalShortcutAction, string>> = {},
  enabled = true,
): GlobalShortcutsStatus {
  const entries = (
    Object.entries(DEFAULT_GLOBAL_SHORTCUT_ACCELERATORS) as Array<
      [GlobalShortcutAction, string]
    >
  ).map(([action, defaultAccelerator]) => {
    const accelerator = overrides[action] ?? defaultAccelerator;
    return {
      action,
      accelerator,
      defaultAccelerator,
      isCustom: accelerator !== defaultAccelerator,
      label: action,
      description: action,
      registered: enabled,
    };
  });
  return { enabled, shortcuts: entries };
}

describe("dynamic shortcut bindings, tooltips, and audio mute dispatch", () => {
  const originalWindow = globalThis.window;
  const originalDocument = globalThis.document;
  const originalNavigator = globalThis.navigator;
  const originalLocalStorage = globalThis.localStorage;
  let root: Root | null = null;

  function setupDom(options: {
    platform: "darwin" | "win32";
    withElectronShortcuts: boolean;
    initialStatus?: GlobalShortcutsStatus;
  }) {
    const doc = new MiniDocument();
    const windowListeners = new Map<string, Set<(event: unknown) => void>>();
    const statusListeners = new Set<(s: GlobalShortcutsStatus) => void>();
    const actionListeners = new Set<(a: GlobalShortcutAction) => void>();
    let currentStatus = options.initialStatus ?? makeStatus();
    const storageMap = new Map<string, string>();
    const storageShim = {
      getItem: (k: string) => storageMap.get(k) ?? null,
      setItem: (k: string, v: string) => {
        storageMap.set(k, String(v));
      },
      removeItem: (k: string) => {
        storageMap.delete(k);
      },
      clear: () => storageMap.clear(),
    };

    const win = {
      document: doc,
      localStorage: storageShim,
      sessionStorage: storageShim,
      HTMLIFrameElement: class {},
      HTMLElement: MiniElement,
      electronAPI: options.withElectronShortcuts
        ? {
            platform: options.platform,
            shortcuts: {
              getStatus: async () => currentStatus,
              onStatusChanged: (cb: (s: GlobalShortcutsStatus) => void) => {
                statusListeners.add(cb);
                return () => statusListeners.delete(cb);
              },
              onAction: (cb: (a: GlobalShortcutAction) => void) => {
                actionListeners.add(cb);
                return () => actionListeners.delete(cb);
              },
            },
          }
        : undefined,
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
      dispatchKeyDown(event: {
        key: string;
        code: string;
        altKey?: boolean;
        shiftKey?: boolean;
        metaKey?: boolean;
        ctrlKey?: boolean;
        repeat?: boolean;
      }) {
        let prevented = false;
        const payload = {
          altKey: false,
          shiftKey: false,
          metaKey: false,
          ctrlKey: false,
          repeat: false,
          target: doc.body,
          preventDefault() {
            prevented = true;
          },
          stopPropagation() {},
          ...event,
        };
        for (const cb of windowListeners.get("keydown") ?? []) {
          cb(payload);
        }
        return prevented;
      },
      emitStatusChanged(next: GlobalShortcutsStatus) {
        currentStatus = next;
        for (const cb of statusListeners) {
          cb(next);
        }
      },
      emitShortcutAction(action: GlobalShortcutAction) {
        for (const cb of actionListeners) {
          cb(action);
        }
      },
      setTimeout: globalThis.setTimeout.bind(globalThis),
      clearTimeout: globalThis.clearTimeout.bind(globalThis),
      dispatchEvent: () => true,
    };

    doc.defaultView = win;
    (globalThis as unknown as { window: unknown }).window = win;
    (globalThis as unknown as { document: unknown }).document = doc;
    (globalThis as unknown as { localStorage: unknown }).localStorage =
      storageShim;
    Object.defineProperty(globalThis, "navigator", {
      value: {
        platform: options.platform === "darwin" ? "MacIntel" : "Win32",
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
    if (originalLocalStorage === undefined) {
      Reflect.deleteProperty(globalThis, "localStorage");
    } else {
      globalThis.localStorage = originalLocalStorage;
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

  it("updates RecorderTranscriber and CompactToolbar tooltips/badges immediately when shortcuts are remapped and removes Mod+Shift+Enter from Summary", async () => {
    const { container, win } = setupDom({
      platform: "darwin",
      withElectronShortcuts: true,
    });

    const toolbarProps = {
      askMic: {
        state: "idle",
        level: 0,
        error: null,
        interimText: "",
        start: async () => {},
        stop: () => {},
        cancel: () => {},
        toggle: async () => {},
        clearError: () => {},
      } as unknown as Parameters<typeof CompactToolbar>[0]["askMic"],
      ptt: {
        isTapLocked: false,
        pointerHandlers: {},
        keyboardHandlers: {},
      } as unknown as Parameters<typeof CompactToolbar>[0]["ptt"],
      isLoading: false,
      activeFlag: null,
      transcribedText: "Interviewer: Tell me about distributed caching.",
      attachedImages: [],
      maxImages: 3,
      isElectron: true,
      isCapturing: false,
      askMode: false,
      showContext: false,
      hasOutput: false,
      outputCollapsed: false,
      canSave: false,
      autoAnswer: false,
      autoAnswerStatus: "off" as const,
      onToggleAutoAnswer: () => {},
      onGenerate: () => {},
      onStop: () => {},
      onCaptureScreen: () => {},
      onToggleAskMode: () => {},
      onToggleContext: () => {},
      onToggleOutputCollapsed: () => {},
      onSave: () => {},
      onClearTranscription: () => {},
      onClearAll: () => {},
    };

    await act(async () => {
      root?.render(
        <AppBackdropProvider>
          <TranscriptionProvider>
            <RecorderTranscriber />
            <CompactToolbar {...toolbarProps} />
          </TranscriptionProvider>
        </AppBackdropProvider>,
      );
      await Promise.resolve();
    });

    const findSystemBtn = () =>
      findFirst(
        container,
        (el) =>
          el.tagName === "BUTTON" &&
          el.textContent.includes("System · Interviewer"),
      );
    const findMicBtn = () =>
      findFirst(
        container,
        (el) => el.tagName === "BUTTON" && el.textContent.includes("Mic · Me"),
      );
    const findSummaryBtn = () =>
      findFirst(
        container,
        (el) =>
          el.tagName === "BUTTON" &&
          el.getAttribute("aria-label") === "Summary",
      );

    // Default bindings: Alt+Shift+S -> ⌥⇧S, Alt+Shift+M -> ⌥⇧M, CommandOrControl+Shift+S -> ⌘⇧S
    assert.ok(findSystemBtn()?.textContent.includes("⌥⇧S"));
    assert.ok(findSystemBtn()?.getAttribute("title")?.includes("⌥⇧S"));
    assert.ok(findMicBtn()?.textContent.includes("⌥⇧M"));
    assert.ok(findMicBtn()?.getAttribute("title")?.includes("⌥⇧M"));

    const initialSummaryTitle = findSummaryBtn()?.getAttribute("title") ?? "";
    assert.ok(
      initialSummaryTitle.includes("⌘⇧S"),
      `Expected Summary tooltip to include ⌘⇧S, got: ${initialSummaryTitle}`,
    );
    assert.ok(
      !initialSummaryTitle.includes("↵") &&
        !initialSummaryTitle.includes("Enter"),
      `Summary tooltip must not mention Mod+Shift+Enter, got: ${initialSummaryTitle}`,
    );

    // Remap shortcuts via Electron onStatusChanged -> UI updates immediately
    await act(async () => {
      win.emitStatusChanged(
        makeStatus({
          "toggle-system-audio": "Alt+Shift+Y",
          "toggle-mic-audio": "Alt+Shift+K",
          "generate-summary": "CommandOrControl+Alt+S",
        }),
      );
      await Promise.resolve();
    });

    assert.ok(findSystemBtn()?.textContent.includes("⌥⇧Y"));
    assert.ok(findSystemBtn()?.getAttribute("title")?.includes("⌥⇧Y"));
    assert.ok(findMicBtn()?.textContent.includes("⌥⇧K"));
    assert.ok(findMicBtn()?.getAttribute("title")?.includes("⌥⇧K"));

    const updatedSummaryTitle = findSummaryBtn()?.getAttribute("title") ?? "";
    assert.ok(
      updatedSummaryTitle.includes("⌘⌥S"),
      `Expected remapped Summary tooltip to include ⌘⌥S, got: ${updatedSummaryTitle}`,
    );
    assert.ok(
      !updatedSummaryTitle.includes("↵") &&
        !updatedSummaryTitle.includes("Enter"),
      `Remapped Summary tooltip must not mention Enter, got: ${updatedSummaryTitle}`,
    );
  });

  it("handles Alt+Shift+S/M via e.code in web mode (ignoring Mod+Shift+S/M) and disables local listener when Electron global shortcuts are enabled", async () => {
    // 1. Web mode: local keydown listener is active
    {
      const { win } = setupDom({
        platform: "darwin",
        withElectronShortcuts: false,
      });

      let latestSystemEnabled = true;
      let latestMicEnabled = false;
      function Observer() {
        const { systemEnabled, micEnabled } = useTranscriptionSession();
        latestSystemEnabled = systemEnabled;
        latestMicEnabled = micEnabled;
        return null;
      }

      await act(async () => {
        root?.render(
          <AppBackdropProvider>
            <TranscriptionProvider>
              <Observer />
            </TranscriptionProvider>
          </AppBackdropProvider>,
        );
        await Promise.resolve();
      });

      assert.equal(latestSystemEnabled, true);
      assert.equal(latestMicEnabled, false);

      // Mod+Shift+S and Mod+Shift+M must NOT toggle audio channels
      await act(async () => {
        win.dispatchKeyDown({
          key: "S",
          code: "KeyS",
          metaKey: true,
          shiftKey: true,
        });
        win.dispatchKeyDown({
          key: "M",
          code: "KeyM",
          metaKey: true,
          shiftKey: true,
        });
      });
      assert.equal(latestSystemEnabled, true);
      assert.equal(latestMicEnabled, false);

      // Alt+Shift+S with macOS Option+Shift non-ASCII e.key ("Í") toggles System audio
      await act(async () => {
        const prevented = win.dispatchKeyDown({
          key: "Í",
          code: "KeyS",
          altKey: true,
          shiftKey: true,
        });
        assert.equal(prevented, true);
      });
      assert.equal(latestSystemEnabled, false);

      // Alt+Shift+M with macOS Option+Shift non-ASCII e.key ("Â") toggles Mic audio
      await act(async () => {
        const prevented = win.dispatchKeyDown({
          key: "Â",
          code: "KeyM",
          altKey: true,
          shiftKey: true,
        });
        assert.equal(prevented, true);
      });
      assert.equal(latestMicEnabled, true);

      act(() => {
        root?.unmount();
      });
      root = null;
    }

    // 2. Electron mode with global shortcuts enabled: local keydown is disabled,
    //    and useGlobalShortcuts handles toggle-system-audio / toggle-mic-audio
    {
      const { win } = setupDom({
        platform: "win32",
        withElectronShortcuts: true,
        initialStatus: makeStatus({}, true),
      });

      let latestSystemEnabled = true;
      let latestMicEnabled = false;
      function ElectronHarness() {
        const { systemEnabled, micEnabled } = useTranscriptionSession();
        latestSystemEnabled = systemEnabled;
        latestMicEnabled = micEnabled;
        useGlobalShortcuts({
          compactMode: false,
          byokReady: true,
          activeTab: "copilot",
          setActiveTab: () => {},
        });
        return null;
      }

      await act(async () => {
        root?.render(
          <AppBackdropProvider>
            <TranscriptionProvider>
              <ElectronHarness />
            </TranscriptionProvider>
          </AppBackdropProvider>,
        );
        await Promise.resolve();
      });

      // Local keydown Alt+Shift+S / Alt+Shift+M must be ignored when Electron global shortcuts are active
      await act(async () => {
        const preventedS = win.dispatchKeyDown({
          key: "S",
          code: "KeyS",
          altKey: true,
          shiftKey: true,
        });
        const preventedM = win.dispatchKeyDown({
          key: "M",
          code: "KeyM",
          altKey: true,
          shiftKey: true,
        });
        assert.equal(preventedS, false);
        assert.equal(preventedM, false);
      });
      assert.equal(latestSystemEnabled, true);
      assert.equal(latestMicEnabled, false);

      // Electron IPC global shortcut actions toggle System and Mic channels
      await act(async () => {
        win.emitShortcutAction("toggle-system-audio");
      });
      assert.equal(latestSystemEnabled, false);

      await act(async () => {
        win.emitShortcutAction("toggle-mic-audio");
      });
      assert.equal(latestMicEnabled, true);
    }
  });
});
