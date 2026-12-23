import { Decimal } from "decimal.js";

import {
  decryptSecret,
  encryptSecret,
  InvalidPrivateKeyError,
  parsePrivateKey,
} from "../crypto.js";
import type { AppDatabase } from "../db/index.js";
import {
  WalletRoleError,
} from "../exchange/hlAdapter.js";
import type { ExchangePort, WalletSigner } from "../exchange/types.js";
import { HttpError } from "../http/errors.js";

export interface WalletView {
  readonly id: number;
  readonly name: string;
  readonly address: string;
  readonly isSubaccount: boolean;
  readonly createdAt: number;
  readonly updatedAt: number;
}

export interface CreateWalletInput {
  readonly name: string;
  readonly address: string;
  readonly privateKey: string;
}

export interface UpdateWalletInput {
  readonly name?: string | undefined;
  readonly address?: string | undefined;
  readonly privateKey?: string | undefined;
}

interface WalletRow {
  readonly id: number;
  readonly name: string;
  readonly address: string;
  readonly is_subaccount: number;
  readonly encrypted_private_key: string;
  readonly iv: string;
  readonly auth_tag: string;
  readonly created_at: number;
  readonly updated_at: number;
}

interface TaskRow {
  readonly id: number;
  readonly status: string;
}

const ACTIVE_INTENT_STATUSES = ["prepared", "submitting", "acked", "uncertain"];
const ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;

export interface WalletServiceDeps {
  readonly db: AppDatabase;
  readonly exchange: ExchangePort;
  readonly masterKey: Buffer;
  readonly now?: (() => number) | undefined;
  readonly onTaskDeleted?: ((taskId: number) => void) | undefined;
}

function normalizeName(name: string): string {
  const trimmed = name.trim();
  if (trimmed.length === 0 || trimmed.length > 100) {
    throw new HttpError(400, "VALIDATION_ERROR", "Wallet name is invalid");
  }
  return trimmed;
}

function normalizeAddressInput(address: string): string {
  const trimmed = address.trim();
  if (!ADDRESS_RE.test(trimmed)) {
    throw new HttpError(400, "VALIDATION_ERROR", "Invalid wallet address");
  }
  return trimmed.toLowerCase();
}

function sanitizeSecretText(text: string, secret: string): string {
  let sanitized = text;
  if (secret) {
    const bare = secret.replace(/^0x/i, "");
    sanitized = sanitized.split(secret).join("[redacted]");
    if (bare) {
      sanitized = sanitized.split(bare).join("[redacted]");
    }
  }
  return sanitized;
}

function normalizePrivateKeyInput(privateKey: string): `0x${string}` {
  try {
    return parsePrivateKey(privateKey).privateKey;
  } catch (error) {
    if (error instanceof InvalidPrivateKeyError) {
      throw new HttpError(400, "INVALID_PRIVATE_KEY", "Invalid private key");
    }
    throw error;
  }
}

export class WalletService {
  private readonly db: AppDatabase;
  private readonly exchange: ExchangePort;
  private readonly masterKey: Buffer;
  private readonly now: () => number;
  private readonly onTaskDeleted: ((taskId: number) => void) | undefined;

  constructor(deps: WalletServiceDeps) {
    this.db = deps.db;
    this.exchange = deps.exchange;
    this.masterKey = deps.masterKey;
    this.now = deps.now ?? (() => Date.now());
    this.onTaskDeleted = deps.onTaskDeleted;
  }

  listWallets(): WalletView[] {
    const rows = this.db.raw
      .prepare("SELECT * FROM wallets ORDER BY id ASC")
      .all() as unknown as WalletRow[];
    return rows.map((row) => this.toView(row));
  }

  getWallet(id: number): WalletView {
    return this.toView(this.requireRow(id));
  }

