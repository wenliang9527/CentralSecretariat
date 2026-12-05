# CHANGELOG

## 1.2.1 — 2026-12-04

**tick.js 拆分**（外审批拆分件②，常政旨「4567 排产」；右相自营——御史/池章京甲会话死位改派，立项卷 立项-外审批大文件拆分四件-20261204.md（内部过程卷，不随开源快照））：1027→763 行（-26%），四件抽模块**字面搬运零行为变化**——
- `tick/busdirs.js`：ledgersOf＋busDirs 清单 diff（#5 热插拔全语义随迁）
- `tick/routes.js`：dsh/kimi/zcode 三通道路由解算＋runtime 指纹去重日志
- `tick/annotate.js`：P-s1 回报候选席位标注闭包
- `tick/deliver.js`：tryDeliver×3＋P-s3 委派方直达路由＋M5/B5 恢复跃迁（channelState 模块单例语义不变）

④⑤⑥ 通道投递体留守 tick.js（与共享局部 delivered/deferred/pending/预算紧耦合＝v1.12 限闸不拆）；R2 源码锚（normalizeWsKey 调用侧契约表达）留守面不受影响；桥 280/280 复跑绿。

## 1.2.0 — 2026-12-03

**失位闸个体化**（挂账立件：门面外部审查汇总卷 §七「失位闸架空」，御史实证 2026-12-02）。
一句话：**失位心跳双源定判——server 权威的个体业务事件时刻（principals.json `last_active_ms`）优先，旧账级 `bridge_seen_at` 回落**——修「账级心跳被同账他人活性架空」的粒度错位病。

- **病理**：`bridge_seen_at` 按**账**刷新（本工作区任何人产生 task.*/agent.* 事件就全员续命，tick.js businessLedgerKeys 账级判定）——高活性工作区里桥扫描批/值守器自己就在产事件 → 全席条目心跳同值 → 个体失位（御史实证：kimi-demo 台账最后活动 22h+ 而条目不清）永不超时＝判据架空。
- **数据源选择课**：刻意不吃 `last_seen_ms`（它刷在每次总线调用**含读操作**——canary `--live` 用他席 token 连 MCP 就把死会话刷活，每日值守巡检＝架空换宿主复发）。新键 `last_active_ms` 只随 **emit 落行**刷新（server bus.ts emit 挂点；bus_status 读操作不进事件流续不了命）＝御史修向「台账个体活动时间」的 server 权威投影。
- `src/idle.js`：`loadAgentSeen`（读 duty 同层 principals.json，BOM 剥除同款；缺失/损坏 → null **静默回落**账级判据＝行为不变）；`judgeDutyEntryCore` 判据③-a 个体源定判（**形状无关**，提前到形状豁免之前——判据②「整条豁免」的前提「账级心跳是唯一证据」被第二证据补齐，kimi/zcode 形状条目个体超时同样可达挂印；个体源不可用才维持②原语义 t-0025「无法验证≠验证失败」）；③-b' 账级回落（个体活跃时不再重复判账级，防「个体活跃却被他人续命的旧账级心跳误挂」倒挂）；册可读但查无此人/无业务活动记录＝异常态 alarm 留痕（指纹去重防噪）。探活 gate 同步：个体超时同样跳过探活（判据已定挂）。
- server 侧（主仓）：`store.ts` Principal＋`last_active_ms`（键语义注释：与 last_seen 分工——在场 vs 个体活动）；`bus.ts` emit 挂刷（actor 内存刷、落盘随既有 savePrincipals 节奏；system 合成事件册上查无此人天然跳过）。
- `test/idle.test.mjs` ＋11 例：③-a 主锚（账级心跳新鲜救不了）/反向（个体活跃推翻账级嫌疑）/边界/③-b 回落＋alarm/静默回落（册不可读＝旧行为）/②-a kimi 形状穿透（御史原景）＋反向/全局席降级（43h 原景）/loadAgentSeen（BOM/损坏/last_seen 不认——探针免疫锚）/sweep 级缺省自读端到端（探活零调用）。全套 **280/280**。
- **变异三发**：M1 去个体分支 → 个体三锚红；M2 账级优先抢挂 → 「个体活跃推翻账级」红；M3（server）去 emit 挂刷 → acc-54④ 红。server 369/369（acc-54④ 个体源锚新补）。
- 部署：server 改动经 `bus restart` 归一生效（code_hash 指纹闸）；桥码随 DSH 重启载新生效。存量 principals.json 无 last_active_ms 键＝渐进填充（各席首个业务事件后入册），填充前该席行为＝个体化之前。

## 1.1.0 — 2026-11-20

