import type { AlertEvent, AlertNotifier } from "../alerts/alertNotifier.js";
import type { AppDatabase } from "../db/index.js";
import {
  LeaderDataHub,
  type LeaderDataHubOptions,
  type LeaderFillEvent,
  type LeaderFillListener,
} from "../exchange/leaderHub.js";
import { isMainPerpCoin } from "../calculator.js";
import {
  ReconcileCoordinator,
  type ReconcileDirty,
} from "./reconcileCoordinator.js";
import type { TaskLifecycleService } from "./taskLifecycle.js";
import { AlertNotifier as DefaultAlertNotifier } from "../alerts/alertNotifier.js";
import {
  PriceReferenceStore,
} from "./priceReferenceStore.js";

export type RuntimeLogLevel = "info" | "warn" | "error";

export type RuntimeLog = (
  level: RuntimeLogLevel,
  message: string,
  context?: Record<string, unknown>,
) => void;

export interface CopyRuntimeOptions {
  readonly db: AppDatabase;
  readonly lifecycle: TaskLifecycleService;
  readonly now?: (() => number) | undefined;
  readonly hubOptions?: Omit<LeaderDataHubOptions, "onReconnect"> | undefined;
  readonly debounceMs?: number | undefined;
  readonly maxWaitMs?: number | undefined;
  readonly periodicIntervalMs?: number | undefined;
  readonly enablePeriodicTimer?: boolean | undefined;
  readonly log?: RuntimeLog | undefined;
  readonly priceReference?: PriceReferenceStore | undefined;
  readonly alerts?: AlertNotifier | undefined;
  readonly stallThresholdMs?: number | undefined;
  readonly wsOutageAlertMs?: number | undefined;
}

interface ActiveTask {
  readonly taskId: number;
  readonly leader: string;
  readonly runner: ReturnType<TaskLifecycleService["getRunner"]>;
  readonly listener: LeaderFillListener;
  readonly coordinator: ReconcileCoordinator;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Wires live leader fills and periodic safety reconciliations into the
 * lifecycle-managed TaskRunners. One coordinator and hub listener exists per
 * active running task; stop/pause tears them down before closing the task.
 */
export class CopyRuntime {
  private readonly db: AppDatabase;
  private readonly lifecycle: TaskLifecycleService;
  private readonly now: () => number;
  private readonly debounceMs: number;
  private readonly maxWaitMs: number;
  private readonly periodicIntervalMs: number;
  private readonly enablePeriodicTimer: boolean;
  private readonly log: RuntimeLog;
  private readonly alerts: AlertNotifier;
  private readonly stallThresholdMs: number;
  private readonly wsOutageAlertMs: number;
  private readonly priceStore: PriceReferenceStore;
  private readonly hub: LeaderDataHub;
  private readonly active = new Map<number, ActiveTask>();
  private periodicTimer: ReturnType<typeof setInterval> | null = null;
  private lastTickAt: number | null = null;
  private wsDisconnectedSince: number | null = null;
  private wsOutageAlerted = false;
  private started = false;

  constructor(options: CopyRuntimeOptions) {
    this.db = options.db;
    this.lifecycle = options.lifecycle;
    this.now = options.now ?? (() => Date.now());
    this.debounceMs = options.debounceMs ?? 200;
    this.maxWaitMs = options.maxWaitMs ?? 600;
    this.periodicIntervalMs = options.periodicIntervalMs ?? 25_000;
    this.enablePeriodicTimer = options.enablePeriodicTimer ?? true;
    this.log = options.log ?? (() => undefined);
    this.alerts = options.alerts ?? new DefaultAlertNotifier();
    this.stallThresholdMs = options.stallThresholdMs ?? 45_000;
    this.wsOutageAlertMs = options.wsOutageAlertMs ?? 60_000;
    this.priceStore =
      options.priceReference ??
      (options.lifecycle as unknown as { priceReference?: PriceReferenceStore })
        .priceReference ??
      new PriceReferenceStore({ now: this.now });
    this.hub = new LeaderDataHub({
      ...options.hubOptions,
      onReconnect: (leaders) => {
        this.handleReconnect(leaders);
      },
    });
    this.lifecycle.setTaskStateListener(async (event) => {
      if (event.status === "running") {
        await this.activateTask(event.taskId);
      } else {
        this.deactivateTask(event.taskId);
      }
    });
  }

