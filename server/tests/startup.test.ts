import { Decimal } from "decimal.js";
import { afterEach, describe, expect, it } from "vitest";

import { createAppContext, type AppContext } from "../src/context.js";
import { AppDatabase } from "../src/db/index.js";
import { StartupService } from "../src/engine/startup.js";
import { WalletRoleError } from "../src/exchange/hlAdapter.js";
import { InvalidPrivateKeyError, parsePrivateKey } from "../src/crypto.js";
import type {
  AccountState,
  Address,
  ExchangePort,
  LeaderPositionSnapshot,
  OrderRequest,
  OrderResult,
  OrderStatusQuery,
  PositionData,
  WalletRoleResult,
  WalletSigner,
} from "../src/exchange/types.js";
import type { MarketDataSource } from "../src/engine/taskRunner.js";

const T0 = 1_700_000_000_000;
const MASTER_KEY = Buffer.alloc(32, 11);
const KEY1 = "0x0000000000000000000000000000000000000000000000000000000000000001";
const addr = (n: number): Address =>
  `0x${String(n).padStart(40, "0")}` as Address;

class StartupFakeExchange {
  readonly placeCalls: Array<{ signer: WalletSigner; request: OrderRequest }> = [];
  readonly queryQueue: OrderStatusQuery[] = [];
  private readonly roles = new Set<string>();
  private readonly leaders = new Map<string, LeaderPositionSnapshot>();
  private readonly leaderErrors = new Map<string, Error>();
  private readonly accounts = new Map<string, Map<string, string>>();
  private nextOrderId = 900;

