import type { ReactNode } from "react";
import { Navigate, useLocation } from "react-router-dom";
import { clearAdminSession, hasAdminSession } from "../../shared/api/adminSession";

/** Redirects to the sign-in page without a session. Checks the session again on each navigation. */
export function RequireAdmin({ children }: { children: ReactNode }) {
  useLocation();

  if (!hasAdminSession()) {
    clearAdminSession();
    return <Navigate to="/admin-login" replace />;
  }
  return children;
}

export function GuestOnly({ children }: { children: ReactNode }) {
  if (hasAdminSession()) return <Navigate to="/" replace />;
  return children;
}
