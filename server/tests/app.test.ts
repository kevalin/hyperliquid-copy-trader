import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { buildApp } from "../src/app.js";

describe("health endpoint", () => {
  it("returns ok", async () => {
    const app = buildApp();
    try {
      const response = await app.inject({ method: "GET", url: "/api/health" });
      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({ status: "ok" });
    } finally {
      await app.close();
    }
  });

  it("serves the built web console behind configured access control", async () => {
    const webRoot = mkdtempSync(join(tmpdir(), "hl-web-"));
    writeFileSync(join(webRoot, "index.html"), "<!doctype html><title>Console</title>");
    const app = buildApp({ webRoot, accessPassword: "pw", maxAuthFailures: 100 });
    try {
      const unauthorized = await app.inject({ method: "GET", url: "/" });
      expect(unauthorized.statusCode).toBe(401);
      const authorized = await app.inject({
        method: "GET",
        url: "/",
        headers: {
          authorization: `Basic ${Buffer.from("user:pw").toString("base64")}`,
        },
      });
      expect(authorized.statusCode).toBe(200);
      expect(authorized.headers["content-type"]).toContain("text/html");
      expect(authorized.body).toContain("<title>Console</title>");
      expect(authorized.headers["cache-control"]).toBe("no-store");
    } finally {
      await app.close();
      rmSync(webRoot, { recursive: true, force: true });
    }
  });
});
