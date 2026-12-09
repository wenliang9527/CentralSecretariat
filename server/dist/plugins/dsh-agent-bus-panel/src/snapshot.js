// snapshot.js — 面板装配层（P3 抽出的第三种「取数→拼装」实现，只此一份）
//
// 为什么单独成文件：装配逻辑（读注册表 → 读各区磁盘 → §3.5 折叠 → §3.4 内存模拟
// → 派生快照）此前写在 tools/probe-panel-data.mjs 里。若 Host 路由再抄一遍，
// 面板与探针就会各自漂移，违反方案 §6.4「探针一致」约束。
// 故此处是**唯一实现**：
//   探针 tools/probe-panel-data.mjs  → loadRegistry + workspaceView
//   Host 路由 src/index.js           → routes.js → 同一个 loadRegistry
//
// 只读：本模块不写任何文件（§6.1）。
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  readJsonFile,
  readJsonlFile,
  readWorkspaceEvents,
  simulateBusMemory,
  memberDiff,
  collapseWorkspaces,
  judgeIdleWorkspaces,
  normalizeKey,
  loadWorkspaces,
  loadRosterAgentIds,
  loadRosterProjection,
  loadBusPort,
  loadDutyState,
  loadDecisionMarkers,
  loadPools,
} from "./reader.js";
import { deriveSnapshot, deriveTasks, deriveCourt, groupCourt, countEvents, deriveTaskDetail, derivePollution, TERMINAL } from "./derive.js";
import { buildCourt, matchZhangjing, rolesFromSeats, ZHANGJING_ROLE, UNASSIGNED } from "./roles.js";
import { SESSION_SHAPE_RES, matchesAnyShape } from "../../../packages/wake-core/src/index.js";
import { loadSeats, seatsHealth, UNKNOWN_LABEL } from "./seats.js";
import { loadBridgeView, defaultBridgeStatePath, defaultDshHome, findBridgePatchFile } from "./bridge.js";

/** 挂印判读阈值默认 6h（与桥同源口径；桥有下发值时以桥为准，t-0044 一般 2）。 */
const IDLE_THRESHOLD_DEFAULT = 6 * 60 * 60 * 1000;

/**
 * 读桥下发的挂印阈值（t-0044 一般 2）：桥把生效 idleThresholdMs 写进自己的 state.json，
 * 面板读它对齐休眠判读——否则「桥调了 2h、面板还按 6h 算」＝桥已挂印、面板还显示活跃。
 * 读不到/字段非法 → null（调用方回落默认 6h 并标注来源）。
 * @param {string|undefined} stateFile 桥 state.json 路径；不给＝不读（回落默认）
 * @returns {{thresholdMs:number, source:"bridge"|"default"}}
 */
function idleThresholdOf(stateFile) {
  if (typeof stateFile === "string" && stateFile !== "") {
    const st = readJsonFile(stateFile);
    const t = Number(st?.idle?.thresholdMs);
    if (Number.isFinite(t) && t > 0) return { thresholdMs: t, source: "bridge" };
  }
  return { thresholdMs: IDLE_THRESHOLD_DEFAULT, source: "default" };
}

/**
 * 从事件流里捞「章京标记」，并区分**在任**与**退役**。
 *
 * 为什么在装配层做：章程 v1 §1 把章京的可观测性压在 intent 标记上，
 * 而 intent 只在 deriveTasks 里被解析；roles.js 是纯身份映射，拿不到任务。
 *
 * ⚠ 退役规则（章程 §1「干完即散」的机器化）：
 *   章京是**单任务临时吏**——它的全部任务都终态了，就该离席。
 *   旧实现只要带过标记就永久进前排 → 前排会按月堆满死章京，
 *   与「29 个 cursor-* 淹没朝廷」是同一类病，只是换了个身份。
 *   判据：该 delegatee 名下**仍有非终态任务** → 在任；全部终态 → 退役（落折叠区，不删）。
 *   不删的理由：台账是真话，退役章京仍要能事后查「那个工位干了什么」。
 *
 * @param {object[]} events
 * @returns {{agent_id:string, ide?:string, slug:string, retired:boolean}[]}
 */
