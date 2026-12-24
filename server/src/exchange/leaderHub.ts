import type { Cloid } from "./types.js";

export interface WebSocketLike {
  readonly readyState: number;
  send(data: string): void;
  close(): void;
  addEventListener(type: string, listener: (event: unknown) => void): void;
}

export interface LeaderFill {
  readonly coin: string;
  readonly side: "buy" | "sell";
  readonly sz: string;
  readonly px?: string;
  readonly startPosition: string;
  readonly time: number;
  readonly oid: number | null;
  readonly tid: number | null;
  readonly hash: string | null;
  readonly cloid: Cloid | null;
}

export interface LeaderFillEvent {
  readonly leaderAddress: string;
  readonly fills: LeaderFill[];
}

export type LeaderFillListener = (event: LeaderFillEvent) => void;

export interface LeaderDataHubOptions {
  readonly network?: "mainnet" | "testnet";
  readonly url?: string;
  readonly createSocket?: (url: string) => WebSocketLike;
  readonly heartbeatIntervalMs?: number;
  readonly watchdogTimeoutMs?: number;
  readonly reconnectDelayMs?: number;
  readonly maxLeaders?: number;
  readonly now?: () => number;
  readonly onReconnect?: (leaderAddresses: string[]) => void;
}

export class LeaderHubError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "LeaderHubError";
  }
}

const MAINNET_WS = "wss://api.hyperliquid.xyz/ws";
const TESTNET_WS = "wss://api.hyperliquid-testnet.xyz/ws";

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null
    ? (value as Record<string, unknown>)
    : null;
}

function array(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function str(value: unknown, fallback = ""): string {
  if (typeof value === "string") {
    return value;
  }
  if (typeof value === "number" && Number.isFinite(value)) {
    return String(value);
  }
  return fallback;
}

function num(value: unknown): number {
  if (typeof value === "number" && Number.isFinite(value)) {
    return value;
  }
  if (typeof value === "string") {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) {
      return parsed;
    }
  }
  return 0;
}

function mapSide(value: unknown): "buy" | "sell" {
  if (value === true || value === "B" || value === "buy" || value === "Buy") {
    return "buy";
  }
  return "sell";
}

function mapCloid(value: unknown): Cloid | null {
  return typeof value === "string" && /^0x[0-9a-fA-F]{32}$/.test(value)
    ? (value as Cloid)
    : null;
}

function normalizeLeader(value: string): string {
  const normalized = value.trim().toLowerCase();
  if (!/^0x[0-9a-f]{40}$/.test(normalized)) {
    throw new LeaderHubError("Invalid leader address");
  }
  return normalized;
}

function defaultSocketFactory(url: string): WebSocketLike {
  const Ctor = (globalThis as unknown as {
    WebSocket?: new (url: string) => WebSocketLike;
  }).WebSocket;
  if (!Ctor) {
    throw new LeaderHubError("WebSocket is not available in this runtime");
  }
  return new Ctor(url);
}

export class LeaderDataHub {
  private readonly url: string;
  private readonly socketFactory: (url: string) => WebSocketLike;
  private readonly heartbeatIntervalMs: number;
  private readonly watchdogTimeoutMs: number;
  private readonly reconnectDelayMs: number;
  private readonly maxLeaders: number;
  private readonly now: () => number;
  private readonly onReconnect: ((leaderAddresses: string[]) => void) | undefined;
  private readonly latestFills = new Map<string, LeaderFill>();
  private readonly listeners = new Map<string, Set<LeaderFillListener>>();
  private socket: WebSocketLike | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private lastActivity = 0;
  private hasConnected = false;
  private needsCatchup = false;
  private closed = false;

  constructor(options: LeaderDataHubOptions = {}) {
    this.url =
      options.url ??
      (options.network === "testnet" ? TESTNET_WS : MAINNET_WS);
    this.socketFactory = options.createSocket ?? defaultSocketFactory;
    this.heartbeatIntervalMs = options.heartbeatIntervalMs ?? 30_000;
    this.watchdogTimeoutMs = options.watchdogTimeoutMs ?? 60_000;
    this.reconnectDelayMs = options.reconnectDelayMs ?? 1_000;
    this.maxLeaders = options.maxLeaders ?? 10;
    this.now = options.now ?? (() => Date.now());
    this.onReconnect = options.onReconnect;
  }

  get subscribedLeaders(): string[] {
    return [...this.listeners.keys()];
  }

  get isConnected(): boolean {
    return !this.closed && this.socket !== null && this.socket.readyState === 1;
  }

  /** Latest parsed fill price reference for a leader and coin. */
  getLatestFill(leaderAddress: string, coin: string): LeaderFill | null {
    const key = `${normalizeLeader(leaderAddress)}|${coin.trim().toUpperCase()}`;
    return this.latestFills.get(key) ?? null;
  }

  getLatestFillPrice(leaderAddress: string, coin: string): string | null {
    return this.getLatestFill(leaderAddress, coin)?.px ?? null;
  }

  subscribe(leaderAddress: string, listener: LeaderFillListener): void {
    if (this.closed) {
      throw new LeaderHubError("LeaderDataHub is closed");
    }
    const address = normalizeLeader(leaderAddress);
    let set = this.listeners.get(address);
    if (!set) {
      if (this.listeners.size >= this.maxLeaders) {
        throw new LeaderHubError(
          `Cannot subscribe more than ${this.maxLeaders} leader addresses`,
        );
      }
      set = new Set();
      this.listeners.set(address, set);
      this.sendSubscription("subscribe", address);
    }
    set.add(listener);
    this.ensureConnected();
  }

