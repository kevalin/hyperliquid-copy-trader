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
    if (input.triggerSource === "timer" && input.result === "skipped") {
      const last = this.db.raw
        .prepare(
          `SELECT id, trigger_source, result, reason, pos_before, target_pos,
                  side, order_qty
           FROM execution_logs
           WHERE task_id = ? AND coin = ?
           ORDER BY id DESC LIMIT 1`,
        )
        .get(input.taskId, input.coin) as
        | {
            id: number;
            trigger_source: string;
            result: string;
            reason: string | null;
            pos_before: string | null;
            target_pos: string | null;
            side: string | null;
            order_qty: string | null;
            last_id?: number;
          }
        | undefined;
      if (
        last &&
        last.trigger_source === "timer" &&
        last.result === "skipped" &&
        last.reason === (input.reason ?? null) &&
        last.pos_before === (input.posBefore ?? null) &&
        last.target_pos === (input.targetPos ?? null) &&
        last.side === (input.side ?? null) &&
        last.order_qty === (input.orderQty ?? null)
      ) {
        return last.id;
      }
    }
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
