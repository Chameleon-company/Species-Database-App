import { describe, expect, it, vi } from "vitest";
import { startUpdates } from "./updates.ts";

class FakeWorker extends EventTarget {
  posted: unknown[] = [];
  state = "installing";
  postMessage(message: unknown) {
    this.posted.push(message);
  }
}

class FakeRegistration extends EventTarget {
  update = vi.fn(() => Promise.resolve());
  installing: FakeWorker | null = null;
  waiting: FakeWorker | null = null;
  startInstall() {
    const worker = new FakeWorker();
    this.installing = worker;
    this.dispatchEvent(new Event("updatefound"));
    return worker;
  }
  finishInstall(worker: FakeWorker) {
    this.installing = null;
    this.waiting = worker;
    worker.state = "installed";
    worker.dispatchEvent(new Event("statechange"));
  }
  install() {
    const worker = this.startInstall();
    this.finishInstall(worker);
    return worker;
  }
}

class FakeContainer extends EventTarget {
  registration = new FakeRegistration();
  controller: object | null = {};
  register = () => Promise.resolve(this.registration);
  /** Another page, or `accept`, activates the waiting version. */
  activate() {
    this.registration.waiting = null;
    this.dispatchEvent(new Event("controllerchange"));
  }
}

const setUp = async (arrange: (container: FakeContainer) => void = () => undefined) => {
  const container = new FakeContainer();
  arrange(container);
  const reload = vi.fn();
  const activating = vi.fn();
  const prompts: (() => void)[] = [];
  const check = await startUpdates({
    serviceWorker: container as unknown as ServiceWorkerContainer,
    prompt: (accept) => prompts.push(accept),
    activating,
    reload,
  });
  return { container, reload, activating, prompts, check };
};

describe("startUpdates", () => {
  it("prompts when a new version installs behind the controlling one", async () => {
    const { container, prompts } = await setUp();
    container.registration.install();
    expect(prompts).toHaveLength(1);
  });

  it("prompts for a version that waited before the page opened", async () => {
    const { prompts } = await setUp(({ registration }) => {
      registration.install();
    });
    expect(prompts).toHaveLength(1);
  });

  it("prompts for a version that was installing when the page opened", async () => {
    const { container, prompts } = await setUp(({ registration }) => {
      registration.startInstall();
    });
    const { registration } = container;
    if (registration.installing) registration.finishInstall(registration.installing);
    expect(prompts).toHaveLength(1);
  });

  it("does not prompt again when a closed prompt's version activates", async () => {
    const { container, prompts } = await setUp();
    const worker = container.registration.install();
    container.activate();
    worker.state = "activating";
    worker.dispatchEvent(new Event("statechange"));
    expect(prompts).toHaveLength(1);
  });

  it("does not prompt on the first install", async () => {
    const { container, prompts } = await setUp((container) => {
      container.controller = null;
    });
    container.registration.install();
    expect(prompts).toEqual([]);
  });

  it("prompts again on a later check when the user closed the prompt", async () => {
    const { container, prompts, check } = await setUp();
    container.registration.install();
    check();
    expect(prompts).toHaveLength(2);
  });

  it("does not prompt again for a version the user accepted", async () => {
    const { container, prompts, check } = await setUp();
    container.registration.install();
    prompts[0]?.();
    check();
    expect(prompts).toHaveLength(1);
  });

  it("prompts for a newer version after the user accepted an older one", async () => {
    const { container, prompts } = await setUp();
    container.registration.install();
    prompts[0]?.();
    container.registration.install();
    expect(prompts).toHaveLength(2);
  });

  it("asks the browser for a newer version on each check", async () => {
    const { container, check } = await setUp();
    check();
    expect(container.registration.update).toHaveBeenCalledTimes(1);
  });

  it("does not reload while the user has not accepted", async () => {
    const { container, reload } = await setUp();
    container.registration.install();
    container.activate();
    expect(reload).not.toHaveBeenCalled();
  });

  it("asks the waiting version to activate, then reloads once it controls the page", async () => {
    const { container, reload, prompts } = await setUp();
    const worker = container.registration.install();
    prompts[0]?.();
    expect(worker.posted).toEqual([{ type: "SKIP_WAITING" }]);
    expect(reload).not.toHaveBeenCalled();
    container.activate();
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("reloads at once when another page already activated the version", async () => {
    const { container, reload, prompts } = await setUp();
    container.registration.install();
    container.activate();
    prompts[0]?.();
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("reports that the version is activating after the user accepts, and not before", async () => {
    const { container, activating, prompts } = await setUp();
    container.registration.install();
    expect(activating).not.toHaveBeenCalled();
    prompts[0]?.();
    expect(activating).toHaveBeenCalledTimes(1);
  });

  it("keeps running when a check for a newer version fails", async () => {
    const { container, check, prompts } = await setUp();
    Object.assign(container.registration, {
      update: () => Promise.reject(new TypeError("offline")),
    });
    check();
    await new Promise((resolve) => setTimeout(resolve));
    container.registration.install();
    expect(prompts).toHaveLength(1);
  });

  it("rejects when the browser refuses to register the worker", async () => {
    const start = setUp((container) => {
      container.register = () => Promise.reject(new Error("insecure"));
    });
    await expect(start).rejects.toThrow("insecure");
  });

  describe("when a version turns redundant", () => {
    const fail = (container: FakeContainer, worker: FakeWorker, next: FakeWorker | null = null) => {
      container.registration.waiting = next;
      worker.state = "redundant";
      worker.dispatchEvent(new Event("statechange"));
    };
    const accepted = async (next?: FakeWorker) => {
      const run = await setUp();
      const worker = run.container.registration.install();
      run.prompts[0]?.();
      fail(run.container, worker, next);
      return run;
    };

    it("shows the prompt again, and Update reloads to retry", async () => {
      const { prompts, reload } = await accepted();
      expect(prompts).toHaveLength(2);
      expect(reload).not.toHaveBeenCalled();
      prompts[1]?.();
      expect(reload).toHaveBeenCalledTimes(1);
    });

    it("activates the version that waits now", async () => {
      const next = new FakeWorker();
      next.state = "installed";
      const { prompts } = await accepted(next);
      prompts[1]?.();
      expect(next.posted).toEqual([{ type: "SKIP_WAITING" }]);
    });

    it("does not reload when another page activates a version later", async () => {
      const { container, reload } = await accepted();
      container.activate();
      expect(reload).not.toHaveBeenCalled();
    });

    it("stays silent when the user did not accept that version", async () => {
      const { container, prompts } = await setUp();
      fail(container, container.registration.install());
      expect(prompts).toHaveLength(1);
    });
  });

  it("watches a version that waits before the page opens", async () => {
    const waiting = new FakeWorker();
    waiting.state = "installed";
    const { prompts } = await setUp(({ registration }) => {
      registration.waiting = waiting;
    });
    prompts[0]?.();
    waiting.state = "redundant";
    waiting.dispatchEvent(new Event("statechange"));
    expect(prompts).toHaveLength(2);
  });

  it("posts nothing to a waiting version that is not installed", async () => {
    const { container, prompts, reload } = await setUp();
    const worker = container.registration.install();
    worker.state = "redundant";
    prompts[0]?.();
    expect(worker.posted).toEqual([]);
    expect(reload).toHaveBeenCalledTimes(1);
  });
});
