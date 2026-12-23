import { describe, expect, it } from "vitest";

import { MarketCache } from "../src/exchange/marketCache.js";

function fixtureSource() {
  let metaCalls = 0;
  let midsCalls = 0;
  let now = 0;
  return {
    source: {
      metaAndAssetCtxs: async () => {
        metaCalls += 1;
        return [
          {
            universe: [
              { name: "BTC", szDecimals: 5, maxLeverage: 40 },
              { name: "ETH", szDecimals: 4, maxLeverage: 25 },
              { name: "@107", szDecimals: 0, maxLeverage: 1 },
              { name: "xyz:XYZ100", szDecimals: 2, maxLeverage: 10 },
              { name: "OLD", szDecimals: 2, maxLeverage: 5, isDelisted: true },
            ],
          },
          [
            { markPx: "100000" },
            { markPx: "3000" },
            { markPx: "10" },
            { markPx: "20" },
            { markPx: "1" },
          ],
        ];
      },
      allMids: async () => {
        midsCalls += 1;
        return { BTC: "100001", ETH: "3001", "@107": "999", other: "123" };
      },
    },
    calls: () => ({ metaCalls, midsCalls }),
    advance: (ms: number) => {
      now += ms;
    },
    now: () => now,
  };
}

describe("MarketCache", () => {
  it("caches metadata and mids with independent TTLs and single-flight", async () => {
    const fx = fixtureSource();
    const cache = new MarketCache(fx.source, {
      now: fx.now,
      metaTtlMs: 20_000,
      midsTtlMs: 3_000,
    });

    const [a, b] = await Promise.all([cache.getMetas(), cache.getMetas()]);
    expect(a.size).toBe(3);
    expect([...a.keys()]).toEqual(["BTC", "ETH", "OLD"]);
    expect(a.get("ETH")).toMatchObject({
      szDecimals: 4,
      maxLeverage: 25,
      assetIndex: 1,
      isDelisted: false,
    });
    expect(a.get("OLD")?.isDelisted).toBe(true);
    expect(fx.calls().metaCalls).toBe(1);
    expect(b.size).toBe(3);

    await Promise.all([cache.getMids(), cache.getMids()]);
    expect(fx.calls().midsCalls).toBe(1);

    fx.advance(3_001);
    await cache.getMids();
    expect(fx.calls().midsCalls).toBe(2);
    expect(fx.calls().metaCalls).toBe(1);

    fx.advance(20_000);
    await cache.getMetas();
    expect(fx.calls().metaCalls).toBe(2);
  });

  it("falls back to mark price when a mid is missing", async () => {
    const fx = fixtureSource();
    const cache = new MarketCache(fx.source, { now: fx.now });
    await expect(cache.getMarketContext("BTC")).resolves.toMatchObject({
      markPx: "100000",
      midPx: "100001",
    });
    const ctx = await cache.getMarketContext("SOL").catch((error) => error);
    expect(ctx).toBeInstanceOf(Error);
  });

  it("falls back to mark price when allMids result lacks the coin", async () => {
    const source = {
      metaAndAssetCtxs: async () => [
        { universe: [{ name: "SOL", szDecimals: 2, maxLeverage: 20 }] },
        [{ markPx: "150" }],
      ],
      allMids: async () => ({ BTC: "100000" }),
    };
    const cache = new MarketCache(source);
    await expect(cache.getMarketContext("SOL")).resolves.toMatchObject({
      markPx: "150",
      midPx: "150",
    });
  });

  it("clears in-flight failures so later calls retry", async () => {
    let fails = true;
    const cache = new MarketCache({
      metaAndAssetCtxs: async () => {
        if (fails) {
          throw new Error("temporary");
        }
        return [{ universe: [] }, []];
      },
      allMids: async () => ({}),
    });
    await expect(cache.getMetas()).rejects.toThrow("temporary");
    fails = false;
    await expect(cache.getMetas()).resolves.toEqual(new Map());
  });
});
