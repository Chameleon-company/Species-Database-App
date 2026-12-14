import { describe, expect, it } from "vitest";
import { createLoginLimit } from "../src/login-limit.ts";

const clock = (start = 0) => {
  let time = start;
  return { now: () => time, advance: (ms: number) => (time += ms) };
};

describe("login limit", () => {
  it("stays open below the limit and closes at it", () => {
    const limit = createLoginLimit({ maxAttempts: 3, windowMs: 60_000, now: clock().now });
    limit.attempt("field");
    limit.attempt("field");
    expect(limit.retryAfter("field")).toBe(0);
    limit.attempt("field");
    expect(limit.retryAfter("field")).toBe(60);
  });

  it("counts a name without case", () => {
    const limit = createLoginLimit({ maxAttempts: 2, windowMs: 60_000, now: clock().now });
    limit.attempt("Field");
    limit.attempt("FIELD");
    expect(limit.retryAfter("field")).toBe(60);
  });

  it("keeps names apart", () => {
    const limit = createLoginLimit({ maxAttempts: 1, windowMs: 60_000, now: clock().now });
    limit.attempt("one");
    expect(limit.retryAfter("one")).toBe(60);
    expect(limit.retryAfter("two")).toBe(0);
  });

  it("counts down and opens when the window ends", () => {
    const time = clock();
    const limit = createLoginLimit({ maxAttempts: 1, windowMs: 60_000, now: time.now });
    limit.attempt("field");
    time.advance(59_500);
    expect(limit.retryAfter("field")).toBe(1);
    time.advance(500);
    expect(limit.retryAfter("field")).toBe(0);
    limit.attempt("field");
    expect(limit.retryAfter("field")).toBe(60);
  });

  it("starts a new window after the old one ends", () => {
    const time = clock();
    const limit = createLoginLimit({ maxAttempts: 2, windowMs: 60_000, now: time.now });
    limit.attempt("field");
    time.advance(60_000);
    limit.attempt("field");
    expect(limit.retryAfter("field")).toBe(0);
  });

  it("forgets a name on clear", () => {
    const limit = createLoginLimit({ maxAttempts: 1, windowMs: 60_000, now: clock().now });
    limit.attempt("field");
    limit.clear("field");
    expect(limit.retryAfter("field")).toBe(0);
  });

  it("holds at most maxNames, dropping ended windows first, then the oldest", () => {
    const time = clock();
    const limit = createLoginLimit({
      maxAttempts: 1,
      windowMs: 60_000,
      maxNames: 2,
      now: time.now,
    });
    limit.attempt("ended");
    time.advance(30_000);
    limit.attempt("oldest");
    time.advance(30_000);
    limit.attempt("new");
    expect(limit.retryAfter("oldest")).toBeGreaterThan(0);
    expect(limit.retryAfter("new")).toBeGreaterThan(0);

    limit.attempt("newest");
    expect(limit.retryAfter("oldest")).toBe(0);
    expect(limit.retryAfter("new")).toBeGreaterThan(0);
    expect(limit.retryAfter("newest")).toBeGreaterThan(0);
  });

  it("takes back one attempt with refund", () => {
    const limit = createLoginLimit({ maxAttempts: 2, windowMs: 60_000, now: clock().now });
    limit.attempt("field");
    const second = limit.attempt("field");
    limit.refund("field", second);
    expect(limit.retryAfter("field")).toBe(0);
    limit.attempt("field");
    expect(limit.retryAfter("field")).toBe(60);
  });

  it("drops the window when a refund takes it to 0 attempts", () => {
    const time = clock();
    const limit = createLoginLimit({ maxAttempts: 2, windowMs: 60_000, now: time.now });
    limit.refund("field", limit.attempt("field"));
    time.advance(50_000);
    limit.attempt("field");
    limit.attempt("field");
    expect(limit.retryAfter("field")).toBe(60);
  });

  it("refunds nothing when the counted window is no longer the name's window", () => {
    const time = clock();
    const limit = createLoginLimit({ maxAttempts: 2, windowMs: 60_000, now: time.now });
    const stale = limit.attempt("field");
    limit.clear("field");
    limit.attempt("field");
    limit.refund("field", stale);
    limit.attempt("field");
    expect(limit.retryAfter("field")).toBe(60);
    const ended = limit.attempt("other");
    time.advance(60_000);
    limit.attempt("other");
    limit.refund("other", ended);
    limit.attempt("other");
    expect(limit.retryAfter("other")).toBe(60);
  });
});
