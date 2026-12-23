import { Decimal } from "decimal.js";

import type { AlertNotifier, AlertEvent } from "../alerts/alertNotifier.js";
import {
  computeLimitPrice,
  formatQty,
} from "../calculator.js";
import type { AppDatabase } from "../db/index.js";
import type {
  ExchangePort,
  LeaderPositionSnapshot,
  WalletSigner,
} from "../exchange/types.js";
import {
  ActiveIntentExistsError,
  type OrderIntent,
} from "./orderIntents.js";
import { ExecutionLogWriter } from "./executionLogs.js";
import { computeLatencyMs } from "./latency.js";
import {
  TaskRunner,
  type MarketDataSource,
} from "./taskRunner.js";
import type { OrderBackoff } from "./orderBackoff.js";
import { PriceReferenceStore } from "./priceReferenceStore.js";

export type TaskStatus = "stopped" | "running" | "paused" | "closing";

export type LifecycleErrorCode =
  | "NOT_FOUND"
  | "CONFLICT"
  | "LEADER_FETCH_FAILED";

export class TaskLifecycleError extends Error {
  readonly code: LifecycleErrorCode;

  constructor(code: LifecycleErrorCode, message: string) {
    super(message);
    this.name = "TaskLifecycleError";
    this.code = code;
  }
}

export interface TaskStateSnapshot {
  readonly taskId: number;
  readonly status: TaskStatus;
  readonly closeError: string | null;
  readonly lockBaselineTs: number | null;
  readonly locked: string[];
  readonly followed: string[];
  readonly updatedAt: number;
}

export interface TaskStateEvent {
  readonly taskId: number;
  readonly status: TaskStatus;
  readonly previousStatus: TaskStatus;
}

export interface TaskLifecycleDeps {
  readonly db: AppDatabase;
  readonly exchange: ExchangePort;
  readonly market: MarketDataSource;
  readonly signerForWallet: (walletId: number) => Promise<WalletSigner>;
  readonly now?: (() => number) | undefined;
  readonly sleep?: ((ms: number) => Promise<void>) | undefined;
  readonly settlePollMs?: number | undefined;
  readonly settleTimeoutMs?: number | undefined;
  readonly retryDelayMs?: number | undefined;
  readonly backoff?: OrderBackoff | undefined;
  readonly priceReference?: PriceReferenceStore | undefined;
  readonly alerts?: AlertNotifier | undefined;
}

interface TaskRow {
  readonly id: number;
  readonly wallet_id: number;
  readonly wallet_name: string;
  readonly leader_address: string;
  readonly mode: "sync" | "new_only";
  readonly ratio: string;
  readonly max_notional_usd: string;
  readonly max_leverage: number;
  readonly max_slippage: string;
  readonly status: TaskStatus;
  readonly lock_baseline_ts: number | null;
  readonly close_error: string | null;
  readonly updated_at: number;
}

function safeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

const UNRESOLVED_STATUSES = new Set([
  "prepared",
  "submitting",
  "acked",
  "uncertain",
]);

interface CloseCoinResult {
  readonly closed: boolean;
  readonly error: string | null;
}

export class TaskLifecycleService {
  private readonly db: AppDatabase;
  private readonly exchange: ExchangePort;
  private readonly market: MarketDataSource;
  private readonly signerForWallet: (walletId: number) => Promise<WalletSigner>;
  private readonly now: () => number;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly settlePollMs: number;
  private readonly settleTimeoutMs: number;
  private readonly retryDelayMs: number;
  private readonly backoff: OrderBackoff | undefined;
  private readonly priceReferenceStore: PriceReferenceStore;
  private readonly alerts: AlertNotifier | undefined;
  private readonly logs: ExecutionLogWriter;
  private readonly runners = new Map<number, TaskRunner>();
  private readonly tails = new Map<number, Promise<void>>();
  private stateListener:
    | ((event: TaskStateEvent) => void | Promise<void>)
    | undefined;

