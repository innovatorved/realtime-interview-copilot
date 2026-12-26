/** Shared bounded LRU cache and memoized `gpt-tokenizer` token counter. */

import { encode as gptEncode } from "gpt-tokenizer";

const ENTRY_OVERHEAD_BYTES = 64;

export interface BoundedLruCacheOptions {
  maxEntries: number;
  maxBytes: number;
}

export interface BoundedLruCacheStats {
  entries: number;
  bytes: number;
  maxEntries: number;
  maxBytes: number;
}

interface CacheEntry<V> {
  value: V;
  bytes: number;
}

/**
 * Bounded LRU cache enforcing both a strict maximum entry count and an
 * approximate byte ceiling so long-running sessions never leak memory.
 */
export class BoundedLruCache<V> {
  private readonly map = new Map<string, CacheEntry<V>>();
  private readonly maxEntries: number;
  private readonly maxBytes: number;
  private totalBytes = 0;

  constructor({ maxEntries, maxBytes }: BoundedLruCacheOptions) {
    this.maxEntries = Math.max(0, maxEntries);
    this.maxBytes = Math.max(0, maxBytes);
  }

  get(key: string): V | undefined {
    const entry = this.map.get(key);
    if (entry === undefined) return undefined;
    // Refresh recency order in Map (oldest at head, newest at tail).
    this.map.delete(key);
    this.map.set(key, entry);
    return entry.value;
  }

  set(key: string, value: V, valueBytes = 0): void {
    const entryBytes =
      key.length * 2 + Math.max(0, valueBytes) + ENTRY_OVERHEAD_BYTES;

    const existing = this.map.get(key);
    if (existing !== undefined) {
      this.totalBytes -= existing.bytes;
      this.map.delete(key);
    }

    if (
      this.maxEntries <= 0 ||
      this.maxBytes <= 0 ||
      entryBytes > this.maxBytes
    ) {
      return;
    }

    while (
      this.map.size >= this.maxEntries ||
      this.totalBytes + entryBytes > this.maxBytes
    ) {
      const oldestKey = this.map.keys().next().value;
      if (oldestKey === undefined) break;
      const oldest = this.map.get(oldestKey);
      this.map.delete(oldestKey);
      if (oldest !== undefined) {
        this.totalBytes -= oldest.bytes;
      }
    }

    this.map.set(key, { value, bytes: entryBytes });
    this.totalBytes += entryBytes;
  }

  clear(): void {
    this.map.clear();
    this.totalBytes = 0;
  }

  stats(): BoundedLruCacheStats {
    return {
      entries: this.map.size,
      bytes: this.totalBytes,
      maxEntries: this.maxEntries,
      maxBytes: this.maxBytes,
    };
  }
}

export const TOKEN_COUNT_CACHE_MAX_ENTRIES = 4_096;
export const TOKEN_COUNT_CACHE_MAX_BYTES = 4 * 1024 * 1024;

const tokenCountCache = new BoundedLruCache<number>({
  maxEntries: TOKEN_COUNT_CACHE_MAX_ENTRIES,
  maxBytes: TOKEN_COUNT_CACHE_MAX_BYTES,
});

type TokenEncoder = (text: string) => number[];
let activeEncoder: TokenEncoder = gptEncode;

/** Count tokens via `gpt-tokenizer` with a bounded LRU cache and char/4 fallback. */
export function countTokens(text: string): number {
  if (!text) return 0;
  const cached = tokenCountCache.get(text);
  if (cached !== undefined) return cached;

  let count: number;
  try {
    count = activeEncoder(text).length;
  } catch {
    return Math.ceil(text.length / 4);
  }

  tokenCountCache.set(text, count, 8);
  return count;
}

/** Clear the shared token-count cache (primarily for tests). */
export function clearTokenCountCache(): void {
  tokenCountCache.clear();
}

/** Inspect current size and byte usage of the shared token-count cache. */
export function getTokenCountCacheStats(): BoundedLruCacheStats {
  return tokenCountCache.stats();
}

/** Override the underlying encoder in unit tests; pass undefined to restore `gpt-tokenizer`. */
export function setTokenEncoderForTesting(encoder?: TokenEncoder): void {
  activeEncoder = encoder ?? gptEncode;
}
