import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { fetchMe, getErrorMessage, loginRequest, logoutRequest, setUnauthorizedHandler } from "../lib/api";
import type { AuthUser } from "../types/role";

interface AuthContextValue {
  /** The signed-in user, or null when signed out. */
  user: AuthUser | null;
  /** True until the first session check (`/api/auth/me`) has finished. */
  loading: boolean;
  sessionError: string | null;
  retrySession: () => void;
  /** Resolves with the user, or rejects with the API error (e.g. wrong password). */
  login: (username: string, password: string) => Promise<AuthUser>;
  logout: () => Promise<void>;
  /** Re-reads the signed-in user (e.g. after the signature image changed). Failures are ignored. */
  refreshUser: () => Promise<void>;
  /** Synchronously syncs the signed-in user's signatureUrl after upload/delete. */
  updateSignatureUrl: (signatureUrl: string | null) => void;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("useAuth must be used inside <AuthProvider>");
  return ctx;
}

/** The signed-in user. Only usable below a route guard that guarantees a session. */
export function useCurrentUser(): AuthUser {
  const { user } = useAuth();
  if (!user) throw new Error("useCurrentUser requires a signed-in user");
  return user;
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [loading, setLoading] = useState(true);
  const [sessionError, setSessionError] = useState<string | null>(null);
  const [sessionAttempt, setSessionAttempt] = useState(0);
  const retrySession = useCallback(() => {
    setSessionError(null);
    setLoading(true);
    setSessionAttempt((attempt) => attempt + 1);
  }, []);

  // Restore the session from the cookie on first load.
  useEffect(() => {
    const request = new AbortController();
    fetchMe({ silent: true, signal: request.signal })
      .then((u) => {
        if (!request.signal.aborted) setUser(u);
      })
      .catch((error: unknown) => {
        if (!request.signal.aborted) {
          setUser(null);
          setSessionError(getErrorMessage(error));
        }
      })
      .finally(() => {
        if (!request.signal.aborted) setLoading(false);
      });
    return () => {
      request.abort();
    };
  }, [sessionAttempt]);

  // Any 401 from the API means the session ended: drop the user and the route guards redirect to /login.
  useEffect(() => {
    setUnauthorizedHandler(() => setUser(null));
    return () => setUnauthorizedHandler(null);
  }, []);

  const login = useCallback(async (username: string, password: string) => {
    const u = await loginRequest(username, password);
    setUser(u);
    setSessionError(null);
    return u;
  }, []);

  const logout = useCallback(async () => {
    try {
      await logoutRequest();
    } catch {
      // The cookie may already be gone; either way this browser is signed out locally.
    }
    setUser(null);
  }, []);

  const refreshUser = useCallback(async () => {
    try {
      const u = await fetchMe({ silent: true });
      if (u) setUser(u);
    } catch {
      // Keep the current user; the next request surfaces a real connection problem.
    }
  }, []);

  const updateSignatureUrl = useCallback((signatureUrl: string | null) => {
    setUser((prev) => (prev ? { ...prev, signatureUrl } : prev));
  }, []);

  const value = useMemo(
    () => ({ user, loading, sessionError, retrySession, login, logout, refreshUser, updateSignatureUrl }),
    [user, loading, sessionError, retrySession, login, logout, refreshUser, updateSignatureUrl],
  );
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}
