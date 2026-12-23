import { Decimal } from "decimal.js";

import { isMainPerpCoin } from "../calculator.js";
import type { AppDatabase } from "../db/index.js";

export type CopyMode = "sync" | "new_only";

export interface LeaderFillInput {
  readonly coin: string;
  readonly side: "buy" | "sell";
  readonly sz: string;
  readonly startPosition: string;
  readonly time: number;
  readonly isSnapshot?: boolean;
}

export type FillIgnoredReason =
  | "snapshot"
  | "before_baseline"
  | "not_main_perp"
  | "invalid_fill";

export interface FillProcessResult {
  readonly ignored: FillIgnoredReason | null;
  readonly unlocked: boolean;
  readonly added: boolean;
  readonly followed: boolean;
}

export interface CoinSets {
  readonly locked: string[];
  readonly followed: string[];
}

export interface SnapshotState extends CoinSets {
  readonly baselineTs: number | null;
}

export interface SnapshotStartResult {
  readonly baselineTs: number | null;
  readonly locked: string[];
  readonly followed: string[];
}

export interface ReconcileSetResult extends CoinSets {
  readonly unlocked: string[];
  readonly added: string[];
  readonly removed: string[];
}

export class CoinSetError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CoinSetError";
  }
}

interface TaskRow {
  readonly mode: CopyMode;
  readonly lock_baseline_ts: number | null;
}

export interface CoinSetManagerDeps {
  readonly db: AppDatabase;
  readonly now?: (() => number) | undefined;
}

function parsePosition(
  positions: Readonly<Record<string, string>>,
  coin: string,
): Decimal {
  const raw = positions[coin];
  if (raw === undefined) {
    return new Decimal(0);
  }
  try {
    const value = new Decimal(raw);
    if (!value.isFinite()) {
      throw new Error("not finite");
    }
    return value;
  } catch {
    throw new CoinSetError(`Invalid position for ${coin}`);
  }
}

function sorted(values: Iterable<string>): string[] {
  return [...values].sort();
}

/**
 * Owns persisted locked_coins / followed_coins sets and the new_only lock
 * baseline. Explicit start is the only operation that rebuilds the lock
 * snapshot; restart and resume only reconcile.
 */
export class CoinSetManager {
  private readonly db: AppDatabase;
  private readonly now: () => number;

  constructor(deps: CoinSetManagerDeps) {
    this.db = deps.db;
    this.now = deps.now ?? (() => Date.now());
  }

  /**
   * Explicit start snapshot. For new_only, all leader non-zero main perp
   * coins are locked using the exchange server time as baseline. Existing
   * locks are replaced; any newly locked coin is removed from followed_coins.
   * For sync mode locks are cleared and no baseline is written.
   */
  startSnapshot(
    taskId: number,
    leaderPositions: Readonly<Record<string, string>>,
    serverTime: number,
  ): SnapshotStartResult {
    const task = this.loadTask(taskId);
    if (task.mode === "sync") {
      this.db.transaction(() => {
        this.db.raw
          .prepare("DELETE FROM locked_coins WHERE task_id = ?")
          .run(taskId);
        this.db.raw
          .prepare("UPDATE copy_tasks SET lock_baseline_ts = NULL WHERE id = ?")
          .run(taskId);
      });
      const sets = this.getSets(taskId);
      return { baselineTs: null, ...sets };
    }

    if (
      !Number.isFinite(serverTime) ||
      serverTime <= 0 ||
      !Number.isInteger(serverTime)
    ) {
      throw new CoinSetError("Invalid server time baseline");
    }
    const lockedNow: string[] = [];
    for (const coin of Object.keys(leaderPositions)) {
      if (!isMainPerpCoin(coin)) {
        continue;
      }
      if (!parsePosition(leaderPositions, coin).isZero()) {
        lockedNow.push(coin);
      }
    }
    const uniqueLocked = sorted(new Set(lockedNow));

    this.db.transaction(() => {
      this.db.raw
        .prepare("DELETE FROM locked_coins WHERE task_id = ?")
        .run(taskId);
      const insertLock = this.db.raw.prepare(
        `INSERT INTO locked_coins (task_id, coin, locked_at)
         VALUES (?, ?, ?)`,
      );
      for (const coin of uniqueLocked) {
        insertLock.run(taskId, coin, serverTime);
      }
      // Locked coins are never in the followed set.
      this.db.raw
        .prepare(
          `DELETE FROM followed_coins
           WHERE task_id = ?
             AND coin IN (SELECT coin FROM locked_coins WHERE task_id = ?)`,
        )
        .run(taskId, taskId);
      this.db.raw
        .prepare("UPDATE copy_tasks SET lock_baseline_ts = ? WHERE id = ?")
        .run(serverTime, taskId);
    });

    const sets = this.getSets(taskId);
    return { baselineTs: serverTime, ...sets };
  }

