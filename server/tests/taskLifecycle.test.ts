import { Decimal } from "decimal.js";
import { afterEach, describe, expect, it } from "vitest";

import { AppDatabase } from "../src/db/index.js";
import type {
  AccountState,
  Address,
  ExchangePort,
  LeaderPositionSnapshot,
  OrderRequest,
  OrderResult,
  OrderStatusQuery,
  PositionData,
  SpotState,
  UserAbstraction,
  WalletRoleResult,
  WalletSigner,
} from "../src/exchange/types.js";
import {
  TaskLifecycleError,
  TaskLifecycleService,
} from "../src/engine/taskLifecycle.js";
import type { MarketDataSource } from "../src/engine/taskRunner.js";

const T0 = 1_700_000_000_000;
const KEY = "0x0000000000000000000000000000000000000000000000000000000000000001" as `0x${string}`;
const addr = (n: number): Address =>
  `0x${String(n).padStart(40, "0")}` as Address;

interface FakePosition {
  readonly szi: string;
  readonly leverageType: "cross" | "isolated";
  readonly leverage: number;
}

class FakeExchange implements ExchangePort {
  readonly placeCalls: Array<{ signer: WalletSigner; request: OrderRequest }> = [];
  placeBehavior:
    | ((call: {
        signer: WalletSigner;
        request: OrderRequest;
        index: number;
      }) => Promise<OrderResult | null | undefined> | OrderResult | null | undefined)
    | undefined;
  private readonly leaders = new Map<string, LeaderPositionSnapshot>();
  private readonly leaderErrors = new Map<string, Error>();
  private readonly accounts = new Map<string, Map<string, FakePosition>>();
  private nextOrderId = 500;

  setLeader(leader: Address, positions: Record<string, string>): void {
    const normalized: Record<string, string> = {};
    const leverages: Record<string, { leverage: number; isCross: boolean }> = {};
    for (const [coin, raw] of Object.entries(positions)) {
      const value = new Decimal(raw);
      normalized[coin] = value.toString();
      if (!value.isZero()) {
        leverages[coin] = { leverage: 5, isCross: true };
      }
    }
    this.leaders.set(leader.toLowerCase(), {
      time: T0,
      positions: normalized,
      leverages,
    });
  }

  setLeaderError(leader: Address, error: Error): void {
    this.leaderErrors.set(leader.toLowerCase(), error);
  }

  setPosition(account: Address, coin: string, szi: string): void {
    const key = account.toLowerCase();
    let map = this.accounts.get(key);
    if (!map) {
      map = new Map();
      this.accounts.set(key, map);
    }
    const value = new Decimal(szi);
    if (value.isZero()) {
      map.delete(coin);
    } else {
      map.set(coin, {
        szi: value.toString(),
        leverageType: "cross",
        leverage: 1,
      });
    }
  }

  getPosition(account: Address, coin: string): string | undefined {
    return this.accounts.get(account.toLowerCase())?.get(coin)?.szi;
  }

