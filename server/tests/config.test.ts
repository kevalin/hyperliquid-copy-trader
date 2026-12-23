import { describe, expect, it } from "vitest";

import { ConfigError, loadConfig } from "../src/config.js";

describe("loadConfig", () => {
  it("uses safe defaults when optional variables are absent", () => {
    expect(loadConfig({})).toEqual({
      hlNetwork: "mainnet",
      host: "127.0.0.1",
      port: 3000,
      encryptionKey: undefined,
      accessPassword: undefined,
      telegramBotToken: undefined,
      telegramChatId: undefined,
      alertWebhookUrl: undefined,
      alertTimeoutMs: 3_000,
      alertThrottleMs: 60_000,
      backupDir: undefined,
      backupRetentionDays: 7,
      backupIntervalMs: 3_600_000,
    });
  });

  it("parses explicit testnet, host, port, key, password and V2 ops values", () => {
    const key = "ab".repeat(32);
    const token = "123:secret-bot-token";
    const webhook = "https://alerts.example.test/hook/secret-path";

    expect(
      loadConfig({
        HL_NETWORK: "testnet",
        HOST: "0.0.0.0",
        PORT: "4123",
        ENCRYPTION_KEY: key,
        ACCESS_PASSWORD: "correct horse battery staple",
        TELEGRAM_BOT_TOKEN: token,
        TELEGRAM_CHAT_ID: "987654",
        ALERT_WEBHOOK_URL: webhook,
        ALERT_TIMEOUT_MS: "1500",
        ALERT_THROTTLE_MS: "120000",
        BACKUP_DIR: "/app/data/backups",
        BACKUP_RETENTION_DAYS: "14",
        BACKUP_INTERVAL_MS: "7200000",
      }),
    ).toEqual({
      hlNetwork: "testnet",
      host: "0.0.0.0",
      port: 4123,
      encryptionKey: key,
      accessPassword: "correct horse battery staple",
      telegramBotToken: token,
      telegramChatId: "987654",
      alertWebhookUrl: webhook,
      alertTimeoutMs: 1_500,
      alertThrottleMs: 120_000,
      backupDir: "/app/data/backups",
      backupRetentionDays: 14,
      backupIntervalMs: 7_200_000,
    });
  });

  it("treats blank optional values as unset", () => {
    expect(
      loadConfig({
        HL_NETWORK: " ",
        PORT: "",
        ENCRYPTION_KEY: "",
        ACCESS_PASSWORD: "",
        TELEGRAM_BOT_TOKEN: " ",
        TELEGRAM_CHAT_ID: "",
        ALERT_WEBHOOK_URL: "",
        BACKUP_DIR: "",
      }),
    ).toMatchObject({
      hlNetwork: "mainnet",
      port: 3000,
      encryptionKey: undefined,
      accessPassword: undefined,
      telegramBotToken: undefined,
      telegramChatId: undefined,
      alertWebhookUrl: undefined,
      backupDir: undefined,
    });
  });

  it("rejects invalid network, port, host and V2 ops values without echoing secret values", () => {
    const invalidSecret = "not-a-valid-key-but-sensitive";
    const webhookSecret = "https://alerts.example.test/hook/secret-path";

    for (const env of [
      { HL_NETWORK: "devnet" },
      { PORT: "0" },
      { PORT: "65536" },
      { PORT: "3000.5" },
      { HOST: "bad host" },
      { ENCRYPTION_KEY: invalidSecret },
      { ALERT_TIMEOUT_MS: "50" },
      { ALERT_THROTTLE_MS: "-1" },
      { ALERT_WEBHOOK_URL: "not-a-url-secret-token" },
      { BACKUP_RETENTION_DAYS: "0" },
      { BACKUP_INTERVAL_MS: "999" },
    ]) {
      let error: unknown;
      try {
        loadConfig(env);
      } catch (caught) {
        error = caught;
      }

      expect(error).toBeInstanceOf(ConfigError);
      expect(String(error)).toContain("Invalid environment configuration");
      expect(String(error)).not.toContain(invalidSecret);
      expect(String(error)).not.toContain(webhookSecret);
      expect(String(error)).not.toContain("not-a-url-secret-token");
    }
  });

  it("never includes password, token or webhook content in validation errors", () => {
    let error: unknown;
    try {
      loadConfig({
        PORT: "0",
        ACCESS_PASSWORD: "super-secret-password",
        TELEGRAM_BOT_TOKEN: "123:super-secret-bot-token",
        ALERT_WEBHOOK_URL: "https://example.test/secret-hook",
      });
    } catch (caught) {
      error = caught;
    }

    expect(error).toBeInstanceOf(ConfigError);
    expect(String(error)).not.toContain("super-secret-password");
    expect(String(error)).not.toContain("super-secret-bot-token");
    expect(String(error)).not.toContain("secret-hook");
  });
});
