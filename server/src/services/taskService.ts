import { Decimal } from "decimal.js";

import type { AppDatabase } from "../db/index.js";
import type { ExchangePort } from "../exchange/types.js";
import { HttpError } from "../http/errors.js";
import type { TaskLifecycleService } from "../engine/taskLifecycle.js";
import type { WalletService } from "./walletService.js";

export type TaskMode = "sync" | "new_only";
export type TaskSizingMode = "fixed_ratio" | "equity_ratio";

export interface TaskView {
  readonly id: number;
  readonly walletId: number;
  readonly walletName: string;
  readonly walletAddress: string;
  readonly leaderAddress: string;
  readonly mode: TaskMode;
  readonly ratio: string;
  readonly maxNotionalUsd: string;
  readonly maxLeverage: number;
  readonly maxSlippage: string;
  readonly sizingMode: TaskSizingMode;
  readonly maxTotalNotionalUsd: string | null;
  readonly coinWhitelist: string[] | null;
  readonly coinBlacklist: string[] | null;
  readonly maxPriceDriftPct: string | null;
  readonly maxDrawdownPct: string | null;
  readonly peakEquityUsd: string | null;
  readonly status: "stopped" | "running" | "paused" | "closing";
  readonly lockBaselineTs: number | null;
  readonly closeError: string | null;
  readonly createdAt: number;
  readonly updatedAt: number;
}

export interface CreateTaskInput {
  readonly walletId: number;
  readonly leaderAddress: string;
  readonly mode: TaskMode;
  readonly ratio: string | number;
  readonly maxNotionalUsd: string | number;
  readonly maxLeverage: string | number;
  readonly maxSlippage?: string | number | undefined;
  readonly sizingMode?: TaskSizingMode | undefined;
  readonly maxTotalNotionalUsd?: string | number | null | undefined;
  readonly coinWhitelist?: string[] | null | undefined;
  readonly coinBlacklist?: string[] | null | undefined;
  readonly maxPriceDriftPct?: string | number | null | undefined;
  readonly maxDrawdownPct?: string | number | null | undefined;
}

export interface UpdateTaskInput {
  readonly leaderAddress?: string | undefined;
  readonly mode?: TaskMode | undefined;
  readonly ratio?: string | number | undefined;
  readonly maxNotionalUsd?: string | number | undefined;
  readonly maxLeverage?: string | number | undefined;
  readonly maxSlippage?: string | number | undefined;
  readonly sizingMode?: TaskSizingMode | undefined;
  readonly maxTotalNotionalUsd?: string | number | null | undefined;
  readonly coinWhitelist?: string[] | null | undefined;
  readonly coinBlacklist?: string[] | null | undefined;
  readonly maxPriceDriftPct?: string | number | null | undefined;
  readonly maxDrawdownPct?: string | number | null | undefined;
}

interface TaskRow {
  readonly id: number;
  readonly wallet_id: number;
  readonly wallet_name: string;
  readonly wallet_address: string;
  readonly leader_address: string;
  readonly mode: TaskMode;
  readonly ratio: string;
  readonly max_notional_usd: string;
  readonly max_leverage: number;
  readonly max_slippage: string;
  readonly sizing_mode: TaskSizingMode;
  readonly max_total_notional_usd: string | null;
  readonly coin_whitelist: string | null;
  readonly coin_blacklist: string | null;
  readonly max_price_drift_pct: string | null;
  readonly max_drawdown_pct: string | null;
  readonly peak_equity_usd: string | null;
  readonly status: "stopped" | "running" | "paused" | "closing";
  readonly lock_baseline_ts: number | null;
  readonly close_error: string | null;
  readonly created_at: number;
  readonly updated_at: number;
}

const ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;
const ACTIVE_INTENT_STATUSES = ["prepared", "submitting", "acked", "uncertain"];

