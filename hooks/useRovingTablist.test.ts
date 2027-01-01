import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  type RovingTabItem,
  resolveNextRovingId,
  resolveNextTabId,
  resolveTabbableId,
} from "./useRovingTablist";

describe("resolveTabbableId", () => {
  it("selects the active tab when it exists and is enabled", () => {
    assert.equal(
      resolveTabbableId(["copilot", "ask-ai", "notes"], "ask-ai"),
      "ask-ai",
    );
  });

  it("falls back to the first enabled tab when activeId is not in items (e.g. settings)", () => {
    assert.equal(
      resolveTabbableId(["copilot", "ask-ai", "notes"], "settings"),
      "copilot",
    );
    assert.equal(
      resolveTabbableId(["copilot", "ask-ai", "notes"], null),
      "copilot",
    );
    assert.equal(
      resolveTabbableId(["copilot", "ask-ai", "notes"], undefined),
      "copilot",
    );
  });

  it("skips disabled tabs when falling back or when activeId is disabled", () => {
    const items: RovingTabItem<string>[] = [
      { id: "first", disabled: true },
      { id: "second", disabled: false },
      { id: "third", disabled: false },
    ];
    assert.equal(resolveTabbableId(items, "first"), "second");
    assert.equal(resolveTabbableId(items, "missing"), "second");
  });

  it("returns null when items is empty or all items are disabled", () => {
    assert.equal(resolveTabbableId([], "any"), null);
    assert.equal(
      resolveTabbableId(
        [
          { id: "a", disabled: true },
          { id: "b", disabled: true },
        ],
        "a",
      ),
      null,
    );
  });
});

describe("resolveNextTabId", () => {
  const tabs = ["copilot", "ask-ai", "notes"] as const;

  it("moves forward and backward with wrap-around on ArrowRight and ArrowLeft", () => {
    assert.equal(
      resolveNextTabId({
        items: tabs,
        currentId: "copilot",
        key: "ArrowRight",
      }),
      "ask-ai",
    );
    assert.equal(
      resolveNextTabId({ items: tabs, currentId: "notes", key: "ArrowRight" }),
      "copilot",
    );
    assert.equal(
      resolveNextTabId({ items: tabs, currentId: "copilot", key: "ArrowLeft" }),
      "notes",
    );
    assert.equal(
      resolveNextTabId({ items: tabs, currentId: "ask-ai", key: "ArrowLeft" }),
      "copilot",
    );
  });

  it("jumps to first and last enabled tabs on Home and End", () => {
    assert.equal(
      resolveNextTabId({ items: tabs, currentId: "notes", key: "Home" }),
      "copilot",
    );
    assert.equal(
      resolveNextTabId({ items: tabs, currentId: "copilot", key: "End" }),
      "notes",
    );
  });

  it("reverses ArrowLeft and ArrowRight in RTL direction", () => {
    assert.equal(
      resolveNextTabId({
        items: tabs,
        currentId: "copilot",
        key: "ArrowLeft",
        dir: "rtl",
      }),
      "ask-ai",
    );
    assert.equal(
      resolveNextTabId({
        items: tabs,
        currentId: "copilot",
        key: "ArrowRight",
        dir: "rtl",
      }),
      "notes",
    );
  });

  it("supports vertical orientation with ArrowDown and ArrowUp", () => {
    assert.equal(
      resolveNextTabId({
        items: tabs,
        currentId: "copilot",
        key: "ArrowDown",
        orientation: "vertical",
      }),
      "ask-ai",
    );
    assert.equal(
      resolveNextTabId({
        items: tabs,
        currentId: "copilot",
        key: "ArrowUp",
        orientation: "vertical",
      }),
      "notes",
    );
    assert.equal(
      resolveNextTabId({
        items: tabs,
        currentId: "copilot",
        key: "ArrowRight",
        orientation: "vertical",
      }),
      null,
    );
  });

  it("skips disabled tabs on ArrowRight, ArrowLeft, Home, and End", () => {
    const items: RovingTabItem<string>[] = [
      { id: "a", disabled: true },
      { id: "b" },
      { id: "c", disabled: true },
      { id: "d" },
      { id: "e", disabled: true },
    ];
    assert.equal(
      resolveNextTabId({ items, currentId: "b", key: "ArrowRight" }),
      "d",
    );
    assert.equal(
      resolveNextTabId({ items, currentId: "d", key: "ArrowRight" }),
      "b",
    );
    assert.equal(
      resolveNextTabId({ items, currentId: "b", key: "ArrowLeft" }),
      "d",
    );
    assert.equal(resolveNextTabId({ items, currentId: "d", key: "Home" }), "b");
    assert.equal(resolveNextTabId({ items, currentId: "b", key: "End" }), "d");
  });

  it("clamps instead of wrapping when loop is false", () => {
    assert.equal(
      resolveNextTabId({
        items: tabs,
        currentId: "notes",
        key: "ArrowRight",
        loop: false,
      }),
      "notes",
    );
    assert.equal(
      resolveNextTabId({
        items: tabs,
        currentId: "copilot",
        key: "ArrowLeft",
        loop: false,
      }),
      "copilot",
    );
  });

  it("returns null for non-navigation keys", () => {
    assert.equal(
      resolveNextTabId({ items: tabs, currentId: "copilot", key: "Tab" }),
      null,
    );
    assert.equal(
      resolveNextTabId({ items: tabs, currentId: "copilot", key: "Enter" }),
      null,
    );
    assert.equal(
      resolveNextTabId({ items: tabs, currentId: "copilot", key: "ArrowDown" }),
      null,
    );
  });

  it("supports orientation='both' with all four arrow keys, RTL, Home/End, and disabled skipping", () => {
    const items: RovingTabItem<string>[] = [
      { id: "cursor" },
      { id: "overlay", disabled: true },
      { id: "display:1" },
      { id: "display:2" },
    ];
    assert.equal(
      resolveNextRovingId({
        items,
        currentId: "cursor",
        key: "ArrowDown",
        orientation: "both",
      }),
      "display:1",
    );
    assert.equal(
      resolveNextRovingId({
        items,
        currentId: "cursor",
        key: "ArrowRight",
        orientation: "both",
      }),
      "display:1",
    );
    assert.equal(
      resolveNextRovingId({
        items,
        currentId: "cursor",
        key: "ArrowUp",
        orientation: "both",
      }),
      "display:2",
    );
    assert.equal(
      resolveNextRovingId({
        items,
        currentId: "cursor",
        key: "ArrowLeft",
        orientation: "both",
      }),
      "display:2",
    );
    assert.equal(
      resolveNextRovingId({
        items,
        currentId: "cursor",
        key: "ArrowLeft",
        orientation: "both",
        dir: "rtl",
      }),
      "display:1",
    );
    assert.equal(
      resolveNextRovingId({
        items,
        currentId: "display:1",
        key: "Home",
        orientation: "both",
      }),
      "cursor",
    );
    assert.equal(
      resolveNextRovingId({
        items,
        currentId: "cursor",
        key: "End",
        orientation: "both",
      }),
      "display:2",
    );
  });
});