  constructor(deps: TaskLifecycleDeps) {
    this.db = deps.db;
    this.exchange = deps.exchange;
    this.market = deps.market;
    this.signerForWallet = deps.signerForWallet;
    this.now = deps.now ?? (() => Date.now());
    this.sleep =
      deps.sleep ??
      ((ms) =>
        new Promise<void>((resolve) => {
          setTimeout(resolve, ms);
        }));
    this.settlePollMs = deps.settlePollMs ?? 150;
    this.settleTimeoutMs = deps.settleTimeoutMs ?? 5_000;
    this.retryDelayMs = deps.retryDelayMs ?? 500;
    this.backoff = deps.backoff;
    this.priceReferenceStore = deps.priceReference ?? new PriceReferenceStore();
    this.alerts = deps.alerts;
    this.logs = new ExecutionLogWriter(this.db, this.now);
  }

  /** Shared latest leader fill prices used by TaskRunner anti-chase checks. */
  get priceReference(): PriceReferenceStore {
    return this.priceReferenceStore;
  }

  getRunner(taskId: number): TaskRunner {
    let runner = this.runners.get(taskId);
    if (!runner) {
      runner = new TaskRunner({
        db: this.db,
        taskId,
        exchange: this.exchange,
        market: this.market,
        signerForWallet: this.signerForWallet,
        now: this.now,
        sleep: this.sleep,
        settlePollMs: this.settlePollMs,
        settleTimeoutMs: this.settleTimeoutMs,
        priceReference: this.priceReferenceStore,
        alerts: this.alerts,
        onBreakerTriggered: (taskId, _reason) => {
          void Promise.resolve()
            .then(() => this.stop(taskId, { closePositions: true }))
            .catch(() => undefined);
        },
        ...(this.backoff ? { backoff: this.backoff } : {}),
      });
      this.runners.set(taskId, runner);
    }
    return runner;
  }

  removeRunner(taskId: number): void {
    const runner = this.runners.get(taskId);
    if (runner) {
      runner.close();
      this.runners.delete(taskId);
    }
  }

  setTaskStateListener(
    listener: ((event: TaskStateEvent) => void | Promise<void>) | undefined,
  ): void {
    this.stateListener = listener;
  }

  async start(taskId: number): Promise<TaskStateSnapshot> {
    return this.runExclusive(taskId, async () => {
      const task = this.requireTask(taskId);
      if (task.status !== "stopped") {
        throw new TaskLifecycleError(
          "CONFLICT",
          `Task ${taskId} cannot start from ${task.status}`,
        );
      }

      let leaderSnapshot: LeaderPositionSnapshot | null = null;
      if (task.mode === "new_only") {
        try {
          leaderSnapshot = await this.exchange.getLeaderPositions(
            task.leader_address,
          );
        } catch (error) {
          throw new TaskLifecycleError(
            "LEADER_FETCH_FAILED",
            `Leader fetch failed: ${safeError(error)}`,
          );
        }
      }

      const runner = this.getRunner(taskId);
      const timestamp = this.now();
      this.db.transaction(() => {
        const update = this.db.raw
          .prepare(
            `UPDATE copy_tasks
             SET status = 'running', close_error = NULL, peak_equity_usd = NULL,
                 updated_at = ?
             WHERE id = ? AND status = 'stopped'`,
          )
          .run(timestamp, taskId);
        if (Number(update.changes) !== 1) {
          throw new TaskLifecycleError(
            "CONFLICT",
            `Task ${taskId} changed state during start`,
          );
        }
        if (task.mode === "new_only") {
          const snapshot = leaderSnapshot as LeaderPositionSnapshot;
          runner.coinSets.startSnapshot(
            taskId,
            snapshot.positions,
            snapshot.time,
          );
        } else {
          runner.coinSets.startSnapshot(taskId, {}, 0);
        }
      });

      runner.resume();
      await this.notifyState(taskId, "running", "stopped");
      await runner.runReconcile({ triggerSource: "startup" });
      return this.snapshot(taskId);
    });
  }

