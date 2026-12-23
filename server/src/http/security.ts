import { createHash, timingSafeEqual } from "node:crypto";

import type { FastifyInstance, FastifyReply } from "fastify";

export interface SecurityOptions {
  readonly accessPassword?: string | undefined;
  readonly now?: (() => number) | undefined;
  readonly allowedHosts?: readonly string[] | undefined;
  readonly maxAuthFailures?: number | undefined;
}

interface AuthFailureRecord {
  failures: number;
  windowStartedAt: number;
  blockedUntil: number;
  blockCount: number;
}

const WRITE_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);
const LOOPBACK_HOSTS = ["localhost", "127.0.0.1", "::1"];

function normalizeHostname(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/^\[/, "")
    .replace(/\]$/, "")
    .replace(/\.$/, "");
}

function parseHostHeader(
  hostHeader: string | undefined,
): { hostname: string; port: string } | null {
  if (!hostHeader) {
    return null;
  }
  try {
    const url = new URL(`http://${hostHeader}`);
    return {
      hostname: normalizeHostname(url.hostname),
      port: url.port,
    };
  } catch {
    return null;
  }
}

function digest(value: string): Buffer {
  return createHash("sha256").update(value, "utf8").digest();
}

function constantTimeEquals(provided: string, expected: string): boolean {
  // Hashing both sides gives equal-length 32-byte buffers, avoiding length
  // side channels in timingSafeEqual.
  const left = digest(provided);
  const right = digest(expected);
  return timingSafeEqual(left, right);
}

function parseBasicPassword(header: string | undefined): string | null {
  if (!header) {
    return null;
  }
  const match = /^Basic\s+(.+)$/i.exec(header.trim());
  if (!match?.[1]) {
    return null;
  }
  try {
    const decoded = Buffer.from(match[1], "base64").toString("utf8");
    const separator = decoded.indexOf(":");
    if (separator < 0) {
      return null;
    }
    return decoded.slice(separator + 1);
  } catch {
    return null;
  }
}

function reject(
  reply: FastifyReply,
  statusCode: number,
  code: string,
  message: string,
  headers: Record<string, string> = {},
): FastifyReply {
  for (const [key, value] of Object.entries(headers)) {
    reply.header(key, value);
  }
  return reply.status(statusCode).send({ error: { code, message } });
}

