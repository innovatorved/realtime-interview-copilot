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
import { adminSetDbAdminsSchema, updateUserSchema } from "./schemas";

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
});
