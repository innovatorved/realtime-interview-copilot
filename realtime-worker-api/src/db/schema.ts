import {
  index,
  integer,
  primaryKey,
  sqliteTable,
  text,
} from "drizzle-orm/sqlite-core";

export const user = sqliteTable(
  "user",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    email: text("email").notNull().unique(),
    emailVerified: integer("emailVerified", { mode: "boolean" }).notNull(),
    role: text("role").default("user"),
    isApproved: integer("isApproved", { mode: "boolean" }).default(false),
    isBanned: integer("isBanned", { mode: "boolean" }).default(false),
    banReason: text("banReason"),
    image: text("image"),
    lastActiveAt: integer("lastActiveAt", { mode: "timestamp" }),
    createdAt: integer("createdAt", { mode: "timestamp" }).notNull(),
    updatedAt: integer("updatedAt", { mode: "timestamp" }).notNull(),
  },
  (table) => [
    index("user_approved_idx").on(table.isApproved),
    index("user_banned_idx").on(table.isBanned),
    index("user_created_idx").on(table.createdAt),
    index("user_last_active_idx").on(table.lastActiveAt),
  ],
);

/** Matches production D1: columns `userId`, `body`, `createdAt` (legacy shape). */
export const savedNote = sqliteTable(
  "saved_note",
  {
    id: text("id").primaryKey(),
    userId: text("userId")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    content: text("body").notNull(),
    tag: text("tag").notNull().default("Copilot"),
    createdAt: integer("createdAt", { mode: "timestamp" }).notNull(),
  },
  (table) => [
    index("saved_note_user_created_idx").on(table.userId, table.createdAt),
    index("saved_note_user_tag_idx").on(table.userId, table.tag),
  ],
);

/** Per-user interview prep: notes, resume text, and job description (legacy singleton). */
export const userInterviewContext = sqliteTable("user_interview_context", {
  userId: text("userId")
    .primaryKey()
    .references(() => user.id, { onDelete: "cascade" }),
  interviewNotes: text("interviewNotes"),
  resumeText: text("resumeText"),
  resumeFileName: text("resumeFileName"),
  jobDescription: text("jobDescription"),
  updatedAt: integer("updatedAt", { mode: "timestamp" }).notNull(),
});

/** Cloud-synced multi-profile interview contexts per user. */
export const interviewProfile = sqliteTable(
  "interview_profile",
  {
    id: text("id").primaryKey(),
    userId: text("userId")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    company: text("company"),
    stage: text("stage"),
    interviewNotes: text("interviewNotes"),
    resumeText: text("resumeText"),
    resumeFileName: text("resumeFileName"),
    jobDescription: text("jobDescription"),
    supportingDocsJson: text("supportingDocsJson"),
    isActive: integer("isActive", { mode: "boolean" }).notNull().default(false),
    createdAt: integer("createdAt", { mode: "timestamp" }).notNull(),
    updatedAt: integer("updatedAt", { mode: "timestamp" }).notNull(),
  },
  (table) => [
    index("interview_profile_user_idx").on(table.userId),
    index("interview_profile_user_active_idx").on(table.userId, table.isActive),
    index("interview_profile_user_created_idx").on(
      table.userId,
      table.createdAt,
    ),
    index("interview_profile_user_updated_idx").on(
      table.userId,
      table.updatedAt,
    ),
  ],
);

export const session = sqliteTable(
  "session",
  {
    id: text("id").primaryKey(),
    expiresAt: integer("expiresAt", { mode: "timestamp" }).notNull(),
    token: text("token").notNull().unique(),
    createdAt: integer("createdAt", { mode: "timestamp" }).notNull(),
    updatedAt: integer("updatedAt", { mode: "timestamp" }).notNull(),
    ipAddress: text("ipAddress"),
    userAgent: text("userAgent"),
    userId: text("userId")
      .notNull()
      .references(() => user.id),
  },
  (table) => [
    index("session_user_idx").on(table.userId),
    index("session_expires_idx").on(table.expiresAt),
    index("session_updated_idx").on(table.updatedAt),
  ],
);

