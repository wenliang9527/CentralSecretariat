// reader.js — agent-bus 面板读取层（P1）
//
// 唯一实现：探针 tools/probe-panel-data.mjs 与面板 Host 半区都从这里取算法，
// 防止两套实现漂移（方案 §6.4「探针一致」约束）。
//
// 对应方案条款：
//   §3.1 payload_ref 必须解析回 payload，读不到标 unavailable，绝不静默当空
//   §3.2 event_id 不作主键（行序 + seg 为身份）；seq 可重复
//   §3.3 封段按**文件名 seg 号**排序；segments.json 不参与排序；同 seg 双份去重
//   §3.4 绝不复制总线重放去重；simulateBusMemory 只为算差异徽标
//   §3.5 workspaces.json 会被 doctor 污染 → collapseWorkspaces 三档过滤
//
// 只读：本模块不写任何文件。
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { SESSION_SHAPE_RES, matchesAnyShape } from "../../../packages/wake-core/src/index.js";

/** 总线产生的合成身份（bus.started / task.lease_expired），不在名册且非「外来代」 */
export const SYSTEM_AGENT = "system";

// ── 基础 IO ────────────────────────────────────────────────────────────────

/**
 * 逐行解析 JSONL。末行截断与坏行**单行丢弃并计数**，绝不整体失败（§3.3）。
 * @param {string} file 绝对路径
 * @returns {{rows: object[], skipped: number, missing: boolean}}
 */
export function readJsonlFile(file) {
  let text;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch {
    return { rows: [], skipped: 0, missing: true };
  }
  return parseJsonlText(text);
}

/**
 * 解析已解压的 JSONL 文本。
 * @param {string} text
 * @returns {{rows: object[], skipped: number, missing: boolean}}
 */
export function parseJsonlText(text) {
  const rows = [];
  let skipped = 0;
  for (const line of text.split("\n")) {
    if (line.trim() === "") continue;
    try {
      rows.push(JSON.parse(line));
    } catch {
      skipped += 1;
    }
  }
  return { rows, skipped, missing: false };
}

/**
 * 读 gzip 归档段。
 * @param {string} file 绝对路径
 * @returns {{rows: object[], skipped: number, missing: boolean}}
 */
export function readJsonlGz(file) {
  try {
    return parseJsonlText(zlib.gunzipSync(fs.readFileSync(file)).toString("utf8"));
  } catch {
    return { rows: [], skipped: 0, missing: true };
  }
}

/**
 * 读 JSON 文件，失败返回 undefined（不抛）。
 * @param {string} file
 * @returns {any}
 */
export function readJsonFile(file) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return undefined;
  }
}

// ── §3.3 分段合并 ─────────────────────────────────────────────────────────

/**
 * 收集一个工作区的全部事件段，按**文件名里的 seg 号**升序（§3.3）。
 *
 * 命名来源（server/src/store.ts）：
 *   events.jsonl            活跃段（恒为最后一号）
 *   events-<seg>.jsonl      封段（rotate() :473）
 *   archive/<seg>.jsonl.gz  归档段（archiveOldestIfNeeded() :507）
 *
 * 同 seg 双份（归档中断残留：gzip 落盘 :510 与 unlink :518 之间崩溃）→
 * 取封段优先，另一份记入 residue 供界面示警。
 *
 * @param {string} busDir 形如 <ws>/.agent-bus
 * @returns {{segments: {seg:number,kind:string,file:string}[], residue: string[], missingDir: boolean}}
 */
