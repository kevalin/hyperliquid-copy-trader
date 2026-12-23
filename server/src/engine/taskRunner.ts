import { Decimal } from "decimal.js";

import type { AlertNotifier, AlertEvent } from "../alerts/alertNotifier.js";
import {
  computeEffectiveRatio,
  planRebalance,
  type RebalancePlan,
} from "../calculator.js";
import type { AppDatabase } from "../db/index.js";
import type {
  AccountState,
  ExchangePort,
  LeaderPositionSnapshot,
  MarketMeta,
  OrderFailureKind,
  WalletSigner,
} from "../exchange/types.js";
import {
  CoinSetManager,
  type CopyMode,
} from "./coinSets.js";
import { ExecutionLogWriter } from "./executionLogs.js";
import { computeLatencyMs } from "./latency.js";
import { isCoinAllowed, parseStoredCoinList } from "./riskConfig.js";
import {
  OrderBackoff,
} from "./orderBackoff.js";
import {
  ActiveIntentExistsError,
  OrderIntentManager,
  type OrderIntent,
} from "./orderIntents.js";
import {
  WalletScheduler,
  isReductionLeg,
  type SchedulerLeg,
} from "./walletScheduler.js";
import type { PriceReferenceStore } from "./priceReferenceStore.js";

export interface MarketDataSource {
  getMarketContext(coin: string): Promise<{
    readonly meta: MarketMeta;
    readonly markPx: string;
    readonly midPx: string;
  }>;
}

export interface TaskRunnerDeps {
  readonly db: AppDatabase;
  readonly taskId: number;
  readonly exchange: ExchangePort;
  readonly market: MarketDataSource;
  readonly signerForWallet: (walletId: number) => Promise<WalletSigner>;
  readonly now?: (() => number) | undefined;
  readonly sleep?: ((ms: number) => Promise<void>) | undefined;
  readonly settlePollMs?: number | undefined;
  readonly settleTimeoutMs?: number | undefined;
  readonly backoff?: OrderBackoff | undefined;
  readonly priceReference?: PriceReferenceStore | undefined;
  readonly alerts?: AlertNotifier | undefined;
  readonly deviationAlertMs?: number | undefined;
  readonly onBreakerTriggered?:
    | ((
        taskId: number,
        reason: string,
        details: {
          readonly peakEquityUsd: string;
          readonly currentEquityUsd: string;
          readonly drawdownPct: string;
        },
      ) => void | Promise<void>)
    | undefined;
}

export interface RunReconcileOptions {
  readonly triggerSource: string;
  readonly bypassBackoff?: boolean | undefined;
  readonly triggeredAt?: number | undefined;
}

export interface ReconcileOutcome {
  readonly status: "completed" | "aborted" | "not_running";
  readonly submitted: number;
  readonly reason?: string;
  readonly followed?: string[];
  readonly locked?: string[];
  readonly riskBreaker?: boolean;
}

interface TaskRow {
  readonly id: number;
  readonly wallet_id: number;
  readonly wallet_name: string;
  readonly leader_address: string;
  readonly mode: CopyMode;
  readonly ratio: string;
  readonly max_notional_usd: string;
  readonly max_leverage: number;
  readonly max_slippage: string;
  readonly sizing_mode: "fixed_ratio" | "equity_ratio";
  readonly max_total_notional_usd: string | null;
  readonly coin_whitelist: string | null;
  readonly coin_blacklist: string | null;
  readonly max_price_drift_pct: string | null;
  readonly max_drawdown_pct: string | null;
  readonly peak_equity_usd: string | null;
  readonly status: string;
  readonly lock_baseline_ts: number | null;
}

interface MarketContext {
  readonly meta: MarketMeta;
  readonly markPx: string;
  readonly midPx: string;
}

interface RoundContext {
  readonly task: TaskRow;
  readonly signer: WalletSigner;
  readonly leader: LeaderPositionSnapshot;
  readonly followerPositions: Record<string, string>;
  readonly accountPositions: AccountState["positions"];
  readonly marketByCoin: Map<string, MarketContext>;
  readonly effectiveRatio: string;
  readonly bypassBackoff: boolean;
  readonly triggerSource: string;
  readonly triggeredAt: number;
  submitted: number;
}

function safeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function positionsToMap(positions: ReadonlyArray<{ coin: string; szi: string }>): Record<string, string> {
  const map: Record<string, string> = {};
  for (const position of positions) {
    if (position.coin) {
      map[position.coin] = position.szi;
    }
  }
  return map;
}

function computeSlippageBps(
  side: "buy" | "sell",
  avgFillPx: string | null,
  referencePx: string | undefined,
): string | null {
  if (!avgFillPx || !referencePx) {
    return null;
  }
  try {
    const avg = new Decimal(avgFillPx);
    const reference = new Decimal(referencePx);
    if (!avg.isFinite() || !reference.isFinite() || !reference.gt(0)) {
      return null;
    }
    const diff =
      side === "buy" ? avg.minus(reference) : reference.minus(avg);
    return diff.div(reference).times(10_000).toFixed(2);
  } catch {
    return null;
  }
}

