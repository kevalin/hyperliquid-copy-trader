import { afterEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";

import { buildApp } from "../src/app.js";
import type { AppContext } from "../src/context.js";
import { AppDatabase } from "../src/db/index.js";
import { HttpError } from "../src/http/errors.js";
import {
  QualityService,
  nearestRankPercentile,
} from "../src/services/qualityService.js";

const T0 = 1_700_000_000_000;
const WALLET = "0x0000000000000000000000000000000000000001";
const LEADER = "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";

const databases: AppDatabase[] = [];
const apps: FastifyInstance[] = [];

afterEach(async () => {
  for (const app of apps.splice(0)) {
    await app.close();
  }
  for (const db of databases.splice(0)) {
    db.close();
  }
});

function setupDb() {
  const db = new AppDatabase(":memory:");
  databases.push(db);
  db.raw
    .prepare(
      `INSERT INTO wallets
       (id, name, address, is_subaccount, encrypted_private_key, iv, auth_tag, created_at, updated_at)
       VALUES (1, 'Wallet', ?, 0, 'x', 'y', 'z', ?, ?)`,
    )
    .run(WALLET, T0, T0);
  for (const id of [1, 2]) {
    db.raw
      .prepare(
        `INSERT INTO copy_tasks
         (id, wallet_id, leader_address, mode, ratio, max_notional_usd,
          max_leverage, max_slippage, status, created_at, updated_at)
         VALUES (?, ?, ?, 'sync', '1', '1000', 5, '0.01', 'paused', ?, ?)`,
      )
      .run(id, id, LEADER, T0, T0);
    if (id > 1) {
      db.raw
        .prepare(
          `INSERT INTO wallets
           (id, name, address, is_subaccount, encrypted_private_key, iv, auth_tag, created_at, updated_at)
           VALUES (?, ?, ?, 0, 'x', 'y', 'z', ?, ?)`,
        )
        .run(
          id,
          `Wallet ${id}`,
          `0x${String(id).padStart(40, "0")}`,
          T0,
          T0,
        );
    }
  }
  return db;
}

function insertLog(
  db: AppDatabase,
  log: {
    readonly taskId?: number;
    readonly result: "filled" | "partial" | "failed" | "skipped";
    readonly orderQty?: string | null;
    readonly slippageBps?: string | null;
    readonly latencyMs?: number | null;
    readonly createdAt: number;
  },
): void {
  const taskId = log.taskId ?? 1;
  db.raw
    .prepare(
      `INSERT INTO execution_logs
       (task_id, wallet_id, wallet_name, trigger_source, coin, order_qty,
        result, slippage_bps, latency_ms, created_at)
       VALUES (?, ?, 'Wallet', 'timer', 'BTC', ?, ?, ?, ?, ?)`,
    )
    .run(
      taskId,
      taskId,
      log.orderQty ?? null,
      log.result,
      log.slippageBps ?? null,
      log.latencyMs ?? null,
      log.createdAt,
    );
}

describe("QualityService", () => {
  it("uses nearest-rank percentiles over ascending latency samples", () => {
    expect(nearestRankPercentile([], 0.5)).toBeNull();
    expect(nearestRankPercentile([40, 10, 30, 20], 0.5)).toBe(20);
    expect(nearestRankPercentile([40, 10, 30, 20], 0.95)).toBe(40);
    expect(nearestRankPercentile([10, 20, 30, 40], 0)).toBe(10);
    expect(nearestRankPercentile([10, 20, 30, 40], 1)).toBe(40);
    const ten = Array.from({ length: 10 }, (_, index) => (index + 1) * 10);
    expect(nearestRankPercentile(ten, 0.5)).toBe(50);
    expect(nearestRankPercentile(ten, 0.95)).toBe(100);
  });

  it("aggregates mixed results, skipped samples, slippage and latency", () => {
    const db = setupDb();
    insertLog(db, {
      result: "filled",
      orderQty: "1",
      slippageBps: "2",
      latencyMs: 100,
      createdAt: T0 + 100,
    });
    insertLog(db, {
      result: "partial",
      orderQty: "1",
      latencyMs: 200,
      createdAt: T0 + 200,
    });
    insertLog(db, {
      result: "failed",
      orderQty: "1",
      slippageBps: "4",
      latencyMs: 300,
      createdAt: T0 + 300,
    });
    insertLog(db, {
      result: "failed",
      orderQty: "1",
      latencyMs: 200,
      createdAt: T0 + 400,
    });
    insertLog(db, {
      result: "skipped",
      latencyMs: 50,
      createdAt: T0 + 500,
    });
    const quality = new QualityService({ db, now: () => T0 + 1000 });
    expect(quality.getQuality(1)).toEqual({
      taskId: 1,
      sampleSize: 5,
      orderAttempts: 4,
      filledCount: 1,
      partialCount: 1,
      failedCount: 2,
      skippedCount: 1,
      fillRate: 0.5,
      avgSlippageBps: 3,
      avgLatencyMs: 170,
      p50LatencyMs: 200,
      p95LatencyMs: 300,
      windowStart: T0 + 100,
      windowEnd: T0 + 500,
      latestLogAt: T0 + 500,
      updatedAt: T0 + 1000,
    });
  });

  it("returns null rates and a zero sample size when no logs exist", () => {
    const db = setupDb();
    const quality = new QualityService({ db, now: () => T0 });
    expect(quality.getQuality(2)).toEqual({
      taskId: 2,
      sampleSize: 0,
      orderAttempts: 0,
      filledCount: 0,
      partialCount: 0,
      failedCount: 0,
      skippedCount: 0,
      fillRate: null,
      avgSlippageBps: null,
      avgLatencyMs: null,
      p50LatencyMs: null,
      p95LatencyMs: null,
      windowStart: null,
      windowEnd: null,
      latestLogAt: null,
      updatedAt: T0,
    });
  });

  it("rejects unknown tasks with a 404 HttpError", () => {
    const db = setupDb();
    const quality = new QualityService({ db });
    try {
      quality.getQuality(999);
      throw new Error("expected error");
    } catch (error) {
      expect(error).toBeInstanceOf(HttpError);
      expect(error).toMatchObject({
        statusCode: 404,
        code: "TASK_NOT_FOUND",
      });
    }
  });

  it("serves GET /api/tasks/:id/quality including 404 and invalid id", async () => {
    const db = setupDb();
    insertLog(db, {
      result: "filled",
      orderQty: "1",
      slippageBps: "2.5",
      latencyMs: 120,
      createdAt: T0,
    });
    const quality = new QualityService({ db, now: () => T0 + 500 });
    const app = buildApp({
      context: { quality } as unknown as AppContext,
    });
    apps.push(app);

    const ok = await app.inject({ method: "GET", url: "/api/tasks/1/quality" });
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toMatchObject({
      taskId: 1,
      sampleSize: 1,
      orderAttempts: 1,
      filledCount: 1,
      fillRate: 1,
      avgSlippageBps: 2.5,
      avgLatencyMs: 120,
      p50LatencyMs: 120,
      p95LatencyMs: 120,
      updatedAt: T0 + 500,
    });

    const missing = await app.inject({
      method: "GET",
      url: "/api/tasks/999/quality",
    });
    expect(missing.statusCode).toBe(404);
    expect(missing.json()).toMatchObject({
      error: { code: "TASK_NOT_FOUND" },
    });

    const invalid = await app.inject({
      method: "GET",
      url: "/api/tasks/abc/quality",
    });
    expect(invalid.statusCode).toBe(400);
    expect(invalid.json()).toMatchObject({
      error: { code: "INVALID_ID" },
    });
  });
});
