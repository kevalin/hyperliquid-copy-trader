import { afterEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";

import { buildApp } from "../src/app.js";
import { createAppContext, type AppContext } from "../src/context.js";
import { AppDatabase } from "../src/db/index.js";
import type {
  AccountState,
  Address,
  ExchangePort,
  FillData,
  LeaderPositionSnapshot,
  OpenOrderData,
  OrderStatusQuery,
  SpotState,
  UserAbstraction,
  WalletRoleResult,
} from "../src/exchange/types.js";
import type { MarketDataSource } from "../src/engine/taskRunner.js";

const T0 = 1_700_000_000_000;
const MASTER_KEY = Buffer.alloc(32, 13);
const KEY1 = "0x0000000000000000000000000000000000000000000000000000000000000001";
const addr = (n: number): Address =>
  `0x${String(n).padStart(40, "0")}` as Address;

function fill(
  tid: number,
  time: number,
  overrides: Partial<FillData> = {},
): FillData {
  return {
    coin: "BTC",
    side: "buy",
    px: "60000",
    sz: "0.1",
    time,
    fee: "0.1",
    closedPnl: "0",
    startPosition: "0",
    oid: 1000 + tid,
    tid,
    hash: `0x${"a".repeat(62)}${String(tid).padStart(2, "0")}`,
    cloid: null,
    ...overrides,
  };
}

class DashboardFakeExchange {
  abstraction: UserAbstraction = "default";
  account: AccountState = {
    time: T0,
    accountValue: "2000",
    withdrawable: "1500",
    totalMarginUsed: "500",
    positions: [],
  };
  spot: SpotState = {
    balances: [{ coin: "USDC", total: "300", hold: "50", entryNtl: "300" }],
  };
  orders: OpenOrderData[] = [];
  rawFills: FillData[] = [];
  failAccount: Error | null = null;
  failFills: Error | null = null;
  readonly counts = {
    abstraction: 0,
    account: 0,
    spot: 0,
    orders: 0,
    fills: 0,
  };
  readonly fillsCalls: Array<
    | { readonly startTime?: number; readonly endTime?: number }
    | undefined
  > = [];

  async verifyWalletRole(
    addressInput: string,
  ): Promise<WalletRoleResult> {
    return {
      kind: "master",
      address: addressInput.toLowerCase() as Address,
      masterAddress: null,
      isSubaccount: false,
      vaultAddress: null,
      signerAddress: addressInput.toLowerCase() as Address,
    };
  }
  async getUserAbstraction(): Promise<UserAbstraction> {
    this.counts.abstraction += 1;
    return this.abstraction;
  }
  async getAccountState(): Promise<AccountState> {
    this.counts.account += 1;
    if (this.failAccount) {
      throw this.failAccount;
    }
    return this.account;
  }
  async getSpotState(): Promise<SpotState> {
    this.counts.spot += 1;
    return this.spot;
  }
  async getOpenOrders(): Promise<OpenOrderData[]> {
    this.counts.orders += 1;
    return this.orders;
  }
  async getUserFills(
    _address: string,
    options?: { readonly startTime?: number; readonly endTime?: number },
  ): Promise<FillData[]> {
    this.counts.fills += 1;
    this.fillsCalls.push(options);
    if (this.failFills) {
      throw this.failFills;
    }
    return this.rawFills;
  }
  async getLeaderPositions(): Promise<LeaderPositionSnapshot> {
    return { time: T0, positions: {}, leverages: {} };
  }
  async updateLeverage(): Promise<void> {}
  async placeIocOrder(): Promise<never> {
    throw new Error("not used");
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
  async getUserFillsByTime(): Promise<never> {
    throw new Error("not used directly");
  }
}

class DashboardFakeMarket implements MarketDataSource {
  private readonly marks = new Map<string, string>();
  setMark(coin: string, markPx: string): void {
    this.marks.set(coin, markPx);
  }
  async getMarketContext(coin: string) {
    const markPx = this.marks.get(coin);
    if (!markPx) {
      throw new Error(`No market for ${coin}`);
    }
    return {
      meta: { coin, szDecimals: 2, maxLeverage: 20, isDelisted: false },
      markPx,
      midPx: markPx,
    };
  }
}

let db: AppDatabase | null = null;
let app: FastifyInstance | null = null;
let ctx: AppContext | null = null;

afterEach(async () => {
  await app?.close();
  app = null;
  db?.close();
  db = null;
  ctx = null;
});

async function setup() {
  db = new AppDatabase(":memory:");
  let now = T0;
  const exchange = new DashboardFakeExchange();
  const market = new DashboardFakeMarket();
  ctx = createAppContext({
    db,
    exchange: exchange as unknown as ExchangePort,
    market,
    masterKey: MASTER_KEY,
    now: () => now,
    sleep: async () => undefined,
  });
  app = buildApp({ context: ctx });
  const setNow = (value: number) => {
    now = value;
  };
  return { app, db, ctx, exchange, market, setNow };
}

async function createWallet(
  ctxValue: AppContext,
  name: string,
  index: number,
) {
  return ctxValue.wallets.createWallet({
    name,
    address: addr(index),
    privateKey: KEY1,
  });
}

describe("wallet dashboard API", () => {
  it("returns balance, positions, open orders and fills with unified-account handling", async () => {
    const { app, exchange, market, ctx } = await setup();
    const wallet = await createWallet(ctx, "Wallet A", 200);
    exchange.abstraction = "unifiedAccount";
    exchange.account = {
      time: T0,
      accountValue: "2000",
      withdrawable: "1500",
      totalMarginUsed: "500",
      positions: [
        {
          coin: "BTC",
          szi: "0.5",
          entryPx: "60000",
          leverageType: "cross",
          leverage: 5,
          liquidationPx: "50000",
          marginUsed: "500",
          positionValue: "30000",
          unrealizedPnl: "100",
          returnOnEquity: "0.2",
        },
      ],
    };
    exchange.spot = {
      balances: [
        { coin: "USDC", total: "300", hold: "50", entryNtl: "300" },
        { coin: "ETH", total: "2", hold: "0", entryNtl: "4000" },
      ],
    };
    exchange.orders = [
      {
        coin: "BTC",
        side: "buy",
        limitPx: "50000",
        sz: "0.1",
        oid: 77,
        timestamp: T0 - 100,
        reduceOnly: false,
        origSz: "0.1",
        cloid: null,
      },
    ];
    exchange.rawFills = [
      fill(1, 100),
      fill(2, 300),
      fill(2, 300),
      fill(3, 200),
    ];
    market.setMark("BTC", "61000");

    const response = await app.inject({
      method: "GET",
      url: `/api/wallets/${wallet.id}/dashboard`,
    });
    expect(response.statusCode).toBe(200);
    const body = response.json() as Record<string, any>;
    expect(body).toMatchObject({
      walletId: wallet.id,
      walletName: "Wallet A",
      walletAddress: wallet.address,
      accountAbstraction: "unifiedAccount",
      balance: {
        accountValue: "2000",
        withdrawable: "1500",
        totalMarginUsed: "500",
        spotUsdc: "300",
        totalEquity: "2000",
        unified: true,
      },
      positions: [
        {
          coin: "BTC",
          side: "long",
          size: "0.5",
          signedSize: "0.5",
          entryPrice: "60000",
          markPrice: "61000",
          notionalValue: "30000",
          unrealizedPnl: "100",
          leverage: 5,
          leverageType: "cross",
          liquidationPrice: "50000",
          marginUsed: "500",
        },
      ],
      openOrders: [
        {
          coin: "BTC",
          side: "buy",
          price: "50000",
          size: "0.1",
          originalSize: "0.1",
          oid: 77,
          reduceOnly: false,
        },
      ],
      stale: false,
      warning: null,
      updatedAt: T0,
    });
    expect(body.fills).toMatchObject({
      page: 1,
      pageSize: 20,
      total: 3,
      totalPages: 1,
      stale: false,
      warning: null,
    });
    expect(body.fills.fills.map((item: { time: number }) => item.time)).toEqual([
      300, 200, 100,
    ]);
    expect(body.fills.fills[0]).toMatchObject({
      coin: "BTC",
      side: "buy",
      price: "60000",
      size: "0.1",
      time: 300,
      fee: "0.1",
      closedPnl: "0",
    });

    // Standard account adds separate spot USDC; unified account must not double count.
    const wallet2 = await createWallet(ctx, "Wallet B", 201);
    exchange.abstraction = "default";
    const standard = await app.inject({
      method: "GET",
      url: `/api/wallets/${wallet2.id}/dashboard`,
    });
    expect(standard.statusCode).toBe(200);
    expect(standard.json()).toMatchObject({
      accountAbstraction: "default",
      balance: {
        accountValue: "2000",
        spotUsdc: "300",
        totalEquity: "2300",
        unified: false,
      },
    });
    expect(response.body).not.toContain(KEY1);
  });

  it("sorts, deduplicates, paginates and range-filters fills with caching", async () => {
    const { app, exchange, ctx, setNow } = await setup();
    const wallet = await createWallet(ctx, "Wallet A", 202);
    exchange.rawFills = [
      fill(1, 100),
      fill(5, 500),
      fill(3, 300),
      fill(5, 500),
      fill(4, 400),
      fill(2, 200),
    ];

    const page1 = await app.inject({
      method: "GET",
      url: `/api/wallets/${wallet.id}/fills?page=1&pageSize=2`,
    });
    expect(page1.statusCode).toBe(200);
    expect(page1.json()).toMatchObject({
      page: 1,
      pageSize: 2,
      total: 5,
      totalPages: 3,
      startTime: null,
      endTime: null,
      stale: false,
    });
    expect((page1.json() as { fills: Array<{ time: number }> }).fills.map((f) => f.time)).toEqual([
      500, 400,
    ]);
    expect(exchange.counts.fills).toBe(1);
    expect(exchange.fillsCalls[0]).toBeUndefined();

    const page2 = await app.inject({
      method: "GET",
      url: `/api/wallets/${wallet.id}/fills?page=2&pageSize=2`,
    });
    expect((page2.json() as { fills: Array<{ time: number }> }).fills.map((f) => f.time)).toEqual([
      300, 200,
    ]);
    // Full sorted list is cached across pages.
    expect(exchange.counts.fills).toBe(1);

    const range = await app.inject({
      method: "GET",
      url: `/api/wallets/${wallet.id}/fills?startTime=100&endTime=300&pageSize=10`,
    });
    expect(range.statusCode).toBe(200);
    expect(range.json()).toMatchObject({
      total: 3,
      startTime: 100,
      endTime: 300,
    });
    expect((range.json() as { fills: Array<{ time: number }> }).fills.map((f) => f.time)).toEqual([
      300, 200, 100,
    ]);
    expect(exchange.fillsCalls.at(-1)).toEqual({ startTime: 100, endTime: 300 });

    const startOnly = await app.inject({
      method: "GET",
      url: `/api/wallets/${wallet.id}/fills?startTime=400`,
    });
    expect((startOnly.json() as { fills: Array<{ time: number }> }).fills.map((f) => f.time)).toEqual([
      500, 400,
    ]);
    expect(exchange.fillsCalls.at(-1)).toEqual({ startTime: 400 });

    const endOnly = await app.inject({
      method: "GET",
      url: `/api/wallets/${wallet.id}/fills?endTime=200`,
    });
    expect((endOnly.json() as { fills: Array<{ time: number }> }).fills.map((f) => f.time)).toEqual([
      200, 100,
    ]);
    expect(exchange.fillsCalls.at(-1)).toEqual({ startTime: 0, endTime: 200 });

    for (const query of [
      "page=0",
      "pageSize=0",
      "pageSize=201",
      "startTime=-1",
      "endTime=abc",
      "startTime=300&endTime=200",
    ]) {
      const invalid = await app.inject({
        method: "GET",
        url: `/api/wallets/${wallet.id}/fills?${query}`,
      });
      expect(invalid.statusCode).toBe(400);
    }

    const beforeExpiry = exchange.counts.fills;
    setNow(T0 + 7_999);
    await app.inject({
      method: "GET",
      url: `/api/wallets/${wallet.id}/fills?page=1&pageSize=2`,
    });
    expect(exchange.counts.fills).toBe(beforeExpiry);
    setNow(T0 + 8_001);
    const refreshed = await app.inject({
      method: "GET",
      url: `/api/wallets/${wallet.id}/fills?page=1&pageSize=2`,
    });
    expect(exchange.counts.fills).toBe(beforeExpiry + 1);
    expect(refreshed.json()).toMatchObject({ updatedAt: T0 + 8_001, stale: false });
  });

  it("caches dashboard data for 4s, serves stale data on upstream failure, and fails without cache", async () => {
    const { app, exchange, market, ctx, setNow } = await setup();
    const wallet = await createWallet(ctx, "Wallet A", 203);
    exchange.abstraction = "default";
    exchange.account = {
      time: T0,
      accountValue: "2000",
      withdrawable: "1500",
      totalMarginUsed: "500",
      positions: [
        {
          coin: "BTC",
          szi: "-0.2",
          entryPx: "60000",
          leverageType: "isolated",
          leverage: 3,
          liquidationPx: "70000",
          marginUsed: "400",
          positionValue: "12000",
          unrealizedPnl: "-50",
          returnOnEquity: "-0.01",
        },
      ],
    };
    exchange.rawFills = [fill(1, 100)];
    market.setMark("BTC", "60000");

    const first = await app.inject({
      method: "GET",
      url: `/api/wallets/${wallet.id}/dashboard`,
    });
    expect(first.statusCode).toBe(200);
    expect(first.json()).toMatchObject({ stale: false, warning: null });
    expect(exchange.counts).toEqual({
      abstraction: 1,
      account: 1,
      spot: 1,
      orders: 1,
      fills: 1,
    });

    const cached = await app.inject({
      method: "GET",
      url: `/api/wallets/${wallet.id}/dashboard`,
    });
    expect(cached.statusCode).toBe(200);
    expect(cached.json()).toMatchObject({ stale: false, updatedAt: T0 });
    expect(exchange.counts).toEqual({
      abstraction: 1,
      account: 1,
      spot: 1,
      orders: 1,
      fills: 1,
    });

    setNow(T0 + 4_001);
    exchange.failAccount = new Error("rate limited by upstream");
    const stale = await app.inject({
      method: "GET",
      url: `/api/wallets/${wallet.id}/dashboard`,
    });
    expect(stale.statusCode).toBe(200);
    expect(stale.json()).toMatchObject({
      stale: true,
      updatedAt: T0,
      balance: { accountValue: "2000" },
    });
    expect(String((stale.json() as { warning: string }).warning)).toContain(
      "rate limited by upstream",
    );
    expect(exchange.counts.account).toBe(2);
    expect(exchange.counts.abstraction).toBe(2);

    exchange.failAccount = null;
    exchange.account = { ...exchange.account, accountValue: "2100" };
    setNow(T0 + 5_001);
    const fresh = await app.inject({
      method: "GET",
      url: `/api/wallets/${wallet.id}/dashboard`,
    });
    expect(fresh.statusCode).toBe(200);
    expect(fresh.json()).toMatchObject({
      stale: false,
      updatedAt: T0 + 5_001,
      balance: { accountValue: "2100" },
    });

    const wallet2 = await createWallet(ctx, "Wallet B", 204);
    exchange.failAccount = new Error("upstream down");
    const noCache = await app.inject({
      method: "GET",
      url: `/api/wallets/${wallet2.id}/dashboard`,
    });
    expect(noCache.statusCode).toBe(502);
    expect(noCache.json()).toMatchObject({
      error: { code: "EXTERNAL_DATA_UNAVAILABLE" },
    });
  });

  it("serves stale cached fills when refresh fails and recovers afterwards", async () => {
    const { app, exchange, ctx, setNow } = await setup();
    const wallet = await createWallet(ctx, "Wallet A", 205);
    exchange.rawFills = [fill(1, 100), fill(2, 200)];

    const first = await app.inject({
      method: "GET",
      url: `/api/wallets/${wallet.id}/fills`,
    });
    expect(first.statusCode).toBe(200);
    const updatedAt = (first.json() as { updatedAt: number }).updatedAt;

    setNow(T0 + 8_001);
    exchange.failFills = new Error("temporary outage");
    const stale = await app.inject({
      method: "GET",
      url: `/api/wallets/${wallet.id}/fills`,
    });
    expect(stale.statusCode).toBe(200);
    expect(stale.json()).toMatchObject({
      stale: true,
      updatedAt,
      total: 2,
    });
    expect(String((stale.json() as { warning: string }).warning)).toContain(
      "temporary outage",
    );

    exchange.failFills = null;
    exchange.rawFills = [fill(3, 300)];
    setNow(T0 + 9_000);
    const recovered = await app.inject({
      method: "GET",
      url: `/api/wallets/${wallet.id}/fills`,
    });
    expect(recovered.statusCode).toBe(200);
    expect(recovered.json()).toMatchObject({
      stale: false,
      updatedAt: T0 + 9_000,
      total: 1,
    });
  });

  it("returns 404 for unknown wallets", async () => {
    const { app } = await setup();
    expect(
      (await app.inject({ method: "GET", url: "/api/wallets/9999/dashboard" }))
        .statusCode,
    ).toBe(404);
    expect(
      (await app.inject({ method: "GET", url: "/api/wallets/9999/fills" }))
        .statusCode,
    ).toBe(404);
  });
});
