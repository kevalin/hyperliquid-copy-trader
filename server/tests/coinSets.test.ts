import { afterEach, describe, expect, it } from "vitest";

import { AppDatabase } from "../src/db/index.js";
import {
  CoinSetManager,
  CoinSetError,
  type CopyMode,
} from "../src/engine/coinSets.js";

let db: AppDatabase | null = null;
afterEach(() => {
  db?.close();
  db = null;
});

const T0 = 1_700_000_000_000;

function setup(mode: CopyMode = "new_only", existing?: AppDatabase) {
  db = existing ?? new AppDatabase(":memory:");
  const taskId = createTask(db, mode);
  const manager = new CoinSetManager({ db, now: () => T0 + 5_000 });
  return { db, taskId, manager };
}

function createTask(database: AppDatabase, mode: CopyMode): number {
  const wallet = database.raw
    .prepare(
      `INSERT INTO wallets
       (name, address, is_subaccount, encrypted_private_key, iv, auth_tag, created_at, updated_at)
       VALUES (?, ?, 0, ?, ?, ?, ?, ?)`,
    )
    .run(
      "Wallet",
      `0x${String(Math.floor(Math.random() * 1e15)).padStart(40, "0")}`,
      "ciphertext",
      "iv",
      "tag",
      T0,
      T0,
    );
  const walletId = Number(wallet.lastInsertRowid);
  const task = database.raw
    .prepare(
      `INSERT INTO copy_tasks
       (wallet_id, leader_address, mode, ratio, max_notional_usd, max_leverage,
        max_slippage, status, created_at, updated_at)
       VALUES (?, ?, ?, '0.1', '1000', 10, '0.01', 'stopped', ?, ?)`,
    )
    .run(
      walletId,
      "0x1111111111111111111111111111111111111111",
      mode,
      T0,
      T0,
    );
  return Number(task.lastInsertRowid);
}

describe("CoinSetManager snapshots and locks", () => {
  it("creates a new_only snapshot with server-time baseline and locks non-zero main perps", () => {
    const { manager, taskId } = setup();
    const started = manager.startSnapshot(
      taskId,
      { BTC: "0.5", ETH: "-2", SOL: "0", "@1": "3", "km:FOO": "1" },
      T0 + 123,
    );
    expect(started).toEqual({
      baselineTs: T0 + 123,
      locked: ["BTC", "ETH"],
      followed: [],
    });
    expect(manager.getSnapshotState(taskId)).toEqual({
      baselineTs: T0 + 123,
      locked: ["BTC", "ETH"],
      followed: [],
    });

    // Locked coins are not opened/followed during reconciliation.
    const reconciled = manager.reconcile(
      taskId,
      { BTC: "0.5", ETH: "-2" },
      { BTC: "0", ETH: "0" },
    );
    expect(reconciled.locked).toEqual(["BTC", "ETH"]);
    expect(reconciled.followed).toEqual([]);
    expect(reconciled.added).toEqual([]);
  });

  it("does not lock for sync mode and writes no baseline", () => {
    const { manager, taskId } = setup("sync");
    const started = manager.startSnapshot(
      taskId,
      { BTC: "0.5" },
      T0,
    );
    expect(started).toEqual({ baselineTs: null, locked: [], followed: [] });
    expect(manager.getSnapshotState(taskId).baselineTs).toBeNull();
  });

  it("rejects invalid server time without partially updating locks", () => {
    const { manager, taskId } = setup();
    manager.startSnapshot(taskId, { BTC: "1" }, T0);
    expect(() =>
      manager.startSnapshot(taskId, { ETH: "1" }, Number.NaN),
    ).toThrow(CoinSetError);
    expect(manager.getSets(taskId)).toEqual({ locked: ["BTC"], followed: [] });
  });
});

describe("CoinSetManager incremental fill unlock", () => {
  it("ignores snapshots, pre-baseline fills and non-main markets", () => {
    const { manager, taskId } = setup();
    manager.startSnapshot(taskId, { BTC: "0.5" }, T0);
    expect(
      manager.applyLeaderFill(taskId, {
        coin: "BTC",
        side: "sell",
        sz: "0.5",
        startPosition: "0.5",
        time: T0 + 10,
        isSnapshot: true,
      }),
    ).toEqual({
      ignored: "snapshot",
      unlocked: false,
      added: false,
      followed: false,
    });
    expect(
      manager.applyLeaderFill(taskId, {
        coin: "BTC",
        side: "sell",
        sz: "0.5",
        startPosition: "0.5",
        time: T0 - 1,
      }),
    ).toMatchObject({ ignored: "before_baseline", unlocked: false });
    expect(
      manager.applyLeaderFill(taskId, {
        coin: "@1",
        side: "sell",
        sz: "1",
        startPosition: "1",
        time: T0 + 10,
      }),
    ).toMatchObject({ ignored: "not_main_perp" });
    expect(manager.isLocked(taskId, "BTC")).toBe(true);
  });

  it("unlocks when a fill leaves the leader exactly at zero, then follows a later reopen", () => {
    const { manager, taskId } = setup();
    manager.startSnapshot(taskId, { BTC: "0.5", ETH: "-2" }, T0);

    const unlocked = manager.applyLeaderFill(taskId, {
      coin: "BTC",
      side: "sell",
      sz: "0.5",
      startPosition: "0.5",
      time: T0 + 100,
    });
    expect(unlocked).toEqual({
      ignored: null,
      unlocked: true,
      added: false,
      followed: false,
    });
    expect(manager.getSets(taskId)).toEqual({
      locked: ["ETH"],
      followed: [],
    });
    // Unlock alone does not put a zero-position coin into followed.
    expect(manager.isFollowed(taskId, "BTC")).toBe(false);

    // A direct flip through zero to non-zero must not unlock.
    const flip = manager.applyLeaderFill(taskId, {
      coin: "ETH",
      side: "buy",
      sz: "3",
      startPosition: "-2",
      time: T0 + 100,
    });
    expect(flip.unlocked).toBe(false);
    expect(manager.isLocked(taskId, "ETH")).toBe(true);

    // After unlock, a later real reopen joins followed.
    const reopened = manager.applyLeaderFill(taskId, {
      coin: "BTC",
      side: "buy",
      sz: "0.3",
      startPosition: "0",
      time: T0 + 200,
    });
    expect(reopened).toEqual({
      ignored: null,
      unlocked: false,
      added: true,
      followed: true,
    });
    expect(manager.getSets(taskId)).toEqual({
      locked: ["ETH"],
      followed: ["BTC"],
    });
  });
});

