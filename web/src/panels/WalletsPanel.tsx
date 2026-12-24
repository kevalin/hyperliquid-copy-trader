import { useState, type FormEvent } from "react";

import {
  api,
  friendlyError,
  type Wallet,
} from "../api";
import { formatDateTime } from "../format";
import { Alert, EmptyState, PageIcon } from "../ui";

interface WalletsPanelProps {
  readonly wallets: Wallet[];
  readonly loading: boolean;
  readonly refreshReference: () => Promise<void>;
}

type FormMode = "create" | "edit" | null;

export function WalletsPanel({
  wallets,
  loading,
  refreshReference,
}: WalletsPanelProps) {
  const [formMode, setFormMode] = useState<FormMode>(null);
  const [editing, setEditing] = useState<Wallet | null>(null);
  const [name, setName] = useState("");
  const [address, setAddress] = useState("");
  const [privateKey, setPrivateKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<number | null>(null);
  const [deletingId, setDeletingId] = useState<number | null>(null);

  function openCreate() {
    setFormMode("create");
    setEditing(null);
    setName("");
    setAddress("");
    setPrivateKey("");
    setError(null);
    setNotice(null);
  }

  function openEdit(wallet: Wallet) {
    setFormMode("edit");
    setEditing(wallet);
    setName(wallet.name);
    setAddress(wallet.address);
    setPrivateKey("");
    setError(null);
    setNotice(null);
  }

  function closeForm() {
    setFormMode(null);
    setEditing(null);
    setPrivateKey("");
    setError(null);
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    setNotice(null);
    const trimmedName = name.trim();
    const trimmedAddress = address.trim();
    const secret = privateKey;
    setPrivateKey("");
    if (!trimmedName) {
      setError("请输入钱包名称。");
      return;
    }
    if (!trimmedAddress) {
      setError("请输入钱包地址。");
      return;
    }
    if (formMode === "create" && !secret.trim()) {
      setError("请输入签名私钥。");
      return;
    }
    setBusy(true);
    try {
      if (formMode === "create") {
        await api.createWallet({
          name: trimmedName,
          address: trimmedAddress,
          privateKey: secret,
        });
        setNotice("钱包已保存。私钥不会再次显示。");
      } else if (editing) {
        const payload: {
          name?: string;
          address?: string;
          privateKey?: string;
        } = {};
        if (trimmedName !== editing.name) {
          payload.name = trimmedName;
        }
        if (trimmedAddress.toLowerCase() !== editing.address.toLowerCase()) {
          payload.address = trimmedAddress;
        }
        if (secret.trim()) {
          payload.privateKey = secret;
        }
        if (Object.keys(payload).length === 0) {
          setError("没有需要保存的修改。");
          return;
        }
        await api.updateWallet(editing.id, payload);
        setNotice("钱包修改已保存。私钥不会再次显示。");
      }
      setFormMode(null);
      setEditing(null);
      await refreshReference();
    } catch (caught) {
      setError(friendlyError(caught));
    } finally {
      setPrivateKey("");
      setBusy(false);
    }
  }

  async function handleDelete(walletId: number) {
    setError(null);
    setNotice(null);
    setDeletingId(walletId);
    try {
      await api.deleteWallet(walletId);
      setConfirmDeleteId(null);
      setNotice("钱包已删除，历史执行日志仍会保留。");
      if (editing?.id === walletId) {
        closeForm();
      }
      await refreshReference();
    } catch (caught) {
      setError(friendlyError(caught));
    } finally {
      setDeletingId(null);
    }
  }

  return (
    <section className="panel" aria-labelledby="wallets-heading">
      <div className="panel-header">
        <div className="panel-heading">
          <PageIcon name="wallets" />
          <div className="panel-heading-copy">
            <h1 id="wallets-heading" className="panel-title">
              钱包管理
            </h1>
            <p className="panel-subtitle">
              添加 follower 钱包，私钥仅在保存时提交并本地加密存储，之后不会回显。
            </p>
          </div>
        </div>
        <div className="header-controls">
          <button type="button" className="btn btn-primary" onClick={openCreate}>
            添加钱包
          </button>
        </div>
      </div>

      {notice ? <Alert tone="success">{notice}</Alert> : null}
      {error && formMode === null ? <Alert tone="error">{error}</Alert> : null}

      {formMode !== null ? (
        <form className="form-panel" onSubmit={handleSubmit}>
          <div className="form-heading">
            <h2 className="form-title">
              {formMode === "create" ? "添加钱包" : `编辑钱包 #${editing?.id ?? ""}`}
            </h2>
            {formMode === "edit" ? (
              <span className="form-note">私钥留空表示保持不变</span>
            ) : null}
          </div>
          <div className="form-grid">
            <div className="field">
              <label htmlFor="wallet-name">钱包名称</label>
              <input
                id="wallet-name"
                name="name"
                value={name}
                onChange={(event) => setName(event.target.value)}
                maxLength={100}
                autoComplete="off"
                placeholder="例如：主账户"
                disabled={busy}
                required
              />
            </div>
            <div className="field">
              <label htmlFor="wallet-address">钱包地址</label>
              <input
                id="wallet-address"
                name="address"
                className="mono"
                value={address}
                onChange={(event) => setAddress(event.target.value)}
                autoComplete="off"
                spellCheck={false}
                placeholder="0x…"
                disabled={busy}
                required
              />
              <span className="hint">填写主账户或子账户地址，不要填写 API Wallet 地址。</span>
            </div>
            <div className="field field-wide">
              <label htmlFor="wallet-private-key">签名私钥</label>
              <input
                id="wallet-private-key"
                name="privateKey"
                className="mono"
                type="password"
                value={privateKey}
                onChange={(event) => setPrivateKey(event.target.value)}
                autoComplete="new-password"
                spellCheck={false}
                placeholder={
                  formMode === "edit" ? "留空则保持不变" : "0x…"
                }
                disabled={busy}
                required={formMode === "create"}
              />
              <span className="hint">
                私钥仅用于本地加密保存；提交后输入框会立即清空，页面与接口不会返回私钥。
              </span>
            </div>
          </div>
          {formMode === "edit" ? (
            <p className="form-note">
              修改地址或私钥前需先停止关联任务，且钱包不能有非零跟随仓位。
            </p>
          ) : null}
          {error ? <Alert tone="error">{error}</Alert> : null}
          <div className="form-actions">
            <button
              type="button"
              className="btn btn-ghost"
              onClick={closeForm}
              disabled={busy}
            >
              取消
            </button>
            <button type="submit" className="btn btn-primary" disabled={busy}>
              {busy ? "保存中…" : "保存钱包"}
            </button>
          </div>
        </form>
      ) : null}

      {loading && wallets.length === 0 ? (
        <p className="loading-text">正在加载钱包…</p>
      ) : wallets.length === 0 ? (
        <EmptyState
          title="还没有钱包"
          hint="添加一个 follower 钱包后，即可创建跟单任务并查看看板。"
          action={
            <button
              type="button"
              className="btn btn-secondary"
              onClick={openCreate}
            >
              添加第一个钱包
            </button>
          }
        />
      ) : (
        <ul className="wallet-list">
          {wallets.map((wallet) => (
            <li key={wallet.id} className="wallet-row">
              <div className="wallet-main">
                <div className="wallet-title-line">
                  <span className="wallet-name">{wallet.name}</span>
                  <span className="badge badge-neutral">
                    {wallet.isSubaccount ? "子账户" : "主账户"}
                  </span>
                </div>
                <code className="wallet-address" title={wallet.address}>
                  {wallet.address}
                </code>
                <span className="wallet-meta">
                  更新于 {formatDateTime(wallet.updatedAt)}
                </span>
              </div>
              {confirmDeleteId === wallet.id ? (
                <div className="confirm-box">
                  <p className="confirm-text">
                    删除钱包会同时移除关联任务与币种集合，历史日志保留。
                  </p>
                  <div className="action-row">
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      onClick={() => setConfirmDeleteId(null)}
                      disabled={deletingId === wallet.id}
                    >
                      取消
                    </button>
                    <button
                      type="button"
                      className="btn btn-danger btn-sm"
                      onClick={() => void handleDelete(wallet.id)}
                      disabled={deletingId === wallet.id}
                    >
                      {deletingId === wallet.id ? "删除中…" : "确认删除"}
                    </button>
                  </div>
                </div>
              ) : (
                <div className="action-row">
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={() => openEdit(wallet)}
                  >
                    编辑
                  </button>
                  <button
                    type="button"
                    className="btn btn-danger btn-sm"
                    onClick={() => {
                      setError(null);
                      setNotice(null);
                      setConfirmDeleteId(wallet.id);
                    }}
                  >
                    删除钱包
                  </button>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
