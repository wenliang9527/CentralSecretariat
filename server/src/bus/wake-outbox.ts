// wake-outbox.ts — RLY-01 durable outbox／ack（Phase 2 线 A②，方案卷 §五·RLY-01）
//
// 病灶（本模块存在的理由）：HX-02 的最小修复依赖**日志尾窗**——定向单的 task.created 行一旦滑出
// 64KB／200 行尾窗（值守器停机 200+ 事件即可），唤醒面就再也看不见这张单，单在池子里躺到 30 分钟
// 催办（或干脆没人催）。尾窗是**读取窗口**，不是**投递状态**——把「该不该投」建在读取窗口上，
// 窗口一滑就丢单。outbox 把投递意图持久化成状态机，与读取窗口解耦。
//
// 形态：`<ws>/.agent-bus/wake-outbox.jsonl`，**append-only 迁移日志**（同台账纪律：只追加不改行）。
// 每个 delivery 的最新一条记录即其当前态；读取＝按 delivery_id 折叠取最新。崩溃安全靠「追加 + 尾行
// 截断容忍」（readJsonl 既有语义）——不需要原子替换，也不需要回滚已写行。
//
// 状态机（方案卷 §五·RLY-01 步骤 2/3/4）：
//   prepared ──task.created 落盘──▶ pending ──宿主投递成功──▶ attempted ──claim/终态/取消──▶ acked
//   prepared 无对应 task.created（崩在两步之间）──启动对账──▶ dropped（丢弃，事件未落＝单不存在）
//   有 task.created 但 outbox 缺失/仍 prepared ──启动对账──▶ pending（重建，**不回滚已落事件**）
//
// 【2026-12-08 实弹 P1 修订（t-0469）：回填把僵尸单当待投】outbox 首版的对账只问「台账有没有这张单
// 的 task.created」，不问「这张单是不是早就终态了」。启动对账于是把 t-0072 起**全部历史定向单**回填成
// pending（257 条里 160 条 pending，其中 156 条指向已终态任务）——值守器逐条投递，桌面被反复拉起
// （mimo 21 条／codex 76 条／oc 20 条；codex t-0273 已见 attempts=1，mimo t-0389~0395 在 27min 退避
// 循环里＝反复唤醒）。根因：**崩溃恢复语义只需要近窗活单**，回填却把整个历史当成「待补投」。
// 三面修法（本文件＋bus.ts＋wake-core.mjs 各一半）：
//   ① 回填面终态对账：终态单（completed/failed/cancelled/expired）绝不回填；活单也只回填近窗
//      （BACKFILL_WINDOW_MS＝48h）——崩溃恢复语义本就只需要近窗；
//   ② 既有条目指向终态任务 → 就地结清（acked），不再投；
//   ③ 运行期兜底 sweepOutboxTerminal：scan 每轮扫一遍，终态即结清（回填漏网／ack 漏点都不再累积）。
//
// 纪律（方案卷原文）：
//   · outbox 是**补强非替换**——现有四层防重（settled／busyHold／pending 退避／清口）语义一律不动；
//   · 宿主投递成功只写 attempted，**不断言「已读」**（宿主无回执是硬约束，别把假设写进状态机）；
//   · outbox 损坏时 fail-safe 告警，不静默清空（坏行跳过 + problems 上报，绝不 rm 文件）；
//   · 回滚开关 `wake_outbox_enabled:false` → 全链路不写不读，回尾窗模式。
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { readJsonl, appendJsonlLine } from "../store.js";

/** outbox 文件名（相对 `<ws>/.agent-bus/`）——方案卷 §五·RLY-01 步骤 5 定名。 */
export const WAKE_OUTBOX_FILE = "wake-outbox.jsonl";

export type WakeOutboxState = "prepared" | "pending" | "attempted" | "acked" | "dropped";

/** 台账终态集（四态）——回填／对账／扫描三面共用的唯一判据源，别在各处另立字符串比较。 */
export const TERMINAL_TASK_STATUS: ReadonlySet<string> = new Set(["completed", "failed", "cancelled", "expired"]);

/** 回填窗（毫秒）：启动对账只回填「created 在近窗内的活单」。
 *  **为什么必须有窗**：崩溃恢复要救的是「宕机这几小时里漏掉的投递」，不是「三周前的全部历史」。
 *  无窗回填＝把整个项目史当成待补投（t-0469 实锚：11 月老单 156 条被回填成 pending）。
 *  48h 取「足够覆盖任何一次停机＋留一倍余量」，且远小于任务 TTL（86400s）的两倍——越过窗还活着的单
 *  本身就该由池/催办面处置，不该复活一次投递。 */
