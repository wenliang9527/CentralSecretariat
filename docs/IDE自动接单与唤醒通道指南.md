# IDE 自动接单与唤醒通道指南（各 IDE 怎么被总线「叫醒」和「投递」）

> **面向谁**：已按《[IDE接入指南-新用户快速上手](IDE接入指南-新用户快速上手.md)》接好 MCP 的用户，想让 IDE **无人值守自动接单**、或把**任务结果推给某个桌面 agent** 的人。
> **分工**：接入（铸身份＋MCP 配置）→ 接入指南；日常操作（委派/认领/点卯）→《[总线使用指南-框架与流程图-v1](总线使用指南-框架与流程图-v1.md)》；本卷只管**唤醒与投递通道**。
> 所有 `<SERVER>` 占位＝本仓库 `server/` 目录绝对路径；`~/.agent-bus`＝总线 home（身份/席位/台账所在）。本指南全部通道在 **Windows 11 实测**；macOS/Linux 原理相同、命令细节未实测。

## §0 三种形态与选型

| 形态 | 原理 | 搭建成本 | 适用 |
|---|---|---|---|
| **纯拉** | agent 每轮主动 `bus_status`（靠 AGENTS.md 心跳纪律） | **零**（接入即有） | 起步必选；人盯着会话时够用 |
| **值守器 bus-watch** | 后台进程轮询台账，命中新任务/回报 → 按席位表投到各 IDE | 低（改一张席位表＋一条常驻命令） | 多 IDE 同时在线、要「叫醒」不活跃会话 |
| **宿主原生直投** | 用 IDE 自己的注入面/CLI 把 cue 直接写进会话 | 中（逐 IDE 各一条命令链） | 不想跑常驻进程、或该 IDE 无值守出口时 |

三者可叠加：纯拉是地基；值守器与原生直投都在做同一件事——**把「新任务到了」这个事实送进会话**，会话醒来后调 `bus_status`/`bus_claim` 消费。

## §0.1 插件安装向导

```bash
# DSH 桥（先 dry-run；--yes 才写 profile 并安装依赖）
node tools/install-host-plugin.mjs --host dsh --plugin bridge \
  --workspace <项目根> --agent <dsh-agent-id> --session <dsh-session-id> --dry-run

# DSH 只读面板
node tools/install-host-plugin.mjs --host dsh --plugin panel --dry-run

# zcode 面板（走宿主 marketplace CLI）
node tools/install-host-plugin.mjs --host zcode --plugin panel --dry-run
```

- 安装器默认只打印计划；`--yes` 才写入并备份。
- DSH bridge 首次安装固定 `dryRun:true`，确认日志投递形态后再改 live。
- 未知宿主版本不猜写；以各宿主官方入口为准。

## §1 纯拉形态（零搭建，所有 MCP IDE 通用）

1. 把 `server/templates/AGENTS-fragment.md` 的标记段抄进项目 `AGENTS.md`（接入指南 §3）——核心一条：**回复用户前若本轮没调过总线工具，先调一次 `bus_status`**。
2. （可选）把 `skills/agent-bus/` 放进 `~/.agents/skills/`——Kimi/MiMo/MiniMax/Codex 自动扫描，技能正文教 agent 委派/认领/点卯全套礼仪。
3. 验证：新会话说句无关的话（如「你好」），回复前出现 `bus_status` 调用即通。

局限：agent 空闲时没人叫它——新任务要等你（或任何一次总线工具调用）才被看到。补法见下两节。

## §2 值守器 bus-watch（通用自动投递，五 IDE 实证）

`tools/bus-watch.mjs`：单进程多席值守。每轮＝读台账增量 → 逐席「**发现会话**（该 IDE 在本项目有没有活的会话）→ **投递**（把 cue 送进那个会话）」→ touch 心跳文件。席级异常隔离，一席坏不打断他席。

**定制席位表**：编辑 `tools/bus-watch.mjs` 顶部 `SEATS` 常量，每席一行：

```js
{ agent: "<你的agent_id>", kind: "<出口名>", ws: null, timeoutMs: 60_000,
  discover: discoverXxx,   // 该 IDE 在本项目有没有活会话（返回 session id 或 throw）
  deliver: deliverXxx },   // 把 cue 投进去（§3 的通道就是现成实现）
```

内置五出口（本项目实证）：`kimi`（duty.json 会话条目×桥注入）、`codex`（rollout 发现×`codex queue`）、`opencode`（桌面端 api×prompt 注入）、`mcode`（池占用门卫×sidecar HTTP）、`mimo`（池占用门卫×agent-gateway）。**新 IDE＝加一行＋照 §3 写一个 deliver 函数**。池席发现用 `discoverPoolSeat`（读 `~/.agent-bus/pools/` 占用表，与宿主无关）。

