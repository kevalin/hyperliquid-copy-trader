import { randomBytes } from "node:crypto";

import { Decimal } from "decimal.js";

import type { AppDatabase } from "../db/index.js";
import type {
  AccountState,
  Cloid,
  ExchangePort,
  OrderFailureKind,
  OrderRequest,
  OrderResult,
  WalletSigner,
} from "../exchange/types.js";

export type OrderIntentStatus =
  | "prepared"
  | "submitting"
  | "acked"
  | "uncertain"
  | "settled"
  | "rejected";

export type OrderIntentKind =
  | "open"
  | "add"
  | "reduce"
  | "close"
  | "flip_close"
  | "flip_open";

export interface OrderIntent {
  readonly id: number;
  readonly taskId: number;
  readonly walletId: number;
  readonly coin: string;
  readonly cloid: Cloid;
  readonly kind: OrderIntentKind;
  readonly triggerSource: string;
  readonly side: "buy" | "sell";
  readonly qty: string;
  readonly limitPx: string;
  readonly reduceOnly: boolean;
  readonly expectedBefore: string;
  readonly targetPos: string;
  readonly status: OrderIntentStatus;
  readonly attempts: number;
  readonly lastError: string | null;
  readonly failureKind: OrderFailureKind | null;
  readonly lastProbeAt: number | null;
  readonly orderId: number | null;
  readonly filledQty: string | null;
  readonly avgFillPx: string | null;
  readonly createdAt: number;
  readonly submittedAt: number | null;
  readonly resolvedAt: number | null;
}

export interface CreateOrderIntentInput {
  readonly taskId: number;
  readonly walletId: number;
  readonly coin: string;
  readonly kind: OrderIntentKind;
  readonly triggerSource: string;
  readonly side: "buy" | "sell";
  readonly qty: string;
  readonly limitPx: string;
  readonly reduceOnly: boolean;
  readonly expectedBefore: string;
  readonly targetPos: string;
  readonly cloid?: Cloid;
}

export interface SettleResult {
  readonly settled: boolean;
  readonly intent: OrderIntent;
}

export class OrderIntentError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "OrderIntentError";
  }
}

export class ActiveIntentExistsError extends OrderIntentError {
  constructor(walletId: number, coin: string) {
    super(`Active order intent already exists for wallet ${walletId} ${coin}`);
    this.name = "ActiveIntentExistsError";
  }
}

export class IntentStateError extends OrderIntentError {
  constructor(message: string) {
    super(message);
    this.name = "IntentStateError";
  }
}

interface IntentRow {
  id: number;
  task_id: number;
  wallet_id: number;
  coin: string;
  cloid: string;
  kind: string;
  trigger_source: string;
  side: string;
  qty: string;
  limit_px: string;
  reduce_only: number;
  expected_before: string;
  target_pos: string;
  status: string;
  attempts: number;
  last_error: string | null;
  failure_kind: string | null;
  last_probe_at: number | null;
  order_id: number | null;
  filled_qty: string | null;
  avg_fill_px: string | null;
  created_at: number;
  submitted_at: number | null;
  resolved_at: number | null;
}

function mapRow(row: Record<string, unknown>): OrderIntent {
  const raw = row as unknown as IntentRow;
  return {
    id: raw.id,
    taskId: raw.task_id,
    walletId: raw.wallet_id,
    coin: raw.coin,
    cloid: raw.cloid as Cloid,
    kind: raw.kind as OrderIntentKind,
    triggerSource: raw.trigger_source,
    side: raw.side as "buy" | "sell",
    qty: raw.qty,
    limitPx: raw.limit_px,
    reduceOnly: raw.reduce_only === 1,
    expectedBefore: raw.expected_before,
    targetPos: raw.target_pos,
    status: raw.status as OrderIntentStatus,
    attempts: raw.attempts,
    lastError: raw.last_error,
    failureKind: raw.failure_kind as OrderFailureKind | null,
    lastProbeAt: raw.last_probe_at,
    orderId: raw.order_id,
    filledQty: raw.filled_qty,
    avgFillPx: raw.avg_fill_px,
    createdAt: raw.created_at,
    submittedAt: raw.submitted_at,
    resolvedAt: raw.resolved_at,
  };
}

const CLOB_RE = /^0x[0-9a-fA-F]{32}$/;

