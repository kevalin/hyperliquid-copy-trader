import { Decimal } from "decimal.js";
import { afterEach, describe, expect, it } from "vitest";

import { AppDatabase } from "../src/db/index.js";
import type {
  AccountState,
  Address,
  Cloid,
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
import { TaskRunner, backoffKey, type MarketDataSource } from "../src/engine/taskRunner.js";

const T0 = 1_700_000_000_000;
const KEY = "0x0000000000000000000000000000000000000000000000000000000000000001" as `0x${string}`;

const address = (n: number): Address =>
  `0x${String(n).padStart(40, "0")}` as Address;

interface FakePosition {
  readonly szi: string;
  readonly leverageType: "cross" | "isolated";
  readonly leverage: number;
}

interface PositionOptions {
  readonly leverageType?: "cross" | "isolated";
  readonly leverage?: number;
}

class FakeExchange implements ExchangePort {
  readonly placeCalls: Array<{ signer: WalletSigner; request: OrderRequest }> = [];
  readonly leverageCalls: Array<{
    signer: WalletSigner;
    coin: string;
    leverage: number;
    isCross: boolean;
  }> = [];
  readonly timeline: string[] = [];
  placeBehavior:
    | ((call: {
        signer: WalletSigner;
        request: OrderRequest;
        index: number;
      }) => Promise<OrderResult | null | undefined> | OrderResult | null | undefined)
    | undefined;
  updateLeverageBehavior:
    | ((call: {
        signer: WalletSigner;
        coin: string;
        leverage: number;
        isCross: boolean;
        index: number;
      }) => Promise<void> | void)
    | undefined;

  private readonly accounts = new Map<string, Map<string, FakePosition>>();
  private readonly accountErrors = new Map<string, Error>();
  private readonly leaders = new Map<string, LeaderPositionSnapshot>();
  private readonly leaderErrors = new Map<string, Error>();
  private nextOrderId = 100;

  setLeader(
    leader: Address,
    positions: Record<string, string>,
    leverages: Record<string, { leverage: number; isCross: boolean }> = {},
  ): void {
    const normalizedPositions: Record<string, string> = {};
    const normalizedLeverages: Record<
      string,
      { leverage: number; isCross: boolean }
    > = {};
    for (const [coin, raw] of Object.entries(positions)) {
      const value = new Decimal(raw);
      normalizedPositions[coin] = value.toString();
      if (!value.isZero()) {
        normalizedLeverages[coin] = leverages[coin] ?? {
          leverage: 5,
          isCross: true,
        };
      }
    }
    this.leaders.set(leader.toLowerCase(), {
      time: T0,
      positions: normalizedPositions,
      leverages: normalizedLeverages,
    });
  }

  setLeaderError(leader: Address, error: Error): void {
    this.leaderErrors.set(leader.toLowerCase(), error);
  }

  setAccountError(account: Address, error: Error): void {
    this.accountErrors.set(account.toLowerCase(), error);
  }

  setPosition(
    account: Address,
    coin: string,
    szi: string,
    options: PositionOptions = {},
  ): void {
    const key = account.toLowerCase();
    let map = this.accounts.get(key);
    if (!map) {
      map = new Map();
      this.accounts.set(key, map);
    }
    const value = new Decimal(szi);
    if (value.isZero()) {
      map.delete(coin);
      return;
    }
    const existing = map.get(coin);
    map.set(coin, {
      szi: value.toString(),
      leverageType: options.leverageType ?? existing?.leverageType ?? "cross",
      leverage: options.leverage ?? existing?.leverage ?? 1,
    });
  }

  getPosition(account: Address, coin: string): string | undefined {
    return this.accounts.get(account.toLowerCase())?.get(coin)?.szi;
  }

  async verifyWalletRole(): Promise<WalletRoleResult> {
    throw new Error("not implemented in test exchange");
  }

  async getLeaderPositions(leaderAddress: string): Promise<LeaderPositionSnapshot> {
    const key = leaderAddress.toLowerCase();
    const error = this.leaderErrors.get(key);
    if (error) {
      throw error;
    }
    return (
      this.leaders.get(key) ?? { time: T0, positions: {}, leverages: {} }
    );
  }

  async getAccountState(addressValue: string): Promise<AccountState> {
    const key = addressValue.toLowerCase();
    const error = this.accountErrors.get(key);
    if (error) {
      throw error;
    }
    const positions: PositionData[] = [];
    for (const [coin, position] of this.accounts.get(key) ?? []) {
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

  async updateLeverage(
    signer: WalletSigner,
    coin: string,
    leverage: number,
    isCross: boolean,
  ): Promise<void> {
    const index = this.leverageCalls.length;
    const call = { signer, coin, leverage, isCross };
    this.leverageCalls.push(call);
    this.timeline.push(
      `leverage:${coin}:${leverage}:${isCross ? "cross" : "isolated"}:${index}`,
    );
    await this.updateLeverageBehavior?.({ ...call, index });
  }

  async placeIocOrder(
    signer: WalletSigner,
    request: OrderRequest,
  ): Promise<OrderResult> {
    const index = this.placeCalls.length;
    this.placeCalls.push({ signer, request });
    this.timeline.push(
      `place:${request.reduceOnly ? "reduce" : "increase"}:${request.coin}:${request.side}:${request.qty}`,
    );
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
  readonly calls: string[] = [];
  private readonly contexts = new Map<
    string,
    {
      meta: { coin: string; szDecimals: number; maxLeverage: number; isDelisted: boolean };
      markPx: string;
      midPx: string;
    }
  >();

  setContext(
    coin: string,
    options: {
      readonly markPx?: string;
      readonly midPx?: string;
      readonly szDecimals?: number;
      readonly maxLeverage?: number;
    } = {},
  ): void {
    const markPx = options.markPx ?? "100";
    this.contexts.set(coin, {
      meta: {
        coin,
        szDecimals: options.szDecimals ?? 2,
        maxLeverage: options.maxLeverage ?? 20,
        isDelisted: false,
      },
      markPx,
      midPx: options.midPx ?? markPx,
    });
  }

  async getMarketContext(coin: string) {
    this.calls.push(coin);
    const context = this.contexts.get(coin);
    if (!context) {
      throw new Error(`Unknown market ${coin}`);
    }
    return context;
  }
}

let db: AppDatabase | null = null;
afterEach(() => {
  db?.close();
  db = null;
});

interface TaskInfo {
  readonly walletId: number;
  readonly taskId: number;
  readonly signer: WalletSigner;
  readonly leader: Address;
}

function createTask(
  database: AppDatabase,
  options: {
    readonly name: string;
    readonly index: number;
    readonly leaderIndex: number;
    readonly mode?: "sync" | "new_only";
    readonly ratio?: string;
    readonly maxNotionalUsd?: string;
    readonly maxLeverage?: number;
  },
): TaskInfo {
  const walletAddress = address(options.index);
  const leader = address(options.leaderIndex);
  const wallet = database.raw
    .prepare(
      `INSERT INTO wallets
       (name, address, is_subaccount, encrypted_private_key, iv, auth_tag, created_at, updated_at)
       VALUES (?, ?, 0, ?, ?, ?, ?, ?)`,
    )
    .run(options.name, walletAddress, "ciphertext", "iv", "tag", T0, T0);
  const walletId = Number(wallet.lastInsertRowid);
  const task = database.raw
    .prepare(
      `INSERT INTO copy_tasks
       (wallet_id, leader_address, mode, ratio, max_notional_usd, max_leverage,
        max_slippage, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, '0.01', 'running', ?, ?)`,
    )
    .run(
      walletId,
      leader,
      options.mode ?? "sync",
      options.ratio ?? "1",
      options.maxNotionalUsd ?? "100000",
      options.maxLeverage ?? 10,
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

function makeRunner(
  database: AppDatabase,
  task: TaskInfo,
  exchange: ExchangePort,
  market: MarketDataSource,
  signers: Map<number, WalletSigner>,
  now: () => number,
): TaskRunner {
  return new TaskRunner({
    db: database,
    taskId: task.taskId,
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
  });
}

function logsFor(
  database: AppDatabase,
  taskId: number,
): Array<Record<string, unknown>> {
  return database.raw
    .prepare("SELECT * FROM execution_logs WHERE task_id = ? ORDER BY id")
    .all(taskId) as Array<Record<string, unknown>>;
}

describe("TaskRunner reversal and lifecycle scenarios", () => {
  it("AC-08: closes the old side, syncs leverage/margin mode, then opens the flipped side", async () => {
    db = new AppDatabase(":memory:");
    let now = T0;
    const task = createTask(db, { name: "Wallet A", index: 10, leaderIndex: 90 });
    const signers = new Map([[task.walletId, task.signer]]);
    const exchange = new FakeExchange();
    exchange.setLeader(
      task.leader,
      { SOL: "-2" },
      { SOL: { leverage: 5, isCross: false } },
    );
    exchange.setPosition(task.signer.address, "SOL", "1");
    const market = new FakeMarket();
    market.setContext("SOL", { markPx: "100", midPx: "100", szDecimals: 2 });
    const runner = makeRunner(db, task, exchange, market, signers, () => now);
    runner.coinSets.reconcile(task.taskId, { SOL: "1" }, { SOL: "1" });

    const outcome = await runner.runReconcile({ triggerSource: "ws_fill" });
    expect(outcome).toMatchObject({
      status: "completed",
      submitted: 2,
      followed: ["SOL"],
    });

    expect(exchange.placeCalls).toHaveLength(2);
    expect(exchange.placeCalls[0]?.request).toMatchObject({
      coin: "SOL",
      side: "sell",
      qty: "1",
      reduceOnly: true,
    });
    expect(exchange.placeCalls[1]?.request).toMatchObject({
      coin: "SOL",
      side: "sell",
      qty: "2",
      reduceOnly: false,
    });
    expect(exchange.leverageCalls).toHaveLength(1);
    expect(exchange.leverageCalls[0]).toMatchObject({
      coin: "SOL",
      leverage: 5,
      isCross: false,
    });
    expect(exchange.timeline).toEqual([
      "place:reduce:SOL:sell:1",
      "leverage:SOL:5:isolated:0",
      "place:increase:SOL:sell:2",
    ]);
    expect(exchange.getPosition(task.signer.address, "SOL")).toBe("-2");

    const logs = logsFor(db, task.taskId);
    expect(logs).toHaveLength(2);
    expect(logs.map((log) => log.result)).toEqual(["filled", "filled"]);
    expect(logs.map((log) => log.order_qty)).toEqual(["1", "2"]);
    expect(logs[0]?.pos_before).toBe("1");
    expect(logs[1]?.pos_before).toBe("0");
    expect(logs[0]?.cloid).not.toBe(logs[1]?.cloid);
  });

  it("completes only the closing leg when the flipped target is below 10 USD", async () => {
    db = new AppDatabase(":memory:");
    let now = T0;
    const task = createTask(db, { name: "Wallet A", index: 11, leaderIndex: 91 });
    const signers = new Map([[task.walletId, task.signer]]);
    const exchange = new FakeExchange();
    exchange.setLeader(task.leader, { SOL: "-0.05" });
    exchange.setPosition(task.signer.address, "SOL", "1");
    const market = new FakeMarket();
    market.setContext("SOL", { markPx: "100", szDecimals: 2 });
    const runner = makeRunner(db, task, exchange, market, signers, () => now);
    runner.coinSets.reconcile(task.taskId, { SOL: "1" }, { SOL: "1" });

    const outcome = await runner.runReconcile({ triggerSource: "ws_fill" });
    expect(outcome).toMatchObject({ status: "completed", submitted: 1 });
    expect(exchange.placeCalls).toHaveLength(1);
    expect(exchange.placeCalls[0]?.request).toMatchObject({
      side: "sell",
      qty: "1",
      reduceOnly: true,
    });
    expect(exchange.getPosition(task.signer.address, "SOL")).toBeUndefined();

    const logs = logsFor(db, task.taskId);
    const skipped = logs.find((log) => log.result === "skipped");
    expect(skipped).toBeDefined();
    expect(skipped?.reason).toBe("below_min_notional");
    expect(skipped?.coin).toBe("SOL");
    expect(skipped?.side).toBe("sell");
    expect(logs.some((log) => log.result === "filled")).toBe(true);
  });

  it("AC-09: fully closes a below-minimum residual position and removes followed once both are zero", async () => {
    db = new AppDatabase(":memory:");
    let now = T0;
    const task = createTask(db, { name: "Wallet A", index: 12, leaderIndex: 92 });
    const signers = new Map([[task.walletId, task.signer]]);
    const exchange = new FakeExchange();
    exchange.setLeader(task.leader, { SOL: "0" });
    exchange.setPosition(task.signer.address, "SOL", "0.05");
    const market = new FakeMarket();
    market.setContext("SOL", { markPx: "100", szDecimals: 2 });
    const runner = makeRunner(db, task, exchange, market, signers, () => now);
    runner.coinSets.reconcile(task.taskId, { SOL: "1" }, { SOL: "0.05" });

    const first = await runner.runReconcile({ triggerSource: "ws_fill" });
    expect(first).toMatchObject({ status: "completed", submitted: 1 });
    expect(exchange.placeCalls).toHaveLength(1);
    expect(exchange.placeCalls[0]?.request).toMatchObject({
      coin: "SOL",
      side: "sell",
      qty: "0.05",
      reduceOnly: true,
    });
    expect(exchange.getPosition(task.signer.address, "SOL")).toBeUndefined();
    expect(logsFor(db, task.taskId)).toHaveLength(1);
    expect(logsFor(db, task.taskId)[0]?.result).toBe("filled");

    const second = await runner.runReconcile({ triggerSource: "timer" });
    expect(second).toMatchObject({
      status: "completed",
      submitted: 0,
      followed: [],
    });
    expect(runner.coinSets.getSets(task.taskId).followed).toEqual([]);
    expect(exchange.placeCalls).toHaveLength(1);
  });

  it("AC-12: repairs a manual partial close via timer reconcile", async () => {
    db = new AppDatabase(":memory:");
    let now = T0;
    const task = createTask(db, { name: "Wallet A", index: 13, leaderIndex: 93 });
    const signers = new Map([[task.walletId, task.signer]]);
    const exchange = new FakeExchange();
    exchange.setLeader(task.leader, { ETH: "-2" });
    exchange.setPosition(task.signer.address, "ETH", "-1");
    const market = new FakeMarket();
    market.setContext("ETH", { markPx: "100", szDecimals: 2 });
    const runner = makeRunner(db, task, exchange, market, signers, () => now);
    runner.coinSets.reconcile(task.taskId, { ETH: "-2" }, { ETH: "-1" });

    const outcome = await runner.runReconcile({ triggerSource: "timer" });
    expect(outcome).toMatchObject({ status: "completed", submitted: 1 });
    expect(exchange.placeCalls).toHaveLength(1);
    expect(exchange.placeCalls[0]?.request).toMatchObject({
      coin: "ETH",
      side: "sell",
      qty: "1",
      reduceOnly: false,
    });
    expect(exchange.getPosition(task.signer.address, "ETH")).toBe("-2");
    const logs = logsFor(db, task.taskId);
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatchObject({
      result: "filled",
      trigger_source: "timer",
      coin: "ETH",
    });
  });

  it("does not touch non-followed manual coins on the follower", async () => {
    db = new AppDatabase(":memory:");
    let now = T0;
    const task = createTask(db, { name: "Wallet A", index: 14, leaderIndex: 94 });
    const signers = new Map([[task.walletId, task.signer]]);
    const exchange = new FakeExchange();
    exchange.setLeader(task.leader, { BTC: "1" });
    exchange.setPosition(task.signer.address, "MANUAL", "5");
    const market = new FakeMarket();
    market.setContext("BTC", { markPx: "100", szDecimals: 2 });
    const runner = makeRunner(db, task, exchange, market, signers, () => now);
    runner.coinSets.reconcile(task.taskId, { BTC: "1" }, { MANUAL: "5" });

    const outcome = await runner.runReconcile({ triggerSource: "ws_fill" });
    expect(outcome).toMatchObject({
      status: "completed",
      followed: ["BTC"],
    });
    expect(exchange.placeCalls).toHaveLength(1);
    expect(exchange.placeCalls[0]?.request.coin).toBe("BTC");
    expect(exchange.getPosition(task.signer.address, "MANUAL")).toBe("5");
    expect(exchange.getPosition(task.signer.address, "BTC")).toBe("1");
    expect(market.calls).not.toContain("MANUAL");
    expect(logsFor(db, task.taskId).every((log) => log.coin === "BTC")).toBe(true);
  });
});

describe("TaskRunner failure safety and backoff", () => {
  it("aborts the round without closing when leader read fails or times out", async () => {
    db = new AppDatabase(":memory:");
    let now = T0;
    const task = createTask(db, { name: "Wallet A", index: 20, leaderIndex: 95 });
    const signers = new Map([[task.walletId, task.signer]]);
    const exchange = new FakeExchange();
    exchange.setLeader(task.leader, { BTC: "1" });
    exchange.setPosition(task.signer.address, "BTC", "1");
    exchange.setLeaderError(
      task.leader,
      new Error("Request timed out after 9000 ms"),
    );
    const market = new FakeMarket();
    market.setContext("BTC", { markPx: "100" });
    const runner = makeRunner(db, task, exchange, market, signers, () => now);
    runner.coinSets.reconcile(task.taskId, { BTC: "1" }, { BTC: "1" });

    const outcome = await runner.runReconcile({ triggerSource: "timer" });
    expect(outcome).toMatchObject({
      status: "aborted",
      submitted: 0,
      reason: "leader_fetch_failed",
    });
    expect(exchange.placeCalls).toHaveLength(0);
    expect(exchange.getPosition(task.signer.address, "BTC")).toBe("1");
    expect(runner.coinSets.getSets(task.taskId)).toEqual({
      locked: [],
      followed: ["BTC"],
    });
    const logs = logsFor(db, task.taskId);
    expect(logs).toHaveLength(1);
    expect(logs[0]?.result).toBe("skipped");
    expect(String(logs[0]?.reason)).toContain("leader_fetch_failed");
    expect(String(logs[0]?.reason)).toContain("Request timed out");
  });

  it("aborts the round when follower account read fails", async () => {
    db = new AppDatabase(":memory:");
    let now = T0;
    const task = createTask(db, { name: "Wallet A", index: 21, leaderIndex: 96 });
    const signers = new Map([[task.walletId, task.signer]]);
    const exchange = new FakeExchange();
    exchange.setLeader(task.leader, { BTC: "1" });
    exchange.setAccountError(task.signer.address, new Error("socket hang up"));
    const market = new FakeMarket();
    market.setContext("BTC", { markPx: "100" });
    const runner = makeRunner(db, task, exchange, market, signers, () => now);

    const outcome = await runner.runReconcile({ triggerSource: "timer" });
    expect(outcome).toMatchObject({
      status: "aborted",
      submitted: 0,
      reason: "follower_fetch_failed",
    });
    expect(exchange.placeCalls).toHaveLength(0);
    expect(exchange.leverageCalls).toHaveLength(0);
    const logs = logsFor(db, task.taskId);
    expect(logs).toHaveLength(1);
    expect(String(logs[0]?.reason)).toContain("follower_fetch_failed");
  });

  it("AC-18: backs off deterministic margin rejections, isolates wallets, and never blocks reducing orders", async () => {
    db = new AppDatabase(":memory:");
    let now = T0;
    const c = createTask(db, { name: "Wallet C", index: 30, leaderIndex: 80 });
    const a = createTask(db, { name: "Wallet A", index: 31, leaderIndex: 81 });
    const b = createTask(db, { name: "Wallet B", index: 32, leaderIndex: 82 });
    const signers = new Map<number, WalletSigner>([
      [c.walletId, c.signer],
      [a.walletId, a.signer],
      [b.walletId, b.signer],
    ]);
    const exchange = new FakeExchange();
    for (const task of [c, a, b]) {
      exchange.setLeader(task.leader, { BTC: "1" });
    }
    exchange.placeBehavior = ({ signer, request }) => {
      if (
        signer.address === c.signer.address &&
        request.coin === "BTC" &&
        !request.reduceOnly
      ) {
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
    market.setContext("BTC", { markPx: "100", szDecimals: 2 });
    const runnerC = makeRunner(db, c, exchange, market, signers, () => now);
    const runnerA = makeRunner(db, a, exchange, market, signers, () => now);
    const runnerB = makeRunner(db, b, exchange, market, signers, () => now);

    // C is rejected; raw error is visible and enters 30s backoff.
    const cFirst = await runnerC.runReconcile({ triggerSource: "ws_fill" });
    expect(cFirst).toMatchObject({ status: "completed", submitted: 1 });
    const key = backoffKey(c.walletId, "BTC");
    expect(runnerC.backoff.get(key)).toMatchObject({
      attempts: 1,
      nextRetryAt: T0 + 30_000,
      failureKind: "api",
      lastError: "Insufficient margin",
    });
    const cLogsFirst = logsFor(db, c.taskId);
    expect(cLogsFirst).toHaveLength(1);
    expect(cLogsFirst[0]).toMatchObject({
      result: "failed",
      reason: "Insufficient margin",
    });

    // A and B are unaffected and fill.
    await runnerA.runReconcile({ triggerSource: "ws_fill" });
    await runnerB.runReconcile({ triggerSource: "ws_fill" });
    expect(exchange.getPosition(a.signer.address, "BTC")).toBe("1");
    expect(exchange.getPosition(b.signer.address, "BTC")).toBe("1");
    expect(logsFor(db, a.taskId)[0]).toMatchObject({ result: "filled" });
    expect(logsFor(db, b.taskId)[0]).toMatchObject({ result: "filled" });

    // Inside the backoff window C performs no new order and logs a skip.
    now = T0 + 1_000;
    const cBlocked = await runnerC.runReconcile({ triggerSource: "timer" });
    expect(cBlocked).toMatchObject({ status: "completed", submitted: 0 });
    expect(
      exchange.placeCalls.filter((call) => call.signer.address === c.signer.address),
    ).toHaveLength(1);
    expect(logsFor(db, c.taskId).at(-1)).toMatchObject({
      result: "skipped",
      reason: "backoff_active",
    });

    // At the retry deadline C tries again, fails, and backs off progressively to 60s.
    now = T0 + 30_000;
    await runnerC.runReconcile({ triggerSource: "timer" });
    expect(
      exchange.placeCalls.filter((call) => call.signer.address === c.signer.address),
    ).toHaveLength(2);
    expect(runnerC.backoff.get(key)).toMatchObject({
      attempts: 2,
      nextRetryAt: now + 60_000,
    });

    // Reducing orders bypass the active backoff completely.
    expect(runnerC.backoff.isBlocked(key)).toBe(true);
    exchange.setPosition(c.signer.address, "BTC", "0.5");
    exchange.setLeader(c.leader, { BTC: "0" });
    const cReduce = await runnerC.runReconcile({ triggerSource: "ws_fill" });
    expect(cReduce).toMatchObject({ status: "completed", submitted: 1 });
    const cPlaces = exchange.placeCalls.filter(
      (call) => call.signer.address === c.signer.address,
    );
    expect(cPlaces).toHaveLength(3);
    expect(cPlaces.at(-1)?.request).toMatchObject({
      coin: "BTC",
      side: "sell",
      qty: "0.5",
      reduceOnly: true,
    });
    expect(exchange.getPosition(c.signer.address, "BTC")).toBeUndefined();

    // A continues to work after C's failures.
    exchange.setLeader(a.leader, { BTC: "2" });
    await runnerA.runReconcile({ triggerSource: "ws_fill" });
    expect(exchange.getPosition(a.signer.address, "BTC")).toBe("2");
  });

  it("retries leverage update once on margin-mode conflict and aborts only that open on persistent failure", async () => {
    db = new AppDatabase(":memory:");
    let now = T0;
    const task = createTask(db, { name: "Wallet A", index: 33, leaderIndex: 83 });
    const signers = new Map([[task.walletId, task.signer]]);
    const exchange = new FakeExchange();
    exchange.setLeader(
      task.leader,
      { BTC: "1" },
      { BTC: { leverage: 40, isCross: true } },
    );
    let attempts = 0;
    exchange.updateLeverageBehavior = () => {
      attempts += 1;
      if (attempts === 1) {
        throw new Error("Cannot switch margin mode with open orders");
      }
    };
    const market = new FakeMarket();
    market.setContext("BTC", { markPx: "100", szDecimals: 2, maxLeverage: 20 });
    const runner = makeRunner(db, task, exchange, market, signers, () => now);

    const outcome = await runner.runReconcile({ triggerSource: "ws_fill" });
    expect(outcome).toMatchObject({ status: "completed", submitted: 1 });
    // min(leader 40, task 10, market 20) = 10
    expect(exchange.leverageCalls).toHaveLength(2);
    expect(exchange.leverageCalls[0]).toMatchObject({ leverage: 10, isCross: true });
    expect(exchange.leverageCalls[1]).toMatchObject({ leverage: 10, isCross: true });
    expect(exchange.placeCalls).toHaveLength(1);
    expect(logsFor(db, task.taskId)[0]).toMatchObject({ result: "filled" });

    // Persistent failure: no order is submitted and the skip is logged.
    db.close();
    db = new AppDatabase(":memory:");
    const task2 = createTask(db, { name: "Wallet B", index: 34, leaderIndex: 84 });
    const signers2 = new Map([[task2.walletId, task2.signer]]);
    const exchange2 = new FakeExchange();
    exchange2.setLeader(
      task2.leader,
      { BTC: "1" },
      { BTC: { leverage: 5, isCross: false } },
    );
    exchange2.updateLeverageBehavior = () => {
      throw new Error("margin locked by manual order");
    };
    const runner2 = makeRunner(db, task2, exchange2, market, signers2, () => now);
    const outcome2 = await runner2.runReconcile({ triggerSource: "ws_fill" });
    expect(outcome2).toMatchObject({ status: "completed", submitted: 0 });
    expect(exchange2.placeCalls).toHaveLength(0);
    expect(exchange2.leverageCalls).toHaveLength(2);
    const logs2 = logsFor(db, task2.taskId);
    expect(logs2).toHaveLength(1);
    expect(logs2[0]).toMatchObject({ result: "skipped" });
    expect(String(logs2[0]?.reason)).toContain("leverage_sync_failed");
  });
});
