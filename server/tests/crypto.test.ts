import { randomBytes } from "node:crypto";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  CryptoError,
  decryptSecret,
  encryptSecret,
  initializeMasterKey,
  InvalidPrivateKeyError,
  MASTER_KEY_CHECK_FILE,
  MASTER_KEY_FILE,
  MasterKeyError,
  parsePrivateKey,
} from "../src/crypto.js";

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), "hl-copy-trader-crypto-"));
  tempDirs.push(directory);
  return directory;
}

afterEach(async () => {
  await Promise.all(
    tempDirs.splice(0).map((directory) =>
      rm(directory, { recursive: true, force: true }),
    ),
  );
});

describe("AES-256-GCM secret encryption", () => {
  const key = Buffer.alloc(32, 7);

  it("round-trips UTF-8 plaintext with per-encryption IVs", () => {
    const plaintext = "private-key-示例-0x1234";
    const first = encryptSecret(plaintext, key);
    const second = encryptSecret(plaintext, key);

    expect(first.iv).not.toBe(second.iv);
    expect(first.ciphertext).not.toBe(second.ciphertext);
    expect(Buffer.from(first.iv, "base64")).toHaveLength(12);
    expect(Buffer.from(first.authTag, "base64")).toHaveLength(16);
    expect(decryptSecret(first, key)).toBe(plaintext);
    expect(decryptSecret(second, key)).toBe(plaintext);
  });

  it("does not reuse IVs across many encryptions", () => {
    const ivs = new Set(
      Array.from({ length: 100 }, () => encryptSecret("value", key).iv),
    );
    expect(ivs.size).toBe(100);
  });

  it("supports authenticated additional data", () => {
    const secret = encryptSecret("bound", key, "wallet:1");
    expect(decryptSecret(secret, key, "wallet:1")).toBe("bound");
    expect(() => decryptSecret(secret, key, "wallet:2")).toThrow(CryptoError);
  });

  it("rejects tampered ciphertext, auth tag, and IV without leaking content", () => {
    const plaintext = "sensitive-wallet-secret";
    const secret = encryptSecret(plaintext, key);
    const tamperedCiphertext = Buffer.from(secret.ciphertext, "base64");
    tamperedCiphertext[0] = (tamperedCiphertext[0] ?? 0) ^ 0xff;
    const tamperedTag = Buffer.from(secret.authTag, "base64");
    tamperedTag[0] = (tamperedTag[0] ?? 0) ^ 0xff;
    const tamperedIv = Buffer.from(secret.iv, "base64");
    tamperedIv[0] = (tamperedIv[0] ?? 0) ^ 0xff;

    for (const value of [
      { ...secret, ciphertext: tamperedCiphertext.toString("base64") },
      { ...secret, authTag: tamperedTag.toString("base64") },
      { ...secret, iv: tamperedIv.toString("base64") },
    ]) {
      let error: unknown;
      try {
        decryptSecret(value, key);
      } catch (caught) {
        error = caught;
      }
      expect(error).toBeInstanceOf(CryptoError);
      expect(String(error)).toContain("Failed to decrypt secret");
      expect(String(error)).not.toContain(plaintext);
      expect(String(error)).not.toContain(key.toString("hex"));
    }
  });
});

describe("master key initialization", () => {
  it("uses ENCRYPTION_KEY without writing .master.key", async () => {
    const dataDir = await makeTempDir();
    const envKey = "ab".repeat(32);

    const context = await initializeMasterKey({ dataDir, envKey });

    expect(context.source).toBe("env");
    expect(context.key.toString("hex")).toBe(envKey);
    await expect(readFile(join(dataDir, MASTER_KEY_FILE))).rejects.toThrow();
    await expect(
      stat(join(dataDir, MASTER_KEY_CHECK_FILE)),
    ).resolves.toMatchObject({ mode: expect.any(Number) });
  });

  it("generates a 0600 master key atomically and reloads it", async () => {
    const dataDir = await makeTempDir();

    const first = await initializeMasterKey({ dataDir });
    const second = await initializeMasterKey({ dataDir });

    expect(first.source).toBe("file");
    expect(second.key.equals(first.key)).toBe(true);
    const keyStat = await stat(join(dataDir, MASTER_KEY_FILE));
    expect(keyStat.mode & 0o777).toBe(0o600);
    const stored = (await readFile(join(dataDir, MASTER_KEY_FILE), "utf8")).trim();
    expect(stored).toMatch(/^[0-9a-f]{64}$/);
    const checkStat = await stat(join(dataDir, MASTER_KEY_CHECK_FILE));
    expect(checkStat.mode & 0o777).toBe(0o600);
  });

  it("fails fast when a different key is supplied after initialization", async () => {
    const dataDir = await makeTempDir();
    const firstKey = randomBytes(32).toString("hex");
    const secondKey = randomBytes(32).toString("hex");
    await initializeMasterKey({ dataDir, envKey: firstKey });

    let error: unknown;
    try {
      await initializeMasterKey({ dataDir, envKey: secondKey });
    } catch (caught) {
      error = caught;
    }

    expect(error).toBeInstanceOf(MasterKeyError);
    expect(String(error)).toContain("Master key check failed");
    expect(String(error)).not.toContain(firstKey);
    expect(String(error)).not.toContain(secondKey);
  });

  it("fails fast when the key-check file is tampered", async () => {
    const dataDir = await makeTempDir();
    const envKey = "cd".repeat(32);
    await initializeMasterKey({ dataDir, envKey });
    await writeFile(join(dataDir, MASTER_KEY_CHECK_FILE), "not-json");

    await expect(
      initializeMasterKey({ dataDir, envKey }),
    ).rejects.toBeInstanceOf(MasterKeyError);
  });

  it("rejects a malformed master key file without echoing it", async () => {
    const dataDir = await makeTempDir();
    const bad = "secret-but-not-a-valid-master-key";
    await writeFile(join(dataDir, MASTER_KEY_FILE), bad);

    let error: unknown;
    try {
      await initializeMasterKey({ dataDir });
    } catch (caught) {
      error = caught;
    }

    expect(error).toBeInstanceOf(MasterKeyError);
    expect(String(error)).not.toContain(bad);
  });
});

describe("wallet private key parsing", () => {
  it("parses a valid private key and derives its address", () => {
    const key = `0x${"0".repeat(63)}1`;
    const parsed = parsePrivateKey(key);

    expect(parsed.privateKey).toBe(key);
    expect(parsed.address.toLowerCase()).toBe(
      "0x7e5f4552091a69125d5dfcb7b8c2659029395bdf",
    );
  });

  it("throws only a generic error for malformed or invalid private keys", () => {
    const candidates = [
      "not-a-private-key",
      "0x1234",
      "0x" + "00".repeat(32),
      "0x" + "gg".repeat(32),
    ];

    for (const candidate of candidates) {
      let error: unknown;
      try {
        parsePrivateKey(candidate);
      } catch (caught) {
        error = caught;
      }
      expect(error).toBeInstanceOf(InvalidPrivateKeyError);
      expect(String(error)).toContain("Invalid private key format");
      expect(String(error)).not.toContain(candidate);
    }
  });
});
