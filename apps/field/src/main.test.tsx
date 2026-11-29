import type { ComponentChildren, VNode } from "preact";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { UpdatePromptProps } from "./update-prompt.tsx";

const render = vi.hoisted(() => vi.fn<(tree: unknown, root: unknown) => void>());
vi.mock("preact", async (original) => ({
  ...(await original<typeof import("preact")>()),
  render,
}));

type Props = {
  "aria-disabled"?: boolean;
  class?: string;
  onClick?: () => void;
  children?: ComponentChildren;
  lang?: string;
};

const nodes = (tree: unknown): VNode<Props>[] => {
  if (Array.isArray(tree))
    return tree.reduce<VNode<Props>[]>((all, node) => [...all, ...nodes(node)], []);
  if (typeof tree !== "object" || tree === null) return [];
  const node = tree as VNode<Props>;
  if (typeof node.type === "function")
    return nodes((node.type as (props: Props) => unknown)(node.props));
  return [node, ...nodes(node.props.children)];
};

const buttons = (tree: unknown) => nodes(tree).filter(({ type }) => type === "button");
const texts = (tree: unknown) =>
  nodes(tree)
    .filter(({ type }) => type === "span")
    .map(({ props }) => `${props.lang}: ${props.children as string}`);

const setUp = async ({ production = true, readyState = "complete", fail = false } = {}) => {
  vi.stubEnv("PROD", production);
  const app = { focus: vi.fn() };
  const update = {};
  const document = Object.assign(new EventTarget(), {
    readyState,
    visibilityState: "visible",
    getElementById: (id: string) => (id === "app" ? app : update),
  });
  const reload = vi.fn();
  const window = Object.assign(new EventTarget(), { location: { reload } });
  const waiting = Object.assign(new EventTarget(), { state: "installed", postMessage: vi.fn() });
  const registration = Object.assign(new EventTarget(), {
    waiting,
    installing: null,
    update: vi.fn(() => Promise.resolve()),
  });
  const register = vi.fn(() =>
    fail ? Promise.reject(new Error("insecure")) : Promise.resolve(registration),
  );
  const serviceWorker = Object.assign(new EventTarget(), { controller: {}, register });
  vi.stubGlobal("document", document);
  vi.stubGlobal("window", window);
  vi.stubGlobal("navigator", { serviceWorker });
  vi.resetModules();
  await import("./main.tsx");
  const settle = () => new Promise((resolve) => setTimeout(resolve));
  await settle();
  const prompts = () =>
    render.mock.calls.filter(([, root]) => root === update).map(([tree]) => tree);
  const last = () => prompts().slice(-1)[0] as VNode<UpdatePromptProps> | null;
  return { app, document, window, waiting, registration, register, reload, prompts, last, settle };
};

describe("main", () => {
  beforeEach(() => {
    render.mockClear();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it("renders the app into the page", async () => {
    const { app } = await setUp();
    expect(render).toHaveBeenCalledWith(expect.anything(), app);
  });

  it("checks for a new version right after it registers", async () => {
    const { registration } = await setUp();
    expect(registration.update).toHaveBeenCalledTimes(1);
  });

  it("registers no service worker outside a production build", async () => {
    const { register } = await setUp({ production: false });
    expect(register).not.toHaveBeenCalled();
  });

  it("waits for the page to load before it registers", async () => {
    const { register, window, settle } = await setUp({ readyState: "interactive" });
    expect(register).not.toHaveBeenCalled();
    window.dispatchEvent(new Event("load"));
    await settle();
    expect(register).toHaveBeenCalledTimes(1);
  });

  it("logs a failed registration", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const { prompts } = await setUp({ fail: true });
    expect(log).toHaveBeenCalledWith("Service worker registration failed", expect.any(Error));
    expect(prompts()).toEqual([]);
    log.mockRestore();
  });

  it("shows the prompt in English and Tetum", async () => {
    const { last } = await setUp();
    expect(buttons(last()).map(({ props }) => props["aria-disabled"])).toEqual([false, false]);
    expect(texts(last())).toEqual([
      "en: A new version is ready.",
      "tet: Versaun foun prontu ona.",
      "en: Update",
      "tet: Atualiza",
      "en: Close",
      "tet: Taka",
    ]);
  });

  it("moves focus to the page, then removes the prompt on Close", async () => {
    const { app, last, waiting } = await setUp();
    buttons(last())[1]?.props.onClick?.();
    expect(app.focus.mock.calls).toEqual([[{ preventScroll: true }]]);
    expect(last()).toBeNull();
    expect(waiting.postMessage).not.toHaveBeenCalled();
    const [removed] = render.mock.invocationCallOrder.slice(-1);
    expect(removed).toBeGreaterThan(app.focus.mock.invocationCallOrder[0] ?? Infinity);
  });

  it("makes both buttons idle on Update, until the page reloads", async () => {
    const { last, waiting } = await setUp();
    buttons(last())[0]?.props.onClick?.();
    expect(waiting.postMessage).toHaveBeenCalledWith({ type: "SKIP_WAITING" });
    expect(buttons(last()).map(({ props }) => props.onClick)).toEqual([undefined, undefined]);
    expect(buttons(last()).map(({ props }) => props["aria-disabled"])).toEqual([true, true]);
    const [update, close] = buttons(last()).map(({ props }) => props.class?.split(" "));
    expect(update).not.toContain("bg-primary");
    expect(update).toContain("text-primary");
    expect(close).toContain("opacity-60");
    expect(texts(last())).toContain("en: Loading...");
  });

  it("takes the prompt out of the pending state when the update fails", async () => {
    const { last, waiting } = await setUp();
    buttons(last())[0]?.props.onClick?.();
    waiting.state = "redundant";
    waiting.dispatchEvent(new Event("statechange"));
    expect(buttons(last()).map(({ props }) => props["aria-disabled"])).toEqual([false, false]);
    expect(texts(last())).toContain("en: Update");
    expect(buttons(last())[1]?.props.onClick).toBeTypeOf("function");
  });

  it.each(["visibilitychange", "online"])("checks for a new version on %s", async (event) => {
    const { document, window, registration, prompts } = await setUp();
    const before = [registration.update.mock.calls.length, prompts().length] as const;
    (event === "online" ? window : document).dispatchEvent(new Event(event));
    expect(registration.update).toHaveBeenCalledTimes(before[0] + 1);
    expect(prompts()).toHaveLength(before[1] + 1);
  });

  it("does not check while the page is hidden", async () => {
    const { document, window, registration } = await setUp();
    registration.update.mockClear();
    document.visibilityState = "hidden";
    document.dispatchEvent(new Event("visibilitychange"));
    window.dispatchEvent(new Event("online"));
    expect(registration.update).not.toHaveBeenCalled();
  });
});
