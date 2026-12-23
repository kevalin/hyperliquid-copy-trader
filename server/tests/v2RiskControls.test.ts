import { Decimal } from "decimal.js";
import { afterEach, describe, expect, it } from "vitest";

import { AppDatabase } from "../src/db/index.js";
import {
  TaskRunner,
  type MarketDataSource,
  type TaskRunnerDeps,
} from "../src/engine/taskRunner.js";
import { TaskLifecycleService } from "../src/engine/taskLifecycle.js";
import {
  AlertNotifier,
  type AlertEvent,
} from "../src/alerts/alertNotifier.js";
import { PriceReferenceStore } from "../src/engine/priceReferenceStore.js";
import type {
  AccountState,
  Address,
  ExchangePort,
  LeaderPositionSnapshot,
  OrderRequest,
  OrderResult,
  WalletSigner,
} from "../src/exchange/types.js";

const T0 = 1_700_000_000_000;
const KEY = "0x0000000000000000000000000000000000000000000000000000000000000001" as `0x${string}`;
const WALLET = "0x0000000000000000000000000000000000000001" as Address;
const LEADER = "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" as Address;

interface FakeAccount {
  equity: string;
  positions: Map<string, string>;
  positionValues: Map<string, string>;
}

export class RiskFakeExchange {
  readonly placeCalls: Array<{ request: OrderRequest; signer: WalletSigner }> = [];
  readonly leverageCalls: Array<{ coin: string; leverage: number; isCross: boolean }> = [];
  leaderSnapshot: LeaderPositionSnapshot = {
    time: T0,
    positions: {},
    leverages: {},
    accountValue: "100000",
    entryPrices: {},
  };
  readonly accounts = new Map<string, FakeAccount>();
  placeBehavior:
    | ((request: OrderRequest) => OrderResult | null | undefined)
    | undefined;

  setAccount(
    address: string,
    equity: string,
    positions: Record<string, string> = {},
    positionValues: Record<string, string> = {},
  ): void {
    this.accounts.set(address.toLowerCase(), {
      equity,
      positions: new Map(
        Object.entries(positions).map(([coin, szi]) => [coin, String(szi)]),
      ),
      positionValues: new Map(
        Object.entries(positionValues).map(([coin, value]) => [coin, String(value)]),
      ),
    });
  }

  account(address: string): FakeAccount {
    const key = address.toLowerCase();
    let account = this.accounts.get(key);
    if (!account) {
      account = {
        equity: "100000",
        positions: new Map(),
        positionValues: new Map(),
      };
      this.accounts.set(key, account);
    }
    return account;
  }

  async verifyWalletRole(): Promise<never> {
    throw new Error("not used");
  }

  async getLeaderPositions(): Promise<LeaderPositionSnapshot> {
    return this.leaderSnapshot;
  }

