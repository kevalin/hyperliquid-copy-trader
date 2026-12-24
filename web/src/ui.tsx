import type { ReactNode } from "react";

export type AlertTone = "error" | "warning" | "success" | "info";

export type PageIconName =
  | "wallets"
  | "tasks"
  | "dashboard"
  | "comparison"
  | "quality"
  | "logs";

const PAGE_ICON_GLYPHS: Record<PageIconName, ReactNode> = {
  // 钱包外框 + 卡扣
  wallets: (
    <>
      <rect x="2.25" y="3.5" width="11.5" height="9" rx="1.75" />
      <path d="M10.25 8h3.5" />
      <circle cx="10.25" cy="8" r="0.75" fill="currentColor" stroke="none" />
    </>
  ),
  // 清单勾选
  tasks: (
    <>
      <rect x="2.5" y="2.5" width="11" height="11" rx="2" />
      <path d="M5 6.1l1.1 1.1 2-2.1" />
      <path d="M9.6 5.9h1.6" />
      <path d="M5 10.2h6.2" />
    </>
  ),
  // 账户柱形
  dashboard: (
    <>
      <path d="M2.5 13.25h11" />
      <path d="M4.5 13.25V9.25" />
      <path d="M8 13.25V5.75" />
      <path d="M11.5 13.25V3.25" />
    </>
  ),
  // 三点连线
  comparison: (
    <>
      <circle cx="3" cy="8" r="1.5" />
      <circle cx="8" cy="8" r="1.5" />
      <circle cx="13" cy="8" r="1.5" />
      <path d="M4.5 8h2" />
      <path d="M9.5 8h2" />
    </>
  ),
  // 质量脉冲
  quality: (
    <>
      <path d="M1.75 8.5h2.5L6 4.25l2.5 7.5 1.5-3.25h4.25" />
    </>
  ),
  // 日志列表 / 时序线
  logs: (
    <>
      <circle cx="3" cy="4.5" r="0.85" fill="currentColor" stroke="none" />
      <path d="M5.5 4.5h8" />
      <circle cx="3" cy="8" r="0.85" fill="currentColor" stroke="none" />
      <path d="M5.5 8h8" />
      <circle cx="3" cy="11.5" r="0.85" fill="currentColor" stroke="none" />
      <path d="M5.5 11.5h5" />
    </>
  ),
};

/**
 * 页面标题左侧的线性图标 tile（纯装饰，语义由标题 h1 承担）。
 * 仅使用内联 SVG，不引入图标依赖。
 */
export function PageIcon({ name }: { readonly name: PageIconName }) {
  return (
    <span className="panel-icon-tile" aria-hidden="true">
      <svg
        width="16"
        height="16"
        viewBox="0 0 16 16"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
        focusable="false"
      >
        {PAGE_ICON_GLYPHS[name]}
      </svg>
    </span>
  );
}

export function Alert({
  tone = "error",
  children,
  action,
}: {
  readonly tone?: AlertTone;
  readonly children: ReactNode;
  readonly action?: ReactNode;
}) {
  return (
    <div className={`alert alert-${tone}`} role={tone === "error" ? "alert" : "status"}>
      <div className="alert-body">{children}</div>
      {action ? <div className="alert-action">{action}</div> : null}
    </div>
  );
}

export function EmptyState({
  title,
  hint,
  action,
}: {
  readonly title: string;
  readonly hint?: string;
  readonly action?: ReactNode;
}) {
  return (
    <div className="empty">
      <p className="empty-title">{title}</p>
      {hint ? <p className="empty-hint">{hint}</p> : null}
      {action ? <div className="empty-action">{action}</div> : null}
    </div>
  );
}

export function StatusBadge({
  tone,
  children,
}: {
  readonly tone: "running" | "paused" | "stopped" | "closing" | "neutral";
  readonly children: ReactNode;
}) {
  return <span className={`badge badge-${tone}`}>{children}</span>;
}
