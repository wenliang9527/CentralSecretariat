// derive.js — agent-bus 面板派生层（P2）
//
// 纯函数，零 IO：只吃 events 数组，吐视图与断言。不做任何文件读写、
// 不调用总线、不持状态。所有输入必须由 reader.js 提供（单一实现约束，§6.4）。
//
// 对应方案条款：
//   §5.1 V1 任务树 / V3 封驳链 / V4 覆奏双检 / V5 心跳体检 / V6 起居注
//   §5.2 五条纪律断言 A1–A5
//   §5.3 静音观察模式（A1/A4 出 S1，只统计不告警、不计健康度）

/** 终态集合（与 server 的 TASK_TERMINAL_STATUSES 同口径） */
export const TERMINAL = new Set(["completed", "failed", "cancelled", "expired"]);

/** 每条断言的默认上线模式（§5.2 / §5.3） */
export const ASSERTION_MODE = {
  A1: "S1", // 御批可回放——依赖提案 R1/R4 标记，约定未分发前静音
  A2: "S2", // 封驳不超轮
  A3: "S2", // 修复不超轮
  A4: "S1", // 双检后置——同 A1，依赖约定
  A5: "S2", // 深度不越界
};

/** 断言元数据：名称 + 红=违反了什么 */
export const ASSERTION_META = {
  A1: { name: "御批可回放", violates: "R1/R4 断链" },
  A2: { name: "封驳不超轮", violates: "P4 超轮重报" },
  A3: { name: "修复不超轮", violates: "P5 重复修复" },
  A4: { name: "双检后置", violates: "P3 违规提前派检" },
  A5: { name: "深度不越界", violates: "P2 树深预算失效" },
};

/** 平台硬常量（与 server DEFAULTS 同口径，只读展示用） */
export const LIMITS = {
  maxDepthHard: 4, // DEFAULTS.maxHops
  maxDepthBudget: 3, // 方案 §6.7 实际最深
  sealRejectMaxRounds: 3, // §6.3 章程自律
  fixMaxRounds: 1, // §6.4 章程自律
  leaseTtlMs: 600_000, // D1
};

// ── 事件分类（有效业务事件 vs 后台信号）────────────────────────────────────
//
// 为什么需要：实测某工作区 events.jsonl 有 7 行，其中 6 行是 `bus.started`（纯重启记录）、
// 1 行 `agent.joined`，**零个 task.\***。界面若只显示「7 事件」，用户会以为有 7 件事在发生。
// 故区分两类：
//   business = task.* 事件（真正在推进工作）+ agent.joined（身份变动）
//   signal   = bus.started / task.lease_expired 等系统噪音
// 顶栏只显示 business 计数，signal 单独标注且不占主位。

/** 无业务含义的后台信号（不占主计数） */
export const SIGNAL_KINDS = new Set([
  "bus.started",
  "bus.stopping",
  "task.lease_expired",
]);

/** 是否业务事件（task.* 或 agent.joined） */
export function isBusinessEvent(ev) {
  const k = ev?.kind;
  if (typeof k !== "string") return false;
  if (SIGNAL_KINDS.has(k)) return false;
  return k.startsWith("task.") || k === "agent.joined";
}

/**
 * 事件统计：总数、业务数、信号数、按 kind 分组。
 * @param {object[]} events
 * @returns {{total:number, business:number, signal:number, by_kind:Record<string,number>}}
 */
export function countEvents(events) {
  let business = 0;
  let signal = 0;
  const byKind = Object.create(null);
  for (const ev of events) {
    const k = typeof ev?.kind === "string" ? ev.kind : "unknown";
    byKind[k] = (byKind[k] ?? 0) + 1;
    if (isBusinessEvent(ev)) business += 1;
    else signal += 1;
  }
  return { total: events.length, business, signal, by_kind: byKind };
}

// ── V1 任务树 ─────────────────────────────────────────────────────────────

/**
 * 从事件流重建任务视图。纯推导，不做 IO。
 *
 * 关键点：`opDelegate` 建单即 `status="ready"`（server bus.ts:737），
 * 未认领时**后面没有任何状态事件**——只按事件推导会误报 unknown。
 *
 * @param {object[]} events reader.js 读出的事件（payload 已解析）
 * @returns {Map<string, object>} task_id → 任务视图
 */