export interface TaskServiceDeps {
  readonly db: AppDatabase;
  readonly exchange: ExchangePort;
  readonly wallets: WalletService;
  readonly lifecycle: TaskLifecycleService;
  readonly now?: (() => number) | undefined;
}

function parseDecimalValue(
  value: string | number,
  field: string,
): Decimal {
  let parsed: Decimal;
  try {
    parsed = new Decimal(value);
  } catch {
    throw new HttpError(400, "VALIDATION_ERROR", `${field} must be a valid number`);
  }
  if (!parsed.isFinite()) {
    throw new HttpError(400, "VALIDATION_ERROR", `${field} must be finite`);
  }
  return parsed;
}

function normalizeRatio(value: string | number): string {
  const parsed = parseDecimalValue(value, "ratio");
  if (!parsed.gt(0)) {
    throw new HttpError(400, "VALIDATION_ERROR", "ratio must be greater than 0");
  }
  return parsed.toFixed();
}

function normalizeMaxNotional(value: string | number): string {
  const parsed = parseDecimalValue(value, "maxNotionalUsd");
  if (parsed.lt(10)) {
    throw new HttpError(
      400,
      "VALIDATION_ERROR",
      "maxNotionalUsd must be at least 10",
    );
  }
  return parsed.toFixed();
}

function normalizeSlippage(value: string | number): string {
  const parsed = parseDecimalValue(value, "maxSlippage");
  if (parsed.lt(0) || parsed.gte(1)) {
    throw new HttpError(
      400,
      "VALIDATION_ERROR",
      "maxSlippage must be in [0, 1)",
    );
  }
  return parsed.toFixed();
}

function normalizeLeverage(value: string | number): number {
  const parsed = parseDecimalValue(value, "maxLeverage");
  if (!parsed.isInteger() || parsed.lt(1) || parsed.gt(100)) {
    throw new HttpError(
      400,
      "VALIDATION_ERROR",
      "maxLeverage must be an integer between 1 and 100",
    );
  }
  return parsed.toNumber();
}

function normalizeLeader(address: string): string {
  const trimmed = address.trim();
  if (!ADDRESS_RE.test(trimmed)) {
    throw new HttpError(400, "VALIDATION_ERROR", "Invalid leader address");
  }
  return trimmed.toLowerCase();
}

function normalizeMode(mode: string): TaskMode {
  if (mode !== "sync" && mode !== "new_only") {
    throw new HttpError(400, "VALIDATION_ERROR", "Invalid task mode");
  }
  return mode;
}

function normalizeSizingMode(mode: string | undefined): TaskSizingMode {
  if (mode === undefined || mode === "fixed_ratio") {
    return "fixed_ratio";
  }
  if (mode === "equity_ratio") {
    return "equity_ratio";
  }
  throw new HttpError(
    400,
    "VALIDATION_ERROR",
    "Invalid sizing mode (must be fixed_ratio or equity_ratio)",
  );
}

function normalizeOptionalMaxTotal(
  value: string | number | null | undefined,
): string | null {
  if (value === undefined || value === null) {
    return null;
  }
  const parsed = parseDecimalValue(value, "maxTotalNotionalUsd");
  if (parsed.lt(10)) {
    throw new HttpError(
      400,
      "VALIDATION_ERROR",
      "maxTotalNotionalUsd must be at least 10",
    );
  }
  return parsed.toFixed();
}

function normalizeCoinList(
  value: string[] | null | undefined,
  field: string,
): string[] | null {
  if (value === undefined || value === null) {
    return null;
  }
  if (!Array.isArray(value)) {
    throw new HttpError(400, "VALIDATION_ERROR", `${field} must be an array`);
  }
  if (value.length > 100) {
    throw new HttpError(400, "VALIDATION_ERROR", `${field} has too many entries`);
  }
  const seen = new Set<string>();
  for (const item of value) {
    if (typeof item !== "string") {
      throw new HttpError(400, "VALIDATION_ERROR", `${field} must contain strings`);
    }
    const normalized = item.trim().toUpperCase();
    if (!/^[A-Z0-9._-]+$/.test(normalized)) {
      throw new HttpError(
        400,
        "VALIDATION_ERROR",
        `${field} contains an invalid coin symbol`,
      );
    }
    seen.add(normalized);
  }
  return seen.size === 0 ? null : [...seen];
}

