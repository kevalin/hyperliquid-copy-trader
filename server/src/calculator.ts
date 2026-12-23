import { Decimal } from "decimal.js";

import type { MarketMeta } from "./exchange/types.js";

Decimal.set({ precision: 40, rounding: Decimal.ROUND_DOWN });

export const MIN_ORDER_NOTIONAL_USD = "10";

export class CalculatorError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CalculatorError";
  }
}

export interface TargetCalculation {
  readonly targetPos: string;
  readonly rawTargetPos: string;
  readonly capApplied: boolean;
  readonly capBefore: string | null;
  readonly capAfter: string | null;
}

export interface TargetInput {
  readonly leaderPos: string;
  readonly ratio: string;
  readonly markPx: string;
  readonly szDecimals: number;
  readonly maxNotionalUsd?: string | undefined;
}

export type SizingMode = "fixed_ratio" | "equity_ratio";

export interface EffectiveRatioInput {
  readonly sizingMode: SizingMode;
  readonly ratio: string;
  readonly followerEquity?: string | undefined;
  readonly leaderEquity?: string | undefined;
}

export function computeEffectiveRatio(input: EffectiveRatioInput): string {
  const ratio = parseDecimal(input.ratio, "ratio");
  if (ratio.lt(0)) {
    throw new CalculatorError("Ratio must be non-negative");
  }
  if (input.sizingMode === "fixed_ratio") {
    return decimalString(ratio);
  }
  if (input.sizingMode !== "equity_ratio") {
    throw new CalculatorError("Invalid sizing mode");
  }
  if (input.followerEquity === undefined || input.leaderEquity === undefined) {
    throw new CalculatorError("Equity unavailable");
  }
  let followerEquity: Decimal;
  let leaderEquity: Decimal;
  try {
    followerEquity = parseDecimal(input.followerEquity, "follower equity");
    leaderEquity = parseDecimal(input.leaderEquity, "leader equity");
  } catch {
    throw new CalculatorError("Equity unavailable");
  }
  if (!followerEquity.gt(0) || !leaderEquity.gt(0)) {
    throw new CalculatorError("Equity unavailable");
  }
  return decimalString(followerEquity.div(leaderEquity).times(ratio));
}

export type OrderSide = "buy" | "sell";
export type PlanLegKind =
  | "open"
  | "add"
  | "reduce"
  | "close"
  | "flip_close"
  | "flip_open";

export interface OrderLeg {
  readonly kind: PlanLegKind;
  readonly side: OrderSide;
  readonly qty: string;
  readonly limitPx: string;
  readonly reduceOnly: boolean;
  readonly notionalUsd: string;
}

export interface SkippedLeg {
  readonly kind: "flip_open";
  readonly reason: "below_min_notional";
  readonly notionalUsd: string;
}

export interface RebalancePlan {
  readonly coin: string;
  readonly leaderPos: string;
  readonly targetPos: string;
  readonly posBefore: string;
  readonly delta: string;
  readonly status: "noop" | "skip" | "orders";
  readonly reason: string | null;
  readonly target: TargetCalculation | null;
  readonly legs: OrderLeg[];
  readonly skippedLegs: SkippedLeg[];
}

export interface RebalanceInput {
  readonly coin: string;
  readonly meta: MarketMeta | undefined;
  readonly leaderPos: string;
  readonly followerPos: string;
  readonly markPx: string | undefined;
  readonly midPx?: string | undefined;
  readonly ratio: string;
  readonly maxNotionalUsd: string;
  readonly maxSlippage: string;
}

function normalizeZero(value: Decimal): Decimal {
  return value.isZero() ? new Decimal(0) : value;
}

function trimFixed(value: string): string {
  if (!value.includes(".")) {
    return value === "-0" ? "0" : value;
  }
  const trimmed = value.replace(/\.?0+$/, "");
  return trimmed === "-0" || trimmed === "" ? "0" : trimmed;
}

function decimalString(value: Decimal): string {
  const normalized = normalizeZero(value);
  return normalized.isZero() ? "0" : normalized.toString();
}

function parseDecimal(value: string, label: string): Decimal {
  let parsed: Decimal;
  try {
    parsed = new Decimal(value);
  } catch {
    throw new CalculatorError(`Invalid ${label}`);
  }
  if (!parsed.isFinite()) {
    throw new CalculatorError(`Invalid ${label}`);
  }
  return parsed;
}

function assertDecimals(value: number): void {
  if (!Number.isInteger(value) || value < 0 || value > 12) {
    throw new CalculatorError("Invalid szDecimals");
  }
}

export function truncateToDecimals(value: Decimal, decimals: number): Decimal {
  assertDecimals(decimals);
  const fixed = value.toFixed(decimals, Decimal.ROUND_DOWN);
  return normalizeZero(new Decimal(fixed));
}

export function formatQty(qty: Decimal | string, szDecimals: number): string {
  assertDecimals(szDecimals);
  const value = qty instanceof Decimal ? qty : parseDecimal(qty, "quantity");
  return trimFixed(value.toFixed(szDecimals, Decimal.ROUND_DOWN));
}