export function deriveTasks(events) {
  const tasks = new Map();
  for (const ev of events) {
    const tid = ev.task_id;
    if (tid === undefined) continue;
    let t = tasks.get(tid);
    if (t === undefined) {
      t = {
        task_id: tid,
        status: "unknown",
        depth: undefined,
        parent_id: undefined,
        delegator: undefined,
        delegatee: undefined,
        intent: undefined,
        context_ref: undefined,
        created_at: undefined,
        terminal_at: undefined,
        reason: undefined,
        result_ref: undefined,
        summary: undefined,
        owner_history: [],
        artifacts: [],
        last_progress_at: undefined,
        progress_count: 0,
        /** progress 自述行（谁在干什么的核心数据）*/
        progress_log: [],
        event_count: 0,
      };
      tasks.set(tid, t);
    }
    t.event_count += 1;
    const p = ev.payload ?? {};
    switch (ev.kind) {
      case "task.created":
        t.created_at ??= ev.ts;
        t.intent = p.intent;
        t.context_ref = p.context_ref;
        t.depth = p.depth;
        t.parent_id = p.parent_id;
        t.delegator = ev.agent_id;
        t.delegatee = p.to ?? t.delegatee;
        if (t.status === "unknown") t.status = "ready";
        break;
      case "task.claimed":
        t.status = "claimed";
        if (!t.owner_history.includes(ev.agent_id)) t.owner_history.push(ev.agent_id);
        t.last_actor = ev.agent_id;
        break;
      case "task.progress":
        if (!TERMINAL.has(t.status)) t.status = "working";
        t.last_progress_at = ev.ts;
        t.progress_count += 1;
        if (p.artifact !== undefined) t.artifacts.push(p.artifact);
        // summary 是 agent 干活时最自然的「我在做什么」自述（server bus.ts opProgress
        // 会带 payload.summary）。此前只累加计数把它丢了 → 界面上只能看到 progress=3
        // 这种无信息量数字。这里按时间顺序留全量，界面取尾部显示。
        if (typeof p.summary === "string" && p.summary !== "") {
          t.progress_log.push({ at: ev.ts, by: ev.agent_id, summary: p.summary });
        }
        // 记录「谁最后一次动过它」——非终态任务的当前持有者以此为准
        t.last_actor = ev.agent_id;
        break;
      case "task.blocked":
        t.status = "blocked";
        break;
      case "task.completed":
        t.status = "completed";
        t.terminal_at = ev.ts;
        t.result_ref = p.result_ref;
        t.summary = p.summary;
        break;
      case "task.failed":
        t.status = "failed";
        t.terminal_at = ev.ts;
        t.reason = p.reason;
        break;
      case "task.cancelled":
        t.status = "cancelled";
        t.terminal_at = ev.ts;
        t.reason = p.reason;
        break;
      case "task.expired":
        t.status = "expired";
        t.terminal_at = ev.ts;
        break;
      default:
        break;
    }
  }
  return tasks;
}

/**
 * 建父子树。父不存在（跨段丢失/根）的任务进 roots，不静默丢弃。
 * @param {Map<string, object>} tasks
 * @returns {{roots: object[], children: Map<string, object[]>, orphans: object[]}}
 */
export function buildTree(tasks) {
  const children = new Map();
  const roots = [];
  for (const t of tasks.values()) {
    if (t.parent_id !== undefined && tasks.has(t.parent_id)) {
      if (!children.has(t.parent_id)) children.set(t.parent_id, []);
      children.get(t.parent_id).push(t);
    } else {
      roots.push(t);
    }
  }
  // 稳定排序：先按 created_at，再按 task_id
  const cmp = (a, b) => {
    const ta = Date.parse(a.created_at ?? 0) || 0;
    const tb = Date.parse(b.created_at ?? 0) || 0;
    return ta - tb || String(a.task_id).localeCompare(String(b.task_id));
  };
  roots.sort(cmp);
  for (const list of children.values()) list.sort(cmp);
  // 「孤儿」= 声明了 parent_id 但该父不在本工作区（跨段/跨区）
  const orphans = roots.filter((t) => t.parent_id !== undefined);
  return { roots, children, orphans };
}

/**
 * 铺平树用于渲染（带缩进深度）。
 * @param {{roots:object[], children:Map<string,object[]>}} tree
 * @returns {{task:object, level:number}[]}
 */
export function flattenTree(tree) {
  const out = [];
  const walk = (t, level) => {
    out.push({ task: t, level });
    for (const kid of tree.children.get(t.task_id) ?? []) walk(kid, level + 1);
  };
  for (const r of tree.roots) walk(r, 0);
  return out;
}

// ── §5.2 五条断言 ─────────────────────────────────────────────────────────

/**
 * 堂议系标记前缀的**等价组**（正则片段，不带括号）。
 *
 * 三个前缀同义，缺一不可：
 *   `廷议`＝战时模式（三省六部十步，休眠中，但历史台账里有）
 *   `合议`＝政事堂改称前（2026-11-16 之前）的日常档名，**存量永久双认**
 *   `堂议`＝政事堂改称后（2026-11-16 起）的日常档名
 *
 * 为什么抽成常量：这三个前缀此前散在 3 个正则里（E 承接单判据、A1 文案、A2 轮次），
 * 改称时只要漏一处就会出现「A1 认堂议、A2 不认堂议#N」这类半拉子状态——
 * 而这类不一致的症状是**某条断言悄悄恒 N/A**（N/A 是失效，比红更坏，见 A1 注释）。
 * 单源常量让「加第四个前缀」变成一处改动。
 *
 * ⚠ 顺序无关（三前缀无公共前缀，不会互相吞），但仍按时间序排列便于阅读。
 */
