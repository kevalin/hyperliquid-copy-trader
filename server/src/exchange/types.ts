import type { Hex } from "viem";

export type Address = `0x${string}`;
export type Cloid = `0x${string}`;

export interface MarketMeta {
  readonly coin: string;
  readonly szDecimals: number;
  readonly maxLeverage: number;
  readonly isDelisted: boolean;
  readonly assetIndex?: number;
}

export interface PositionData {
  readonly coin: string;
  readonly szi: string;
  readonly entryPx: string | null;
  readonly leverageType: "cross" | "isolated";
  readonly leverage: number;
  readonly liquidationPx: string | null;
  readonly marginUsed: string;
  readonly positionValue: string;
  readonly unrealizedPnl: string;
  readonly returnOnEquity: string;
}

export interface AccountState {
  readonly time: number;
  readonly accountValue: string;
  readonly withdrawable: string;
  readonly totalMarginUsed: string;
  readonly positions: PositionData[];
}

export interface SpotBalance {
  readonly coin: string;
  readonly total: string;
  readonly hold: string;
  readonly entryNtl: string;
}

export interface SpotState {
  readonly balances: SpotBalance[];
}

export interface OpenOrderData {
  readonly coin: string;
  readonly side: "buy" | "sell";
  readonly limitPx: string;
  readonly sz: string;
  readonly oid: number;
  readonly timestamp: number;
  readonly reduceOnly: boolean;
  readonly origSz: string | null;
  readonly cloid: Cloid | null;
}

export interface FillData {
  readonly coin: string;
  readonly side: "buy" | "sell";
  readonly px: string;
  readonly sz: string;
  readonly time: number;
  readonly fee: string;
  readonly closedPnl: string;
  readonly startPosition: string;
  readonly oid: number | null;
  readonly tid: number | null;
  readonly hash: string | null;
  readonly cloid: Cloid | null;
}

export interface LeaderLeverage {
  readonly leverage: number;
  readonly isCross: boolean;
}

export interface LeaderPositionSnapshot {
  readonly time: number;
  readonly positions: Record<string, string>;
  readonly leverages: Record<string, LeaderLeverage>;
  readonly accountValue?: string | undefined;
  readonly entryPrices?: Record<string, string> | undefined;
}

export interface WalletRoleResult {
  readonly kind: "master" | "subaccount";
  readonly address: Address;
  readonly masterAddress: Address | null;
  readonly isSubaccount: boolean;
  readonly vaultAddress: Address | null;
  readonly signerAddress: Address;
}

export interface WalletSigner {
  readonly address: Address;
  readonly privateKey: Hex;
  readonly isSubaccount: boolean;
  readonly vaultAddress: Address | null;
}

export interface OrderRequest {
  readonly coin: string;
  readonly side: "buy" | "sell";
  readonly qty: string;
  readonly limitPx: string;
  readonly reduceOnly: boolean;
  readonly cloid: Cloid;
}

export type OrderFailureKind =
  | "auth"
  | "duplicate_cloid"
  | "rate_limit"
  | "transport"
  | "api"
  | "unexpected";

export interface OrderResult {
  readonly status: "filled" | "partial" | "rejected" | "unknown";
  readonly orderId: number | null;
  readonly filledQty: string;
  readonly avgPx: string | null;
  readonly error: string | null;
  readonly failureKind?: OrderFailureKind | null;
}

export interface OrderStatusQuery {
  readonly status: "found" | "unknown";
  readonly orderStatus: string | null;
  readonly orderId: number | null;
  readonly filledQty: string | null;
  readonly avgPx: string | null;
}

export type UserAbstraction =
  | "default"
  | "unifiedAccount"
  | "portfolioMargin"
  | "disabled";

export interface ExchangePort {
  verifyWalletRole(
    address: string,
    privateKey: string,
  ): Promise<WalletRoleResult>;
  getAgentExpiry?(
    walletAddress: string,
    signerAddress: string,
  ): Promise<number | null>;
  getLeaderPositions(leaderAddress: string): Promise<LeaderPositionSnapshot>;
  getAccountState(address: string): Promise<AccountState>;
  getUserAbstraction(address: string): Promise<UserAbstraction>;
  getSpotState(address: string): Promise<SpotState>;
  getOpenOrders(address: string): Promise<OpenOrderData[]>;
  getUserFills(
    address: string,
    options?: { readonly startTime?: number; readonly endTime?: number },
  ): Promise<FillData[]>;
  updateLeverage(
    signer: WalletSigner,
    coin: string,
    leverage: number,
    isCross: boolean,
  ): Promise<void>;
  placeIocOrder(signer: WalletSigner, request: OrderRequest): Promise<OrderResult>;
  queryOrderStatus(userAddress: string, cloid: Cloid): Promise<OrderStatusQuery>;
}

export type { Hex };