export function formatHLPrice(
  price: Decimal | string,
  szDecimals: number,
  side: OrderSide,
): string {
  assertDecimals(szDecimals);
  const value = price instanceof Decimal ? price : parseDecimal(price, "price");
  if (!value.gt(0)) {
    throw new CalculatorError("Price must be positive");
  }
  const sizeDecimalsLimit = Math.max(0, 6 - szDecimals);
  const significantDecimals = Math.max(0, 4 - value.e);
  const decimals = Math.min(sizeDecimalsLimit, significantDecimals);
  const rounded = value.toFixed(
    decimals,
    side === "buy" ? Decimal.ROUND_FLOOR : Decimal.ROUND_CEIL,
  );
  return trimFixed(rounded);
}

export function computeLimitPrice(
  midPx: string,
  maxSlippage: string,
  side: OrderSide,
  szDecimals: number,
): string {
  const mid = parseDecimal(midPx, "mid price");
  const slippage = parseDecimal(maxSlippage, "max slippage");
  if (!mid.gt(0)) {
    throw new CalculatorError("Mid price must be positive");
  }
  if (slippage.lt(0) || slippage.gte(1)) {
    throw new CalculatorError("Max slippage must be in [0, 1)");
  }
  const raw =
    side === "buy"
      ? mid.times(new Decimal(1).plus(slippage))
      : mid.times(new Decimal(1).minus(slippage));
  if (!raw.gt(0)) {
    throw new CalculatorError("Computed limit price must be positive");
  }
  return formatHLPrice(raw, szDecimals, side);
}

export function isMainPerpCoin(coin: string): boolean {
  return (
    coin.length > 0 &&
    !coin.startsWith("@") &&
    !coin.includes(":") &&
    !coin.includes("/")
  );
}

export function isTradableMainPerp(meta: MarketMeta | undefined): boolean {
  return (
    meta !== undefined &&
    !meta.isDelisted &&
    isMainPerpCoin(meta.coin)
  );
}

export function computeTargetPosition(input: TargetInput): TargetCalculation {
  assertDecimals(input.szDecimals);
  const leader = parseDecimal(input.leaderPos, "leader position");
  const ratio = parseDecimal(input.ratio, "ratio");
  if (ratio.lt(0)) {
    throw new CalculatorError("Ratio must be non-negative");
  }
  const mark = parseDecimal(input.markPx, "mark price");
  if (!mark.gt(0)) {
    throw new CalculatorError("Mark price must be positive");
  }

  const rawTruncated = truncateToDecimals(
    leader.times(ratio),
    input.szDecimals,
  );
  let target = rawTruncated;

  if (
    input.maxNotionalUsd !== undefined &&
    !rawTruncated.isZero() &&
    rawTruncated.abs().times(mark).gt(input.maxNotionalUsd)
  ) {
    const capValue = parseDecimal(input.maxNotionalUsd, "max notional");
    if (capValue.lt(0)) {
      throw new CalculatorError("Max notional must be non-negative");
    }
    const capQty = truncateToDecimals(
      capValue.div(mark),
      input.szDecimals,
    );
    target = rawTruncated.isNegative() ? capQty.negated() : capQty;
    const normalizedTarget = normalizeZero(target);
    return {
      targetPos: decimalString(normalizedTarget),
      rawTargetPos: decimalString(rawTruncated),
      capApplied: true,
      capBefore: decimalString(rawTruncated),
      capAfter: decimalString(normalizedTarget),
    };
  }

  return {
    targetPos: decimalString(target),
    rawTargetPos: decimalString(rawTruncated),
    capApplied: false,
    capBefore: null,
    capAfter: null,
  };
}

function skipPlan(
  base: Omit<RebalancePlan, "status" | "reason" | "legs" | "skippedLegs">,
  reason: string,
  target: TargetCalculation | null,
  skippedLegs: SkippedLeg[] = [],
): RebalancePlan {
  return {
    ...base,
    status: "skip",
    reason,
    target,
    legs: [],
    skippedLegs,
  };
}

function buildLeg(
  kind: PlanLegKind,
  side: OrderSide,
  qty: Decimal,
  szDecimals: number,
  midPx: string,
  maxSlippage: string,
  markPx: Decimal,
  reduceOnly: boolean,
): OrderLeg {
  return {
    kind,
    side,
    qty: formatQty(qty.abs(), szDecimals),
    limitPx: computeLimitPrice(midPx, maxSlippage, side, szDecimals),
    reduceOnly,
    notionalUsd: decimalString(qty.abs().times(markPx)),
  };
}

