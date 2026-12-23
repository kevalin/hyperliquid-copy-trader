## Purpose

定义一键启动、持久化与停机恢复、私钥与访问安全、Hyperliquid 共享数据与限频、结构化日志和测试等运行保障要求。

## ADDED Requirements

### Requirement: 一键启动与网络切换

全新机器只安装 Docker 与 Docker Compose 时，按 README 执行复制环境变量文件并运行 `docker compose up -d --build` 后，系统 MUST 在 3 分钟内可访问，无需手工建表、迁移或执行其他脚本。系统 MUST 默认连接 Hyperliquid 主网，并可通过环境变量切换测试网；默认 Web 端口 MUST 只绑定 `127.0.0.1`。环境变量示例文件 MUST 不包含任何真实私钥或生产密钥。

#### Scenario: 全新环境启动
- **WHEN** 用户在只装有 Docker 的全新机器执行 README 的启动命令
- **THEN** 3 分钟内 Web 页面与健康检查可访问，数据库表自动初始化，无需额外步骤

#### Scenario: 切换测试网
- **WHEN** 用户将环境变量网络值设置为测试网并重启容器
- **THEN** 系统使用测试网 REST 与 WebSocket 地址，页面显示对应网络状态

### Requirement: 持久化与自动恢复

钱包、任务配置与状态、锁定币种、跟随币种、订单意图和执行日志 MUST 持久化到挂载卷。执行 `docker compose down` 后再 `up` MUST 不丢失数据；重启后状态为 `running` 的任务 MUST 自动恢复对账，状态为 `closing` 的任务 MUST 继续完成平仓，状态为 `paused` 或 `stopped` 的任务 MUST 保持原状态。处于非终态的订单意图 MUST 在恢复对账前先被处理，防止重复下单。

#### Scenario: 停止并重启后自动恢复
- **WHEN** 任务处于 `running` 时停止并重新启动服务
- **THEN** 任务自动恢复为运行态，保留原锁定与跟随记录，并在 60 秒内对账到最新目标

#### Scenario: 重启不重复下单
- **WHEN** 服务在订单提交后尚未收到回执时重启
- **THEN** 恢复流程不创建第二笔同币种新订单，而是先解决该未决订单意图

#### Scenario: 暂停状态跨重启保持
- **WHEN** 任务处于 `paused` 时重启服务
- **THEN** 任务保持 `paused`，不自动恢复下单

### Requirement: 私钥加密与零泄露

钱包私钥 MUST 使用认证加密方式保存，主密钥来自环境变量或首次启动时生成并持久化的随机密钥文件，密钥文件权限 MUST 为仅运行用户可读写。明文私钥 MUST NOT 出现在数据库文件、API 响应、页面、错误信息或日志中；密钥不匹配时系统 MUST 在启动阶段失败，而不是使用错误密钥继续运行。模式匹配的日志字段 MUST 脱敏，客户端私钥格式错误 MUST 只返回通用错误。

#### Scenario: 扫描存储与输出
- **WHEN** 在正常保存钱包并完成下单后检查数据库文件、API 响应、页面和 `docker compose logs`
- **THEN** 找不到任何私钥明文

#### Scenario: 主密钥错误
- **WHEN** 使用与数据库密文不匹配的 `ENCRYPTION_KEY` 启动
- **THEN** 服务启动失败并输出不含密钥内容的错误，不提供半可用页面

#### Scenario: 非法私钥格式
- **WHEN** 用户提交格式非法的签名私钥
- **THEN** 系统只返回通用格式错误，不把原始输入或底层异常文本写入响应或日志

### Requirement: 访问控制与请求防护

若配置访问密码，所有页面与 API MUST 要求认证，密码比较 MUST 使用避免长度侧信道的方式；所有写接口 MUST 只接受 JSON、校验请求来源并拒绝跨站来源请求。未配置密码时端口仍 MUST 只绑定本机回环地址。

#### Scenario: 未认证访问
- **WHEN** 配置了访问密码且未携带正确凭据的客户端访问页面或 API
- **THEN** 系统返回未认证响应，不泄露业务数据

#### Scenario: 跨站写请求
- **WHEN** 第三方站点向本地写接口发起跨站请求
- **THEN** 系统拒绝请求且不改变钱包、任务或订单状态

### Requirement: Hyperliquid 数据共享、超时与限频

多个 follower 跟随同一 leader 时，系统 MUST 共享 leader 状态与行情数据，而非按钱包重复拉取。系统 MUST 对所有 Hyperliquid 外部请求设置硬超时，对 REST 权重进行限频并优先保障交易与风险减仓，看板查询在余量不足时退让。WebSocket MUST 支持共享单连接多 leader 订阅、心跳、断线重连与定时对账补漏，并遵守单 IP 连接数与不同用户订阅数限制。同一签名者的并发订单 MUST 使用严格单调递增且不碰撞的 Nonce。

#### Scenario: 多钱包共享 leader 数据
- **WHEN** 钱包 A 与钱包 B 跟随同一 leader 并同时活跃
- **THEN** 系统对同一 leader 的行情与仓位读取共享，不因两个钱包而重复建立冗余订阅

#### Scenario: 请求超时
- **WHEN** Hyperliquid REST 请求超过硬超时未返回
- **THEN** 请求中止，读状态失败按跳过处理，不导致误平仓

#### Scenario: 并发下单 Nonce 唯一
- **WHEN** 同一签名者在同一毫秒内并发提交多笔订单
- **THEN** 每笔订单获得互不相同且递增的 Nonce，不因 Nonce 碰撞被拒

### Requirement: 结构化日志与单元测试

运行日志 MUST 以结构化 JSON 输出到标准输出并可通过 `docker compose logs` 查看，包含足够上下文排查跟单执行、Provider 失败和生命周期转换，且不得包含私钥。项目 MUST 提供一条命令运行的自动化测试，使用可控的模拟交易所覆盖目标仓位与取整、上限、最小金额、价格格式、反手、锁定与解锁、幂等订单意图、并发互斥、拒单退避、leader 失败不误平与恢复逻辑，不依赖真实主网账户。

#### Scenario: 单命令测试
- **WHEN** 开发者运行 README 指定的测试命令
- **THEN** 全部单元与模拟场景测试在离线环境通过，无需真实私钥或主网资金

#### Scenario: 结构化日志可检索
- **WHEN** 用户通过 `docker compose logs` 查看服务日志
- **THEN** 每行是包含时间、级别和上下文字的 JSON，关键拒单与恢复事件可检索且无私钥

#### Scenario: 交易核心回归覆盖
- **WHEN** 测试套件运行
- **THEN** 至少覆盖向零取整、单币种上限、最小金额跳过与全平例外、两步反手、锁定/解锁、读取失败不误平、活动订单阻塞与进程重启恢复
