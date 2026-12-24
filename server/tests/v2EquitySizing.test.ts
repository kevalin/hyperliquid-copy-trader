import { Decimal } from "decimal.js";
import { afterEach, describe, expect, it } from "vitest";

import {
  CalculatorError,
  computeEffectiveRatio,
} from "../src/calculator.js";
import { ComparisonService } from "../src/services/comparisonService.js";
import type { TaskLifecycleService } from "../src/engine/taskLifecycle.js";
import type { TaskService, TaskView } from "../src/services/taskService.js";
import { AppDatabase } from "../src/db/index.js";
import { TaskRunner, type MarketDataSource } from "../src/engine/taskRunner.js";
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
}

class EquityFakeExchange {
  readonly placeCalls: Array<{ request: OrderRequest; signer: WalletSigner }> = [];
  leaderSnapshot: LeaderPositionSnapshot = {
    time: T0,
    positions: {},
    leverages: {},
    accountValue: "0",
    entryPrices: {},
  };
  readonly accounts = new Map<string, FakeAccount>();

  setAccount(address: string, equity: string, positions: Record<string, string> = {}): void {
    this.accounts.set(address.toLowerCase(), {
      equity,
      positions: new Map(
        Object.entries(positions).map(([coin, szi]) => [coin, String(szi)]),
      ),
    });
  }