**全局编制席挂印豁免**（2026-11-20 御批「全局身份不需要自动挂印」）。
一句话：**seats.json resident:true 的席（现役＝右相/左相/御史）永不自动挂印**——心跳超时/探活死亡只降级为「打盹/失联」报警，条目保留、tag 继续有效、路由目标保留；失位出口＝本人 `bus_checkout`／常政明旨，机器不代行人事。

- **背景**：今晨 08:38 桥把在跑的左相会话判死挂印（心跳 6h 判据对「活但没活干」的误杀）。宰相制后全局三席是常设编制：机器判挂＝机器代行人事变更，且空窗期 L1-lead 复核静默无人、回岗 tag 失效被迫重新点卯——旧规则为「会话工位」时代设计，编制语义已变。
- `src/idle.js`：`loadGlobalSeats`（读 duty 同目录 seats.json，BOM 剥除同款；缺失/损坏 → null）；`judgeDutyEntry` 拆核心＋包装层（`globalSeat` 命中 → retire 降 keep＋报警，**原判理由保留在报警文本**，可观测）；`sweepOnDuty` 接名单（显式入参优先，缺省现读；**名单不可读 → 本轮阻断一切挂印**＋聚合报警一条——「看不懂的名单不挂印」同「看不懂的表不改」）。池席/访客条目照旧清扫（机制原立项动机——KEYuser 红点案——不变）。
- 名单按 `resident` 字段投影、**不硬编码席名**——批 0 教训（t-0115：V6 硬编码「参议」更名即断）。
- `test/idle.test.mjs` ＋6 例：judge 三判据映射（③心跳/①缺失/④NotFound）/sweep 名单命中（对照名单外访客照挂）/sweep 名单不可读阻断/loadGlobalSeats（BOM＋损坏）；存量 retire 用例显式传 `globalSeats: new Set()`；集成墓碑用例补 seats.json 夹具。全套 **239/239**；变异证（断开 sweep 接线 → sweep 级精确变红，还原复绿）。
- 部署：随 DSH 重启载新桥码生效（重启前旧码继续跑，全局席仍会在心跳超 6h 时被挂）。

## 1.0.0 — 2026-11-18

**zcode 通道（Z2 推启动）**（《总线唤醒-zcode推启动-需求单-v1》，常政 2026-11-18「准」御批）。
一句话：**payload.to 命中 zcodeAgentId 的候选，桥 spawn `node zcode.cjs --resume <sid> --prompt "<触发词>" --mode yolo --json` 推启动 zcode 会话开轮**——与 kimi 通道同构，介质从 HTTP POST 换成跨宿主进程派生（跨宿主 spawn 已获御批接受）。

- `src/zcode.js`（新，~330 行）：`isZcodeSessionId`（`sess_<uuid>` 形状，与 dsh `session-`、kimi `session_` **三者互斥**）、`resolveZcodeRoute`/`loadZcodeRoute`（duty＋池占用里 zcode 形状条目 workspace 匹配；无条目/不命中＝blocked 不投，**绝不回落 dsh/kimi**——红线③）、`buildZcodeArgs`、`classifyZcodeExit`（纯函数收尾分类：`Session not found`＝硬失败、信号终止＝瞬时、其余非零＝未认识硬失败）、`wakeZcode`（spawn＋宽限窗裁决：窗内退出按结果分诊／窗内仍在跑＝投递成立 spawned，迟到收尾只留痕）。
- **★ 勘定修正（假绿陷阱）**：`--version` 通**不等于**通道可用——它走不需要 provider 运行时的早退分支。真正 `--prompt` 时 bundle 按 entrypoint 上溯五级找 Built-in Provider Config，桌面安装下层级算错，**必 exit 1**。解法＝spawn 时注入两枚 env（缺任一都在 provider 层失败，实测矩阵见文档）：`ZCODE_BUILTIN_PROVIDER_CONFIG_FILE` / `ZCODE_PERSONAL_PROVIDER_CONFIG_FILE`。两枚均走 `config.zcodeEnv`，不硬编码；`zcodeEnabled=true` 而缺它们＝**启动即拒**（不静默跑一条每 30s 必败的通道）。
- **缺陷修复①**：`tick.js` dsh 待补投过滤原只排 `channel !== "kimi"`，加 zcode 后 `channel:"zcode"` 的行会被 dsh 通道抢投（重复唤醒＋通道错乱）。补 `&& row.channel !== "zcode"`。
- **缺陷修复②**：并发护栏 `zcodeInFlight` 原为每 tick `new Set()`——而 CLI 跑分钟级、tick 30s，**跨轮完全失效**（同一 sid 可能被连开两个 CLI）。改为挂 `runtime` 跨 tick 存活。
- `src/config.js`：加 `zcodeEnabled`（默认 **false**，御批「默认关、观察后开」）/`zcodeAgentId`/`zcodeCliPath`/`zcodeNodePath`/`zcodeEnv`/`zcodeCwd`；`strMap()` 助手；开通道缺 CLI 路径或 provider env → 配置错误显式失败。
- `src/tick.js`：zcode 路由每 tick 解一次 ＋ ⑥ zcode pass（独立预算、独立分诊、`channel:"zcode"` 同队列分道）＋ `tryDeliverZcode` ＋ 报告 `zcode` 字段。`state.js` **零改动**（`channel` 复用 v0.9 机制，`STATE_VERSION` 仍 2）。
- `test/zcode.test.mjs`（新，36 例）：A2 形状互斥（含三宿主互斥不变量）／A3 默认关零回归（验「根本没调用」）／A4 失败分诊（含真机机器例与两路径命运对照）／K1 指针纪律／spawn 参数与 env·cwd 注入／两个缺陷的回归钉（还原即红）。
- 全套 **230/230**。实现说明：实现说明-桥Z2通道-zcode推启动-t0086.md（内部过程卷，不随开源快照）。

