type GoogleCredentialResponse = { credential: string };

type GoogleIdentity = {
  accounts: {
    id: {
      initialize: (config: { client_id: string; callback: (response: GoogleCredentialResponse) => void }) => void;
      renderButton: (parent: HTMLElement, options: { theme: string; size: string; width: string }) => void;
    };
  };
};

declare global {
  interface Window {
    google?: GoogleIdentity;
  }
}

/**
 * Renders the Google Identity button into `container` and calls `onCredential`
 * with each ID token. Returns false when the Google script is not loaded.
 * Does nothing when `container` already holds a rendered button.
 */
export function mountGoogleButton(container: HTMLElement, onCredential: (idToken: string) => void): boolean {
  const id = window.google?.accounts?.id;
  if (!id) return false;
  if (container.childElementCount > 0) return true;
  id.initialize({
    client_id: import.meta.env.VITE_GOOGLE_CLIENT_ID,
    callback: (response) => onCredential(response.credential),
  });
  id.renderButton(container, { theme: "outline", size: "large", width: "100%" });
  return true;
}

const warnNotLoaded = () => console.warn("Google Identity not loaded");

const SCRIPT_URL = "https://accounts.google.com/gsi/client";

function googleScript(): HTMLScriptElement {
  const existing = document.querySelector<HTMLScriptElement>(`script[src="${SCRIPT_URL}"]`);
  if (existing) return existing;
  const script = document.createElement("script");
  script.src = SCRIPT_URL;
  script.async = true;
  return document.head.appendChild(script);
}

/**
 * Mounts the Google button now, or once the GSI script loads. Adds that script to the page on the
 * first call. Warns in the console when it fails to load. Returns a cleanup that drops the pending
 * listeners.
 */
export function mountGoogleButtonWhenReady(container: HTMLElement, onCredential: (idToken: string) => void): () => void {
  if (mountGoogleButton(container, onCredential)) return () => undefined;
  const script = googleScript();
  const onLoad = () => {
    if (!mountGoogleButton(container, onCredential)) warnNotLoaded();
  };
  script.addEventListener("load", onLoad, { once: true });
  script.addEventListener("error", warnNotLoaded, { once: true });
  return () => {
    script.removeEventListener("load", onLoad);
    script.removeEventListener("error", warnNotLoaded);
  };
}

/** Clicks the rendered Google button inside `container`, which opens Google's sign-in. */
export function clickGoogleButton(container: HTMLElement | null) {
  container?.querySelector<HTMLElement>('[role="button"]')?.click();
}