  /**
   * Authoritative reconciliation against freshly read leader/follower
   * positions:
   * - locked coin with leader position 0 -> unlock (delete lock only)
   * - followed coin removed only when both leader and follower are 0
   * - non-locked leader non-zero main perp coin -> add to followed
   */
  reconcile(
    taskId: number,
    leaderPositions: Readonly<Record<string, string>>,
    followerPositions: Readonly<Record<string, string>>,
  ): ReconcileSetResult {
    this.loadTask(taskId);
    return this.db.transaction(() => {
      const lockedSet = new Set(this.readLocked(taskId));
      const followedSet = new Set(this.readFollowed(taskId));
      const unlocked: string[] = [];
      const added: string[] = [];
      const removed: string[] = [];

      for (const coin of sorted(lockedSet)) {
        if (parsePosition(leaderPositions, coin).isZero()) {
          lockedSet.delete(coin);
          this.db.raw
            .prepare("DELETE FROM locked_coins WHERE task_id = ? AND coin = ?")
            .run(taskId, coin);
          unlocked.push(coin);
        }
      }

      // Defensive cleanup: a locked coin must not remain in followed_coins.
      for (const coin of sorted(followedSet)) {
        if (lockedSet.has(coin)) {
          followedSet.delete(coin);
          this.db.raw
            .prepare("DELETE FROM followed_coins WHERE task_id = ? AND coin = ?")
            .run(taskId, coin);
          removed.push(coin);
        }
      }

      for (const coin of sorted(followedSet)) {
        const leaderZero = parsePosition(leaderPositions, coin).isZero();
        const followerZero = parsePosition(followerPositions, coin).isZero();
        if (leaderZero && followerZero) {
          followedSet.delete(coin);
          this.db.raw
            .prepare("DELETE FROM followed_coins WHERE task_id = ? AND coin = ?")
            .run(taskId, coin);
          removed.push(coin);
        }
      }

      const timestamp = this.now();
      for (const coin of Object.keys(leaderPositions).sort()) {
        if (!isMainPerpCoin(coin) || lockedSet.has(coin)) {
          continue;
        }
        if (!parsePosition(leaderPositions, coin).isZero()) {
          if (!followedSet.has(coin)) {
            this.db.raw
              .prepare(
                `INSERT OR IGNORE INTO followed_coins (task_id, coin, added_at)
                 VALUES (?, ?, ?)`,
              )
              .run(taskId, coin, timestamp);
            followedSet.add(coin);
            added.push(coin);
          }
        }
      }

      return {
        locked: sorted(lockedSet),
        followed: sorted(followedSet),
        unlocked: unlocked.sort(),
        added: added.sort(),
        removed: removed.sort(),
      };
    });
  }