export const BACKFILL_WINDOW_MS = 48 * 3600_000;

/** 一条投递记录（方案卷 §五·RLY-01 步骤 1 的 schema，逐字段落名）。 */
export interface WakeOutboxEntry {
  delivery_id: string;
  task_id: string;
  target_agent: string;
  workspace_key: string;
  created_seq: number;
  state: WakeOutboxState;
  attempts: number;
  next_retry_at: number | null;
  /** 记录写入时刻（审计用；不是判据） */
  ts: string;
}

/** outbox 绝对路径（`<wsRoot>/.agent-bus/wake-outbox.jsonl`）。 */
export function outboxPath(wsRoot: string): string {
  return path.join(wsRoot, ".agent-bus", WAKE_OUTBOX_FILE);
}

/** delivery_id 生成：确定性（同 task 同 target → 同 id）。确定性是「重投不产生重复副作用」的判据
 *  基础——随机 id 会让同一投递在日志里变成两个 delivery，去重面直接失效。
 *
 *  **为什么 seq 不进公式**：seq 由 emit 在事件落盘那一刻才分配，而 prepared 记录必须先于事件写入
 *  （三段式第 1 段）。若 id 含 seq，prepared 用的 seq 与 pending 用的 seq 必然不同 → 同一次投递
 *  在日志里裂成两个 delivery，prepared 那条永远等不到升级、启动对账会把它当幽灵丢弃。task_id 本身
 *  全局唯一，加 target 已足够区分；created_seq 仍作**审计字段**随行（不进 id）。 */
export function deliveryIdOf(taskId: string, targetAgent: string): string {
  return `d-${taskId}-${crypto.createHash("sha256").update(`${taskId}|${targetAgent}`).digest("hex").slice(0, 8)}`;
}

/** 追加一条记录（append-only；不 fsync——与台账同口径，靠尾行截断容忍兜底）。 */
export function appendOutbox(wsRoot: string, entry: WakeOutboxEntry): void {
  appendJsonlLine(outboxPath(wsRoot), entry);
}

export interface OutboxReadResult {
  /** 折叠后的当前态（delivery_id → 最新记录） */
  entries: Map<string, WakeOutboxEntry>;
  /** fail-safe 诊断：坏行/字段缺失/截断尾——**上报不清空** */
  problems: string[];
}

/** 读 outbox 并折叠到每 delivery 最新态。文件不存在＝空（常态，非错误）。
 *  损坏一律走 problems 上报（fail-safe 告警，绝不静默清空——方案卷验收门）。 */
export function readOutbox(wsRoot: string): OutboxReadResult {
  const file = outboxPath(wsRoot);
  const problems: string[] = [];
  const entries = new Map<string, WakeOutboxEntry>();
  if (!fs.existsSync(file)) return { entries, problems };
  const res = readJsonl<WakeOutboxEntry>(file);
  if (res.truncatedTail) problems.push(`${WAKE_OUTBOX_FILE} 末尾截断/中途损坏行已跳过（未清空）`);
  for (const row of res.rows) {
    if (row === null || typeof row !== "object") { problems.push("非对象行已跳过"); continue; }
    if (typeof row.delivery_id !== "string" || row.delivery_id === "") { problems.push("缺 delivery_id 的行已跳过"); continue; }
    if (typeof row.task_id !== "string" || row.task_id === "") { problems.push(`delivery ${row.delivery_id} 缺 task_id 已跳过`); continue; }
    if (typeof row.state !== "string") { problems.push(`delivery ${row.delivery_id} 缺 state 已跳过`); continue; }
    entries.set(row.delivery_id, row);
  }
  return { entries, problems };
}

/** 未结清（pending／attempted）且指向本席本工作区的投递——值守器的持久投递面。
 *  acked／dropped 一律不出（已结清）；prepared 也不出（事件未落＝单还不存在，投了也是白投）。 */
export function outboxPendingFor(wsRoot: string, agent: string, workspaceKey: string): { taskIds: string[]; problems: string[] } {
  const { entries, problems } = readOutbox(wsRoot);
  const ids: string[] = [];
  for (const e of entries.values()) {
    if (e.state !== "pending" && e.state !== "attempted") continue;
    if (e.target_agent !== agent) continue;
    if (e.workspace_key !== workspaceKey) continue;
    if (!ids.includes(e.task_id)) ids.push(e.task_id);
  }
  return { taskIds: ids, problems };
}

/** 结清：把该 task 名下所有未结清投递标 acked（claim／终态／取消三入口共用）。
 *  返回实际结清的条数（0＝本 task 无 outbox 记录，属正常——outbox 是补强面，老单可以没有）。 */
