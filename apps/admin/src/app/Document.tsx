import type { ReactNode } from "react";
import { HeadContent, ScriptOnce, Scripts } from "@tanstack/react-router";
import { sessionScript } from "./sessionScript";

/** The HTML page. `sessionScript` adds a class to `html` before React reads it. */
export default function Document({ children }: { children: ReactNode }) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <ScriptOnce>{sessionScript}</ScriptOnce>
        <HeadContent />
      </head>
      <body>
        {children}
        <Scripts />
      </body>
    </html>
  );
}