export function backoffKey(walletId: number, coin: string): string {
  return `${walletId}:${coin}`;
}

/**
 * Runs state-convergent reconcile rounds for one copy task.
 * Rounds on the same task are serialized; different tasks/wallets are
 * independent and can run in parallel.
 */
export class TaskRunner {
  readonly coinSets: CoinSetManager;
  readonly intents: OrderIntentManager;
  readonly backoff: OrderBackoff;

  private readonly db: AppDatabase;
  private readonly taskId: number;
  private readonly exchange: ExchangePort;
  private readonly market: MarketDataSource;
  private readonly signerForWallet: (walletId: number) => Promise<WalletSigner>;
  private readonly now: () => number;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly settlePollMs: number;
  private readonly settleTimeoutMs: number;
  private readonly logs: ExecutionLogWriter;
  private readonly priceReference: PriceReferenceStore | undefined;
  private readonly alerts: AlertNotifier | undefined;
  private readonly deviationAlertMs: number;
  private readonly deviationStates = new Map<
    string,
    { since: number; alerted: boolean }
  >();
  private readonly onBreakerTriggered: TaskRunnerDeps["onBreakerTriggered"];
  private readonly scheduler: WalletScheduler;
  private activeRound: RoundContext | null = null;
  private chain: Promise<void> = Promise.resolve();

  constructor(deps: TaskRunnerDeps) {
    this.db = deps.db;
    this.taskId = deps.taskId;
    this.exchange = deps.exchange;
    this.market = deps.market;
    this.signerForWallet = deps.signerForWallet;
    this.now = deps.now ?? (() => Date.now());
    this.sleep =
      deps.sleep ??
      ((ms) =>
        new Promise<void>((resolve) => {
          setTimeout(resolve, ms);
        }));
    this.settlePollMs = deps.settlePollMs ?? 150;
    this.settleTimeoutMs = deps.settleTimeoutMs ?? 5_000;
    this.logs = new ExecutionLogWriter(this.db, this.now);
    this.priceReference = deps.priceReference;
    this.alerts = deps.alerts;
    this.deviationAlertMs = deps.deviationAlertMs ?? 90_000;
    this.onBreakerTriggered = deps.onBreakerTriggered;
    this.coinSets = new CoinSetManager({ db: this.db, now: this.now });
    this.intents = new OrderIntentManager({
      db: this.db,
      exchange: this.exchange,
      signerForWallet: this.signerForWallet,
      now: this.now,
    });
    this.backoff =
      deps.backoff ?? new OrderBackoff({ now: this.now });
    this.scheduler = new WalletScheduler({
      executeLeg: (leg) => this.executeLeg(leg),
      replanIncrease: (leg) => this.replanIncrease(leg),
      onDiscard: (leg, reason) => {
        if (this.activeRound) {
          this.logSkipLeg(this.activeRound, leg, `discarded_${reason}`);
        }
      },
      onError: (error, leg) => {
        if (this.activeRound) {
          this.logSkipLeg(
            this.activeRound,
            leg,
            `execution_error: ${safeError(error)}`,
          );
        }
      },
      onSkipped: (leg, reason) => {
        if (this.activeRound) {
          this.logSkipLeg(this.activeRound, leg, reason);
        }
      },
    });
  }

  pause(): void {
    this.scheduler.pause();
  }

  resume(): void {
    this.scheduler.resume();
  }

  close(): void {
    this.scheduler.close();
  }

  async waitForIdle(): Promise<void> {
    await this.scheduler.waitForIdle();
  }