export function generateCloid(): Cloid {
  return `0x${randomBytes(16).toString("hex")}`;
}

function safeErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export interface OrderIntentManagerDeps {
  readonly db: AppDatabase;
  readonly exchange: Pick<
    ExchangePort,
    "placeIocOrder" | "queryOrderStatus" | "getAccountState"
  >;
  readonly signerForWallet: (walletId: number) => Promise<WalletSigner>;
  readonly now?: (() => number) | undefined;
  readonly generateCloid?: (() => Cloid) | undefined;
  readonly allowCloidReplay?: boolean | undefined;
  readonly replayGraceMs?: number | undefined;
  readonly settleTolerance?: string | undefined;
}

export class OrderIntentManager {
  private readonly db: AppDatabase;
  private readonly exchange: OrderIntentManagerDeps["exchange"];
  private readonly signerForWallet: (walletId: number) => Promise<WalletSigner>;
  private readonly now: () => number;
  private readonly makeCloid: () => Cloid;
  private readonly allowCloidReplay: boolean;
  private readonly replayGraceMs: number;
  private readonly settleTolerance: string;

  constructor(deps: OrderIntentManagerDeps) {
    this.db = deps.db;
    this.exchange = deps.exchange;
    this.signerForWallet = deps.signerForWallet;
    this.now = deps.now ?? (() => Date.now());
    this.makeCloid = deps.generateCloid ?? generateCloid;
    this.allowCloidReplay = deps.allowCloidReplay ?? false;
    this.replayGraceMs = deps.replayGraceMs ?? 5_000;
    this.settleTolerance = deps.settleTolerance ?? "0";
  }

  getById(id: number): OrderIntent | null {
    const row = this.db.raw
      .prepare("SELECT * FROM order_intents WHERE id = ?")
      .get(id);
    return row ? mapRow(row) : null;
  }

  getActive(walletId: number, coin: string): OrderIntent | null {
    const row = this.db.raw
      .prepare(
        `SELECT * FROM order_intents
         WHERE wallet_id = ? AND coin = ?
           AND status IN ('prepared','submitting','acked','uncertain')`,
      )
      .get(walletId, coin);
    return row ? mapRow(row) : null;
  }

  listUnresolved(): OrderIntent[] {
    return this.db.raw
      .prepare(
        `SELECT * FROM order_intents
         WHERE status IN ('prepared','submitting','acked','uncertain')
         ORDER BY id ASC`,
      )
      .all()
      .map((row) => mapRow(row));
  }

  createIntent(input: CreateOrderIntentInput): OrderIntent {
    const cloid = input.cloid ?? this.makeCloid();
    if (!CLOB_RE.test(cloid)) {
      throw new OrderIntentError("Invalid cloid");
    }
    const now = this.now();
    try {
      const result = this.db.raw
        .prepare(
          `INSERT INTO order_intents
           (task_id, wallet_id, coin, cloid, kind, trigger_source, side, qty, limit_px,
            reduce_only, expected_before, target_pos, status, attempts, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'prepared', 0, ?)`,
        )
        .run(
          input.taskId,
          input.walletId,
          input.coin,
          cloid,
          input.kind,
          input.triggerSource,
          input.side,
          input.qty,
          input.limitPx,
          input.reduceOnly ? 1 : 0,
          input.expectedBefore,
          input.targetPos,
          now,
        );
      return this.getById(Number(result.lastInsertRowid)) as OrderIntent;
    } catch (error) {
      if (
        error instanceof Error &&
        /order_intents\.(wallet_id|coin)|idx_order_intents_active_coin/.test(
          error.message,
        ) &&
        /UNIQUE/i.test(error.message)
      ) {
        throw new ActiveIntentExistsError(input.walletId, input.coin);
      }
      if (
        error instanceof Error &&
        /order_intents\.cloid/.test(error.message)
      ) {
        throw new OrderIntentError("Duplicate cloid");
      }
      throw error;
    }
  }

  toOrderRequest(intent: OrderIntent): OrderRequest {
    return {
      coin: intent.coin,
      side: intent.side,
      qty: intent.qty,
      limitPx: intent.limitPx,
      reduceOnly: intent.reduceOnly,
      cloid: intent.cloid,
    };
  }

