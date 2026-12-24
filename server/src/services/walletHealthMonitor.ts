import type { AlertEvent, AlertNotifier } from "../alerts/alertNotifier.js";
import type { AppDatabase } from "../db/index.js";
import type { ExchangePort, WalletSigner } from "../exchange/types.js";

export interface WalletHealthMonitorOptions {
  readonly db: AppDatabase;
  readonly exchange: ExchangePort;
  readonly signerForWallet: (walletId: number) => Promise<WalletSigner>;
  readonly alerts: AlertNotifier;
  readonly now?: (() => number) | undefined;
  readonly expiryWarningMs?: number | undefined;
  readonly checkIntervalMs?: number | undefined;
  readonly log?:
    | ((
        level: "warn" | "error",
        message: string,
        context?: Record<string, unknown>,
      ) => void)
    | undefined;
}

export interface WalletHealthCheckResult {
  readonly checked: number;
  readonly alerts: number;
  readonly failures: number;
}

const DEFAULT_EXPIRY_WARNING_MS = 48 * 60 * 60 * 1000;
const DEFAULT_CHECK_INTERVAL_MS = 60_000;

function safeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Periodically inspects authorized API Wallet (agent) expiries for every
 * stored wallet and raises agent_expiry alerts when an agent is expired or
 * expires within 48 hours. Read failures are non-fatal and isolated per
 * wallet.
 */
export class WalletHealthMonitor {
  private readonly db: AppDatabase;
  private readonly exchange: ExchangePort;
  private readonly signerForWallet: (walletId: number) => Promise<WalletSigner>;
  private readonly alerts: AlertNotifier;
  private readonly now: () => number;
  private readonly expiryWarningMs: number;
  private readonly checkIntervalMs: number;
  private readonly log: NonNullable<WalletHealthMonitorOptions["log"]>;
  private timer: ReturnType<typeof setInterval> | null = null;
  private started = false;
  private checking = false;

  constructor(options: WalletHealthMonitorOptions) {
    this.db = options.db;
    this.exchange = options.exchange;
    this.signerForWallet = options.signerForWallet;
    this.alerts = options.alerts;
    this.now = options.now ?? (() => Date.now());
    this.expiryWarningMs =
      options.expiryWarningMs ?? DEFAULT_EXPIRY_WARNING_MS;
    this.checkIntervalMs =
      options.checkIntervalMs ?? DEFAULT_CHECK_INTERVAL_MS;
    this.log = options.log ?? (() => undefined);
  }

  start(): void {
    if (this.started) {
      return;
    }
    this.started = true;
    void this.checkNow();
    if (this.checkIntervalMs > 0) {
      this.timer = setInterval(() => {
        void this.checkNow();
      }, this.checkIntervalMs);
    }
  }

  stop(): void {
    this.started = false;
    if (this.timer !== null) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  async checkNow(): Promise<WalletHealthCheckResult> {
    if (this.checking) {
      return { checked: 0, alerts: 0, failures: 0 };
    }
    if (typeof this.exchange.getAgentExpiry !== "function") {
      return { checked: 0, alerts: 0, failures: 0 };
    }
    this.checking = true;
    let checked = 0;
    let alerts = 0;
    let failures = 0;
    try {
      const wallets = this.db.raw
        .prepare(
          `SELECT id, name, address
           FROM wallets
           ORDER BY id`,
        )
        .all() as Array<{ id: number; name: string; address: string }>;
      for (const wallet of wallets) {
        checked += 1;
        try {
          const signer = await this.signerForWallet(wallet.id);
          const validUntil = await this.exchange.getAgentExpiry?.(
            wallet.address,
            signer.address,
          );
          if (validUntil === null || validUntil === undefined) {
            continue;
          }
          if (!Number.isFinite(validUntil)) {
            continue;
          }
          const now = this.now();
          const remainingMs = validUntil - now;
          if (remainingMs > this.expiryWarningMs) {
            continue;
          }
          const expired = remainingMs <= 0;
          const event: AlertEvent = {
            key: `agent_expiry:${wallet.id}`,
            severity: expired ? "error" : "warn",
            title: expired ? "API Wallet 授权已过期" : "API Wallet 授权临期",
            message: expired
              ? `钱包 #${wallet.id}（${wallet.name}）的签名 Agent 已过期（过期时间 ${new Date(validUntil).toISOString()}），请尽快重新授权。`
              : `钱包 #${wallet.id}（${wallet.name}）的签名 Agent 将在 ${Math.ceil(remainingMs / 3_600_000)} 小时内到期（${new Date(validUntil).toISOString()}），请及时续期。`,
            details: {
              walletId: wallet.id,
              walletName: wallet.name,
              walletAddress: wallet.address,
              signerAddress: signer.address,
              validUntil,
              remainingMs,
              expired,
            },
          };
          alerts += 1;
          try {
            const result = this.alerts.notify(event);
            if (result && typeof result.then === "function") {
              void Promise.resolve(result).catch(() => undefined);
            }
          } catch {
            // Alert failures must not stop monitoring other wallets.
          }
        } catch (error) {
          failures += 1;
          this.log("warn", "wallet health check failed", {
            walletId: wallet.id,
            error: safeError(error),
          });
        }
      }
      return { checked, alerts, failures };
    } finally {
      this.checking = false;
    }
  }
}
