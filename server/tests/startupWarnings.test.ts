import { describe, expect, it } from "vitest";

import { collectStartupWarnings } from "../src/startupWarnings.js";

describe("startup warnings", () => {
  it("warns about local master key and missing access password without secrets", () => {
    const warnings = collectStartupWarnings({
      masterKeySource: "file",
      accessPassword: undefined,
    });
    expect(warnings).toHaveLength(2);
    expect(warnings[0]).toMatchObject({
      level: "warn",
      context: { masterKeySource: "file", encryptionKeyConfigured: false },
    });
    expect(warnings[0]?.message).toMatch(/Master key separation warning/);
    expect(warnings[1]?.message).toMatch(/ACCESS_PASSWORD is not set/);
    expect(warnings[1]?.context).toEqual({ accessPasswordConfigured: false });
    expect(JSON.stringify(warnings)).not.toMatch(/[0-9a-f]{64}/i);
  });

  it("does not warn when ENCRYPTION_KEY is injected and ACCESS_PASSWORD is set", () => {
    expect(
      collectStartupWarnings({
        masterKeySource: "env",
        accessPassword: "configured-password",
      }),
    ).toEqual([]);
  });

  it("warns only for the individually missing setting", () => {
    expect(
      collectStartupWarnings({
        masterKeySource: "env",
        accessPassword: "",
      }).map((warning) => warning.message),
    ).toEqual([
      expect.stringMatching(/ACCESS_PASSWORD is not set/),
    ]);
    expect(
      collectStartupWarnings({
        masterKeySource: "file",
        accessPassword: "configured-password",
      }).map((warning) => warning.message),
    ).toEqual([expect.stringMatching(/Master key separation warning/)]);
  });
});
