// tick.js — 一轮轮询的完整逻辑（可注入依赖，故无 DSH 也能单测）。
//
// 一轮对**每本账**依次做四件事，顺序固定：
//   ① 增量读台账（scan.readIncrement，该账自己的字节水位）＋ 顺带维护 task_id→终态 内存表
//   ② 筛候选（filter.selectCandidates，该账自己的 seq 水位 + task_id 去重）
//   ③ 补投队列优先于新候选（宁延勿抢）；补投前 re-validate，已终态的丢弃；
//      **同一本账**的待补投 N≥2 条合并成一条触发词
//   ④ 投递（bridge.wakeSession → 宿主 sessionController.prompt）；忙/失败进待补投，
//      成功才记 injected；干跑只记不投也不入队
//
// v0.4 多工作区（提案 §3，方案 A：多台账 → 单会话）：
//   · 水位按账分开存（state.offsets），**seq 水位也必须分账**——不同总线 home 的
//     seq 空间各自从 1 起，共用全局 lastSeq 会让 seq 小的那本账永久判「陈旧」；
//   · 所有账的触发词都投给同一个常驻会话，靠触发词里的 workspace_root 区分查哪本账；
//   · 新出现的账（state 里没有它的水位）按「首跑只养水位不补投」处理并留诊断——
//     与 v1→v2 自动升级同一口径：**宁可不投历史，不可重投历史**；
//   · 跨账**不合并**待补投：一条触发词只能指向一本账，合并会让会话查错账。
//
// 关键不变式：**某账的 lastSeq 只在「该账本轮该处理的都处理完」后推进**——
// 若候选因会话忙被压进待补投，lastSeq 仍推进（避免重复解析），因为 pending 队列已持有它。
import path from "node:path";
import { readIncrement } from "./scan.js";
import { pendingVerdict, renderMergedTrigger, renderTriggers, selectCandidates, trackTaskStatus } from "./filter.js";
import { enqueuePending, injectedTaskIds, ledgerOffsetOf, markInjected, setLedgerOffset } from "./state.js";
import { wakeSession, probeSessionHandle } from "./bridge.js";
import { loadRoute, normalizeWsKey, readPoolEntries, readOnDuty, seatNameOfTag } from "./route.js";
import { isKimiTransient, loadKimiRoute, wakeKimi } from "./kimi.js";
import { isZcodeTransient, loadZcodeRoute, wakeZcode } from "./zcode.js";
import { SESSION_SHAPE_RES } from "../../../packages/wake-core/src/index.js";
import { sweepOnDuty, sweepPoolHeartbeats, dedupeAlarms } from "./idle.js";
import { readLedgerManifest } from "./config.js";

/**
 * @typedef {object} TickDeps
 * @property {(args:{busDir:string, offset:number, maxBytes:number})=>object} [read] 默认 scan.readIncrement
 * @property {(args:object)=>Promise<object>} [wake] 默认 bridge.wakeSession
 * @property {(args:object)=>Promise<object>} [wakeKimi] 默认 kimi.wakeKimi（v0.9 kimi 通道；测试注入替身）
 * @property {(args:{onDutyPath:string, ledgerWorkspace?:string|string[], busHome?:string})=>object} [kimiRoute] 默认 kimi.loadKimiRoute（测试注入替身）
 * @property {(args:object)=>Promise<object>} [wakeZcode] 默认 zcode.wakeZcode（v1.0 Z2 通道；测试注入替身）
 * @property {(args:{onDutyPath:string, ledgerWorkspace?:string|string[], busHome?:string})=>object} [zcodeRoute] 默认 zcode.loadZcodeRoute（测试注入替身）
 * @property {(args:{onDutyPath:string, configSessionId:string, ledgerWorkspace?:string|string[]})=>object} [route] 默认 route.loadRoute
 * @property {(args:object)=>Promise<object>} [idleSweep] 默认 idle.sweepOnDuty（上朝制 P-b 挂印清扫；测试注入替身）
 * @property {(host:object, sessionId:string)=>Promise<object>} [probe] 默认 bridge.probeSessionHandle（挂印探活；测试注入替身）
 * @property {(stateDir:string)=>object} [ledgerManifest] 默认 config.readLedgerManifest（#5 busDirs 热插拔清单；测试注入替身）
 * @property {(line:string)=>void} [log]
 */

/** 兼容层：config 没有 ledgers 时，用 v0.3 的 busDir/workspaceRoot 合成一本账。 */
function ledgersOf(config) {
  if (Array.isArray(config.ledgers) && config.ledgers.length > 0) return config.ledgers;
  const busDir = typeof config.busDir === "string" ? config.busDir : "";
  const workspaceRoot =
    typeof config.workspaceRoot === "string" && config.workspaceRoot !== "" ? config.workspaceRoot : busDir;
  const name = workspaceRoot.replace(/\\/g, "/").replace(/\/+$/, "").split("/").pop() ?? workspaceRoot;
  return [{ key: busDir.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase(), busDir, workspaceRoot, name }];
}

/**
 * 跑一轮（覆盖全部账）。
 *
 * @param {{config:object, state:object, host:object, deps?:TickDeps, now?:()=>number,
 *          firstRun?:boolean, runtime?:{taskStatus?:Record<string,{status:string,seq:number|null}>}}} params
 * @returns {Promise<object>} 本轮报告（写日志用；也便于测试断言）
 */
