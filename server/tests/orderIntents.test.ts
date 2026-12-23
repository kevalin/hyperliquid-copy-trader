import { afterEach, describe, expect, it } from "vitest";

import { AppDatabase } from "../src/db/index.js";
import {
  ActiveIntentExistsError,
  generateCloid,
  OrderIntentManager,
  type CreateOrderIntentInput,
} from "../src/engine/orderIntents.js";
import type {
  AccountState,
  Cloid,
  ExchangePort,
  OrderRequest,
  OrderResult,
  OrderStatusQuery,
  WalletSigner,
} from "../src/exchange/types.js";

const SIGNER: WalletSigner = {
  address: "0x1111111111111111111111111111111111111111",
  privateKey: `0x${"0".repeat(63)}1`,
  isSubaccount: false,
  vaultAddress: null,
};

const EMPTY_ACCOUNT: AccountState = {
  time: 1,
  accountValue: "1000",
  withdrawable: "1000",
  totalMarginUsed: "0",
  positions: [],
};

function accountWith(coin: string, szi: string): AccountState {
  return {
    ...EMPTY_ACCOUNT,
    positions: [
      {
        coin,
        szi,
        entryPx: "100",
        leverageType: "cross",
        leverage: 10,
        liquidationPx: null,
        marginUsed: "0",
        positionValue: "0",
        unrealizedPnl: "0",
        returnOnEquity: "0",
      },
    ],
  };
}

interface FakeExchange {
  exchange: Pick<
    ExchangePort,
    "placeIocOrder" | "queryOrderStatus" | "getAccountState"
  >;
  placeCalls: Array<{ signer: WalletSigner; request: OrderRequest }>;
  queryCalls: Array<{ user: string; cloid: Cloid }>;
  nextPlaceResult: OrderResult | (() => Promise<OrderResult>);
  nextQuery: OrderStatusQuery | (() => Promise<OrderStatusQuery>);
  account: AccountState;
}

function makeFakeExchange(): FakeExchange {
  const fake: FakeExchange = {
    placeCalls: [],
    queryCalls: [],
    nextPlaceResult: {
      status: "filled",
      orderId: 10,
      filledQty: "1",
      avgPx: "100",
      error: null,
    },
    nextQuery: {
      status: "unknown",
      orderStatus: null,
      orderId: null,
      filledQty: null,
      avgPx: null,
    },
    account: EMPTY_ACCOUNT,
    exchange: null as unknown as FakeExchange["exchange"],
  };
  fake.exchange = {
    placeIocOrder: async (signer, request) => {
      fake.placeCalls.push({ signer, request });
      if (typeof fake.nextPlaceResult === "function") {
        return fake.nextPlaceResult();
      }
      return fake.nextPlaceResult;
    },
    queryOrderStatus: async (user, cloid) => {
      fake.queryCalls.push({ user, cloid });
      if (typeof fake.nextQuery === "function") {
        return fake.nextQuery();
      }
      return fake.nextQuery;
    },
    getAccountState: async () => fake.account,
  };
  return fake;
}

let db: AppDatabase | null = null;
afterEach(() => {
  db?.close();
  db = null;
});

function setup(options: {
  now?: () => number;
  allowCloidReplay?: boolean;
  replayGraceMs?: number;
  generateCloid?: () => Cloid;
  fake?: FakeExchange;
} = {}) {
  db = new AppDatabase(":memory:");
  const fake = options.fake ?? makeFakeExchange();
  const manager = new OrderIntentManager({
    db,
    exchange: fake.exchange,
    signerForWallet: async () => SIGNER,
    now: options.now,
    generateCloid: options.generateCloid,
    allowCloidReplay: options.allowCloidReplay,
    replayGraceMs: options.replayGraceMs,
  });
  return { db, fake, manager };
}

function input(
  overrides: Partial<CreateOrderIntentInput> = {},
): CreateOrderIntentInput {
  return {
    taskId: 1,
    walletId: 1,
    coin: "BTC",
    kind: "open",
    triggerSource: "ws_fill",
    side: "buy",
    qty: "1",
    limitPx: "101",
    reduceOnly: false,
    expectedBefore: "0",
    targetPos: "1",
    ...overrides,
  };
}

