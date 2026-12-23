import { describe, expect, it } from "vitest";

import {
  HLAdapter,
  type ExchangeClientLike,
  type HlInfoClientLike,
} from "../src/exchange/hlAdapter.js";
import { WalletRoleError } from "../src/exchange/hlAdapter.js";

const MASTER = "0x1111111111111111111111111111111111111111";
const SUB = "0x2222222222222222222222222222222222222222";
const AGENT = "0x3333333333333333333333333333333333333333";
const KEY_AGENT =
  "0x0000000000000000000000000000000000000000000000000000000000000001";
const KEY_AGENT_ADDRESS = "0x7e5f4552091a69125d5dfcb7b8c2659029395bdf";

interface MockInfoOptions {
  role?: unknown;
  agents?: unknown;
  clearinghouse?: unknown;
  abstraction?: unknown;
  spot?: unknown;
  orders?: unknown;
  fills?: unknown;
}

function makeInfo(options: MockInfoOptions = {}): HlInfoClientLike {
  return {
    userRole: async () => options.role ?? { role: "user" },
    extraAgents: async () => options.agents ?? [],
    clearinghouseState: async () =>
      options.clearinghouse ?? {
        time: 1700000000000,
        marginSummary: {
          accountValue: "1000.5",
          totalMarginUsed: "12.5",
        },
        withdrawable: "987",
        assetPositions: [],
      },
    userAbstraction: async () => options.abstraction ?? "default",
    spotClearinghouseState: async () =>
      options.spot ?? {
        balances: [
          { coin: "USDC", total: "100", hold: "10", entryNtl: "90" },
        ],
      },
    openOrders: async () => options.orders ?? [],
    userFills: async () => options.fills ?? [],
    userFillsByTime: async () => options.fills ?? [],
    meta: async () => ({ universe: [] }),
    allMids: async () => ({}),
    metaAndAssetCtxs: async () => [{ universe: [] }, []],
    orderStatus: async () => ({ status: "unknownOid" }),
  };
}

function makeAdapter(
  info: HlInfoClientLike,
  now = () => 1_700_000_000_000,
): HLAdapter {
  return new HLAdapter({
    info,
    now,
    exchangeFactory: () =>
      ({
        order: async () => ({ status: "ok", response: { data: { statuses: [] } } }),
        updateLeverage: async () => ({ status: "ok" }),
      }) as unknown as ExchangeClientLike,
  });
}

describe("HLAdapter role validation", () => {
  it("accepts a master account whose signing key matches", async () => {
    const adapter = makeAdapter(
      makeInfo({ role: { role: "user" } }),
    );
    const role = await adapter.verifyWalletRole(KEY_AGENT_ADDRESS, KEY_AGENT);
    expect(role.kind).toBe("master");
    expect(role.isSubaccount).toBe(false);
    expect(role.address).toBe(KEY_AGENT_ADDRESS);
    expect(role.masterAddress).toBeNull();
    expect(role.vaultAddress).toBeNull();
  });

  it("accepts a master account with an unexpired authorized agent", async () => {
    const adapter = makeAdapter(
      makeInfo({
        role: { role: "user" },
        agents: [
          { address: KEY_AGENT_ADDRESS, name: "api", validUntil: 1_800_000_000_000 },
        ],
      }),
    );
    const role = await adapter.verifyWalletRole(MASTER, KEY_AGENT);
    expect(role.kind).toBe("master");
  });

  it("rejects an expired or unrelated agent", async () => {
    const adapter = makeAdapter(
      makeInfo({
        role: { role: "user" },
        agents: [
          { address: KEY_AGENT_ADDRESS, name: "api", validUntil: 1_600_000_000_000 },
        ],
      }),
    );
    await expect(adapter.verifyWalletRole(MASTER, KEY_AGENT)).rejects.toThrow(
      /not an authorized agent/,
    );
  });

  it("rejects an API Wallet address as the wallet address", async () => {
    const adapter = makeAdapter(makeInfo({ role: { role: "agent" } }));
    await expect(adapter.verifyWalletRole(MASTER, KEY_AGENT)).rejects.toThrow(
      /not an API Wallet/,
    );
  });

  it("routes a subaccount with its master as vault address", async () => {
    const adapter = makeAdapter(
      makeInfo({
        role: { role: "subAccount", data: { master: MASTER } },
        agents: [
          { address: KEY_AGENT_ADDRESS, name: "api", validUntil: 1_800_000_000_000 },
        ],
      }),
    );
    const role = await adapter.verifyWalletRole(SUB, KEY_AGENT);
    expect(role.kind).toBe("subaccount");
    expect(role.isSubaccount).toBe(true);
    expect(role.address).toBe(SUB);
    expect(role.masterAddress).toBe(MASTER);
    expect(role.vaultAddress).toBe(SUB);
  });

  it("rejects missing accounts and invalid addresses generically", async () => {
    const missing = makeAdapter(makeInfo({ role: { role: "missing" } }));
    await expect(missing.verifyWalletRole(MASTER, KEY_AGENT)).rejects.toBeInstanceOf(
      WalletRoleError,
    );
    await expect(missing.verifyWalletRole("0x123", KEY_AGENT)).rejects.toThrow(
      /Invalid address/,
    );
  });
});