  async submitNew(input: CreateOrderIntentInput): Promise<OrderIntent> {
    const intent = this.createIntent(input);
    return this.submitPrepared(intent.id);
  }

  async submitPrepared(intentId: number): Promise<OrderIntent> {
    const existing = this.getById(intentId);
    if (!existing) {
      throw new OrderIntentError("Order intent not found");
    }
    if (existing.status !== "prepared") {
      throw new IntentStateError(
        `Cannot submit intent in status ${existing.status}`,
      );
    }
    const claimed = this.db.raw
      .prepare(
        `UPDATE order_intents
         SET status = 'submitting', attempts = attempts + 1,
             submitted_at = COALESCE(submitted_at, ?)
         WHERE id = ? AND status = 'prepared'`,
      )
      .run(this.now(), intentId);
    if (Number(claimed.changes) !== 1) {
      throw new IntentStateError("Intent was already claimed");
    }
    const intent = this.getById(intentId) as OrderIntent;
    return this.sendIntent(intent);
  }

  private async sendIntent(intent: OrderIntent): Promise<OrderIntent> {
    let result: OrderResult;
    try {
      const signer = await this.signerForWallet(intent.walletId);
      result = await this.exchange.placeIocOrder(
        signer,
        this.toOrderRequest(intent),
      );
    } catch (error) {
      result = {
        status: "unknown",
        orderId: null,
        filledQty: "0",
        avgPx: null,
        error: safeErrorMessage(error),
        failureKind: "transport",
      };
    }
    return this.applySubmissionResult(intent.id, result);
  }

  private applySubmissionResult(
    intentId: number,
    result: OrderResult,
  ): OrderIntent {
    const now = this.now();
    if (result.status === "filled" || result.status === "partial") {
      this.db.raw
        .prepare(
          `UPDATE order_intents
           SET status = 'acked', order_id = ?, filled_qty = ?, avg_fill_px = ?,
               last_error = NULL, failure_kind = NULL
           WHERE id = ? AND status = 'submitting'`,
        )
        .run(
          result.orderId,
          result.filledQty,
          result.avgPx,
          intentId,
        );
    } else if (result.status === "rejected") {
      this.db.raw
        .prepare(
          `UPDATE order_intents
           SET status = 'rejected', last_error = ?, failure_kind = ?, resolved_at = ?
           WHERE id = ? AND status = 'submitting'`,
        )
        .run(
          result.error,
          result.failureKind ?? null,
          now,
          intentId,
        );
    } else {
      this.db.raw
        .prepare(
          `UPDATE order_intents
           SET status = 'uncertain', last_error = ?, failure_kind = ?,
               last_probe_at = ?
           WHERE id = ? AND status = 'submitting'`,
        )
        .run(
          result.error,
          result.failureKind ?? null,
          now,
          intentId,
        );
    }
    return this.getById(intentId) as OrderIntent;
  }

  async settleAcked(intentId: number): Promise<SettleResult> {
    const intent = this.getById(intentId);
    if (!intent) {
      throw new OrderIntentError("Order intent not found");
    }
    if (intent.status !== "acked") {
      return { settled: intent.status === "settled", intent };
    }
    let account: AccountState;
    try {
      const signer = await this.signerForWallet(intent.walletId);
      account = await this.exchange.getAccountState(signer.address);
    } catch {
      return { settled: false, intent };
    }
    const actualRaw =
      account.positions.find((position) => position.coin === intent.coin)
        ?.szi ?? "0";
    const filled = new Decimal(intent.filledQty ?? "0");
    const signedFill = intent.side === "buy" ? filled : filled.negated();
    const expected = new Decimal(intent.expectedBefore).plus(signedFill);
    const actual = new Decimal(actualRaw);
    if (actual.minus(expected).abs().lte(this.settleTolerance)) {
      this.db.raw
        .prepare(
          `UPDATE order_intents
           SET status = 'settled', resolved_at = ?
           WHERE id = ? AND status = 'acked'`,
        )
        .run(this.now(), intentId);
      return {
        settled: true,
        intent: this.getById(intentId) as OrderIntent,
      };
    }
    return { settled: false, intent };
  }

