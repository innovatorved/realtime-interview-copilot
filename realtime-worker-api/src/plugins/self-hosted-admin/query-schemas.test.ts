import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { APIError } from "better-auth/api";
import { parseAdminQuery } from "./helpers";
import {
  importantEventsQuerySchema,
  listUsersQuerySchema,
  requiredUserIdQuerySchema,
  resolveImportantEventActions,
  usageSummaryQuerySchema,
} from "./query-schemas";
import {
  adminSetDbAdminsSchema,
  adminSignupSettingsSchema,
  announcementCreateSchema,
  announcementUpdateSchema,
  updateUserSchema,
} from "./schemas";
import { isVersionBelow, normalizePlatform } from "../../routes/announcements";

describe("admin query schemas", () => {
  it("parses list-users pagination and filter", () => {
    const url = new URL("http://localhost/list-users?limit=10&filter=pending");
    const q = parseAdminQuery(url, listUsersQuerySchema, ["limit", "offset", "q", "filter"]);
    assert.equal(q.limit, 10);
    assert.equal(q.filter, "pending");
  });

  it("rejects invalid userId", () => {
    const url = new URL("http://localhost/get-user?userId=bad/id");
    assert.throws(
      () => parseAdminQuery(url, requiredUserIdQuerySchema, ["userId"]),
      (err: unknown) => err instanceof APIError && err.status === "BAD_REQUEST",
    );
  });

  it("parses usage window", () => {
    const url = new URL("http://localhost/usage/summary?window=7d");
    const q = parseAdminQuery(url, usageSummaryQuerySchema, ["window"]);
    assert.equal(q.window, "7d");
  });

  it("filters important event actions to allow-list", () => {
    const actions = resolveImportantEventActions("completion,invalid_action");
    assert.ok(actions.includes("completion"));
    assert.ok(!actions.includes("invalid_action"));
  });

  it("rejects invalid important-events sort", () => {
    const url = new URL("http://localhost/important-events?sort=sideways");
    assert.throws(() =>
      parseAdminQuery(url, importantEventsQuerySchema, [
        "limit",
        "offset",
        "userId",
        "status",
        "sessionId",
        "q",
        "start",
        "end",
        "sort",
        "actions",
      ]),
    );
  });
});

describe("admin body schemas", () => {
  it("validates updateUserSchema", () => {
    assert.equal(
      updateUserSchema.safeParse({ userId: "user_1", isApproved: true }).success,
      true,
    );
    assert.equal(
      updateUserSchema.safeParse({ userId: "bad/id", isApproved: true }).success,
      false,
    );
  });

  it("validates adminSetDbAdminsSchema emails", () => {
    assert.equal(
      adminSetDbAdminsSchema.safeParse({ emails: ["ops@example.com"] }).success,
      true,
    );
    assert.equal(
      adminSetDbAdminsSchema.safeParse({ emails: ["not-an-email"] }).success,
      false,
    );
  });

  it("validates announcementCreateSchema and announcementUpdateSchema for all-users banners", () => {
    assert.equal(
      announcementCreateSchema.safeParse({
        kind: "banner",
        severity: "announcement",
        title: "New version available",
        body: "Update to the latest release.",
        ctaLabel: "Download",
        ctaUrl: "https://github.com/innovatorved/realtime-interview-copilot/releases/latest",
        audience: "all",
        targetUserIds: null,
        status: "active",
        dismissable: true,
        startsAt: null,
        expiresAt: null,
      }).success,
      true,
    );
    assert.equal(
      announcementCreateSchema.safeParse({
        body: "Targeted notice",
        audience: "users",
        targetUserIds: null,
      }).success,
      false,
    );
    assert.equal(
      announcementUpdateSchema.safeParse({
        id: "ann_1",
        audience: "all",
        targetUserIds: null,
        belowAppVersion: "0.24.1",
      }).success,
      true,
    );
    assert.equal(
      announcementCreateSchema.safeParse({
        body: "Bad version",
        belowAppVersion: "latest",
      }).success,
      false,
    );
  });

  it("compares semver versions in isVersionBelow", () => {
    assert.equal(isVersionBelow("0.24.0", "0.24.1"), true);
    assert.equal(isVersionBelow("0.23.9", "0.24.1"), true);
    assert.equal(isVersionBelow("0.24.1", "0.24.1"), false);
    assert.equal(isVersionBelow("v0.24.1", "0.24.1"), false);
    assert.equal(isVersionBelow("0.25.0", "0.24.1"), false);
    assert.equal(isVersionBelow("1.0.0", "0.24.1"), false);
  });

  it("normalizes platform strings", () => {
    assert.equal(normalizePlatform("darwin"), "macos");
    assert.equal(normalizePlatform("macOS"), "macos");
    assert.equal(normalizePlatform("win32"), "windows");
    assert.equal(normalizePlatform("Windows"), "windows");
    assert.equal(normalizePlatform("linux"), null);
  });

  it("validates adminSignupSettingsSchema", () => {
    assert.equal(
      adminSignupSettingsSchema.safeParse({ autoApproveSignups: true }).success,
      true,
    );
    assert.equal(
      adminSignupSettingsSchema.safeParse({ autoApproveSignups: false }).success,
      true,
    );
    assert.equal(
      adminSignupSettingsSchema.safeParse({ autoApproveSignups: "yes" }).success,
      false,
    );
  });
});
