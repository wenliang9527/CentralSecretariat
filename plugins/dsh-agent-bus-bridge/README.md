# dsh-agent-bus-bridge

> agent-bus（CentralSecretariat 多 IDE 协作总线）→ DSH 常驻会话的**叫醒桥**。
> 进程外轮询台账（**零 token**），发现派给本机 agent 的 `task.created` 时，往常驻会话投一句**触发词**；
> 任务正文一律由会话自己用 `bus_status` 拉——桥不搬运内容，无双源真相。

- 需求单：总线桥插件-需求单-v1.md（内部过程卷，不随开源快照）（v1）
- 反核报告：总线桥插件-outline-v1.md（内部过程卷，不随开源快照）（三待决点的盘上事实）
- 验收记录：总线桥插件-验收记录-v1.md（内部过程卷，不随开源快照）

## 一句话架构

```
zcode ──bus_delegate──▶ <busDir>/events.jsonl
                              │  轮询（默认 30s，进程外，零 token）
                              ▼
                    桥：筛 payload.to === agentId 的 task.created
                              │  resolveAgent → 探句柄 → 忙则待补投
                              ▼
         宿主自有入口 sessionController.prompt(request)   ← 桥不手搓消息
                              │  source 由宿主铸造 {kind:'user', rpcId}
                              ▼
                    会话：自带 bus MCP 工具走 claim→progress→complete
```

> **0.1.0 的真 bug**：旧版手搓 `agent.followup({... source:{kind:'plugin'}})`,被宿主 format v4 拒绝
> （`app.asar`：`value.kind === 'plugin'` 直接 throw）。实测后果是 `inbox.splice` 当场抛
> SessionFormatError → **那一轮失败，消息从未落盘**（UI 显示「处理失败 / 本轮运行失败」）。
> v0.2.0 起改为走宿主自有 `prompt` 入口，桥一个 `source` 字段都不碰。
>
> ~~曾判定「会冻进会话历史 → 会话永久报废（毒丸）」~~ —— **该判断已被用户实测推翻**：
> 旧会话 823 条消息逐条校验 `source.kind` 非法 0 条、桥消息 0 命中、末轮正常 `completed`、
> 事后仍可正常对话。误判源于把 `frozenMessages`（所有 Agent 句柄都有的常规字段）当成污染证据。
> 结论修正：**坏 source 只杀当轮，不污染历史**；但「不手搓消息」的修复依然必要。

## 配置（profile 的 `cordis.patch.yml` 一行 insert）

```yaml
- insert:
    - id: wenliang9527-agent-bus-bridge
      name: '@wenliang9527/dsh-agent-bus-bridge'
      config:
        busDirs:
          - '<repo 根>/.agent-bus'
        agentId: 'dsh-demo'
        sessionId: 'session-xxxxxxxx-...'
```

