# Changelog

本项目所有对外可见的变更记录于此。

格式遵循 [Keep a Changelog](https://keepachangelog.com/)，版本号遵循
[语义化版本](https://semver.org/)。发布以 tag `vX.Y.Z` 标记（tag 与本卷同节对齐）。

**版本基线（2026-11-28 起）**：版本号单真源＝`server/package.json`（代码侧 `VERSION` 运行时读包，
不另写字面量）。首版 `[0.1.0]` 为首个基线版；首个 tag `v0.1.0` 随开源发布一并打（时机不前移）。
0.x 阶段节奏：小功能 +0.1、修 +0.0.x，1.0 候 API 冻结。server 版本与 zcode 插件（bus-panel 等）
版本轨道相互独立，不对齐。

## [Unreleased]

工程门批：不改变任何对外行为，补的是「看守」与「发布纪律」本身。

### Changed

- **插件的 .js 源码纳入静态检查**：约 1.2 万行插件源码此前不在任何 lint 面内（规则面只收
  `.mjs`），未定义变量、声明未用、重复键这类错误可以静默进包。现在按运行环境分别给全局
  （服务端文件只有 Node 全局、浏览器端文件只有浏览器全局），并清掉 8 处已存在的未用声明。
- **CI 配置补齐**：令牌最小权限（`contents: read`）、同分支并发取消、各 job 超时、
  npm 下载缓存；`checkout` / `setup-node` / `upload-artifact` 升到 v7
  （v4 已被 GitHub 强制切到 Node 24 运行并告警）。

### Fixed

- **发布候选生成的临时目录改落输出目录旁边**（`artifacts/` 内，已被 .gitignore 盖住）。
  此前取系统临时目录，在受限沙箱里「装完依赖就出包」会因写不了系统临时目录而失败
  （2026-12-13 发布实跑连败 4 次）；现在出包后自动清理，不残留构建残渣。

## [0.3.5] - 2026-12-13

发布包卫生批：不改变任何功能行为，只清理随 npm 包发出去的东西。

### Changed

- **npm 包不再携带源码注释**：此前构建产物把维护期的源码注释原样打进包里（含大量内部
  任务编号）。现在构建剥离注释，包内文件全量受「零内部任务编号」门禁约束。
- **错误提示与工具描述里的内部批次注记已清除**：敏感门拦截、租约校验、点卯告警、
  启动对账等 13 处文案只删注记，要义不变。
- skill 条款正文里的内部任务编号已清除（条款语义不变；已读过的 agent 会重收一次正文）。
- 安装体积 **2.07 MB → 0.75 MB**，压缩包 584 KB → 209 KB（明细见 Removed）。

### Removed

以下发布物不影响使用，从包内移除：

- `dist/http.mjs`：无加载方的死产物——HTTP 服务由 `bus up` 载入，早已包含在 `dist/bus.mjs`。
- `*.map`：包内不含源码，sourcemap 的映射目标是断链。
- `bin/bus.ts`：启动器优先用 `dist/`，包内也没有 tsx，源码入口是死重量。

### Fixed

- **npm 包不再携带本机真实 agent id、session tag 与机器路径**。公开仓经导出器净化后才发布，
  但发布候选此前一直从主仓生成，绕过了这一步——0.3.4 及更早版本的包里都有这些内容
  （受影响的只是插件默认值与示例里的 id／路径）。现在 `tools/release-candidate.mjs` 只从
  公开快照树出包，发布包与 Release 的 tag 同源；对使用者无功能影响。

### 维护者向

- `tools/release-candidate.mjs` 新增 dist 新鲜度闸：打包前在临时目录重新构建，与现成 dist
  逐字节比对，不一致即拒发（防「改了源码没重建」把旧码发出去）。
- RELEASING §6 写明出包目录在公开快照仓内（在主仓运行会被拒绝）；快照 `.gitignore` 补
  `artifacts/`，发布候选不会被下一次提交带进公开仓。
- 构建更稳：`build.mjs` 换目录遇到 Windows 瞬时占用（杀软／索引器扫新产物时报 EPERM）自动重试；
  构建锁记录属主，持有者异常退出后留下的锁会被后来者自动接管（此前须人工删锁）。
- 本卷首个基线版的原始终稿（245 行逐日开发条目）归档到主仓过程卷，正文只留指引。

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

首个基线版。能力概览见 [项目介绍](docs/项目介绍-一页看懂与快速上手.md) 与
[总线使用指南](docs/总线使用指南-框架与流程图-v1.md)。

本版的原始终稿（含 2026-11-22 至 11-28 的逐日开发条目，共 245 行）已从本卷移出，
归档于主仓 `docs/archive/`（文件名 CHANGELOG-0.1.0-首个基线版.md）；公开快照不带过程卷，
全文见 git 历史中 v0.3.4 及更早的 CHANGELOG.md。

[Unreleased]: https://github.com/wenliang9527/CentralSecretariat/compare/v0.3.5...HEAD
[0.3.5]: https://github.com/wenliang9527/CentralSecretariat/compare/v0.3.4...v0.3.5
[0.3.4]: https://github.com/wenliang9527/CentralSecretariat/compare/v0.3.3...v0.3.4
[0.3.3]: https://github.com/wenliang9527/CentralSecretariat/compare/v0.3.2...v0.3.3
[0.3.2]: https://github.com/wenliang9527/CentralSecretariat/compare/v0.3.1...v0.3.2
[0.3.1]: https://github.com/wenliang9527/CentralSecretariat/compare/v0.3.0...v0.3.1
[0.3.0]: https://github.com/wenliang9527/CentralSecretariat/compare/v0.2.3...v0.3.0
[0.2.3]: https://github.com/wenliang9527/CentralSecretariat/compare/v0.2.2...v0.2.3
[0.2.2]: https://github.com/wenliang9527/CentralSecretariat/compare/v0.2.1...v0.2.2
[0.2.1]: https://github.com/wenliang9527/CentralSecretariat/compare/v0.2.0...v0.2.1
[0.2.0]: https://github.com/wenliang9527/CentralSecretariat/compare/v0.1.1...v0.2.0
[0.1.1]: https://github.com/wenliang9527/CentralSecretariat/compare/v0.1.0...v0.1.1
[0.1.0]: https://github.com/wenliang9527/CentralSecretariat/releases/tag/v0.1.0
