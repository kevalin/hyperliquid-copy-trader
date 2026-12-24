import type { AppDatabase } from "../db/index.js";
import { HttpError } from "../http/errors.js";

export interface QualityView {
  readonly taskId: number;
  readonly sampleSize: number;
  readonly orderAttempts: number;
  readonly filledCount: number;
  readonly partialCount: number;
  readonly failedCount: number;
  readonly skippedCount: number;
  readonly fillRate: number | null;
  readonly avgSlippageBps: number | null;
  readonly avgLatencyMs: number | null;
  readonly p50LatencyMs: number | null;
  readonly p95LatencyMs: number | null;
  readonly windowStart: number | null;
  readonly windowEnd: number | null;
  readonly latestLogAt: number | null;
  readonly updatedAt: number;
}

export interface QualityServiceDeps {
  readonly db: AppDatabase;
  readonly now?: (() => number) | undefined;
}

interface SummaryRow {
  readonly sampleSize: number;
  readonly orderAttempts: number;
  readonly filledCount: number;
  readonly partialCount: number;
  readonly failedCount: number;
  readonly skippedCount: number;
  readonly avgSlippageBps: number | null;
  readonly avgLatencyMs: number | null;
  readonly windowStart: number | null;
  readonly windowEnd: number | null;
}

/**
 * Nearest-rank percentile (ceil(p * n) - 1) over an ascending non-empty
 * sample. Returned as an integer for stable reporting.
 */
export function nearestRankPercentile(
  values: readonly number[],
  percentile: number,
): number | null {
  const sorted = values
    .filter((value) => Number.isFinite(value))
    .slice()
    .sort((a, b) => a - b);
  if (sorted.length === 0) {
    return null;
  }
  const clamped = Math.min(1, Math.max(0, percentile));
  const rank = Math.ceil(clamped * sorted.length) - 1;
  const index = Math.min(sorted.length - 1, Math.max(0, rank));
  return Math.round(sorted[index] ?? 0);
}

export class QualityService {
  private readonly db: AppDatabase;
  private readonly now: () => number;

  constructor(deps: QualityServiceDeps) {
    this.db = deps.db;
    this.now = deps.now ?? (() => Date.now());
  }

  getQuality(taskId: number): QualityView {
    const task = this.db.raw
      .prepare("SELECT id FROM copy_tasks WHERE id = ?")
      .get(taskId) as { id: number } | undefined;
    if (!task) {
      throw new HttpError(404, "TASK_NOT_FOUND", "Copy task not found");
    }

    const summary = this.db.raw
      .prepare(
        `SELECT
           COUNT(*) AS sampleSize,
           COALESCE(SUM(CASE
             WHEN order_qty IS NOT NULL
               AND result IN ('filled', 'partial', 'failed')
             THEN 1 ELSE 0 END), 0) AS orderAttempts,
           COALESCE(SUM(CASE WHEN result = 'filled' THEN 1 ELSE 0 END), 0) AS filledCount,
           COALESCE(SUM(CASE WHEN result = 'partial' THEN 1 ELSE 0 END), 0) AS partialCount,
           COALESCE(SUM(CASE WHEN result = 'failed' THEN 1 ELSE 0 END), 0) AS failedCount,
           COALESCE(SUM(CASE WHEN result = 'skipped' THEN 1 ELSE 0 END), 0) AS skippedCount,
           AVG(CAST(slippage_bps AS REAL)) AS avgSlippageBps,
           AVG(CAST(latency_ms AS REAL)) AS avgLatencyMs,
           MIN(created_at) AS windowStart,
           MAX(created_at) AS windowEnd
         FROM execution_logs
         WHERE task_id = ?`,
      )
      .get(taskId) as unknown as SummaryRow;

    const latencyRows = this.db.raw
      .prepare(
        `SELECT latency_ms
         FROM execution_logs
         WHERE task_id = ? AND latency_ms IS NOT NULL`,
      )
      .all(taskId) as Array<{ latency_ms: number | string }>;
    const latencies = latencyRows
      .map((row) => Number(row.latency_ms))
      .filter((value) => Number.isFinite(value));

    const orderAttempts = Number(summary.orderAttempts ?? 0);
    const filledCount = Number(summary.filledCount ?? 0);
    const partialCount = Number(summary.partialCount ?? 0);
    const fillRate =
      orderAttempts > 0 ? (filledCount + partialCount) / orderAttempts : null;
    const avgSlippageBps =
      summary.avgSlippageBps === null || summary.avgSlippageBps === undefined
        ? null
        : Number(summary.avgSlippageBps);
    const avgLatencyMs =
      summary.avgLatencyMs === null ||
      summary.avgLatencyMs === undefined ||
      latencies.length === 0
        ? null
        : Math.round(Number(summary.avgLatencyMs));
    const windowStart =
      summary.windowStart === null || summary.windowStart === undefined
        ? null
        : Number(summary.windowStart);
    const windowEnd =
      summary.windowEnd === null || summary.windowEnd === undefined
        ? null
        : Number(summary.windowEnd);

    return {
      taskId,
      sampleSize: Number(summary.sampleSize ?? 0),
      orderAttempts,
      filledCount,
      partialCount,
      failedCount: Number(summary.failedCount ?? 0),
      skippedCount: Number(summary.skippedCount ?? 0),
      fillRate,
      avgSlippageBps,
      avgLatencyMs,
      p50LatencyMs: nearestRankPercentile(latencies, 0.5),
      p95LatencyMs: nearestRankPercentile(latencies, 0.95),
      windowStart,
      windowEnd,
      latestLogAt: windowEnd,
      updatedAt: this.now(),
    };
  }
}
