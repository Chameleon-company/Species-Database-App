import { describe, expect, it } from "vitest";
import { createLoginLimit } from "../src/login-limit.ts";

const clock = (start = 0) => {
  let time = start;
  return { now: () => time, advance: (ms: number) => (time += ms) };
};

describe("login limit", () => {
  it("stays open below the limit and closes at it", () => {
    const limit = createLoginLimit({ maxFailures: 3, windowMs: 60_000, now: clock().now });
    limit.fail("field");
    limit.fail("field");
    expect(limit.retryAfter("field")).toBe(0);
    limit.fail("field");
    expect(limit.retryAfter("field")).toBe(60);
  });

  it("counts a name without case", () => {
    const limit = createLoginLimit({ maxFailures: 2, windowMs: 60_000, now: clock().now });
    limit.fail("Field");
    limit.fail("FIELD");
    expect(limit.retryAfter("field")).toBe(60);
  });

  it("keeps names apart", () => {
    const limit = createLoginLimit({ maxFailures: 1, windowMs: 60_000, now: clock().now });
    limit.fail("one");
    expect(limit.retryAfter("one")).toBe(60);
    expect(limit.retryAfter("two")).toBe(0);
  });

  it("counts down and opens when the window ends", () => {
    const time = clock();
    const limit = createLoginLimit({ maxFailures: 1, windowMs: 60_000, now: time.now });
    limit.fail("field");
    time.advance(59_500);
    expect(limit.retryAfter("field")).toBe(1);
    time.advance(500);
    expect(limit.retryAfter("field")).toBe(0);
    limit.fail("field");
    expect(limit.retryAfter("field")).toBe(60);
  });

  it("starts a new window after the old one ends", () => {
    const time = clock();
    const limit = createLoginLimit({ maxFailures: 2, windowMs: 60_000, now: time.now });
    limit.fail("field");
    time.advance(60_000);
    limit.fail("field");
    expect(limit.retryAfter("field")).toBe(0);
  });

  it("forgets a name on clear", () => {
    const limit = createLoginLimit({ maxFailures: 1, windowMs: 60_000, now: clock().now });
    limit.fail("field");
    limit.clear("field");
    expect(limit.retryAfter("field")).toBe(0);
  });

  it("holds at most maxNames, dropping ended windows first, then the oldest", () => {
    const time = clock();
    const limit = createLoginLimit({
      maxFailures: 1,
      windowMs: 60_000,
      maxNames: 2,
      now: time.now,
    });
    limit.fail("ended");
    time.advance(30_000);
    limit.fail("oldest");
    time.advance(30_000);
    limit.fail("new");
    expect(limit.retryAfter("oldest")).toBeGreaterThan(0);
    expect(limit.retryAfter("new")).toBeGreaterThan(0);

    limit.fail("newest");
    expect(limit.retryAfter("oldest")).toBe(0);
    expect(limit.retryAfter("new")).toBeGreaterThan(0);
    expect(limit.retryAfter("newest")).toBeGreaterThan(0);
  });
});