export function ackOutboxForTask(wsRoot: string, taskId: string, nowIso: string): number {
  const { entries } = readOutbox(wsRoot);
  let n = 0;
  for (const e of entries.values()) {
    if (e.task_id !== taskId) continue;
    if (e.state === "acked" || e.state === "dropped") continue;
    appendOutbox(wsRoot, { ...e, state: "acked", ts: nowIso });
    n += 1;
  }
  return n;
}

/** 宿主投递成功后记一次 attempted（**不断言已读**）。attempts 递增 + 指数退避 next_retry_at。
 *  退避与值守器 pendingReplayGate 同量级（3→9→27min 封顶 30min）——outbox 不另立一套节奏。 */
export function markAttempted(wsRoot: string, deliveryId: string, nowMs: number, nowIso: string): void {
  const { entries } = readOutbox(wsRoot);
  const e = entries.get(deliveryId);
  if (e === undefined) return;
  if (e.state === "acked" || e.state === "dropped") return;
  const attempts = (Number.isFinite(e.attempts) ? e.attempts : 0) + 1;
  const gapMs = Math.min(3 * 60_000 * 3 ** Math.max(0, attempts - 1), 30 * 60_000);
  appendOutbox(wsRoot, { ...e, state: "attempted", attempts, next_retry_at: nowMs + gapMs, ts: nowIso });
}

export type OutboxDisposition = "keep" | "drop" | "ack_terminal" | "ack_stale" | "orphan";

export interface OutboxReconcileResult {
  /** 重建为 pending 的 task_id（有 task.created 但 outbox 缺失/仍 prepared，且是近窗活单） */
  rebuilt: string[];
  /** 丢弃的 delivery_id（prepared 但无对应 task.created） */
  dropped: string[];
  /** 就地结清为 acked 的 task_id（t-0469：指向终态任务／已越回填窗的活单——投了是打扰） */
  ackedTerminal: string[];
  /** 越回填窗而未被回填／被结清的 task_id（审计价值） */
  skippedStale: string[];
  problems: string[];
}

/** 台账侧事实（调用方从 ctx.tasks 投影）：只取判据需要的字段——**不传整个 Task**，
 *  避免本模块反向依赖 store 的任务形状。 */
export interface LedgerFactOf {
  status: string;
  targetAgent: string;
  createdSeq: number;
  /** created_at 的 epoch ms（解析不出来＝NaN，按下界护栏放行回填，宁补投不丢单） */
  createdMs: number;
}

/** 单笔投递该被怎么处置（**唯一判据源**——对账与运行期 sweep 共用，别在两处各写一套 if）。 */
export function dispositionOf(
  state: WakeOutboxState,
  fact: LedgerFactOf | undefined,
  nowMs: number,
): OutboxDisposition {
  if (state === "acked" || state === "dropped") return "keep"; // 已结清：不再动
  if (fact === undefined) {
    // 台账查无此单：prepared＝崩在两步之间（事件未落，单不存在）→ 丢；已投过的保留待人工核
    return state === "prepared" ? "drop" : "orphan";
  }
  if (TERMINAL_TASK_STATUS.has(fact.status)) return "ack_terminal"; // ★终态总闸（t-0469 病灶本体）
  if (Number.isFinite(fact.createdMs) && nowMs - fact.createdMs > BACKFILL_WINDOW_MS) return "ack_stale";
  return "keep";
}

/** 启动对账（方案卷 §五·RLY-01 步骤 3）：**不回滚已落事件**，只把 outbox 态修到与台账一致。
 *
 *  【t-0469 实弹 P1 修】首版只问「台账有没有 task.created」，于是把整个历史回填成 pending
 *  （257 条里 160 条 pending，156 条指向已终态任务）。现判据统一走 dispositionOf：
 *  · 台账查无此单＋prepared → dropped（崩在两步之间，单不存在）
 *  · 指向**终态**任务 → acked（单早已结束，投了是僵尸唤醒）
 *  · 活单但 created 早于回填窗 → acked（越过窗还活着的归池/催办面，启动时不复活投递）
 *  · 近窗活单且 outbox 缺失/仍 prepared → pending（补建/补升）
 *
 *  `nowMs` 是回填窗判据基准，**显式传入**（不取 Date.now 隐式值——重启复现与测试要可控）。 */
