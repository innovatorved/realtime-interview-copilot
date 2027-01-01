import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { describe, it } from "node:test";
import { getTrustedOrigins } from "./auth";
import type { Env } from "./env";
import worker from "./index";
import { renderMarkdownToHtml } from "./lib/markdown-to-html";
import { authErrorResponse } from "./middleware/auth";
import { handleOptions, withCors } from "./middleware/cors";
import { csrfCheck } from "./middleware/csrf";
import {
  CLIENT_TRACKED_ACTIONS,
  IMPORTANT_EVENT_ACTIONS,
} from "./plugins/self-hosted-admin/constants";
import {
  handleDesktopSsoComplete,
  handleDesktopSsoExchange,
  handleDesktopSsoStart,
  renderHtml,
  resolveDesktopSsoCallbackUrl,
} from "./routes/sso-desktop";

function toBase64Url(buf: Buffer): string {
  return buf
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

function sha256Base64Url(input: string): string {
  return toBase64Url(createHash("sha256").update(input).digest());
}

function createVerificationD1(): { sqlite: DatabaseSync; d1: D1Database } {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec(`
    CREATE TABLE verification (
      id TEXT PRIMARY KEY,
      identifier TEXT NOT NULL,
      value TEXT NOT NULL,
      expiresAt INTEGER NOT NULL,
      createdAt INTEGER,
      updatedAt INTEGER
    );
  `);

  const wrapStmt = (sqlStr: string, boundArgs: unknown[] = []) => {
    const params = boundArgs.map((v) => (v === undefined ? null : v)) as (
      | string
      | number
      | bigint
      | Uint8Array
      | null
    )[];
    return {
      bind(...args: unknown[]) {
        return wrapStmt(sqlStr, args);
      },
      async first<T = Record<string, unknown>>(
        col?: string,
      ): Promise<T | null> {
        const row = sqlite.prepare(sqlStr).get(...params) as
          | Record<string, unknown>
          | undefined;
        if (!row) return null;
        if (col) return (row[col] as T) ?? null;
        return row as T;
      },
      async all<T = Record<string, unknown>>() {
        const results = sqlite.prepare(sqlStr).all(...params) as T[];
        return { results, success: true, meta: {} };
      },
      async raw<T = unknown[]>(): Promise<T[]> {
        const rows = sqlite.prepare(sqlStr).all(...params) as Record<
          string,
          unknown
        >[];
        return rows.map((r) => Object.values(r) as unknown as T);
      },
      async run() {
        const info = sqlite.prepare(sqlStr).run(...params);
        return {
          results: [],
          success: true,
          meta: { changes: Number(info.changes ?? 0) },
        };
      },
    };
  };

  const d1 = {
    prepare(sqlStr: string) {
      return wrapStmt(sqlStr);
    },
    async batch(stmts: ReturnType<typeof wrapStmt>[]) {
      const out = [];
      for (const s of stmts) out.push(await s.all());
      return out;
    },
    async exec(sqlStr: string) {
      sqlite.exec(sqlStr);
      return { count: 1, duration: 0 };
    },
  } as unknown as D1Database;

  return { sqlite, d1 };
}

describe("renderMarkdownToHtml", () => {
  it("renders markdown links with href=$2 (URL) and label=$1", () => {
    const html = renderMarkdownToHtml(
      "Visit [Docs](https://example.com/docs) now",
    );
    assert.equal(
      html,
      '<p>Visit <a href="https://example.com/docs" rel="noopener noreferrer nofollow">Docs</a> now</p>',
    );
  });
});

describe("csrfCheck & withCors", () => {
  it("enforces X-Requested-With on root /completion and /deepgram aliases", () => {
    const reqNoHeader = new Request(
      "https://realtime-worker-api-prod.vedgupta.in/completion",
      {
        method: "POST",
        headers: { Origin: "https://copilot.vedgupta.in" },
      },
    );
    assert.equal(csrfCheck(reqNoHeader), "missing_client_header");

    const reqWithHeader = new Request(
      "https://realtime-worker-api-prod.vedgupta.in/completion",
      {
        method: "POST",
        headers: {
          Origin: "https://copilot.vedgupta.in",
          "X-Requested-With": "RIC-Desktop",
        },
      },
    );
    assert.equal(csrfCheck(reqWithHeader), null);

    const dgNoHeader = new Request(
      "https://realtime-worker-api-prod.vedgupta.in/deepgram",
      {
        method: "POST",
        headers: { Origin: "null" },
      },
    );
    assert.equal(csrfCheck(dgNoHeader), "missing_client_header");
  });

  it("never reflects Origin: null in Access-Control-Allow-Origin", () => {
    const nullOriginReq = new Request(
      "https://realtime-worker-api-prod.vedgupta.in/api/health",
      {
        method: "GET",
        headers: { Origin: "null" },
      },
    );
    const res = withCors(new Response("ok"), nullOriginReq);
    assert.notEqual(res.headers.get("Access-Control-Allow-Origin"), "null");
    assert.equal(
      res.headers.get("Access-Control-Allow-Origin"),
      "https://copilot.vedgupta.in",
    );
  });

  it("excludes localhost origins in production and preserves desktop origins", async () => {
    const prodBaseUrl = "https://realtime-worker-api-prod.vedgupta.in";
    const prodEnv = {
      BETTER_AUTH_URL: prodBaseUrl,
      BETTER_AUTH_SECRET: "test-secret",
    } as Env;
    const ctx = {
      waitUntil() {},
      passThroughOnException() {},
    } as unknown as ExecutionContext;

    const prodOrigins = getTrustedOrigins(prodEnv);
    assert.equal(prodOrigins.has("http://localhost:3000"), false);
    assert.equal(prodOrigins.has("http://localhost:3001"), false);
    assert.equal(prodOrigins.has("file://"), true);
    assert.equal(prodOrigins.has("realtime-copilot://"), true);
    assert.equal(prodOrigins.has("https://copilot.vedgupta.in"), true);

    // Non-true flag values and spoofed/malformed URLs must stay fail-closed
    for (const nonDevEnv of [
      { BETTER_AUTH_URL: prodBaseUrl, ALLOW_LOCAL_DEV_ORIGINS: "false" },
      { BETTER_AUTH_URL: prodBaseUrl, ALLOW_LOCAL_DEV_ORIGINS: "1" },
      { BETTER_AUTH_URL: "https://localhost.evil.com" },
      { BETTER_AUTH_URL: "not-a-valid-url" },
    ]) {
      const origins = getTrustedOrigins(nonDevEnv);
      assert.equal(origins.has("http://localhost:3000"), false);
      assert.equal(origins.has("http://localhost:3001"), false);
    }

    for (const localOrigin of [
      "http://localhost:3000",
      "http://localhost:3001",
    ]) {
      const optRes = await worker.fetch(
        new Request(`${prodBaseUrl}/api/auth/self-hosted-admin/update-user`, {
          method: "OPTIONS",
          headers: {
            Origin: localOrigin,
            "Access-Control-Request-Method": "POST",
          },
        }),
        prodEnv,
        ctx,
      );
      assert.equal(
        optRes.headers.get("Access-Control-Allow-Origin"),
        "https://copilot.vedgupta.in",
      );

      const getRes = await worker.fetch(
        new Request(`${prodBaseUrl}/api/health`, {
          method: "GET",
          headers: { Origin: localOrigin },
        }),
        prodEnv,
        ctx,
      );
      assert.equal(
        getRes.headers.get("Access-Control-Allow-Origin"),
        "https://copilot.vedgupta.in",
      );

      const postRes = await worker.fetch(
        new Request(`${prodBaseUrl}/api/auth/self-hosted-admin/update-user`, {
          method: "POST",
          headers: {
            Origin: localOrigin,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ userId: "probe", isApproved: true }),
        }),
        prodEnv,
        ctx,
      );
      assert.equal(postRes.status, 403);
      assert.equal(
        postRes.headers.get("Access-Control-Allow-Origin"),
        "https://copilot.vedgupta.in",
      );
      const body = (await postRes.json()) as { error: string };
      assert.equal(body.error, "Forbidden origin");
    }
  });

  it("allows localhost:3000 and localhost:3001 when ALLOW_LOCAL_DEV_ORIGINS is true or BETTER_AUTH_URL is loopback", () => {
    const devEnvs = [
      {
        BETTER_AUTH_URL: "https://realtime-worker-api-prod.vedgupta.in",
        ALLOW_LOCAL_DEV_ORIGINS: "true",
      },
      { BETTER_AUTH_URL: "http://localhost:8787" },
      { BETTER_AUTH_URL: "http://127.0.0.1:8787" },
    ];

    for (const devEnv of devEnvs) {
      const origins = getTrustedOrigins(devEnv);
      assert.equal(origins.has("http://localhost:3000"), true);
      assert.equal(origins.has("http://localhost:3001"), true);
      assert.equal(origins.has("http://localhost:3002"), false);

      for (const localOrigin of [
        "http://localhost:3000",
        "http://localhost:3001",
      ]) {
        const optReq = new Request("http://localhost:8787/api/health", {
          method: "OPTIONS",
          headers: { Origin: localOrigin },
        });
        assert.equal(
          handleOptions(optReq, devEnv).headers.get(
            "Access-Control-Allow-Origin",
          ),
          localOrigin,
        );

        const getReq = new Request("http://localhost:8787/api/health", {
          method: "GET",
          headers: { Origin: localOrigin },
        });
        assert.equal(
          withCors(new Response("ok"), getReq, devEnv).headers.get(
            "Access-Control-Allow-Origin",
          ),
          localOrigin,
        );

        const adminPostReq = new Request(
          "http://localhost:8787/api/auth/self-hosted-admin/update-user",
          {
            method: "POST",
            headers: { Origin: localOrigin },
          },
        );
        assert.equal(csrfCheck(adminPostReq, devEnv), null);
      }

      const untrustedLocalPortReq = new Request(
        "http://localhost:8787/api/auth/self-hosted-admin/update-user",
        {
          method: "POST",
          headers: { Origin: "http://localhost:3002" },
        },
      );
      assert.equal(
        csrfCheck(untrustedLocalPortReq, devEnv),
        "forbidden_origin",
      );
    }
  });
});