function parseCoinList(raw: string | null): string[] | null {
  if (!raw) {
    return null;
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      return null;
    }
    const values = parsed
      .filter((item): item is string => typeof item === "string")
      .map((item) => item.trim().toUpperCase())
      .filter((item) => item.length > 0);
    return values.length > 0 ? [...new Set(values)] : null;
  } catch {
    return null;
  }
}

function normalizePriceDrift(
  value: string | number | null | undefined,
): string | null {
  if (value === undefined || value === null) {
    return null;
  }
  const parsed = parseDecimalValue(value, "maxPriceDriftPct");
  if (parsed.lt(0) || parsed.gte(1)) {
    throw new HttpError(
      400,
      "VALIDATION_ERROR",
      "maxPriceDriftPct must be in [0, 1)",
    );
  }
  return parsed.toFixed();
}

function normalizeMaxDrawdown(
  value: string | number | null | undefined,
): string | null {
  if (value === undefined || value === null) {
    return null;
  }
  const parsed = parseDecimalValue(value, "maxDrawdownPct");
  if (!parsed.gt(0) || parsed.gte(1)) {
    throw new HttpError(
      400,
      "VALIDATION_ERROR",
      "maxDrawdownPct must be in (0, 1)",
    );
  }
  return parsed.toFixed();
}

function listsEqual(left: string[] | null, right: string[] | null): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

export class TaskService {
  private readonly db: AppDatabase;
  private readonly exchange: ExchangePort;
  private readonly wallets: WalletService;
  private readonly lifecycle: TaskLifecycleService;
  private readonly now: () => number;

  constructor(deps: TaskServiceDeps) {
    this.db = deps.db;
    this.exchange = deps.exchange;
    this.wallets = deps.wallets;
    this.lifecycle = deps.lifecycle;
    this.now = deps.now ?? (() => Date.now());
  }

  listTasks(): TaskView[] {
    const rows = this.db.raw
      .prepare(
        `${this.selectTaskSql()}
         ORDER BY t.id ASC`,
      )
      .all() as unknown as TaskRow[];
    return rows.map((row) => this.toView(row));
  }

  getTask(taskId: number): TaskView {
    const row = this.db.raw
      .prepare(`${this.selectTaskSql()} WHERE t.id = ?`)
      .get(taskId) as TaskRow | undefined;
    if (!row) {
      throw new HttpError(404, "TASK_NOT_FOUND", "Copy task not found");
    }
    return this.toView(row);
  }