export function collectSegments(busDir) {
  const picked = new Map(); // seg -> {seg, kind, file, rank}
  const residue = [];

  let entries;
  try {
    entries = fs.readdirSync(busDir);
  } catch {
    return { segments: [], residue, missingDir: true };
  }

  const put = (seg, kind, file, rank) => {
    const existing = picked.get(seg);
    if (existing === undefined) {
      picked.set(seg, { seg, kind, file, rank });
      return;
    }
    // rank 越小越优先：封段(0) < 归档(1)；双份即归档中断残留
    if (rank < existing.rank) {
      residue.push(`${existing.file} ↔ ${file}（同 seg ${seg} 双份，取 ${kind}）`);
      picked.set(seg, { seg, kind, file, rank });
    } else {
      residue.push(`${existing.file} ↔ ${file}（同 seg ${seg} 双份，取 ${existing.kind}）`);
    }
  };

  let maxSeen = 0; // 必须同时覆盖封段与归档段：归档后原封段被 unlink，
  let hasActive = false; // 只数封段会让活跃段与归档段撞号（见 test E1③）
  for (const name of entries) {
    const m = /^events-(\d+)\.jsonl$/.exec(name);
    if (m) maxSeen = Math.max(maxSeen, Number(m[1]));
    if (name === "events.jsonl") hasActive = true;
  }

  for (const name of entries) {
    const m = /^events-(\d+)\.jsonl$/.exec(name);
    if (m) put(Number(m[1]), "sealed", name, 0);
  }

  try {
    for (const name of fs.readdirSync(path.join(busDir, "archive"))) {
      const m = /^(\d+)\.jsonl\.gz$/.exec(name);
      if (m) {
        maxSeen = Math.max(maxSeen, Number(m[1]));
        put(Number(m[1]), "archived", `archive/${name}`, 1);
      }
    }
  } catch {
    /* 无 archive 目录属正常 */
  }

  if (hasActive) put(maxSeen + 1, "active", "events.jsonl", 2);

  const segments = [...picked.values()]
    .sort((a, b) => a.seg - b.seg)
    .map(({ seg, kind, file }) => ({ seg, kind, file }));
  return { segments, residue, missingDir: false };
}

/**
 * 把 JSONL 行变成事件对象，并解析 payload_ref（§3.1）。
 * 每条附 `_payload_state`；`_row` 由调用方统一编排为全局行号。
 * @param {object[]} rows
 * @param {string} busDir
 * @returns {{events: object[], payloadResolved: number, payloadMissing: number}}
 */
export function hydrateEvents(rows, busDir) {
  const events = [];
  let payloadResolved = 0;
  let payloadMissing = 0;
  for (const row of rows) {
    const ev = { ...row };
    if (ev.payload_ref !== undefined) {
      const body = readPayloadRef(busDir, ev.payload_ref);
      if (body === undefined) {
        ev._payload_state = "unavailable";
        payloadMissing += 1; // 绝不静默当空
      } else {
        ev.payload = body;
        ev._payload_state = "externalized";
        payloadResolved += 1;
      }
    } else {
      ev._payload_state = "inline";
    }
    events.push(ev);
  }
  return { events, payloadResolved, payloadMissing };
}

/**
 * 读 payload_ref 指向的外置载荷，带**路径逃逸防护**。
 * @param {string} busDir
 * @param {string} ref 事件里的 payload_ref（实测形如 `events\\e14.json`）
 * @returns {object|undefined}
 */
export function readPayloadRef(busDir, ref) {
  const rel = String(ref).replace(/\\/g, "/");
  const base = path.resolve(busDir);
  const full = path.resolve(base, rel);
  const withSep = base.endsWith(path.sep) ? base : base + path.sep;
  if (full !== base && !full.startsWith(withSep)) return undefined; // 逃逸即拒读
  return readJsonFile(full);
}

/**
 * 读一个工作区的全部事件（跨段已排序，payload_ref 已解析）。
 * @param {string} busDir
 * @returns {{events:object[], segStats:object[], residue:string[], skippedLines:number, payloadResolved:number, payloadMissing:number, missingDir:boolean}}
 */
export function readWorkspaceEvents(busDir) {
  const { segments, residue, missingDir } = collectSegments(busDir);
  const events = [];
  const segStats = [];
  let skippedLines = 0;
  let payloadResolved = 0;
  let payloadMissing = 0;

  for (const seg of segments) {
    const full = path.join(busDir, seg.file);
    const { rows, skipped } = seg.kind === "archived" ? readJsonlGz(full) : readJsonlFile(full);
    skippedLines += skipped;
    const hydrated = hydrateEvents(rows, busDir);
    payloadResolved += hydrated.payloadResolved;
    payloadMissing += hydrated.payloadMissing;
    for (const ev of hydrated.events) {
      ev._seg = seg.seg;
      ev._row = events.length; // 全局行号：跨段单调递增，配合 _seg 作列表 key（§3.2）
      events.push(ev);
    }
    segStats.push({ seg: seg.seg, kind: seg.kind, file: seg.file, rows: rows.length, skipped });
  }

  return { events, segStats, residue, skippedLines, payloadResolved, payloadMissing, missingDir };
}

