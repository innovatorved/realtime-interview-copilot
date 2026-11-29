/** Worker entrypoint — pure dispatcher.
 *
 *  Owns: method/path → handler routing, CORS, CSRF origin gate, and the
 *  fallthrough Better Auth handler at `/api/auth/*`. Every concrete
 *  business handler lives under `routes/`; cross-cutting concerns live
 *  under `middleware/` and `lib/`. */

import { auth } from "./auth";
import { handleOptions, withCors } from "./middleware/cors";
import { csrfCheck } from "./middleware/csrf";
import { jsonResponse } from "./lib/http";
import { getDb } from "./db";
import { recordSecurityEvent } from "./lib/security-log";
import { handleHealth } from "./routes/health";
import { handleDeepgram, handleDeepgramAsk } from "./routes/deepgram";
import { handleCompletion } from "./routes/completion";
import {
  handleCreateNote,
  handleDeleteNote,
  handleGetNotes,
} from "./routes/notes";
import {
  handleGetInterviewContext,
  handlePatchInterviewContext,
} from "./routes/interview-context";
import { handleExport } from "./routes/export";
import { handleUsageMe } from "./routes/usage-me";
import { handleUsageReport } from "./routes/usage-report";
import {
  handleSessionEnd,
  handleSessionEndAll,
  handleSessionHeartbeat,
  handleSessionStart,
} from "./routes/sessions";
import { handleEventTrack } from "./routes/events";
import {
  handleAckAnnouncement,
  handleActiveAnnouncements,
  handleDismissAnnouncement,
} from "./routes/announcements";
import {
  handleDesktopSsoComplete,
  handleDesktopSsoExchange,
  handleDesktopSsoStart,
} from "./routes/sso-desktop";
import type { Env } from "./env";
import { runScheduledMaintenance } from "./lib/maintenance";

