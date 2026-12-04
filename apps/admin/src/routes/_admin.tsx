import { createFileRoute, redirect } from "@tanstack/react-router";
import AdminLayout from "../app/layout/AdminLayout";
import { clearAdminSession, hasAdminSession } from "../shared/api/adminSession";

export const Route = createFileRoute("/_admin")({
  beforeLoad: () => {
    if (hasAdminSession()) return;
    clearAdminSession();
    throw redirect({ to: "/admin-login", replace: true });
  },
  component: AdminLayout,
});