## 0.9.0 — 2026-11-18

**kimi 通道（推启动）**（《总线唤醒-kimi推启动-需求单-v1》，常政 2026-11-18「同意，开始执行」御批含敏感门口径）。
一句话：**payload.to 命中 kimiAgentId 的候选不再只靠 kimi 侧 hook 环「送达不自启」（A6 实弹结论），
桥直投 kimi desktop 内嵌 server `POST /api/v1/sessions/{sid}/prompts` 推启动开轮**——kimi 与 dsh 同权自动接单。

- `src/kimi.js`（新）：`isKimiSessionId`（`session_<uuid>` 下划线形状，与 dsh `session-<uuid>` 互斥判通道）、
  `resolveKimiRoute`/`loadKimiRoute`（duty＋池占用里 kimi 形状条目 workspace 匹配；无条目/不命中＝blocked 不投，
  **绝不回落 config**——那是 dsh 的会话）、`pickKimiInstance`（instances 心跳判活，10min 新鲜窗）、
  `readKimiToken`（`<kimiHome>/server.token` 路径白名单、BOM 剥除、**零日志**——敏感门已授权）、
  `wakeKimi`（POST prompts，5s 超时，401/404/连接拒各给显式失败码，绝不抛）。
- tick 接线：每 tick 与 dsh 路由并行解一次 kimi 路由；候选按 `payload.to === kimiAgentId` 分道
  （bus.ts 解析后的 agent_id，非封号）；pending 行加 `channel:"kimi"` 同队列分道投递——公共终端态清洗
  循环对 kimi 行照样生效，不重复做。独立预算（同 maxInjectPerCycle）、独立失败分诊（瞬时态
  KIMI_TRANSIENT_CODES 留队列下轮再试；硬失败出队留痕——台账任务还在，hook 环/下次交互仍可捡起＝回落双保险）。
  不做 N≥2 合并（kimi 单量低，一 tick 一条）。`kimiEnabled` 默认 **false**——未配置部署零行为变化。
- index 挂载日志明示 kimi 通道口径；tick 报告增 `kimi` 字段（null＝未启用）。
- 测试 193/193（＋kimi 十五用例：id 形状/凭据 BOM/实例判活/路由四态/HTTP 200·401·404·拒连/tick 分道·
  瞬时补投·blocked 留队·默认关·干跑·快任务丢弃）。


## 0.8.0 — 2026-11-17

**池路由源**（排产单批次④，身份池 P-b，《项目身份池与会话级身份提案-v1》§3 桥行，t-0043 (c) 案）。

- `readPoolEntries(busHome)`：读 `identity-pools/*.json` occupancy 为路由候选（坏池文件跳过不抛）；
  `resolveRoute` 增 `poolEntries` 参数并入候选统一 workspace 匹配——**duty 与池同 workspace 并存时 duty 优先**
  （两层并存不互斥，全局席先于项目池）；duty 表缺失而池有占用 → 仍路由（不回落不 blocked）。
- `sweepPoolHeartbeats`：业务账对应池文件刷 occupancy.bridge_seen_at（**自动挂印不适用池占用**——池休眠
  随项目整体挂起，§6.6 占用可见＋显式接印）；签名护栏＋.bak＋原子写同款纪律。
- tick 接线：onDutyPath 存在时传 busHome 读池（缺席＝池功能关闭，零影响旧用例）。
- 测试 178/178（＋池路由四用例＋池心跳用例）。


## 0.7.0 — 2026-11-17

**P-0 表单化切换**（排产单批次③，《P-0当值表单化迁移提案-v1》t-0046/0047 两轮审毕）。