  async pause(taskId: number): Promise<TaskStateSnapshot> {
    return this.runExclusive(taskId, async () => {
      const task = this.requireTask(taskId);
      if (task.status !== "running") {
        throw new TaskLifecycleError(
          "CONFLICT",
          `Task ${taskId} cannot pause from ${task.status}`,
        );
      }
      const runner = this.getRunner(taskId);
      const timestamp = this.now();
      this.db.raw
        .prepare(
          `UPDATE copy_tasks
           SET status = 'paused', updated_at = ?
           WHERE id = ? AND status = 'running'`,
        )
        .run(timestamp, taskId);
      runner.pause();
      await this.notifyState(taskId, "paused", "running");
      return this.snapshot(taskId);
    });
  }

  async resume(taskId: number): Promise<TaskStateSnapshot> {
    return this.runExclusive(taskId, async () => {
      const task = this.requireTask(taskId);
      if (task.status !== "paused") {
        throw new TaskLifecycleError(
          "CONFLICT",
          `Task ${taskId} cannot resume from ${task.status}`,
        );
      }
      const timestamp = this.now();
      this.db.raw
        .prepare(
          `UPDATE copy_tasks
           SET status = 'running', updated_at = ?
           WHERE id = ? AND status = 'paused'`,
        )
        .run(timestamp, taskId);
      const runner = this.getRunner(taskId);
      runner.resume();
      await this.notifyState(taskId, "running", "paused");
      await runner.runReconcile({ triggerSource: "resume" });
      return this.snapshot(taskId);
    });
  }

  async stop(
    taskId: number,
    options: { readonly closePositions?: boolean } = {},
  ): Promise<TaskStateSnapshot> {
    return this.runExclusive(taskId, async () => {
      const task = this.requireTask(taskId);
      if (task.status !== "running" && task.status !== "paused") {
        throw new TaskLifecycleError(
          "CONFLICT",
          `Task ${taskId} cannot stop from ${task.status}`,
        );
      }
      const runner = this.getRunner(taskId);
      const timestamp = this.now();
      if (options.closePositions !== true) {
        this.db.raw
          .prepare(
            `UPDATE copy_tasks
             SET status = 'stopped', close_error = NULL, peak_equity_usd = NULL,
                 updated_at = ?
             WHERE id = ?`,
          )
          .run(timestamp, taskId);
        runner.pause();
        await runner.waitForIdle();
        await this.notifyState(taskId, "stopped", task.status);
        return this.snapshot(taskId);
      }

      this.db.raw
        .prepare(
          `UPDATE copy_tasks
           SET status = 'closing', close_error = NULL, updated_at = ?
           WHERE id = ?`,
        )
        .run(timestamp, taskId);
      runner.pause();
      await runner.waitForIdle();
      await this.notifyState(taskId, "closing", task.status);
      return this.runClosingFlow(taskId, runner);
    });
  }

  async continueClosing(taskId: number): Promise<TaskStateSnapshot> {
    return this.runExclusive(taskId, async () => {
      const task = this.requireTask(taskId);
      if (task.status !== "closing") {
        throw new TaskLifecycleError(
          "CONFLICT",
          `Task ${taskId} is not closing`,
        );
      }
      const runner = this.getRunner(taskId);
      runner.pause();
      await runner.waitForIdle();
      return this.runClosingFlow(taskId, runner);
    });
  }

  async recoverClosingTasks(): Promise<TaskStateSnapshot[]> {
    const rows = this.db.raw
      .prepare("SELECT id FROM copy_tasks WHERE status = 'closing' ORDER BY id")
      .all() as Array<{ id: number }>;
    const results: TaskStateSnapshot[] = [];
    for (const row of rows) {
      results.push(await this.continueClosing(row.id));
    }
    return results;
  }

  async reconcile(
    taskId: number,
    options: { readonly triggerSource?: string; readonly bypassBackoff?: boolean } = {},
  ) {
    const runner = this.getRunner(taskId);
    return runner.runReconcile({
      triggerSource: options.triggerSource ?? "timer",
      bypassBackoff: options.bypassBackoff,
    });
  }