**启动与保活**：

```sh
node tools/bus-watch.mjs --dry                        # 演练：打印将投的 cue，不真投
node tools/bus-watch.mjs --only <agent_id1>,<agent_id2>   # 单轮实投（只跑指定席）
node tools/bus-watch.mjs --watch --interval-sec 60    # 常驻（默认 60s/轮，最低 15s）
node tools/watch-guard.mjs install                   # 保活：注册计划任务每 5 分钟拉起（无需管理员；动作包 VBS 隐藏壳不弹窗。无参＝单次判定，即调度器拉起形态）
```

- 心跳文件 `~/.agent-bus/hook-state/bus-watch.heartbeat`——mtime 即活性，巡检看一眼。
- 投递细节全落 `~/.agent-bus/hook-state/debug.log`；游标错乱用 `--reset-cursor` 重放。
- **新工作区接入时机**：游标首装会「吞存量」——接入时刻前已 created 的定向单只以 pending 形态补投一次，之后增量从台账尾部起算。新 ws 接入选在台账空窗最稳（t-0334 实弹语义，2026-11-28）。
- 已知边界：ZCode 退出可能连带杀掉 detached 常驻进程（无自动复活路径）——**重开 IDE 后先看 heartbeat 的 mtime**。

## §3 宿主原生通道（逐 IDE 直投，免值守器）

### 3.1 OpenCode 桌面端（v2 CLI `api` 子命令）

```sh
opencode api GET /api/session          # 全量会话
opencode api GET /api/project          # 会话→项目目录映射（交叉匹配你的工作区）
opencode api POST /api/session/<会话id>/prompt -d '{"text":"<cue>"}'
```

坑：**两套 CLI 两套存储**（npm 装的与桌面端内置互不可见——用桌面端那份）；Git Bash 下路径会被 MSYS 转换（MSYS_NO_PATHCONV=1）；鉴权由 `api` 子命令自带；路径必须带 `/api` 前缀（不带会回 HTML）。

### 3.2 MiniMax Code 桌面端（诊断 sidecar HTTP）

普通启动无任何本地接口。**带三个环境变量启动桌面端**即开启诊断 sidecar：

```
MAVIS_ELECTRON_ENABLE_DIAGNOSTIC_SIDECAR=1
DIAGNOSTIC_MANIFEST=<可写路径>/mcode-sidecar-manifest.json   # 进程把 {port,...} 写进这个文件
DIAGNOSTIC_PORT=0                                            # 随机端口
```

然后读 manifest 里的 port，走**本机回环、无 token** 的渲染层同构 API：

```sh
GET  http://127.0.0.1:<port>/minimax-desktop/api/v1/session/search    # 会话列表（workspace_dir 过滤你的项目）
POST http://127.0.0.1:<port>/minimax-desktop/api/v1/session/<会话id>/message   # body: {"content":"<cue>"}
```

桌面端退出时 manifest 自动清理＝进程不在的自然判据。注意：普通（无环境变量）启动的桌面端**没有**这个口子。

### 3.3 Xiaomi MiMo（agent-gateway，官方跨 agent 一等能力）

MiMo 桌面端自带本机网关：`%APPDATA%/Xiaomi MiMo/agent-gateway.json`＝`{port, token, pid}`（pid 做活性校验防 stale）。**应用重启后 port/token 会变——每次使用前重读 manifest**。

```sh
POST http://127.0.0.1:<port>/v1/talk      # 注入 cue，会话真跑一轮
     headers: Authorization: Bearer <token>
     body: {"contact_id":"<会话id>", "message":"<cue>", "mode":"async", "cwd":"<工作区>"}
     # mode=sync 等最终回复（~120s）；async 立返 request_id，用 /v1/reply 查
POST /v1/contacts                          # 列可投会话（标题+id）
POST /v1/reply   {"request_id":"…"}        # 查 async 结果（状态 queued/running/replied/…）
```

- **网关缺失排查**：`agent-gateway.json` 不存在时，先到设置 → 实验室功能确认「会话互呼」「允许本机其它 agent 接入」已开（本项目实测为默认开启；不同版本安装态可能不同）。
- **目标会话**：`contact_id` 精确路由；不写则发到**默认会话**。默认会话设置位置：**设置 → 实验室功能 → 默认会话**（下拉选一个；不指定时，没写目标的呼叫和上报事件都会被拒绝）。同页两个相关开关：**会话互呼**（会话互叫/呼本机外部 agent）、**允许本机其它 agent 接入**（本机 Claude Code/Codex/Cursor 经 MCP 呼叫桌面会话）。
- 官方 MCP 套件（`mimo-agent-gateway.cmd`）提供 `talk_to_session`/`report_event`/`get_session_reply` 三工具，可直接挂进你的 agent。

