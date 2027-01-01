import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { Window } from "happy-dom";
import {
  DEFAULT_RESPONSE_PREFERENCES,
  RESPONSE_PREFERENCES_UPDATED_EVENT,
  type ResponsePreferences,
  readResponsePreferences,
  writeResponsePreferences,
} from "./prompt-storage";

describe("writeResponsePreferences", () => {
  let happyWindow: Window;
  const origWindow = globalThis.window;

  beforeEach(() => {
    happyWindow = new Window({ url: "http://localhost:3000" });
    (globalThis as unknown as { window: Window }).window = happyWindow;
  });

  afterEach(() => {
    happyWindow.close();
    if (origWindow === undefined) {
      delete (globalThis as unknown as { window?: Window }).window;
    } else {
      (globalThis as unknown as { window: typeof origWindow }).window =
        origWindow;
    }
  });

  it("persists non-default preferences and dispatches response-preferences:updated", () => {
    const received: ResponsePreferences[] = [];
    const listener = (event: Event) => {
      received.push((event as CustomEvent<ResponsePreferences>).detail);
    };
    window.addEventListener(RESPONSE_PREFERENCES_UPDATED_EVENT, listener);

    writeResponsePreferences({
      answerLength: "detailed",
      tone: "executive",
      answerLanguage: "English",
      codingLanguage: "Python",
    });

    window.removeEventListener(RESPONSE_PREFERENCES_UPDATED_EVENT, listener);

    assert.equal(received.length, 1);
    assert.deepEqual(received[0], {
      answerLength: "detailed",
      tone: "executive",
      answerLanguage: "English",
      codingLanguage: "Python",
    });
    assert.deepEqual(readResponsePreferences(), received[0]);
    assert.ok(window.localStorage.getItem("rcl-response-preferences"));
  });

  it("removes storage key when reset to defaults and still dispatches update event", () => {
    writeResponsePreferences({
      answerLength: "concise",
      tone: "conversational",
      answerLanguage: "Spanish",
      codingLanguage: "Go",
    });
    assert.ok(window.localStorage.getItem("rcl-response-preferences"));

    let eventCount = 0;
    let lastDetail: ResponsePreferences | null = null;
    const listener = (event: Event) => {
      eventCount += 1;
      lastDetail = (event as CustomEvent<ResponsePreferences>).detail;
    };
    window.addEventListener(RESPONSE_PREFERENCES_UPDATED_EVENT, listener);

    writeResponsePreferences({ ...DEFAULT_RESPONSE_PREFERENCES });

    window.removeEventListener(RESPONSE_PREFERENCES_UPDATED_EVENT, listener);

    assert.equal(window.localStorage.getItem("rcl-response-preferences"), null);
    assert.equal(eventCount, 1);
    assert.deepEqual(lastDetail, DEFAULT_RESPONSE_PREFERENCES);
    assert.deepEqual(readResponsePreferences(), DEFAULT_RESPONSE_PREFERENCES);
  });
});
