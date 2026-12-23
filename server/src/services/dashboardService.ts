import { Decimal } from "decimal.js";

import type { AppDatabase } from "../db/index.js";
import type {
  ExchangePort,
  FillData,
  OpenOrderData,
  PositionData,
  UserAbstraction,
} from "../exchange/types.js";
import { HttpError } from "../http/errors.js";
import type { MarketDataSource } from "../engine/taskRunner.js";
import type { WalletService, WalletView } from "./walletService.js";

export interface BalanceView {
  readonly accountValue: string;
  readonly withdrawable: string;
  readonly totalMarginUsed: string;
  readonly spotUsdc: string;
  readonly totalEquity: string;
  readonly unified: boolean;
}

export interface PositionView {
  readonly coin: string;
  readonly side: "long" | "short";
  readonly size: string;
  readonly signedSize: string;
  readonly entryPrice: string | null;
  readonly markPrice: string | null;
  readonly notionalValue: string | null;
  readonly unrealizedPnl: string;
  readonly leverage: number;
  readonly leverageType: "cross" | "isolated";
  readonly liquidationPrice: string | null;
  readonly marginUsed: string;
  readonly returnOnEquity: string;
}

export interface OpenOrderView {
  readonly coin: string;
  readonly side: "buy" | "sell";
  readonly price: string;
  readonly size: string;
  readonly originalSize: string | null;
  readonly oid: number;
  readonly timestamp: number;
  readonly reduceOnly: boolean;
  readonly cloid: string | null;
}

export interface FillView {
  readonly coin: string;
  readonly side: "buy" | "sell";
  readonly price: string;
  readonly size: string;
  readonly time: number;
  readonly fee: string;
  readonly closedPnl: string;
  readonly startPosition: string;
  readonly oid: number | null;
  readonly tid: number | null;
  readonly hash: string | null;
  readonly cloid: string | null;
}

export interface FillsPageView {
  readonly fills: FillView[];
  readonly page: number;
  readonly pageSize: number;
  readonly total: number;
  readonly totalPages: number;
  readonly startTime: number | null;
  readonly endTime: number | null;
  readonly updatedAt: number;
  readonly stale: boolean;
  readonly warning: string | null;
}

export interface DashboardView {
  readonly walletId: number;
  readonly walletName: string;
  readonly walletAddress: string;
  readonly accountAbstraction: UserAbstraction;
  readonly balance: BalanceView;
  readonly positions: PositionView[];
  readonly openOrders: OpenOrderView[];
  readonly fills: FillsPageView;
  readonly updatedAt: number;
  readonly stale: boolean;
  readonly warning: string | null;
}

export interface FillsQuery {
  readonly page?: number | undefined;
  readonly pageSize?: number | undefined;
  readonly startTime?: number | undefined;
  readonly endTime?: number | undefined;
}

export interface DashboardServiceDeps {
  readonly db: AppDatabase;
  readonly exchange: ExchangePort;
  readonly market: MarketDataSource;
  readonly wallets: WalletService;
  readonly now?: (() => number) | undefined;
  readonly dashboardTtlMs?: number | undefined;
  readonly fillsTtlMs?: number | undefined;
}

interface DashboardCore {
  readonly abstraction: UserAbstraction;
  readonly balance: BalanceView;
  readonly positions: PositionView[];
  readonly openOrders: OpenOrderView[];
  readonly updatedAt: number;
}

interface DashboardCacheEntry {
  readonly expiresAt: number;
  readonly core: DashboardCore;
  readonly fills: FillsPageView;
}

interface FillsCacheEntry {
  readonly expiresAt: number;
  readonly fills: FillView[];
  readonly startTime: number | null;
  readonly endTime: number | null;
  readonly updatedAt: number;
}

function safeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function normalizeDecimal(value: Decimal): string {
  return value.isZero() ? "0" : value.toFixed();
}

function decimalOrZero(value: string | null | undefined): Decimal {
  try {
    const parsed = new Decimal(value ?? "0");
    return parsed.isFinite() ? parsed : new Decimal(0);
  } catch {
    return new Decimal(0);
  }
}

function mapPosition(
  position: PositionData,
  markPx: string | null,
): PositionView {
  const signed = decimalOrZero(position.szi);
  let notional: string | null = position.positionValue || null;
  if (!notional && markPx) {
    const mark = decimalOrZero(markPx);
    if (mark.gt(0)) {
      notional = normalizeDecimal(signed.abs().times(mark));
    }
  }
  return {
    coin: position.coin,
    side: signed.gte(0) ? "long" : "short",
    size: normalizeDecimal(signed.abs()),
    signedSize: normalizeDecimal(signed),
    entryPrice: position.entryPx,
    markPrice: markPx,
    notionalValue: notional,
    unrealizedPnl: position.unrealizedPnl,
    leverage: position.leverage,
    leverageType: position.leverageType,
    liquidationPrice: position.liquidationPx,
    marginUsed: position.marginUsed,
    returnOnEquity: position.returnOnEquity,
  };
}