export const TANG_PREFIX_SRC = "廷议|合议|堂议";

/** E 承接单前缀正则（`^[廷议|合议|堂议] 执行`），由 TANG_PREFIX_SRC 生成。 */
const HANDOFF_RE = new RegExp(`^\\[(?:${TANG_PREFIX_SRC})\\]\\s*执行`);

/** 重报轮次正则（`[廷议#N]` / `[合议#N]` / `[堂议#N]`），由 TANG_PREFIX_SRC 生成。 */
const ROUND_RE = new RegExp(`\\[(?:${TANG_PREFIX_SRC})#(\\d+)`);

/**
 * 判定某 intent 是否为 **E 承接单**（执行类委派）——A1 只该查这一类。
 *
 * 依据旧卷 §6.10 标记文法（顺序固定）：
 *   T₀ 首审  `[廷议] 〈旨意〉…`                        ← 提审，不带御批（不该被判 A1）
 *   R_k 重报 `[廷议#N] …`                              ← 重审，同样不带御批
 *   E 承接   `[廷议] 执行〈方案 vN〉[御批…][准奏…]`      ← **只有这一型**必须带两类标记
 * 政事堂下日常用 `[堂议]`（2026-11-16 改称前称 `[合议]`，存量等价保留），
 * 战时仍用 `[廷议]`——三前缀等价，见 TANG_PREFIX_SRC。
 *
 * 判据取「前缀后紧跟『执行』」而非「intent 里含御批」——后者等于拿被测对象自证，没检。
 *
 * @param {string|undefined} intent
 * @returns {boolean}
 */
export function isHandoffIntent(intent) {
  if (typeof intent !== "string") return false;
  return HANDOFF_RE.test(intent);
}

// ── 委托分级（章程 v1.4 §2 / 提案 §3.5、§6.5）─────────────────────────────
//
// 四级：F 免检直办 / A 普通（默认）/ S 重委托 / SSS 最高。v1 只落 F、A，S 与 SSS 预留。
// 缺标记＝按 A 显示，但**必须单独计入「级标记缺失数」**——「忘写」与「有意按 A 办」
// 在台账上不可区分，只报占比会把忘写静默洗成默认（参议 t-0031 意见 2）。

/** 全部委托级（高→低，供展示排序用）。 */
export const TASK_LEVELS = ["SSS", "S", "A", "F"];

/**
 * `[务级:F|A|S|SSS]` 文法正则。
 *
 * ⚠ **长 token 必须前置**（`SSS` 排在 `S` 前）。正则 alternation 是「从左到右首匹配
 * 胜出」，不是最长匹配——写成 `(F|A|S|SSS)` 时 `[务级:SSS]` 会被 `S` 吃掉，剩 `SS`
 * 落进 `[^\]]*` 尾注。这与 `[复核:L1s]` 被 `L1` 吞掉是**同一个坑**
 * （参议 t-0032 用 PowerShell 四输入实测过），故此处从源头按长 token 排序。
 */
export const LEVEL_RE = /\[务级:(SSS|F|A|S)[^\]]*\]/;

/**
 * 解析任务的委托级。缺标记 → `{level:"A", explicit:false}`（按默认显示但标记为推断）。
 * @param {string|undefined} intent
 * @returns {{level:'F'|'A'|'S'|'SSS', explicit:boolean}}
 */
export function parseTaskLevel(intent) {
  if (typeof intent !== "string") return { level: "A", explicit: false };
  const m = LEVEL_RE.exec(intent);
  if (m === null) return { level: "A", explicit: false };
  return { level: m[1], explicit: true };
}

/**
 * 委托级分布读数（面板「F 级占比」＋「级标记缺失数」）。
 *
 * 为什么两个数都要给：F 级免复核且触发宽松（章程 v1.4 §2），**占比本身就是压力**——
 * 一个 80% 走 F 的台账不用谁去查，一看就知道闸门失守（提案 §7 R-g）。
 * 而 missing 单独报，是因为缺标记在 counts 里已被算进 A，只给占比就看不见「忘写」。
 *
 * @param {Map<string, object>} tasks deriveTasks() 的产物
 * @returns {{total:number, counts:object, missing:number, f_ratio:number, detail:string}}
 */
