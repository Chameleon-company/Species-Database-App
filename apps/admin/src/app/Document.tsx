import type { ReactNode } from "react";
import { HeadContent, Scripts } from "@tanstack/react-router";

/** The HTML page. `session.js` adds a class to `html` before React reads it. */
export default function Document({ children }: { children: ReactNode }) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <script src="/session.js" />
        <HeadContent />
      </head>
      <body>
        {children}
        <Scripts />
      </body>
    </html>
  );
}