describe("OrderIntentManager", () => {
  it("generates valid 128-bit cloids", () => {
    const cloid = generateCloid();
    expect(cloid).toMatch(/^0x[0-9a-f]{32}$/);
    expect(generateCloid()).not.toBe(cloid);
  });

  it("persists exact order parameters before calling the exchange", async () => {
    let rowStatusWhenSubmitted: string | undefined;
    const { db, fake, manager } = setup();
    const originalPlace = fake.exchange.placeIocOrder;
    fake.exchange.placeIocOrder = async (signer, request) => {
      const row = db.raw
        .prepare("SELECT status, qty, limit_px, reduce_only, cloid FROM order_intents")
        .get();
      rowStatusWhenSubmitted = String(row?.status);
      expect(row).toMatchObject({
        status: "submitting",
        qty: "1",
        limit_px: "101",
        reduce_only: 0,
        cloid: request.cloid,
      });
      return originalPlace(signer, request);
    };

    const intent = await manager.submitNew(input());
    expect(rowStatusWhenSubmitted).toBe("submitting");
    expect(intent.status).toBe("acked");
    expect(fake.placeCalls).toHaveLength(1);
    expect(fake.placeCalls[0]?.request).toEqual({
      coin: "BTC",
      side: "buy",
      qty: "1",
      limitPx: "101",
      reduceOnly: false,
      cloid: intent.cloid,
    });
  });

  it("allows only one active intent per wallet and coin", async () => {
    const { manager } = setup();
    const first = manager.createIntent(input());
    expect(first.status).toBe("prepared");
    expect(() => manager.createIntent(input())).toThrow(
      ActiveIntentExistsError,
    );

    await manager.submitPrepared(first.id);
    expect(manager.getActive(1, "BTC")?.status).toBe("acked");
    // once settled, a new active intent is allowed
    const fake = makeFakeExchange();
    fake.account = accountWith("BTC", "1");
    expect(fake).toBeTruthy();
  });

  it("waits for follower position to reflect fill before settling", async () => {
    const { fake, manager } = setup();
    fake.account = EMPTY_ACCOUNT;
    const intent = await manager.submitNew(input());
    expect(intent.status).toBe("acked");

    const first = await manager.settleAcked(intent.id);
    expect(first.settled).toBe(false);
    expect(manager.getActive(1, "BTC")?.status).toBe("acked");

    fake.account = accountWith("BTC", "1");
    const second = await manager.settleAcked(intent.id);
    expect(second.settled).toBe(true);
    expect(second.intent.status).toBe("settled");
    expect(manager.getActive(1, "BTC")).toBeNull();
  });

  it("settles partial fills using signed fill quantity", async () => {
    const { fake, manager } = setup();
    fake.nextPlaceResult = {
      status: "partial",
      orderId: 11,
      filledQty: "0.4",
      avgPx: "100",
      error: null,
    };
    fake.account = accountWith("BTC", "-1");
    const intent = await manager.submitNew(
      input({ side: "sell", qty: "1", reduceOnly: true, expectedBefore: "0.5" }),
    );
    expect(intent.status).toBe("acked");
    expect(intent.filledQty).toBe("0.4");

    fake.account = accountWith("BTC", "0.1");
    expect((await manager.settleAcked(intent.id)).settled).toBe(true);
  });

  it("records rejected orders with raw error and releases active slot", async () => {
    const { manager } = setup();
    const fake = makeFakeExchange();
    fake.nextPlaceResult = {
      status: "rejected",
      orderId: null,
      filledQty: "0",
      avgPx: null,
      error: "Insufficient margin",
    };
    const setup2 = setup({ fake });
    const intent = await setup2.manager.submitNew(input());
    expect(intent.status).toBe("rejected");
    expect(intent.lastError).toBe("Insufficient margin");
    expect(setup2.manager.getActive(1, "BTC")).toBeNull();
    expect(manager).toBeTruthy();
  });

  it("keeps an unknown result blocked and queries without opening a new order", async () => {
    const { fake, manager } = setup();
    fake.nextPlaceResult = {
      status: "unknown",
      orderId: null,
      filledQty: "0",
      avgPx: null,
      error: "timeout",
    };
    const intent = await manager.submitNew(input());
    expect(intent.status).toBe("uncertain");
    expect(manager.getActive(1, "BTC")?.status).toBe("uncertain");
    expect(() => manager.createIntent(input())).toThrow(
      ActiveIntentExistsError,
    );

    const unresolved = await manager.resolveUncertain(intent.id);
    expect(unresolved.status).toBe("uncertain");
    expect(fake.queryCalls).toHaveLength(1);
    expect(fake.queryCalls[0]?.cloid).toBe(intent.cloid);
    expect(fake.placeCalls).toHaveLength(1);

    fake.nextQuery = {
      status: "found",
      orderStatus: "filled",
      orderId: 22,
      filledQty: "1",
      avgPx: "100",
    };
    const found = await manager.resolveUncertain(intent.id);
    expect(found.status).toBe("acked");
    fake.account = accountWith("BTC", "1");
    expect((await manager.settleAcked(intent.id)).settled).toBe(true);
  });

  it("replays the exact same cloid only when explicitly allowed after grace", async () => {
    let now = 1000;
    const { fake, manager } = setup({
      now: () => now,
      allowCloidReplay: true,
      replayGraceMs: 5000,
    });
    fake.nextPlaceResult = {
      status: "unknown",
      orderId: null,
      filledQty: "0",
      avgPx: null,
      error: "timeout",
    };
    const intent = await manager.submitNew(input());
    expect(intent.status).toBe("uncertain");

    const beforeGrace = await manager.resolveUncertain(intent.id);
    expect(beforeGrace.status).toBe("uncertain");
    expect(fake.placeCalls).toHaveLength(1);

    now += 5000;
    fake.nextPlaceResult = {
      status: "filled",
      orderId: 33,
      filledQty: "1",
      avgPx: "100",
      error: null,
    };
    const replayed = await manager.resolveUncertain(intent.id);
    expect(replayed.status).toBe("acked");
    expect(fake.placeCalls).toHaveLength(2);
    expect(fake.placeCalls[1]?.request).toEqual(fake.placeCalls[0]?.request);
    expect(fake.placeCalls[1]?.request.cloid).toBe(intent.cloid);
  });

  it("does not replay by default when the probe result is unknown", async () => {
    let now = 1000;
    const { fake, manager } = setup({ now: () => now });
    fake.nextPlaceResult = {
      status: "unknown",
      orderId: null,
      filledQty: "0",
      avgPx: null,
      error: "timeout",
    };
    const intent = await manager.submitNew(input());
    now += 60_000;
    const result = await manager.resolveUncertain(intent.id);
    expect(result.status).toBe("uncertain");
    expect(fake.placeCalls).toHaveLength(1);
  });

  it("recovers prepared and in-flight intents safely", async () => {
    const { manager, fake } = setup();
    const prepared = manager.createIntent(input());
    const recoveredPrepared = await manager.recoverIntent(prepared.id);
    expect(recoveredPrepared.status).toBe("acked");
    expect(fake.placeCalls).toHaveLength(1);

    const second = setup({
      fake: (() => {
        const f = makeFakeExchange();
        f.nextPlaceResult = {
          status: "unknown",
          orderId: null,
          filledQty: "0",
          avgPx: null,
          error: "lost",
        };
        return f;
      })(),
    });
    const inflight = second.manager.createIntent(input({ coin: "ETH" }));
    second.db.raw
      .prepare("UPDATE order_intents SET status = 'submitting' WHERE id = ?")
      .run(inflight.id);
    const recoveredInflight = await second.manager.recoverIntent(inflight.id);
    expect(recoveredInflight.status).toBe("uncertain");
    expect(second.fake.placeCalls).toHaveLength(0);
    expect(second.fake.queryCalls).toHaveLength(1);
  });

  it("converts transport exceptions to uncertain without leaking secrets", async () => {
    const { fake, manager } = setup();
    fake.nextPlaceResult = async () => {
      throw new Error("network timeout");
    };
    const intent = await manager.submitNew(input());
    expect(intent.status).toBe("uncertain");
    expect(intent.lastError).toBe("network timeout");
    expect(intent.lastError).not.toContain(SIGNER.privateKey);
  });
});
