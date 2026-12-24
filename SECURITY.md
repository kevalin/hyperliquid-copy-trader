# 安全策略（Security Policy）

## 支持范围

当前维护 `main` 分支。安全修复优先合入 `main` 并记录在提交说明中。

## 报告漏洞

请**不要**通过公开 issue 披露安全问题或粘贴任何密钥、私钥、Token、`.env` 内容、数据库文件或签名数据。

请使用本仓库 GitHub 的 **Security → Report a vulnerability**（私密安全公告）提交报告，并尽量包含：

- 受影响的版本 / commit；
- 复现步骤与影响范围；
- 最小化的脱敏证据（不要包含真实私钥或资金账户信息）。

## 密钥与敏感数据约定

本仓库**不包含**任何真实私钥、API Token、密码、数据库或运行期备份：

- `.env`、`.env.*`、`data/`、`*.db`、`*.key`、`*.pem`、日志与备份均在 `.gitignore` 中排除；仅提交空的 `.env.example`。
- 钱包私钥仅在创建/更新时通过本地接口提交，使用 AES-256-GCM 加密后落库；接口响应、页面、日志与告警均不得回显或记录私钥。
- `ENCRYPTION_KEY` 建议通过环境变量注入并与数据卷分离；使用本地 `.master.key` 回退时，启动日志只输出脱敏警告。
- 本地默认仅监听 `127.0.0.1`；如暴露到非本机网络，请设置 `ACCESS_PASSWORD` 并配合反向代理/网络 ACL。
- 告警 webhook / Telegram token 仅从环境变量读取，不写入仓库；日志与告警内容会脱敏。
- CI 仅运行离线测试与构建，不需要也不接受任何真实资金或主网密钥。

## 依赖与供应链

- `npm ci` 使用 `package-lock.json` 锁定依赖；`.npmrc` 设置 `ignore-scripts=true`。
- Docker 运行阶段使用非 root `node` 用户，并带只读健康检查。
- Dependabot 每周检查 npm、GitHub Actions 与 Docker 基础镜像更新。

## 披露前自查

提交或推送前请确认：

```bash
git ls-files | grep -E '\.env$|data/|\.db$|\.key$|\.pem$' || true
git grep -nIE 'BEGIN .*PRIVATE KEY|gh[pousr]_[A-Za-z0-9]{20,}|TELEGRAM_BOT_TOKEN=.+' || true
```