- `defaultOnDutyPath` 默认路径 `on-duty.json` → **`duty.json`**（P2 单表权威；on-duty.json 由 server 启动时并集迁移并改名 `.migrated-on-duty.json` 退役）；`onDutyPath` config 兼容「指哪读哪」。
- `readOnDuty`：schema_version **缺失**给显式诊断 `missing-schema_version`——「配错路径」不许与「表为空」同文案（t-0046 ③护栏）。
- **对称 mtime 护栏**（t-0047 新发现 2）：sweepOnDuty 读时记 mtime+size 签名、写前比对——变了放弃本轮写（下一轮 30s 重来），不把 server 整表覆盖回读时旧态（读-写窗口含秒级探活往返；只比 mtime 会漏同毫秒写入，故双签名）。
- 文件头「桥只写 on-duty.json」边界注释改写：P-0 后桥读写都是 duty.json，与 server 双写者靠双端护栏共存。
- 测试 172/172（＋对称护栏/签名/默认路径切换/显式诊断四用例）。


## 0.6.0 — 2026-11-17

**桥侧自动挂印**（上朝制 P-b / 排产单批次②，《项目热插拔与上朝制提案-v1》§2.2；t-0039/0040 两轮审毕＋常政谕令排产）。
一句话：**KEYuser 红点挂 3 小时靠中书人肉发现 → 桥每轮 tick 顺手判失位当值并移 superseded**。

### 新增 · `src/idle.js`

- `judgeDutyEntry()` **纯函数**判据矩阵（t-0040 P0 定案，参议建议 B 双判据）：
  ① `session_id` 缺失 → 挂印；② `bridge_seen_at` 心跳超阈值（默认 6h）→ 挂印（**不需要探活**——
  心跳是桥自造的正向活跃度证据，与被否决的 claimed_at「事件时刻」不同物）；③ `session-*` 形状 →
  探活（probeSessionHandle），conclusive 死亡码（`*not*found*` 系）→ 挂印，探活成功 → 不挂无论多久，
  其他失败码（no-session-controller / resolve-threw）＝**无法验证 ≠ 验证失败**（t-0025）→ 只报警；
  ④ `sess_*` 等不认识的形状 → 只报警不挂印。
- `sweepOnDuty()` 读-改-写 `on-duty.json`：**保留未知字段**（t-0040 技术约束 3.1）＋临时文件 rename
  原子写＋写前 `.bak`＋只在有变化时写盘；表读不到/版本不认识 **不碰**；挂印条目带
  `superseded_reason`/`superseded_at`/`superseded_by:"bridge-idle"` 落盘（P1 无归一化，reason 成立）。
- 心跳维护：条目对应工作区本轮有业务事件（task.*/agent.*，**bus.* 不算**——R-h 同口径）→ 刷新
  `bridge_seen_at`；首见条目补初值（桥见到你＝你在朝）→ **部署首轮零误挂**（现存条目全部获得 6h 宽限）。
- workspace 匹配走归一化双钥匙（条目 workspace ↔ 账 busDir/workspaceRoot，大小写/分隔符漂移免疫）。

### 变更 · `src/tick.js` / `src/config.js` / `src/index.js`

- tick 每轮统计各账业务事件数；轮末跑挂印清扫（在路由解**之后一轮生效**，30s 延迟设计内）；
  报告新增 `idle` 摘要；报警只在集合变化时刷日志（30s 一轮不能复读机）。
- 新增配置：`idleSweep`（默认 true）、`idleThresholdMs`（默认 6h，下限 1 分钟）。
- 清扫任何异常都不影响投递主流程（卫生员不是闸门）。

### t-0044 L1 驳回修复（同版 0.6.0 内闭环）

- **须改 1（P0）**：不在桥盯防面（busDirs 之外）的当值条目**整条不参与判定**——
  原实现「我没看见（永不刷心跳）」被心跳判据当成「它不动」，codesmwork 等未盯防区 6h 后必被误挂。
  现只报警留痕（「不在本桥盯防面」），不初始化不刷新不挂印；钉死测试补。
- **须改 2（高，采检方 a 案）**：`sess_*` 等不可探活形状**整条豁免心跳判据**——原判定顺序
  「心跳先于形状」把 §2.2 判据 3「只报警不挂印」架空（中书条目心跳攒满 6h 即被挂）。
  现顺序＝缺失 → 形状豁免 → 心跳/探活（仅 DSH）；`sess_`+心跳超阈值钉死测试补。
- **一般 3**：superseded 保留上限 200 条裁头保尾（防 P1 文件单调膨胀）。
- **一般 2（桥侧）**：state.json 新增 `idle.thresholdMs` 下发（纯加字段，loadState/saveState round-trip），
  面板据此对齐休眠判读阈值。
