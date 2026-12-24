import { Decimal } from "decimal.js";
import { afterEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";

import { buildApp } from "../src/app.js";
import { createAppContext, type AppContext } from "../src/context.js";
import { AppDatabase } from "../src/db/index.js";
import { InvalidPrivateKeyError, parsePrivateKey } from "../src/crypto.js";
import { WalletRoleError } from "../src/exchange/hlAdapter.js";
import type {
  AccountState,
  Address,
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
const MASTER_KEY = Buffer.alloc(32, 9);
const KEY1 = "0x0000000000000000000000000000000000000000000000000000000000000001";
const addr = (n: number): Address =>
  `0x${String(n).padStart(40, "0")}` as Address;

class TaskFakeExchange {
  readonly placeCalls: Array<{ signer: WalletSigner; request: OrderRequest }> = [];
  placeBehavior:
    | ((call: {
        signer: WalletSigner;
        request: OrderRequest;
        index: number;
      }) => Promise<OrderResult | null | undefined> | OrderResult | null | undefined)
    | undefined;
  private readonly roles = new Map<string, Set<string>>();
  private readonly leaders = new Map<string, LeaderPositionSnapshot>();
  private readonly leaderErrors = new Map<string, Error>();
  private readonly accounts = new Map<string, Map<string, string>>();
  private nextOrderId = 700;

  allowWallet(address: string, key = KEY1): void {
    this.roles.set(address.toLowerCase(), new Set([key.toLowerCase()]));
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
    const role = this.roles.get(address);
    if (!role) {
      throw new WalletRoleError("Wallet account does not exist on this network");
    }
    try {
      parsePrivateKey(privateKey);
    } catch {
      throw new InvalidPrivateKeyError();
    }
    if (!role.has(privateKey.trim().toLowerCase())) {
      throw new WalletRoleError(
        "Signing key is not an authorized agent for this wallet or has expired",
      );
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

class TaskFakeMarket implements MarketDataSource {
  private readonly contexts = new Map<
    string,
    {
      meta: { coin: string; szDecimals: number; maxLeverage: number; isDelisted: boolean };
      markPx: string;
      midPx: string;
    }
  >();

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
let app: FastifyInstance | null = null;
let ctx: AppContext | null = null;

afterEach(async () => {
  await app?.close();
  app = null;
  db?.close();
  db = null;
  ctx = null;
});

function setup() {
  db = new AppDatabase(":memory:");
  const exchange = new TaskFakeExchange();
  const market = new TaskFakeMarket();
  ctx = createAppContext({
    db,
    exchange: exchange as unknown as import("../src/exchange/types.js").ExchangePort,
    market,
    masterKey: MASTER_KEY,
    now: () => T0,
    sleep: async () => undefined,
    retryDelayMs: 0,
    settlePollMs: 1,
    settleTimeoutMs: 100,
  });
  app = buildApp({ context: ctx });
  return { app, db, ctx, exchange, market };
}

async function addWallet(
  application: FastifyInstance,
  exchange: TaskFakeExchange,
  name: string,
  index: number,
): Promise<{ id: number; address: string }> {
  const address = addr(index);
  exchange.allowWallet(address);
  const response = await application.inject({
    method: "POST",
    url: "/api/wallets",
    payload: { name, address, privateKey: KEY1 },
  });
  expect(response.statusCode).toBe(201);
  const body = response.json() as { id: number; address: string };
  return { id: body.id, address: body.address };
}

async function addTask(
  application: FastifyInstance,
  exchange: TaskFakeExchange,
  walletId: number,
  leader: string,
  overrides: Record<string, unknown> = {},
) {
  const response = await application.inject({
    method: "POST",
    url: "/api/tasks",
    payload: {
      walletId,
      leaderAddress: leader,
      mode: "sync",
      ratio: "1",
      maxNotionalUsd: "100000",
      maxLeverage: 10,
      maxSlippage: "0.01",
      ...overrides,
    },
  });
  return response;
}

describe("task CRUD and config validation", () => {
  it("creates tasks with defaults, rejects invalid config and duplicate wallets", async () => {
    const { app, db, exchange } = setup();
    const wallet = await addWallet(app, exchange, "Wallet A", 100);

    const created = await app.inject({
      method: "POST",
      url: "/api/tasks",
      payload: {
        walletId: wallet.id,
        leaderAddress: addr(900),
        mode: "sync",
        ratio: "0.1",
        maxNotionalUsd: "1000",
        maxLeverage: 5,
      },
    });
    expect(created.statusCode).toBe(201);
    expect(created.json()).toMatchObject({
      walletId: wallet.id,
      walletName: "Wallet A",
      walletAddress: wallet.address,
      leaderAddress: addr(900),
      mode: "sync",
      ratio: "0.1",
      maxNotionalUsd: "1000",
      maxLeverage: 5,
      maxSlippage: "0.01",
      status: "stopped",
      closeError: null,
    });
    const taskId = (created.json() as { id: number }).id;
    expect(
      await app.inject({
        method: "POST",
        url: "/api/tasks",
        payload: {
          walletId: wallet.id,
          leaderAddress: addr(901),
          mode: "sync",
          ratio: "0.1",
          maxNotionalUsd: "1000",
          maxLeverage: 5,
        },
      }),
    ).toMatchObject({ statusCode: 409 });

    const invalidPayloads = [
      { ratio: "0" },
      { ratio: "-0.1" },
      { maxNotionalUsd: "9.99" },
      { maxLeverage: 0 },
      { maxLeverage: 5.5 },
      { mode: "invalid" },
      { maxSlippage: "1" },
      { leaderAddress: "not-an-address" },
    ];
    const walletB = await addWallet(app, exchange, "Wallet B", 101);
    for (const invalid of invalidPayloads) {
      const response = await addTask(app, exchange, walletB.id, addr(910), invalid);
      expect(response.statusCode).toBe(400);
    }
    expect(db.raw.prepare("SELECT COUNT(*) AS count FROM copy_tasks").get()).toEqual({
      count: 1,
    });

    const list = await app.inject({ method: "GET", url: "/api/tasks" });
    expect(list.statusCode).toBe(200);
    expect((list.json() as { tasks: Array<Record<string, unknown>> }).tasks).toHaveLength(1);
    expect(list.body).not.toContain(KEY1);

    const detail = await app.inject({ method: "GET", url: `/api/tasks/${taskId}` });
    expect(detail.statusCode).toBe(200);
    expect(detail.json()).toMatchObject({ id: taskId, walletName: "Wallet A" });

    const missingWallet = await addTask(app, exchange, 99999, addr(911));
    expect(missingWallet.statusCode).toBe(404);

    const noFields = await app.inject({
      method: "PATCH",
      url: `/api/tasks/${taskId}`,
      payload: {},
    });
    expect(noFields.statusCode).toBe(400);
  });

  it("rejects self-following and following another saved wallet address", async () => {
    const { app, exchange, db } = setup();
    const walletA = await addWallet(app, exchange, "Wallet A", 110);
    const walletB = await addWallet(app, exchange, "Wallet B", 111);

    const self = await addTask(app, exchange, walletA.id, walletA.address);
    expect(self.statusCode).toBe(400);
    expect(self.json()).toMatchObject({ error: { code: "LEADER_IS_FOLLOWER" } });

    const other = await addTask(app, exchange, walletA.id, walletB.address);
    expect(other.statusCode).toBe(400);
    expect(other.json()).toMatchObject({ error: { code: "LEADER_IS_FOLLOWER" } });
    expect(db.raw.prepare("SELECT COUNT(*) AS count FROM copy_tasks").get()).toEqual({
      count: 0,
    });
  });
});

describe("task lifecycle HTTP API", () => {
  it("starts, pauses, resumes and stops while mapping state conflicts to 409", async () => {
    const { app, exchange, market } = setup();
    const wallet = await addWallet(app, exchange, "Wallet A", 120);
    const leader = addr(920);
    exchange.setLeader(leader, { BTC: "1" });
    market.setContext("BTC");
    const created = await addTask(app, exchange, wallet.id, leader, { ratio: "1" });
    expect(created.statusCode).toBe(201);
    const taskId = (created.json() as { id: number }).id;

    const started = await app.inject({
      method: "POST",
      url: `/api/tasks/${taskId}/start`,
    });
    expect(started.statusCode).toBe(200);
    expect(started.json()).toMatchObject({ status: "running" });
    expect(exchange.placeCalls).toHaveLength(1);
    expect(exchange.getPosition(wallet.address, "BTC")).toBe("1");

    const pause = await app.inject({
      method: "POST",
      url: `/api/tasks/${taskId}/pause`,
    });
    expect(pause.statusCode).toBe(200);
    expect(pause.json()).toMatchObject({ status: "paused" });

    const doubleStart = await app.inject({
      method: "POST",
      url: `/api/tasks/${taskId}/start`,
    });
    expect(doubleStart.statusCode).toBe(409);

    const resumed = await app.inject({
      method: "POST",
      url: `/api/tasks/${taskId}/resume`,
    });
    expect(resumed.statusCode).toBe(200);
    expect(resumed.json()).toMatchObject({ status: "running" });

    const stopped = await app.inject({
      method: "POST",
      url: `/api/tasks/${taskId}/stop`,
      payload: { closePositions: false },
    });
    expect(stopped.statusCode).toBe(200);
    expect(stopped.json()).toMatchObject({ status: "stopped" });
    expect(exchange.getPosition(wallet.address, "BTC")).toBe("1");

    const close = await app.inject({
      method: "POST",
      url: `/api/tasks/${taskId}/pause`,
    });
    expect(close.statusCode).toBe(409);
  });

  it("returns 502 on new_only leader fetch failure and keeps stopped", async () => {
    const { app, exchange, db } = setup();
    const wallet = await addWallet(app, exchange, "Wallet A", 121);
    const leader = addr(921);
    exchange.setLeaderError(leader, new Error("Request timed out"));
    const created = await addTask(app, exchange, wallet.id, leader, {
      mode: "new_only",
    });
    const taskId = (created.json() as { id: number }).id;
    const response = await app.inject({
      method: "POST",
      url: `/api/tasks/${taskId}/start`,
    });
    expect(response.statusCode).toBe(502);
    expect(response.json()).toMatchObject({
      error: { code: "LEADER_FETCH_FAILED" },
    });
    const task = await app.inject({ method: "GET", url: `/api/tasks/${taskId}` });
    expect(task.json()).toMatchObject({ status: "stopped", lockBaselineTs: null });
    expect(db.raw.prepare("SELECT COUNT(*) AS count FROM locked_coins").get()).toEqual({
      count: 0,
    });
  });

  it("closes followed positions on stop(closePositions: true)", async () => {
    const { app, exchange, market } = setup();
    const wallet = await addWallet(app, exchange, "Wallet A", 122);
    const leader = addr(922);
    exchange.setLeader(leader, { BTC: "1" });
    market.setContext("BTC");
    const created = await addTask(app, exchange, wallet.id, leader, { ratio: "1" });
    const taskId = (created.json() as { id: number }).id;
    await app.inject({ method: "POST", url: `/api/tasks/${taskId}/start` });
    expect(exchange.getPosition(wallet.address, "BTC")).toBe("1");

    const close = await app.inject({
      method: "POST",
      url: `/api/tasks/${taskId}/stop`,
      payload: { closePositions: true },
    });
    expect(close.statusCode).toBe(200);
    expect(close.json()).toMatchObject({
      status: "stopped",
      closeError: null,
    });
    expect(exchange.getPosition(wallet.address, "BTC")).toBeUndefined();
    expect(exchange.placeCalls.at(-1)?.request).toMatchObject({
      coin: "BTC",
      side: "sell",
      qty: "1",
      reduceOnly: true,
    });
  });

  it("serializes concurrent double start requests to a single snapshot", async () => {
    const { app, exchange, db } = setup();
    const wallet = await addWallet(app, exchange, "Wallet A", 123);
    const leader = addr(923);
    exchange.setLeader(leader, { BTC: "1" });
    const created = await addTask(app, exchange, wallet.id, leader, {
      mode: "new_only",
    });
    const taskId = (created.json() as { id: number }).id;

    const [first, second] = await Promise.all([
      app.inject({ method: "POST", url: `/api/tasks/${taskId}/start` }),
      app.inject({ method: "POST", url: `/api/tasks/${taskId}/start` }),
    ]);
    const statuses = [first.statusCode, second.statusCode].sort();
    expect(statuses).toEqual([200, 409]);
    expect(exchange.placeCalls).toHaveLength(0);
    expect(db.raw.prepare("SELECT COUNT(*) AS count FROM locked_coins").get()).toEqual({
      count: 1,
    });
    const detail = await app.inject({ method: "GET", url: `/api/tasks/${taskId}` });
    expect(detail.json()).toMatchObject({
      status: "running",
      lockBaselineTs: T0,
    });
  });

  it("rejects malformed stop body", async () => {
    const { app, exchange } = setup();
    const wallet = await addWallet(app, exchange, "Wallet A", 124);
    const created = await addTask(app, exchange, wallet.id, addr(924));
    const taskId = (created.json() as { id: number }).id;
    const response = await app.inject({
      method: "POST",
      url: `/api/tasks/${taskId}/stop`,
      payload: { closePositions: "yes" },
    });
    expect(response.statusCode).toBe(400);
  });
});

describe("task hot updates and leader/mode switching", () => {
  it("AC-13: updating ratio while running immediately reconciles to the new target", async () => {
    const { app, exchange, market, db } = setup();
    const wallet = await addWallet(app, exchange, "Wallet A", 130);
    const leader = addr(930);
    exchange.setLeader(leader, { BTC: "2" });
    market.setContext("BTC");
    const created = await addTask(app, exchange, wallet.id, leader, {
      ratio: "0.1",
    });
    const taskId = (created.json() as { id: number }).id;
    await app.inject({ method: "POST", url: `/api/tasks/${taskId}/start` });
    expect(exchange.placeCalls).toHaveLength(1);
    expect(exchange.placeCalls[0]?.request.qty).toBe("0.2");
    expect(exchange.getPosition(wallet.address, "BTC")).toBe("0.2");

    const patched = await app.inject({
      method: "PATCH",
      url: `/api/tasks/${taskId}`,
      payload: { ratio: 0.2 },
    });
    expect(patched.statusCode).toBe(200);
    expect(patched.json()).toMatchObject({ ratio: "0.2", status: "running" });
    expect(exchange.placeCalls).toHaveLength(2);
    expect(exchange.placeCalls[1]?.request).toMatchObject({
      coin: "BTC",
      side: "buy",
      qty: "0.2",
      reduceOnly: false,
    });
    expect(exchange.getPosition(wallet.address, "BTC")).toBe("0.4");
    const logs = db.raw
      .prepare("SELECT trigger_source, result FROM execution_logs ORDER BY id")
      .all();
    expect(logs).toEqual([
      { trigger_source: "startup", result: "filled" },
      { trigger_source: "param_change", result: "filled" },
    ]);
  });

  it("enforces stopped/no-active/no-position constraints for leader and mode switches", async () => {
    const { app, exchange, market, db } = setup();
    const wallet = await addWallet(app, exchange, "Wallet A", 131);
    const walletB = await addWallet(app, exchange, "Wallet B", 132);
    const leader1 = addr(931);
    const leader2 = addr(932);
    exchange.setLeader(leader1, { BTC: "1" });
    market.setContext("BTC");
    const created = await addTask(app, exchange, wallet.id, leader1, { ratio: "1" });
    const taskId = (created.json() as { id: number }).id;
    await app.inject({ method: "POST", url: `/api/tasks/${taskId}/start` });
    expect(exchange.getPosition(wallet.address, "BTC")).toBe("1");

    const runningChange = await app.inject({
      method: "PATCH",
      url: `/api/tasks/${taskId}`,
      payload: { leaderAddress: leader2 },
    });
    expect(runningChange.statusCode).toBe(409);
    expect(runningChange.json()).toMatchObject({ error: { code: "TASK_NOT_STOPPED" } });

    await app.inject({
      method: "POST",
      url: `/api/tasks/${taskId}/stop`,
      payload: { closePositions: false },
    });
    const modeWithPosition = await app.inject({
      method: "PATCH",
      url: `/api/tasks/${taskId}`,
      payload: { mode: "new_only" },
    });
    expect(modeWithPosition.statusCode).toBe(409);
    expect(modeWithPosition.json()).toMatchObject({
      error: { code: "NONZERO_POSITIONS" },
    });

    exchange.setPosition(wallet.address, "BTC", "0");
    db.raw
      .prepare(
        `INSERT INTO order_intents
         (task_id, wallet_id, coin, cloid, kind, trigger_source, side, qty, limit_px,
          reduce_only, expected_before, target_pos, status, created_at)
         VALUES (?, ?, 'BTC', ?, 'open', 'ws_fill', 'buy', '1', '100', 0, '0', '1', 'prepared', ?)`,
      )
      .run(taskId, wallet.id, `0x${"e".repeat(32)}`, T0);
    const activeBlock = await app.inject({
      method: "PATCH",
      url: `/api/tasks/${taskId}`,
      payload: { leaderAddress: leader2 },
    });
    expect(activeBlock.statusCode).toBe(409);
    expect(activeBlock.json()).toMatchObject({
      error: { code: "ACTIVE_ORDER_INTENTS" },
    });
    db.raw.prepare("UPDATE order_intents SET status = 'rejected'").run();

    const switched = await app.inject({
      method: "PATCH",
      url: `/api/tasks/${taskId}`,
      payload: { leaderAddress: leader2, mode: "new_only" },
    });
    expect(switched.statusCode).toBe(200);
    expect(switched.json()).toMatchObject({
      leaderAddress: leader2,
      mode: "new_only",
      status: "stopped",
      lockBaselineTs: null,
    });
    expect(db.raw.prepare("SELECT COUNT(*) AS count FROM followed_coins").get()).toEqual({
      count: 0,
    });
    expect(db.raw.prepare("SELECT COUNT(*) AS count FROM locked_coins").get()).toEqual({
      count: 0,
    });

    const toFollower = await app.inject({
      method: "PATCH",
      url: `/api/tasks/${taskId}`,
      payload: { leaderAddress: walletB.address },
    });
    expect(toFollower.statusCode).toBe(400);
    expect(toFollower.json()).toMatchObject({ error: { code: "LEADER_IS_FOLLOWER" } });
    const detail = await app.inject({ method: "GET", url: `/api/tasks/${taskId}` });
    expect(detail.json()).toMatchObject({ leaderAddress: leader2 });
  });
});