function zhangjingExtras(events) {
  /** agent_id -> {slug, live} */
  const acc = new Map();
  for (const t of deriveTasks(events).values()) {
    const slug = matchZhangjing(t.intent);
    if (slug === undefined) continue;
    const id = t.delegatee;
    if (typeof id !== "string") continue;
    const live = !TERMINAL.has(t.status);
    const cur = acc.get(id);
    if (cur === undefined) acc.set(id, { slug, live });
    else if (live) cur.live = true; // 名下任一单在跑＝在任（多单章京不误判退役）
  }
  const out = [];
  for (const [id, v] of acc) out.push({ agent_id: id, slug: v.slug, retired: !v.live });
  return out;
}

/** 总线 home 默认位置（`AGENT_BUS_HOME` 可覆盖，与 server 同口径）。 */
export function defaultHome() {
  return process.env.AGENT_BUS_HOME ?? path.join(os.homedir(), ".agent-bus");
}

/**
 * 装载整份面板模型：注册表 + 磁盘事件 + §3.5 折叠 + §3.4 内存模拟。
 *
 * 每次调用都重读磁盘（无缓存）——面板轮询间隔≥2 s，单次读取不过几十 KB，
 * 换来的是「磁盘一改，界面立刻真话」，不做任何失效判断。
 *
 * @param {string} [home]
 * @param {{hiddenWorkspaces?: string[]}} [opts]
 * @returns {{
 *   home:string,
 *   bus:{port:number|null, lock_present:boolean, pid:number|null, started_at:string|null},
 *   roster:{ide:string,name:string,agent_id:string,archived:boolean}[],
 *   rosterActive:{ide:string,name:string,agent_id:string,archived:boolean}[],
 *   rosterIds:Set<string>,
 *   rosterIds:Set<string>,
 *   entries:object[],
 *   visible:object[],
 *   collapsed:{key:string,root:string,reasons:string[]}[],
 *   idle:{key:string,root:string,reasons:string[],last_business_at:string|null,
 *         last_business_kind:string|null,anchor_kind:string,idle_ms:number}[],
 *   mem:Map<string,{kept:object[],dropped:number}>
 * }}
 */