// ── §3.4 总线内存重放模拟（只为对比，面板绝不采用其结果作数据源）────────────

/**
 * 精确复刻 server 的重放去重语义，仅用于算「磁盘 vs 内存」差异。
 *
 * 对应源码：
 *   bus.ts:434   const seen = new Set<string>()   ← 工作区循环之外
 *   bus.ts:438   ctx.stream.replay(seen)          ← 逐工作区共享同一个 seen
 *   store.ts:428 if (seenEventIds.has(e.event_id)) continue
 *   bus.ts:388   event_id = `e${seq}`
 *
 * @param {{key:string, events:object[]}[]} perWorkspace 顺序须与 workspaces.json 一致
 * @returns {Map<string, {kept:object[], dropped:number}>}
 */
export function simulateBusMemory(perWorkspace) {
  const seen = new Set();
  const result = new Map();
  for (const ws of perWorkspace) {
    const kept = [];
    let dropped = 0;
    for (const ev of ws.events) {
      if (seen.has(ev.event_id)) {
        dropped += 1;
        continue;
      }
      seen.add(ev.event_id);
      kept.push(ev);
    }
    result.set(ws.key, { kept, dropped });
  }
  return result;
}

/**
 * 行数 + 成员双重差异（§3.4 徽标数据）。
 * @param {object[]} diskEvents
 * @param {object[]} memEvents
 * @param {Set<string>} [rosterIds] issued 名册；给了才判「外来代」
 * @returns {{disk_rows:number,mem_rows:number,dropped:number,agents_disk:string[],agents_mem:string[],agents_lost:string[],foreign_not_in_roster:string[]}}
 */
export function memberDiff(diskEvents, memEvents, rosterIds) {
  const agentsDisk = new Set(diskEvents.map((e) => e.agent_id).filter(Boolean));
  const agentsMem = new Set(memEvents.map((e) => e.agent_id).filter(Boolean));
  const agentsLost = [...agentsDisk].filter((a) => !agentsMem.has(a));
  const foreign = rosterIds === undefined
    ? []
    : [...agentsDisk].filter((a) => !rosterIds.has(a) && a !== SYSTEM_AGENT);
  return {
    disk_rows: diskEvents.length,
    mem_rows: memEvents.length,
    dropped: diskEvents.length - memEvents.length,
    agents_disk: [...agentsDisk],
    agents_mem: [...agentsMem],
    agents_lost: agentsLost,
    foreign_not_in_roster: foreign,
  };
}

// ── §3.5 workspaces.json 污染过滤 ─────────────────────────────────────────

/**
 * 三档过滤：G1 空壳 / G2 路径嵌套（主判据）/ G3 显式屏蔽。
 *
 * 设计取向：全部是**展示层折叠**，注册表一个字节不改（守 §6.2 不碰总线）。
 * G2 作主判据的理由——「父目录已在册 + 子目录也来注册」除 doctor 传
 * process.cwd() 外几乎没有别的成因；G1 会误伤刚建立、还没跑任务的真工作区。
 *
 * ⚠ **G1 确实误伤过（2026-11-17 实证，t-0035）**：KEYuser 被 `bus_status` 带
 *   workspace_root 访问过一次 ⇒ 总线登记了它、建了 events.jsonl(0B)/segments.json/state.json，
 *   但**没有落 agent.joined**（bus.ts resolveAndObserve：`if (!principal.joined)` ——
 *   joined 是 per-principal 的一次性标记，老身份换新工作区不再发 join）。
 *   面板据此判「空壳」折叠，侧栏就看不见它，常政误以为渲染 bug。
 *
 *   故 G1 收紧：**只有「连 segments.json 都没有」才算空壳**——那才是 doctor 之类
 *   临时算出路径、构造了 EventStream 却没留下账骨架的假条目。
 *   有 segments.json ＝ 总线真为它建过账 ⇒ 真工作区，哪怕零事件。
 *   零事件的真工作区该显示（它只是还没活干），而不是藏起来。
 *
 * @param {{key:string,root:string,events?:object[],hasLedger?:boolean,hasSegments?:boolean}[]} workspaces
 * @param {{hiddenWorkspaces?: string[]}} [opts]
 * @returns {{visible:object[], collapsed:{key:string,root:string,reasons:string[]}[]}}
 */
