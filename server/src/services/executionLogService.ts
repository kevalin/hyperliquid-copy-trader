import type { AppDatabase } from "../db/index.js";
import { HttpError } from "../http/errors.js";

export type ExecutionLogResult = "filled" | "partial" | "failed" | "skipped";

export interface ExecutionLogQuery {
  readonly taskId?: number | undefined;
  readonly walletId?: number | undefined;
  readonly coin?: string | undefined;
  readonly result?: string | undefined;
  readonly triggerSource?: string | undefined;
  readonly page?: number | undefined;
  readonly pageSize?: number | undefined;
}

export interface ExecutionLogView {
  readonly id: number;
  readonly taskId: number;
  readonly walletId: number;
  readonly walletName: string;
  readonly triggerSource: string;
  readonly coin: string;
  readonly posBefore: string | null;
  readonly targetPos: string | null;
  readonly side: "buy" | "sell" | null;
  readonly orderQty: string | null;
  readonly result: ExecutionLogResult;
  readonly reason: string | null;
  readonly leaderPx: string | null;
  readonly avgFillPx: string | null;
  readonly slippageBps: string | null;
  readonly latencyMs: number | null;
  readonly cloid: string | null;
  readonly createdAt: number;
}

export interface ExecutionLogsPage {
  readonly logs: ExecutionLogView[];
  readonly page: number;
  readonly pageSize: number;
  readonly total: number;
  readonly totalPages: number;
}

interface LogRow {
  id: number;
  task_id: number;
  wallet_id: number;
  wallet_name: string;
  trigger_source: string;
  coin: string;
  pos_before: string | null;
  target_pos: string | null;
  side: "buy" | "sell" | null;
  order_qty: string | null;
  result: ExecutionLogResult;
  reason: string | null;
  leader_px: string | null;
  avg_fill_px: string | null;
  slippage_bps: string | null;
  latency_ms: number | null;
  cloid: string | null;
  created_at: number;
}

const ALLOWED_RESULTS = new Set(["filled", "partial", "failed", "skipped"]);

export class ExecutionLogService {
  private readonly db: AppDatabase;

  constructor(db: AppDatabase) {
    this.db = db;
  }

  query(query: ExecutionLogQuery = {}): ExecutionLogsPage {
    const page = query.page ?? 1;
    const pageSize = query.pageSize ?? 20;
    if (!Number.isInteger(page) || page < 1) {
      throw new HttpError(400, "VALIDATION_ERROR", "page must be a positive integer");
    }
    if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > 200) {
      throw new HttpError(
        400,
        "VALIDATION_ERROR",
        "pageSize must be an integer between 1 and 200",
      );
    }
    const where: string[] = [];
    const params: Array<string | number> = [];
    if (query.taskId !== undefined) {
      if (!Number.isInteger(query.taskId) || query.taskId < 1) {
        throw new HttpError(400, "VALIDATION_ERROR", "taskId must be a positive integer");
      }
      where.push("task_id = ?");
      params.push(query.taskId);
    }
    if (query.walletId !== undefined) {
      if (!Number.isInteger(query.walletId) || query.walletId < 1) {
        throw new HttpError(400, "VALIDATION_ERROR", "walletId must be a positive integer");
      }
      where.push("wallet_id = ?");
      params.push(query.walletId);
    }
    if (query.coin !== undefined && query.coin !== "") {
      where.push("coin = ?");
      params.push(query.coin);
    }
    if (query.result !== undefined && query.result !== "") {
      if (!ALLOWED_RESULTS.has(query.result)) {
        throw new HttpError(400, "VALIDATION_ERROR", "Invalid result filter");
      }
      where.push("result = ?");
      params.push(query.result);
    }
    if (query.triggerSource !== undefined && query.triggerSource !== "") {
      where.push("trigger_source = ?");
      params.push(query.triggerSource);
    }
    const whereSql = where.length > 0 ? `WHERE ${where.join(" AND ")}` : "";
    const totalRow = this.db.raw
      .prepare(`SELECT COUNT(*) AS count FROM execution_logs ${whereSql}`)
      .get(...params) as { count: number };
    const total = Number(totalRow.count);
    const rows = this.db.raw
      .prepare(
        `SELECT * FROM execution_logs
         ${whereSql}
         ORDER BY created_at DESC, id DESC
         LIMIT ? OFFSET ?`,
      )
      .all(...params, pageSize, (page - 1) * pageSize) as unknown as LogRow[];
    return {
      logs: rows.map((row) => this.toView(row)),
      page,
      pageSize,
      total,
      totalPages: Math.ceil(total / pageSize),
    };
  }

  private toView(row: LogRow): ExecutionLogView {
    return {
      id: row.id,
      taskId: row.task_id,
      walletId: row.wallet_id,
      walletName: row.wallet_name,
      triggerSource: row.trigger_source,
      coin: row.coin,
      posBefore: row.pos_before,
      targetPos: row.target_pos,
      side: row.side,
      orderQty: row.order_qty,
      result: row.result,
      reason: row.reason,
      leaderPx: row.leader_px,
      avgFillPx: row.avg_fill_px,
      slippageBps: row.slippage_bps,
      latencyMs: row.latency_ms,
      cloid: row.cloid,
      createdAt: row.created_at,
    };
  }
}
