import { chmod, mkdir, mkdtemp, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { afterEach, describe, expect, it } from "vitest";

import { AppDatabase } from "../src/db/index.js";
import {
  BackupService,
  backupFileName,
} from "../src/services/backupService.js";

const T0 = 1_700_000_000_000;
const DAY = 24 * 60 * 60 * 1000;

const cleanupDirs: string[] = [];
const databases: AppDatabase[] = [];

afterEach(async () => {
  for (const db of databases.splice(0)) {
    try {
      db.close();
    } catch {
      // already closed
    }
  }
  for (const dir of cleanupDirs.splice(0)) {
    try {
      await chmod(dir, 0o700);
      await chmod(join(dir, "backups"), 0o700).catch(() => undefined);
    } catch {
      // ignore cleanup chmod
    }
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
});

async function setup() {
  const root = await mkdtemp(join(tmpdir(), "hl-backup-test-"));
  cleanupDirs.push(root);
  const dbPath = join(root, "app.db");
  const db = new AppDatabase(dbPath);
  databases.push(db);
  db.raw
    .prepare(
      `INSERT INTO wallets
       (id, name, address, is_subaccount, encrypted_private_key, iv, auth_tag, created_at, updated_at)
       VALUES (1, 'Backup Wallet', '0x1111111111111111111111111111111111111111', 0, 'x', 'y', 'z', ?, ?)`,
    )
    .run(T0, T0);
  const backupDir = join(root, "backups");
  return { root, db, backupDir };
}

describe("BackupService", () => {
  it("creates a valid 0600 SQLite hot backup containing current data", async () => {
    const { db, backupDir } = await setup();
    const service = new BackupService({ db, backupDir, now: () => T0 });
    const result = await service.runBackupNow();
    expect(result.ok).toBe(true);
    expect(result.created).toBe(true);
    expect(result.path).toBe(join(backupDir, backupFileName(T0)));
    expect(result.pruned).toEqual([]);

    const statInfo = await stat(result.path as string);
    expect(statInfo.mode & 0o777).toBe(0o600);
    const backup = new DatabaseSync(result.path as string);
    try {
      const row = backup
        .prepare("SELECT name FROM wallets WHERE id = 1")
        .get() as { name: string };
      expect(row.name).toBe("Backup Wallet");
    } finally {
      backup.close();
    }
  });

  it("catches up only when no backup exists or latest is older than 24h", async () => {
    const { db, backupDir } = await setup();
    let now = T0;
    const service = new BackupService({
      db,
      backupDir,
      now: () => now,
      intervalMs: 0,
    });
    const first = await service.ensureBackupIfDue();
    expect(first).toMatchObject({ ok: true, created: true });
    const firstPath = first.path as string;

    now = T0 + DAY;
    const fresh = await service.ensureBackupIfDue();
    expect(fresh).toMatchObject({ ok: true, created: false, path: null });
    expect((await readdir(backupDir)).sort()).toEqual([
      firstPath.split("/").at(-1),
    ]);

    now = T0 + DAY + 1;
    const next = await service.ensureBackupIfDue();
    expect(next).toMatchObject({ ok: true, created: true });
    expect(next.path).not.toBe(firstPath);
  });

  it("prunes only expired matching backup files", async () => {
    const { db, backupDir } = await setup();
    await mkdir(backupDir, { recursive: true, mode: 0o700 });
    const oldName = backupFileName(T0 - 8 * DAY);
    const recentName = backupFileName(T0 - 2 * DAY);
    await writeFile(join(backupDir, oldName), "old");
    await writeFile(join(backupDir, recentName), "recent");
    await writeFile(join(backupDir, "other.db"), "keep-other");
    await writeFile(join(backupDir, "app-not-a-timestamp.db"), "keep-weird");

    const service = new BackupService({
      db,
      backupDir,
      now: () => T0,
      retentionDays: 7,
    });
    const result = await service.runBackupNow();
    expect(result.ok).toBe(true);
    expect(result.pruned).toEqual([oldName]);
    const files = (await readdir(backupDir)).sort();
    expect(files).not.toContain(oldName);
    expect(files).toContain(recentName);
    expect(files).toContain("other.db");
    expect(files).toContain("app-not-a-timestamp.db");
    expect(files).toContain(backupFileName(T0));
  });

  it("keeps old backups intact and reports failure when the directory is unwritable", async () => {
    const { db, backupDir } = await setup();
    let now = T0;
    const logs: Array<{ level: string; message: string }> = [];
    const service = new BackupService({
      db,
      backupDir,
      now: () => now,
      log: (level, message) => {
        logs.push({ level, message });
      },
    });
    const first = await service.runBackupNow();
    expect(first.ok).toBe(true);
    const oldPath = first.path as string;
    const oldContent = await stat(oldPath);

    await chmod(backupDir, 0o500);
    try {
      now = T0 + DAY;
      const failed = await service.runBackupNow();
      expect(failed.ok).toBe(false);
      expect(failed.created).toBe(false);
      expect(failed.error).toBeTruthy();
      expect(logs.at(-1)).toMatchObject({
        level: "error",
        message: "database backup failed",
      });
      const preserved = await stat(oldPath);
      expect(preserved.size).toBe(oldContent.size);
      expect((await readdir(backupDir)).some((name) => name.endsWith(".tmp"))).toBe(
        false,
      );
    } finally {
      await chmod(backupDir, 0o700);
    }
  });

  it("does not throw from start when the backup directory is invalid", async () => {
    const { root, db } = await setup();
    const blockedFile = join(root, "blocked");
    await writeFile(blockedFile, "not a directory");
    const service = new BackupService({
      db,
      backupDir: join(blockedFile, "nested"),
      now: () => T0,
      intervalMs: 0,
    });
    await expect(service.start()).resolves.toBeUndefined();
    expect(service.lastBackupResult?.ok).toBe(false);
    service.stop();
  });
});
