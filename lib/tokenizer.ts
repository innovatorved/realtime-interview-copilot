/**
 * Shared lazy loader for `gpt-tokenizer`.
 *
 * Keeps the ~2 MB BPE vocabulary tables out of the initial client bundle by
 * dynamically importing `gpt-tokenizer` on first AI request and caching the
 * resolved `encode` function for all subsequent calls.
 */

export type TokenizerEncode = (text: string) => number[];
type TokenizerImporter = () => Promise<{ encode: TokenizerEncode }>;

const defaultImporter: TokenizerImporter = () => import("gpt-tokenizer");

let activeImporter: TokenizerImporter = defaultImporter;
let cachedEncode: TokenizerEncode | null = null;
let loadPromise: Promise<TokenizerEncode | null> | null = null;

/**
 * Lazily load and cache `gpt-tokenizer`'s `encode` function.
 * Returns `null` if the dynamic chunk fails to load so callers can fall back
 * to character-based estimation (`Math.ceil(text.length / 4)`).
 */
export function loadTokenizer(): Promise<TokenizerEncode | null> {
  if (cachedEncode) return Promise.resolve(cachedEncode);
  if (!loadPromise) {
    loadPromise = activeImporter()
      .then((mod) => {
        cachedEncode = mod.encode;
        return cachedEncode;
      })
      .catch(() => {
        // Clear the failed promise so a later request can retry loading.
        loadPromise = null;
        return null;
      });
  }
  return loadPromise;
}

/** Return the cached `encode` function if already loaded, or `null`. */
export function getLoadedTokenizer(): TokenizerEncode | null {
  return cachedEncode;
}

/** Test-only hook to reset cached tokenizer state or inject a custom importer. */
export function resetTokenizerForTesting(importer?: TokenizerImporter): void {
  cachedEncode = null;
  loadPromise = null;
  activeImporter = importer ?? defaultImporter;
}