describe("CLIENT_TRACKED_ACTIONS & IMPORTANT_EVENT_ACTIONS", () => {
  it("includes every client-tracked action in IMPORTANT_EVENT_ACTIONS without duplication", () => {
    for (const action of CLIENT_TRACKED_ACTIONS) {
      assert.ok(
        (IMPORTANT_EVENT_ACTIONS as readonly string[]).includes(action),
        `Expected IMPORTANT_EVENT_ACTIONS to include ${action}`,
      );
    }
    const uniqueCount = new Set(IMPORTANT_EVENT_ACTIONS).size;
    assert.equal(uniqueCount, IMPORTANT_EVENT_ACTIONS.length);
  });
});

describe("sso-desktop security hardening & banned user handling", () => {
  it("escapes error_description in handleDesktopSsoComplete to prevent reflected XSS", async () => {
    const req = new Request(
      "https://realtime-worker-api-prod.vedgupta.in/api/sso/desktop/complete?error=access_denied&error_description=%3Cscript%3Ealert(document.domain)%3C%2Fscript%3E",
    );
    const res = await handleDesktopSsoComplete(req, {} as Env);
    assert.equal(res.status, 400);
    const html = await res.text();
    assert.ok(!html.includes("<script>alert(document.domain)</script>"));
    assert.ok(
      html.includes("&lt;script&gt;alert(document.domain)&lt;/script&gt;"),
    );
  });

  it("escapes title in renderHtml", async () => {
    const res = renderHtml(
      '</title><script>alert("xss")</script>',
      "<p>Body</p>",
      403,
    );
    assert.equal(res.status, 403);
    const html = await res.text();
    assert.ok(!html.includes('</title><script>alert("xss")</script>'));
    assert.ok(
      html.includes(
        "&lt;/title&gt;&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;",
      ),
    );
  });

  it("validates webCallback against allowed web origins in resolveDesktopSsoCallbackUrl", () => {
    const baseURL = "https://realtime-worker-api-prod.vedgupta.in";
    assert.equal(
      resolveDesktopSsoCallbackUrl(
        "web",
        "https://admin.copilot.vedgupta.in/dashboard",
        baseURL,
      ),
      "https://admin.copilot.vedgupta.in/dashboard",
    );
    assert.equal(
      resolveDesktopSsoCallbackUrl(
        "web",
        "https://evil.example.com/steal",
        baseURL,
      ),
      `${baseURL}/api/sso/desktop/complete`,
    );
    assert.equal(
      resolveDesktopSsoCallbackUrl("web", "javascript:alert(1)", baseURL),
      `${baseURL}/api/sso/desktop/complete`,
    );
    assert.equal(
      resolveDesktopSsoCallbackUrl(
        null,
        "https://admin.copilot.vedgupta.in/dashboard",
        baseURL,
      ),
      `${baseURL}/api/sso/desktop/complete`,
    );

    // Localhost web callbacks are rejected in production by default
    assert.equal(
      resolveDesktopSsoCallbackUrl(
        "web",
        "http://localhost:3000/callback",
        baseURL,
      ),
      `${baseURL}/api/sso/desktop/complete`,
    );
    assert.equal(
      resolveDesktopSsoCallbackUrl(
        "web",
        "http://localhost:3001/callback",
        baseURL,
      ),
      `${baseURL}/api/sso/desktop/complete`,
    );

    // Localhost web callbacks are allowed when ALLOW_LOCAL_DEV_ORIGINS="true"
    assert.equal(
      resolveDesktopSsoCallbackUrl(
        "web",
        "http://localhost:3000/callback",
        baseURL,
        null,
        { ALLOW_LOCAL_DEV_ORIGINS: "true" },
      ),
      "http://localhost:3000/callback",
    );
    assert.equal(
      resolveDesktopSsoCallbackUrl(
        "web",
        "http://localhost:3001/callback",
        baseURL,
        null,
        { ALLOW_LOCAL_DEV_ORIGINS: "true" },
      ),
      "http://localhost:3001/callback",
    );

    // Localhost web callbacks are allowed when baseURL is loopback
    assert.equal(
      resolveDesktopSsoCallbackUrl(
        "web",
        "http://localhost:3000/callback",
        "http://localhost:8787",
      ),
      "http://localhost:3000/callback",
    );
    assert.equal(
      resolveDesktopSsoCallbackUrl(
        "web",
        "http://localhost:3001/callback",
        "http://127.0.0.1:8787",
      ),
      "http://localhost:3001/callback",
    );
  });

  it("returns 403 BANNED_USER from authErrorResponse('banned')", async () => {
    const res = authErrorResponse("banned");
    assert.equal(res.status, 403);
    const body = (await res.json()) as { error: string; code: string };
    assert.equal(body.code, "BANNED_USER");
    assert.equal(body.error, "Account suspended");
  });

  it("renders pending approval error without linking to sso.vedgupta.in/pending", async () => {
    const req = new Request(
      "https://realtime-worker-api-prod.vedgupta.in/api/sso/desktop/complete?error=pending_approval&error_description=Your%20account%20requires%20administrator%20approval",
    );
    const res = await handleDesktopSsoComplete(req, {
      BETTER_AUTH_URL: "https://realtime-worker-api-prod.vedgupta.in",
    } as Env);
    assert.equal(res.status, 400);
    const html = await res.text();
    assert.ok(html.includes("Access Pending Approval"));
    assert.ok(html.includes("Your account requires administrator approval"));
    assert.ok(!html.includes("sso.vedgupta.in/pending"));
    assert.ok(html.includes("/api/sso/desktop/start"));
  });

  it("sets framing protection headers in renderHtml", () => {
    const res = renderHtml("Test", "<p>Hello</p>", 200);
    assert.equal(res.headers.get("X-Frame-Options"), "DENY");
    assert.equal(
      res.headers.get("Content-Security-Policy"),
      "frame-ancestors 'none'",
    );
  });

  it("rejects partial or malformed PKCE/state parameters on /api/sso/desktop/start with 400", async () => {
    const env = {
      BETTER_AUTH_URL: "https://realtime-worker-api-prod.vedgupta.in",
    } as Env;
    const validState = "valid_state_value_123456";
    const validChallenge = "a".repeat(43);

    const invalidUrls = [
      // state only (missing code_challenge & code_challenge_method)
      `https://realtime-worker-api-prod.vedgupta.in/api/sso/desktop/start?state=${validState}`,
      // code_challenge only
      `https://realtime-worker-api-prod.vedgupta.in/api/sso/desktop/start?code_challenge=${validChallenge}`,
      // code_challenge_method only
      "https://realtime-worker-api-prod.vedgupta.in/api/sso/desktop/start?code_challenge_method=S256",
      // state + code_challenge without method
      `https://realtime-worker-api-prod.vedgupta.in/api/sso/desktop/start?state=${validState}&code_challenge=${validChallenge}`,
      // empty state param
      "https://realtime-worker-api-prod.vedgupta.in/api/sso/desktop/start?state=",
      // unsupported code_challenge_method=plain
      `https://realtime-worker-api-prod.vedgupta.in/api/sso/desktop/start?state=${validState}&code_challenge=${validChallenge}&code_challenge_method=plain`,
      // malformed (too short) state
      `https://realtime-worker-api-prod.vedgupta.in/api/sso/desktop/start?state=short&code_challenge=${validChallenge}&code_challenge_method=S256`,
      // malformed (too short) code_challenge
      `https://realtime-worker-api-prod.vedgupta.in/api/sso/desktop/start?state=${validState}&code_challenge=short&code_challenge_method=S256`,
    ];

    for (const url of invalidUrls) {
      const res = await handleDesktopSsoStart(new Request(url), env);
      assert.equal(res.status, 400, `Expected 400 for ${url}`);
      assert.equal(res.headers.get("X-Frame-Options"), "DENY");
      assert.equal(
        res.headers.get("Content-Security-Policy"),
        "frame-ancestors 'none'",
      );
    }
  });

  it("enforces PKCE S256 + state on PKCE tickets, prevents downgrade, and supports single-use legacy tickets in POST /api/sso/desktop/exchange", async () => {
    const { sqlite, d1 } = createVerificationD1();
    const env = { DB: d1 } as Env;
    const nowSec = Math.floor(Date.now() / 1000);
    const expiresSec = nowSec + 180;

    const validVerifier = "v".repeat(48);
    const validChallenge = sha256Base64Url(validVerifier);
    const validState = "state_nonce_value_1234567890";

    const insertTicket = (
      ticketId: string,
      payload: Record<string, unknown>,
    ) => {
      sqlite
        .prepare(
          `INSERT INTO verification (id, identifier, value, expiresAt, createdAt, updatedAt)
           VALUES (?, ?, ?, ?, ?, ?)`,
        )
        .run(
          `id_${ticketId}`,
          `sso_desktop_ticket:${ticketId}`,
          JSON.stringify(payload),
          expiresSec,
          nowSec,
          nowSec,
        );
    };

    const postExchange = (body: Record<string, unknown>) =>
      handleDesktopSsoExchange(
        new Request(
          "https://realtime-worker-api-prod.vedgupta.in/api/sso/desktop/exchange",
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(body),
          },
        ),
        env,
      );

    // 1. PKCE ticket with missing code_verifier & state (downgrade attempt) -> 401 and consumed
    insertTicket("ticket_missing_both_1", {
      token: "sess_tok_1",
      userId: "user_1",
      codeChallenge: validChallenge,
      state: validState,
    });
    const missingBothRes = await postExchange({
      ticket: "ticket_missing_both_1",
    });
    assert.equal(missingBothRes.status, 401);
    // Replay of burned ticket even with valid PKCE credentials -> 401
    const burnedReplayRes = await postExchange({
      ticket: "ticket_missing_both_1",
      code_verifier: validVerifier,
      state: validState,
    });
    assert.equal(burnedReplayRes.status, 401);

    // 2. PKCE ticket with missing state -> 401
    insertTicket("ticket_missing_state_1", {
      token: "sess_tok_1b",
      userId: "user_1b",
      codeChallenge: validChallenge,
      state: validState,
    });
    const missingStateRes = await postExchange({
      ticket: "ticket_missing_state_1",
      code_verifier: validVerifier,
    });
    assert.equal(missingStateRes.status, 401);

    // 3. PKCE ticket with missing code_verifier -> 401
    insertTicket("ticket_missing_verifier_1", {
      token: "sess_tok_1c",
      userId: "user_1c",
      codeChallenge: validChallenge,
      state: validState,
    });
    const missingVerifierRes = await postExchange({
      ticket: "ticket_missing_verifier_1",
      state: validState,
    });
    assert.equal(missingVerifierRes.status, 401);

    // 4. Wrong code_verifier -> 401
    insertTicket("ticket_wrong_verifier_1", {
      token: "sess_tok_2",
      userId: "user_2",
      codeChallenge: validChallenge,
      state: validState,
    });
    const wrongVerifierRes = await postExchange({
      ticket: "ticket_wrong_verifier_1",
      code_verifier: "w".repeat(48),
      state: validState,
    });
    assert.equal(wrongVerifierRes.status, 401);

    // 5. Wrong state -> 401
    insertTicket("ticket_wrong_state_1", {
      token: "sess_tok_3",
      userId: "user_3",
      codeChallenge: validChallenge,
      state: validState,
    });
    const wrongStateRes = await postExchange({
      ticket: "ticket_wrong_state_1",
      code_verifier: validVerifier,
      state: "different_state_value_987654",
    });
    assert.equal(wrongStateRes.status, 401);

    // 6. Legacy ticket with unexpected PKCE fields -> 401
    insertTicket("ticket_unbound_legacy_1", {
      token: "sess_tok_legacy",
      userId: "user_legacy",
      legacy: true,
    });
    const legacyWithPkceRes = await postExchange({
      ticket: "ticket_unbound_legacy_1",
      code_verifier: validVerifier,
      state: validState,
    });
    assert.equal(legacyWithPkceRes.status, 401);

    // 7. Legacy ticket with { ticket } only -> 200, then replay -> 401
    insertTicket("ticket_valid_legacy_1", {
      token: "sess_tok_legacy_ok",
      userId: "user_legacy_ok",
      legacy: true,
    });
    const validLegacyRes = await postExchange({
      ticket: "ticket_valid_legacy_1",
    });
    assert.equal(validLegacyRes.status, 200);
    const legacyBody = (await validLegacyRes.json()) as {
      token: string;
      userId: string;
    };
    assert.equal(legacyBody.token, "sess_tok_legacy_ok");
    assert.equal(legacyBody.userId, "user_legacy_ok");

    const replayLegacyRes = await postExchange({
      ticket: "ticket_valid_legacy_1",
    });
    assert.equal(replayLegacyRes.status, 401);

    // 8. Valid S256 code_verifier and matching state -> 200 with { token, userId }
    insertTicket("ticket_valid_pkce_1", {
      token: "sess_tok_ok",
      userId: "user_ok",
      codeChallenge: validChallenge,
      state: validState,
    });
    const validRes = await postExchange({
      ticket: "ticket_valid_pkce_1",
      code_verifier: validVerifier,
      state: validState,
    });
    assert.equal(validRes.status, 200);
    const body = (await validRes.json()) as { token: string; userId: string };
    assert.equal(body.token, "sess_tok_ok");
    assert.equal(body.userId, "user_ok");

    // 9. Replay of already-consumed PKCE ticket -> 401
    const replayRes = await postExchange({
      ticket: "ticket_valid_pkce_1",
      code_verifier: validVerifier,
      state: validState,
    });
    assert.equal(replayRes.status, 401);
  });
});

