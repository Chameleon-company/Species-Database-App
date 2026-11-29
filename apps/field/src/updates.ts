interface Updates {
  serviceWorker: ServiceWorkerContainer;
  /** Shows the prompt. `accept` activates the waiting version and reloads this page. */
  prompt: (accept: () => void) => void;
  reload: () => void;
}

/**
 * Registers `/sw.js` and calls `prompt` each time a version waits behind the one that controls this
 * page. Reloads only after `accept`. When another page activates the waiting version, this page
 * keeps running, and `accept` reloads it at once. Returns the registration.
 */
export async function startUpdates({
  serviceWorker,
  prompt,
  reload,
}: Updates): Promise<ServiceWorkerRegistration> {
  const registration = await serviceWorker.register("/sw.js");
  let accepted = false;
  const accept = () => {
    if (!registration.waiting) return reload();
    accepted = true;
    registration.waiting.postMessage({ type: "SKIP_WAITING" });
  };
  const promptWhenInstalled = (worker: ServiceWorker | null) => {
    if (worker?.state === "installed" && serviceWorker.controller) prompt(accept);
  };
  const watch = (worker: ServiceWorker | null) =>
    worker?.addEventListener("statechange", () => promptWhenInstalled(worker));
  serviceWorker.addEventListener("controllerchange", () => {
    if (accepted) reload();
  });
  registration.addEventListener("updatefound", () => watch(registration.installing));
  watch(registration.installing);
  promptWhenInstalled(registration.waiting);
  return registration;
}
