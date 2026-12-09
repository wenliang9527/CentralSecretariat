# 工程教训册（随仓库旅行的 durable 教训）

> 原则：**教训必须住在仓库里**——个人助手记忆/某台机器的会话记忆不随 git 走，换机换人即失传；而坑（在代码里）会跟着仓库旅行。本册收录跨会话有效的工程教训，每条给源头证据。治理类纪律（变异证红、测试禁碰真实工作区、偏离报备）见《政事堂-日常章程》§8，不在此重复。

## 1. 等总线任务终态：轮 bus_status，别对盘上台账写「字段相邻」锚

同一事件有两套序列化：**盘上原始行**（`server/src/bus.ts` emit 对象字面量定死键序——task_id 与 kind 中间恒隔 workspace_root，且 ide/session_tag/payload 是条件字段、行间字段集合在变）vs **bus_status MCP 投影**（`server/src/bus.ts` opStatus 的 collected：kind 恰好紧挨 task_id 之前）。照投影形状写盘上 grep 锚＝必落空；再叠 `&&`「保险」复合条件＝短路死票＋until 退出语义反写＝锚就算写对也退不出来。

**【第四层（t-0143 第三例实弹）：锚只盯 `task.completed` 会漏另外三种终态**——长审单运行中 A10 空闲 TTL 过期＝task.expired 终态，completed-only 锚永不够位、空转 80 分钟，而承办者的检单文件早已落盘（活干完了、complete 没打）。**终态锚必须四态全覆盖**：completed／failed／cancelled／expired 任一（server `finishTerminal` 统一 emit 四终态、payload 恒带 delegator）——命中后先读台账判定是哪种终态再处置：expired ≠ 没干活，按章程 §8.6 补账口径收账。】

**【第五层（t-0148/0149 盯单失灵实弹）：锚健康≠盯单健康——后台任务的工作目录不随主会话 cd 漂移**。两单台账 14:37/14:40 已有 task.completed，盯单进程却每 30s 报 `events.jsonl: No such file or directory` 无限空转：挂后台任务时省了 `cd 绝对路径`（前三次 t-0145/0146/0147 都带了），run_in_background 任务从会话基准目录启动、不带主会话的动态 cd。**根治法＝绝对路径文件参数**（grep 直接吃 `/abs/path/events.jsonl`，不依赖任何 cwd——t-0150 挂单 cd 连漏三次后改此法，结构性免疫）。**后台盯单三查**：锚四态齐／文件走绝对路径／启动后 30s 内验一次真命中（读后台输出确认 grep 没报错）——第三查是唯一能兜住前两查失手的（漏查＝盲跑 20 分钟，t-0148/0149 实弹）。]

**【第六层（12-01 二犯，t-0396 盯单第一版）：终态行形态要各验各的——只在 created 行验锚＝半验**。盯单锚写好后在 created 行验证「命中」即挂后台，completed 行键序不同（文本模式 `seq=… kind task_id by=…`、JSON 模式键序又一形）永不命中；且事件流裸面（`~/.agent-bus/workspaces/**/events.jsonl`）在本仓部署形态根本不存在（载荷外置 `.agent-bus/events/`）——锚文件不存在＋`grep -c` 空输入＋下游 `grep -v "^0$"` 假命中＝until 立即假退出报「终态到达」（三查全失手但秒退掩盖了盲跑）。**根治＝轮询锚挂起前先对真实数据源实读一行终态行形态**（`bus.ts log --all` CLI 是部署形态的正确取数面）；验锚要拿**目标 kind 的真行**验，不能拿 created 行代替。]

**姿势（四态版）**：`grep '"task_id":"t-xxx"' events.jsonl | grep -Eq '"kind":"task\.(completed|failed|cancelled|expired)"'`（两条独立管道各查子串、四态一字齐），或直接轮 bus_status（`done=` 汇总行现成）。落笔前先在真实数据源 `grep -c` 验锚命中率；退出判据单条件直写。
**定位**：本姿势是**兜底**不是首选——三宿主回报唤醒链（桥 tick 回报投递）正常时委派方零动作收回报 cue；会话内后台轮询用在跨 IDE 够不着注入、无投递者、调试观察三场景。

## 2. BOM 三处先例：任何「人手/外部工具可能写过」的 JSON 读取都要剥 \uFEFF

PowerShell 5.1 `-Encoding UTF8` 写盘带 BOM；包 json 带 BOM 曾致 DSH 宿主**静默 inactive 不报错**（桥插件 0.2.0 事故）。现役防线：route.readOnDuty／state.loadState／idle.loadGlobalSeats／config.readLedgerManifest 四处读前剥 BOM。改任何包 json 后必须无 BOM 复核。

## 3. 行尾纪律：索引与新文件一律 LF（.gitattributes eol=lf 钉死），改已有文件逐文件保行尾

- 权威口径＝`.gitattributes`（`* text=auto eol=lf`）：索引全 LF；主树工作区存量件有 CRLF/混合（2026-12-03 普查 679 LF／37 CRLF／8 混合）——Edit 类工具逐文件保行尾；自写脚本 rewrite CRLF **存量件**时必须显式 `\r\n`（曾因 LF 翻转触发 400 字符窗口位置敏感断言红）。旧标题「Windows 仓 CRLF」是误导：按字面给 LF 文件写 `\r\n` 会把行尾翻掉（2026-12-02 二轮复检丙14 校正）。
- heredoc/JSON 转义层会吃一层反斜杠（`\\w`→`\w`→JS 里成废转义）——**大段代码一律用结构化编辑工具写入，禁止 heredoc**。
- 两行锚/CRLF 文件里的多行字符串匹配记得 `\r\n`。

## 4. 变异证红纪律（详见章程 §8.2，三条最容易再犯）

- **还原语句必须 try/finally**——assert 中断跳过还原＝变异泄漏入库服役（P0 实锤过：「全套绿≠已还原」）。
- **恒绿变异＝双层防线**，不是测试缺口：config 层校验单独变异不红、tick 层兜底拦住＝设计冗余；此时换**行为差异面**重新锚，不要硬凑。
- **计数口径**：测试运行器对同一失败用例在进度段与汇总段各打一行——「红 N」必须先去重，否则数字虚胖误导锚点密度。

## 5. 假绿三型（验活命令不走目标分支＝最阴险的绿）

- `--version` exit 0 ≠ 目标分支可用（CLI 带 --prompt 走 provider 定位分支，缺 env 一律 exit 1，--version 不走该分支）。
- 目录形式跑测试（`node --test test/`）≠ package.json 显式文件清单（入口差异会假失败/假通过），报数以显式清单为准。
- 旧进程残留：换弹后必验「进程启动时刻 × 文件 mtime」，同父进程判不了就 taskkill 树杀全部会话再验。

## 6. 测试禁碰真实工作区

传真 repoRoot/真 home 路径的测试会往真实台账漏行（幽灵行根因：一个测试每轮套件漏 1 条、累计 28 条才被发现）。一律 tmp 子路径；doctor 台账探针带「外来代计数」兜底可见化。

## 7. 「看不懂的不动手」家族

编制名单不可读→阻断挂印；热插拔清单解析失败→保留现盯防面＋报警；当值表损坏→不碰。破坏性/有副作用的动作，无法核验前置条件时**放弃本轮并报警**，绝不「猜着来」——清空/覆盖比不生效严重得多。

## 8. 心跳语义：重放≠活跃

全量重读（首跑/新账/水位丢失/切段 reset）的历史事件不是活跃证据——刷 `bridge_seen_at` 等于「越重启越不休眠」。判据：首跑/新账整批不计＋reset 重读 seq≤旧水位不计；只有 seq>旧水位的真新鲜业务事件可刷。

