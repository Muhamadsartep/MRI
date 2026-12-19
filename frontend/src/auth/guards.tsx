import type { ReactNode } from "react";
import { Navigate } from "react-router-dom";
import { BlockingFallback } from "../components/Loading";
import { ROLE_HOME, type Role } from "../types/role";
import { useAuth } from "./AuthContext";

/** Lets `role` (and administrators) through: signed-out users go to /login, other roles to their own portal. */
export function RequireRole({ role, children }: { role: Role; children: ReactNode }) {
  const { user, loading } = useAuth();
  if (loading) return <BlockingFallback label="Checking session…" />;
  if (!user) return <Navigate to="/login" replace />;
  if (user.role !== role && user.role !== "ADMIN") return <Navigate to={ROLE_HOME[user.role]} replace />;
  return children;
}

/** Sends signed-in users straight to their portal (used for `/` and `/login`). */
export function RedirectToPortal({ children }: { children?: ReactNode }) {
  const { user, loading } = useAuth();
  if (loading) return <BlockingFallback label="Checking session…" />;
  if (user) return <Navigate to={ROLE_HOME[user.role]} replace />;
  return children ?? <Navigate to="/login" replace />;
}
