import type { OrderFailureKind } from "../exchange/types.js";

export const DEFAULT_BACKOFF_SCHEDULE_MS = [
  30_000,
  60_000,
  120_000,
  300_000,
  600_000,
] as const;

export interface BackoffRecord {
  readonly attempts: number;
  readonly nextRetryAt: number;
  readonly failureKind: OrderFailureKind;
  readonly lastError: string | null;
}

export interface RecordBackoffFailureInput {
  readonly status: string;
  readonly failureKind: OrderFailureKind | null;
  readonly reduceOnly: boolean;
  readonly error?: string | null;
}

export interface OrderBackoffOptions {
  readonly now?: (() => number) | undefined;
  readonly scheduleMs?: readonly number[] | undefined;
}

/**
 * Deterministic rejection backoff for open/add orders.
 * - Only explicitly rejected orders enter long backoff.
 * - Unknown/transport/partial/IOC-unfilled results are retried next reconcile.
 * - Reducing orders are never blocked and never recorded.
 * - Auth failures use the maximum backoff window.
 */
export class OrderBackoff {
  private readonly now: () => number;
  private readonly scheduleMs: readonly number[];
  private readonly records = new Map<string, BackoffRecord>();

  constructor(options: OrderBackoffOptions = {}) {
    this.now = options.now ?? (() => Date.now());
    const schedule = options.scheduleMs ?? DEFAULT_BACKOFF_SCHEDULE_MS;
    this.scheduleMs = [...schedule];
    if (this.scheduleMs.length === 0) {
      throw new Error("Backoff schedule must not be empty");
    }
  }

  isBlocked(
    key: string,
    options: { readonly bypass?: boolean; readonly reduceOnly?: boolean } = {},
  ): boolean {
    if (options.bypass === true || options.reduceOnly === true) {
      return false;
    }
    const record = this.records.get(key);
    if (!record) {
      return false;
    }
    return record.nextRetryAt > this.now();
  }

  recordFailure(
    key: string,
    input: RecordBackoffFailureInput,
  ): BackoffRecord | null {
    if (input.reduceOnly) {
      return null;
    }
    if (input.status !== "rejected") {
      return null;
    }
    if (input.failureKind !== "api" && input.failureKind !== "auth") {
      return null;
    }
    const existing = this.records.get(key);
    if (input.failureKind === "auth") {
      const attempts = this.scheduleMs.length;
      const delay = this.scheduleMs[this.scheduleMs.length - 1] ?? 0;
      const record: BackoffRecord = {
        attempts,
        nextRetryAt: this.now() + delay,
        failureKind: "auth",
        lastError: input.error ?? null,
      };
      this.records.set(key, record);
      return record;
    }
    const attempts = Math.min(
      (existing?.attempts ?? 0) + 1,
      this.scheduleMs.length,
    );
    const delay = this.scheduleMs[attempts - 1] ?? 0;
    const record: BackoffRecord = {
      attempts,
      nextRetryAt: this.now() + delay,
      failureKind: "api",
      lastError: input.error ?? null,
    };
    this.records.set(key, record);
    return record;
  }

  get(key: string): BackoffRecord | undefined {
    return this.records.get(key);
  }

  clear(key: string): void {
    this.records.delete(key);
  }

  reset(): void {
    this.records.clear();
  }
}
