import type { ComponentType } from "react";
import { matchPath } from "react-router-dom";
import { hasAdminSession } from "../shared/api/adminSession";

type LoadPage = () => Promise<{ default: ComponentType }>;

export const loadLoginPage: LoadPage = () => import("../features/auth/LoginPage");
export const loadAdminLayout: LoadPage = () => import("./layout/AdminLayout");

/** Pages inside `AdminLayout`. `matchPath` picks the first match, so a fixed path comes before a parameter path. */
export const PAGES: readonly { path: string; load: LoadPage }[] = [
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

/**
 * Starts every import the current URL needs, so the layout and its page load in parallel.
 * A failed import is ignored here: `lazy` runs the same import and reports the failure.
 */
export function preloadCurrentPage(): void {
  const path = window.location.hash.replace(/^#/, "") || "/";
  const page = PAGES.find((candidate) => matchPath(candidate.path, path.split("?")[0]));
  const loads = hasAdminSession() ? [loadAdminLayout, page?.load] : [loadLoginPage];
  for (const load of loads) load?.().catch(() => undefined);
}
