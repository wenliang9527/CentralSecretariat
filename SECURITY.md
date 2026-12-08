# 安全边界声明（读再用）

本项目是**单机本地**的多 IDE/多 Agent 协作总线。把它当多租户/公网服务用会出安全事故。

## 现役边界（如实）

1. **token 是认证**：每个 MCP 请求走 `verifyBearer`——token 的 sha256 与 principals 表 `token_hash` 比对，不匹配即 401 `UNAUTHENTICATED`；`agent_id` 由 token **反查**得出，客户端不可自报（全 server 无任何工具入参接受 agent_id）。`strict_session` 是其上的秩序护栏（拦截未点卯会话的认领操作），不是安全边界。
2. **token 的弱点在存储**：明文 token 集中存于专用凭据文件 `~/.agent-bus/tokens.json`（key=`<ide>:<name>`；2026-12-01 #12 哈希化起，`principals.json` 元数据不再存明文、只存 sha256 `token_hash`，迁移＝文件搬家非重铸）。POSIX 写入该文件时固定 `0o600`；其他 home 文件权限不变。`bus init` 的日志行默认脱敏，HTTP 配置片段仍保留可复制明文，需要截图/CI 展示时加 `--mask-token`。本机任何能读该文件的进程都可冒用任意身份；真正的运行边界＝**本机文件权限**。误分享 principals.json（元数据/截图/导出示例）不再泄漏凭据，tokens.json 本身仍须当密钥看管。`bus check-staged` 只从该本机凭据文件选 token 直连回环 `/state`，不新增凭据分发面。
3. **铸造面信任本机（2026-12-01 零 init 自铸，如实登记；SX-02 限流 2026-12-07）**：server 提供 `POST /bootstrap`（无 Bearer）——本机回环进程（stdio shim 等）无身份时自助铸造，幂等复用、明文遗失自动重铸。这与既有事实同信任级：tokens.json 本来就可被本机任意进程读取，铸造开口没有放宽边界；但语义从此是「**单机本地信任＝谁能上回环谁就能铸身份**」，防的是远程/跨机，不防本机。审计面：每次自铸在 server stdout 打 `[bootstrap]` 一行（agent_id＋created）。**限流（SX-02，2026-12-07）**：每分钟新铸默认上限 20 次（`config.json` `bootstrap_rate_limit` 可调，0＝关闭）——本机恶意进程不能再无限铸身份撑爆名册；幂等复用不占额不受限（零配置接入体验不变）。名称校验：1..64 字符＋字母/数字/点/下划线/连字符（坏名 400 不落盘）。**不想要此开口**：`config.json` 写 `"bootstrap_enabled": false`（2026-12-04 SECURITY 件——端点即变 404 掩存在性，改配置免重启即生效；骨架档 config_flags 恒显 `bootstrap=off/on` 防静默关）。**吊销即时面（2026-12-04 SECURITY 件，此前须 stop→改盘→up 三步）＋吊销闸（SX-02，2026-12-07）**：`bus revoke --agent <agent_id>`＝`POST /revoke`（Bearer 必须）——内存＋principals.json＋tokens.json 三面同步删，吊销后该身份全部 token 立即 401。**默认仅可吊销自己（self，轮换语义＝bus init 重铸）**；跨身份吊销须 admin capability：`~/.agent-bus/admin-capability.json` 写 `{"granted_at":"<ISO 时间>"}`（常驻授权，回收＝删文件；坏文件/缺字段＝无授权，安全向）。无授权的跨身份请求 403（拒在闸门不产生半吊销；CLI 客户端预检＋server 端闸双保险）。**老三步（stop→改盘→up）保留为无授权兜底**。凭据面核查：`bus doctor --security` 汇总 tokens.json ACL/权限（Windows 过宽 ACL 报出——仅当前用户/SYSTEM/Administrators 可写视为安全；PowerShell 缺失显式降级不静默）＋capability 在位态＋限流档位。审计面：server stdout `[revoke]` 一行（含 by=操作者，拒绝也留痕）。当值/池占用清场不在此面——身份死后既有桥探活（sessionNotFound→自动挂印）闭环自然收。
4. **总线端口（默认 :17341）只许本机回环使用**。不要暴露到局域网/公网；暴露＝任何能拿到 token 文件的本地进程都可操作台账，且 `/bootstrap` 可被任意回环请求铸造身份（不想要此开口可 `bootstrap_enabled: false`，或反代/防火墙层拦）。
5. **台账（events.jsonl）与当值表是明文 JSONL/JSON**——任务 intent/payload 会包含工作内容摘要，敏感项目自行评估落盘面；payload>512B 会外置成 `events/<id>.json` 同目录明文。
6. **挂印/热插拔清单等自动写表的组件**遵循「看不懂的不动手」（名单不可读即阻断），但写入面本身无权限模型——本机目录权限即权限边界。
7. **多机多人（跨机 token 分发/轮换）在设计档为触发制未实现**；在此之前，本工具按「单机单用户」假设运行。

## 负责任使用

- 只在你控制的本机上运行 server 与各宿主插件；
- 多人共用一台机器＝互相信任前提，agent_id 可被冒用；
- 发现安全问题请走 GitHub 私密安全通告（仓库页 Security Advisories → Report a vulnerability），**勿走公开 issue**（公开后漏洞即是攻击面）；涉及未实现的路线图项（真 token）可先开 issue 讨论再动手。
