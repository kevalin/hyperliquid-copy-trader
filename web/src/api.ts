export interface Wallet {
  readonly id: number;
  readonly name: string;
  readonly address: string;
  readonly isSubaccount: boolean;
  readonly createdAt: number;
  readonly updatedAt: number;
}

export type TaskMode = "sync" | "new_only";
export type TaskSizingMode = "fixed_ratio" | "equity_ratio";
export type TaskStatus = "stopped" | "running" | "paused" | "closing";

export interface CopyTask {
  readonly id: number;
  readonly walletId: number;
  readonly walletName: string;
  readonly walletAddress: string;
  readonly leaderAddress: string;
  readonly mode: TaskMode;
  readonly ratio: string;
  readonly maxNotionalUsd: string;
  readonly maxLeverage: number;
  readonly maxSlippage: string;
  readonly sizingMode: TaskSizingMode;
  readonly maxTotalNotionalUsd: string | null;
  readonly coinWhitelist: string[] | null;
  readonly coinBlacklist: string[] | null;
  readonly maxPriceDriftPct: string | null;
  readonly maxDrawdownPct: string | null;
  readonly peakEquityUsd: string | null;
  readonly status: TaskStatus;
  readonly lockBaselineTs: number | null;
  readonly closeError: string | null;
  readonly createdAt: number;
  readonly updatedAt: number;
}

export interface BalanceView {
  readonly accountValue: string;
  readonly withdrawable: string;
  readonly totalMarginUsed: string;
  readonly spotUsdc: string;
  readonly totalEquity: string;
  readonly unified: boolean;
}

export interface PositionView {
  readonly coin: string;
  readonly side: "long" | "short";
  readonly size: string;
  readonly signedSize: string;
  readonly entryPrice: string | null;
  readonly markPrice: string | null;
  readonly notionalValue: string | null;
  readonly unrealizedPnl: string;
  readonly leverage: number;
  readonly leverageType: "cross" | "isolated";
  readonly liquidationPrice: string | null;
  readonly marginUsed: string;
  readonly returnOnEquity: string;
}

export interface OpenOrderView {
  readonly coin: string;
  readonly side: "buy" | "sell";
  readonly price: string;
  readonly size: string;
  readonly originalSize: string | null;
  readonly oid: number;
  readonly timestamp: number;
  readonly reduceOnly: boolean;
  readonly cloid: string | null;
}

export interface FillView {
  readonly coin: string;
  readonly side: "buy" | "sell";
  readonly price: string;
  readonly size: string;
  readonly time: number;
  readonly fee: string;
  readonly closedPnl: string;
  readonly startPosition: string;
  readonly oid: number | null;
  readonly tid: number | null;
  readonly hash: string | null;
  readonly cloid: string | null;
}

export interface FillsPageView {
  readonly fills: FillView[];
  readonly page: number;
  readonly pageSize: number;
  readonly total: number;
  readonly totalPages: number;
  readonly startTime: number | null;
  readonly endTime: number | null;
  readonly updatedAt: number;
  readonly stale: boolean;
  readonly warning: string | null;
}

export interface DashboardView {
  readonly walletId: number;
  readonly walletName: string;
  readonly walletAddress: string;
  readonly accountAbstraction: string;
  readonly balance: BalanceView;
  readonly positions: PositionView[];
  readonly openOrders: OpenOrderView[];
  readonly fills: FillsPageView;
  readonly updatedAt: number;
  readonly stale: boolean;
  readonly warning: string | null;
}

export interface ComparisonRow {
  readonly coin: string;
  readonly leaderPos: string;
  readonly targetPos: string | null;
  readonly followerPos: string;
  readonly delta: string | null;
  readonly isLocked: boolean;
  readonly isFollowed: boolean;
  readonly targetReason:
    | "ok"
    | "locked"
    | "market_unavailable"
    | "equity_unavailable";
}

export interface ComparisonView {
  readonly taskId: number;
  readonly walletId: number;
  readonly leaderAddress: string;
  readonly ratio: string;
  readonly sizingMode: "fixed_ratio" | "equity_ratio";
  readonly effectiveRatio: string | null;
  readonly rows: ComparisonRow[];
  readonly updatedAt: number;
}

export type ExecutionLogResult = "filled" | "partial" | "failed" | "skipped";

