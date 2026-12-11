// core.js — 派生层基础：常量与事件分类。自 derive.js 抽件（2026-12-04 外审批拆分件③·右相自营；
// 行为零变化＝字面搬运；公共出口面由 derive.js 门面原名单保全）。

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

/**
 * 是否业务事件（task.* 或 agent.joined）。
 *
 * ⚠ 做**归属判断**（「某身份在哪些工作区干过活」这类）请用 isWorkEvent——
 * 本函数含 agent.joined，会把「只在某区点卯过」算成「在该区有动作」（t-0512 P1 实弹）。
 * 本函数服务的是**活跃度计数**（顶栏 business 数），那个口径下 joined 该算。
 */
export function isBusinessEvent(ev) {
  const k = ev?.kind;
  if (typeof k !== "string") return false;
  if (SIGNAL_KINDS.has(k)) return false;
  return k.startsWith("task.") || k === "agent.joined";
}

/**
 * 是否「干活」事件（t-0512 P1）：只认 task.*，**排除 agent.joined**。
 *
 * 为什么要与 isBusinessEvent 分开：`agent.joined` 是**连接信号**（点卯/接入时发一次），
 * 它证明「该身份曾连到这个工作区」，不证明「它在这个工作区干过活」。
 * 事件计数用它没问题（顶栏要的是活跃度）；但「某身份在哪些工作区有动作」这类
 * **归属判断**必须排除它——否则一个只在 A 区点卯过、之后全在 B 区干活的席位，
 * 会被算成「两区都有动作」，区数虚增（左相 t-0512 实测 45/54 身份受影响）。
 */
export function isWorkEvent(ev) {
  const k = ev?.kind;
  if (typeof k !== "string") return false;
  if (SIGNAL_KINDS.has(k)) return false;
  return k.startsWith("task.");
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