## 9. 静态 grep 按名断言动态接线＝「有没有接线」只有真实事件流能验（t-0147 实弹）

拟案 v1 §〇 按 `grep scanWithReports|reportHit` 零命中断言「桥不消费回报」——桥走自己的
`row.report === true` 路径（tick.js:331-350），不叫这个名字；bridge.log 里 `report:true` 实弹
投递成功过。左相三重反证（代码路径＋测试锁＋真机日志）当场推翻。**接线/调用存在性必须用
真实事件流验证（日志反查、运行时探针、端到端实跑），静态 grep 按名字找只答「有没有叫这个名字」
不答「有没有这个功能」**——t-0116/0117/0122 三连（判据在库、接线在消费者自行拼装）的原病即此，
t-0147 是它第一次咬到审稿人自己。

## 10. 共享工作树＝检员与作者的撞车源：变异证红一律独立 worktree（2026-11-23 四起实弹）

11-23 一天四起：复检 stash 卷走作者在途改动；stash 定格了未还原的变异态导致假红两轮；
变异态滞留共享工作树（git diff 空但 code_hash 变）触发指纹闸连环报红。**本条的后半截已于 2026-11-25 由指纹改内容哈希根治（t-0234）**：旧口径按 `mtime+size` 算 code_hash，于是「内容一字未变、只是 mtime 被改写」（变异还原／`git checkout`／编辑器重存／格式化零变更写／纯 `touch`）一律判成「上游是旧码」，把**纪律要求的动作**（变异后还原）判成了事故——越守纪律越容易踩。改内容哈希后这一整类假红消失（实测增量 1.9ms/次调用，只在启动与 shim 每次调用算，healthz 因 `CODE_HASH` 是 module 常量而零增量）。**但独立 worktree 纪律不因此放松**：四起实弹里另三起（stash 卷走他人改动、stash 定格变异态、并行同段互杀）与指纹无关，照旧。根治（本批 A 项落地）：
**检单开独立 worktree（`git worktree add ../<repo>-verify-<单号> HEAD`）做变异/探针，检完
`git worktree remove`；共享主树对检员只读**。并行跑测试前先给端口分段（孤儿哨兵按段清障，
全段击杀会误杀他树测试总线）。另：行尾坑同族——本仓 doctor.ts 是 CRLF、bus.ts 是 LF，
写变异/锚按**该文件实际行尾**取，锚不命中先查行尾再查逻辑（检员曾假绿一轮）。

**现役口径（t-0357 P3-2 补）**：改 `server/src` 下任何文件（**连注释都算**）→ 内容哈希 code_hash 变 → 总线拦工具调用报指纹不符 → `bus restart` 载新码即愈；tools/ 与 docs/ 改动不触闸。

## 11. 盘上锚三查：对文件、对字段、实读一行（t-0179 批盯单空转 1h 实弹）

两套文件两套字段：`events.jsonl` 是事件流（状态字段 `kind`），`ledger.jsonl` 只收终态行
（字段 `terminal`）——把 events 的 kind 判据打在 ledger 上＝语法对但永不命中，盯单空转 1 小时。
**落锚三查：①对文件（终态去 ledger、事件流去 events）②对字段（terminal vs kind）③
`head -1` 实读一行验字段再写判据**。退出判据单条件直写；终态锚四态齐（§1）。后台任务另见
§1 第五层（绝对路径文件参数）。

## 12. 宿主插件发布全环：改了不等于装了，装了不等于跑了（0.7.8 全案）

宿主跑的是**版本化快照**（`~/.zcode/cli/plugins/cache/<market>/<plugin>/<ver>/`，注册表
installed_plugins.json 记 installPath）。repo 改码生效全环＝repo manifest 涨版 →
`plugins/marketplace.json` 清单 `plugins[].version` **同涨（宿主更新检测口径！恒旧则
「可更新」永不出）** → 宿主刷新市场 → 插件页点更新生成新快照 → MCP 新进程换码——五环缺一
不出更新项。panel 源码改后必须 `node build.mjs` 重建 bundle（入口指 dist，改源码不重建＝
宿主仍跑旧码，0.7.8 案原罪）。排障看**面板 state 真身**＝
`~/.zcode/cli/plugins/data/bus-panel@*/bus-panel-state.json`（宿主 ZCODE_PLUGIN_DATA 注入；
`~/.agent-bus/` 同名文件是旧测试残留勿误读）；keys 无 `reportedOnce`＝旧码在跑的铁证。

## 13. 审计/对账两课：口径先讲清，样本边界自报

「通过/零丢失/零死链」这类全称断言，落笔前先验口径与样本：外审首轮没通过就不能写「外审
通过」（README:99 实锚，已勘）；「任务零丢失」被 11 单从未认领推翻；「零死链」漏了带
`docs/` 前缀形态（t-0181）。复核裁决按回执首词统计时，42/77 回执为空要如实报「样本 31/77」。
修死链逐个验目标实位，勿批量替换前缀——「留根活链」（文件按边界判定留在原位的正确引用）
会被盲改改断（t-0181 复扫拦截实录）。门面数字（acc 编号/工具数/archive 份数）随新增用例/
归档批次同批更，入交付自检清单。

## 14. 测试校准两课＋ESM 直路径

①opStatus 会把游标推到现势（事件窗消费）——skFor/断言必须在 opStatus **之前**取或改期望；
②cursor＝全局 seq 高水位，**被过滤的事件也占号**——「cursor===末事件 seq」错-by-design，
应 `>=`。探针实证法：怀疑时在 %TEMP% 落 tsx 探针逐步打点；**%TEMP% 脚本 import 仓库模块须
`file:///D:/...` URL**（裸 D:/ 路径报 ERR_UNSUPPORTED_ESM_URL_SCHEME）。

## 15. 派检单必带 `review_tier` 字段——intent 字面不算数（t-0282→t-0318 二犯课）

`[复核:L1/L2]` 写在 intent 里只是标记；认检级的是 **`bus_delegate` 的 payload 字段
`review_tier:"L1-lead"/"L2-second"`**——server 闸按字段判定。缺字段＝检单发出后承办方
被宰相制闸拦下不误领（t-0318 御史判读：「复核标记写在字面、豁免通道没走对」），空转一轮
再撤销重发。t-0282 首犯、t-0318 二犯，间隔仅三日——**此类「字段 vs 字面」分叉靠记忆防不住，
已机器化落地（双向闸 v2：4990e40→7f24f77，左相两轮检 t-0321 需修订/t-0322 准；acc-52 11 用例，御批出口/acceptance 面/链单继承/软提醒 47 张面全闭合）**。派检单自检三件：review_tier
字段／verdict_required（复核单必带，t-0327 左相附记后另有检级裁决软提醒兜底）／intent＋acceptance
避敏感门词表字面词（2026-11-28 v4 择期批起建单闸两面同扫）。

**引用原卷撞词表课（t-0326/t-0327 双检同判，2026-11-28）**：检单/复审/抽查单引用原卷检单原文时，
intent/acceptance 逐字过一遍词表与 `[复核:L*]`/`[御批:已准` 闸面字面词——v4 把 acceptance 纳入
扫描面后撞词概率翻倍（t-0326 自身即活例：靠手工避词化才过闸）；**否定式验收（「不得触碰
production」「不读取密钥」）同样命中**——恰恰是最该写的安全判据反撞闸（左相实测 7 组写法 5 组
被拦），改写为正面判据或走御批豁免。两条正路＝①引用改转述（如「P2 择期批」→「P2 末轮检」）
②完整文法 `[御批:已准 <yyyy-MM-dd>]`（须真御批，非伪造文法）。archive 卷原文不改（历史真相），
撞词责任在投单方避词，不在卷宗。