  get activeTaskIds(): number[] {
    return [...this.active.keys()];
  }

  get priceReference(): PriceReferenceStore {
    return this.priceStore;
  }

  async start(): Promise<void> {
    if (this.started) {
      return;
    }
    this.started = true;
    this.lastTickAt = this.now();
    this.wsDisconnectedSince = null;
    this.wsOutageAlerted = false;
    const rows = this.db.raw
      .prepare(
        "SELECT id FROM copy_tasks WHERE status = 'running' ORDER BY id",
      )
      .all() as Array<{ id: number }>;
    for (const row of rows) {
      await this.activateTask(row.id);
    }
    if (this.enablePeriodicTimer) {
      this.periodicTimer = setInterval(() => {
        this.periodicTick();
      }, this.periodicIntervalMs);
    }
    this.log("info", "copy runtime started", {
      activeTasks: this.active.size,
      periodicIntervalMs: this.periodicIntervalMs,
    });
  }

  async shutdown(): Promise<void> {
    if (this.periodicTimer !== null) {
      clearInterval(this.periodicTimer);
      this.periodicTimer = null;
    }
    for (const taskId of [...this.active.keys()]) {
      this.deactivateTask(taskId);
    }
    this.hub.close();
    this.lifecycle.setTaskStateListener(undefined);
    this.started = false;
    this.lastTickAt = null;
    this.wsDisconnectedSince = null;
    this.wsOutageAlerted = false;
    this.log("info", "copy runtime stopped");
  }

  /** Triggers a safety reconciliation for every active task. */
  periodicTick(): void {
    const timestamp = this.now();
    const previousTickAt = this.lastTickAt;
    this.lastTickAt = timestamp;
    if (previousTickAt !== null) {
      const gapMs = timestamp - previousTickAt;
      if (gapMs > this.stallThresholdMs) {
        this.emitAlert({
          key: "SYSTEM_STALL",
          severity: "error",
          title: "周期循环墙钟卡顿",
          message: `周期循环实际间隔 ${Math.round(gapMs / 1000)} 秒，超过阈值 ${Math.round(this.stallThresholdMs / 1000)} 秒；已强制重连行情并对全部活跃任务补漏对账`,
          details: {
            gapMs,
            thresholdMs: this.stallThresholdMs,
            previousTickAt,
            now: timestamp,
            activeTasks: this.active.size,
          },
        });
        this.hub.forceReconnect();
        this.wsDisconnectedSince = null;
        this.wsOutageAlerted = false;
      }
    }
    for (const task of this.active.values()) {
      task.coordinator.markDirty("__timer__", {
        source: "timer",
        triggeredAt: timestamp,
      });
    }
    this.monitorWsOutage(timestamp);
  }

  private monitorWsOutage(now: number): void {
    if (this.active.size === 0) {
      this.wsDisconnectedSince = null;
      this.wsOutageAlerted = false;
      return;
    }
    if (this.hub.isConnected) {
      this.wsDisconnectedSince = null;
      this.wsOutageAlerted = false;
      return;
    }
    if (this.wsDisconnectedSince === null) {
      this.wsDisconnectedSince = now;
      return;
    }
    const durationMs = now - this.wsDisconnectedSince;
    if (!this.wsOutageAlerted && durationMs > this.wsOutageAlertMs) {
      this.wsOutageAlerted = true;
      this.emitAlert({
        key: "WS_DISCONNECTED",
        severity: "error",
        title: "Leader 行情 WebSocket 断连",
        message: `Leader 行情连接已断开 ${Math.round(durationMs / 1000)} 秒，超过阈值 ${Math.round(this.wsOutageAlertMs / 1000)} 秒`,
        details: {
          disconnectedSince: this.wsDisconnectedSince,
          durationMs,
          thresholdMs: this.wsOutageAlertMs,
          activeTasks: this.active.size,
        },
      });
    }
  }

