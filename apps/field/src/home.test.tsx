import type { Species } from "@sda/shared/species";
import { renderToString } from "preact-render-to-string";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Home, HomeView, type State } from "./home.tsx";

const hooks = vi.hoisted(() => ({
  setState: vi.fn<(state: unknown) => void>(),
  cleanUp: undefined as (() => void) | undefined,
}));
vi.mock("preact/hooks", () => ({
  useState: (state: unknown) => [state, hooks.setState],
  useEffect: (effect: () => () => void) => void (hooks.cleanUp = effect()),
}));

const settle = () => new Promise((resolve) => setTimeout(resolve));

const species = { common_name: "Ai Kameli", scientific_name: "Santalum album" } as Species;
const page = (state: State) => renderToString(<HomeView state={state} />);

describe("HomeView", () => {
  it("shows the species that loaded", () => {
    const html = page({ status: "ready", species });
    expect(html).toMatch(/<h1[^>]*>Ai Kameli</);
    expect(html).toContain("<i>Santalum album</i>");
  });

  it("says that the page loads", () => {
    expect(page({ status: "loading" })).toContain("Loading species…");
  });

  it("says that the list is empty", () => {
    expect(page({ status: "ready", species: undefined })).toContain("No species found.");
  });

  it("announces a failed load with its reason", () => {
    const html = page({ status: "error", message: "offline" });
    expect(html).toMatch(/<p role="alert"[^>]*>Could not load species. offline</);
  });
});

describe("Home", () => {
  afterEach(() => {
    hooks.setState.mockClear();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  const load = async (fetch: () => Promise<unknown>) => {
    vi.stubEnv("VITE_API_BASE", "https://api.test");
    vi.stubGlobal("fetch", fetch);
    Home();
    await settle();
    return hooks.setState.mock.calls;
  };

  it("shows the first species of the bundle", async () => {
    const json = () => Promise.resolve({ species_en: [species] });
    const calls = await load(() => Promise.resolve({ ok: true, json }));
    expect(calls).toEqual([[{ status: "ready", species }]]);
  });

  it.each([
    [new Error("offline"), "offline"],
    ["offline", "Unknown error"],
  ])("shows why the load failed for %s", async (reason, message) => {
    const calls = await load(() => Promise.reject(reason));
    expect(calls).toEqual([[{ status: "error", message }]]);
  });

  it("ignores a load that fails after the page is gone", async () => {
    let fail: (reason: Error) => void = () => undefined;
    await load(() => new Promise((_, reject) => (fail = reject)));
    hooks.cleanUp?.();
    fail(new Error("aborted"));
    await settle();
    expect(hooks.setState).not.toHaveBeenCalled();
  });
});
