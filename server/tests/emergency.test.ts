import { afterEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

import { buildApp } from "../src/app.js";
import type { AppContext } from "../src/context.js";
import { AppDatabase } from "../src/db/index.js";
import { EmergencyService } from "../src/services/emergencyService.js";

const T0 = 1_700_000_000_000;
const LEADER = "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const WALLET = "0x0000000000000000000000000000000000000001";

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

function setupDb(statuses: Array<"running" | "paused" | "stopped" | "closing">) {
  const db = new AppDatabase(":memory:");
  databases.push(db);
  statuses.forEach((status, index) => {
    const id = index + 1;
    const address = `0x${String(id).padStart(40, "0")}`;
    db.raw
      .prepare(
        `INSERT INTO wallets
         (id, name, address, is_subaccount, encrypted_private_key, iv, auth_tag, created_at, updated_at)
         VALUES (?, ?, ?, 0, 'x', 'y', 'z', ?, ?)`,
      )
      .run(id, `Wallet ${id}`, address, T0, T0);
    db.raw
      .prepare(
        `INSERT INTO copy_tasks
         (id, wallet_id, leader_address, mode, ratio, max_notional_usd,
          max_leverage, max_slippage, status, created_at, updated_at)
         VALUES (?, ?, ?, 'sync', '1', '1000', 5, '0.01', ?, ?, ?)`,
      )
      .run(id, id, LEADER, status, T0, T0);
  });
  return db;
}

describe("EmergencyService", () => {
  it("stops running and paused tasks in parallel and summarizes results", async () => {
    const db = setupDb(["running", "paused", "stopped"]);
    const stops: Array<{ id: number; closePositions: boolean }> = [];
    let started = 0;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const emergency = new EmergencyService({
      db,
      lifecycle: {
        stop: async (
          id: number,
          options: { readonly closePositions?: boolean },
        ) => {
          stops.push({ id, closePositions: options.closePositions === true });
          started += 1;
          if (started === 2) {
            release();
          }
          await gate;
          if (id === 1) {
            return { taskId: id, status: "stopped", closeError: null };
          }
          return {
            taskId: id,
            status: "closing",
            closeError: "BTC: residual position BTC=0.1",
          };
        },
      },
    });
    const result = await emergency.killAll();
    expect(stops).toEqual([
      { id: 1, closePositions: true },
      { id: 2, closePositions: true },
    ]);
    expect(result).toEqual({
      results: [
        { taskId: 1, status: "stopped", closeError: null },
        {
          taskId: 2,
          status: "closing",
          closeError: "BTC: residual position BTC=0.1",
        },
      ],
      total: 2,
      succeeded: 1,
      failed: 1,
    });
  });

  it("isolates a throwing stop so other tasks still complete", async () => {
    const db = setupDb(["running", "paused"]);
    const emergency = new EmergencyService({
      db,
      lifecycle: {
        stop: async (id: number) => {
          if (id === 1) {
            throw new Error("wallet unavailable");
          }
          return { taskId: id, status: "stopped", closeError: null };
        },
      },
    });
    const result = await emergency.killAll();
    expect(result).toEqual({
      results: [
        {
          taskId: 1,
          status: "error",
          closeError: null,
          error: "wallet unavailable",
        },
        { taskId: 2, status: "stopped", closeError: null },
      ],
      total: 2,
      succeeded: 1,
      failed: 1,
    });
  });

  it("returns an empty summary when there are no active tasks", async () => {
    const db = setupDb(["stopped", "closing"]);
    const stop = vi.fn();
    const emergency = new EmergencyService({
      db,
      lifecycle: { stop },
    });
    await expect(emergency.killAll()).resolves.toEqual({
      results: [],
      total: 0,
      succeeded: 0,
      failed: 0,
    });
    expect(stop).not.toHaveBeenCalled();
  });
});

describe("POST /api/emergency/kill-all", () => {
  function createApp(options: {
    readonly accessPassword?: string;
    readonly killAll?: () => Promise<unknown>;
  }) {
    const killAll =
      options.killAll ??
      (async () => ({ results: [], total: 0, succeeded: 0, failed: 0 }));
    const context = {
      emergency: { killAll },
    } as unknown as AppContext;
    const app = buildApp({
      context,
      accessPassword: options.accessPassword,
      maxAuthFailures: 100,
    });
    apps.push(app);
    return app;
  }

  it("kills all active tasks and requires only auth/host protections for empty body", async () => {
    const killAll = vi.fn(async () => ({
      results: [{ taskId: 1, status: "stopped", closeError: null }],
      total: 1,
      succeeded: 1,
      failed: 0,
    }));
    const app = createApp({ killAll });
    const response = await app.inject({
      method: "POST",
      url: "/api/emergency/kill-all",
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      results: [{ taskId: 1, status: "stopped", closeError: null }],
      total: 1,
      succeeded: 1,
      failed: 0,
    });
    expect(killAll).toHaveBeenCalledTimes(1);
  });

  it("enforces auth, cross-site and content-type protections", async () => {
    const app = createApp({
      accessPassword: "kill-secret",
      killAll: async () => ({
        results: [],
        total: 0,
        succeeded: 0,
        failed: 0,
      }),
    });
    const unauthorized = await app.inject({
      method: "POST",
      url: "/api/emergency/kill-all",
    });
    expect(unauthorized.statusCode).toBe(401);

    const auth = `Basic ${Buffer.from("admin:kill-secret").toString("base64")}`;
    const crossSite = await app.inject({
      method: "POST",
      url: "/api/emergency/kill-all",
      headers: {
        authorization: auth,
        origin: "http://evil.example",
      },
    });
    expect(crossSite.statusCode).toBe(403);
    expect(crossSite.json()).toMatchObject({
      error: { code: "CROSS_SITE_REQUEST" },
    });

    const wrongContentType = await app.inject({
      method: "POST",
      url: "/api/emergency/kill-all",
      headers: {
        authorization: auth,
        "content-type": "text/plain",
      },
      payload: "{}",
    });
    expect(wrongContentType.statusCode).toBe(415);

    const ok = await app.inject({
      method: "POST",
      url: "/api/emergency/kill-all",
      headers: {
        authorization: auth,
        "content-type": "application/json",
        origin: "http://localhost",
      },
      payload: "{}",
    });
    expect(ok.statusCode).toBe(200);
  });
});