export const account = sqliteTable(
  "account",
  {
    id: text("id").primaryKey(),
    accountId: text("accountId").notNull(),
    providerId: text("providerId").notNull(),
    userId: text("userId")
      .notNull()
      .references(() => user.id),
    accessToken: text("accessToken"),
    refreshToken: text("refreshToken"),
    idToken: text("idToken"),
    accessTokenExpiresAt: integer("accessTokenExpiresAt", {
      mode: "timestamp",
    }),
    refreshTokenExpiresAt: integer("refreshTokenExpiresAt", {
      mode: "timestamp",
    }),
    scope: text("scope"),
    password: text("password"),
    createdAt: integer("createdAt", { mode: "timestamp" }).notNull(),
    updatedAt: integer("updatedAt", { mode: "timestamp" }).notNull(),
  },
  (table) => [index("account_user_id_idx").on(table.userId)],
);

export const verification = sqliteTable(
  "verification",
  {
    id: text("id").primaryKey(),
    identifier: text("identifier").notNull(),
    value: text("value").notNull(),
    expiresAt: integer("expiresAt", { mode: "timestamp" }).notNull(),
    createdAt: integer("createdAt", { mode: "timestamp" }),
    updatedAt: integer("updatedAt", { mode: "timestamp" }),
  },
  (table) => [
    index("verification_identifier_idx").on(table.identifier),
    index("verification_expires_at_idx").on(table.expiresAt),
  ],
);

export const adminConfig = sqliteTable("admin_config", {
  key: text("key").primaryKey(),
  value: text("value").notNull(),
  updatedAt: integer("updatedAt", { mode: "timestamp" }).notNull(),
});

/**
 * Per-user major usage event. One row is inserted each time an authenticated
 * user performs a major tracked action (completion, stt_session, ask_mic,
 * session_started, session_ended, terms_accepted). Product/UI events (mode
 * switches, note CRUD, exports, screen captures, etc.) go to PostHog instead.
 *
 *  - action:       major bucket e.g. "completion", "stt_session", "ask_mic",
 *                  "session_started", "session_ended", "terms_accepted".
 *  - flag:         sub-classification for completions (copilot / summarizer / raw).
 *  - model:        underlying LLM model actually used (when known).
 *  - promptChars / responseChars: approximate input/output size (char count,
 *                  cheap to compute on the worker — we do NOT store prompt
 *                  bodies for privacy reasons).
 *  - durationMs:   wall-clock time the worker spent servicing the request.
 *  - status:       "ok" | "error" | "rate_limited".
 *  - errorCode:    short machine-readable error tag (e.g. HTTP status) when
 *                  status != "ok".
 *  - ipAddress / userAgent: useful for abuse detection; never indexed so
 *                  they can be dropped later if desired.
 *  - metadata:     JSON stringified bag for extra fields (e.g. imageUsed).
 */
export const usageEvent = sqliteTable(
  "usage_event",
  {
    id: text("id").primaryKey(),
    userId: text("userId").references(() => user.id, { onDelete: "cascade" }),
    userEmail: text("userEmail"),
    action: text("action").notNull(),
    flag: text("flag"),
    model: text("model"),
    promptChars: integer("promptChars").default(0),
    responseChars: integer("responseChars").default(0),
    durationMs: integer("durationMs").default(0),
    status: text("status").notNull().default("ok"),
    errorCode: text("errorCode"),
    ipAddress: text("ipAddress"),
    userAgent: text("userAgent"),
    metadata: text("metadata"),
    createdAt: integer("createdAt", { mode: "timestamp" }).notNull(),
  },
  (table) => [
    index("usage_event_user_created_idx").on(table.userId, table.createdAt),
    index("usage_event_action_idx").on(table.action),
    index("usage_event_created_idx").on(table.createdAt),
    index("usage_event_status_idx").on(table.status),
    index("usage_event_action_created_idx").on(table.action, table.createdAt),
    index("usage_event_status_created_idx").on(table.status, table.createdAt),
  ],
);

