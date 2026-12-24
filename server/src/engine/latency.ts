/**
 * Latency from the leader's first fill timestamp to the follower's order
 * submission timestamp. Clock skew must never produce a negative latency.
 */
export function computeLatencyMs(
  leaderFillTimeMs: number,
  submittedAtMs: number,
): number {
  if (!Number.isFinite(leaderFillTimeMs) || !Number.isFinite(submittedAtMs)) {
    return 0;
  }
  return Math.max(0, Math.round(submittedAtMs - leaderFillTimeMs));
}
