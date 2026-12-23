export interface ReconcileDirty {
  readonly coin: string;
  readonly source: string;
  /** Earliest leader-fill or trigger timestamp observed for this dirty coin. */
  readonly triggeredAt: number;
}

export interface MarkDirtyOptions {
  readonly source?: string;
  readonly triggeredAt?: number;
}

export interface ReconcileCoordinatorOptions {
  readonly debounceMs?: number;
  readonly maxWaitMs?: number;
  readonly now?: () => number;
  readonly onFlush: (batch: ReconcileDirty[]) => void | Promise<void>;
  readonly onError?: (error: unknown) => void;
}

interface PendingEntry extends ReconcileDirty {
  readonly firstQueuedAt: number;
  lastMarkedAt: number;
}

export class ReconcileCoordinator {
  private readonly debounceMs: number;
  private readonly maxWaitMs: number;
  private readonly now: () => number;
  private readonly onFlush: (batch: ReconcileDirty[]) => void | Promise<void>;
  private readonly onError: ((error: unknown) => void) | undefined;
  private inbox = new Map<string, PendingEntry>();
  private deferred: ReconcileDirty[][] = [];
  private timer: ReturnType<typeof setTimeout> | null = null;
  private running = false;
  private paused = false;
  private closed = false;

  constructor(options: ReconcileCoordinatorOptions) {
    this.debounceMs = options.debounceMs ?? 200;
    this.maxWaitMs = options.maxWaitMs ?? 600;
    this.now = options.now ?? (() => Date.now());
    this.onFlush = options.onFlush;
    this.onError = options.onError;
  }

  get isPaused(): boolean {
    return this.paused;
  }

  get isRunning(): boolean {
    return this.running;
  }

  get pendingCoins(): string[] {
    return [...this.inbox.keys()];
  }

  /**
   * Marks a coin dirty. Repeated marks merge into one pending item while
   * preserving the earliest trigger timestamp (used for latency reporting).
   */
  markDirty(coin: string, options: MarkDirtyOptions = {}): boolean {
    if (this.closed || this.paused) {
      return false;
    }
    if (!coin) {
      throw new Error("coin is required");
    }
    const now = this.now();
    const triggeredAt = options.triggeredAt ?? now;
    const source = options.source ?? "unknown";
    const existing = this.inbox.get(coin);
    if (existing) {
      const mergedTriggeredAt = Math.min(existing.triggeredAt, triggeredAt);
      this.inbox.set(coin, {
        coin,
        source: existing.source,
        triggeredAt: mergedTriggeredAt,
        firstQueuedAt: existing.firstQueuedAt,
        lastMarkedAt: now,
      });
    } else {
      this.inbox.set(coin, {
        coin,
        source,
        triggeredAt,
        firstQueuedAt: now,
        lastMarkedAt: now,
      });
    }
    this.armTimer();
    return true;
  }

  /** Discard pending unsent work, e.g. when a task is paused or stopped. */
  discardPending(): void {
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    this.inbox.clear();
    this.deferred = [];
  }

  pause(): void {
    this.paused = true;
    this.discardPending();
  }

  resume(): void {
    if (this.closed) {
      return;
    }
    this.paused = false;
  }

  close(): void {
    this.closed = true;
    this.paused = true;
    this.discardPending();
  }

  private armTimer(): void {
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    if (this.paused || this.closed || this.inbox.size === 0) {
      return;
    }
    let earliestQueuedAt = Number.POSITIVE_INFINITY;
    let latestMarkedAt = Number.NEGATIVE_INFINITY;
    for (const entry of this.inbox.values()) {
      earliestQueuedAt = Math.min(earliestQueuedAt, entry.firstQueuedAt);
      latestMarkedAt = Math.max(latestMarkedAt, entry.lastMarkedAt);
    }
    const debounceDue = latestMarkedAt + this.debounceMs;
    const maxWaitDue = earliestQueuedAt + this.maxWaitMs;
    const dueAt = Math.min(debounceDue, maxWaitDue);
    const delay = Math.max(0, Math.ceil(dueAt - this.now()));
    this.timer = setTimeout(() => {
      this.timer = null;
      this.handleTimer();
    }, delay);
  }

  private handleTimer(): void {
    if (this.paused || this.closed) {
      return;
    }
    if (this.running) {
      const batch = this.takeBatch();
      if (batch.length > 0) {
        this.deferred.push(batch);
      }
      this.armTimer();
      return;
    }
    const batch = this.takeBatch();
    if (batch.length > 0) {
      void this.runFlush(batch);
    }
  }

  private takeBatch(): ReconcileDirty[] {
    const batch = [...this.inbox.values()].map((entry) => ({
      coin: entry.coin,
      source: entry.source,
      triggeredAt: entry.triggeredAt,
    }));
    this.inbox.clear();
    return batch;
  }

  private async runFlush(batch: ReconcileDirty[]): Promise<void> {
    if (this.closed || batch.length === 0) {
      return;
    }
    this.running = true;
    try {
      await this.onFlush(batch);
    } catch (error) {
      this.onError?.(error);
    } finally {
      this.running = false;
      if (!this.closed && !this.paused) {
        const next = this.deferred.shift();
        if (next) {
          void this.runFlush(next);
          return;
        }
        this.armTimer();
      }
    }
  }
}