| 字段 | 必填 | 默认 | 说明 |
|---|---|---|---|
| `busDirs` | ✅ | — | 要盯的台账清单（数组）。字符串项＝**`.agent-bus` 目录本身**；要传工作区根用对象 `{ workspaceRoot, name? }` |
| `busDir` / `workspaceRoot` | | — | **v0.3 旧写法，仍收**（向后兼容）；`workspaceRoot` 会推出其下 `.agent-bus` |
| `agentId` | ✅ | — | 本机 dsh 在总线名册里的 agent_id |
| `sessionId` | ✅ | — | 要叫醒的常驻会话 id（`$env:DSH_SESSION_ID` 可查当前会话） |
| `stateDir` | | `<DSH_HOME>/agent-bus-bridge` | 状态与日志目录（`state.json` / `bridge.log`） |
| `intervalMs` | | `30000` | 轮询间隔，夹在 `5000..3600000` |
| `maxBytesPerCycle` | | `8388608` | 单轮**每本账**最多读多少字节 |
| `maxInjectPerCycle` | | `1` | 单轮最多投几条，夹在 `1..10` |
| `dryRun` | | `false` | 只筛不投（首次接入/排障用） |
| `skipBacklogOnFirstRun` | | `true` | 首跑（含**新加的账**）只养水位不补投历史（装桥那刻台账里的旧任务多半已终态） |
| `triggerTemplate` | | 见 `src/config.js` | 触发词，占位 `{workspace}` `{workspaceRoot}` `{seq}` `{taskId}` |
| `mergedTriggerTemplate` | | 见 `src/config.js` | **合并**触发词（v1.1 B），另加占位 `{n}` `{seqFrom}` `{seqTo}` `{taskIds}` |
| `promptMode` | | `queue` | 投递走宿主 prompt 入口的模式：`queue`=排下一轮，`steer`=插入当前步之后 |
| `routeMode` | | `on-duty` | 投递路由来源：`on-duty`＝先读当值表（空表回落 config）；`config`＝只用 `sessionId` |
| `onDutyPath` | | `<AGENT_BUS_HOME>/on-duty.json` | 当值表路径。**全局文件、非 per-workspace** |
| `idleSweep` | | `true` | 桥侧自动挂印（上朝制 P-b）：tick 顺手判失位当值条目移 superseded。判据矩阵见 `src/idle.js` 文件头 |
| `idleThresholdMs` | | `21600000`（6h） | `bridge_seen_at` 心跳超阈值即挂印；下限 60000 |
| `kimiEnabled` | | `false` | **kimi 通道（v0.9 推启动）**：`payload.to` 命中 `kimiAgentId` 的候选直投 kimi desktop 内嵌 server（`POST /api/v1/sessions/{sid}/prompts`，推启动开轮）；服务不在 → 回落 kimi 侧 hook 唤醒环，不丢单。详见《总线唤醒-kimi推启动-需求单-v1》 |
| `kimiAgentId` | | `kimi-demo` | kimi 通道的委派对象：bus.ts 解析后的 **agent_id**（非封号；看台账 `task.created` 行 `payload.to` 实际值） |
| `kimiHome` | | `~/.kimi-code` | instances 判活与 server.token 所在；token 只读 `<kimiHome>/server.token`（路径白名单、日志零落盘——敏感门已由常政 2026-11-18 授权）。通道判别＝session_id 形状：dsh `session-` 连字符走既有通道，kimi `session_` 下划线走 kimi 通道，各自 workspace 匹配互不回落 |
| `zcodeEnabled` | | `false` | **zcode 通道（v1.0 Z2 推启动）**：`payload.to` 命中 `zcodeAgentId` 的候选 spawn `node <zcodeCliPath> --resume <sid> --prompt "<触发词>" --mode yolo --json` 推启动 zcode 会话开轮。通道判别＝`sess_` 形状（与 dsh `session-`、kimi `session_` **三者互斥**）。详见《总线唤醒-zcode推启动-需求单-v1》/《实现说明-桥Z2通道-zcode推启动-t0086》 |
| `zcodeAgentId` | | `zc-demo` | zcode 通道的委派对象：bus.ts 解析后的 **agent_id**（非封号） |
| `zcodeCliPath` | | — | zcode CLI 入口绝对路径（桌面版无 PATH shim；本机 `<Zcode 安装目录>/resources/glm/zcode.cjs`）。**开启时必填**，缺＝启动失败 |
| `zcodeNodePath` | | `node` | 拉起 CLI 的 node 可执行；异常环境可配绝对路径 |
| `zcodeEnv` | | — | **开启时必填**。spawn 附加环境变量，须含两枚 provider 配置路径：`ZCODE_BUILTIN_PROVIDER_CONFIG_FILE`、`ZCODE_PERSONAL_PROVIDER_CONFIG_FILE`。缺任一 → CLI 带 `--prompt` 时在定位 Built-in Provider Config 阶段 exit 1 必败（而 `--version` 不走该分支，**用它验活必假绿**）。取值见 `cordis.patch.yml` 注释 |
| `zcodeCwd` | | — | spawn 时 cwd；缺省＝桥自身 cwd。一般应配成目标工作区，免得 CLI 在桥的工作目录上解析会话索引 |
| `selfTestOnMount` | | `true` | 挂载时在**一次性探针会话**上验投递形状＋唤醒，验完立刻 cancel（见下） |
| `selfTestWaitTurnMs` | | `8000` | 自检等 `turn/start` 的上限；`0`＝只验消息形状不等开轮 |

