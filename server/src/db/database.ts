import { DatabaseSync } from "node:sqlite";

import { SCHEMA_SQL } from "./schema.js";

export class AppDatabase {
  readonly raw: DatabaseSync;
  private transactionDepth = 0;

  constructor(path: string) {
    this.raw = new DatabaseSync(path);
    this.raw.exec("PRAGMA journal_mode = WAL");
    this.raw.exec("PRAGMA synchronous = FULL");
    this.raw.exec("PRAGMA busy_timeout = 5000");
    this.raw.exec(SCHEMA_SQL);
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