export function planRebalance(input: RebalanceInput): RebalancePlan {
  const emptyBase = {
    coin: input.coin,
    leaderPos: input.leaderPos,
    targetPos: "0",
    posBefore: input.followerPos,
    delta: "0",
    target: null as TargetCalculation | null,
  };

  if (!isMainPerpCoin(input.coin) || input.meta === undefined) {
    return skipPlan(emptyBase, "unsupported_market", null);
  }
  assertDecimals(input.meta.szDecimals);

  let follower: Decimal;
  let mark: Decimal;
  try {
    follower = parseDecimal(input.followerPos, "follower position");
    mark = parseDecimal(input.markPx ?? "", "mark price");
  } catch {
    return skipPlan(emptyBase, "invalid_price", null);
  }
  if (!mark.gt(0)) {
    return skipPlan(emptyBase, "invalid_price", null);
  }

  let target: TargetCalculation;
  try {
    if (input.meta.isDelisted) {
      const raw = computeTargetPosition({
        leaderPos: input.leaderPos,
        ratio: input.ratio,
        markPx: input.markPx ?? "",
        szDecimals: input.meta.szDecimals,
      });
      target = {
        ...raw,
        targetPos: "0",
        capBefore: null,
        capAfter: null,
        capApplied: false,
      };
    } else {
      target = computeTargetPosition({
        leaderPos: input.leaderPos,
        ratio: input.ratio,
        markPx: input.markPx ?? "",
        szDecimals: input.meta.szDecimals,
        maxNotionalUsd: input.maxNotionalUsd,
      });
    }
  } catch {
    return skipPlan(emptyBase, "invalid_target", null);
  }

  const targetValue = new Decimal(target.targetPos);
  const delta = normalizeZero(targetValue.minus(follower));
  const base = {
    ...emptyBase,
    targetPos: target.targetPos,
    delta: decimalString(delta),
    target,
  };

  if (delta.isZero()) {
    return {
      ...base,
      status: "noop",
      reason: null,
      legs: [],
      skippedLegs: [],
    };
  }

  const midValue = input.midPx?.trim()
    ? input.midPx
    : (input.markPx ?? "");
  try {
    parseDecimal(midValue, "mid price");
  } catch {
    return skipPlan(base, "invalid_price", target);
  }

  const isFlip =
    !follower.isZero() &&
    !targetValue.isZero() &&
    follower.isNegative() !== targetValue.isNegative();

  if (isFlip) {
    let legs: OrderLeg[];
    const skippedLegs: SkippedLeg[] = [];
    try {
      const closeSide: OrderSide = follower.gt(0) ? "sell" : "buy";
      const closeLeg = buildLeg(
        "flip_close",
        closeSide,
        follower.abs(),
        input.meta.szDecimals,
        midValue,
        input.maxSlippage,
        mark,
        true,
      );
      legs = [closeLeg];
      const openNotional = targetValue.abs().times(mark);
      if (openNotional.lt(MIN_ORDER_NOTIONAL_USD)) {
        skippedLegs.push({
          kind: "flip_open",
          reason: "below_min_notional",
          notionalUsd: decimalString(openNotional),
        });
      } else {
        const openSide: OrderSide = targetValue.gt(0) ? "buy" : "sell";
        legs.push(
          buildLeg(
            "flip_open",
            openSide,
            targetValue.abs(),
            input.meta.szDecimals,
            midValue,
            input.maxSlippage,
            mark,
            false,
          ),
        );
      }
    } catch {
      return skipPlan(base, "invalid_price", target);
    }
    return {
      ...base,
      status: "orders",
      reason: null,
      legs,
      skippedLegs,
    };
  }

  if (targetValue.isZero()) {
    try {
      const closeSide: OrderSide = follower.gt(0) ? "sell" : "buy";
      const leg = buildLeg(
        "close",
        closeSide,
        follower.abs(),
        input.meta.szDecimals,
        midValue,
        input.maxSlippage,
        mark,
        true,
      );
      return {
        ...base,
        status: "orders",
        reason: null,
        legs: [leg],
        skippedLegs: [],
      };
    } catch {
      return skipPlan(base, "invalid_price", target);
    }
  }

  const deltaNotional = delta.abs().times(mark);
  if (deltaNotional.lt(MIN_ORDER_NOTIONAL_USD)) {
    return skipPlan(base, "below_min_notional", target);
  }

  const side: OrderSide = delta.gt(0) ? "buy" : "sell";
  const reducing =
    !follower.isZero() && (follower.gt(0) ? delta.lt(0) : delta.gt(0));
  const kind: PlanLegKind =
    reducing ? "reduce" : follower.isZero() ? "open" : "add";

  try {
    const qty = truncateToDecimals(delta.abs(), input.meta.szDecimals);
    if (qty.isZero()) {
      return skipPlan(base, "zero_quantity", target);
    }
    const leg = buildLeg(
      kind,
      side,
      qty,
      input.meta.szDecimals,
      midValue,
      input.maxSlippage,
      mark,
      reducing,
    );
    return {
      ...base,
      status: "orders",
      reason: null,
      legs: [leg],
      skippedLegs: [],
    };
  } catch {
    return skipPlan(base, "invalid_price", target);
  }
}
