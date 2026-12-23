import { afterEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";

import { buildApp } from "../src/app.js";
import { createAppContext, type AppContext } from "../src/context.js";
import { AppDatabase } from "../src/db/index.js";
import type {
  AccountState,
  Address,
  ExchangePort,
  PositionData,
  WalletRoleResult,
} from "../src/exchange/types.js";
import { WalletRoleError } from "../src/exchange/hlAdapter.js";
import { InvalidPrivateKeyError, parsePrivateKey } from "../src/crypto.js";

const T0 = 1_700_000_000_000;
const MASTER_KEY = Buffer.alloc(32, 7);
const KEY1 = "0x0000000000000000000000000000000000000000000000000000000000000001";
const KEY2 = "0x0000000000000000000000000000000000000000000000000000000000000002";
const addr = (n: number): Address =>
  `0x${String(n).padStart(40, "0")}` as Address;

interface RoleConfig {
  readonly isSubaccount: boolean;
  readonly keys: Set<string>;
}

class WalletFakeExchange {
  private readonly roles = new Map<string, RoleConfig>();
  private readonly roleErrors = new Map<string, Error>();
  private readonly positions = new Map<string, Map<string, string>>();

  allowWallet(
    address: string,
    keys: string[],
    isSubaccount = false,
  ): void {
    this.roles.set(address.toLowerCase(), {
      isSubaccount,
      keys: new Set(keys.map((key) => key.trim().toLowerCase())),
    });
  }

  failRole(address: string, error: Error): void {
    this.roleErrors.set(address.toLowerCase(), error);
  }

  setPosition(address: string, coin: string, szi: string): void {
    const key = address.toLowerCase();
    let map = this.positions.get(key);
    if (!map) {
      map = new Map();
      this.positions.set(key, map);
    }
    if (Number(szi) === 0) {
      map.delete(coin);
    } else {
      map.set(coin, szi);
    }
  }

  async verifyWalletRole(
    addressInput: string,
    privateKey: string,
  ): Promise<WalletRoleResult> {
    const address = addressInput.toLowerCase();
    const error = this.roleErrors.get(address);
    if (error) {
      throw error;
    }
    const role = this.roles.get(address);
    if (!role) {
      throw new WalletRoleError("Wallet account does not exist on this network");
    }
    try {
      parsePrivateKey(privateKey);
    } catch {
      throw new InvalidPrivateKeyError();
    }
    const key = privateKey.trim().toLowerCase();
    if (!role.keys.has(key)) {
      throw new WalletRoleError(
        "Signing key is not an authorized agent for this wallet or has expired",
      );
    }
    return {
      kind: role.isSubaccount ? "subaccount" : "master",
      address: address as Address,
      masterAddress: role.isSubaccount ? addr(999) : null,
      isSubaccount: role.isSubaccount,
      vaultAddress: role.isSubaccount ? (address as Address) : null,
      signerAddress: addr(888),
    };
  }

  async getAccountState(addressInput: string): Promise<AccountState> {
    const positions: PositionData[] = [];
    for (const [coin, szi] of this.positions.get(addressInput.toLowerCase()) ?? []) {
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
}

const fakeMarket = {
  async getMarketContext(): Promise<never> {
    throw new Error("market not used in wallet tests");
  },
};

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

function setup(): {
  db: AppDatabase;
  ctx: AppContext;
  exchange: WalletFakeExchange;
  app: FastifyInstance;
} {
  db = new AppDatabase(":memory:");
  const exchange = new WalletFakeExchange();
  ctx = createAppContext({
    db,
    exchange: exchange as unknown as ExchangePort,
    market: fakeMarket,
    masterKey: MASTER_KEY,
    now: () => T0,
    sleep: async () => undefined,
  });
  app = buildApp({ context: ctx });
  return { db, ctx, exchange, app };
}

function insertTask(
  database: AppDatabase,
  walletId: number,
  status: string,
): number {
  const result = database.raw
    .prepare(
      `INSERT INTO copy_tasks
       (wallet_id, leader_address, mode, ratio, max_notional_usd, max_leverage,
        max_slippage, status, created_at, updated_at)
       VALUES (?, ?, 'sync', '0.1', '1000', 10, '0.01', ?, ?, ?)`,
    )
    .run(walletId, addr(900), status, T0, T0);
  return Number(result.lastInsertRowid);
}

function insertIntent(
  database: AppDatabase,
  walletId: number,
  status: string,
): void {
  database.raw
    .prepare(
      `INSERT INTO order_intents
       (task_id, wallet_id, coin, cloid, kind, trigger_source, side, qty, limit_px,
        reduce_only, expected_before, target_pos, status, created_at)
       VALUES (1, ?, 'BTC', ?, 'open', 'ws_fill', 'buy', '1', '100', 0, '0', '1', ?, ?)`,
    )
    .run(
      walletId,
      `0x${"a".repeat(32)}`,
      status,
      T0,
    );
}

async function createWalletViaApi(
  application: FastifyInstance,
  exchange: WalletFakeExchange,
  options: {
    name?: string;
    address?: string;
    key?: string;
    isSubaccount?: boolean;
  } = {},
): Promise<{ id: number; address: string; key: string }> {
  const address = (options.address ?? addr(100)).toLowerCase();
  const key = options.key ?? KEY1;
  exchange.allowWallet(address, [key], options.isSubaccount ?? false);
  const response = await application.inject({
    method: "POST",
    url: "/api/wallets",
    payload: {
      name: options.name ?? "Wallet A",
      address,
      privateKey: key,
    },
  });
  expect(response.statusCode).toBe(201);
  const body = response.json() as { id: number; address: string };
  return { id: body.id, address: body.address, key };
}

describe("wallet CRUD API", () => {
  it("creates, lists and reads wallets with a strict public response whitelist", async () => {
    const { app, exchange } = setup();
    const first = await createWalletViaApi(app, exchange, {
      name: "Primary",
      address: addr(101),
    });
    const second = await createWalletViaApi(app, exchange, {
      name: "Secondary",
      address: addr(102),
      key: KEY2,
    });

    for (const response of [
      await app.inject({ method: "GET", url: "/api/wallets" }),
      await app.inject({ method: "GET", url: `/api/wallets/${first.id}` }),
      await app.inject({ method: "GET", url: `/api/wallets/${second.id}` }),
    ]) {
      const text = response.body;
      expect(response.statusCode).toBe(200);
      expect(text).not.toContain(KEY1);
      expect(text).not.toContain(KEY2);
      expect(text).not.toContain("encrypted");
      expect(text).not.toContain("ciphertext");
      expect(text).not.toContain("authTag");
      expect(text).not.toContain('"iv"');
    }
    const list = (await app.inject({ method: "GET", url: "/api/wallets" })).json() as {
      wallets: Array<Record<string, unknown>>;
    };
    expect(list.wallets).toHaveLength(2);
    expect(Object.keys(list.wallets[0] ?? {}).sort()).toEqual([
      "address",
      "createdAt",
      "id",
      "isSubaccount",
      "name",
      "updatedAt",
    ]);
    expect(list.wallets.map((wallet) => wallet.name)).toEqual([
      "Primary",
      "Secondary",
    ]);
  });

  it("stores encrypted keys and never plaintext", async () => {
    const { app, db, exchange, ctx } = setup();
    const wallet = await createWalletViaApi(app, exchange, { address: addr(110) });
    const row = db.raw
      .prepare("SELECT encrypted_private_key, iv, auth_tag FROM wallets WHERE id = ?")
      .get(wallet.id) as Record<string, unknown>;
    expect(String(row.encrypted_private_key)).not.toContain(KEY1);
    expect(String(row.encrypted_private_key)).not.toContain(KEY1.slice(2));
    expect(JSON.stringify(row)).not.toContain(KEY1);
    const signer = await ctx.wallets.signerForWallet(wallet.id);
    expect(signer.privateKey).toBe(KEY1);
    expect(signer.vaultAddress).toBeNull();
  });

  it("rejects duplicate addresses without overwriting the original wallet", async () => {
    const { app, db, exchange } = setup();
    const first = await createWalletViaApi(app, exchange, {
      name: "Original",
      address: addr(103),
    });
    exchange.allowWallet(addr(103), [KEY2]);
    const duplicate = await app.inject({
      method: "POST",
      url: "/api/wallets",
      payload: { name: "Copy", address: addr(103), privateKey: KEY2 },
    });
    expect(duplicate.statusCode).toBe(409);
    expect(duplicate.json()).toMatchObject({
      error: { code: "ADDRESS_EXISTS" },
    });
    expect(db.raw.prepare("SELECT name FROM wallets WHERE id = ?").get(first.id)).toEqual({
      name: "Original",
    });
  });

  it("returns 400/502 role validation failures without echoing private keys", async () => {
    const { app, exchange, db } = setup();
    exchange.failRole(
      addr(104),
      new WalletRoleError(
        "Wallet address must be the main account or a subaccount, not an API Wallet",
      ),
    );
    const apiWallet = await app.inject({
      method: "POST",
      url: "/api/wallets",
      payload: { name: "Bad", address: addr(104), privateKey: KEY1 },
    });
    expect(apiWallet.statusCode).toBe(400);
    expect(apiWallet.json()).toMatchObject({
      error: { code: "WALLET_ROLE_INVALID" },
    });
    expect(apiWallet.body).not.toContain(KEY1);
    expect(apiWallet.body).not.toContain(KEY1.slice(2));

    exchange.allowWallet(addr(105), [KEY2]);
    const unauthorized = await app.inject({
      method: "POST",
      url: "/api/wallets",
      payload: { name: "Bad key", address: addr(105), privateKey: KEY1 },
    });
    expect(unauthorized.statusCode).toBe(400);
    expect(unauthorized.body).not.toContain(KEY1);

    const invalidKey = await app.inject({
      method: "POST",
      url: "/api/wallets",
      payload: { name: "Bad format", address: addr(105), privateKey: "secret-not-a-key" },
    });
    expect(invalidKey.statusCode).toBe(400);
    expect(invalidKey.json()).toMatchObject({
      error: { code: "INVALID_PRIVATE_KEY" },
    });
    expect(invalidKey.body).not.toContain("secret-not-a-key");

    exchange.failRole(addr(106), new Error(`RPC failed while handling ${KEY1}`));
    const external = await app.inject({
      method: "POST",
      url: "/api/wallets",
      payload: { name: "RPC down", address: addr(106), privateKey: KEY1 },
    });
    expect(external.statusCode).toBe(502);
    expect(external.json()).toMatchObject({
      error: { code: "EXTERNAL_VALIDATION_FAILED" },
    });
    expect(external.body).not.toContain(KEY1);
    expect(external.body).not.toContain(KEY1.slice(2));
    expect(db.raw.prepare("SELECT COUNT(*) AS count FROM wallets").get()).toEqual({
      count: 0,
    });
  });

  it("accepts subaccount role and records the routing flag", async () => {
    const { app, exchange, ctx } = setup();
    const wallet = await createWalletViaApi(app, exchange, {
      name: "Sub",
      address: addr(107),
      isSubaccount: true,
    });
    const signer = await ctx.wallets.signerForWallet(wallet.id);
    expect(signer.isSubaccount).toBe(true);
    expect(signer.vaultAddress).toBe(addr(107));
    const detail = await app.inject({
      method: "GET",
      url: `/api/wallets/${wallet.id}`,
    });
    expect(detail.json()).toMatchObject({ isSubaccount: true });
  });

  it("allows renaming during a running task and validates update bodies", async () => {
    const { app, db, exchange } = setup();
    const wallet = await createWalletViaApi(app, exchange, {
      name: "Before",
      address: addr(108),
    });
    const taskId = insertTask(db, wallet.id, "running");
    const response = await app.inject({
      method: "PATCH",
      url: `/api/wallets/${wallet.id}`,
      payload: { name: "After" },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ name: "After" });
    expect(db.raw.prepare("SELECT status FROM copy_tasks WHERE id = ?").get(taskId)).toEqual({
      status: "running",
    });

    const invalid = await app.inject({
      method: "PATCH",
      url: `/api/wallets/${wallet.id}`,
      payload: { name: "x", privateKey: "leak-me-not" },
    });
    expect(invalid.statusCode).toBe(400);
    expect(invalid.body).not.toContain("leak-me-not");
  });
});

describe("wallet private key, address and delete restrictions", () => {
  it("rotates the private key only when the task is stopped and no active intent exists", async () => {
    const { app, db, exchange, ctx } = setup();
    const wallet = await createWalletViaApi(app, exchange, {
      address: addr(120),
    });
    exchange.allowWallet(addr(120), [KEY1, KEY2]);
    const taskId = insertTask(db, wallet.id, "running");

    const running = await app.inject({
      method: "PATCH",
      url: `/api/wallets/${wallet.id}`,
      payload: { privateKey: KEY2 },
    });
    expect(running.statusCode).toBe(409);
    expect((await ctx.wallets.signerForWallet(wallet.id)).privateKey).toBe(KEY1);

    db.raw.prepare("UPDATE copy_tasks SET status = 'stopped' WHERE id = ?").run(taskId);
    insertIntent(db, wallet.id, "prepared");
    const active = await app.inject({
      method: "PATCH",
      url: `/api/wallets/${wallet.id}`,
      payload: { privateKey: KEY2 },
    });
    expect(active.statusCode).toBe(409);
    expect(active.json()).toMatchObject({ error: { code: "ACTIVE_ORDER_INTENTS" } });

    db.raw.prepare("UPDATE order_intents SET status = 'rejected'").run();
    const rotated = await app.inject({
      method: "PATCH",
      url: `/api/wallets/${wallet.id}`,
      payload: { privateKey: KEY2 },
    });
    expect(rotated.statusCode).toBe(200);
    expect(rotated.body).not.toContain(KEY2);
    expect((await ctx.wallets.signerForWallet(wallet.id)).privateKey).toBe(KEY2);
  });

  it("requires stopped task, no active intents and zero followed positions for address changes", async () => {
    const { app, db, exchange } = setup();
    const wallet = await createWalletViaApi(app, exchange, {
      address: addr(121),
    });
    exchange.allowWallet(addr(122), [KEY1]);
    const taskId = insertTask(db, wallet.id, "running");
    db.raw
      .prepare(
        "INSERT INTO followed_coins (task_id, coin, added_at) VALUES (?, 'BTC', ?)",
      )
      .run(taskId, T0);
    exchange.setPosition(addr(121), "BTC", "0.5");

    const running = await app.inject({
      method: "PATCH",
      url: `/api/wallets/${wallet.id}`,
      payload: { address: addr(122) },
    });
    expect(running.statusCode).toBe(409);
    expect(running.json()).toMatchObject({ error: { code: "TASK_NOT_STOPPED" } });

    db.raw.prepare("UPDATE copy_tasks SET status = 'stopped' WHERE id = ?").run(taskId);
    const nonzero = await app.inject({
      method: "PATCH",
      url: `/api/wallets/${wallet.id}`,
      payload: { address: addr(122) },
    });
    expect(nonzero.statusCode).toBe(409);
    expect(nonzero.json()).toMatchObject({ error: { code: "NONZERO_POSITIONS" } });

    exchange.setPosition(addr(121), "BTC", "0");
    const changed = await app.inject({
      method: "PATCH",
      url: `/api/wallets/${wallet.id}`,
      payload: { address: addr(122) },
    });
    expect(changed.statusCode).toBe(200);
    expect(changed.json()).toMatchObject({ address: addr(122) });
    expect(
      db.raw.prepare("SELECT address FROM wallets WHERE id = ?").get(wallet.id),
    ).toEqual({ address: addr(122) });

    const other = await createWalletViaApi(app, exchange, {
      address: addr(123),
      key: KEY2,
    });
    exchange.allowWallet(addr(123), [KEY1]);
    const duplicate = await app.inject({
      method: "PATCH",
      url: `/api/wallets/${wallet.id}`,
      payload: { address: addr(123) },
    });
    expect(duplicate.statusCode).toBe(409);
    expect(duplicate.json()).toMatchObject({ error: { code: "ADDRESS_EXISTS" } });
    expect(
      db.raw.prepare("SELECT address FROM wallets WHERE id = ?").get(other.id),
    ).toEqual({ address: addr(123) });
  });

  it("refuses deleting wallets with active tasks/intents/nonzero followed positions", async () => {
    const { app, db, exchange } = setup();
    const wallet = await createWalletViaApi(app, exchange, {
      address: addr(124),
    });
    const taskId = insertTask(db, wallet.id, "running");
    db.raw
      .prepare(
        "INSERT INTO followed_coins (task_id, coin, added_at) VALUES (?, 'ETH', ?)",
      )
      .run(taskId, T0);
    exchange.setPosition(addr(124), "ETH", "1");

    const running = await app.inject({
      method: "DELETE",
      url: `/api/wallets/${wallet.id}`,
    });
    expect(running.statusCode).toBe(409);
    expect(running.json()).toMatchObject({ error: { code: "TASK_NOT_STOPPED" } });

    db.raw.prepare("UPDATE copy_tasks SET status = 'stopped' WHERE id = ?").run(taskId);
    insertIntent(db, wallet.id, "acked");
    const active = await app.inject({
      method: "DELETE",
      url: `/api/wallets/${wallet.id}`,
    });
    expect(active.statusCode).toBe(409);
    expect(active.json()).toMatchObject({ error: { code: "ACTIVE_ORDER_INTENTS" } });

    db.raw.prepare("UPDATE order_intents SET status = 'settled'").run();
    const nonzero = await app.inject({
      method: "DELETE",
      url: `/api/wallets/${wallet.id}`,
    });
    expect(nonzero.statusCode).toBe(409);
    expect(nonzero.json()).toMatchObject({ error: { code: "NONZERO_POSITIONS" } });

    expect(db.raw.prepare("SELECT COUNT(*) AS count FROM wallets").get()).toEqual({
      count: 1,
    });
    expect(db.raw.prepare("SELECT COUNT(*) AS count FROM copy_tasks").get()).toEqual({
      count: 1,
    });
  });

  it("deletes idle wallets in one transaction and keeps execution log audit rows", async () => {
    const { app, db, exchange } = setup();
    const wallet = await createWalletViaApi(app, exchange, {
      name: "Audit Wallet",
      address: addr(125),
    });
    const taskId = insertTask(db, wallet.id, "stopped");
    db.raw
      .prepare(
        "INSERT INTO locked_coins (task_id, coin, locked_at) VALUES (?, 'SOL', ?)",
      )
      .run(taskId, T0);
    db.raw
      .prepare(
        "INSERT INTO followed_coins (task_id, coin, added_at) VALUES (?, 'BTC', ?)",
      )
      .run(taskId, T0);
    db.raw
      .prepare(
        `INSERT INTO execution_logs
         (task_id, wallet_id, wallet_name, trigger_source, coin, result, created_at)
         VALUES (?, ?, 'Audit Wallet', 'ws_fill', 'BTC', 'filled', ?)`,
      )
      .run(taskId, wallet.id, T0);
    exchange.setPosition(addr(125), "BTC", "0");

    const deleted = await app.inject({
      method: "DELETE",
      url: `/api/wallets/${wallet.id}`,
    });
    expect(deleted.statusCode).toBe(204);
    expect(db.raw.prepare("SELECT COUNT(*) AS count FROM wallets").get()).toEqual({
      count: 0,
    });
    expect(db.raw.prepare("SELECT COUNT(*) AS count FROM copy_tasks").get()).toEqual({
      count: 0,
    });
    expect(db.raw.prepare("SELECT COUNT(*) AS count FROM locked_coins").get()).toEqual({
      count: 0,
    });
    expect(db.raw.prepare("SELECT COUNT(*) AS count FROM followed_coins").get()).toEqual({
      count: 0,
    });
    const log = db.raw
      .prepare("SELECT wallet_name, coin, result FROM execution_logs")
      .get();
    expect(log).toEqual({ wallet_name: "Audit Wallet", coin: "BTC", result: "filled" });

    const missing = await app.inject({
      method: "DELETE",
      url: `/api/wallets/${wallet.id}`,
    });
    expect(missing.statusCode).toBe(404);
  });
});