export async function runTick({ config, state, host, deps = {}, now = () => Date.now(), firstRun = false, runtime = {} }) {
  const read = deps.read ?? readIncrement;
  const wake = deps.wake ?? wakeSession;
  const wakeKimiFn = deps.wakeKimi ?? wakeKimi;
  const kimiRouteFn = deps.kimiRoute ?? loadKimiRoute;
  const wakeZcodeFn = deps.wakeZcode ?? wakeZcode;
  const zcodeRouteFn = deps.zcodeRoute ?? loadZcodeRoute;
  const resolveRouteFn = deps.route ?? loadRoute;
  const idleSweepFn = deps.idleSweep ?? sweepOnDuty;
  const probeFn = deps.probe ?? probeSessionHandle;
  const log = deps.log ?? (() => {});
  const startedAt = now();
  let ledgers = ledgersOf(config);

  // ── busDirs 热插拔（#5，御批 2026-11-21）：清单文件 diff 盯防面 ──────────────────
  // `<stateDir>/busDirs.json` 存在且合法 → 盯防面以清单为准（建军 SOP ④「桥 busDirs 加一行」
  // 从「改 cordis.patch.yml＋重启 DSH」降为「写清单，≤1 轮询周期生效」）；不存在 → 现状行为
  // 零变化（存量部署零迁移）。解析失败/零有效账 → **保留现盯防面**＋报警（runtime 指纹去重防
  // 30s 复读机）——「看不懂的清单不改」同编制名单纪律（挂印清扫 loadGlobalSeats 同款）：
  // 清单坏了就清空盯防面＝自断投递，比「不生效」严重得多。**不自动扩面**：清单是显式意志的
  // 载体（上朝制 §2.5「盯防面＝常政显式意志」），桥只投影不臆测。拔下的账同时清 state 水位：
  // 重挂时走「新账只养水位不补投」语义（宁可不投历史——重挂后的历史动静不是投递理由）；
  // pending 行**不清**：那是没投出去的活，账重挂后 re-validate 照常清洗（终态的丢、活的照投）。
  const manifest =
    typeof config.stateDir === "string" && config.stateDir !== ""
      ? (deps.ledgerManifest ?? readLedgerManifest)(config.stateDir)
      : { present: false };
  if (manifest !== null && typeof manifest === "object" && manifest.present === true) {
    if (manifest.ok === true && Array.isArray(manifest.ledgers) && manifest.ledgers.length > 0) {
      const curKeys = new Set(ledgers.map((l) => l.key));
      const nextKeys = new Set(manifest.ledgers.map((l) => l.key));
      const added = manifest.ledgers.filter((l) => !curKeys.has(l.key));
      const removed = ledgers.filter((l) => !nextKeys.has(l.key));
      if (added.length > 0 || removed.length > 0) {
        config.ledgers = manifest.ledgers; // 就地换面（index.js 闭包与本函数读同一 config 对象）
        config.busDir = manifest.ledgers[0].busDir; // v0.3 兼容字段跟随首账（ledgersOf 回落面）
        config.workspaceRoot = manifest.ledgers[0].workspaceRoot;
        for (const a of added) log(`[agent-bus-bridge] 热插拔＋账[${a.name}] ${a.busDir}——下轮起轮询（首见只养水位不补投）`);
        for (const r of removed) {
          if (state.offsets !== null && typeof state.offsets === "object") delete state.offsets[r.key];
          log(`[agent-bus-bridge] 热插拔－账[${r.name}] ${r.busDir}——停止轮询（水位已清：重挂按新账语义；pending 行保留）`);
        }
        ledgers = manifest.ledgers;
      }
    } else {
      const fp = typeof manifest.reason === "string" ? manifest.reason : "unknown";
      if (runtime.lastManifestFp !== fp) {
        runtime.lastManifestFp = fp;
        log(`[agent-bus-bridge] ⚠ 热插拔清单不可用（${fp}）——保留现盯防面不变（看不懂的清单不改）`);
      }
    }
  }

  // ── 路由（v0.5 / P1 当值制，提案 §3.1）──────────────────────────────
  // **每 tick 解一次**（不是每账解一次）：当值表是全局的，一轮内不该出现
  // 「前半轮投 A、后半轮投 B」——那会让同一批触发词分裂到两个会话。
  // 30s 轮询延迟是设计内的（提案 §3.3 验收措辞「≤1 轮询周期生效」）。
  // workspace 维度（当值×工作区维度提案 §2.3）：把全部在盯账的工作区一起交给路由做
  // 「本账 workspace 匹配」，排除别人工作区的条目（如 zcode 的中书条目）——
  // 改的是「挑哪个条目」，不改「投给谁」（多台账→单会话，方案 A 不变）。
  const route =
    config.routeMode === "config"
      ? {
          sessionId: config.sessionId,
          source: "config",
          note: "routeMode=config（当值路由未启用）",
          dutyCount: 0,
          routable: [],
          skipped: [],
          diagnostics: [],
        }
      : resolveRouteFn({
          onDutyPath: config.onDutyPath,
          configSessionId: config.sessionId,
          ledgerWorkspace: ledgers.map((l) => l.workspaceRoot),
          // P-b 池路由源（t-0043 (c) 案）：identity-pools 占用并入候选；busHome＝duty.json 所在目录
          // （onDutyPath 缺席＝旧测试/池功能关闭，不读池）
          ...(typeof config.onDutyPath === "string" && config.onDutyPath !== "" ? { busHome: path.dirname(config.onDutyPath) } : {}),
        });

  // 路由诊断只在**有变化**时打（30s 一轮，每轮刷同样三行会淹掉日志）。
  const routeFingerprint = `${route.source}|${route.sessionId ?? "-"}|${route.dutyCount}`;
  if (runtime.lastRouteFingerprint !== routeFingerprint) {
    runtime.lastRouteFingerprint = routeFingerprint;
    for (const line of route.diagnostics ?? []) log(`[agent-bus-bridge] 路由：${line}`);
    log(`[agent-bus-bridge] 路由来源=${route.source} 目标=${route.sessionId ?? "（不投）"} ${route.note}`);
  }

  // ── kimi 通道路由（v0.9，推启动需求单）：与 dsh 路由并行、同样「每 tick 解一次」纪律 ──
  // 目标＝duty/池条目里 **kimi 形状（session_*）** 的 sessionId（通道判别靠 id 形状物理事实，
  // 不认席位名）；无条目/无一匹配 → blocked（不投，绝不回落 config——那是 dsh 的会话）。
  let kimiRoute = null;
  if (config.kimiEnabled === true) {
    kimiRoute = kimiRouteFn({
      onDutyPath: config.onDutyPath,
      ledgerWorkspace: ledgers.map((l) => l.workspaceRoot),
      ...(typeof config.onDutyPath === "string" && config.onDutyPath !== ""
        ? { busHome: path.dirname(config.onDutyPath) }
        : {}),
    });
    const kimiFp = `${kimiRoute.source}|${kimiRoute.sessionId ?? "-"}`;
    if (runtime.lastKimiRouteFp !== kimiFp) {
      runtime.lastKimiRouteFp = kimiFp;
      for (const line of kimiRoute.diagnostics ?? []) log(`[agent-bus-bridge] kimi 路由：${line}`);
      log(`[agent-bus-bridge] kimi 通道路由=${kimiRoute.source} 目标=${kimiRoute.sessionId ?? "（不投）"} ${kimiRoute.note}`);
    }
  }

  // ── zcode 通道路由（v1.0 Z2 推启动需求单）：与 dsh/kimi 路由并行、同样「每 tick 解一次」纪律 ──
  // 目标＝duty/池条目里 **zcode 形状（sess_*）** 的 sessionId（通道判别靠 id 形状物理事实）；
  // 无条目/无一匹配 → blocked（不投，绝不回落 config，也不回落 dsh/kimi 通道——红线③）。
  let zcodeRoute = null;
  if (config.zcodeEnabled === true) {
    zcodeRoute = zcodeRouteFn({
      onDutyPath: config.onDutyPath,
      ledgerWorkspace: ledgers.map((l) => l.workspaceRoot),
      ...(typeof config.onDutyPath === "string" && config.onDutyPath !== ""
        ? { busHome: path.dirname(config.onDutyPath) }
        : {}),
    });
    const zcodeFp = `${zcodeRoute.source}|${zcodeRoute.sessionId ?? "-"}`;
    if (runtime.lastZcodeRouteFp !== zcodeFp) {
      runtime.lastZcodeRouteFp = zcodeFp;
      for (const line of zcodeRoute.diagnostics ?? []) log(`[agent-bus-bridge] zcode 路由：${line}`);
      log(`[agent-bus-bridge] zcode 通道路由=${zcodeRoute.source} 目标=${zcodeRoute.sessionId ?? "（不投）"} ${zcodeRoute.note}`);
    }
  }

  // task_id → 最新终态（内存表，桥重启即清空；最坏退化成照旧补投）
  if (runtime.taskStatus === undefined || runtime.taskStatus === null || typeof runtime.taskStatus !== "object") {
    runtime.taskStatus = {};
  }
  const taskStatus = runtime.taskStatus;
  // 委派方真据映射（t-0157 复检 P1-甲修·方案 A）：created 行 session_tag 按 task 归档，跨 tick
  // 持久（runtime 同 taskStatus 挂法）——selectCandidates 回报候选据此取**委派方** tag（终态行
  // 的 session_tag 是承办者的，不可充委派方）。
  const delegationTags = runtime.delegationTags ?? (runtime.delegationTags = {});

  /** @type {{taskId:string, seq:number, trigger:string, ledgerKey:string, workspace:string, workspaceRoot:string,
   *           requestId?:string, status?:string}[]} */
  const delivered = [];
  /** @type {{taskId:string, seq:number, reason:string, ledgerKey?:string}[]} */
  const deferred = [];
  /** @type {{taskId:string, seq:number, code:string, detail:string, ledgerKey?:string}[]} */
  const failures = [];
  /** @type {{taskId:string, seq:number, status:string, atSeq:number|null, ledgerKey?:string}[]} */
  const dropped = [];
  /** @type {{taskIds:string[], seqFrom:number, seqTo:number, count:number, ledgerKey?:string}|null} */
  let merged = null;
  /** 本轮出现过业务事件的账 key（挂印心跳刷新面，见下方清扫调用）。 */
  const businessLedgerKeys = new Set();

  // ── v0.9 kimi 通道本轮结果（与 dsh 通道分账，报告独立成 kimi 字段）────────
  const kimiDelivered = [];
  const kimiDeferred = [];
  const kimiFailures = [];
  let kimiDeliveredCount = 0;

  // ── v1.0 zcode 通道本轮结果（与 dsh/kimi 分账，报告独立成 zcode 字段）──────
  const zcodeDelivered = [];
  const zcodeDeferred = [];
  const zcodeFailures = [];
  let zcodeDeliveredCount = 0;
  /**
   * 同会话并发防踩：zcode 通道在飞的 sessionId 集合（wakeZcode 读写）。
   *
   * **必须挂在 runtime 上跨 tick 存活**，不能每轮 new 一个：CLI 的 `--prompt` 会同步跑完
   * 一整轮（分钟级），而 tick 是 30s 一轮——若集合每轮重建，上一轮还在跑的会话到了下一轮
   * 就"看起来空闲"，于是同一个 sid 被连开两个 CLI（并发写同一会话，正是这道护栏要防的事）。
   * 首次使用时惰性创建，桥重启即清空（最坏退化成无护栏，与未加护栏一致）。
   */
  if (!(runtime.zcodeInFlight instanceof Set)) runtime.zcodeInFlight = new Set();
  const zcodeInFlight = runtime.zcodeInFlight;

  // ── 待补投队列：补齐账归属（v1 老行没有 ledgerKey，归第一本账）──────────
  for (const row of state.pending) {
    if (typeof row.ledgerKey !== "string" || row.ledgerKey === "") {
      row.ledgerKey = ledgers[0].key;
      if (typeof row.workspace !== "string" || row.workspace === "") row.workspace = ledgers[0].name;
      if (typeof row.workspaceRoot !== "string" || row.workspaceRoot === "") row.workspaceRoot = ledgers[0].workspaceRoot;
    }
  }

  /** 本轮各账的扫描报告（面板/日志用）。 */
  const ledgerReports = [];
  /** 本轮各账「只养水位不补投」的条数。 */
  let skippedBacklog = 0;

  /** P-s1 seat 标注（会话级身份判据层·常政御批「全部完成」2026-11-22）：回报候选附**委派时**
   *  本机在该项目池中的席位角色——收件端自辨「全局左相 vs 某项目池参议」（t-0151 回报投窗
   *  实弹：agent_id 级路由把池参议的单投进了全局左相窗口）。workspace 标注 renderTriggers
   *  既有；终态动词随 candidate.kind（wake-core REPORT_VERBS）。零 schema（纯 cue 文案面）。
   *  busHome＝duty.json 所在目录（与池路由 :141 同源口径）；onDutyPath 缺席＝旧测试，跳过标注。 */
  const busHomeForSeat = typeof config.onDutyPath === "string" && config.onDutyPath !== "" ? path.dirname(config.onDutyPath) : "";
  const annotateReportSeats = (candidates, agentId, ledgerWorkspaceRoot) => {
    if (busHomeForSeat === "" || !Array.isArray(candidates)) return;
    // 真据＝候选 session_tag（t-0157 复检 P1-甲修·方案 A：selectCandidates 按 delegationTags
    // 映射取 **created 行委派方** tag——终态行的 session_tag 是承办者的，御史实弹 8/8 相异，
    // 不可充委派方）。seatNameOfTag：duty 席名→池席名，agent_id 维度强制（P1-乙）；
    // 未解析→候选不带 seat＝不标（P3-2 口径定案：宁缺毋错，无「原 tag 兜底」）。
    let dutyRows = [];
    try {
      dutyRows = (readOnDuty(config.onDutyPath)?.doc?.duty ?? []).filter((d) => d && d.agent_id === agentId);
    } catch {
      /* duty 读失败＝降级（无 duty 名，仍可用池名） */
    }
    let poolEntries = [];
    try {
      const want = normalizeWsKey(ledgerWorkspaceRoot ?? "");
      poolEntries = readPoolEntries(busHomeForSeat)
        .filter((e) => e.agentId === agentId && (want === "" || normalizeWsKey(e.workspace) === want));
    } catch {
      /* 池读失败不抛（标注是增强非依赖） */
    }
    for (const c of candidates) {
      if (c.report !== true) continue;
      const seat = seatNameOfTag({ dutyRows, poolEntries, tag: typeof c.session_tag === "string" ? c.session_tag : "", agentId });
      if (seat !== null) c.seat = seat;
    }
  };

  for (const ledger of ledgers) {
    const known = state.offsets !== null && typeof state.offsets === "object" && state.offsets[ledger.key] !== undefined;
    const offset = ledgerOffsetOf(state, ledger.key);

    const scanned = read({
      busDir: ledger.busDir,
      offset: offset.offset,
      maxBytes: config.maxBytesPerCycle,
      expectedTail: offset.tail,
    });
    setLedgerOffset(state, ledger.key, { offset: scanned.offset, tail: scanned.tail ?? "" });

    // 顺着本轮增量更新终态表——不额外读文件。
    trackTaskStatus(taskStatus, scanned.events);

    const selection = selectCandidates({
      events: scanned.events,
      agentId: config.agentId,
      lastSeq: offset.lastSeq,
      injectedTaskIds: injectedTaskIds(state),
      delegationTags,
    });

    // 首跑/新账判定（原在业务计数之后；#6 重放闸要用它，提前到本轮读数起点）
    const skipNewCandidates = (firstRun || !known) && config.skipBacklogOnFirstRun && !config.dryRun;
    // 本轮业务事件计数（task.*／agent.*）——挂印清扫的 bridge_seen_at 心跳只认它，
    // bus.started 之类的系统信号不算活跃（t-0039 一般 2.4 同款口径：越重启越不休眠是 bug）。
    // 【#6 重放区分（御批 2026-11-21）】两类「读到的行」不是活跃证据：
    //   · 首跑/新账/水位丢失（skipNewCandidates 命中）＝全量历史重放——整批不刷（桥重挂不该
    //     洗白已陈旧的心跳，否则「越重启越不休眠」病经状态丢失复发）；
    //   · reset 归零重读（切段/重建）里 seq ≤ 旧水位（offset.lastSeq）的行＝上次已消费的回放。
    // 只有 seq > 旧水位的真新鲜业务事件才进 businessLedgerKeys；缺 seq 的行不认（保守）。
    let businessEvents = 0;
    // 边角 D（t-0142，2026-11-23 批三）：dryRun 轮 skipNewCandidates 恒 false（定义处 !dryRun
    // 被否）→干跑重放历史也刷 businessLedgerKeys＝#6 重放闸被 dryRun 绕过、心跳被验收轮洗白。
    // 干跑是验收态：不产业务信号（计数归零，seen/报警面照旧逻辑但无新鲜动静可刷）。
    if (!skipNewCandidates && !config.dryRun) {
      for (const ev of scanned.events) {
        const kind = typeof ev?.kind === "string" ? ev.kind : "";
        if (!kind.startsWith("task.") && !kind.startsWith("agent.")) continue;
        const seq = Number(ev?.seq);
        if (Number.isFinite(seq) && seq > offset.lastSeq) businessEvents += 1;
      }
    }
    if (businessEvents > 0) businessLedgerKeys.add(ledger.key);

    // ── 新账/首跑只养水位不补投 ────────────────────────────────────────
    // 装桥那一刻台账里躺着的历史任务多半早已完成，全投一遍等于给会话灌噪音。
    // 新加的账同理：它的历史与本次设分堂无关。
    //
    // 【只挡「新候选」，不挡「待补投」】pending 里躺的是**已经该投但没投成**的活
    // （会话忙/失败/预算不足），丢掉＝丢任务。v1→v2 升级会保留 pending，
    // 若这里连 pending 一起挡掉，那批活就永远不投了。
    let ledgerSkippedBacklog = 0;

    // ── ③ 待补投优先（只处理本账的）────────────────────────────────────
    // 干跑时这条也要跳过：否则 dryRun 下积压队列会被真投出去（真机踩过的坑）。
    if (!config.dryRun) {
      // 先按终态表清洗队列——已认领/已完成/已取消/已失败的补投没有意义，
      // 投出去只会让 dsh 白醒一轮（烧 token 换一句「无待办」）。
      const survivors = [];
      for (const row of state.pending) {
        if (row.ledgerKey !== ledger.key) {
          survivors.push(row); // 别的账的行原样留着，由它自己的循环处理
          continue;
        }
        // t-0147 P1-③（现存 P0 级缺陷修复）：补投清洗与 ④ 三通道（:439/:532/:619）同口径——
        // 回报行终态后仍可补投（K1 收据保真）。缺 allowTerminal 时生产 runtime 跨轮共享
        // （index.js:84）会让「回报首投 busy→pending→次轮被判已终态」静默丢回报
        // （测试形态每轮新 runtime 测不出——跨轮回归用例见 tick.test）。
        const verdict = pendingVerdict(taskStatus, row.taskId, { allowTerminal: row.report === true });
        if (!verdict.drop) {
          survivors.push(row);
          continue;
        }
        dropped.push({ taskId: row.taskId, seq: row.seq, status: verdict.status, atSeq: verdict.seq, ledgerKey: ledger.key });
        log(
          `[agent-bus-bridge] 补投丢弃 task=${row.taskId}：该任务已 ${verdict.status}` +
            `（依据 seq=${verdict.seq ?? "?"}，补投 seq=${row.seq}）——补投已无意义`,
        );
      }
      state.pending = survivors;

      // 分道：dsh 通道只投**没有 channel 标记**的行（kimi/zcode 各自分道，见⑤⑥）。
      // 少排一个通道的后果＝那条外部通道的活被 dsh 通道抢投一次（重复唤醒 + 通道语义错乱）。
      const mineAll = state.pending.filter(
        (row) => row.ledgerKey === ledger.key && row.channel !== "kimi" && row.channel !== "zcode",
      );
      // 补投窄尾款修复（t-0118 §4，本批收口）：**回报候选不参与合并**——合并模板是任务版
      // 「去看总线」，回报候选的 K1 收据（summary）会被吞掉（信息降级）。回报行单独单投，
      // trigger 在入队时已渲染为回报文案（renderTriggers report 分支），保真直达。
      const mine = mineAll.filter((row) => row.report !== true);
      const soloReportRows = mineAll.filter((row) => row.report === true);
      const budgetPending = config.maxInjectPerCycle - delivered.length;

      // 回报候选单投（优先于合并批——回报时效性高；trigger 入队时已是回报文案，保真直达）
      for (const solo of soloReportRows) {
        if (budgetPending <= 0) break; // 预算尽：留队列下轮（不丢）
        const result = await tryDeliver({ wake, host, config, route, taskId: solo.taskId, trigger: solo.trigger, log });
        if (result.ok) {
          state.pending = state.pending.filter((row) => row !== solo);
          markInjected(state, { taskId: solo.taskId, seq: solo.seq, ledgerKey: ledger.key });
          delivered.push({ taskId: solo.taskId, seq: solo.seq, trigger: solo.trigger, workspace: ledger.name, workspaceRoot: ledger.workspaceRoot, ledgerKey: ledger.key, requestId: result.requestId, status: result.status });
        } else if (result.code === "busy" || result.code === "no-route") {
          deferred.push({ taskId: solo.taskId, seq: solo.seq, reason: result.code, ledgerKey: ledger.key }); // 留队列，下轮再试
        } else {
          state.pending = state.pending.filter((row) => row !== solo);
          failures.push({ taskId: solo.taskId, seq: solo.seq, code: result.code, detail: result.detail, ledgerKey: ledger.key });
          log(`[agent-bus-bridge] 回报补投失败 task=${solo.taskId} ${result.code}: ${result.detail}`);
        }
      }

      if (mine.length >= 2 && budgetPending > 0) {
        // 同账 N≥2 条合并成一条触发词（dsh 醒一次 bus_status 就能看到全部）。
        const batch = mine.slice();
        const trigger = renderMergedTrigger(batch, config.mergedTriggerTemplate, ledger);
        const result = await tryDeliver({ wake, host, config, route, taskId: `${batch.length} 条合并`, trigger, log });
        const seqs = batch.map((row) => Number(row.seq)).filter((n) => Number.isFinite(n));
        const meta = {
          taskIds: batch.map((row) => row.taskId),
          seqFrom: seqs.length > 0 ? Math.min(...seqs) : 0,
          seqTo: seqs.length > 0 ? Math.max(...seqs) : 0,
          count: batch.length,
          ledgerKey: ledger.key,
        };
        if (result.ok) {
          // 合并注入成功：整批出队并全部记 injected（否则下一 tick 会再投一遍）。
          const ids = new Set(batch.map((row) => row.taskId));
          for (const row of batch) markInjected(state, { taskId: row.taskId, seq: row.seq, ledgerKey: ledger.key });
          state.pending = state.pending.filter((row) => !(row.ledgerKey === ledger.key && ids.has(row.taskId)));
          merged = meta;
          delivered.push({ ...meta, workspace: ledger.name, workspaceRoot: ledger.workspaceRoot, trigger, requestId: result.requestId, status: result.status });
        } else if (result.code === "busy") {
          deferred.push({ taskId: `${batch.length} 条合并`, seq: meta.seqTo, reason: "still-busy", ledgerKey: ledger.key });
        } else if (result.code === "no-route") {
          // 路由不可用：**不是失败，是暂不投**。整批留在队列里，下轮路由恢复后照投。
          // 绝不能按硬失败出队——那等于「因为当值表脏而丢掉任务」。
          deferred.push({ taskId: `${batch.length} 条合并`, seq: meta.seqTo, reason: "no-route", ledgerKey: ledger.key });
        } else {
          failures.push({ taskId: `${batch.length} 条合并`, seq: meta.seqTo, code: result.code, detail: result.detail, ledgerKey: ledger.key });
          log(`[agent-bus-bridge] 合并补投失败 ${result.code}: ${result.detail}`);
        }
      } else if (mine.length >= 1 && budgetPending > 0) {
        // 单条维持原模板（v1.1 B 的兼容要求）。多条但预算只剩 1 时也只投队首。
        const head = mine[0];
        const result = await tryDeliver({ wake, host, config, route: delegationRouteFor(route, head, "dsh"), taskId: head.taskId, trigger: head.trigger, log });
        if (result.ok) {
          state.pending = state.pending.filter((row) => row !== head); // 成功才出队
          markInjected(state, { taskId: head.taskId, seq: head.seq, ledgerKey: ledger.key });
          delivered.push({
            taskId: head.taskId,
            seq: head.seq,
            trigger: head.trigger,
            workspace: ledger.name,
            workspaceRoot: ledger.workspaceRoot,
            ledgerKey: ledger.key,
            requestId: result.requestId,
            status: result.status,
          });
        } else if (result.code === "busy") {
          deferred.push({ taskId: head.taskId, seq: head.seq, reason: "still-busy", ledgerKey: ledger.key });
        } else if (result.code === "no-route") {
          // 同上：留在队列里，下轮再试（不出队、不记 injected）。
          deferred.push({ taskId: head.taskId, seq: head.seq, reason: "no-route", ledgerKey: ledger.key });
        } else {
          state.pending = state.pending.filter((row) => row !== head);
          failures.push({ taskId: head.taskId, seq: head.seq, code: result.code, detail: result.detail, ledgerKey: ledger.key });
          log(`[agent-bus-bridge] 补投失败 task=${head.taskId} ${result.code}: ${result.detail}`);
        }
      }
    }

    // ── ④ 新候选 ────────────────────────────────────────────────────
    const budget = config.maxInjectPerCycle - delivered.length;
    // 本账补投因「会话忙」被压住时不再叠加新候选：宁可下一轮一起投，也不抢队。
    // 只认 busy——投递硬失败**不许**堵住本账后续新单（一次永久失败会冻住整本账）。
    const ledgerBlocked = deferred.some((d) => d.ledgerKey === ledger.key && d.reason !== "dry-run");
    if (skipNewCandidates) {
      // 首跑/新账：历史候选只养水位不投（pending 已在上面照常处理完）。
      ledgerSkippedBacklog = selection.candidates.length;
      skippedBacklog += ledgerSkippedBacklog;
      if (ledgerSkippedBacklog > 0) {
        log(
          `[agent-bus-bridge] ${firstRun ? "首跑" : "新账"}[${ledger.name}]：跳过 ${ledgerSkippedBacklog} 条历史候选，` +
            `仅推进水位到 seq=${Math.max(offset.lastSeq, selection.maxSeq)}（${ledger.busDir}）`,
        );
      } else if (!known) {
        log(`[agent-bus-bridge] ${firstRun ? "首跑" : "新账"}[${ledger.name}]：无历史候选，水位从 seq=${Math.max(offset.lastSeq, selection.maxSeq)} 起（${ledger.busDir}）`);
      }
    } else if (budget > 0 && !ledgerBlocked) {
      annotateReportSeats(selection.candidates, config.agentId, ledger.workspaceRoot);
      const withTriggers = renderTriggers(selection.candidates, config.triggerTemplate, ledger);
      for (const candidate of withTriggers.slice(0, budget)) {
        if (config.dryRun) {
          // 干跑**不写待补投**：否则转 live 那一刻会把干跑期间攒下的历史候选一次性投出去。
          deferred.push({ taskId: candidate.taskId, seq: candidate.seq, reason: "dry-run", ledgerKey: ledger.key });
          log(`[agent-bus-bridge] DRY[${ledger.name}] task=${candidate.taskId} seq=${candidate.seq}`);
          continue;
        }
        // 同一批增量里 created 之后紧跟 claimed 的情况（快任务）：投出去也是白醒。
        const verdict = pendingVerdict(taskStatus, candidate.taskId, { allowTerminal: candidate.report === true });
        if (verdict.drop) {
          dropped.push({ taskId: candidate.taskId, seq: candidate.seq, status: verdict.status, atSeq: verdict.seq, ledgerKey: ledger.key });
          log(
            `[agent-bus-bridge] 候选丢弃 task=${candidate.taskId}：该任务已 ${verdict.status}` +
              `（依据 seq=${verdict.seq ?? "?"}）——不必叫醒会话`,
          );
          continue;
        }
        const result = await tryDeliver({ wake, host, config, route: delegationRouteFor(route, candidate, "dsh"), taskId: candidate.taskId, trigger: candidate.trigger, log });
        if (result.ok) {
          markInjected(state, { taskId: candidate.taskId, seq: candidate.seq, ledgerKey: ledger.key });
          delivered.push({ ...candidate, requestId: result.requestId, status: result.status });
        } else if (result.code === "busy") {
          enqueuePending(state, { ...candidate, reason: "busy" });
          deferred.push({ taskId: candidate.taskId, seq: candidate.seq, reason: "busy", ledgerKey: ledger.key });
          break;
        } else if (result.code === "no-route") {
          // 路由不可用：候选进待补投（不丢），并停止本账后续投递——
          // 同一轮里路由是同一个，再试也还是不可用，徒增日志。
          enqueuePending(state, { ...candidate, reason: "no-route" });
          deferred.push({ taskId: candidate.taskId, seq: candidate.seq, reason: "no-route", ledgerKey: ledger.key });
          break;
        } else {
          failures.push({ taskId: candidate.taskId, seq: candidate.seq, code: result.code, detail: result.detail, ledgerKey: ledger.key });
          enqueuePending(state, { ...candidate, reason: result.code });
          log(`[agent-bus-bridge] 投递失败 task=${candidate.taskId} ${result.code}: ${result.detail}`);
        }
      }
      // 超出本批预算的候选：进待补投，下一轮接着投（不丢）；干跑不入队（同上）。
      for (const rest of withTriggers.slice(budget)) {
        if (!config.dryRun) enqueuePending(state, { ...rest, reason: "cycle-budget" });
        deferred.push({ taskId: rest.taskId, seq: rest.seq, reason: "cycle-budget", ledgerKey: ledger.key });
      }
    }

    // ── ⑤ kimi 通道（v0.9 推启动，需求单《总线唤醒-kimi推启动-需求单-v1》）──────────────
    // payload.to === config.kimiAgentId（bus.ts 解析后的 agent_id，非封号）的候选，直投 kimi
    // desktop 内嵌 server：POST /api/v1/sessions/{sid}/prompts——推启动开新轮（kimi 侧 hook 环
    // 只能「送达」不能自启轮次，A6 实弹结论 2026-11-18）。与 dsh 通道完全并行：独立预算（同
    // maxInjectPerCycle）、独立失败分诊；pending 行以 channel:"kimi" 标记同队列分道投递（上面的
    // 公共清洗循环对 kimi 行照样做终端态清洗，不重复做）。不做 N≥2 合并（kimi 单量低，一 tick
    // 一条，30s 间隔足够）。投递失败不 markInjected——台账任务还在，kimi 侧 hook 环/下次交互
    // 仍可捡起（回落路径，双保险）。
    if (config.kimiEnabled === true && kimiRoute !== null) {
      const kimiSelection = selectCandidates({
        events: scanned.events,
        agentId: config.kimiAgentId,
        lastSeq: offset.lastSeq,
        injectedTaskIds: injectedTaskIds(state),
        delegationTags,
      });
      if (config.dryRun) {
        // 干跑只记不投（与 dsh ④ 同口径：不入队，防转 live 那刻把干跑期攒的一次性投出）
        for (const candidate of kimiSelection.candidates) {
          kimiDeferred.push({ taskId: candidate.taskId, seq: candidate.seq, reason: "dry-run", ledgerKey: ledger.key });
          log(`[agent-bus-bridge] DRY[kimi][${ledger.name}] task=${candidate.taskId} seq=${candidate.seq}`);
        }
      } else {
        // 待补投优先（宁延勿抢，与 dsh ③ 同纪律）
        const kimiPending = state.pending.filter((row) => row.ledgerKey === ledger.key && row.channel === "kimi");
        const head = kimiPending[0];
        if (head !== undefined && kimiDeliveredCount < config.maxInjectPerCycle) {
          const result = await tryDeliverKimi({ wakeKimiFn, config, kimiRoute: delegationRouteFor(kimiRoute, head, "kimi"), taskId: head.taskId, trigger: head.trigger, log });
          if (result.ok) {
            state.pending = state.pending.filter((row) => row !== head);
            markInjected(state, { taskId: head.taskId, seq: head.seq, ledgerKey: ledger.key });
            kimiDeliveredCount += 1;
            kimiDelivered.push({
              taskId: head.taskId,
              seq: head.seq,
              trigger: head.trigger,
              sessionId: kimiRoute.sessionId ?? null,
              workspace: ledger.name,
              workspaceRoot: ledger.workspaceRoot,
              ledgerKey: ledger.key,
            });
          } else if (result.code === "no-route" || isKimiTransient(result.code)) {
            // 路由不可用/服务暂不在/token 轮换/5xx·429：不是失败，是暂不投——留在队列里，下轮再试。
            kimiDeferred.push({ taskId: head.taskId, seq: head.seq, reason: result.code, ledgerKey: ledger.key });
          } else {
            // 硬失败（如 404 会话死）：出队留痕。台账任务还在，hook 环/下次交互仍可捡起。
            state.pending = state.pending.filter((row) => row !== head);
            kimiFailures.push({ taskId: head.taskId, seq: head.seq, code: result.code, detail: result.detail, ledgerKey: ledger.key });
            log(`[agent-bus-bridge] kimi 补投失败 task=${head.taskId} ${result.code}: ${result.detail}`);
          }
        }

        // 新候选（首跑/新账只养水位不投——与 dsh ④ 同口径）
        const kimiBudgetNow = Math.max(0, config.maxInjectPerCycle - kimiDeliveredCount);
        if (!skipNewCandidates && kimiBudgetNow > 0 && kimiSelection.candidates.length > 0) {
          annotateReportSeats(kimiSelection.candidates, config.kimiAgentId, ledger.workspaceRoot);
          const kimiWithTriggers = renderTriggers(kimiSelection.candidates, config.triggerTemplate, ledger);
          // 同批增量先过终态过滤（快任务 created→claimed 投出去也是白醒；过滤后进合并/逐条两路）。
          const kimiAlive = [];
          for (const candidate of kimiWithTriggers) {
            const verdict = pendingVerdict(taskStatus, candidate.taskId, { allowTerminal: candidate.report === true });
            if (verdict.drop) {
              dropped.push({ taskId: candidate.taskId, seq: candidate.seq, status: verdict.status, atSeq: verdict.seq, ledgerKey: ledger.key });
              continue;
            }
            kimiAlive.push(candidate);
          }
          // 同批 N≥2 合并一条注入（v1.1 条款 B 同款，自 dsh ③ 补投段套用；2026-11-27 t-0312/t-0313
          // 同批 30s 连发＝「重复注入」观感实证——「kimi 单量低不做合并」旧取舍被连派场景证伪）。
          // 合并批只算 1 条预算（预算缺省 1 也够一条覆盖两单）；report 行回报文案保真不进批。
          const kimiMergeable = kimiAlive.filter((c) => c.report !== true);
          const kimiSolo = kimiAlive.filter((c) => c.report === true);
          let kimiMergeableDone = false;
          if (kimiMergeable.length >= 2) {
            const batch = kimiMergeable;
            const trigger = renderMergedTrigger(batch, config.mergedTriggerTemplate, ledger);
            const seqs = batch.map((row) => Number(row.seq)).filter((n) => Number.isFinite(n));
            const meta = {
              taskIds: batch.map((row) => row.taskId),
              seqFrom: seqs.length > 0 ? Math.min(...seqs) : 0,
              seqTo: seqs.length > 0 ? Math.max(...seqs) : 0,
              count: batch.length,
              ledgerKey: ledger.key,
            };
            const result = await tryDeliverKimi({ wakeKimiFn, config, kimiRoute: delegationRouteFor(kimiRoute, batch[0], "kimi"), taskId: `${batch.length} 条合并`, trigger, log });
            if (result.ok) {
              // 合并注入成功：整批全记 injected（否则下一 tick 会再投一遍）。
              for (const row of batch) markInjected(state, { taskId: row.taskId, seq: row.seq, ledgerKey: ledger.key });
              kimiDeliveredCount += 1;
              kimiDelivered.push({ ...meta, trigger, sessionId: kimiRoute.sessionId ?? null, workspace: ledger.name, workspaceRoot: ledger.workspaceRoot });
              kimiMergeableDone = true;
            } else if (result.code === "no-route" || isKimiTransient(result.code)) {
              // kimi 未点卯/服务不在/token 轮换/5xx·429：整批进待补投（不丢），下轮补投优先段接着投。
              for (const row of batch) {
                enqueuePending(state, { ...row, reason: result.code, ledgerKey: ledger.key, channel: "kimi" });
                kimiDeferred.push({ taskId: row.taskId, seq: row.seq, reason: result.code, ledgerKey: ledger.key });
              }
              kimiMergeableDone = true;
            } else {
              // 硬失败（如 404 会话死）：整批入队再给一次机会（kimi 新候选口径），留痕；不回退逐条（同轮路由同一个）。
              for (const row of batch) enqueuePending(state, { ...row, reason: result.code, ledgerKey: ledger.key, channel: "kimi" });
              kimiFailures.push({ taskId: `${batch.length} 条合并`, seq: meta.seqTo, code: result.code, detail: result.detail, ledgerKey: ledger.key });
              log(`[agent-bus-bridge] kimi 合并投递失败 ${result.code}: ${result.detail}`);
              kimiMergeableDone = true;
            }
          }
          if (!kimiMergeableDone) {
            const kimiRemaining = [...kimiMergeable, ...kimiSolo];
            const kimiBudgetLeft = Math.max(0, config.maxInjectPerCycle - kimiDeliveredCount);
            for (const candidate of kimiRemaining.slice(0, kimiBudgetLeft)) {
              const result = await tryDeliverKimi({ wakeKimiFn, config, kimiRoute: delegationRouteFor(kimiRoute, candidate, "kimi"), taskId: candidate.taskId, trigger: candidate.trigger, log });
              if (result.ok) {
                markInjected(state, { taskId: candidate.taskId, seq: candidate.seq, ledgerKey: ledger.key });
                kimiDeliveredCount += 1;
                kimiDelivered.push({ ...candidate, sessionId: kimiRoute.sessionId ?? null });
              } else if (result.code === "no-route" || isKimiTransient(result.code)) {
                // kimi 未点卯/服务不在/token 轮换/5xx·429：候选进待补投（不丢），停本账后续 kimi 投递——同轮路由同一个。
                enqueuePending(state, { ...candidate, reason: result.code, ledgerKey: ledger.key, channel: "kimi" });
                kimiDeferred.push({ taskId: candidate.taskId, seq: candidate.seq, reason: result.code, ledgerKey: ledger.key });
                break;
              } else {
                // 硬失败：与 dsh ④ 同口径——新候选入队再给一次机会，失败留痕。
                enqueuePending(state, { ...candidate, reason: result.code, ledgerKey: ledger.key, channel: "kimi" });
                kimiFailures.push({ taskId: candidate.taskId, seq: candidate.seq, code: result.code, detail: result.detail, ledgerKey: ledger.key });
                log(`[agent-bus-bridge] kimi 投递失败 task=${candidate.taskId} ${result.code}: ${result.detail}`);
              }
            }
            // 超预算的余量进待补投，下一轮接着投（不丢）。
            for (const rest of kimiRemaining.slice(kimiBudgetLeft)) {
              enqueuePending(state, { ...rest, reason: "cycle-budget", ledgerKey: ledger.key, channel: "kimi" });
              kimiDeferred.push({ taskId: rest.taskId, seq: rest.seq, reason: "cycle-budget", ledgerKey: ledger.key });
            }
          }
        }
      }
    }

    // ── ⑥ zcode 通道（v1.0 Z2 推启动，需求单《总线唤醒-zcode推启动-需求单-v1》）──────────────
    // payload.to === config.zcodeAgentId 的候选，spawn zcode CLI（--resume/--prompt/--mode yolo/
    // --json）推启动开轮——与 kimi 通道完全同构（§2），投递介质换成跨宿主进程派生（§6.3 御批接受）。
    // 独立预算（同 maxInjectPerCycle）、独立失败分诊（瞬时态留队，硬失败出队留痕——台账任务还在，
    // zcode 侧 hook 环/下次交互仍可捡起＝回落双保险）；pending 行 channel:"zcode" 同队列分道投递。
    // 不做 N≥2 合并。同会话并发防踩：inFlight 集合（wakeZcode busy）＋wakeZcode 绝不抛。
    if (config.zcodeEnabled === true && zcodeRoute !== null) {
      const zcodeSelection = selectCandidates({
        events: scanned.events,
        agentId: config.zcodeAgentId,
        lastSeq: offset.lastSeq,
        injectedTaskIds: injectedTaskIds(state),
        delegationTags,
      });

      if (config.dryRun) {
        // 干跑只记不投（与 dsh/kimi 同口径：不入队，防转 live 那刻把干跑期攒的一次性投出）
        for (const candidate of zcodeSelection.candidates) {
          zcodeDeferred.push({ taskId: candidate.taskId, seq: candidate.seq, reason: "dry-run", ledgerKey: ledger.key });
          log(`[agent-bus-bridge] DRY[zcode][${ledger.name}] task=${candidate.taskId} seq=${candidate.seq}`);
        }
      } else {
        // 待补投优先（宁延勿抢，与 kimi ③ 同纪律）
        const zcodePending = state.pending.filter((row) => row.ledgerKey === ledger.key && row.channel === "zcode");
        const head = zcodePending[0];
        if (head !== undefined && zcodeDeliveredCount < config.maxInjectPerCycle) {
          const result = await tryDeliverZcode({ wakeZcodeFn, config, zcodeRoute: delegationRouteFor(zcodeRoute, head, "zcode"), taskId: head.taskId, trigger: head.trigger, zcodeInFlight, log });
          if (result.ok) {
            state.pending = state.pending.filter((row) => row !== head);
            markInjected(state, { taskId: head.taskId, seq: head.seq, ledgerKey: ledger.key });
            zcodeDeliveredCount += 1;
            zcodeDelivered.push({
              taskId: head.taskId,
              seq: head.seq,
              trigger: head.trigger,
              sessionId: zcodeRoute.sessionId ?? null,
              workspace: ledger.name,
              workspaceRoot: ledger.workspaceRoot,
              ledgerKey: ledger.key,
            });
          } else if (result.code === "no-route" || isZcodeTransient(result.code)) {
            // 路由不可用/CLI 环境暂缺/同会话在飞：不是失败，是暂不投——留在队列里，下轮再试。
            zcodeDeferred.push({ taskId: head.taskId, seq: head.seq, reason: result.code, ledgerKey: ledger.key });
          } else {
            // 硬失败（如 session-not-found 会话死）：出队留痕。台账任务还在，hook 环/下次交互仍可捡起。
            state.pending = state.pending.filter((row) => row !== head);
            zcodeFailures.push({ taskId: head.taskId, seq: head.seq, code: result.code, detail: result.detail, ledgerKey: ledger.key });
            log(`[agent-bus-bridge] zcode 补投失败 task=${head.taskId} ${result.code}: ${result.detail}`);
          }
        }

        // 新候选（首跑/新账只养水位不投——与 dsh/kimi 同口径）
        const zcodeBudgetNow = Math.max(0, config.maxInjectPerCycle - zcodeDeliveredCount);
        if (!skipNewCandidates && zcodeBudgetNow > 0 && zcodeSelection.candidates.length > 0) {
          annotateReportSeats(zcodeSelection.candidates, config.zcodeAgentId, ledger.workspaceRoot);
          const zcodeWithTriggers = renderTriggers(zcodeSelection.candidates, config.triggerTemplate, ledger);
          for (const candidate of zcodeWithTriggers.slice(0, zcodeBudgetNow)) {
            // 同一批增量里 created 之后紧跟终态的情况（快任务）：投出去也是白醒。
            const verdict = pendingVerdict(taskStatus, candidate.taskId, { allowTerminal: candidate.report === true });
            if (verdict.drop) {
              dropped.push({ taskId: candidate.taskId, seq: candidate.seq, status: verdict.status, atSeq: verdict.seq, ledgerKey: ledger.key });
              continue;
            }
            const result = await tryDeliverZcode({ wakeZcodeFn, config, zcodeRoute: delegationRouteFor(zcodeRoute, candidate, "zcode"), taskId: candidate.taskId, trigger: candidate.trigger, zcodeInFlight, log });
            if (result.ok) {
              markInjected(state, { taskId: candidate.taskId, seq: candidate.seq, ledgerKey: ledger.key });
              zcodeDeliveredCount += 1;
              zcodeDelivered.push({ ...candidate, sessionId: zcodeRoute.sessionId ?? null });
            } else if (result.code === "no-route" || isZcodeTransient(result.code)) {
              // zcode 未点卯/CLI 环境缺/同会话在飞：候选进待补投（不丢），停本账后续 zcode 投递——同轮路由同一个。
              enqueuePending(state, { ...candidate, reason: result.code, ledgerKey: ledger.key, channel: "zcode" });
              zcodeDeferred.push({ taskId: candidate.taskId, seq: candidate.seq, reason: result.code, ledgerKey: ledger.key });
              break;
            } else {
              // 硬失败：与 dsh/kimi 同口径——新候选入队再给一次机会，失败留痕。
              enqueuePending(state, { ...candidate, reason: result.code, ledgerKey: ledger.key, channel: "zcode" });
              zcodeFailures.push({ taskId: candidate.taskId, seq: candidate.seq, code: result.code, detail: result.detail, ledgerKey: ledger.key });
              log(`[agent-bus-bridge] zcode 投递失败 task=${candidate.taskId} ${result.code}: ${result.detail}`);
            }
          }
          // 超预算的余量进待补投，下一轮接着投（不丢）。
          for (const rest of zcodeWithTriggers.slice(zcodeBudgetNow)) {
            enqueuePending(state, { ...rest, reason: "cycle-budget", ledgerKey: ledger.key, channel: "zcode" });
            zcodeDeferred.push({ taskId: rest.taskId, seq: rest.seq, reason: "cycle-budget", ledgerKey: ledger.key });
          }
        }
      }
    }

    const nextSeq = Math.max(offset.lastSeq, selection.maxSeq);
    setLedgerOffset(state, ledger.key, { lastSeq: nextSeq });
    ledgerReports.push({
      key: ledger.key,
      name: ledger.name,
      busDir: ledger.busDir,
      workspaceRoot: ledger.workspaceRoot,
      offset: scanned.offset,
      reset: scanned.reset,
      missing: scanned.missing,
      scanned: scanned.events.length,
      payloadStates: scanned.payloadStates,
      skippedLines: scanned.skippedLines,
      lastLineTruncated: scanned.lastLineTruncated,
      filter: selection.stats,
      unresolved: selection.unresolved,
      lastSeq: nextSeq,
      skippedBacklog: ledgerSkippedBacklog,
      firstRun: skipNewCandidates,
      businessEvents,
    });
  }

  // ── 池心跳（P-b）：业务账对应的池文件刷 occupancy.bridge_seen_at（在挂印清扫前，同源业务统计）──
  let poolHeartbeat = null;
  if (typeof config.onDutyPath === "string" && config.onDutyPath !== "") {
    try {
      poolHeartbeat = await (deps.poolHeartbeat ?? sweepPoolHeartbeats)({
        busHome: path.dirname(config.onDutyPath),
        observedWsKeys: new Set(ledgers.map((l) => normalizeWsKey(l.workspaceRoot))), // 盯防面全量（bridge_observed_at 刷新源）
        businessSeenWsKeys: new Set(ledgers.filter((l) => businessLedgerKeys.has(l.key)).map((l) => normalizeWsKey(l.workspaceRoot))), // 本轮真有 task.*/agent.* 动静（bridge_seen_at 刷新源——左相 t-0136 R1 甲案：seen 刷新权在业务信号，业务静默时长才可累积）
        now: startedAt,
        idleThresholdMs: config.idleThresholdMs, // 软项②（t-0142）：池陈旧阈值与 duty 同源接 config
        probe: probeFn, // #4 占用探活（与挂印清扫同一探活依赖，测试注入同源）
        host,
        log,
      });
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      log(`[agent-bus-bridge] 池心跳清扫异常（跳过本轮）：${detail}`); // 检查批 P1 顺手：原 log() 空参＝异常细节全吞只落 undefined
      poolHeartbeat = { changed: false, poolsTouched: 0, alarms: [] };
    }
  }

  // ── 挂印清扫（上朝制 P-b，提案 §2.2；在账循环后跑：心跳要用本轮的业务事件统计）──
  // 排在路由解之后一轮生效：本轮开头的 route 读到的是**上一轮末**清扫后的表——
  // 30s 延迟是设计内的（与「路由 ≤1 轮询周期生效」同一口径）。
  // routeMode=config 时照扫：挂印是当值表卫生，与「投递目标由谁决定」正交。
  let idle = null;
  if (config.idleSweep !== false && typeof config.onDutyPath === "string" && config.onDutyPath !== "") {
    try {
      idle = await idleSweepFn({
        onDutyPath: config.onDutyPath,
        ledgers,
        businessLedgerKeys,
        idleThresholdMs: config.idleThresholdMs,
        now: startedAt,
        probe: probeFn,
        host,
        log,
      });
    } catch (error) {
      // 清扫任何异常都不许影响投递主流程（它是卫生员，不是闸门）
      const detail = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
      log(`[agent-bus-bridge] 挂印清扫异常（跳过本轮）：${detail}`);
      idle = { changed: false, retired: [], refreshed: 0, initialized: 0, alarms: [], reason: `sweep-threw:${detail}` };
    }
  }
  // 软项③（t-0142，2026-11-23 批三）：报警去重上浮挪出 idleSweep 守卫——原 dedupeAlarms 在
  // idleSweep try 内，config.idleSweep===false 时池报警照算不落日志（算而不报＝值守盲装）。
  // 当值＋池两源报警合并，逐条指纹去重（热插拔检查批 #3——组级指纹病见 dedupeAlarms JSDoc）。
  dedupeAlarms(runtime, [...((idle && idle.alarms) ?? []), ...((poolHeartbeat && poolHeartbeat.alarms) ?? [])], (line) => log(line));

  // ── 聚合报告（顶层字段保持 v0.3 形状，面板与老测试照读）──────────────
  const agg = (pick) => ledgerReports.reduce((acc, r) => acc + (Number(pick(r)) || 0), 0);
  const payloadStates = { inline: 0, externalized: 0, unavailable: 0, none: 0 };
  for (const r of ledgerReports) {
    for (const key of Object.keys(payloadStates)) payloadStates[key] += Number(r.payloadStates?.[key]) || 0;
  }
  const filterStats = { scanned: 0, staleSeq: 0, notCreated: 0, other: 0, unresolved: 0, duplicateTask: 0, hit: 0 };
  for (const r of ledgerReports) {
    for (const key of Object.keys(filterStats)) filterStats[key] += Number(r.filter?.[key]) || 0;
  }
  const lastSeq = ledgerReports.reduce((acc, r) => Math.max(acc, Number(r.lastSeq) || 0), 0);

  return {
    at: new Date(startedAt).toISOString(),
    ledgers: ledgerReports,
    offset: agg((r) => r.offset),
    reset: ledgerReports.some((r) => r.reset === true),
    missing: ledgerReports.some((r) => r.missing === true),
    scanned: agg((r) => r.scanned),
    payloadStates,
    skippedLines: agg((r) => r.skippedLines),
    lastLineTruncated: ledgerReports.some((r) => r.lastLineTruncated === true),
    filter: filterStats,
    unresolved: ledgerReports.flatMap((r) => (r.unresolved ?? []).map((u) => ({ ...u, ledgerKey: r.key }))),
    delivered,
    deferred,
    failures,
    dropped,
    merged,
    skippedBacklog,
    pendingLeft: state.pending.length,
    lastSeq,
    dryRun: config.dryRun,
    firstRun,
    /** v0.5 路由结果（面板/日志/验收断言用） */
    route: {
      source: route.source,
      session_id: route.sessionId ?? null,
      note: route.note,
      duty_count: route.dutyCount,
      routable: route.routable.length,
      skipped: route.skipped.length,
      diagnostics: route.diagnostics,
    },
    /** v0.6 挂印清扫结果（上朝制 P-b；null＝未清扫——没配 onDutyPath 或被关） */
    idle,
    /** v0.8 池心跳结果（P-b 池路由源配套；null＝未执行） */
    poolHeartbeat,
    /** v0.9 kimi 通道结果（推启动；null＝未启用 kimiEnabled） */
    kimi:
      config.kimiEnabled === true
        ? {
            route: {
              source: kimiRoute?.source ?? null,
              session_id: kimiRoute?.sessionId ?? null,
              note: kimiRoute?.note ?? null,
            },
            delivered: kimiDelivered,
            deferred: kimiDeferred,
            failures: kimiFailures,
          }
        : null,
    /** v1.0 zcode 通道结果（Z2 推启动；null＝未启用 zcodeEnabled） */
    zcode:
      config.zcodeEnabled === true
        ? {
            route: {
              source: zcodeRoute?.source ?? null,
              session_id: zcodeRoute?.sessionId ?? null,
              note: zcodeRoute?.note ?? null,
            },
            delivered: zcodeDelivered,
            deferred: zcodeDeferred,
            failures: zcodeFailures,
          }
        : null,
  };
}

