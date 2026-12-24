import { Decimal } from "decimal.js";
import { afterEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";

import { buildApp } from "../src/app.js";
import { createAppContext, type AppContext } from "../src/context.js";
import { AppDatabase } from "../src/db/index.js";
import type {
  AccountState,
  Address,
  ExchangePort,
  LeaderPositionSnapshot,
  PositionData,
  WalletRoleResult,
} from "../src/exchange/types.js";
import type { MarketDataSource } from "../src/engine/taskRunner.js";

const T0 = 1_700_000_000_000;
const MASTER_KEY = Buffer.alloc(32, 15);
const KEY1 = "0x0000000000000000000000000000000000000000000000000000000000000001";
const addr = (n: number): Address =>
  `0x${String(n).padStart(40, "0")}` as Address;

class CompareFakeExchange {
  readonly leaders = new Map<string, Record<string, string>>();
  leaderError: Error | null = null;
  readonly accounts = new Map<string, Map<string, string>>();

  setLeader(leader: string, positions: Record<string, string>): void {
    const map: Record<string, string> = {};
    for (const [coin, raw] of Object.entries(positions)) {
      map[coin] = new Decimal(raw).toString();
    }
    this.leaders.set(leader.toLowerCase(), map);
  }
  setPosition(address: string, coin: string, szi: string): void {
    const key = address.toLowerCase();
    let map = this.accounts.get(key);
    if (!map) {
      map = new Map();
      this.accounts.set(key, map);
    }
    if (new Decimal(szi).isZero()) {
      map.delete(coin);
    } else {
      map.set(coin, new Decimal(szi).toString());
    }
  }

  async verifyWalletRole(addressInput: string): Promise<WalletRoleResult> {
    const address = addressInput.toLowerCase() as Address;
    return {
      kind: "master",
      address,
      masterAddress: null,
      isSubaccount: false,
      vaultAddress: null,
      signerAddress: address,
    };
  }
  async getLeaderPositions(leaderAddress: string): Promise<LeaderPositionSnapshot> {
    if (this.leaderError) {
      throw this.leaderError;
    }
    const positions = this.leaders.get(leaderAddress.toLowerCase()) ?? {};
    const leverages: Record<string, { leverage: number; isCross: boolean }> = {};
    for (const coin of Object.keys(positions)) {
      leverages[coin] = { leverage: 5, isCross: true };
    }
    return { time: T0, positions, leverages };
  }
  async getAccountState(addressValue: string): Promise<AccountState> {
    const positions: PositionData[] = [];
    for (const [coin, szi] of this.accounts.get(addressValue.toLowerCase()) ?? []) {
      positions.push({
        coin,
        szi,
        entryPx: "100",
        leverageType: "cross",
        leverage: 1,
        liquidationPx: null,
        marginUsed: "0",
        positionValue: "0",
        unrealizedPnl: "0",
        returnOnEquity: "0",
      });
    }
    return {
      time: T0,
      accountValue: "1000",
      withdrawable: "1000",
      totalMarginUsed: "0",
      positions,
    };
  }
  async updateLeverage(): Promise<void> {}
  async placeIocOrder(): Promise<never> {
    throw new Error("not used");
  }
  async queryOrderStatus() {
    return {
      status: "unknown" as const,
      orderStatus: null,
      orderId: null,
      filledQty: null,
      avgPx: null,
    };
  }
  async getUserAbstraction() {
    return "default" as const;
  }
  async getSpotState() {
    return { balances: [] };
  }
  async getOpenOrders() {
    return [];
  }
  async getUserFills() {
    return [];
  }
}

class CompareFakeMarket implements MarketDataSource {
  private readonly contexts = new Map<
    string,
    {
      meta: { coin: string; szDecimals: number; maxLeverage: number; isDelisted: boolean };
      markPx: string;
      midPx: string;
    }
  >();
  setContext(coin: string, markPx: string, szDecimals = 2): void {
    this.contexts.set(coin, {
      meta: { coin, szDecimals, maxLeverage: 20, isDelisted: false },
      markPx,
      midPx: markPx,
    });
  }
  async getMarketContext(coin: string) {
    const context = this.contexts.get(coin);
    if (!context) {
      throw new Error(`No market for ${coin}`);
    }
    return context;
  }
}

let db: AppDatabase | null = null;
let app: FastifyInstance | null = null;
let ctx: AppContext | null = null;

afterEach(async () => {
  await app?.close();
  app = null;
  ctx?.lifecycle.shutdown();
  ctx = null;
  db?.close();
  db = null;
});

async function setup() {
  db = new AppDatabase(":memory:");
  let now = T0;
  const exchange = new CompareFakeExchange();
  const market = new CompareFakeMarket();
  ctx = createAppContext({
    db,
    exchange: exchange as unknown as ExchangePort,
    market,
    masterKey: MASTER_KEY,
    now: () => now,
    sleep: async () => undefined,
  });
  app = buildApp({ context: ctx });
  return { app, db, ctx, exchange, market };
}

async function makeTask(
  harness: Awaited<ReturnType<typeof setup>>,
  options: {
    readonly index: number;
    readonly leaderIndex: number;
    readonly status?: "running" | "stopped" | "paused" | "closing";
    readonly ratio?: string;
    readonly mode?: "sync" | "new_only";
  },
) {
  const wallet = await harness.ctx.wallets.createWallet({
    name: `Wallet ${options.index}`,
    address: addr(options.index),
    privateKey: KEY1,
  });
  const result = harness.db.raw
    .prepare(
      `INSERT INTO copy_tasks
       (wallet_id, leader_address, mode, ratio, max_notional_usd, max_leverage,
        max_slippage, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, '100000', 10, '0.01', ?, ?, ?)`,
    )
    .run(
      wallet.id,
      addr(options.leaderIndex),
      options.mode ?? "sync",
      options.ratio ?? "0.5",
      options.status ?? "running",
      T0,
      T0,
    );
  return {
    walletId: wallet.id,
    walletAddress: wallet.address,
    taskId: Number(result.lastInsertRowid),
    leader: addr(options.leaderIndex),
  };
}

describe("task comparison API", () => {
  it("returns the union of leader positions, followed and locked sets with locked rows marked not applicable", async () => {
    const harness = await setup();
    const task = await makeTask(harness, {
      index: 300,
      leaderIndex: 950,
      mode: "new_only",
    });
    harness.exchange.setLeader(task.leader, {
      BTC: "2",
      ETH: "-4",
      SOL: "3",
    });
    harness.exchange.setPosition(task.walletAddress, "SOL", "1");
    harness.exchange.setPosition(task.walletAddress, "MANUAL", "5");
    harness.market.setContext("BTC", "100");
    harness.market.setContext("ETH", "200");
    harness.market.setContext("SOL", "50");
    const runner = harness.ctx.lifecycle.getRunner(task.taskId);
    runner.coinSets.startSnapshot(task.taskId, { BTC: "2", ETH: "-4" }, T0);
    runner.coinSets.reconcile(
      task.taskId,
      { BTC: "2", ETH: "-4", SOL: "3" },
      { BTC: "0", ETH: "0", SOL: "1", MANUAL: "5" },
    );

    const response = await harness.app.inject({
      method: "GET",
      url: `/api/tasks/${task.taskId}/comparison`,
    });
    expect(response.statusCode).toBe(200);
    const body = response.json() as {
      rows: Array<Record<string, unknown>>;
      updatedAt: number;
    };
    expect(body.updatedAt).toBe(T0);
    expect(body.rows.map((row) => row.coin)).toEqual(["BTC", "ETH", "SOL"]);
    expect(body.rows[0]).toEqual({
      coin: "BTC",
      leaderPos: "2",
      targetPos: null,
      followerPos: "0",
      delta: null,
      isLocked: true,
      isFollowed: false,
      targetReason: "locked",
    });
    expect(body.rows[1]).toEqual({
      coin: "ETH",
      leaderPos: "-4",
      targetPos: null,
      followerPos: "0",
      delta: null,
      isLocked: true,
      isFollowed: false,
      targetReason: "locked",
    });
    expect(body.rows[2]).toEqual({
      coin: "SOL",
      leaderPos: "3",
      targetPos: "1.5",
      followerPos: "1",
      delta: "0.5",
      isLocked: false,
      isFollowed: true,
      targetReason: "ok",
    });

    // Unlock BTC on leader zero, then reopen: it becomes followed with a real target.
    harness.exchange.setLeader(task.leader, {
      BTC: "0",
      ETH: "-4",
      SOL: "3",
    });
    runner.coinSets.reconcile(
      task.taskId,
      { BTC: "0", ETH: "-4", SOL: "3" },
      { BTC: "0", ETH: "0", SOL: "1" },
    );
    harness.exchange.setLeader(task.leader, {
      BTC: "1.5",
      ETH: "-4",
      SOL: "3",
    });
    runner.coinSets.reconcile(
      task.taskId,
      { BTC: "1.5", ETH: "-4", SOL: "3" },
      { BTC: "0", ETH: "0", SOL: "1" },
    );
    const updated = await harness.app.inject({
      method: "GET",
      url: `/api/tasks/${task.taskId}/comparison`,
    });
    const updatedBody = updated.json() as { rows: Array<Record<string, unknown>> };
    expect(updatedBody.rows.find((row) => row.coin === "BTC")).toEqual({
      coin: "BTC",
      leaderPos: "1.5",
      targetPos: "0.75",
      followerPos: "0",
      delta: "0.75",
      isLocked: false,
      isFollowed: true,
      targetReason: "ok",
    });
  });

  it("marks targets unavailable when market context is missing and surfaces leader read failure", async () => {
    const harness = await setup();
    const task = await makeTask(harness, { index: 301, leaderIndex: 951 });
    harness.exchange.setLeader(task.leader, { DOGE: "10" });
    harness.exchange.setPosition(task.walletAddress, "DOGE", "2");
    const runner = harness.ctx.lifecycle.getRunner(task.taskId);
    runner.coinSets.reconcile(
      task.taskId,
      { DOGE: "10" },
      { DOGE: "2" },
    );

    const response = await harness.app.inject({
      method: "GET",
      url: `/api/tasks/${task.taskId}/comparison`,
    });
    expect(response.statusCode).toBe(200);
    expect(response.json().rows).toEqual([
      {
        coin: "DOGE",
        leaderPos: "10",
        targetPos: null,
        followerPos: "2",
        delta: null,
        isLocked: false,
        isFollowed: true,
        targetReason: "market_unavailable",
      },
    ]);

    harness.exchange.leaderError = new Error("Request timed out");
    const failed = await harness.app.inject({
      method: "GET",
      url: `/api/tasks/${task.taskId}/comparison`,
    });
    expect(failed.statusCode).toBe(502);
    expect(failed.json()).toMatchObject({
      error: { code: "EXTERNAL_DATA_UNAVAILABLE" },
    });
    expect(
      (
        await harness.app.inject({
          method: "GET",
          url: "/api/tasks/99999/comparison",
        })
      ).statusCode,
    ).toBe(404);
  });
});

describe("execution logs API", () => {
  it("filters, paginates and returns complete log fields newest first", async () => {
    const harness = await setup();
    const insert = harness.db.raw.prepare(
      `INSERT INTO execution_logs
       (task_id, wallet_id, wallet_name, trigger_source, coin, pos_before, target_pos,
        side, order_qty, result, reason, leader_px, avg_fill_px, slippage_bps,
        latency_ms, cloid, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    const cloidA = `0x${"a".repeat(32)}`;
    const cloidB = `0x${"b".repeat(32)}`;
    insert.run(
      1, 1, "Wallet One", "ws_fill", "BTC", "0", "1", "buy", "1", "filled",
      null, "100", "100.5", "50", 120, cloidA, T0 + 1_000,
    );
    insert.run(
      1, 1, "Wallet One", "timer", "ETH", "0", "0.001", null, null, "skipped",
      "below_min_notional", "200", null, null, 0, null, T0 + 2_000,
    );
    insert.run(
      2, 2, "Wallet Two", "timer", "BTC", "1", "0.5", "sell", "0.5", "filled",
      null, "101", "100.9", "-10", 0, cloidB, T0 + 3_000,
    );
    insert.run(
      1, 1, "Wallet One", "ws_fill", "BTC", "0", "1", "buy", "1", "failed",
      "Insufficient margin", "100", null, null, 15, cloidB, T0 + 4_000,
    );

    const page1 = await harness.app.inject({
      method: "GET",
      url: "/api/logs?taskId=1&page=1&pageSize=2",
    });
    expect(page1.statusCode).toBe(200);
    const body1 = page1.json() as {
      logs: Array<Record<string, unknown>>;
      total: number;
      totalPages: number;
    };
    expect(body1).toMatchObject({ page: 1, pageSize: 2, total: 3, totalPages: 2 });
    expect(body1.logs.map((log) => log.id)).toHaveLength(2);
    expect(body1.logs[0]).toMatchObject({
      taskId: 1,
      walletId: 1,
      walletName: "Wallet One",
      triggerSource: "ws_fill",
      coin: "BTC",
      result: "failed",
      reason: "Insufficient margin",
      latencyMs: 15,
      createdAt: T0 + 4_000,
    });
    expect(body1.logs[1]).toMatchObject({
      triggerSource: "timer",
      coin: "ETH",
      result: "skipped",
      reason: "below_min_notional",
      posBefore: "0",
      targetPos: "0.001",
    });

    const page2 = await harness.app.inject({
      method: "GET",
      url: "/api/logs?taskId=1&page=2&pageSize=2",
    });
    const body2 = page2.json() as { logs: Array<Record<string, unknown>> };
    expect(body2.logs).toHaveLength(1);
    expect(body2.logs[0]).toMatchObject({
      coin: "BTC",
      result: "filled",
      cloid: cloidA,
      avgFillPx: "100.5",
      slippageBps: "50",
      latencyMs: 120,
    });

    const filtered = await harness.app.inject({
      method: "GET",
      url: "/api/logs?walletId=2&result=filled&coin=BTC",
    });
    expect(filtered.statusCode).toBe(200);
    expect((filtered.json() as { logs: Array<Record<string, unknown>> }).logs).toHaveLength(1);
    expect((filtered.json() as { logs: Array<Record<string, unknown>> }).logs[0]).toMatchObject({
      walletName: "Wallet Two",
      triggerSource: "timer",
    });

    for (const query of [
      "result=unknown",
      "taskId=abc",
      "taskId=0",
      "walletId=-1",
      "page=0",
      "pageSize=0",
      "pageSize=201",
    ]) {
      const invalid = await harness.app.inject({
        method: "GET",
        url: `/api/logs?${query}`,
      });
      expect(invalid.statusCode).toBe(400);
    }
  });

  it("keeps logs readable with wallet name snapshot after wallet deletion", async () => {
    const harness = await setup();
    const wallet = await harness.ctx.wallets.createWallet({
      name: "Audit Snapshot",
      address: addr(310),
      privateKey: KEY1,
    });
    const task = harness.db.raw
      .prepare(
        `INSERT INTO copy_tasks
         (wallet_id, leader_address, mode, ratio, max_notional_usd, max_leverage,
          max_slippage, status, created_at, updated_at)
         VALUES (?, ?, 'sync', '0.1', '1000', 10, '0.01', 'stopped', ?, ?)`,
      )
      .run(wallet.id, addr(960), T0, T0);
    const taskId = Number(task.lastInsertRowid);
    harness.db.raw
      .prepare(
        `INSERT INTO execution_logs
         (task_id, wallet_id, wallet_name, trigger_source, coin, result, reason, created_at)
         VALUES (?, ?, 'Audit Snapshot', 'stop_close', 'SOL', 'filled', NULL, ?)`,
      )
      .run(taskId, wallet.id, T0);

    const deleted = await harness.app.inject({
      method: "DELETE",
      url: `/api/wallets/${wallet.id}`,
    });
    expect(deleted.statusCode).toBe(204);
    const logs = await harness.app.inject({
      method: "GET",
      url: `/api/logs?taskId=${taskId}`,
    });
    expect(logs.statusCode).toBe(200);
    const body = logs.json() as { logs: Array<Record<string, unknown>> };
    expect(body.logs).toHaveLength(1);
    expect(body.logs[0]).toMatchObject({
      taskId,
      walletId: wallet.id,
      walletName: "Audit Snapshot",
      triggerSource: "stop_close",
      result: "filled",
    });
  });

  it("deduplicates repeated unchanged timer skips while keeping event-triggered skips", async () => {
    const harness = await setup();
    const task = await makeTask(harness, {
      index: 320,
      leaderIndex: 970,
      ratio: "0.01",
    });
    harness.exchange.setLeader(task.leader, { BTC: "2" });
    harness.market.setContext("BTC", "100", 2);
    const runner = harness.ctx.lifecycle.getRunner(task.taskId);

    await runner.runReconcile({ triggerSource: "timer" });
    await runner.runReconcile({ triggerSource: "timer" });
    await runner.runReconcile({ triggerSource: "timer" });
    const afterTimers = harness.db.raw
      .prepare("SELECT COUNT(*) AS count FROM execution_logs WHERE task_id = ?")
      .get(task.taskId) as { count: number };
    expect(afterTimers.count).toBe(1);

    await runner.runReconcile({ triggerSource: "ws_fill" });
    await runner.runReconcile({ triggerSource: "timer" });
    await runner.runReconcile({ triggerSource: "timer" });
    const logs = harness.db.raw
      .prepare(
        "SELECT trigger_source, result, reason FROM execution_logs WHERE task_id = ? ORDER BY id",
      )
      .all(task.taskId);
    expect(logs).toEqual([
      { trigger_source: "timer", result: "skipped", reason: "below_min_notional" },
      { trigger_source: "ws_fill", result: "skipped", reason: "below_min_notional" },
      { trigger_source: "timer", result: "skipped", reason: "below_min_notional" },
    ]);
  });
});