describe("HLAdapter agent expiry lookup", () => {
  it("returns null for the owner signing itself without reading agents", async () => {
    let agentCalls = 0;
    const info = makeInfo({ role: { role: "user" } });
    info.extraAgents = async () => {
      agentCalls += 1;
      return [];
    };
    const adapter = makeAdapter(info);
    await expect(
      adapter.getAgentExpiry(MASTER, `0x${MASTER.slice(2).toUpperCase()}`),
    ).resolves.toBeNull();
    expect(agentCalls).toBe(0);
  });

  it("returns the validUntil timestamp for an agent including expired ones", async () => {
    const adapter = makeAdapter(
      makeInfo({
        role: { role: "user" },
        agents: [
          { address: KEY_AGENT_ADDRESS.toUpperCase(), name: "api", validUntil: 1_600_000_000_000 },
        ],
      }),
    );
    await expect(
      adapter.getAgentExpiry(MASTER, KEY_AGENT_ADDRESS),
    ).resolves.toBe(1_600_000_000_000);
  });

  it("resolves subaccount owner agents and returns null for owner or unknown", async () => {
    const subAdapter = makeAdapter(
      makeInfo({
        role: { role: "subAccount", data: { master: MASTER } },
        agents: [
          { address: KEY_AGENT_ADDRESS, name: "api", validUntil: 1_800_000_000_000 },
        ],
      }),
    );
    await expect(subAdapter.getAgentExpiry(SUB, MASTER)).resolves.toBeNull();
    await expect(
      subAdapter.getAgentExpiry(SUB, KEY_AGENT_ADDRESS),
    ).resolves.toBe(1_800_000_000_000);
    await expect(
      subAdapter.getAgentExpiry(SUB, AGENT),
    ).resolves.toBeNull();

    const noExpiry = makeAdapter(
      makeInfo({
        role: { role: "user" },
        agents: [{ address: KEY_AGENT_ADDRESS, name: "permanent" }],
      }),
    );
    await expect(
      noExpiry.getAgentExpiry(MASTER, KEY_AGENT_ADDRESS),
    ).resolves.toBeNull();
  });

  it("rejects unsupported or missing roles", async () => {
    const missing = makeAdapter(makeInfo({ role: { role: "missing" } }));
    await expect(
      missing.getAgentExpiry(MASTER, KEY_AGENT_ADDRESS),
    ).rejects.toBeInstanceOf(WalletRoleError);
    const agentAddress = makeAdapter(makeInfo({ role: { role: "agent" } }));
    await expect(
      agentAddress.getAgentExpiry(MASTER, KEY_AGENT_ADDRESS),
    ).rejects.toThrow(/not an API Wallet/);
  });
});

