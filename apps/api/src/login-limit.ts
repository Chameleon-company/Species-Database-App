const MAX_ATTEMPTS = 10;
const WINDOW_MS = 15 * 60 * 1000;
const MAX_NAMES = 10_000;

type Window = { attempts: number; endsAt: number };

/**
 * Wrong-password limit per sign-in name, held in memory. Names match without case.
 *
 * The first attempt for a name opens a window of `windowMs`. Once the window holds `maxAttempts`
 * attempts, `retryAfter` returns the whole seconds left in it, and 0 at all other times.
 * `attempt` returns the window it counted in. `refund` takes back one attempt from that window.
 * It does so only while that window is still the name's open window. At 0 attempts it drops it. `clear` drops the name's
 * window, after a successful sign-in. At most `maxNames` windows exist: ended windows go first, then the
 * oldest. See "Wrong-password limit" in ../../../docs/backend/API.md.
 */
export function createLoginLimit({
  now = Date.now,
  maxAttempts = MAX_ATTEMPTS,
  windowMs = WINDOW_MS,
  maxNames = MAX_NAMES,
} = {}) {
  const windows = new Map<string, Window>();
  const keyOf = (name: string) => name.toLowerCase();

  const open = (key: string) => {
    const window = windows.get(key);
    if (window && window.endsAt <= now()) windows.delete(key);
    return windows.get(key);
  };

  const makeRoom = () => {
    const time = now();
    for (const [key, window] of windows) if (window.endsAt <= time) windows.delete(key);
    for (const key of windows.keys()) {
      if (windows.size < maxNames) break;
      windows.delete(key);
    }
  };

  return {
    retryAfter(name: string) {
      const window = open(keyOf(name));
      return window && window.attempts >= maxAttempts
        ? Math.ceil((window.endsAt - now()) / 1000)
        : 0;
    },
    attempt(name: string): Window {
      const key = keyOf(name);
      const window = open(key);
      if (window) {
        window.attempts += 1;
        return window;
      }
      if (windows.size >= maxNames) makeRoom();
      const opened = { attempts: 1, endsAt: now() + windowMs };
      windows.set(key, opened);
      return opened;
    },
    refund(name: string, counted: Window) {
      const key = keyOf(name);
      const window = open(key);
      if (window !== counted) return;
      window.attempts -= 1;
      if (window.attempts <= 0) windows.delete(key);
    },
    clear(name: string) {
      windows.delete(keyOf(name));
    },
  };
}

export type LoginLimit = ReturnType<typeof createLoginLimit>;
