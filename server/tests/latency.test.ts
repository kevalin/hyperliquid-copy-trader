import { describe, expect, it } from "vitest";

import { computeLatencyMs } from "../src/engine/latency.js";

describe("computeLatencyMs", () => {
  it("returns non-negative elapsed milliseconds from the leader fill", () => {
    expect(computeLatencyMs(1_700_000_000_000, 1_700_000_001_250)).toBe(1250);
    expect(computeLatencyMs(1_700_000_000_000, 1_700_000_000_000)).toBe(0);
  });

  it("clamps negative skew and invalid inputs to zero", () => {
    expect(computeLatencyMs(1_700_000_002_000, 1_700_000_000_000)).toBe(0);
    expect(computeLatencyMs(Number.NaN, 1_700_000_000_000)).toBe(0);
    expect(computeLatencyMs(1_700_000_000_000, Number.POSITIVE_INFINITY)).toBe(0);
  });
});
