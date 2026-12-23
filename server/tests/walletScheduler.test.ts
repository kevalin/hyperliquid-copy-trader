import { describe, expect, it } from "vitest";

import {
  WalletScheduler,
  type DiscardReason,
  type SchedulerLeg,
} from "../src/engine/walletScheduler.js";

function leg(
  coin: string,
  kind: SchedulerLeg["kind"],
  overrides: Partial<SchedulerLeg> = {},
): SchedulerLeg {
  const buying = kind === "open" || kind === "add" || kind === "flip_open";
  const reduceOnly =
    kind === "reduce" || kind === "close" || kind === "flip_close";
  return {
    coin,
    kind,
    side: buying ? "buy" : "sell",
    qty: "1",
    limitPx: "100",
    reduceOnly,
    notionalUsd: "100",
    expectedBefore: "0",
    targetPos: buying ? "1" : "0",
    triggerSource: "ws_fill",
    ...overrides,
  };
}

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

describe("WalletScheduler", () => {
  it("submits all reductions first and only opens after they settle", async () => {
    const events: string[] = [];
    const gates = new Map<string, ReturnType<typeof deferred>>();
    const scheduler = new WalletScheduler({
      executeLeg: async (item) => {
        events.push(`start:${item.coin}:${item.kind}`);
        const gate = gates.get(`${item.coin}:${item.kind}`);
        if (gate) {
          await gate.promise;
        }
        events.push(`end:${item.coin}:${item.kind}`);
      },
    });

    const btcClose = deferred();
    const ethClose = deferred();
    gates.set("BTC:flip_close", btcClose);
    gates.set("ETH:close", ethClose);

    scheduler.enqueue([
      leg("BTC", "flip_open"),
      leg("BTC", "flip_close", { side: "sell", expectedBefore: "1" }),
      leg("ETH", "close", { side: "sell", expectedBefore: "2", targetPos: "0" }),
      leg("SOL", "open"),
    ]);

    // All known reductions were submitted before any increase.
    expect(events).toEqual([
      "start:BTC:flip_close",
      "start:ETH:close",
    ]);

    btcClose.resolve();
    await Promise.resolve();
    // ETH close is still unsettled, so no increase may start.
    expect(events.filter((e) => e.startsWith("start:"))).toEqual([
      "start:BTC:flip_close",
      "start:ETH:close",
    ]);

    ethClose.resolve();
    await scheduler.waitForIdle();
    expect(events).toEqual([
      "start:BTC:flip_close",
      "start:ETH:close",
      "end:BTC:flip_close",
      "end:ETH:close",
      "start:BTC:flip_open",
      "end:BTC:flip_open",
      "start:SOL:open",
      "end:SOL:open",
    ]);
  });

  it("re-plans each increase right before submission and runs them one at a time", async () => {
    const events: string[] = [];
    const firstGate = deferred();
    const scheduler = new WalletScheduler({
      replanIncrease: async (item) => {
        events.push(`replan:${item.coin}`);
        return { ...item, qty: "2" };
      },
      executeLeg: async (item) => {
        events.push(`execute:${item.coin}:${item.qty}`);
        if (item.coin === "BTC") {
          await firstGate.promise;
        }
      },
    });
    scheduler.enqueue([leg("BTC", "open"), leg("ETH", "add")]);
    await Promise.resolve();
    await Promise.resolve();
    expect(events).toEqual(["replan:BTC", "execute:BTC:2"]);

    // ETH is not re-planned or submitted while BTC is still in flight.
    expect(events).not.toContain("replan:ETH");
    firstGate.resolve();
    await scheduler.waitForIdle();
    expect(events).toEqual([
      "replan:BTC",
      "execute:BTC:2",
      "replan:ETH",
      "execute:ETH:2",
    ]);
  });

  it("discards queued increases when a new reduction arrives and runs it in the fast lane", async () => {
    const events: string[] = [];
    const discarded: Array<{ coin: string; reason: DiscardReason }> = [];
    const openGate = deferred();
    const reduceGate = deferred();
    const scheduler = new WalletScheduler({
      onDiscard: (item, reason) => discarded.push({ coin: item.coin, reason }),
      replanIncrease: async (item) => item,
      executeLeg: async (item) => {
        events.push(`start:${item.coin}:${item.kind}`);
        if (item.coin === "BTC" && item.kind === "open") {
          await openGate.promise;
        }
        if (item.coin === "SOL" && item.kind === "reduce") {
          await reduceGate.promise;
        }
        events.push(`end:${item.coin}:${item.kind}`);
      },
    });

    scheduler.enqueue([leg("BTC", "open"), leg("ETH", "open")]);
    await Promise.resolve();
    await Promise.resolve();
    // BTC open is already submitted; ETH open remains queued.
    expect(events).toEqual(["start:BTC:open"]);

    scheduler.enqueue([leg("SOL", "reduce", { side: "sell" })]);
    // New reduction starts immediately despite in-flight increase and queue.
    expect(events).toEqual(["start:BTC:open", "start:SOL:reduce"]);
    expect(discarded).toEqual([{ coin: "ETH", reason: "new_reduction" }]);
    expect(scheduler.pendingIncreaseCount).toBe(0);

    openGate.resolve();
    reduceGate.resolve();
    await scheduler.waitForIdle();
    expect(events).not.toContain("start:ETH:open");
  });

  it("discards an increase that was being re-planned when a new reduction arrives", async () => {
    const events: string[] = [];
    const discarded: Array<{ coin: string; reason: DiscardReason }> = [];
    const replanGate = deferred();
    const scheduler = new WalletScheduler({
      onDiscard: (item, reason) => discarded.push({ coin: item.coin, reason }),
      replanIncrease: async (item) => {
        await replanGate.promise;
        return item;
      },
      executeLeg: async (item) => {
        events.push(`${item.coin}:${item.kind}`);
      },
    });
    scheduler.enqueue([leg("BTC", "open")]);
    await Promise.resolve();
    scheduler.enqueue([leg("ETH", "reduce", { side: "sell" })]);
    expect(events).toEqual(["ETH:reduce"]);
    replanGate.resolve();
    await scheduler.waitForIdle();
    expect(events).toEqual(["ETH:reduce"]);
    expect(discarded).toEqual([{ coin: "BTC", reason: "new_reduction" }]);
  });

  it("runs different wallet schedulers in parallel and isolated", async () => {
    const events: string[] = [];
    const walletAGate = deferred();
    const walletA = new WalletScheduler({
      executeLeg: async (item) => {
        events.push(`A:start:${item.coin}`);
        if (item.coin === "BTC") {
          await walletAGate.promise;
        }
        events.push(`A:end:${item.coin}`);
      },
    });
    const walletB = new WalletScheduler({
      executeLeg: async (item) => {
        events.push(`B:start:${item.coin}`);
        events.push(`B:end:${item.coin}`);
      },
    });

    walletA.enqueue([leg("BTC", "reduce", { side: "sell" })]);
    walletA.enqueue([leg("ETH", "open")]);
    walletB.enqueue([leg("ETH", "open")]);

    await walletB.waitForIdle();
    expect(events).toContain("B:start:ETH");
    expect(events).toContain("B:end:ETH");
    expect(events).not.toContain("A:start:ETH");

    walletAGate.resolve();
    await walletA.waitForIdle();
    expect(events.filter((value) => value.startsWith("A:"))).toEqual([
      "A:start:BTC",
      "A:end:BTC",
      "A:start:ETH",
      "A:end:ETH",
    ]);
  });

  it("replaces a queued increase for the same coin and discards queued work on pause", async () => {
    const events: string[] = [];
    const discarded: Array<{ coin: string; reason: DiscardReason }> = [];
    const reduceGate = deferred();
    const scheduler = new WalletScheduler({
      onDiscard: (item, reason) => discarded.push({ coin: item.coin, reason }),
      replanIncrease: async (item) => item,
      executeLeg: async (item) => {
        events.push(`start:${item.coin}:${item.kind}:${item.qty}`);
        if (item.kind === "reduce") {
          await reduceGate.promise;
        }
      },
    });
    scheduler.enqueue([leg("BTC", "reduce", { side: "sell" })]);
    scheduler.enqueue([leg("ETH", "open", { qty: "1" })]);
    scheduler.enqueue([leg("ETH", "open", { qty: "3" })]);
    expect(discarded).toEqual([{ coin: "ETH", reason: "superseded" }]);

    scheduler.pause();
    expect(discarded).toContainEqual({ coin: "ETH", reason: "paused" });
    reduceGate.resolve();
    await scheduler.waitForIdle();
    expect(events).toEqual(["start:BTC:reduce:1"]);
    expect(scheduler.enqueue([leg("SOL", "open")])).toBe(false);
    expect(discarded).toContainEqual({ coin: "SOL", reason: "paused" });
  });
});
