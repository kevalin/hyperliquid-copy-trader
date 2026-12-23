import { describe, expect, it } from "vitest";

import {
  HLAdapter,
  type ExchangeClientLike,
  type HlInfoClientLike,
} from "../src/exchange/hlAdapter.js";
import type { Cloid, WalletSigner } from "../src/exchange/types.js";

const USER = "0x1111111111111111111111111111111111111111";
const KEY = "0x0000000000000000000000000000000000000000000000000000000000000001";
const SIGNER: WalletSigner = {
  address: USER,
  privateKey: KEY,
  isSubaccount: false,
  vaultAddress: null,
};
const CLOID = `0x${"a".repeat(32)}` as Cloid;

const META = {
  universe: [
    { name: "BTC", szDecimals: 5, maxLeverage: 40 },
    { name: "ETH", szDecimals: 4, maxLeverage: 25 },
  ],
};

function makeInfo(
  statusResponses: unknown[] = [],
  meta: unknown = META,
): HlInfoClientLike {
  const queue = [...statusResponses];
  return {
    userRole: async () => ({ role: "user" }),
    extraAgents: async () => [],
    clearinghouseState: async () => ({ assetPositions: [] }),
    userAbstraction: async () => "default",
    spotClearinghouseState: async () => ({ balances: [] }),
    openOrders: async () => [],
    userFills: async () => [],
    userFillsByTime: async () => [],
    meta: async () => meta,
    allMids: async () => ({}),
    metaAndAssetCtxs: async () => [META, []],
    orderStatus: async () =>
      queue.shift() ?? { status: "unknownOid" },
  };
}

function makeAdapter(
  orderImpl: (params: Record<string, unknown>) => Promise<unknown>,
  statusResponses: unknown[] = [],
  info: HlInfoClientLike = makeInfo(statusResponses),
) {
  const orderCalls: Array<Record<string, unknown>> = [];
  const leverageCalls: Array<Record<string, unknown>> = [];
  const adapter = new HLAdapter({
    info,
    exchangeFactory: () =>
      ({
        order: async (params: Record<string, unknown>) => {
          orderCalls.push(params);
          return orderImpl(params);
        },
        updateLeverage: async (params: Record<string, unknown>) => {
          leverageCalls.push(params);
          return { status: "ok" };
        },
      }) as unknown as ExchangeClientLike,
  });
  return { adapter, orderCalls, leverageCalls };
}

const REQUEST = {
  coin: "BTC",
  side: "buy" as const,
  qty: "1",
  limitPx: "100",
  reduceOnly: false,
  cloid: CLOID,
};

function orderOk(status: unknown): unknown {
  return { status: "ok", response: { data: { statuses: [status] } } };
}

