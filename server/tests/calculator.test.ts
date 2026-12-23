import { describe, expect, it } from "vitest";

import {
  CalculatorError,
  computeLimitPrice,
  computeTargetPosition,
  formatHLPrice,
  formatQty,
  isMainPerpCoin,
  isTradableMainPerp,
  planRebalance,
  type RebalanceInput,
} from "../src/calculator.js";

const BTC_META = {
  coin: "BTC",
  szDecimals: 5,
  maxLeverage: 40,
  isDelisted: false,
};

const SOL_META = {
  coin: "SOL",
  szDecimals: 2,
  maxLeverage: 20,
  isDelisted: false,
};

function baseInput(overrides: Partial<RebalanceInput> = {}): RebalanceInput {
  return {
    coin: "SOL",
    meta: SOL_META,
    leaderPos: "10",
    followerPos: "0",
    markPx: "100",
    midPx: "100",
    ratio: "0.1",
    maxNotionalUsd: "10000",
    maxSlippage: "0.01",
    ...overrides,
  };
}

describe("target position calculation", () => {
  it("truncates long and short targets toward zero at szDecimals", () => {
    const long = computeTargetPosition({
      leaderPos: "0.12345",
      ratio: "0.1",
      markPx: "100",
      szDecimals: 5,
    });
    expect(long.targetPos).toBe("0.01234");

    const short = computeTargetPosition({
      leaderPos: "-0.12345",
      ratio: "0.1",
      markPx: "100",
      szDecimals: 5,
    });
    expect(short.targetPos).toBe("-0.01234");
  });

  it("caps target notional at maxNotionalUsd and records cap metadata", () => {
    const result = computeTargetPosition({
      leaderPos: "2",
      ratio: "0.1",
      markPx: "100",
      szDecimals: 2,
      maxNotionalUsd: "10",
    });
    expect(result.targetPos).toBe("0.1");
    expect(result.rawTargetPos).toBe("0.2");
    expect(result.capApplied).toBe(true);
    expect(result.capBefore).toBe("0.2");
    expect(result.capAfter).toBe("0.1");
  });

  it("applies the cap to short targets too", () => {
    const result = computeTargetPosition({
      leaderPos: "-2",
      ratio: "0.1",
      markPx: "100",
      szDecimals: 2,
      maxNotionalUsd: "10",
    });
    expect(result.targetPos).toBe("-0.1");
  });

  it("returns zero for zero ratio or zero leader position", () => {
    expect(
      computeTargetPosition({
        leaderPos: "5",
        ratio: "0",
        markPx: "100",
        szDecimals: 2,
      }).targetPos,
    ).toBe("0");
    expect(
      computeTargetPosition({
        leaderPos: "0",
        ratio: "0.1",
        markPx: "100",
        szDecimals: 2,
      }).targetPos,
    ).toBe("0");
  });

  it("rejects invalid prices and ratios", () => {
    expect(() =>
      computeTargetPosition({
        leaderPos: "1",
        ratio: "0.1",
        markPx: "0",
        szDecimals: 2,
      }),
    ).toThrow(CalculatorError);
    expect(() =>
      computeTargetPosition({
        leaderPos: "1",
        ratio: "-0.1",
        markPx: "100",
        szDecimals: 2,
      }),
    ).toThrow(CalculatorError);
  });

  it("filters spot, HIP-3 and delisted markets", () => {
    expect(isMainPerpCoin("BTC")).toBe(true);
    expect(isMainPerpCoin("@107")).toBe(false);
    expect(isMainPerpCoin("xyz:XYZ100")).toBe(false);
    expect(isMainPerpCoin("PURR/USDC")).toBe(false);
    expect(isTradableMainPerp(BTC_META)).toBe(true);
    expect(isTradableMainPerp({ ...BTC_META, isDelisted: true })).toBe(false);
  });
});

describe("price and quantity formatting", () => {
  it("truncates quantity to szDecimals", () => {
    expect(formatQty("1.239", 2)).toBe("1.23");
    expect(formatQty("-1.239", 2)).toBe("-1.23");
    expect(formatQty("2.000000", 2)).toBe("2");
  });

  it("applies slippage boundary in the conservative direction", () => {
    expect(computeLimitPrice("100", "0.01", "buy", 2)).toBe("101");
    expect(computeLimitPrice("100", "0.01", "sell", 2)).toBe("99");
  });

  it("enforces five significant digits and HL decimal limits", () => {
    expect(formatHLPrice("66.752", 5, "buy")).toBe("66.7");
    expect(formatHLPrice("66.752", 5, "sell")).toBe("66.8");
    expect(formatHLPrice("106486.789", 5, "buy")).toBe("106486");
    expect(formatHLPrice("106486.789", 5, "sell")).toBe("106487");
    expect(formatHLPrice("0.0123456", 0, "buy")).toBe("0.012345");
    expect(formatHLPrice("95000.5", 2, "buy")).toBe("95000");
  });

  it("does not emit scientific notation", () => {
    for (const side of ["buy", "sell"] as const) {
      expect(formatHLPrice("100000.4", 2, side)).not.toMatch(/e/i);
    }
  });
});