## 16. 判据数据源先 dump 真结构再写码——「语义对、源选错＝永不命中」（t-0320 实弹）

**再犯（2026-11-28 盯单线两例）**：①后台盯单 grep 凭记忆写 ~/.agent-bus/workspaces/*（home 下无该目录）——真结构＝**两级**：~/.agent-bus 是 home（principals/seats/seq），每个工作区根下各有自己的 .agent-bus/（events/ledger/state）；②诊断 grep 在 cwd 漂移后用相对路径打进他工作区的流目录读出假 0。**跨工作区排查恒用绝对路径或先 pwd 核 cwd，判据先验一次命中再挂后台**。

bus-watch mcode 席 discover 初版用 `dutySidOf` 当在场判据，三轮投递全空转：**池席占用者
根本不落 duty**（池席 bus_checkin 只写池文件 occupancy——bus.ts 池路径无 duty 写入，duty
是全局席当值表）。二修想按工作区过滤池文件，又撞 `workspace_roots=null`（server 归一名含
hash，池文件无该字段）。终局＝**双闸分工**：discover 只当「在场门卫」（任意池 occupancy 含
该 agent 即过），防错投交 deliver 侧按会话 `workspace_dir` 过滤把关。教训与 §1「锚先实测」
同根：写判据前先 dump 数据源真结构（`python -c json.dumps` 原样打），凡「应该有」的字段
一律视为没有，见过真值才许引用。

## 17. 外部应用通道考据技法（asar 逆向＋开源仓双证，MCode 全案沉淀）

- **asar 未压缩可直接 grep**：`grep -a -b -o "字面量" app.asar` 拿字节偏移，`dd if=... skip=偏移-2000 count=4000` 提上下文；unpacked node_modules 只有局部（主逻辑在 asar 内）。
- **排除法三件套**：`netstat -ano | grep LISTEN` 查端口（监听 pid 用 `tasklist //fo csv | grep "\"<pid>\""` 归属——别用 cut，CSV 逗号内嵌引号会炸）；PowerShell 枚举 named pipe `[System.IO.Directory]::GetFiles("\\.\pipe\")`；注册表 `reg query HKCU\Software\Classes` 挖协议名（deep link）。
- **开源仓优先于逆向**：gh api `repos/<org>/<repo>/contents/docs` 列文件＋取原文，比 asar 里抠 webpack 产物快一个量级（MCode 案：开源 CLI 三入口 TUI/exec/acp＋hooks 体系全在仓里，桌面端闭源部分才需要 asar）。
- **注释宣传≠已实现**：deep link `chat?message=` 在主进程 handlers／渲染层订阅／preload API 三层代码均无实现（遗留设计）——通道定谳以三层代码为准，不以文档注释为准。

## 18. Windows shell 转义坑族（本册 §3 的 2026-11-27 扩充）

- **Git Bash 调 PowerShell**：`$_` 会被 bash 展开——整条命令用**外层单引号**包；走临时 `.ps1` 文件执行最稳（balloon toast 实弹二翻车后定式）。
- **bash 反引号吃 python**：python `-c` 的字符串里含反引号会被 bash 当命令替换执行（内容静默丢失）——写临时文件或用 Edit 类工具直写。
- **PowerShell -EncodedCommand**：`Buffer.from(ps,'utf16le').toString('base64')` 经 Node spawn 传最干净（不经 bash 转义层）。
- **CSV 按列取值**：`cut -d'","'` 不合法（分隔符须单字符）——改 `grep "\"<pid>\""` 全行匹配。

## 19. 告警面（reconcile_warnings／stall_warnings）加行先算 DT 总账——acc-35 门只跑单工作区典型场景，加行成本进不了任何断言（t-0327→t-0328 三连）

同一形状三犯：链断两面相加 ~470B/链、3 链破门（t-0327）；修法①折叠只压平斜率、常数仍 1.84× 门（t-0328 P2-1）；第三条聚合行三工作区 overlap 2669B 破门且历史 46/54 与既有行说同一句修复话（t-0328 P2-2）。**纪律：往两面加任何新行/新阈值前，先加或先过多工作区满额形态的 DT 预算断言（acc-50⑭ 提醒面 dt 全体 ≤2048＋⑭b 链闸面两面告警**线性预算** ≤910＋25B/链——v4.5 采 t-0331 P2-1 推荐口径：绝对阈值余量 245B 只够 1 链增长会假红，线性式链数同抬预算不假红、新字段超斜率余量即红；两点构造自验斜率模型。**教训：条文承诺的灵敏度与算术须与断言实际能力对表**——t-0330 P2-1（2048 余量＝两面各 +300B 不是 200B）＋t-0331 P3-3（「总余量 245B」装不下「两面各 +200B」的 400B，实为单面即红）两犯）**——一行 ~300B 在单工作区看着无害，三工作区就是 ~900B。另：折叠汇总行不得做「见对面」指针（两面同阈折叠＝死指针，t-0328 P2-3）——要么带名单指名（~24B/条），要么查台账。

**第四犯（t-0329 复检）**：阈值 >2 只降了 per-chain 面——杠杆在 scoped 面（n=3 时 939B 是大头）；两轮各拿一半（v4.1 有界化没降常数、v4.2 降 per-chain 没降 scoped）。**改一面阈值前先算两面总账、一次做完**（v4.3 两面统一 >2＋明细行收短＋⑭b 补链面守卫）。


## 20. 修引用/死链前先 ls 目标实存——勿凭引用名推断文件存在（t-0334 收口卷死链 2026-11-28）

御史收口卷依据卷写了一个「docs/ 前缀＋值守二期拟案-v1」的引用串——**简称是不存在的文件名**，真身＝已归档的《值守二期拟案-多项目值守与并行投递-v1》。右相修复时凭引用名推断「是归档迁移问题」，改 archive 位路径即提交，提交信息还写了「258 处全活」——实际扫描仍红（真身不在 archive，是名字本身不存在）。第二发才 `ls` 实存抓出真相。**教训：任何「引用→文件」的修复，动手前先 ls 目标真名；提交信息里的验证结论必须是当轮实测输出，不得沿用预期。**（与 §16「判据数据源先 dump 真结构」同族：这里是「引用目标实存性未验」。）

## 21. 投单三课：intent 认领前不可见／一轮式执行席／宿主确认框（2026-12-01 t-0389/0392/0394 三轮实弹）

- **intent 是「认领后才展开的说明书」，不是「认领前的广告」**：bus_status 骨架档只返回计数＋事件增量，intent 全文要等 bus_claim 的返回值才可见——把认领关键参数（lease_ms 等可选参）写进 intent＝把要求放进执行席够不到的地方，**剧本与参数要求结构性互斥，任何人执行都会在同一处失败**（三轮实弹翻车后 mimo 诊断钉出，比派单方自省深一层）。修＝机制层 21f7e74（值守 cue 自动附 intent 头，≤100 字×前 3 单防洪水——执行席认领前即见要求）＋纪律层双写（cue 带头＋intent 兜底）；**去参数化（用默认值设计流程）仍是第一选择**。
- **一轮式执行席不做多步剧本**：gateway/桥每次注入只触发一轮对话，13min 多步流程拼不成链——跨轮流程靠值守器多次注入拼接，每轮只给一个动作。三轮各卡壳点单看都对（闸拦得对/自撤清账对/改写方式对），拼不成链是派单设计错配非执行问题。
- **MCode 桌面端两坑**：写文件有人工「审阅/撤销」确认框，无人点即挂起（给 mimo 的任务避免写文件步骤）；shell 层 python -c 内嵌双引号被剥（「Argument expected for the -c option」）——查数写临时 .py 再执行。
- **配套课（盯单第四查）**：后台盯单挂起后 30 秒内验一次真命中——锚路径不存在时 `grep -c` 空输入、下游 `grep -v "^0$"` 假命中，until 立即假退出报「终态到达」（t-0396 盯单第一版实弹，§1 第五层「启动后验真命中」条文的二犯）；真路径不在 `~/.agent-bus/workspaces/`（事件流裸面不存在），轮询锚改走 `bus.ts log --all` CLI（行形 `seq=… kind task_id by=…`）。

## 22. 改动一个存储字段的形态前，先 grep 它的全部消费方——报备方案≠消费方清单（#12 v2，3d2cdcf）

#12 报备方案「issued[] 只落 hash＋明文一次性打印」在「要不要做」上已裁，动工后 acc-11 shim 三景全红（21s/6s/1s 超时）——stash 判别确认是本件打红。真根因：**shim 零配置接入（验收 11：IDE 配置只指向 shim，shim 按 name 自取 token）结构性依赖 issued[].token**，方案设计时这个消费方没进视野。明文不可能凭空消失，只能搬家收敛（v2 终形＝tokens.json 专用凭据文件＋四层消费面双读＋幂等迁移，席位零感知）。**教训：改动任何存储字段形态前先 `grep -rn "<字段>"` 全仓消费方（含 shim/CLI/doctor 等非 server 主路径的旁支消费者），方案文档里的消费方清单≠码里真身；全量红先 stash 本件复跑 30 秒定性（基线红 vs 改动红），再谈修。**同类：「测试护栏救场」——acc-11 若无 shim 全链验收，缺口直接上产（重启 IDE 后全席 401）。

## 23. 运维四课（2026-11-29~12-01 零散实弹收拢）

- **`npm run restart` 空转**：package.json 无 stop/start script 时 npm restart 等于没操作（静默无害但误以为已重启）——bus 重启正解 `bus restart`，重启后看 `/healthz` 的 `code_hash`/`started_at` 换新才算数（12-01 深夜误「重启」被旧 started_at 识破）。
- **bus_delegate VALIDATION_ERROR ≠ 未建单**（t-0368/0369 双单课）：校验报错后先对账（bus_status 看有没有半途建出的单）再重发——连发会重复建单；acceptance 上限 3 条、报错先读字段名（field 提示直指超限项）。
- **NTFS ADS 雷**：文件名/标识串带盘符冒号（如 `D:path` slug）在 Windows 落盘成 NTFS 备用数据流——目录看着存在、内容不可见（值守席位 slug 实弹）。任何「路径段拼进文件名」先替换冒号。
- **中文提交信息经文件承载**：`git commit -F <file>`（message 写临时文件）避开命令行内联中文的转义/编码层；`git add -A` 会把无关未跟踪卷一起带上（御史候旨卷两次险些入库）——提交前 `git status --short` 逐文件点名 add。
- **「emit payload＋重放 handler＋live 字面量」三面同字段的恒绿通例**（t-0406 左相提炼）：凡事件溯源架构下 live 字面量被 emit 同步触发的重放重建整体覆盖，live 那处对单测**天然不可观测**（变异恒绿）——承载面永远在 payload＋重放两处。变异记录须固定标注「恒绿＝架构遮蔽，承载面在下两处」，防复检者把恒绿误读成测试无能（右相 M1 记录先例，2026-12-02）。
- **blocked 单拍报建议＝空操作**（t-0406 P1 实锚）：`bus_progress(status:"blocked")` 分支不读 summary，`task.blocked` payload 只有 lease_owner_before——正文零残留、还释放租约。凡「报内容」的动作走 progress 普通拍落台账，「发信号」才走 blocked——**两拍**（章程 §2 拆分纪律现行文）。

## 24. 计数半改四连犯——凡改计数，grep 同串全改＋输出贴卷（2026-12-02 门面审查批，t-0409 左相点名）

acc-58（README:143 漏改）→smoke shell:true 四处（实五处）→.tmp 二十件（实二十二）→CHANGELOG「800+ 字」（实 624）——**同一格四连犯**：改计数口径时只改「记得的那几处」，漏网处当场变成新的「门面 vs 实况」偏差，而本轮主题恰是修门面。左相判词：「值得做成一个可跑的检查而不是一句自省」。**执行纪律：①改计数前先 grep 同串列全仓命中处，逐处改毕复跑 grep 应零残；②grep 同串全量输出贴进结单卷（可复查）；③计数类偏差优先考虑「进扫描器/锚测」而非「靠记性」**——本批乙1 已把「仓路径引用死链」做进 scan-deadlinks 可跑面，同思路可推广。

**12-04 续（同病第四犯＋门面两树口径）：**计数类改动必须在提交前 grep 同串全量并贴出比对（本日三处计数互证着一起停在加例前——「两处一起错、互相自证」形态，单看谁都像对的）；**门面（scan-deadlinks 等）要在主树跑一遍**——CI 的门面行跑在 OSS 导出树（19 篇精选 docs），过程卷不随行，「CI 绿」不等于「主树绿」（lessons §26 同形状：门在，跑的是另一棵树）；行数口径定死 `wc -l` 并随数注明，`split('\n')` 口径混用必重演多基线老病。

## 25. schtasks 用户会话弹窗课＋pid 锁 TOCTOU 课（2026-12-03 值守圈晨间事故，右相自查）

- **计划任务拉裸 console 件必弹窗**：watch-guard 每 5 分钟 schtasks 的动作是裸 node 控制台件，`windowsHide` 只管注册那一刻的 spawnSync、管不住触发时刻——任务调度器在用户会话里给 console 进程配窗（Win11 默认终端＝WT），guard 跑完即退后 COM 嵌入会话窗残留不关；登录补跑＋每 5 分钟一发，两任务并存三小时攒六扇空窗（常政桌面实弹）。修法＝动作包 VBS 隐藏壳（`WScript.Shell.Run "...", 0, False`；Startup cs-daemons.vbs 同款已实证零弹窗）。**凡「计划任务/开机自启」面新增条目，注册动作必须过壳，验收标准＝触发一次桌面零新窗**（POSIX systemd timer 无此问题）。
- **注册面改名要当场清旧名**：`cs-watch-guard`（11-26 手动注册）与 `agent-bus watch-guard`（12-01 install 正名）并存无人知——每轮双弹窗＋登录同秒双拉值守器。12-01「顺手修真」只顾注册新名没顾清旧名；install/status 子命令应顺带查杀已知旧名。
- **pid 锁「先读后写」是 TOCTOU**：acquirePidLock 旧形 existsSync→read→kill(0)→write，同秒多源竞争（登录 VBS 链＋guard 任务们）两边都判「无锁」各自 write（后者覆盖前者）→ 双开；孤儿实例不持锁但扫描循环照跑＝**重复唤醒投单**（非僵尸假象）。可观测征兆：心跳文件两实例轮流写，**心跳 pid≠pid 文件＝有人裸奔**（8:38 查 1936／8:44 查 9804 来回跳实锚）。修法＝`openSync(pidPath,"wx")`（O_EXCL）原子抢占＋EEXIST 探持有者死活（活拒/死接管，限三次防活锁）。

## 26. 「跑过门」≠「走过读者的路」——面向新人的改动，验收固定加「按新人视角点一遍」（2026-12-03 新人路径批，左相 t-0418 §五）

本批三件同型病：改动对象本身改对了，但**读者实际会走的那条路没人走一遍**——章程十三处链接没人点一次（`](docs/archive/…)` 在 docs/ 卷内按文件目录解析成 docs/docs/archive/ 全死，且快照面被剥成纯文字：两棵树都没达成目的）；验收索引五十条链接没人点一次（`](acceptance/acc-XX)` 从索引自身目录解析成 acceptance/acceptance/ 全死）；防漂移断言没人从「真源那侧」变一次（单向 ⊆ 断言在「改真源→同步模板」顺序的第一步恰好全绿）。三条都不是能力问题，是**验收姿势问题**。**执行纪律：凡面向读者的改动（链接/索引/操作指引/工具面文案），验收判据固定加一条——按新人视角把该点的地方点一遍（渲染路径解析按文件自身目录算、真实命令跑一遍、断言两个方向各变一次）；「跑过门」只是下限。**（与 §16 判据数据源先 dump 真结构、§24 计数 grep 同串同族：都是「自报值≠读者实况」的第三形态。）

## 27. 探进程名＝选错层；签名收了构造丢了＝注释所载不变量无人验（2026-12-03 IDE 关闭检测批，堂议 t-0421/t-0422 双卷＋acc-61③ 实钓）

- **乙-原形否决（探进程名判活）**：`tasklist /FI "IMAGENAME eq codex*"` 在本机恒非空——`codex-windows-sandbox-service.exe` 是常驻 Windows 服务（CodexSandboxService/Automatic，与窗口开关无关），照此落地＝**恒判活**，且误报方向是最危险的「该升级时不升级」。真窗口甚至不在 codex* 映像上（ChatGPT.exe 持 MainWindowHandle，codex.exe 子进程句柄为 0）。**判据要选「消费证据」层（乙'）**：目标席是否还在消费（队列积压行数＋最旧行龄／心跳文件龄／service status），不是进程死活。凡拟「探活」类机制，先列全该宿主的常驻后台进程再定判据。
- **busy 免判口径引用要可核**：拟案引「御批 2026-11-25」全仓 33 处御批查无一处涉 busy（出处是对话注入未落仓）——**不可核的引用不当依据**；改引三码位（wake-core busyHold :343-360／bus.ts busyElsewhere :1262-1264／presence busy=inflight :1541），可证可测可回归。
- **emit 顶层键课（acc-61③ 钓出的既有潜伏 bug）**：`emit()` 签名收 `lease_notice` 但 ev 构造体漏 spread——盘上行顶层键恒缺（t-0391 P2 注释所载「顶层恒在」不变量自落地即坏），重放恢复靠 payload 兜底（:applyEventToTasks 先读顶层再读 payload）才没炸。**教训：凡「签名接受某键」的函数，加键时 grep 构造体是否真 spread；注释所载不变量要有锚测试咬（acc-45 当年只断言 payload 侧，顶层侧三年无人验）。**
- **queue 积压是「投了没人接」的直证库**：queue_1.sqlite 躺 61 条未消费 cue（seq 2154×42／2694×16，最老 7 天）无人当信号——乙' backlogBySeq/judgeConsumptionStall 把它变成 presence 信号；清账＝备份后按行龄 >24h 删（任务侧 A10=1h，24h 前的批必终态）。
- **Stop hook 零触发定谳（P2-3 考据续课，2026-12-03）**：`[[hooks.stop]]` 小写＝serde 未知键**静默丢弃**（HookEventsToml rename 精确驼峰 `"Stop"`，events 层无 deny）——「配置挂了没生效」先拿官方 schema 逐字对枚举键大小写；这类病零报错零日志，唯一证据面是行为缺失本身（桌面日志 grep 脚本名 0 命中才钉死「从未评估」）。信任闸＝第二道门（managed 系统层 `%ProgramData%\OpenAI\Codex\hooks.json` 免审绕开）；钩子命令写**绝对 node 路径**（宿主进程环境 PATH≠用户 shell PATH）。考据卷：考据卷-codex-Stop-hook零触发-右相-20261203.md（内部过程卷，不随开源快照）。

## 28. 失位判据的数据源必须是业务事件时刻，读操作心跳会被探针续命（2026-12-03 失位闸个体化批）

判「个体失位」时，任何「每次调用都刷」的心跳字段都是错层证据——canary `--live` 用**他席 token** 连 MCP（tools.ts requirePrincipal 刷该席 last_seen），每日值守巡检就能把死会话天天刷活：账级 `bridge_seen_at` 架空（同账他人活性续命）修掉后，若个体源选 `last_seen_ms`＝**架空换宿主复发**。正解＝新键 `last_active_ms` 只随 **emit 落行**刷新（bus_status 读操作不进事件流续不了命）。同构课：御史实证「台账个体活动时间」逐字对上的就是它；判据选数据源先问「谁会写这个字段、探针写不写」。

## 29. 拆分必须随迁变异锚；锚面要有「在所有门里」的门（2026-12-03 拆分细案堂议，左相 t-0423 钓出）

11-28 拆 `bus/verdict.ts`/`bus/chain.ts` 时 53 发变异锚的 16 发没随迁——from 串字面漂移（缩进/相邻行变化）→ MISS。mut-*.mjs 自带「锚未命中即红」判据，但它们**不在 test-all 矩阵且真跑需 worktree**＝从所有自动门静默掉出 **6 天**（mut-acc43 0/7 全军覆没无人知）。双课：①**搬函数＝同时搬锚**（muts.json 的 file/from 是锚的住址，函数搬家锚必搬家，且重锚须「恰命中一次」自证＋worktree 真跑证红）；②**每类门都要有一行在矩阵里**——有判据没进门＝没判据（本件收口：test-mutation-anchors.mjs 秒级复算 from×file 命中，挂矩阵 22 行）。同构课：acc-17 B1-b「同口径复算」结构性测不到子目录盲区（用实现同款逻辑复算＝互相抄答案），真锚必须**从盲区侧变异**（B1-e：改 bus/gates.ts → 指纹必变）。

## 30. 静默丢参比报错危险；检级单一律 verdict_required（2026-12-04 左相 t-0436 两教训＋三次同犯）

①`bus_progress` 的 inputSchema **不收 `lease_ms`**——续约时长只能由 claim 定；按旧经验传参会**静默忽略不报错**（左相长审单 70 分钟按此失守断租，成果差点进不了台账）。同形状三案同日聚齐：`import { } from` 空 import（noUnusedLocals 结构性看不见）／`bus log --since` 帮助宣称未实现解析后丢弃——**接口收下、行为不生效、无人报警**，比报错危险一个量级。修法：长审单 claim 时传足 lease_ms 或每 5 分钟真 progress 一次；新工具参数「收下即必须生效或显式拒收」。

②**检级单一律显式 `verdict_required:true`＋`review_tier`**（t-0425/t-0426/t-0430 三张检级单同犯）——不声明则 bus_complete 拒收 verdict、findings 依附不上，P1/P2 只能塞 summary，台账裁决面残废。

③判据受众要与消费场景对齐（守卫三裁演进总课）：在线钟是「席位健康」语义，派单守卫问「这单会不会被接」＝单侧事实语义；且单侧还要前置「没有正在处理任务」——判据粒度每粗一层就多一类假信号；判据落地前先盘点仓内已有检测基建（桥侧探活挂印闭环早已在），时间窗永远是扳机不是结论。

## 31. 「认领回执到达」≠「落对窗」；新面接管某维度时旧面全集必须同步排除（2026-12-07 点卯即活 P-c 批，t-0454 实弹被常政截图纠偏）

- **agent_id 级证据分不出同账号双会话**：桥对 t-0454 报「认领回执 30s 到达（认领方 dsh-demo）＋通道=bridge」——全套证据都对，但认领的是 CS 会话不是 ocdup 参议（跨项目接单）。同账号多会话（全局席＋池席并存是池体制常态）下，**session_tag 才是落窗铁证**（串窗 tag=左相／对窗 tag=池参议，台账行可机器断言）。验收判据必须写到「能分辨错的形态」，能分辨对的证据不算数（§26「跑过门≠读者路」的路由版）。
- **单源独权必须贯彻到每一个消费维度的全集**：新面（池派生账本）接管「扫面」维度后，路由面的联合匹配全集若不排除新面属物，双向都污染——池条目混入联合匹配，池账候选被配给显式账当值席（正向），显式账候选也会被配给池会话（反向，调试中实锚）。**凡「A 面接管维度 X」，B 面的 X 全集同步 `filter(排除 A 属物)`，两个方向各写一根锚**（⑦隔离⑧不入面即此）。
- **covered 跳过含自家上一轮的产出＝自遮蔽自摆**：派生面用「现盯防面已覆盖」跳过重派，自家账上一 tick 入面后恰在 covered 里→spec 缺席→被误判「占用已清」自撤。跳过集与判据集必须分开（covered 只防重复派生，「还在不在」用占用真相源另判）。
- **测试替身数据与生产真源同构**：duty.json 写成裸数组、生产是 `{duty:[…]}`（resolveRoute 读 `doc.duty`）→ duty 面全盘静默缺席，判据红绿全错位。替身形状先 `git show`／实文件 keys 对一遍再写（§16「判据数据源先 dump 真结构」同族）。
- **「判据先自证」两次回本**：自遮蔽自摆＋换面条件残留旧变量名（ReferenceError 22 连红），都是跑测试当场咬出——判据跑之前一切「应该没问题」都是未验证假设。

## §32 Phase 2 可靠性批（2026-12-08）——锚判别力三课与回填终态闸

- **「门是绿的」≠「门能咬住它声称咬的东西」（锚判别力课，单条锚三轮演进实录）**：acc-74⑤ 行为锚三版——①yield 总计数：await gunzip（zlib 线程池）期间事件循环空转，setImmediate 探针边角 tick 上万，BATCH 调大到永不触发计数照样 14840-19789（恒真假绿）；②maxGap：右相实测方向反了（真让出 35-43ms vs 无让出 0.6-6.5ms——gunzip 空转噪声恰密集，同步段贡献测不到）；③终稿＝onYield 注入面直连让出点（生产不传零开销），让出次数落窗 [25,200]，MUT-74-B2 首次 RED。**铁律：行为锚改判据必须跑变异证明 RED，且变异要含「语义等价但让语句形态变」的那一型（B2）——只验「删代码转红」咬不住调参绕过。**
- **锚面齐全≠面面齐全——没锚的那一面正是被架空的面（T1 课）**：SX-02「三面同改」（HTTP 端点/CLI/纯函数）只给 HTTP 层配了锚，CLI 层零锚→cmdRevoke 的 pick「被吊销者明文优先」把跨身份吊销伪装成 self，403 闸被完整架空（左相实弹：无 capability 下 exit 0 目标真死）。**凡声明「多面同闸」的件，每面各配直接锚；改凭据挑选策略时先问「闸还看得见这次调用的真实身份吗」。**
- **回填必须过终态闸＋回滚开关是存活底线（RLY-01 实弹 P1）**：首次启用 outbox 的启动对账把全史定向单（t-0072 起）回填为 pending（160 僵尸），值守器逐条投递＝mimo/codex 桌面反复被拉起（常政「一直在打开 mimocode」）。规格盲区：方案卷只想到崩溃恢复（outbox 面新鲜），没想首次启用（全史回填）——**回填语义＝「终态对账（acked/dropped）＋近窗活单（48h）」，且投递三来源（outbox/游标/首装）每源都要终态闸**。止血靠方案卷预设计的 `wake_outbox_enabled:false` 回滚开关（首次实战兑现——回滚面不是装饰，是救火通道）。
- **Windows `fs.rmSync(recursive)` 会穿透 junction 删目标内容**：带 junction 的临时树收尾必须先 `unlinkSync(junction)` 再删父目录（左相复核探针目录漏了这步，顺着 junction 删空主仓 server/node_modules——npm ci 复原＋471 测全绿自证；本仓 worktree 拆解纪律本有此步，临时树上没走完读者的路）。
- **租约豁免门在，执行没挂上＝断租**：施工大件认领用缺省 lease 600s，跑长测试（单条 3-5 分钟）必超时断租（t-0457 首犯：回 ready 5 分钟撞车窗口）。`bus_claim` 的 lease_ms 参数（上限 1h）设计说明原话即「长审单类任务设大防静默断租」——**认领施工单必设 `lease_ms=3600000`**（派单 intent 写明＋施工纪律入卷）。
- **chain 预设的复核不自动流转**：施工席 bus_complete 后 reviewer 侧零事件（本批四件全部如此，全靠右相手动补派复核单）——「预设了复核」不等于「复核会发生」，派单方盯完成节点时把补派复核当作常规动作而非异常处理。

## §33 0.2.3 发布线（2026-12-08）——锚的环境假设、看守器回本与发布面纪律

- **锚的环境假设要兜住 CI runner 形态——「本地绿≠CI 绿」的最后一里**：acc-63⑰ ACL 可读锚（Phase 2 新锚）首过 CI 即红——GitHub Windows runner 的 powershell.exe Get-Acl 探测失败＝probe 设计内安全降级（verdict=unknown），锚硬断 too-wide 必红。本地真机 PS 可用，环境假设缺口本地永远验不出来。修法＝**按环境能力分档断言**（987063a）：探测在→全判据（too-wide＋拒因读权限）；探测不可用→断「unknown 且 detail 点名降级因」＝「探测失败绝不误报 safe」的安全语义本身也锚住——环境差异从「锚的死角」变成「第二条有效断言」。同族课：「快照实跑三面」验的是树形态差异，CI 验的是宿主形态差异，两者都不可互相替代。
- **门面看守器回本＋重锚随迁是重构的收尾动作**：MUT-73-5 from 串在 6006426（dispositionOf 重构）后漂移失配，`test-mutation-anchors` 看守器 0 命中即红（快照实跑咬出）——「拆分/重构必须随迁锚」（§28/§32 同型）再次应验，且证明**锚健康层秒级看守有效**：from 失配不用等真变异跑，复算命中数即红。重锚后仍须 worktree 变异真跑 RED 自证（语义没变也要跑——「门绿」与「门咬得住」两件事）。
- **publish 必须从 candidate tarball 发，不从源树发**：源树 package.json 带 `private: true`（EPRIVATE 拦截是设计——`release-candidate.mjs` ②「移除 private 不改源对象」即为此）。正路＝`npm publish artifacts/release-candidate/<tarball> --registry=https://registry.npmjs.org/`；直跑 `server/ npm publish` 会撞 EPRIVATE，且绕过 candidate 的 sha256/SBOM 审计面。
- **镜像仓工作区态污染**：oss-ci 本地仓曾被工具落 `.agent-bus/state.json`（运行态不该进公开仓）——`robocopy /MIR /XD .git` 每次镜像顺手清掉，但工具「在任意 cwd 初始化工作区态」的副作用面候查写入口（写入口定位后应给 oss-ci 类目录加写守卫或改 cwd 纪律）。

## §34 Phase 3 工程化批（2026-12-08~09）——行为锚、水位语义、双实例覆盖与三环盯守

- **covered_seq 只是任务态的水位，不是「一切副作用」的水位（左相三次修正实录）**：首版裁在共享出口 replay（tx-01a 15/15 假绿、全套红 6——崩溃自愈用例全咬）；二版裁循环顶把载荷水合告警一并裁掉（acc-53③ 红）；终版裁在任务态 apply 一步。根因＝recovered 有三个消费者（任务态应用／台账补账／链单补建），后两者不在快照里必须看全窗。**在共享产出侧裁一刀前，先数清下游消费者各有几个、各自的状态权威在哪。**
- **bench 先行防错改（④原判被 --expose-gc 实测推翻）**：懒加载假设「RSS 高＝任务全驻内存」，实测常驻业务数据 <2MB，大头是 readJsonl 三副本的启动期分配峰值页——流式化即消，懒加载复杂度按实测裁撤。**没有可比数字之前不谈优化收益；实测推翻方案卷原判不是打脸，是流程在工作。**
- **结构锚是纸老虎（t-0482 二检左相变异实证）**：「字样在位」锚在「解析绕过」变异下 22/22 全绿（保留字样＋badFiles 恒空＝假绿复活）。行为锚＝纯函数导出（parseOffending/decideVerdict）＋喂三形态样本实测＋变异恒空 exit 1 判别力实证。**锚写完必须先自证一次；「门绿」与「门咬得住」是两件事（§32 同型）。**
- **工具改 import 面必配主模块守卫（三应验）**：门脚本被 `await import` 时整门执行＋process.exit 带走测试进程（直跑静默 2 行 exit 0 的诡异形态）。isMain 守卫＋function run()。
- **右相盯守断链三环课（t-0487 交付 10h 未检出）**：①施工席干完活没落 complete 回执就收工（信号源没发）②软哨退出通知未送达（harness 后台任务通知缺口）③呈报后回合结束未挂硬闹钟兜底（主因）。**立规：重要在飞单呈报时同步挂硬闹钟；跨回合盯守不依赖单保险。**
- **台账 grep 判据要锚字段（盯守误报变体）**：t-0488 收执事件 summary 含「t-0477」字样→裸 grep 计数把别单当 done。**盯守判据用 JSON 解析 task_id 精确匹配；台账行字段序不保证相邻（§t-0138 同族）。**
- **`--test-name-pattern` 中文零匹配＝文件壳聚合 pass 假绿**：pattern 匹配不到任何子测试时文件级聚合「pass 1」＝什么都没跑。**单跑绿≠用例过；判定以全量 fail 数为准；pattern 匹配性先单独验证。**
- **tsx 双模块实例＝c8 覆盖合并丢失**：微测在主仓 tests/ 直链 server src 的 base 模块（`.js` 后缀写法），与生产链（store.ts 内 `./base.js`）的 `.js→.ts` 映射上下文不同→两个编译实例→c8 只记其一（base.ts 覆盖 68% 假象，纯微测 probe 36 函数 covered=0）。**解法＝微测放 server/tests/ 内用 server 相对路径 import（同生产链上下文）——base.ts 纯微测覆盖 93%。覆盖数字异常先查「同文件是否被两条 import 链加载」。**（12-09 改判：根因是根 package.json 缺 `"type"`＝根树 CJS 语境，见 §35 首条——根级 type 修复后迁徙式缓解不再必要。）
- **门不在批验收面＝暗破无人发现**：coverage job（lint-format-coverage）不在 Phase 3 批验收清单，首期档 70/65/70 在大重构后暗破（base lines 64.35／gate funcs 60）直到提额件重跑才暴露。**新立的门必须挂进后续批的验收清单；「门立了」≠「门会被跑」。**
- **验收判据的构造盘面要先试打红再定稿（⑧-c 补哨三课）**：御史判据「covered_seq 覆盖全部事件」按字面造盘打不红——整段被段选择排除，守卫根本不挨着；落点改为 covered_seq 在段中间＋水位前 created 身处入选段。**复核席给的判据也要施工方试打红验证；打不红的哨是装饰。**
- **敏感门词表六犯（累计误伤 8／真阳性 0）**：判据承重词（生产／格式化）在引述语境反复被咬，每次走转述或御批。常政裁「先维持观望」——后续误伤率若持续走高再启动词形收窄（机器可判的动词形）。
- **派单模板纪律再收口**：派单 intent 漏带验收附带件（阈值提额）＝待办与 intent 脱节，补派即打断在飞施工——**派单时把「本批全部附带件」一次誊全；待办清单与 intent 对表是派单方自查动作。**
- **CI 全 job 秒挂无 log＝账户计费闸，不是代码（0.3.0 发布线 r6-r8 三连）**：annotations 原话「recent account payments have failed or your spending limit needs to be increased」——私有仓 Actions 免费分钟超额＋spending limit 闸＝所有 job 不分配 runner 秒挂（Set up job failure、无 log 无 step）。**诊断路径：jobs API 看 runner 空＋steps0 null→check-run annotations→billing 提示**。解锁＝DX-01 快照仓转 public（public Actions 免费无限分钟）——发布面决策（DX-01）恰好是基础设施故障的解药。顺带：macos arm64 容量告警是次要噪声。
- **快照/发布仓的特殊目录会被 /MIR 吞（.github/workflows 课）**：导出面若不含 .github，robocopy /MIR 会把 oss-ci 的 workflow 删掉＝Actions「无可跑对象」全 job 秒挂。**发布面的目录边界＝「CI 自己也要活的目录」——镜像排除项（/XD .git）之外的特殊目录（.github）必须进导出白名单或镜像保护清单**。0.2.3 靠手动恢复存活，本次制度化。
- **CI 跑绿≠本地跑绿的三层形态（r1-r5 全谱）**：①macOS $TMPDIR symlink 双形态（realpath 归一）；②POSIX 无参 delegate 观测歧义（显式传 workspace_root）；③**测试 wKey 口径与 server registerWorkspace key 口径不一致＝rt.ws 双实例、崩溃注入挂错 ctx（「Missing expected exception」——注入没生效比崩了更迷惑）**——wKey 必须用 normalizeWorkspaceRoot 同源口径；④prettier 配置文件不在发布面＝本地「向上遍历借主仓配置」假绿、CI 无主可借假红 17 件——**测试/门的配置依赖必须随发布面走**；⑤CI checkout 仓（oss-ci）与导出仓（oss-snapshot）是两棵树，**改动落正源再镜像，改副本＝下轮镜像覆盖回滚**（r5：workflow 24 版被 26 版盖回）。
- **npm registry 传播时差不是发布失败**：publish 官方回执（+ @x.y.z 输出）为准，`npm view` 的 dist-tags CDN 缓存滞后 10-30 分钟——复验用回执＋挂延迟哨，别反复重试 publish（重发=真重复发布）。

## §35 清账批（2026-12-09）——根语境 CJS 双形覆盖、取证姿势与豁免只该在真源

- **根 package.json 缺 `"type"` 字段＝根树默认 CJS 语境，tsx 按导入方语境编译目标＝同 URL 双形覆盖条目（coverage 非确定性丢失的终级根因）**：根树测试 import server src → 目标被编成 **CJS 形**（esbuild `__export`/`__copyProps` interop 助手，函数块大而名空）；server 内部链 → **ESM 形**（`__name` 助手）。c8 对同 URL 异形条目合并对不齐：segments 实测 72.58~76.07 逐轮漂移、子进程真实 replay 覆盖整段被吞、ubuntu CI sensitive-gate 59 vs 本地 96（0.3.0 CI r8「平台假象」的真身）。治本一行：根补 `"type": "module"`（动前排雷根 .js 载荷面——本仓只有自带嵌套 type:module 的 wake-core，零波及）。治本后每 URL 单形条目、两轮全量门逐字节一致、segments 72.58→89.51／snapshot→100。**早前「微测迁 server/tests 单链」是点状缓解（翻的是单个套件的导入方语境）；根级修复后套件迁徙不再必要——遇「点状缓解堆了多处」的病，找能一次翻掉所有导入方语境的那个开关。**
- **取证姿势：raw V8 coverage（NODE_V8_COVERAGE）先于理论**：URL 拼写已归一（排除「路径不同」假设）→ `--no-experimental-strip-types` 不变样（排除「原生 strip 抢载」假设）→ 函数名指纹定性（`__export`/`__copyProps`＝CJS interop 形；`__name`＋小首块＝ESM 形）。**dump 一进程一文件、一条目一编译——同 URL 两个形状＝同源被编译两次，直接看比猜快；每轮假设都可用一次 5 秒级 forensic 实验证伪。**
- **挡门豁免只该存在于真源**：`continue-on-error` 从未进过主仓 ci.yml（`git log -S` 零命中），只活在 oss-ci 部署副本＝r5「副本改动非正源」的活证据反过来读——**部署副本 lag 真源时，真源的正解（挡门）不会自动生效；恢复挡门＝重新导出镜像推送，不是改副本**。
- **跨「哨件读账」必须水合外置载荷**：payload>512B 时 events.jsonl 行内只留 `payload_ref`（store.ts:122）——判据只读 inline payload＝所有外置单系统性漏报（kimi-watch 盲区病，12-09 清账修复）。**凡按事件载荷判「发给谁/是什么」的哨，一律走 readPayloadRef 同判据（含越界防护），勿各自手拼 path.join。**
- **门要决定论（CI 首跑实锚追记）**：coverage 门撤豁免首跑，门本体（80/80/70）在 ubuntu 全过，红的却是套件集里两个**时序敏感用例**——16 套件并行在 2 核 runner 上是竞态温床。**coverage 门改串行（--test-concurrency=1）：门红必须只可能意味着真退化，墙钟可以慢。**
- **时序敏感断言要结构成立**：12⑤「三个 writer 都有保留行」在三 worker 无间歇爆发写下是**调度运气**（2 核偏斜下快 writer 整体滚出 keep:3 保留窗，CI 两代同红、本地恒绿）；worker 分 10 拍各歇 50ms——三 writer 全程同窗、末拍必落最新段，断言从运气变结构。**写并发断言先问「什么调度下它必真」。**
- **豁免的掩蔽面比想象深**：continue-on-error 时代连「步内测试红」都被吞（12⑤ 在 ubuntu 红了两代无人知）。撤豁免后现形的红先做历史归因（旧跑同步骤日志 grep 同用例名）再动手——分清「我引入的」与「豁免掩蔽的存量」。
- **SIGKILL 后的 rm 竞态**：总线子进程收到 SIGKILL 到真死之间仍有临终写盘（心跳/state 落盘），恰落 rmSync 扫描窗＝ENOTEMPTY。**helpers 增 rmSyncRobust（async 退避重试）——清场上限是「等死透」，不是「删一次」。**
## §36 开源前审计批（2026-12-09 晚）——临时目录落仓内、登记面三处同批与产物入库翻烙饼

- **测试临时态一律走 os.tmpdir 柵（mkdtemp 相对前缀按 cwd 解析）**：`mkdtempSync("bus-acc12e-")` 相对前缀不是相对 os.tmpdir，是相对 cwd——套件自 `server/` 跑时临时 home 静默建进仓内 `server/bus-acc12e-*/`；测试正常 finally 清掉所以平时看不见，一旦有提交碰巧落在「残留活着」的窗里（7bfc62b 连带提交 hooks.log.1/.2＝事故实锚）就进库。**helpers.tmpRoot 已是正路，新测试写临时目录必须走它；裸 mkdtempSync 调用点过一遍。** 同族防御：`.gitignore` 的 `*.log` 罩不住轮转后缀（hooks.log.1 不以 .log 结尾）——ignore 规则要想「产物的全部形态」。
- **登记面三处同批：变异表新增＝SUITES＋导出白名单＋锚门实跑三锚齐**：mut-acc75.muts.json 当天只跑了 mut runner 证红，没有进 test-mutation-anchors 的 SUITES（止于 tx01a）也没进导出白名单——本地与 OSS 树**双静默**（锚门根本不知道这张表存在＝守卫形同虚设）。守卫类的注册面分散多处时，「新增件漏登记」不红只哑；**新表新守卫落地时逐处 grep 登记点清单，且当日跑一次锚门确认「它真的在守」。**
- **快照仓工作树内跑 build＋git add -A＝产物入库翻烙饼**：oss-ci 树里 51 件 server/dist 构建产物被某次陈年同步收进 HEAD（此后每轮 /MIR 删工作树、HEAD 一直背着 28k 行死重）。同步流的家法「/XD server\dist 防翻烙饼」防的是**带出去**，防不了**早就在里面**——审计公共仓要查 `git ls-files` 里的产物/运行态形状，不是只看工作树净。
- **发布正路实锤（release.yml 不随快照）**：release.yml 只活在主仓且静态锚带 skip 分支；OSS 仓实际发布＝本地 `tools/release-candidate.mjs`（读 server/package.json 单真源，tgz＋SBOM＋SHA256SUMS 三资产）→ `gh release create vX.Y.Z --target <CI 绿 SHA>`。**CHANGELOG 升段留空 Unreleased 段是锚咬的硬规矩（「Unreleased 只出现一次」）**——升段删头必红。

## §37 DSH 插件批（2026-12-09 晚）——指纹域分叉、注册面写穿与 shim 陈旧三形态完整版

- **同一份「码」的两面算出来两个 hash＝结构性死挡**：指纹闸的比对面按进程形态分叉（bundled 报 dist 产物集、源码态 shim 报 src 集）——bundle 字节≠src 字节，**两域永不交汇**，再叠加「同一错配组合只报一次」的防刷屏设计，闸退化成「每个 shim 进程第一调必红、之后静默放行」：左相每重开会话点卯第一笔必红（「很多次总线错误」真根因），而本席 shim 进程长命（首调红过一次）长期无感＝**病在别人脸上，自己看不见**。治本＝build 落盘 build-info.json 烙「build 所依据的 src 指纹」，bundled 进程报烙值——形态无关同值。**课：凡「按形态分域」的校验，先问两域有没有可能永不交汇；防刷屏的一次性放行会把你最需要看见的信号静音。**
- **测试写穿全局注册面（acc-70③ 单点修后的面级洞）**：acc-65③⑤/71⑦ 真写 applySetup 无 HOME 隔离——快照树跑测试时把**全局 runtime.json 写穿指向快照树副本**（version/净化树 hash 双陈旧）＝全体经稳定 launcher 的会话 shim 系统性跑旧码。定谳手法＝**重放实验**（重跑可疑套件、盯 runtime.json mtime 动不动），一轮 23 pass 即实锤，胜过按时间戳考古。守卫＝文件级 AGENT_BUS_HOME（比逐用例点修稳，新增用例默认被罩），判据＝重放全绿且 mtime 纹丝不动。
- **shim 陈旧三形态完整版**（补 12-09 续课）：①server 跑旧码（restart 愈）②会话 shim 副本逻辑旧（重铸 launcher＋重开会话愈）③**稳定 launcher 的 runtime 指针被写穿指向异仓副本**（refresh-runtime 愈；本批新形态——指针本身是稳定设计，指错仓比指向旧码更隐蔽：shim 逻辑、version、指纹面三处同时错）。三层各有治法，报错文案要能分辨是哪层。
