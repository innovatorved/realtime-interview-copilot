import assert from "node:assert/strict";
import test from "node:test";
import type { Env } from "../env";
import {
  capturePostHogAuditEvent,
  countPostHogAuditEvents,
  escapeHogQLLike,
  escapeHogQLString,
  POSTHOG_AUDIT_EVENT_NAME,
  queryPostHogAuditEvents,
  queryPostHogInsights,
} from "./posthog-audit";

function makeEnv(overrides: Partial<Env> = {}): Env {
  return {
    BETTER_AUTH_SECRET: "test-secret",
    BETTER_AUTH_URL: "https://realtime-worker-api-prod.vedgupta.in",
    DB: {} as D1Database,
    POSTHOG_API_KEY: "phc_test_key",
    POSTHOG_HOST: "https://eu.i.posthog.com",
    POSTHOG_PERSONAL_API_KEY: "phx_test_personal_key",
    POSTHOG_PROJECT_ID: "114678",
    POSTHOG_QUERY_HOST: "https://eu.posthog.com",
    ...overrides,
  };
}

test("escapeHogQLString and escapeHogQLLike sanitize quotes, backslashes, wildcards, and control chars", () => {
  assert.equal(escapeHogQLString("a'b\\c\n\r"), "a\\'b\\\\c");
  assert.equal(escapeHogQLLike("50%_admin'\\"), "50\\%\\_admin\\'\\\\");
});

test("capturePostHogAuditEvent sends structured audit_event payload to PostHog /capture/", async () => {
  let capturedUrl = "";
  let capturedBody: Record<string, unknown> | null = null;

  const mockFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    capturedUrl = String(input);
    capturedBody = JSON.parse(String(init?.body ?? "{}")) as Record<
      string,
      unknown
    >;
    return new Response(JSON.stringify({ status: 1 }), { status: 200 });
  }) as typeof fetch;

  const ok = await capturePostHogAuditEvent(
    makeEnv(),
    {
      eventType: "user_approved",
      userId: "u_123",
      userEmail: "alice@example.com",
      ipAddress: "1.2.3.4",
      userAgent: "Mozilla/5.0",
      metadata: { by: "admin@vedgupta.in" },
    },
    mockFetch,
  );

  assert.equal(ok, true);
  assert.equal(capturedUrl, "https://eu.i.posthog.com/capture/");
  assert.ok(capturedBody !== null);
  const body = capturedBody as Record<string, unknown>;
  assert.equal(body.api_key, "phc_test_key");
  assert.equal(body.event, POSTHOG_AUDIT_EVENT_NAME);
  assert.equal(body.distinct_id, "u_123");
  const props = body.properties as Record<string, unknown>;
  assert.equal(props.$process_person_profile, false);
  assert.equal(props.event_type, "user_approved");
  assert.equal(props.user_id, "u_123");
  assert.equal(props.user_email, "alice@example.com");
  assert.equal(props.ip_address, "1.2.3.4");
  assert.equal(props.metadata, JSON.stringify({ by: "admin@vedgupta.in" }));
});

test("capturePostHogAuditEvent no-ops gracefully when POSTHOG_API_KEY is missing", async () => {
  let called = false;
  const mockFetch = (async () => {
    called = true;
    return new Response("ok", { status: 200 });
  }) as typeof fetch;

  const ok = await capturePostHogAuditEvent(
    makeEnv({ POSTHOG_API_KEY: undefined }),
    { eventType: "admin_action" },
    mockFetch,
  );
  assert.equal(ok, false);
  assert.equal(called, false);
});

test("queryPostHogAuditEvents returns configured: false when personal API key is missing", async () => {
  const res = await queryPostHogAuditEvents(
    makeEnv({ POSTHOG_PERSONAL_API_KEY: undefined }),
    { limit: 25 },
  );
  assert.equal(res.configured, false);
  assert.equal(res.source, "posthog");
  assert.deepEqual(res.events, []);
  assert.equal(res.total, 0);
  assert.equal(res.hasMore, false);
  assert.equal(res.nextCursor, null);
  assert.ok(res.error?.includes("POSTHOG_PERSONAL_API_KEY"));
});