  shutdown(): void {
    for (const runner of this.runners.values()) {
      runner.close();
    }
    this.runners.clear();
  }

  snapshot(taskId: number): TaskStateSnapshot {
    const task = this.requireTask(taskId);
    const runner = this.getRunner(taskId);
    const sets = runner.coinSets.getSets(taskId);
    return {
      taskId,
      status: task.status,
      closeError: task.close_error,
      lockBaselineTs: task.lock_baseline_ts,
      locked: sets.locked,
      followed: sets.followed,
      updatedAt: task.updated_at,
    };
  }

  private async runClosingFlow(
    taskId: number,
    runner: TaskRunner,
  ): Promise<TaskStateSnapshot> {
    try {
      const task = this.requireTask(taskId);
      await this.waitForUnresolvedIntents(taskId, runner);

      const signer = await this.signerForWallet(task.wallet_id);
      const followed = runner.coinSets.getSets(taskId).followed;
      const failures: string[] = [];

      for (const coin of followed) {
        const result = await this.closeCoin(task, runner, signer, coin);
        if (!result.closed) {
          failures.push(`${coin}: ${result.error ?? "close failed"}`);
        }
      }

      if (followed.length > 0) {
        try {
          const account = await this.exchange.getAccountState(signer.address);
          for (const coin of followed) {
            const residual =
              account.positions.find((p) => p.coin === coin)?.szi ?? "0";
            if (!new Decimal(residual).isZero()) {
              const message = `residual position ${coin}=${residual}`;
              if (!failures.some((entry) => entry.startsWith(`${coin}:`))) {
                failures.push(`${coin}: ${message}`);
              }
            }
          }
        } catch (error) {
          failures.push(`follower_fetch_failed: ${safeError(error)}`);
        }
      }

      if (failures.length > 0) {
        const message = failures.join("; ");
        this.setCloseError(taskId, message);
        return this.snapshot(taskId);
      }

      const timestamp = this.now();
      this.db.transaction(() => {
        runner.coinSets.clear(taskId);
        this.db.raw
          .prepare(
            `UPDATE copy_tasks
             SET status = 'stopped', close_error = NULL, peak_equity_usd = NULL,
                 updated_at = ?
             WHERE id = ? AND status = 'closing'`,
          )
          .run(timestamp, taskId);
      });
      await this.notifyState(taskId, "stopped", "closing");
      return this.snapshot(taskId);
    } catch (error) {
      this.setCloseError(taskId, safeError(error));
      return this.snapshot(taskId);
    }
  }

  private async notifyState(
    taskId: number,
    status: TaskStatus,
    previousStatus: TaskStatus,
  ): Promise<void> {
    if (!this.stateListener) {
      return;
    }
    try {
      await this.stateListener({ taskId, status, previousStatus });
    } catch {
      // Listener failure must never roll back a committed state transition.
    }
  }

  private async waitForUnresolvedIntents(
    taskId: number,
    runner: TaskRunner,
  ): Promise<void> {
    const deadline = this.now() + this.settleTimeoutMs;
    while (true) {
      const active = runner.intents
        .listUnresolved()
        .filter((intent) => intent.taskId === taskId);
      if (active.length === 0) {
        return;
      }
      for (const intent of active) {
        if (intent.status === "acked") {
          await runner.intents.settleAcked(intent.id);
        } else if (
          intent.status === "prepared" ||
          intent.status === "submitting" ||
          intent.status === "uncertain"
        ) {
          await runner.intents.recoverIntent(intent.id);
        }
      }
      const remaining = runner.intents
        .listUnresolved()
        .filter(
          (intent) =>
            intent.taskId === taskId &&
            UNRESOLVED_STATUSES.has(intent.status),
        );
      if (remaining.length === 0) {
        return;
      }
      if (this.now() >= deadline) {
        throw new Error(
          `unresolved order intents remain: ${remaining
            .map((intent) => intent.cloid)
            .join(",")}`,
        );
      }
      await this.sleep(this.settlePollMs);
    }
  }