**配置错误 = 启动失败**（`apply` 直接抛错并在日志里列明缺哪项），不静默挂一个不工作的桥。

## v0.4 多工作区台账

一句话：**桥从「盯一本账」变成「盯 N 本账，但只叫醒一个会话」**。

- 多台账 → **单会话**（提案 §3 方案 A）：所有账的触发词都投给同一个常驻会话，
  靠触发词里的 `workspace_root` 让会话知道该查哪本账，**不为此另开 dsh 会话**；
- 触发词形如 `[总线桥][<工作区名>] … bus_status（workspace_root=<路径>）…`；
- `state.json` schema 升 **2**：水位按账分开存 `offsets: {<ledgerKey>: {offset, tail, lastSeq}}`。
  **`lastSeq` 也必须分账**——seq 空间是每套总线 home 一个，共用全局 `lastSeq` 会让 seq 小的
  那本账永久判陈旧、永远叫不醒；
- **v1 → v2 自动升级，保守跳过，不做迁移脚本**：旧水位无法确定归属哪本账 → 不继承，
  各账按「首跑只养水位不补投」处理；`injected`/`pending` 保留。
  口径同 v0.2.0 的 BOM 坑：**宁可不投历史，不可重投历史**；
- 新加的账（state 里没有它的水位）同样按「首跑跳过补投」处理并留诊断；
- **同账 N≥2 条才合并，跨账绝不合并**（一条触发词只能指向一本账，合并会让会话查错账）。

> ⚠ 接口易错点：`busDirs` 里的**字符串项按 `busDir` 解释**（指向 `.agent-bus` 目录本身）。
> 要传工作区根必须用对象形态 `{ workspaceRoot }`，否则桥会去 `<root>/events.jsonl` 找不到台账。

## v1.2 busDirs 热插拔＋池占用探活＋心跳重放区分（2026-11-21 尾款批，御批「准」）

三件增量（详见 占用探活与busDirs热插拔拟案-v1.md（内部过程卷，不随开源快照））：

**① busDirs 热插拔**——在桥状态目录（`<DSH_HOME>/agent-bus-bridge/`）放一个可选清单 `busDirs.json`，每轮 tick 生效，**免重启 DSH**（建军 SOP ④ 从「改 cordis.patch.yml＋重启」降为「写清单，≤1 轮询周期生效」）：

```json
{ "ledgers": ["D:/proj-a/.agent-bus", { "workspaceRoot": "D:/proj-b", "name": "项目乙" }] }
```

- 条目形状与 `config.busDirs` 完全同形（归一化同源）；**清单存在且合法 → 盯防面以清单为准**（权威切换，非叠加）；
- 清单不存在 → 照旧只用 cordis config（存量部署零迁移）；损坏/不是列表/零有效账 → **保留现盯防面**＋报警一行（指纹去重，修好换内容才会再报）；
- 拔下的账同时清桥内水位（重挂＝新账语义，历史不补投）；pending 行保留（重挂后照常补投清洗）；
- **不自动扩面**：盯防面＝常政显式意志（上朝制 §2.5），清单就是那个意志的载体。

**② 池占用探活（#4）**——池心跳轮顺手逐占用条目探活（仅 DSH `session-*` 形状；`sess_*` 豁免），**确凿死亡（not-found）→ `池·<工作区>·<席>` 占用报警**（与工作区级陈旧报警并存，互补不互斥）。**只报不清场**：占用的清理出口仍是接印方 `bus_checkout`（§6.6 桥不自动挂池原样保留）。