- 测试 166 → **170/170**。

### 测试

- `test/idle.test.mjs` 12 用例，含**墓碑用例**：「唯一可路由条目心跳超时 → 挂印后路由回落 config，
  投递不停」（t-0040 定案 #4 钉死）；判据矩阵逐格＋保留未知字段＋.bak＋无变化不磨盘＋坏表不碰。
- 全套 166/166 绿（原 141 ＋ 新 25 断言展开）。

### 边界（诚实记录）

- 挂印只动 `on-duty.json`（P1）；server 的 `duty.json` 不碰——两表分属两进程无竞态；
  **该边界在 P-0 表单一化后须重开**（t-0043 硬冲突 C：届时须 bridge_seen_at/reason 进白名单
  ＋ server 操作前 reload，见《排产单-2026-11-17》批次③）。
- 无桥工作区永不自动挂印（如实登记，提案 §6.3）。
- 心跳超时的残余误伤面＝会话活着但纯本地干活超 6h——代价＝重新点卯（显式登记）。


## 0.5.0 — 2026-11-15

**投递路由接当值表**（P1 当值制 / t-0028，提案 点卯当值制与会话维度提案-v1.md（内部过程卷，不随开源快照） §3.1、§3.3 御批已准）。
一句话：**桥叫醒谁，从「config 写死一个 sessionId」变成「先看当值表」**。

### 新增 · `src/route.js`

- `resolveRoute(doc, {configSessionId})` **纯函数**（不碰 IO，合成 doc 即可单测）；
  `loadRoute({onDutyPath, configSessionId})` 读盘 + 解路由。
- **两级规则**（提案 §3.1 定案）：
  - ① **无任何当值条目** → 回落 `config.sessionId`，**必须留痕**「on-duty 无条目，回落 config」；
  - ② **有条目但 `session_id` 缺失/形状不合法** → **跳过该条目，绝不回落**
    （投错会话比不投更坏：那个会话可能已挂印/换人/接别人的印，会去抢不属于它的活）；
  - ③ 两种情况都留诊断。
- `isRoutableSessionId()` 只做**形状**判断（`session-` 前缀 + 非空），不校验存在性——存在性只有宿主知道。
- `normalizeDuty()` 只做形状校验，**不做编制判定**（那是 `seats.json` V0–V10 的事）——
  避免桥与面板各写一套校验（t-0027 R13 的教训）。
- `readOnDuty()` **只读、不抛**；剥 BOM（PowerShell 5.1 的 `-Encoding UTF8` 会写 BOM，本项目已在
  桥 state.json / 面板 patch / seats.json 三处踩过）；`schema_version` 不认识即不可用（不猜兼容）。

### 变更 · `src/tick.js`

- 每 tick 解**一次**路由（不是每账一次）：当值表是全局的，一轮内不该出现
  「前半轮投 A、后半轮投 B」——那会让同一批触发词分裂到两个会话。
- `tryDeliver` 目标会话改由 `route` 决定；**路由不可用时返回 `no-route`**，
  调用方按「暂不投」处理：候选**进 pending 不丢**、**不记 injected**、**不出队**。
  这区别于硬失败（硬失败会出队留痕）——「因为当值表脏而丢掉任务」是不可接受的。
- 报告新增 `route` 摘要（`source` / `session_id` / `duty_count` / `routable` / `skipped` / `diagnostics`）。
- 路由诊断**只在变化时打一次**（30s 一轮，每轮刷同样三行会淹掉日志）。

### 新增配置

| 字段 | 默认 | 说明 |
|---|---|---|
| `routeMode` | `on-duty` | `on-duty`＝先读当值表；`config`＝只用 `sessionId`（旧行为，可回退） |
| `onDutyPath` | `<AGENT_BUS_HOME 或 ~/.agent-bus>/on-duty.json` | 当值表路径。**全局文件、非 per-workspace** |

### 边界（诚实记录）

- **`no-route` 时任务会一直压在 pending 里**，直到当值表修好。这是刻意取舍：
  宁可「不投但留住」，也不「投错或丢掉」。诊断行会明说原因，运维可据此修表。
- **当值表读不到/损坏 → 回落 config**（与「有条目但不可路由」区别对待）。
  理由：旁挂文件读不到不该让桥彻底不投（桥不投＝任务永远叫不醒，代价高于投给旧会话）；
  且此时表内容未知，回落 config 与旧版行为一致，不会更糟。
- **多条可路由时取首条**：P1 口径是多台账→单会话（提案 §3 方案 A），
  多条并存是过渡态，取首条最可预测，其余留诊断。
- **桥不校验席位是否在编制内**：那是 `seats.json` V0–V10 的职责。桥只管「能不能路由」。