export function loadRegistry(home = defaultHome(), opts = {}) {
  const lock = readJsonFile(path.join(home, "bus.lock"));
  const registered = loadWorkspaces(home);

  const entries = registered.map((w) => {
    const busDir = path.join(w.root, ".agent-bus");
    const data = readWorkspaceEvents(busDir);
    return {
      ...w,
      busDir,
      ...data,
      hasLedger: fs.existsSync(path.join(busDir, "ledger.jsonl")),
      // hasSegments＝总线真为它建过账骨架（G1 空壳判据的分界线，见 reader.collapseWorkspaces）。
      // 实测（t-0035）：KEYuser 零事件但有 segments.json —— 它是真工作区，不该被折叠。
      hasSegments: fs.existsSync(path.join(busDir, "segments.json")),
      rootExists: fs.existsSync(w.root),
    };
  });

  // §3.5 展示层折叠（注册表零改动）
  const { visible: visible0, collapsed: collapsed0 } = collapseWorkspaces(entries, {
    hiddenWorkspaces: opts.hiddenWorkspaces ?? [],
  });

  // 席位清单（M-A / t-0025）：编制来自 seats.json，**读不到/非法就是「编制未知」**。
  // 刻意在装配层读一次并随模型带出——roles.js 是纯函数，不碰 IO。
  const seats = loadSeats(home);

  // 当值表（M3 / B5）：P1 文件态 + P2 server 态都读、都只读，并标明哪一轨在用（R12）。
  const duty = loadDutyState(home);

  // ── G-idle 休眠支部（上朝制 P-b，提案 §2.3；展示层判读，注册表零改动）────────
  // 当值条目取桥同一权威轨（P1；P1 空而 P2 有数据时按 source 用 P2）。
  // 阈值：桥 state.json 下发的生效值优先（t-0044 一般 2——桥调小阈值时面板必须跟着走），
  // 读不到回落默认 6h 并标注来源；opts.idleThresholdMs 显式传入时最优先（测试/覆写用）。
  const dutyEntries = duty.source === "p2" ? duty.p2.entries : duty.p1.entries;
  const threshold = typeof opts.idleThresholdMs === "number" && opts.idleThresholdMs > 0
    ? { thresholdMs: opts.idleThresholdMs, source: "override" }
    : idleThresholdOf(opts.bridgeStateFile);
  // 项目本位 v1.1 批⑤（堂议 t-0114 丙）：池占用并入 awake＋manual_status 人工强制覆盖——
  // 与池矩阵同源一次读（loadPools），休眠判定与 V7 值房不再各说各话
  const poolsHere = loadPools(home);
  const poolEntries = [];
  const manualByWs = {};
  for (const pl of poolsHere) {
    if (pl === null || typeof pl !== "object") continue;
    const wk = typeof pl.workspace_key === "string" ? pl.workspace_key : "";
    if (wk === "") continue;
    for (const o of Array.isArray(pl.occupancy) ? pl.occupancy : []) {
      if (o !== null && typeof o === "object" && typeof o.session_id === "string") {
        poolEntries.push({ workspace: wk, session_id: o.session_id });
      }
    }
    if (pl.manual_status === "dormant" || pl.manual_status === "active") {
      manualByWs[normalizeKey(wk)] = pl.manual_status;
    }
  }
  const idleAll = judgeIdleWorkspaces(entries, {
    dutyEntries,
    poolEntries,
    manualByWs,
    idleThresholdMs: threshold.thresholdMs,
    nowMs: opts.nowMs,
  });
  // 优先级 G-idle ＞ G1（提案 §2.3 定案——休眠支部可能曾有大量事件，不是空壳）：
  // 只因 G1 被折叠的休眠区改归休眠支部；带 G2/G3 理由的仍归 §3.5 折叠（更具体的语义优先）。
  const idleKeys = new Set(idleAll.map((w) => normalizeKey(w.key)));
  const collapsed = collapsed0.filter(
    (c) => !(idleKeys.has(normalizeKey(c.key)) && c.reasons.every((r) => r.startsWith("G1"))),
  );
  const idle = idleAll.filter((w) => {
    const g = collapsed0.find((c) => normalizeKey(c.key) === normalizeKey(w.key));
    return g === undefined || g.reasons.every((r) => r.startsWith("G1"));
  });
  const visible = visible0.filter((w) => !idleKeys.has(normalizeKey(w.key)));

  const rosterProjected = loadRosterProjection(home);

  return {
    home,
    bus: {
      port: loadBusPort(home) ?? null,
      lock_present: lock !== undefined,
      pid: typeof lock?.pid === "number" ? lock.pid : null,
      started_at: typeof lock?.started_at === "string" ? lock.started_at : null,
    },
    // 名册三投影（名册缩编重做 2026-11-20，御史 t-0127 准案 A＋左相 t-0126 R4 加严）：
    // roster＝全量诚实账（/roster 端点与 buildCourt 输入都用它——in_roster/group 必须按
    // 全量名册判，归档席绝不掉 foreign）；rosterActive＝**仅计数用**（roster_count）；
    // archivedIds＝显式归档集合（buildCourt 第 5 参，行标 archived:true → 独立「已归档」组）。
    // rosterIds 永远全量——ghost 判据按身份出身，不按在编与否。
    roster: rosterProjected,
    rosterActive: rosterProjected.filter((r) => r?.archived !== true),
    archivedIds: new Set(rosterProjected.filter((r) => r?.archived === true).map((r) => r.agent_id)),
    rosterIds: loadRosterAgentIds(home),
    seats,
    duty,
    // P-b 池矩阵（t-0063）：identity-pools/*.json 全量（数据源与 server bus_seats.pools 同源）
    pools: poolsHere,
    entries,
    visible,
    collapsed,
    idle,
    // 挂印阈值与来源（t-0044 一般 2）：界面据此标注「按桥 2h」或「阈值未知，按默认 6h」
    idle_threshold_ms: threshold.thresholdMs,
    idle_threshold_source: threshold.source,
    // §3.4：内存模拟必须用**全部注册工作区**（总线重放不看展示过滤）
    mem: simulateBusMemory(entries),
  };
}

/** 按 key 找注册工作区（key 已 normalize）。未注册返回 undefined。 */
export function findEntry(model, key) {
  const k = normalizeKey(key);
  return model.entries.find((w) => normalizeKey(w.key) === k);
}