export function collapseWorkspaces(workspaces, opts = {}) {
  const hidden = new Set((opts.hiddenWorkspaces ?? []).map((s) => normalizeKey(s)));
  const keys = workspaces.map((w) => normalizeKey(w.key));

  const visible = [];
  const collapsed = [];
  for (const ws of workspaces) {
    const k = normalizeKey(ws.key);
    const reasons = [];

    // G3 显式屏蔽
    if (hidden.has(k)) reasons.push("G3 显式屏蔽（hiddenWorkspaces）");

    // G2 路径嵌套：父目录已在册
    const parent = workspaces.find((o) => {
      const ok = normalizeKey(o.key);
      return ok !== k && k.startsWith(ok + "/");
    });
    if (parent !== undefined) reasons.push(`G2 嵌套于 ${parent.key}（疑 doctor 副作用）`);

    // G1 空壳：无台账、无 task.* 事件、事件 ≤1 且仅 bus.started，**且从未建过账骨架**。
    // hasSegments===true ⇒ 总线真为它建过 EventStream（落盘 segments.json）⇒ 真工作区，不折叠。
    const events = ws.events ?? [];
    const hasTaskEvent = events.some((e) => typeof e.kind === "string" && e.kind.startsWith("task."));
    const onlyStarted = events.length <= 1 && events.every((e) => e.kind === "bus.started");
    const hasSegments = ws.hasSegments === true;
    if (!hasTaskEvent && onlyStarted && ws.hasLedger !== true && !hasSegments) {
      reasons.push("G1 空壳（无台账、无 task 事件、无账骨架）");
    }

    if (reasons.length > 0) collapsed.push({ key: ws.key, root: ws.root, reasons });
    else visible.push(ws);
  }
  void keys;
  return { visible, collapsed };
}

/**
 * 规范化工作区 key：小写 + 正斜杠 + 去尾斜杠（与 server 的 normalizeWorkspaceRoot 同口径）。
 * @param {string} raw
 * @returns {string}
 */
export function normalizeKey(raw) {
  let p = String(raw).replace(/\\/g, "/").trim();
  while (p.length > 3 && p.endsWith("/")) p = p.slice(0, -1);
  return p.toLowerCase();
}

// ── G-idle 休眠支部（上朝制 P-b，《项目热插拔与上朝制提案-v1》§2.3）────────────

/** 休眠判读阈值默认 6h（与桥 idleThresholdMs 同源口径；面板只判读不执行挂印）。 */
export const DEFAULT_IDLE_THRESHOLD_MS = 6 * 60 * 60 * 1000;

/** 「可路由会话 id」形状判据——**唯一真相源＝wake-core shapes.js**（P2 结构批单核化：
 *  原本地副本收拢，桥 route.js 同源；「两包独立防跨包依赖」旧纪律随单核化废止）。 */
const ROUTABLE_SESSION_RE = SESSION_SHAPE_RES.dsh;

/**
 * 判哪些工作区该进「休眠支部」（纯函数）。
 *
 * 判据（提案 §2.3 定案）：最后**业务事件**（task.*／agent.*）距今超阈值 ＋ 该工作区
 * 无**可路由**当值条目。**排除 bus.\* 系统事件**——一次 server 重启会把所有工作区的最后
 * 事件齐刷刷变成 bus.started，不排除＝「越重启越不休眠」（t-0039 R-h 实测）。
 * 无业务事件的回落到**最早事件**（≈注册时刻，bus.started）——KEYuser 这类零业务
 * 事件的事故项目恰是休眠支部的正主（提案 §2.5：折叠含盯防账）。
 *
 * 展示层纪律：本函数只判读，一个字节不写（§6.2 不碰总线）；「当值条目」由调用方
 * 从 loadDutyState 的在职条目喂入（P1 权威轨），且只认**可路由**条目（t-0044 一般 1，
 * 与桥 isRoutableSessionId 同口径）——session_id 缺失/形状不合法的死条目**钉不住**任何
 * 工作区（它连桥都路由不了，更不该压住休眠判读——那正是「KEYuser 红点挂 3 小时」场景
 * 在面板侧的复发路径）；无 workspace 字段的旧条目同样钉不住。
 *
 * @param {{key:string, root:string, events?:object[]}[]} entries 全部注册工作区（含将被折叠的）
 * @param {{dutyEntries?:object[], idleThresholdMs?:number, nowMs?:number}} [opts]
 * @returns {{key:string, root:string, last_business_at:string|null, last_business_kind:string|null,
 *            anchor_kind:"business"|"first-event", idle_ms:number, reasons:string[]}[]}
 */
