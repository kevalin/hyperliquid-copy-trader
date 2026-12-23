import { afterEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

import { buildApp } from "../src/app.js";
import { createAppContext, type AppContext } from "../src/context.js";
import { AppDatabase } from "../src/db/index.js";
import type {
  AccountState,
  Address,
  ExchangePort,
  LeaderPositionSnapshot,
  WalletRoleResult,
} from "../src/exchange/types.js";
import type { MarketDataSource } from "../src/engine/taskRunner.js";

const T0 = 1_700_000_000_000;
const KEY = "0x0000000000000000000000000000000000000000000000000000000000000001";
const addr = (n: number): Address =>
  `0x${String(n).padStart(40, "0")}` as Address;

class ConfigExchange {
  private readonly allowed = new Set<string>();
  leaderCalls = 0;

  allow(address: string): void {
    this.allowed.add(address.toLowerCase());
  }

  async verifyWalletRole(
    addressInput: string,
  ): Promise<WalletRoleResult> {
    const address = addressInput.toLowerCase();
    if (!this.allowed.has(address)) {
      throw new Error("Wallet account does not exist");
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

  async getLeaderPositions(): Promise<LeaderPositionSnapshot> {
    this.leaderCalls += 1;
    return { time: T0, positions: {}, leverages: {} };
  }

  async getAccountState(): Promise<AccountState> {
    return {
      time: T0,
      accountValue: "1000",
      withdrawable: "1000",
      totalMarginUsed: "0",
      positions: [],
    };
  }
}

const market: MarketDataSource = {
  async getMarketContext() {
    throw new Error("No market");
  },
};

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

function setup() {
  db = new AppDatabase(":memory:");
  const exchange = new ConfigExchange();
  ctx = createAppContext({
    db,
    exchange: exchange as unknown as ExchangePort,
    market,
    masterKey: Buffer.alloc(32, 3),
    now: () => T0,
    sleep: async () => undefined,
  });
  app = buildApp({ context: ctx });
  return { app, db, ctx, exchange };
}

async function createWallet(
  application: FastifyInstance,
  exchange: ConfigExchange,
  index: number,
) {
  const address = addr(index);
  exchange.allow(address);
  const response = await application.inject({
    method: "POST",
    url: "/api/wallets",
    payload: { name: `Wallet ${index}`, address, privateKey: KEY },
  });
  expect(response.statusCode).toBe(201);
  return response.json() as { id: number; address: string };
}

async function createTask(
  application: FastifyInstance,
  walletId: number,
  extra: Record<string, unknown> = {},
) {
  return application.inject({
    method: "POST",
    url: "/api/tasks",
    payload: {
      walletId,
      leaderAddress: addr(900),
      mode: "sync",
      ratio: "1",
      maxNotionalUsd: "1000",
      maxLeverage: 5,
      ...extra,
    },
  });
}

describe("V2 task risk configuration", () => {
  it("defaults V2 fields to disabled while preserving V1 payloads", async () => {
    const { app, exchange, db } = setup();
    const wallet = await createWallet(app, exchange, 100);
    const response = await createTask(app, wallet.id);
    expect(response.statusCode).toBe(201);
    expect(response.json()).toMatchObject({
      sizingMode: "fixed_ratio",
      maxTotalNotionalUsd: null,
      coinWhitelist: null,
      coinBlacklist: null,
      maxPriceDriftPct: null,
      maxDrawdownPct: null,
      peakEquityUsd: null,
    });
    expect(
      db.raw
        .prepare("SELECT sizing_mode, max_total_notional_usd FROM copy_tasks")
        .get(),
    ).toEqual({ sizing_mode: "fixed_ratio", max_total_notional_usd: null });
  });

  it("normalizes V2 values on create and update and clears them with null", async () => {
    const { app, exchange } = setup();
    const wallet = await createWallet(app, exchange, 101);
    const created = await createTask(app, wallet.id, {
      sizingMode: "equity_ratio",
      maxTotalNotionalUsd: "5000.50",
      coinWhitelist: [" btc", "ETH", "btc"],
      coinBlacklist: ["sol"],
      maxPriceDriftPct: "0.015",
      maxDrawdownPct: "0.2",
    });
    expect(created.statusCode).toBe(201);
    expect(created.json()).toMatchObject({
      sizingMode: "equity_ratio",
      maxTotalNotionalUsd: "5000.5",
      coinWhitelist: ["BTC", "ETH"],
      coinBlacklist: ["SOL"],
      maxPriceDriftPct: "0.015",
      maxDrawdownPct: "0.2",
    });
    const taskId = (created.json() as { id: number }).id;

    const cleared = await app.inject({
      method: "PATCH",
      url: `/api/tasks/${taskId}`,
      payload: {
        sizingMode: "fixed_ratio",
        maxTotalNotionalUsd: null,
        coinWhitelist: null,
        coinBlacklist: null,
        maxPriceDriftPct: null,
        maxDrawdownPct: null,
      },
    });
    expect(cleared.statusCode).toBe(200);
    expect(cleared.json()).toMatchObject({
      sizingMode: "fixed_ratio",
      maxTotalNotionalUsd: null,
      coinWhitelist: null,
      coinBlacklist: null,
      maxPriceDriftPct: null,
      maxDrawdownPct: null,
    });

    const updated = await app.inject({
      method: "PATCH",
      url: `/api/tasks/${taskId}`,
      payload: { coinWhitelist: [], maxTotalNotionalUsd: 2500 },
    });
    expect(updated.statusCode).toBe(200);
    expect(updated.json()).toMatchObject({
      coinWhitelist: null,
      maxTotalNotionalUsd: "2500",
    });
  });

  it("rejects invalid V2 field values without persisting", async () => {
    const { app, exchange, db } = setup();
    const wallet = await createWallet(app, exchange, 102);
    const invalid = [
      { sizingMode: "invalid" },
      { maxTotalNotionalUsd: "9.99" },
      { coinWhitelist: ["bad coin"] },
      { coinWhitelist: "BTC" },
      { maxPriceDriftPct: "-0.1" },
      { maxPriceDriftPct: "1" },
      { maxDrawdownPct: "0" },
      { maxDrawdownPct: "1" },
      { maxDrawdownPct: "1.2" },
    ];
    for (const extra of invalid) {
      const response = await createTask(app, wallet.id, extra);
      expect(response.statusCode).toBe(400);
    }
    expect(db.raw.prepare("SELECT COUNT(*) AS count FROM copy_tasks").get()).toEqual({
      count: 0,
    });
  });

  it("hot-updates V2 fields while running and resets peak when drawdown config changes", async () => {
    const { app, ctx, exchange } = setup();
    const wallet = await createWallet(app, exchange, 103);
    const created = await createTask(app, wallet.id, {
      maxDrawdownPct: "0.2",
    });
    const taskId = (created.json() as { id: number }).id;
    await app.inject({ method: "POST", url: `/api/tasks/${taskId}/start` });
    ctx.db.raw
      .prepare("UPDATE copy_tasks SET peak_equity_usd = '1234' WHERE id = ?")
      .run(taskId);
    const spy = vi.spyOn(ctx.lifecycle, "reconcile");
    const response = await app.inject({
      method: "PATCH",
      url: `/api/tasks/${taskId}`,
      payload: { maxPriceDriftPct: "0.02", maxDrawdownPct: "0.25" },
    });
    expect(response.statusCode).toBe(200);
    expect(spy).toHaveBeenCalledWith(taskId, {
      triggerSource: "param_change",
      bypassBackoff: true,
    });
    expect(response.json()).toMatchObject({
      maxPriceDriftPct: "0.02",
      maxDrawdownPct: "0.25",
      // The param_change reconcile initializes the reset peak to current equity.
      peakEquityUsd: "1000",
    });
  });
});