/**
 * 单工作区完整视图（= 探针打印的那一份，字段完全一致）。
 * @param {ReturnType<typeof loadRegistry>} model
 * @param {string} key
 * @param {{nowMs?:number}} [opts]
 * @returns {object|undefined}
 */
export function workspaceView(model, key, opts = {}) {
  const ws = findEntry(model, key);
  if (ws === undefined) return undefined;
  const nowMs = opts.nowMs ?? Date.now();
  const m = model.mem.get(ws.key) ?? { kept: [], dropped: 0 };
  // V7 朝堂：名册（roles 消费）在这里注入，derive 层保持零 IO。
  // 席位清单同理由装配层传入（roles.js 纯函数不碰 IO）。
  const courtRows = buildCourt(model.roster, ws.events, zhangjingExtras(ws.events), model.seats, model.archivedIds);
  // D2 第二承载面（v1.4 / 参议 t-0032）：`plans/*-decision.md` 首行的 [复核:]。
  // 章程允许标记落 intent 或 decision 首行两处，而实测 intent 面仅 1/25——
  // 只统计 intent 会让 D2 永远红且无人知道为什么。此处读一次（散文件，几十份，<1ms）。
  const decisionMarkers = loadDecisionMarkers(ws.busDir);
  const snap = deriveSnapshot(ws.events, { nowMs, courtRows, decisionMarkers });
  // B3/P1：chronicle 硬钳（消除 50k 事件悬崖）。
  //
  // 为什么必须钳：deriveChronicle 是 events.map() 全量，而 /snapshot 原先零截断。
  // server 段容 50k×2 活跃段 ⇒ 最坏 10 万事件 × 159B ≈ 16MB/次轮询；
  // 而 ViewChronicle 只渲染最近 400 条（client.js）——为 400 行传 10 万行。
  // 「要全量」走 /events?limit=（该路由本就有上限），不靠 snapshot 硬扛。
  const CHRONICLE_CAP = 500;
  if (Array.isArray(snap.chronicle) && snap.chronicle.length > CHRONICLE_CAP) {
    snap.chronicle_truncated = snap.chronicle.length - CHRONICLE_CAP;
    snap.chronicle = snap.chronicle.slice(-CHRONICLE_CAP);
  }
  const collapse = model.collapsed.find((c) => normalizeKey(c.key) === normalizeKey(ws.key));
  return {
    key: ws.key,
    root: ws.root,
    root_exists: ws.rootExists,
    collapsed_reasons: collapse?.reasons ?? [],
    segments: ws.segStats,
    residue: ws.residue,
    skipped_lines: ws.skippedLines,
    payload: { resolved: ws.payloadResolved, missing: ws.payloadMissing },
    diff: memberDiff(ws.events, m.kept, model.rosterIds),
    // B5/M4：外来代写入污染（R-A7）——只统计不清理
    pollution: derivePollution(ws.events, model.rosterIds),
    ...snap,
  };
}

/**
 * 单任务详情（B3/P1）：`/task?ws=&id=` 的装配层。
 * 与 workspaceView 同样只做「读盘 → 派生」，不额外持有状态。
 * @param {ReturnType<typeof loadRegistry>} model
 * @param {string} key
 * @param {string} taskId
 * @param {{nowMs?:number}} [opts]
 * @returns {object|undefined}
 */
export function taskDetailView(model, key, taskId, opts = {}) {
  const ws = findEntry(model, key);
  if (ws === undefined) return undefined;
  const detail = deriveTaskDetail(ws.events, taskId);
  if (detail === undefined) return undefined;
  void opts;
  return { key: ws.key, root: ws.root, ...detail };
}

/**
 * 全局名册视图（跨工作区）：把每个身份的官职、在册与否、全局最后活动都算出来。
 *
 * 用途：面板顶栏/值房页需要「政事堂五席都是谁」而**不依赖某个工作区**——
 * 有些身份（如某 IDE 刚接入）可能在 A 工作区活跃、B 工作区从无事件。
 *
 * @param {ReturnType<typeof loadRegistry>} model
 * @param {{nowMs?:number}} [opts]
 */
