import { describe, expect, it } from "vitest";

import { OrderBackoff } from "../src/engine/orderBackoff.js";

describe("OrderBackoff", () => {
  it("uses 30s -> 60s -> 120s -> 300s -> 600s for deterministic rejections", () => {
    let now = 1_000;
    const backoff = new OrderBackoff({ now: () => now });
    const key = "1:BTC";
    const expectedDelays = [30_000, 60_000, 120_000, 300_000, 600_000, 600_000];
    for (const delay of expectedDelays) {
      expect(backoff.isBlocked(key)).toBe(false);
      const record = backoff.recordFailure(key, {
        status: "rejected",
        failureKind: "api",
        reduceOnly: false,
        error: "Insufficient margin",
      });
      expect(record?.nextRetryAt).toBe(now + delay);
      expect(backoff.isBlocked(key)).toBe(true);
      now = record?.nextRetryAt ?? now;
    }
    expect(backoff.get(key)?.attempts).toBe(5);
  });

  it("never blocks or records reducing orders, and supports bypass", () => {
    let now = 1_000;
    const backoff = new OrderBackoff({ now: () => now });
    const key = "1:BTC";
    expect(
      backoff.recordFailure(key, {
        status: "rejected",
        failureKind: "api",
        reduceOnly: true,
        error: "reduceOnly rejected",
      }),
    ).toBeNull();
    expect(backoff.isBlocked(key)).toBe(false);

    backoff.recordFailure(key, {
      status: "rejected",
      failureKind: "api",
      reduceOnly: false,
      error: "margin",
    });
    expect(backoff.isBlocked(key)).toBe(true);
    expect(backoff.isBlocked(key, { reduceOnly: true })).toBe(false);
    expect(backoff.isBlocked(key, { bypass: true })).toBe(false);
    expect(backoff.isBlocked(key, { bypass: true, reduceOnly: false })).toBe(false);
  });

  it("ignores unknown/unfilled/timeout results and clears on fill", () => {
    let now = 1_000;
    const backoff = new OrderBackoff({ now: () => now });
    const key = "1:ETH";
    expect(
      backoff.recordFailure(key, {
        status: "uncertain",
        failureKind: "transport",
        reduceOnly: false,
        error: "timeout",
      }),
    ).toBeNull();
    expect(
      backoff.recordFailure(key, {
        status: "rejected",
        failureKind: "rate_limit",
        reduceOnly: false,
      }),
    ).toBeNull();
    expect(backoff.isBlocked(key)).toBe(false);

    backoff.recordFailure(key, {
      status: "rejected",
      failureKind: "api",
      reduceOnly: false,
    });
    expect(backoff.isBlocked(key)).toBe(true);
    backoff.clear(key);
    expect(backoff.isBlocked(key)).toBe(false);
    now += 1;
  });

  it("puts authentication failures into the maximum backoff window", () => {
    let now = 500_000;
    const backoff = new OrderBackoff({ now: () => now });
    const key = "1:SOL";
    const record = backoff.recordFailure(key, {
      status: "rejected",
      failureKind: "auth",
      reduceOnly: false,
      error: "User does not exist",
    });
    expect(record).toMatchObject({
      attempts: 5,
      nextRetryAt: now + 600_000,
      failureKind: "auth",
    });
    expect(backoff.isBlocked(key)).toBe(true);
    now += 600_000;
    expect(backoff.isBlocked(key)).toBe(false);
  });
});