describe("CoinSetManager authoritative reconciliation", () => {
  it("unlocks a coin that went to zero during downtime but keeps one that closed and reopened locked", () => {
    const first = setup();
    first.manager.startSnapshot(first.taskId, { BTC: "1", ETH: "-1" }, T0);
    // Same in-memory connection simulates persisted state across restart.
    const restarted = new CoinSetManager({ db: first.db, now: () => T0 + 9_000 });

    // ETH went to zero while stopped, BTC was closed and reopened while stopped.
    const result = restarted.reconcile(
      first.taskId,
      { BTC: "1", ETH: "0" },
      { BTC: "0", ETH: "0" },
    );
    expect(result.unlocked).toEqual(["ETH"]);
    expect(result.locked).toEqual(["BTC"]);
    expect(result.followed).toEqual([]);
  });

  it("does not relock on restart or resume and adds reopened coins to followed", () => {
    const { manager, taskId } = setup();
    manager.startSnapshot(taskId, { BTC: "1", ETH: "1" }, T0);
    manager.applyLeaderFill(taskId, {
      coin: "ETH",
      side: "sell",
      sz: "1",
      startPosition: "1",
      time: T0 + 50,
    });
    expect(manager.getSets(taskId)).toEqual({ locked: ["BTC"], followed: [] });

    // Restart creates a new manager instance and never calls startSnapshot.
    const restarted = new CoinSetManager({ db: db as AppDatabase, now: () => T0 + 5000 });
    const result = restarted.reconcile(
      taskId,
      { BTC: "1", ETH: "2" },
      { BTC: "0", ETH: "0" },
    );
    expect(result.locked).toEqual(["BTC"]);
    expect(result.followed).toEqual(["ETH"]);
    expect(restarted.isLocked(taskId, "ETH")).toBe(false);
    expect(result.added).toEqual(["ETH"]);
  });

  it("keeps followed coin until both leader and follower are zero, and ignores non-followed manual positions", () => {
    const { manager, taskId } = setup("sync");
    manager.startSnapshot(taskId, {}, T0);
    expect(
      manager.reconcile(
        taskId,
        { ETH: "1", SOL: "-2", "@2": "5" },
        { MANUAL: "3" },
      ),
    ).toMatchObject({
      followed: ["ETH", "SOL"],
      added: ["ETH", "SOL"],
      removed: [],
    });

    // Leader closed ETH, but follower still has ETH to close.
    const closing = manager.reconcile(
      taskId,
      { ETH: "0", SOL: "-2" },
      { ETH: "0.4", SOL: "-2", MANUAL: "3" },
    );
    expect(closing.followed).toEqual(["ETH", "SOL"]);
    expect(closing.removed).toEqual([]);

    // Once follower is also zero, ETH is removed. Manual position never joins.
    const closed = manager.reconcile(
      taskId,
      { ETH: "0", SOL: "-2" },
      { ETH: "0", SOL: "-2", MANUAL: "3" },
    );
    expect(closed.followed).toEqual(["SOL"]);
    expect(closed.removed).toEqual(["ETH"]);
    expect(closed.followed).not.toContain("MANUAL");
  });

  it("rolls back the entire set update if any read position is invalid", () => {
    const { manager, taskId } = setup();
    manager.startSnapshot(taskId, { ETH: "1" }, T0);
    manager.reconcile(taskId, { ETH: "1", BTC: "1" }, {});
    expect(manager.getSets(taskId)).toEqual({
      locked: ["ETH"],
      followed: ["BTC"],
    });
    expect(() =>
      manager.reconcile(
        taskId,
        { ETH: "0", BTC: "1" },
        { BTC: "not-a-number" },
      ),
    ).toThrow(CoinSetError);
    expect(manager.getSets(taskId)).toEqual({
      locked: ["ETH"],
      followed: ["BTC"],
    });
  });

  it("clears locks, followed and baseline when closing/stopping", () => {
    const { manager, taskId } = setup();
    manager.startSnapshot(taskId, { BTC: "1" }, T0);
    manager.clear(taskId);
    expect(manager.getSnapshotState(taskId)).toEqual({
      baselineTs: null,
      locked: [],
      followed: [],
    });
  });
});