  async createTask(input: CreateTaskInput): Promise<TaskView> {
    const wallet = this.wallets.getWallet(input.walletId);
    const leader = normalizeLeader(input.leaderAddress);
    const mode = normalizeMode(input.mode);
    const ratio = normalizeRatio(input.ratio);
    const maxNotionalUsd = normalizeMaxNotional(input.maxNotionalUsd);
    const maxLeverage = normalizeLeverage(input.maxLeverage);
    const maxSlippage = normalizeSlippage(input.maxSlippage ?? "0.01");
    const sizingMode = normalizeSizingMode(input.sizingMode);
    const maxTotalNotionalUsd = normalizeOptionalMaxTotal(
      input.maxTotalNotionalUsd,
    );
    const coinWhitelist = normalizeCoinList(input.coinWhitelist, "coinWhitelist");
    const coinBlacklist = normalizeCoinList(input.coinBlacklist, "coinBlacklist");
    const maxPriceDriftPct = normalizePriceDrift(input.maxPriceDriftPct);
    const maxDrawdownPct = normalizeMaxDrawdown(input.maxDrawdownPct);
    this.assertLeaderNotFollowerWallet(leader);

    const existing = this.db.raw
      .prepare("SELECT id FROM copy_tasks WHERE wallet_id = ?")
      .get(wallet.id) as { id: number } | undefined;
    if (existing) {
      throw new HttpError(
        409,
        "TASK_EXISTS",
        "A copy task already exists for this wallet",
      );
    }
    const timestamp = this.now();
    try {
      const result = this.db.raw
        .prepare(
          `INSERT INTO copy_tasks
           (wallet_id, leader_address, mode, ratio, max_notional_usd,
            max_leverage, max_slippage, sizing_mode, max_total_notional_usd,
            coin_whitelist, coin_blacklist, max_price_drift_pct, max_drawdown_pct,
            status, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'stopped', ?, ?)`,
        )
        .run(
          wallet.id,
          leader,
          mode,
          ratio,
          maxNotionalUsd,
          maxLeverage,
          maxSlippage,
          sizingMode,
          maxTotalNotionalUsd,
          coinWhitelist ? JSON.stringify(coinWhitelist) : null,
          coinBlacklist ? JSON.stringify(coinBlacklist) : null,
          maxPriceDriftPct,
          maxDrawdownPct,
          timestamp,
          timestamp,
        );
      return this.getTask(Number(result.lastInsertRowid));
    } catch (error) {
      if (
        error instanceof Error &&
        /UNIQUE constraint failed: copy_tasks\.wallet_id/.test(error.message)
      ) {
        throw new HttpError(
          409,
          "TASK_EXISTS",
          "A copy task already exists for this wallet",
        );
      }
      throw error;
    }
  }

