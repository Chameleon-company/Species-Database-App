import { createRootRoute, redirect } from "@tanstack/react-router";
import BrowserPage from "../app/BrowserPage";
import Document from "../app/Document";
import PageFailed from "../app/PageFailed";
import Root from "../app/Root";
import ShellSkeleton from "../app/ShellSkeleton";
import { hashPath } from "../app/hashPath";
import css from "../index.css?url";

const fonts = "https://fonts.googleapis.com/css2?family=DM+Sans:wght@400;500;600;700&display=swap";

export const Route = createRootRoute({
  beforeLoad: ({ location }) => {
    const path = hashPath(location.hash);
    if (path) throw redirect({ href: path, replace: true });
  },
  head: () => ({
    meta: [
      { charSet: "utf-8" },
      { name: "viewport", content: "width=device-width, initial-scale=1.0" },
      { title: "Species Database Project" },
    ],
    links: [
      { rel: "icon", type: "image/svg+xml", href: "/vite.svg" },
      { rel: "preconnect", href: "https://fonts.googleapis.com" },
      { rel: "preconnect", href: "https://fonts.gstatic.com", crossOrigin: "anonymous" },
      { rel: "stylesheet", href: fonts },
      { rel: "stylesheet", href: css },
    ],
    scripts: [{ src: "https://accounts.google.com/gsi/client", async: true }],
  }),
  shellComponent: Document,
  component: () => (
    <BrowserPage>
      <Root />
    </BrowserPage>
  ),
  pendingComponent: ShellSkeleton,
  errorComponent: () => (
    <BrowserPage>
      <PageFailed />
    </BrowserPage>
  ),
});
