import {
  chmod,
  mkdir,
  readdir,
  rename,
  rm,
  stat,
} from "node:fs/promises";
import { join } from "node:path";

import type { AppDatabase } from "../db/index.js";
import { sanitizeLogValue } from "../logger.js";

export interface BackupLog {
  (
    level: "info" | "warn" | "error",
    message: string,
    context?: Record<string, unknown>,
  ): void;
}

export interface BackupServiceOptions {
  readonly db: AppDatabase;
  readonly backupDir: string;
  readonly retentionDays?: number | undefined;
  readonly intervalMs?: number | undefined;
  readonly catchUpThresholdMs?: number | undefined;
  readonly now?: (() => number) | undefined;
  readonly log?: BackupLog | undefined;
}

export interface BackupRunResult {
  readonly ok: boolean;
  readonly created: boolean;
  readonly path: string | null;
  readonly pruned: string[];
  readonly error?: string;
}

const BACKUP_FILE_RE = /^app-(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})\.db$/;
const DAY_MS = 24 * 60 * 60 * 1000;
const DEFAULT_RETENTION_DAYS = 7;
const DEFAULT_INTERVAL_MS = 60 * 60 * 1000;
const DEFAULT_CATCH_UP_MS = DAY_MS;

function pad(value: number, length = 2): string {
  return String(value).padStart(length, "0");
}

export function backupFileName(timestamp: number): string {
  const date = new Date(timestamp);
  return `app-${date.getUTCFullYear()}${pad(date.getUTCMonth() + 1)}${pad(
    date.getUTCDate(),
  )}-${pad(date.getUTCHours())}${pad(date.getUTCMinutes())}${pad(
    date.getUTCSeconds(),
  )}.db`;
}

