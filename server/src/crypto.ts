import {
  createCipheriv,
  createDecipheriv,
  randomBytes,
} from "node:crypto";
import {
  chmod,
  mkdir,
  open,
  readFile,
  rename,
  rm,
} from "node:fs/promises";
import { basename, dirname, join } from "node:path";

import { privateKeyToAccount } from "viem/accounts";
import { z } from "zod";

const ALGORITHM = "aes-256-gcm";
const KEY_BYTES = 32;
const IV_BYTES = 12;
const AUTH_TAG_BYTES = 16;
const KEY_CHECK_AAD = "hl-copy-trader:master-key-check:v1";
const KEY_CHECK_PLAINTEXT = '{"purpose":"hl-copy-trader-master-key-check","version":1}';

export const MASTER_KEY_FILE = ".master.key";
export const MASTER_KEY_CHECK_FILE = ".master-key-check.json";

export class CryptoError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CryptoError";
  }
}

export class MasterKeyError extends CryptoError {
  constructor(message = "Unable to initialize master key") {
    super(message);
    this.name = "MasterKeyError";
  }
}

export class InvalidPrivateKeyError extends Error {
  constructor() {
    super("Invalid private key format");
    this.name = "InvalidPrivateKeyError";
  }
}

export interface EncryptedSecret {
  readonly iv: string;
  readonly authTag: string;
  readonly ciphertext: string;
}

export interface MasterKeyContext {
  readonly key: Buffer;
  readonly source: "env" | "file";
}

export interface ParsedPrivateKey {
  readonly privateKey: `0x${string}`;
  readonly address: `0x${string}`;
}

const encryptedSecretSchema = z.object({
  iv: z.string().min(1),
  authTag: z.string().min(1),
  ciphertext: z.string().min(1),
});

const keyCheckFileSchema = z.object({
  version: z.literal(1),
  secret: encryptedSecretSchema,
});

function isNodeError(error: unknown, code: string): boolean {
  return (
    error instanceof Error &&
    "code" in error &&
    (error as NodeJS.ErrnoException).code === code
  );
}

function parseMasterKeyHex(hex: string): Buffer {
  const trimmed = hex.trim();
  if (!/^[0-9a-fA-F]{64}$/.test(trimmed)) {
    throw new MasterKeyError("Master key must be 64 hexadecimal characters");
  }
  return Buffer.from(trimmed, "hex");
}

function assertKeySize(key: Buffer): void {
  if (key.length !== KEY_BYTES) {
    throw new CryptoError("Invalid encryption key");
  }
}

export function encryptSecret(
  plaintext: string,
  key: Buffer,
  aad?: string,
): EncryptedSecret {
  assertKeySize(key);
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv(ALGORITHM, key, iv, {
    authTagLength: AUTH_TAG_BYTES,
  });
  if (aad !== undefined) {
    cipher.setAAD(Buffer.from(aad, "utf8"));
  }
  const ciphertext = Buffer.concat([
    cipher.update(plaintext, "utf8"),
    cipher.final(),
  ]);
  const authTag = cipher.getAuthTag();

  return {
    iv: iv.toString("base64"),
    authTag: authTag.toString("base64"),
    ciphertext: ciphertext.toString("base64"),
  };
}

export function decryptSecret(
  secret: EncryptedSecret,
  key: Buffer,
  aad?: string,
): string {
  assertKeySize(key);
  try {
    const iv = Buffer.from(secret.iv, "base64");
    const authTag = Buffer.from(secret.authTag, "base64");
    const ciphertext = Buffer.from(secret.ciphertext, "base64");
    if (iv.length !== IV_BYTES || authTag.length !== AUTH_TAG_BYTES) {
      throw new Error("invalid ciphertext shape");
    }
    const decipher = createDecipheriv(ALGORITHM, key, iv, {
      authTagLength: AUTH_TAG_BYTES,
    });
    if (aad !== undefined) {
      decipher.setAAD(Buffer.from(aad, "utf8"));
    }
    decipher.setAuthTag(authTag);
    return Buffer.concat([
      decipher.update(ciphertext),
      decipher.final(),
    ]).toString("utf8");
  } catch {
    throw new CryptoError("Failed to decrypt secret");
  }
}

