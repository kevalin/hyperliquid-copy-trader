export function formatDateTime(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) {
    return "—";
  }
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return "—";
  }
  const parts = new Intl.DateTimeFormat("zh-CN", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  }).formatToParts(date);
  const map = new Map(parts.map((part) => [part.type, part.value]));
  return `${map.get("year") ?? ""}-${map.get("month") ?? ""}-${map.get("day") ?? ""} ${map.get("hour") ?? ""}:${map.get("minute") ?? ""}:${map.get("second") ?? ""}`;
}

export function formatUsd(value: string | null | undefined): string {
  if (value === null || value === undefined || value === "") {
    return "—";
  }
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) {
    return value;
  }
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(parsed);
}

export function formatValue(value: string | number | null | undefined): string {
  if (value === null || value === undefined || value === "") {
    return "—";
  }
  return String(value);
}

export function formatLatency(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) {
    return "—";
  }
  return `${Math.max(0, Math.round(value))} ms`;
}

export function shortAddress(address: string | null | undefined): string {
  if (!address) {
    return "—";
  }
  if (address.length <= 14) {
    return address;
  }
  return `${address.slice(0, 6)}…${address.slice(-4)}`;
}

export function shortenText(value: string | null | undefined, max = 72): string {
  if (!value) {
    return "—";
  }
  return value.length > max ? `${value.slice(0, max)}…` : value;
}

export function pnlTone(value: string | null | undefined): "positive" | "negative" | "neutral" {
  if (!value) {
    return "neutral";
  }
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed === 0) {
    return "neutral";
  }
  return parsed > 0 ? "positive" : "negative";
}

const TRIGGER_LABELS: Record<string, string> = {
  ws_fill: "Leader 成交",
  timer: "定时对账",
  param_change: "参数变更",
  startup: "启动恢复",
  resume: "恢复跟单",
  stop_close: "停止平仓",
  risk_breaker: "风控熔断",
};

export function triggerSourceLabel(source: string): string {
  return TRIGGER_LABELS[source] ?? source;
}

const RESULT_LABELS: Record<string, string> = {
  filled: "成交",
  partial: "部分成交",
  failed: "失败",
  skipped: "跳过",
};

export function resultLabel(result: string): string {
  return RESULT_LABELS[result] ?? result;
}

const REASON_LABELS: Record<string, string> = {
  below_min_notional: "低于最小下单金额（10 USD）",
  leader_fetch_failed: "读取 Leader 数据失败，本轮已安全中止",
  follower_fetch_failed: "读取 Follower 数据失败，本轮已安全中止",
  signer_unavailable: "签名器不可用，本轮已安全中止",
  coin_set_failed: "币种集合初始化失败，本轮已安全中止",
  round_failed: "对账轮次异常中止",
  backoff_active: "处于失败退避窗口",
  active_intent: "存在未决订单意图",
  order_status_unknown: "订单状态未知，等待查证",
  awaiting_position_confirmation: "等待仓位确认",
  rejected: "交易所拒单",
  flip_leg1_close: "反手第一腿：平旧仓",
  flip_leg2_open: "反手第二腿：开新仓",
  equity_unavailable: "净值不可用，本轮已安全中止",
  coin_filtered: "币种被白/黑名单过滤",
  max_total_notional: "超过单钱包总敞口上限",
  max_total_notional_unknown: "已有仓位无法估值，保守跳过加仓",
  price_drift_exceeded: "价格不利偏移超过防追高阈值",
  max_drawdown_breaker: "触发最大回撤熔断",
};

export function formatReason(reason: string | null): string {
  if (!reason) {
    return "—";
  }
  const mapped = REASON_LABELS[reason];
  if (mapped) {
    return mapped;
  }
  return reason;
}

export function sidebarModeLabel(mode: "sync" | "new_only"): string {
  return mode === "sync" ? "同步持仓" : "只跟新单";
}

export function sideLabel(side: "buy" | "sell" | null | undefined): string {
  if (side === "buy") {
    return "买入";
  }
  if (side === "sell") {
    return "卖出";
  }
  return "—";
}

export function positionSideLabel(side: "long" | "short"): string {
  return side === "long" ? "多头" : "空头";
}

export function formatSigned(value: string | null | undefined): string {
  if (value === null || value === undefined || value === "") {
    return "—";
  }
  if (value === "0" || /^0(?:\.0+)?$/.test(value)) {
    return "0";
  }
  return value.startsWith("-") ? value : `+${value}`;
}
