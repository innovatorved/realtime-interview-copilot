import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { describe, it } from "node:test";
import { renderMarkdownToHtml } from "./lib/markdown-to-html";
import { csrfCheck } from "./middleware/csrf";
import { withCors } from "./middleware/cors";
import {
  CLIENT_TRACKED_ACTIONS,
  IMPORTANT_EVENT_ACTIONS,
} from "./plugins/self-hosted-admin/constants";
import { authErrorResponse } from "./middleware/auth";
import {
  handleDesktopSsoComplete,
  handleDesktopSsoExchange,
  handleDesktopSsoStart,
  renderHtml,
  resolveDesktopSsoCallbackUrl,
} from "./routes/sso-desktop";
import type { Env } from "./env";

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
      async first<T = Record<string, unknown>>(col?: string): Promise<T | null> {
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
    const html = renderMarkdownToHtml("Visit [Docs](https://example.com/docs) now");
    assert.equal(
      html,
      '<p>Visit <a href="https://example.com/docs" rel="noopener noreferrer nofollow">Docs</a> now</p>',
    );
  });
});

describe("csrfCheck & withCors", () => {
  it("enforces X-Requested-With on root /completion and /deepgram aliases", () => {
    const reqNoHeader = new Request("https://realtime-worker-api-prod.vedgupta.in/completion", {
      method: "POST",
      headers: { Origin: "https://copilot.vedgupta.in" },
    });
    assert.equal(csrfCheck(reqNoHeader), "missing_client_header");

    const reqWithHeader = new Request("https://realtime-worker-api-prod.vedgupta.in/completion", {
      method: "POST",
      headers: {
        Origin: "https://copilot.vedgupta.in",
        "X-Requested-With": "RIC-Desktop",
      },
    });
    assert.equal(csrfCheck(reqWithHeader), null);

    const dgNoHeader = new Request("https://realtime-worker-api-prod.vedgupta.in/deepgram", {
      method: "POST",
      headers: { Origin: "null" },
    });
    assert.equal(csrfCheck(dgNoHeader), "missing_client_header");
  });

  it("never reflects Origin: null in Access-Control-Allow-Origin", () => {
    const nullOriginReq = new Request("https://realtime-worker-api-prod.vedgupta.in/api/health", {
      method: "GET",
      headers: { Origin: "null" },
    });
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
    assert.ok(html.includes("&lt;script&gt;alert(document.domain)&lt;/script&gt;"));
  });

  it("escapes title in renderHtml", async () => {
    const res = renderHtml('</title><script>alert("xss")</script>', "<p>Body</p>", 403);
    assert.equal(res.status, 403);
    const html = await res.text();
    assert.ok(!html.includes('</title><script>alert("xss")</script>'));
    assert.ok(html.includes("&lt;/title&gt;&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;"));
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
      resolveDesktopSsoCallbackUrl(
        "web",
        "javascript:alert(1)",
        baseURL,
      ),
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
      new Request("https://realtime-worker-api-prod.vedgupta.in/api/sso/desktop/start"),
      { BETTER_AUTH_URL: "https://realtime-worker-api-prod.vedgupta.in" } as Env,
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
      { BETTER_AUTH_URL: "https://realtime-worker-api-prod.vedgupta.in" } as Env,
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