function mapOpenOrder(order: OpenOrderData): OpenOrderView {
  return {
    coin: order.coin,
    side: order.side,
    price: order.limitPx,
    size: order.sz,
    originalSize: order.origSz,
    oid: order.oid,
    timestamp: order.timestamp,
    reduceOnly: order.reduceOnly,
    cloid: order.cloid,
  };
}

function mapFill(fill: FillData): FillView {
  return {
    coin: fill.coin,
    side: fill.side,
    price: fill.px,
    size: fill.sz,
    time: fill.time,
    fee: fill.fee,
    closedPnl: fill.closedPnl,
    startPosition: fill.startPosition,
    oid: fill.oid,
    tid: fill.tid,
    hash: fill.hash,
    cloid: fill.cloid,
  };
}

function fillKey(fill: FillData): string {
  if (fill.tid !== null && fill.tid !== undefined) {
    return `tid:${fill.tid}`;
  }
  if (fill.oid !== null && fill.oid !== undefined) {
    return `oid:${fill.oid}:${fill.time}:${fill.coin}:${fill.side}:${fill.px}:${fill.sz}`;
  }
  return `${fill.time}:${fill.coin}:${fill.side}:${fill.px}:${fill.sz}:${fill.hash ?? ""}`;
}

function normalizeFills(
  raw: FillData[],
  startTime: number | null,
  endTime: number | null,
): FillView[] {
  const seen = new Set<string>();
  const unique: FillData[] = [];
  for (const fill of raw) {
    if (startTime !== null && fill.time < startTime) {
      continue;
    }
    if (endTime !== null && fill.time > endTime) {
      continue;
    }
    const key = fillKey(fill);
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    unique.push(fill);
  }
  unique.sort((a, b) => {
    if (b.time !== a.time) {
      return b.time - a.time;
    }
    const aTie = a.tid ?? a.oid ?? 0;
    const bTie = b.tid ?? b.oid ?? 0;
    return bTie - aTie;
  });
  return unique.map(mapFill);
}

export class DashboardService {
  private readonly db: AppDatabase;
  private readonly exchange: ExchangePort;
  private readonly market: MarketDataSource;
  private readonly wallets: WalletService;
  private readonly now: () => number;
  private readonly dashboardTtlMs: number;
  private readonly fillsTtlMs: number;
  private readonly dashboardCache = new Map<string, DashboardCacheEntry>();
  private readonly fillsCache = new Map<string, FillsCacheEntry>();

  constructor(deps: DashboardServiceDeps) {
    this.db = deps.db;
    this.exchange = deps.exchange;
    this.market = deps.market;
    this.wallets = deps.wallets;
    this.now = deps.now ?? (() => Date.now());
    this.dashboardTtlMs = deps.dashboardTtlMs ?? 4_000;
    this.fillsTtlMs = deps.fillsTtlMs ?? 8_000;
  }

  async getDashboard(walletId: number): Promise<DashboardView> {
    const wallet = this.wallets.getWallet(walletId);
    const key = this.walletKey(wallet);
    const entry = this.dashboardCache.get(key);
    const now = this.now();
    if (entry && entry.expiresAt > now) {
      return this.buildDashboard(wallet, entry.core, entry.fills, false, null);
    }
    try {
      const core = await this.fetchDashboardCore(wallet);
      const fills = await this.getFills(walletId, { page: 1, pageSize: 20 });
      this.dashboardCache.set(key, {
        expiresAt: this.now() + this.dashboardTtlMs,
        core,
        fills,
      });
      return this.buildDashboard(
        wallet,
        core,
        fills,
        fills.stale,
        fills.warning,
      );
    } catch (error) {
      if (entry) {
        return this.buildDashboard(
          wallet,
          entry.core,
          entry.fills,
          true,
          `Upstream refresh failed: ${safeError(error)}`,
        );
      }
      if (error instanceof HttpError) {
        throw error;
      }
      throw new HttpError(
        502,
        "EXTERNAL_DATA_UNAVAILABLE",
        `Unable to load dashboard: ${safeError(error)}`,
      );
    }
  }

  async getFills(
    walletId: number,
    query: FillsQuery = {},
  ): Promise<FillsPageView> {
    const wallet = this.wallets.getWallet(walletId);
    const page = query.page ?? 1;
    const pageSize = query.pageSize ?? 20;
    if (!Number.isInteger(page) || page < 1) {
      throw new HttpError(400, "VALIDATION_ERROR", "page must be a positive integer");
    }
    if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > 200) {
      throw new HttpError(
        400,
        "VALIDATION_ERROR",
        "pageSize must be an integer between 1 and 200",
      );
    }
    const startTime = query.startTime ?? null;
    const endTime = query.endTime ?? null;
    if (startTime !== null && (!Number.isInteger(startTime) || startTime < 0)) {
      throw new HttpError(400, "VALIDATION_ERROR", "startTime must be a non-negative integer");
    }
    if (endTime !== null && (!Number.isInteger(endTime) || endTime < 0)) {
      throw new HttpError(400, "VALIDATION_ERROR", "endTime must be a non-negative integer");
    }
    if (startTime !== null && endTime !== null && startTime > endTime) {
      throw new HttpError(400, "VALIDATION_ERROR", "startTime must not exceed endTime");
    }

