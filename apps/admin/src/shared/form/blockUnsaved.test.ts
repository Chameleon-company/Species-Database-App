import { createBrowserHistory } from "@tanstack/react-router";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { blockUnsaved } from "./blockUnsaved";

/** The parts of `window` that `createBrowserHistory` reads, with one entry list as the session history. */
const fakeWindow = () => {
  const listeners = new Map<string, (event: object) => void>();
  const entries: { href: string; state: unknown }[] = [{ href: "/species", state: null }];
  let index = 0;
  const go = (steps: number) => {
    index += steps;
    queueMicrotask(() => listeners.get("popstate")?.({}));
  };
  const write = (next: number) => (state: unknown, _: string, href?: string) => {
    entries[(index += next)] = { href: href ?? entries[index]!.href, state };
    entries.length = index + 1;
  };
  return {
    get location() {
      return { pathname: entries[index]!.href, search: "", hash: "" };
    },
    history: {
      entries,
      get state() {
        return entries[index]!.state;
      },
      get length() {
        return entries.length;
      },
      go,
      back: () => go(-1),
      forward: () => go(1),
      pushState: write(1),
      replaceState: write(0),
    },
    addEventListener: (name: string, listener: (event: object) => void) => listeners.set(name, listener),
    removeEventListener: (name: string) => listeners.delete(name),
    unload: () => {
      let prevented = false;
      listeners.get("beforeunload")?.({ preventDefault: () => (prevented = true) });
      return prevented;
    },
  };
};

const settle = () => new Promise((resolve) => setTimeout(resolve));

const openForm = async (dirty = true) => {
  const page = fakeWindow();
  const history = createBrowserHistory({ window: page });
  history.push("/species/new");
  await settle();
  const ask = vi.fn<(leave: () => void) => void>();
  blockUnsaved(history, () => dirty, ask);
  return { page, history, ask, path: () => page.location.pathname };
};

beforeEach(() => {
  vi.stubGlobal("document", {});
});

describe("blockUnsaved", () => {
  it("keeps the form path in the address bar while it asks on Back, and leaves on demand", async () => {
    const { page, ask, path } = await openForm();
    page.history.back();
    await settle();
    expect(ask).toHaveBeenCalledOnce();
    expect(path()).toBe("/species/new");
    ask.mock.calls[0]![0]();
    await settle();
    expect(path()).toBe("/species");
  });

  it("asks before a link, and leaves on demand", async () => {
    const { history, ask, path } = await openForm();
    history.push("/media");
    await settle();
    expect(path()).toBe("/species/new");
    ask.mock.calls[0]![0]();
    await settle();
    expect(path()).toBe("/media");
  });

  it("asks before a replace, and repeats it as a replace on demand", async () => {
    const { page, history, ask, path } = await openForm();
    const entries = page.history.length;
    history.replace("/media");
    await settle();
    expect(path()).toBe("/species/new");
    ask.mock.calls[0]![0]();
    await settle();
    expect(path()).toBe("/media");
    expect(page.history.length).toBe(entries);
  });

  it("asks again when the user stays and leaves later", async () => {
    const { page, ask, path } = await openForm();
    page.history.back();
    await settle();
    page.history.back();
    await settle();
    expect(ask).toHaveBeenCalledTimes(2);
    expect(path()).toBe("/species/new");
  });

  it("lets a change of the search on the same path pass", async () => {
    const { history, ask } = await openForm();
    history.push("/species/new?q=1");
    await settle();
    expect(ask).not.toHaveBeenCalled();
  });

  it("lets a Back to an entry that the router did not write pass", async () => {
    const { page, ask, path } = await openForm();
    page.history.entries[0] = { href: "/species", state: { other: 1 } };
    page.history.back();
    await settle();
    expect(ask).not.toHaveBeenCalled();
    expect(path()).toBe("/species");
  });

  it("lets the redirect to the sign-in page pass", async () => {
    const { history, ask, path } = await openForm();
    history.replace("/admin-login", undefined, { ignoreBlocker: true });
    await settle();
    expect(path()).toBe("/admin-login");
    expect(ask).not.toHaveBeenCalled();
  });

  it("asks before a reload on the form, and not after the user leaves it", async () => {
    const { page, history, ask } = await openForm();
    expect(page.unload()).toBe(true);
    history.push("/media");
    await settle();
    ask.mock.calls[0]![0]();
    await settle();
    expect(page.unload()).toBe(false);
  });

  it("asks nothing when no input is unsaved", async () => {
    const { page, history, ask, path } = await openForm(false);
    expect(page.unload()).toBe(false);
    history.push("/media");
    await settle();
    expect(path()).toBe("/media");
    expect(ask).not.toHaveBeenCalled();
  });
});