**③ 心跳重放区分（#6）**——桥重挂/切段 reset 时的全量重读不再刷新 `bridge_seen_at`（历史事件≠活跃证据；重挂洗白心跳＝「越重启越不休眠」病复发）。正常增量路径行为零变化。

## v0.5 投递路由接当值表（P1 当值制）

一句话：**桥叫醒谁，从「config 写死一个 sessionId」变成「先看当值表」**。

读 `~/.agent-bus/on-duty.json`（全局文件，非 per-workspace），两级规则：

| 当值表状态 | 行为 |
|---|---|
| **无任何条目**（空表／全挂印） | 回落 `config.sessionId`，**留痕**「on-duty 无条目，回落 config」。这是常态不是异常 |
| **有条目且 `session_id` 合法** | 投该条目的 `session_id` |
| **有条目但 `session_id` 缺失/形状不合法** | **跳过，绝不回落**；候选进 pending **不丢**；留诊断 |

**为什么「不可路由」要跳过而不是回落**：回落看起来更稳，实际最坏——当值表存在的意义就是
「告诉桥该投谁」，一条脏记录回落 config 会让投递悄悄打到**上一个**会话，那个会话可能已挂印、
已换人、甚至已接别人的印。它收到触发词后去 `bus_status`，会看到一堆不属于它的活，甚至抢走别人的任务。
**静默投错 = 制造幽灵当值。**

- 每 tick 解**一次**路由（全局表），30s 轮询延迟是设计内的——点卯后**≤1 个轮询周期**生效；
- 桥**只做形状校验，不校验席位是否在编制内**（那是 `seats.json` V0–V10 的职责）；
- `routeMode: 'config'` 可完全关掉当值路由，回到旧行为。

## v1.1 两条增强（省 token，架构零改动）

### 条款 A · 补投前 re-validate

dsh 忙的这半小时里，任务可能已被别人认领——等 idle 再补投 = 烧一轮 token 换一句「无待办」。

桥每 tick 本就解析台账增量，顺带维护 `task_id → 最新终态` 内存表（**不额外读文件**）；
补投前查表，命中 `task.claimed` / `task.completed` / `task.cancelled` / `task.failed` 任一
→ **丢弃补投**并留诊断。同一检查也用于新候选（created 后紧跟 claimed 的快任务）。

表在 `runtime.taskStatus`、**刻意不落盘**：桥重启即清空，最坏退化成「照旧补投」，不会更糟。
乱序保护：只接受更靠后的终态，重读全量不会把状态退回。

日志样例：
```
[agent-bus-bridge] 补投丢弃 task=t-0008：该任务已 task.completed（依据 seq=43，补投 seq=37）——补投已无意义
```

### 条款 B · 同批合并触发词

触发词的语义只是「去查总线」——dsh 醒一次 `bus_status` 就能看到全部待办，第 2..N 条纯冗余。

同一 tick 的待补投 **N≥2 条合并为一条**：

```
[总线桥] 台账有 3 条新事件（seq=901..903，task_id=t-A、t-B、t-C）。请调用 bus_status 查看；……
```

- task_id 最多列 5 个，超出写「等 N 条」；**只报 seq 与 id，不搬 payload 内容**（§4.2 不变）；
- 合并成功后**整批出队并全部记 `injected`**（否则下一 tick 会重投）；
- **单条（N=1）维持原模板一字不变**；
- `maxInjectPerCycle` 保留，但含义变为「每 tick 至多 1 次注入」（合并后天然满足）。

## 真机自检（0.1.0 单测全绿、真机却当轮失败换来的）

挂载时桥会 `create` 一个**一次性探针会话**，在上面走一遍完整 `prompt` 入口，然后：
1. 读探针会话事件，确认桥那条消息的 `source.kind` 合法（实测落盘形态是
   `agent/inbox/spliced.data.inserted[]`，不是 `user/message`——桥投完立刻 cancel，消息还没被消费）；
