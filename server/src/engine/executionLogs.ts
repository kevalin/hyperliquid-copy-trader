import type { AppDatabase } from "../db/index.js";

export type ExecutionLogResult = "filled" | "partial" | "failed" | "skipped";

export interface ExecutionLogInput {
  readonly taskId: number;
  readonly walletId: number;
  readonly walletName: string;
  readonly triggerSource: string;
  readonly coin: string;
  readonly posBefore?: string | null;
  readonly targetPos?: string | null;
  readonly side?: "buy" | "sell" | null;
  readonly orderQty?: string | null;
  readonly result: ExecutionLogResult;
  readonly reason?: string | null;
  readonly leaderPx?: string | null;
  readonly avgFillPx?: string | null;
  readonly slippageBps?: string | null;
  readonly latencyMs?: number | null;
  readonly cloid?: string | null;
  readonly createdAt?: number;
}

export class ExecutionLogWriter {
  private readonly db: AppDatabase;
  private readonly now: () => number;

  constructor(db: AppDatabase, now: () => number = () => Date.now()) {
    this.db = db;
    this.now = now;
  }

  write(input: ExecutionLogInput): number {
    const result = this.db.raw
      .prepare(
        `INSERT INTO execution_logs
         (task_id, wallet_id, wallet_name, trigger_source, coin,
          pos_before, target_pos, side, order_qty, result, reason,
          leader_px, avg_fill_px, slippage_bps, latency_ms, cloid, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        input.taskId,
        input.walletId,
        input.walletName,
        input.triggerSource,
        input.coin,
        input.posBefore ?? null,
        input.targetPos ?? null,
        input.side ?? null,
        input.orderQty ?? null,
        input.result,
        input.reason ?? null,
        input.leaderPx ?? null,
        input.avgFillPx ?? null,
        input.slippageBps ?? null,
        input.latencyMs ?? null,
        input.cloid ?? null,
        input.createdAt ?? this.now(),
      );
    return Number(result.lastInsertRowid);
  }
}
