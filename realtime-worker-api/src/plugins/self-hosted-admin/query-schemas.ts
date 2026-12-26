/** Zod schemas for admin GET endpoint query parameters. */

import { z } from "zod";
import {
  ANNOUNCEMENT_KIND,
  ANNOUNCEMENT_STATUS,
  IMPORTANT_EVENT_ACTIONS,
  MAX_LIMIT,
} from "./constants";
import { safeIdSchema } from "./schemas";

const paginationQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(MAX_LIMIT).optional(),
  offset: z.coerce.number().int().min(0).optional(),
  q: z.string().max(120).optional(),
});

const usageWindowQuerySchema = z
  .enum(["1h", "24h", "7d", "30d", "90d"])
  .optional();

export const requiredUserIdQuerySchema = z.object({
  userId: safeIdSchema,
});

export const requiredIdQuerySchema = z.object({
  id: safeIdSchema,
});

export const listUsersQuerySchema = paginationQuerySchema.extend({
  filter: z.enum(["pending", "banned", "approved"]).optional(),
});

export const listSessionsQuerySchema = paginationQuerySchema;

const auditWindowQuerySchema = z
  .enum(["24h", "7d", "30d", "90d", "all"])
  .optional();

export const auditLogsQuerySchema = paginationQuerySchema.extend({
  eventType: z.string().max(64).optional(),
  userId: safeIdSchema.optional(),
  window: auditWindowQuerySchema,
  cursor: z.string().max(128).optional(),
});

export const activityQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(MAX_LIMIT).optional(),
});

export const posthogInsightsQuerySchema = z.object({
  window: z.enum(["24h", "7d", "30d"]).optional(),
});

export const usageSummaryQuerySchema = z.object({
  window: usageWindowQuerySchema,
});

export const usageByUserQuerySchema = paginationQuerySchema.extend({
  window: usageWindowQuerySchema,
});

export const usageUserDetailQuerySchema = z.object({
  userId: safeIdSchema,
  window: usageWindowQuerySchema,
});

export const usageEventsQuerySchema = paginationQuerySchema.extend({
  userId: safeIdSchema.optional(),
  action: z
    .string()
    .regex(/^[a-z_]{1,40}$/)
    .optional(),
  status: z
    .string()
    .regex(/^[a-z_]{1,20}$/)
    .optional(),
});

export const usageTimeseriesQuerySchema = z.object({
  window: usageWindowQuerySchema,
  userId: safeIdSchema.optional(),
});

export const announcementsListQuerySchema = paginationQuerySchema.extend({
  status: z.enum(ANNOUNCEMENT_STATUS).optional(),
  kind: z.enum(ANNOUNCEMENT_KIND).optional(),
});

const parseableDateSchema = z
  .string()
  .refine((v) => Number.isFinite(Date.parse(v)), { message: "Invalid date" });

export const importantEventsQuerySchema = paginationQuerySchema.extend({
  userId: safeIdSchema.optional(),
  status: z
    .string()
    .regex(/^[a-z_]{1,20}$/)
    .optional(),
  sessionId: safeIdSchema.optional(),
  start: parseableDateSchema.optional(),
  end: parseableDateSchema.optional(),
  sort: z.enum(["asc", "desc"]).optional(),
  actions: z.string().max(2000).optional(),
});

/** Split comma-separated actions and keep only allow-listed values. */
export function resolveImportantEventActions(
  raw: string | undefined,
): string[] {
  const actionsRaw = (raw ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  return actionsRaw.length > 0
    ? actionsRaw.filter((a) =>
        (IMPORTANT_EVENT_ACTIONS as readonly string[]).includes(a),
      )
    : [...IMPORTANT_EVENT_ACTIONS];
}
