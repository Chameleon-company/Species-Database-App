import { render } from "preact";
import { App } from "./app.tsx";
import { UpdatePrompt } from "./update-prompt.tsx";
import { startUpdates } from "./updates.ts";

const root = document.getElementById("app");
if (root) render(<App />, root);

/** Registers the service worker and checks for a new version when the app comes back or online. */
async function setUpUpdates(promptRoot: Element) {
  const close = () => render(null, promptRoot);
  const checkForUpdate = await startUpdates({
    serviceWorker: navigator.serviceWorker,
    prompt: (accept) => render(<UpdatePrompt onUpdate={accept} onClose={close} />, promptRoot),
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
    void setUpUpdates(promptRoot).catch((error: unknown) =>
      console.error("Service worker registration failed", error),
    );
  if (document.readyState === "complete") start();
  else window.addEventListener("load", start, { once: true });
}
