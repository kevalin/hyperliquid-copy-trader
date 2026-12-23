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
    });
  });

  it("parses explicit testnet, host, port, key and password values", () => {
    const key = "ab".repeat(32);

    expect(
      loadConfig({
        HL_NETWORK: "testnet",
        HOST: "0.0.0.0",
        PORT: "4123",
        ENCRYPTION_KEY: key,
        ACCESS_PASSWORD: "correct horse battery staple",
      }),
    ).toEqual({
      hlNetwork: "testnet",
      host: "0.0.0.0",
      port: 4123,
      encryptionKey: key,
      accessPassword: "correct horse battery staple",
    });
  });

  it("treats blank optional values as unset", () => {
    expect(
      loadConfig({
        HL_NETWORK: " ",
        PORT: "",
        ENCRYPTION_KEY: "",
        ACCESS_PASSWORD: "",
      }),
    ).toMatchObject({
      hlNetwork: "mainnet",
      port: 3000,
      encryptionKey: undefined,
      accessPassword: undefined,
    });
  });

  it("rejects invalid network, port and host without echoing secret values", () => {
    const invalidSecret = "not-a-valid-key-but-sensitive";

    for (const env of [
      { HL_NETWORK: "devnet" },
      { PORT: "0" },
      { PORT: "65536" },
      { PORT: "3000.5" },
      { HOST: "bad host" },
      { ENCRYPTION_KEY: invalidSecret },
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
    }
  });

  it("never includes password content in validation errors", () => {
    let error: unknown;
    try {
      loadConfig({ PORT: "0", ACCESS_PASSWORD: "super-secret-password" });
    } catch (caught) {
      error = caught;
    }

    expect(error).toBeInstanceOf(ConfigError);
    expect(String(error)).not.toContain("super-secret-password");
  });
});