### 3.4 Codex CLI（`queue` 队列）

```sh
codex queue --thread <thread_id> --message "<cue>" --resume
```

thread 发现：扫 `~/.codex/sessions/` 最近的 rollout 文件，头行 `session_meta.cwd` 匹配你的工作区。`--resume` 让 daemon 拉起该会话消费消息；无 writer 的 thread 也由 `--resume` 兜住。注意 Windows 下 spawn 直接调 `codex` 可能 ENOENT（npm shim 是 .cmd），用 `node <全局node_modules>/@openai/codex/bin/codex.js` 或完整 shell 路径。

### 3.5 其它 IDE

无原生注入面的 IDE（如 Kimi Code 等）：用 §2 值守器，或检查你的 IDE 是否有同类「外部注入/队列」能力后照 §3 自写 deliver 出口。本项目内部的 Kimi 通道依赖 DSH 宿主桥插件，属内部部署形态，不对外要求。

## §4 反向报事：把任务结果推给 MiMo（bus → 桌面 agent）

`tools/mimo-report.mjs`：把事件（任务完成/失败/阻塞、审未过、需要裁决）推给 MiMo 的默认会话，由它路由或提醒你。

```sh
node tools/mimo-report.mjs --source cs-bus --type task.done --subject <任务号> \
  --summary "一句话说清发生了什么" [--link <回执文件绝对路径>]
```

- 前置：**默认会话已设**（§3.3 的设置路径）；`--type` 惯例点分小写（`task.done`/`review.failed`）。
- 幂等：10 分钟内同 `source+type+subject` 重复报事自动合并（回执带 `"merged":true`），不重复打扰。
- 退出码：0 送达｜2 Mimo 未开/manifest stale｜3 网关拒绝（如默认会话未设）｜4 参数缺。
- 回执样例：`{"ok":true,"event_id":"ev_…","delivered_to":{"contact_id":"ses_…","title":"…"}}`。
- 事件账本：默认会话里可用 report-event 账本工具查「什么事件来了、怎么处置的」。

## §5 通道对照表＋验证

| IDE | 自动接单通道 | 搭建 | 备注 |
|---|---|---|---|
| OpenCode | 桌面端 `api` prompt 注入 | 低 | 两套 CLI 坑（§3.1） |
| MiniMax Code | 诊断 sidecar HTTP | 中（三环境变量重启） | 普通启动无口子（§3.2） |
| Xiaomi MiMo | agent-gateway `/v1/talk` | **低（默认即开）** | 应用重启 port/token 变（§3.3） |
| Codex | `codex queue --resume` | 低 | Windows spawn 路径坑（§3.4） |
| Kimi Code 等 | 值守器（§2）或自写出口 | 中 | 无原生注入面 |
| 任意 MCP IDE | 纯拉（§1） | 零 | 起步形态 |

**验证通道**：`node tools/canary-wake.mjs --ws <工作区> --live --from <你的agent_id> --to <受方agent_id>`——投一张自清靶单，观测「送达→认领→取消」全链后自动清理。判读口径：受方正 busy 于别的单时「已送达但未认领」属正常（busy 期不抢新单是设计内），先查受方在飞单再判通道死活。

## §6 排障速查

| 症状 | 处置 |
|---|---|
| 值守器「找不到 xxx 的会话条目」 | 该 IDE 没在本项目开过会话/没点卯——先人工在会话里 `bus_checkin`（池席）或让 agent 调一次 `bus_status` |
| mimo 报事「No default session is set」 | 默认会话未设（§3.3：设置 → 实验室功能 → 默认会话） |
| mimo 报事 HTTP 非 200 | 应用重启过——重读 `agent-gateway.json`（port/token 每次启动都变） |
| mcode 会话列表为空 | 桌面端没带三个环境变量重启（§3.2）——普通启动没有 sidecar |
| opencode 投递回 HTML | 路径少了 `/api` 前缀（§3.1） |
| codex 投递 ENOENT | spawn 直接调 `codex` 在 Windows 解析不到 .cmd（§3.4） |
| 值守器静默死 | 看 heartbeat mtime；用 watch-guard 保活（§2） |

---
维护者向的通道考据史、内部单号与本机实例数据见《IDE接入实录-九IDE形状与流程（内部引用，不随开源快照）》。
