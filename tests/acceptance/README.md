# 验收矩阵索引（acc-1~acc-75；卷数以本目录 .test.ts 文件为准）

> 机器生成（单丙 乙4，2026-12-03；acc-61 行随甲案批补，acc-62 行随派单守卫批补 2026-12-04 两级升＋在飞前置＋三级 bridge_stale 同日，acc-63 行随 SECURITY 件批补同日）：每卷＝一个验收主题。用例数＝**静态粗计**（`grep -rc "test(" tests/acceptance/*.test.ts`，2026-12-04 第四轮复核重算，12-05 t-0441 三锚随卷＝416（宽松 grep **按行计**——一行多个 test( 只算 1；本行式子为准；严格 ^s*test( 口径 372 并存注明——两口径天然不等勿互改）；表列合计与静态粗计天然不等＝描述行 grep 误计，勿互改）——**运行时总数以 `server npm test` 汇总为准**（不硬编码，避免与新增用例漂移；静态数与运行时数天然不等＝helpers/注参形态差异，勿再互改）。单卷跑法见根 [CONTRIBUTING](../../CONTRIBUTING.md)。

| 卷 | 首个用例主题 | 用例数 |
|---|---|---|
| [`acc-1-8.functional.test.ts`](acc-1-8.functional.test.ts) | 验收 1：跨 IDE 互相发现… | 6 |
| [`acc-6-10.http.test.ts`](acc-6-10.http.test.ts) | 验收 6：token 不进被 git 跟踪文件；bus init 幂等；`/state` 工作区隔离、畸形入参存活与启动锁异常清理… | 15 |
| [`acc-11-13.rotation.test.ts`](acc-11-13.rotation.test.ts) | 验收 12①：11-kind 白名单＋高频信号不进流；轮转崩溃恢复与同名封段保护… | 8 |
| [`acc-11.shim.test.ts`](acc-11.shim.test.ts) | 换段参数化自证：PORT_BASE 严格等于 env 派生（或回落 18500）… | 8 |
| [`acc-14.delegate-name.test.ts`](acc-14.delegate-name.test.ts) | P1-B①：task.created 的 payload.to 记录解析后的 agent_id（事件级审计面零变化）… | 3 |
| [`acc-15.delegated-summary.test.ts`](acc-15.delegated-summary.test.ts) | N1：委派方 detail 档 delegated_updates.done[].summary ＝ 台账 80B 截断 | 1 |
| [`acc-16.session-dim.test.ts`](acc-16.session-dim.test.ts) | P2-a 双 schema 一致性：tools.ts 与 shim.mjs 工具名＋参数键集合完全相同（含 as_tag… | 17 |
| [`acc-17.fingerprint.test.ts`](acc-17.fingerprint.test.ts) | B1-a 指纹稳定：同源码连续多次计算必须同值（否则每次启动都像变了）… | 9 |
| `acc-18.discipline.test.ts`（内部引用，不随开源快照） | B2-1 D1 分拣标记：非 E 级任务缺 [分拣:] 必须报 RED 并列出 offenders… | 9 |
| `acc-19.snapshot-slim.test.ts`（内部引用，不随开源快照） | B3-1 列表粒度：tree 不含详情字段（这是瘦身的实质）… | 5 |
| `acc-20.duty-pollution.test.ts`（内部引用，不随开源快照） | B5-1 loadDutyState：P1 有当值 → source=p1，并提示 P2 未启用… | 6 |
| `acc-21.etag-coverage.test.ts`（内部引用，不随开源快照） | B3/P1 ETag 覆盖：/snapshot 与 /court 必须回 ETag，且带 If-None-Match 得… | 4 |
| [`acc-22.duty-workspace.test.ts`](acc-22.duty-workspace.test.ts) | W-a1 normDutyEntry 白名单存住 session_id/workspace/acting（t-0036 … | 11 |
| [`acc-23.p0-duty-migration.test.ts`](acc-23.p0-duty-migration.test.ts) | P-0 断言 1/9：迁移字段存活——bridge_seen_at 原样、superseded_at→at、supers… | 6 |
| [`acc-24.pool.test.ts`](acc-24.pool.test.ts) | 池 1：惰性铸池＋领席——5 席模板落盘、occupancy 入池文件、回执 seal=pool（不进 duty.jso… | 18 |
| [`acc-25.p0-replay-rebuild.test.ts`](acc-25.p0-replay-rebuild.test.ts) | P0 修复：硬杀形态（不 close＋删快照）→ 启动重放重建任务态＋payload 水合＋对账告警… | 2 |
| [`acc-25.resolution.test.ts`](acc-25.resolution.test.ts) | resolveWorkspace 纯函数：G2 带分隔符排除——server 型嵌套子根被排除选父根… | 12 |
| [`acc-26.p0-remediation.test.ts`](acc-26.p0-remediation.test.ts) | 处置1·修一般三格：fresh 单第三人 claim 拒／委派方放行／lease 过期回 ready 后他人可接手… | 12 |
| [`acc-27.snapshot-gc.test.ts`](acc-27.snapshot-gc.test.ts) | ①崩溃窗口：reconcile 补插历史 seq 后 rows 单调，terminalAfter 与 filter 全等… | 4 |
| [`acc-28.lease-digest.test.ts`](acc-28.lease-digest.test.ts) | ①claim lease_ms：task.lease_ms 落任务＋盘上 claim payload 本体断言（审计锚）… | 13 |
| [`acc-31.delegate-session-stamp.test.ts`](acc-31.delegate-session-stamp.test.ts) | t-0157①：显式 as_tag 委派——行带 session_tag＋session_id（sessionOfTag… | 3 |
| [`acc-32.digest-caps.test.ts`](acc-32.digest-caps.test.ts) | token P0：delegated_updates 超 30 条封顶取最新＋truncated 标记；游标独立推进… | 2 |
| [`acc-33.stall-warnings.test.ts`](acc-33.stall-warnings.test.ts) | 停滞告警①：名下 ready 定向单超 10 分钟无人认领 → stall_warnings；新鲜单不告警… | 4 |
| [`acc-34.session-id-all-events.test.ts`](acc-34.session-id-all-events.test.ts) | P-s3-a：全链五事件 session_id 各归各（created=委派方会话；claimed/progress/c… | 3 |
| [`acc-35.token-budget.test.ts`](acc-35.token-budget.test.ts) | 预算门：典型单任务场景 DT ≤2048B、SK ≤1024B（防 digest 面蠕变——token P1-5）… | 5 |
| [`acc-36.tag-fastpath-session-gate.test.ts`](acc-36.tag-fastpath-session-gate.test.ts) | P-s3-b：同席被另一会话接印（occupancy sid 更新）后，旧会话持同 tag 操作在飞任务被拦… | 6 |
| [`acc-37.delegate-by-sid.test.ts`](acc-37.delegate-by-sid.test.ts) | P-s3-c2：to=session_id 跨会话委派自家池席成功（同 agent_id 不同会话——t-0167 误拒… | 7 |
| [`acc-38.global-seq-persist.test.ts`](acc-38.global-seq-persist.test.ts) | acc-38①：nextTaskId 分配即落盘且连发逐次落盘——真实 restart 后不重发旧号（t-0169 双号… | 3 |
| [`acc-39.event-id-decouple.test.ts`](acc-39.event-id-decouple.test.ts) | acc-39①：event_id 解耦 seq——回退窗口内 seq 复用不再撞车（t-0168 e1133 双行吞行根… | 2 |
| [`acc-40.event-window-invariants.test.ts`](acc-40.event-window-invariants.test.ts) | acc-40①：bus.started 不进 digest 事件窗/计数（opStatus 事件列表＋dt.new＋sk… | 7 |
| [`acc-41.payload-ref-slash.test.ts`](acc-41.payload-ref-slash.test.ts) | acc-41①：外置载荷写入侧引用一律正斜杠——盘上字节无反斜杠且文件就地可取… | 2 |
| [`acc-42.operational-stats.test.ts`](acc-42.operational-stats.test.ts) | acc-42①：三指标齐发——慢认领（计数＋median/p90）＋过期＋重启；快认领不计入… | 3 |
| [`acc-43.verdict-receipt.test.ts`](acc-43.verdict-receipt.test.ts) | acc-43①：裁决单完成——回执裁决词打头＋verdict/findings 落台账行顶层；已打头则不改写… | 15 |
| [`acc-44.auto-chain.test.ts`](acc-44.auto-chain.test.ts) | acc-44⑦：工作单完成带 next:{kind:review}——复核单建立，受方/档位/chain/chain_v… | 21 |
| [`acc-45.chain-nudge.test.ts`](acc-45.chain-nudge.test.ts) | acc-45㉕a：链单未认领 5 分钟 → system 建催办单（nudge:true 无 chain）；≤2 次/≥… | 11 |
| [`acc-46.config-strict.test.ts`](acc-46.config-strict.test.ts) | acc-46①：缺键零噪音——无 auto_chain 键＝默认开，且无任何 config 警告（合法锚，防告警洪水）… | 14 |
| [`acc-47.lease-table.test.ts`](acc-47.lease-table.test.ts) | acc-47①：默认面＝观测区——A 未观测 ws3，rows 不含 ws3 在飞单（暴露阶梯第一级）… | 8 |
| [`acc-48.checkout-audit.test.ts`](acc-48.checkout-audit.test.ts) | acc-48 ①：duty.released 已在 EVENT_KINDS 白名单（漏加＝事件在类型面与轮转校验面不可达… | 5 |
| [`acc-48.next-task-skill.test.ts`](acc-48.next-task-skill.test.ts) | acc-48①：链内 complete 带 next——返回体 next_task 与台账接续单一致（task_id/k… | 4 |
| [`acc-49.error-text.test.ts`](acc-49.error-text.test.ts) | acc-49 ①：全部 BusError 主文案拆行后 ≤2 行（全量扫 bus.ts＋bus/ 拆分模块，非抽查）… | 5 |
| [`acc-50.sensitive-takeover-gate.test.ts`](acc-50.sensitive-takeover-gate.test.ts) | acc-50①：建单闸——intent 命中敏感门拒建（field/hit/御批指引三锚）… | 23 |
| [`acc-50.watch-enroll.test.ts`](acc-50.watch-enroll.test.ts) | acc-50① 成功登记：合法参数写入清单（原子写产物在场）… | 4 |
| [`acc-51.needs-you-ws-warn.test.ts`](acc-51.needs-you-ws-warn.test.ts) | acc-51①：blocked 单进相关方视角的 needs_you.blocked（委派方可见）… | 6 |
| [`acc-52.review-tier-gate.test.ts`](acc-52.review-tier-gate.test.ts) | acc-52①a：intent 带 [复核:L1] 缺 review_tier → 建单拒，回显正确带法… | 20 |
| [`acc-53.warn-one-shot.test.ts`](acc-53.warn-one-shot.test.ts) | acc-53①：分界定标——startupWarnCount ＝ 启动期诊断条目数（定标点摆错即红）… | 18 |
| [`acc-54.presence.test.ts`](acc-54.presence.test.ts) | acc-54① presence:true 附全员三态：busy(在飞>0)／active(last_seen<onli… | 4 |
| [`acc-56.payload-digest-gc.test.ts`](acc-56.payload-digest-gc.test.ts) | acc-56①：终态 payload GC 前固化对账摘要（digest_type=terminal＋summary_h… | 2 |
| [`acc-57.token-hash-issued.test.ts`](acc-57.token-hash-issued.test.ts) | 锚① 新签发 hash-only 落盘：issued 无 token 键、明文进 tokens.json、hash 同源… | 7 |
| [`acc-58.bootstrap-selfmint.test.ts`](acc-58.bootstrap-selfmint.test.ts) | 锚① 首铸：POST /bootstrap 无身份 → 200 铸新（hash-only 落盘＋tokens.json … | 8 |
| [`acc-59.acceptance-task-field.test.ts`](acc-59.acceptance-task-field.test.ts) | 锚① 普通单 acceptance 落 task 面且 claim 投影可见（修复前：静默丢弃键不存在）… | 4 |
| [`acc-60.with-seats.test.ts`](acc-60.with-seats.test.ts) | 样例编制生成校验… | 4 |
| [`acc-61.directed-nudge.test.ts`](acc-61.directed-nudge.test.ts) | acc-61① 定向单 30min 催办＋阈值阶梯＋撤销面；②每受方在飞 ≤2 防洪水闸；③断租双通报＋emit 顶层 lease_notice 锚… | 4 |
| [`acc-62.delegate-presence-guard.test.ts`](acc-62.delegate-presence-guard.test.ts) | acc-62① 派单面失位守卫三级（常政裁「10 分钟没接单」＋补裁「前提是没有正在处理任务」＋三级 bridge_stale）：①detected 检测级（当值表零活跃条目＝桥探活挂印死实锤）且单照建；②idle_queue 单侧证据级（名下超窗躺单附最老 id＋躺龄）；③躺单未超窗不判；④催办单不算证据；⑤干净席零字段；⑥名下有在飞在干活→躺单只是排队不判；⑦池席双源（左相 P1-1）；⑧跨区范围外不可见（左相 P2-1）；⑨bridge_stale 桥心跳停跳附 seat/tag/停跳时长（互斥单出）；⑩心跳新鲜/缺键双不判面；锚＝mut-acc62 三发… | 10 |
| [`acc-63.bootstrap-gate-revoke.test.ts`](acc-63.bootstrap-gate-revoke.test.ts) | acc-63① SECURITY 件（常政旨「继续开工」§3 两承诺销账＋SX-02 修订 t-0465）：①开关缺省＝开＋config_flags 恒显 bootstrap=on；②bootstrap_enabled:false → 404 掩存在性＋免重启生效；③非法类型回落开＋报警；④吊销即时面（revoke 后 token 立即 401——内存/盘三面计数齐）；④-负 跨身份默认 403＋④-坏 capability 三态降级；⑤查无 agent 显式 404；⑥无 Bearer 401；⑦吊销自己＝轮换（self_revoked＋吊完即死）；⑧纯函数面 server 未起可用；⑨名称校验＋⑨-b ide 同判据（穿越/换行 400 零落盘）；⑩限流＋⑩-b 明文遗失不绕过；⑬⑭ ACL 实弹/降级；⑮非 Windows 跳过；⑯ 0600；⑰ Everyone:(R) 读告警；⑱⑲ CLI 真 spawn（无 cap exit 8／有 cap exit 0）；锚＝mut-acc63 四发… | 21 |
| [`acc-64.package-bin.test.ts`](acc-64.package-bin.test.ts) | DX-02：private 兜底、npm bin 指向 mjs、pack 内容闭包、bin-only 指纹分级、CI scope 路径派生 | 5 |
| [`acc-65.setup-wizard.test.ts`](acc-65.setup-wizard.test.ts) | DX-03：支持矩阵、dry-run、JSON/TOML/JSONC 写入、AGENTS、隔离验证、Node 预检、npx fail-closed、稳定 launcher、DSH/MiMo 自动化 | 15 |
| [`acc-66.token-output.test.ts`](acc-66.token-output.test.ts) | DX-04：日志脱敏、HTTP snippet 明文、--mask-token、tokens.json 0600 | 4 |
| [`acc-67.skill-brief-budget.test.ts`](acc-67.skill-brief-budget.test.ts) | DX-05：tools/list／首次 status 字节预算、brief/full 下发 | 1 |
| [`acc-68.delegate-preset.test.ts`](acc-68.delegate-preset.test.ts) | DX-06：simple/review/chain preset 与 §8.7 回归 | 5 |
| [`acc-69.cli-readonly.test.ts`](acc-69.cli-readonly.test.ts) | DX-07：人类 CLI 只读、TaskStatus、未注册提示、JSON、refresh-runtime、home 解析、check-staged 新鲜面 | 8 |
| [`acc-70.build-artifact.test.ts`](acc-70.build-artifact.test.ts) | DX-10：dist-only 构建、无 tsx 发布包、插件运行时裁剪、dist shim 冷启、bench 预算 | 4 |
| [`acc-71.quickstart.test.ts`](acc-71.quickstart.test.ts) | 0.2.0：隔离 quickstart、JSON、setup 默认值、英文 help／AGENTS、CLI 零副作用 | 8 |
| [`acc-72.path-guard.test.ts`](acc-72.path-guard.test.ts) | SX-01 路径约束：越界(..)／目录冒充／symlink 逃逸全拒，工作区内合法文件过；PATH_FORBIDDEN／NOT_A_FILE 入 ERROR_CODES；四站点共用同一 guard；warn→enforce 两档 | 11 |
| [`acc-73.wake-outbox.test.ts`](acc-73.wake-outbox.test.ts) | RLY-01 durable outbox／ack：投递意图与日志尾窗解耦（200+ 事件后定向单仍投）；prepared→pending 三段式＋启动对账三种崩点；claim/终态/取消三入口 ack；delivery_id 确定性（重投无重复副作用）；outbox 损坏 fail-safe 不静默清空；四层防重语义不动（结构锚）；回滚开关 wake_outbox_enabled:false；写侧 TS 与值守器 .mjs 镜像同判对账；**t-0469 僵尸回填写真**：⑩-a 终态绝不回填／⑩-b 回填窗 48h／⑩-c 既有条目指向终态就地结清／⑩-d nowMs 护栏／⑪ 投前终态判据（mimo 反复拉起的洞）／⑪-b 读失败降级／⑪-c 游标 pendingTasks 终态剔除（实弹唯一仍在漏的那条）／⑫ 运行期僵尸清洗／⑬ 三面同源；锚＝mut-acc73 十六发 | 23 |
| [`acc-74.persistence-crash-consistency.test.ts`](acc-74.persistence-crash-consistency.test.ts) | RLY-02 持久化崩溃一致性（t-0471 七条修订后 13 锚）：①两阶段吊销中断收口＋①-b **日志先行**（prepared 中间态可观测——MUT-74-C 删日志即红）＋①-c 多笔并存逐笔收口互不吞噬（tx_id＋done 折叠不删文件）＋①-d 单笔 apply 抛错意图保留＋告警落；②坏行 fail-safe；③runtime.json 原子写（**并发读者风暴零半截命中**——MUT-74-E 直写即红）；④目录 fsync 结构锚；⑤归档 IO 全异步＋解析分批让出（**1ms 采样 maxGap<25ms**——MUT-74-B 40ms 块即红）；⑥真轮转行为面（segmentSize:10＋正确 archive 路径）；⑦坏归档不致水位虚高（**字节基线 gz_bytes＋魔数判据**，篡改 gz 水位严格下降）；⑧重试上限语义钉住；⑨load() 收口总纲；⑩**对账安全上限**（折叠写阻断 load() 仍返回＋LIMIT 封顶有界——P1-1 死循环病灶） | 13 |