export function rosterView(model, opts = {}) {
  const nowMs = opts.nowMs ?? Date.now();
  // 汇总全部工作区的事件（总线是跨工作区共享同一个 seq 空间的，身份也是全局的）
  const allEvents = [];
  for (const ws of model.entries) allEvents.push(...ws.events);
  const courtRows = buildCourt(model.roster, allEvents, zhangjingExtras(allEvents), model.seats, model.archivedIds);
  const table = rolesFromSeats(model.seats);

  // 复用 deriveTasks/deriveCourt 的判定，但任务集合用「全部工作区」的
  const tasks = deriveTasks(allEvents);
  const court = deriveCourt(courtRows, allEvents, tasks, nowMs);
  const grouped = groupCourt(court);
  return {
    // 席位表来自清单（**清单非法时为空**——界面显示「编制未知」，不回落硬编码旧表）
    roles: table.roles.map((r) => ({
      id: r.id,
      title: r.title,
      short: r.short,
      rank: r.rank,
      duty: r.duty,
      seal: r.seal,
      review: r.review,
      resident: r.resident,
      duty_tags: r.duty_tags,
      channels: r.channels,
    })),
    // 编制健康（M-A 健康灯）：绿＝全绿／黄＝有条目未验（名册读不到）／红＝非法或缺失
    seats: seatsHealth(model.seats),
    seats_ok: table.ok,
    seats_label: table.ok ? table.label : UNKNOWN_LABEL,
    court,
    // 分组：界面默认只展开 active，foreign 折叠成一行计数；archived 独立折叠（左相 R4）
    active: grouped.active,
    foreign: grouped.foreign,
    foreign_count: grouped.foreign_count,
    foreign_with_actions: grouped.foreign_with_actions,
    archived: grouped.archived,
    archived_count: grouped.archived_count,
    event_stats: countEvents(allEvents),
    // M3/B5：当值占用（P1 文件态 + P2 server 态双轨，标数据源防显示过期当值，R12）
    duty: model.duty ?? null,
    // P-b 池矩阵（t-0063）：项目身份池占用矩阵，逐池渲染
    pools: poolsView(model.pools ?? []),
    presence_caveat:
      "在线状态为推断（由该身份最后一次事件距今得出），总线本身不提供 per-agent 在线状态。",
  };
}


/**
 * 项目池矩阵投影（P-b，t-0063）。
 *
 * 只做**形状判读与短名化**，不下任何结论：
 *   · `short`——workspace_key 尾段（折叠组标题用）；全路径进 `workspace_key` 供 title 悬浮；
 *   · `rows`——按池 `seats` 模板逐席展开，**未占席也出行**（空位本身就是制度事实：
 *     「这项目还有哪些席没人」比「谁在」同样重要）；
 *   · `routable`——session_id 形状判据，**唯一真相源＝wake-core shapes.js**（P2 结构批单核化：
 *     与桥 route.js / 面板 reader 同源；「两包独立防跨包依赖」旧纪律随单核化废止）。
 *   · `provincial`——池参议行标「省审」：池参议**不构成跨源 L1 独立复核**
 *     （t-0060 §四／SKILL v2.10），跨源复核仍由全局参议承担。这条注记防读者误读为「有复核了」。
 *
 * 为什么未占席也出行：折叠组默认收起，点开就该看到全编制；只列占用的池会让人
 * 误以为「5 席池只有 1 席」，与 skb 编制表的语义不一致。
 *
 * @param {{workspace_key:string,seats:{seat:string,desc?:string}[],occupancy:object[]}[]} pools
 * @returns {{workspace_key:string, short:string, seats:number, occupied:number, rows:object[]}[]}
 */