/**
 * P-s3 路由消费（2026-11-23 #4 批·数据面闭环）：回报候选带委派方 session_id 真据（created 行
 * 归档，selectCandidates 随行）时**直达该会话**，跳过 duty/池表「按当前占用猜」——t-0151 投窗
 * 病根（agent_id 级路由分不出全局席 vs 池席，dsh 双活跃时猜错窗）。仅 report 候选消费：定向单
 * 目标是**承办者**，行内 session_id 是委派方的，不适用。形状按通道校验（SESSION_SHAPE_RES）；
 * 未及/不合法→原 route 兜底（零行为变化）。route source 改 "delegation-session" 便于日志判别。
 * @param {{sessionId?:string, source:string, note:string}|null} baseRoute 原通道路由（可为 null）
 * @param {{report?:boolean, session_id?:string}} candidate 候选（report 候选随行 session_id）
 * @param {"dsh"|"kimi"|"zcode"} channel 形状表键
 */
function delegationRouteFor(baseRoute, candidate, channel) {
  if (baseRoute === null || baseRoute === undefined || candidate?.report !== true) return baseRoute;
  const sid = typeof candidate.session_id === "string" ? candidate.session_id.trim() : "";
  const shape = SESSION_SHAPE_RES[channel];
  if (sid === "" || shape === undefined || !shape.test(sid)) return baseRoute;
  return { ...baseRoute, sessionId: sid, source: "delegation-session", note: "P-s3 行内委派方 session_id 真据直达" };
}