export function parsePrivateKey(raw: string): ParsedPrivateKey {
  try {
    if (typeof raw !== "string") {
      throw new Error("not a string");
    }
    const trimmed = raw.trim();
    const body = trimmed.startsWith("0x") || trimmed.startsWith("0X")
      ? trimmed.slice(2)
      : trimmed;
    if (!/^[0-9a-fA-F]{64}$/.test(body)) {
      throw new Error("invalid hex");
    }
    const privateKey = `0x${body.toLowerCase()}` as `0x${string}`;
    const account = privateKeyToAccount(privateKey);
    return { privateKey, address: account.address };
  } catch {
    throw new InvalidPrivateKeyError();
  }
}

async function writePrivateFileAtomic(
  filePath: string,
  content: string,
): Promise<void> {
  const directory = dirname(filePath);
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const tempPath = join(
    directory,
    `.${basename(filePath)}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`,
  );

  let handle: Awaited<ReturnType<typeof open>> | undefined;
  try {
    handle = await open(tempPath, "wx", 0o600);
    await handle.writeFile(content, "utf8");
    await handle.sync();
    await handle.close();
    handle = undefined;
    await chmod(tempPath, 0o600);
    await rename(tempPath, filePath);
  } catch (error) {
    if (handle !== undefined) {
      await handle.close().catch(() => undefined);
    }
    await rm(tempPath, { force: true }).catch(() => undefined);
    throw error;
  }
}

async function readOrCreateFileKey(dataDir: string): Promise<Buffer> {
  const keyPath = join(dataDir, MASTER_KEY_FILE);
  try {
    const stored = await readFile(keyPath, "utf8");
    const key = parseMasterKeyHex(stored);
    await chmod(keyPath, 0o600);
    return key;
  } catch (error) {
    if (!isNodeError(error, "ENOENT")) {
      if (error instanceof MasterKeyError) {
        throw error;
      }
      throw new MasterKeyError("Unable to read master key file");
    }
  }

  const key = randomBytes(KEY_BYTES);
  await writePrivateFileAtomic(keyPath, `${key.toString("hex")}\n`);
  return key;
}

async function verifyOrCreateKeyCheck(
  key: Buffer,
  dataDir: string,
): Promise<void> {
  const checkPath = join(dataDir, MASTER_KEY_CHECK_FILE);
  try {
    const raw = await readFile(checkPath, "utf8");
    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(raw);
    } catch {
      throw new MasterKeyError("Master key check failed");
    }
    const parsed = keyCheckFileSchema.safeParse(parsedJson);
    if (!parsed.success) {
      throw new MasterKeyError("Master key check failed");
    }
    let decrypted: string;
    try {
      decrypted = decryptSecret(parsed.data.secret, key, KEY_CHECK_AAD);
    } catch {
      throw new MasterKeyError("Master key check failed; refusing to start");
    }
    if (decrypted !== KEY_CHECK_PLAINTEXT) {
      throw new MasterKeyError("Master key check failed; refusing to start");
    }
    return;
  } catch (error) {
    if (!isNodeError(error, "ENOENT")) {
      if (error instanceof MasterKeyError) {
        throw error;
      }
      throw new MasterKeyError("Master key check failed; refusing to start");
    }
  }

  const payload = {
    version: 1,
    secret: encryptSecret(KEY_CHECK_PLAINTEXT, key, KEY_CHECK_AAD),
  };
  await writePrivateFileAtomic(checkPath, `${JSON.stringify(payload)}\n`);
}

export async function initializeMasterKey(options: {
  dataDir: string;
  envKey?: string | undefined;
}): Promise<MasterKeyContext> {
  const { dataDir, envKey } = options;
  await mkdir(dataDir, { recursive: true, mode: 0o700 });

  let key: Buffer;
  let source: "env" | "file";
  const trimmedEnv = envKey?.trim();
  if (trimmedEnv !== undefined && trimmedEnv !== "") {
    key = parseMasterKeyHex(trimmedEnv);
    source = "env";
  } else {
    key = await readOrCreateFileKey(dataDir);
    source = "file";
  }

  await verifyOrCreateKeyCheck(key, dataDir);
  return { key, source };
}