### 测试

**141/141 全绿**（原 112 + `test/route.test.mjs` 29 项）。
干跑 `tools/e2e-bridge-dryrun.mjs` 新增**场景 D（当值路由三态）**，25 项断言全绿。
面板 222/222 回归不受影响。

## 0.4.0 — 2026-11-15

**多工作区台账**（t-0024，提案 席位清单化与新工作区建军提案-v1.md（内部过程卷，不随开源快照） §3 御批已准）。
一句话：**桥从「盯一本账」变成「盯 N 本账，但只叫醒一个会话」**。

### 新增 · `busDirs[]` 多台账

- `busDir` 单值 → `busDirs[]` 数组；**三种写法全部收**：
  `busDirs: [ "D:/a/.agent-bus", { busDir, workspaceRoot, name } ]`、单值 `busDirs: "..."`、
  以及 v0.3 的 `busDir` / `workspaceRoot`（**老 profile 不改也能起**）。
- `ledgerKeyOf()` 归一化（正斜杠 + 小写 + 去尾斜杠）作水位映射键：
  同一本账换种写法不许变成两本，否则水位各走各的 = 重投历史。
- 同一本账写两遍自动去重（重复轮询 = 重复投递）。

### 变更 · state.json schema **1 → 2**（水位分账）

```jsonc
{ "schema_version": 2,
  "offsets": { "<ledgerKey>": { "offset": 0, "tail": "", "lastSeq": 0 } },
  "injected": [], "pending": [], "migration": null }
```

- **`lastSeq` 也必须分账**，不能只分 offset：seq 空间是每套总线 home 一个
  （`<home>/seq.json`），两本不同 home 的账各自从 1 起编号；共用全局 `lastSeq`
  会让 seq 小的那本账**永久判陈旧 → 那本账的单永远叫不醒**。
- **v1 → v2 自动升级，保守跳过，不做迁移脚本**：旧水位无法确定归属哪本账 → **一律不继承**，
  各账按「首跑只养水位不补投」处理；`injected` 保留（去重仍有效）；`pending` 保留（没投出去的活不能丢）。
  口径同 v0.2.0 的 BOM 坑：**宁可不投历史，不可重投历史**。升级时 `bridge.log` 留 `⚠ 状态升级` 诊断。

### 新增 · 触发词带工作区标识（多台账 → 单会话，方案 A）

```
[总线桥][<工作区名>] 台账有新事件（seq=…，task_id=…）。
请调用 bus_status（workspace_root=<路径>）查看；…
```

- 所有账的触发词都投给**同一个常驻会话**，靠 `workspace_root` 区分查哪本账，**不开新 dsh 会话**；
- 新占位符 `{workspace}` `{workspaceRoot}`；**替换顺序刻意先长后短**——
  `{workspace}` 是 `{workspaceRoot}` 的前缀，顺序错了会静默产出「<名>Root}」；
- `workspaceRoot` 统一转正斜杠（`bus_status` 要求正斜杠，省得会话再转一次）。

### 变更 · tick 逐账循环

- 每本账用自己的 offset/tail/lastSeq 独立读取、筛选、推进水位；
- 只处理本账的待补投，别的账的行原样留在队列；
- **同账 N≥2 条才合并，跨账绝不合并**（一条触发词只能指向一本账）；
- 本账因 busy 被压住时不叠加新候选；但**投递硬失败不许堵住本账后续新单**
  （一次永久失败会冻住整本账）；
- 报告新增 `ledgers[]` 明细，顶层字段保持 v0.3 形状（老测试与面板照读）。

### 配套 · 面板（`@wenliang9527/dsh-agent-bus-panel`）

- `bridgeWatermarkOf()`：v2 取各账 `lastSeq` 最大值当全局水位并透出账明细，**v1 单值仍认**
  ——桥升级前后面板都显示真话，不会因换字段变「水位未知」；
- `readBridgeConfig` 数得出 `busDirs` 条数；`client.js` 加「在盯的账（N）」区块与「账数」配置行。

### 测试

112 项全绿（原 95 + 新增 `test/v04.test.mjs` 15 项 + 2 项随 schema 调整）。
干跑 `tools/e2e-bridge-dryrun.mjs` 新增场景 C（双台账各来一单），16 项断言全绿。

## 0.3.0 — 2026-11-15

**v1.1 增量**（t-0020，需求单 总线桥插件-需求单-v1.1-增量.md（内部过程卷，不随开源快照））：两条增强，架构零改动。
改动收敛在 `filter.js` / `tick.js` / `config.js` / `index.js` + 测试；server 与面板零改动。

### 新增 · 条款 A：补投前 re-validate