/**
 * kimi 通道投递一条（v0.9）。路由不可用（sessionId 空）→ no-route（调用方当「暂不投」：
 * 留 pending 不丢）；异常压成 kimi-wake-threw，绝不抛出——一轮不因单条失败中断（同 tryDeliver）。
 *
 * @param {{wakeKimiFn:(args:object)=>Promise<object>, config:object,
 *          kimiRoute:{sessionId?:string, source:string, note:string}|null,
 *          taskId:string, trigger:string, log:(line:string)=>void}} params
 */
async function tryDeliverKimi({ wakeKimiFn, config, kimiRoute, taskId, trigger, log }) {
  if (kimiRoute === null || typeof kimiRoute?.sessionId !== "string" || kimiRoute.sessionId === "") {
    return {
      ok: false,
      code: "no-route",
      detail: `kimi 路由不可用（${kimiRoute?.source ?? "unknown"}：${kimiRoute?.note ?? "无目标会话"}）——不投，避免投错`,
    };
  }
  const result = await wakeKimiFn({ sessionId: kimiRoute.sessionId, text: trigger, kimiHome: config.kimiHome }).catch(
    (error) => {
      const detail = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
      log(`[agent-bus-bridge] kimi wake 抛错 task=${taskId}: ${detail}`);
      return { ok: false, code: "kimi-wake-threw", detail };
    },
  );
  return result;
}