export function judgeIdleWorkspaces(entries, opts = {}) {
  const nowMs = opts.nowMs ?? Date.now();
  const threshold = typeof opts.idleThresholdMs === "number" && opts.idleThresholdMs > 0 ? opts.idleThresholdMs : DEFAULT_IDLE_THRESHOLD_MS;
  const dutyEntries = Array.isArray(opts.dutyEntries) ? opts.dutyEntries : [];
  // 项目本位 v1.1 批⑤（堂议 t-0114 丙）：池 occupancy 曾并入 awake（「只有池席当值的项目」防误判）。
  // **【11-29 常政裁决反转】池占用退出 awake**：失位占用（keyuser 三席/wireless 一席业务静默 150h）
  // 把支部钉成永不休眠＝「休眠要以清席为前提」的荒谬推论——休眠是展示层概念，与占用解耦：
  //   · 失位/挂机占用 → 支部照判休眠（桥失位报警照发，占用条目原地保留，不清席）；
  //   · 真人在岗要保持展开 → 池文件 manual_status:"active"（反向开关，与 dormant 对称，本判据显式覆盖）；
  //   · 全局席 duty 条目（真点卯当值）仍挡休眠（点卯制权威面，行为不变）。
  // poolEntries 参数保留兼容调用方签名，不再参与判据。
  const poolEntries = Array.isArray(opts.poolEntries) ? opts.poolEntries : [];
  // 常政人为强制覆盖（manual_status，堂议丙替代案）：仅限显式拔下/上朝，dormant 强制休眠——
  // 不承担时间派生、不写第三真相源（该字段由常政手工编辑池文件，server 永不写）。
  const manualByWs = opts.manualByWs !== null && typeof opts.manualByWs === "object" ? opts.manualByWs : {};
  const routable = (d) =>
    d !== null &&
    typeof d === "object" &&
    typeof d.workspace === "string" &&
    d.workspace.trim() !== "" &&
    typeof d.session_id === "string" &&
    ROUTABLE_SESSION_RE.test(d.session_id.trim());
  // duty 侧保持 routable 过滤（现状行为不变）。
  const awake = new Set(dutyEntries.filter(routable).map((d) => normalizeKey(d.workspace)));
  // 业务锚判据：task.*/agent.* 且**非系统合成**——task.lease_expired / task.chain_redirect 由定时器
  // 代理主体落行（bus.ts systemPrincipal：agent_id="system"；store.ts 事件全集注释同证）。不排除＝
  // 失位项目租约每轮过期反复刷 anchor＝「越过期越不休眠」——bus.* 早滤（t-0039 R-h），task. 前缀
  // 系统事件是残留缺口（12-01 常政令修）。无 agent_id 字段的旧行不误伤（!== "system" 恒真→仍算业务，存量不变）。
  const isBusiness = (ev) => {
    const kind = ev?.kind;
    if (typeof kind !== "string" || !(kind.startsWith("task.") || kind.startsWith("agent."))) return false;
    return ev?.agent_id !== "system";
  };

  /** @type {ReturnType<typeof judgeIdleWorkspaces>} */
  const idle = [];
  for (const ws of Array.isArray(entries) ? entries : []) {
    const events = Array.isArray(ws.events) ? ws.events : [];
    let lastBiz = null;
    let lastBizKind = null;
    let earliest = null;
    for (const ev of events) {
      const t = Date.parse(ev?.ts);
      if (!Number.isFinite(t)) continue;
      if (earliest === null || t < earliest) earliest = t;
      if (isBusiness(ev) && (lastBiz === null || t > lastBiz)) {
        lastBiz = t;
        lastBizKind = typeof ev.kind === "string" ? ev.kind : null;
      }
    }
    const anchor = lastBiz ?? earliest; // 无业务事件 → 回落最早事件（≈注册）
    if (anchor === null) continue; // 连时间戳都没有＝判不了，不猜（无法验证≠验证失败）
    const idleMs = nowMs - anchor;
    // 人为强制覆盖（manual_status，两向对称——11-29 常政裁决配套）：dormant 强制休眠／active 强制展开
    // （真人挂机要保持展开的支部用后者）；均无视时间判据与 awake，仅此一字段承担「人为强制」，
    // 时间派生仍由本函数每轮现算（堂议丙：不造第三真相源，字段由常政手工编辑池文件，server 永不写）
    const manual = manualByWs[normalizeKey(ws.key)];
    if (manual === "active") continue; // 强制展开
    const manualDormant = manual === "dormant";
    if (!manualDormant) {
      if (idleMs <= threshold) continue;
      if (awake.has(normalizeKey(ws.key))) continue; // 全局席 duty 条目在岗（真点卯）→ 不休眠（池占用已退出本面，11-29 裁决）
    }
    const hours = Math.round(idleMs / 3600000);
    idle.push({
      key: ws.key,
      root: ws.root,
      last_business_at: lastBiz === null ? null : new Date(lastBiz).toISOString(),
      last_business_kind: lastBizKind,
      anchor_kind: lastBiz === null ? "first-event" : "business",
      idle_ms: idleMs,
      reasons: [
        lastBiz === null
          ? `G-idle 休眠：无业务事件，按首事件（≈注册）距今 ${hours}h（>阈值），且无当值条目`
          : `G-idle 休眠：最后业务事件 ${lastBizKind} 距今 ${hours}h（>阈值），且无当值条目`,
      ],
    });
  }
  return idle;
}

