import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { AppDatabase } from "../src/db/index.js";

const V1_COPY_TASKS_SQL = `
CREATE TABLE copy_tasks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  wallet_id INTEGER NOT NULL UNIQUE,
  leader_address TEXT NOT NULL,
  mode TEXT NOT NULL CHECK (mode IN ('sync', 'new_only')),
  ratio TEXT NOT NULL,
  max_notional_usd TEXT NOT NULL,
  max_leverage INTEGER NOT NULL,
  max_slippage TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('stopped', 'running', 'paused', 'closing')),
  lock_baseline_ts INTEGER,
  close_error TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
`;

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function tempDbPath(): string {
  const dir = mkdtempSync(join(tmpdir(), "hl-v2-migration-"));
  tempDirs.push(dir);
  return join(dir, "app.db");
}

describe("V2 copy_tasks migration", () => {
  it("upgrades a V1 database idempotently with safe defaults", () => {
    const path = tempDbPath();
    const legacy = new DatabaseSync(path);
    legacy.exec(V1_COPY_TASKS_SQL);
    legacy
      .prepare(
        `INSERT INTO copy_tasks
         (wallet_id, leader_address, mode, ratio, max_notional_usd,
          max_leverage, max_slippage, status, created_at, updated_at)
         VALUES (1, '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', 'sync',
                 '1', '1000', 5, '0.01', 'stopped', 100, 100)`,
      )
      .run();
    legacy.close();

    const upgraded = new AppDatabase(path);
    try {
      const columns = (
        upgraded.raw.prepare("PRAGMA table_info(copy_tasks)").all() as Array<{
          name: string;
        }>
      ).map((column) => column.name);
      expect(columns).toEqual(
        expect.arrayContaining([
          "sizing_mode",
          "max_total_notional_usd",
          "coin_whitelist",
          "coin_blacklist",
          "max_price_drift_pct",
          "max_drawdown_pct",
          "peak_equity_usd",
        ]),
      );
      const row = upgraded.raw
        .prepare("SELECT * FROM copy_tasks WHERE wallet_id = 1")
        .get() as Record<string, unknown>;
      expect(row.sizing_mode).toBe("fixed_ratio");
      expect(row.max_total_notional_usd).toBeNull();
      expect(row.coin_whitelist).toBeNull();
      expect(row.coin_blacklist).toBeNull();
      expect(row.max_price_drift_pct).toBeNull();
      expect(row.max_drawdown_pct).toBeNull();
      expect(row.peak_equity_usd).toBeNull();
      expect(row.ratio).toBe("1");
    } finally {
      upgraded.close();
    }

    const reopened = new AppDatabase(path);
    try {
      const row = reopened.raw
        .prepare("SELECT sizing_mode FROM copy_tasks WHERE wallet_id = 1")
        .get() as { sizing_mode: string };
      expect(row.sizing_mode).toBe("fixed_ratio");
    } finally {
      reopened.close();
    }
  });

  it("creates new databases with V2 columns and enforces sizing_mode check", () => {
    const path = tempDbPath();
    const db = new AppDatabase(path);
    try {
      expect(() =>
        db.raw
          .prepare(
            `INSERT INTO copy_tasks
             (wallet_id, leader_address, mode, ratio, max_notional_usd,
              max_leverage, max_slippage, sizing_mode, status, created_at, updated_at)
             VALUES (1, '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', 'sync',
                     '1', '1000', 5, '0.01', 'bad_mode', 'stopped', 1, 1)`,
          )
          .run(),
      ).toThrow(/CHECK constraint failed/);
    } finally {
      db.close();
    }
  });
});
