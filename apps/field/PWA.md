# Field app install and updates

`vite-plugin-pwa` generates the manifest and the service worker in `pwa.ts`.

## Name

Chrome picks the installed name by its own interface language, and has no Tetum interface.
`pwa.ts` maps the Tetum name to `tet`, `pt` and `id`.
A phone in Portuguese or Indonesian shows the Tetum name, and every other phone shows the English name.
`Fini` is the short name in both languages.
Chrome supports localised names from version 148, and older versions show the English name.
The key format is in [Chrome's manifest localization post](https://developer.chrome.com/blog/manifest-localization).
Plain string values work, and Chrome 150 on Linux installs the Tetum name for `pt` and `id`.
The manifest `id` is `/`, because the app is served from the site root.

## Icons

`public/icons` holds the FINI mark from `apps/field-legacy/Assets/Images/Camouflage18/image.png` on its own background, `#e2ecdd`.
The mark is 64% of the width in the `any` icons.
It is 62% of the width in the `maskable` icon, inside the 80% safe circle.
To change the mark, replace all three files at the same sizes.

## Updates

A new service worker waits until the user taps Update in the prompt.
The page reloads only after that tap.
Close hides the prompt until the app next becomes visible or comes online.
The prompt stays in other open tabs, and those tabs keep working until the user taps Update in them too.
That works because the app has no lazy chunks.

## Precache

The service worker precaches HTML, JS and CSS files only.
It caches no API data, photos or videos.
