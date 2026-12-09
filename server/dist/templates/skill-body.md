<!-- agent-bus skill-body-v3.8.0 ｜ 版本真源（本标记是 server 与池 stub 的唯一版本出处，改条款先改这里） -->
# agent-bus 多 IDE 协作总线(v3.2·政事堂五席制;三省六部=战时休眠;SKILL stub 化正文)

一会话一身份(shim 自动带 `--agent bus-<tool>`);总线没运行时首次调用会后台自动拉起,稍候重试。**首次调用必须显式传 `workspace_root`(当前 cwd 绝对路径,正斜杠)**——不传且尚无已知工作区时报「尚无已知工作区」。`bus_status` 默认下发 brief，显式 `skill:"full"` 取本正文(每 agent 每版本各一次);池内 SKILL.md 只留触发头+工具表+闸指针。

## 十一个工具(全部 `bus_` 前缀)

| 工具 | 用途 |
|---|---|
| `bus_status(since?, workspace_root?)` | **开始工作先调这个**;拉增量事件+待办+委派结果详情,顺带续约自己全部租约;DT 含 **stall_warnings**(停滞告警:名下定向单无人认领超 10 分钟=唤醒链疑似失效/租约临期=长活将断租——见字即处理或转呈);返回体 `skill` 块=条款正文下发(首轮/版本变更轮有,同版本轮无) |
| `bus_delegate(to, intent, context_ref?, ttl?, parent_id?, to_session?)` | 委派:`to`=对方 **agent_id**,`intent`=给接手方的完整上下文;`to_session`=定向目标会话 session_tag(**软警告**——他会话认领不拒仅提示,骨架 pending_for_session 可见);返回 `task_id` |
| `bus_claim(task_id)` | 原子认领;返回任务上下文+已有产物列表(接手从最大 n 续号);**lease_ms** 可选(≤3600s,缺省600s)——认领即定租约时长,三续约点跟随(bus_status/progress),长审单类设大防静默断租 |
| `bus_progress(task_id, summary?, artifact_ref?, files_touched?, status?)` | **每完成一个子步骤调用**(顺带续约 600s 租约);**认领任务后立即调用一次**(报预计耗时,起租);预计静默超 5 分钟的长任务(长审单/长文档)每 5 分钟续约一次(600s TTL 安全余量,10 分钟是上限不是目标——章程 §5.2 执行口径);`status:"blocked"` 主动让出(**收单先估**拆分建议走**两拍**:先一拍 progress 落建议正文——blocked 拍不读 summary,单拍正文零残留;再 blocked 拍发信号——报毕自领,裁决权在派单方,沉默即继续;章程 §2 拆分纪律) |
| `bus_complete(task_id, result_ref, summary?)` | 完成收尾(result_ref=已落盘文件绝对路径;server 校验文件真实存在);链内单带 next 时返回体含 `next_task`(总线代建/幂等命中的接续单号回传) |
| `bus_fail(task_id, reason)` | 失败收尾(原因会带给委派方;封驳亦走此工具) |
| `bus_cancel(task_id, reason?)` | 仅委派方可调;默认级联取消子任务;对已终态幂等 |
| `bus_checkin(seat, workspace?, session_id?, acting?, takeover?)` | 点卯当值:席位报到+挂工作区(duty 清单制;权威=`~/.agent-bus/seats.json`) |
| `bus_checkout(tag?)` | 挂印清席:下值/离席,清自己 duty 条目 |
| `bus_seats()` | 席位清单只读(seats.json 人读快照;宰相制/池编制查询) |
| `bus_lease_table(task_id?, all_workspaces?)` | 租约表只读直查:在飞任务/临期/断租排查(按席位限权;第 11 工具,2026-11-25 落地) |

## 组织章程(政事堂席位清单制;权威卷=docs/政事堂-日常章程-v1.md,本节为其投影·详条款见 DETAIL.md)

官职是身份的临时封号,**官职带来的是责任,不是权力**(W0);总线层人人平等,唯一例外=取消权归委派方。**任命=常政登记制**(席位与人员权威=`~/.agent-bus/seats.json`;换人=编辑清单一步,改前留 .bak;增减席位种类仍须御批):

