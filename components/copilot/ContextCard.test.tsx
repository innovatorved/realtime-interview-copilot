import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { Window } from "happy-dom";
import React, { act, createRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { InterviewProfile } from "@/lib/types";

const { mock } = (await import("bun:test" as string)) as {
  mock: {
    module: (specifier: string, factory: () => Record<string, unknown>) => void;
  };
};

mock.module("@/lib/auth-client", () => ({
  authClient: {
    useSession: () => ({
      data: { user: { id: "user-1", isApproved: true, isBanned: false } },
    }),
  },
  getStoredSessionToken: () => "test-token",
  clearStoredSessionToken: () => {},
  asAppSessionUser: (user: unknown) =>
    user && typeof user === "object" ? user : undefined,
  isApprovedSessionUser: (user: unknown) => {
    if (!user || typeof user !== "object") return false;
    const u = user as { id?: string; isApproved?: boolean; isBanned?: boolean };
    return Boolean(u.id && !u.isBanned && u.isApproved === true);
  },
}));

const { AppBackdropProvider } = await import("@/components/AppBackdropContext");
const { InterviewContextProvider, useInterviewContext } = await import(
  "@/components/InterviewContextProvider"
);
const { TranscriptionProvider } = await import(
  "@/components/TranscriptionContext"
);
const { InterviewContextEditor } = await import(
  "@/components/InterviewContextEditor"
);
const { ContextCard } = await import("@/components/copilot/ContextCard");
const { InlineConfirmDeleteProfile } = await import(
  "@/components/copilot/InlineConfirmDeleteProfile"
);

const GLOBAL_KEYS = [
  "window",
  "document",
  "location",
  "navigator",
  "HTMLElement",
  "HTMLIFrameElement",
  "Element",
  "Node",
  "Document",
  "EventTarget",
  "Event",
  "KeyboardEvent",
  "MouseEvent",
  "PointerEvent",
  "FocusEvent",
  "CustomEvent",
  "MutationObserver",
  "ResizeObserver",
  "getComputedStyle",
  "requestAnimationFrame",
  "cancelAnimationFrame",
  "localStorage",
  "sessionStorage",
  "IS_REACT_ACT_ENVIRONMENT",
  "fetch",
] as const;

function makeProfile(
  overrides: Partial<InterviewProfile> = {},
): InterviewProfile {
  return {
    id: "prof-1",
    name: "Stripe Staff Backend",
    company: "Stripe",
    stage: "System Design",
    interviewNotes: "Distributed ledger design",
    resumeText: "Senior engineer resume",
    resumeFileName: "resume.pdf",
    jobDescription: "Build payment systems",
    isActive: true,
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:00:00Z",
    ...overrides,
  };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

describe("InlineConfirmDeleteProfile, ContextCard, and InterviewContextEditor", () => {
  let domWindow: Window;
  let domDoc: Document;
  let savedGlobals: Map<string, PropertyDescriptor | undefined>;
  let root: Root | null = null;
  let container: HTMLDivElement;

  const assignGlobal = (key: string, value: unknown) => {
    Object.defineProperty(globalThis, key, {
      configurable: true,
      writable: true,
      value,
    });
  };

  beforeEach(() => {
    savedGlobals = new Map();
    for (const key of GLOBAL_KEYS) {
      savedGlobals.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    }

    domWindow = new Window({ url: "http://localhost:3000/" });
    domDoc = domWindow.document as unknown as Document;

    assignGlobal("window", domWindow);
    assignGlobal("document", domDoc);
    assignGlobal("location", domWindow.location);
    assignGlobal("navigator", domWindow.navigator);
    assignGlobal("HTMLElement", domWindow.HTMLElement);
    assignGlobal(
      "HTMLIFrameElement",
      (domWindow as unknown as { HTMLIFrameElement?: unknown })
        .HTMLIFrameElement ?? class {},
    );
    assignGlobal("Element", domWindow.Element);
    assignGlobal("Node", domWindow.Node);
    assignGlobal("Document", domWindow.Document);
    assignGlobal("EventTarget", domWindow.EventTarget);
    assignGlobal("Event", domWindow.Event);
    assignGlobal("KeyboardEvent", domWindow.KeyboardEvent);
    assignGlobal("MouseEvent", domWindow.MouseEvent);
    assignGlobal("PointerEvent", domWindow.PointerEvent);
    assignGlobal("FocusEvent", domWindow.FocusEvent);
    assignGlobal("CustomEvent", domWindow.CustomEvent);
    assignGlobal("MutationObserver", domWindow.MutationObserver);
    assignGlobal("ResizeObserver", domWindow.ResizeObserver);
    assignGlobal(
      "getComputedStyle",
      domWindow.getComputedStyle.bind(domWindow),
    );
    assignGlobal("requestAnimationFrame", (cb: FrameRequestCallback) =>
      setTimeout(() => cb(Date.now()), 0),
    );
    assignGlobal("cancelAnimationFrame", (id: number) => clearTimeout(id));
    assignGlobal("localStorage", domWindow.localStorage);
    assignGlobal("sessionStorage", domWindow.sessionStorage);
    assignGlobal("IS_REACT_ACT_ENVIRONMENT", true);

    container = domDoc.createElement("div");
    domDoc.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    if (root) {
      await act(async () => {
        root?.unmount();
      });
      root = null;
    }
    domWindow.close();
    for (const [key, desc] of savedGlobals.entries()) {
      if (desc) {
        Object.defineProperty(globalThis, key, desc);
      } else {
        delete (globalThis as Record<string, unknown>)[key];
      }
    }
    savedGlobals.clear();
  });

  function findButtonByText(text: string): HTMLButtonElement | null {
    const buttons = Array.from(container.querySelectorAll("button"));
    return (
      (buttons.find((b) => b.textContent?.trim() === text) as
        | HTMLButtonElement
        | undefined) ?? null
    );
  }

  it("cancels inline delete confirmation on Cancel, Escape, blur outside, profile switch, and 5s timeout", async () => {
    const confirmed: string[] = [];

    const renderControl = async (props: {
      profileId: string | null;
      profileName: string;
      disabled?: boolean;
    }) => {
      await act(async () => {
        root?.render(
          React.createElement(
            "div",
            null,
            React.createElement(
              "button",
              { type: "button", id: "outside-btn" },
              "Outside",
            ),
            React.createElement(InlineConfirmDeleteProfile, {
              profileId: props.profileId,
              profileName: props.profileName,
              disabled: props.disabled,
              onConfirm: (id) => confirmed.push(id),
            }),
          ),
        );
      });
    };

    await renderControl({
      profileId: "prof-1",
      profileName: "Stripe Staff Backend",
    });

    // 1. Clicking Delete profile opens inline confirmation without calling onConfirm
    const deleteBtn = container.querySelector(
      'button[aria-label="Delete profile"]',
    ) as HTMLButtonElement | null;
    assert.ok(deleteBtn, "idle Delete profile button should exist");

    await act(async () => {
      deleteBtn.click();
    });

    assert.equal(confirmed.length, 0, "first click must not delete profile");
    const group = container.querySelector('[role="group"]');
    assert.ok(group, "inline confirmation group should render");
    assert.equal(
      group.getAttribute("aria-label"),
      "Confirm deleting Stripe Staff Backend",
    );
    assert.ok(findButtonByText("Confirm delete"));
    assert.ok(findButtonByText("Cancel"));

    // 2. Clicking Cancel returns to idle
    await act(async () => {
      findButtonByText("Cancel")?.click();
    });
    assert.equal(container.querySelector('[role="group"]'), null);
    assert.equal(confirmed.length, 0);

    // 3. Pressing Escape returns to idle
    await act(async () => {
      (
        container.querySelector(
          'button[aria-label="Delete profile"]',
        ) as HTMLButtonElement
      ).click();
    });
    assert.ok(container.querySelector('[role="group"]'));

    await act(async () => {
      domWindow.dispatchEvent(
        new domWindow.KeyboardEvent("keydown", {
          key: "Escape",
          bubbles: true,
          cancelable: true,
        }),
      );
    });
    assert.equal(container.querySelector('[role="group"]'), null);
    assert.equal(confirmed.length, 0);

    // 4. Blurring outside the group returns to idle
    await act(async () => {
      (
        container.querySelector(
          'button[aria-label="Delete profile"]',
        ) as HTMLButtonElement
      ).click();
    });
    const activeGroup = container.querySelector(
      '[role="group"]',
    ) as HTMLDivElement | null;
    const outsideBtn = container.querySelector(
      "#outside-btn",
    ) as HTMLButtonElement | null;
    assert.ok(activeGroup && outsideBtn);

    await act(async () => {
      const focusOutEvent = new domWindow.FocusEvent("focusout", {
        bubbles: true,
        relatedTarget: outsideBtn as unknown as InstanceType<
          typeof domWindow.EventTarget
        >,
      });
      activeGroup.dispatchEvent(focusOutEvent as unknown as Event);
    });
    assert.equal(container.querySelector('[role="group"]'), null);
    assert.equal(confirmed.length, 0);

    // 5. Switching profileId cancels confirmation and stays cancelled if switched back
    await act(async () => {
      (
        container.querySelector(
          'button[aria-label="Delete profile"]',
        ) as HTMLButtonElement
      ).click();
    });
    assert.ok(container.querySelector('[role="group"]'));

    await renderControl({
      profileId: "prof-2",
      profileName: "Google L6",
    });
    assert.equal(container.querySelector('[role="group"]'), null);

    await renderControl({
      profileId: "prof-1",
      profileName: "Stripe Staff Backend",
    });
    assert.equal(container.querySelector('[role="group"]'), null);

    // 6. Auto-cancels after 5 seconds (intercept setTimeout to avoid slow test)
    const scheduled: Array<{ fn: () => void; ms: number }> = [];
    const origSetTimeout = domWindow.setTimeout.bind(domWindow);
    domWindow.setTimeout = ((fn: () => void, ms?: number) => {
      if (ms === 5_000) {
        scheduled.push({ fn, ms });
        return 9999 as unknown as ReturnType<typeof setTimeout>;
      }
      return origSetTimeout(fn, ms);
    }) as typeof domWindow.setTimeout;

    try {
      await act(async () => {
        (
          container.querySelector(
            'button[aria-label="Delete profile"]',
          ) as HTMLButtonElement
        ).click();
      });
      assert.equal(scheduled.length, 1, "should schedule a 5000ms timer");
      await act(async () => {
        scheduled[0]?.fn();
      });
      assert.equal(container.querySelector('[role="group"]'), null);
      assert.equal(confirmed.length, 0);
    } finally {
      domWindow.setTimeout = origSetTimeout;
    }

    // 7. Clicking Confirm delete invokes onConfirm with profileId
    await act(async () => {
      (
        container.querySelector(
          'button[aria-label="Delete profile"]',
        ) as HTMLButtonElement
      ).click();
    });
    await act(async () => {
      findButtonByText("Confirm delete")?.click();
    });
    assert.deepEqual(confirmed, ["prof-1"]);
    assert.equal(container.querySelector('[role="group"]'), null);
  });

  it("protects profile deletion in ContextCard and surfaces context errors in both ContextCard and InterviewContextEditor", async () => {
    const p1 = makeProfile({ id: "prof-1", name: "Stripe Staff Backend" });
    const p2 = makeProfile({
      id: "prof-2",
      name: "Meta E6",
      isActive: false,
    });

    const requests: Array<{ url: string; method: string }> = [];
    let nextPatchShouldFail = true;
    const longErrorMessage =
      "Unable to save interview profile changes right now. Please check your network connection and click Retry to sync your local edits without losing them.";

    assignGlobal(
      "fetch",
      async (input: string | URL | Request, init?: RequestInit) => {
        const url =
          typeof input === "string"
            ? input
            : input instanceof URL
              ? input.toString()
              : input.url;
        const method = (init?.method ?? "GET").toUpperCase();
        requests.push({ url, method });

        if (url.endsWith("/api/interview-profiles") && method === "GET") {
          return jsonResponse({
            profiles: [p1, p2],
            activeProfileId: p1.id,
          });
        }
        if (
          url.includes("/api/interview-profiles/prof-1") &&
          method === "PATCH"
        ) {
          if (nextPatchShouldFail) {
            return jsonResponse({ error: longErrorMessage }, 500);
          }
          return jsonResponse({
            profile: { ...p1, interviewNotes: "Updated notes" },
          });
        }
        if (
          url.includes("/api/interview-profiles/prof-1") &&
          method === "DELETE"
        ) {
          return jsonResponse({
            ok: true,
            deletedId: "prof-1",
            activeProfileId: "prof-2",
            profiles: [{ ...p2, isActive: true }],
          });
        }
        return jsonResponse({ ok: true });
      },
    );

    const ctxRef: {
      current: ReturnType<typeof useInterviewContext> | null;
    } = { current: null };

    function ContextReader() {
      ctxRef.current = useInterviewContext();
      return null;
    }

    const formRef = createRef<HTMLFormElement>();

    await act(async () => {
      root?.render(
        React.createElement(
          AppBackdropProvider,
          null,
          React.createElement(
            TranscriptionProvider,
            null,
            React.createElement(
              InterviewContextProvider,
              null,
              React.createElement(ContextReader),
              React.createElement(ContextCard, {
                formRef,
                activeFlag: null,
                isLoadingGenerate: false,
                autoAnswer: false,
                autoAnswerStatus: "off",
                onToggleAutoAnswer: () => {},
                onSubmit: (e) => e.preventDefault(),
                onStop: () => {},
              }),
            ),
          ),
        ),
      );
    });

    // Open the Context drawer
    const toggleBtn =
      (
        Array.from(
          container.querySelectorAll("button[aria-expanded]"),
        ) as HTMLButtonElement[]
      ).find((btn) =>
        btn.getAttribute("title")?.startsWith("Active profile:"),
      ) ?? null;
    assert.ok(toggleBtn, "Context toggle button should exist");

    await act(async () => {
      toggleBtn.click();
    });

    // Clicking Delete profile once must NOT send DELETE request
    const deleteIconBtn = container.querySelector(
      'button[aria-label="Delete profile"]',
    ) as HTMLButtonElement | null;
    assert.ok(deleteIconBtn);

    await act(async () => {
      deleteIconBtn.click();
    });
    assert.equal(
      requests.filter((r) => r.method === "DELETE").length,
      0,
      "single click must not issue DELETE request",
    );

    // Closing the drawer cancels the pending inline delete confirmation
    await act(async () => {
      toggleBtn.click();
    });
    await act(async () => {
      toggleBtn.click();
    });
    assert.equal(
      container.querySelector('[role="group"]'),
      null,
      "closing drawer should reset pending delete confirmation",
    );

    // Trigger an unsynced draft edit + failed saveContext()
    await act(async () => {
      ctxRef.current?.setInterviewNotes("Updated notes");
    });
    assert.equal(ctxRef.current?.isSynced, false);

    await act(async () => {
      await ctxRef.current?.saveContext();
    });
    assert.equal(ctxRef.current?.error, longErrorMessage);

    // Verify ContextCard header status shows Sync error (not Synced or Editing)
    const statusPill = container.querySelector(
      '[data-testid="context-status-indicator"]',
    );
    assert.ok(statusPill, "ContextCard status pill should exist");
    assert.ok(
      statusPill.textContent?.includes("Sync error"),
      "ContextCard status pill should display Sync error",
    );
    assert.equal(
      statusPill.textContent?.includes("Synced"),
      false,
      "ContextCard status pill should not display Synced when error is set",
    );
    assert.equal(
      statusPill.textContent?.includes("Editing"),
      false,
      "ContextCard status pill should not display Editing when error is set",
    );

    // Verify InterviewContextEditor (variant="default") renders role="alert" with full untruncated message, Retry, and Dismiss
    const alertEl = container.querySelector('[role="alert"]');
    assert.ok(alertEl, 'default variant should render role="alert" banner');
    assert.ok(
      alertEl.textContent?.includes(longErrorMessage),
      "alert banner should include full multi-sentence error message",
    );
    assert.equal(
      alertEl.className.includes("truncate"),
      false,
      "alert banner must not truncate multi-sentence error messages",
    );

    const retryBtn = findButtonByText("Retry");
    const dismissBtn = findButtonByText("Dismiss");
    assert.ok(retryBtn, "alert banner should render Retry button");
    assert.ok(dismissBtn, "alert banner should render Dismiss button");

    // Collapse drawer and verify collapsed Context toggle shows error indicator
    await act(async () => {
      toggleBtn.click();
    });
    assert.ok(
      container.querySelector('[data-testid="context-toggle-error-indicator"]'),
      "collapsed Context toggle should display visual error indicator",
    );

    // Re-open drawer and click Retry while isSynced === false -> invokes saveContext() (PATCH) and clears alert on success
    await act(async () => {
      toggleBtn.click();
    });
    nextPatchShouldFail = false;
    const patchCountBefore = requests.filter(
      (r) => r.method === "PATCH",
    ).length;

    await act(async () => {
      findButtonByText("Retry")?.click();
    });

    assert.equal(
      requests.filter((r) => r.method === "PATCH").length,
      patchCountBefore + 1,
      "Retry when isSynced is false should invoke saveContext() PATCH",
    );
    assert.equal(
      container.querySelector('[role="alert"]'),
      null,
      "alert should clear after successful Retry",
    );

    // Now test confirming profile deletion issues DELETE request
    await act(async () => {
      (
        container.querySelector(
          'button[aria-label="Delete profile"]',
        ) as HTMLButtonElement
      ).click();
    });
    await act(async () => {
      findButtonByText("Confirm delete")?.click();
    });
    assert.equal(
      requests.filter((r) => r.method === "DELETE").length,
      1,
      "clicking Confirm delete should issue DELETE request",
    );
  });

  it("renders alert banner with Retry (fetchContext when synced) and Dismiss across drawer and compact variants", async () => {
    let getCount = 0;
    const fetchErr = "Service temporarily unavailable while loading profiles.";

    assignGlobal("fetch", async (input: string | URL | Request) => {
      const url =
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.toString()
            : input.url;
      if (url.endsWith("/api/interview-profiles")) {
        getCount++;
        if (getCount === 1) {
          return jsonResponse({ error: fetchErr }, 503);
        }
        return jsonResponse({
          profiles: [makeProfile()],
          activeProfileId: "prof-1",
        });
      }
      return jsonResponse({ ok: true });
    });

    for (const variant of ["drawer", "compact"] as const) {
      getCount = 0;
      domWindow.sessionStorage.clear();
      await act(async () => {
        root?.render(React.createElement("div"));
      });
      await act(async () => {
        root?.render(
          React.createElement(
            InterviewContextProvider,
            null,
            React.createElement(InterviewContextEditor, { variant }),
          ),
        );
      });

      const alerts = container.querySelectorAll('[role="alert"]');
      assert.equal(
        alerts.length,
        1,
        `${variant} variant should render a single role="alert" banner`,
      );
      assert.ok(
        alerts[0]?.textContent?.includes(fetchErr),
        `${variant} variant should display full error text`,
      );

      // Dismiss clears error
      await act(async () => {
        findButtonByText("Dismiss")?.click();
      });
      assert.equal(
        container.querySelector('[role="alert"]'),
        null,
        `${variant} variant Dismiss should clear alert`,
      );

      // Unmount and re-render to test Retry calling fetchContext() when isSynced is true
      getCount = 0;
      await act(async () => {
        root?.render(React.createElement("div"));
      });
      await act(async () => {
        root?.render(
          React.createElement(
            InterviewContextProvider,
            null,
            React.createElement(InterviewContextEditor, { variant }),
          ),
        );
      });
      assert.ok(container.querySelector('[role="alert"]'));
      assert.equal(getCount, 1);

      await act(async () => {
        findButtonByText("Retry")?.click();
      });
      assert.equal(
        getCount,
        2,
        `${variant} variant Retry when synced should call fetchContext()`,
      );
      assert.equal(
        container.querySelector('[role="alert"]'),
        null,
        `${variant} variant alert should clear after successful fetch Retry`,
      );
    }
  });
});