  runReconcile(options: RunReconcileOptions): Promise<ReconcileOutcome> {
    const run = this.chain.then(
      () => this.doReconcile(options),
      () => this.doReconcile(options),
    );
    this.chain = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  private async doReconcile(
    options: RunReconcileOptions,
  ): Promise<ReconcileOutcome> {
    const task = this.loadTask();
    if (!task || task.status !== "running") {
      return { status: "not_running", submitted: 0 };
    }

    let leader: LeaderPositionSnapshot;
    try {
      leader = await this.exchange.getLeaderPositions(task.leader_address);
    } catch (error) {
      this.logAbort(task, options.triggerSource, `leader_fetch_failed: ${safeError(error)}`);
      return { status: "aborted", submitted: 0, reason: "leader_fetch_failed" };
    }

    let signer: WalletSigner;
    try {
      signer = await this.signerForWallet(task.wallet_id);
    } catch (error) {
      this.logAbort(task, options.triggerSource, `signer_unavailable: ${safeError(error)}`);
      return { status: "aborted", submitted: 0, reason: "signer_unavailable" };
    }

    let account;
    try {
      account = await this.exchange.getAccountState(signer.address);
    } catch (error) {
      this.logAbort(task, options.triggerSource, `follower_fetch_failed: ${safeError(error)}`);
      return { status: "aborted", submitted: 0, reason: "follower_fetch_failed" };
    }

    // Re-check after asynchronous reads so a concurrent stop/pause wins.
    const currentTask = this.loadTask();
    if (!currentTask || currentTask.status !== "running") {
      return { status: "not_running", submitted: 0 };
    }
    const followerPositions = positionsToMap(account.positions);

    const breakerOutcome = this.evaluateDrawdownBreaker(
      currentTask,
      account,
      options.triggerSource,
      options.triggeredAt,
    );
    if (breakerOutcome) {
      return breakerOutcome;
    }

    let effectiveRatio: string;
    try {
      effectiveRatio = computeEffectiveRatio({
        sizingMode: task.sizing_mode,
        ratio: task.ratio,
        followerEquity: account.accountValue,
        leaderEquity: leader.accountValue,
      });
    } catch (error) {
      this.logAbort(
        task,
        options.triggerSource,
        `equity_unavailable: ${safeError(error)}`,
      );
      return { status: "aborted", submitted: 0, reason: "equity_unavailable" };
    }

    let sets;
    try {
      sets = this.coinSets.reconcile(
        task.id,
        leader.positions,
        followerPositions,
      );
    } catch (error) {
      this.logAbort(task, options.triggerSource, `coin_set_failed: ${safeError(error)}`);
      return { status: "aborted", submitted: 0, reason: "coin_set_failed" };
    }

    const round: RoundContext = {
      task,
      signer,
      leader,
      followerPositions,
      accountPositions: account.positions,
      marketByCoin: new Map(),
      effectiveRatio,
      bypassBackoff: options.bypassBackoff === true,
      triggerSource: options.triggerSource,
      triggeredAt: options.triggeredAt ?? this.now(),
      submitted: 0,
    };
    this.activeRound = round;
    try {
      const legs: SchedulerLeg[] = [];
      for (const coin of sets.followed) {
        legs.push(...(await this.buildLegs(round, coin)));
      }
      for (const coin of [...this.deviationStates.keys()]) {
        if (!sets.followed.includes(coin)) {
          this.deviationStates.delete(coin);
        }
      }
      if (legs.length > 0) {
        this.scheduler.enqueue(legs);
      }
      await this.scheduler.waitForIdle();
      return {
        status: "completed",
        submitted: round.submitted,
        followed: sets.followed,
        locked: sets.locked,
      };
    } catch (error) {
      this.logAbort(task, options.triggerSource, `round_failed: ${safeError(error)}`);
      return {
        status: "aborted",
        submitted: round.submitted,
        reason: "round_failed",
      };
    } finally {
      this.activeRound = null;
    }
  }

  private async buildLegs(
    round: RoundContext,
    coin: string,
  ): Promise<SchedulerLeg[]> {
    let ctx: MarketContext;
    try {
      ctx = await this.market.getMarketContext(coin);
      round.marketByCoin.set(coin, ctx);
    } catch (error) {
      this.logPlanSkipRaw(
        round,
        coin,
        null,
        null,
        `market_data_unavailable: ${safeError(error)}`,
        null,
      );
      return [];
    }
    const leaderPos = round.leader.positions[coin] ?? "0";
    const followerPos = round.followerPositions[coin] ?? "0";
    const plan = planRebalance({
      coin,
      meta: ctx.meta,
      leaderPos,
      followerPos,
      markPx: ctx.markPx,
      midPx: ctx.midPx,
      ratio: round.effectiveRatio,
      maxNotionalUsd: round.task.max_notional_usd,
      maxSlippage: round.task.max_slippage,
    });
    this.trackDeviation(round, coin, plan);
    if (plan.status === "noop") {
      return [];
    }
    if (plan.status === "skip") {
      const blockedReason = this.coinAllowed(round.task, coin)
        ? (plan.reason ?? "skipped")
        : "coin_filtered";
      this.logPlanSkip(round, coin, plan, ctx, blockedReason);
      return [];
    }
    const coinAllowed = this.coinAllowed(round.task, coin);
    const allowedModels = coinAllowed
      ? plan.legs
      : plan.legs.filter((leg) => leg.reduceOnly);
    const legs = allowedModels.map((leg) =>
      this.toSchedulerLeg(
        round,
        coin,
        plan.posBefore,
        plan.targetPos,
        leg,
        round.triggeredAt,
      ),
    );
    if (!coinAllowed) {
      const filteredLegs = plan.legs.filter((leg) => !leg.reduceOnly);
      for (const leg of filteredLegs) {
        const schedulerLeg = this.toSchedulerLeg(
          round,
          coin,
          plan.posBefore,
          plan.targetPos,
          leg,
          round.triggeredAt,
        );
        this.logSkipLeg(round, schedulerLeg, "coin_filtered");
      }
      if (legs.length === 0 && filteredLegs.length === 0) {
        this.logPlanSkip(round, coin, plan, ctx, "coin_filtered");
      }
    }
    for (const skipped of plan.skippedLegs) {
      const targetSign = new Decimal(plan.targetPos);
      const side: "buy" | "sell" = targetSign.gt(0) ? "buy" : "sell";
      this.logs.write({
        taskId: round.task.id,
        walletId: round.task.wallet_id,
        walletName: round.task.wallet_name,
        triggerSource: round.triggerSource,
        coin,
        posBefore: plan.posBefore,
        targetPos: plan.targetPos,
        side,
        orderQty: null,
        result: "skipped",
        reason: skipped.reason,
        leaderPx: ctx.markPx,
        latencyMs: computeLatencyMs(round.triggeredAt, this.now()),
        createdAt: this.now(),
      });
    }
    return legs;
  }

  private emitAlert(event: AlertEvent): void {
    if (!this.alerts) {
      return;
    }
    try {
      const result = this.alerts.notify(event);
      if (result && typeof result.then === "function") {
        void Promise.resolve(result).catch(() => undefined);
      }
    } catch {
      // Alert delivery must never affect the reconcile path.
    }
  }

  private trackDeviation(
    round: RoundContext,
    coin: string,
    plan: RebalancePlan,
  ): void {
    if (!this.coinAllowed(round.task, coin)) {
      this.deviationStates.delete(coin);
      return;
    }
    let differs = false;
    try {
      differs = !new Decimal(plan.targetPos).eq(new Decimal(plan.posBefore));
    } catch {
      differs = false;
    }
    if (!differs) {
      this.deviationStates.delete(coin);
      return;
    }
    const now = this.now();
    let state = this.deviationStates.get(coin);
    if (!state) {
      state = { since: now, alerted: false };
      this.deviationStates.set(coin, state);
      return;
    }
    if (state.alerted) {
      return;
    }
    const elapsed = now - state.since;
    if (elapsed < this.deviationAlertMs) {
      return;
    }
    state.alerted = true;
    this.emitAlert({
      key: `deviation_persistent:${round.task.id}:${coin}`,
      severity: "warn",
      title: "持仓偏差持续未修复",
      message: `任务 #${round.task.id} 币种 ${coin} 持仓偏差已持续 ${Math.floor(elapsed / 1000)} 秒（当前 ${plan.posBefore}，目标 ${plan.targetPos}）`,
      details: {
        taskId: round.task.id,
        coin,
        posBefore: plan.posBefore,
        targetPos: plan.targetPos,
        since: state.since,
        elapsedMs: elapsed,
      },
    });
  }

  private toSchedulerLeg(
    round: RoundContext,
    coin: string,
    posBefore: string,
    targetPos: string,
    leg: RebalancePlan["legs"][number],
    triggeredAt: number,
  ): SchedulerLeg {
    return {
      coin,
      kind: leg.kind,
      side: leg.side,
      qty: leg.qty,
      limitPx: leg.limitPx,
      reduceOnly: leg.reduceOnly,
      notionalUsd: leg.notionalUsd,
      expectedBefore: posBefore,
      targetPos,
      triggerSource: round.triggerSource,
      triggeredAt,
    };
  }

  private async replanIncrease(
    original: SchedulerLeg,
  ): Promise<SchedulerLeg | null> {
    const round = this.activeRound;
    if (!round) {
      return null;
    }
    const task = this.loadTask();
    if (!task || task.status !== "running") {
      this.logSkipLeg(round, original, "task_not_running");
      return null;
    }

    let account;
    try {
      account = await this.exchange.getAccountState(round.signer.address);
    } catch (error) {
      this.logSkipLeg(
        round,
        original,
        `follower_fetch_failed: ${safeError(error)}`,
      );
      return null;
    }
    const followerPositions = positionsToMap(account.positions);
    const coin = original.coin;
    let ctx: MarketContext;
    try {
      ctx = await this.market.getMarketContext(coin);
      round.marketByCoin.set(coin, ctx);
    } catch (error) {
      this.logSkipLeg(
        round,
        original,
        `market_data_unavailable: ${safeError(error)}`,
      );
      return null;
    }
    const plan = planRebalance({
      coin,
      meta: ctx.meta,
      leaderPos: round.leader.positions[coin] ?? "0",
      followerPos: followerPositions[coin] ?? "0",
      markPx: ctx.markPx,
      midPx: ctx.midPx,
      ratio: round.effectiveRatio,
      maxNotionalUsd: task.max_notional_usd,
      maxSlippage: task.max_slippage,
    });
    if (plan.status === "noop") {
      this.logSkipLeg(round, original, "replan_noop");
      return null;
    }
    if (plan.status === "skip") {
      this.logPlanSkip(
        round,
        coin,
        plan,
        ctx,
        this.coinAllowed(task, coin)
          ? (plan.reason ?? "skipped")
          : "coin_filtered",
      );
      return null;
    }
    const firstLeg = plan.legs[0];
    if (!firstLeg) {
      return null;
    }
    const blockedLegModel = this.coinAllowed(task, coin) ? null : firstLeg;
    if (blockedLegModel && !firstLeg.reduceOnly) {
      const blockedLeg = this.toSchedulerLeg(
        round,
        coin,
        plan.posBefore,
        plan.targetPos,
        firstLeg,
        original.triggeredAt ?? round.triggeredAt,
      );
      this.logSkipLeg(round, blockedLeg, "coin_filtered");
      return null;
    }
    if (!firstLeg.reduceOnly) {
      const capacity = await this.checkTotalNotionalCapacity(
        task,
        round,
        account.positions,
        new Decimal(firstLeg.notionalUsd),
      );
      if (!capacity.ok) {
        const blockedLeg = this.toSchedulerLeg(
          round,
          coin,
          plan.posBefore,
          plan.targetPos,
          firstLeg,
          original.triggeredAt ?? round.triggeredAt,
        );
        this.logSkipLeg(round, blockedLeg, capacity.reason);
        return null;
      }
    }
    return this.toSchedulerLeg(
      round,
      coin,
      plan.posBefore,
      plan.targetPos,
      firstLeg,
      original.triggeredAt ?? round.triggeredAt,
    );
  }

  private async executeLeg(leg: SchedulerLeg): Promise<void> {
    const round = this.activeRound;
    if (!round) {
      return;
    }
    const task = this.loadTask();
    if (!task || task.status !== "running") {
      this.logSkipLeg(round, leg, "task_not_running");
      return;
    }

    const reduction = isReductionLeg(leg);
    const key = backoffKey(task.wallet_id, leg.coin);
    if (!reduction) {
      if (
        this.backoff.isBlocked(key, {
          bypass: round.bypassBackoff,
          reduceOnly: false,
        })
      ) {
        this.logSkipLeg(round, leg, "backoff_active");
        return;
      }
      if (
        leg.kind === "open" ||
        leg.kind === "add" ||
        leg.kind === "flip_open"
      ) {
        const driftReason = await this.checkPriceDrift(round, task, leg);
        if (driftReason) {
          this.logSkipLeg(round, leg, driftReason);
          return;
        }
      }
      if (leg.kind === "open" || leg.kind === "flip_open") {
        const synced = await this.syncLeverage(round, leg);
        if (!synced) {
          return;
        }
      }
    }

    let intent: OrderIntent;
    try {
      intent = await this.intents.submitNew({
        taskId: task.id,
        walletId: task.wallet_id,
        coin: leg.coin,
        kind: leg.kind,
        triggerSource: leg.triggerSource || round.triggerSource,
        side: leg.side,
        qty: leg.qty,
        limitPx: leg.limitPx,
        reduceOnly: leg.reduceOnly,
        expectedBefore: leg.expectedBefore,
        targetPos: leg.targetPos,
      });
    } catch (error) {
      if (error instanceof ActiveIntentExistsError) {
        this.logSkipLeg(round, leg, "active_intent");
        return;
      }
      this.logSkipLeg(
        round,
        leg,
        `order_submit_failed: ${safeError(error)}`,
      );
      return;
    }
    round.submitted += 1;
    const finalIntent = await this.waitForSettlement(intent);
    const ctx = round.marketByCoin.get(leg.coin);
    const latencyMs = computeLatencyMs(
      leg.triggeredAt ?? round.triggeredAt,
      finalIntent.submittedAt ?? this.now(),
    );
    const base = {
      taskId: task.id,
      walletId: task.wallet_id,
      walletName: task.wallet_name,
      triggerSource: leg.triggerSource || round.triggerSource,
      coin: leg.coin,
      posBefore: leg.expectedBefore,
      targetPos: leg.targetPos,
      side: leg.side,
      orderQty: leg.qty,
      leaderPx: ctx?.markPx ?? null,
      latencyMs,
      cloid: finalIntent.cloid,
      createdAt: this.now(),
    };

    if (finalIntent.status === "settled" || finalIntent.status === "acked") {
      let result: "filled" | "partial" = "filled";
      try {
        const filled = new Decimal(finalIntent.filledQty ?? "0");
        if (filled.lt(leg.qty)) {
          result = "partial";
        }
      } catch {
        result = "partial";
      }
      this.logs.write({
        ...base,
        result,
        reason:
          finalIntent.status === "acked"
            ? "awaiting_position_confirmation"
            : null,
        avgFillPx: finalIntent.avgFillPx,
        slippageBps: computeSlippageBps(
          leg.side,
          finalIntent.avgFillPx,
          ctx?.midPx,
        ),
      });
      this.backoff.clear(key);
      return;
    }

    if (finalIntent.status === "rejected") {
      this.logs.write({
        ...base,
        result: "failed",
        reason: finalIntent.lastError ?? "rejected",
      });
      if (
        finalIntent.failureKind === "auth" ||
        finalIntent.failureKind === "api"
      ) {
        this.emitAlert({
          key: `order_rejected:${task.id}:${leg.coin}:${finalIntent.failureKind}`,
          severity: "error",
          title: "订单被交易所拒绝",
          message: `任务 #${task.id} ${leg.coin} ${leg.side} ${leg.qty} 被拒绝（${finalIntent.failureKind}）：${finalIntent.lastError ?? "未知原因"}`,
          details: {
            taskId: task.id,
            walletId: task.wallet_id,
            coin: leg.coin,
            side: leg.side,
            qty: leg.qty,
            kind: leg.kind,
            failureKind: finalIntent.failureKind,
            reason: finalIntent.lastError ?? null,
          },
        });
      }
      if (!reduction) {
        const failureKind: OrderFailureKind | null = finalIntent.failureKind;
        this.backoff.recordFailure(key, {
          status: finalIntent.status,
          failureKind,
          reduceOnly: false,
          error: finalIntent.lastError,
        });
      }
      return;
    }

    this.logs.write({
      ...base,
      result: "failed",
      reason: finalIntent.lastError ?? "order_status_unknown",
    });
  }

  private async waitForSettlement(intent: OrderIntent): Promise<OrderIntent> {
    let current = intent;
    if (current.status !== "acked") {
      return current;
    }
    const deadline = this.now() + this.settleTimeoutMs;
    while (true) {
      const result = await this.intents.settleAcked(current.id);
      if (result.settled) {
        return result.intent;
      }
      current = result.intent;
      if (current.status !== "acked") {
        return current;
      }
      if (this.now() >= deadline) {
        return current;
      }
      await this.sleep(this.settlePollMs);
    }
  }

  private async syncLeverage(
    round: RoundContext,
    leg: SchedulerLeg,
  ): Promise<boolean> {
    const ctx = await this.getMarket(round, leg.coin);
    if (!ctx) {
      return false;
    }
    const info = round.leader.leverages[leg.coin];
    const leaderIsCross = info?.isCross ?? true;
    const leaderLeverage = info?.leverage ?? round.task.max_leverage;
    const leverage = Math.max(
      1,
      Math.floor(
        Math.min(leaderLeverage, round.task.max_leverage, ctx.meta.maxLeverage),
      ),
    );
    try {
      await this.exchange.updateLeverage(
        round.signer,
        leg.coin,
        leverage,
        leaderIsCross,
      );
      return true;
    } catch {
      // A manual open order can block switching margin mode. Fall back to
      // updating leverage in the follower's current mode once.
      let fallbackIsCross = leaderIsCross;
      try {
        const account = await this.exchange.getAccountState(round.signer.address);
        const position = account.positions.find((p) => p.coin === leg.coin);
        if (position) {
          fallbackIsCross = position.leverageType === "cross";
        }
      } catch {
        // ignore fallback read failure and retry with leader mode
      }
      try {
        await this.exchange.updateLeverage(
          round.signer,
          leg.coin,
          leverage,
          fallbackIsCross,
        );
        return true;
      } catch (error) {
        this.logSkipLeg(
          round,
          leg,
          `leverage_sync_failed: ${safeError(error)}`,
        );
        return false;
      }
    }
  }

  private async getMarket(
    round: RoundContext,
    coin: string,
  ): Promise<MarketContext | null> {
    const cached = round.marketByCoin.get(coin);
    if (cached) {
      return cached;
    }
    try {
      const ctx = await this.market.getMarketContext(coin);
      round.marketByCoin.set(coin, ctx);
      return ctx;
    } catch (error) {
      this.logPlanSkipRaw(
        round,
        coin,
        null,
        null,
        `market_data_unavailable: ${safeError(error)}`,
        null,
      );
      return null;
    }
  }

  private logPlanSkip(
    round: RoundContext,
    coin: string,
    plan: RebalancePlan,
    ctx: MarketContext,
    reason: string,
  ): void {
    this.logs.write({
      taskId: round.task.id,
      walletId: round.task.wallet_id,
      walletName: round.task.wallet_name,
      triggerSource: round.triggerSource,
      coin,
      posBefore: plan.posBefore,
      targetPos: plan.targetPos,
      result: "skipped",
      reason,
      leaderPx: ctx.markPx,
      latencyMs: computeLatencyMs(round.triggeredAt, this.now()),
      createdAt: this.now(),
    });
  }

  private logPlanSkipRaw(
    round: RoundContext,
    coin: string,
    posBefore: string | null,
    targetPos: string | null,
    reason: string,
    leaderPx: string | null,
  ): void {
    this.logs.write({
      taskId: round.task.id,
      walletId: round.task.wallet_id,
      walletName: round.task.wallet_name,
      triggerSource: round.triggerSource,
      coin,
      posBefore,
      targetPos,
      result: "skipped",
      reason,
      leaderPx,
      latencyMs: computeLatencyMs(round.triggeredAt, this.now()),
      createdAt: this.now(),
    });
  }

  private logSkipLeg(
    round: RoundContext,
    leg: SchedulerLeg,
    reason: string,
  ): void {
    const ctx = round.marketByCoin.get(leg.coin);
    this.logs.write({
      taskId: round.task.id,
      walletId: round.task.wallet_id,
      walletName: round.task.wallet_name,
      triggerSource: leg.triggerSource || round.triggerSource,
      coin: leg.coin,
      posBefore: leg.expectedBefore,
      targetPos: leg.targetPos,
      side: leg.side,
      orderQty: leg.qty,
      result: "skipped",
      reason,
      leaderPx: ctx?.markPx ?? null,
      latencyMs: computeLatencyMs(
        leg.triggeredAt ?? round.triggeredAt,
        this.now(),
      ),
      createdAt: this.now(),
    });
  }

  private logAbort(
    task: TaskRow,
    triggerSource: string,
    reason: string,
  ): void {
    this.logs.write({
      taskId: task.id,
      walletId: task.wallet_id,
      walletName: task.wallet_name,
      triggerSource,
      coin: "*",
      result: "skipped",
      reason,
      createdAt: this.now(),
    });
  }

  private async checkPriceDrift(
    round: RoundContext,
    task: TaskRow,
    leg: SchedulerLeg,
  ): Promise<string | null> {
    if (!task.max_price_drift_pct) {
      return null;
    }
    let threshold: Decimal;
    try {
      threshold = new Decimal(task.max_price_drift_pct);
    } catch {
      return null;
    }
    if (!threshold.isFinite() || threshold.lt(0)) {
      return null;
    }
    let ctx: MarketContext;
    try {
      ctx = await this.market.getMarketContext(leg.coin);
      round.marketByCoin.set(leg.coin, ctx);
    } catch {
      return "market_data_unavailable";
    }
    const stored = this.priceReference?.get(task.leader_address, leg.coin);
    const rawRef =
      stored?.price ?? round.leader.entryPrices?.[leg.coin] ?? null;
    if (!rawRef) {
      return null;
    }
    let ref: Decimal;
    let mid: Decimal;
    try {
      ref = new Decimal(rawRef);
      mid = new Decimal(ctx.midPx);
    } catch {
      return null;
    }
    if (!ref.isFinite() || !ref.gt(0) || !mid.isFinite() || !mid.gt(0)) {
      return null;
    }
    const drift =
      leg.side === "buy"
        ? mid.minus(ref).div(ref)
        : ref.minus(mid).div(ref);
    return drift.gt(threshold) ? "price_drift_exceeded" : null;
  }

  private async checkTotalNotionalCapacity(
    task: TaskRow,
    round: RoundContext,
    positions: AccountState["positions"],
    additionalNotional: Decimal,
  ): Promise<{ ok: true } | { ok: false; reason: string }> {
    if (!task.max_total_notional_usd) {
      return { ok: true };
    }
    let cap: Decimal;
    try {
      cap = new Decimal(task.max_total_notional_usd);
    } catch {
      return { ok: true };
    }
    if (!cap.isFinite() || !cap.gt(0)) {
      return { ok: true };
    }
    const current = await this.computeTotalNotional(round, positions);
    if (current === null) {
      return { ok: false, reason: "max_total_notional_unknown" };
    }
    if (current.plus(additionalNotional).gt(cap)) {
      return { ok: false, reason: "max_total_notional" };
    }
    return { ok: true };
  }

  private async computeTotalNotional(
    round: RoundContext,
    positions: AccountState["positions"],
  ): Promise<Decimal | null> {
    let total = new Decimal(0);
    for (const position of positions) {
      let size: Decimal;
      try {
        size = new Decimal(position.szi);
      } catch {
        return null;
      }
      if (size.isZero()) {
        continue;
      }
      let ctx = round.marketByCoin.get(position.coin);
      if (!ctx) {
        try {
          const fetched = await this.market.getMarketContext(position.coin);
          round.marketByCoin.set(position.coin, fetched);
          ctx = fetched;
        } catch {
          return null;
        }
      }
      let value: Decimal;
      try {
        const mark = new Decimal(ctx.markPx);
        if (!mark.isFinite() || !mark.gt(0)) {
          return null;
        }
        value = size.abs().times(mark);
      } catch {
        return null;
      }
      total = total.plus(value);
    }
    return total;
  }

  private coinAllowed(task: TaskRow, coin: string): boolean {
    return isCoinAllowed(
      coin,
      parseStoredCoinList(task.coin_whitelist),
      parseStoredCoinList(task.coin_blacklist),
    );
  }

  private evaluateDrawdownBreaker(
    task: TaskRow,
    account: AccountState,
    triggerSource: string,
    triggeredAt: number | undefined,
  ): ReconcileOutcome | null {
    if (!task.max_drawdown_pct) {
      return null;
    }
    let threshold: Decimal;
    try {
      threshold = new Decimal(task.max_drawdown_pct);
    } catch {
      return null;
    }
    if (!threshold.isFinite() || !threshold.gt(0)) {
      return null;
    }
    let equity: Decimal;
    try {
      equity = new Decimal(account.accountValue);
    } catch {
      this.logAbort(task, triggerSource, "equity_unavailable: invalid equity");
      return { status: "aborted", submitted: 0, reason: "equity_unavailable" };
    }
    if (!equity.isFinite() || !equity.gt(0)) {
      this.logAbort(task, triggerSource, "equity_unavailable: non-positive equity");
      return { status: "aborted", submitted: 0, reason: "equity_unavailable" };
    }

    let peak: Decimal | null = null;
    if (task.peak_equity_usd) {
      try {
        const parsed = new Decimal(task.peak_equity_usd);
        if (parsed.isFinite() && parsed.gt(0)) {
          peak = parsed;
        }
      } catch {
        peak = null;
      }
    }
    if (peak === null) {
      peak = equity;
      this.persistPeakEquity(task.id, peak);
    } else if (equity.gt(peak)) {
      peak = equity;
      this.persistPeakEquity(task.id, peak);
    }

    const drawdown = peak.minus(equity).div(peak);
    if (drawdown.lt(threshold)) {
      return null;
    }
    const details = {
      peakEquityUsd: peak.toString(),
      currentEquityUsd: equity.toString(),
      drawdownPct: drawdown.toString(),
    };
    this.logs.write({
      taskId: task.id,
      walletId: task.wallet_id,
      walletName: task.wallet_name,
      triggerSource: "risk_breaker",
      coin: "*",
      result: "skipped",
      reason: "max_drawdown_breaker",
      latencyMs: computeLatencyMs(triggeredAt ?? this.now(), this.now()),
      createdAt: this.now(),
    });
    this.emitAlert({
      key: `max_drawdown_breaker:${task.id}`,
      severity: "error",
      title: "最大回撤熔断触发",
      message: `任务 #${task.id} 回撤 ${drawdown.times(100).toFixed(2)}% 达到阈值 ${threshold.times(100).toFixed(2)}%，已触发停止并平仓`,
      details: {
        taskId: task.id,
        walletId: task.wallet_id,
        reason: "max_drawdown_breaker",
        threshold: task.max_drawdown_pct,
        peakEquityUsd: details.peakEquityUsd,
        currentEquityUsd: details.currentEquityUsd,
        drawdownPct: details.drawdownPct,
      },
    });
    try {
      const result = this.onBreakerTriggered?.(
        task.id,
        "max_drawdown_breaker",
        details,
      );
      if (result && typeof result.then === "function") {
        void Promise.resolve(result).catch(() => undefined);
      }
    } catch {
      // Breaker notification failure must not re-enable trading.
    }
    return {
      status: "aborted",
      submitted: 0,
      reason: "max_drawdown_breaker",
      riskBreaker: true,
    };
  }

  private persistPeakEquity(taskId: number, peak: Decimal): void {
    try {
      this.db.raw
        .prepare(
          "UPDATE copy_tasks SET peak_equity_usd = ? WHERE id = ? AND status = 'running'",
        )
        .run(peak.toString(), taskId);
    } catch {
      // Peak persistence failure is surfaced on the next round.
    }
  }

  private loadTask(): TaskRow | null {
    const row = this.db.raw
      .prepare(
        `SELECT t.id, t.wallet_id, w.name AS wallet_name, t.leader_address,
                t.mode, t.ratio, t.max_notional_usd, t.max_leverage,
                t.max_slippage, t.sizing_mode, t.max_total_notional_usd,
                t.coin_whitelist, t.coin_blacklist, t.max_price_drift_pct,
                t.max_drawdown_pct, t.peak_equity_usd,
                t.status, t.lock_baseline_ts
         FROM copy_tasks t
         JOIN wallets w ON w.id = t.wallet_id
         WHERE t.id = ?`,
      )
      .get(this.taskId) as TaskRow | undefined;
    return row ?? null;
  }
}