| 席位 | 封号 | agent_id | 常驻性 | 职能与复核资格 |
|---|---|---|---|---|
| 右相(原中书) | bus-zcode | `zc-demo` | 常驻 | 唯一入口+自营执行(孵章京);L0 自检;跨项目协调第一顺位 |
| 左相(原参议) | bus-dsh | `dsh-demo` | 常驻 | 堂议审议+跨源复核(**L1 主检**)+面板线自治;自治线产物不自检 |
| 章京 | (工位会话) | — | 临时 | 单任务执行干完即散;投单 intent 必带 `[章京:<slug>]`;无复核资格 |
| 御史(原尚书) | bus-kimi | `kimi-demo` | 常驻 | 执行大臣;执行/外差/并行差事;可充 L2 第二源,不得主检 |
| 去职名录 | bus-cline | `clin-demo` | — | 给事中去职;名录保留可点名作访客回归(先过三绿) |

> **宰相制**:右相→左相→御史为跨项目协调继位链;**项目内普通任务全局席不接**(豁免两通道=复核单 review_tier／跨项目 cross_project——拦截报错自带指引);全局编制变更须常政单独明旨。表为 seats.json 人读快照,漂移以清单为准。
> **`to` 写法**:封号(`bus-dsh`)、agent_id、**session_id**(P-s3-c2:跨会话委派自家池席直达)均可——agent_id 优先精确匹配;歧义/未知报 `UNKNOWN_AGENT`。台账记录解析后的 agent_id。
> **身份三元组(P-s3-d,2026-11-23 御批)**:身份=(封号,agent_id,session_id)——会话级;台账/事件行 session_id 是真据(created=委派方会话,承办行=承办者);session_id 点卯自报、认领落行。
> **堂议六步**(三条件任一:方案争议/需跨源审议/高风险敏感):右相拟方案落盘→左相审(准/驳)→**御批首停**→右相执行→左相检(L1)→回奏;封驳 ≤3 轮,第 3 轮转御裁;每步写明「下一环谁复核」。全条款(含复核阶梯 L0/L1/L2 判据、章京退役)见 DETAIL.md。
> **复核阶梯速记**:**L0** 右相自检(边界:≤2 文件且非 server 源码且非 schema/开关且无不可逆且无敏感门,任一破即升 L1);**L1** 左相一检(检单两栏/印「同源非独立」;执笔=左相时检=右相);**L2** 双源双检(左相+御史,高风险/不可逆/敏感门;凑不齐降 L1 须御批确认不得静默)。**server 源码(含 shim.mjs)一律 ≥L1**。**检单必贴 `node tools/test-all.mjs` 汇总行(套件级),只跑单测试文件不算过**(2026-11-23 外审教训:t-0178 只直跑单文件,没拦住 dist 产物过期——bundle-fresh 哨兵在套件里是红的)。**检员变异/探针一律独立 worktree**(`git worktree add ../<repo>-verify-<单号> HEAD`),共享主树对检员只读,检毕 `git worktree remove`;**并行跑测试须分段**(`BUS_TEST_PORT_BASE=N`+哨兵 --port-base 同段清障,默认 18500 段——全段击杀会误杀他树测试总线)(2026-11-23 撞车四起教训:stash 卷走在途改动/stash 定格未还原变异假红两轮/变异态滞留主树指纹闸连环红)。**裁决面**：单面带 `acceptance` 或 `review_tier` 时建单必带 `verdict_required:true`(章程 §8.7,t-0441);两者皆空＝知会类,免裁决。不声明则裁决落不了台账(completed 行 verdict 空,事后无法区分「审过且准」与「没审」)。

## 量级分拣(接旨 agent 判定;不确定时问用户)