2. 确认宿主真的开了新轮（`turn/start` 出现）；
3. 立刻 `cancel`（`turn/start` 在模型调用之前落盘，所以几乎不烧 token）。

日志两行即结论，例：
```
自检结果：accepted=true turned=true cancelled=true session=session-xxx source.kind=user 合法=true → 绿
```
**红就是真机投递也会失败**，先查这条，别急着骂总线。

## 判定口径（这是本插件唯一容易做错的地方）

| 事实 | 说明 |
|---|---|
| `task.created` 行顶层 `agent_id` 是**创建方** | 拿它判「派给谁」必错 |
| 委派对象在 `payload.to` | 值已解析成 agent_id（bus.ts 落盘时写入） |
| `payload` > 512B **外置**成 `events/<event_id>.json`，行内只剩 `payload_ref` | 不解析外置就等于丢掉所有大任务单（长 intent 几乎必超 512B） |
| payload 取不到时 → `unresolved` | 只报告、不投、不猜 |

## 水位与去重（三条一起才不漏不重）

1. **字节 offset**：只推进到最后一个换行处，残行下次补全再读；
2. **尾部指纹**：offset 处内容换了一批（切段后新段恰好更大）也能识别，自动归零重读；
3. **seq 水位 + task_id 已投集合**：重读全量/切段后的兜底去重。

## 硬约束（对应需求单 §4）

1. **不改 server 源码**：本包只读 `.agent-bus/`，不接触总线 server / MCP 协议；
2. **只投触发词**：默认触发词只带 `seq` 与 `task_id`，不解析、不转述 payload 正文；
3. **不重启宿主**：桥活在 DSH 进程内，任何路径都不重启宿主；
4. **忙不投**：`status !== 'idle'` 或 `inbox` 有pending → 本轮不投，转「待补投」，下轮会话闲了再补（宁延勿抢）；
5. **句柄全探形**：`resolveAgent` 返回形状、`followup` 是否函数、`status`/`inbox` 是否存在，全部先探后调；
   不合规时抛带 `own=[...] proto=[...]` 的诊断，不留一句没用的 `not a function`；
6. **面板零影响**：本包无 client 半区、不注册工具、不注入 prompt、不碰 `webServer`，
   与 `@wenliang9527/dsh-agent-bus-panel` 无共享代码。

## 宿主协议依据（本机实测，非推断）

| 事实 | 出处 |
|---|---|
| `sessionController.resolveAgent(sessionId)` → `{agent}` \| `{error:{code,...}}`（**不抛**），冷会话自动 resume | Host Inspect `Service/sessionController` |
| **投递入口用 `sessionController.prompt(request, signal)`**：宿主在内部铸造 source 并 `agent.followup(msg)` | `app.asar` `session-controller`：`const source = {kind: content.length===0?'retry':'user', rpcId: request.requestId, ...}; return this.commands.prompt(request, source)` |
| `SessionPromptRequest = {requestId, sessionId, mode:'queue'\|'steer', content, clientTimeZone?}` | Host Inspect `sessionController/prompt` |
| format v4 拒绝 `source.kind === 'plugin'`（只杀当轮，不污染历史） | `app.asar` `lib/types/message-sources.js`：`... || value["kind"] === "plugin") throw new SessionFormatError("format v4 message requires a producer-owned source kind")` |
| 合法 source kind 举例：`user` / `retry` / `tool` / `model` / `system-prompt` / `cordis-host-runner` / `plugin:<pkg>`（V3 迁移产物） | `MessageSourceMap`（Host Inspect `dsh-llm` 类型） |
| `agent.followup(msg)` = `send(msg,'next-turn',true)` → `inbox.splice` + `wakeDriver()`；`inject` 不唤醒 | `app.asar` `agent-loop` runtime：`followup(input){ this.send(input,"next-turn",true) }` |
| `AgentStatus` 只有 `'idle' \| 'running'`（**没有 'busy'**） | 同上：`get status(){ return this.phase.kind==='idle' \|\| this.phase.kind==='maintenance' ? 'idle' : 'running' }` |