export default {
  async scheduled(
    _controller: ScheduledController,
    env: Env,
    _ctx: ExecutionContext,
  ) {
    try {
      const result = await runScheduledMaintenance(env);
      console.log("[Worker] Scheduled maintenance complete:", result.cleanedAt);
    } catch (e) {
      console.error(
        "[Worker] Scheduled maintenance failed:",
        e instanceof Error ? e.message : "unknown",
      );
    }
  },

  async fetch(
    request: Request,
    env: Env,
    ctx: ExecutionContext,
  ): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname.replace(/\/$/, "");

    if (request.method === "OPTIONS") {
      return handleOptions(request);
    }

    // Fast-path drop for internet vulnerability scanners, unknown paths, and
    // non-API probes BEFORE CSRF checks or D1 security logging so 404 traffic
    // never triggers D1 reads/writes or auth lookups.
    const isExactKnownRoute =
      path === "/api/health" ||
      path === "/api/deepgram" ||
      path === "/deepgram" ||
      path === "/api/deepgram/ask" ||
      path === "/deepgram/ask" ||
      path === "/api/completion" ||
      path === "/completion" ||
      path === "/api/notes" ||
      path === "/api/interview-context" ||
      path === "/api/export" ||
      path === "/api/usage/me" ||
      path === "/api/usage/report" ||
      path === "/api/sessions/start" ||
      path === "/api/sessions/end" ||
      path === "/api/sessions/end-all" ||
      path === "/api/sessions/heartbeat" ||
      path === "/api/events/track" ||
      path === "/api/announcements/active" ||
      path === "/api/sso/desktop/start" ||
      path === "/api/sso/desktop/complete" ||
      path === "/api/sso/desktop/exchange";

    const isKnownRoute =
      isExactKnownRoute ||
      path.startsWith("/api/auth") ||
      path.startsWith("/api/support/messages") ||
      /^\/api\/notes\/[^/]+$/.test(path) ||
      /^\/api\/announcements\/[^/]+\/(dismiss|ack)$/.test(path);

    if (!isKnownRoute) {
      const headers: Record<string, string> = {};
      if (request.method === "GET" || request.method === "HEAD") {
        headers["Cache-Control"] = "public, max-age=3600";
      }
      return new Response("Not found", { status: 404, headers });
    }

    // Short-circuit retired/legacy routes BEFORE CSRF/D1/auth so old clients or
    // scanners hitting discontinued endpoints never incur D1 writes or CPU.
    if (
      (request.method === "POST" || request.method === "GET") &&
      (path === "/api/deepgram" || path === "/deepgram")
    ) {
      const response = await handleDeepgram(request, env, ctx);
      return withCors(response, request);
    }

    if (
      request.method === "GET" &&
      (path === "/api/deepgram/ask" || path === "/deepgram/ask")
    ) {
      const response = await handleDeepgramAsk(request, env, ctx);
      return withCors(response, request);
    }

    if (
      request.method === "POST" &&
      (path === "/api/completion" || path === "/completion")
    ) {
      const response = await handleCompletion(request, env, ctx);
      return withCors(response, request);
    }

    if (path.startsWith("/api/support/messages")) {
      return withCors(
        jsonResponse(
          {
            error:
              "In-app support messaging has been discontinued. Please update Realtime Interview Copilot to the latest version and email contact@vedgupta.in for approval.",
            code: "FEATURE_DEPRECATED",
            updateRequired: true,
          },
          403,
        ),
        request,
      );
    }

    if (
      path === "/api/auth/sign-in/email" ||
      path === "/api/auth/sign-up/email" ||
      path === "/api/auth/forget-password" ||
      path === "/api/auth/reset-password"
    ) {
      return withCors(
        jsonResponse(
          {
            error:
              "This version of Realtime Interview Copilot is no longer supported. Please update to the latest version and sign in with VedGupta SSO (sso.vedgupta.in).",
            code: "LEGACY_AUTH_DISABLED",
          },
          403,
        ),
        request,
      );
    }

    const csrfFailure = csrfCheck(request);
    if (csrfFailure) {
      ctx.waitUntil(
        recordSecurityEvent(getDb(env), {
          eventType: "csrf_blocked",
          action: csrfFailure,
          ipAddress: request.headers.get("CF-Connecting-IP"),
          metadata: { path, method: request.method },
        }),
      );
      return withCors(
        jsonResponse(
          {
            error:
              csrfFailure === "missing_client_header"
                ? "Missing client header"
                : "Forbidden origin",
          },
          403,
        ),
        request,
      );
    }

    if (path === "/api/health" && request.method === "GET") {
      const response = await handleHealth(request, env);
      return withCors(response, request);
    }

    if (path === "/api/notes" && request.method === "GET") {
      const response = await handleGetNotes(request, env, ctx, url);
      return withCors(response, request);
    }
    if (path === "/api/notes" && request.method === "POST") {
      const response = await handleCreateNote(request, env, ctx);
      return withCors(response, request);
    }
    if (path.match(/^\/api\/notes\/[^/]+$/) && request.method === "DELETE") {
      const noteId = path.split("/").pop()!;
      const response = await handleDeleteNote(request, env, ctx, noteId);
      return withCors(response, request);
    }

    if (path === "/api/interview-context" && request.method === "GET") {
      const response = await handleGetInterviewContext(request, env, ctx);
      return withCors(response, request);
    }
    if (path === "/api/interview-context" && request.method === "PATCH") {
      const response = await handlePatchInterviewContext(request, env, ctx);
      return withCors(response, request);
    }

    if (path === "/api/export" && request.method === "POST") {
      const response = await handleExport(request, env, ctx);
      return withCors(response, request);
    }

    if (path === "/api/usage/me" && request.method === "GET") {
      const response = await handleUsageMe(request, env, ctx, url);
      return withCors(response, request);
    }
    if (path === "/api/usage/report" && request.method === "POST") {
      const response = await handleUsageReport(request, env, ctx);
      return withCors(response, request);
    }

    if (path === "/api/sessions/start" && request.method === "POST") {
      const response = await handleSessionStart(request, env, ctx);
      return withCors(response, request);
    }
    if (path === "/api/sessions/end" && request.method === "POST") {
      const response = await handleSessionEnd(request, env, ctx);
      return withCors(response, request);
    }
    // Bulk-end: client uses this to recover from a "you already have N
    // active sessions" 409 caused by an earlier hard-killed process whose
    // end ping never fired. Always idempotent.
    if (path === "/api/sessions/end-all" && request.method === "POST") {
      const response = await handleSessionEndAll(request, env, ctx);
      return withCors(response, request);
    }
    if (path === "/api/sessions/heartbeat" && request.method === "POST") {
      const response = await handleSessionHeartbeat(request, env, ctx);
      return withCors(response, request);
    }
    if (path === "/api/events/track" && request.method === "POST") {
      const response = await handleEventTrack(request, env, ctx);
      return withCors(response, request);
    }

    // Announcements (banners / popups).
    if (path === "/api/announcements/active" && request.method === "GET") {
      const response = await handleActiveAnnouncements(request, env, ctx);
      return withCors(response, request);
    }
    {
      const m = path.match(/^\/api\/announcements\/([^/]+)\/dismiss$/);
      if (m && request.method === "POST") {
        const response = await handleDismissAnnouncement(
          request,
          env,
          ctx,
          m[1],
        );
        return withCors(response, request);
      }
    }
    {
      const m = path.match(/^\/api\/announcements\/([^/]+)\/ack$/);
      if (m && request.method === "POST") {
        const response = await handleAckAnnouncement(request, env, ctx, m[1]);
        return withCors(response, request);
      }
    }

    if (path === "/api/sso/desktop/start" && request.method === "GET") {
      const response = await handleDesktopSsoStart(request, env);
      return withCors(response, request);
    }
    if (path === "/api/sso/desktop/complete" && request.method === "GET") {
      const response = await handleDesktopSsoComplete(request, env);
      return withCors(response, request);
    }
    if (
      path === "/api/sso/desktop/exchange" &&
      (request.method === "POST" || request.method === "GET")
    ) {
      const response = await handleDesktopSsoExchange(request, env);
      return withCors(response, request);
    }

    if (path.startsWith("/api/auth")) {
      try {
        const response = await auth(env).handler(request);
        return withCors(response, request);
      } catch (e) {
        console.error(
          "[Worker] Auth error:",
          e instanceof Error ? e.message : "unknown",
        );
        return withCors(
          jsonResponse({ error: "Authentication error" }, 500),
          request,
        );
      }
    }

    return withCors(jsonResponse({ error: "Not found" }, 404), request);
  },
};
