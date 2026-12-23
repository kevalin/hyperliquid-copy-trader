import { afterEach, describe, expect, it } from "vitest";

import type { AlertNotifier, AlertEvent } from "../src/alerts/alertNotifier.js";
import { AppDatabase } from "../src/db/index.js";
import type { ExchangePort, WalletSigner } from "../src/exchange/types.js";
import { WalletHealthMonitor } from "../src/services/walletHealthMonitor.js";

const T0 = 1_700_000_000_000;
const HOUR = 3_600_000;
const databases: AppDatabase[] = [];

afterEach(() => {
  for (const db of databases.splice(0)) {
    db.close();
  }
});

function setup(wallets = 1) {
  const db = new AppDatabase(":memory:");
  databases.push(db);
  const addresses: string[] = [];
  for (let i = 1; i <= wallets; i += 1) {
    const address = `0x${String(i).padStart(40, "0")}`;
    addresses.push(address);
    db.raw
      .prepare(
        `INSERT INTO wallets
         (id, name, address, is_subaccount, encrypted_private_key, iv, auth_tag, created_at, updated_at)
         VALUES (?, ?, ?, 0, 'x', 'y', 'z', ?, ?)`,
      )
      .run(i, `Wallet ${i}`, address, T0, T0);
  }
  const events: AlertEvent[] = [];
  const alerts = {
    async notify(event: AlertEvent) {
      events.push(event);
    },
  } as unknown as AlertNotifier;
  return { db, addresses, events, alerts };
}

function signer(address: string): WalletSigner {
  return {
    address: address as `0x${string}`,
    privateKey:
      "0x0000000000000000000000000000000000000000000000000000000000000001",
    isSubaccount: false,
    vaultAddress: null,
  };
}

describe("WalletHealthMonitor", () => {
  it("warns for an agent expiring within 48h and errors when expired", async () => {
    const { db, addresses, events, alerts } = setup(2);
    const expiries = new Map<string, number | null>([
      [addresses[0] as string, T0 + 24 * HOUR],
      [addresses[1] as string, T0 - HOUR],
    ]);
    const exchange = {
      getAgentExpiry: async (walletAddress: string) =>
        expiries.get(walletAddress) ?? null,
    } as unknown as ExchangePort;
    const monitor = new WalletHealthMonitor({
      db,
      exchange,
      signerForWallet: async (walletId) => signer(addresses[walletId - 1] as string),
      alerts,
      now: () => T0,
    });
    const result = await monitor.checkNow();
    expect(result).toEqual({ checked: 2, alerts: 2, failures: 0 });
    expect(events).toHaveLength(2);
    expect(events[0]).toMatchObject({
      key: "agent_expiry:1",
      severity: "warn",
      details: {
        walletId: 1,
        walletAddress: addresses[0],
        validUntil: T0 + 24 * HOUR,
        remainingMs: 24 * HOUR,
        expired: false,
      },
    });
    expect(events[1]).toMatchObject({
      key: "agent_expiry:2",
      severity: "error",
      details: {
        walletId: 2,
        remainingMs: -HOUR,
        expired: true,
      },
    });
  });

  it("does not alert when the signer is the wallet owner or expiry is beyond 48h", async () => {
    const { db, addresses, events, alerts } = setup(2);
    const exchange = {
      getAgentExpiry: async (walletAddress: string) => {
        if (walletAddress === addresses[0]) {
          return null;
        }
        return T0 + 48 * HOUR + 1;
      },
    } as unknown as ExchangePort;
    const monitor = new WalletHealthMonitor({
      db,
      exchange,
      signerForWallet: async (walletId) => signer(addresses[walletId - 1] as string),
      alerts,
      now: () => T0,
    });
    await expect(monitor.checkNow()).resolves.toEqual({
      checked: 2,
      alerts: 0,
      failures: 0,
    });
    expect(events).toHaveLength(0);
  });

  it("alerts at exactly the 48h boundary", async () => {
    const { db, addresses, events, alerts } = setup(1);
    const exchange = {
      getAgentExpiry: async () => T0 + 48 * HOUR,
    } as unknown as ExchangePort;
    const monitor = new WalletHealthMonitor({
      db,
      exchange,
      signerForWallet: async () => signer(addresses[0] as string),
      alerts,
      now: () => T0,
    });
    await monitor.checkNow();
    expect(events).toHaveLength(1);
    expect(events[0]?.key).toBe("agent_expiry:1");
  });

  it("isolates read failures and continues with other wallets", async () => {
    const { db, addresses, events, alerts } = setup(2);
    const logs: Array<{ message: string; context?: Record<string, unknown> }> = [];
    const exchange = {
      getAgentExpiry: async (walletAddress: string) => {
        if (walletAddress === addresses[0]) {
          throw new Error("rpc unavailable");
        }
        return T0 + HOUR;
      },
    } as unknown as ExchangePort;
    const monitor = new WalletHealthMonitor({
      db,
      exchange,
      signerForWallet: async (walletId) => signer(addresses[walletId - 1] as string),
      alerts,
      now: () => T0,
      log: (_level, message, context) => {
        logs.push({ message, ...(context ? { context } : {}) });
      },
    });
    await expect(monitor.checkNow()).resolves.toEqual({
      checked: 2,
      alerts: 1,
      failures: 1,
    });
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ key: "agent_expiry:2" });
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatchObject({
      message: "wallet health check failed",
      context: { walletId: 1, error: "rpc unavailable" },
    });
  });

  it("is a safe no-op when the exchange has no expiry capability", async () => {
    const { db, events, alerts } = setup(1);
    const monitor = new WalletHealthMonitor({
      db,
      exchange: {} as unknown as ExchangePort,
      signerForWallet: async () => signer("0x0000000000000000000000000000000000000001"),
      alerts,
    });
    await expect(monitor.checkNow()).resolves.toEqual({
      checked: 0,
      alerts: 0,
      failures: 0,
    });
    expect(events).toHaveLength(0);
  });

  it("starts and stops its periodic timer cleanly", async () => {
    const { db, addresses, events, alerts } = setup(1);
    const exchange = {
      getAgentExpiry: async () => T0 + HOUR,
    } as unknown as ExchangePort;
    const monitor = new WalletHealthMonitor({
      db,
      exchange,
      signerForWallet: async () => signer(addresses[0] as string),
      alerts,
      now: () => T0,
      checkIntervalMs: 60_000,
    });
    monitor.start();
    monitor.start();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(events).toHaveLength(1);
    monitor.stop();
    monitor.stop();
  });
});