describe("OAuth state cookie binding and single-use callbacks", () => {
  const BASE_URL = "https://realtime-worker-api-prod.vedgupta.in";

  function createSqliteD1(): { sqlite: DatabaseSync; d1: D1Database } {
    const sqlite = new DatabaseSync(":memory:");
    sqlite.exec(`
      CREATE TABLE user (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        email TEXT NOT NULL UNIQUE,
        emailVerified INTEGER NOT NULL,
        role TEXT DEFAULT 'user',
        isApproved INTEGER DEFAULT 0,
        isBanned INTEGER DEFAULT 0,
        banReason TEXT,
        image TEXT,
        lastActiveAt INTEGER,
        createdAt INTEGER NOT NULL,
        updatedAt INTEGER NOT NULL
      );
      CREATE TABLE session (
        id TEXT PRIMARY KEY,
        expiresAt INTEGER NOT NULL,
        token TEXT NOT NULL UNIQUE,
        createdAt INTEGER NOT NULL,
        updatedAt INTEGER NOT NULL,
        ipAddress TEXT,
        userAgent TEXT,
        userId TEXT NOT NULL REFERENCES user(id)
      );
      CREATE TABLE account (
        id TEXT PRIMARY KEY,
        accountId TEXT NOT NULL,
        providerId TEXT NOT NULL,
        userId TEXT NOT NULL REFERENCES user(id),
        accessToken TEXT,
        refreshToken TEXT,
        idToken TEXT,
        accessTokenExpiresAt INTEGER,
        refreshTokenExpiresAt INTEGER,
        scope TEXT,
        password TEXT,
        createdAt INTEGER NOT NULL,
        updatedAt INTEGER NOT NULL
      );
      CREATE TABLE verification (
        id TEXT PRIMARY KEY,
        identifier TEXT NOT NULL,
        value TEXT NOT NULL,
        expiresAt INTEGER NOT NULL,
        createdAt INTEGER,
        updatedAt INTEGER
      );
      CREATE TABLE admin_config (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL,
        updatedAt INTEGER NOT NULL
      );
    `);

    const wrapStmt = (sqlStr: string, boundArgs: unknown[] = []) => {
      const normalize = (v: unknown) => (v === undefined ? null : v);
      const params = boundArgs.map(normalize) as (
        | string
        | number
        | bigint
        | Uint8Array
        | null
      )[];
      return {
        bind(...args: unknown[]) {
          return wrapStmt(sqlStr, args);
        },
        async first<T = Record<string, unknown>>(
          col?: string,
        ): Promise<T | null> {
          const stmt = sqlite.prepare(sqlStr);
          const row = stmt.get(...params) as
            | Record<string, unknown>
            | undefined;
          if (!row) return null;
          if (col) return (row[col] as T) ?? null;
          return row as T;
        },
        async all<T = Record<string, unknown>>() {
          const stmt = sqlite.prepare(sqlStr);
          const results = stmt.all(...params) as T[];
          return { results, success: true, meta: {} };
        },
        async raw<T = unknown[]>(): Promise<T[]> {
          const stmt = sqlite.prepare(sqlStr);
          const rows = stmt.all(...params) as Record<string, unknown>[];
          return rows.map((r) => Object.values(r) as unknown as T);
        },
        async run() {
          const stmt = sqlite.prepare(sqlStr);
          const info = stmt.run(...params);
          return {
            results: [],
            success: true,
            meta: { changes: Number(info.changes ?? 0) },
          };
        },
      };
    };

    const d1 = {
      prepare(sqlStr: string) {
        return wrapStmt(sqlStr);
      },
      async batch(stmts: ReturnType<typeof wrapStmt>[]) {
        const out = [];
        for (const s of stmts) out.push(await s.all());
        return out;
      },
      async exec(sqlStr: string) {
        sqlite.exec(sqlStr);
        return { count: 1, duration: 0 };
      },
    } as unknown as D1Database;

    return { sqlite, d1 };
  }

  function createExecCtx() {
    const pending: Promise<unknown>[] = [];
    const ctx = {
      waitUntil(p: Promise<unknown>) {
        pending.push(Promise.resolve(p));
      },
      passThroughOnException() {},
    } as unknown as ExecutionContext;
    return {
      ctx,
      flush: async () => {
        await Promise.all(pending);
      },
    };
  }

  function makeJwt(claims: Record<string, unknown>): string {
    const header = Buffer.from('{"alg":"none"}').toString("base64url");
    const payload = Buffer.from(JSON.stringify(claims)).toString("base64url");
    return `${header}.${payload}.sig`;
  }

  function getSetCookies(headers: Headers): string[] {
    return typeof headers.getSetCookie === "function"
      ? headers.getSetCookie()
      : [headers.get("set-cookie")].filter((v): v is string => Boolean(v));
  }

  function extractCookieHeader(headers: Headers): string {
    return getSetCookies(headers)
      .map((c) => c.split(";")[0])
      .join("; ");
  }

  function hasSessionCookie(headers: Headers): boolean {
    return getSetCookies(headers).some(
      (c) =>
        /(?:^|;\s*)(?:__Secure-)?better-auth\.session_token=[^;]+/.test(c) &&
        !c.includes("Max-Age=0"),
    );
  }

  function createOAuthTestEnv(
    d1: D1Database,
    onTokenCall: () => void,
    user: { sub: string; email: string; name: string },
  ): Env {
    return {
      DB: d1,
      BETTER_AUTH_URL: BASE_URL,
      BETTER_AUTH_SECRET: "test-secret-oauth-state-binding-32chars!",
      ADMIN_EMAILS: "admin@example.com",
      SSO_BASE_URL: "https://sso.vedgupta.in",
      SSO_CLIENT_ID: "realtime-interview-copilot-app",
      SSO_CLIENT_SECRET: "test-sso-secret",
      SSO_SERVICE: {
        fetch: async (req: Request) => {
          const url = new URL(req.url);
          if (url.pathname === "/api/auth/oauth2/token") {
            onTokenCall();
            return new Response(
              JSON.stringify({
                access_token: `access_token_${Date.now()}`,
                id_token: makeJwt({
                  sub: user.sub,
                  email: user.email,
                  name: user.name,
                  email_verified: true,
                  iss: "https://sso.vedgupta.in",
                  aud: "realtime-interview-copilot-app",
                  exp: Math.floor(Date.now() / 1000) + 3600,
                }),
                expires_in: 3600,
              }),
              {
                status: 200,
                headers: { "content-type": "application/json" },
              },
            );
          }
          return new Response("Not found", { status: 404 });
        },
      } as unknown as Fetcher,
    } as unknown as Env;
  }

  it("rejects cookie-less OAuth callbacks without issuing a session cookie or calling the token endpoint", async () => {
    const { sqlite, d1 } = createSqliteD1();
    const { ctx, flush } = createExecCtx();
    let tokenEndpointCalls = 0;

    const env = createOAuthTestEnv(
      d1,
      () => {
        tokenEndpointCalls += 1;
      },
      {
        sub: "sub-cookieless-1",
        email: "test-account@example.com",
        name: "Test Account",
      },
    );

    const startRes = await worker.fetch(
      new Request(
        `${BASE_URL}/api/sso/desktop/start?state=desktop-state-cookieless-1&code_challenge=${createHash("sha256").update("verifier-cookieless-1").digest("base64url")}&code_challenge_method=S256`,
      ),
      env,
      ctx,
    );
    assert.equal(startRes.status, 302);
    const stateCookie = extractCookieHeader(startRes.headers);
    assert.ok(
      stateCookie.includes("better-auth.state="),
      `Expected state cookie from /api/sso/desktop/start, got: ${stateCookie}`,
    );

    const authUrl = new URL(startRes.headers.get("location") || "");
    const state = authUrl.searchParams.get("state");
    const redirectUri = authUrl.searchParams.get("redirect_uri");
    assert.ok(state, "Expected state query parameter");
    assert.ok(redirectUri, "Expected redirect_uri query parameter");

    const callbackUrl = `${redirectUri}?code=test-code-123&state=${encodeURIComponent(state)}`;
    const cb1Res = await worker.fetch(new Request(callbackUrl), env, ctx);
    const cb2Res = await worker.fetch(new Request(callbackUrl), env, ctx);
    await flush();

    assert.equal(
      hasSessionCookie(cb1Res.headers),
      false,
      "First cookie-less callback must not issue a session cookie",
    );
    assert.equal(
      hasSessionCookie(cb2Res.headers),
      false,
      "Second cookie-less callback must not issue a session cookie",
    );
    assert.equal(
      tokenEndpointCalls,
      0,
      "Cookie-less callbacks must be rejected before exchanging authorization code",
    );

    const sessionCount = sqlite
      .prepare("SELECT COUNT(*) as cnt FROM session")
      .get() as { cnt: number };
    assert.equal(sessionCount.cnt, 0);
  });

  it("consumes OAuth state on first valid callback, rejects replay, and does not cache token exchanges", async () => {
    const { sqlite, d1 } = createSqliteD1();
    const { ctx, flush } = createExecCtx();
    let tokenEndpointCalls = 0;

    const env = createOAuthTestEnv(
      d1,
      () => {
        tokenEndpointCalls += 1;
      },
      {
        sub: "sub-single-use-1",
        email: "single-use@example.com",
        name: "Single Use User",
      },
    );

    // 1. Start OAuth flow and capture state cookie + callback URL
    const startRes = await worker.fetch(
      new Request(
        `${BASE_URL}/api/sso/desktop/start?state=desktop-state-single-use-1&code_challenge=${createHash("sha256").update("verifier-single-use-1").digest("base64url")}&code_challenge_method=S256`,
      ),
      env,
      ctx,
    );
    assert.equal(startRes.status, 302);
    const stateCookie = extractCookieHeader(startRes.headers);
    assert.ok(stateCookie.includes("better-auth.state="));

    const authUrl = new URL(startRes.headers.get("location") || "");
    const state = authUrl.searchParams.get("state");
    const redirectUri = authUrl.searchParams.get("redirect_uri");
    assert.ok(state, "Expected OAuth state query parameter");
    assert.ok(redirectUri, "Expected OAuth redirect_uri query parameter");
    const callbackUrl = `${redirectUri}?code=single-use-code-456&state=${encodeURIComponent(state)}`;

    const beforeCount = sqlite
      .prepare("SELECT COUNT(*) as cnt FROM verification")
      .get() as { cnt: number };
    assert.equal(
      beforeCount.cnt,
      2,
      "Expected one OAuth state row and one PKCE binding row before callback",
    );

    // 2. First valid callback with initiating state cookie succeeds and deletes verification row
    const cb1Res = await worker.fetch(
      new Request(callbackUrl, { headers: { Cookie: stateCookie } }),
      env,
      ctx,
    );
    await flush();

    assert.equal(cb1Res.status, 302);
    assert.equal(
      cb1Res.headers.get("location"),
      `${BASE_URL}/api/sso/desktop/complete?state=desktop-state-single-use-1`,
    );
    assert.equal(
      hasSessionCookie(cb1Res.headers),
      true,
      "Valid callback with matching state cookie must issue a session cookie",
    );
    assert.equal(tokenEndpointCalls, 1);

    const afterCount = sqlite
      .prepare("SELECT COUNT(*) as cnt FROM verification")
      .get() as { cnt: number };
    assert.equal(
      afterCount.cnt,
      1,
      "OAuth state verification row must be deleted immediately after first use",
    );

    // 3. Replaying the same (code, state) fails even if the state cookie is re-sent
    const replayWithCookie = await worker.fetch(
      new Request(callbackUrl, { headers: { Cookie: stateCookie } }),
      env,
      ctx,
    );
    const replayWithoutCookie = await worker.fetch(
      new Request(callbackUrl),
      env,
      ctx,
    );
    await flush();

    assert.equal(
      hasSessionCookie(replayWithCookie.headers),
      false,
      "Replayed callback with cookie must not issue a session cookie",
    );
    assert.equal(
      hasSessionCookie(replayWithoutCookie.headers),
      false,
      "Replayed callback without cookie must not issue a session cookie",
    );
    assert.equal(tokenEndpointCalls, 1);

    // 4. A fresh OAuth flow reusing the same authorization code must still hit the IdP
    // token endpoint directly (proving module-level tokenExchangeCache was removed)
    const startRes2 = await worker.fetch(
      new Request(
        `${BASE_URL}/api/sso/desktop/start?state=desktop-state-single-use-2&code_challenge=${createHash("sha256").update("verifier-single-use-2").digest("base64url")}&code_challenge_method=S256`,
      ),
      env,
      ctx,
    );
    assert.equal(startRes2.status, 302);
    const stateCookie2 = extractCookieHeader(startRes2.headers);
    const authUrl2 = new URL(startRes2.headers.get("location") || "");
    const state2 = authUrl2.searchParams.get("state");
    const redirectUri2 = authUrl2.searchParams.get("redirect_uri");
    assert.ok(state2, "Expected OAuth state query parameter");
    assert.ok(redirectUri2, "Expected OAuth redirect_uri query parameter");
    const callbackUrl2 = `${redirectUri2}?code=single-use-code-456&state=${encodeURIComponent(state2)}`;

    const cbSecondFlow = await worker.fetch(
      new Request(callbackUrl2, { headers: { Cookie: stateCookie2 } }),
      env,
      ctx,
    );
    await flush();

    assert.equal(cbSecondFlow.status, 302);
    assert.equal(
      tokenEndpointCalls,
      2,
      "Token exchange must not be served from an in-memory cache",
    );
  });

  it("supports end-to-end legacy desktop SSO flow without PKCE/state while enforcing single-use ticket exchange", async () => {
    const { sqlite, d1 } = createSqliteD1();
    const { ctx, flush } = createExecCtx();
    let tokenEndpointCalls = 0;

    const env = createOAuthTestEnv(
      d1,
      () => {
        tokenEndpointCalls += 1;
      },
      {
        sub: "sub-legacy-desktop-1",
        email: "legacy-desktop@example.com",
        name: "Legacy Desktop User",
      },
    );

    // 1. Older desktop app calls /api/sso/desktop/start with no PKCE/state params
    const startRes = await worker.fetch(
      new Request(`${BASE_URL}/api/sso/desktop/start`),
      env,
      ctx,
    );
    assert.equal(startRes.status, 302);
    const stateCookie = extractCookieHeader(startRes.headers);
    assert.ok(stateCookie.includes("better-auth.state="));

    const pkceRows = sqlite
      .prepare(
        "SELECT COUNT(*) as cnt FROM verification WHERE identifier LIKE 'sso_desktop_pkce:%'",
      )
      .get() as { cnt: number };
    assert.equal(pkceRows.cnt, 0, "Legacy start must not create PKCE state");

    const authUrl = new URL(startRes.headers.get("location") || "");
    const oauthState = authUrl.searchParams.get("state");
    const redirectUri = authUrl.searchParams.get("redirect_uri");
    assert.ok(oauthState);
    assert.ok(redirectUri);

    // 2. Complete OAuth callback -> redirects to /api/sso/desktop/complete without state param
    const callbackRes = await worker.fetch(
      new Request(
        `${redirectUri}?code=legacy-code-123&state=${encodeURIComponent(oauthState)}`,
        { headers: { Cookie: stateCookie } },
      ),
      env,
      ctx,
    );
    await flush();
    assert.equal(callbackRes.status, 302);
    assert.equal(tokenEndpointCalls, 1);
    assert.equal(
      callbackRes.headers.get("Location"),
      `${BASE_URL}/api/sso/desktop/complete`,
    );

    const sessionCookie = extractCookieHeader(callbackRes.headers);
    assert.ok(hasSessionCookie(callbackRes.headers));

    // 3. /api/sso/desktop/complete without state issues legacy ticket and deep link without state
    const completeRes = await worker.fetch(
      new Request(`${BASE_URL}/api/sso/desktop/complete`, {
        headers: { Cookie: sessionCookie },
      }),
      env,
      ctx,
    );
    assert.equal(completeRes.status, 200);
    const html = await completeRes.text();
    const ticketMatch = html.match(/var rawTicket = "([^"]+)"/);
    assert.ok(ticketMatch?.[1], "Expected ticket in complete HTML");
    const ticket = ticketMatch[1];

    assert.ok(
      html.includes(
        `realtime-copilot://auth-callback?ticket=${encodeURIComponent(ticket)}"`,
      ),
      "Expected legacy deep link without state parameter",
    );
    assert.ok(!html.includes("&state="));

    const ticketRow = sqlite
      .prepare("SELECT value FROM verification WHERE identifier = ?")
      .get(`sso_desktop_ticket:${ticket}`) as { value: string } | undefined;
    assert.ok(ticketRow, "Expected ticket row in D1 verification table");
    const ticketPayload = JSON.parse(ticketRow.value) as Record<
      string,
      unknown
    >;
    assert.equal(ticketPayload.legacy, true);
    assert.equal(ticketPayload.codeChallenge, undefined);
    assert.equal(ticketPayload.state, undefined);

    // 4. Older desktop app exchanges { ticket } only -> 200
    const exchangeRes = await worker.fetch(
      new Request(`${BASE_URL}/api/sso/desktop/exchange`, {
        method: "POST",
        headers: {
          Origin: "null",
          "Content-Type": "application/json",
          "X-Requested-With": "RIC-Desktop",
        },
        body: JSON.stringify({ ticket }),
      }),
      env,
      ctx,
    );
    assert.equal(exchangeRes.status, 200);
    const exchangeBody = (await exchangeRes.json()) as {
      token: string;
      userId: string;
    };
    assert.ok(exchangeBody.token);
    assert.ok(exchangeBody.userId);

    // 5. Replaying legacy ticket -> 401
    const replayRes = await worker.fetch(
      new Request(`${BASE_URL}/api/sso/desktop/exchange`, {
        method: "POST",
        headers: {
          Origin: "null",
          "Content-Type": "application/json",
          "X-Requested-With": "RIC-Desktop",
        },
        body: JSON.stringify({ ticket }),
      }),
      env,
      ctx,
    );
    assert.equal(replayRes.status, 401);
  });

  it("enforces full PKCE S256 + state end-to-end and rejects invalid state on /complete and downgrade on /exchange", async () => {
    const { d1 } = createSqliteD1();
    const { ctx, flush } = createExecCtx();

    const env = createOAuthTestEnv(d1, () => {}, {
      sub: "sub-pkce-e2e-1",
      email: "pkce-e2e@example.com",
      name: "PKCE E2E User",
    });

    const verifier = "p".repeat(48);
    const challenge = sha256Base64Url(verifier);
    const desktopState = "desktop_pkce_state_e2e_123456";

    const startRes = await worker.fetch(
      new Request(
        `${BASE_URL}/api/sso/desktop/start?state=${encodeURIComponent(desktopState)}&code_challenge=${encodeURIComponent(challenge)}&code_challenge_method=S256`,
      ),
      env,
      ctx,
    );
    assert.equal(startRes.status, 302);
    const stateCookie = extractCookieHeader(startRes.headers);
    const authUrl = new URL(startRes.headers.get("location") || "");
    const oauthState = authUrl.searchParams.get("state");
    const redirectUri = authUrl.searchParams.get("redirect_uri");
    assert.ok(oauthState);
    assert.ok(redirectUri);

    const callbackRes = await worker.fetch(
      new Request(
        `${redirectUri}?code=pkce-code-123&state=${encodeURIComponent(oauthState)}`,
        { headers: { Cookie: stateCookie } },
      ),
      env,
      ctx,
    );
    await flush();
    assert.equal(callbackRes.status, 302);
    assert.equal(
      callbackRes.headers.get("Location"),
      `${BASE_URL}/api/sso/desktop/complete?state=${encodeURIComponent(desktopState)}`,
    );
    const sessionCookie = extractCookieHeader(callbackRes.headers);

    // Invalid/empty state param on /complete is rejected with 400
    const badStateCompleteRes = await worker.fetch(
      new Request(`${BASE_URL}/api/sso/desktop/complete?state=`, {
        headers: { Cookie: sessionCookie },
      }),
      env,
      ctx,
    );
    assert.equal(badStateCompleteRes.status, 400);

    // Valid state on /complete issues PKCE-bound ticket
    const completeRes = await worker.fetch(
      new Request(
        `${BASE_URL}/api/sso/desktop/complete?state=${encodeURIComponent(desktopState)}`,
        { headers: { Cookie: sessionCookie } },
      ),
      env,
      ctx,
    );
    assert.equal(completeRes.status, 200);
    const html = await completeRes.text();
    const ticketMatch = html.match(/var rawTicket = "([^"]+)"/);
    assert.ok(ticketMatch?.[1]);
    const ticket = ticketMatch[1];
    assert.ok(
      html.includes(
        `realtime-copilot://auth-callback?ticket=${encodeURIComponent(ticket)}&state=${encodeURIComponent(desktopState)}`,
      ),
    );

    // Attempting legacy { ticket }-only downgrade on a PKCE ticket -> 401
    const downgradeRes = await worker.fetch(
      new Request(`${BASE_URL}/api/sso/desktop/exchange`, {
        method: "POST",
        headers: {
          Origin: "null",
          "Content-Type": "application/json",
          "X-Requested-With": "RIC-Desktop",
        },
        body: JSON.stringify({ ticket }),
      }),
      env,
      ctx,
    );
    assert.equal(downgradeRes.status, 401);
  });
});
