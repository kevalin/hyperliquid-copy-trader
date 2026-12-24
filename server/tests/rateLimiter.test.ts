import { describe, expect, it } from "vitest";

import { NonceManager } from "../src/exchange/nonceManager.js";
import { PriorityRateLimiter } from "../src/exchange/rateLimiter.js";
import { describe as group } from "vitest";

describe("NonceManager", () => {
  it("produces strictly increasing nonces for same-millisecond concurrent calls", () => {
    const manager = new NonceManager();
    const now = 1_700_000_000_000;
    const nonces = Array.from({ length: 100 }, () => manager.next("0xabc", now));
    expect(new Set(nonces).size).toBe(100);
    expect(nonces[0]).toBe(now);
    expect(nonces[1]).toBe(now + 1);
    expect(nonces[99]).toBe(now + 99);
  });

  it("isolates signers and never goes backward when clock moves back", () => {
    const manager = new NonceManager();
    expect(manager.next("0xA", 1000)).toBe(1000);
    expect(manager.next("0xa", 500)).toBe(1001);
    expect(manager.next("0xB", 500)).toBe(500);
    expect(manager.next("0xA", 2000)).toBe(2000);
  });
});

describe("PriorityRateLimiter", () => {
  it("runs trading requests ahead of dashboard and reserves dashboard capacity", async () => {
    let now = 0;
    const started: string[] = [];
    const limiter = new PriorityRateLimiter({
      capacity: 10,
      refillPerSecond: 10,
      reserveFraction: 0.2,
      now: () => now,
      sleep: async (ms) => {
        now += ms;
        await Promise.resolve();
      },
    });

    await limiter.schedule("trading", 8, () => {
      started.push("seed");
    });
    expect(limiter.availableTokens).toBeCloseTo(2);

    const dashboard = limiter.schedule("dashboard", 1, () => {
      started.push("dashboard");
    });
    const high = limiter.schedule("trading", 1, () => {
      started.push("trading");
    });

    await Promise.all([dashboard, high]);
    expect(started[0]).toBe("seed");
    expect(started[1]).toBe("trading");
    expect(started[2]).toBe("dashboard");
  });

  it("rejects impossible request weights and supports dependency-free operations", async () => {
    const limiter = new PriorityRateLimiter({ capacity: 5, refillPerSecond: 5 });
    await expect(limiter.schedule("trading", 6, () => 1)).rejects.toThrow(
      /capacity/,
    );
    await expect(limiter.schedule("dashboard", 0, () => 1)).rejects.toThrow(
      /positive/,
    );
    await expect(limiter.schedule("dashboard", 1, () => 42)).resolves.toBe(42);
  });
});