export function registerSecurity(
  app: FastifyInstance,
  options: SecurityOptions = {},
): void {
  const password = options.accessPassword;
  const now = options.now ?? (() => Date.now());
  const maxAuthFailures = Math.max(1, options.maxAuthFailures ?? 5);
  const failureWindowMs = 60_000;
  const baseBlockMs = 30_000;
  const maxBlockMs = 300_000;
  const allowedHosts = new Set(
    [...LOOPBACK_HOSTS, ...(options.allowedHosts ?? [])].map(normalizeHostname),
  );
  const failuresByIp = new Map<string, AuthFailureRecord>();

  app.addHook("onSend", async (_request, reply, payload) => {
    reply.header("Cache-Control", "no-store");
    reply.header("X-Content-Type-Options", "nosniff");
    return payload;
  });

  app.addHook("onRequest", async (request, reply) => {
    // Host allowlist protects against DNS rebinding.
    const requestHost = parseHostHeader(request.headers.host);
    if (!requestHost || !allowedHosts.has(requestHost.hostname)) {
      return reject(
        reply,
        403,
        "INVALID_HOST",
        "Host header is not allowed",
      );
    }

    if (password !== undefined && password.length > 0) {
      const ip = request.ip || "unknown";
      const timestamp = now();
      const existing = failuresByIp.get(ip);
      if (existing && timestamp < existing.blockedUntil) {
        const retryAfter = Math.max(
          1,
          Math.ceil((existing.blockedUntil - timestamp) / 1000),
        );
        return reject(
          reply,
          429,
          "TOO_MANY_ATTEMPTS",
          "Too many failed authentication attempts",
          { "Retry-After": String(retryAfter) },
        );
      }
      const provided = parseBasicPassword(request.headers.authorization);
      const authenticated =
        provided !== null && constantTimeEquals(provided, password);
      if (!authenticated) {
        let record = existing ?? {
          failures: 0,
          windowStartedAt: timestamp,
          blockedUntil: 0,
          blockCount: 0,
        };
        if (timestamp - record.windowStartedAt > failureWindowMs) {
          record = {
            ...record,
            failures: 0,
            windowStartedAt: timestamp,
          };
        }
        record.failures += 1;
        if (record.failures >= maxAuthFailures) {
          record.blockCount += 1;
          const duration = Math.min(
            maxBlockMs,
            baseBlockMs * 2 ** (record.blockCount - 1),
          );
          record.blockedUntil = timestamp + duration;
          record.failures = 0;
          record.windowStartedAt = timestamp;
          failuresByIp.set(ip, record);
          return reject(
            reply,
            429,
            "TOO_MANY_ATTEMPTS",
            "Too many failed authentication attempts",
            { "Retry-After": String(Math.ceil(duration / 1000)) },
          );
        }
        failuresByIp.set(ip, record);
        return reject(
          reply,
          401,
          "UNAUTHORIZED",
          "Authentication required",
          { "WWW-Authenticate": 'Basic realm="hl-copy-trader", charset="UTF-8"' },
        );
      }
      failuresByIp.delete(ip);
    }

    if (!WRITE_METHODS.has(request.method.toUpperCase())) {
      return;
    }

    const originHeader = request.headers.origin;
    const fetchSite = request.headers["sec-fetch-site"];
    if (typeof fetchSite === "string" && fetchSite.toLowerCase() === "cross-site") {
      return reject(
        reply,
        403,
        "CROSS_SITE_REQUEST",
        "Cross-site write requests are not allowed",
      );
    }
    if (originHeader !== undefined) {
      if (typeof originHeader !== "string" || originHeader === "null") {
        return reject(
          reply,
          403,
          "CROSS_SITE_REQUEST",
          "Cross-site write requests are not allowed",
        );
      }
      let originUrl: URL;
      try {
        originUrl = new URL(originHeader);
      } catch {
        return reject(
          reply,
          403,
          "CROSS_SITE_REQUEST",
          "Invalid Origin header",
        );
      }
      if (originUrl.protocol !== "http:" && originUrl.protocol !== "https:") {
        return reject(
          reply,
          403,
          "CROSS_SITE_REQUEST",
          "Invalid Origin header",
        );
      }
      const originHostname = normalizeHostname(originUrl.hostname);
      const originPort =
        originUrl.port || (originUrl.protocol === "https:" ? "443" : "80");
      const requestPort =
        requestHost.port ||
        (originUrl.protocol === "https:" ? "443" : "80");
      if (
        originHostname !== requestHost.hostname ||
        originPort !== requestPort
      ) {
        return reject(
          reply,
          403,
          "CROSS_SITE_REQUEST",
          "Cross-site write requests are not allowed",
        );
      }
    }

    const contentType = request.headers["content-type"];
    const contentLengthHeader = request.headers["content-length"];
    const transferEncoding = request.headers["transfer-encoding"];
    const hasBody =
      (typeof contentLengthHeader === "string" &&
        Number(contentLengthHeader) > 0) ||
      transferEncoding !== undefined;
    if (contentType !== undefined) {
      if (
        typeof contentType !== "string" ||
        !/^application\/json(?:\s*;|$)/i.test(contentType.trim())
      ) {
        return reject(
          reply,
          415,
          "UNSUPPORTED_MEDIA_TYPE",
          "Write endpoints accept application/json only",
        );
      }
    } else if (hasBody) {
      return reject(
        reply,
        415,
        "UNSUPPORTED_MEDIA_TYPE",
        "Write endpoints accept application/json only",
      );
    }
  });
}