补投可能白醒——dsh 忙的这半小时里任务已被别人认领，等 idle 再投触发词 = 烧一轮 token 换一句「无待办」。

- 每 tick 本就解析台账增量，顺带维护 `task_id → 最新终态` 内存表（**不额外读文件**）；
- 补投前查表：已出现 `task.claimed` / `task.completed` / `task.cancelled` / `task.failed` 任一
  → **丢弃补投**，`bridge.log` 留一行诊断（taskId + 丢弃原因 + 依据 seq）；
- 同一检查也用于**新候选**（created 后紧跟 claimed 的快任务，投出去同样是白醒）；
- 表由 `runtime.taskStatus` 持有、**刻意不落盘**：桥重启后退化成 v0.2.0 的照旧补投，不会更糟；
- 乱序/重读保护：只接受更靠后的终态（否则重读全量会把 `claimed` 退回更早的状态）。

### 新增 · 条款 B：同批合并触发词

触发词语义只是「去查总线」——dsh 醒一次 `bus_status` 就能看到全部待办，第 2..N 条是纯冗余。

- 同一 tick 的待补投 **N≥2 条**合并为一条触发词（报 N、seq 范围、task_id 列表）；
- task_id 最多列 5 个，超出写「等 N 条」；**只报 seq 与 id，不搬运任何 payload 内容**（§4.2 不变）；
- 合并注入成功后**整批出队并全部记 `injected`**（否则下一 tick 会重投）；
- 单条（N=1）维持原模板一字不变；
- 合并遇 busy 时队列原样保留，不丢任务。
- 配置项 `maxInjectPerCycle` 保留但含义变为「每 tick 至多 1 次注入」（合并后天然满足）。

### 新增配置

| 字段 | 默认 | 说明 |
|---|---|---|
| `mergedTriggerTemplate` | 见 `src/config.js` | 合并触发词模板，占位 `{n}` `{seqFrom}` `{seqTo}` `{taskIds}` |

报告新增两个字段：`dropped`（因终态丢弃的补投）、`merged`（本轮合并注入的元信息）。

### 工具

- `tools/e2e-bridge-dryrun.mjs` 重写：桩从「手搓 followup」改为「`prompt` 只记录」，
  并加硬钉子（调 `followup` 即抛错，防止手搓路径复活）；补齐 v1.1 两场景断言；
  真实台账跑一轮时顺带丢弃了早已 `completed` 的 t-0008（条款 A 的现场证据）。

### 测试

95 项（0.2.0 为 82 项）。新增 `test/v11.test.mjs` 13 项：
条款 A 7 项（终态表乱序保护、跨 tick 保留、快任务、不过度丢弃）、条款 B 4 项（合并、超 5 个截断、单条回归、busy 保留）、
A+B 组合 2 项。**既有 `tick.test.mjs` 的「同批多条」用例按新语义改写**（v1.0 是逐条投、v1.1 是合并投）。

### 回归

- 桥 95/95、面板 136/136。
- 干跑 11 项断言全绿。

## 0.2.0 — 2026-11-15

**投递链路修复 + 真机自检**（t-0018 端到端验收第一跳抓到的真 bug）。

### 修复（破坏性变更）

- **投递不再手搓 UserMessage**：删除 `buildFollowupMessage` 与整条 `agent.followup(...)` 手搓路径，
  改为走宿主自有入口 `sessionController.prompt(request, signal)`。
  根因（宿主代码取证）：`app.asar` `lib/types/message-sources.js` 的 format v4 准入是
  `if (... || value["kind"] === "plugin") throw new SessionFormatError("format v4 message requires a producer-owned source kind")`
  —— `kind:'plugin'` 已被**明确废弃**；DSHBOT 时代的 `source:'user-rpc'` 字符串更不认。
- ~~更重的后果：不合法消息一进 inbox 就被冻进会话历史（`frozenMessages`），此后任何开轮都
  重放整条历史过校验 → 会话永久报废（毒丸）。~~
  **该结论已被用户实测推翻（2026-11-15）**：实测后果只是 `inbox.splice` 当场抛
  SessionFormatError → 当轮失败、消息从未落盘；逐条校验旧会话 823 条消息非法 source 为 0，
  末轮正常 `completed`，事后会话仍可正常对话。误判源于把 `frozenMessages`
  （所有 Agent 句柄都有的常规字段）当成污染证据。**坏 source 只杀当轮，不污染历史。**
  修复本身仍然必要且正确：手搓形状本来就不该存在。
- 现在 `prompt` 在宿主内部自己铸造 `source = {kind:'user', rpcId: request.requestId}`，
  桥只提供 `content` 与 `requestId`，**一个 source 字段都不碰**。