export interface ExecutionLogView {
  readonly id: number;
  readonly taskId: number;
  readonly walletId: number;
  readonly walletName: string;
  readonly triggerSource: string;
  readonly coin: string;
  readonly posBefore: string | null;
  readonly targetPos: string | null;
  readonly side: "buy" | "sell" | null;
  readonly orderQty: string | null;
  readonly result: ExecutionLogResult;
  readonly reason: string | null;
  readonly leaderPx: string | null;
  readonly avgFillPx: string | null;
  readonly slippageBps: string | null;
  readonly latencyMs: number | null;
  readonly cloid: string | null;
  readonly createdAt: number;
}

export interface ExecutionLogsPage {
  readonly logs: ExecutionLogView[];
  readonly page: number;
  readonly pageSize: number;
  readonly total: number;
  readonly totalPages: number;
}

export interface CreateWalletInput {
  readonly name: string;
  readonly address: string;
  readonly privateKey: string;
}

export interface UpdateWalletInput {
  readonly name?: string;
  readonly address?: string;
  readonly privateKey?: string;
}

export interface CreateTaskInput {
  readonly walletId: number;
  readonly leaderAddress: string;
  readonly mode: TaskMode;
  readonly ratio: string;
  readonly maxNotionalUsd: string;
  readonly maxLeverage: string;
  readonly maxSlippage: string;
  readonly sizingMode?: TaskSizingMode;
  readonly maxTotalNotionalUsd?: string | null;
  readonly coinWhitelist?: string[] | null;
  readonly coinBlacklist?: string[] | null;
  readonly maxPriceDriftPct?: string | null;
  readonly maxDrawdownPct?: string | null;
}

export interface UpdateTaskInput {
  readonly leaderAddress?: string;
  readonly mode?: TaskMode;
  readonly ratio?: string;
  readonly maxNotionalUsd?: string;
  readonly maxLeverage?: string;
  readonly maxSlippage?: string;
  readonly sizingMode?: TaskSizingMode;
  readonly maxTotalNotionalUsd?: string | null;
  readonly coinWhitelist?: string[] | null;
  readonly coinBlacklist?: string[] | null;
  readonly maxPriceDriftPct?: string | null;
  readonly maxDrawdownPct?: string | null;
}

export interface FillsQuery {
  readonly page?: number | undefined;
  readonly pageSize?: number | undefined;
  readonly startTime?: number | undefined;
  readonly endTime?: number | undefined;
}

export interface LogsQuery {
  readonly taskId?: number | undefined;
  readonly walletId?: number | undefined;
  readonly coin?: string | undefined;
  readonly result?: string | undefined;
  readonly triggerSource?: string | undefined;
  readonly page?: number | undefined;
  readonly pageSize?: number | undefined;
}

export interface KillAllTaskResult {
  readonly taskId: number;
  readonly status: string;
  readonly closeError: string | null;
  readonly error?: string;
}

export interface KillAllResult {
  readonly results: KillAllTaskResult[];
  readonly total: number;
  readonly succeeded: number;
  readonly failed: number;
}

export interface QualityView {
  readonly taskId: number;
  readonly sampleSize: number;
  readonly orderAttempts: number;
  readonly filledCount: number;
  readonly partialCount: number;
  readonly failedCount: number;
  readonly skippedCount: number;
  readonly fillRate: number | null;
  readonly avgSlippageBps: number | null;
  readonly avgLatencyMs: number | null;
  readonly p50LatencyMs: number | null;
  readonly p95LatencyMs: number | null;
  readonly windowStart: number | null;
  readonly windowEnd: number | null;
  readonly latestLogAt: number | null;
  readonly updatedAt: number;
}

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details: unknown;

  constructor(status: number, code: string, message: string, details?: unknown) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null
    ? (value as Record<string, unknown>)
    : null;
}

