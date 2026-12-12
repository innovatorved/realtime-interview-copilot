import { createAuthClient } from "better-auth/react";
import { notifyLogout } from "./auth-events";
import { BACKEND_API_URL } from "./constant";

const SESSION_TOKEN_STORAGE_KEY = "ric_bearer_token";

export function getStoredSessionToken(): string | null {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage.getItem(SESSION_TOKEN_STORAGE_KEY);
  } catch {
    return null;
  }
}

export function setStoredSessionToken(token: string): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(SESSION_TOKEN_STORAGE_KEY, token);
  } catch {
    /* ignore storage errors */
  }
}

export function clearStoredSessionToken(): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.removeItem(SESSION_TOKEN_STORAGE_KEY);
  } catch {
    /* ignore storage errors */
  }
}

export interface AppSessionUser {
  id?: string;
  email?: string | null;
  name?: string | null;
  isBanned?: boolean;
  isApproved?: boolean;
}

export function asAppSessionUser(user: unknown): AppSessionUser | undefined {
  if (!user || typeof user !== "object") return undefined;
  return user as AppSessionUser;
}

export function isApprovedSessionUser(user: unknown): boolean {
  const u = asAppSessionUser(user);
  return Boolean(u?.id && !u.isBanned && u.isApproved === true);
}

export const authClient = createAuthClient({
  baseURL: `${BACKEND_API_URL}/api/auth`,
  sessionOptions: {
    refetchOnWindowFocus: false,
  },
  fetchOptions: {
    auth: {
      type: "Bearer",
      token: () => getStoredSessionToken() ?? "",
    },
  },
});

export async function signOutAndTrack(): Promise<void> {
  try {
    await authClient.signOut();
  } catch {
    /* ignore sign-out network errors */
  } finally {
    clearStoredSessionToken();
    notifyLogout();
  }
}