// ── home 级读取 ───────────────────────────────────────────────────────────

/**
 * 读工作区注册表（保持数组顺序＝总线启动重放顺序，§3.4 需要这个顺序）。
 * @param {string} home 形如 ~/.agent-bus
 * @returns {{key:string,root:string}[]}
 */
export function loadWorkspaces(home) {
  const doc = readJsonFile(path.join(home, "workspaces.json"));
  const list = doc?.workspaces ?? [];
  return list
    .filter((w) => typeof w?.key === "string" && typeof w?.root === "string")
    .map((w) => ({ key: w.key, root: w.root }));
}

/**
 * 读身份名册的 agent_id 集合（**只取 agent_id，绝不外传 token**，§6.3）。
 * @param {string} home
 * @returns {Set<string>}
 */
export function loadRosterAgentIds(home) {
  const doc = readJsonFile(path.join(home, "principals.json"));
  const issued = doc?.issued ?? [];
  return new Set(issued.map((i) => i.agent_id).filter(Boolean));
}

/**
 * 读身份名册的白名单投影（ide/name/agent_id＋archived 标记，token 一律剔除）。
 *
 * archived（名册缩编重做 2026-11-20）：归档标记**透传不裁**——过滤决策在展示层
 * （snapshot 的 buildCourt/roster_count），投影层保持诚实全量；rosterIds（ghost 判据，
 * loadRosterAgentIds）与本函数无关、始终全量——归档席身份出身不变，不引发 ghost 误报。
 *
 * @param {string} home
 * @returns {{ide:string,name:string,agent_id:string,archived:boolean}[]}
 */
export function loadRosterProjection(home) {
  const doc = readJsonFile(path.join(home, "principals.json"));
  const issued = doc?.issued ?? [];
  return issued.map((i) => ({ ide: i.ide, name: i.name, agent_id: i.agent_id, archived: i.archived === true }));
}

/**
 * 读项目身份池（P-b 池矩阵，t-0063）。
 *
 * 数据源＝`<home>/identity-pools/*.json`（server `pool.ts` 的写入面，与
 * `bus_seats.pools` 同一物理来源：二者都是 `listPools(home)` 的产物）。
 *
 * 为什么面板读文件而不是调 `bus_seats`：面板**零 token、零写盘**（§6.2/§6.3），
 * 不发 MCP 调用、不带 bearer；池文件是纯 JSON，直接读即可，且与 server 同一物理事实。
 *
 * 纪律：坏文件/坏字段**跳过不抛**（一个坏池不能让整块矩阵消失——与 server
 * `listPools` 同口径：入口不能死）。occupancy 逐条过滤必填字段，缺 seat/agent_id 的丢弃。
 *
 * @param {string} home
 * @returns {{workspace_key:string, seats:{seat:string,desc?:string}[], occupancy:object[]}[]}
 */