  async createWallet(input: CreateWalletInput): Promise<WalletView> {
    const name = normalizeName(input.name);
    const address = normalizeAddressInput(input.address);
    const privateKeyInput = input.privateKey;
    if (
      typeof privateKeyInput !== "string" ||
      privateKeyInput.trim().length === 0
    ) {
      throw new HttpError(400, "VALIDATION_ERROR", "Invalid private key");
    }
    if (this.findByAddress(address)) {
      throw new HttpError(409, "ADDRESS_EXISTS", "Wallet address already exists");
    }

    const normalizedKey = normalizePrivateKeyInput(privateKeyInput);
    const role = await this.verifyRole(address, normalizedKey);
    const encrypted = encryptSecret(normalizedKey, this.masterKey);
    const timestamp = this.now();
    try {
      const result = this.db.raw
        .prepare(
          `INSERT INTO wallets
           (name, address, is_subaccount, encrypted_private_key, iv, auth_tag, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          name,
          role.address.toLowerCase(),
          role.isSubaccount ? 1 : 0,
          encrypted.ciphertext,
          encrypted.iv,
          encrypted.authTag,
          timestamp,
          timestamp,
        );
      return this.getWallet(Number(result.lastInsertRowid));
    } catch (error) {
      if (
        error instanceof Error &&
        /UNIQUE constraint failed: wallets\.address/.test(error.message)
      ) {
        throw new HttpError(409, "ADDRESS_EXISTS", "Wallet address already exists");
      }
      throw error;
    }
  }

  async updateWallet(
    id: number,
    input: UpdateWalletInput,
  ): Promise<WalletView> {
    const row = this.requireRow(id);
    const hasName = input.name !== undefined;
    const addressInput =
      input.address !== undefined ? normalizeAddressInput(input.address) : null;
    const hasAddress = addressInput !== null;
    const hasPrivateKey = input.privateKey !== undefined;
    if (!hasName && !hasAddress && !hasPrivateKey) {
      throw new HttpError(
        400,
        "VALIDATION_ERROR",
        "No wallet fields to update",
      );
    }
    const nextName = hasName ? normalizeName(input.name as string) : row.name;

    if (!hasAddress && !hasPrivateKey) {
      const timestamp = this.now();
      this.db.raw
        .prepare("UPDATE wallets SET name = ?, updated_at = ? WHERE id = ?")
        .run(nextName, timestamp, id);
      return this.getWallet(id);
    }

    if (hasPrivateKey) {
      const privateKeyInput = input.privateKey as string;
      if (
        typeof privateKeyInput !== "string" ||
        privateKeyInput.trim().length === 0
      ) {
        throw new HttpError(400, "VALIDATION_ERROR", "Invalid private key");
      }
    }

    const normalizedNewKey = hasPrivateKey
      ? normalizePrivateKeyInput(input.privateKey as string)
      : null;

    const task = this.db.raw
      .prepare("SELECT id, status FROM copy_tasks WHERE wallet_id = ?")
      .get(id) as TaskRow | undefined;

    const currentAddress = row.address.toLowerCase();
    const nextAddressCandidate = addressInput ?? currentAddress;
    const addressChanged = hasAddress && nextAddressCandidate !== currentAddress;

    if (task) {
      if (task.status !== "stopped") {
        throw new HttpError(
          409,
          "TASK_NOT_STOPPED",
          "Wallet can only be modified while the copy task is stopped",
        );
      }
      if (this.hasActiveIntent(id)) {
        throw new HttpError(
          409,
          "ACTIVE_ORDER_INTENTS",
          "Wallet has unresolved order intents",
        );
      }
      if (addressChanged) {
        await this.assertNoFollowedPositions(task.id, row.address);
      }
    }

    const effectivePrivateKey = normalizedNewKey !== null
      ? normalizedNewKey
      : this.decryptRowKey(row);

    const targetAddress = hasAddress ? (addressInput as string) : currentAddress;
    const preDuplicate = this.findByAddress(targetAddress);
    if (preDuplicate && preDuplicate.id !== id) {
      throw new HttpError(409, "ADDRESS_EXISTS", "Wallet address already exists");
    }
    const role = await this.verifyRole(targetAddress, effectivePrivateKey);
    const finalAddress = role.address.toLowerCase();
    const duplicate = this.findByAddress(finalAddress);
    if (duplicate && duplicate.id !== id) {
      throw new HttpError(409, "ADDRESS_EXISTS", "Wallet address already exists");
    }

    const timestamp = this.now();
    if (hasPrivateKey) {
      const encrypted = encryptSecret(
        normalizedNewKey as `0x${string}`,
        this.masterKey,
      );
      try {
        this.db.raw
          .prepare(
            `UPDATE wallets
             SET name = ?, address = ?, is_subaccount = ?,
                 encrypted_private_key = ?, iv = ?, auth_tag = ?, updated_at = ?
             WHERE id = ?`,
          )
          .run(
            nextName,
            finalAddress,
            role.isSubaccount ? 1 : 0,
            encrypted.ciphertext,
            encrypted.iv,
            encrypted.authTag,
            timestamp,
            id,
          );
      } catch (error) {
        if (
          error instanceof Error &&
          /UNIQUE constraint failed: wallets\.address/.test(error.message)
        ) {
          throw new HttpError(409, "ADDRESS_EXISTS", "Wallet address already exists");
        }
        throw error;
      }
    } else {
      try {
        this.db.raw
          .prepare(
            `UPDATE wallets
             SET name = ?, address = ?, is_subaccount = ?, updated_at = ?
             WHERE id = ?`,
          )
          .run(
            nextName,
            finalAddress,
            role.isSubaccount ? 1 : 0,
            timestamp,
            id,
          );
      } catch (error) {
        if (
          error instanceof Error &&
          /UNIQUE constraint failed: wallets\.address/.test(error.message)
        ) {
          throw new HttpError(409, "ADDRESS_EXISTS", "Wallet address already exists");
        }
        throw error;
      }
    }
    return this.getWallet(id);
  }

  async deleteWallet(id: number): Promise<void> {
    const row = this.requireRow(id);
    const task = this.db.raw
      .prepare("SELECT id, status FROM copy_tasks WHERE wallet_id = ?")
      .get(id) as TaskRow | undefined;
    if (task) {
      if (task.status !== "stopped") {
        throw new HttpError(
          409,
          "TASK_NOT_STOPPED",
          "Stop and close the copy task before deleting the wallet",
        );
      }
      if (this.hasActiveIntent(id)) {
        throw new HttpError(
          409,
          "ACTIVE_ORDER_INTENTS",
          "Wallet has unresolved order intents",
        );
      }
      await this.assertNoFollowedPositions(task.id, row.address);
      this.db.transaction(() => {
        this.db.raw
          .prepare("DELETE FROM locked_coins WHERE task_id = ?")
          .run(task.id);
        this.db.raw
          .prepare("DELETE FROM followed_coins WHERE task_id = ?")
          .run(task.id);
        this.db.raw
          .prepare("DELETE FROM order_intents WHERE task_id = ?")
          .run(task.id);
        this.db.raw
          .prepare("DELETE FROM copy_tasks WHERE id = ?")
          .run(task.id);
        this.db.raw.prepare("DELETE FROM wallets WHERE id = ?").run(id);
      });
      this.onTaskDeleted?.(task.id);
      return;
    }
    this.db.raw.prepare("DELETE FROM wallets WHERE id = ?").run(id);
  }

  async signerForWallet(walletId: number): Promise<WalletSigner> {
    const row = this.requireRow(walletId);
    const plain = this.decryptRowKey(row);
    let privateKey: `0x${string}`;
    try {
      privateKey = parsePrivateKey(plain).privateKey;
    } catch {
      throw new HttpError(
        500,
        "WALLET_KEY_UNREADABLE",
        "Stored wallet signing key is invalid",
      );
    }
    const isSubaccount = row.is_subaccount === 1;
    const address = row.address as `0x${string}`;
    return {
      address,
      privateKey,
      isSubaccount,
      vaultAddress: isSubaccount ? address : null,
    };
  }

  private async verifyRole(
    address: string,
    privateKey: string,
  ): Promise<{
    readonly address: string;
    readonly isSubaccount: boolean;
  }> {
    try {
      const role = await this.exchange.verifyWalletRole(address, privateKey);
      return {
        address: role.address,
        isSubaccount: role.isSubaccount,
      };
    } catch (error) {
      if (error instanceof InvalidPrivateKeyError) {
        throw new HttpError(400, "INVALID_PRIVATE_KEY", "Invalid private key");
      }
      if (error instanceof WalletRoleError || (error instanceof Error && error.name === "WalletRoleError")) {
        throw new HttpError(
          400,
          "WALLET_ROLE_INVALID",
          sanitizeSecretText(error.message, privateKey),
        );
      }
      const detail = sanitizeSecretText(
        error instanceof Error ? error.message : String(error),
        privateKey,
      );
      throw new HttpError(
        502,
        "EXTERNAL_VALIDATION_FAILED",
        `Unable to validate wallet on Hyperliquid${detail ? `: ${detail}` : ""}`,
      );
    }
  }

  private async assertNoFollowedPositions(
    taskId: number,
    walletAddress: string,
  ): Promise<void> {
    const followed = this.db.raw
      .prepare("SELECT coin FROM followed_coins WHERE task_id = ?")
      .all(taskId) as Array<{ coin: string }>;
    if (followed.length === 0) {
      return;
    }
    let account;
    try {
      account = await this.exchange.getAccountState(walletAddress);
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      throw new HttpError(
        502,
        "EXTERNAL_VALIDATION_FAILED",
        `Unable to verify follower positions: ${detail}`,
      );
    }
    const nonzero = new Set<string>();
    for (const position of account.positions) {
      if (!new Decimal(position.szi).isZero()) {
        nonzero.add(position.coin);
      }
    }
    for (const entry of followed) {
      if (nonzero.has(entry.coin)) {
        throw new HttpError(
          409,
          "NONZERO_POSITIONS",
          "Close followed positions before changing the wallet address or deleting it",
        );
      }
    }
  }

  private hasActiveIntent(walletId: number): boolean {
    const placeholders = ACTIVE_INTENT_STATUSES.map(() => "?").join(",");
    const row = this.db.raw
      .prepare(
        `SELECT 1 AS present FROM order_intents
         WHERE wallet_id = ? AND status IN (${placeholders})
         LIMIT 1`,
      )
      .get(walletId, ...ACTIVE_INTENT_STATUSES);
    return row !== undefined;
  }

  private decryptRowKey(row: WalletRow): string {
    return decryptSecret(
      {
        ciphertext: row.encrypted_private_key,
        iv: row.iv,
        authTag: row.auth_tag,
      },
      this.masterKey,
    );
  }

  private findByAddress(address: string): WalletRow | undefined {
    return this.db.raw
      .prepare("SELECT * FROM wallets WHERE lower(address) = lower(?)")
      .get(address) as WalletRow | undefined;
  }

  private requireRow(id: number): WalletRow {
    const row = this.db.raw
      .prepare("SELECT * FROM wallets WHERE id = ?")
      .get(id) as WalletRow | undefined;
    if (!row) {
      throw new HttpError(404, "WALLET_NOT_FOUND", "Wallet not found");
    }
    return row;
  }

  private toView(row: WalletRow): WalletView {
    return {
      id: row.id,
      name: row.name,
      address: row.address,
      isSubaccount: row.is_subaccount === 1,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }
}