  /**
   * Processes a WS incremental leader fill. Snapshot messages and fills
   * earlier than the new_only lock baseline are ignored. A fill that leaves
   * the leader position exactly at zero unlocks that coin early; a fill that
   * crosses through zero to a non-zero position does not.
   */
  applyLeaderFill(taskId: number, fill: LeaderFillInput): FillProcessResult {
    if (fill.isSnapshot === true) {
      return { ignored: "snapshot", unlocked: false, added: false, followed: false };
    }
    if (!isMainPerpCoin(fill.coin)) {
      return { ignored: "not_main_perp", unlocked: false, added: false, followed: false };
    }
    const task = this.loadTask(taskId);
    if (
      task.mode === "new_only" &&
      task.lock_baseline_ts !== null &&
      Number.isFinite(fill.time) &&
      fill.time < task.lock_baseline_ts
    ) {
      return {
        ignored: "before_baseline",
        unlocked: false,
        added: false,
        followed: false,
      };
    }

    let start: Decimal;
    let size: Decimal;
    try {
      start = new Decimal(fill.startPosition);
      size = new Decimal(fill.sz);
      if (!start.isFinite() || !size.isFinite() || size.lte(0)) {
        throw new Error("invalid");
      }
    } catch {
      return { ignored: "invalid_fill", unlocked: false, added: false, followed: false };
    }
    if (fill.side === "sell" && size.isPositive()) {
      size = size.negated();
    }
    const post = start.plus(size);

    return this.db.transaction(() => {
      const locked = this.db.raw
        .prepare("SELECT 1 AS present FROM locked_coins WHERE task_id = ? AND coin = ?")
        .get(taskId, fill.coin);
      if (locked) {
        if (post.isZero()) {
          this.db.raw
            .prepare("DELETE FROM locked_coins WHERE task_id = ? AND coin = ?")
            .run(taskId, fill.coin);
          return { ignored: null, unlocked: true, added: false, followed: false };
        }
        return { ignored: null, unlocked: false, added: false, followed: false };
      }

      if (post.isZero()) {
        return { ignored: null, unlocked: false, added: false, followed: false };
      }
      const followed = this.db.raw
        .prepare("SELECT 1 AS present FROM followed_coins WHERE task_id = ? AND coin = ?")
        .get(taskId, fill.coin);
      if (!followed) {
        this.db.raw
          .prepare(
            `INSERT OR IGNORE INTO followed_coins (task_id, coin, added_at)
             VALUES (?, ?, ?)`,
          )
          .run(taskId, fill.coin, this.now());
      }
      return {
        ignored: null,
        unlocked: false,
        added: followed === undefined,
        followed: true,
      };
    });
  }

  clear(taskId: number): void {
    this.loadTask(taskId);
    this.db.transaction(() => {
      this.db.raw
        .prepare("DELETE FROM locked_coins WHERE task_id = ?")
        .run(taskId);
      this.db.raw
        .prepare("DELETE FROM followed_coins WHERE task_id = ?")
        .run(taskId);
      this.db.raw
        .prepare("UPDATE copy_tasks SET lock_baseline_ts = NULL WHERE id = ?")
        .run(taskId);
    });
  }

  getSets(taskId: number): CoinSets {
    return {
      locked: this.readLocked(taskId),
      followed: this.readFollowed(taskId),
    };
  }

  getSnapshotState(taskId: number): SnapshotState {
    const task = this.loadTask(taskId);
    return {
      baselineTs: task.lock_baseline_ts,
      ...this.getSets(taskId),
    };
  }

  isLocked(taskId: number, coin: string): boolean {
    return (
      this.db.raw
        .prepare("SELECT 1 AS present FROM locked_coins WHERE task_id = ? AND coin = ?")
        .get(taskId, coin) !== undefined
    );
  }

  isFollowed(taskId: number, coin: string): boolean {
    return (
      this.db.raw
        .prepare("SELECT 1 AS present FROM followed_coins WHERE task_id = ? AND coin = ?")
        .get(taskId, coin) !== undefined
    );
  }

  private loadTask(taskId: number): TaskRow {
    const row = this.db.raw
      .prepare("SELECT mode, lock_baseline_ts FROM copy_tasks WHERE id = ?")
      .get(taskId) as TaskRow | undefined;
    if (!row) {
      throw new CoinSetError("Copy task not found");
    }
    return row;
  }

  private readLocked(taskId: number): string[] {
    return this.db.raw
      .prepare("SELECT coin FROM locked_coins WHERE task_id = ? ORDER BY coin")
      .all(taskId)
      .map((row) => String((row as { coin: string }).coin));
  }

  private readFollowed(taskId: number): string[] {
    return this.db.raw
      .prepare("SELECT coin FROM followed_coins WHERE task_id = ? ORDER BY coin")
      .all(taskId)
      .map((row) => String((row as { coin: string }).coin));
  }
}