/**
 * zcode 通道投递一条（v1.0 Z2）。路由不可用（sessionId 空）→ no-route（调用方当「暂不投」：
 * 留 pending 不丢）；异常压成 zcode-wake-threw（瞬时态），绝不抛出——一轮不因单条失败中断（同 tryDeliverKimi）。
 *
 * @param {{wakeZcodeFn:(args:object)=>Promise<object>, config:object,
 *          zcodeRoute:{sessionId?:string, source:string, note:string}|null,
 *          taskId:string, trigger:string, zcodeInFlight:Set<string>, log:(line:string)=>void}} params
 */
async function tryDeliverZcode({ wakeZcodeFn, config, zcodeRoute, taskId, trigger, zcodeInFlight, log }) {
  if (zcodeRoute === null || typeof zcodeRoute?.sessionId !== "string" || zcodeRoute.sessionId === "") {
    return {
      ok: false,
      code: "no-route",
      detail: `zcode 路由不可用（${zcodeRoute?.source ?? "unknown"}：${zcodeRoute?.note ?? "无目标会话"}）——不投，避免投错`,
    };
  }
  const result = await wakeZcodeFn({
    sessionId: zcodeRoute.sessionId,
    text: trigger,
    zcodeCliPath: config.zcodeCliPath,
    nodePath: config.zcodeNodePath,
    // provider 配置两枚路径必须随 spawn 注入，否则 CLI 带 --prompt 一律在定位阶段失败
    // （--version 假绿，详见 zcode.js 文件头勘定偏差②）。
    env: config.zcodeEnv,
    cwd: config.zcodeCwd,
    inFlight: zcodeInFlight,
    onLateExit: (verdict) => {
      log(`[agent-bus-bridge] zcode 迟到收尾 task=${taskId} ${verdict.code}: ${verdict.detail}（投递已成立，仅留痕）`);
    },
  }).catch((error) => {
    const detail = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
    log(`[agent-bus-bridge] zcode wake 抛错 task=${taskId}: ${detail}`);
    return { ok: false, code: "zcode-wake-threw", detail };
  });
  return result;
}

