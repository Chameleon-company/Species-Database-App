import { render } from "preact";
import { App } from "./app.tsx";
import { UpdatePrompt } from "./update-prompt.tsx";
import { startUpdates } from "./updates.ts";
import "./index.css";

const root = document.getElementById("app");
if (root) render(<App />, root);

/**
 * Registers the service worker and checks for a new version when the app comes back or online.
 * Close moves focus to `focusTarget` before it removes the prompt.
 */
async function setUpUpdates(promptRoot: Element, focusTarget: HTMLElement | null) {
  const close = () => {
    focusTarget?.focus({ preventScroll: true });
    render(null, promptRoot);
  };
  const show = (pending: boolean, onUpdate: () => void) =>
    render(<UpdatePrompt pending={pending} onUpdate={onUpdate} onClose={close} />, promptRoot);
  const checkForUpdate = await startUpdates({
    serviceWorker: navigator.serviceWorker,
    prompt: (accept) => show(false, accept),
    activating: () => show(true, () => undefined),
    failed: close,
    reload: () => window.location.reload(),
  });
  const check = () => {
    if (document.visibilityState === "visible") checkForUpdate();
  };
  document.addEventListener("visibilitychange", check);
  window.addEventListener("online", check);
  check();
}

const promptRoot = document.getElementById("update");
if (import.meta.env.PROD && promptRoot && "serviceWorker" in navigator) {
  const start = () =>
    void setUpUpdates(promptRoot, root).catch((error: unknown) =>
      console.error("Service worker registration failed", error),
    );
  if (document.readyState === "complete") start();
  else window.addEventListener("load", start, { once: true });
}