  account(address: string): FakeAccount {
    const key = address.toLowerCase();
    let account = this.accounts.get(key);
    if (!account) {
      account = { equity: "0", positions: new Map() };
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
        positionValue: "0",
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
  async updateLeverage(): Promise<void> {}
  async placeIocOrder(
    signer: WalletSigner,
    request: OrderRequest,
  ): Promise<OrderResult> {
    this.placeCalls.push({ signer, request });
    const account = this.account(signer.address);
    const current = new Decimal(account.positions.get(request.coin) ?? "0");
    const signed = new Decimal(request.qty).times(
      request.side === "buy" ? 1 : -1,
    );
    const next = current.plus(signed);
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

const market: MarketDataSource = {
  async getMarketContext(coin) {
    return {
      meta: {
        coin,
        szDecimals: 2,
        maxLeverage: 20,
        isDelisted: false,
      },
      markPx: "100",
      midPx: "100",
    };
  },
};

const databases: AppDatabase[] = [];
afterEach(() => {
  for (const db of databases.splice(0)) {
    db.close();
  }
});

function setupRunner(sizingMode: "fixed_ratio" | "equity_ratio", ratio = "1") {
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
        max_leverage, max_slippage, sizing_mode, status, created_at, updated_at)
       VALUES (1, 1, ?, 'sync', ?, '100000', 10, '0.01', ?, 'running', ?, ?)`,
    )
    .run(LEADER, ratio, sizingMode, T0, T0);
  const exchange = new EquityFakeExchange();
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
    now: () => T0,
    sleep: async () => undefined,
    settlePollMs: 1,
    settleTimeoutMs: 20,
  });
  return { db, exchange, runner };
}

describe("equity_ratio sizing", () => {
  it("computes a pure effective ratio for fixed and equity modes", () => {
    expect(
      computeEffectiveRatio({
        sizingMode: "fixed_ratio",
        ratio: "0.5",
        followerEquity: "0",
        leaderEquity: "0",
      }),
    ).toBe("0.5");
    expect(
      computeEffectiveRatio({
        sizingMode: "equity_ratio",
        ratio: "1",
        followerEquity: "10000",
        leaderEquity: "100000",
      }),
    ).toBe("0.1");
    expect(
      computeEffectiveRatio({
        sizingMode: "equity_ratio",
        ratio: "2",
        followerEquity: "10000",
        leaderEquity: "100000",
      }),
    ).toBe("0.2");
    for (const input of [
      { sizingMode: "equity_ratio" as const, ratio: "1", followerEquity: "0", leaderEquity: "100" },
      { sizingMode: "equity_ratio" as const, ratio: "1", followerEquity: "100", leaderEquity: "0" },
      { sizingMode: "equity_ratio" as const, ratio: "1", followerEquity: "bad", leaderEquity: "100" },
      { sizingMode: "equity_ratio" as const, ratio: "1", followerEquity: "100", leaderEquity: undefined },
    ]) {
      expect(() => computeEffectiveRatio(input)).toThrow(CalculatorError);
    }
  });

  it("scales target positions using live leader and follower equity", async () => {
    const { exchange, runner } = setupRunner("equity_ratio", "1");
    exchange.leaderSnapshot = {
      time: T0,
      positions: { BTC: "2" },
      leverages: { BTC: { leverage: 5, isCross: true } },
      accountValue: "100000",
      entryPrices: { BTC: "100" },
    };
    exchange.setAccount(WALLET, "10000");
    const outcome = await runner.runReconcile({ triggerSource: "timer" });
    expect(outcome).toMatchObject({ status: "completed", submitted: 1 });
    expect(exchange.placeCalls).toHaveLength(1);
    expect(exchange.placeCalls[0]?.request).toMatchObject({
      coin: "BTC",
      side: "buy",
      qty: "0.2",
      reduceOnly: false,
    });
    expect(exchange.account(WALLET).positions.get("BTC")).toBe("0.2");
  });

  it("lowers exposure when the leader deposits more equity", async () => {
    const { exchange, runner } = setupRunner("equity_ratio", "1");
    exchange.leaderSnapshot = {
      time: T0,
      positions: { BTC: "2" },
      leverages: { BTC: { leverage: 5, isCross: true } },
      accountValue: "200000",
      entryPrices: { BTC: "100" },
    };
    exchange.setAccount(WALLET, "10000", { BTC: "0.5" });
    const outcome = await runner.runReconcile({ triggerSource: "timer" });
    expect(outcome).toMatchObject({ status: "completed", submitted: 1 });
    expect(exchange.placeCalls[0]?.request).toMatchObject({
      coin: "BTC",
      side: "sell",
      qty: "0.4",
      reduceOnly: true,
    });
    expect(exchange.account(WALLET).positions.get("BTC")).toBe("0.1");
  });

  it("aborts safely without liquidating when equity is unavailable", async () => {
    const { db, exchange, runner } = setupRunner("equity_ratio", "1");
    exchange.leaderSnapshot = {
      time: T0,
      positions: { BTC: "2" },
      leverages: { BTC: { leverage: 5, isCross: true } },
      accountValue: "0",
      entryPrices: {},
    };
    exchange.setAccount(WALLET, "10000", { BTC: "0.5" });
    const outcome = await runner.runReconcile({ triggerSource: "timer" });
    expect(outcome).toMatchObject({
      status: "aborted",
      submitted: 0,
      reason: "equity_unavailable",
    });
    expect(exchange.placeCalls).toHaveLength(0);
    expect(exchange.account(WALLET).positions.get("BTC")).toBe("0.5");
    const log = db.raw
      .prepare(
        "SELECT coin, result, reason FROM execution_logs ORDER BY id DESC LIMIT 1",
      )
      .get() as { coin: string; result: string; reason: string };
    expect(log.coin).toBe("*");
    expect(log.result).toBe("skipped");
    expect(log.reason).toMatch(/^equity_unavailable/);
  });

  it("marks comparison rows and exposes effective ratio for equity mode", async () => {
    const exchange = new EquityFakeExchange();
    exchange.leaderSnapshot = {
      time: T0,
      positions: { BTC: "2" },
      leverages: {},
      accountValue: "100000",
    };
    exchange.setAccount(WALLET, "10000");
    const baseTask: TaskView = {
      id: 1,
      walletId: 1,
      walletName: "Follower",
      walletAddress: WALLET,
      leaderAddress: LEADER,
      mode: "sync",
      ratio: "1",
      maxNotionalUsd: "100000",
      maxLeverage: 10,
      maxSlippage: "0.01",
      sizingMode: "equity_ratio",
      maxTotalNotionalUsd: null,
      coinWhitelist: null,
      coinBlacklist: null,
      maxPriceDriftPct: null,
      maxDrawdownPct: null,
      peakEquityUsd: null,
      status: "running",
      lockBaselineTs: null,
      closeError: null,
      createdAt: T0,
      updatedAt: T0,
    };
    const tasks = {
      getTask: () => baseTask,
    } as unknown as TaskService;
    const lifecycle = {
      getRunner: () => ({
        coinSets: { getSets: () => ({ locked: [], followed: [] }) },
      }),
    } as unknown as TaskLifecycleService;
    const comparison = new ComparisonService({
      exchange: exchange as unknown as ExchangePort,
      market,
      tasks,
      lifecycle,
      now: () => T0,
    });
    const view = await comparison.getComparison(1);
    expect(view).toMatchObject({
      sizingMode: "equity_ratio",
      effectiveRatio: "0.1",
      rows: [
        {
          coin: "BTC",
          targetPos: "0.2",
          delta: "0.2",
          targetReason: "ok",
        },
      ],
    });

    exchange.leaderSnapshot = {
      time: T0,
      positions: { BTC: "2" },
      leverages: {},
    };
    const unavailable = await comparison.getComparison(1);
    expect(unavailable.effectiveRatio).toBeNull();
    expect(unavailable.rows[0]).toMatchObject({
      coin: "BTC",
      targetPos: null,
      delta: null,
      targetReason: "equity_unavailable",
    });
  });
});
