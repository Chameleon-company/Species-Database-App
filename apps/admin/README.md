# Admin dashboard

This app is the admin dashboard for the Species Database App.
Authorised admins use it to manage the data behind the field app and PWA for the Rai Matak reforestation program.
General users and field users have no access to it.

## What admins do here

- Add, edit and delete species in English and Tetum.
- Upload species data in bulk from an Excel file.
- Manage media records (images and videos for each species).
- Manage admin users and roles.
- Read usage analytics.
- Audit a spreadsheet before an import.

## Tech stack

| Part | Choice |
| --- | --- |
| Framework | TanStack Start in SPA mode, with React 19, TypeScript and Vite |
| Components | shadcn/ui (Radix, `new-york` style) from the `@sda/ui` workspace package |
| Routing | TanStack Router, the router of Start, pinned exactly because `blockUnsaved` depends on its history |
| Styling | Tailwind CSS v4 with the theme tokens in `packages/ui/src/styles/globals.css` |
| Forms | TanStack Form |
| Server data | TanStack Query |
| Tables | TanStack Table v9, through `@sda/ui/components/data-table` |
| Icons | lucide-react |
| Toasts | sonner |
| Sign-in | Username and password, or Google Identity |
| API | The Flask API in `services/flask-api` |

## Overview diagram

<img width="970" height="469" alt="Admin dashboard overview" src="https://github.com/user-attachments/assets/3d3b65ca-b421-492c-a820-b4712aa422f5" />

## Project structure

```text
public/session.js            hides the page skeleton when nobody is signed in
src/
├── router.tsx               router options
├── routes/                  one file for each route, with the auth guards
├── routeTree.gen.ts         generated from routes/
├── app/
│   ├── Document.tsx         the HTML page
│   ├── BrowserPage.tsx      what renders in the browser only, with the language
│   ├── ShellSkeleton.tsx    the skeleton in the built page
│   ├── Root.tsx             the page and the toast region
│   ├── PageFailed.tsx       error page with a retry for a failed chunk
│   ├── hashPath.ts          the path in an old hash link
│   ├── queryClient.ts       TanStack Query defaults
│   └── layout/              sidebar, top bar, logout
├── shared/
│   ├── api/                 adminFetch, session, requestJson and ApiError
│   ├── form/                useAppForm, the shadcn-bound text field and the unsaved prompt
│   └── ui/                  Page, page skeleton, SearchField, ConfirmDialog, LoadError,
│                            FileDropzone, LanguageSwitch, table texts
├── features/
│   ├── home/                dashboard with the species table
│   ├── species/             list, create and edit form, spreadsheet import
│   ├── media/               media table, add and edit dialog, preview
│   ├── users/               user table and dialog
│   ├── analytics/           usage counters and per-user activity
│   ├── audit/               spreadsheet audit report
│   └── auth/                login page and Google Identity
├── translations.ts          { key: { en, tet } } view of the @sda/i18n catalogs
├── LanguageContext.tsx      language provider
└── useLanguage.ts           language hook that gives lang, setLang and t
```

Each feature folder holds its own `api.ts` with the queries and mutations for that feature.
Pages take `t` from `useLanguage()`.
The English and Tetum text lives in `packages/i18n/messages`.
Pages import shadcn components from `@sda/ui/components/<name>` and never through an index file.

Shared components live in `packages/ui`.
Other apps in the workspace can use them too.
To add a shadcn component, run `pnpm dlx shadcn@latest add <name>` in `apps/admin`.
The CLI writes the component into `packages/ui/src/components`.
After that, change its `import { cn } from "cn"` line to `import { cn } from "#lib/utils"`.
Then run `pnpm format` from the repository root, so Oxfmt formats the new file.
The `cn` in `#lib/utils` knows the theme's custom font sizes.
`packages/ui/cn.config.mjs` names the same sizes as `packages/ui/src/styles/globals.css`.
After a change to them, or after an upgrade of `cn`, run `pnpm --filter @sda/ui gen:cn`.
The script regenerates `packages/ui/src/lib/cn-tables.ts`.

## Pages and chunks

Each page is its own JavaScript chunk.
To add a page, add a file to `src/routes`.
`src/routes/$.tsx` takes every path with no page and opens the home page, as the old admin did.
The file name sets the path, and the files in `src/routes/_admin` need a session.
The dev server and the build write `src/routeTree.gen.ts` from these files.
Commit that file and never edit it by hand.
CI fails when it is out of date.
The sign-in page loads no layout, no TanStack Query and no toasts.
Put every page that uses a query in `src/routes/_admin`.
Only `AdminLayout` provides TanStack Query.

The build renders `src/app/Document.tsx` into `dist/client/index.html`, and the app has no HTML file.
The hosts serve `dist/client`.
The build also writes `dist/server`, which nothing serves.
The page shows a skeleton before React starts.
Everything else renders inside `ClientOnly`, because the session and the language are in `localStorage`.
The skeleton must run no hook, because the build renders it without the language provider.
The build renders the page at `/admin-login`, so the page preloads the sign-in chunks only.
`public/session.js` runs before the first paint and hides the skeleton when no session exists.
The hosts send no Content-Security-Policy today.
Start adds inline scripts to the page, so a policy with `script-src 'self'` needs their hashes.
Its name has no hash, and `nginx.conf` and `render.yaml` send `no-cache` for it.
The browser then checks it again on each page load, and that request blocks the first paint.
A chunk that fails to load reloads the page once, because a new deploy replaces the chunks.
`lazyRouteComponent` of TanStack Router does that reload.
`src/router.test.ts` checks that function.
`build.test.ts` checks that the build gives each page its own chunk.
If the load fails again, the page shows a retry.
The retry reloads the page.

The old hash links, such as `/#/species/5`, redirect to the path URL.

## Local environment

The admin dashboard reads the `.env` file in the repository root.
It uses `VITE_API_BASE`, `VITE_API_URL` and `VITE_GOOGLE_CLIENT_ID`.
See the root `README.md` for the values.

## Running the project locally

Start the backend API first.
Then run these commands from the repository root:

```
pnpm install
pnpm run dev:admin
```

## Deployment

`render.yaml` in the repository root defines the admin build.
It sends `no-cache` for the paths `/index.html` and `/session.js`.
Render does not document whether a header for `/index.html` covers a deep link such as `/species/5`.
See the Deployment section of the root `README.md`.
