import { lazy, Suspense, useState } from "react";
import { Navigate, Route, Routes, useMatch } from "react-router-dom";
import { useLanguage } from "../useLanguage";
import { hasAdminSession } from "../shared/api/adminSession";
import PageSkeleton from "../shared/ui/PageSkeleton";
import { GuestOnly, RequireAdmin } from "./layout/routeGuards";
import PageBoundary from "./PageBoundary";
import { loadAdminLayout, loadLoginPage, PAGES } from "./pages";

const AdminLayout = lazy(loadAdminLayout);
const LoginPage = lazy(loadLoginPage);
const PAGE_ROUTES = PAGES.map(({ path, load }) => ({ path, Page: lazy(load) }));
const Toaster = lazy(() => import("@sda/ui/components/sonner").then(({ Toaster }) => ({ default: Toaster })));

/** The toast region. It loads with the first signed-in page and stays mounted after a sign-out. */
function Toasts() {
  const { t } = useLanguage();
  const inAdmin = useMatch("/admin-login") === null && hasAdminSession();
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

export default function App() {
  return (
    <PageBoundary>
      <Suspense fallback={hasAdminSession() ? <PageSkeleton /> : null}>
        <Routes>
          <Route
            path="/admin-login"
            element={
              <GuestOnly>
                <LoginPage />
              </GuestOnly>
            }
          />
          <Route
            element={
              <RequireAdmin>
                <AdminLayout />
              </RequireAdmin>
            }
          >
            {PAGE_ROUTES.map(({ path, Page }) => (
              <Route key={path} path={path} element={<Page />} />
            ))}
          </Route>
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </Suspense>
      <Toasts />
    </PageBoundary>
  );
}
