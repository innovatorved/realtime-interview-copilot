import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  createChatPersistenceController,
  createDebouncedDraftWriter,
  DRAFT_PERSIST_DEBOUNCE_MS,
  type PersistableChatMessage,
} from "./session-persist";

function createFakeTimers() {
  let now = 0;
  let nextId = 1;
  const tasks = new Map<number, { due: number; fn: () => void }>();

  return {
    setTimer(fn: () => void, ms: number) {
      const id = nextId++;
      tasks.set(id, { due: now + ms, fn });
      return id as unknown as ReturnType<typeof setTimeout>;
    },
    clearTimer(id: ReturnType<typeof setTimeout>) {
      tasks.delete(id as unknown as number);
    },
    advance(ms: number) {
      now += ms;
      while (true) {
        let nextDue: [number, { due: number; fn: () => void }] | null = null;
        for (const entry of tasks.entries()) {
          if (entry[1].due <= now) {
            if (!nextDue || entry[1].due < nextDue[1].due) {
              nextDue = entry;
            }
          }
        }
        if (!nextDue) break;
        tasks.delete(nextDue[0]);
        nextDue[1].fn();
      }
    },
    pendingCount() {
      return tasks.size;
    },
  };
}

describe("createChatPersistenceController", () => {
  it("defers serialization during streaming and persists once when idle", () => {
    const store = new Map<string, string>();
    let stringifyCalls = 0;
    let writeCalls = 0;

    const controller = createChatPersistenceController({
      writeItem: (key, value) => {
        writeCalls++;
        store.set(key, value);
      },
      removeItem: (key) => {
        store.delete(key);
      },
      stringify: (value) => {
        stringifyCalls++;
        return JSON.stringify(value);
      },
    });

    const userMsg: PersistableChatMessage = {
      id: "u1",
      role: "user",
      text: "Explain Raft consensus.",
      images: ["data:image/png;base64,AAA"],
      ts: 1000,
    };

    // Simulate 50 streaming delta updates while isLoading=true and pending=true.
    for (let i = 1; i <= 50; i++) {
      const assistantMsg: PersistableChatMessage = {
        id: "a1",
        role: "assistant",
        text: `Token ${i} `,
        ts: 1001,
        pending: true,
      };
      const persisted = controller.sync(
        "ask-chat",
        [userMsg, assistantMsg],
        true,
      );
      assert.equal(persisted, false);
    }

    assert.equal(stringifyCalls, 0);
    assert.equal(writeCalls, 0);
    assert.equal(controller.isDirty(), true);

    // Even if isLoading flips false before pending is cleared (e.g. abort race),
    // persistence stays deferred until pending is false.
    assert.equal(
      controller.sync(
        "ask-chat",
        [
          userMsg,
          {
            id: "a1",
            role: "assistant",
            text: "Token 50 ",
            ts: 1001,
            pending: true,
          },
        ],
        false,
      ),
      false,
    );
    assert.equal(stringifyCalls, 0);
    assert.equal(writeCalls, 0);

    // Stream finishes: isLoading=false and pending=false -> single write.
    const completed: PersistableChatMessage[] = [
      userMsg,
      {
        id: "a1",
        role: "assistant",
        text: "Full Raft answer.",
        ts: 1001,
        pending: false,
      },
    ];
    assert.equal(controller.sync("ask-chat", completed, false), true);
    assert.equal(stringifyCalls, 1);
    assert.equal(writeCalls, 1);
    assert.equal(controller.isDirty(), false);

    const parsed = JSON.parse(store.get("ask-chat") ?? "[]");
    assert.equal(parsed.length, 2);
    assert.equal("pending" in parsed[1], false);
    assert.deepEqual(parsed[0].images, ["data:image/png;base64,AAA"]);

    // Subsequent unmount/pagehide flush is a no-op because state is already clean.
    assert.equal(controller.flushIfDirty("ask-chat", completed), false);
    assert.equal(writeCalls, 1);
  });

  it("flushes dirty mid-stream messages on pagehide/unmount without pending flag", () => {
    const store = new Map<string, string>();
    let writeCalls = 0;

    const controller = createChatPersistenceController({
      writeItem: (key, value) => {
        writeCalls++;
        store.set(key, value);
      },
      removeItem: (key) => {
        store.delete(key);
      },
    });

    const midStream: PersistableChatMessage[] = [
      { id: "u1", role: "user", text: "Hi", ts: 1 },
      {
        id: "a1",
        role: "assistant",
        text: "Partial reply",
        ts: 2,
        pending: true,
      },
    ];

    assert.equal(controller.sync("ask-chat", midStream, true), false);
    assert.equal(writeCalls, 0);

    assert.equal(controller.flushIfDirty("ask-chat", midStream), true);
    assert.equal(writeCalls, 1);
    assert.equal(controller.isDirty(), false);

    const parsed = JSON.parse(store.get("ask-chat") ?? "[]");
    assert.equal(parsed[1].text, "Partial reply");
    assert.equal("pending" in parsed[1], false);
  });

  it("caches quota failure to omit images on later writes until reset", () => {
    const store = new Map<string, string>();
    let stringifyCalls = 0;
    let writeAttempts = 0;
    const quotaBytes = 500;

    const controller = createChatPersistenceController({
      writeItem: (key, value) => {
        writeAttempts++;
        if (value.length > quotaBytes) {
          throw new Error("QuotaExceededError");
        }
        store.set(key, value);
      },
      removeItem: (key) => {
        store.delete(key);
      },
      stringify: (value) => {
        stringifyCalls++;
        return JSON.stringify(value);
      },
    });

    const hugeImage = `data:image/png;base64,${"A".repeat(1000)}`;
    const turn1: PersistableChatMessage[] = [
      {
        id: "u1",
        role: "user",
        text: "Look at this",
        images: [hugeImage],
        ts: 1,
      },
      { id: "a1", role: "assistant", text: "Answer 1", ts: 2, pending: false },
    ];

    // First write tries full payload (throws quota), then retries without images.
    assert.equal(controller.sync("ask-chat", turn1, false), true);
    assert.equal(controller.isQuotaExceeded(), true);
    assert.equal(stringifyCalls, 2);
    assert.equal(writeAttempts, 2);

    const saved1 = JSON.parse(store.get("ask-chat") ?? "[]");
    assert.equal(saved1[0].images, undefined);

    // Second turn skips image serialization immediately (1 stringify, 1 write).
    const turn2: PersistableChatMessage[] = [
      ...turn1,
      { id: "u2", role: "user", text: "Follow up", images: [hugeImage], ts: 3 },
      { id: "a2", role: "assistant", text: "Answer 2", ts: 4, pending: false },
    ];
    assert.equal(controller.sync("ask-chat", turn2, false), true);
    assert.equal(stringifyCalls, 3);
    assert.equal(writeAttempts, 3);

    // Reset clears storage and resets quotaExceeded so small images persist again.
    controller.reset("ask-chat");
    assert.equal(controller.isQuotaExceeded(), false);
    assert.equal(store.has("ask-chat"), false);

    const smallImage = "data:image/png;base64,SMALL";
    const freshTurn: PersistableChatMessage[] = [
      {
        id: "u3",
        role: "user",
        text: "Fresh thread",
        images: [smallImage],
        ts: 5,
      },
      {
        id: "a3",
        role: "assistant",
        text: "Fresh answer",
        ts: 6,
        pending: false,
      },
    ];
    assert.equal(controller.sync("ask-chat", freshTurn, false), true);
    assert.equal(controller.isQuotaExceeded(), false);
    const savedFresh = JSON.parse(store.get("ask-chat") ?? "[]");
    assert.deepEqual(savedFresh[0].images, [smallImage]);
  });
});

