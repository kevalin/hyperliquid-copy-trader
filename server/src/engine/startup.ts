import type { AppDatabase } from "../db/index.js";
import type { TaskLifecycleService } from "./taskLifecycle.js";
import type { OrderIntent } from "./orderIntents.js";
import type { TaskRunner } from "./taskRunner.js";

const ACTIVE_STATUSES = ["prepared", "submitting", "acked", "uncertain"];

export interface StartupFailure {
  readonly scope: "intent" | "task";
  readonly taskId?: number;
  readonly intentId?: number;
  readonly error: string;
}

export interface StartupReport {
  readonly processedIntentIds: number[];
  readonly unresolvedIntentIds: number[];
  readonly reconciledTaskIds: number[];
  readonly continuedClosingTaskIds: number[];
  readonly failures: StartupFailure[];
}

export interface StartupServiceDeps {
  readonly db: AppDatabase;
  readonly lifecycle: TaskLifecycleService;
  readonly now?: (() => number) | undefined;
  readonly sleep?: ((ms: number) => Promise<void>) | undefined;
  readonly settlePollMs?: number | undefined;
  readonly settleTimeoutMs?: number | undefined;
}

function safeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Startup orchestration:
 * 1. Recover every non-terminal order intent before any task runs.
 * 2. Resume running tasks with one reconcile and continue closing tasks.
 * 3. Leave paused and stopped tasks untouched.
 */
export class StartupService {
  private readonly db: AppDatabase;
  private readonly lifecycle: TaskLifecycleService;
  private readonly now: () => number;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly settlePollMs: number;
  private readonly settleTimeoutMs: number;

  constructor(deps: StartupServiceDeps) {
    this.db = deps.db;
    this.lifecycle = deps.lifecycle;
    this.now = deps.now ?? (() => Date.now());
    this.sleep =
      deps.sleep ??
      ((ms) =>
        new Promise<void>((resolve) => {
          setTimeout(resolve, ms);
        }));
    this.settlePollMs = deps.settlePollMs ?? 150;
    this.settleTimeoutMs = deps.settleTimeoutMs ?? 5_000;
  }

  async run(): Promise<StartupReport> {
    const processedIntentIds: number[] = [];
    const unresolvedIntentIds: number[] = [];
    const reconciledTaskIds: number[] = [];
    const continuedClosingTaskIds: number[] = [];
    const failures: StartupFailure[] = [];

    // Phase 1: recover all non-terminal intents first.
    const placeholders = ACTIVE_STATUSES.map(() => "?").join(",");
    const intents = this.db.raw
      .prepare(
        `SELECT id, task_id, status FROM order_intents
         WHERE status IN (${placeholders})
         ORDER BY id ASC`,
      )
      .all(...ACTIVE_STATUSES) as Array<{
      id: number;
      task_id: number;
      status: string;
    }>;

    for (const row of intents) {
      const taskExists = this.db.raw
        .prepare("SELECT 1 AS present FROM copy_tasks WHERE id = ?")
        .get(row.task_id);
      if (!taskExists) {
        failures.push({
          scope: "intent",
          taskId: row.task_id,
          intentId: row.id,
          error: "order intent belongs to a missing task",
        });
        continue;
      }
      try {
        const runner = this.lifecycle.getRunner(row.task_id);
        const current = runner.intents.getById(row.id);
        if (
          !current ||
          !ACTIVE_STATUSES.includes(current.status)
        ) {
          continue;
        }
        let recovered = await runner.intents.recoverIntent(row.id);
        if (recovered.status === "acked") {
          recovered = await this.settleAcked(runner, recovered);
        }
        processedIntentIds.push(row.id);
        const latest = runner.intents.getById(row.id) ?? recovered;
        if (ACTIVE_STATUSES.includes(latest.status)) {
          unresolvedIntentIds.push(row.id);
        }
      } catch (error) {
        failures.push({
          scope: "intent",
          taskId: row.task_id,
          intentId: row.id,
          error: safeError(error),
        });
      }
    }

    // Phase 2: restore running/closing tasks concurrently; paused/stopped untouched.
    const tasks = this.db.raw
      .prepare("SELECT id, status FROM copy_tasks ORDER BY id ASC")
      .all() as Array<{ id: number; status: string }>;

    const actions: Array<Promise<void>> = [];
    for (const task of tasks) {
      if (task.status === "running") {
        actions.push(
          (async () => {
            try {
              const runner = this.lifecycle.getRunner(task.id);
              runner.resume();
              const outcome = await runner.runReconcile({
                triggerSource: "startup",
              });
              if (outcome.status === "completed") {
                reconciledTaskIds.push(task.id);
              } else if (outcome.status === "aborted") {
                failures.push({
                  scope: "task",
                  taskId: task.id,
                  error: outcome.reason ?? "reconcile_aborted",
                });
              }
            } catch (error) {
              failures.push({
                scope: "task",
                taskId: task.id,
                error: safeError(error),
              });
            }
          })(),
        );
      } else if (task.status === "closing") {
        actions.push(
          (async () => {
            try {
              const snapshot = await this.lifecycle.continueClosing(task.id);
              continuedClosingTaskIds.push(task.id);
              if (snapshot.status !== "stopped") {
                failures.push({
                  scope: "task",
                  taskId: task.id,
                  error: snapshot.closeError ?? "closing incomplete",
                });
              }
            } catch (error) {
              failures.push({
                scope: "task",
                taskId: task.id,
                error: safeError(error),
              });
            }
          })(),
        );
      }
    }
    await Promise.all(actions);

    processedIntentIds.sort((a, b) => a - b);
    unresolvedIntentIds.sort((a, b) => a - b);
    reconciledTaskIds.sort((a, b) => a - b);
    continuedClosingTaskIds.sort((a, b) => a - b);
    return {
      processedIntentIds,
      unresolvedIntentIds,
      reconciledTaskIds,
      continuedClosingTaskIds,
      failures,
    };
  }

  private async settleAcked(
    runner: TaskRunner,
    intent: OrderIntent,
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
}