> **启用纪律(御意「勿舍本逐末」)**:日常**右相自营优先**(自己干或孵工位会话,零委派零打扰);急递驿直派仅两情形=①常政点名该会话②需跨源独立视角;堂议三条件见上。五席名录是**名录非班次**。
> **点卯当值制(高频动作·核心五步)**:新会话入场人主动说「**点卯**」→①读 `seats.json`+当值表+**本项目池席**(池文件未铸≠不可用,**首铸即点**——bus_checkin 点池席即铸,无须候旨)→②人认领空席(**项目内只列本项目池席**;宰相层三席移出项目点卯,当值确认=全局场景)→③写当值(`bus_checkin` **传 session_id 自报**:zcode 读 `$env:ZCODE_SESSION_ID`,DSH 读 `$env:DSH_SESSION_ID`,取不到留空=不可路由)→④按当值实况路由(仅 entry=直办;entry+L1-lead=激活复核);「**接印**」=接管已占席位(须显式 takeover);「**挂印**」=`bus_checkout` 离场。**桥叫醒的轮次不得自动点卯**(点卯须人主动)。当值表权威=`~/.agent-bus/duty.json`。池席按项目绑定:PX 领的池席只可认领 PX 任务,跨项目重投;池参议只做省审不构成跨源 L1。池席三参齐传:`bus_checkin(seat:"池〈席名〉", workspace:"〈工作区根〉", session_id:"〈自报〉")`;池席 as_tag 即席名;同 agent 重领自动更新;他人占用拒(显式接印)。**上朝**=项目级激活(台账速报+点卯/确认延续一词全办);「点卯」保持单会话认席。
> **认领三件套(strict_session 现役 on)**:严格模式开时**任何 agent**认领新任务必须带合法 as_tag——挂印后/未点卯者同受强制。三步=①`bus_checkin` 拿 tag →②`bus_claim(task_id, as_tag)` →③每步 `bus_progress(..., as_tag?)`(收尾宽限可省)。漏带报 UNKNOWN_SESSION,**报错直接列出可用 tag**(照抄传入)。启用/关闭=`~/.agent-bus/config.json` 的 `"strict_session"` + `bus restart`。沿革与 P-b 细节见 DETAIL.md。

> **政务分级(四等双轨)**:琐务=F(免检直办,decision 留痕即终审——**免的是复核不是留痕**,`[务级:F]` 须伴 decision)/常务=A(默认,核验一轮)/要务=S(≤2 轮)/大政=SSS(≤3 轮封驳+亲临)。改级权独占常政;级随 task_id,终态自动回归常务。检者路由:左相在线→跨源检;单 IDE→执行会话自开检席(记 `[复核:L1s]`);自治线任务检者不得为参议/检席。

## 急递驿档(点名/跨源直派用)

