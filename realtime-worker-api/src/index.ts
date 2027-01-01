/** Worker entrypoint — pure dispatcher.
 *
 *  Owns: method/path → handler routing, CORS, CSRF origin gate, and the
 *  fallthrough Better Auth handler at `/api/auth/*`. Every concrete
 *  business handler lives under `routes/`; cross-cutting concerns live
 *  under `middleware/` and `lib/`. */

import { auth } from "./auth";
import type { Env } from "./env";
import { jsonResponse } from "./lib/http";
import { runScheduledMaintenance } from "./lib/maintenance";
import { handleOptions, withCors } from "./middleware/cors";
import { csrfCheck } from "./middleware/csrf";
import {
  handleAckAnnouncement,
  handleActiveAnnouncements,
  handleDismissAnnouncement,
} from "./routes/announcements";
import { handleCompletion } from "./routes/completion";
import { handleEventTrack } from "./routes/events";
import { handleExport } from "./routes/export";
import { handleHealth } from "./routes/health";
import {
  handleActivateInterviewProfile,
  handleCreateInterviewProfile,
  handleDeleteInterviewProfile,
  handleGetInterviewContext,
  handleListInterviewProfiles,
  handlePatchInterviewContext,
  handleUpdateInterviewProfile,
} from "./routes/interview-context";
import {
  handleCreateNote,
  handleDeleteNote,
  handleGetNotes,
} from "./routes/notes";
import {
  handleSessionEnd,
  handleSessionEndAll,
  handleSessionHeartbeat,
  handleSessionStart,
} from "./routes/sessions";
import {
  handleDesktopSsoComplete,
  handleDesktopSsoExchange,
  handleDesktopSsoStart,
} from "./routes/sso-desktop";
import { handleUsageMe } from "./routes/usage-me";
import { handleUsageReport } from "./routes/usage-report";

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
      return handleOptions(request, env);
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
      path === "/api/interview-profiles" ||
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

    const isAuthRoute = path === "/api/auth" || path.startsWith("/api/auth/");
    const isSupportRoute =
      path === "/api/support/messages" ||
      path.startsWith("/api/support/messages/");
    const isKnownRoute =
      isExactKnownRoute ||
      isAuthRoute ||
      isSupportRoute ||
      /^\/api\/notes\/[^/]+$/.test(path) ||
      /^\/api\/interview-profiles\/[^/]+$/.test(path) ||
      /^\/api\/interview-profiles\/[^/]+\/activate$/.test(path) ||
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
      path === "/api/deepgram" ||
      path === "/deepgram" ||
      path === "/api/deepgram/ask" ||
      path === "/deepgram/ask" ||
      path === "/api/completion" ||
      path === "/completion"
    ) {
      const response = await handleCompletion(request, env, ctx);
      return withCors(response, request, env);
    }

    if (isSupportRoute) {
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
        env,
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
        env,
      );
    }

    const csrfFailure = csrfCheck(request, env);
    if (csrfFailure) {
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
        env,
      );
    }

    const dispatch = async (): Promise<Response> => {
      if (path === "/api/health" && request.method === "GET") {
        return handleHealth(request, env);
      }

      if (path === "/api/notes" && request.method === "GET") {
        return handleGetNotes(request, env, ctx, url);
      }
      if (path === "/api/notes" && request.method === "POST") {
        return handleCreateNote(request, env, ctx);
      }
      const deleteNoteMatch = path.match(/^\/api\/notes\/([^/]+)$/);
      if (deleteNoteMatch && request.method === "DELETE") {
        return handleDeleteNote(request, env, ctx, deleteNoteMatch[1]);
      }

      if (path === "/api/interview-context" && request.method === "GET") {
        return handleGetInterviewContext(request, env, ctx);
      }
      if (path === "/api/interview-context" && request.method === "PATCH") {
        return handlePatchInterviewContext(request, env, ctx);
      }

      if (path === "/api/interview-profiles" && request.method === "GET") {
        return handleListInterviewProfiles(request, env, ctx);
      }
      if (path === "/api/interview-profiles" && request.method === "POST") {
        return handleCreateInterviewProfile(request, env, ctx);
      }
      {
        const m = path.match(/^\/api\/interview-profiles\/([^/]+)\/activate$/);
        if (m && request.method === "POST") {
          return handleActivateInterviewProfile(request, env, ctx, m[1]);
        }
      }
      {
        const m = path.match(/^\/api\/interview-profiles\/([^/]+)$/);
        if (m && request.method === "PATCH") {
          return handleUpdateInterviewProfile(request, env, ctx, m[1]);
        }
        if (m && request.method === "DELETE") {
          return handleDeleteInterviewProfile(request, env, ctx, m[1]);
        }
      }

      if (path === "/api/export" && request.method === "POST") {
        return handleExport(request, env, ctx);
      }

      if (path === "/api/usage/me" && request.method === "GET") {
        return handleUsageMe(request, env, ctx, url);
      }
      if (path === "/api/usage/report" && request.method === "POST") {
        return handleUsageReport(request, env, ctx);
      }

      if (path === "/api/sessions/start" && request.method === "POST") {
        return handleSessionStart(request, env, ctx);
      }
      if (path === "/api/sessions/end" && request.method === "POST") {
        return handleSessionEnd(request, env, ctx);
      }
      // Bulk-end: client uses this to recover from a "you already have N
      // active sessions" 409 caused by an earlier hard-killed process whose
      // end ping never fired. Always idempotent.
      if (path === "/api/sessions/end-all" && request.method === "POST") {
        return handleSessionEndAll(request, env, ctx);
      }
      if (path === "/api/sessions/heartbeat" && request.method === "POST") {
        return handleSessionHeartbeat(request, env, ctx);
      }
      if (path === "/api/events/track" && request.method === "POST") {
        return handleEventTrack(request, env, ctx);
      }

      // Announcements (banners / popups).
      if (path === "/api/announcements/active" && request.method === "GET") {
        return handleActiveAnnouncements(request, env, ctx);
      }
      {
        const m = path.match(/^\/api\/announcements\/([^/]+)\/dismiss$/);
        if (m && request.method === "POST") {
          return handleDismissAnnouncement(request, env, ctx, m[1]);
        }
      }
      {
        const m = path.match(/^\/api\/announcements\/([^/]+)\/ack$/);
        if (m && request.method === "POST") {
          return handleAckAnnouncement(request, env, ctx, m[1]);
        }
      }

      if (path === "/api/sso/desktop/start" && request.method === "GET") {
        return handleDesktopSsoStart(request, env);
      }
      if (path === "/api/sso/desktop/complete" && request.method === "GET") {
        return handleDesktopSsoComplete(request, env);
      }
      if (
        path === "/api/sso/desktop/exchange" &&
        (request.method === "POST" || request.method === "GET")
      ) {
        return handleDesktopSsoExchange(request, env);
      }

      if (isAuthRoute) {
        try {
          return await auth(env, ctx).handler(request);
        } catch (e) {
          console.error(
            "[Worker] Auth error:",
            e instanceof Error ? e.message : "unknown",
          );
          return jsonResponse({ error: "Authentication error" }, 500);
        }
      }

      return jsonResponse({ error: "Not found" }, 404);
    };

    try {
      const response = await dispatch();
      return withCors(response, request, env);
    } catch (e) {
      console.error(
        "[Worker] Route error:",
        e instanceof Error ? e.message : "unknown",
      );
      return withCors(
        jsonResponse({ error: "Internal server error" }, 500),
        request,
        env,
      );
    }
  },
};
