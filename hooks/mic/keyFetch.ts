/** Resolve active BYOK Speech-to-Text configuration for Ask AI mic (no server key mint). */

import {
  clearByokCache,
  getByok,
  resolveSttConfig,
  type ResolvedSttConfig,
} from "@/lib/byok-local";

export async function fetchAskMicStt(): Promise<ResolvedSttConfig> {
  clearByokCache();
  const cfg = await getByok();
  return resolveSttConfig(cfg);
}