  unsubscribe(leaderAddress: string, listener?: LeaderFillListener): void {
    const address = normalizeLeader(leaderAddress);
    const set = this.listeners.get(address);
    if (!set) {
      return;
    }
    if (listener) {
      set.delete(listener);
    } else {
      set.clear();
    }
    if (set.size === 0) {
      this.listeners.delete(address);
      this.sendSubscription("unsubscribe", address);
    }
  }

  close(): void {
    this.closed = true;
    this.clearTimers();
    this.listeners.clear();
    this.latestFills.clear();
    const socket = this.socket;
    this.socket = null;
    if (socket) {
      try {
        socket.close();
      } catch {
        // ignore close race
      }
    }
  }

  private clearTimers(): void {
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.heartbeatTimer !== null) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
  }

  private sendSubscription(method: "subscribe" | "unsubscribe", address: string): void {
    if (this.socket && this.socket.readyState === 1) {
      this.socket.send(
        JSON.stringify({
          method,
          subscription: { type: "userFills", user: address },
        }),
      );
    }
  }

  private ensureConnected(): void {
    if (this.closed || this.socket || this.reconnectTimer !== null) {
      return;
    }
    this.connect();
  }

  private connect(): void {
    if (this.closed) {
      return;
    }
    let socket: WebSocketLike;
    try {
      socket = this.socketFactory(this.url);
    } catch {
      this.scheduleReconnect();
      return;
    }
    this.socket = socket;

    socket.addEventListener("open", () => {
      if (this.socket !== socket || this.closed) {
        return;
      }
      this.lastActivity = this.now();
      for (const address of this.listeners.keys()) {
        socket.send(
          JSON.stringify({
            method: "subscribe",
            subscription: { type: "userFills", user: address },
          }),
        );
      }
      this.startHeartbeat(socket);
      if (this.needsCatchup) {
        this.needsCatchup = false;
        this.onReconnect?.(this.subscribedLeaders);
      }
      this.hasConnected = true;
    });

    socket.addEventListener("message", (event) => {
      if (this.socket !== socket || this.closed) {
        return;
      }
      this.handleMessage(event);
    });

    const handleDown = (): void => {
      if (this.socket !== socket) {
        return;
      }
      this.socket = null;
      this.stopHeartbeat();
      if (this.closed) {
        return;
      }
      if (this.hasConnected) {
        this.needsCatchup = true;
      }
      this.scheduleReconnect();
    };
    socket.addEventListener("close", handleDown);
    socket.addEventListener("error", () => {
      if (socket.readyState === 3) {
        handleDown();
      }
    });
  }

  private scheduleReconnect(): void {
    if (this.closed || this.reconnectTimer !== null) {
      return;
    }
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.connect();
    }, this.reconnectDelayMs);
  }

  /** Closes the current socket and schedules a reconnect with catch-up. */
  forceReconnect(): void {
    const socket = this.socket;
    this.socket = null;
    this.stopHeartbeat();
    if (socket) {
      try {
        socket.close();
      } catch {
        // ignore close errors
      }
    }
    if (!this.closed) {
      this.needsCatchup = this.hasConnected || this.needsCatchup;
      this.scheduleReconnect();
    }
  }

  private startHeartbeat(socket: WebSocketLike): void {
    this.stopHeartbeat();
    this.heartbeatTimer = setInterval(() => {
      if (this.socket !== socket || this.closed) {
        return;
      }
      if (this.now() - this.lastActivity >= this.watchdogTimeoutMs) {
        this.forceReconnect();
        return;
      }
      try {
        socket.send(JSON.stringify({ method: "ping" }));
      } catch {
        this.forceReconnect();
      }
    }, this.heartbeatIntervalMs);
  }

  private stopHeartbeat(): void {
    if (this.heartbeatTimer !== null) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
  }

  private handleMessage(event: unknown): void {
    this.lastActivity = this.now();
    const eventRecord = record(event);
    const rawData = eventRecord?.data;
    let text: string;
    if (typeof rawData === "string") {
      text = rawData;
    } else if (rawData instanceof Uint8Array) {
      text = Buffer.from(rawData).toString("utf8");
    } else {
      return;
    }

    let payload: Record<string, unknown>;
    try {
      const parsed = record(JSON.parse(text));
      if (!parsed) {
        return;
      }
      payload = parsed;
    } catch {
      return;
    }

    if (payload.channel !== "userFills") {
      return;
    }
    const data = record(payload.data);
    if (!data || data.isSnapshot === true) {
      return;
    }
    const user = str(data.user).toLowerCase();
    const set = this.listeners.get(user);
    if (!set) {
      return;
    }
    const fills: LeaderFill[] = array(data.fills)
      .map((entry) => {
        const fill = record(entry) ?? {};
        return {
          coin: str(fill.coin),
          side: mapSide(fill.side),
          sz: str(fill.sz),
          px: str(fill.px),
          startPosition: str(fill.startPosition, "0"),
          time: num(fill.time),
          oid: fill.oid === undefined ? null : num(fill.oid),
          tid: fill.tid === undefined ? null : num(fill.tid),
          hash: typeof fill.hash === "string" ? fill.hash : null,
          cloid: mapCloid(fill.cloid),
        };
      })
      .filter((fill) => fill.coin !== "");
    if (fills.length === 0) {
      return;
    }
    for (const fill of fills) {
      if (fill.px && fill.coin) {
        this.latestFills.set(
          `${user}|${fill.coin.trim().toUpperCase()}`,
          fill,
        );
      }
    }
    const eventData: LeaderFillEvent = { leaderAddress: user, fills };
    for (const listener of set) {
      listener(eventData);
    }
  }
}
