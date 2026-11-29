# The unsaved prompt

The prompt covers the navigations of the browser and of the router: Back, Forward, a link and a reload.
The species, media and user forms use it.
Escape, a click outside and Cancel close the media and user dialogs with no question, because the user closes the dialog on purpose.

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
