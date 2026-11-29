interface Updates {
  serviceWorker: ServiceWorkerContainer;
  /** Shows the prompt. `accept` activates the waiting version and reloads this page. */
  prompt: (accept: () => void) => void;
  /** Runs after `accept`, until the page reloads. */
  activating: () => void;
  /** Runs when the accepted version fails. No version waits, so the prompt has nothing to offer. */
  failed: () => void;
  reload: () => void;
}

/**
 * Registers `sw.js` and calls `prompt` each time a version waits behind the one that controls this
 * page. Reloads only after `accept`. When another page activates the waiting version, this page
 * keeps running, and `accept` reloads it at once. When the accepted version turns redundant, the
 * prompt offers the version that waits now, or `failed` runs. Returns a function that shows the prompt again when
 * a version still waits, and checks for a newer one.
 */
export async function startUpdates({
  serviceWorker,
  prompt,
  activating,
  failed,
  reload,
}: Updates): Promise<() => void> {
  const registration = await serviceWorker.register(`${import.meta.env.BASE_URL}sw.js`);
  let accepted: ServiceWorker | null = null;
  const accept = () => {
    activating();
    if (!registration.waiting) return reload();
    accepted = registration.waiting;
    accepted.postMessage({ type: "SKIP_WAITING" });
  };
  const promptWhenInstalled = (worker: ServiceWorker | null) => {
    if (worker?.state === "installed" && worker !== accepted && serviceWorker.controller)
      prompt(accept);
  };
  const changed = (worker: ServiceWorker) => {
    if (worker.state === "redundant" && worker === accepted) {
      accepted = null;
      if (registration.waiting) promptWhenInstalled(registration.waiting);
      else failed();
    } else promptWhenInstalled(worker);
  };
  const watch = (worker: ServiceWorker | null) =>
    worker?.addEventListener("statechange", () => changed(worker));
  serviceWorker.addEventListener("controllerchange", () => {
    if (accepted) reload();
  });
  registration.addEventListener("updatefound", () => watch(registration.installing));
  watch(registration.installing);
  watch(registration.waiting);
  promptWhenInstalled(registration.waiting);
  return () => {
    promptWhenInstalled(registration.waiting);
    registration.update().catch(() => undefined);
  };
}