async function request<T>(path: string, options: RequestInit = {}): Promise<T> {
  const headers = new Headers(options.headers);
  headers.set("Accept", "application/json");
  let body: string | undefined;
  if (options.body !== undefined && options.body !== null) {
    headers.set("Content-Type", "application/json");
    body = typeof options.body === "string" ? options.body : JSON.stringify(options.body);
  }
  let response: Response;
  try {
    const { body: _ignoredBody, headers: _ignoredHeaders, ...rest } = options;
    response = await fetch(path, {
      ...rest,
      headers,
      ...(body !== undefined ? { body } : {}),
      credentials: "same-origin",
    });
  } catch {
    throw new ApiError(0, "NETWORK_ERROR", "无法连接到服务，请检查服务是否正在运行。");
  }
  if (response.status === 204) {
    return undefined as T;
  }
  const text = await response.text();
  let payload: unknown = null;
  if (text) {
    try {
      payload = JSON.parse(text);
    } catch {
      payload = null;
    }
  }
  if (!response.ok) {
    const errorObject = asRecord(asRecord(payload)?.error);
    const code =
      typeof errorObject?.code === "string" ? errorObject.code : "HTTP_ERROR";
    const message =
      typeof errorObject?.message === "string"
        ? errorObject.message
        : `请求失败（HTTP ${response.status}）`;
    throw new ApiError(response.status, code, message, errorObject?.details);
  }
  return payload as T;
}

function buildQuery(params: Record<string, string | number | undefined>): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== "") {
      search.set(key, String(value));
    }
  }
  const query = search.toString();
  return query ? `?${query}` : "";
}

export const api = {
  health: () => request<{ status: string }>("/api/health"),

  listWallets: () => request<{ wallets: Wallet[] }>("/api/wallets"),
  createWallet: (input: CreateWalletInput) =>
    request<Wallet>("/api/wallets", {
      method: "POST",
      body: JSON.stringify(input),
    }),
  updateWallet: (id: number, input: UpdateWalletInput) =>
    request<Wallet>(`/api/wallets/${id}`, {
      method: "PATCH",
      body: JSON.stringify(input),
    }),
  deleteWallet: (id: number) =>
    request<void>(`/api/wallets/${id}`, { method: "DELETE" }),

  listTasks: () => request<{ tasks: CopyTask[] }>("/api/tasks"),
  createTask: (input: CreateTaskInput) =>
    request<CopyTask>("/api/tasks", {
      method: "POST",
      body: JSON.stringify(input),
    }),
  updateTask: (id: number, input: UpdateTaskInput) =>
    request<CopyTask>(`/api/tasks/${id}`, {
      method: "PATCH",
      body: JSON.stringify(input),
    }),
  startTask: (id: number) =>
    request<CopyTask>(`/api/tasks/${id}/start`, { method: "POST" }),
  pauseTask: (id: number) =>
    request<CopyTask>(`/api/tasks/${id}/pause`, { method: "POST" }),
  resumeTask: (id: number) =>
    request<CopyTask>(`/api/tasks/${id}/resume`, { method: "POST" }),
  stopTask: (id: number, closePositions: boolean) =>
    request<CopyTask>(`/api/tasks/${id}/stop`, {
      method: "POST",
      body: JSON.stringify({ closePositions }),
    }),

  killAll: () =>
    request<KillAllResult>("/api/emergency/kill-all", { method: "POST" }),

  getQuality: (taskId: number) =>
    request<QualityView>(`/api/tasks/${taskId}/quality`),

  getDashboard: (walletId: number) =>
    request<DashboardView>(`/api/wallets/${walletId}/dashboard`),
  getFills: (walletId: number, query: FillsQuery = {}) =>
    request<FillsPageView>(
      `/api/wallets/${walletId}/fills${buildQuery({
        page: query.page,
        pageSize: query.pageSize,
        startTime: query.startTime,
        endTime: query.endTime,
      })}`,
    ),

  getComparison: (taskId: number) =>
    request<ComparisonView>(`/api/tasks/${taskId}/comparison`),

  getLogs: (query: LogsQuery = {}) =>
    request<ExecutionLogsPage>(
      `/api/logs${buildQuery({
        taskId: query.taskId,
        walletId: query.walletId,
        coin: query.coin,
        result: query.result,
        triggerSource: query.triggerSource,
        page: query.page,
        pageSize: query.pageSize,
      })}`,
    ),
};

