import type { AppDatabase } from "../db/index.js";
import type { TaskLifecycleService } from "../engine/taskLifecycle.js";

export type EmergencyTaskStatus = string;

export interface EmergencyStopResult {
  readonly taskId: number;
  readonly status: EmergencyTaskStatus;
  readonly closeError: string | null;
}

export interface EmergencyLifecycle {
  stop(
    taskId: number,
    options: { readonly closePositions?: boolean },
  ): Promise<EmergencyStopResult>;
}

export interface KillAllTaskResult {
  readonly taskId: number;
  readonly status: EmergencyTaskStatus;
  readonly closeError: string | null;
  readonly error?: string;
}

export interface KillAllResult {
  readonly results: KillAllTaskResult[];
  readonly total: number;
  readonly succeeded: number;
  readonly failed: number;
}

export interface EmergencyServiceDeps {
  readonly db: AppDatabase;
  readonly lifecycle: EmergencyLifecycle | TaskLifecycleService;
}

function safeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Emergency kill switch: stops and closes every running/paused task in
 * parallel. A failure on one wallet never blocks the others; each task's
 * final state and error summary are returned with aggregate counts.
 */
export class EmergencyService {
  private readonly db: AppDatabase;
  private readonly lifecycle: EmergencyLifecycle;

  constructor(deps: EmergencyServiceDeps) {
    this.db = deps.db;
    this.lifecycle = deps.lifecycle;
  }

  async killAll(): Promise<KillAllResult> {
    const rows = this.db.raw
      .prepare(
        `SELECT id FROM copy_tasks
         WHERE status IN ('running', 'paused')
         ORDER BY id`,
      )
      .all() as Array<{ id: number }>;

    const results = await Promise.all(
      rows.map(async (row): Promise<KillAllTaskResult> => {
        try {
          const snapshot = await this.lifecycle.stop(row.id, {
            closePositions: true,
          });
          return {
            taskId: row.id,
            status: snapshot.status,
            closeError: snapshot.closeError,
          };
        } catch (error) {
          return {
            taskId: row.id,
            status: "error",
            closeError: null,
            error: safeError(error),
          };
        }
      }),
    );

    let succeeded = 0;
    for (const result of results) {
      if (result.status === "stopped" && result.closeError === null) {
        succeeded += 1;
      }
    }
    return {
      results,
      total: results.length,
      succeeded,
      failed: results.length - succeeded,
    };
  }
}