export function poolsView(pools) {
  const ROUTABLE = SESSION_SHAPE_RES.dsh;
  const list = Array.isArray(pools) ? pools : [];
  return list.map((p) => {
    const wsKey = typeof p?.workspace_key === "string" ? p.workspace_key : "";
    const seats = Array.isArray(p?.seats) ? p.seats : [];
    const occ = Array.isArray(p?.occupancy) ? p.occupancy : [];
    const bySeat = new Map();
    for (const o of occ) {
      if (o === null || typeof o !== "object" || typeof o.seat !== "string") continue;
      bySeat.set(o.seat, o); // 池内互斥：同席至多一条（server 侧保证；此处后者覆盖纯防御）
    }
    const rows = seats.map((s) => {
      const o = bySeat.get(s.seat);
      const sessionId = typeof o?.session_id === "string" && o.session_id !== "" ? o.session_id : undefined;
      return {
        seat: s.seat,
        ...(typeof s.desc === "string" ? { desc: s.desc } : {}),
        ...(o !== undefined
          ? {
              agent_id: o.agent_id,
              ...(typeof o.tag === "string" && o.tag !== "" ? { tag: o.tag } : {}),
              ...(sessionId !== undefined ? { session_id: sessionId } : {}),
              ...(typeof o.claimed_at === "string" ? { claimed_at: o.claimed_at } : {}),
              ...(o.acting === true ? { acting: true } : {}),
              ...(typeof o.bridge_seen_at === "string" ? { bridge_seen_at: o.bridge_seen_at } : {}),
            }
          : {}),
        occupied: o !== undefined,
        // 可路由＝有 session_id 且形状合法；未占用席无意义（无占用者就谈不上路由）
        routable: o !== undefined && sessionId !== undefined && ROUTABLE.test(sessionId.trim()),
        // 三宿主形状注册表判据（2026-11-20 假警报勘定）：sess_/session_ 形状由各自宿主通道
        // 投递，不是「不可路由」——本桥 own 判据（routable）与任一宿主判据（routable_any）并排出。
        routable_any: o !== undefined && sessionId !== undefined && matchesAnyShape(sessionId, SESSION_SHAPE_RES),
        // 池参议＝省审边界（不构成跨源 L1）
        provincial: s.seat === "池参议",
      };
    });
    // 席位模板里没有、但 occupancy 里有的（历史/改名遗留）——不隐藏，追加在尾部并标注
    const extra = occ
      .filter((o) => !seats.some((s) => s.seat === o.seat))
      .map((o) => {
        const sessionId = typeof o.session_id === "string" && o.session_id !== "" ? o.session_id : undefined;
        return {
          seat: o.seat,
          agent_id: o.agent_id,
          ...(typeof o.tag === "string" && o.tag !== "" ? { tag: o.tag } : {}),
          ...(sessionId !== undefined ? { session_id: sessionId } : {}),
          occupied: true,
          routable: sessionId !== undefined && ROUTABLE.test(sessionId.trim()),
          routable_any: sessionId !== undefined && matchesAnyShape(sessionId, SESSION_SHAPE_RES),
          provincial: false,
          off_template: true, // 不在本池席位模板内——界面标「模板外」
        };
      });
    return {
      workspace_key: wsKey,
      short: wsKey.split("/").filter(Boolean).slice(-1)[0] ?? wsKey,
      seats: seats.length,
      occupied: rows.filter((r) => r.occupied).length + extra.length,
      rows: [...rows, ...extra],
    };
  });
}


/**
 * 工作区列表（不放派生结果，供侧栏切换用）。
 * @param {ReturnType<typeof loadRegistry>} model
 */
