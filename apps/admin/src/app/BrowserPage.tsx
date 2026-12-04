import type { ReactNode } from "react";
import { ClientOnly } from "@tanstack/react-router";
import { LanguageProvider } from "../LanguageContext";
import ShellSkeleton from "./ShellSkeleton";

/** Renders its children in the browser only, because the language and the session are in `localStorage`. */
export default function BrowserPage({ children }: { children: ReactNode }) {
  return (
    <ClientOnly fallback={<ShellSkeleton />}>
      <LanguageProvider>{children}</LanguageProvider>
    </ClientOnly>
  );
}