describe("rebalance planner", () => {
  it("opens from zero with an IOC buy price", () => {
    const plan = planRebalance(baseInput());
    expect(plan.status).toBe("orders");
    expect(plan.targetPos).toBe("1");
    expect(plan.delta).toBe("1");
    expect(plan.legs).toEqual([
      {
        kind: "open",
        side: "buy",
        qty: "1",
        limitPx: "101",
        reduceOnly: false,
        notionalUsd: "100",
      },
    ]);
  });

  it("adds to and reduces a long position", () => {
    const add = planRebalance(
      baseInput({ followerPos: "0.4", ratio: "0.1" }),
    );
    expect(add.legs[0]).toMatchObject({
      kind: "add",
      side: "buy",
      qty: "0.6",
      reduceOnly: false,
    });

    const reduce = planRebalance(
      baseInput({ followerPos: "1.5", ratio: "0.1" }),
    );
    expect(reduce.legs[0]).toMatchObject({
      kind: "reduce",
      side: "sell",
      qty: "0.5",
      reduceOnly: true,
    });
  });

  it("creates no-op plans when already at target", () => {
    const plan = planRebalance(baseInput({ followerPos: "1" }));
    expect(plan.status).toBe("noop");
    expect(plan.legs).toEqual([]);
  });

  it("skips deltas below the 10 USD minimum amount", () => {
    const plan = planRebalance(
      baseInput({
        followerPos: "0.95",
        ratio: "0.1",
        markPx: "100",
        midPx: "100",
      }),
    );
    expect(plan.status).toBe("skip");
    expect(plan.reason).toBe("below_min_notional");
  });

  it("fully closes reduceOnly even below 10 USD when target is zero", () => {
    const plan = planRebalance(
      baseInput({
        leaderPos: "0",
        followerPos: "0.03",
        markPx: "100",
        midPx: "100",
      }),
    );
    expect(plan.status).toBe("orders");
    expect(plan.legs).toEqual([
      {
        kind: "close",
        side: "sell",
        qty: "0.03",
        limitPx: "99",
        reduceOnly: true,
        notionalUsd: "3",
      },
    ]);
  });

  it("splits a flip into close and open legs", () => {
    const plan = planRebalance(
      baseInput({
        leaderPos: "-10",
        followerPos: "1",
        ratio: "0.1",
      }),
    );
    expect(plan.status).toBe("orders");
    expect(plan.legs).toHaveLength(2);
    expect(plan.legs[0]).toMatchObject({
      kind: "flip_close",
      side: "sell",
      qty: "1",
      reduceOnly: true,
    });
    expect(plan.legs[1]).toMatchObject({
      kind: "flip_open",
      side: "sell",
      qty: "1",
      reduceOnly: false,
    });
  });

  it("only closes when flip new target is below minimum notional", () => {
    const plan = planRebalance(
      baseInput({
        leaderPos: "-1",
        followerPos: "1",
        ratio: "0.01",
        markPx: "100",
        midPx: "100",
      }),
    );
    expect(plan.status).toBe("orders");
    expect(plan.legs).toHaveLength(1);
    expect(plan.legs[0]?.kind).toBe("flip_close");
    expect(plan.skippedLegs).toEqual([
      { kind: "flip_open", reason: "below_min_notional", notionalUsd: "1" },
    ]);
  });

  it("closes residual positions in delisted markets", () => {
    const plan = planRebalance(
      baseInput({
        meta: { ...SOL_META, isDelisted: true },
        leaderPos: "10",
        followerPos: "0.5",
      }),
    );
    expect(plan.status).toBe("orders");
    expect(plan.targetPos).toBe("0");
    expect(plan.legs[0]).toMatchObject({
      kind: "close",
      reduceOnly: true,
      qty: "0.5",
    });
  });

  it("skips unsupported or invalid-price markets", () => {
    expect(
      planRebalance(baseInput({ coin: "xyz:XYZ100" })).reason,
    ).toBe("unsupported_market");
    expect(
      planRebalance(baseInput({ meta: undefined })).reason,
    ).toBe("unsupported_market");
    expect(
      planRebalance(baseInput({ midPx: undefined, markPx: "0" })).reason,
    ).toBe("invalid_price");
  });
});
