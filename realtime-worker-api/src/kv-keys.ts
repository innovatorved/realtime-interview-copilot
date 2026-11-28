/**
 * Central registry of keys stored in the shared CONFIG_KV namespace.
 */

export const KV = {
  /** 5-minute throttle for lastActiveAt updates per user. */
  userActivity: (userId: string) => `activity:${userId}`,
} as const;

export const KV_TTL_SECONDS = {
  /** Matches the lastActiveAt update cadence. */
  userActivity: 5 * 60,
} as const;
