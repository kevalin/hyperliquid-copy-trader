export type RequestPriority = "trading" | "dashboard";

interface QueuedRequest<T> {
  readonly priority: RequestPriority;
  readonly weight: number;
  readonly operation: () => Promise<T> | T;
  readonly resolve: (value: T) => void;
  readonly reject: (reason: unknown) => void;
}

export interface PriorityRateLimiterOptions {
  capacity?: number;
  refillPerSecond?: number;
  reserveFraction?: number;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

const defaultSleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

export class PriorityRateLimiter {
  private readonly capacity: number;
  private readonly refillPerSecond: number;
  private readonly reserve: number;
  private readonly now: () => number;
  private readonly sleep: (ms: number) => Promise<void>;
  private tokens: number;
  private lastRefill: number;
  private readonly queue: QueuedRequest<unknown>[] = [];
  private draining = false;

  constructor(options: PriorityRateLimiterOptions = {}) {
    this.capacity = options.capacity ?? 1200;
    this.refillPerSecond = options.refillPerSecond ?? 20;
    const reserveFraction = options.reserveFraction ?? 0.2;
    this.reserve = this.capacity * reserveFraction;
    this.now = options.now ?? (() => Date.now());
    this.sleep = options.sleep ?? defaultSleep;
    this.tokens = this.capacity;
    this.lastRefill = this.now();
  }

  get availableTokens(): number {
    this.refill();
    return this.tokens;
  }

  schedule<T>(
    priority: RequestPriority,
    weight: number,
    operation: () => Promise<T> | T,
  ): Promise<T> {
    if (!Number.isFinite(weight) || weight <= 0) {
      return Promise.reject(new Error("Request weight must be positive"));
    }
    if (weight > this.capacity) {
      return Promise.reject(new Error("Request weight exceeds rate limiter capacity"));
    }
    return new Promise<T>((resolve, reject) => {
      this.queue.push({
        priority,
        weight,
        operation,
        resolve: resolve as (value: unknown) => void,
        reject,
      });
      void this.drain();
    });
  }

  private refill(): void {
    const now = this.now();
    if (now > this.lastRefill) {
      const elapsedSeconds = (now - this.lastRefill) / 1000;
      this.tokens = Math.min(
        this.capacity,
        this.tokens + elapsedSeconds * this.refillPerSecond,
      );
      this.lastRefill = now;
    }
  }

  private findNextIndex(): number {
    const order = this.queue
      .map((item, index) => ({ item, index }))
      .sort((a, b) => {
        if (a.item.priority !== b.item.priority) {
          return a.item.priority === "trading" ? -1 : 1;
        }
        return a.index - b.index;
      });

    for (const { item, index } of order) {
      if (item.priority === "trading") {
        if (this.tokens >= item.weight) {
          return index;
        }
      } else if (this.tokens - item.weight >= this.reserve) {
        return index;
      }
    }
    return -1;
  }

  private waitMsForNext(): number {
    let required = Number.POSITIVE_INFINITY;
    for (const item of this.queue) {
      const needed =
        item.priority === "trading"
          ? item.weight
          : item.weight + this.reserve;
      if (needed <= this.tokens) {
        return 0;
      }
      required = Math.min(required, needed - this.tokens);
    }
    if (!Number.isFinite(required) || this.refillPerSecond <= 0) {
      return 1000;
    }
    return Math.max(1, Math.ceil((required / this.refillPerSecond) * 1000));
  }

  private async drain(): Promise<void> {
    if (this.draining) {
      return;
    }
    this.draining = true;
    try {
      while (this.queue.length > 0) {
        this.refill();
        const index = this.findNextIndex();
        if (index === -1) {
          await this.sleep(this.waitMsForNext());
          continue;
        }
        const [item] = this.queue.splice(index, 1) as [QueuedRequest<unknown>];
        this.tokens -= item.weight;
        void Promise.resolve()
          .then(item.operation)
          .then(item.resolve, item.reject);
      }
    } finally {
      this.draining = false;
      if (this.queue.length > 0) {
        void this.drain();
      }
    }
  }
}
