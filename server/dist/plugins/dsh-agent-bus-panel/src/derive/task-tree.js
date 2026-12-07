// task-tree.js — V1 任务树：事件流重建任务视图／建父子树／铺平渲染。
// 自 derive.js 抽件（2026-12-04 外审批拆分件③·右相自营；行为零变化＝字面搬运）。
import { TERMINAL } from "./core.js";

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