export function reconcileOutbox(
  wsRoot: string,
  workspaceKey: string,
  ledgerFacts: Map<string, LedgerFactOf>,
  nowIso: string,
  nowMs: number,
): OutboxReconcileResult {
  // 护栏：nowMs 缺省会让回填窗判据恒假（NaN 比较）＝窗静默失效，而测试照样绿——正是本单要治的
  // 「门是绿的但抓不到」。宁抛不静默降级。
  if (!Number.isFinite(nowMs)) throw new Error("reconcileOutbox: nowMs 必须是有限数值（回填窗判据基准，缺省＝窗静默失效）");
  const { entries, problems } = readOutbox(wsRoot);
  const rebuilt: string[] = [];
  const dropped: string[] = [];
  const ackedTerminal: string[] = [];
  const skippedStale: string[] = [];
  const covered = new Set<string>();

  for (const e of entries.values()) {
    covered.add(e.task_id);
    const d = dispositionOf(e.state, ledgerFacts.get(e.task_id), nowMs);
    if (d === "keep") {
      if (e.state === "prepared") {
        // 事件已落、态未升 → 补升 pending（不回滚事件）
        appendOutbox(wsRoot, { ...e, state: "pending", ts: nowIso });
        rebuilt.push(e.task_id);
      }
      continue;
    }
    if (d === "drop") {
      appendOutbox(wsRoot, { ...e, state: "dropped", ts: nowIso });
      dropped.push(e.delivery_id);
      continue;
    }
    if (d === "orphan") {
      problems.push(`投递 ${e.delivery_id}（task ${e.task_id}）在台账查无此单，保留原态待人工核`);
      continue;
    }
    // ack_terminal / ack_stale：就地结清，不再投
    appendOutbox(wsRoot, { ...e, state: "acked", ts: nowIso });
    if (d === "ack_terminal") ackedTerminal.push(e.task_id);
    else skippedStale.push(e.task_id);
  }

  // 台账有 task.created 但 outbox 完全没有 → 补建 pending（outbox 上线前的存量单也走这条）
  // ★ t-0469：必须过同一 disposition 闸——**这正是 156 条僵尸被回填的那条路径**。
  for (const [taskId, fact] of ledgerFacts) {
    if (covered.has(taskId)) continue;
    const d = dispositionOf("pending", fact, nowMs); // 视作「待建 pending」探测该单值不值得投
    if (d === "ack_terminal") { ackedTerminal.push(taskId); continue; }
    if (d === "ack_stale") { skippedStale.push(taskId); continue; }
    if (d !== "keep") continue; // orphan/drop 在补建路径不适用（台账有 fact，必非 undefined）

    appendOutbox(wsRoot, {
      delivery_id: deliveryIdOf(taskId, fact.targetAgent),
      task_id: taskId,
      target_agent: fact.targetAgent,
      workspace_key: workspaceKey,
      created_seq: fact.createdSeq,
      state: "pending",
      attempts: 0,
      next_retry_at: null,
      ts: nowIso,
    });
    rebuilt.push(taskId);
  }
  return { rebuilt, dropped, ackedTerminal, skippedStale, problems };
}

export interface OutboxSweepResult {
  /** 就地结清为 acked 的 delivery_id（终态单） */
  acked: string[];
  problems: string[];
}

/** 运行期终态兜底（t-0469 ③）：把指向**终态任务**的未结清投递就地结清。
 *
 *  与 reconcileOutbox 的分工：对账管「启动时把历史修对」，本函数管「运行期不再累积」——
 *  claim/终态/取消三个 ack 入口若有漏点（例如有人直接改 state.json、或 ack 写盘失败），
 *  未结清条目会一直挂在投递面上被反复投递。scan 每轮扫一遍即自愈，代价是 O(outbox 条目数)。
 *  `tasksById` 传 ctx.tasks（已含活单与终态 stub，replay 后即为全量）。 */
export function sweepOutboxTerminal(
  wsRoot: string,
  tasksById: Map<string, { status: string }>,
  nowIso: string,
  nowMs: number,
): OutboxSweepResult {
  if (!Number.isFinite(nowMs)) throw new Error("sweepOutboxTerminal: nowMs 必须是有限数值");
  const { entries, problems } = readOutbox(wsRoot);
  const acked: string[] = [];
  for (const e of entries.values()) {
    if (e.state === "acked" || e.state === "dropped" || e.state === "prepared") continue;
    const t = tasksById.get(e.task_id);
    if (t === undefined) continue; // 台账无此单：不擅自结清（宁留告警面，交 reconcile 处置）
    // createdMs 传 NaN：运行期 sweep **只**管终态（回填窗是老单的启动期判据，不是运行期职责——
        // 活单活得久由池/催办面处置，不该在 scan 里每轮被扫掉）
    if (dispositionOf(e.state, { status: t.status, targetAgent: e.target_agent, createdSeq: e.created_seq, createdMs: NaN }, nowMs) !== "ack_terminal") continue;
    appendOutbox(wsRoot, { ...e, state: "acked", ts: nowIso });
    acked.push(e.delivery_id);
  }
  return { acked, problems };
}
