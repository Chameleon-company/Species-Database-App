import { createFileRoute, redirect } from "@tanstack/react-router";
import LoginPage from "../features/auth/LoginPage";
import { hasAdminSession } from "../shared/api/adminSession";

export const Route = createFileRoute("/admin-login")({
  beforeLoad: () => {
    if (hasAdminSession()) throw redirect({ to: "/", replace: true });
  },
  component: LoginPage,
});