const MESSAGE_TRANSLATIONS: Record<string, string> = {
  "Wallet name is invalid": "钱包名称不能为空，且不能超过 100 个字符。",
  "Invalid wallet address": "钱包地址格式无效，应为 0x 开头的 40 位十六进制地址。",
  "Invalid private key": "私钥格式无效，请检查后重新输入。",
  "Invalid leader address": "Leader 地址格式无效，应为 0x 开头的 40 位十六进制地址。",
  "ratio must be greater than 0": "跟单比例必须大于 0。",
  "maxNotionalUsd must be at least 10": "单币种名义上限不能低于 10 USD。",
  "maxSlippage must be in [0, 1)": "最大滑点需在 0（含）到 1（不含）之间，例如 0.01 表示 1%。",
  "maxLeverage must be an integer between 1 and 100": "最大杠杆必须是 1 到 100 之间的整数。",
  "Invalid sizing mode (must be fixed_ratio or equity_ratio)": "仓位模式无效，只支持固定比例或净值比例。",
  "maxTotalNotionalUsd must be at least 10": "单钱包总敞口上限不能低于 10 USD。",
  "maxPriceDriftPct must be in [0, 1)": "防追高偏离阈值需在 0（含）到 1（不含）之间，例如 0.01 表示 1%。",
  "maxDrawdownPct must be in (0, 1)": "最大回撤熔断阈值需在 0（不含）到 1（不含）之间，例如 0.15 表示 15%。",
  "startTime must not exceed endTime": "开始时间不能晚于结束时间。",
  "A copy task already exists for this wallet": "该钱包已经存在跟单任务。",
};

const CODE_MESSAGES: Record<string, string> = {
  NETWORK_ERROR: "无法连接到服务，请检查服务是否正在运行。",
  UNAUTHORIZED: "访问未认证，请刷新页面并在浏览器弹窗中输入访问密码。",
  TOO_MANY_ATTEMPTS: "认证尝试次数过多，请稍后再试。",
  INVALID_HOST: "请求来源 Host 校验失败，请通过本机控制台地址访问。",
  CROSS_SITE_REQUEST: "跨站请求已被拒绝，请从本机控制台页面操作。",
  UNSUPPORTED_MEDIA_TYPE: "请求内容格式不受支持。",
  VALIDATION_ERROR: "提交的输入内容不符合要求，请检查后重试。",
  INVALID_ID: "记录编号无效。",
  INVALID_PRIVATE_KEY: "私钥格式无效，请检查后重新输入。",
  ADDRESS_EXISTS: "该钱包地址已存在。",
  WALLET_NOT_FOUND: "钱包不存在或已被删除。",
  WALLET_KEY_UNREADABLE: "钱包私钥无法解密，可能主密钥已发生变化。",
  WALLET_ROLE_INVALID:
    "钱包地址与私钥角色校验失败，请确认填写的是主账户 / 子账户地址及其对应授权私钥。",
  TASK_NOT_FOUND: "跟单任务不存在。",
  TASK_EXISTS: "该钱包已经存在跟单任务。",
  TASK_NOT_STOPPED: "任务需先停止后才能执行该修改。",
  ACTIVE_ORDER_INTENTS: "存在未决订单意图，请等待结算后再操作。",
  NONZERO_POSITIONS: "钱包仍有非零跟随仓位，请先停止并平仓。",
  LEADER_IS_FOLLOWER: "Leader 地址不能是已保存的 follower 钱包地址。",
  EXTERNAL_DATA_UNAVAILABLE: "交易所数据暂时不可用，请稍后重试。",
  EXTERNAL_VALIDATION_FAILED: "交易所校验失败，请检查钱包地址、私钥与网络状态。",
  LEADER_FETCH_FAILED: "读取 Leader 持仓失败，本轮对账已安全中止。",
  TOO_MANY_REQUESTS: "请求过于频繁，请稍后重试。",
  INTERNAL_ERROR: "服务内部错误，请稍后重试。",
  NOT_FOUND: "请求的资源不存在。",
};

export function friendlyError(error: unknown): string {
  if (error instanceof ApiError) {
    const translated = MESSAGE_TRANSLATIONS[error.message];
    if (translated) {
      return translated;
    }
    const byCode = CODE_MESSAGES[error.code];
    if (byCode) {
      if (
        error.code === "EXTERNAL_VALIDATION_FAILED" ||
        error.code === "WALLET_ROLE_INVALID"
      ) {
        return error.message && error.message !== byCode
          ? `${byCode}（${error.message}）`
          : byCode;
      }
      return byCode;
    }
    if (error.status === 401) {
      return CODE_MESSAGES.UNAUTHORIZED ?? "访问未认证。";
    }
    if (error.status === 429) {
      return CODE_MESSAGES.TOO_MANY_ATTEMPTS ?? "请求过于频繁。";
    }
    return error.message || "请求失败，请稍后重试。";
  }
  if (error instanceof Error) {
    return error.message || "操作失败，请稍后重试。";
  }
  return "操作失败，请稍后重试。";
}