  private async closeCoin(
    task: TaskRow,
    runner: TaskRunner,
    signer: WalletSigner,
    coin: string,
  ): Promise<CloseCoinResult> {
    const startTime = this.now();
    let lastError: string | null = null;
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      let account;
      try {
        account = await this.exchange.getAccountState(signer.address);
      } catch (error) {
        return {
          closed: false,
          error: `follower_fetch_failed: ${safeError(error)}`,
        };
      }
      const position =
        account.positions.find((item) => item.coin === coin)?.szi ?? "0";
      if (new Decimal(position).isZero()) {
        return { closed: true, error: null };
      }

      let ctx;
      try {
        ctx = await this.market.getMarketContext(coin);
      } catch (error) {
        return {
          closed: false,
          error: `market_data_unavailable: ${safeError(error)}`,
        };
      }
      const side: "buy" | "sell" = new Decimal(position).gt(0)
        ? "sell"
        : "buy";
      let qty: string;
      let limitPx: string;
      try {
        qty = formatQty(new Decimal(position).abs(), ctx.meta.szDecimals);
        if (qty === "0") {
          return { closed: false, error: `zero close quantity for ${coin}` };
        }
        limitPx = computeLimitPrice(
          ctx.midPx,
          task.max_slippage,
          side,
          ctx.meta.szDecimals,
        );
      } catch (error) {
        return { closed: false, error: safeError(error) };
      }

      let intent: OrderIntent;
      try {
        intent = await runner.intents.submitNew({
          taskId: task.id,
          walletId: task.wallet_id,
          coin,
          kind: "close",
          triggerSource: "stop_close",
          side,
          qty,
          limitPx,
          reduceOnly: true,
          expectedBefore: position,
          targetPos: "0",
        });
      } catch (error) {
        if (error instanceof ActiveIntentExistsError) {
          lastError = "active order intent blocks close";
        } else {
          lastError = `order_submit_failed: ${safeError(error)}`;
        }
        this.writeCloseLog(task, {
          coin,
          posBefore: position,
          side,
          orderQty: qty,
          result: "failed",
          reason: lastError,
          leaderPx: ctx.markPx,
          latencyMs: computeLatencyMs(startTime, this.now()),
        });
        if (attempt < 3 && this.retryDelayMs > 0) {
          await this.sleep(this.retryDelayMs);
        }
        continue;
      }

      const finalIntent = await this.waitForSettlement(intent, runner);
      const latencyMs = computeLatencyMs(
        startTime,
        finalIntent.submittedAt ?? this.now(),
      );
      if (
        finalIntent.status === "settled" ||
        finalIntent.status === "acked"
      ) {
        let result: "filled" | "partial" = "filled";
        try {
          if (new Decimal(finalIntent.filledQty ?? "0").lt(qty)) {
            result = "partial";
          }
        } catch {
          result = "partial";
        }
        this.writeCloseLog(task, {
          coin,
          posBefore: position,
          side,
          orderQty: qty,
          result,
          reason:
            finalIntent.status === "acked"
              ? "awaiting_position_confirmation"
              : null,
          leaderPx: ctx.markPx,
          avgFillPx: finalIntent.avgFillPx,
          latencyMs,
          cloid: finalIntent.cloid,
        });
        if (finalIntent.status === "acked") {
          return {
            closed: false,
            error: `close position not confirmed for ${coin}`,
          };
        }
        // Re-read fresh position on the next attempt; may be partial residue.
        continue;
      }

      lastError = finalIntent.lastError ?? "close order failed";
      this.writeCloseLog(task, {
        coin,
        posBefore: position,
        side,
        orderQty: qty,
        result: "failed",
        reason: lastError,
        leaderPx: ctx.markPx,
        latencyMs,
        cloid: finalIntent.cloid,
      });
      if (finalIntent.status === "rejected") {
        if (attempt < 3 && this.retryDelayMs > 0) {
          await this.sleep(this.retryDelayMs);
        }
        continue;
      }
      return { closed: false, error: lastError };
    }

