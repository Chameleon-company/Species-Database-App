import { createRootRoute, Navigate, redirect } from "@tanstack/react-router";
import Root from "../app/Root";

const HASH_PATH = /^\/(?![/\\])/;

export const Route = createRootRoute({
  beforeLoad: ({ location }) => {
    if (HASH_PATH.test(location.hash)) throw redirect({ href: location.hash, replace: true });
  },
  component: Root,
  notFoundComponent: () => <Navigate to="/" replace />,
});
