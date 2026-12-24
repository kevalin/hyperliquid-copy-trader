import {
  ExchangeClient,
  HttpTransport,
  InfoClient,
  type HttpTransportOptions,
} from "@nktkas/hyperliquid";
import { Decimal } from "decimal.js";
import { privateKeyToAccount } from "viem/accounts";

import { parsePrivateKey } from "../crypto.js";
import type { NonceManager } from "./nonceManager.js";
import type {
  AccountState,
  Address,
  Cloid,
  ExchangePort,
  FillData,
  MarketMeta,
  OpenOrderData,
  OrderFailureKind,
  OrderRequest,
  OrderResult,
  OrderStatusQuery,
  PositionData,
  SpotBalance,
  SpotState,
  UserAbstraction,
  WalletRoleResult,
  WalletSigner,
} from "./types.js";

export class WalletRoleError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "WalletRoleError";
  }
}

export class ExchangeAdapterError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ExchangeAdapterError";
  }
}

export interface HlInfoClientLike {
  userRole(params: { user: string }): Promise<unknown>;
  extraAgents(params: { user: string }): Promise<unknown>;
  clearinghouseState(params: { user: string }): Promise<unknown>;
  userAbstraction(params: { user: string }): Promise<unknown>;
  spotClearinghouseState(params: { user: string }): Promise<unknown>;
  openOrders(params: { user: string }): Promise<unknown>;
  userFills(params: { user: string }): Promise<unknown>;
  userFillsByTime(params: {
    user: string;
    startTime: number;
    endTime?: number;
  }): Promise<unknown>;
  meta(): Promise<unknown>;
  allMids(): Promise<unknown>;
  metaAndAssetCtxs(): Promise<unknown>;
  orderStatus(params: { user: string; oid: number | string }): Promise<unknown>;
}

export interface ExchangeClientLike {
  order(params: {
    orders: Array<{
      a: number;
      b: boolean;
      p: string;
      s: string;
      r: boolean;
      t: { limit: { tif: "Ioc" } };
      c: Cloid;
    }>;
    grouping: "na";
  }): Promise<unknown>;
  updateLeverage(params: {
    asset: number;
    isCross: boolean;
    leverage: number;
  }): Promise<unknown>;
}

export interface HLAdapterDeps {
  readonly info: HlInfoClientLike;
  readonly exchangeFactory: (signer: WalletSigner) => ExchangeClientLike;
  readonly now?: () => number;
}

const ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;

export function normalizeAddress(value: string, label = "address"): Address {
  if (!ADDRESS_RE.test(value)) {
    throw new WalletRoleError(`Invalid ${label}`);
  }
  return value.toLowerCase() as Address;
}

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null
    ? (value as Record<string, unknown>)
    : null;
}

