import assert from "node:assert/strict";
import { describe, it } from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ReactMarkdown from "react-markdown";
import rehypeSanitize, { defaultSchema } from "rehype-sanitize";
import remarkGfm from "remark-gfm";
import { splitMarkdownBlocks } from "./markdown-blocks";

const BENCH_SCHEMA = {
  ...defaultSchema,
  tagNames: (defaultSchema.tagNames ?? []).filter((t) => t !== "img"),
  protocols: {
    ...defaultSchema.protocols,
    href: ["http", "https", "mailto"],
    src: ["http", "https"],
  },
};

function renderMarkdownBlock(content: string): string {
  return renderToStaticMarkup(
    React.createElement(
      ReactMarkdown,
      {
        remarkPlugins: [remarkGfm],
        rehypePlugins: [[rehypeSanitize, BENCH_SCHEMA]],
      },
      content,
    ),
  );
}

describe("splitMarkdownBlocks", () => {
  it("returns an empty array for empty or whitespace-only inputs", () => {
    assert.deepEqual(splitMarkdownBlocks(""), []);
    assert.deepEqual(splitMarkdownBlocks("   \n\n\t  \n"), []);
  });

  it("splits headings, paragraphs, tables, and blockquotes on blank lines", () => {
    const md = [
      "## Architecture Overview",
      "",
      "We decouple ingestion from processing using Kafka partitions.",
      "",
      "| Stage | Latency |",
      "| --- | --- |",
      "| Ingest | 4ms |",
      "| Persist | 12ms |",
      "",
      "> Keep the write path idempotent.",
    ].join("\n");

    const blocks = splitMarkdownBlocks(md);
    assert.equal(blocks.length, 4);
    assert.equal(blocks[0], "## Architecture Overview");
    assert.equal(
      blocks[1],
      "We decouple ingestion from processing using Kafka partitions.",
    );
    assert.ok(blocks[2].startsWith("| Stage | Latency |"));
    assert.equal(blocks[3], "> Keep the write path idempotent.");
  });

  it("keeps blank lines inside backtick and tilde fenced code blocks in one block", () => {
    const md = [
      "Intro paragraph.",
      "",
      "```ts",
      "function add(a: number, b: number) {",
      "",
      "  return a + b;",
      "}",
      "```",
      "",
      "~~~sql",
      "SELECT id",
      "",
      "FROM orders;",
      "~~~",
      "",
      "Closing summary.",
    ].join("\n");

    const blocks = splitMarkdownBlocks(md);
    assert.equal(blocks.length, 4);
    assert.equal(blocks[0], "Intro paragraph.");
    assert.ok(blocks[1].startsWith("```ts"));
    assert.ok(blocks[1].includes("\n\n  return a + b;"));
    assert.ok(blocks[1].endsWith("```"));
    assert.ok(blocks[2].startsWith("~~~sql"));
    assert.ok(blocks[2].includes("\n\nFROM orders;"));
    assert.ok(blocks[2].endsWith("~~~"));
    assert.equal(blocks[3], "Closing summary.");
  });

  it("keeps an unclosed code fence in the trailing block while streaming", () => {
    const streaming = [
      "Here is the implementation:",
      "",
      "```ts",
      "export function rateLimit() {",
      "",
      "  const now = Date.now();",
    ].join("\n");

    const blocks = splitMarkdownBlocks(streaming);
    assert.equal(blocks.length, 2);
    assert.equal(blocks[0], "Here is the implementation:");
    assert.ok(blocks[1].startsWith("```ts"));
    assert.ok(blocks[1].includes("const now = Date.now();"));
  });

  it("keeps consecutive loose list items and indented continuations together", () => {
    const md = [
      "## Key Steps",
      "",
      "1. First step with details.",
      "",
      "   Indented continuation paragraph for step 1.",
      "",
      "   ```ts",
      "   const x = 1;",
      "",
      "   const y = 2;",
      "   ```",
      "",
      "2. Second step.",
      "",
      "3. Third step.",
      "",
      "Final takeaway paragraph.",
    ].join("\n");

    const blocks = splitMarkdownBlocks(md);
    assert.equal(blocks.length, 3);
    assert.equal(blocks[0], "## Key Steps");
    assert.ok(blocks[1].startsWith("1. First step"));
    assert.ok(blocks[1].includes("Indented continuation paragraph"));
    assert.ok(blocks[1].includes("3. Third step."));
    assert.equal(blocks[2], "Final takeaway paragraph.");

    // Verify rendered HTML matches single-pass ReactMarkdown identically.
    const singlePassHtml = renderMarkdownBlock(md);
    const splitHtml = blocks.map(renderMarkdownBlock).join("\n");
    assert.equal(splitHtml, singlePassHtml);
  });

  it("falls back to a single block for reference link definitions and footnotes", () => {
    const withRefLink = [
      "Read the [Postgres MVCC docs][pg-mvcc] for details.",
      "",
      "Another paragraph.",
      "",
      "[pg-mvcc]: https://www.postgresql.org/docs/current/mvcc.html",
    ].join("\n");
    assert.deepEqual(splitMarkdownBlocks(withRefLink), [withRefLink]);

    const withFootnote = [
      "Tail latency stays under 20ms[^1].",
      "",
      "[^1]: Measured at p99 under 50k RPS.",
    ].join("\n");
    assert.deepEqual(splitMarkdownBlocks(withFootnote), [withFootnote]);

    // Bracket syntax inside fenced code blocks should NOT trigger fallback.
    const codeWithBrackets = [
      "Example snippet:",
      "",
      "```md",
      "[id]: https://example.com",
      "[^1]: not a real footnote",
      "```",
      "",
      "After code.",
    ].join("\n");
    assert.equal(splitMarkdownBlocks(codeWithBrackets).length, 3);
  });

  it("regression: appending tokens to the tail changes only the final block string", () => {
    const basePrefix = [
      "## Design Approach",
      "",
      "Use a token bucket backed by Redis Lua scripts for atomic checks.",
      "",
      "```lua",
      "local tokens = tonumber(redis.call('get', KEYS[1]))",
      "",
      "return tokens",
      "```",
      "",
      "- Keep keys short",
      "",
      "- Set TTL on idle buckets",
      "",
      "",
    ].join("\n");

    const tailTokens = [
      "In ",
      "production, ",
      "we ",
      "shard ",
      "by ",
      "tenant ",
      "ID ",
      "to ",
      "avoid ",
      "hot ",
      "keys.",
    ];

    let accumulated = basePrefix;
    const initialBlocks = splitMarkdownBlocks(accumulated);
    assert.equal(initialBlocks.length, 4);

    let prevBlocks = initialBlocks;
    for (const token of tailTokens) {
      accumulated += token;
      const nextBlocks = splitMarkdownBlocks(accumulated);

      // Completed prefix blocks (indices 0..3) must remain byte-for-byte identical.
      assert.equal(nextBlocks.length, 5);
      for (let i = 0; i < initialBlocks.length; i++) {
        assert.equal(nextBlocks[i], initialBlocks[i]);
      }

      // Only the trailing block changes as tokens append.
      if (prevBlocks.length === nextBlocks.length) {
        assert.notEqual(
          nextBlocks[nextBlocks.length - 1],
          prevBlocks[prevBlocks.length - 1],
        );
      }
      prevBlocks = nextBlocks;
    }
  });

  it("produces identical HTML to single-pass ReactMarkdown on multi-block GFM", () => {
    const md = [
      "# Distributed Rate Limiter",
      "",
      "We combine a **local L1 cache** with a *Redis L2* store.",
      "",
      "| Tier | Target p99 | Accuracy |",
      "| --- | --- | --- |",
      "| L1 | <1ms | Eventual |",
      "| L2 | 3ms | Strict |",
      "",
      "```ts",
      "export function allow(key: string): boolean {",
      "",
      "  return key.length > 0;",
      "}",
      "```",
      "",
      "- Handle Redis failover gracefully",
      "",
      "- Emit metrics on every reject",
      "",
      "> Always fail open for read-only endpoints.",
    ].join("\n");

    const blocks = splitMarkdownBlocks(md);
    assert.ok(blocks.length >= 5);
    assert.equal(
      blocks.map(renderMarkdownBlock).join("\n"),
      renderMarkdownBlock(md),
    );
  });
});