  async getAccountState(addressValue: string): Promise<AccountState> {
    const account = this.account(addressValue);
    return {
      time: T0,
      accountValue: account.equity,
      withdrawable: account.equity,
      totalMarginUsed: "0",
      positions: [...account.positions.entries()].map(([coin, szi]) => ({
        coin,
        szi,
        entryPx: "100",
        leverageType: "cross" as const,
        leverage: 5,
        liquidationPx: null,
        marginUsed: "0",
        positionValue:
          account.positionValues.get(coin) ??
          new Decimal(szi).abs().times(100).toString(),
        unrealizedPnl: "0",
        returnOnEquity: "0",
      })),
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
  async updateLeverage(
    _signer: WalletSigner,
    coin: string,
    leverage: number,
    isCross: boolean,
  ): Promise<void> {
    this.leverageCalls.push({ coin, leverage, isCross });
  }

  async placeIocOrder(
    signer: WalletSigner,
    request: OrderRequest,
  ): Promise<OrderResult> {
    this.placeCalls.push({ signer, request });
    const override = this.placeBehavior?.(request);
    if (override) {
      return override;
    }
    const account = this.account(signer.address);
    const current = new Decimal(account.positions.get(request.coin) ?? "0");
    const delta = new Decimal(request.qty).times(
      request.side === "buy" ? 1 : -1,
    );
    const next = current.plus(delta);
    if (next.isZero()) {
      account.positions.delete(request.coin);
    } else {
      account.positions.set(request.coin, next.toString());
    }
    return {
      status: "filled",
      orderId: 1,
      filledQty: request.qty,
      avgPx: request.limitPx,
      error: null,
      failureKind: null,
    };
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
}

export class RiskFakeMarket implements MarketDataSource {
  private readonly contexts = new Map<
    string,
    {
      meta: { coin: string; szDecimals: number; maxLeverage: number; isDelisted: boolean };
      markPx: string;
      midPx: string;
    }
  >();

  set(coin: string, markPx = "100", midPx = markPx): void {
    this.contexts.set(coin, {
      meta: {
        coin,
        szDecimals: 3,
        maxLeverage: 20,
        isDelisted: false,
      },
      markPx,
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

export interface HarnessOptions {
  readonly sizingMode?: "fixed_ratio" | "equity_ratio";
  readonly ratio?: string;
  readonly maxTotalNotionalUsd?: string | null;
  readonly coinWhitelist?: string[] | null;
  readonly coinBlacklist?: string[] | null;
  readonly maxPriceDriftPct?: string | null;
  readonly maxDrawdownPct?: string | null;
  readonly leader?: Partial<LeaderPositionSnapshot>;
  readonly account?: {
    readonly equity?: string;
    readonly positions?: Record<string, string>;
    readonly positionValues?: Record<string, string>;
  };
  readonly markets?: Record<string, { markPx?: string; midPx?: string }>;
  readonly priceReference?: PriceReferenceStore;
  readonly alerts?: AlertNotifier;
  readonly now?: () => number;
  readonly deviationAlertMs?: number;
  readonly onBreakerTriggered?: TaskRunnerDeps["onBreakerTriggered"];
}

const databases: AppDatabase[] = [];
afterEach(() => {
  for (const db of databases.splice(0)) {
    db.close();
  }
});

export function setupRiskHarness(options: HarnessOptions = {}) {
  const db = new AppDatabase(":memory:");
  databases.push(db);
  db.raw
    .prepare(
      `INSERT INTO wallets
       (id, name, address, is_subaccount, encrypted_private_key, iv, auth_tag, created_at, updated_at)
       VALUES (1, 'Follower', ?, 0, 'x', 'y', 'z', ?, ?)`,
    )
    .run(WALLET, T0, T0);
  db.raw
    .prepare(
      `INSERT INTO copy_tasks
       (id, wallet_id, leader_address, mode, ratio, max_notional_usd,
        max_leverage, max_slippage, sizing_mode, max_total_notional_usd,
        coin_whitelist, coin_blacklist, max_price_drift_pct, max_drawdown_pct,
        status, created_at, updated_at)
       VALUES (1, 1, ?, 'sync', ?, '1000000', 10, '0.01', ?, ?, ?, ?, ?, ?,
               'running', ?, ?)`,
    )
    .run(
      LEADER,
      options.ratio ?? "1",
      options.sizingMode ?? "fixed_ratio",
      options.maxTotalNotionalUsd ?? null,
      options.coinWhitelist ? JSON.stringify(options.coinWhitelist) : null,
      options.coinBlacklist ? JSON.stringify(options.coinBlacklist) : null,
      options.maxPriceDriftPct ?? null,
      options.maxDrawdownPct ?? null,
      T0,
      T0,
    );
  const exchange = new RiskFakeExchange();
  const market = new RiskFakeMarket();
  for (const [coin, ctx] of Object.entries(options.markets ?? { BTC: {}, ETH: {}, SOL: {} })) {
    market.set(
      coin,
      ctx.markPx ?? (coin === "BTC" ? "100" : coin === "ETH" ? "50" : "10"),
      ctx.midPx ?? ctx.markPx,
    );
  }
  exchange.leaderSnapshot = {
    time: T0,
    positions: options.leader?.positions ?? {},
    leverages: options.leader?.leverages ?? {},
    accountValue: options.leader?.accountValue ?? "100000",
    entryPrices: options.leader?.entryPrices ?? {},
  };
  exchange.setAccount(
    WALLET,
    options.account?.equity ?? "100000",
    options.account?.positions ?? {},
    options.account?.positionValues ?? {},
  );
  const runner = new TaskRunner({
    db,
    taskId: 1,
    exchange: exchange as unknown as ExchangePort,
    market,
    signerForWallet: async () => ({
      address: WALLET,
      privateKey: KEY,
      isSubaccount: false,
      vaultAddress: null,
    }),
    now: options.now ?? (() => T0),
    sleep: async () => undefined,
    settlePollMs: 1,
    settleTimeoutMs: 30,
    priceReference: options.priceReference,
    alerts: options.alerts,
    deviationAlertMs: options.deviationAlertMs,
    onBreakerTriggered: options.onBreakerTriggered,
  });
  return { db, exchange, market, runner };
}

export function setupLifecycleHarness(options: {
  readonly maxDrawdownPct?: string | null;
  readonly peakEquityUsd?: string | null;
  readonly accountEquity?: string;
  readonly accountPositions?: Record<string, string>;
  readonly followed?: string[];
  readonly placeRejected?: boolean;
  readonly alerts?: AlertNotifier;
} = {}) {
  const db = new AppDatabase(":memory:");
  databases.push(db);
  db.raw
    .prepare(
      `INSERT INTO wallets
       (id, name, address, is_subaccount, encrypted_private_key, iv, auth_tag, created_at, updated_at)
       VALUES (1, 'Follower', ?, 0, 'x', 'y', 'z', ?, ?)`,
    )
    .run(WALLET, T0, T0);
  db.raw
    .prepare(
      `INSERT INTO copy_tasks
       (id, wallet_id, leader_address, mode, ratio, max_notional_usd,
        max_leverage, max_slippage, max_drawdown_pct, peak_equity_usd,
        status, created_at, updated_at)
       VALUES (1, 1, ?, 'sync', '1', '1000000', 10, '0.01', ?, ?, 'running', ?, ?)`,
    )
    .run(
      LEADER,
      options.maxDrawdownPct ?? null,
      options.peakEquityUsd ?? null,
      T0,
      T0,
    );
  for (const coin of options.followed ?? []) {
    db.raw
      .prepare(
        "INSERT INTO followed_coins (task_id, coin, added_at) VALUES (1, ?, ?)",
      )
      .run(coin, T0);
  }
  const exchange = new RiskFakeExchange();
  const market = new RiskFakeMarket();
  market.set("BTC", "100");
  market.set("ETH", "50");
  exchange.leaderSnapshot = {
    time: T0,
    positions: {},
    leverages: {},
    accountValue: "100000",
    entryPrices: {},
  };
  exchange.setAccount(
    WALLET,
    options.accountEquity ?? "10000",
    options.accountPositions ?? {},
  );
  if (options.placeRejected) {
    exchange.placeBehavior = () => ({
      status: "rejected",
      orderId: null,
      filledQty: "",
      avgPx: null,
      error: "Insufficient margin to place order",
      failureKind: "api",
    });
  }
  const lifecycle = new TaskLifecycleService({
    db,
    exchange: exchange as unknown as ExchangePort,
    market,
    signerForWallet: async () => ({
      address: WALLET,
      privateKey: KEY,
      isSubaccount: false,
      vaultAddress: null,
    }),
    now: () => T0,
    sleep: async () => undefined,
    settlePollMs: 1,
    settleTimeoutMs: 30,
    retryDelayMs: 0,
    alerts: options.alerts,
  });
  return { db, exchange, market, lifecycle };
}

async function waitForStatus(
  db: AppDatabase,
  expected: string,
  attempts = 50,
): Promise<string> {
  let status = "";
  for (let i = 0; i < attempts; i += 1) {
    const row = db.raw
      .prepare("SELECT status FROM copy_tasks WHERE id = 1")
      .get() as { status?: string } | undefined;
    status = row?.status ?? "";
    if (status === expected) {
      return status;
    }
    await new Promise((resolve) => setTimeout(resolve, 2));
  }
  return status;
}

describe("V2 coin filtering", () => {
  it("allows only whitelisted coins and logs filtered legs", async () => {
    const { db, exchange, runner } = setupRiskHarness({
      coinWhitelist: ["BTC"],
      leader: { positions: { BTC: "1", SOL: "2" } },
    });
    const outcome = await runner.runReconcile({ triggerSource: "timer" });
    expect(outcome).toMatchObject({ status: "completed", submitted: 1 });
    expect(exchange.placeCalls.map((call) => call.request.coin)).toEqual(["BTC"]);
    const logs = db.raw
      .prepare("SELECT coin, result, reason FROM execution_logs WHERE coin = 'SOL'")
      .all() as Array<{ coin: string; result: string; reason: string }>;
    expect(logs).toContainEqual({
      coin: "SOL",
      result: "skipped",
      reason: "coin_filtered",
    });
    expect(exchange.account(WALLET).positions.has("SOL")).toBe(false);
  });

  it("lets the blacklist override the whitelist", async () => {
    const { db, exchange, runner } = setupRiskHarness({
      coinWhitelist: ["BTC", "ETH"],
      coinBlacklist: ["ETH"],
      leader: { positions: { ETH: "2" } },
    });
    const outcome = await runner.runReconcile({ triggerSource: "timer" });
    expect(outcome).toMatchObject({ status: "completed", submitted: 0 });
    expect(exchange.placeCalls).toHaveLength(0);
    expect(
      db.raw
        .prepare("SELECT reason FROM execution_logs WHERE coin = 'ETH'")
        .all(),
    ).toContainEqual({ reason: "coin_filtered" });
  });

  it("still allows risk-reducing orders on filtered coins", async () => {
    const { exchange, runner } = setupRiskHarness({
      coinBlacklist: ["ETH"],
      leader: { positions: { ETH: "1" } },
      account: { positions: { ETH: "2" } },
    });
    const outcome = await runner.runReconcile({ triggerSource: "timer" });
    expect(outcome).toMatchObject({ status: "completed", submitted: 1 });
    expect(exchange.placeCalls).toHaveLength(1);
    expect(exchange.placeCalls[0]?.request).toMatchObject({
      coin: "ETH",
      side: "sell",
      qty: "1",
      reduceOnly: true,
    });
    expect(exchange.account(WALLET).positions.get("ETH")).toBe("1");
  });

  it("blocks adds on filtered coins and honors hot config updates", async () => {
    const { db, exchange, runner } = setupRiskHarness({
      coinBlacklist: ["ETH"],
      leader: { positions: { ETH: "2" } },
      account: { positions: { ETH: "1" } },
    });
    await runner.runReconcile({ triggerSource: "timer" });
    expect(exchange.placeCalls).toHaveLength(0);
    expect(
      db.raw
        .prepare("SELECT reason FROM execution_logs WHERE coin = 'ETH' ORDER BY id DESC LIMIT 1")
        .get(),
    ).toEqual({ reason: "coin_filtered" });

    db.raw
      .prepare("UPDATE copy_tasks SET coin_blacklist = NULL WHERE id = 1")
      .run();
    await runner.runReconcile({ triggerSource: "param_change" });
    expect(exchange.placeCalls).toHaveLength(1);
    expect(exchange.placeCalls[0]?.request).toMatchObject({
      coin: "ETH",
      side: "buy",
      qty: "1",
      reduceOnly: false,
    });
  });
});

describe("V2 total notional cap", () => {
  it("blocks increases that would exceed the total notional cap", async () => {
    const { db, exchange, runner } = setupRiskHarness({
      maxTotalNotionalUsd: "1000",
      leader: { positions: { BTC: "9", ETH: "2" } },
      account: { positions: { BTC: "9" } },
      markets: { BTC: { markPx: "100" }, ETH: { markPx: "100" } },
    });
    const outcome = await runner.runReconcile({ triggerSource: "timer" });
    expect(outcome).toMatchObject({ status: "completed", submitted: 0 });
    expect(exchange.placeCalls).toHaveLength(0);
    expect(
      db.raw
        .prepare("SELECT coin, reason FROM execution_logs ORDER BY id DESC LIMIT 1")
        .get(),
    ).toEqual({ coin: "ETH", reason: "max_total_notional" });
  });

  it("allows an increase once an earlier reduction frees capacity", async () => {
    const { db, exchange, runner } = setupRiskHarness({
      maxTotalNotionalUsd: "1000",
      leader: { positions: { BTC: "6", ETH: "2" } },
      account: { positions: { BTC: "9" } },
    });
    const outcome = await runner.runReconcile({ triggerSource: "timer" });
    expect(outcome).toMatchObject({ status: "completed", submitted: 2 });
    expect(exchange.placeCalls.map((call) => call.request)).toMatchObject([
      { coin: "BTC", side: "sell", qty: "3", reduceOnly: true },
      { coin: "ETH", side: "buy", qty: "2", reduceOnly: false },
    ]);
    expect(exchange.account(WALLET).positions.get("BTC")).toBe("6");
    expect(exchange.account(WALLET).positions.get("ETH")).toBe("2");
    expect(
      db.raw
        .prepare("SELECT reason FROM execution_logs WHERE result = 'skipped'")
        .all(),
    ).toEqual([]);
  });

  it("never blocks risk-reducing orders when already above the cap", async () => {
    const { exchange, runner } = setupRiskHarness({
      maxTotalNotionalUsd: "1000",
      leader: { positions: { BTC: "6" } },
      account: { positions: { BTC: "12" } },
    });
    const outcome = await runner.runReconcile({ triggerSource: "timer" });
    expect(outcome).toMatchObject({ status: "completed", submitted: 1 });
    expect(exchange.placeCalls[0]?.request).toMatchObject({
      coin: "BTC",
      side: "sell",
      qty: "6",
      reduceOnly: true,
    });
  });

  it("conservatively blocks increases when an existing position cannot be valued", async () => {
    const { db, exchange, runner } = setupRiskHarness({
      maxTotalNotionalUsd: "1000",
      leader: { positions: { ETH: "1" } },
      account: { positions: { UNKNOWN: "2" } },
    });
    const outcome = await runner.runReconcile({ triggerSource: "timer" });
    expect(outcome).toMatchObject({ status: "completed", submitted: 0 });
    expect(exchange.placeCalls).toHaveLength(0);
    expect(
      db.raw
        .prepare("SELECT reason FROM execution_logs WHERE coin = 'ETH'")
        .all(),
    ).toContainEqual({ reason: "max_total_notional_unknown" });
  });
});

describe("V2 anti-chase price drift guard", () => {
  it("stores normalized reference prices and rejects invalid values", () => {
    const store = new PriceReferenceStore({ now: () => T0 });
    expect(store.record(LEADER, "eth", "100.50", { side: "buy", time: T0 })).toBe(true);
    expect(store.get(LEADER.toUpperCase().replace("0X", "0x"), "ETH")).toEqual({
      price: "100.5",
      side: "buy",
      time: T0,
    });
    expect(store.getPrice(LEADER, "ETH")).toBe("100.5");
    expect(store.record(LEADER, "ETH", "0")).toBe(false);
    expect(store.record(LEADER, "ETH", "not-a-price")).toBe(false);
    expect(store.getPrice(LEADER, "ETH")).toBe("100.5");
    expect(store.size).toBe(1);
    store.clear();
    expect(store.getPrice(LEADER, "ETH")).toBeNull();
  });

  it("blocks an adverse buy above the threshold and allows the exact boundary", async () => {
    const store = new PriceReferenceStore();
    store.record(LEADER, "ETH", "100", { side: "buy", time: T0 });
    const blocked = setupRiskHarness({
      maxPriceDriftPct: "0.01",
      leader: { positions: { ETH: "1" } },
      markets: { ETH: { markPx: "102", midPx: "102" } },
      priceReference: store,
    });
    const result = await blocked.runner.runReconcile({ triggerSource: "ws_fill" });
    expect(result).toMatchObject({ status: "completed", submitted: 0 });
    expect(blocked.exchange.placeCalls).toHaveLength(0);
    expect(
      blocked.db.raw
        .prepare("SELECT coin, reason FROM execution_logs ORDER BY id DESC LIMIT 1")
        .get(),
    ).toEqual({ coin: "ETH", reason: "price_drift_exceeded" });

    const boundary = setupRiskHarness({
      maxPriceDriftPct: "0.01",
      leader: { positions: { ETH: "1" } },
      markets: { ETH: { markPx: "101", midPx: "101" } },
      priceReference: store,
    });
    const allowed = await boundary.runner.runReconcile({ triggerSource: "ws_fill" });
    expect(allowed).toMatchObject({ status: "completed", submitted: 1 });
    expect(boundary.exchange.placeCalls[0]?.request).toMatchObject({
      coin: "ETH",
      side: "buy",
    });
  });

  it("blocks an adverse sell and exempts reductions", async () => {
    const store = new PriceReferenceStore();
    store.record(LEADER, "ETH", "100", { side: "sell", time: T0 });
    const blocked = setupRiskHarness({
      maxPriceDriftPct: "0.01",
      leader: { positions: { ETH: "-1" } },
      markets: { ETH: { markPx: "98", midPx: "98" } },
      priceReference: store,
    });
    const result = await blocked.runner.runReconcile({ triggerSource: "ws_fill" });
    expect(result).toMatchObject({ status: "completed", submitted: 0 });
    expect(
      blocked.db.raw
        .prepare("SELECT reason FROM execution_logs ORDER BY id DESC LIMIT 1")
        .get(),
    ).toEqual({ reason: "price_drift_exceeded" });

    const reduction = setupRiskHarness({
      maxPriceDriftPct: "0.01",
      leader: { positions: { ETH: "1" } },
      account: { positions: { ETH: "2" } },
      markets: { ETH: { markPx: "80", midPx: "80" } },
      priceReference: store,
    });
    const reduced = await reduction.runner.runReconcile({ triggerSource: "ws_fill" });
    expect(reduced).toMatchObject({ status: "completed", submitted: 1 });
    expect(reduction.exchange.placeCalls[0]?.request).toMatchObject({
      coin: "ETH",
      side: "sell",
      qty: "1",
      reduceOnly: true,
    });
  });

  it("falls back to leader entry price and allows trading with no reference", async () => {
    const fallback = setupRiskHarness({
      maxPriceDriftPct: "0.01",
      leader: {
        positions: { ETH: "1" },
        entryPrices: { ETH: "100" },
      },
      markets: { ETH: { markPx: "105", midPx: "105" } },
    });
    const blocked = await fallback.runner.runReconcile({ triggerSource: "timer" });
    expect(blocked).toMatchObject({ status: "completed", submitted: 0 });
    expect(
      fallback.db.raw
        .prepare("SELECT reason FROM execution_logs ORDER BY id DESC LIMIT 1")
        .get(),
    ).toEqual({ reason: "price_drift_exceeded" });

    const noReference = setupRiskHarness({
      maxPriceDriftPct: "0.01",
      leader: { positions: { ETH: "1" } },
      markets: { ETH: { markPx: "150", midPx: "150" } },
    });
    const allowed = await noReference.runner.runReconcile({ triggerSource: "timer" });
    expect(allowed).toMatchObject({ status: "completed", submitted: 1 });
  });
});

describe("V2 drawdown circuit breaker", () => {
  it("initializes, raises and preserves the equity high-water mark", async () => {
    const { db, exchange, runner } = setupRiskHarness({
      maxDrawdownPct: "0.15",
      account: { equity: "10000" },
    });
    const peak = () =>
      (
        db.raw
          .prepare("SELECT peak_equity_usd FROM copy_tasks WHERE id = 1")
          .get() as { peak_equity_usd: string | null }
      ).peak_equity_usd;

    await runner.runReconcile({ triggerSource: "timer" });
    expect(peak()).toBe("10000");

    exchange.setAccount(WALLET, "12000");
    await runner.runReconcile({ triggerSource: "timer" });
    expect(peak()).toBe("12000");

    exchange.setAccount(WALLET, "10300");
    const outcome = await runner.runReconcile({ triggerSource: "timer" });
    expect(outcome).toMatchObject({ status: "completed" });
    expect(peak()).toBe("12000");

    exchange.setAccount(WALLET, "10200");
    const boundary = await runner.runReconcile({ triggerSource: "timer" });
    expect(boundary).toMatchObject({
      status: "aborted",
      reason: "max_drawdown_breaker",
      riskBreaker: true,
    });
    expect(peak()).toBe("12000");
  });

  it("aborts the round, audits and notifies on threshold breach", async () => {
    const calls: Array<{
      taskId: number;
      reason: string;
      details?: Record<string, string>;
    }> = [];
    const { db, exchange, runner } = setupRiskHarness({
      maxDrawdownPct: "0.15",
      leader: { positions: { ETH: "1" } },
      account: { equity: "8400" },
      onBreakerTriggered: (taskId, reason, details) => {
        calls.push({ taskId, reason, details });
      },
    });
    db.raw
      .prepare("UPDATE copy_tasks SET peak_equity_usd = '10000' WHERE id = 1")
      .run();
    const outcome = await runner.runReconcile({ triggerSource: "timer" });
    expect(outcome).toMatchObject({
      status: "aborted",
      submitted: 0,
      reason: "max_drawdown_breaker",
      riskBreaker: true,
    });
    expect(exchange.placeCalls).toHaveLength(0);
    expect(calls).toEqual([
      {
        taskId: 1,
        reason: "max_drawdown_breaker",
        details: {
          peakEquityUsd: "10000",
          currentEquityUsd: "8400",
          drawdownPct: "0.16",
        },
      },
    ]);
    expect(
      db.raw
        .prepare(
          "SELECT trigger_source, coin, result, reason FROM execution_logs ORDER BY id DESC LIMIT 1",
        )
        .get(),
    ).toEqual({
      trigger_source: "risk_breaker",
      coin: "*",
      result: "skipped",
      reason: "max_drawdown_breaker",
    });
  });

  it("auto stops and closes followed positions through lifecycle", async () => {
    const { db, exchange, lifecycle } = setupLifecycleHarness({
      maxDrawdownPct: "0.15",
      peakEquityUsd: "10000",
      accountEquity: "8400",
      accountPositions: { BTC: "1" },
      followed: ["BTC"],
    });
    const outcome = await lifecycle.reconcile(1, { triggerSource: "timer" });
    expect(outcome).toMatchObject({
      status: "aborted",
      reason: "max_drawdown_breaker",
      riskBreaker: true,
    });
    expect(await waitForStatus(db, "stopped")).toBe("stopped");
    expect(exchange.placeCalls).toHaveLength(1);
    expect(exchange.placeCalls[0]?.request).toMatchObject({
      coin: "BTC",
      side: "sell",
      qty: "1",
      reduceOnly: true,
    });
    const row = db.raw
      .prepare(
        "SELECT status, close_error, peak_equity_usd FROM copy_tasks WHERE id = 1",
      )
      .get() as {
      status: string;
      close_error: string | null;
      peak_equity_usd: string | null;
    };
    expect(row).toEqual({
      status: "stopped",
      close_error: null,
      peak_equity_usd: null,
    });
  });

  it("keeps closing state and peak when breaker-triggered close fails", async () => {
    const { db, exchange, lifecycle } = setupLifecycleHarness({
      maxDrawdownPct: "0.15",
      peakEquityUsd: "10000",
      accountEquity: "8400",
      accountPositions: { BTC: "1" },
      followed: ["BTC"],
      placeRejected: true,
    });
    const outcome = await lifecycle.reconcile(1, { triggerSource: "timer" });
    expect(outcome).toMatchObject({ status: "aborted", riskBreaker: true });
    expect(await waitForStatus(db, "closing")).toBe("closing");
    // Give the asynchronous stop flow time to finish its retries.
    await new Promise((resolve) => setTimeout(resolve, 20));
    const row = db.raw
      .prepare(
        "SELECT status, close_error, peak_equity_usd FROM copy_tasks WHERE id = 1",
      )
      .get() as {
      status: string;
      close_error: string | null;
      peak_equity_usd: string | null;
    };
    expect(row.status).toBe("closing");
    expect(row.close_error).toMatch(/Insufficient margin/);
    expect(row.peak_equity_usd).toBe("10000");
    expect(exchange.placeCalls.length).toBeGreaterThanOrEqual(1);
  });

  it("keeps peak across pause/resume and resets it on stop and start", async () => {
    const { db, lifecycle } = setupLifecycleHarness({
      maxDrawdownPct: "0.15",
      peakEquityUsd: "10000",
      accountEquity: "9000",
    });
    const peak = () =>
      (
        db.raw
          .prepare("SELECT peak_equity_usd FROM copy_tasks WHERE id = 1")
          .get() as { peak_equity_usd: string | null }
      ).peak_equity_usd;

    await lifecycle.pause(1);
    expect(peak()).toBe("10000");
    await lifecycle.resume(1);
    expect(peak()).toBe("10000");

    await lifecycle.stop(1, { closePositions: false });
    expect(peak()).toBeNull();

    db.raw
      .prepare("UPDATE copy_tasks SET peak_equity_usd = '12000' WHERE id = 1")
      .run();
    await lifecycle.start(1);
    expect(peak()).toBe("9000");
  });
});

function captureAlerts(): {
  alerts: AlertNotifier;
  events: AlertEvent[];
} {
  const events: AlertEvent[] = [];
  const alerts = {
    async notify(event: AlertEvent) {
      events.push(event);
    },
  } as unknown as AlertNotifier;
  return { alerts, events };
}

describe("V2 key event alerts", () => {
  it("emits order_rejected only for auth/api failures", async () => {
    const { alerts, events } = captureAlerts();
    const { exchange, runner } = setupRiskHarness({
      leader: { positions: { ETH: "1" } },
      alerts,
    });
    exchange.placeBehavior = () => ({
      status: "rejected",
      orderId: null,
      filledQty: "",
      avgPx: null,
      error: "Insufficient margin",
      failureKind: "api",
    });
    await runner.runReconcile({ triggerSource: "timer" });
    const rejected = events.filter((event) =>
      event.key.startsWith("order_rejected:"),
    );
    expect(rejected).toHaveLength(1);
    expect(rejected[0]).toMatchObject({
      key: "order_rejected:1:ETH:api",
      severity: "error",
      details: {
        taskId: 1,
        coin: "ETH",
        side: "buy",
        failureKind: "api",
        reason: "Insufficient margin",
      },
    });

    events.length = 0;
    exchange.placeBehavior = () => ({
      status: "rejected",
      orderId: null,
      filledQty: "",
      avgPx: null,
      error: "transport down",
      failureKind: "transport",
    });
    await runner.runReconcile({
      triggerSource: "timer",
      bypassBackoff: true,
    });
    expect(
      events.filter((event) => event.key.startsWith("order_rejected:")),
    ).toHaveLength(0);
  });

  it("emits an alert for the drawdown breaker with numeric details", async () => {
    const { alerts, events } = captureAlerts();
    const { db, runner } = setupRiskHarness({
      maxDrawdownPct: "0.15",
      account: { equity: "8400" },
      alerts,
    });
    db.raw
      .prepare("UPDATE copy_tasks SET peak_equity_usd = '10000' WHERE id = 1")
      .run();
    await runner.runReconcile({ triggerSource: "timer" });
    expect(events).toContainEqual(
      expect.objectContaining({
        key: "max_drawdown_breaker:1",
        severity: "error",
        details: expect.objectContaining({
          taskId: 1,
          reason: "max_drawdown_breaker",
          peakEquityUsd: "10000",
          currentEquityUsd: "8400",
          drawdownPct: "0.16",
        }),
      }),
    );
  });

  it("alerts once when deviation persists past 90s and resets after repair", async () => {
    const clock = { t: T0 };
    const { alerts, events } = captureAlerts();
    const { exchange, runner } = setupRiskHarness({
      leader: { positions: { ETH: "1" } },
      alerts,
      now: () => clock.t,
      deviationAlertMs: 90_000,
    });
    exchange.placeBehavior = () => ({
      status: "rejected",
      orderId: null,
      filledQty: "",
      avgPx: null,
      error: "temporary rejection",
      failureKind: "transport",
    });
    const deviationAlerts = () =>
      events.filter((event) => event.key === "deviation_persistent:1:ETH");

    await runner.runReconcile({ triggerSource: "timer", bypassBackoff: true });
    clock.t = T0 + 89_000;
    await runner.runReconcile({ triggerSource: "timer", bypassBackoff: true });
    expect(deviationAlerts()).toHaveLength(0);

    clock.t = T0 + 90_000;
    await runner.runReconcile({ triggerSource: "timer", bypassBackoff: true });
    expect(deviationAlerts()).toHaveLength(1);
    expect(deviationAlerts()[0]).toMatchObject({
      severity: "warn",
      details: {
        taskId: 1,
        coin: "ETH",
        posBefore: "0",
        targetPos: "1",
        elapsedMs: 90_000,
      },
    });

    clock.t += 120_000;
    await runner.runReconcile({ triggerSource: "timer", bypassBackoff: true });
    expect(deviationAlerts()).toHaveLength(1);

    // Repair the deviation, then ensure a new deviation can alert again.
    exchange.placeBehavior = undefined;
    await runner.runReconcile({ triggerSource: "timer", bypassBackoff: true });
    await runner.runReconcile({ triggerSource: "timer", bypassBackoff: true });
    expect(exchange.account(WALLET).positions.get("ETH")).toBe("1");

    exchange.leaderSnapshot = {
      ...exchange.leaderSnapshot,
      positions: { ETH: "2" },
    };
    exchange.placeBehavior = () => ({
      status: "rejected",
      orderId: null,
      filledQty: "",
      avgPx: null,
      error: "temporary rejection",
      failureKind: "transport",
    });
    await runner.runReconcile({ triggerSource: "timer", bypassBackoff: true });
    clock.t += 90_000;
    await runner.runReconcile({ triggerSource: "timer", bypassBackoff: true });
    expect(deviationAlerts()).toHaveLength(2);
  });

  it("emits close_error alert when stop-and-close fails", async () => {
    const { alerts, events } = captureAlerts();
    const { db, lifecycle } = setupLifecycleHarness({
      accountPositions: { BTC: "1" },
      followed: ["BTC"],
      placeRejected: true,
      alerts,
    });
    const snapshot = await lifecycle.stop(1, { closePositions: true });
    expect(snapshot.status).toBe("closing");
    expect(snapshot.closeError).toMatch(/Insufficient margin/);
    expect(events).toContainEqual(
      expect.objectContaining({
        key: "close_error:1",
        severity: "error",
        details: expect.objectContaining({
          taskId: 1,
          status: "closing",
          closeError: expect.stringContaining("Insufficient margin"),
        }),
      }),
    );
    expect(
      db.raw
        .prepare("SELECT close_error FROM copy_tasks WHERE id = 1")
        .get(),
    ).toMatchObject({ close_error: expect.stringContaining("Insufficient margin") });
  });
});