function array(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function str(value: unknown, fallback = "0"): string {
  if (typeof value === "string") {
    return value;
  }
  if (typeof value === "number" && Number.isFinite(value)) {
    return String(value);
  }
  return fallback;
}

function optionalStr(value: unknown): string | null {
  if (typeof value === "string" || typeof value === "number") {
    return String(value);
  }
  return null;
}

function num(value: unknown, fallback = 0): number {
  if (typeof value === "number" && Number.isFinite(value)) {
    return value;
  }
  if (typeof value === "string") {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) {
      return parsed;
    }
  }
  return fallback;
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

function rawErrorMessage(error: unknown): string {
  if (error && typeof error === "object") {
    const recordError = error as Record<string, unknown>;
    const response = recordError.response;
    if (response && typeof response === "object") {
      const responseRecord = response as Record<string, unknown>;
      if (typeof responseRecord.response === "string") {
        return responseRecord.response;
      }
    }
    if (typeof recordError.message === "string" && recordError.message) {
      return recordError.message;
    }
  }
  return String(error);
}

const AUTH_ERROR_RE =
  /invalid signature|unauthorized|not authorized|does not exist|must deposit before performing actions|api wallet.*(?:expired|revoked|invalid)|user .* does not exist/i;
const DUPLICATE_CLOID_RE = /cloid|already (?:been )?placed|duplicate/i;
const RATE_LIMIT_RE = /rate limit|too many requests|429/i;
const TRANSPORT_ERROR_RE =
  /request timed out|request aborted|timed out|fetch failed|network|econn|etimedout|socket|terminated/i;

function classifyOrderError(error: unknown): OrderFailureKind {
  const message = rawErrorMessage(error);
  if (AUTH_ERROR_RE.test(message)) {
    return "auth";
  }
  if (DUPLICATE_CLOID_RE.test(message)) {
    return "duplicate_cloid";
  }
  if (RATE_LIMIT_RE.test(message)) {
    return "rate_limit";
  }
  const name = error instanceof Error ? error.name : "";
  if (name === "ApiRequestError") {
    return "api";
  }
  if (
    name === "HttpRequestError" ||
    name === "TransportError" ||
    name === "WebSocketRequestError" ||
    TRANSPORT_ERROR_RE.test(message)
  ) {
    return "transport";
  }
  return "unexpected";
}

function deriveFilledQty(
  order: Record<string, unknown>,
  orderStatus: string,
): string | null {
  const origSz = optionalStr(order.origSz);
  const remainingSz = optionalStr(order.sz);
  if (origSz !== null && remainingSz !== null) {
    try {
      const filled = new Decimal(origSz).minus(remainingSz);
      if (filled.gte(0)) {
        return filled.toString();
      }
    } catch {
      // fall through
    }
  }
  if (orderStatus === "filled" && origSz !== null) {
    return origSz;
  }
  return null;
}

function mapPositions(raw: unknown): PositionData[] {
  return array(raw).map((entry) => {
    const wrapper = record(entry) ?? {};
    const position = record(wrapper.position) ?? wrapper;
    const leverage = record(position.leverage) ?? {};
    const leverageType = leverage.type === "isolated" ? "isolated" : "cross";
    return {
      coin: str(position.coin, ""),
      szi: str(position.szi),
      entryPx: optionalStr(position.entryPx),
      leverageType,
      leverage: num(leverage.value, 1),
      liquidationPx: optionalStr(position.liquidationPx),
      marginUsed: str(position.marginUsed),
      positionValue: str(position.positionValue),
      unrealizedPnl: str(position.unrealizedPnl),
      returnOnEquity: str(position.returnOnEquity),
    };
  });
}

export class HLAdapter implements ExchangePort {
  private readonly info: HlInfoClientLike;
  private readonly exchangeFactory: (signer: WalletSigner) => ExchangeClientLike;
  private readonly now: () => number;
  private metaCache: { readonly expiresAt: number; readonly metas: Map<string, MarketMeta> } | null =
    null;

  constructor(deps: HLAdapterDeps) {
    this.info = deps.info;
    this.exchangeFactory = deps.exchangeFactory;
    this.now = deps.now ?? (() => Date.now());
  }

  private async resolveWalletRole(
    addressValue: string,
    privateKeyValue: string,
  ): Promise<WalletRoleResult> {
    const address = normalizeAddress(addressValue);
    const parsedKey = parsePrivateKey(privateKeyValue);
    const signerAddress = normalizeAddress(parsedKey.address);
    const rawRole = record(await this.info.userRole({ user: address }));
    const role = rawRole?.role;

    if (role === "agent") {
      throw new WalletRoleError(
        "Wallet address must be the main account or a subaccount, not an API Wallet",
      );
    }
    if (role === "missing") {
      throw new WalletRoleError("Wallet account does not exist on this network");
    }
    if (role === "vault") {
      throw new WalletRoleError("Vault accounts are not supported");
    }
    if (role !== "user" && role !== "subAccount") {
      throw new WalletRoleError("Unable to determine wallet role");
    }

    const isSubaccount = role === "subAccount";
    let masterAddress: Address | null = null;
    if (isSubaccount) {
      const data = record(rawRole?.data);
      masterAddress = normalizeAddress(str(data?.master, ""), "master address");
    }
    const ownerAddress = isSubaccount ? (masterAddress as Address) : address;

    if (signerAddress !== ownerAddress) {
      const agentsRaw = await this.info.extraAgents({ user: ownerAddress });
      const now = this.now();
      const authorized = array(agentsRaw).some((entry) => {
        const agent = record(entry);
        if (!agent) {
          return false;
        }
        const agentAddress = str(agent.address, "").toLowerCase();
        const validUntil = agent.validUntil;
        const notExpired =
          validUntil === null ||
          validUntil === undefined ||
          num(validUntil) > now;
        return agentAddress === signerAddress && notExpired;
      });
      if (!authorized) {
        throw new WalletRoleError(
          "Signing key is not an authorized agent for this wallet or has expired",
        );
      }
    }

    return {
      kind: isSubaccount ? "subaccount" : "master",
      address,
      masterAddress,
      isSubaccount,
      vaultAddress: isSubaccount ? address : null,
      signerAddress,
    };
  }

  async verifyWalletRole(
    address: string,
    privateKey: string,
  ): Promise<WalletRoleResult> {
    return this.resolveWalletRole(address, privateKey);
  }

  async getAgentExpiry(
    walletAddress: string,
    signerAddress: string,
  ): Promise<number | null> {
    const address = normalizeAddress(walletAddress);
    const signer = normalizeAddress(signerAddress, "signer address");
    const rawRole = record(await this.info.userRole({ user: address }));
    const role = rawRole?.role;
    if (role === "agent") {
      throw new WalletRoleError(
        "Wallet address must be the main account or a subaccount, not an API Wallet",
      );
    }
    if (role === "missing") {
      throw new WalletRoleError("Wallet account does not exist on this network");
    }
    if (role === "vault") {
      throw new WalletRoleError("Vault accounts are not supported");
    }
    if (role !== "user" && role !== "subAccount") {
      throw new WalletRoleError("Unable to determine wallet role");
    }
    let ownerAddress: Address = address;
    if (role === "subAccount") {
      const data = record(rawRole?.data);
      ownerAddress = normalizeAddress(str(data?.master, ""), "master address");
    }
    if (signer === ownerAddress) {
      return null;
    }
    const agentsRaw = await this.info.extraAgents({ user: ownerAddress });
    const match = array(agentsRaw)
      .map((entry) => record(entry))
      .find((agent) => {
        if (!agent) {
          return false;
        }
        return str(agent.address, "").toLowerCase() === signer;
      });
    if (!match) {
      return null;
    }
    const rawValidUntil = match.validUntil;
    if (rawValidUntil === null || rawValidUntil === undefined) {
      return null;
    }
    const validUntil = num(rawValidUntil, NaN);
    return Number.isFinite(validUntil) ? validUntil : null;
  }

  async metaAndAssetCtxs(): Promise<unknown> {
    return this.info.metaAndAssetCtxs();
  }

  async allMids(): Promise<unknown> {
    return this.info.allMids();
  }

  async getLeaderPositions(
    leaderAddress: string,
  ): Promise<{
    readonly time: number;
    readonly positions: Record<string, string>;
    readonly leverages: Record<string, { readonly leverage: number; readonly isCross: boolean }>;
    readonly accountValue: string;
    readonly entryPrices: Record<string, string>;
  }> {
    const user = normalizeAddress(leaderAddress);
    const raw = record(await this.info.clearinghouseState({ user })) ?? {};
    const margin = record(raw.marginSummary) ?? {};
    const positions: Record<string, string> = {};
    const leverages: Record<
      string,
      { readonly leverage: number; readonly isCross: boolean }
    > = {};
    const entryPrices: Record<string, string> = {};
    for (const position of mapPositions(raw.assetPositions)) {
      if (position.coin) {
        positions[position.coin] = position.szi;
        leverages[position.coin] = {
          leverage: position.leverage,
          isCross: position.leverageType === "cross",
        };
        if (position.entryPx !== null && position.entryPx !== "") {
          entryPrices[position.coin] = position.entryPx;
        }
      }
    }
    return {
      time: num(raw.time, this.now()),
      positions,
      leverages,
      accountValue: str(margin.accountValue, "0"),
      entryPrices,
    };
  }

  async getAccountState(addressValue: string): Promise<AccountState> {
    const user = normalizeAddress(addressValue);
    const raw = record(await this.info.clearinghouseState({ user })) ?? {};
    const margin = record(raw.marginSummary) ?? {};
    return {
      time: num(raw.time, this.now()),
      accountValue: str(margin.accountValue),
      withdrawable: str(raw.withdrawable),
      totalMarginUsed: str(margin.totalMarginUsed),
      positions: mapPositions(raw.assetPositions).filter((p) => p.coin !== ""),
    };
  }

  async getUserAbstraction(addressValue: string): Promise<UserAbstraction> {
    const user = normalizeAddress(addressValue);
    const raw = await this.info.userAbstraction({ user });
    if (
      raw === "default" ||
      raw === "unifiedAccount" ||
      raw === "portfolioMargin" ||
      raw === "disabled"
    ) {
      return raw;
    }
    return "default";
  }

  async getSpotState(addressValue: string): Promise<SpotState> {
    const user = normalizeAddress(addressValue);
    const raw = record(await this.info.spotClearinghouseState({ user })) ?? {};
    const balances: SpotBalance[] = array(raw.balances).map((entry) => {
      const balance = record(entry) ?? {};
      return {
        coin: str(balance.coin, ""),
        total: str(balance.total),
        hold: str(balance.hold),
        entryNtl: str(balance.entryNtl),
      };
    });
    return { balances: balances.filter((b) => b.coin !== "") };
  }

  async getOpenOrders(addressValue: string): Promise<OpenOrderData[]> {
    const user = normalizeAddress(addressValue);
    const raw = array(await this.info.openOrders({ user }));
    return raw.map((entry) => {
      const order = record(entry) ?? {};
      return {
        coin: str(order.coin, ""),
        side: mapSide(order.side),
        limitPx: str(order.limitPx),
        sz: str(order.sz),
        oid: num(order.oid),
        timestamp: num(order.timestamp),
        reduceOnly: order.reduceOnly === true,
        origSz: optionalStr(order.origSz),
        cloid: mapCloid(order.cloid),
      };
    });
  }

  async getUserFills(
    addressValue: string,
    options: { readonly startTime?: number; readonly endTime?: number } = {},
  ): Promise<FillData[]> {
    const user = normalizeAddress(addressValue);
    const raw =
      options.startTime !== undefined
        ? await this.info.userFillsByTime({
            user,
            startTime: options.startTime,
            ...(options.endTime !== undefined
              ? { endTime: options.endTime }
              : {}),
          })
        : await this.info.userFills({ user });
    return array(raw)
      .map((entry) => {
        const fill = record(entry) ?? {};
        return {
          coin: str(fill.coin, ""),
          side: mapSide(fill.side),
          px: str(fill.px),
          sz: str(fill.sz),
          time: num(fill.time),
          fee: str(fill.fee),
          closedPnl: str(fill.closedPnl),
          startPosition: str(fill.startPosition),
          oid: fill.oid === undefined ? null : num(fill.oid),
          tid: fill.tid === undefined ? null : num(fill.tid),
          hash: optionalStr(fill.hash),
          cloid: mapCloid(fill.cloid),
        };
      })
      .filter((fill) => fill.coin !== "")
      .sort((a, b) => b.time - a.time);
  }

  private async getMarketMetaMap(): Promise<Map<string, MarketMeta>> {
    if (this.metaCache && this.metaCache.expiresAt > this.now()) {
      return this.metaCache.metas;
    }
    const raw = record(await this.info.meta()) ?? {};
    const metas = new Map<string, MarketMeta>();
    for (const [index, entry] of array(raw.universe).entries()) {
      const item = record(entry);
      if (!item) {
        continue;
      }
      const coin = str(item.name, "");
      if (!coin) {
        continue;
      }
      metas.set(coin, {
        coin,
        szDecimals: num(item.szDecimals),
        maxLeverage: num(item.maxLeverage),
        isDelisted: item.isDelisted === true,
        assetIndex: index,
      });
    }
    this.metaCache = { expiresAt: this.now() + 60_000, metas };
    return metas;
  }

  async updateLeverage(
    signer: WalletSigner,
    coin: string,
    leverage: number,
    isCross: boolean,
  ): Promise<void> {
    const metas = await this.getMarketMetaMap();
    const meta = metas.get(coin);
    if (!meta) {
      throw new ExchangeAdapterError(`Unknown market ${coin}`);
    }
    const assetId = meta.assetIndex ?? [...metas.keys()].indexOf(coin);
    const client = this.exchangeFactory(signer);
    await client.updateLeverage({ asset: assetId, isCross, leverage });
  }

  async placeIocOrder(
    signer: WalletSigner,
    request: OrderRequest,
  ): Promise<OrderResult> {
    const metas = await this.getMarketMetaMap();
    const meta = metas.get(request.coin);
    if (!meta) {
      throw new ExchangeAdapterError(`Unknown market ${request.coin}`);
    }
    const assetId = meta.assetIndex ?? [...metas.keys()].indexOf(request.coin);
    let rawResponse: unknown;
    try {
      const client = this.exchangeFactory(signer);
      rawResponse = await client.order({
        orders: [
          {
            a: assetId,
            b: request.side === "buy",
            p: request.limitPx,
            s: request.qty,
            r: request.reduceOnly,
            t: { limit: { tif: "Ioc" } },
            c: request.cloid,
          },
        ],
        grouping: "na",
      });
    } catch (error) {
      const failureKind = classifyOrderError(error);
      const message = rawErrorMessage(error);
      if (failureKind === "auth" || failureKind === "api") {
        return {
          status: "rejected",
          orderId: null,
          filledQty: "0",
          avgPx: null,
          error: message,
          failureKind,
        };
      }
      return {
        status: "unknown",
        orderId: null,
        filledQty: "0",
        avgPx: null,
        error: message,
        failureKind,
      };
    }
    const response = record(rawResponse);
    const responseBody = record(response?.response);
    const data = record(responseBody?.data);
    const statuses = array(data?.statuses);
    const first = statuses[0];

    if (typeof first === "string") {
      return {
        status: "unknown",
        orderId: null,
        filledQty: "0",
        avgPx: null,
        error: `Unexpected order status: ${first}`,
        failureKind: "unexpected",
      };
    }
    if (first === undefined) {
      return {
        status: "unknown",
        orderId: null,
        filledQty: "0",
        avgPx: null,
        error: "Empty order response",
        failureKind: "unexpected",
      };
    }
    const statusRecord = record(first);
    if (statusRecord?.error !== undefined) {
      const message = str(statusRecord.error, "Order rejected");
      const isDuplicateCloid = DUPLICATE_CLOID_RE.test(message);
      return {
        status: isDuplicateCloid ? "unknown" : "rejected",
        orderId: null,
        filledQty: "0",
        avgPx: null,
        error: message,
        failureKind: isDuplicateCloid ? "duplicate_cloid" : "api",
      };
    }
    const filled = record(statusRecord?.filled);
    if (filled) {
      const filledQty = str(filled.totalSz, "0");
      let full = false;
      try {
        full = new Decimal(filledQty).eq(new Decimal(request.qty));
      } catch {
        full = filledQty === request.qty;
      }
      return {
        status: full ? "filled" : "partial",
        orderId: filled.oid === undefined ? null : num(filled.oid),
        filledQty,
        avgPx: optionalStr(filled.avgPx),
        error: null,
        failureKind: null,
      };
    }
    const resting = record(statusRecord?.resting);
    if (resting) {
      return {
        status: "unknown",
        orderId: resting.oid === undefined ? null : num(resting.oid),
        filledQty: "0",
        avgPx: null,
        error: "Unexpected resting IOC order",
        failureKind: "unexpected",
      };
    }
    return {
      status: "unknown",
      orderId: null,
      filledQty: "0",
      avgPx: null,
      error: "Unrecognized order response",
      failureKind: "unexpected",
    };
  }

  async queryOrderStatus(
    userAddress: string,
    cloid: Cloid,
  ): Promise<OrderStatusQuery> {
    const user = normalizeAddress(userAddress);
    const raw = record(await this.info.orderStatus({ user, oid: cloid }));
    if (raw?.status !== "order") {
      return {
        status: "unknown",
        orderStatus: null,
        orderId: null,
        filledQty: null,
        avgPx: null,
      };
    }
    const wrapper = record(raw.order) ?? {};
    const order = record(wrapper.order) ?? {};
    const orderStatus = str(wrapper.status, "unknown");
    return {
      status: "found",
      orderStatus,
      orderId: order.oid === undefined ? null : num(order.oid),
      filledQty: deriveFilledQty(order, orderStatus),
      avgPx: null,
    };
  }
}

export function createHlAdapter(options: {
  readonly network: "mainnet" | "testnet";
  readonly timeoutMs?: number;
  readonly nonceManager: NonceManager;
  readonly transportOptions?: HttpTransportOptions;
}): HLAdapter {
  const transport = new HttpTransport({
    isTestnet: options.network === "testnet",
    timeout: options.timeoutMs ?? 9_000,
    ...options.transportOptions,
  });
  const info = new InfoClient({ transport }) as unknown as HlInfoClientLike;
  return new HLAdapter({
    info,
    exchangeFactory: (signer) => {
      const parsed = parsePrivateKey(signer.privateKey);
      const wallet = privateKeyToAccount(parsed.privateKey);
      return new ExchangeClient({
        transport,
        wallet,
        nonceManager: (address) => options.nonceManager.next(address),
        ...(signer.vaultAddress
          ? { defaultVaultAddress: signer.vaultAddress }
          : {}),
      }) as unknown as ExchangeClientLike;
    },
  });
}
