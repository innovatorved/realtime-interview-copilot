/** Zod request schemas used by the admin endpoints. */

import { z } from "zod";
import {
  ANNOUNCEMENT_AUDIENCE,
  ANNOUNCEMENT_KIND,
  ANNOUNCEMENT_PLATFORM,
  ANNOUNCEMENT_SEVERITY,
  ANNOUNCEMENT_STATUS,
} from "./constants";

const safeIdSchema = z.string().min(1).max(128).regex(/^[a-zA-Z0-9_-]+$/);

export { safeIdSchema };

export const updateUserSchema = z.object({
  userId: safeIdSchema,
  isApproved: z.boolean().optional(),
  isBanned: z.boolean().optional(),
  banReason: z.string().max(500).optional(),
});

export const deleteUserSchema = z.object({ userId: safeIdSchema });

export const revokeSessionSchema = z.object({ sessionId: safeIdSchema });

export const revokeAllSessionsSchema = z.object({ userId: safeIdSchema });

export const bulkUserIdsSchema = z.object({
  userIds: z.array(safeIdSchema).min(1).max(100),
});

export const bulkApproveSchema = z.object({
  userIds: z.array(safeIdSchema).min(1).max(100),
  approve: z.boolean(),
});

export const bulkBanSchema = z.object({
  userIds: z.array(safeIdSchema).min(1).max(100),
  ban: z.boolean(),
  banReason: z.string().max(500).optional(),
});

export const liveSessionTerminateSchema = z.object({
  sessionId: safeIdSchema,
  reason: z.string().max(200).optional(),
  revokeAuthSessions: z.boolean().optional(),
});

/** Enforce http/https on CTA URLs so an admin (or compromised admin
 *  account) cannot ship a `javascript:` or `data:` URL into every user's
 *  UI as a clickable button. Zod's `.url()` alone happily accepts
 *  `javascript:alert(1)`. */
const safeHttpUrlSchema = z
  .string()
  .url()
  .max(500)
  .refine(
    (v) => {
      try {
        const u = new URL(v);
        return u.protocol === "https:" || u.protocol === "http:";
      } catch {
        return false;
      }
    },
    { message: "ctaUrl must use http or https" },
  );

const semverSchema = z
  .string()
  .max(32)
  .regex(/^v?\d+\.\d+\.\d+(-[a-zA-Z0-9.-]+)?$/, {
    message: "belowAppVersion must be a semver string like 0.24.1",
  });

export const announcementCreateSchema = z
  .object({
    kind: z.enum(ANNOUNCEMENT_KIND).default("banner"),
    severity: z.enum(ANNOUNCEMENT_SEVERITY).default("info"),
    title: z.string().max(200).nullable().optional(),
    body: z.string().min(1).max(4000),
    ctaLabel: z.string().max(80).nullable().optional(),
    ctaUrl: safeHttpUrlSchema.nullable().optional(),
    audience: z.enum(ANNOUNCEMENT_AUDIENCE).default("all"),
    targetUserIds: z.array(safeIdSchema).max(5000).nullable().optional(),
    status: z.enum(ANNOUNCEMENT_STATUS).default("active"),
    dismissable: z.boolean().default(true),
    belowAppVersion: semverSchema.nullable().optional(),
    targetPlatform: z.enum(ANNOUNCEMENT_PLATFORM).nullable().optional(),
    startsAt: z.string().datetime().nullable().optional(),
    expiresAt: z.string().datetime().nullable().optional(),
  })
  .refine(
    (v) =>
      v.audience !== "users" || (v.targetUserIds && v.targetUserIds.length > 0),
    { message: "audience='users' requires non-empty targetUserIds" },
  );

export const announcementUpdateSchema = z.object({
  id: safeIdSchema,
  kind: z.enum(ANNOUNCEMENT_KIND).optional(),
  severity: z.enum(ANNOUNCEMENT_SEVERITY).optional(),
  title: z.string().max(200).nullable().optional(),
  body: z.string().min(1).max(4000).optional(),
  ctaLabel: z.string().max(80).nullable().optional(),
  ctaUrl: safeHttpUrlSchema.nullable().optional(),
  audience: z.enum(ANNOUNCEMENT_AUDIENCE).optional(),
  targetUserIds: z.array(safeIdSchema).max(5000).nullable().optional(),
  status: z.enum(ANNOUNCEMENT_STATUS).optional(),
  dismissable: z.boolean().optional(),
  belowAppVersion: semverSchema.nullable().optional(),
  targetPlatform: z.enum(ANNOUNCEMENT_PLATFORM).nullable().optional(),
  startsAt: z.string().datetime().nullable().optional(),
  expiresAt: z.string().datetime().nullable().optional(),
});

export const announcementIdSchema = z.object({ id: safeIdSchema });

export const adminSetDbAdminsSchema = z.object({
  emails: z.array(z.string().email().max(254)).max(50),
});

export const adminSignupSettingsSchema = z.object({
  autoApproveSignups: z.boolean(),
});
