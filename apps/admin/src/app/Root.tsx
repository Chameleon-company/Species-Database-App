import { lazy, Suspense, useState } from "react";
import { Outlet, useLocation } from "@tanstack/react-router";
import { hasAdminSession } from "../shared/api/adminSession";
import { useLanguage } from "../useLanguage";

const Toaster = lazy(() => import("@sda/ui/components/sonner").then(({ Toaster }) => ({ default: Toaster })));

/** The toast region. It loads with the first signed-in page and stays mounted after a sign-out. */
function Toasts() {
  const { t } = useLanguage();
  const { pathname } = useLocation();
  const inAdmin = pathname !== "/admin-login" && hasAdminSession();
  const [mounted, setMounted] = useState(inAdmin);
  if (inAdmin && !mounted) setMounted(true);

  if (!mounted) return null;
  return (
    <Suspense>
      <Toaster
        position="bottom-center"
        richColors
        closeButton
        closeLabel={t("close")}
        containerAriaLabel={t("notifications")}
      />
    </Suspense>
  );
}

export default function Root() {
  return (
    <>
      <Outlet />
      <Toasts />
    </>
  );
}