/**
 * Hourly pre-aggregated usage rollup for system-wide admin summaries.
 * Empty `model`, `provider`, and `host` values are normalized to `""` so
 * SQLite's composite primary key enforces uniqueness (NULLs are distinct).
 */
export const usageEventRollup = sqliteTable(
  "usage_event_rollup",
  {
    bucketStart: integer("bucketStart", { mode: "timestamp" }).notNull(),
    action: text("action").notNull(),
    model: text("model").notNull().default(""),
    provider: text("provider").notNull().default(""),
    host: text("host").notNull().default(""),
    events: integer("events").notNull().default(0),
    errors: integer("errors").notNull().default(0),
    promptChars: integer("promptChars").notNull().default(0),
    responseChars: integer("responseChars").notNull().default(0),
    durationMs: integer("durationMs").notNull().default(0),
    audioSeconds: integer("audioSeconds").notNull().default(0),
  },
  (table) => [
    primaryKey({
      name: "usage_event_rollup_pk",
      columns: [
        table.bucketStart,
        table.action,
        table.model,
        table.provider,
        table.host,
      ],
    }),
  ],
);

/**
 * App announcements: admin-controlled banners and popups shown inside
 * the desktop app. Targeted to either everyone (`audience='all'`) or a
 * fixed list of user ids stored as JSON in `targetUserIds`.
 *
 *  - kind: 'banner' (top strip), 'popup' (modal), 'toast' (ephemeral).
 *  - severity: 'info' | 'success' | 'warning' | 'error' | 'announcement'.
 *  - status: only `'active'` rows are returned to the client. Admin can
 *    flip to 'paused' to hide without deleting and 'archived' to retire.
 *  - dismissable: when 0 the popup/banner has no close button. Use this
 *    sparingly — typically reserved for "service degraded" notices.
 *  - startsAt / expiresAt: the row is shown only when
 *    startsAt <= now <= expiresAt. NULL = unbounded on that side.
 */
export const appAnnouncement = sqliteTable(
  "app_announcement",
  {
    id: text("id").primaryKey(),
    kind: text("kind").notNull().default("banner"),
    severity: text("severity").notNull().default("info"),
    title: text("title"),
    body: text("body").notNull(),
    ctaLabel: text("ctaLabel"),
    ctaUrl: text("ctaUrl"),
    audience: text("audience").notNull().default("all"),
    targetUserIds: text("targetUserIds"),
    status: text("status").notNull().default("active"),
    dismissable: integer("dismissable").notNull().default(1),
    belowAppVersion: text("belowAppVersion"),
    targetPlatform: text("targetPlatform"),
    startsAt: integer("startsAt", { mode: "timestamp" }),
    expiresAt: integer("expiresAt", { mode: "timestamp" }),
    createdBy: text("createdBy"),
    createdAt: integer("createdAt", { mode: "timestamp" }).notNull(),
    updatedAt: integer("updatedAt", { mode: "timestamp" }).notNull(),
  },
  (table) => [
    index("app_announcement_status_idx").on(table.status),
    index("app_announcement_status_created_idx").on(
      table.status,
      table.createdAt,
    ),
    index("app_announcement_kind_idx").on(table.kind),
    index("app_announcement_audience_idx").on(table.audience),
    index("app_announcement_window_idx").on(table.startsAt, table.expiresAt),
  ],
);

/**
 * Per-user dismissal record. Used by the desktop app to remember that a
 * 'popup' announcement has already been seen so it isn't shown again on
 * the next session. Banners use ephemeral localStorage instead.
 */
export const appAnnouncementDismissal = sqliteTable(
  "app_announcement_dismissal",
  {
    announcementId: text("announcementId")
      .notNull()
      .references(() => appAnnouncement.id, { onDelete: "cascade" }),
    userId: text("userId")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    dismissedAt: integer("dismissedAt", { mode: "timestamp" }).notNull(),
  },
  (table) => [
    primaryKey({
      name: "app_announcement_dismissal_pk",
      columns: [table.announcementId, table.userId],
    }),
    index("app_announcement_dismissal_user_idx").on(table.userId),
  ],
);