export function loadPools(home) {
  const dir = path.join(home, "identity-pools");
  let names;
  try {
    names = fs.readdirSync(dir);
  } catch {
    return []; // 无 identity-pools/＝正常（尚未设分堂/未点过池席）
  }
  const out = [];
  for (const name of names.sort()) {
    if (!name.endsWith(".json")) continue;
    let doc;
    try {
      doc = JSON.parse(fs.readFileSync(path.join(dir, name), "utf8"));
    } catch {
      continue; // 坏 JSON 跳过（面板不能因一个坏文件死）
    }
    if (doc === null || typeof doc !== "object") continue;
    if (typeof doc.workspace_key !== "string" || !Array.isArray(doc.seats)) continue;
    const seats = doc.seats
      .filter((s) => s !== null && typeof s === "object" && typeof s.seat === "string")
      .map((s) => ({ seat: s.seat, ...(typeof s.desc === "string" ? { desc: s.desc } : {}) }));
    const occupancy = (Array.isArray(doc.occupancy) ? doc.occupancy : [])
      .filter((o) => o !== null && typeof o === "object" && typeof o.seat === "string" && typeof o.agent_id === "string")
      .map((o) => ({
        seat: o.seat,
        agent_id: o.agent_id,
        ...(typeof o.tag === "string" && o.tag !== "" ? { tag: o.tag } : {}),
        ...(typeof o.session_id === "string" && o.session_id !== "" ? { session_id: o.session_id } : {}),
        ...(typeof o.claimed_at === "string" ? { claimed_at: o.claimed_at } : {}),
        ...(o.acting === true ? { acting: true } : {}),
        ...(typeof o.bridge_seen_at === "string" ? { bridge_seen_at: o.bridge_seen_at } : {}),
        // 三宿主形状注册表判据（与 loadDutyState 同口径；t-0121 占用即钉的展示面配套）
        routable_any: matchesAnyShape(o.session_id, SESSION_SHAPE_RES),
      }));
    out.push({ workspace_key: doc.workspace_key, seats, occupancy, ...(doc.manual_status === "dormant" || doc.manual_status === "active" ? { manual_status: doc.manual_status } : {}) });
  }
  return out;
}

/**
 * 读总线端口：`bus.lock` 是权威来源（`config.json` 通常不存在，§6.3）。
 * @param {string} home
 * @returns {number|undefined}
 */
export function loadBusPort(home) {
  const lock = readJsonFile(path.join(home, "bus.lock"));
  const port = lock?.port;
  return typeof port === "number" ? port : undefined;
}

/**
 * 读当值表（M3 / B5）。
 *
 * 数据源双轨期的现实（R12 / R5 迁移窗口）：
 *   · **P1 文件态** `~/.agent-bus/on-duty.json` —— 桥的投递路由依据，当前真在用；
 *   · **P2 server 态** `~/.agent-bus/duty.json` —— bus_checkin 写，当前尚未启用（文件不存在）。
 *
 * 本函数**两个都读、都只读**，并把「哪一轨在用」明确标出来，
 * 避免面板显示过期当值（R12 要求：迁移期须标注数据源）。
 *
 * @param {string} home
 * @returns {{
 *   p1: {entries:object[], superseded:object[], present:boolean},
 *   p2: {entries:object[], superseded:object[], present:boolean},
 *   source: 'p1'|'p2'|'none',
 *   note: string
 * }}
 */
