import { Decimal } from "decimal.js";

import {
  computeEffectiveRatio,
  computeTargetPosition,
  isMainPerpCoin,
} from "../calculator.js";
import type { ExchangePort } from "../exchange/types.js";
import { HttpError } from "../http/errors.js";
import type { TaskLifecycleService } from "../engine/taskLifecycle.js";
import type { MarketDataSource } from "../engine/taskRunner.js";
import type { TaskService, TaskView } from "./taskService.js";

export interface ComparisonRow {
  readonly coin: string;
  readonly leaderPos: string;
  readonly targetPos: string | null;
  readonly followerPos: string;
  readonly delta: string | null;
  readonly isLocked: boolean;
  readonly isFollowed: boolean;
  readonly targetReason: "ok" | "locked" | "market_unavailable" | "equity_unavailable";
}

export interface ComparisonView {
  readonly taskId: number;
  readonly walletId: number;
  readonly leaderAddress: string;
  readonly ratio: string;
  readonly sizingMode: "fixed_ratio" | "equity_ratio";
  readonly effectiveRatio: string | null;
  readonly rows: ComparisonRow[];
  readonly updatedAt: number;
}

export interface ComparisonServiceDeps {
  readonly exchange: ExchangePort;
  readonly market: MarketDataSource;
  readonly tasks: TaskService;
  readonly lifecycle: TaskLifecycleService;
  readonly now?: (() => number) | undefined;
}

function normalize(value: string | number | Decimal | undefined): string {
  const dec = new Decimal(value ?? "0");
  const normalized = dec.isZero() ? new Decimal(0) : dec;
  return normalized.toFixed();
}

function safeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export class ComparisonService {
  private readonly exchange: ExchangePort;
  private readonly market: MarketDataSource;
  private readonly tasks: TaskService;
  private readonly lifecycle: TaskLifecycleService;
  private readonly now: () => number;

  constructor(deps: ComparisonServiceDeps) {
    this.exchange = deps.exchange;
    this.market = deps.market;
    this.tasks = deps.tasks;
    this.lifecycle = deps.lifecycle;
    this.now = deps.now ?? (() => Date.now());
  }

  async getComparison(taskId: number): Promise<ComparisonView> {
    const task = this.tasks.getTask(taskId);
    let leader;
    let account;
    try {
      [leader, account] = await Promise.all([
        this.exchange.getLeaderPositions(task.leaderAddress),
        this.exchange.getAccountState(task.walletAddress),
      ]);
    } catch (error) {
      throw new HttpError(
        502,
        "EXTERNAL_DATA_UNAVAILABLE",
        `Unable to load comparison data: ${safeError(error)}`,
      );
    }
    const sets = this.lifecycle.getRunner(taskId).coinSets.getSets(taskId);
    let effectiveRatio: string | null;
    try {
      effectiveRatio = computeEffectiveRatio({
        sizingMode: task.sizingMode,
        ratio: task.ratio,
        followerEquity: account.accountValue,
        leaderEquity: leader.accountValue,
      });
    } catch {
      effectiveRatio = null;
    }
    const lockedSet = new Set(sets.locked.filter(isMainPerpCoin));
    const followedSet = new Set(sets.followed.filter(isMainPerpCoin));
    const followerPositions: Record<string, string> = {};
    for (const position of account.positions) {
      followerPositions[position.coin] = position.szi;
    }

    const union = new Set<string>();
    for (const [coin, raw] of Object.entries(leader.positions)) {
      if (!isMainPerpCoin(coin)) {
        continue;
      }
      try {
        if (!new Decimal(raw).isZero()) {
          union.add(coin);
        }
      } catch {
        // ignore malformed market position
      }
    }
    for (const coin of lockedSet) {
      union.add(coin);
    }
    for (const coin of followedSet) {
      union.add(coin);
    }

    const rows = await Promise.all(
      [...union].sort().map((coin) =>
        this.buildRow(
          task,
          coin,
          normalize(leader.positions[coin]),
          normalize(followerPositions[coin]),
          lockedSet.has(coin),
          followedSet.has(coin),
          effectiveRatio,
        ),
      ),
    );
    return {
      taskId: task.id,
      walletId: task.walletId,
      leaderAddress: task.leaderAddress,
      ratio: task.ratio,
      sizingMode: task.sizingMode,
      effectiveRatio,
      rows,
      updatedAt: this.now(),
    };
  }

  private async buildRow(
    task: TaskView,
    coin: string,
    leaderPos: string,
    followerPos: string,
    isLocked: boolean,
    isFollowed: boolean,
    effectiveRatio: string | null,
  ): Promise<ComparisonRow> {
    if (isLocked) {
      return {
        coin,
        leaderPos,
        targetPos: null,
        followerPos,
        delta: null,
        isLocked: true,
        isFollowed,
        targetReason: "locked",
      };
    }
    if (new Decimal(leaderPos).isZero()) {
      const target = new Decimal(0);
      return {
        coin,
        leaderPos,
        targetPos: normalize(target),
        followerPos,
        delta: normalize(target.minus(new Decimal(followerPos))),
        isLocked: false,
        isFollowed,
        targetReason: "ok",
      };
    }
    if (effectiveRatio === null) {
      return {
        coin,
        leaderPos,
        targetPos: null,
        followerPos,
        delta: null,
        isLocked: false,
        isFollowed,
        targetReason: "equity_unavailable",
      };
    }
    try {
      const context = await this.market.getMarketContext(coin);
      if (context.meta.isDelisted) {
        return {
          coin,
          leaderPos,
          targetPos: "0",
          followerPos,
          delta: normalize(new Decimal(0).minus(new Decimal(followerPos))),
          isLocked: false,
          isFollowed,
          targetReason: "ok",
        };
      }
      const target = computeTargetPosition({
        leaderPos,
        ratio: effectiveRatio,
        markPx: context.markPx,
        szDecimals: context.meta.szDecimals,
        maxNotionalUsd: task.maxNotionalUsd,
      });
      return {
        coin,
        leaderPos,
        targetPos: target.targetPos,
        followerPos,
        delta: normalize(
          new Decimal(target.targetPos).minus(new Decimal(followerPos)),
        ),
        isLocked: false,
        isFollowed,
        targetReason: "ok",
      };
    } catch {
      return {
        coin,
        leaderPos,
        targetPos: null,
        followerPos,
        delta: null,
        isLocked: false,
        isFollowed,
        targetReason: "market_unavailable",
      };
    }
  }
}