export function deriveLevelStats(tasks) {
  const counts = { F: 0, A: 0, S: 0, SSS: 0 };
  let missing = 0;
  for (const t of tasks.values()) {
    const { level, explicit } = parseTaskLevel(t.intent);
    counts[level] += 1;
    if (!explicit) missing += 1;
  }
  const total = tasks.size;
  return {
    total,
    counts,
    missing,
    f_ratio: total === 0 ? 0 : Math.round((counts.F / total) * 1000) / 10,
    detail: `F ${counts.F} / A ${counts.A} / S ${counts.S} / SSS ${counts.SSS}（共 ${total}）`,
  };
}

function verdictOf(applicable, violated) {
  if (!applicable) return "N/A";
  return violated ? "RED" : "GREEN";
}

/**
 * 五条纪律断言。**纯函数、可单测**，输入 tasks，输出逐条裁定。
 *
 * 上线模式取自 ASSERTION_MODE：A1/A4 为 S1（静音），其余 S2（告警）。
 * verdict 仍如实给出 RED/GREEN；是否"计入总体健康度"由调用方按 mode 决定。
 *
 * @param {Map<string, object>} tasks
 * @returns {object[]} 每条 {id,name,mode,violates,verdict,detail,offenders,applicable}
 */
export function runAssertions(tasks) {
  const list = [...tasks.values()];
  const out = [];

  const emit = (id, verdict, detail, offenders = [], applicable = true) => {
    out.push({
      id,
      name: ASSERTION_META[id].name,
      mode: ASSERTION_MODE[id],
      violates: ASSERTION_META[id].violates,
      verdict,
      detail,
      offenders,
      applicable,
    });
  };

  // A1 御批可回放：**E 承接单**的 intent 必须带 [御批:已准] + [准奏:]。 
  //
  // ⚠ 两个历史误报，都修在这里：
  //   ① 换制后日常走「堂议」用 [堂议]/[堂议#N]（改称前 [合议]/[合议#N]），
  //      只认 [廷议] 会让 A1 恒 N/A——N/A 是断言悄悄失效，比红更坏。
  //   ② **首审 T₀ 不是 E**：首审 intent 形如 `[廷议] 〈旨意〉…`，本来就不带御批/准奏
  //      （御批属于下游 E 承接单）。旧实现用 includes("[廷议]") 把 T₀、重报 R_k 一并命中，
  //      真机复现：-court 区 t-0010 首审被误判 RED（health.silent_red=1）。
  //      误报训练人忽略告警，比漏报更坏。
  // 故 E 的判据按旧卷 §6.10 文法：三前缀等价组开头（非 #N）且紧跟「执行」＝承接单。
  {
    const es = list.filter((t) => isHandoffIntent(t.intent));
    const bad = es.filter((t) => !/\[御批:已准/.test(t.intent) || !/\[准奏:/.test(t.intent));
    const applicable = es.length > 0;
    emit(
      "A1",
      verdictOf(applicable, bad.length > 0),
      applicable ? `${bad.length}/${es.length} 条承接单缺 [御批:已准] 或 [准奏:]` : "无 [堂议]/[合议]/[廷议] 承接单",
      bad.map((t) => t.task_id),
      applicable,
    );
  }

  // A2 封驳不超轮：同一 T₀ 下 [堂议#N]/[合议#N]/[廷议#N] 的最大 N ≤ 3
  {
    const rounds = list
      .map((t) => {
        const m = ROUND_RE.exec(t.intent ?? "");
        return m === null ? null : { id: t.task_id, n: Number(m[1]) };
      })
      .filter((x) => x !== null);
    const max = rounds.reduce((m, x) => Math.max(m, x.n), 0);
    const applicable = rounds.length > 0;
    emit(
      "A2",
      verdictOf(applicable, max > LIMITS.sealRejectMaxRounds),
      applicable ? `最大轮次 ${max}（上限 ${LIMITS.sealRejectMaxRounds}）` : "无 [堂议#N]/[合议#N]/[廷议#N] 重报",
      rounds.filter((x) => x.n > LIMITS.sealRejectMaxRounds).map((x) => x.id),
      applicable,
    );
  }

  // A3 修复不超轮：同一 parent 下 [覆奏修复] ≤ 1
  {
    const fixes = list.filter((t) => (t.intent ?? "").includes("[覆奏修复]"));
    const byParent = new Map();
    for (const f of fixes) {
      const k = f.parent_id ?? "(无parent)";
      byParent.set(k, (byParent.get(k) ?? 0) + 1);
    }
    const over = [...byParent.entries()].filter(([, n]) => n > LIMITS.fixMaxRounds);
    const applicable = fixes.length > 0;
    emit(
      "A3",
      verdictOf(applicable, over.length > 0),
      applicable ? `${fixes.length} 个修复任务，超限 parent ${over.length} 个` : "无 [覆奏修复] 任务",
      over.map(([k]) => k),
      applicable,
    );
  }

  // A4 双检后置：F₁/F₂ 的创建时间必须晚于同一 parent 下全部 W 的终态时间
  {
    const violations = [];
    let checked = 0;
    const groups = new Map();
    for (const t of list) {
      if (t.parent_id === undefined) continue;
      if (!groups.has(t.parent_id)) groups.set(t.parent_id, []);
      groups.get(t.parent_id).push(t);
    }
    for (const kids of groups.values()) {
      const checks = kids.filter((k) => isDualCheck(k.intent ?? ""));
      if (checks.length === 0) continue;
      const works = kids.filter((k) => !isDualCheck(k.intent ?? ""));
      const terminalWs = works.filter((w) => TERMINAL.has(w.status));
      if (terminalWs.length === 0) continue;
      checked += 1;
      const lastWTerminal = Math.max(...terminalWs.map((w) => Date.parse(w.terminal_at ?? 0) || 0));
      for (const c of checks) {
        const cAt = Date.parse(c.created_at ?? 0) || 0;
        if (cAt > 0 && cAt < lastWTerminal) violations.push(c.task_id);
      }
    }
    const applicable = checked > 0;
    emit(
      "A4",
      verdictOf(applicable, violations.length > 0),
      applicable ? `${violations.length} 个双检早于 W 终态（共 ${checked} 组）` : "无可判定的双检",
      violations,
      applicable,
    );
  }

  // A5 深度不越界：任一任务 depth ≤ 3
  {
    const deep = list.filter((t) => typeof t.depth === "number" && t.depth > LIMITS.maxDepthBudget);
    const maxDepth = list.reduce((m, t) => Math.max(m, typeof t.depth === "number" ? t.depth : 0), 0);
    const applicable = list.length > 0;
    emit(
      "A5",
      verdictOf(applicable, deep.length > 0),
      `实测最大 depth=${maxDepth}（预算 ${LIMITS.maxDepthBudget}，硬顶 ${LIMITS.maxDepthHard}）`,
      deep.map((t) => t.task_id),
      applicable,
    );
  }

  return out;
}

/**
 * 判定某 intent 是否为双检任务。
 * @param {string} intent
 * @returns {boolean}
 */
export function isDualCheck(intent) {
  return intent.includes("技术检") || intent.includes("需求检") || intent.includes("[覆奏]");
}

/**
 * 汇总健康度：**只计 S2 断言**（§5.3：S1 静音不进健康度）。
 * @param {object[]} assertions
 * @returns {{ok:boolean, red:number, green:number, na:number, silent_red:number}}
 */
export function healthOf(assertions) {
  let red = 0;
  let green = 0;
  let na = 0;
  let silentRed = 0;
  for (const a of assertions) {
    if (a.mode === "S1") {
      if (a.verdict === "RED") silentRed += 1;
      else if (a.verdict === "GREEN") green += 1;
      else na += 1;
      continue;
    }
    if (a.verdict === "RED") red += 1;
    else if (a.verdict === "GREEN") green += 1;
    else na += 1;
  }
  return { ok: red === 0, red, green, na, silent_red: silentRed };
}

/**
 * 翻挡判定（§5.3）：三条全满足才允许 S1 → S2。
 * @param {{markersFinalized:boolean, skillDistributed:boolean, realSampleSeen:boolean}} cond
 * @returns {{canFlip:boolean, missing:string[]}}
 */
export function canFlipToAlarm(cond) {
  const missing = [];
  if (!cond.markersFinalized) missing.push("提案标记文法定稿");
  if (!cond.skillDistributed) missing.push("SKILL v2 已落并全量分发");
  if (!cond.realSampleSeen) missing.push("真机堂议 E 实际带出两类标记");
  return { canFlip: missing.length === 0, missing };
}

// ── V3 封驳链 ─────────────────────────────────────────────────────────────

/**
 * 封驳链：按 reason 前缀分 体例/实质/敏感（§6.3 史-1）。
 * @param {Map<string, object>} tasks
 * @returns {{items:object[], counts:Record<string,number>, total:number}}
 */
export function deriveSealRejections(tasks) {
  const items = [];
  const counts = { 体例: 0, 实质: 0, 敏感: 0, 未分类: 0 };
  for (const t of tasks.values()) {
    if (t.status !== "failed") continue;
    const r = t.reason ?? "";
    if (!r.startsWith("封驳:") && !r.startsWith("敏感:")) continue;
    let style = "未分类";
    if (r.startsWith("封驳:体例:")) style = "体例";
    else if (r.startsWith("封驳:实质:")) style = "实质";
    else if (r.startsWith("敏感:")) style = "敏感";
    counts[style] += 1;
    items.push({ task_id: t.task_id, style, reason: r.slice(0, 200) });
  }
  return { items, counts, total: items.length };
}

// ── V4 覆奏双检 ───────────────────────────────────────────────────────────

/**
 * 双检视图：每组 parent 下 F₁/F₂ 是否齐、是否后置、是否通过。
 * @param {Map<string, object>} tasks
 * @returns {object[]}
 */
export function deriveDualCheck(tasks) {
  const groups = new Map();
  for (const t of tasks.values()) {
    if (t.parent_id === undefined) continue;
    if (!groups.has(t.parent_id)) groups.set(t.parent_id, []);
    groups.get(t.parent_id).push(t);
  }
  const out = [];
  for (const [parentId, kids] of groups) {
    const checks = kids.filter((k) => isDualCheck(k.intent ?? ""));
    if (checks.length === 0) continue;
    const works = kids.filter((k) => !isDualCheck(k.intent ?? ""));
    const terminalWs = works.filter((w) => TERMINAL.has(w.status));
    const lastWTerminal = terminalWs.length > 0
      ? Math.max(...terminalWs.map((w) => Date.parse(w.terminal_at ?? 0) || 0))
      : undefined;
    out.push({
      parent_id: parentId,
      works_total: works.length,
      works_terminal: terminalWs.length,
      checks: checks.map((c) => ({
        task_id: c.task_id,
        kind: (c.intent ?? "").includes("技术检") ? "技术检" : (c.intent ?? "").includes("需求检") ? "需求检" : "未知",
        status: c.status,
        created_at: c.created_at,
        late_enough: lastWTerminal === undefined || (Date.parse(c.created_at ?? 0) || 0) >= lastWTerminal,
      })),
      all_works_terminal: works.length > 0 && terminalWs.length === works.length,
    });
  }
  return out;
}

// ── V5 心跳体检 ───────────────────────────────────────────────────────────

/**
 * 心跳体检：租约剩余时间 + 疑似空转（连续 progress 无产物）。
 *
 * §3.4/R3 补丁：`bus_progress` 既报进度又续租约，所以"一直有 progress"
 * 不能证明活着——必须看有没有实际产物变化。
 *
 * @param {Map<string, object>} tasks
 * @param {object[]} events
 * @param {number} [nowMs] 注入当前时间（便于单测）
 * @returns {object[]}
 */
export function deriveHeartbeat(tasks, events, nowMs = Date.now()) {
  // 按任务聚合 progress 事件序列，判断连续无产物次数
  const progressByTask = new Map();
  for (const ev of events) {
    if (ev.kind !== "task.progress") continue;
    if (ev.task_id === undefined) continue;
    if (!progressByTask.has(ev.task_id)) progressByTask.set(ev.task_id, []);
    progressByTask.get(ev.task_id).push(ev);
  }

  const out = [];
  for (const t of tasks.values()) {
    if (TERMINAL.has(t.status)) continue;
    const claims = events.filter((e) => e.kind === "task.claimed" && e.task_id === t.task_id && e.agent_id === t.owner_history.at(-1));
    void claims;
    // 租约起点：最后一次 claimed 或最后一次 progress 的时刻；都没有则 created_at
    const seqs = progressByTask.get(t.task_id) ?? [];
    const lastActivityTs = t.last_progress_at ?? t.created_at;
    const lastMs = Date.parse(lastActivityTs ?? 0) || 0;
    const expiresMs = lastMs > 0 ? lastMs + LIMITS.leaseTtlMs : undefined;
    const remainingMs = expiresMs === undefined ? undefined : expiresMs - nowMs;

    // 空转判定：末尾连续 progress 都没有 artifact 且没有 files_added
    let idleTail = 0;
    for (let i = seqs.length - 1; i >= 0; i -= 1) {
      const p = seqs[i].payload ?? {};
      const hasArtifact = p.artifact !== undefined;
      const hasFiles = Array.isArray(p.files_added) && p.files_added.length > 0;
      if (hasArtifact || hasFiles) break;
      idleTail += 1;
    }

    out.push({
      task_id: t.task_id,
      status: t.status,
      lease_remaining_ms: remainingMs,
      expires_soon: remainingMs !== undefined && remainingMs < LIMITS.leaseTtlMs / 4,
      expired: remainingMs !== undefined && remainingMs <= 0,
      progress_count: seqs.length,
      idle_tail: idleTail,
      suspect_idle: idleTail >= 2, // 连续两次无产物 → 疑似空转
    });
  }
  return out;
}

// ── V7 值房（政事堂五席都是谁 + 谁在干什么）───────────────────────────────

/** 在线状态阈值（推断，非事实——见 deriveCourt 返回值说明） */
export const PRESENCE = {
  /** 最近 N ms 内有动作 → 活跃 */
  activeMs: 5 * 60 * 1000,
  /** 超过 N ms 无动作 → 疑似离线 */
  idleMs: 30 * 60 * 1000,
};

/**
 * 朝堂表：把「名册 + 官职 + 事件流」合成一张「谁是谁、在干什么」的表。
 *
 * ⚠ 诚实边界：总线**不提供每个 agent 的在线状态**（`bus.lock` 只有总线自己的 pid/port）。
 * 所以 `presence` 是**推断**——由「该身份最后一次事件距今多久」得出，不是事实。
 * 界面必须标明这一点，不能让用户误以为「离线」＝确认未连接。
 *
 * ⚠ 分组：实测本机曾出现 29 个 `cursor-*` 外来代（R-A7 开发期 E2E 副作用），
 * 它们在册与否决定展示位置——**外来代默认折叠**，否则真正的五席被淹没。
 * 这沿用 §5.1 V1 的「外来代如实呈现、但不冒充在朝」口径。
 *
 * @param {object[]} courtRows roles.buildCourt() 的输出
 * @param {object[]} events
 * @param {Map<string,object>} tasks deriveTasks() 的输出
 * @param {number} [nowMs]
 * @returns {object[]}
 */
export function deriveCourt(courtRows, events, tasks, nowMs = Date.now()) {
  // 每个身份的最后活动时间 + 最后一条自述
  const lastAt = new Map(); // agent_id -> ms
  const lastName = new Map(); // agent_id -> 最后一条 progress summary
  const actionCount = new Map(); // agent_id -> 业务事件数
  for (const ev of events) {
    const id = ev?.agent_id;
    if (typeof id !== "string") continue;
    const ms = Date.parse(ev.ts ?? "") || 0;
    if (ms > 0 && ms > (lastAt.get(id) ?? 0)) lastAt.set(id, ms);
    if (isBusinessEvent(ev)) actionCount.set(id, (actionCount.get(id) ?? 0) + 1);
    if (ev.kind === "task.progress" && typeof ev.payload?.summary === "string" && ev.payload.summary !== "") {
      if (ms >= (lastAt.get(id) ?? 0)) {
        lastName.set(id, { at: ev.ts, summary: ev.payload.summary, task_id: ev.task_id });
      }
    }
  }

  return courtRows.map((row) => {
    const id = row.agent_id;
    const ms = id === undefined ? undefined : lastAt.get(id);
    // ⚠ sinceMs 只用于**服务端判定档位**，绝不放进返回值：
    //   它是「相对现在」的量，每秒都在变 → 一旦下发，客户端做内容比较时永远判不等，
    //   useStable / React.memo 全部击穿（v0.2.2 实测踩过：court.0.last_seen_ms 4261271→4261295）。
    //   下发给客户端的只有**绝对时刻** last_seen_at（事件发生时刻，永不改变），
    //   相对时间由前端用 last_seen_at 现算——那份「多久前」本身就该随时间刷新。
    const sinceMs = ms === undefined ? undefined : nowMs - ms;

    let presence;
    if (id === "system") presence = "system";
    else if (sinceMs === undefined) presence = "never"; // 从无事件
    else if (sinceMs <= PRESENCE.activeMs) presence = "active";
    else if (sinceMs <= PRESENCE.idleMs) presence = "recent";
    else presence = "idle";

    // 该身份当前持有的任务（非终态 + 它是最后动过的/被委派的）
    const holding = [];
    if (id !== undefined) {
      for (const t of tasks.values()) {
        if (TERMINAL.has(t.status)) continue;
        const isHolder = t.last_actor === id || t.owner_history.includes(id);
        const isDelegatee = t.delegatee === id && t.status === "ready"; // 待接单也算「在它手上」
        if (isHolder || isDelegatee) {
          holding.push({
            task_id: t.task_id,
            status: t.status,
            intent_head: typeof t.intent === "string" ? t.intent.replace(/\s+/g, " ").slice(0, 80) : undefined,
          });
        }
      }
    }

    return {
      role_id: row.role.id,
      role_title: row.role.title,
      role_short: row.role.short,
      role_duty: row.role.duty,
      rank: row.role.rank,
      name: row.name,
      agent_id: row.agent_id,
      ide: row.ide,
      matched_by: row.matchedBy,
      in_roster: row.in_roster,
      /** 显式归档（左相 t-0126 R4）：与 in_roster 正交——归档席仍在册，编制面独立分组 */
      archived: row.archived === true,
      /** 章京已退役（单任务干完即散；仍在折叠区可查，不删——台账要能事后追） */
      zj_retired: row.zj_retired === true,
      /**
       * 现役（名册在册）vs 外来代（仅在历史事件里出现）——决定是否默认折叠。
       * 例外一：章京（工位会话）本就不在 issued 名册，但按章程 v1 §1 是编制内席位，
       *   **必须进前排**，否则「值房牌位」看不见章京＝纸面功能（判据：matchedBy==="zhangjing"）。
       * 例外二（压在例外一之上）：**退役章京**（名下已无在跑任务）落折叠区。
       *   否则「干完即散」只是纸面——前排会按月堆满死章京，与 29 个 cursor-* 同病。
       * 例外〇（压在全部之上，左相 t-0126 R4）：**显式归档**独立成组——归档席有正式出身
       *   与历史（in_roster 保持 true），既不进前排也**绝不落 foreign**（与真外来代两种语义）。
       */
      group: row.archived === true
        ? "archived"
        : (row.in_roster || row.matchedBy === "zhangjing") && row.zj_retired !== true ? "active" : "foreign",
      presence,
      // 不再下发 last_seen_ms（相对量，每秒变，会击穿前端内容比较）。
      // 只给绝对时刻，由前端算「多久前」。
      last_seen_at: ms === undefined ? undefined : new Date(ms).toISOString(),
      action_count: id === undefined ? 0 : (actionCount.get(id) ?? 0),
      last_words: id === undefined ? undefined : lastName.get(id),
      holding,
    };
  });
}

/**
 * 朝堂分组：现役前排、外来代折叠计数（不展开时只给数量，避免 29 行噪音）。
 * @param {object[]} court deriveCourt 的输出
 * @returns {{active:object[], foreign:object[], foreign_count:number, foreign_with_actions:number}}
 */
export function groupCourt(court) {
  const active = [];
  const foreign = [];
  const archived = [];
  for (const c of court) {
    if (c.group === "foreign") foreign.push(c);
    else if (c.group === "archived") archived.push(c); // 左相 t-0126 R4：归档独立组，不混 foreign
    else active.push(c);
  }
  return {
    active,
    foreign,
    archived,
    archived_count: archived.length,
    foreign_count: foreign.length,
    // 有多少外来代真的产生过业务动作（有动作的更值得看）
    foreign_with_actions: foreign.filter((c) => c.action_count > 0).length,
  };
}

// ── V6 起居注 ─────────────────────────────────────────────────────────────

/**
 * 起居注：按任务归并的原始时间线（不折叠、不改写）。
 * @param {object[]} events
 * @returns {object[]}
 */
export function deriveChronicle(events) {
  // B3/P1：只回界面与测试真正消费的字段。
  // ViewChronicle 用 ts/kind/task_id/agent_id/payload_state/key；seq 是**全局定位键**
  // （routes.test.mjs 用 c.seq===4 定位事件、UI 也用它对齐水位），必须保留。
  // 删掉的是 seg/row 两个纯冗余数值——它们已合成进 key 作列表 key，无需单独下发（每事件约 30B）。
  return events.map((ev) => ({
    key: `${ev._seg ?? 0}:${ev._row ?? 0}`,
    seq: ev.seq,
    ts: ev.ts,
    kind: ev.kind,
    agent_id: ev.agent_id,
    task_id: ev.task_id,
    payload_state: ev._payload_state,
    // 外来代判定留给上层（需要名册），此处只透传 agent_id
  }));
}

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
    tree: flattenTree(tree).map(({ task, level }) => ({ level, ...(detail ? pickTaskDetail(task) : pickTaskLite(task)) })),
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
 * 依据（2026-11-16 实测）：events.jsonl 164 行里 32 行是 `event_id=e1 / seq=1` 的幽灵，
 * agent_id 全都不在 principals 名册（cursor-4562、cursor-0763… 还在持续新增）。
 * 成因：另一个 AGENT_BUS_HOME 的总线实例也在往同一工作区追加（bus.lock 是 per-home 的）。
 *
 * 危害不是占空间：**event_id 撞车会让启动重放去重折叠历史段**（三省六部提案 Y5 已实证 6 条）。
 *
 * 本函数只统计、不清理、不阻断——append-only 是铁律，且别的实例写过来本实例拦不住。
 *
 * @param {object[]} events
 * @param {Set<string>} rosterIds 本机名册（principals.issued[].agent_id）
 * @returns {{ghost_count:number, ghost_agents:string[], dup_event_ids:number, total:number}}
 */
export function derivePollution(events, rosterIds) {
  const seen = new Set();
  let dupEventIds = 0;
  const ghosts = new Set();
  let ghostCount = 0;
  for (const ev of events) {
    if (seen.has(ev.event_id)) dupEventIds += 1;
    else seen.add(ev.event_id);
    // 外来代：agent 不是已知系统主体、且不在本机名册
    if (typeof ev.agent_id === "string" && ev.agent_id !== "" && ev.agent_id !== "system") {
      if (!rosterIds.has(ev.agent_id)) {
        ghostCount += 1;
        ghosts.add(ev.agent_id);
      }
    }
  }
  return {
    ghost_count: ghostCount,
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
    const dmNote = dm === undefined
      ? ""
      : `；decision 首行 ${dm.marked}/${dm.scanned} 份带标记`;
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
    emit("D4", "E 级承接单文法", es.length > 0, bad, `${bad.length}/${es.length} 条承接单文法不全`, "无承接单");
  }

  return out;
}
