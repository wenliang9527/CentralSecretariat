# Changelog

本项目所有对外可见的变更记录于此。

格式遵循 [Keep a Changelog](https://keepachangelog.com/)，版本号遵循
[语义化版本](https://semver.org/)。发布以 tag `vX.Y.Z` 标记（tag 与本卷同节对齐）。

**版本基线（2026-11-28 起）**：版本号单真源＝`server/package.json`（代码侧 `VERSION` 运行时读包，
不另写字面量）。首版 `[0.1.0]` 为首个基线版；首个 tag `v0.1.0` 随开源发布一并打（时机不前移）。
0.x 阶段节奏：小功能 +0.1、修 +0.0.x，1.0 候 API 冻结。server 版本与 zcode 插件（bus-panel 等）
版本轨道相互独立，不对齐。

## [Unreleased]

## [0.3.4] - 2026-12-12

发布包首调修复批（12-12 新人路径实跑体检的 P0/P1；发布包形态＝只带 dist/、无 src/）。

### Fixed

- **P0 发布包每个新会话首调必红**：`codeFingerprints` 的 bundled 分支读到 build 烙值后无条件
  去读 `<包>/src`——发布包只带 `dist/`，readdir 抛 ENOENT 落 `unknown`，shim 与上游永远失配
  （报「总线代码指纹不一致…报告常政」）。修法：无 `src/` 时作废旧烙值、回退 dist 产物集
  （与 shim 的 dist 兼容面同域）；shim 补第三比对面（bundled 读 `dist/build-info.json` 烙值）；
  错配文案按 bundled/源码树分型（终端用户只看到 `bus restart`／重开会话，不再看到内部值守话术
  与 npm 下跑不通的 `npm --prefix … run restart`）。门禁：acc-17 新增「bundled＋烙值＋无 src」
  用例；acc-70 去掉「循环重试吞首错」，改为「就绪后新进程首调必过＋指纹非 unknown」；CI 包冒烟
  补 shim 冷启首调（三平台）。
- **`AGENT_BUS_HOME` fail-closed**：已设该变量但 home 缺 `config.json` 时，shim 不再静默回落
  17341（生产端口）——返回可行动错误（写 `{"port": …}` 或取消变量）。此前隔离实验会误连真总线。

### Changed

- **`bus_seats` 支持 `workspace_root`**：只列该项目池；池未铸时照列五默认池席（首点即铸的预览，
  不落盘）。此前该参数被 zod 静默剥除，查项目 B 会看到项目 A 的池。
- **shim 11 个工具补一行 description**（tools/list 此前零描述）；双 schema 断言增「描述表与
  工具名集合一致且非空」。
- **`bus setup` 提示 `.agent-bus/`**：notes 增加「首次观测会在项目根创建 .agent-bus/ 台账目录
  （建议加入 .gitignore）」，不再让用户从 `git status` 里发现来历不明的目录。
- **doctor 文案分型**：总线未运行时，npm 用户看到 `bus up`／「IDE 里调任意总线工具会自动拉起」，
  不再给只在源码树存在的 tsx 路径命令。
- **npm 包元信息**：server/package.json 补 repository/homepage/bugs/keywords；发布候选 manifest
  剥除开发 scripts/devDependencies/overrides（指向 ../tests、tsx 的脚本不再随包）。
- **CLI 报错与帮助**：用法/环境错误不再打印内部堆栈（`BUS_DEBUG=1` 看全栈）；`bus --version`
  只打印版本（不再整页帮助）；`bus setup --help` 列出支持 IDE；IDE 名大小写/常见别名归一
  （Cursor/claude），未适配的 VS Code 给出通用 stdio 出路。

### Docs

- **新人上手材料（12-11 体检批 P1）**：五席选择决策表（IDE 接入指南 §0.3）、11 个总线工具一览表
  （总线使用指南）、quickstart 预期输出与首次会话话术（README）、平台预期一句话、界面结构示意
  （SVG，数据为演示）、RELEASING 发布流程卷、issue/PR 模板（随快照导出）＋公共 README 的
  CHANGELOG／发布流程入口。
- **12-12 体检文档收口**：OSS 导出剥除「内部引用」类括注承诺（此前导出器
  还给剥链文字补这个括注，等于在公开树批量制造死指针）；README 模板补「项目介绍/docs 索引/
  踩坑速览」入口、选席表改为单一来源（指向接入指南 §0.3）并修正话术示例（池章京甲），quickstart
  加 `bus --version` 与镜像滞后提示；踩坑速览修 11 处失效章节引用与内部单号；CONTRIBUTING 补
  仓根 `npm install` 与 PR 流程；IDE 接入指南选席表补池章京乙、去掉「左相」依赖措辞；工作区
  AGENTS 模板去掉指向未公开卷的链接。

## [0.3.3] - 2026-12-11

panel UI 批（U 系 14 条收官；U1/U2/U3、U6/U7/U11/U12、U4/U5/U8 三批实修，U9/U10 复核为
已治，U13 实测 1.23ms/轮判不成立）＋ t-0506/t-0509/t-0510/t-0512/t-0514/t-0519 检收环闭环。

### Added

- **panel U14 三层标题语法归一（U 系 14 条收官）**：新增模块级 `secBlock(title, sub, extra)`
  helper，把块级标题统一成「`.t` 标题 + `.s` 补充」两槽。**19 处**改走 helper，**2 处**保留
  直接写（带 `style` 的注记头、带 `title` 的磁盘 vs 内存头；另 1 处是 helper 自身定义）。
  三层靠**字号分档**区分——卷页级 `viewHead` 与组级 `groupHead` 同为 fs3，块级 `secHead` 为 fs2；
  块级**不画竖线不画下划线**（那是卷页/组级的视觉标记，块级再画就与组头抢戏）。视觉零变化：
  归结构时把注记头的 `marginLeft:6px` 与副标题内部 `gap` 都按原值保留（归结构不该带视觉漂移）。
  守门面补两条：**真渲染行为锚**（渲染 V7 后断言块头必有 `.t` 槽、无裸文本直塞、副标题真进
  `.s`——原字面锚拦不住「helper 退回裸透传」的整体回退）＋**行尾守卫**（`client.js` 必须全 LF，
  防脚本/编辑器把整文件转 CRLF）。

- **panel UI 下批三段（U4/U5/U8；U9/U13 复核为已治·不成立）**：U8 纪律缺口卡的在途单号
  由「只列前 6」改为**全量随行**，展开后每个单号是可点 chip，点击跳 V1 任务树并选中该单
  （数据源 `open_offenders` 本就全量，原实现只是渲染截断）；U5 从别处跳进 V1 时顶部出
  「← 回值房」面包屑（记住来源 tab，单层返回，点即回去并清来源），不再「跳走就丢上下文」；
  U4 席位表加**行级「N 区」角标**（该身份有业务事件的工作区数，`title` 列全部工作区名；
  动作都不在当前区时用虚线边区分），替代原议的「只看本卷」过滤——**过滤会造出「切到某区
  只剩 2 席」的假象**（席位与编制是本机全局事实，`/court` 跨区汇总是设计语义）。派生层新增
  `court[].ws_keys`（只计业务事件，`agent.joined` 之类连接噪音不算）。
- **panel UI 下批（U6/U7/U11/U12；U10 复核为已治）**：战时休眠视图（V3/V4）不再被整条滤掉——
  改为常驻渲染、禁用灰态＋尾标「· 休眠」＋`title` 说明休眠依据（章程 §37：触发＝≥3 跨源会话
  实际在场），读者能区分「在册但休眠」与「压根没有」；刷新按钮旁注「最后刷新 HH:MM:SS」
  （**只在成功轮更新**——失败轮写时刻会让用户误以为数据是新的）；全注记时注记组头点明
  「当前无待办」（零项是结论，不摆空的需处置组头）；V8 最近投递标「已投」、待补投标「待补 N 条」
  （两段状态一眼可分，待补投属设计内状态故仍用静音 pill 不占朱）。U10（席位表窄屏拆字）复核
  为**既往已治**（窄屏 `min-width:640px`＋`nowrap`＋容器 `overflow:auto` 横滚），本批补锚防回退。

- **panel UI 下批（U1/U2/U3，左相检单 §五）**：「需处置」/注记条目点击展开解释（`title` 保留
  作桌面兜底——触屏/无鼠标不再读不到「怎么办」）；污染卡身份全量随行，展开区身份 chips
  可点直接跳 V6 起居注并按该身份过滤（原「恒截 8 个不可点」）；外来组（foreign）「从未出现」
  死行（仅 `agent.joined`）收进离场二级折叠，不再与在岗席位同屏（判据加 `group==='foreign'`
  一臂，unassigned 臂保留）。

### Fixed

- **panel t-0519 复检吸收（P1）**：断言行（右栏 `AssertionRow`）的 `.s` 槽改传数组——原把
  名字/「静音」/「观察中」三子项包在一层无名 `inline` span 里，`.s` 只剩 1 个直接子项，
  flex `gap` 无从生效，pill 与名字贴住（实测父级 6px→子级 0px）；改后三子项直挂 `.s`，
  间距序列回到 **0/6/6/6**。同批补**真渲染行为锚**（渲染右栏，直接数静音 RED 行 `.s` 的
  直接子项与类别）并导出 `__RightColumn` 供结构断言——间距/层级类修复一律看产出树，
  不靠对着 CSS 推演（上两轮各栽一次同型）。注：上轮检单报的「pill 6→4px」是检方数字
  错误（实为 0px），本单按实测值收口。

- **panel U 批复检吸收（t-0506 P1/P2）**：`memoView` 比较器补纳入 U2 新增的受控过滤 props
  （`query`/`onQueryChange`）——此前 V6 已挂载时手动打字会被 memo 静默跳过重渲染（安静时段
  输入冻结，须等下次快照变化才一次性补上）；同批补 `bridge` 臂，修 V8 桥视图「挂载后数据
  永不刷新」的同类存量盲区。外来折叠条计数改报「展开可见数」并另注「N 个从未出现已归离场」
  ——U3 把 never 外来身份挪进离场折叠后，原 `foreign.length` 全集报数承诺数与展开可见数不符
  （t-0506 P2）。守门面补两条 memo 比较器回归锚（此前 React 桩 `memo` 为恒等，比较器从未被
  用例执行过＝判据盲区）。

## [0.3.2] - 2026-12-09

DSH 插件批（2026-12-09 晚，旨下「dsh 插件修改优化＋检查总线错误反复」；t-0501~t-0503
检收环闭环）＋OSS 导出锁根修。

### Fixed

- **OSS 导出 gitignore 锁根**：合成 `.gitignore` 的 `dist/` 未锚根会误伤随仓运行时产物
  （zcode 面板 `panel/dist` 预构建 bundle 是刻意提交件）；锁根为 `/server/dist/`。

- **指纹域统一治本「总线错误反复」**：bundled（dist 形态）总线进程 `/healthz` 曾报 **dist 产物集**
  hash，与源码态 shim 现算的 **src 集**结构性永不交汇（bundle 字节≠src 字节），叠加「同一错配
  组合只报一次」＝每个 shim 进程第一调必红、之后静默放行——重开会话点卯第一笔 `bus_status`
  必红的真根因。治本＝build 落盘 `build-info.json` 烙「build 所依据的 src 指纹」，bundled 进程
  报烙值（同码必通、dist 陈旧必红）；shim 双面比对（src＋dist 兼容面任一命中）；错配文案分型
  （不再挂「总线启动中」误导前缀）＋可执行指引（绝对路径 restart 命令＋AGENTS ⑤ 纪律句）。
- **acc-65/71 指针污染文件级守卫**：真写 `applySetup`（③⑤/⑦）无隔离曾把全局
  `~/.agent-bus/runtime.json` 写穿指向快照树副本——快照树跑测试＝全体经稳定 launcher 的会话
  shim 系统性跑旧码（acc-70③ 单点修后的面级补全；守卫判据＝重放全绿且 runtime mtime 纹丝不动）。
- **面板「需处置」报警疲劳分级＋冒烟双隔离**（改稿 0510c03＋t-0502 复检吸收）：污染读数分
  近窗/陈年两档（ghost_recent/ghost_stale）——「需处置」红区只收 24h 内新鲜入侵，历史残留
  （append-only 永远在账）折叠为注记；冒烟全新机 workspace 双隔离（临时 workspace＋doctor
  cwd 实锚临时＋清场断言改「新增行无非名册身份」——行数相等判会被他席并发合法写入打成
  假红（t-0502 P2-A 实弹），按真仓名册比对才可测；名册读不到回落行数判）；四处写死
  「99 行/44 身份」读数删除（t-0502 P2-B——读数随台账漂移，判据只认名册比对不依赖数值）。

## [0.3.1] - 2026-12-09

清账批（2026-12-09，挂账盘点卷 §七）＋会话级定向 A（同日御批「准 A」）＋开源前审计批。

### Added

- **会话级定向 A·软警告版**（拟案 v1 落地）：`bus_delegate` 新增可选 `to_session`（目标会话
  session_tag，不传＝账级零破坏）。他会话认领**不拒**、回执带 `session_target_warning`「确认
  代收继续，或放行另席会话认领」，认领事件落 `session_target_mismatch` 审计标记；`bus_status`
  骨架新增 `pending_for_session` 计数（count 级不泄 task_id）；kimi-wake 命中单带 `to_session`
  时按 duty tag 优先注入目标会话（无条目回退账级）。与 `to=<session_id>` 直达形（P-s3-c2 硬绑）
  分形并存：tag 形软、sid 形硬。acc-75 八用例＋变异锚四发（mut-acc75）＋skill-body v3.8.0。

### Fixed

- **coverage 门非确定性红治本**：根 `package.json` 补 `"type": "module"`——根树 CJS 语境曾令 tsx
  对 server src 编出 CJS/ESM 双形覆盖条目，c8 同 URL 异形合并失灵（segments 72.58~76.07 逐轮
  漂移、子进程 replay 覆盖被吞、ubuntu CI sensitive-gate 59 vs 本地 96 同根因）。治本后两轮
  逐字节一致（汇总 91.88/96.61/88.36，per-file min lines 89.51）。
- **kimi-watch 外置载荷盲区**：created 行 payload>512B 外置成 `payload_ref` 时判据读空＝外置单
  系统性漏报；改为 `readPayloadRef` 水合（与 server/plugin 同一越界判据）。
- **acc-12⑤ 临时目录落仓内根修**：`mkdtempSync("bus-acc12e-")` 相对前缀按 cwd 解析，套件自
  `server/` 跑时把临时 home 建进仓内（滚动残留 `hooks.log.1/.2` 曾连带入库）；改 `tmpRoot`
  （os.tmpdir）＋`.gitignore` 补 `*.log.[0-9]*`／`bus-acc*/` 双栏。
- **mut-acc75 锚门登记缺漏补齐**：test-mutation-anchors 的 SUITES 硬编码止于 tx01a，acc-75
  变异表未进看守（本地与 OSS 树双静默）；SUITES 补登记＋导出白名单补 `mut-acc75.muts.json`。

### Changed

- **coverage 阈值 75/78/71 → 80/80/70**（方案卷目标兑现；per-file 余量 ≥8.8 点）。
- coverage CI 挡门恢复：oss-ci 部署副本的 `continue-on-error` 豁免经快照重导出镜像清除
  （主仓真源从未有过豁免）。

### Docs

- panel 视图层拆分限界考据卷（考据-panel限界-DSH宿主加载器-20261209.md）：宿主
  ModuleLoader 单 bundle 硬约束实锚，维持现状销案，build-time 拆分列候旨升级路径。

## [0.3.0] - 2026-12-09

Phase 3 工程化批（五单交叉施工×交叉复核×右相终核，链 6554593→e2d73c7）＋御批两件（24875aa）。

### Added

- **TX-01A 故障注入回归门**（六 P1 场景）：15 例人造故障演习（权限 403/400/401 三级分离、端口占用、进程硬杀后状态零丢失、负载损坏拒建不静默错建）＋ HX-04 崩点三回归哨 ＋ 段元数据双向锚（⑧-a 真缺口必报／⑧-b 健康盘面不误报）＋ 水位守卫哨（⑧-c：水位前 created 不得覆盖快照已持有的 claimed 任务，删守卫必红）。卷 `tests/injection/tx-01a.fault-injection.test.ts`，18 例全绿。
- **QX-02 工程门**：eslint9（20 核心规则）＋ prettier 增量门（`--list-different`＋NO_COLOR＋行尾路径提取三防，行为锚纯函数导出）＋ c8 coverage 门（THRESHOLDS 75/78/71，per-file 四核心文件）——CI 独立 job `lint-format-coverage`。微测面：base.ts 原语 15 例＋sensitive-gate 判定语义 11 例（`server/tests/unit/`）。
- **QX-01 规模基准手动门**：`tools/bench-scale.mjs`（10 万事件合成台账＋冷/热启动计时＋RSS 采样＋bus_status p95；登记 tools/README，不进 quick profile 防 CI 分钟膨胀）。
- **会话级定向方案卷**（候旨未执行）：拟案-会话级定向-v1.md。

### Changed

- **QX-01 性能（终棒）**：启动重放流式化（`readJsonlStream` 按块读按行切，消 readJsonl 三副本峰值页）＋ covered_seq 增量重放（只跳任务态应用不裁 recovered，recovered 三消费者各看全窗）＋ 段元数据门（event_count/max_seq/sha256 封段即写，启动免全扫）＋ bus_status 热路径（事件窗倒序扫＋since 早停＋countPending 代次缓存）。**实测：startup 1818→461ms／RSS 250→143MB／p95 26.1→14.9ms**（bench 5 轮取中位口径）。
- **QX-03 模块治理**：bus.ts 1259→786 行 ≤800——BusError＋错误码出册 `bus/errors.ts`（叶子真源环断）、类型域出册 `bus/types.ts`；bus-watch 拆纯函数/游标两层（1432→1298）；panel 判据层出册 `client-core.js`＋一致性三锚（视图层拆分受宿主单 bundle 限界，挂账候案）；import-graph 扩零环 DFS＋分层禁令两锚。
- **HX-04 崩点修复**：SnapshotStore 加 covered_seq 水位，replay 面统一「索引段×水位」判据——快照写后强制快照未落盘的崩窗曾丢 49/50 任务态，修后丢 0；旧快照缺字段退化为安全侧全量重放；recoveredFiles 冗余旁路删除。十发变异全 RED。
- **coverage 阈值提额 70/65/70→75/78/71**（t-0480 提额路径兑现）：base.ts／sensitive-gate 微测补齐＋tx-01a 入组合——首期档在 Phase 3 重构后已暗破（coverage 不在批验收面），本次回血真绿后提额；方案卷 80/80/70 的 lines 80 候旨另案（tsx/c8 双模块实例覆盖合并丢失待清）。
- **p95 采样口径**：bench/`--check` 背靠背 5 轮取中位＋轮间 5 秒隔离（单轮 30 样本第 29 名对 GC 尖峰敏感——单轮见红不算 RED）。

### Fixed

- 敏感门微测补齐（funcs 60→100 判定语义面）；`bus-watch-pure.mjs` prettier 存量收口（b7cc037 白名单漏登）；procMetrics powershell env 缺失（`%SystemDrive%` 字面量目录根因）。

## [0.2.3] - 2026-12-08

Phase 2 可靠性批（两线四件交叉施工×交叉复核，详见 tag 同步的提交链 3a32bd2→292168a）。

### Added

- **SX-01 路径约束**（线A①）：新增 path guard 八导出（normalizeAbsolutePath／resolveRealpathOrResolve／isWithinRoot／assertWithinRoot／assertFileExists／guardClientPath 等），`context_ref`／`artifact_ref`／`result_ref` 等客户端可控路径入参四处站点（replay／progress／complete／doctor）共用同一 guard——修前仅有存在性检查、无根目录边界，`..` 逃逸／目录冒充／symlink 逃逸全部放行；symlink 按 realpath 判真实路径。错误码 `PATH_FORBIDDEN`／`NOT_A_FILE` 同批入 `ERROR_CODES`，报错不回显宿主绝对路径；插件判据同步收敛。锚：acc-72 十一锚＋变异 8 发。
- **RLY-01 durable outbox**（线A②）：定向单投递意图与日志尾窗解耦——`<ws>/.agent-bus/wake-outbox.jsonl` append-only 状态机（prepared→pending→attempted→acked／dropped），三段式写入（投递意图落盘先于 task.created 事件）＋启动对账＋三入口 ack；值守器停机超尾窗后定向单仍能投递。**回填终态对账**（实弹缺陷根治）：首次启用回填与游标补扫均过终态闸（48h 回填窗＋TERMINAL_TASK_STATUS 四态＋投前三来源判据＋运行期兜底）——修复启动对账把全史已终态定向单回填 pending 导致值守器反复投递、反复拉起桌面的问题；回滚开关 `wake_outbox_enabled:false`。锚：acc-73 二十三锚＋变异 6 发。
- **SX-02 凭据与吊销硬化**（线B③）：吊销闸——`/revoke`/`bus revoke` 默认仅 self，跨身份须 admin capability（`~/.agent-bus/admin-capability.json` 常驻授权文件，坏文件降级无授权；403 先于 404，拒绝留审计；老三步保留为无授权兜底；CLI 预检与服务端闸双保险，CLI 被伪装成 self 时服务端仍拦）；bootstrap 限流——每分钟新铸默认 20（`bootstrap_rate_limit` 可调，0＝关），幂等复用预检放行不占额，限流记账与预检同源（明文遗失路径不再绕过限流）＋ide/name 同判据校验 1..64 字符集（坏名 400 零落盘，审计行转义防伪造）；`bus doctor --security` 凭据面汇总（Windows ACL 过宽报出含「可读即报」线／PowerShell 缺失显式降级／0600 POSIX 钉锚／capability 态／限流档）；SECURITY §3 同批改（叙事与实现同批）。锚：acc-63 扩至 21 测（④负/④坏/⑤ admin 通道/⑨名称/⑩限流/⑬~⑯ ACL 四回归＋CLI spawn 双锚＋0600）。实弹自证与交叉复核合计咬出六处真缺陷并当场修掉（ACL 白名单域名归一化／PS 非终止错误 exit 0 误判 safe／CLI pick 架空 403 闸／ide 零校验审计伪造／限流明文遗失绕过／导出白名单漏登记）。

### Fixed

- **RLY-02 持久化崩溃一致性**（线B④）：两阶段 `revokeTx` 支持单 tx_id 多笔事务语义（对账上限＋超限告警，防对账面无界）；`writeJsonAtomic` 补 POSIX 目录 fsync（rename 后仅 fsync 文件 fd 不保证目录项落盘——断电后半写复活面；Windows 无等价显式登记跳过，NTFS 元数据日志兜底）；归档校验改异步分批让出（`readJsonlGz` 每 2000 行 setImmediate，归档期 `bus_progress` 心跳不再被 50k 行同步解析段卡出长尾）；runtime.json 写入走原子替换；坏归档不抬低水位（不致水位虚高）。锚：acc-74 重写 13 锚，含行为锚 onYield 注入面（让出次数直连可观测，窗口 [25,200]；变异「删让出逻辑」「BATCH 调大到永不触发」双 RED）。

## [0.2.2] - 2026-12-06

### Fixed

- **HTTP 正确性**：`/state` 按身份已观测工作区隔离；空／畸形 `workspace_root` 返回 400，不再杀死总线进程；未预期 handler 异常返回 500 并留日志。
- **启动可靠性**：`runtime.load()`／`listen()` 失败释放 `bus.lock`，关停使用 `finally`。
- **事件段恢复**：启动补录 rename 后未提交的封段，纠正索引指针；同名封段改名为 `dup` 保留；首次恢复前备份 `segments.json`。
- **归档抬底**：统一写侧归档名单一真源，真实 `<seg>.jsonl.gz` 进入 seq／task_id 抬底，读侧兼容旧 `events-<seg>.jsonl.gz`。
- **唤醒漏单**：尾窗无命中时从 `state.json` 补扫活跃定向单，终态／他人／已认领任务不补投。
- **pre-commit 新鲜面**：`bus check-staged` 从 `tokens.json` 选择凭据直连 `/state`，区分 401／403 与无凭据降级。

### Changed

- **Release workflow**：npm 与 GitHub Release 合并为顺序单 job；tag 显式绑定 workflow SHA；第二步失败报告 `partial_release`；candidate 与源包版本强制一致。
- **发布工程**：新增 release workflow 静态锚并进入 26 套件矩阵与 OSS 导出白名单。

## [0.2.1] - 2026-12-06

### Fixed

- **生产依赖安全**：`cross-spawn` override 到 7.1.2，修复 Windows 命令注入 critical 公告；CI 与发布门加入 `npm audit --omit=dev`。
- **CLI 零副作用**：`bus --help`、`setup --dry-run`、`status`、`quickstart` 不再创建真实 `AGENT_BUS_HOME`。
- **home 解析统一**：新增 `resolveBusHome()`，`AGENT_BUS_HOME` 不再被二次拼接 `.agent-bus`。
- **发布包裁剪**：DSH 插件仅复制 runtime 文件，排除测试与运行日志。

### Changed

- **项目定位**：补充“不同模型在各自原生 IDE 中发挥最佳实力，agent-bus 让这些会话协作”的说明。
- **活跃文档**：统一 npm-first 与 `bus` 命令，移除已实现功能的“待实现”描述。

## [0.2.0] - 2026-12-05

### Added

- **0.2.0 新手体验收口**：发布包改为 dist-only，`tsx`／`esbuild` 不再运行时安装；新增稳定 shim launcher、runtime 指针与 `bus refresh-runtime`；新增隔离 `bus quickstart`；setup 支持交互式 IDE 选择、workspace 默认当前目录、DSH panel 自动安装与 MiMo JSONC 标记段合并；新增英文 help 与英文 AGENTS 模板；README／IDE 指南统一 npm-first。

### Changed

- **文档入口**：npm 全局安装＋`bus setup`＋`bus quickstart` 作为主路径，源码树与 HTTP 直连移入进阶章节。

## [0.1.1] - 2026-12-05

### Changed

- **`bus setup` npx 态真写入 fail-closed（0.1.1 复核批）**：npx 临时缓存态下 `--yes` 真写入 IDE 配置直接拒绝（dry-run 预览照常放行，guided 模式不写配置不受限）——npx 缓存 shim 路径写进 IDE 配置会随 npm 缓存清理失效且报错难归因，0.1.0 的警告行对不读 notes 的新人不够。正路＝`npm install -g @wenliang9527/agent-bus`（全局路径稳定）。锚 acc-65⑩（判据四态＋端到端零落盘）；README/导出 README 双卷把全局安装升为主推路径、npx 降为 `--dry-run` 试用路径。
- **术语表加英文列（27 术语全覆盖）**：English quick start 与国际新人指路闭环。

### Fixed

- **发布评审修复（2026-12-05）**：CI pack 冒烟改为统一脚本，tarball 与 scope 安装目录从真源派生；setup 增加 Node ≥22.5 预检、npx 缓存路径警告与 AGENTS dry-run 提示；澄清 doctor/status 帮助分工，README 增加英文快速开始与全局安装建议。

## [0.1.0] - 2026-12-05

### Added

- **外审批·开发者入口与门面看守四件（2026-12-04 常政旨「1准按推荐的来／2可以／3准，4567 排产」）**：①根级统一入口 `package.json`（private，scripts 转发 server/tools：`test`／`typecheck`／`smoke`／`docs:check`；server 补 `typecheck` script——新人只记 `npm install/npm test/npm run typecheck`；OSS 导出清单随行收录 root package.json＋新测试件）；②门面数字一致性锚 `tools/test-facade-consistency.mjs` 进矩阵（当时第 23 套件）＋CI 双 job 行——engines/套件数/验收矩阵卷数·最大卷号全部从单真源**派生**断言门面同串（本锚红＝真源变了门面没跟上，修门面不修锚），史档（计划卷/archive/CHANGELOG 历史段）豁免——README 计数半改/五套件/Node≥20/冒烟 13-13 五连犯的制度化看守；③`test-all.mjs` 失败取证：spawnSync+inherit 改 spawn 捕获＋逐块转发（实时可见性保持＋400 行尾窗滑存），败套件输出尾窗随汇总重印——外审 P2「387/388 只见布尔不见断言」销账；④CONTRIBUTING 增开发者阅读地图（薄版四问：首跑什么/bus_status 链路/核心-宿主边界/改哪跑哪）＋注释两层化约定（不变量句首、史注句尾；server 头注 25 件扫描实证已合规零改码）。
- **SECURITY 件·铸造开口开关＋身份吊销即时面（2026-12-04 常政旨「继续开工」，SECURITY §3 两处承诺销账）**：①`config.json` 新键 `bootstrap_enabled`（默认开＝向后兼容；`false` → `POST /bootstrap` 404 掩存在性，改配置免重启即生效——请求现读 config；非法类型安全向回落开＋报警防误配静默关断新人自铸通道；骨架档 config_flags 恒显 `bootstrap=off/on` 防静默关）——销「当前无开关，可在反代/防火墙层拦」；②`bus revoke --agent <agent_id>`＝`POST /revoke`（Bearer 必须，破坏性操作不进无 Bearer 面）——内存双表（`principals` 认证主表＝findPrincipal 的 hash 比对源＋`issued` 签发记录）＋盘面三处（principals 双表＋tokens.json）同步删，吊销后该身份全部 token **立即 401**——销「吊销无即时面：stop→改盘→up 三步才干净」；查无此 agent 显式 404；吊销自己＝轮换语义（self_revoked 提示，吊完即死不豁免）；server 未跑时 CLI 给两路（up 后重试／老三步）不静默改盘；当值/池占用清场走既有桥探活闭环（文档如实）。审计＝server stdout `[revoke]` 行（含 by）。acc-63 八锚＋变异 MUT-63-1 开关短路／MUT-63-2 认证主表假删双红——**MUT-63-2 判据首跑即钓出真洞**（初版只删 issued 签发表漏删 principals 认证主表，④ 吊销后仍 200＝测试咬住，三面删才成立）。
- **派单面失位守卫（2026-12-04 常政批「批准」，t-0427 蓝屏全席离场钓出投单零在场校验；三裁演进 e1c4694）**：bus_delegate 返回附 `target_offline_warning` 软警告不拒单——`detected`（当值表∪池 occupancy 双源零活跃＝桥探活挂印闭环死实锤；初版只查 duty 对池席恒假，左相 t-0436 P1-1 修）＋`idle_queue`（名下无在飞在干活且有超 onlineWindowMs 躺单——常政裁「10 分钟没接单」单侧语义＋补裁「前提是没有正在处理任务」；nudge 单排除；扫面按目标 workspace_roots 防跨区泄漏 task_id，t-0436 P2-1 修）＋**`bridge_stale` 检测级第三级（2026-12-04 常政旨「二类三类开工」，detected 已知边界销账）**：有活跃条目但桥心跳（bridge_seen_at）全停跳超 `bridgeStaleWindowMs`（600s）＝宿主侧桥死→6h 超时自动挂印无人执行→duty 条目时间冻结、detected 抓不到「桥死了的离场」（12-04 晨全席停跳隔夜实锚）；任一条目心跳新鲜或零可判条目（旧桥无心跳）不判＝宁漏勿假；三级互斥单出（bridge_stale 优先于 idle_queue）。acc-62 十用例＋mut-acc62 三发。


- **甲案·定向催办面＋受众修正（2026-12-03 常政御批「批准」承堂议 t-0421/t-0422，IDE 关闭检测批第一批）**：①c 从链单扩到**定向单**——建单 30 分钟无人认领即催（催办/撤销面/忙席顺延/预算分账全套复用；`directed_nudge_timeout_ms` 可配，阈值取 372 单认领滞后 p95=11min 之外的 30min、离 A10 回收留 30min 救援窗——左相量化）；每受方同时在飞定向催办 ≤2 防洪水闸（非链定向单占比 384/403）；停滞告警①补**派方视角**（「报给死者」洞——受众原写死受方，受方死＝收件人死；派方版措辞「疑似未消费」不定性关窗，池乙 t-0422 边界③）；断租双通报——受方通知单外派方收【断租通报】（system/自派不双发）。acc-61 三锚＋acc-33 委派方断言随受众修正改向＋变异 M1–M4 四发红（M1 chain-only 回滚／M2 去上限／M3 受众回滚／M4 通报短路）；矩阵 21 行＋368 用例（acc-1~61 共 52 卷）。busy 免判口径按汇总裁引三码位（busyHold/busyElsewhere/presence busy=inflight），原「御批 2026-11-25」引注全仓查无实据弃用（lessons §27）。
- **乙'·消费证据探针（同批第二批，左相 t-0421 他案三）**：「判失能不判关窗」——codex 队列积压行数＋最旧行龄（queue_1.sqlite 只读）判「疑似未消费」，writerHeld 防重跳过路径顺带清点（积压 ≥10 行且最旧 ≥24h 即报，值守器 summary 行可见；无时间戳安全向不判）；queue 积压 61 条陈旧 cue 清账（备份后按行龄 >24h 删——所引任务早被 A10 回收＝必过期指令）。test-consume-evidence 四锚挂矩阵（含 deliverCodex 集成点结构锚拆钩即红）。乙-原形（进程名探活）经堂议**否决不落**（常驻服务恒判活，lessons §27）。
- **死链扫描第四面·相对链接按源卷目录解析（2026-12-03 常政旨开工，承左相 t-0420 回检①建议）**：源域＝docs 根层＋tests 全层 .md，判据照渲染语义 `path.resolve(源卷目录, 目标)` 实存即活——此前卷内相对写法（`](archive/…)`/`](acceptance/…)`）全仓 135 条出扫描面＝盲区；docs/-前缀从 docs 根层出发的 P1-1 同型病（渲染解析成 `docs/docs/…`）此前只有 basename 宽口径＝假绿。首跑清点 168 条全活；围栏/行内代码段剥除后判（引语/示例形态如实不判）；archive 域与快照树豁免（同仓路径面待遇）。变异证红：M1 假相对链／M2 P1-1 同型双红，还原绿。
- **bus init --with-seats 样例编制（2026-12-03 新人路径批·单乙，堂议汇总 §四常政裁「1开工」）**：init 时按刚铸身份自动生成过 V0–V10 校验的最小样例 `~/.agent-bus/seats.json`（seat=主理，seal/agent_id 本机自洽；已有清单不覆盖）——「可复制的死样例必撞 V2 名册查无此人」（seal 是每机 init 生成的值，左相 t-0414 隔离 home 实弹病根）的机制面正解。锚 acc-60 四测（生成校验 V2 真验／幂等不覆盖／shim 端到端点「主理」绿／孤儿清场）＋变异 M1 剥 seal／M2 旗标短路双红；`bus_checkin`「编制未知」报错补双出路句（池席／--with-seats，bus.ts:2747）；冒烟 +3 步＝样例编制落盘＋全局样例席点卯＋池席首点即铸（**checkin 覆盖 0→2**，冒烟 12/12）。
- **bus-tidy 注册面三子命令（2026-12-03 常政旨补）**：install/uninstall/status（win＝schtasks 每周日 09:00＋VBS 隐藏壳——与 11-29 手工注册同名幂等覆盖，lessons §25 弹窗课；POSIX＝systemd user timer `OnCalendar=Sun 09:00` Persistent 补漏跑，非 systemd 显式拒＋给 cron 手工行）；watch-guard install 顺带查杀旧名残留（lessons §25 注册面改名课）。
- **拆分纪律 v1.12（2026-12-02 御批「批准，按推荐方法来」，堂议 t-0404 左相／t-0405 池章京乙双卷独立同判汇裁）**：章程 §2 增「收单先估＋派单带拆点」（三条结构判据＋「紧密耦合不拆」「无人可接不必报」两限闸；**两拍报建议**（先 `bus_progress({summary:"拆分建议：…"})` 落正文可复查，再 `bus_progress({status:"blocked"})` 发信号）＋**报毕自领**＋**沉默即继续**——裁决权在派单方；复审 t-0406 P1 实锚：blocked 分支不读 summary，单拍正文零残留）；SKILL body v3.5.0 投影同步＋profiles.json 四席职责句。**验收判据字段修复**（堂议挖出）：`bus_delegate` 的 acceptance 此前普通单静默丢弃（仅 auto_next 链单落 chain 配置，Task 顶层无赋值）——现落 task 面并随 task.created 事件 payload 重放恢复，受方认领投影即见（acc-59 四锚（含接续单）；变异 M1 恒绿＝emit 同步覆盖架构如实记录／M2·M3 红）。**条文在场锚**（tools/test-doc-anchors.mjs，挂矩阵与双 CI 行；变异 M4/M5 红）。矩阵 20 行＋365 用例（acc-1~60 共 51 卷；12-02 批时为 361/50 卷）。
- **宿主 Linux 适配全排（2026-12-01 常政旨，三席拆分施工：御史 t-0401 mcode／左相 t-0400 mimo／右相 opencode＋watch-guard＋接线）**：opencode CLI 探测双平台分支（POSIX＝PATH＋~/.opencode/bin＋snap＋系统位五探）；mimo CLI 探测与 gateway manifest 候选表 platform 化（POSIX 实体直调 spawn；态 3 拍窗 POSIX 门＝可读失败不假兜底）；mcode 态 3 POSIX 分叉＝CLI exec 无头代跑（真实参数/终态形态未实证，候 Linux 实机探针——lib 头注如实标候）；watch-guard 注册面三子命令（win=schtasks／POSIX=systemd user timer，非 systemd 显式拒＋给 cron 手工行；顺手修真：现役机 schtasks 注册 11-26 起从未真正落位，本次 install 真注册在岗）；席集门收编全席（POSIX 五席全量，未装 CLI＝可恢复错＋降噪）。施工件零冲突并行（独立 lib＋test，接线集中右相）。**互检吸收（御史 t-0402 pass＋左相 t-0403 需修订全吸收）**：★P1 OSS 导出树 bus-watch 起不来（INCLUDE_TOOLS 缺两席 lib）——补随四件＋**导入面冒烟看守**（tools/test-import-graph.mjs：真 import＋守卫结构锚，挂矩阵与双 CI 行）；bus-watch **import 守卫**（被 import 不再真起值守器——左相实弹事故面）；CLI 探测**目录陷阱**共担修五处（lib 两件＋bus-watch 三席，isFile() 判据＋测试锚）；mcode 分支补 CLI 10min 缓存＋outFile 末 200 字回执对账留痕；mcode-exec 测试补候选序咬死锚与 --skip-git-repo-check 断言；watch-guard 未知子命令 stderr 提示。验证＝施工件与八套件 91/91＋导出树真 import OK＋test-all＋CI ubuntu 行。
- **零 init 自铸通道（2026-12-01 常政令，MCP 接入面减负）**：`POST /bootstrap`（本机回环无 Bearer 唯一开口，deploy.bootstrapPrincipal——幂等复用同 mint；tokens.json 明文遗失自动重铸换 agent_id，同人工重铸语义）＋ shim 惰性身份（带 `--agent` 启动而无身份不再 exit(2)，首调自铸再连；`bus-<ide>` 惯例推导 ide）——**stdio shim 通道「写好 MCP 配置即接入」，bus init 降级为 HTTP 直连专用**。SECURITY §3 如实登记铸造面信任本机（与 tokens.json 可读同信任级）；锚：acc-58 七锚（端点四＋shim 端到端两＋收尾）＋变异 M1/M2 红绿。
- **宿主 Linux 适配小排（2026-12-01 常政令；考据卷 26b2cf7）**：bus-watch codex CLI 实体解析 platform 化（win=%APPDATA%/npm 实锚；POSIX=`npm root -g` 动态探测＋系统位兜底，10min 缓存——CLI-only Linux 装机走 exec 备胎）＋非 win32 内置席集门（kimi/codex 两席平台无关通道；opencode/mcode/mimo 仍 Windows 形态，显式清单不在门内）＋CI ubuntu 行（跨平台安全子集：tsc＋fixtures＋acc-11 shim 冷启 E2E＋acc-58 自铸 E2E＋wake-core/canary/mimo-exec/codex-exec/watch-seats＋死链——ubuntu runner 当免费 Linux 实机）。
- **#2 断租当场通知单＋#20 GC 删前固化对账摘要（御史研读卷批二，bb2c662＋d906b0e）**：断租（lease_expired）时系统向原 holder 定向投通知单（nudge 单同构零新机制，TTL 15min，与 ①c 链催办分账配额）；GC 删外置载荷前固化终态对账摘要（digest_type=terminal，truncateUtf8 800 字节口径）——ledger-stats hydrate 降级分支消费，统计衰减真止血。锚：acc-45㉕c 反转＋acc-56 两锚。
- **值守 cue 附 intent 摘要（21f7e74）**：intent 全文认领后才可见（结构性互斥，t-0389/0392/0394 三轮实弹实证）——值守器 cue 定向单行附 intent 头（≤100 字×前 3 单防洪水，三级取头含 GC 摘要复用），执行席认领前即见要求。
- **#12 token 哈希化 v2（3d2cdcf，开源轮前置）**：明文 token 从 principals.json 搬家到专用凭据文件 tokens.json（key=`<ide>:<name>`）＝元数据与凭据分家（误分享 principals.json 不再泄漏凭据）；issued[] 只落 token_hash；migratePlainTokens 幂等迁移（bus init＋server up 双触发，搬家非重铸席位零感知）；四层消费面双读（mint 复用/shim/doctor 探针/bin init）。锚：acc-57 六锚＋acc-11 shim 三景＋变异 M1/M2。
- **能力席位花名册 v3（静态 profiles.json，八席自述＋最高指令句）**：派单拿不准读一眼 `~/.agent-bus/profiles.json`（席位能力倾向参考，非机制；server 零改动）；AGENTS.md 附注段载明「花名册永远只是参考——常政有最高指令权」。
- **首次开发者体验 P0 收口（2026-12-05）**：①`server/package.json` 新增 `private:true` 与 `files` 白名单，npm bin 改指 `bin/bus.mjs`，新增共用启动器与包内 README，pack→install→help 进入 CI；②新增 `bus setup`，按核实后的 IDE 矩阵写 stdio 配置、备份旧配置、可选投放包内 AGENTS.md，并用隔离实例验证；③`writeJsonAtomic` 增加可选 mode，仅 `tokens.json` 固定 `0o600`，`bus init` 日志脱敏、HTTP snippet 保持明文并支持 `--mask-token`；④公开新人卷与 docs/tools 索引随快照导出，导出器相对链接剥除扩到全类型，新增独立快照链接门；⑤新增 `bench-dx.mjs`／`verify-dx.mjs` 与 acc-64～66。

- **首次开发者体验 P1（2026-12-05）**：①SKILL 拆 brief/full，`bus_status` 默认 brief、显式 full，版本升 v3.7.0；工具描述压缩并去 title，tools/list 16.1KB→约 12.1KB，首次 status 20.1KB→约 3KB；②`bus_delegate` 新增 simple/review/chain preset，review 必须显式 review_tier，chain 必须显式 reviewer，§8.7 软提醒不豁免；③新增人类只读 `bus status/tasks/stats`，不注册工作区、不写台账；④新增 DSH/zcode 插件安装向导，桥文档默认当值表修正为 duty.json 并保留 on-duty 模式名；⑤test-all 新增 darwin，CI 新增 macOS core＋shim＋快照 job。
- **首次开发者体验 P2·DX-10（2026-12-05）**：新增 esbuild 构建脚本与 `dist/bus.mjs`／`dist/http.mjs`，模板复制到 dist；npm bin 与 `npm pack` 默认走构建产物，源码入口保留；`bench-dx.mjs` 支持 dist/source 与 `--check` 预算门，CI 三平台执行构建与基准；acc-70 覆盖构建、指纹隔离、pack 隐藏 tsx 后 help/setup 与性能阈值。
- **首次开发者体验 P2·DX-11（2026-12-05）**：新增 `npm run test:quick`／`--profile quick`，从同一套件注册表派生 typecheck、facade、doc-anchors 与 smoke `--skip-install` 四件快验；明确 quick 不替代提交/发布全矩阵，`--related` 无显式映射时不自动扩面。
- **首次开发者体验 P2·DX-12（2026-12-05）**：真实发布时 npm 以包名相似拒绝 `agent-bus`，改用 scope 包名 `@wenliang9527/agent-bus`；新增手动触发的 `release.yml`（默认 dry-run，真实发布需 `confirm=PUBLISH`＋environment 审批）与 `release-candidate.mjs`（tarball／SPDX 2.3 SBOM／SHA256SUMS／candidate.json）；源码包保留 `private:true`，候选打包时在临时目录移除 private 后再发布；发布前门覆盖 Windows 主树＋快照全矩阵、Ubuntu／macOS POSIX profile、构建、体验预算、泄露与文档门。

### Changed

- **源码指纹分级（2026-12-05）**：`/healthz` 新增 `src_hash`／`bin_hash`（保留 combined `code_hash` 兼容旧端）；shim 与 doctor 以 src 为主判据，src 不一致阻断，bin-only 不一致只提示不阻断，避免 CLI 文案改动废掉全席工具调用。
- **裁决面口径 §8.7 落文（2026-12-05 常政御裁「准」，左相 t-0441 堂议卷成文）**：建单带 `acceptance`（验收判据）或 `review_tier` 非空 ⇒ 一律同时带 `verdict_required:true`——按结构字段划不按 intent 文字划（自由文本不可机检：台账实证词表命中 28 张里 20 张正文顺带提及＝精度 8/28，另有 11 张真复核单在词表外；vr 单 40/40 裁决落账 vs 无 vr 带 acceptance 单 0/9）；两者皆空＝知会类免机器裁决字段不免留痕（summary 首段自带裁决词或「知会」字）。四处落点：章程新增 §8.7（附一句话分水岭）／skill-body v3.5.0→v3.6.0（复核阶梯速记行末补裁决面句＋派单书模板第⑧项「裁决面必带」；AGENTS-fragment 不落——入场/投单纪律分层；stub 与 doc-anchors 版本锚同源随迁）／sop/SKILL.md 检员增量首条改写；机器面配套＝gates.ts `nudgeReviewIntentWarning` 主判据换结构字段（词表降级补充触发面）＋acc-52 增⑧a/⑧b/⑧c 三锚（变异两向证红：structural 恒 false→⑧a 红／恒 true→⑧b 红）。验证 tsc 绿＋acc-52 20/20＋acc-50⑭ 预算门 22/22＋doc-anchors 4/4＋facade 12/12。
- **外审批拆分①②③（2026-12-04 常政旨「4567 排产，把任务分发出去，需要堂议的你自己来」；御史/池章京甲会话死位改派——t-0443 左相 store 落地、t-0444/0445 取消改右相自营；立项卷 立项-外审批大文件拆分四件-20261204.md）**：①`server/src/store.ts` 1666→973（-42%，左相三块小步 9cf50a4/0c37ac6/76547d8——store/base 共享原语叶＋store/config 严格校验域＋store/segments seq·分段轮转域＋store/snapshot 快照域；门面 re-export **导出面逐名保全零缺失**（readJsonlGz 超集向顺带补出非破坏），深路径消费方零改动，388/388＋契约面全绿＋锚随迁随块）；②桥 `tick.js` 1027→763（-26%，四件抽模块字面搬运——tick/busdirs 盯防面 diff／tick/routes 三通道路由解算／tick/annotate P-s1 席位标注／tick/deliver 投递底座＋M5/B5 跃迁；④⑤⑥ 通道投递体与共享局部紧耦合＝限闸留守；R2 源码锚留守面不受影响；桥 v1.2.1，280/280 绿）；③面板 `derive.js` 1137→45 门面＋六件抽模块（core/intent/task-tree/assertions/court/snapshot-core，公共出口面原名单保全——snapshot.js 与双测试卷零改动；面板 v0.13.4，369/369 绿）。复核：t-0443 御史死位降格 L0-self 派方深检代偿（diff 面/逐名对照/消费方/全矩阵四证全过）；②③ step-e275 headless 复核单在飞（t-0447）。另判读记：面板 client.js（2588）**限闸不拆**——ModuleLoader 单文件闭包装载机制边界＝文件边界（cordis.patch 整文件挂载／client.test 自证非 ESM／无构建步三证据），强拆＝改宿主契约非行为零变化。
- **拆分步 7（957fbe1）**：bus.ts 三段基线 3436（立项）→3523（开工）→1443（窗二）→1141（步 7 后，wc -l 口径；-67.6%＝3523→1141），scan 四块值守子逻辑抽 bus/maintenance.ts 命令函数（控制流反转三形边界；锚随迁 6 发 from×to 双对齐）；累计 bus/ 15 件。
- **noUnusedLocals 清创（cb7e58b）**：tsconfig 开选项＋40 发 TS6133 清零（32 死 import/crashPoint 断线孤儿/http server 死句柄/bin --since 死参/store fd 改写——fd 轮转泄漏等三笔既有 bug 挂账另立）；re-export 出口面误删两名当场审读修复。
- **检测基建盘点课（左相 t-0436 两教训入册）**：bus_progress 不收 lease_ms（静默丢参——长审单 claim 时传足或每 5min 真续）；检级单一律 verdict_required:true＋review_tier（三次同犯，裁决落不了台账）。

### Fixed

- **第三轮新人视角复核收口（2026-12-04）**：①`doctor --check/--full` 增加盘上 `code_hash` 比对，旧上游不再假绿；②台账 payload 判存按 7 日 GC 年龄豁免，超龄缺失不再恒红，新鲜缺失仍报红；③`test-all.mjs` 加入 `tsc --noEmit` 套件并移除 `shell:true`，Windows CI 改为直接跑同一全矩阵，Ubuntu 补变异锚看守；④`acc-16/17` 测试端口改由 `BUS_TEST_PORT_BASE` 派生；⑤活跃文档修正 token 文件、已治 #17、命令形态、模块地图与术语，补 `docs/README.md`、`tools/README.md`；⑥五个包声明 MIT license，README 平台徽章收敛为 Windows/Linux；⑦门面锚新增冒烟动态计数、活跃文档旧口径、license 与 CLI script 守卫。
- **第四轮复核收口（2026-12-04）**：①server 测试默认文件级串行（`--test-concurrency=1`），隔离 `acc-17` 源码指纹变异与 `acc-11` shim 指纹读取；全套约 279–306 秒（并行约 187 秒，增加约 2 分钟），单文件调试仍可单跑；②快照门面锚改为随行文档/动态卷数口径，补 `consume-evidence`、`mutation-anchors` 与八份变异锚 JSON 导出，并加「矩阵测试件⊆导出白名单」守卫；③`test-all`/smoke 的 npm 入口优先 `npm_execpath` 并回退两种发行版布局；④外置 payload 持久化 `payload_mtime_ms`，GC 与 doctor 共用 mtime 判据，旧行回退事件时间/GC 摘要；⑤Ubuntu CI 改走 `test-all --platform linux`，删除手抄测试清单；⑥两份主仓索引接入 README/CONTRIBUTING 但不随快照导出，清理指南内部备忘与 macOS 未实测口径；⑦AGENTS 片段补「未改 server 勿自行重启共用总线」纪律，`plans/` 五份旧卷归档 `docs/archive/`。
- **第五轮优化点全量修复（2026-12-05）**：①`acc-17` 源码变异迁入临时副本，server 测试恢复文件级并发（395/395，约 158 秒）；②shim 错配缓存按 upstream+disk 组合去重并在匹配轮清空，补二次错配回归；③doctor 台账三探针合并为一次扫描；④`test-all` 非 Windows 默认 POSIX profile；⑤CI 新增主仓导出快照全矩阵 job；⑥README／验收索引移除运行时用例数硬编码，哨兵改为矩阵入口＋server 后各一次。
- **外审判读·门面一致性修正批（2026-12-04 外部审查报告转呈判读，P0「文档说的和实际不一样」五面清）**：①Node 版本口径两处（IDE 接入指南 §0／项目介绍 §七「Node ≥20」→「≥ 22.5」，单真源＝server engines）；②根 README 目录表＋开发者构建两处矩阵计数半改（acc-1~59／50 卷→acc-1~63／54 卷；现状段 :217 早已对＝同卷半改态）；③「五套件」→「22 套件矩阵」两处（CONTRIBUTING 一键全矩阵注释＋test-all.mjs 头注）；④CHANGELOG 两处冒烟计数誊写错 13/13→12/12（脚本现行 12 步实跑复核＋同批提交 0253607 自证）；⑤AGENTS.md 注入机制备忘前提过时（「本工作区无 .git」→有 .git，projectRoot＝仓库根，结论不变）。复核面：tests/ 对 README/CHANGELOG/acc-1~ 串零锚（改前 grep）＋死链扫描绿＋acc-11 双卷单跑绿（7/7＋6/6）。外审同报告「bus restart 指引误导」判误读不采纳：shim 文案已分场景（连不上＝bus up，shim.mjs:243；码不一致＝bus restart，:308/:318；tools.ts:52 明令该语义为可调试性投资不动）。
- **挂账清偿批·二类三小件＋三类 --since（2026-12-04 常政旨「二类三类开工」）**：①store.ts `HooksLog.rotateIfDue` 轮转权 marker `openSync(wx)` 句柄用毕不闭（2026-12-03 清创批挂账销账）——改 `closeSync(openSync(…))`，wx 的存在性检查即全部目的；②`bus log --since` 由「已声明未实现、传了静默无效」改为真实现——接受 ISO 8601 或相对时长（30m/2h/1d），事件/归档段/台账三面统一过滤，解析败显式报错 exit 2（静默丢参比报错危险）；③`tsconfig` 开 `noUnusedParameters`（与 noUnusedLocals 同口径收口）——暴露面仅 2 发（`toPublicTask`/`bindWithPortChoice` 签名保留、参数改 `_` 前缀豁免，零调用点变化）；④`bus.ts` 两处 crashPoint 旧名注释清（字段真名 crashAfterEvent）；⑤验收 README 表行合计欠账补滚（5984f5a 滚了头注三口径但 acc-62 表行停 6／合计停 397——本批 10 例／头注 401・357・380／根 README 380 一次滚齐）＋**Unreleased 段三块重复粘贴清除**（Added 尾 13 条／Fixed 8 条／Docs 4 条在 Changed 段后整块重复一遍——5984f5a 受控重做只验段头数未验内容重复，diff 逐字节比对后删净，Keep a Changelog 六段各一次达成）。

- **变异锚 16 发 MISS 静默 6 天＋指纹闸子目录盲区 709 行（2026-12-03 拆分细案堂议双席【须改】先行收口，左相 t-0423／池章京乙 t-0424 互证）**：①11-28 拆 verdict.ts/chain.ts 时 16 发变异锚未随迁——from 串字面漂移，MISS 现役 6 天（mut-acc43 0/7 全灭；mut-*.mjs 有「锚未命中即红」判据但不在矩阵且真跑需 worktree＝从所有自动门静默掉出）。修复＝16 发按现文件字面逐发重锚（verdict.ts/chain.ts/gates.ts 语义同位；恰命中一次自证）＋**锚健康看守 test-mutation-anchors.mjs 进矩阵**（秒级复算 from×file 命中，MISS 即红——mut 22 行）＋worktree 真跑三套证红绿（acc43 RED6+GREEN1／acc44/45 全 RED，exit 0）。②codefingerprint.ts `readdirSync` 非递归＝**server/src/bus/ 子目录 709 行不在 code_hash 内**（左相隔离实证：改子目录文件指纹纹丝不动；shim.mjs 内联副本同口径）——拆分将继续放大盲区至写路径全静默。修复＝**递归口径两处同改**（相对路径入哈希防同名；双份同步纪律注释更新）＋**acc-17 B1-e 子目录侧真锚**（改 bus/gates.ts → 指纹必变——B1-b 同口径复算结构性测不到盲区，真锚必须从盲区侧变异）。配套：server 370 用例（B1-e）＋矩阵 22 行＋计数三口径一次归零（tests/acceptance/README.md 静态 391 宽松/347 严格并存注明＋运行时 370）。
- **失位闸架空修复·个体化双源判据（2026-12-03 常政旨下排产①，御史实证承门面外部审查汇总卷 §七）**：病理＝`bridge_seen_at` 按**账**刷新（同工作区任何人产生 task.*/agent.* 就全员续命，高活性工作区里桥扫描批/值守器自己就在产事件 → 全席条目心跳同值）——kimi-demo 台账最后活动 22h+ 而条目不清，判据永不触发。修复＝**失位心跳双源定判**：server 权威个体业务事件时刻（principals.json 新键 `last_active_ms`，bus.ts emit 挂刷——bus_status 读操作不进事件流）优先，旧账级 `bridge_seen_at` 回落（册不可读静默回落＝行为不变）；判据②形状豁免细分化（个体源可用时 kimi/zcode 形状同样可达挂印——判据②「账级心跳是唯一证据」前提被第二证据补齐；不可用维持 t-0025「无法验证≠验证失败」原语义）；个体活跃时不再重复判账级（防「个体活跃却被旧账级心跳误挂」倒挂）。**数据源选择课**（lessons §28）：刻意不吃 `last_seen_ms`——canary `--live` 用他席 token 连 MCP 刷的就是它，每日值守巡检＝探针续命架空换宿主复发。桥 1.2.0（idle.js loadAgentSeen＋judgeDutyEntryCore 双源＋探活 gate 同步）；server 369 用例（acc-54④ 个体源锚）；桥测试 280/280（＋11 例含御史 43h 原景端到端）；变异三发（M1 去个体分支／M2 账级优先抢挂／M3 去 emit 挂刷）全红→还原绿；矩阵 21 行＋冒烟 12/12。
- **codex Stop hook 25/25 零触发根因修复（2026-12-03 P2-3 考据，常政旨「实机补信任或加 bypass 验证」）**：主因＝事件表键大小写——`[[hooks.stop]]` 小写是 serde 未知键（HookEventsToml rename 精确驼峰 "Stop"，events 层无 deny）被静默丢弃，**钩子自 2026-11-27 装上从未被 codex 执行过**（11-27 hook-state 阄＝合成线程手工验脚本，非真触发；桌面日志全窗零评估记录）；信任闸真实存在为第二道门（trusted_hash 落 hooks.state，/hooks 审查；本机两代 global-state 零 trust 键＝左相候选因成立但非主因）。修复＝**系统层 managed 通道** `C:\ProgramData\OpenAI\Codex\hooks.json`（policy 信任免审，桌面唯一免人工 UI 出路）＋绝对 node 路径（桌面进程 where node 退出 1）＋config.toml 死块迁墓志＋脚本回注键 `additional_context`→`additionalContext`（E6 实锚蛇形被判 Failed）。七轮 exec 活体实验定谳（E1–E7，正形＋bypass 端到端证通）；桌面重开窗后生效（进程启动时定格钩子源）。考据卷 考据卷-codex-Stop-hook零触发-右相-20261203.md；lessons §27 续课。
- **emit 顶层 lease_notice 键构造缺失（2026-12-03 acc-61③ 钓出的既有潜伏 bug）**：`emit()` 签名收 `lease_notice` 但 ev 构造体漏 spread——盘上行顶层键自 t-0391 P2 落地起恒缺，「事件顶层恒在」不变量名存实亡（重放恢复靠 applyEventToTasks 的 payload 兜底分支才没炸）；补 spread 修复＋acc-45㉕c 顶层断言随行（lessons §27：签名接受的键加时必 grep 构造体、注释不变量要有锚测试咬）。
- **值守圈桌面弹窗与值守器双实例（2026-12-03 右相运维批）**：schtasks 用户会话拉起裸 console 件必弹窗（`windowsHide` 管不住触发时刻；guard 退后 WT COM 嵌入窗残留——旧名 `cs-watch-guard` 与正名件并存每 5 分钟双弹窗）——install 动作包 VBS 隐藏壳（cs-daemons.vbs 同款，触发零窗）＋旧名残留清讫；bus-watch acquirePidLock「先读后写」TOCTOU（登录同秒多源竞争双开、孤儿照跑扫描循环＝重复投单；征兆＝心跳 pid 与 pid 文件不一致轮流跳）改 `openSync(wx)` 原子抢占＋死接管限三次；bus-tidy-weekly 同壳重注册（触发器周日 09:00 原样）；指南保活命令句更正（install 才注册）。lessons §25。
- **值守静音缺口（394b977）**：claimedBusy 旧判据「claimed 行未终态」把断租原 holder 无限 ⏸（#2 通知单被自己的投递判据堵死）——改为该席视角最后状态分账（claim→lease_expired＝回池不 busy，重领打回）。
- **G-idle 休眠钟残留缺口（99fc4a4）**：task.lease_expired/chain_redirect 等 agent_id=system 合成事件刷业务活跃锚「越过期越不休眠」——isBusiness 排除系统事件（主缺口池占用钉住 11-29 b09e4d5 已修在产）。
- **#2 通知单与 ①c 链催办分账（d906b0e，左相 P1-1）**：通知单占 ①c 在飞配额使链单催办 2→1 次、首催 300s→1110s——lease_notice 标记排除，配额与口径复原。

### Docs
- 挂账清扫：挂账-SOP双卷归并-候旨-20261202.md 归档（卷内 12-02 已销账，卷名候旨字样误导盘点）——14 历史死链经归档批多轮治理全消解（scan-deadlinks 三面全活 exit 0）。

- **docs 根层清除（2026-12-04 常政旨「能删除的就清除」）**：95 件已完成批次过程卷（检单/复核/回执/堂议/执行卷/拟案/考据/立项，2026-11-28~12-04）`git mv` 归档 `docs/archive/`（保历史）；根层 113→**18 现役**（指南族/章程/lessons/计划卷/评测表＋两件在办：t-0441 裁决面口径候终裁、SOP 双卷归并候旨）。死链扫描「留根活链」判据（docs 根与 archive 任一命中即活）天然承接，仅 1 处相对链补 archive/ 前缀（已知限制 #23）；扫描 344＋85＋142 全活。
- **新人路径批·单丙顺手十一件＋立项卷（2026-12-03 常政裁「2立项」）**：sop/SKILL.md frontmatter 前置（说明段错位＝作为 skill 文件无效）；章程十一处书名号落 archive 实链接＋卷名失真校正（「建军」→「设分堂」／三省六部 v1.4 归档实为 v1／委托星级正卷未随归档注参议审意见存档位）；`tests/acceptance/README.md` 机器生成索引（51 卷静态粗计＋运行时 365 权威注）；CONTRIBUTING/README 补面板三依赖与 server 单文件跑指引；已知限制 #19 挪已治史档（修法 11-25 平衡括号窗落地）＋README 三处计数「现役 25＋史档 4」→「24＋5＝29」；行尾口径 lessons §3/踩坑速览校正（权威＝.gitattributes eol=lf，CONTRIBUTING 本对）；SECURITY 披露渠道改 GitHub 私密安全通告；scan-deadlinks 行号剥除扩逗号连号形态。
- **bus.ts 拆分立项卷**（立项-bus.ts拆分-候排产-20261203.md）：3436 行按内聚四块候选边界、行为零变化硬验收、恒绿遮蔽先处理（lessons §23）；施工候排产窗口。
- lessons.md §19~§23：告警预算第四犯／死链实存课／投单三课（intent 认领前不可见·盯单第四查·第六层锚课）／消费方全景课／运维四课（npm restart 空转·VALIDATION_ERROR 对账·NTFS ADS·中文提交经文件）。
- 御史研读卷（t-0373 产物）＋L1 检单卷 t-0390/t-0391/t-0396 入库。

### 2026-11-28（首个基线版，未发布）

#### Added（2026-11-28 两闸机器闸七轮收官＋Mimo 报事面＋用户向通道指南新卷）

- **敏感门＋复核闸「两闸」七轮全闭环（御批立项；v4→v4.1→v4.2→v4.3→v4.4→v4.5，每轮左相 L1 复检，P2 计数 5→3→2→1→0 渐进收敛）**：
  - **敏感门 v4**（sensitiveGateHitOf）：bus_delegate 建单与总线代建链单（spawnChainLink）同闸；扫描面（intent＋acceptance 拼接）与豁免面分离；豁免须完整文法 `[御批:已准 yyyy-MM-dd]`（裸标记/描述性提及/acceptance 塞标记不豁免，四逃逸全堵）；链单被拦不建并留 scoped 告警＋链主停滞告警，撤链即清场；崩溃窗补建路径须带 payload 兄弟字段（防重启绕闸）。
  - **复核闸 v4.5**：[复核:L*] 标记↔review_tier 字段双向闸（正向拒＋反向软提醒）；复核类建单缺漏聚合为单行三计数提醒（未声明 verdict_required／缺检级字段／检级单缺裁决）；review_tier 非空须带 verdict_required:true（检级裁决落不了台账防线）。
  - **告警预算 ⑭b 线性口径**：两面告警字节 ≤910＋25×链数（链数同抬预算不假红，加新字段超斜率余量即红，两点构造自验）；⑭ 提醒面维持 digest 全体 ≤2048。
  - 测试：acc-50 敏感门接管闸 22 用例＋acc-52 复核级闸 17 用例；终检验收单 5/5 兑现（四发历史绿变异全转红）。
- **Mimo 反向报事面建成并实弹全通**：`tools/mimo-report.mjs`＝总线→Xiaomi MiMo manager 单向事件出口（POST /v1/event，Bearer 鉴权读 agent-gateway.json，pid 活性校验防 stale，10min 同键去重合并幂等；退出码 0/2/3/4）。前置＝MiMo 设置 → 实验室功能 → 默认会话。实弹回执 ok:true 落默认会话。
- **用户向新卷《IDE自动接单与唤醒通道指南》**：三形态选型（纯拉/值守器/宿主原生直投）＋bus-watch 值守器定制＋逐 IDE 直投通道（OpenCode api／MiniMax Code sidecar／MiMo agent-gateway／codex queue）＋反向报事＋通道对照与排障速查；README 文档导航/目录布局联动更新。
- IDE 接入实录第 81/82 轮：mcode/mimo 唤醒面终态、坑 15~18、MiMo 默认会话设置路径。

#### Added（2026-11-28 值守器五席成线：mimo 席接入与 gateway 注入态）

- **bus-watch 第五席 mimo（Xiaomi MiMo Desktop）**：宿主首日考据定谳（deep link xiaomi-mimo://、真身 mjs 明文在 %APPDATA%/Xiaomi MiMo/runtime-res/）；正门＝官方 agent-gateway（{port,token,pid}，应用重启 port/token 变，每次重读）：POST /v1/talk（contact_id 定向，sync/async）＋contacts/reply/event/hook 四端点。**池占用 sid 与 gateway contact_id 同体系**——discover 池 sid 即投递地址，精确路由。
- mcode 席三态投递链收官：诊断 sidecar HTTP 首选（三环境变量门控，manifest 落盘退出自动清理）→CDP 留位→拍窗兜底（回落必留痕）；实弹 t-0320 全自动 21 秒闭环零触碰。
- 器侧收尾：discoverMcode→discoverPoolSeat 改名去宿主化（mimo 共用）＋SEATS 注释对齐＋错误文案通用化。

#### Added（2026-11-27 双向闸机器化立项＋章程 v1.11＋mcode 席位线＋工程教训册补欠账）

- **复核标记↔review_tier 双向闸（4990e40→7f24f77，两闸机器化起点；t-0282→t-0318 二犯课机器化）**：intent 带 [复核:L*] 而缺 review_tier 字段→建单拒＋回显正确带法；字段有而缺标记→软提醒聚合；御批出口 [御批:已准] 与敏感门同款；第三通道封堵（acceptance 拼接同扫）；链复核单继承 reviewer.tier（payload 双写防重建面覆盖）。
- **章程 v1.11 §2 最高人事权**：常政拥有一切席位（全局编制席＋项目池席）切换的最高控制权，机器占用护栏不构成对常政明旨的阻却；执行两档＝占用方挂印（首选）/令清席（备份→移除→回执附路径）；agent 未经明旨不得动他席占位。
- **mcode（MiniMax Code）席位线**：桌面端注入面考据终局（四条实证无本地注入门）→bus-watch 第四席拍窗降级态→sidecar 三态链全自动。池席接任体系实证：池席路径不读 takeover，换人两正路＝挂印/令清席。
- **lessons.md 补 §15~18 欠账**（常政结构性裁示：工程教训一律落本册随仓库旅行，个人记忆只存状态）：派检单必带 review_tier 字段／判据数据源先 dump 真结构／外部应用通道考据技法／Windows shell 转义坑族。
- 挑件清账批收尾（御裁「撤场景①」：workspace 存在性判据回归纪律层＋池孤儿污染调序修）；桥降噪（kimi 通道同批 N≥2 合并注入，瞬态失败整批补投）；codex Stop-hook 乙案＋ledger-stats [K] 席位成本月报两拟案实施落地（候触发形态）；CONTRIBUTING 补 worktree「谁开谁收」句。

#### Added（2026-11-26 codex 投单可达性预检器侧化，常政令「先做 codex 预检器侧化」）

- **bus-watch codex kind 增 assertCodexReachable()**（t-0291 教训器侧化）：daemon/桌面端全关时 queue 消息躺队列永不消费（投了白投，单饿死）——discoverCodex 前置进程探活（tasklist IMAGENAME eq codex* 通配，daemon/桌面端/伴生进程任一存活即物理可达），全关 → throw codex-daemon-down → 席级失败降噪（连续 ≥10 轮只写 debug.log），任一进程起来后 pending 自动补投（游标不丢单——与 kimi 心跳判活同语义）。正负双向验证：现役 codex* 四进程放行✓／无进程 throw 分支✓。挂账清一件。


#### Added（2026-11-26 codex 席补验绿＋御史 P2×2 吸收，常政令「把这两个都完成」）

- **codex 席补验绿（t-0293，桌面端在线）**：daemon 推送→认领后 20s 收尾→产物三行齐——直白文案（「收到本单并办理＝验证本身」）一次通过，对比歧义版（t-0291）卡死，文案教训双向验证。三席换防全绿收官：kimi 58s／opencode 84s／codex 补验通过。
- **P2-1 pid 锁 EPERM 区分**（bus-watch acquirePidLock）：EPERM＝存在但无权探→保守拒双开；ESRCH/ENOENT＝已死→接管（实弹难造，逻辑分支级）。
- **P2-3 pending 对账补终态检查**（wake-core judgeSeat）：cursor 未达但 pending 单已全部终态（尾部窗口 task.terminal 行判据）→直接清不重投（终态单重投＝灌死单 cue 噪音，t-0291 实景）。**实测**：假游标 pending=2140>kimi cursor、pendingTasks=[t-0291 已 cancelled]→单次跑清且零重投，御史窗口零打扰。
- 总管换版新码常驻（pid 26600，心跳 roundFails=0）。P2-2 名实已于 cdd2232 检收轮当场修毕销账——御史 P2×3 全清。


#### Added（2026-11-26 值守器合并：bus-watch 单进程多席总管，御批「准→双评→汇集→动手」全流程）

- **tools/lib/wake-core.mjs 判读抽库＋tools/bus-watch.mjs 单进程多席总管**（三 wake daemon 合并，双评汇集 §九 v2 硬门全落）：席级 try/catch 隔离（池章京甲 P0）／Promise 化席位表接口（御史 P1，kimi async 特判保全）／心跳文件防静默崩／workspace 字段预留／持久错降噪（≥10 轮只写 debug.log）／--only 逐席换防／dry 对账 diff（总管与旧三器同账同判 mainSeq 逐行一致）／wake-core 保留 import bridge 禁抄源码。**内存实测：单进程 59.1MB vs 旧三器 188MB（省 2/3）**；加席＝席位表加一行＋kind 实现，零新进程。换防实测：kimi t-0290 绿 58s／opencode t-0292 绿 84s／codex t-0291 链路绿（daemon 拉起→认领→progress→模型轮全实锚）办单收尾因右相验证单文案歧义未走完撤单（教训：验证单须「收到即验证」式直白；投 codex 单前须确认席可达性——常政纠正「我都没开 codex 你就投递」）。首跑三 bug 速修：principalCursor 传函数未求值（pending 死循环重投——御史 P2-3 噪音面实景）/SEATS 引用未定义/discover 二次调用。旧三器退役（横幅＋--watch exit 1 拒绝防双投，单次/dry 保留）；start-daemons.mjs 两件化（幂等实测）。CUE 模板顺手收口常政「看不懂」反馈：自动注入头＋④收尾大白话总结要求。


#### Added（2026-11-26 值守圈开机自启，御批「准」）

- **tools/start-daemons.mjs＋用户启动文件夹 VBS**：登录自动恢复值守圈四件（bus server restart＋codex/opencode/kimi 三 wake daemon）。幂等双保险（bus.lock 单例＋器 pid 锁）实测三器全拒双开原 daemon 续当值；bus restart 两轮实测指纹一致（现役 pid 23632）。schtasks ONLOGON 需管理员（拒绝访问实锚）→落用户级 Startup VBS（静默无闪窗）。VBS 含本机绝对路径（实例数据，开源快照不随行）；start-daemons.mjs 通用随仓。


#### Added（2026-11-26 接印换会话防线：checkin sid 可疑软警告，御批「都做」）

- **server：CheckinResult 加 warning 字段＋opCheckin 三分支 sid 可疑软警告**（t-0285/0286「窗口不可见」事故根因防线）：①幂等沿用分支未传 session_id→警告「沿用旧值 X，投递将路由到旧会话」②传了同值→警告「旧值抄写错误（本案根因），请核对当前会话 id」③新条目与被顶替条目 sid 相同→同款警告。软提示不拒单（server 无调用者真会话真据，硬拒误伤合法同会话重点卯）。实测：同 sid 重复点卯警告如期出现（t-0285/0286 根因措辞入文案）。server 测试 270/270 绿（tsc 5 error 均既有基线，改动区零新增）；bus restart pid=23768 code_hash=7f8ccee15edb。**同轮实锚御史已重新点卯生效：duty 御史条目 tag=session-tag-demo、sid=session_dbfd3239（常政现役窗口）**——tag 顶替而 sid 抄旧值即本案事故形态实录（御史 11:54 点卯 tag 顶替成功但 sid 沿用旧值，daemon 推送全进老会话 56b4e98a，现役窗口零痕迹）。
- **器侧：kimi-wake 推送成功输出增排查提示句**——「若御史窗口未见动静，先核对 duty sid 是否现役会话」（事故排查第一项固化到出口文案）。


#### Added（2026-11-26 kimi-wake 器落地：御史唤醒脱离 dsh，三 daemon 圈成型，御批「建」）

- **新工具 tools/kimi-wake.mjs（323 行）＋watch daemon 在岗**（pid 12404）：判读骨架与 codex/opencode-wake 同源；会话发现＝duty.json doc.duty 键 × isKimiSessionId 主判（坑 14：normalizeDuty 的 routable 是 dsh 形状口径，御史 session_<uuid> 被误标不合法）；出口零新码——复用桥 wakeKimi（instances 心跳判活＋server.token＋transient 不丢单「绝不抛」）。**实弹 t-0286 全闭环 38s**（daemon 推送→御史认领→三查→verdict=pass，「本单即为推送链实弹铁证」）；pending 重投路径自证（换版窗口御史 P2-3 点名的路径把活单补投成功）。首跑两坑实录：doc.duty 键名适配／routable 误杀；运维坑：Git Bash kill 走 MSYS pid 空间杀不动 Windows daemon，须 taskkill //PID //F。实录卷 §三 kimi 行唤醒面改写＋坑 14＋第 74 轮。三 daemon 圈成型：codex 20556／opencode 22796／kimi 12404——四 IDE 全自动唤醒（zcode Stop-hook＋三器），桥降级冗余通道。


#### Checked（2026-11-26 御史 L2 检收 cdd2232【准】verdict=pass）

- **t-0284 检收全程 107s**（claim 74s）：P0×0 P1×0，附 P2×3 择期入待办——①pid 锁 process.kill EPERM 应区分「存在无权探」与「已死」②watch 失败重试为定间隔非退避（实录卷措辞已当场修正）③pendingWakeSeq 对账不查任务终态。御史实测：退出码与 3aebd1f 逐点等价成立／两 daemon 在岗（pid 20556/22796）／文档四审面一致。检单流程自身三课在卷：检单必带 review_tier（t-0282 被宰相层闸拦）／kimi 假依赖定谳（桥=dsh 宿主插件，kimi 投递本质纯 HTTP 直调 200 实证）／cue 点名单号＋命令式跨 IDE 通用（t-0283 不点名未认领 vs t-0284 点名 74s）。


#### Added（2026-11-26 两唤醒器 `--watch` 常驻值守：零 token daemon 化，御批「收编」）

- **codex-wake／opencode-wake 加 `--watch` 模式并 detached 常驻**（常政三问定案：「桥能接 codex/opencode 吗」→判＝能接但工程量是移植＋绑定改造＋分形态＋现役回归，非配置接线；「高频排产消耗 token 吗」→判＝器进程零 token，automation 注入会话才巨耗〔每轮 40–60 万 prompt tokens〕，**daemon 化零耗且 60s 轮询更快**；御批「收编」）。两器同构手术：`runOnce()` 拆分（返回 idle/queued、环境错 throw）＋`--watch` 循环＋**pid 锁防双开**（hook-state/<器>-<agent>.watch.pid，SIGINT/SIGTERM 清理）＋`--interval-sec`（默认 60，下限 15）＋detached 起（node spawn detached＋stdio 落 hook-state/*-watch.log——**勿挂会话后台任务**，殉葬险教训）。单次模式行为与退出码不变（--dry 回归验）＋语法检查过＋dry 无命中各归各位。**实弹双单**：t-0280(codex-demo)＋t-0281(oc-demo) 双 daemon 各自命中各自闭环（时间线见台账与实录卷第 73 轮）。**桥五出口化挂二期**（收编判据：器稳定运行＋秒级刚需），daemon 开机自启策略仍悬。

#### Added（2026-11-26 opencode 唤醒器 `opencode-wake.mjs`：dsh/kimi 同款全自动落地）

- **opencode 走上 dsh/kimi 同一条路**（常政问「opencode 也不能自动接单？不能走 dsh/kimi 的路子吗？」→判读＝自动唤醒本来就是同架构：**桥判读＋IDE 注入出口**，dsh/kimi 天生自动只因桥先建好，opencode 的 v2 prompt API 探明后建器即齐同款）。**新工具 `tools/opencode-wake.mjs`**：判读骨架与 codex-wake 同源（bridge scan/filter 三重抑制＋游标对账＋首装存量扫描＋cue 带定向单号）；会话发现＝桌面端 v2 CLI `/api/session`×`/api/project` canonical 匹配工作区；注入出口＝`cli api POST /api/session/<id>/prompt`（**无单写者闸**，桌面端窗口开着也全自动）；CLI 版本目录自动发现取最新；spawnSync args 数组直传避 GBK mojibake。**实弹全链零人工**：t-0277 静默实锚（纯拉不通自动唤醒）→t-0278 人工 cue 闭环 70s→**t-0279 器首跑全自动闭环 25s**（dry 命中→注入 msg→claim→progress→产物三行→complete→游标对账复查无命中〔不重投〕）。修一坑：`cli api` 输出可直接是数组开头（`[…]` 非 `{"data":…}`）——JSON 解析取先现 `[`/`{`。实录卷第 72 轮＋坑 12/13＋§三 opencode 行唤醒面改写。`opencode-wake` 排产（并入金丝雀值守或独立 automation）候旨。

#### Added（2026-11-26 同类生态调研卷＋opencode v2 唤醒面实弹闭环）

- **多 agent 编排生态调研卷落库**（应常政令「codex 和其它类似项目可学习吸收的点落文档」）：多agent编排生态调研-同类判读与吸收拟案-v1.md——九项目 gh api 当日核验（orca 138k★／paperclip 117k★／ruflo 82k★／vibe-kanban 28k★已自曝 sunsetting／claude-squad 8.9k★等）＋头部五家分家判读＋agy-ext-swarm 精读收录＋**吸收三案候裁**（甲 exec worker 回退〔推荐，业界三头部佐证：orca/vibe-kanban/claude-squad 主形态皆无头 spawn〕／乙 provider 抽象表／丙 exec --json 事件流观测）＋二期灵感五枚（Needs you 聚合队列／外部投单入口／预算治理／stall watchdog 对齐／vibe-kanban executor 源码研读）。
- **opencode 接入测试（t-0277/0278）→ v2 唤醒面发现并实弹闭环**（同卷 §八）：静默实锚（t-0277 无认领＝纯拉不通）后探出**桌面端 v2 架构自带完整注入通道**——`background service`（实测 127.0.0.1:28894）＋`opencode-cli.exe api` 子命令（自带鉴权）＋`POST /api/session/{id}/prompt`；**t-0278 全自动零人工闭环 70 秒**（claimed cue 后 31s→progress→complete＋产物三行齐，as_tag=池章京甲 过身份闸）。四坑实录：两套 CLI 两套存储（npm 1.18.32 vs 桌面端内置 2.2.0 会话互不可见）／Git Bash MSYS 路径转换毁 API path（`MSYS_NO_PATHCONV=1` 解）／直 curl 得 Authentication required（必须走 api 子命令）／不带 `/api` 前缀回 SPA HTML 不报错。中文 cue 经命令行内联传参一发无损一发 GBK mojibake（机理未查，建器纪律＝payload 走文件禁内联中文；乱码中 ASCII 单号仍被模型读出照办＝容错韧性意外实证）。**意义**：opencode 无单写者闸（service 统一分发，窗口与 CLI 并发共存）——比 codex queue+daemon 更干净，乙案落地时实录卷 §三 opencode 行唤醒面应改写为「v2 service prompt API 正路」；opencode-wake 器未建（codex-wake 骨架可复用）留待御裁后。

#### Added（2026-11-26 codex 唤醒面：`codex queue --resume` 正路＋唤醒器 `codex-wake.mjs`，御批方案戊）

- **codex 全自动唤醒链打通**（应常政令「发个测试任务看看」→「没反应」→「notify 唤醒面怎么做」→「再找找其它路径」→「开工」）：**真相勘误**——notify 位被 Codex 商店版自带 computer-use.exe 占用**无需解决**：gh api 实锚 openai/codex 另有 Lifecycle Hooks 新系统（`[hooks]` 14 事件＋`ClaudeHooksEngine`＋Stop 事件 stdout→additionalContext 回注〔默认 2500tok spill 到 hook_outputs/〕，本机 codex-cli 0.168.0 已带），与 notify **不同配置位并存**；且存在更直接的官方注入通道 **`codex queue --thread <uuid> --message <cue> --resume`**。**实弹三连**：①queue 消息＝UserMessage 进会话→daemon（`codex remote-control start`）拉起 thread→idle `start_turn_if_idle` 消费→模型调 bus_status 回报「总线状态空闲…检测到 4 条新事件」✓②**单写者闸实锚**：桌面端开窗持 writer 时 CLI resume 被拒（`already has an active writer`），消息仍入队但桌面端 idle 循环现不拉队列——codex 唤醒的分形态收卷与金丝雀同构③**新工具 `tools/codex-wake.mjs`**：判读复用桥 scan/filter 三重抑制（S1 自产/S2 幽灵/S3 定向）＋游标对账＋首装存量扫描（bus-stop-hook 同源纪律：fail-open／只写 hook-state）；thread 自动发现＝扫 `~/.codex/sessions` rollout 头 `session_meta.cwd` 匹配工作区——两坑在案（meta 首行可达数十 KB，4096 字节截断 JSON.parse 全跳过→改 64KB＋正则抽键；JSON 转义 `\\` 双写须先还原否则路径永不相等）；queue 出口直调 node+codex.js 实体（Windows spawn `codex` ENOENT＝shim 是 .cmd）。**试转定职三纪律全绿**（池章京乙点卯／t-0272 认领-progress-产物-result_ref-complete）。**全自动零触碰闭环终验通过**（t-0276）：投单 133s 后 daemon 会话自动认领→progress→写产物→complete（trial-codex-wake.md「全自动链终验讫 09:48:59」）——链路＝codex-wake 命中→queue --resume→daemon 拉起→模型按 cue 定向单号 bus_claim（config `default_tools_approval_mode="approve"` 解审批闸：实锚「认领定向单时工具要求审批，当前审批策略为 never」）。中间迭代实锚：cue 无单号时模型照章止步「未返回定向新事件…暂无法判断」＝判读正确、信息不足——治法＝命中单 task_id 直接写进 cue（游标携 pendingTasks 重投）。**待办移交**：hooks `[hooks]` Stop 段二期（回合间插单）；桌面端 writer 让位形态；daemon 开机自启策略。

#### Changed（2026-11-26 文档规范批：README 重写＋过程卷归档，按开源标准规范项目）

- **README 全量重写**：修内部自相矛盾两处（目录布局「10 工具」vs 当前状态「11 工具」、「acc-1~40」vs「acc-1~47」——现锚定 **11 工具／acc-1~acc-49（39 卷）**）；「当前状态」从 2026-11-24 刷新到 2026-11-26（补 lease_table／金丝雀送达判据适配／九 IDE 接入成卷／文档三层规范）；文档导航从 7 行扩到全量 11 现役卷＋根目录标准件 5 件＋archive 说明；新用户入口链入 IDE 接入指南-新用户快速上手（d875f80）与 IDE 接入实录-九IDE形状与流程；快速上手补「总线不用手动启动（shim 自动拉起）」与 doctor 体检步；唤醒体系节补金丝雀守夜与送达判据一句话。
- **过程卷归档**：docs/ 主目录 118 份收敛为**现役 11 卷＋sop/**，其余 **107 份过程卷＋e2-答卷子目录（37 JSON）git mv 进 docs/archive/**（保历史；归档判据＝使命已完成的检单/复检/回执/堂议/互评/会审/清账/靶单/拟案/提案/实验记录/执行卷/证红记录；现役保留判据＝指南/章程/SOP/接入×2/规格定稿/唤醒总纲/已知限制/ADR/教训册/E2 对比表/开源卷）。零死链：`scan-deadlinks`「docs/ 根→archive/ 双位任一命中即活」＋活文档 markdown 链接仅 3 处需改（README 阶段收尾×2＋面板心跳需求单——已随重写改指 archive）；归档后实扫 **228 处引用全活**。
- **引用面三处同步**：`tools/export-oss.mjs` INCLUDE_DOCS 删 `政务分级提案-v1`（过程卷不随开源快照——「无例外」原则归档后生效）＋生成模板文案同步；`tools/eval-text.mjs`／`tools/kimi-watch.mjs` 注释指路改 archive 路径。

#### Added（2026-11-25 清账批左相件：挂印审计留痕 `duty.released`）

- **`bus_checkout` 挂印落审计事件**（t-0265 #18，t-0142 时代挂账）：此前 `bus_checkin` 落 `project.activated`（点卯＝激活留痕），而 `opCheckout` 只 `filter` 掉条目——**occupancy 变更在台账里查不到**，只能从 `duty.json` 现值反推，历史即丢。t-0208/0209 复核已定位这是「唯一无痕删除路径」（续卯实验里御史条目无痕消失即走此路）。现补 **`duty.released`** 事件（进 `EVENT_KINDS` 白名单）：payload 最小集 `seat/tag/how/workspace_key`，`how` 区分 `checkout`（全局当值表）与 `checkout-pool`（池 occupancy）**两条路径都落行**——只补一条＝缺口换个位置又活。纪律照抄 `emitActivated`：工作区无法定位不落（不猜）、留痕失败不阻断挂印（fail-open，审计是加法面不能反噬主流程）。acc-48 五测钉契约（白名单／两路径／失败面零审计行／fail-open）＋变异 4 发全红。ops-靶单记录-20261124.md、续卯实验记录-20261124.md、传验回执-续卯修订案修红-t0209.md 三处「挂印无痕」表述同步销账。

#### Changed（2026-11-25 清账批左相件：token P2-6 错误文案瘦身）

- **`wrapError` 主文案 ≤2 行**（t-0265 P2-6）：错误主文案单体常达 130–280 显示列（单条 JSON 一坨长句），每次踩错都付一次满额 prompt 读费。改**拆行不删字**——按既有分隔线「——」拆成「是什么／怎么办」两行；无分隔线但 `details.advice` 在时把 advice 提到第 2 行（指引从 JSON 里挪到正文，更显眼，且 `details` 段不再重复它）。**反目标明令不动**：指引语义是可调试性投资（「修好 config.json 后 bus restart」这类），只许搬位置不许删。`details` 侧长数组截前 3 条＋「另有 N 个未列」计数（P2-6 点名的 `WORKSPACE_AMBIGUOUS.known_workspaces` 场景）。**实测**：全 96 个 `BusError` 站点主文案均 ≤2 行（无例外）；`WORKSPACE_AMBIGUOUS` 5 工作区 587B→483B、7 工作区（zc 实况）630B→444B；全站点字节 **11957→11831B**（净省 126B＝「几乎不省字节，但读起来是两行结构」——这是本单的诚实口径：**目标是行数不是字节**）。acc-49 五测（全量扫站点点数≤2 行／拆行不删字／指引存活／长列表截断＋计数／短列表不截）＋变异 4 发全红。

#### Added（2026-11-25 在飞租约诊断视图：E2 EV-09 御批落地面，三席堂议收敛）

- **新工具 `bus_lease_table`（第 11 个，只读）**：查「谁正在持什么」——当前被持租的单列表（四字段 `task_id/status/lease_owner/lease_expires`）。背景＝W1 `bus_claim` 补句「认领前先确认无人在持」（EV-09 御批）后，dsh 一手核验出 `holding` 判据 `t.lease_owner===me`（bus.ts:2916）——**别人的租约在 MCP 面不可见**（唯一出口是报错包），「看板确认」是空指路；本工具补上真实落点。**三席堂议收敛**（意见卷 dbcc654＋左相反馈 481b121，常政准 lease_table 形态）：dsh 原案「骨架档恒附全局在飞表」不采（紧凑 JSON 实测 88–92B/行、台账全量重放历史峰值在飞 5 张、SK 基线 797B 添 457B 即爆门——翻转 D7 最小暴露裁定）；改**查询式**——查了才付预算（返回体不进 acc-35 恒附门）、暴露阶梯（默认只列调用方观测区／`task_id` 单查全局可达／`all_workspaces=true` 跨区全表限编制内席位）、字段白名单 4 个不带 active_files/owner_history/workspace_root、与 delegated_inflight（委派方视角）正交。**限权判据按「编制内席位」实现**（seats.json agent_id 命中）：左相原文「L1-lead 以上」按 review 字面判会在现编制下自拒 zc-demo（bus-zcode review=L0-self＝链主主力）——按限权意图改判，常政可一句话纠偏。`server/src/shim.mjs` schemas 双份同步（P2-a 一致性断言曾真红后修齐）；工具数量断言 5 处 10→11。acc-47 八测（阶梯/单查/限权/白名单/终态不入表/SK 不渗漏）＋变异 2 发全红（worktree 内跑）。

#### Changed（2026-11-25 批 F：源码指纹改内容哈希，治「同内容异 mtime」假红）

- **`server/src/codefingerprint.ts` 口径改内容哈希**（御批 2026-11-25，t-0234）：原按 `[bin/]name:mtimeMs:size` 计算，把「内容一字未变、只是 mtime 被改写」的操作（变异还原／`git checkout`／编辑器重存／格式化零变更写／`touch`）一律判成「上游总线代码与磁盘源码不一致」。而**审查者做变异证红是制度要求、其标准收尾（还原）正好触发该假红**——两套纪律结构性冲突（t-0230 §八 三席连环踩中、t-0232 同内容 hash 漂移活例 `efc7e2b0f52d`→`4c91a3fed1a6`）。现改为**逐文件喂 `前缀+名+NUL` 与文件内容**，sha256 取前 12 位：同内容恒同值，只有真改内容才变。**`server/src/shim.mjs` 的 `codeFingerprintLocal()` 双份同步改写**（口径一致性由 acc-17 B1-b 钉死）。**实测代价**：src+bin 14 文件 419KB，全量算 2.18ms（旧 0.37ms，增量 1.9ms）；`CODE_HASH` 是 `http.ts:30` 的 module 常量，**healthz 每请求增量 0ms**，增量只在 shim 每次工具调用（相对一次 MCP 往返数十~数百 ms 可忽略）——**故不设 mtime 快路径**，少一层状态、少一处漂移面。acc-17 相应改写：B1-c「改内容必变／只改 mtime 必不变」、B1-g 行为用例反向（只改 mtime 不拦、改内容才拦、还原后恢复）、**新增 B1-h 复现 t-0230 §八 现场**（变异→还原→指纹回原值）。`docs/lessons.md` §10 同步点明此半截已根治、独立 worktree 纪律不放松。

#### Added（2026-11-25 配置严格校验批：外审判读-T3Code 六①修法整批落地）

- **config.json 严格校验（六①修法 1/2，acc-46 九测＋变异 5 发全红）**：`loadConfigChecked`——解析失败→端口回落默认＋**总闸按「关」**＋报警（防「静默开」吃掉回滚路径）；布尔族开关（auto_chain/strict_session/resolve_ws_auto/as_tag_infer）写了但类型非法→安全向生效＋点名报警（缺键维持零噪音）；chain_*_ms 非法报警；未知键点名（`_flag_notes` 豁免）。**doctor 同批改**：坏配置不拿默认端口去探（防探到别人家总线报健康——G 案实验坐实的衍生危险面）。**修法 3 同批**：`config_flags` 恒附 DT/SK 双载体（`auto_chain=on strict=off … port=17341` 一眼见现役开关，防「静默开」变「静默关」）；预算门（acc-1-8 验收 4KB/8KB、acc-6-10 验收 7）将此恒附常量单列记账、协议本体照旧把关。附带：bus.ts:910 水合失败告警文案订正（旧文「GC 已回滚停用」与现行「固化摘要后 GC」不符）。

#### Added（2026-11-25 回执回捞工具＋三张回捞卷）

- **tools/recover-receipts.mjs＋0205-回捞.md**：完成回报的载荷超七天被 GC 且删时不留摘要（每小时一轮，`payloadGcAgeMs`）——三张从未入库的回执（t-0199/0203/0205，指针系已清工作树目录）从事件流外置载荷回捞全文成卷（750/1104/1230 字），赶在 12-01 清理期限前；工具幂等、可复用于其余「只活在事件流」的回执。

#### Added（2026-11-24 自主链条文生效＋批 1b 自动催办）

- **章程 v1.10 落地＋SKILL 同批落（御批 2026-11-24）**：§2 点卯条款改「不得自动点**新**席＋续卯 server 按持有史认定」（甲 sid 相等即续〔静态注入形态有条件成立〕＋乙 agent 一致＋席位×工作区条目存续〔存量口径：仅新挂印条目可用〕＋残条都对不上即失位）；§2 新增「自主链」条；§5.7 交接规则补 `next` 机器声明句；SKILL :44 链内例外／:45 点卯同步／:40 复核声明。程序链：续卯实验（常政配合宿主重启）→判读→L1 复核【须改】→修红→传验【退回】两处必改→修毕→御批。判读卷 续卯实验记录-20261124.md（甲景 kimi 实测命中但系宿主实现非实验证明；丙「重启即清表」被实测排除；残条真实来源＝关机 checkout 清席）。
- **自动催办（批 1b，v4 §3.6，acc-45 七测＋变异 12 发）**：链内单未认领 5 分钟（`chain_nudge_timeout_ms`）或断租后未重领 → 总线以 system 名义建催办单（顶层 `nudge:true`，**不带 chain 不继承链豁免**）；三闸 ≤2 次／间隔 ≥3 分钟／忙席顺延（受方持别的租约不催）；**源单被重领或终态自动撤销**（`task.cancelled` 留痕 `nudge_auto_revoked`，countPending 不虚高）；催办单不进 stall_warnings 告警①、过期无回报候选；**断租受方＝原持有者会话**（`last_holder_sid` 清前抄存）＋催办单 ttl 15min（≤2 次不再退化恒 1）＋`nudge_clock_at` 计时基（防降级刷新挤占）。

#### Added（2026-11-24 自主链批 1：接续代建＋认领豁免＋时限降级＋急停级联，t-0200）

- **自主链（v4 §三/§四 ⑦–㉔）**：`bus_delegate` 新增 `auto_next:true`（**只能设首单**）＋`reviewer:{to,tier}`（开链必填，复核方链主一次声明、全链继承）＋`acceptance:string[]`（≤3 条，原文随单贯穿并声明「裁决只对这几条负责」）；`bus_complete` 新增 `next:{kind:"review"}|{kind:"rework",intent?}`（完成方只声明 kind，不填 to/tier）。
- **接续单由总线代建**（`finishTerminal` 内，不走 `opDelegate`）：绕开 to-self 闸与并发闸，校验自做；created 行 `agent_id=system`＋`session_tag/session_id` 记链主＋顶层 `chain_owner`（重放顶层优先、payload 兜底、行 agent_id 最后——payload 外置缺失时 delegator 仍可恢复）；顶层 `chain_via:{from,by,by_sid}` 为**退回目标取行**真据。
- **认领豁免（§3.4）**：链单（`chain.root_id !== 自身`）对宰相层当值 tag 放行，认领行落 `chain_exempt:true`；只放行 `to_sid` 所指会话（`CLAIM_SESSION_MISMATCH`）；无 sid 退化分支仍放行并落 `claimer_sid_unresolved` 注记；非链内普通单仍拒（反向锚）。
- **to_sid 时限降级（§3.3.5）**：链单 `ready` 且带 `to_sid` 超 5 分钟（`chain_to_sid_timeout_ms` 可配）无人认领 → stage1 改指链主会话（无链主 sid 则清 to_sid 降 agent 级）→ 再超时 stage2 末级无 to_sid＋`chain_stalled`＋`stall_warnings` 按链主聚合一行（现算、链终自消）。新事件 kind `task.chain_redirect`（agent_id=system）留痕。
- **急停级联认链（§3.7）**：`bus_cancel` 命中带 `chain` 的首单（**含已终态**）→ 同 root 在飞接续单一并取消（旧序终态短路在级联之前，回执 ok:true 而链照跑）。
- **链单上限与并发闸（§3.3.8/§3.3.9）**：并发委派闸计数排除链单（链在飞期间链主仍可派满 8 张）；同 root 在飞接续单 ≤8（`chainMaxLinks`），超限在**终态之前**拒且报错指向急停。
- **总闸（§3.9）**：`config.json auto_chain:false` 拒一切 `auto_next`/`next`（关闸不伤在飞单：不带 next 照常收尾）；`_flag_notes` 惯例登记。
- **崩溃窗口自愈（⑲）**：终态事件 payload 落 `chain_next`，重启重放时按它补建接续单，幂等键 `chain_via.from` 保证只建一张。
- **验收 acc-44 廿条＋变异 17 发**：⑦–㉔ 逐条覆盖（⑧ 两种退回目标形态各一、⑯ 真台账喂 wake-core `selectCandidates`、⑰ system 行过两侧名册闸、⑳ 终态 stub/快照重载/外置载荷缺失三面）；`tools/mut-acc44.mjs` 逐发证红——**16 发 RED**，MUT-13b 如实留痕 GREEN（只删 `spawnChainLink` 内幂等键调用不红：载入期补建段另有同源锚，判别力在函数本体 MUT-13）。

#### Changed（2026-11-24 批 S：stdio shim 去 tsx 外层）

- **shim 直启 node**（御批排产）：`node <SERVER>/src/shim.mjs` 直启即可——shim.mjs 纯 JS 零 TS import，旧 `node tsx/dist/cli.mjs shim.mjs` 外层写法纯浪费一进程（实测直启单进程 RSS 76.6MB vs tsx 双进程约 107MB，每挂载会话省约 30MB＋0.4s 冷启动）。`server/templates/ide-configs.md` 三宿主命令行同步改直启写法；已部署的旧命令不受影响（tsx 仍兼容）；shim 内部「后台拉起 bus up」保留 tsx（bus.ts 是 TS 必须经 tsx，且那是总线本体单实例非每会话一份）。双验证：`AGENT_BUS_SHIM_NO_SERVE=1` 装载 OK＋stdio initialize 握手正常回包。

#### Added（2026-11-24 自主链批 0：裁决字段＋回执机检化，t-0195）

- **裁决字段与拒单矩阵（自主链拟案 v4 §3.2/§3.5 写法一）**：`bus_delegate` 新增 `verdict_required?: boolean`（**默认 false**，显式声明而非意图正则——升级前在途单无此键，完成缺 verdict 不拒，历史断点为零）；`bus_complete` 新增 `verdict: pass|revise|reject`（准/需修订/驳）与 `findings: {level,text,ref?}[]`（≤8 条、每条 ≤120 字，落 DEFAULTS 单一来源）。拒单矩阵：声明单缺 verdict 拒／非声明单带 verdict 拒／值域外拒／准或驳带 P0P1 拒／revise 零发现项拒——**校验先于任何状态改写**，拒单不留半截终态。
- **回执机检化（v4 §3.5）**：完成摘要不以裁决词打头时，总线拼 `【需修订】P0×0 P1×2 P2×1 <首段或文件名>`——裁决词＋各级计数**紧贴最前**，故台账 80B 截断永远先切尾段（实测模板 50B）。已打头则不改写（容忍 可准/须改/驳回/准奏 等章程语汇变体）。
- **裁决真据落台账行顶层**：`LedgerRow.verdict`／`findings` 原值随行，不挤 80B 摘要——摘要只承担展示面（可被总线改写），机检（面板/骨架档/外部脚本）读顶层字段。纯加可选字段，不升 SCHEMA_VERSION。
- **验收 acc-43 八条＋变异七发**：①②③④⑤⑥⑥b⑦ 覆盖七项断言（含两条负锚），`tools/mut-acc43.mjs` 逐发证红——6 发 RED（默认 true 只在 payload 侧才可见，任务字面量侧被 emit 同步重建抹平，如实留痕为 MUT-1a GREEN）。

#### Added（2026-11-22~23 冲刺批：会话级身份＋护栏＋唤醒面，38 提交按批归组）

- **会话级身份（P-s3 全案：拟案→御批→实现四批→L1 检→吸收→复检→条文入章全链）**：身份＝**（封号，agent_id，session_id）三元组**——台账五事件 session_id 强制齐（created=委派方会话/承办行=承办者会话各归各）、同席名双会话冒领闸（claim 定格 holder_sid，易主即 `LEASE_SESSION_MISMATCH`）、to 解析升会话级（to=sid 直达自家池席，跨会话委派现模型可达）、认领会话闸 `CLAIM_SESSION_MISMATCH`（to_sid 在场且领方不等即拒）；章程 §1 增身份三元组条文。四例实弹：台账错置冒领（t-0142）/回报投窗（t-0151）/多角色并占/to-self 误拒（t-0167）。
- **面板单账本扩全工作区（bus-panel 0.7.6，常政圈选）**：duty 多账独立水位＋他账首见只养水位不投（防全史重放灌噪）＋他账摘要展示面（「他账 KEYuser：定向 N／回报 M」）——多 zcode 会话并存时投递仍锚本会话账。
- **widget 直投主通道（bus-panel 0.7.5）＋真机靶单一次成功（t-0166）**：宿主内直投＝信任域墙治本（原表述「信任域内无 CLI/哑弹会话/确认框」——【勘误 2026-11-23 二轮外审】「无确认框」不成立：widget 路径实测仍现宿主身份确认框（「插件想以你的身份发送消息」，无人点即应答超时＝0.7.8 重报案近因），0.7.5 治的是 CLI/哑弹两形态，确认框墙见已知限制 #15）；空窗盲区同步治本＝面板常驻零 token 心跳恢复投递。
- **停滞告警 stall_warnings（清账批②）＋SKILL v2.14 三惯例**：名下 ready 定向单超 10min 无人认领（三唤醒通道全哑兜底信号）＋租约临期 10min 断租预警，进 Detail/Skeleton 双接口；派单 lease_ms=3600 提醒/御批独立卷留痕/bus_status 见字即办入册。
- **回报路由直达委派方会话（批二＋P-s3 路由消费）**：wake-core delegationTags 双字段随行 session_id 真据，桥三通道六调用点接线——t-0151 投窗病根（agent_id 级路由分不出全局席与池席）的投递面正解。

#### Fixed（2026-11-22~23 冲刺批）

- **A10 二次回收＋GlobalSeq 双号撞车全链治本（常政排产两件）**：event_id 解耦 seq（`e<seq>-<随机尾>`，回退窗口内 seq 复用不再撞车）＋maxRawSeq 高水位同口径扩段＋nextTaskId 分配即落盘（temp+rename+fsync）＋恢复期任务号同口径抬底＋scan 终态铁证守卫（completed/failed/cancelled 在案永不打 expired）——t-0168 二次回收/t-0169 跨工作区双号两案根因链闭合（acc-38/39 变异证红）；1309 哑弹轮勘误＝「429 限流」实为 GLM Coding Plan 订阅过期包装。
- **payload GC 回滚重裁（常政重裁）**：首版 mtime 7 天 GC 误清 46 个审计真据（payload_ref 是台账永续引用非「写入后不消费的日志」，裁定前提错误如实回滚）→重裁＝固化摘要后 GC（created intent 头 200 字进 payload-digests.jsonl 永不删，水合失败查摘要降级恢复非空 intent）＋告警聚合计数式≤300B 止洪水。
- **面板 0.7.8 回报 at-most-once（常政令「现在修」）＋dist 重建**：宿主对 busy 会话「收下排队但应答超时」被当未送达→节流窗后重发＝重复回报（t-0176/t-0177 中招）→打铃即记 reportedOnce；74c8956 只改源码未重建 bundle＝宿主仍跑旧码（奏报纠错），7ed06ec 重建落 bundle 为生效基准。
- **面板回报重放与游标楔死（t-0157 批「开始」）**：回报行绕 gate 每分钟重入发送窗＋游标 959 楔死新事件全盲→回报分支过 gate＋桥标注真据优先（池占用猜底废止）＋委派行落会话身份真据。
- **池席护栏（立项卷方案 A·御批「全批」）**：checkLeaseSession 四写路径插点＋放行三口（无 as_tag 宽限/本人 tag/同会话多 tag 防御）——堵 t-0142 错置冒领形态；御史检 8/8＋§1.4 判据真源单核化裁决落卷。
- **dsh 面板取色双源（0.13.2）＋桥侧小项攒批（批三）**：未选中卷名对比度近隐形（inherit 挂宿主变量错配，六组合穷举实锚）→var(--ink2) 同源拉齐；心跳粒度 10 分钟化/阈值参数化同源/池报警「算而不报」盲装修讫/dryRun 重放闸绕过堵漏。
- **清零碎＋过程件收拢（2026-11-23 外审线）**：删 _p.mjs 探针残渣与 .agent-bus events.jsonl.bak 幽灵备份（455KB）；检单/回执/复核卷类 38 份 git mv 入 docs/archive（244 份存量，外部引用零死链）。
- **门面文档二批勘误（2026-11-23 二轮外审线，右相执笔＋左相 L1 检）**：README 四处（「外审通过」改如实两轮口径／「任务零丢失」撤改为实墙登记＋唤醒通道 0.7.5 现役形态／模板路径 server/templates→templates／archive 244 拆解 122＋122）＋本卷 widget「无确认框」勘误＋已知限制 #2 补 lease_ms、#16 值守改按需启停制现役口径＋使用指南六处（§7.6 台账双文件判别 events=kind／ledger=terminal——11-23 盯单空转 1h 根因补课／§6 唤醒链 0.7.5 现役形态＋「无人值守」改实墙边界／§2 §5 表格旧称改现役席名／§9 archive 83→122＋122／§8 补 ledger.jsonl 行）＋lessons 补 11-22~23 五课。

#### Added（0.1.0 基线能力面，首发时归入 v0.1.0）

- **总线核心（server/）**：MCP Streamable HTTP server（同机单例，默认端口 17341），
  全局编制＋per-workspace 台账＋会话级当值（seal×workspace）；身份铸制 `bus init`
  （装机级每 IDE 一次，幂等）、总线生命周期 `bus up`、自检 `bus doctor`。
- **项目级身份池**：`bus_checkin`/`bus_checkout` 按项目入座池席（occupancy 带会话
  探活），池编制随工作区绑定。
- **点卯当值制**：会话点卯写当值表（session_id 自报可路由）、上朝制（项目级激活）、
  挂印（离场/超时自动释放）、全局编制席挂印豁免（resident）。
- **自动唤醒三宿主**：dsh 桥（多工作区 busDirs 热插拔＋占用探活＋终态重放区分）、
  zcode Stop-hook ＋面板门铃（哑弹兜底）、kimi hook；三宿主来单即开工。
- **政务分级**：琐务 F／常务 A／要务 S／大政 SSS 四级＋复核阶梯 L0/L1s/L1/L2。
- **配套工具**：面板（席位/台账可视化）、导出净化快照（`tools/export-oss.mjs`，
  泄露面扫描门＋三态自证）。

#### Fixed

- 池占用探活：DSH 形状 conclusive-death 判定，死亡报警只报不清场（桥侧）。
- 池护栏 sig0 改读后取样：探活 await 窗口内 server 写池不再被旧 doc 覆盖丢更新。
- server/package.json：`tsx` 从 devDependencies 移入 dependencies——
  `npm install --omit=dev` 安装后 `bus` 命令不再瘫痪。

[Unreleased]: https://github.com/wenliang9527/CentralSecretariat/compare/v0.2.2...HEAD
[0.2.2]: https://github.com/wenliang9527/CentralSecretariat/releases/tag/v0.2.2
[0.2.1]: https://github.com/wenliang9527/CentralSecretariat/releases/tag/v0.2.1
[0.2.0]: https://github.com/wenliang9527/CentralSecretariat/releases/tag/v0.2.0
[0.1.1]: https://github.com/wenliang9527/CentralSecretariat/releases/tag/v0.1.1
[0.1.0]: https://github.com/wenliang9527/CentralSecretariat/releases/tag/v0.1.0