- `wakeSession` 新增 `no-prompt-entry` 失败码：宿主版本没有 `prompt` 入口时**直接报红**，
  绝不回落到手搓 followup。

### 新增

- **真机投递自检 `selfTestPromptEntry`**（默认开）：挂载时 `create` 一次性探针会话 → 完整走
  `prompt` → 读事件确认 ①桥消息的 `source.kind` 合法 ②宿主真的开了新轮（`turn/start`）→ 立刻 `cancel`。
  单测只能证明「我们调了 prompt」，证不了「宿主收下了并开了轮」——0.1.0 两次误判都出在这一步。
  - 关键细节：消息落盘形态是 `agent/inbox/spliced.data.inserted[]` 而**不是** `user/message`
    （桥投完立刻 cancel，消息还没被本轮消费）；只认 `rpcId` 等于自己发出去那条。
- 配置项 `promptMode`（`queue`|`steer`）、`selfTestOnMount`、`selfTestWaitTurnMs`。
- 删除配置项 `pluginSource`（不再往消息里写 `source.plugin`——那个字段本身就是非法的）。

### 测试

82 项（0.1.0 为 63 项）。新增 `test/selftest.test.mjs` 覆盖自检的各条判红路径，
其中「消息合法但没开轮 → `turn-not-started`」正是 0.1.0 那半个 bug 的回归钉子。

## 0.1.0 — 2026-11-15

首版（需求单 总线桥插件-需求单-v1.md（内部过程卷，不随开源快照） v1 / t-0018）。

### 新增

- **Host 半区**：`src/index.js` 挂 `ctx.effect` + `setInterval` 轮询，零工具、零 prompt、零 client 半区。
- **增量读台账** `src/scan.js`：字节水位 + 尾部指纹（识别切段/重建）+ 残行不消费 + **外置 payload_ref 解析**（含路径逃逸防护）。
- **归属判定** `src/filter.js`：判 `payload.to === agentId`；`task.created` 顶层 `agent_id` 是创建方，不可用；payload 取不到 → `unresolved`（只报告不猜）。
- **状态自管** `src/state.js`：`<DSH_HOME>/agent-bus-bridge/state.json`，原子写（tmp+rename），坏文件回落空态并留 reason。
- **叫醒机关** `src/bridge.js`：`resolveAgent` → 句柄探形 → 忙判（`status!=='idle'` 或 `inbox` 有 pending）→ `followup({id,role:'user',content,source:{kind:'plugin',plugin}})`。全路径不抛，失败转 `{ok:false,code,detail}`。
- **一轮编排** `src/tick.js`：待补投优先于新候选；单轮投递上限；干跑；水位推进不变式。
- **只读探针** `tools/probe-bus-bridge.mjs`：核台账/切段/真实事件行形状/干跑命中（只读零写）。

### 设计要点（踩过的坑，写进代码注释）

- `payload > 512B` 会外置成 `events/<event_id>.json`；不解析 `payload_ref` 会丢掉所有长 intent 的大任务单。
- 切段（满 50000 条改名 `events-<seg>.jsonl`）后，若新段比老段更长，**只看文件大小看不出重置** → 加尾部指纹。
- 本宿主 `AgentStatus` 只有 `idle|running`，没有 `busy`；忙判要连带看 `inbox`。
- `UserMessage.source` 必须是 `{kind:'plugin',plugin}` 对象；DSHBOT 的字符串 `'user-rpc'` 不认。
  —— **此条已在 0.2.0 被真机推翻并作废**：`kind:'plugin'` 会被 format v4 拒绝、当轮即失败
  （但不污染会话历史，见 0.2.0 段说明）。
- 首跑默认 `skipBacklogOnFirstRun`：只养水位不补投，避免装桥瞬间把历史任务全灌进会话。

### 已知坑（2026-11-15 真机定位）

- **`package.json` 不能带 UTF-8 BOM**：带 BOM 时 Node 的 package-scope 解析报
  `ERR_INVALID_PACKAGE_CONFIG`，Cordis loader 的 `import()` 拿不到模块，宿主把插件行
  静默留在 `inactive`——不报错、不调 `apply`、日志里一行都没有。剥 BOM 后立刻挂载。
  正常首字节是 `123 10 32`（`{\n `），带 BOM 是 `239 187 191`。
- 首跑默认 `skipBacklogOnFirstRun`：只养水位不补投，避免装桥瞬间把历史任务全灌进会话。
- `dryRun` 连 pending 队列也不投（否则干跑期积压会在转 live 时被吐出）。
- 切段后若新段比老段更长，只看文件大小看不出重置 → 用 128B 尾部指纹。

### 测试

63 项 `node --test`，无 DSH 环境可跑（含假 cordis ctx 的真挂载用例）。
