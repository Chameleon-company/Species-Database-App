# The unsaved prompt

Two prompts protect unsaved input.

- `UnsavedPrompt` asks before Back, Forward and a link.
- The browser's own prompt asks before a reload and before the tab closes.

The species, media and user forms use both.
Escape, a click outside and Cancel close the media and user dialogs with no question and lose the input.

`blockUnsaved` calls `history.block`, and `UnsavedPrompt` does not use `useBlocker` from TanStack Router.

On a browser Back or Forward, the browser changes the address before the router hears of it.
`useBlocker` waits for the answer before it moves the address back.
The address bar then shows the next page while the form is still open.
The cause is `onPushPopEvent` in `@tanstack/history` 1.162.5, which awaits `blockerFn` before it calls `history.go(-delta)`.

`blockUnsaved` answers "blocked" at once, and the router moves the address back at once.
It remembers the navigation and repeats it with `ignoreBlocker` when the user leaves.

A page path that differs from the path of the form also ends the browser's own prompt.
After the user leaves, the router can reload the document to fetch the files of a new deploy.
The browser does not ask a second time.
The browser's own prompt protects the input when the document reloads for another reason.

These navigations pass `ignoreBlocker`:

- the redirect to the sign-in page after a 401 or 403
- the sign-out
- the navigation after a save or a delete

A Back or Forward inside the page to an entry whose state another script wrote passes with no question.
That state holds no index, and the router cannot return from it.
The app writes no such entry.
For an entry in another document, the browser asks, as on a reload.
