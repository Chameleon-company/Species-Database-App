import type { ComponentType } from "react";
import { matchRoutes } from "react-router-dom";
import { hasAdminSession } from "../shared/api/adminSession";

type LoadPage = () => Promise<{ default: ComponentType }>;

export const loadLoginPage: LoadPage = () => import("../features/auth/LoginPage");
export const loadAdminLayout: LoadPage = () => import("./layout/AdminLayout");

type PageRoute = { path: string; load: LoadPage };

/** Pages inside `AdminLayout`. The router ranks the paths, so their order does not matter. */
export const PAGES: PageRoute[] = [
  { path: "/", load: () => import("../features/home/HomePage") },
  { path: "/species", load: () => import("../features/species/SpeciesListPage") },
  { path: "/species/new", load: () => import("../features/species/SpeciesFormPage") },
  { path: "/species/import", load: () => import("../features/species/SpeciesImportPage") },
  { path: "/species/:id", load: () => import("../features/species/SpeciesFormPage") },
  { path: "/media", load: () => import("../features/media/MediaPage") },
  { path: "/users", load: () => import("../features/users/UsersPage") },
  { path: "/analytics", load: () => import("../features/analytics/AnalyticsPage") },
  { path: "/audit", load: () => import("../features/audit/AuditPage") },
];

const start = (load: LoadPage) => void load().catch(() => undefined);

/**
 * Starts the imports for a page and for its layout in parallel. A path with no page starts the
 * home page. The router redirects such a path to it. A failed import does nothing here. `lazy`
 * runs the same import and reports the failure.
 */
export function preloadPage(path: string): void {
  const pathname = path.split(/[?#]/)[0] || "/";
  start(loadAdminLayout);
  const match = matchRoutes(PAGES, pathname) ?? matchRoutes(PAGES, "/");
  if (match) start(match[0].route.load);
}

/** Starts the imports for the current URL: the page with a session, the sign-in page without one. */
export function preloadCurrentPage(): void {
  if (hasAdminSession()) preloadPage(window.location.hash.slice(1));
  else start(loadLoginPage);
}
