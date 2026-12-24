import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { AppDatabase } from "../src/db/index.js";

const tempDirs: string[] = [];

async function makeDbPath(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), "hl-copy-trader-db-"));
  tempDirs.push(directory);
  return join(directory, "app.db");
}

afterEach(async () => {
  await Promise.all(
    tempDirs.splice(0).map((directory) =>
      rm(directory, { recursive: true, force: true }),
    ),
  );
});

function insertWallet(db: AppDatabase, address = "0x1111111111111111111111111111111111111111"): void {
  db.raw
    .prepare(
      `INSERT INTO wallets
       (name, address, is_subaccount, encrypted_private_key, iv, auth_tag, created_at, updated_at)
       VALUES (?, ?, 0, ?, ?, ?, ?, ?)`,
    )
    .run("Wallet A", address, "ciphertext", "iv", "tag", 1000, 1000);
}

function insertIntent(
  db: AppDatabase,
  overrides: {
    cloid?: string;
    coin?: string;
    status?: string;
    walletId?: number;
  } = {},
): number {
  const result = db.raw
    .prepare(
      `INSERT INTO order_intents
       (task_id, wallet_id, coin, cloid, kind, trigger_source, side, qty, limit_px,
        reduce_only, expected_before, target_pos, status, created_at)
       VALUES (?, ?, ?, ?, 'open', 'ws_fill', 'buy', '1', '100', 0, '0', '1', ?, ?)`,
    )
    .run(
      1,
      overrides.walletId ?? 1,
      overrides.coin ?? "BTC",
      overrides.cloid ?? "0x" + "a".repeat(32),
      overrides.status ?? "submitting",
      1000,
    );
  return Number(result.lastInsertRowid);
}

describe("AppDatabase", () => {
  it("creates all tables, WAL mode and survives close/reopen", async () => {
    const path = await makeDbPath();
    let db = new AppDatabase(path);
    try {
      const tables = db.raw
        .prepare(
          `SELECT name FROM sqlite_master
           WHERE type = 'table' AND name NOT LIKE 'sqlite_%'
           ORDER BY name`,
        )
        .all()
        .map((row) => row.name);
      expect(tables).toEqual([
        "copy_tasks",
        "execution_logs",
        "followed_coins",
        "locked_coins",
        "order_intents",
        "wallets",
      ]);
      expect(
        db.raw.prepare("PRAGMA journal_mode").get(),
      ).toMatchObject({ journal_mode: "wal" });
      insertWallet(db);
    } finally {
      db.close();
    }

    db = new AppDatabase(path);
    try {
      const count = db.raw
        .prepare("SELECT COUNT(*) AS count FROM wallets")
        .get();
      expect(count).toEqual({ count: 1 });
    } finally {
      db.close();
    }
  });

  it("enforces one active order intent per wallet and coin", async () => {
    const db = new AppDatabase(":memory:");
    try {
      insertWallet(db);
      insertWallet(db, "0x2222222222222222222222222222222222222222");
      insertIntent(db, { cloid: "0x" + "a".repeat(32) });

      // settled rows do not block a new active intent
      insertIntent(db, { cloid: "0x" + "b".repeat(32), status: "settled" });
      insertIntent(db, { cloid: "0x" + "c".repeat(32), status: "rejected" });

      expect(() =>
        insertIntent(db, { cloid: "0x" + "d".repeat(32), status: "uncertain" }),
      ).toThrow(/UNIQUE constraint failed/);

      expect(() =>
        insertIntent(db, {
          cloid: "0x" + "e".repeat(32),
          coin: "ETH",
          status: "prepared",
        }),
      ).not.toThrow();
    } finally {
      db.close();
    }
  });

  it("enforces unique cloid across all intents", async () => {
    const db = new AppDatabase(":memory:");
    try {
      insertWallet(db);
      insertIntent(db, { cloid: "0x" + "a".repeat(32), status: "settled" });
      expect(() =>
        insertIntent(db, {
          cloid: "0x" + "a".repeat(32),
          coin: "ETH",
          status: "prepared",
        }),
      ).toThrow(/UNIQUE constraint failed: order_intents.cloid/);
    } finally {
      db.close();
    }
  });

  it("rolls back explicit transactions and nested savepoints", () => {
    const db = new AppDatabase(":memory:");
    try {
      expect(() =>
        db.transaction(() => {
          insertWallet(db);
          throw new Error("boom");
        }),
      ).toThrow("boom");
      expect(
        db.raw.prepare("SELECT COUNT(*) AS count FROM wallets").get(),
      ).toEqual({ count: 0 });

      db.transaction(() => {
        insertWallet(db);
        expect(() =>
          db.transaction(() => {
            insertWallet(db, "0x3333333333333333333333333333333333333333");
            throw new Error("inner");
          }),
        ).toThrow("inner");
      });
      expect(
        db.raw.prepare("SELECT COUNT(*) AS count FROM wallets").get(),
      ).toEqual({ count: 1 });
    } finally {
      db.close();
    }
  });
});