  allowAddress(address: string): void {
    this.roles.add(address.toLowerCase());
  }
  setLeader(leader: string, positions: Record<string, string>): void {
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
  setLeaderError(leader: string, error: Error): void {
    this.leaderErrors.set(leader.toLowerCase(), error);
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
  getPosition(address: string, coin: string): string | undefined {
    return this.accounts.get(address.toLowerCase())?.get(coin);
  }

  async verifyWalletRole(
    addressInput: string,
    privateKey: string,
  ): Promise<WalletRoleResult> {
    const address = addressInput.toLowerCase();
    if (!this.roles.has(address)) {
      throw new WalletRoleError("Wallet account does not exist on this network");
    }
    try {
      parsePrivateKey(privateKey);
    } catch {
      throw new InvalidPrivateKeyError();
    }
    return {
      kind: "master",
      address: address as Address,
      masterAddress: null,
      isSubaccount: false,
      vaultAddress: null,
      signerAddress: address as Address,
    };
  }
  async getLeaderPositions(leaderAddress: string): Promise<LeaderPositionSnapshot> {
    const key = leaderAddress.toLowerCase();
    const error = this.leaderErrors.get(key);
    if (error) {
      throw error;
    }
    return this.leaders.get(key) ?? { time: T0, positions: {}, leverages: {} };
  }
  async getAccountState(addressInput: string): Promise<AccountState> {
    const positions: PositionData[] = [];
    for (const [coin, szi] of this.accounts.get(addressInput.toLowerCase()) ?? []) {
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
  async placeIocOrder(
    signer: WalletSigner,
    request: OrderRequest,
  ): Promise<OrderResult> {
    this.placeCalls.push({ signer, request });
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
    return (
      this.queryQueue.shift() ?? {
        status: "unknown",
        orderStatus: null,
        orderId: null,
        filledQty: null,
        avgPx: null,
      }
    );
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

class StartupFakeMarket implements MarketDataSource {
  private readonly contexts = new Map<string, { meta: { coin: string; szDecimals: number; maxLeverage: number; isDelisted: boolean }; markPx: string; midPx: string }>();
  setContext(coin: string, markPx = "100"): void {
    this.contexts.set(coin, {
      meta: { coin, szDecimals: 2, maxLeverage: 20, isDelisted: false },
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
afterEach(() => {
  db?.close();
  db = null;
});

interface Harness {
  db: AppDatabase;
  exchange: StartupFakeExchange;
  market: StartupFakeMarket;
  ctx: AppContext;
}

function setup(): Harness {
  db = new AppDatabase(":memory:");
  const exchange = new StartupFakeExchange();
  const market = new StartupFakeMarket();
  const ctx = createAppContext({
    db,
    exchange: exchange as unknown as ExchangePort,
    market,
    masterKey: MASTER_KEY,
    now: () => T0,
    sleep: async () => undefined,
    settlePollMs: 1,
    settleTimeoutMs: 100,
  });
  return { db, exchange, market, ctx };
}

async function makeTask(
  harness: Harness,
  options: {
    readonly index: number;
    readonly leaderIndex: number;
    readonly status: "running" | "paused" | "stopped" | "closing";
    readonly mode?: "sync" | "new_only";
    readonly ratio?: string;
  },
) {
  const walletAddress = addr(options.index);
  harness.exchange.allowAddress(walletAddress);
  const wallet = await harness.ctx.wallets.createWallet({
    name: `Wallet ${options.index}`,
    address: walletAddress,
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
      options.ratio ?? "1",
      options.status,
      T0,
      T0,
    );
  return {
    walletId: wallet.id,
    walletAddress,
    taskId: Number(result.lastInsertRowid),
    leader: addr(options.leaderIndex),
  };
}

describe("StartupService", () => {
  it("recovers a prepared intent before reconciling and does not duplicate the order", async () => {
    const harness = setup();
    const task = await makeTask(harness, {
      index: 200,
      leaderIndex: 900,
      status: "running",
    });
    harness.market.setContext("BTC");
    harness.exchange.setLeader(task.leader, { BTC: "1" });
    const runner = harness.ctx.lifecycle.getRunner(task.taskId);
    const prepared = runner.intents.createIntent({
      taskId: task.taskId,
      walletId: task.walletId,
      coin: "BTC",
      kind: "open",
      triggerSource: "ws_fill",
      side: "buy",
      qty: "1",
      limitPx: "100",
      reduceOnly: false,
      expectedBefore: "0",
      targetPos: "1",
    });

    const startup = new StartupService({
      db: harness.db,
      lifecycle: harness.ctx.lifecycle,
      now: () => T0,
      sleep: async () => undefined,
      settlePollMs: 1,
      settleTimeoutMs: 100,
    });
    const report = await startup.run();
    expect(report).toMatchObject({
      processedIntentIds: [prepared.id],
      unresolvedIntentIds: [],
      reconciledTaskIds: [task.taskId],
      continuedClosingTaskIds: [],
      failures: [],
    });
    expect(harness.exchange.placeCalls).toHaveLength(1);
    expect(harness.exchange.placeCalls[0]?.request.cloid).toBe(prepared.cloid);
    expect(harness.exchange.getPosition(task.walletAddress, "BTC")).toBe("1");
    expect(runner.intents.getById(prepared.id)?.status).toBe("settled");
    const detail = harness.db.raw
      .prepare("SELECT status FROM copy_tasks WHERE id = ?")
      .get(task.taskId);
    expect(detail).toEqual({ status: "running" });
  });

  it("restores running and closing tasks while keeping paused and stopped tasks unchanged", async () => {
    const harness = setup();
    const running = await makeTask(harness, {
      index: 201,
      leaderIndex: 901,
      status: "running",
    });
    const paused = await makeTask(harness, {
      index: 202,
      leaderIndex: 902,
      status: "paused",
    });
    const stopped = await makeTask(harness, {
      index: 203,
      leaderIndex: 903,
      status: "stopped",
    });
    const closing = await makeTask(harness, {
      index: 204,
      leaderIndex: 904,
      status: "closing",
    });
    for (const coin of ["BTC", "ETH", "SOL"]) {
      harness.market.setContext(coin);
    }
    harness.exchange.setLeader(running.leader, { BTC: "1" });
    harness.exchange.setLeader(paused.leader, { ETH: "1" });
    harness.exchange.setLeader(stopped.leader, { SOL: "1" });

    harness.exchange.setPosition(closing.walletAddress, "SOL", "1");
    const closingRunner = harness.ctx.lifecycle.getRunner(closing.taskId);
    closingRunner.coinSets.reconcile(
      closing.taskId,
      { SOL: "1" },
      { SOL: "1" },
    );

    const startup = new StartupService({
      db: harness.db,
      lifecycle: harness.ctx.lifecycle,
      now: () => T0,
      sleep: async () => undefined,
    });
    const report = await startup.run();
    expect(report.failures).toEqual([]);
    expect(report.reconciledTaskIds).toEqual([running.taskId]);
    expect(report.continuedClosingTaskIds).toEqual([closing.taskId]);

    expect(harness.exchange.getPosition(running.walletAddress, "BTC")).toBe("1");
    expect(harness.exchange.getPosition(paused.walletAddress, "ETH")).toBeUndefined();
    expect(harness.exchange.getPosition(stopped.walletAddress, "SOL")).toBeUndefined();
    expect(harness.exchange.getPosition(closing.walletAddress, "SOL")).toBeUndefined();
    expect(
      harness.db.raw
        .prepare("SELECT status FROM copy_tasks WHERE id = ?")
        .get(closing.taskId),
    ).toEqual({ status: "stopped" });
    expect(closingRunner.coinSets.getSets(closing.taskId)).toEqual({
      locked: [],
      followed: [],
    });
    const byCoin = harness.exchange.placeCalls.map((call) => call.request.coin).sort();
    expect(byCoin).toEqual(["BTC", "SOL"]);
    const closeCall = harness.exchange.placeCalls.find(
      (call) => call.request.coin === "SOL",
    );
    expect(closeCall?.request).toMatchObject({
      side: "sell",
      qty: "1",
      reduceOnly: true,
    });

    const statuses = harness.db.raw
      .prepare("SELECT id, status FROM copy_tasks ORDER BY id")
      .all();
    expect(statuses).toEqual([
      { id: running.taskId, status: "running" },
      { id: paused.taskId, status: "paused" },
      { id: stopped.taskId, status: "stopped" },
      { id: closing.taskId, status: "stopped" },
    ]);
  });

  it("settles an acked intent before continuing a closing task", async () => {
    const harness = setup();
    const task = await makeTask(harness, {
      index: 205,
      leaderIndex: 905,
      status: "closing",
    });
    harness.market.setContext("SOL");
    harness.exchange.setPosition(task.walletAddress, "SOL", "2");
    const runner = harness.ctx.lifecycle.getRunner(task.taskId);
    runner.coinSets.reconcile(task.taskId, { SOL: "2" }, { SOL: "2" });
    const pending = runner.intents.createIntent({
      taskId: task.taskId,
      walletId: task.walletId,
      coin: "SOL",
      kind: "reduce",
      triggerSource: "ws_fill",
      side: "sell",
      qty: "1",
      limitPx: "99",
      reduceOnly: true,
      expectedBefore: "3",
      targetPos: "2",
    });
    harness.db.raw
      .prepare(
        "UPDATE order_intents SET status = 'acked', order_id = 1, filled_qty = '1', avg_fill_px = '100' WHERE id = ?",
      )
      .run(pending.id);

    const startup = new StartupService({
      db: harness.db,
      lifecycle: harness.ctx.lifecycle,
      now: () => T0,
      sleep: async () => undefined,
      settlePollMs: 1,
      settleTimeoutMs: 100,
    });
    const report = await startup.run();
    expect(report.processedIntentIds).toEqual([pending.id]);
    expect(report.continuedClosingTaskIds).toEqual([task.taskId]);
    expect(report.failures).toEqual([]);
    expect(harness.exchange.placeCalls).toHaveLength(1);
    expect(harness.exchange.placeCalls[0]?.request).toMatchObject({
      coin: "SOL",
      side: "sell",
      qty: "2",
      reduceOnly: true,
    });
    expect(harness.exchange.getPosition(task.walletAddress, "SOL")).toBeUndefined();
    expect(
      harness.db.raw
        .prepare("SELECT status FROM copy_tasks WHERE id = ?")
        .get(task.taskId),
    ).toEqual({ status: "stopped" });
  });

  it("resolves an uncertain intent via orderStatus before settling its position", async () => {
    const harness = setup();
    const task = await makeTask(harness, {
      index: 206,
      leaderIndex: 906,
      status: "paused",
    });
    harness.exchange.setPosition(task.walletAddress, "ETH", "1");
    const runner = harness.ctx.lifecycle.getRunner(task.taskId);
    const intent = runner.intents.createIntent({
      taskId: task.taskId,
      walletId: task.walletId,
      coin: "ETH",
      kind: "open",
      triggerSource: "ws_fill",
      side: "buy",
      qty: "1",
      limitPx: "100",
      reduceOnly: false,
      expectedBefore: "0",
      targetPos: "1",
    });
    harness.db.raw
      .prepare(
        "UPDATE order_intents SET status = 'uncertain', attempts = 1, last_error = 'timeout', last_probe_at = ? WHERE id = ?",
      )
      .run(T0, intent.id);
    harness.exchange.queryQueue.push({
      status: "found",
      orderStatus: "filled",
      orderId: 55,
      filledQty: "1",
      avgPx: "100",
    });

    const startup = new StartupService({
      db: harness.db,
      lifecycle: harness.ctx.lifecycle,
      now: () => T0,
      sleep: async () => undefined,
    });
    const report = await startup.run();
    expect(report.processedIntentIds).toEqual([intent.id]);
    expect(report.unresolvedIntentIds).toEqual([]);
    expect(report.failures).toEqual([]);
    expect(harness.exchange.placeCalls).toHaveLength(0);
    expect(runner.intents.getById(intent.id)?.status).toBe("settled");
    expect(
      harness.db.raw
        .prepare("SELECT status FROM copy_tasks WHERE id = ?")
        .get(task.taskId),
    ).toEqual({ status: "paused" });
  });

  it("keeps an unknown uncertain intent blocking and never creates a second order on startup", async () => {
    const harness = setup();
    const task = await makeTask(harness, {
      index: 207,
      leaderIndex: 907,
      status: "running",
    });
    harness.market.setContext("BTC");
    harness.exchange.setLeader(task.leader, { BTC: "1" });
    const runner = harness.ctx.lifecycle.getRunner(task.taskId);
    const intent = runner.intents.createIntent({
      taskId: task.taskId,
      walletId: task.walletId,
      coin: "BTC",
      kind: "open",
      triggerSource: "ws_fill",
      side: "buy",
      qty: "1",
      limitPx: "100",
      reduceOnly: false,
      expectedBefore: "0",
      targetPos: "1",
    });
    harness.db.raw
      .prepare(
        "UPDATE order_intents SET status = 'uncertain', attempts = 1, last_error = 'response lost', last_probe_at = ? WHERE id = ?",
      )
      .run(T0, intent.id);

    const startup = new StartupService({
      db: harness.db,
      lifecycle: harness.ctx.lifecycle,
      now: () => T0,
      sleep: async () => undefined,
    });
    const report = await startup.run();
    expect(report.processedIntentIds).toEqual([intent.id]);
    expect(report.unresolvedIntentIds).toEqual([intent.id]);
    expect(report.reconciledTaskIds).toEqual([task.taskId]);
    expect(harness.exchange.placeCalls).toHaveLength(0);
    expect(runner.intents.getById(intent.id)?.status).toBe("uncertain");
    const log = harness.db.raw
      .prepare("SELECT result, reason, coin FROM execution_logs ORDER BY id DESC LIMIT 1")
      .get();
    expect(log).toMatchObject({
      result: "skipped",
      reason: "active_intent",
      coin: "BTC",
    });
  });
});