  async verifyWalletRole(): Promise<WalletRoleResult> {
    throw new Error("unused");
  }
  async getLeaderPositions(leaderAddress: string): Promise<LeaderPositionSnapshot> {
    const key = leaderAddress.toLowerCase();
    const error = this.leaderErrors.get(key);
    if (error) {
      throw error;
    }
    return this.leaders.get(key) ?? { time: T0, positions: {}, leverages: {} };
  }
  async getAccountState(addressValue: string): Promise<AccountState> {
    const positions: PositionData[] = [];
    for (const [coin, position] of this.accounts.get(addressValue.toLowerCase()) ?? []) {
      positions.push({
        coin,
        szi: position.szi,
        entryPx: "100",
        leverageType: position.leverageType,
        leverage: position.leverage,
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
  async getUserAbstraction(): Promise<UserAbstraction> {
    return "default";
  }
  async getSpotState(): Promise<SpotState> {
    return { balances: [] };
  }
  async getOpenOrders(): Promise<[]> {
    return [];
  }
  async getUserFills(): Promise<[]> {
    return [];
  }
  async updateLeverage(): Promise<void> {}
  async placeIocOrder(
    signer: WalletSigner,
    request: OrderRequest,
  ): Promise<OrderResult> {
    const index = this.placeCalls.length;
    this.placeCalls.push({ signer, request });
    if (this.placeBehavior) {
      const override = await this.placeBehavior({ signer, request, index });
      if (override) {
        return override;
      }
    }
    const current = this.getPosition(signer.address, request.coin) ?? "0";
    const delta = new Decimal(request.qty).times(
      request.side === "buy" ? 1 : -1,
    );
    this.setPosition(
      signer.address,
      request.coin,
      new Decimal(current).plus(delta).toString(),
    );
    return {
      status: "filled",
      orderId: this.nextOrderId++,
      filledQty: request.qty,
      avgPx: request.limitPx,
      error: null,
      failureKind: null,
    };
  }
  async queryOrderStatus(): Promise<OrderStatusQuery> {
    return {
      status: "unknown",
      orderStatus: null,
      orderId: null,
      filledQty: null,
      avgPx: null,
    };
  }
}

class FakeMarket implements MarketDataSource {
  private readonly contexts = new Map<
    string,
    {
      meta: { coin: string; szDecimals: number; maxLeverage: number; isDelisted: boolean };
      markPx: string;
      midPx: string;
    }
  >();

  setContext(coin: string, options: { midPx?: string } = {}): void {
    const midPx = options.midPx ?? "100";
    this.contexts.set(coin, {
      meta: { coin, szDecimals: 2, maxLeverage: 20, isDelisted: false },
      markPx: midPx,
      midPx,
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
afterEach(() => {
  db?.close();
  db = null;
});

interface TaskSetup {
  readonly walletId: number;
  readonly taskId: number;
  readonly leader: Address;
  readonly signer: WalletSigner;
}

function createTask(
  database: AppDatabase,
  options: {
    readonly name?: string;
    readonly index?: number;
    readonly leaderIndex?: number;
    readonly mode?: "sync" | "new_only";
    readonly status?: "stopped" | "running" | "paused" | "closing";
  } = {},
): TaskSetup {
  const index = options.index ?? 10;
  const leaderIndex = options.leaderIndex ?? 90;
  const walletAddress = addr(index);
  const leader = addr(leaderIndex);
  const wallet = database.raw
    .prepare(
      `INSERT INTO wallets
       (name, address, is_subaccount, encrypted_private_key, iv, auth_tag, created_at, updated_at)
       VALUES (?, ?, 0, ?, ?, ?, ?, ?)`,
    )
    .run(options.name ?? "Wallet A", walletAddress, "ciphertext", "iv", "tag", T0, T0);
  const walletId = Number(wallet.lastInsertRowid);
  const task = database.raw
    .prepare(
      `INSERT INTO copy_tasks
       (wallet_id, leader_address, mode, ratio, max_notional_usd, max_leverage,
        max_slippage, status, created_at, updated_at)
       VALUES (?, ?, ?, '1', '100000', 10, '0.01', ?, ?, ?)`,
    )
    .run(
      walletId,
      leader,
      options.mode ?? "sync",
      options.status ?? "stopped",
      T0,
      T0,
    );
  return {
    walletId,
    taskId: Number(task.lastInsertRowid),
    leader,
    signer: {
      address: walletAddress,
      privateKey: KEY,
      isSubaccount: false,
      vaultAddress: null,
    },
  };
}

function makeLifecycle(
  database: AppDatabase,
  exchange: FakeExchange,
  market: FakeMarket,
  tasks: TaskSetup[],
  now: () => number,
): TaskLifecycleService {
  const signers = new Map<number, WalletSigner>();
  for (const task of tasks) {
    signers.set(task.walletId, task.signer);
  }
  return new TaskLifecycleService({
    db: database,
    exchange,
    market,
    signerForWallet: async (walletId) => {
      const signer = signers.get(walletId);
      if (!signer) {
        throw new Error("missing signer");
      }
      return signer;
    },
    now,
    sleep: async () => undefined,
    retryDelayMs: 0,
    settlePollMs: 1,
    settleTimeoutMs: 100,
  });
}

function logsFor(db: AppDatabase, taskId: number): Array<Record<string, unknown>> {
  return db.raw
    .prepare("SELECT * FROM execution_logs WHERE task_id = ? ORDER BY id")
    .all(taskId) as Array<Record<string, unknown>>;
}

describe("TaskLifecycleService start and pause/resume", () => {
  it("explicit new_only start snapshots locks with server baseline and rejects a concurrent double start", async () => {
    db = new AppDatabase(":memory:");
    const task = createTask(db, { mode: "new_only" });
    const exchange = new FakeExchange();
    exchange.setLeader(task.leader, { BTC: "1", ETH: "-2" });
    const market = new FakeMarket();
    market.setContext("BTC");
    market.setContext("ETH");
    const now = () => T0;
    const lifecycle = makeLifecycle(db, exchange, market, [task], now);

    const results = await Promise.allSettled([
      lifecycle.start(task.taskId),
      lifecycle.start(task.taskId),
    ]);
    const rejected = results.filter((result) => result.status === "rejected");
    const fulfilled = results.filter((result) => result.status === "fulfilled");
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    const reason = (rejected[0] as PromiseRejectedResult).reason;
    expect(reason).toBeInstanceOf(TaskLifecycleError);
    expect((reason as TaskLifecycleError).code).toBe("CONFLICT");

    const snapshot = lifecycle.snapshot(task.taskId);
    expect(snapshot).toMatchObject({
      status: "running",
      lockBaselineTs: T0,
      locked: ["BTC", "ETH"],
      followed: [],
      closeError: null,
    });
    expect(exchange.placeCalls).toHaveLength(0);
    const lockRows = db.raw
      .prepare("SELECT coin FROM locked_coins WHERE task_id = ? ORDER BY coin")
      .all(task.taskId);
    expect(lockRows).toEqual([{ coin: "BTC" }, { coin: "ETH" }]);
  });

  it("refuses new_only start on leader fetch failure without half-written locks", async () => {
    db = new AppDatabase(":memory:");
    const task = createTask(db, { mode: "new_only" });
    const exchange = new FakeExchange();
    exchange.setLeaderError(task.leader, new Error("Request timed out"));
    const lifecycle = makeLifecycle(db, exchange, new FakeMarket(), [task], () => T0);

    await expect(lifecycle.start(task.taskId)).rejects.toMatchObject({
      code: "LEADER_FETCH_FAILED",
    });
    expect(lifecycle.snapshot(task.taskId)).toMatchObject({
      status: "stopped",
      locked: [],
      followed: [],
      lockBaselineTs: null,
    });
    expect(exchange.placeCalls).toHaveLength(0);
  });

  it("sync start enters running and immediately reconciles without locks", async () => {
    db = new AppDatabase(":memory:");
    const task = createTask(db, { mode: "sync" });
    const exchange = new FakeExchange();
    exchange.setLeader(task.leader, { BTC: "1" });
    const market = new FakeMarket();
    market.setContext("BTC");
    const lifecycle = makeLifecycle(db, exchange, market, [task], () => T0);

    const snapshot = await lifecycle.start(task.taskId);
    expect(snapshot).toMatchObject({
      status: "running",
      locked: [],
      followed: ["BTC"],
      lockBaselineTs: null,
    });
    expect(exchange.placeCalls).toHaveLength(1);
    expect(exchange.placeCalls[0]?.request).toMatchObject({
      coin: "BTC",
      side: "buy",
      qty: "1",
      reduceOnly: false,
    });
    expect(exchange.getPosition(task.signer.address, "BTC")).toBe("1");
  });

  it("pause blocks new orders, resume reconciles, and resume never re-locks unlocked coins", async () => {
    db = new AppDatabase(":memory:");
    const syncTask = createTask(db, { index: 11, leaderIndex: 91, mode: "sync" });
    const newOnlyTask = createTask(db, {
      index: 12,
      leaderIndex: 92,
      mode: "new_only",
    });
    const exchange = new FakeExchange();
    exchange.setLeader(syncTask.leader, { BTC: "0" });
    exchange.setLeader(newOnlyTask.leader, { BTC: "1" });
    const market = new FakeMarket();
    market.setContext("BTC");
    const lifecycle = makeLifecycle(
      db,
      exchange,
      market,
      [syncTask, newOnlyTask],
      () => T0,
    );

    await lifecycle.start(syncTask.taskId);
    expect(exchange.placeCalls).toHaveLength(0);
    await lifecycle.pause(syncTask.taskId);
    expect(lifecycle.snapshot(syncTask.taskId).status).toBe("paused");
    exchange.setLeader(syncTask.leader, { BTC: "1" });
    const pausedOutcome = await lifecycle.reconcile(syncTask.taskId, {
      triggerSource: "ws_fill",
    });
    expect(pausedOutcome.status).toBe("not_running");
    expect(exchange.placeCalls).toHaveLength(0);

    await lifecycle.resume(syncTask.taskId);
    expect(exchange.placeCalls).toHaveLength(1);
    expect(exchange.getPosition(syncTask.signer.address, "BTC")).toBe("1");

    // new_only: unlock BTC via a real incremental fill, then pause/resume during a reopen.
    await lifecycle.start(newOnlyTask.taskId);
    expect(lifecycle.snapshot(newOnlyTask.taskId)).toMatchObject({
      locked: ["BTC"],
      followed: [],
    });
    const runner = lifecycle.getRunner(newOnlyTask.taskId);
    runner.coinSets.applyLeaderFill(newOnlyTask.taskId, {
      coin: "BTC",
      side: "sell",
      sz: "1",
      startPosition: "1",
      time: T0 + 1,
    });
    await lifecycle.pause(newOnlyTask.taskId);
    exchange.setLeader(newOnlyTask.leader, { BTC: "2" });
    await lifecycle.resume(newOnlyTask.taskId);

    const snapshot = lifecycle.snapshot(newOnlyTask.taskId);
    expect(snapshot.locked).toEqual([]);
    expect(snapshot.followed).toEqual(["BTC"]);
    expect(
      exchange.placeCalls.filter((call) =>
        call.request.coin === "BTC" && call.signer.address === newOnlyTask.signer.address,
      ),
    ).toHaveLength(1);
    expect(exchange.getPosition(newOnlyTask.signer.address, "BTC")).toBe("2");
  });
});

describe("TaskLifecycleService stopping", () => {
  it("stop(retain) leaves positions and sets untouched and creates no further orders", async () => {
    db = new AppDatabase(":memory:");
    const task = createTask(db, { mode: "sync" });
    const exchange = new FakeExchange();
    exchange.setLeader(task.leader, { BTC: "1" });
    const market = new FakeMarket();
    market.setContext("BTC");
    const lifecycle = makeLifecycle(db, exchange, market, [task], () => T0);

    await lifecycle.start(task.taskId);
    expect(exchange.placeCalls).toHaveLength(1);
    const stopped = await lifecycle.stop(task.taskId, { closePositions: false });
    expect(stopped).toMatchObject({
      status: "stopped",
      followed: ["BTC"],
      closeError: null,
    });
    expect(exchange.getPosition(task.signer.address, "BTC")).toBe("1");
    expect(exchange.placeCalls).toHaveLength(1);

    exchange.setLeader(task.leader, { BTC: "0" });
    const outcome = await lifecycle.reconcile(task.taskId, { triggerSource: "ws_fill" });
    expect(outcome.status).toBe("not_running");
    expect(exchange.placeCalls).toHaveLength(1);
  });

  it("stop(close) waits for unresolved intents, closes only followed coins, and protects manual coins", async () => {
    db = new AppDatabase(":memory:");
    const task = createTask(db, { status: "running" });
    const exchange = new FakeExchange();
    const market = new FakeMarket();
    market.setContext("SOL");
    market.setContext("ETH");
    const lifecycle = makeLifecycle(db, exchange, market, [task], () => T0);
    const runner = lifecycle.getRunner(task.taskId);

    runner.coinSets.reconcile(
      task.taskId,
      { SOL: "2", ETH: "-1" },
      { SOL: "2", ETH: "-1", MANUAL: "5" },
    );
    exchange.setPosition(task.signer.address, "SOL", "2");
    exchange.setPosition(task.signer.address, "ETH", "-1");
    exchange.setPosition(task.signer.address, "MANUAL", "5");

    // Simulate an acked order whose exchange fill is already reflected in position.
    const pending = runner.intents.createIntent({
      taskId: task.taskId,
      walletId: task.walletId,
      coin: "SOL",
      kind: "reduce",
      triggerSource: "ws_fill",
      side: "sell",
      qty: "1",
      limitPx: "100",
      reduceOnly: true,
      expectedBefore: "3",
      targetPos: "2",
    });
    db.raw
      .prepare(
        `UPDATE order_intents
         SET status = 'acked', order_id = 77, filled_qty = '1', avg_fill_px = '100'
         WHERE id = ?`,
      )
      .run(pending.id);

    const snapshot = await lifecycle.stop(task.taskId, { closePositions: true });
    expect(snapshot).toMatchObject({
      status: "stopped",
      closeError: null,
      locked: [],
      followed: [],
      lockBaselineTs: null,
    });
    expect(exchange.placeCalls).toHaveLength(2);
    expect(exchange.placeCalls.map((call) => call.request)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ coin: "SOL", side: "sell", qty: "2", reduceOnly: true }),
        expect.objectContaining({ coin: "ETH", side: "buy", qty: "1", reduceOnly: true }),
      ]),
    );
    expect(exchange.getPosition(task.signer.address, "SOL")).toBeUndefined();
    expect(exchange.getPosition(task.signer.address, "ETH")).toBeUndefined();
    expect(exchange.getPosition(task.signer.address, "MANUAL")).toBe("5");
    expect(runner.intents.listUnresolved()).toHaveLength(0);
    const logs = logsFor(db, task.taskId);
    expect(logs).toHaveLength(2);
    expect(logs.every((log) => log.trigger_source === "stop_close")).toBe(true);
    expect(logs.every((log) => log.result === "filled")).toBe(true);
  });

  it("retries a rejected close order and completes closing", async () => {
    db = new AppDatabase(":memory:");
    const task = createTask(db, { status: "running" });
    const exchange = new FakeExchange();
    exchange.setPosition(task.signer.address, "SOL", "2");
    exchange.placeBehavior = ({ request, index }) => {
      if (request.coin === "SOL" && index === 0) {
        return {
          status: "rejected",
          orderId: null,
          filledQty: "0",
          avgPx: null,
          error: "Insufficient margin",
          failureKind: "api",
        };
      }
      return undefined;
    };
    const market = new FakeMarket();
    market.setContext("SOL");
    const lifecycle = makeLifecycle(db, exchange, market, [task], () => T0);
    lifecycle.getRunner(task.taskId).coinSets.reconcile(
      task.taskId,
      { SOL: "2" },
      { SOL: "2" },
    );

    const snapshot = await lifecycle.stop(task.taskId, { closePositions: true });
    expect(snapshot.status).toBe("stopped");
    expect(snapshot.followed).toEqual([]);
    expect(exchange.placeCalls).toHaveLength(2);
    expect(exchange.getPosition(task.signer.address, "SOL")).toBeUndefined();
    const logs = logsFor(db, task.taskId);
    expect(logs.map((log) => log.result)).toEqual(["failed", "filled"]);
    expect(logs[0]?.reason).toBe("Insufficient margin");
  });

  it("keeps closing with error when all three close attempts are rejected", async () => {
    db = new AppDatabase(":memory:");
    const task = createTask(db, { status: "running" });
    const exchange = new FakeExchange();
    exchange.setPosition(task.signer.address, "SOL", "2");
    exchange.placeBehavior = () => ({
      status: "rejected",
      orderId: null,
      filledQty: "0",
      avgPx: null,
      error: "Insufficient margin",
      failureKind: "api",
    });
    const market = new FakeMarket();
    market.setContext("SOL");
    const lifecycle = makeLifecycle(db, exchange, market, [task], () => T0);
    lifecycle.getRunner(task.taskId).coinSets.reconcile(
      task.taskId,
      { SOL: "2" },
      { SOL: "2" },
    );

    const snapshot = await lifecycle.stop(task.taskId, { closePositions: true });
    expect(snapshot.status).toBe("closing");
    expect(snapshot.closeError).toContain("SOL");
    expect(snapshot.closeError).toContain("Insufficient margin");
    expect(snapshot.followed).toEqual(["SOL"]);
    expect(exchange.placeCalls).toHaveLength(3);
    expect(exchange.getPosition(task.signer.address, "SOL")).toBe("2");
    const logs = logsFor(db, task.taskId);
    expect(logs).toHaveLength(3);
    expect(logs.every((log) => log.result === "failed")).toBe(true);
  });

  it("recovers a persisted closing task on startup and finishes closing", async () => {
    db = new AppDatabase(":memory:");
    const task = createTask(db, { status: "closing" });
    const exchange = new FakeExchange();
    exchange.setPosition(task.signer.address, "SOL", "2");
    const market = new FakeMarket();
    market.setContext("SOL");
    const lifecycle = makeLifecycle(db, exchange, market, [task], () => T0);
    lifecycle.getRunner(task.taskId).coinSets.reconcile(
      task.taskId,
      { SOL: "2" },
      { SOL: "2" },
    );

    const recovered = await lifecycle.recoverClosingTasks();
    expect(recovered).toHaveLength(1);
    expect(recovered[0]).toMatchObject({
      status: "stopped",
      followed: [],
      closeError: null,
    });
    expect(exchange.placeCalls).toHaveLength(1);
    expect(exchange.getPosition(task.signer.address, "SOL")).toBeUndefined();
    expect(logsFor(db, task.taskId)[0]).toMatchObject({
      result: "filled",
      trigger_source: "stop_close",
    });
  });

  it("rejects illegal transitions from closing and stopped", async () => {
    db = new AppDatabase(":memory:");
    const closing = createTask(db, { index: 21, leaderIndex: 71, status: "closing" });
    const stopped = createTask(db, { index: 22, leaderIndex: 72, status: "stopped" });
    const exchange = new FakeExchange();
    const lifecycle = makeLifecycle(
      db,
      exchange,
      new FakeMarket(),
      [closing, stopped],
      () => T0,
    );
    await expect(lifecycle.start(closing.taskId)).rejects.toMatchObject({
      code: "CONFLICT",
    });
    await expect(lifecycle.pause(closing.taskId)).rejects.toMatchObject({
      code: "CONFLICT",
    });
    await expect(lifecycle.resume(closing.taskId)).rejects.toMatchObject({
      code: "CONFLICT",
    });
    await expect(lifecycle.pause(stopped.taskId)).rejects.toMatchObject({
      code: "CONFLICT",
    });
    await expect(lifecycle.resume(stopped.taskId)).rejects.toMatchObject({
      code: "CONFLICT",
    });
    await expect(
      lifecycle.stop(stopped.taskId, { closePositions: true }),
    ).rejects.toMatchObject({ code: "CONFLICT" });
  });
});