  async recoverIntent(intentId: number): Promise<OrderIntent> {
    const intent = this.getById(intentId);
    if (!intent) {
      throw new OrderIntentError("Order intent not found");
    }
    if (intent.status === "prepared") {
      return this.submitPrepared(intentId);
    }
    if (intent.status === "submitting") {
      this.db.raw
        .prepare(
          `UPDATE order_intents
           SET status = 'uncertain', last_probe_at = COALESCE(last_probe_at, ?)
           WHERE id = ? AND status = 'submitting'`,
        )
        .run(this.now(), intentId);
      return this.resolveUncertain(intentId);
    }
    if (intent.status === "acked") {
      const result = await this.settleAcked(intentId);
      return result.intent;
    }
    if (intent.status === "uncertain") {
      return this.resolveUncertain(intentId);
    }
    return intent;
  }

  async resolveUncertain(intentId: number): Promise<OrderIntent> {
    let intent = this.getById(intentId);
    if (!intent) {
      throw new OrderIntentError("Order intent not found");
    }
    if (intent.status !== "uncertain") {
      return intent;
    }
    const probeAt = this.now();
    let query;
    try {
      const signer = await this.signerForWallet(intent.walletId);
      query = await this.exchange.queryOrderStatus(signer.address, intent.cloid);
    } catch (error) {
      this.db.raw
        .prepare(
          `UPDATE order_intents SET last_probe_at = ?, last_error = ?
           WHERE id = ? AND status = 'uncertain'`,
        )
        .run(probeAt, safeErrorMessage(error), intentId);
      return this.getById(intentId) as OrderIntent;
    }

    if (query.status === "found") {
      const status = query.orderStatus ?? "";
      if (status === "filled") {
        const filledQty = query.filledQty ?? intent.qty;
        this.db.raw
          .prepare(
            `UPDATE order_intents
             SET status = 'acked', order_id = ?, filled_qty = ?, avg_fill_px = ?,
                 last_error = NULL, failure_kind = NULL, last_probe_at = ?
             WHERE id = ? AND status = 'uncertain'`,
          )
          .run(
            query.orderId,
            filledQty,
            query.avgPx,
            probeAt,
            intentId,
          );
      } else if (status === "open" || status === "triggered") {
        this.db.raw
          .prepare(
            `UPDATE order_intents SET last_probe_at = ?
             WHERE id = ? AND status = 'uncertain'`,
          )
          .run(probeAt, intentId);
      } else if (
        query.filledQty !== null &&
        new Decimal(query.filledQty).gt(0)
      ) {
        this.db.raw
          .prepare(
            `UPDATE order_intents
             SET status = 'acked', order_id = ?, filled_qty = ?, avg_fill_px = ?,
                 last_error = NULL, failure_kind = NULL, last_probe_at = ?
             WHERE id = ? AND status = 'uncertain'`,
          )
          .run(
            query.orderId,
            query.filledQty,
            query.avgPx,
            probeAt,
            intentId,
          );
      } else {
        this.db.raw
          .prepare(
            `UPDATE order_intents
             SET status = 'rejected', last_error = ?, failure_kind = 'api',
                 last_probe_at = ?, resolved_at = ?
             WHERE id = ? AND status = 'uncertain'`,
          )
          .run(
            `Order status: ${status || "unknown terminal status"}`,
            probeAt,
            probeAt,
            intentId,
          );
      }
      return this.getById(intentId) as OrderIntent;
    }

    // unknownOid: remain uncertain; only replay identical cloid if explicitly enabled
    if (
      this.allowCloidReplay &&
      intent.lastProbeAt !== null &&
      probeAt - intent.lastProbeAt >= this.replayGraceMs
    ) {
      const claimed = this.db.raw
        .prepare(
          `UPDATE order_intents
           SET status = 'submitting', attempts = attempts + 1, last_probe_at = ?
           WHERE id = ? AND status = 'uncertain'`,
        )
        .run(probeAt, intentId);
      if (Number(claimed.changes) === 1) {
        intent = this.getById(intentId) as OrderIntent;
        return this.sendIntent(intent);
      }
    }
    this.db.raw
      .prepare(
        `UPDATE order_intents SET last_probe_at = ?
         WHERE id = ? AND status = 'uncertain'`,
      )
      .run(probeAt, intentId);
    return this.getById(intentId) as OrderIntent;
  }
}

export type { AccountState };