export function loadDutyState(home) {
  const p1Raw = readJsonFile(path.join(home, "on-duty.json"));
  const p2Raw = readJsonFile(path.join(home, "duty.json"));

  const normEntries = (doc) =>
    (Array.isArray(doc?.duty) ? doc.duty : []).filter(
      (d) => d !== null && typeof d === "object" && typeof d.seat === "string" && typeof d.tag === "string",
    ).map((d) => ({
      ...d,
      // 三宿主形状注册表判据（2026-11-20 假警报勘定）：true＝任一宿主通道可投递
      // （dsh 形状走本桥；zcode sess_／kimi session_ 形状走各自宿主的 hook／面板通道）。
      // 本桥 own 判据仍＝ SESSION_SHAPE_RES.dsh（桥只投 dsh 会话），两判据不混用。
      routable_any: matchesAnyShape(d.session_id, SESSION_SHAPE_RES),
    }));

  const p1 = {
    present: p1Raw !== undefined,
    entries: normEntries(p1Raw),
    superseded: Array.isArray(p1Raw?.superseded) ? p1Raw.superseded.filter((s) => s !== null && typeof s === "object") : [],
  };
  const p2 = {
    present: p2Raw !== undefined,
    entries: normEntries(p2Raw),
    superseded: Array.isArray(p2Raw?.superseded) ? p2Raw.superseded.filter((s) => s !== null && typeof s === "object") : [],
  };

  // 路由权威（P-0 双条件判据，t-0046 一般 3＋t-0047 一般 3 具体化）：**P1 存在且 P2 无对应
  // (seat×workspace) 条目 → 才算 P1 权威；否则以 P2 为准**——「改了一半的迁移」（改名失败 P1
  // 残留、P1 条目全部已迁入 P2）也能被正确显示为 P2，不再退化成「P1 文件存在就信 P1」。
  // 归一口径与桥/面板 normalizeKey 同款（禁止原始路径字符串相等）。
  const wsKeyOf = (d) => normalizeKey(typeof d.workspace === "string" ? d.workspace : "");
  const p2Keys = new Set(p2.entries.map((d) => `${d.seat}|${wsKeyOf(d)}`));
  const p1HasUnmigrated = p1.entries.some((d) => !p2Keys.has(`${d.seat}|${wsKeyOf(d)}`));
  const source =
    p1.present && p1.entries.length > 0 && p1HasUnmigrated
      ? "p1"
      : p2.present && p2.entries.length > 0
        ? "p2"
        : p1.present && p1.entries.length > 0
          ? "p1"
          : "none";
  let note;
  if (source === "p1") {
    note =
      p2.present && p2.entries.length > 0
        ? "双轨并存：P1 尚有未迁条目（P-0 并集迁移未完成），P1 为权威轨"
        : "P1 文件态在用（P-0 迁移未启动）；P2 duty 表未启用";
  } else if (source === "p2") {
    note =
      p1.present && p1.entries.length > 0
        ? "P2 duty 表为权威（P1 残留条目均已迁入 P2——P-0 已迁移，P1 文件疑改名失败残留）"
        : "P2 duty 表为权威（P-0 单表化）";
  } else {
    note = "两轨均无当值条目——桥回落 config.sessionId（并留痕）";
  }
  return { p1, p2, source, note };
}

/**
 * 扫 `plans/*-decision.md` 首行，统计带 `[复核:Lx]` 的份数。
 *
 * 为什么需要（参议 t-0032 实测）：章程附录 A 允许 `[复核:]` 落在两个面——
 *   ① 交付类 intent  ② `plans/<slug>-decision.md` 首行。
 * 但真实台账里 intent 面只有 **1/25** 命中，而 decision 文件面从未被任何代码读过。
 * 面板 D2 若只统计 intent，红灯会永远亮着，且**没人知道为什么**——
 * 读者会以为「没人复核」，实际是「复核了但写在另一个面」。
 *
 * 纪律：只读首行（章程原文写的就是「首行」），只匹配不解析；读不到/坏文件**跳过不报错**
 * （plans/ 是散落目录，混着 .log 与临时件，不能因为一个坏文件让整块读数消失）。
 *
 * @param {string} busDir 工作区的 `.agent-bus` 目录
 * @returns {{scanned:number, marked:number, files:{name:string,marker:string|null}[]}}
 */
export function loadDecisionMarkers(busDir) {
  const dir = path.join(busDir, "plans");
  const out = { scanned: 0, marked: 0, files: [] };
  let names;
  try {
    names = fs.readdirSync(dir);
  } catch {
    return out; // 无 plans/ 目录＝正常（新工作区）
  }
  // 长 token 前置：L1s 不得被 L1 吞（与章程附录 A / SKILL 文法表同一坑）
  const RE = /\[复核:(L0|L1s|L1|L2)[^\]]*\]/;
  for (const name of names.sort()) {
    if (!name.endsWith("-decision.md")) continue;
    out.scanned += 1;
    let first = "";
    try {
      const text = fs.readFileSync(path.join(dir, name), "utf8");
      first = text.split(/\r?\n/, 1)[0] ?? "";
    } catch {
      out.files.push({ name, marker: null }); // 读不到＝无标记，不报错
      continue;
    }
    const m = RE.exec(first);
    if (m === null) {
      out.files.push({ name, marker: null });
    } else {
      out.marked += 1;
      out.files.push({ name, marker: m[1] });
    }
  }
  return out;
}