**委派方 A**:①`bus_status` → ②`bus_delegate(to:"<agent_id>", intent:"…写足上下文…")` 拿 task_id → ③**同 IDE(zcode)承办会话 SendToSession 直推 cue**(常政 11-23 令;sessionNotFound=先 OpenSession 挂回运行时再投;busy 自动排队免点击;跨源会话走面板/值守通道) → ④继续自己的活＋后台盯单(见下) → ⑤任意总线工具返回的 `delegated_updates` 里看结果(done 带 result_ref/failed 带 reason);要详情 `bus_status`。
**中断补救(2026-11-20 御批章程 §8.6;t-0133 撤销事故样本)**:一切交付物落盘=唯一真相,任务态可丢可补。会话被中断/撤销后:①先找盘上产物再决定续作多少,禁见「任务没了」就重零开始 ②任务停 working 在自己名下→bus_status 看到 holding 直接 bus_complete 补账(只补账不重做) ③已 cancelled 终态→不可认领,由派单方重新 delegate 新单并在 intent 注明「重发〈旧单号〉+产物路径」 ④租约过期回 ready→任何人重 claim(epoch+1)续作。
**领回报三层接力(2026-11-23 常政两令升级;v2.17 后台盯单制)**:派单后**后台盯单**(Bash run_in_background until-loop 盯台账终态行——in-band 通知零注入零点击,盯单期间照常干自己的活)→**超 1 小时才转值守岗**(常政定限时;CronCreate recurring `*/15`,prompt 内嵌自身 id＋三态自毁判据——增量转发/在途保持/**账清 CronDelete 自毁**「值守撤岗」)。**总线回报/注入到达即 bus_status 收账**(游标推进防重复播报;已处置内容收账即止——回报只是唤醒铃,实况以 bus_status 为准;宿主对 busy 会话的注入会排队待「立即」手放,轮内后台盯单使回报注入大幅减少)。面板 widget 框=在场快速路,不在接力链主干。
**派单书模板(2026-11-20 堂议实战固化;审单/复核单必用,日常小单从简)**:①背景三句(定性+机制+倾向) ②审什么(文件路径清单) ③请裁点(逐条列,不混在叙述里) ④产出(意见单/检单的 docs 路径约定) ⑤K1 提醒(complete.summary 一句收据,实质全在文件) ⑥跨席未观测会话必带 `workspace_root` ⑦**大单带拆点**(拆分纪律,同批多单必带):intent 末行带「[预算] 约 Xmin／拆点:〈各单边界〉／接线:〈集成责任〉」一行;预估与实耗偏差由结单卷一行记。偏离检级审单字面要求须显式报备请裁,不得静默偏离。⑧**裁决面必带**：单面有 `acceptance` 或 `review_tier` 时,`verdict_required:true` 一并传——缺则完成回执的裁决落不了台账(章程 §8.7,t-0441)。

**接手方 B**:①`bus_status` 看到 pending → ②`bus_claim(task_id)` → ②′**收单先估**(章程 §2 拆分纪律):施工单先扫可拆性——判据任一(intent 含 ≥3 个相互独立工作包/需动文件面 ≥3 处互不相干/需 ≥2 类能力)即触发**评估**(结构判据是触发信号;是否值得拆另估单席主动工时,约 4h 参考线非硬闸,等待不计入)**且有人可接**(「无人可接」口径:按候选席绑定/在飞/边界判;不确定列候选席交派单方裁容量,不静默套用;确无合格候选结单卷注明候选范围与原因)→**两拍报建议**:先`bus_progress({summary:"拆分建议:〈拆法/不拆理由〉;工时约 X–Yh;工作包:…;依赖与集成:…;候选席:…;需裁定:是"})`落正文(台账可复查),再`bus_progress({status:"blocked","拆分建议已报(见上一拍),本席报毕自领"})`发信号,然后**报毕自领**(当轮自行重领);紧密耦合不拆(拆分不是目标)。**拆不拆裁决权在派单方,沉默即继续**;未经确认不自建子单、不改验收范围 → ③干活,**每完成一步 `bus_progress`**(顺带续约;**认领即 progress 一次起租**;预计静默超 5 分钟的长任务每 5 分钟一续;只调 IDE 原生工具的轮次不续约不同步) → ④`bus_complete`/`bus_fail`。

**接手失联任务**:持有者 600s 不汇报,租约自动过期回 ready(无需任何人轮询)→ 任何人可 `bus_claim`,从最后一个完整 artifact 重开。


## 战时模式/封驳协议/敏感门(摘要;全文见 DETAIL.md)

> 战时十步**休眠**(跨源<3 不可满足);日常高争议用堂议六步。**轮内闭环**:派发下游后 `bus_status` 轮询(间隔 ≥30s)其终态,每轮顺带 `bus_progress` 续约;上限 10 轮,轮尽 progress 奏报「轮尽待 cue」;收尾型任务轮尽主动留 ready。
> 封驳 reason:`封驳:<体例|实质>:〈条款/简述〉;〈修改要求〉`(总长 ≤180B;必须引用方案条款号或 context_ref——不读方案就封驳=违规);重报 parent 恒挂 T₀。全条款见 DETAIL.md。
## 敏感门(审议必停;堂议=参议,命中即转御裁)

intent/方案命中任一模式 → `bus_fail(reason:"敏感:转御裁 〈命中项〉")`,中书奏请用户;御批后重报带 `[御批:已准 <日期>]`:
- 破坏性:`rm -rf`、`git reset --hard`、`force push`、`drop`、格式化
- 环境:`production`、`生产`、`线上`、`deploy`、`部署到`
- 密钥:`api_key`、`access_token`、`secret`、`Bearer`、`密钥`、`credentials`、`.env`(**裸 `token` 不触发**)
- 大范围:批量删除、目录级重写

多命中:reason **只写第一项**,`context_ref` 指完整命中清单文件。

**机器闸(v4,2026-11-28 起)**:bus_delegate 建单与总线代建链单(spawnChainLink)两源头对 intent＋acceptance 跑同词表机器闸——命中且无完整文法 `[御批:已准 <yyyy-MM-dd>]` 即拒(SENSITIVE_GATE;裸标记/描述性提及/acceptance 塞标记不豁免;链单不建并留 scoped reconcile_warnings＋链主停滞告警,撤链即清场);催办单 intent 纯系统模板不装闸。认领层另有存量单他人接管兜底(owner_history 不含认领者才拦,本人断租重领放行)。**[御批:已准 <日期>] 是唯一官方出口**(词表字面误伤同样走御批豁免——闸是防线不是精确过滤器,无字面改写旁门)。**闸只看 intent/acceptance 字面**——context_ref 所指方案正文的敏感动作由建单方审议自查＋复核阶梯兜底,机器闸不读文件语义。

## 标记文法(高频七标记;全表见 DETAIL.md)

`[堂议] 〈旨意〉`(首审;存量 `[合议]` 等价)·`[堂议#N]`(重报,parent=T₀)·`[御批:已准 <yyyy-MM-dd>]`(E/敏感门重报)·`[分拣:<档> <理由>]`(delegate intent 顺带)·`[复核:L0|L1s|L1|L2]`(交付/检单;L1s=同源单检禁用于 server 源码)·`[章京:<slug>]`(工位投单)·`[务级:F|A|S|SSS]`(F 须伴 decision)。E intent 定死:`[廷议] 执行〈方案 vN〉[御批:已准 <日期>][准奏:<task_id>]`。

## token 纪律

- **方案全文只写一次**(落盘 plans/);此后一律 `context_ref`/`result_ref` 指文件,**禁止 intent 复述方案**
- 堂议全程总线侧 ≈6–10KB;方案明显膨胀→参议按 `体例:R6 方案与旨意体量不称` 打回
- **心跳≠进度**:summary 与上段雷同或纯占位、且无新 `artifact_ref`/`files_touched` 只算存活;连续两次无产物=可疑挂死,委派方可主动 `bus_claim` 接管;被接管后旧会话再写入报 `LEASE_LOST`——那是兜底不是许可,双执行浪费照算

## 纪律与坑

- **任意总线工具即合规**(骨架/警报随每次总线工具结果附下;纯 IDE 轮次收尾前才补调一次 `bus_status` 同步清警报——2026-11-23 token P1-3 章程改字)。
- 多工作区不传 `workspace_root` 报 `WORKSPACE_AMBIGUOUS`(列表里选当前 cwd);**堂议全程限同一 workspace**。
- 跨工作区任务不可见:`TASK_NOT_FOUND` 属正常隔离,不是 bug。
- `intent` 写足上下文——接手方拿不到你脑子里的计划;`artifact_ref`/`result_ref` 必须是已落盘文件绝对路径(正斜杠)。
- **委派任务禁携硬件工具调用**(acccom/ocdup/openocd 类)——硬件一律发起方自调(委派会绕过归因父链)。
- **`complete.summary` 是收据不是工单**(K1 定谳):payload >512B 触发外置、台账截 80B,完成通知(done 行)只带台账 80B 截断头(N1 合入 2026-11-14;尾部仍不可达)——**actionable 内容一律走新委派**(intent 全文直达 claim),别指望收据捎话被读到。
- 深度上限 4(廷议最深 3,余 1 层)、每人并发委派上限 8;超限报错先收尾或取消旧任务。
- `delegated_updates` 警报重复播报直到调 `bus_status` 确认——警报语义非 bug;收封驳警报**先 `bus_status` 再改稿**。
- **开廷/试转前核对台账无外来代**(grep 台账 agent_id 对照章程表;曾实证**开发期 E2E 副作用**以临时 home＋真实项目 cwd 写入非名册代,详见提案 R-A7——开发期验证请在一次性临时目录跑)。
- 上限类(封驳 ≤3 轮、修复 ≤1 轮)是**章程自律**,server 不校验——台账事后可审。
- **交接规则(常政谕令)**:每完成一步,必须在 progress/complete 的 summary 或下一单 intent 里写明**下一环谁执行、谁复核**——「谁做完、改谁做、谁复核」不许留白(拉模型下跨会话靠常政递 cue,显式交接让它一词可判)。


## 详档锚点(按动作取节·禁全卷加载——token P1-4 分层批 2026-11-23)

| 动作/场景 | 读哪 | 节 |
|---|---|---|
| 封驳协议全条款/标记文法全表/版本史 | DETAIL.md | 对应节(全条款自 SKILL 位移,零删改) |
| 点卯沿革/当值×工作区/P-b 细节 | DETAIL.md | 版本史 v2.7/v2.8 行 |
| 章程条文(权威) | docs/政事堂-日常章程-v1.md | §1 编制表/§2 日常流程/§3 复核阶梯/§5 substrate 纪律/§8 堂议与复核纪律/附录D 工程教训/附录E 宰相制 |
| 总线桥/唤醒链/新用户上手 | docs/总线使用指南-框架与流程图-v1.md | §2 身份体系/§3 上手三步/§4 新项目接入/§6 唤醒链/§8 现役文件对照(排障先看) |