  private emitAlert(event: AlertEvent): void {
    try {
      const result = this.alerts.notify(event);
      if (result && typeof result.then === "function") {
        void Promise.resolve(result).catch(() => undefined);
      }
    } catch {
      // Alert failures must never block runtime monitoring or trading.
    }
  }

  async activateTask(taskId: number): Promise<void> {
    if (this.active.has(taskId)) {
      return;
    }
    const row = this.db.raw
      .prepare(
        "SELECT id, leader_address, status FROM copy_tasks WHERE id = ?",
      )
      .get(taskId) as
      | { id: number; leader_address: string; status: string }
      | undefined;
    if (!row || row.status !== "running") {
      return;
    }
    const runner = this.lifecycle.getRunner(taskId);
    const coordinator = new ReconcileCoordinator({
      debounceMs: this.debounceMs,
      maxWaitMs: this.maxWaitMs,
      now: this.now,
      onFlush: async (batch: ReconcileDirty[]) => {
        const latest = this.db.raw
          .prepare("SELECT status FROM copy_tasks WHERE id = ?")
          .get(taskId) as { status?: string } | undefined;
        if (!latest || latest.status !== "running") {
          return;
        }
        const source = batch.some((item) => item.source === "ws_fill")
          ? "ws_fill"
          : (batch[0]?.source ?? "timer");
        const triggeredAt = Math.min(...batch.map((item) => item.triggeredAt));
        try {
          await runner.runReconcile({
            triggerSource: source,
            triggeredAt,
          });
        } catch (error) {
          this.log("error", "runtime reconcile failed", {
            taskId,
            error: errorMessage(error),
          });
        }
      },
      onError: (error) => {
        this.log("error", "reconcile coordinator failed", {
          taskId,
          error: errorMessage(error),
        });
      },
    });
    const listener: LeaderFillListener = (event: LeaderFillEvent) => {
      if (!this.active.has(taskId)) {
        return;
      }
      for (const fill of event.fills) {
        if (!isMainPerpCoin(fill.coin)) {
          continue;
        }
        if (fill.px) {
          this.priceStore.recordFill(event.leaderAddress, {
            coin: fill.coin,
            side: fill.side,
            px: fill.px,
            time: fill.time,
          });
        }
        coordinator.markDirty(fill.coin, {
          source: "ws_fill",
          triggeredAt: fill.time > 0 ? fill.time : this.now(),
        });
      }
    };
    try {
      this.hub.subscribe(row.leader_address, listener);
    } catch (error) {
      coordinator.close();
      this.log("warn", "failed to subscribe leader fills", {
        taskId,
        leader: row.leader_address,
        error: errorMessage(error),
      });
      return;
    }
    this.active.set(taskId, {
      taskId,
      leader: row.leader_address.toLowerCase(),
      runner,
      listener,
      coordinator,
    });
  }

  deactivateTask(taskId: number): void {
    const task = this.active.get(taskId);
    if (!task) {
      return;
    }
    this.active.delete(taskId);
    task.coordinator.close();
    try {
      this.hub.unsubscribe(task.leader, task.listener);
    } catch (error) {
      this.log("warn", "failed to unsubscribe leader fills", {
        taskId,
        error: errorMessage(error),
      });
    }
  }

  /** On WebSocket reconnect, reconcile active tasks sharing reconnected leaders. */
  handleReconnect(leaderAddresses: string[]): void {
    this.wsDisconnectedSince = null;
    this.wsOutageAlerted = false;
    const reconnected = new Set(leaderAddresses.map((value) => value.toLowerCase()));
    const timestamp = this.now();
    for (const task of this.active.values()) {
      if (!reconnected.has(task.leader)) {
        continue;
      }
      task.coordinator.markDirty("__reconnect__", {
        source: "timer",
        triggeredAt: timestamp,
      });
    }
    this.log("info", "leader feed reconnected", {
      leaders: [...reconnected],
      activeTasks: this.active.size,
    });
  }
}