describe("HLAdapter account and market data mapping", () => {
  it("maps clearinghouse positions and account summary", async () => {
    const adapter = makeAdapter(
      makeInfo({
        clearinghouse: {
          time: 1700000000123,
          marginSummary: { accountValue: "2500", totalMarginUsed: "100" },
          withdrawable: "2400",
          assetPositions: [
            {
              position: {
                coin: "BTC",
                szi: "0.1",
                entryPx: "60000",
                leverage: { type: "cross", value: 5 },
                liquidationPx: null,
                marginUsed: "1200",
                positionValue: "1000",
                unrealizedPnl: "-3.5",
                returnOnEquity: "-0.01",
              },
            },
            {
              position: {
                coin: "ETH",
                szi: "-2",
                entryPx: "3000",
                leverage: { type: "isolated", value: 10 },
                liquidationPx: "4000",
                marginUsed: "500",
                positionValue: "6000",
                unrealizedPnl: "10",
                returnOnEquity: "0.02",
              },
            },
          ],
        },
      }),
    );

    const account = await adapter.getAccountState(MASTER);
    expect(account).toMatchObject({
      time: 1700000000123,
      accountValue: "2500",
      withdrawable: "2400",
      totalMarginUsed: "100",
    });
    expect(account.positions).toHaveLength(2);
    expect(account.positions[0]).toMatchObject({
      coin: "BTC",
      szi: "0.1",
      leverageType: "cross",
      leverage: 5,
    });
    expect(account.positions[1]).toMatchObject({
      coin: "ETH",
      szi: "-2",
      leverageType: "isolated",
      leverage: 10,
    });
  });

  it("maps spot balances and reads user abstraction", async () => {
    const adapter = makeAdapter(
      makeInfo({
        abstraction: "unifiedAccount",
        spot: {
          balances: [
            { coin: "USDC", total: "250", hold: "20", entryNtl: "230" },
          ],
        },
      }),
    );
    expect(await adapter.getUserAbstraction(MASTER)).toBe("unifiedAccount");
    expect(await adapter.getSpotState(MASTER)).toEqual({
      balances: [{ coin: "USDC", total: "250", hold: "20", entryNtl: "230" }],
    });
  });

  it("maps open orders and sorts fills newest first", async () => {
    const adapter = makeAdapter(
      makeInfo({
        orders: [
          {
            coin: "BTC",
            side: "B",
            limitPx: "100000",
            sz: "0.01",
            oid: 7,
            timestamp: 55,
            reduceOnly: false,
            origSz: "0.02",
            cloid: "0x" + "a".repeat(32),
          },
        ],
        fills: [
          {
            coin: "BTC",
            side: "B",
            px: "100",
            sz: "1",
            time: 10,
            fee: "0.1",
            closedPnl: "0",
            startPosition: "0",
          },
          {
            coin: "ETH",
            side: "A",
            px: "50",
            sz: "2",
            time: 20,
            fee: "0.2",
            closedPnl: "1",
            startPosition: "2",
          },
        ],
      }),
    );
    const orders = await adapter.getOpenOrders(MASTER);
    expect(orders).toEqual([
      {
        coin: "BTC",
        side: "buy",
        limitPx: "100000",
        sz: "0.01",
        oid: 7,
        timestamp: 55,
        reduceOnly: false,
        origSz: "0.02",
        cloid: "0x" + "a".repeat(32),
      },
    ]);
    const fills = await adapter.getUserFills(MASTER);
    expect(fills.map((f) => f.time)).toEqual([20, 10]);
    expect(fills[0]?.side).toBe("sell");
  });

  it("maps leader positions, equity and entry prices", async () => {
    const adapter = makeAdapter(
      makeInfo({
        clearinghouse: {
          time: 123,
          marginSummary: { accountValue: "54321.75" },
          assetPositions: [
            { position: { coin: "BTC", szi: "0.5", entryPx: "92000.5" } },
            { position: { coin: "ETH", szi: "-2" } },
          ],
        },
      }),
    );
    expect(await adapter.getLeaderPositions(MASTER)).toEqual({
      time: 123,
      positions: { BTC: "0.5", ETH: "-2" },
      leverages: {
        BTC: { leverage: 1, isCross: true },
        ETH: { leverage: 1, isCross: true },
      },
      accountValue: "54321.75",
      entryPrices: { BTC: "92000.5" },
    });
  });

  it("falls back safely when leader equity or entry price is missing", async () => {
    const adapter = makeAdapter(
      makeInfo({
        clearinghouse: {
          time: 124,
          assetPositions: [
            { position: { coin: "BTC", szi: "0.5", entryPx: null } },
          ],
        },
      }),
    );
    expect(await adapter.getLeaderPositions(MASTER)).toMatchObject({
      accountValue: "0",
      entryPrices: {},
    });
  });
});