  async updateTask(
    taskId: number,
    input: UpdateTaskInput,
  ): Promise<TaskView> {
    return this.lifecycle.runExclusive(taskId, async () => {
      const task = this.getTask(taskId);
      const hasAny =
        input.leaderAddress !== undefined ||
        input.mode !== undefined ||
        input.ratio !== undefined ||
        input.maxNotionalUsd !== undefined ||
        input.maxLeverage !== undefined ||
        input.maxSlippage !== undefined ||
        input.sizingMode !== undefined ||
        input.maxTotalNotionalUsd !== undefined ||
        input.coinWhitelist !== undefined ||
        input.coinBlacklist !== undefined ||
        input.maxPriceDriftPct !== undefined ||
        input.maxDrawdownPct !== undefined;
      if (!hasAny) {
        throw new HttpError(
          400,
          "VALIDATION_ERROR",
          "No task fields to update",
        );
      }

      const nextLeader =
        input.leaderAddress !== undefined
          ? normalizeLeader(input.leaderAddress)
          : task.leaderAddress;
      const nextMode =
        input.mode !== undefined ? normalizeMode(input.mode) : task.mode;
      const nextRatio =
        input.ratio !== undefined ? normalizeRatio(input.ratio) : task.ratio;
      const nextMaxNotional =
        input.maxNotionalUsd !== undefined
          ? normalizeMaxNotional(input.maxNotionalUsd)
          : task.maxNotionalUsd;
      const nextMaxLeverage =
        input.maxLeverage !== undefined
          ? normalizeLeverage(input.maxLeverage)
          : task.maxLeverage;
      const nextMaxSlippage =
        input.maxSlippage !== undefined
          ? normalizeSlippage(input.maxSlippage)
          : task.maxSlippage;
      const nextSizingMode =
        input.sizingMode !== undefined
          ? normalizeSizingMode(input.sizingMode)
          : task.sizingMode;
      const nextMaxTotalNotional =
        input.maxTotalNotionalUsd !== undefined
          ? normalizeOptionalMaxTotal(input.maxTotalNotionalUsd)
          : task.maxTotalNotionalUsd;
      const nextCoinWhitelist =
        input.coinWhitelist !== undefined
          ? normalizeCoinList(input.coinWhitelist, "coinWhitelist")
          : task.coinWhitelist;
      const nextCoinBlacklist =
        input.coinBlacklist !== undefined
          ? normalizeCoinList(input.coinBlacklist, "coinBlacklist")
          : task.coinBlacklist;
      const nextMaxPriceDrift =
        input.maxPriceDriftPct !== undefined
          ? normalizePriceDrift(input.maxPriceDriftPct)
          : task.maxPriceDriftPct;
      const nextMaxDrawdown =
        input.maxDrawdownPct !== undefined
          ? normalizeMaxDrawdown(input.maxDrawdownPct)
          : task.maxDrawdownPct;

      const leaderChanged = nextLeader !== task.leaderAddress.toLowerCase();
      const modeChanged = nextMode !== task.mode;
      if (leaderChanged) {
        this.assertLeaderNotFollowerWallet(nextLeader);
      }
      if (leaderChanged || modeChanged) {
        if (task.status !== "stopped") {
          throw new HttpError(
            409,
            "TASK_NOT_STOPPED",
            "Leader or mode can only be changed while the task is stopped",
          );
        }
        if (this.hasActiveIntent(task.id)) {
          throw new HttpError(
            409,
            "ACTIVE_ORDER_INTENTS",
            "Task has unresolved order intents",
          );
        }
        await this.assertNoNonzeroFollowedPositions(task);
      }

      const paramsChanged =
        nextRatio !== task.ratio ||
        nextMaxNotional !== task.maxNotionalUsd ||
        nextMaxLeverage !== task.maxLeverage ||
        nextMaxSlippage !== task.maxSlippage ||
        nextSizingMode !== task.sizingMode ||
        nextMaxTotalNotional !== task.maxTotalNotionalUsd ||
        !listsEqual(nextCoinWhitelist, task.coinWhitelist) ||
        !listsEqual(nextCoinBlacklist, task.coinBlacklist) ||
        nextMaxPriceDrift !== task.maxPriceDriftPct ||
        nextMaxDrawdown !== task.maxDrawdownPct;
      const timestamp = this.now();
      this.db.transaction(() => {
        this.db.raw
          .prepare(
            `UPDATE copy_tasks
             SET leader_address = ?, mode = ?, ratio = ?, max_notional_usd = ?,
                 max_leverage = ?, max_slippage = ?, sizing_mode = ?,
                 max_total_notional_usd = ?, coin_whitelist = ?,
                 coin_blacklist = ?, max_price_drift_pct = ?,
                 max_drawdown_pct = ?,
                 peak_equity_usd = CASE WHEN max_drawdown_pct = ? THEN peak_equity_usd ELSE NULL END,
                 updated_at = ?
             WHERE id = ?`,
          )
          .run(
            nextLeader,
            nextMode,
            nextRatio,
            nextMaxNotional,
            nextMaxLeverage,
            nextMaxSlippage,
            nextSizingMode,
            nextMaxTotalNotional,
            nextCoinWhitelist ? JSON.stringify(nextCoinWhitelist) : null,
            nextCoinBlacklist ? JSON.stringify(nextCoinBlacklist) : null,
            nextMaxPriceDrift,
            nextMaxDrawdown,
            nextMaxDrawdown,
            timestamp,
            task.id,
          );
        if (leaderChanged || modeChanged) {
          this.lifecycle.getRunner(task.id).coinSets.clear(task.id);
        }
      });

      if (paramsChanged && task.status === "running") {
        await this.lifecycle.reconcile(task.id, {
          triggerSource: "param_change",
          bypassBackoff: true,
        });
      }
      return this.getTask(task.id);
    });
  }

  async startTask(taskId: number): Promise<TaskView> {
    await this.lifecycle.start(taskId);
    return this.getTask(taskId);
  }

