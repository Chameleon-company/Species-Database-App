import type { RouterHistory } from "@tanstack/react-router";

const IGNORE_BLOCKER = { ignoreBlocker: true };

/**
 * Blocks a navigation to another path while `dirty` returns true, and calls `ask` with a function
 * that repeats it. The browser asks before it closes or reloads the page. The block ends when the
 * path changes. A navigation with `ignoreBlocker` passes. Returns the unblock function. See
 * ./UNSAVED.md. A Back or Forward to an entry that the router did not write passes too.
 */
export function blockUnsaved(history: RouterHistory, dirty: () => boolean, ask: (leave: () => void) => void): () => void {
  const { pathname } = history.location;
  const unsaved = () => history.location.pathname === pathname && dirty();

  return history.block({
    enableBeforeUnload: unsaved,
    blockerFn: ({ action, currentLocation, nextLocation }) => {
      if (nextLocation.pathname === pathname || !unsaved()) return false;
      const { href, state } = nextLocation;
      const steps = state.__TSR_index - currentLocation.state.__TSR_index;
      const popped = action !== "PUSH" && action !== "REPLACE";
      if (popped && !steps) return false;
      ask(() => {
        if (action === "PUSH") history.push(href, state, IGNORE_BLOCKER);
        else if (action === "REPLACE") history.replace(href, state, IGNORE_BLOCKER);
        else history.go(steps, IGNORE_BLOCKER);
      });
      return true;
    },
  });
}