function parseBackupTimestamp(fileName: string): number | null {
  const match = BACKUP_FILE_RE.exec(fileName);
  if (!match) {
    return null;
  }
  const [, year, month, day, hour, minute, second] = match;
  const timestamp = Date.UTC(
    Number(year),
    Number(month) - 1,
    Number(day),
    Number(hour),
    Number(minute),
    Number(second),
  );
  return Number.isFinite(timestamp) ? timestamp : null;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Online SQLite hot backup via VACUUM INTO into a temporary file, fsync-free
 * atomic rename to app-YYYYMMDD-HHmmss.db (0600), startup catch-up and
 * retention pruning. Failures never throw and never damage old backups.
 */
export class BackupService {
  private readonly db: AppDatabase;
  readonly backupDir: string;
  private readonly retentionDays: number;
  private readonly intervalMs: number;
  private readonly catchUpThresholdMs: number;
  private readonly now: () => number;
  private readonly log: BackupLog;
  private timer: ReturnType<typeof setInterval> | null = null;
  private started = false;
  private lastResult: BackupRunResult | null = null;

  constructor(options: BackupServiceOptions) {
    this.db = options.db;
    this.backupDir = options.backupDir;
    this.retentionDays = Math.max(1, options.retentionDays ?? DEFAULT_RETENTION_DAYS);
    this.intervalMs = Math.max(0, options.intervalMs ?? DEFAULT_INTERVAL_MS);
    this.catchUpThresholdMs =
      options.catchUpThresholdMs ?? DEFAULT_CATCH_UP_MS;
    this.now = options.now ?? (() => Date.now());
    this.log = options.log ?? (() => undefined);
  }

  get lastBackupResult(): BackupRunResult | null {
    return this.lastResult;
  }

  async start(): Promise<void> {
    if (this.started) {
      return;
    }
    this.started = true;
    try {
      await this.ensureBackupIfDue();
    } catch (error) {
      this.log("error", "database backup catch-up failed", {
        error: errorText(error),
      });
    }
    if (this.intervalMs > 0) {
      this.timer = setInterval(() => {
        void this.ensureBackupIfDue();
      }, this.intervalMs);
    }
  }

  stop(): void {
    this.started = false;
    if (this.timer !== null) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  /** Checks whether the newest backup is older than the catch-up threshold. */
  async ensureBackupIfDue(): Promise<BackupRunResult> {
    try {
      const pruned = await this.pruneOldBackups();
      const latest = await this.latestBackupTimestamp();
      const timestamp = this.now();
      if (
        latest !== null &&
        timestamp - latest <= this.catchUpThresholdMs
      ) {
        const result: BackupRunResult = {
          ok: true,
          created: false,
          path: null,
          pruned,
        };
        this.lastResult = result;
        return result;
      }
      const result = await this.createBackup(pruned);
      return result;
    } catch (error) {
      const message = errorText(error);
      this.log("error", "database backup check failed", { error: message });
      const result: BackupRunResult = {
        ok: false,
        created: false,
        path: null,
        pruned: [],
        error: message,
      };
      this.lastResult = result;
      return result;
    }
  }

  /** Runs an unconditional online hot backup and prunes old backups. */
  async runBackupNow(): Promise<BackupRunResult> {
    try {
      return await this.createBackup([]);
    } catch (error) {
      const message = errorText(error);
      const result: BackupRunResult = {
        ok: false,
        created: false,
        path: null,
        pruned: [],
        error: message,
      };
      this.lastResult = result;
      return result;
    }
  }

  private async createBackup(prunedBefore: string[]): Promise<BackupRunResult> {
    const timestamp = this.now();
    const target = join(this.backupDir, backupFileName(timestamp));
    const temp = `${target}.tmp`;
    try {
      await mkdir(this.backupDir, { recursive: true, mode: 0o700 });
      await rm(temp, { force: true });
      const escapedTemp = temp.replace(/'/g, "''");
      this.db.raw.exec(`VACUUM INTO '${escapedTemp}'`);
      await chmod(temp, 0o600);
      await rename(temp, target);
      const pruned = await this.pruneOldBackups();
      const result: BackupRunResult = {
        ok: true,
        created: true,
        path: target,
        pruned: [...new Set([...prunedBefore, ...pruned])],
      };
      this.lastResult = result;
      this.log("info", "database backup created", {
        file: target.split("/").at(-1) ?? target,
        pruned: result.pruned.length,
      });
      return result;
    } catch (error) {
      try {
        await rm(temp, { force: true });
      } catch {
        // Temporary cleanup failure must not mask the original error.
      }
      const message = errorText(error);
      this.log("error", "database backup failed", {
        error: sanitizeLogValue(message),
      });
      const result: BackupRunResult = {
        ok: false,
        created: false,
        path: null,
        pruned: [],
        error: message,
      };
      this.lastResult = result;
      return result;
    }
  }

  private async latestBackupTimestamp(): Promise<number | null> {
    let entries;
    try {
      entries = await readdir(this.backupDir, { withFileTypes: true });
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "ENOENT") {
        return null;
      }
      throw error;
    }
    let latest: number | null = null;
    for (const entry of entries) {
      if (!entry.isFile()) {
        continue;
      }
      const timestamp = parseBackupTimestamp(entry.name);
      if (timestamp === null) {
        continue;
      }
      if (latest === null || timestamp > latest) {
        latest = timestamp;
      }
    }
    return latest;
  }

  private async pruneOldBackups(): Promise<string[]> {
    let entries;
    try {
      entries = await readdir(this.backupDir, { withFileTypes: true });
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "ENOENT") {
        return [];
      }
      throw error;
    }
    const cutoff = this.now() - this.retentionDays * DAY_MS;
    const pruned: string[] = [];
    for (const entry of entries) {
      if (!entry.isFile()) {
        continue;
      }
      const timestamp = parseBackupTimestamp(entry.name);
      if (timestamp === null || timestamp >= cutoff) {
        continue;
      }
      const filePath = join(this.backupDir, entry.name);
      try {
        const info = await stat(filePath);
        if (!info.isFile()) {
          continue;
        }
        await rm(filePath, { force: true });
        pruned.push(entry.name);
      } catch (error) {
        this.log("warn", "failed to prune old backup", {
          file: entry.name,
          error: sanitizeLogValue(errorText(error)),
        });
      }
    }
    return pruned;
  }
}
