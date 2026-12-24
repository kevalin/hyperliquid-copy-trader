import { Decimal } from "decimal.js";

export interface PriceReference {
  readonly price: string;
  readonly side: "buy" | "sell" | null;
  readonly time: number | null;
}

export interface PriceReferenceMeta {
  readonly side?: "buy" | "sell" | null | undefined;
  readonly time?: number | null | undefined;
}

function normalizeLeader(value: string): string {
  return value.trim().toLowerCase();
}

function normalizeCoin(value: string): string {
  return value.trim().toUpperCase();
}

function normalizePrice(value: string): string | null {
  try {
    const price = new Decimal(value);
    if (!price.isFinite() || !price.gt(0)) {
      return null;
    }
    return price.toString();
  } catch {
    return null;
  }
}

/**
 * In-memory latest leader trade reference prices shared between the live
 * WebSocket fill listener and TaskRunner anti-chase checks.
 */
export class PriceReferenceStore {
  private readonly now: () => number;
  private readonly references = new Map<string, PriceReference>();

  constructor(options: { readonly now?: (() => number) | undefined } = {}) {
    this.now = options.now ?? (() => Date.now());
  }

  get size(): number {
    return this.references.size;
  }

  record(
    leaderAddress: string,
    coin: string,
    px: string,
    meta: PriceReferenceMeta = {},
  ): boolean {
    const price = normalizePrice(px);
    const leader = normalizeLeader(leaderAddress);
    const normalizedCoin = normalizeCoin(coin);
    if (!price || leader.length === 0 || normalizedCoin.length === 0) {
      return false;
    }
    const time =
      typeof meta.time === "number" && Number.isFinite(meta.time)
        ? meta.time
        : this.now();
    this.references.set(`${leader}|${normalizedCoin}`, {
      price,
      side: meta.side ?? null,
      time,
    });
    return true;
  }

  recordFill(
    leaderAddress: string,
    fill: {
      readonly coin: string;
      readonly side: "buy" | "sell";
      readonly px: string;
      readonly time: number;
    },
  ): boolean {
    return this.record(leaderAddress, fill.coin, fill.px, {
      side: fill.side,
      time: fill.time,
    });
  }

  get(leaderAddress: string, coin: string): PriceReference | null {
    const key = `${normalizeLeader(leaderAddress)}|${normalizeCoin(coin)}`;
    return this.references.get(key) ?? null;
  }

  getPrice(leaderAddress: string, coin: string): string | null {
    return this.get(leaderAddress, coin)?.price ?? null;
  }

  clear(): void {
    this.references.clear();
  }
}