    const key = `${this.walletKey(wallet)}:${startTime ?? ""}:${endTime ?? ""}`;
    const entry = this.fillsCache.get(key);
    const now = this.now();
    if (entry && entry.expiresAt > now) {
      return this.paginateFills(entry, page, pageSize, false, null);
    }
    try {
      const fetched = await this.fetchFills(wallet.address, startTime, endTime);
      const nextEntry: FillsCacheEntry = {
        expiresAt: this.now() + this.fillsTtlMs,
        fills: fetched,
        startTime,
        endTime,
        updatedAt: this.now(),
      };
      this.fillsCache.set(key, nextEntry);
      return this.paginateFills(nextEntry, page, pageSize, false, null);
    } catch (error) {
      if (entry) {
        return this.paginateFills(
          entry,
          page,
          pageSize,
          true,
          `Upstream refresh failed: ${safeError(error)}`,
        );
      }
      throw new HttpError(
        502,
        "EXTERNAL_DATA_UNAVAILABLE",
        `Unable to load fills: ${safeError(error)}`,
      );
    }
  }

  private async fetchDashboardCore(wallet: WalletView): Promise<DashboardCore> {
    const [abstraction, account, spot, openOrders] = await Promise.all([
      this.exchange.getUserAbstraction(wallet.address),
      this.exchange.getAccountState(wallet.address),
      this.exchange.getSpotState(wallet.address),
      this.exchange.getOpenOrders(wallet.address),
    ]);
    const spotUsdc = spot.balances
      .filter((balance) => balance.coin === "USDC")
      .reduce(
        (sum, balance) => sum.plus(decimalOrZero(balance.total)),
        new Decimal(0),
      );
    const accountValue = decimalOrZero(account.accountValue);
    const unified =
      abstraction === "unifiedAccount" || abstraction === "portfolioMargin";
    const totalEquity = unified
      ? accountValue
      : accountValue.plus(spotUsdc);
    const balance: BalanceView = {
      accountValue: normalizeDecimal(accountValue),
      withdrawable: account.withdrawable,
      totalMarginUsed: account.totalMarginUsed,
      spotUsdc: normalizeDecimal(spotUsdc),
      totalEquity: normalizeDecimal(totalEquity),
      unified,
    };
    const positions = await Promise.all(
      account.positions.map(async (position) => {
        let markPx: string | null = null;
        try {
          const context = await this.market.getMarketContext(position.coin);
          markPx = context.markPx || null;
        } catch {
          markPx = null;
        }
        return mapPosition(position, markPx);
      }),
    );
    return {
      abstraction,
      balance,
      positions,
      openOrders: openOrders.map(mapOpenOrder),
      updatedAt: this.now(),
    };
  }

  private async fetchFills(
    address: string,
    startTime: number | null,
    endTime: number | null,
  ): Promise<FillView[]> {
    let raw: FillData[];
    if (startTime !== null || endTime !== null) {
      const options: { startTime: number; endTime?: number } = {
        startTime: startTime ?? 0,
      };
      if (endTime !== null) {
        options.endTime = endTime;
      }
      raw = await this.exchange.getUserFills(address, options);
    } else {
      raw = await this.exchange.getUserFills(address);
    }
    return normalizeFills(raw, startTime, endTime);
  }

  private paginateFills(
    entry: FillsCacheEntry,
    page: number,
    pageSize: number,
    stale: boolean,
    warning: string | null,
  ): FillsPageView {
    const total = entry.fills.length;
    const start = (page - 1) * pageSize;
    return {
      fills: entry.fills.slice(start, start + pageSize),
      page,
      pageSize,
      total,
      totalPages: Math.ceil(total / pageSize),
      startTime: entry.startTime,
      endTime: entry.endTime,
      updatedAt: entry.updatedAt,
      stale,
      warning,
    };
  }

  private buildDashboard(
    wallet: WalletView,
    core: DashboardCore,
    fills: FillsPageView,
    stale: boolean,
    warning: string | null,
  ): DashboardView {
    return {
      walletId: wallet.id,
      walletName: wallet.name,
      walletAddress: wallet.address,
      accountAbstraction: core.abstraction,
      balance: core.balance,
      positions: core.positions,
      openOrders: core.openOrders,
      fills,
      updatedAt: core.updatedAt,
      stale,
      warning,
    };
  }

  private walletKey(wallet: WalletView): string {
    return `${wallet.id}:${wallet.address}`;
  }
}