export function listWorkspaces(model) {
  return {
    bus: model.bus,
    // 挂印阈值下发透传（t-0044 一般 2）：侧栏休眠支部据此标注阈值来源
    idle_threshold_ms: model.idle_threshold_ms ?? null,
    idle_threshold_source: model.idle_threshold_source ?? "default",
    // 白名单：只有注册过、且未被 §3.5 折叠的 key 会出现在这里；
    // 但折叠项一并返回（带 reasons），让界面能「显示为已折叠」而不是消失
    workspaces: model.visible.map((w) => ({
      key: w.key,
      root: w.root,
      exists: w.rootExists,
      events: w.events.length,
      // 任务数：事件里出现过的 distinct task_id。侧栏直接显示「N 任务」，
      // 用户不必点进去才知道这个工作区有没有活干。
      tasks: countTasks(w.events),
      collapsed: false,
    })),
    collapsed: model.collapsed.map((c) => ({
      key: c.key,
      root: c.root,
      exists: model.entries.some((w) => normalizeKey(w.key) === normalizeKey(c.key) && w.rootExists),
      events: countEventsOf(model, c.key),
      tasks: countTasksOf(model, c.key),
      collapsed: true,
      reasons: c.reasons,
    })),
    // G-idle 休眠支部（上朝制 P-b）：与 §3.5 折叠并列的展示组；可点击查看（休眠≠不可见），
    // 新业务事件/新当值条目出现即自然出组（judgeIdleWorkspaces 每次现算，无手工解除）。
    idle: (model.idle ?? []).map((w) => ({
      key: w.key,
      root: w.root,
      exists: model.entries.some((e) => normalizeKey(e.key) === normalizeKey(w.key) && e.rootExists),
      events: countEventsOf(model, w.key),
      tasks: countTasksOf(model, w.key),
      collapsed: true,
      dormant: true,
      last_business_at: w.last_business_at,
      last_business_kind: w.last_business_kind,
      anchor_kind: w.anchor_kind,
      reasons: w.reasons,
    })),
    // 名册计数（御史 t-0127 准）：只算现役；归档数单列不隐账（rosterActive 缺席时回落全量）
    roster_count: (model.rosterActive ?? model.roster).length,
    roster_archived: (model.roster ?? []).filter((r) => r?.archived === true).length,
  };
}

/** 事件数组里的 distinct task_id 数（只算 task.* 事件带的）。 */
function countTasks(events) {
  const ids = new Set();
  for (const ev of events) {
    if (typeof ev?.task_id === "string" && typeof ev.kind === "string" && ev.kind.startsWith("task.")) {
      ids.add(ev.task_id);
    }
  }
  return ids.size;
}

function entryOf(model, key) {
  return model.entries.find((w) => normalizeKey(w.key) === normalizeKey(key));
}

function countEventsOf(model, key) {
  return entryOf(model, key)?.events.length ?? 0;
}

function countTasksOf(model, key) {
  return countTasks(entryOf(model, key)?.events ?? []);
}

/**
 * 「总线桥」区块视图（M4 / t-0022）：桥活着没有、水位在哪、最近投了什么。
 *
 * 数据源全部只读：
 *   <dshHome>/agent-bus-bridge/state.json   桥的周期落盘
 *   <dshHome>/profiles 下某 profile 的 cordis.patch.yml   桥的 sessionId / intervalMs（读不到显示「—」）
 *   台账最新 seq                             面板既有数据（算桥是否落后）
 *
 * 桥未装/停用 → `present:false` + 「桥未运行」，**不报错**（需求单 §2.1、§3.4）。
 *
 * @param {ReturnType<typeof loadRegistry>} model
 * @param {{nowMs?:number, dshHome?:string, patchFile?:string}} [opts]
 */
export function bridgeView(model, opts = {}) {
  const nowMs = opts.nowMs ?? Date.now();
  const dshHome = opts.dshHome ?? defaultDshHome();
  // 台账最新 seq：取全部注册工作区里的最大 seq。
  // 总线是跨工作区共享同一 seq 空间的（reader.js §3.4 注释亦如此），故取全局最大即正确口径。
  let ledgerSeq = null;
  for (const ws of model.entries) {
    for (const ev of ws.events) {
      const seq = Number(ev?.seq);
      if (Number.isFinite(seq) && (ledgerSeq === null || seq > ledgerSeq)) ledgerSeq = seq;
    }
  }
  return loadBridgeView({
    stateFile: defaultBridgeStatePath(dshHome),
    // 未显式指定时自动在 profiles/*/ 里找含桥 insert 块的那份；找不到就只显示「—」
    patchFile: opts.patchFile ?? findBridgePatchFile(dshHome),
    ledgerSeq,
    nowMs,
  });
}

/**
 * 终态台账原样（§3.8.2 A11 行）。只为 V6 起居注，不做派生。
 * @param {object} entry 注册工作区条目
 * @param {{limit?:number}} [opts]
 */
export function ledgerOf(entry, opts = {}) {
  const limit = opts.limit ?? 2000;
  const { rows, skipped, missing } = readJsonlFile(path.join(entry.busDir, "ledger.jsonl"));
  return {
    key: entry.key,
    missing,
    skipped_lines: skipped,
    total: rows.length,
    rows: rows.slice(-limit),
  };
}