describe("SafeMarkdown streaming benchmark (120 flushes over ~4,000 chars)", () => {
  it("reduces ReactMarkdown parse work compared to full-document re-parsing", () => {
    const sections = Array.from({ length: 8 }, (_, idx) =>
      [
        `## Section ${idx + 1}: Service Reliability & Scaling`,
        "",
        `When traffic spikes ${idx + 2}x on the checkout path, isolate write contention with an outbox table, idempotency keys, and bounded worker pools so p99 latency stays predictable under failover.`,
        "",
        "```ts",
        `export async function handleBatch${idx}(items: string[]): Promise<number> {`,
        "",
        "  const settled = await Promise.all(items.map((id) => Promise.resolve(id.length)));",
        "  return settled.reduce((acc, n) => acc + n, 0);",
        "}",
        "```",
        "",
        `- Partition consumer group ${idx + 1} by tenant hash`,
        "",
        `- Track saturation and queue depth for shard ${idx + 1}`,
      ].join("\n"),
    );

    const fullResponse = sections.join("\n\n");
    assert.ok(
      fullResponse.length >= 3800,
      `expected ~4,000 chars, got ${fullResponse.length}`,
    );

    const FLUSH_COUNT = 120;
    const flushes: string[] = [];
    for (let i = 1; i <= FLUSH_COUNT; i++) {
      const end = Math.ceil((fullResponse.length * i) / FLUSH_COUNT);
      flushes.push(fullResponse.slice(0, end));
    }

    // Warm up JIT slightly so timing is stable.
    renderMarkdownBlock("# Warmup\n\nParagraph.");

    // BEFORE: Unmemoized SafeMarkdown re-parses the full accumulated string on every flush.
    let beforeParseCount = 0;
    let beforeParsedChars = 0;
    let beforeFinalHtml = "";
    const beforeStart = performance.now();
    for (const prefix of flushes) {
      beforeParseCount += 1;
      beforeParsedChars += prefix.length;
      beforeFinalHtml = renderMarkdownBlock(prefix);
    }
    const beforeMs = performance.now() - beforeStart;

    // AFTER: Split into blocks and memoize unchanged blocks (matching React.memo on MarkdownBlock).
    let afterParseCount = 0;
    let afterParsedChars = 0;
    const prevBlockContent: string[] = [];
    const prevBlockHtml: string[] = [];
    const afterStart = performance.now();
    for (const prefix of flushes) {
      const blocks = splitMarkdownBlocks(prefix);
      for (let i = 0; i < blocks.length; i++) {
        if (prevBlockContent[i] !== blocks[i]) {
          afterParseCount += 1;
          afterParsedChars += blocks[i].length;
          prevBlockContent[i] = blocks[i];
          prevBlockHtml[i] = renderMarkdownBlock(blocks[i]);
        }
      }
      prevBlockContent.length = blocks.length;
      prevBlockHtml.length = blocks.length;
    }
    const afterMs = performance.now() - afterStart;
    const afterFinalHtml = prevBlockHtml.join("\n");

    console.log(
      `[SafeMarkdown benchmark] response=${fullResponse.length} chars, flushes=${FLUSH_COUNT}\n` +
        `  Before (full re-parse):  parses=${beforeParseCount}, charsParsed=${beforeParsedChars}, elapsed=${beforeMs.toFixed(2)}ms\n` +
        `  After  (memoized blocks): parses=${afterParseCount}, charsParsed=${afterParsedChars}, elapsed=${afterMs.toFixed(2)}ms` +
        ` (${(beforeMs / Math.max(afterMs, 0.01)).toFixed(2)}x faster, ${(
          (1 - afterParsedChars / beforeParsedChars) * 100
        ).toFixed(1)}% fewer chars parsed)`,
    );

    assert.equal(afterFinalHtml, beforeFinalHtml);
    assert.ok(
      afterParsedChars < beforeParsedChars * 0.25,
      `expected >=75% reduction in parsed chars, got before=${beforeParsedChars} after=${afterParsedChars}`,
    );
    assert.ok(
      afterMs < beforeMs,
      `expected memoized blocks (${afterMs.toFixed(2)}ms) to be faster than full re-parse (${beforeMs.toFixed(2)}ms)`,
    );
  });
});