describe("createDebouncedDraftWriter", () => {
  it("coalesces rapid keystrokes into a single trailing 500ms write", () => {
    const timers = createFakeTimers();
    const writes: string[] = [];
    let stringifyCalls = 0;

    const writer = createDebouncedDraftWriter<{
      interviewNotes: string;
      resumeText: string | null;
    }>({
      delayMs: DRAFT_PERSIST_DEBOUNCE_MS,
      write: (payload) => writes.push(payload),
      stringify: (value) => {
        stringifyCalls++;
        return JSON.stringify(value);
      },
      setTimer: timers.setTimer,
      clearTimer: timers.clearTimer,
    });

    const resume = "R".repeat(50_000);
    for (let i = 1; i <= 100; i++) {
      writer.schedule({
        interviewNotes: `Note ${i}`,
        resumeText: resume,
      });
      timers.advance(20);
    }

    assert.equal(stringifyCalls, 0);
    assert.equal(writes.length, 0);
    assert.equal(writer.hasPendingWrite(), true);

    timers.advance(DRAFT_PERSIST_DEBOUNCE_MS);
    assert.equal(stringifyCalls, 1);
    assert.equal(writes.length, 1);
    assert.equal(writer.hasPendingWrite(), false);
    assert.equal(JSON.parse(writes[0]).interviewNotes, "Note 100");
  });

  it("flushes pending edits synchronously on pagehide/unmount without double writing", () => {
    const timers = createFakeTimers();
    const writes: string[] = [];

    const writer = createDebouncedDraftWriter<{ interviewNotes: string }>({
      delayMs: DRAFT_PERSIST_DEBOUNCE_MS,
      write: (payload) => writes.push(payload),
      setTimer: timers.setTimer,
      clearTimer: timers.clearTimer,
    });

    writer.schedule({ interviewNotes: "Unsaved draft" });
    timers.advance(100);
    assert.equal(writes.length, 0);

    assert.equal(writer.flush(), true);
    assert.equal(writes.length, 1);
    assert.equal(JSON.parse(writes[0]).interviewNotes, "Unsaved draft");
    assert.equal(timers.pendingCount(), 0);

    // Advancing past the original deadline must not write again.
    timers.advance(1000);
    assert.equal(writes.length, 1);
    assert.equal(writer.flush(), false);
  });

  it("cancels pending timer on resetLocalState so cleared drafts are not resurrected", () => {
    const timers = createFakeTimers();
    const writes: string[] = [];

    const writer = createDebouncedDraftWriter<{ interviewNotes: string }>({
      delayMs: DRAFT_PERSIST_DEBOUNCE_MS,
      write: (payload) => writes.push(payload),
      setTimer: timers.setTimer,
      clearTimer: timers.clearTimer,
    });

    writer.schedule({ interviewNotes: "Sensitive notes" });
    timers.advance(200);
    writer.cancel();

    assert.equal(writer.hasPendingWrite(), false);
    assert.equal(timers.pendingCount(), 0);

    timers.advance(1000);
    assert.equal(writes.length, 0);
    assert.equal(writer.flush(), false);
  });
});