  async pauseTask(taskId: number): Promise<TaskView> {
    await this.lifecycle.pause(taskId);
    return this.getTask(taskId);
  }

  async resumeTask(taskId: number): Promise<TaskView> {
    await this.lifecycle.resume(taskId);
    return this.getTask(taskId);
  }

  async stopTask(
    taskId: number,
    closePositions: boolean,
  ): Promise<TaskView> {
    await this.lifecycle.stop(taskId, { closePositions });
    return this.getTask(taskId);
  }

  private selectTaskSql(): string {
    return `SELECT t.id, t.wallet_id, w.name AS wallet_name,
                   w.address AS wallet_address, t.leader_address, t.mode,
                   t.ratio, t.max_notional_usd, t.max_leverage, t.max_slippage,
                   t.sizing_mode, t.max_total_notional_usd, t.coin_whitelist,
                   t.coin_blacklist, t.max_price_drift_pct, t.max_drawdown_pct,
                   t.peak_equity_usd, t.status, t.lock_baseline_ts,
                   t.close_error, t.created_at, t.updated_at
            FROM copy_tasks t
            JOIN wallets w ON w.id = t.wallet_id`;
  }

  private assertLeaderNotFollowerWallet(leader: string): void {
    const match = this.db.raw
      .prepare("SELECT id FROM wallets WHERE lower(address) = lower(?) LIMIT 1")
      .get(leader);
    if (match !== undefined) {
      throw new HttpError(
        400,
        "LEADER_IS_FOLLOWER",
        "Leader address must not be a saved follower wallet address",
      );
    }
  }

  private hasActiveIntent(taskId: number): boolean {
    const placeholders = ACTIVE_INTENT_STATUSES.map(() => "?").join(",");
    return (
      this.db.raw
        .prepare(
          `SELECT 1 AS present FROM order_intents
           WHERE task_id = ? AND status IN (${placeholders})
           LIMIT 1`,
        )
        .get(taskId, ...ACTIVE_INTENT_STATUSES) !== undefined
    );
  }

  private async assertNoNonzeroFollowedPositions(task: TaskView): Promise<void> {
    const followed = this.db.raw
      .prepare("SELECT coin FROM followed_coins WHERE task_id = ?")
      .all(task.id) as Array<{ coin: string }>;
    if (followed.length === 0) {
      return;
    }
    let account;
    try {
      account = await this.exchange.getAccountState(task.walletAddress);
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      throw new HttpError(
        502,
        "EXTERNAL_VALIDATION_FAILED",
        `Unable to verify follower positions: ${detail}`,
      );
    }
    const followedCoins = new Set(followed.map((entry) => entry.coin));
    for (const position of account.positions) {
      if (
        followedCoins.has(position.coin) &&
        !new Decimal(position.szi).isZero()
      ) {
        throw new HttpError(
          409,
          "NONZERO_POSITIONS",
          "Close followed positions before changing leader or mode",
        );
      }
    }
  }

  private toView(row: TaskRow): TaskView {
    return {
      id: row.id,
      walletId: row.wallet_id,
      walletName: row.wallet_name,
      walletAddress: row.wallet_address,
      leaderAddress: row.leader_address,
      mode: row.mode,
      ratio: row.ratio,
      maxNotionalUsd: row.max_notional_usd,
      maxLeverage: row.max_leverage,
      maxSlippage: row.max_slippage,
      sizingMode: row.sizing_mode,
      maxTotalNotionalUsd: row.max_total_notional_usd,
      coinWhitelist: parseCoinList(row.coin_whitelist),
      coinBlacklist: parseCoinList(row.coin_blacklist),
      maxPriceDriftPct: row.max_price_drift_pct,
      maxDrawdownPct: row.max_drawdown_pct,
      peakEquityUsd: row.peak_equity_usd,
      status: row.status,
      lockBaselineTs: row.lock_baseline_ts,
      closeError: row.close_error,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }
}
