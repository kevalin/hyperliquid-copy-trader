import { isMainPerpCoin } from "../calculator.js";
import type { ExchangePort, MarketMeta } from "./types.js";

type MarketSource = Pick<ExchangePort, never> & {
  metaAndAssetCtxs(): Promise<unknown>;
  allMids(): Promise<unknown>;
};

interface Cached<T> {
  value: T;
  expiresAt: number;
}

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null
    ? (value as Record<string, unknown>)
    : null;
}

function array(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function str(value: unknown): string {
  if (typeof value === "string") {
    return value;
  }
  if (typeof value === "number" && Number.isFinite(value)) {
    return String(value);
  }
  return "";
}

function num(value: unknown): number {
  if (typeof value === "number" && Number.isFinite(value)) {
    return value;
  }
  if (typeof value === "string") {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) {
      return parsed;
    }
  }
  return 0;
}

export class MarketCache {
  private readonly source: MarketSource;
  private readonly now: () => number;
  private readonly metaTtlMs: number;
  private readonly midsTtlMs: number;
  private metaCache: Cached<{
    metas: Map<string, MarketMeta>;
    marks: Map<string, string>;
  }> | null = null;
  private metaInFlight: Promise<{
    metas: Map<string, MarketMeta>;
    marks: Map<string, string>;
  }> | null = null;
  private midsCache: Cached<Map<string, string>> | null = null;
  private midsInFlight: Promise<Map<string, string>> | null = null;

  constructor(
    source: MarketSource,
    options: { now?: () => number; metaTtlMs?: number; midsTtlMs?: number } = {},
  ) {
    this.source = source;
    this.now = options.now ?? (() => Date.now());
    this.metaTtlMs = options.metaTtlMs ?? 20_000;
    this.midsTtlMs = options.midsTtlMs ?? 3_000;
  }

  invalidate(): void {
    this.metaCache = null;
    this.midsCache = null;
  }

  async getMetas(): Promise<Map<string, MarketMeta>> {
    const loaded = await this.loadMeta();
    return new Map(loaded.metas);
  }

  async getMarketContext(coin: string): Promise<{
    meta: MarketMeta;
    markPx: string;
    midPx: string;
  }> {
    const loaded = await this.loadMeta();
    const meta = loaded.metas.get(coin);
    if (!meta) {
      throw new Error(`Unknown market ${coin}`);
    }
    const markPx = loaded.marks.get(coin) ?? "";
    const mids = await this.loadMids();
    const midPx = mids.get(coin) ?? markPx;
    return { meta, markPx, midPx };
  }

  async getMarkPrice(coin: string): Promise<string> {
    const loaded = await this.loadMeta();
    return loaded.marks.get(coin) ?? "";
  }

  async getMids(): Promise<Map<string, string>> {
    return new Map(await this.loadMids());
  }

  private async loadMeta(): Promise<{
    metas: Map<string, MarketMeta>;
    marks: Map<string, string>;
  }> {
    if (this.metaCache && this.metaCache.expiresAt > this.now()) {
      return this.metaCache.value;
    }
    if (this.metaInFlight) {
      return this.metaInFlight;
    }
    this.metaInFlight = (async () => {
      try {
        const raw = await this.source.metaAndAssetCtxs();
        const tuple = array(raw);
        const metaRecord = record(tuple[0]) ?? {};
        const universe = array(metaRecord.universe);
        const contexts = array(tuple[1]);
        const metas = new Map<string, MarketMeta>();
        const marks = new Map<string, string>();
        universe.forEach((entry, index) => {
          const item = record(entry);
          if (!item) {
            return;
          }
          const coin = str(item.name);
          if (!coin || !isMainPerpCoin(coin)) {
            return;
          }
          metas.set(coin, {
            coin,
            szDecimals: num(item.szDecimals),
            maxLeverage: num(item.maxLeverage),
            isDelisted: item.isDelisted === true,
            assetIndex: index,
          });
          const context = record(contexts[index]);
          const markPx = str(context?.markPx);
          if (markPx) {
            marks.set(coin, markPx);
          }
        });
        const value = { metas, marks };
        this.metaCache = { value, expiresAt: this.now() + this.metaTtlMs };
        return value;
      } finally {
        this.metaInFlight = null;
      }
    })();
    return this.metaInFlight;
  }

  private async loadMids(): Promise<Map<string, string>> {
    if (this.midsCache && this.midsCache.expiresAt > this.now()) {
      return this.midsCache.value;
    }
    if (this.midsInFlight) {
      return this.midsInFlight;
    }
    this.midsInFlight = (async () => {
      try {
        const raw = await this.source.allMids();
        const obj = record(raw) ?? {};
        const mids = new Map<string, string>();
        for (const [coin, value] of Object.entries(obj)) {
          if (!isMainPerpCoin(coin)) {
            continue;
          }
          const price = str(value);
          if (price) {
            mids.set(coin, price);
          }
        }
        this.midsCache = { value: mids, expiresAt: this.now() + this.midsTtlMs };
        return mids;
      } finally {
        this.midsInFlight = null;
      }
    })();
    return this.midsInFlight;
  }
}
