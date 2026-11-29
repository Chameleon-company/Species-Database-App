# Field app install and updates

`vite-plugin-pwa` generates the manifest and the service worker.
Its options are in `pwa.ts`.

## Name

Chrome picks the installed name by its own interface language.
Chrome has no Tetum interface.
`pwa.ts` gives the Tetum name to `tet`, `pt` and `id`.
A phone in Portuguese or Indonesian shows the Tetum name.
Every other phone shows the English name.
`Fini` is the short name in both languages.
Chrome supports localised names from version 148.
An older version shows the English name.
The key format is in [Chrome's manifest localization post](https://developer.chrome.com/blog/manifest-localization).
Plain string values work.
Chrome 150 on Linux installs the Tetum name for `pt` and `id`.
The manifest `id` is `/`, because the app is served from the site root.

## Icons

`public/icons` holds the FINI mark on its own background, `#e2ecdd`.
The mark comes from `apps/field-legacy/Assets/Images/Camouflage18/image.png`.
The mark is 64% of the width in the `any` icons.
It is 62% of the width in the `maskable` icon, inside the 80% safe circle.
To change the mark, replace all three files at the same sizes.

## Updates

The app registers the service worker after the page loads.
It then checks for a new version.
A new service worker waits until the user taps Update in the prompt.
The page reloads only after that tap.
Close hides the prompt until the app next becomes visible or comes online.
Close moves focus to the page.
After the tap on Update, both buttons do nothing until the page reloads.
Update shows Loading and loses its fill.
Close dims.
Another open tab keeps its prompt.
That tab also keeps working until the user taps Update in it.
This works because the app has no lazy chunks.
When an accepted update fails, the prompt comes back.
Update then activates the version that waits, or reloads the page to try again.

## Precache

The service worker precaches the manifest and the HTML, JS and CSS files.
It precaches nothing else.
It caches no API data, photos or videos.
An offline page load of any route gets `index.html` from the precache.
A path with a dot names a file, except `/index.html`.
The service worker never answers a missing file with `index.html`, because that is HTML with status 200.
For this reason, a route param never has a dot.

## Browsers

The app needs Chrome or Android WebView 111, because Tailwind CSS v4 needs it.
Safari needs 16.4 and Firefox needs 128.
The build target in `vite.config.ts` is Chrome 111.
An older browser shows the page with no styles, or no page.
SDA-F10 tests the app on the phones of the field teams.
