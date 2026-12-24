import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  ReconcileCoordinator,
  type ReconcileDirty,
} from "../src/engine/reconcileCoordinator.js";

describe("ReconcileCoordinator", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(1_700_000_000_000);
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("debounces dirty coins for 200ms, merges duplicates and keeps earliest trigger time", async () => {
    const batches: ReconcileDirty[][] = [];
    const coordinator = new ReconcileCoordinator({
      onFlush: (batch) => {
        batches.push(batch);
      },
    });
    const t0 = Date.now();
    coordinator.markDirty("BTC", { source: "ws_fill", triggeredAt: t0 - 50 });
    vi.advanceTimersByTime(100);
    coordinator.markDirty("BTC", { source: "timer", triggeredAt: t0 - 10 });
    coordinator.markDirty("ETH", { source: "timer", triggeredAt: t0 + 100 });

    await vi.advanceTimersByTimeAsync(199);
    expect(batches).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(batches).toHaveLength(1);
    expect(batches[0]).toEqual([
      { coin: "BTC", source: "ws_fill", triggeredAt: t0 - 50 },
      { coin: "ETH", source: "timer", triggeredAt: t0 + 100 },
    ]);
  });

  it("flushes no later than 600ms after the first dirty mark under continuous input", async () => {
    const batches: ReconcileDirty[][] = [];
    const coordinator = new ReconcileCoordinator({
      onFlush: (batch) => {
        batches.push(batch);
      },
    });
    coordinator.markDirty("BTC", { source: "ws_fill" });
    for (let i = 0; i < 5; i += 1) {
      vi.advanceTimersByTime(100);
      coordinator.markDirty("BTC", { source: "ws_fill" });
    }
    // t=500, last debounce due 700, max wait due 600; must still flush at 600.
    await vi.advanceTimersByTimeAsync(99);
    expect(batches).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(batches).toHaveLength(1);
    expect(batches[0]).toHaveLength(1);
  });

  it("discards pending plans on pause and ignores marks while paused", async () => {
    const batches: ReconcileDirty[][] = [];
    const coordinator = new ReconcileCoordinator({
      onFlush: (batch) => {
        batches.push(batch);
      },
    });
    coordinator.markDirty("BTC", { source: "ws_fill" });
    vi.advanceTimersByTime(150);
    coordinator.pause();
    expect(coordinator.pendingCoins).toEqual([]);
    expect(coordinator.markDirty("ETH", { source: "timer" })).toBe(false);
    await vi.advanceTimersByTimeAsync(1000);
    expect(batches).toHaveLength(0);

    coordinator.resume();
    coordinator.markDirty("ETH", { source: "timer" });
    await vi.advanceTimersByTimeAsync(200);
    expect(batches).toEqual([
      [{ coin: "ETH", source: "timer", triggeredAt: Date.now() - 200 }],
    ]);
  });

  it("serializes flushes and schedules dirty marks arriving mid-flush", async () => {
    const batches: ReconcileDirty[][] = [];
    const gate: { release?: () => void } = {};
    const coordinator = new ReconcileCoordinator({
      onFlush: async (batch) => {
        batches.push(batch);
        if (batches.length === 1) {
          await new Promise<void>((resolve) => {
            gate.release = resolve;
          });
        }
      },
    });
    coordinator.markDirty("BTC", { source: "ws_fill" });
    await vi.advanceTimersByTimeAsync(200);
    expect(batches).toHaveLength(1);
    expect(coordinator.isRunning).toBe(true);

    coordinator.markDirty("ETH", { source: "ws_fill" });
    await vi.advanceTimersByTimeAsync(200);
    expect(batches).toHaveLength(1);

    gate.release?.();
    await vi.advanceTimersByTimeAsync(0);
    expect(batches).toHaveLength(2);
    expect(batches[1]?.map((item) => item.coin)).toEqual(["ETH"]);
    expect(coordinator.isRunning).toBe(false);
  });

  it("routes flush errors and keeps working", async () => {
    const errors: unknown[] = [];
    let calls = 0;
    const coordinator = new ReconcileCoordinator({
      onError: (error) => errors.push(error),
      onFlush: () => {
        calls += 1;
        if (calls === 1) {
          throw new Error("reconcile failed");
        }
      },
    });
    coordinator.markDirty("BTC", { source: "timer" });
    await vi.advanceTimersByTimeAsync(200);
    expect(errors).toHaveLength(1);
    expect(coordinator.isRunning).toBe(false);

    coordinator.markDirty("BTC", { source: "timer" });
    await vi.advanceTimersByTimeAsync(200);
    expect(calls).toBe(2);
  });
});
