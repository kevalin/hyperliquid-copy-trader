import { DatabaseSync } from "node:sqlite";

import { SCHEMA_SQL } from "./schema.js";

const COPY_TASK_COLUMN_MIGRATIONS: ReadonlyArray<{
  readonly name: string;
  readonly definition: string;
}> = [
  {
    name: "sizing_mode",
    definition:
      "TEXT NOT NULL DEFAULT 'fixed_ratio' CHECK (sizing_mode IN ('fixed_ratio', 'equity_ratio'))",
  },
  { name: "max_total_notional_usd", definition: "TEXT" },
  { name: "coin_whitelist", definition: "TEXT" },
  { name: "coin_blacklist", definition: "TEXT" },
  { name: "max_price_drift_pct", definition: "TEXT" },
  { name: "max_drawdown_pct", definition: "TEXT" },
  { name: "peak_equity_usd", definition: "TEXT" },
];

export class AppDatabase {
  readonly raw: DatabaseSync;
  private transactionDepth = 0;

  constructor(path: string) {
    this.raw = new DatabaseSync(path);
    this.raw.exec("PRAGMA journal_mode = WAL");
    this.raw.exec("PRAGMA synchronous = FULL");
    this.raw.exec("PRAGMA busy_timeout = 5000");
    this.raw.exec(SCHEMA_SQL);
    this.migrateCopyTaskColumns();
  }

  private migrateCopyTaskColumns(): void {
    const columns = new Set(
      (
        this.raw.prepare("PRAGMA table_info(copy_tasks)").all() as Array<{
          name: string;
        }>
      ).map((column) => column.name),
    );
    for (const migration of COPY_TASK_COLUMN_MIGRATIONS) {
      if (!columns.has(migration.name)) {
        this.raw.exec(
          `ALTER TABLE copy_tasks ADD COLUMN ${migration.name} ${migration.definition}`,
        );
      }
    }
  }

  close(): void {
    this.raw.close();
  }

  transaction<T>(fn: () => T): T {
    const depth = this.transactionDepth;
    const savepoint = `sp_${depth}`;
    if (depth === 0) {
      this.raw.exec("BEGIN IMMEDIATE");
    } else {
      this.raw.exec(`SAVEPOINT ${savepoint}`);
    }
    this.transactionDepth += 1;

    try {
      const result = fn();
      if (depth === 0) {
        this.raw.exec("COMMIT");
      } else {
        this.raw.exec(`RELEASE SAVEPOINT ${savepoint}`);
      }
      return result;
    } catch (error) {
      if (depth === 0) {
        this.raw.exec("ROLLBACK");
      } else {
        this.raw.exec(`ROLLBACK TO SAVEPOINT ${savepoint}`);
        this.raw.exec(`RELEASE SAVEPOINT ${savepoint}`);
      }
      throw error;
    } finally {
      this.transactionDepth = depth;
    }
  }
}