> 结论：**不要手搓 UserMessage**。宿主自有入口已经把「合法 source + wakeDriver」都做对了，
> 手搓只会在 format v4 上撞墙，并把会话历史污染成粪坑。

## 排障

- 看 `<stateDir>/bridge.log`：每次挂载、每轮有料 tick、每笔投递/失败都留痕（JSON 行）；
- **先看自检两行**：`accepted=true turned=true source.kind=user` = 链路通；红则先修它，与总线无关；
- **插件行显示 `inactive` 且 `bridge.log` 一行都没有 → 先查 `package.json` 有没有 UTF-8 BOM**。
  带 BOM 会让 Node 的 package-scope 解析报 `ERR_INVALID_PACKAGE_CONFIG`，Cordis loader 的
  `import()` 因此拿不到模块，宿主**静默**留在 `inactive`（不报错、不调 apply）。
  检查：`node -e "const b=require('fs').readFileSync('package.json');console.log(b[0],b[1],b[2])"`
  —— 正常应是 `123 10 32`（`{\n `），若前三个是 `239 187 191` 就是 BOM；
- **`state.json` 也别带 BOM**：`loadState` 现在会剥 BOM 兜底，但外部工具改写时请用无 BOM 写入
  （PowerShell 5.1 的 `-Encoding UTF8` **会**带 BOM，用 `[IO.File]::WriteAllText(..., UTF8Encoding($false))`）；
  否则旧版会回落空态 → 水位归零 → 历史任务全被重投一遍；
- 首次接入先 `dryRun: true`：日志里会看到筛出的候选与 `deferred: [{reason:'dry-run'}]`，确认口径后再转 live；
- `resolveAgent` 报 `session/not-found` → `sessionId` 填错或会话已归档；
- 一直 `deferred: still-busy` → 目标会话确实在忙；桥不会抢（硬约束 §4.4）；
- 桥的 state 是**进程内内存态**：手改 `state.json` 必须先 `plugin_manager set_plugin enabled=false` 停桥，
  否则下一轮 tick 会用内存态把你改的覆盖回去。

## 明确不做（v1）

- 不做反向（zcode 侧已有常驻轮询）；
- 不监听一轮结束、不做超时截断标注（fire-and-forget 的代价，可接受）；
- 不做房间制/多 Bot 编排（DSHBOT 的领域）；
- 不提供 HTTP 通知端点（若 30s 延迟将来不可接受，v2 再议）。

## 测试

```bash
node --test test/config.test.mjs test/scan.test.mjs test/filter.test.mjs \
           test/state.test.mjs test/bridge.test.mjs test/tick.test.mjs \
           test/firstrun.test.mjs test/probehandle.test.mjs test/selftest.test.mjs \
           test/dryrun-flush.test.mjs test/index.test.mjs test/v11.test.mjs
```
95 项，无 DSH 环境可跑；`index.test.mjs` 用假 cordis ctx + 假会话句柄验真挂载、真 IO、真状态落盘。
`selftest.test.mjs` 覆盖真机自检的各条判红路径（含「消息合法但没开轮」= 0.1.0 那半个 bug 的回归）。
`v11.test.mjs` 覆盖 v1.1 两条款：条款 A 7 项（终态表乱序保护 / 跨 tick 保留 / 快任务 / 不过度丢弃）、
条款 B 4 项（合并 / 超 5 个截断 / 单条回归 / busy 保留）、A+B 组合 2 项。

干跑（真台账 + 桩会话，零副作用）：
```bash
node ../../tools/e2e-bridge-dryrun.mjs --ws . --agent dsh-demo --session session-dryrun
```
