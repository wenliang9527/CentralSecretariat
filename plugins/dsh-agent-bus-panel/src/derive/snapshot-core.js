// snapshot-core.js — 汇总快照（/snapshot 路由返回值）＋任务行双粒度投影＋外来代污染读数＋
// 单任务详情＋B2/M1 纪律标记红绿灯（D1–D4）。
// 自 derive.js 抽件（2026-12-04 外审批拆分件③·右相自营；行为零变化＝字面搬运）。
import { TERMINAL, countEvents } from "./core.js";
import { parseTaskLevel, isHandoffIntent, deriveLevelStats } from "./intent.js";
import { deriveTasks, buildTree, flattenTree } from "./task-tree.js";
import {
  runAssertions,
  healthOf,
  deriveSealRejections,
  deriveDualCheck,
  deriveHeartbeat,
} from "./assertions.js";
import { deriveCourt, deriveChronicle } from "./court.js";

// ── 汇总快照 ──────────────────────────────────────────────────────────────

/**
 * 一个工作区的完整派生快照（面板 /snapshot 路由的返回值）。
 * @param {object[]} events
 * @param {object} [opts]
 * @param {number} [opts.nowMs]
 * @param {object[]} [opts.courtRows] 可选：roles.buildCourt() 投影，给了才算 V7
 * @param {{scanned:number,marked:number,files:object[]}} [opts.decisionMarkers]
 *   可选：`plans/*-decision.md` 首行的 [复核:] 统计（D2 第二承载面）。
 *   文件读取属 IO，由 snapshot.js 读好后传进来——derive 层保持零 IO。
 * @returns {object}
 */
export function deriveSnapshot(events, opts = {}) {
  const nowMs = opts.nowMs ?? Date.now();
  const tasks = deriveTasks(events);
  const tree = buildTree(tasks);
  const assertions = runAssertions(tasks);
  // B3/P1：列表粒度（默认）。详情走 /task 端点的 deriveTaskDetail，避免每 2s 全量下发。
  const detail = opts.detail === true;
  const snapshot = {
    task_count: tasks.size,
    tree: flattenTree(tree).map(({ task, level }) => ({
      level,
      ...(detail ? pickTaskDetail(task) : pickTaskLite(task)),
    })),
    orphans: tree.orphans.map((t) => t.task_id),
    assertions,
    health: healthOf(assertions),
    event_stats: countEvents(events),
    seal_rejections: deriveSealRejections(tasks),
    dual_check: deriveDualCheck(tasks),
    heartbeat: deriveHeartbeat(tasks, events, nowMs),
    chronicle: deriveChronicle(events),
    // 委托级分布（v1.4 §2 / 提案 §6.6）：F 占比＋级标记缺失数
    levels: deriveLevelStats(tasks),
    // B2/M1：纪律标记红绿灯（D1 分拣 / D2 复核 / D3 章京·检席 / D4 承接单文法）
    discipline: deriveDiscipline(tasks, { decisionMarkers: opts.decisionMarkers }),
  };
  // V7 朝堂需要名册（roles.buildCourt 的产物），没给就略过——
  // 保持「derive 层不读文件」的纪律：名册由 snapshot.js 读出后传进来。
  if (Array.isArray(opts.courtRows)) {
    snapshot.court = deriveCourt(opts.courtRows, events, tasks, nowMs);
  }
  return snapshot;
}

/**
 * 任务行的**列表粒度**（B3/P1）：只回列表视图真正用到的字段。
 *
 * 为什么拆（实测 t-0030）：tree 全量 26,574 B、25 条任务平均 1063 B/条，而
 * `ViewTree` 只用 level/task_id/status/delegator/delegatee/depth；`ViewReplay` 用
 * e_level/markers。intent 全文 + progress_log 5 条 + owner_history 等只在**点开某任务**时
 * 才用得上——却每 2 秒随列表全量下发（一轮 69KB、一小时 122MB）。
 *
 * 精简后实测 26,574 → 2,681 B（-90%）。详情字段改走 `/task?ws=&id=` 按需取。
 */
