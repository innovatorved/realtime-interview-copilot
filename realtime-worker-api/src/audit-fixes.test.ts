import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { describe, it } from "node:test";
import type { Env } from "./env";
import worker from "./index";
import { renderMarkdownToHtml } from "./lib/markdown-to-html";
import { authErrorResponse } from "./middleware/auth";
import { withCors } from "./middleware/cors";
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

  it("rejects desktop /api/sso/desktop/start requests missing PKCE or state parameters", async () => {
    const missingParamsRes = await handleDesktopSsoStart(
      new Request(
        "https://realtime-worker-api-prod.vedgupta.in/api/sso/desktop/start",
      ),
      {
        BETTER_AUTH_URL: "https://realtime-worker-api-prod.vedgupta.in",
      } as Env,
    );
    assert.equal(missingParamsRes.status, 400);
    assert.equal(missingParamsRes.headers.get("X-Frame-Options"), "DENY");
    assert.equal(
      missingParamsRes.headers.get("Content-Security-Policy"),
      "frame-ancestors 'none'",
    );

    const wrongMethodRes = await handleDesktopSsoStart(
      new Request(
        "https://realtime-worker-api-prod.vedgupta.in/api/sso/desktop/start?state=valid_state_value_123456&code_challenge=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa&code_challenge_method=plain",
      ),
      {
        BETTER_AUTH_URL: "https://realtime-worker-api-prod.vedgupta.in",
      } as Env,
    );
    assert.equal(wrongMethodRes.status, 400);
  });

  it("enforces PKCE S256 code_verifier and state in POST /api/sso/desktop/exchange", async () => {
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

    // 1. Missing code_verifier -> 400
    insertTicket("ticket_missing_verifier_1", {
      token: "sess_tok_1",
      userId: "user_1",
      codeChallenge: validChallenge,
      state: validState,
    });
    const missingVerifierRes = await handleDesktopSsoExchange(
      new Request(
        "https://realtime-worker-api-prod.vedgupta.in/api/sso/desktop/exchange",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ ticket: "ticket_missing_verifier_1" }),
        },
      ),
      env,
    );
    assert.equal(missingVerifierRes.status, 400);

    // 2. Missing state -> 400
    const missingStateRes = await handleDesktopSsoExchange(
      new Request(
        "https://realtime-worker-api-prod.vedgupta.in/api/sso/desktop/exchange",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            ticket: "ticket_missing_verifier_1",
            code_verifier: validVerifier,
          }),
        },
      ),
      env,
    );
    assert.equal(missingStateRes.status, 400);

    // 3. Wrong code_verifier -> 401
    insertTicket("ticket_wrong_verifier_1", {
      token: "sess_tok_2",
      userId: "user_2",
      codeChallenge: validChallenge,
      state: validState,
    });
    const wrongVerifierRes = await handleDesktopSsoExchange(
      new Request(
        "https://realtime-worker-api-prod.vedgupta.in/api/sso/desktop/exchange",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            ticket: "ticket_wrong_verifier_1",
            code_verifier: "w".repeat(48),
            state: validState,
          }),
        },
      ),
      env,
    );
    assert.equal(wrongVerifierRes.status, 401);

    // 4. Wrong state -> 401
    insertTicket("ticket_wrong_state_1", {
      token: "sess_tok_3",
      userId: "user_3",
      codeChallenge: validChallenge,
      state: validState,
    });
    const wrongStateRes = await handleDesktopSsoExchange(
      new Request(
        "https://realtime-worker-api-prod.vedgupta.in/api/sso/desktop/exchange",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            ticket: "ticket_wrong_state_1",
            code_verifier: validVerifier,
            state: "different_state_value_987654",
          }),
        },
      ),
      env,
    );
    assert.equal(wrongStateRes.status, 401);

    // 5. Unbound legacy ticket (missing codeChallenge/state) -> 401
    insertTicket("ticket_unbound_legacy_1", {
      token: "sess_tok_legacy",
      userId: "user_legacy",
    });
    const unboundRes = await handleDesktopSsoExchange(
      new Request(
        "https://realtime-worker-api-prod.vedgupta.in/api/sso/desktop/exchange",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            ticket: "ticket_unbound_legacy_1",
            code_verifier: validVerifier,
            state: validState,
          }),
        },
      ),
      env,
    );
    assert.equal(unboundRes.status, 401);

    // 6. Valid S256 code_verifier and matching state -> 200 with { token, userId }
    insertTicket("ticket_valid_pkce_1", {
      token: "sess_tok_ok",
      userId: "user_ok",
      codeChallenge: validChallenge,
      state: validState,
    });
    const validRes = await handleDesktopSsoExchange(
      new Request(
        "https://realtime-worker-api-prod.vedgupta.in/api/sso/desktop/exchange",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            ticket: "ticket_valid_pkce_1",
            code_verifier: validVerifier,
            state: validState,
          }),
        },
      ),
      env,
    );
    assert.equal(validRes.status, 200);
    const body = (await validRes.json()) as { token: string; userId: string };
    assert.equal(body.token, "sess_tok_ok");
    assert.equal(body.userId, "user_ok");

    // 7. Replay of already-consumed ticket -> 401
    const replayRes = await handleDesktopSsoExchange(
      new Request(
        "https://realtime-worker-api-prod.vedgupta.in/api/sso/desktop/exchange",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            ticket: "ticket_valid_pkce_1",
            code_verifier: validVerifier,
            state: validState,
          }),
        },
      ),
      env,
    );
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
});
