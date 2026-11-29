import { createRouter } from "@tanstack/react-router";
import PageFailed from "./app/PageFailed";
import PageSkeleton from "./shared/ui/PageSkeleton";
import { routeTree } from "./routeTree.gen";

/** Keeps each search value as text. The default parser reads it as JSON, and `1.50` becomes `1.5`. */
const parseSearch = (search: string) => Object.fromEntries(new URLSearchParams(search));

const stringifySearch = (search: Record<string, unknown>) => {
  const values = Object.entries(search)
    .filter(([, value]) => value !== undefined && value !== "")
    .map(([key, value]) => [key, String(value)]);
  const query = new URLSearchParams(values).toString();
  return query && `?${query}`;
};

export const router = createRouter({
  routeTree,
  parseSearch,
  stringifySearch,
  defaultPendingComponent: PageSkeleton,
  defaultPendingMs: 0,
  defaultPendingMinMs: 0,
  defaultErrorComponent: PageFailed,
  defaultRemountDeps: ({ params }) => params,
});

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}
