import { translate, type Locale } from "@sda/i18n/translate";
import type { VitePWAOptions } from "vite-plugin-pwa";
import { green } from "./src/styles.ts";

export const themeColor = green;

const name = (locale: Locale) => translate(locale, "appName");
const shortName = (locale: Locale) => translate(locale, "appShortName");

/** Maps Tetum text onto the browser interface languages that Tetum speakers use. See ./PWA.md. */
const localized = (text: string) => ({ tet: text, pt: text, id: text });

/**
 * Web app manifest. English is the base; `*_localized` carries Tetum and is keyed by BCP 47 tag.
 * `vite-plugin-pwa` types omit `*_localized`, so the object is not typed as `ManifestOptions`.
 */
const manifest = {
  id: "/",
  name: name("en"),
  short_name: shortName("en"),
  name_localized: localized(name("tet")),
  lang: "en",
  display: "standalone" as const,
  background_color: "#e2ecdd",
  theme_color: themeColor,
  icons: [
    { src: "icons/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
    { src: "icons/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
    {
      src: "icons/icon-maskable-512.png",
      sizes: "512x512",
      type: "image/png",
      purpose: "maskable",
    },
  ],
};

/**
 * Matches a path and query whose path has a dot, except `/index.html`.
 * A match names a file, and the service worker does not answer it with the page.
 * No other route path has a dot.
 */
const filePath = /^(?!\/index\.html(?:\?|$))[^?]*\./;

/** Precaches the manifest and the HTML, JS and CSS only. A new service worker waits until the page tells it to activate. */
export const pwaOptions: Partial<VitePWAOptions> = {
  registerType: "prompt",
  injectRegister: false,
  manifest,
  includeManifestIcons: false,
  workbox: {
    globPatterns: ["**/*.{html,js,css}"],
    navigateFallbackDenylist: [filePath],
  },
};
