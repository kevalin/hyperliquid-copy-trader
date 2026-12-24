import { afterEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";

import { buildApp } from "../src/app.js";
import { createAppContext, type AppContext } from "../src/context.js";
import { AppDatabase } from "../src/db/index.js";
import type {
  AccountState,
  Address,
  ExchangePort,
  WalletRoleResult,
} from "../src/exchange/types.js";

const T0 = 1_700_000_000_000;
const MASTER_KEY = Buffer.alloc(32, 17);
const KEY1 = "0x0000000000000000000000000000000000000000000000000000000000000001";
const addr = (n: number): Address =>
  `0x${String(n).padStart(40, "0")}` as Address;

class SecurityFakeExchange {
  private readonly allowed = new Set<string>();
  allow(address: string): void {
    this.allowed.add(address.toLowerCase());
  }
  async verifyWalletRole(
    addressInput: string,
  ): Promise<WalletRoleResult> {
    const address = addressInput.toLowerCase() as Address;
    if (!this.allowed.has(address)) {
      throw new Error("Wallet account does not exist");
    }
    return {
      kind: "master",
      address,
      masterAddress: null,
      isSubaccount: false,
      vaultAddress: null,
      signerAddress: address,
    };
  }
  async getAccountState(): Promise<AccountState> {
    return {
      time: T0,
      accountValue: "0",
      withdrawable: "0",
      totalMarginUsed: "0",
      positions: [],
    };
  }
}

const fakeMarket = {
  async getMarketContext(): Promise<never> {
    throw new Error("market not used");
  },
};

let db: AppDatabase | null = null;
let app: FastifyInstance | null = null;

afterEach(async () => {
  await app?.close();
  app = null;
  db?.close();
  db = null;
});

function setupContext() {
  db = new AppDatabase(":memory:");
  const exchange = new SecurityFakeExchange();
  const ctx = createAppContext({
    db,
    exchange: exchange as unknown as ExchangePort,
    market: fakeMarket,
    masterKey: MASTER_KEY,
    now: () => T0,
    sleep: async () => undefined,
  });
  return { db, exchange, ctx };
}

function basic(username: string, password: string): string {
  return `Basic ${Buffer.from(`${username}:${password}`).toString("base64")}`;
}

describe("access control", () => {
  it("protects all endpoints when ACCESS_PASSWORD is set and accepts correct Basic credentials", async () => {
    const { db, exchange, ctx } = setupContext();
    exchange.allow(addr(400));
    const wallet = await ctx.wallets.createWallet({
      name: "Private Wallet",
      address: addr(400),
      privateKey: KEY1,
    });
    app = buildApp({
      context: ctx,
      accessPassword: "s3cret",
      maxAuthFailures: 100,
    });

    for (const request of [
      { method: "GET" as const, url: "/api/health" },
      { method: "GET" as const, url: "/api/wallets" },
      { method: "GET" as const, url: `/api/wallets/${wallet.id}` },
    ]) {
      const response = await app.inject(request);
      expect(response.statusCode).toBe(401);
      expect(response.headers["www-authenticate"]).toContain("Basic");
      expect(response.headers["cache-control"]).toBe("no-store");
      expect(response.body).not.toContain("Private Wallet");
      expect(response.body).not.toContain(wallet.address);
    }

    const unauthWrite = await app.inject({
      method: "POST",
      url: "/api/wallets",
      headers: { host: "127.0.0.1:3000" },
      payload: { name: "New", address: addr(401), privateKey: KEY1 },
    });
    expect(unauthWrite.statusCode).toBe(401);
    expect(db.raw.prepare("SELECT COUNT(*) AS count FROM wallets").get()).toEqual({
      count: 1,
    });

    const wrong = await app.inject({
      method: "GET",
      url: "/api/health",
      headers: { authorization: basic("admin", "wrong") },
    });
    expect(wrong.statusCode).toBe(401);
    expect(wrong.headers["cache-control"]).toBe("no-store");

    const correctHealth = await app.inject({
      method: "GET",
      url: "/api/health",
      headers: { authorization: basic("anything", "s3cret") },
    });
    expect(correctHealth.statusCode).toBe(200);
    expect(correctHealth.headers["cache-control"]).toBe("no-store");

    const correctList = await app.inject({
      method: "GET",
      url: "/api/wallets",
      headers: { authorization: basic("user", "s3cret") },
    });
    expect(correctList.statusCode).toBe(200);
    expect(correctList.json()).toMatchObject({
      wallets: [{ id: wallet.id, name: "Private Wallet" }],
    });
    expect(correctList.body).not.toContain("s3cret");
  });

  it("progressively rate-limits repeated authentication failures and blocks even correct credentials", async () => {
    const { ctx } = setupContext();
    let clock = T0;
    app = buildApp({
      context: ctx,
      accessPassword: "correct-horse",
      now: () => clock,
      maxAuthFailures: 5,
    });

    for (let attempt = 1; attempt <= 4; attempt += 1) {
      const response = await app.inject({
        method: "GET",
        url: "/api/health",
        headers: { authorization: basic("user", "wrong") },
      });
      expect(response.statusCode).toBe(401);
    }
    const fifth = await app.inject({
      method: "GET",
      url: "/api/health",
      headers: { authorization: basic("user", "wrong") },
    });
    expect(fifth.statusCode).toBe(429);
    expect(fifth.json()).toMatchObject({
      error: { code: "TOO_MANY_ATTEMPTS" },
    });
    expect(fifth.headers["retry-after"]).toBe("30");

    const blockedCorrect = await app.inject({
      method: "GET",
      url: "/api/health",
      headers: { authorization: basic("user", "correct-horse") },
    });
    expect(blockedCorrect.statusCode).toBe(429);

    clock += 30_000;
    const unblocked = await app.inject({
      method: "GET",
      url: "/api/health",
      headers: { authorization: basic("user", "correct-horse") },
    });
    expect(unblocked.statusCode).toBe(200);
  });
});

describe("request hardening", () => {
  it("rejects disallowed Host headers and permits loopback or explicitly allowed hosts", async () => {
    const { ctx } = setupContext();
    app = buildApp({
      context: ctx,
      allowedHosts: ["copy.local"],
    });

    const allowedDefault = await app.inject({
      method: "GET",
      url: "/api/health",
      headers: { host: "localhost:3000" },
    });
    expect(allowedDefault.statusCode).toBe(200);
    const allowedLoopback = await app.inject({
      method: "GET",
      url: "/api/health",
      headers: { host: "127.0.0.1:3000" },
    });
    expect(allowedLoopback.statusCode).toBe(200);
    const allowedCustom = await app.inject({
      method: "GET",
      url: "/api/health",
      headers: { host: "copy.local:3000" },
    });
    expect(allowedCustom.statusCode).toBe(200);

    const evil = await app.inject({
      method: "GET",
      url: "/api/health",
      headers: { host: "evil.example:3000" },
    });
    expect(evil.statusCode).toBe(403);
    expect(evil.json()).toMatchObject({ error: { code: "INVALID_HOST" } });
    expect(evil.headers["cache-control"]).toBe("no-store");
  });

  it("rejects cross-site write requests without changing wallet state", async () => {
    const { db, exchange, ctx } = setupContext();
    exchange.allow(addr(410));
    exchange.allow(addr(411));
    exchange.allow(addr(412));
    app = buildApp({ context: ctx });
    const payload = {
      name: "Wallet",
      address: addr(410),
      privateKey: KEY1,
    };

    const crossOrigin = await app.inject({
      method: "POST",
      url: "/api/wallets",
      headers: {
        host: "127.0.0.1:3000",
        origin: "http://evil.example",
        "content-type": "application/json",
      },
      payload,
    });
    expect(crossOrigin.statusCode).toBe(403);
    expect(crossOrigin.json()).toMatchObject({
      error: { code: "CROSS_SITE_REQUEST" },
    });
    expect(db.raw.prepare("SELECT COUNT(*) AS count FROM wallets").get()).toEqual({
      count: 0,
    });

    const sameOrigin = await app.inject({
      method: "POST",
      url: "/api/wallets",
      headers: {
        host: "127.0.0.1:3000",
        origin: "http://127.0.0.1:3000",
        "content-type": "application/json",
      },
      payload,
    });
    expect(sameOrigin.statusCode).toBe(201);

    const wrongPort = await app.inject({
      method: "POST",
      url: "/api/wallets",
      headers: {
        host: "127.0.0.1:3000",
        origin: "http://127.0.0.1:4000",
        "content-type": "application/json",
      },
      payload: { name: "Wallet 2", address: addr(411), privateKey: KEY1 },
    });
    expect(wrongPort.statusCode).toBe(403);

    const secFetchSite = await app.inject({
      method: "POST",
      url: "/api/wallets",
      headers: {
        host: "127.0.0.1:3000",
        "sec-fetch-site": "cross-site",
        "content-type": "application/json",
      },
      payload: { name: "Wallet 3", address: addr(412), privateKey: KEY1 },
    });
    expect(secFetchSite.statusCode).toBe(403);

    const nullOrigin = await app.inject({
      method: "POST",
      url: "/api/wallets",
      headers: {
        host: "127.0.0.1:3000",
        origin: "null",
        "content-type": "application/json",
      },
      payload: { name: "Wallet 4", address: addr(412), privateKey: KEY1 },
    });
    expect(nullOrigin.statusCode).toBe(403);
    expect(db.raw.prepare("SELECT COUNT(*) AS count FROM wallets").get()).toEqual({
      count: 1,
    });
  });

  it("accepts only JSON bodies on write endpoints", async () => {
    const { db, exchange, ctx } = setupContext();
    exchange.allow(addr(420));
    app = buildApp({ context: ctx });
    const headers = {
      host: "localhost:3000",
      origin: "http://localhost:3000",
    };

    const textPlain = await app.inject({
      method: "POST",
      url: "/api/wallets",
      headers: { ...headers, "content-type": "text/plain" },
      payload: JSON.stringify({
        name: "Wallet",
        address: addr(420),
        privateKey: KEY1,
      }),
    });
    expect(textPlain.statusCode).toBe(415);
    expect(textPlain.json()).toMatchObject({
      error: { code: "UNSUPPORTED_MEDIA_TYPE" },
    });
    expect(textPlain.headers["cache-control"]).toBe("no-store");

    const patchText = await app.inject({
      method: "PATCH",
      url: "/api/wallets/1",
      headers: { ...headers, "content-type": "text/plain" },
      payload: "{}",
    });
    expect(patchText.statusCode).toBe(415);

    const deleteText = await app.inject({
      method: "DELETE",
      url: "/api/wallets/1",
      headers: { ...headers, "content-type": "text/plain" },
      payload: "x",
    });
    expect(deleteText.statusCode).toBe(415);
    expect(db.raw.prepare("SELECT COUNT(*) AS count FROM wallets").get()).toEqual({
      count: 0,
    });

    const jsonWithCharset = await app.inject({
      method: "POST",
      url: "/api/wallets",
      headers: {
        ...headers,
        "content-type": "application/json; charset=utf-8",
      },
      payload: { name: "Wallet", address: addr(420), privateKey: KEY1 },
    });
    expect(jsonWithCharset.statusCode).toBe(201);
    expect(jsonWithCharset.headers["cache-control"]).toBe("no-store");

    const noBody = await app.inject({
      method: "POST",
      url: "/api/wallets",
      headers,
    });
    expect(noBody.statusCode).toBe(400);
  });

  it("sets Cache-Control: no-store on success and error responses", async () => {
    const { ctx } = setupContext();
    app = buildApp({ context: ctx, accessPassword: "pw" });
    const unauthorized = await app.inject({
      method: "GET",
      url: "/api/wallets",
    });
    expect(unauthorized.headers["cache-control"]).toBe("no-store");
    const health = await app.inject({
      method: "GET",
      url: "/api/health",
      headers: { authorization: basic("u", "pw") },
    });
    expect(health.statusCode).toBe(200);
    expect(health.headers["cache-control"]).toBe("no-store");
    expect(health.headers["x-content-type-options"]).toBe("nosniff");
    const badHost = await app.inject({
      method: "GET",
      url: "/api/health",
      headers: { host: "evil.example", authorization: basic("u", "pw") },
    });
    expect(badHost.statusCode).toBe(403);
    expect(badHost.headers["cache-control"]).toBe("no-store");
  });
});
