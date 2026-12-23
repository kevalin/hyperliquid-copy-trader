import { describe, expect, it } from "vitest";

import { createLogger, sanitizeLogValue } from "../src/logger.js";

describe("structured logger", () => {
  it("emits valid JSON with level, time, service and message", () => {
    const chunks: string[] = [];
    const logger = createLogger({
      level: "info",
      destination: {
        write(chunk: string) {
          chunks.push(chunk);
        },
      },
    });

    logger.info({ coin: "BTC", latencyMs: 12 }, "order submitted");

    expect(chunks).toHaveLength(1);
    const entry = JSON.parse(chunks[0] ?? "{}");
    expect(entry).toMatchObject({
      level: "info",
      service: "hl-copy-trader",
      msg: "order submitted",
      coin: "BTC",
      latencyMs: 12,
    });
    expect(Number.isNaN(Date.parse(entry.time))).toBe(false);
  });

  it("redacts private keys, passwords, tokens and authorization headers", () => {
    const key = `0x${"ab".repeat(32)}`;
    const plain = "cd".repeat(32);
    const chunks: string[] = [];
    const logger = createLogger({
      destination: {
        write(chunk: string) {
          chunks.push(chunk);
        },
      },
    });

    logger.error(
      {
        privateKey: key,
        nested: {
          encrypted_private_key: key,
          password: "hunter2",
          token: "tok_live_123",
          authorization: "Bearer abc.def.ghi",
        },
        error: new Error(`invalid key ${key} raw ${plain}`),
      },
      `failed using ${key}`,
    );

    const line = chunks.join("");
    expect(line).not.toContain(key);
    expect(line).not.toContain(plain);
    expect(line).not.toContain("hunter2");
    expect(line).not.toContain("tok_live_123");
    expect(line).not.toContain("abc.def.ghi");
    expect(line).toContain("[REDACTED]");
    expect(() => JSON.parse(line)).not.toThrow();
  });

  it("sanitizes nested values and handles circular/binary data", () => {
    const secret = "ef".repeat(32);
    const circular: Record<string, unknown> = { privateKey: secret };
    circular.self = circular;

    const sanitized = sanitizeLogValue({
      ...circular,
      binary: Buffer.from(secret, "hex"),
    });

    expect(JSON.stringify(sanitized)).not.toContain(secret);
    expect(JSON.stringify(sanitized)).toContain("[circular]");
    expect(JSON.stringify(sanitized)).toContain("[binary 32 bytes]");
  });
});