    let account;
    try {
      account = await this.exchange.getAccountState(signer.address);
    } catch (error) {
      return {
        closed: false,
        error: `follower_fetch_failed: ${safeError(error)}`,
      };
    }
    const residual =
      account.positions.find((item) => item.coin === coin)?.szi ?? "0";
    if (new Decimal(residual).isZero()) {
      return { closed: true, error: null };
    }
    return {
      closed: false,
      error:
        lastError ?? `residual position ${coin}=${residual} after 3 attempts`,
    };
  }

  private async waitForSettlement(
    intent: OrderIntent,
    runner: TaskRunner,
  ): Promise<OrderIntent> {
    let current = intent;
    if (current.status !== "acked") {
      return current;
    }
    const deadline = this.now() + this.settleTimeoutMs;
    while (true) {
      const result = await runner.intents.settleAcked(current.id);
      if (result.settled) {
        return result.intent;
      }
      current = result.intent;
      if (current.status !== "acked") {
        return current;
      }
      if (this.now() >= deadline) {
        return current;
      }
      await this.sleep(this.settlePollMs);
    }
  }

  private writeCloseLog(
    task: TaskRow,
    input: {
      readonly coin: string;
      readonly posBefore: string;
      readonly side: "buy" | "sell";
      readonly orderQty: string;
      readonly result: "filled" | "partial" | "failed";
      readonly reason: string | null;
      readonly leaderPx: string | null;
      readonly avgFillPx?: string | null;
      readonly latencyMs: number;
      readonly cloid?: string;
    },
  ): void {
    this.logs.write({
      taskId: task.id,
      walletId: task.wallet_id,
      walletName: task.wallet_name,
      triggerSource: "stop_close",
      coin: input.coin,
      posBefore: input.posBefore,
      targetPos: "0",
      side: input.side,
      orderQty: input.orderQty,
      result: input.result,
      reason: input.reason,
      leaderPx: input.leaderPx,
      avgFillPx: input.avgFillPx ?? null,
      latencyMs: input.latencyMs,
      cloid: input.cloid ?? null,
      createdAt: this.now(),
    });
  }

  private setCloseError(taskId: number, error: string): void {
    this.db.raw
      .prepare(
        `UPDATE copy_tasks
         SET close_error = ?, updated_at = ?
         WHERE id = ? AND status = 'closing'`,
      )
      .run(error, this.now(), taskId);
    this.emitAlert({
      key: `close_error:${taskId}`,
      severity: "error",
      title: "停止平仓失败",
      message: `任务 #${taskId} 停止平仓未完成：${error}`,
      details: { taskId, status: "closing", closeError: error },
    });
  }

  private emitAlert(event: AlertEvent): void {
    if (!this.alerts) {
      return;
    }
    try {
      const result = this.alerts.notify(event);
      if (result && typeof result.then === "function") {
        void Promise.resolve(result).catch(() => undefined);
      }
    } catch {
      // Alert delivery must never affect close flows.
    }
  }

  private requireTask(taskId: number): TaskRow {
    const row = this.db.raw
      .prepare(
        `SELECT t.id, t.wallet_id, w.name AS wallet_name, t.leader_address,
                t.mode, t.ratio, t.max_notional_usd, t.max_leverage,
                t.max_slippage, t.status, t.lock_baseline_ts, t.close_error,
                t.updated_at
         FROM copy_tasks t
         JOIN wallets w ON w.id = t.wallet_id
         WHERE t.id = ?`,
      )
      .get(taskId) as TaskRow | undefined;
    if (!row) {
      throw new TaskLifecycleError("NOT_FOUND", "Copy task not found");
    }
    return row;
  }

  async runExclusive<T>(
    taskId: number,
    fn: () => Promise<T>,
  ): Promise<T> {
    const previous = this.tails.get(taskId) ?? Promise.resolve();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const tail = previous.then(() => gate);
    this.tails.set(taskId, tail);
    await previous.catch(() => undefined);
    try {
      return await fn();
    } finally {
      release();
      if (this.tails.get(taskId) === tail) {
        this.tails.delete(taskId);
      }
    }
  }
}
