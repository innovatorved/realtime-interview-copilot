import assert from "node:assert/strict";
import { beforeEach, describe, it } from "node:test";
import {
  createLocalNote,
  deleteLocalNote,
  formatNotesAsMarkdown,
  formatNotesAsPrintableHtml,
  getLocalNotesByIds,
  listLocalNotes,
} from "./local-notes";

class MemoryStorage {
  private map = new Map<string, string>();
  getItem(key: string) {
    return this.map.has(key) ? (this.map.get(key) ?? null) : null;
  }
  setItem(key: string, value: string) {
    this.map.set(key, String(value));
  }
  removeItem(key: string) {
    this.map.delete(key);
  }
  clear() {
    this.map.clear();
  }
}

beforeEach(() => {
  const storage = new MemoryStorage();
  (globalThis as unknown as { window: unknown }).window = {
    localStorage: storage,
  };
});

describe("local-notes store and export formatters", () => {
  it("creates, lists, filters, paginates, and deletes notes locally", () => {
    const n1 = createLocalNote("Explain Raft consensus", "Copilot");
    const n2 = createLocalNote("Summary of system design round", "Summarizer");
    const n3 = createLocalNote("Dynamic programming memoization", "Copilot");

    const page1 = listLocalNotes(1, 2);
    assert.deepEqual(
      page1.notes.map((n) => n.id),
      [n3.id, n2.id],
    );
    assert.deepEqual(page1.pagination, {
      page: 1,
      limit: 2,
      total: 3,
      totalPages: 2,
    });

    const page2 = listLocalNotes(2, 2);
    assert.deepEqual(
      page2.notes.map((n) => n.id),
      [n1.id],
    );

    const filteredByTag = listLocalNotes(1, 10, "", "Summarizer");
    assert.deepEqual(
      filteredByTag.notes.map((n) => n.id),
      [n2.id],
    );

    const filteredBySearch = listLocalNotes(1, 10, "raft", "");
    assert.deepEqual(
      filteredBySearch.notes.map((n) => n.id),
      [n1.id],
    );

    assert.equal(deleteLocalNote(n2.id), true);
    assert.equal(deleteLocalNote("missing"), false);
    assert.equal(listLocalNotes(1, 10).pagination.total, 2);
  });

  it("filters notes by id and formats Markdown and escaped printable HTML", () => {
    const note = createLocalNote(
      "Use <script>alert(1)</script> safely",
      "Copilot",
    );
    const selected = getLocalNotesByIds([note.id]);
    assert.equal(selected.length, 1);

    const md = formatNotesAsMarkdown(selected);
    assert.ok(md.includes("# Interview Notes"));
    assert.ok(md.includes("## [Copilot]"));
    assert.ok(md.includes("Use <script>alert(1)</script> safely"));

    const html = formatNotesAsPrintableHtml(selected);
    assert.ok(!html.includes("<script>alert(1)</script>"));
    assert.ok(html.includes("&lt;script&gt;alert(1)&lt;/script&gt;"));
  });
});
