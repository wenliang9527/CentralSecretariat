// wake-outbox.mjs — RLY-01 durable outbox 的**读侧**（值守器用；Phase 2 线 A②）
//
// 为什么有第二份实现：`server/src/bus/wake-outbox.ts` 是写侧＋读侧真源，但 wake-core.mjs 是
// **纯 .mjs**（值守器不经 tsx 跑），无法 import TS。与 SX-01 的 scan.js 镜像同一处置：写侧留 TS
// 单一真源，读侧在本文件做**窄面镜像**（只读、只折叠、只过滤），并由 acc-73⑨ 双向对账钉住
// 「同一份 outbox 文件两实现同判」——不许各读各的。
//
// 镜像面刻意收窄：只实现「读＋折叠到最新态＋按 target/workspace 过滤未结清」＋一个窄写口
// `markOutboxAttempted`（**唯一**由值守器写的态）。
//
// 写权分家（方案卷 §五·RLY-01 步骤 2/4/5 的分工，不是巧合）：
//   · server 写 prepared／pending／acked（建单三段式与三入口结清）；
//   · 值守器**只写 attempted**（宿主投递成功那一刻）——它没有任何信息能判断 ack，也无权结清。
// 两方写的是**不相交的状态集**，append-only 折叠取最新态，故并发安全；任何一方越界写对方的状态
// 都会让状态机失去唯一解释，故此处刻意不提供 ack/append 的通用口。
import fs from "node:fs";
import path from "node:path";

export const WAKE_OUTBOX_FILE = "wake-outbox.jsonl";

/** 窄 JSON 读（坏文件/缺失一律 undefined——调用方按降级路径处理）。 */
function readJsonOf(p) {
  try { return JSON.parse(fs.readFileSync(p, "utf8")); } catch { return undefined; }
}

/** 未结清态（与 server 侧 outboxPendingFor 同一判据：pending/attempted 才投） */
const OPEN_STATES = new Set(["pending", "attempted"]);

export function outboxPathOf(wsRoot) {
  return path.join(wsRoot, ".agent-bus", WAKE_OUTBOX_FILE);
}

/** ws 归一（与 wake-core.normWsKey 同口径：反斜杠→斜杠、小写、去尾斜杠） */
function normWsKey(p) {
  return String(p ?? "").replace(/\\/g, "/").toLowerCase().replace(/\/+$/, "");
}

/** 读并折叠到每 delivery 最新态。坏行跳过并计入 problems（fail-safe 告警，绝不静默清空）。 */
export function readOutboxOf(wsRoot) {
  const file = outboxPathOf(wsRoot);
  const entries = new Map();
  const problems = [];
  let text;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch {
    return { entries, problems }; // 文件不存在＝空（常态）
  }
  const lines = text.split("\n");
  if (lines.length > 0 && lines[lines.length - 1] !== "") problems.push(`${WAKE_OUTBOX_FILE} 末尾截断行已跳过（未清空）`);
  for (const line of lines) {
    if (line.trim() === "") continue;
    let row;
    try {
      row = JSON.parse(line);
    } catch {
      problems.push(`${WAKE_OUTBOX_FILE} 坏行已跳过（未清空）`);
      continue;
    }
    if (row === null || typeof row !== "object" || Array.isArray(row)) { problems.push("非对象行已跳过"); continue; }
    if (typeof row.delivery_id !== "string" || row.delivery_id === "") { problems.push("缺 delivery_id 的行已跳过"); continue; }
    if (typeof row.task_id !== "string" || row.task_id === "") { problems.push(`delivery ${row.delivery_id} 缺 task_id 已跳过`); continue; }
    if (typeof row.state !== "string") { problems.push(`delivery ${row.delivery_id} 缺 state 已跳过`); continue; }
    entries.set(row.delivery_id, row);
  }
  return { entries, problems };
}

/** 台账终态集（与 server 侧 TERMINAL_TASK_STATUS 同口径——两实现必须同判，acc-73⑨ 矢量表钉住）。 */
export const TERMINAL_TASK_STATUS = new Set(["completed", "failed", "cancelled", "expired"]);

/**
 * 读 state.json 的任务终态表（t-0469 ② 投前终态判据的数据源）。
 *
 * 为什么值守器要自己读一遍 state.json：outbox 是**投递意图**，状态是**台账事实**；两者会短暂
 * 不一致（server 侧 ack 有漏点、进程恰好崩在 ack 前）。投递前拿台账事实再核一次，是最后一道
 * 「别把僵尸叫醒」的闸。读不到/坏文件 → 返回空表（降级：退回只靠 outbox 态，宁重投不丢单，
 * 与既有纪律一致——不因读失败而漏投）。
 */
export function loadTaskStatusOf(busDir) {
  const doc = readJsonOf(path.join(busDir, "state.json"));
  const out = new Map();
  if (!doc || !Array.isArray(doc.tasks)) return out;
  for (const t of doc.tasks) {
    if (!t || typeof t.task_id !== "string" || typeof t.status !== "string") continue;
    out.set(t.task_id, t.status);
  }
  return out;
}

export function isTerminalStatus(status) {
  return TERMINAL_TASK_STATUS.has(status);
}

/** 本席本 ws 的未结清投递 task_id（去重，保持出现序）。
 *  workspace_key 比对用归一形态（防 `D:/` 与 `d:` 两种拼写把同一 ws 判成两个）。 */
export function outboxPendingOf(wsRoot, agent, workspaceKey) {
  const { entries, problems } = readOutboxOf(wsRoot);
  const want = normWsKey(workspaceKey);
  const ids = [];
  for (const e of entries.values()) {
    if (!OPEN_STATES.has(e.state)) continue;
    if (e.target_agent !== agent) continue;
    if (normWsKey(e.workspace_key) !== want) continue;
    if (!ids.includes(e.task_id)) ids.push(e.task_id);
  }
  return { taskIds: ids, problems };
}

/** 宿主投递成功后记一次 attempted（**不断言已读**——宿主无回执是硬约束）。
 *  找该 task 的未结清 delivery 追加一条 attempted，attempts 递增 + 指数退避（3→9→27min 封顶 30min，
 *  与 server 侧 markAttempted 同量级；不另立一套节奏）。找不到/已结清＝no-op（幂等）。 */
export function markOutboxAttempted(wsRoot, taskId, nowMs = Date.now()) {
  const { entries } = readOutboxOf(wsRoot);
  for (const e of entries.values()) {
    if (e.task_id !== taskId) continue;
    if (!OPEN_STATES.has(e.state)) continue;
    const attempts = (Number.isFinite(e.attempts) ? e.attempts : 0) + 1;
    const gapMs = Math.min(3 * 60_000 * 3 ** Math.max(0, attempts - 1), 30 * 60_000);
    const row = { ...e, state: "attempted", attempts, next_retry_at: nowMs + gapMs, ts: new Date(nowMs).toISOString() };
    try {
      fs.appendFileSync(outboxPathOf(wsRoot), JSON.stringify(row) + "\n", "utf8");
    } catch {
      /* 写失败＝下轮重投仍按旧态判（宁重投不丢单；不因写失败打断投递路径） */
    }
  }
}
