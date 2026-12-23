import type { OrderLeg } from "../calculator.js";

export type SchedulerLeg = OrderLeg & {
  readonly coin: string;
  readonly expectedBefore: string;
  readonly targetPos: string;
  readonly triggerSource: string;
  readonly triggeredAt?: number | undefined;
};

export function isReductionLeg(leg: Pick<OrderLeg, "kind" | "reduceOnly">): boolean {
  return (
    leg.kind === "reduce" ||
    leg.kind === "close" ||
    leg.kind === "flip_close" ||
    leg.reduceOnly
  );
}

export type DiscardReason =
  | "new_reduction"
  | "superseded"
  | "paused"
  | "closed";

export interface WalletSchedulerDeps {
  /** Submits one leg and resolves once the leg is settled/terminal. */
  readonly executeLeg: (leg: SchedulerLeg) => Promise<unknown>;
  /**
   * Re-reads current follower state and recomputes an increase leg right
   * before submission. Return null when the increase is no longer needed.
   */
  readonly replanIncrease?: (
    leg: SchedulerLeg,
  ) => Promise<SchedulerLeg | null>;
  readonly onDiscard?: (leg: SchedulerLeg, reason: DiscardReason) => void;
  readonly onError?: (error: unknown, leg: SchedulerLeg) => void;
  readonly onSkipped?: (leg: SchedulerLeg, reason: string) => void;
}

/**
 * Per-wallet execution scheduler. Each wallet owns an instance; wallets run
 * independently in parallel.
 *
 * Phase A: every reducing leg is launched immediately and must finish before
 * any queued increase can start. Phase B: queued increases run one at a time
 * and are re-planned against fresh state immediately before submission.
 * A newly arriving reduction uses the risk fast lane, immediately discards
 * any unsubmitted increases, and starts without waiting for the queue.
 */
export class WalletScheduler {
  private readonly deps: WalletSchedulerDeps;
  private readonly pendingIncreases = new Map<string, SchedulerLeg>();
  private readonly activeReductions = new Set<Promise<void>>();
  private readonly idleWaiters: Array<() => void> = [];
  private processingIncrease = false;
  private reductionEpoch = 0;
  private paused = false;
  private closed = false;

  constructor(deps: WalletSchedulerDeps) {
    this.deps = deps;
  }

  get isPaused(): boolean {
    return this.paused;
  }

  get pendingIncreaseCount(): number {
    return this.pendingIncreases.size;
  }

  get activeReductionCount(): number {
    return this.activeReductions.size;
  }

  enqueue(legs: readonly SchedulerLeg[]): boolean {
    if (this.closed) {
      for (const leg of legs) {
        this.deps.onDiscard?.(leg, "closed");
      }
      return false;
    }
    if (this.paused) {
      for (const leg of legs) {
        this.deps.onDiscard?.(leg, "paused");
      }
      return false;
    }
    if (legs.length === 0) {
      return true;
    }
    const reductions = legs.filter((leg) => isReductionLeg(leg));
    const increases = legs.filter((leg) => !isReductionLeg(leg));

    if (reductions.length > 0) {
      // A fresh reduction invalidates unsubmitted increases; they will be
      // re-planned on a later reconcile wave if still required.
      this.reductionEpoch += 1;
      this.discardPendingIncreases("new_reduction");
    }
    for (const leg of increases) {
      const previous = this.pendingIncreases.get(leg.coin);
      if (previous) {
        this.deps.onDiscard?.(previous, "superseded");
      }
      this.pendingIncreases.set(leg.coin, leg);
    }
    for (const leg of reductions) {
      this.startReduction(leg);
    }
    this.pump();
    return true;
  }

  pause(): void {
    if (this.paused) {
      return;
    }
    this.paused = true;
    this.discardPendingIncreases("paused");
    this.maybeIdle();
  }

  resume(): void {
    if (this.closed) {
      return;
    }
    this.paused = false;
    this.pump();
  }

  close(): void {
    if (this.closed) {
      return;
    }
    this.closed = true;
    this.paused = true;
    this.discardPendingIncreases("closed");
    this.maybeIdle();
  }

  waitForIdle(): Promise<void> {
    if (this.isIdle()) {
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      this.idleWaiters.push(resolve);
    });
  }

  private isIdle(): boolean {
    return (
      this.activeReductions.size === 0 &&
      !this.processingIncrease &&
      this.pendingIncreases.size === 0
    );
  }

  private maybeIdle(): void {
    if (!this.isIdle()) {
      return;
    }
    const waiters = this.idleWaiters.splice(0);
    for (const resolve of waiters) {
      resolve();
    }
  }

  private discardPendingIncreases(reason: DiscardReason): void {
    for (const [coin, leg] of this.pendingIncreases) {
      this.pendingIncreases.delete(coin);
      this.deps.onDiscard?.(leg, reason);
    }
  }

  private startReduction(leg: SchedulerLeg): void {
    const promise = (async () => {
      try {
        await this.deps.executeLeg(leg);
      } catch (error) {
        this.deps.onError?.(error, leg);
      }
    })();
    this.activeReductions.add(promise);
    void promise.finally(() => {
      this.activeReductions.delete(promise);
      this.pump();
      this.maybeIdle();
    });
  }

  private pump(): void {
    if (this.closed || this.paused) {
      this.maybeIdle();
      return;
    }
    if (this.activeReductions.size > 0 || this.processingIncrease) {
      return;
    }
    const next = this.pendingIncreases.entries().next();
    if (next.done) {
      this.maybeIdle();
      return;
    }
    const [coin, leg] = next.value;
    this.pendingIncreases.delete(coin);
    this.processingIncrease = true;
    const epoch = this.reductionEpoch;
    void this.runIncrease(leg, epoch).finally(() => {
      this.processingIncrease = false;
      this.pump();
      this.maybeIdle();
    });
  }

  private async runIncrease(
    original: SchedulerLeg,
    startEpoch: number,
  ): Promise<void> {
    let leg: SchedulerLeg | null = original;
    try {
      if (this.deps.replanIncrease) {
        leg = await this.deps.replanIncrease(original);
      }
    } catch (error) {
      this.deps.onError?.(error, original);
      return;
    }
    if (leg === null) {
      this.deps.onSkipped?.(original, "replan_skipped");
      return;
    }
    if (this.closed) {
      this.deps.onDiscard?.(leg, "closed");
      return;
    }
    if (this.paused) {
      this.deps.onDiscard?.(leg, "paused");
      return;
    }
    if (isReductionLeg(leg)) {
      // Fresh state may require a reducing action after all.
      this.startReduction(leg);
      return;
    }
    if (this.reductionEpoch !== startEpoch) {
      // A new reduction arrived while this increase was being re-planned.
      this.deps.onDiscard?.(leg, "new_reduction");
      return;
    }
    try {
      await this.deps.executeLeg(leg);
    } catch (error) {
      this.deps.onError?.(error, leg);
    }
  }
}