function pickTaskLite(t) {
  const intent = typeof t.intent === "string" ? t.intent : undefined;
  const lv = parseTaskLevel(intent);
  return {
    task_id: t.task_id,
    status: t.status,
    depth: t.depth,
    parent_id: t.parent_id,
    delegator: t.delegator,
    delegatee: t.delegatee,
    created_at: t.created_at,
    terminal_at: t.terminal_at,
    // 列表徽标所需（V2 的行集与红绿），正则已在派生层算好
    e_level: isHandoffIntent(intent),
    markers: {
      seal: intent !== undefined && /\[御批:已准/.test(intent),
      permit: intent !== undefined && /\[准奏:/.test(intent),
    },
    // 委托级徽（v1.4）：级与 explicit 一起下发——缺标记也显示 A，但界面须能标「推断」
    task_level: lv.level,
    task_level_explicit: lv.explicit,
    intent_truncated: intent !== undefined && intent.length > 200,
    progress_count: t.progress_count,
  };
}

/**
 * 任务行的**详情粒度**（B3/P1）：`/task` 端点返回，供详情面板用。
 * 含 intent 全文、progress 自述、owner_history 等——这些只在点开时取一次。
 */
function pickTaskDetail(t) {
  const intent = typeof t.intent === "string" ? t.intent : undefined;
  const lv = parseTaskLevel(intent);
  return {
    task_id: t.task_id,
    status: t.status,
    depth: t.depth,
    parent_id: t.parent_id,
    delegator: t.delegator,
    delegatee: t.delegatee,
    created_at: t.created_at,
    terminal_at: t.terminal_at,
    intent,
    intent_len: intent === undefined ? 0 : intent.length,
    intent_truncated: intent !== undefined && intent.length > 200,
    e_level: isHandoffIntent(intent),
    task_level: lv.level,
    task_level_explicit: lv.explicit,
    markers: {
      seal: intent !== undefined && /\[御批:已准/.test(intent),
      permit: intent !== undefined && /\[准奏:/.test(intent),
    },
    reason: t.reason,
    result_ref: t.result_ref,
    summary: t.summary,
    owner_history: t.owner_history,
    progress_count: t.progress_count,
    progress_log: t.progress_log.slice(-5),
    last_actor: t.last_actor,
  };
}

function pickTask(t) {
  const intent = typeof t.intent === "string" ? t.intent : undefined;
  const lv = parseTaskLevel(intent);
  return {
    task_id: t.task_id,
    status: t.status,
    depth: t.depth,
    parent_id: t.parent_id,
    delegator: t.delegator,
    delegatee: t.delegatee,
    created_at: t.created_at,
    terminal_at: t.terminal_at,
    // B2/P2（t-0030 检单 F4）：intent 不再无提示截断。
    // 原实现 slice(0,200) 会把平均 384 字的真意图砍掉 184 字，且用户看不出被截——
    // 「旨意缺了一半还浑然不觉」比不给看更坏。改为：短意图照给全文；长意图给全文 +
    // 一个显式长度标记，由界面决定折叠显示（见 client.js 详情面板）。
    // 保留 intent_head 供列表类视图低成本预览（不传全文时用）。
    intent,
    intent_len: intent === undefined ? 0 : intent.length,
    intent_head: intent === undefined ? undefined : intent.slice(0, 200),
    intent_truncated: intent !== undefined && intent.length > 200,
    // B2/P2（F3）：E 级（承接单）判定下沉到派生层——正则在客户端判会有两个坑：
    // ① 曾经用 `t.intent` 存在性当行集，把「不适用」显示成「不合格」（25/25 误判）；
    // ② 正则留客户端，任何字段裁剪都会再次踩。故此处一次算好布尔。
    e_level: isHandoffIntent(intent),
    task_level: lv.level,
    task_level_explicit: lv.explicit,
    markers: {
      seal: intent !== undefined && /\[御批:已准/.test(intent),
      permit: intent !== undefined && /\[准奏:/.test(intent),
    },
    reason: t.reason,
    result_ref: t.result_ref,
    summary: t.summary,
    owner_history: t.owner_history,
    progress_count: t.progress_count,
    /** 「谁在干什么」：progress 自述尾部（最多最近 5 条，界面倒序显示） */
    progress_log: t.progress_log.slice(-5),
    last_actor: t.last_actor,
  };
}

/**
 * B5/M4：外来代写入污染（R-A7）。
 *
 * 依据（2026-11-16 首测 cursor-4562 批；**2026-12-09 晚左相检单全量勘正**）：本仓 ghost 行/身份的
 * 主流成因＝**自测脚本「隔离 home ＋ 真仓 workspace」的注入**——冒烟/验收把真仓根当
 * workspace_root，隔离 home 的身份落到真仓台账＝不在本 home 名册（当日 seq=1 指纹 44/44 全对上：
 * per-home×workspace 计数器每次首写必从 1 起，常驻外部实例的 seq 应连续增长）；「另一个
 * AGENT_BUS_HOME 常驻实例并发写」只是可能性之一（bus.lock per-home，副家写入拦不住）。
 * 行数/身份数（当时实测 99 行/44 身份）随台账追加漂移——判据只认名册比对，不依赖具体数值
 * （t-0502 P2-B：写死数字会漂成错账）。
 * 手工试卯（cursor-58e4/cursor-5162/myide 系）为次要来源。
 *
 * 危害分两事，**成因不同勿混讲**：① dup_event_ids＝event_id 撞车，会让启动重放去重折叠历史段
 * （三省六部提案 Y5 实证 6 条；现存 5 组全是 A10 治本前历史行，与 ghost 无关）；② ghost 本身
 * ＝外名册身份行，主流成因见上。
 *
 * 本函数只统计、不清理、不阻断——append-only 是铁律，且别的实例写过来本实例拦不住。
 *
 * 近窗分级（12-09 晚 DSH 插件批）：历史测试/演练临时身份的残留行**永远在账**（append-only
 * 不可清理）——全量报「需处置」＝每次开面板都红同一批数字＝报警疲劳（警示疲劳课同源：终态
 * 历史行不追）。故分近窗/陈年两档：`ghost_recent`（recentWindowMs 内）才是值得处置的
 * 「新鲜入侵」；`ghost_stale` 是历史残留，视图层折叠为注记。**治本在写入侧**（冒烟脚本
 * workspace 双隔离，tools/smoke-fresh-install.mjs P1-3 已修＋清场断言），判据分级只是展示面。
 *
 * @param {object[]} events
 * @param {Set<string>} rosterIds 本机名册（principals.issued[].agent_id）
 * @param {{nowMs?:number, recentWindowMs?:number}} [opts] 注入时钟/近窗（测试隔离）
 * @returns {{ghost_count:number, ghost_recent:number, ghost_stale:number, ghost_agents:string[], dup_event_ids:number, total:number}}
 */
export function derivePollution(events, rosterIds, opts = {}) {
  const recentWindowMs = opts.recentWindowMs ?? 24 * 60 * 60 * 1000;
  const nowMs = opts.nowMs ?? Date.now();
  const seen = new Set();
  let dupEventIds = 0;
  const ghosts = new Set();
  let ghostCount = 0;
  let ghostRecent = 0;
  for (const ev of events) {
    if (seen.has(ev.event_id)) dupEventIds += 1;
    else seen.add(ev.event_id);
    // 外来代：agent 不是已知系统主体、且不在本机名册
    if (typeof ev.agent_id === "string" && ev.agent_id !== "" && ev.agent_id !== "system") {
      if (!rosterIds.has(ev.agent_id)) {
        ghostCount += 1;
        ghosts.add(ev.agent_id);
        const ts = typeof ev.ts === "string" ? Date.parse(ev.ts) : NaN;
        if (!Number.isNaN(ts) && nowMs - ts <= recentWindowMs) ghostRecent += 1;
      }
    }
  }
  return {
    ghost_count: ghostCount,
    ghost_recent: ghostRecent,
    ghost_stale: ghostCount - ghostRecent,
    ghost_agents: [...ghosts].sort(),
    dup_event_ids: dupEventIds,
    total: events.length,
  };
}

/**
 * 单任务详情（B3/P1）：`/task?ws=&id=` 的数据源，含 intent 全文与 progress 自述。
 *
 * 为什么单列：这些字段只在用户点开某个任务时才需要，放进 /snapshot 会让每 2 秒的
 * 轮询都背着全量 intent（实测占 26KB/69KB）。分离后列表轻、详情按需。
 *
 * @param {object[]} events 该工作区全部事件
 * @param {string} taskId
 * @returns {object|undefined} 找不到返回 undefined（路由据此回 404）
 */
export function deriveTaskDetail(events, taskId) {
  const tasks = deriveTasks(events);
  const t = tasks.get(taskId);
  if (t === undefined) return undefined;
  const tree = buildTree(tasks);
  const level = flattenTree(tree).find((x) => x.task.task_id === taskId)?.level ?? 0;
  return { level, ...pickTaskDetail(t) };
}

/**
 * B2/M1：纪律标记断言（把章程「必写」条款变成红绿灯）。
 *
 * 依据（t-0030 复核实测）：`[分拣:]` 落地 12/25 且 **t-0018 起 13 连缺**；`[复核:Lx]` 1/25。
 * 13 连缺证明「再写一条必写条款不会生效」——缺的不是条款，是**没有人在看**。
 * 故本断言只做一件事：把章程现有条款的存在性算成红绿，红灯只陈述事实，不阻断任何操作。
 *
 * 判据全部取自章程既有条款（附录 A 文法表 + §43/§85 L0 边界 + §1 章京席），零新增义务。
 *
 * @param {Map<string, object>} tasks deriveTasks() 的产物
 * @param {{decisionMarkers?:{scanned:number,marked:number,files:object[]}}} [opts]
 *   D2 的第二个承载面（见下）。零 IO 纪律：文件由 reader/snapshot 层读好传进来。
 * @returns {{id:string,name:string,verdict:'GREEN'|'RED'|'N/A',detail:string,offenders:string[]}[]}
 */
export function deriveDiscipline(tasks, opts = {}) {
  const list = [...tasks.values()];
  const out = [];
  const emit = (id, name, applicable, bad, detail, naDetail = "无适用任务", extra) => {
    out.push({
      id,
      name,
      verdict: !applicable ? "N/A" : bad.length > 0 ? "RED" : "GREEN",
      // N/A 时用该项自己的「为什么无适用」文案，而不是一句泛泛的「无适用任务」——
      // 「无承接单」「无交付物」这类具体原因才让读者知道是真没有、还是判据没跑。
      detail: applicable ? detail : naDetail,
      offenders: applicable ? bad.map((t) => t.task_id) : [],
      ...(extra ?? {}),
    });
  };

  // D1 分拣标记：非 E 级的委派任务都该带 [分拣:<档> <理由>]（章程 §分拣表 + 标记文法）。
  // E 级（承接单）由 A1 管御批/准奏，不要求分拣标记，故排除。
  // 2026-11-20 增 `open_offenders`（常政「检查清理」案）：审计读数不变（全史 RED），
  // 但「要人动手的事」卡只收在途缺口——终态行的 intent 台账 append-only 不可改写，
  // 历史欠账永远红＝报警疲劳；欠账读数留纪律区，不进需处置。
  {
    const applicable = list.filter((t) => t.intent !== undefined && !isHandoffIntent(t.intent));
    const bad = applicable.filter((t) => !/\[分拣:/.test(t.intent));
    const openOffenders = bad.filter((t) => !TERMINAL.has(t.status)).map((t) => t.task_id);
    emit(
      "D1",
      "分拣标记",
      applicable.length > 0,
      bad,
      `${bad.length}/${applicable.length} 条缺 [分拣:<档> <理由>]`,
      "无带 intent 的非承接单任务",
      { open_offenders: openOffenders },
    );
  }

  // D2 复核标记：交付型任务（有 result_ref，即真出了东西）该带 [复核:L0|L1s|L1|L2]。
  //
  // 判据取「有 result_ref」而非「所有任务」——纯问答型任务没有交付物，不强求复核档位。
  //
  // ⚠ **两个承载面，不能只看 intent**（参议 t-0032 实测）：章程附录 A 允许 [复核:] 落在
  //   ① 交付类 intent  ② `plans/<slug>-decision.md` 首行。
  //   而真实台账里 intent 面只有 1/25 命中——只统计 intent 会让 D2 永远红，且**没人知道
  //   为什么红**（读者会以为「没人复核」，实际是「复核了但写在另一个面」）。
  //   故 decision 文件面单列读数（`decision_files`），两个数一起看才判得清。
  {
    const REVIEW_RE = /\[复核:(L0|L1s|L1|L2)/; // 长 token 前置：L1s 不得被 L1 吞
    const applicable = list.filter((t) => t.result_ref !== undefined && t.result_ref !== "");
    const bad = applicable.filter((t) => !REVIEW_RE.test(t.intent ?? ""));
    // open_offenders（与 D1 同批 2026-11-20）：需处置卡只收在途缺口；历史欠账读数不隐账。
    const openOffenders = bad.filter((t) => !TERMINAL.has(t.status)).map((t) => t.task_id);
    const dm = opts.decisionMarkers;
    const dmNote = dm === undefined ? "" : `；decision 首行 ${dm.marked}/${dm.scanned} 份带标记`;
    emit(
      "D2",
      "复核档位标记",
      applicable.length > 0,
      bad,
      `${bad.length}/${applicable.length} 条交付缺 [复核:L0|L1s|L1|L2]${dmNote}`,
      "无带 result_ref 的交付任务",
      dm === undefined
        ? { open_offenders: openOffenders }
        : { decision_files: { scanned: dm.scanned, marked: dm.marked }, open_offenders: openOffenders },
    );
  }

  // D3 章京/检席标记：信息项。章程有 [章京:<slug>] 与 [检席:<slug>] 两个文法，
  // 两者都是「临时席位的唯一台账凭据」（干完即散 ⇒ 只能靠标记事后追）。
  // 故不判红（否则永远是红的告警＝噪音），只报使用数供观察。
  {
    const zj = list.filter((t) => /\[章京:/.test(t.intent ?? ""));
    const jx = list.filter((t) => /\[检席:/.test(t.intent ?? ""));
    out.push({
      id: "D3",
      name: "章京/检席标记（信息）",
      verdict: "N/A",
      detail:
        zj.length === 0 && jx.length === 0
          ? "本篇无 [章京:<slug>] / [检席:<slug>] 标记（章程有文法，未使用）"
          : `章京 ${zj.length} 条 / 检席 ${jx.length} 条`,
      offenders: [],
      counts: { zhangjing: zj.length, jianxi: jx.length },
    });
  }

  // D4 E 级文法完整性：承接单必须含 [御批:已准] + [准奏:]（与 A1 同源，此处只做文法面复核）。
  {
    const es = list.filter((t) => isHandoffIntent(t.intent));
    const bad = es.filter((t) => !/\[御批:已准/.test(t.intent) || !/\[准奏:/.test(t.intent));
    emit(
      "D4",
      "E 级承接单文法",
      es.length > 0,
      bad,
      `${bad.length}/${es.length} 条承接单文法不全`,
      "无承接单",
    );
  }

  return out;
}