describe("HLAdapter IOC order parsing", () => {
  it("sends the exact IOC order parameters and maps a full fill", async () => {
    const { adapter, orderCalls } = makeAdapter(async () =>
      orderOk({
        filled: { totalSz: "1.0", avgPx: "99.5", oid: 77 },
      }),
    );
    const result = await adapter.placeIocOrder(SIGNER, REQUEST);
    expect(orderCalls).toEqual([
      {
        orders: [
          {
            a: 0,
            b: true,
            p: "100",
            s: "1",
            r: false,
            t: { limit: { tif: "Ioc" } },
            c: CLOID,
          },
        ],
        grouping: "na",
      },
    ]);
    expect(result).toEqual({
      status: "filled",
      orderId: 77,
      filledQty: "1.0",
      avgPx: "99.5",
      error: null,
      failureKind: null,
    });
  });

  it("maps partial fills and uses the market asset index", async () => {
    const { adapter, orderCalls } = makeAdapter(async () =>
      orderOk({
        filled: { totalSz: "0.4", avgPx: "100.1", oid: 78 },
      }),
    );
    const result = await adapter.placeIocOrder(SIGNER, {
      ...REQUEST,
      coin: "ETH",
      qty: "1",
    });
    expect(orderCalls[0]?.orders).toEqual([
      expect.objectContaining({ a: 1 }),
    ]);
    expect(result).toMatchObject({
      status: "partial",
      orderId: 78,
      filledQty: "0.4",
      avgPx: "100.1",
      error: null,
    });
  });

  it("preserves raw rejection errors", async () => {
    const { adapter } = makeAdapter(async () =>
      orderOk({ error: "Insufficient margin to place order" }),
    );
    const result = await adapter.placeIocOrder(SIGNER, REQUEST);
    expect(result).toEqual({
      status: "rejected",
      orderId: null,
      filledQty: "0",
      avgPx: null,
      error: "Insufficient margin to place order",
      failureKind: "api",
    });
  });

  it("treats a duplicate cloid response as unknown, never as a new fill", async () => {
    const { adapter } = makeAdapter(async () =>
      orderOk({ error: "Order has already been placed or canceled." }),
    );
    const result = await adapter.placeIocOrder(SIGNER, REQUEST);
    expect(result).toMatchObject({
      status: "unknown",
      filledQty: "0",
      error: "Order has already been placed or canceled.",
      failureKind: "duplicate_cloid",
    });
  });

  it("classifies authentication failures as rejected with the original message", async () => {
    const { adapter } = makeAdapter(async () => {
      const error = new Error("User 0x1111111111111111111111111111111111111111 does not exist");
      error.name = "ApiRequestError";
      throw error;
    });
    const result = await adapter.placeIocOrder(SIGNER, REQUEST);
    expect(result).toMatchObject({
      status: "rejected",
      failureKind: "auth",
      error: "User 0x1111111111111111111111111111111111111111 does not exist",
    });
  });

  it("classifies transport failures as unknown", async () => {
    const { adapter } = makeAdapter(async () => {
      const error = new Error("Request timed out after 9000 ms");
      error.name = "HttpRequestError";
      throw error;
    });
    const result = await adapter.placeIocOrder(SIGNER, REQUEST);
    expect(result).toMatchObject({
      status: "unknown",
      failureKind: "transport",
      error: "Request timed out after 9000 ms",
    });
  });

  it("maps malformed or empty responses to unknown", async () => {
    const empty = makeAdapter(async () => orderOk(undefined));
    expect(await empty.adapter.placeIocOrder(SIGNER, REQUEST)).toMatchObject({
      status: "unknown",
      failureKind: "unexpected",
    });
    const stringStatus = makeAdapter(async () => orderOk("waitingForFill"));
    expect(await stringStatus.adapter.placeIocOrder(SIGNER, REQUEST)).toMatchObject({
      status: "unknown",
      failureKind: "unexpected",
      error: "Unexpected order status: waitingForFill",
    });
  });

  it("queries order status and derives filled quantity from original minus remaining size", async () => {
    const { adapter, orderCalls } = makeAdapter(
      async () => orderOk({ error: "unused" }),
      [
        {
          status: "order",
          order: {
            status: "filled",
            order: { oid: 91, origSz: "1.0", sz: "0.0" },
          },
        },
        {
          status: "order",
          order: {
            status: "canceled",
            order: { oid: 92, origSz: "1.0", sz: "0.6" },
          },
        },
        { status: "unknownOid" },
      ],
    );
    expect(await adapter.queryOrderStatus(USER, CLOID)).toEqual({
      status: "found",
      orderStatus: "filled",
      orderId: 91,
      filledQty: "1",
      avgPx: null,
    });
    expect(await adapter.queryOrderStatus(USER, CLOID)).toEqual({
      status: "found",
      orderStatus: "canceled",
      orderId: 92,
      filledQty: "0.4",
      avgPx: null,
    });
    expect(await adapter.queryOrderStatus(USER, CLOID)).toEqual({
      status: "unknown",
      orderStatus: null,
      orderId: null,
      filledQty: null,
      avgPx: null,
    });
    expect(orderCalls).toHaveLength(0);
  });

  it("uses the asset index for leverage updates", async () => {
    const { adapter, leverageCalls } = makeAdapter(
      async () => orderOk(undefined),
    );
    await adapter.updateLeverage(SIGNER, "ETH", 5, true);
    expect(leverageCalls).toEqual([{ asset: 1, isCross: true, leverage: 5 }]);
  });
});