/**
 * 投递一条，把异常也压成 result（绝不抛出，故一轮不会因单条失败中断）。
 *
 * v0.5：目标会话由 `route` 决定，不再直接读 `config.sessionId`。
 * **路由不可用（`route.sessionId` 为空）时不投**，返回 `no-route`——
 * 调用方会把它当「暂不投」处理（进 pending，不丢），而不是硬失败。
 */
async function tryDeliver({ wake, host, config, route, taskId, trigger, log }) {
  if (typeof route?.sessionId !== "string" || route.sessionId === "") {
    return {
      ok: false,
      code: "no-route",
      detail: `路由不可用（${route?.source ?? "unknown"}：${route?.note ?? "无目标会话"}）——不投，避免投错会话`,
    };
  }
  const result = await wake(host, { sessionId: route.sessionId, text: trigger, mode: config.promptMode }).catch(
    (error) => {
      const detail = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
      log(`[agent-bus-bridge] wake 抛错 task=${taskId}: ${detail}`);
      return { ok: false, code: "wake-threw", detail };
    },
  );
  // M5/B5：**恢复要有正向信号**。
  // 原先只有失败留日志（no-session-controller 等），成功静默——于是「通道已恢复」永远看不见，
  // 运维只能靠「不再报错」反推。这里在「上一次失败 → 这次成功」的跃迁上打一行。
  noteChannelTransition(result, log);
  return result;
}

/**
 * M5/B5：sessionController 通道的失败→成功跃迁日志。
 *
 * 为什么需要：宿主 sessionController 在 apply 之后才就位（组合顺序不定），桥每轮现取
 * （index.js 的 host 是 getter，bridge.js:191 每次读 host?.sessionController），
 * 所以**功能上一直会自愈**——但日志里只有「暂无」，恢复时一声不响。
 * 实测 2026-11-16 04:35Z 挂载时报「宿主暂无」，之后无声恢复，看日志无法判断何时通的。
 */
const channelState = { lastFailedCode: null };

function noteChannelTransition(result, log) {
  const code = result?.ok === true ? null : (result?.code ?? "unknown");
  const wasFailed = channelState.lastFailedCode;
  if (code === null && wasFailed !== null) {
    log(`[agent-bus-bridge] 通道已恢复：此前失败 ${wasFailed}，本轮投递成功`);
  }
  channelState.lastFailedCode = code;
}