test("queryPostHogAuditEvents uses keyset cursor pagination (no OFFSET) and maps rows cleanly", async () => {
  const queries: string[] = [];
  let authHeader = "";

  const mockFetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    authHeader =
      (init?.headers as Record<string, string> | undefined)?.Authorization ??
      "";
    const body = JSON.parse(String(init?.body ?? "{}")) as {
      query: { query: string };
    };
    queries.push(body.query.query);
    if (body.query.query.startsWith("SELECT count()")) {
      return new Response(JSON.stringify({ results: [[42]] }), { status: 200 });
    }
    return new Response(
      JSON.stringify({
        results: [
          [
            "aud_1",
            "user_approved",
            "u_1",
            "alice@example.com",
            "10.0.0.1",
            "Chrome",
            '{"by":"admin@vedgupta.in"}',
            "2026-12-01T03:00:00.000Z",
            "ph-uuid-1",
          ],
          [
            "aud_2",
            "user_approved",
            "u_1",
            "alice@example.com",
            "10.0.0.1",
            "Chrome",
            null,
            "2026-12-01T02:00:00.000Z",
            "ph-uuid-2",
          ],
        ],
      }),
      { status: 200 },
    );
  }) as typeof fetch;

  const res = await queryPostHogAuditEvents(
    makeEnv(),
    {
      limit: 1,
      cursor: "2026-12-01T04:00:00.000Z|ph-uuid-0",
      eventType: "user_approved",
      userId: "u_1",
      q: "alice",
      window: "7d",
    },
    mockFetch,
  );

  assert.equal(authHeader, "Bearer phx_test_personal_key");
  assert.equal(res.configured, true);
  assert.equal(res.source, "posthog");
  assert.equal(res.total, 42);
  assert.equal(res.hasMore, true);
  assert.equal(res.nextCursor, "2026-12-01T03:00:00.000Z|ph-uuid-1");
  assert.equal(res.events.length, 1);
  assert.deepEqual(res.events[0], {
    id: "aud_1",
    eventType: "user_approved",
    userId: "u_1",
    userEmail: "alice@example.com",
    ipAddress: "10.0.0.1",
    userAgent: "Chrome",
    metadata: '{"by":"admin@vedgupta.in"}',
    createdAt: "2026-12-01T03:00:00.000Z",
  });
  assert.equal(queries.length, 2);
  assert.ok(queries[0].includes("INTERVAL 7 DAY"));
  assert.ok(
    queries[0].includes("parseDateTimeBestEffort('2026-12-01T04:00:00.000Z')"),
  );
  assert.ok(queries[0].includes("toString(uuid) < 'ph-uuid-0'"));
  assert.ok(queries[0].includes("LIMIT 2"));
  assert.ok(!queries[0].includes("OFFSET"));
});

test("countPostHogAuditEvents returns integer count or 0 when unconfigured", async () => {
  assert.equal(
    await countPostHogAuditEvents(makeEnv({ POSTHOG_PERSONAL_API_KEY: "" })),
    0,
  );

  const mockFetch = (async () =>
    new Response(JSON.stringify({ results: [[19]] }), {
      status: 200,
    })) as typeof fetch;
  assert.equal(await countPostHogAuditEvents(makeEnv(), 30, mockFetch), 19);
});

test("queryPostHogInsights aggregates DAU/WAU, versions, top events, and exceptions from HogQL", async () => {
  const mockFetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body ?? "{}")) as {
      query: { query: string };
    };
    const q = body.query.query;
    if (q.includes("dau24h")) {
      return new Response(
        JSON.stringify({
          results: [[12, 34, 88, 210, 2, 450, 20, 14, 10, 9, 8, 7, 6]],
        }),
        { status: 200 },
      );
    }
    if (q.includes("byok_connection_tested")) {
      return new Response(
        JSON.stringify({ results: [["groq", 15, 13, 2, 420]] }),
        { status: 200 },
      );
    }
    if (q.includes("event = '$ai_generation'")) {
      return new Response(
        JSON.stringify({ results: [["groq", "llama-3.3-70b", 12, 1, 1.45]] }),
        { status: 200 },
      );
    }
    if (q.includes("event = 'app_opened'")) {
      return new Response(
        JSON.stringify({ results: [["0.25.0", "darwin", 15, 42]] }),
        { status: 200 },
      );
    }
    if (q.includes("GROUP BY event")) {
      return new Response(
        JSON.stringify({
          results: [
            ["app_opened", 88, 34],
            ["audit_event", 19, 10],
          ],
        }),
        { status: 200 },
      );
    }
    return new Response(
      JSON.stringify({
        results: [
          ["2026-12-01T04:00:00Z", "u_9", "TypeError: foo", "0.25.0", "darwin"],
        ],
      }),
      { status: 200 },
    );
  }) as typeof fetch;

  const res = await queryPostHogInsights(makeEnv(), "7d", mockFetch);
  assert.equal(res.configured, true);
  assert.equal(res.window, "7d");
  assert.equal(res.projectUrl, "https://eu.posthog.com/project/114678");
  assert.deepEqual(res.summary, {
    dau24h: 12,
    wau7d: 34,
    appOpens: 88,
    aiGenerations: 210,
    exceptions: 2,
    totalEvents: 450,
    activeAppUsers: 20,
    usersWithLlmKey: 14,
    usersWithSttKey: 10,
  });
  assert.deepEqual(res.funnel, {
    opened: 20,
    keySaved: 9,
    connectionTested: 8,
    usedFeature: 7,
    completed: 6,
  });
  assert.equal(res.connectionTests[0]?.provider, "groq");
  assert.equal(res.connectionTests[0]?.passed, 13);
  assert.equal(res.aiObservability[0]?.model, "llama-3.3-70b");
  assert.equal(res.versions[0]?.version, "0.25.0");
  assert.equal(res.topEvents[0]?.event, "app_opened");
  assert.equal(res.recentExceptions[0]?.message, "TypeError: foo");
});
