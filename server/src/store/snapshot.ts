// store/snapshot.ts — 状态快照 state.json（temp+rename+fsync；每 200 事件或 60s）＋终态 stub
//
// HX-04 崩点三（t-0483 返工）：快照必须自带**覆盖水位** covered_seq——否则「已索引封段里、快照之后
// 的那批事件」在重启时既不在快照里（快照更旧）、也不在重放面里（封段已索引故不进 recoveredFiles）
// → 任务态静默丢失（实测一次丢 49 条）。写侧在此记水位，读侧 EventStream.replay 按水位定界扩面。
//
// 迁自 store.ts 同段（2026-12-04，t-0443 块3；立项卷 §二 snapshot/重放域）。
// **逐字搬迁，零逻辑变更**：终态九字段 stub、只动序列化视图不动内存对象的铁律一律原样。
// 出口面经 store.ts 原样 re-export（SnapshotStore）；isTerminalStatus/stubOf 保持模块私有（同前）。
import path from "node:path";
import { DEFAULTS, readJson, SCHEMA_VERSION, writeJsonAtomic } from "./base.js";
import type { Task, TaskStatus } from "../store.js";

// ---------------------------------------------------------------------------
// 状态快照 state.json（temp+rename+fsync；节奏「每 200 事件或 60s」）
// ---------------------------------------------------------------------------

export class SnapshotStore {
  private lastWrittenAt = 0;
  private eventsSince = 0;
  readonly file: string;
  /** 初始快照（供重放前的底座；「快照 + 活跃段重放」＝完整状态） */
  tasks: Task[] = [];
  /**
   * 本快照覆盖到的事件 seq 水位（HX-04 崩点三）：写快照那一刻的全局 seq。
   * 语义＝「seq ≤ 本值的事件，其效果已全部体现在 tasks 里」。重放据此定界：
   * 只需补 seq > 本值的封段，旧段一律不重放（避免旧段覆盖新快照——applyEventToTasks
   * 对 task.created 是整条重建，重放更早的 created 会把新状态打回 ready）。
   * 旧快照无此字段＝0＝「不知道覆盖到哪」→ 按全量非归档段重放（安全侧：事件流是权威，
   * 顺序重放后终态与事件流一致，只是慢一拍）。
   */
  coveredSeq = 0;

  /** 取当前全局 seq 的回调（由装配方注入；store 层不反向依赖 bus 层） */
  constructor(
    workspaceRoot: string,
    private seqOf: () => number = () => 0,
  ) {
    this.file = path.join(workspaceRoot, ".agent-bus", "state.json");
    const saved = readJson<{ schema_version: number; tasks: Task[]; covered_seq?: number }>(this.file);
    if (saved && Array.isArray(saved.tasks)) this.tasks = saved.tasks;
    if (saved && typeof saved.covered_seq === "number" && Number.isFinite(saved.covered_seq)) this.coveredSeq = saved.covered_seq;
  }

  markEvent(): void {
    this.eventsSince += 1;
  }

  /** 每 200 事件或 60s 落盘（轮转后由 onRotated 强制） */
  maybeWrite(allTasks: Task[], now: number, force = false): boolean {
    const due = force || this.eventsSince >= DEFAULTS.snapshotEveryEvents || now - this.lastWrittenAt >= DEFAULTS.snapshotEveryMs;
    if (!due) return false;
    this.write(allTasks, now);
    return true;
  }

  write(allTasks: Task[], now: number): void {
    // 终态 stub 化（state GC 批 v2 §1.2，左相 t-0130/御史 t-0131 双源定稿）：**只动序列化视图，
    // 内存对象永不剪裁**（御 R3——原地剪裁活引用会让运行中 toPublicTask 读缺字段）。
    // 终态任务九字段 stub（比全量 16 字段省约 85%；真相源＝台账 events.jsonl，面板不经本快照）：
    //   · depth——跨段老任务作 parent_id 时防 NaN 静默绕过 hop 限（左相 R2 实弹）
    //   · owner_history/artifacts 空数组——opClaim 委派闸/checkLeaseForWrite 字段读双保险（御 R1 P0）
    //   · last_activity_ms——终态时刻的真实载体（terminal_at 字段全仓不存在，两源同判幻觉字段）
    const tasks = allTasks.map((t) => (isTerminalStatus(t.status) ? stubOf(t) : t));
    // covered_seq：**先取水位再序列化落盘**。取到的是「此刻已 emit 完毕的事件」上界——
    // 调用点都在事件落盘之后（onRotated／maybeWrite／close），故 seq 已推进到位。
    this.coveredSeq = this.seqOf();
    writeJsonAtomic(this.file, { schema_version: SCHEMA_VERSION, generated_at: new Date(now).toISOString(), covered_seq: this.coveredSeq, tasks });
    this.eventsSince = 0;
    this.lastWrittenAt = now;
  }
}

/** 终态判定（store 层自有——不引 bus 层，store 不反向依赖） */
function isTerminalStatus(status: TaskStatus): boolean {
  return status === "completed" || status === "failed" || status === "cancelled" || status === "expired";
}

/** 终态任务 stub（state GC 批 v2 §1.1）：九字段＝全部被读字段的覆盖集；详情查台账。 */
function stubOf(t: Task): Task {
  return {
    task_id: t.task_id,
    status: t.status,
    last_activity_ms: t.last_activity_ms,
    delegator: t.delegator,
    delegatee: t.delegatee,
    depth: t.depth,
    workspace_root: t.workspace_root,
    owner_history: [],
    artifacts: [],
    // 批 1（v4 §3.3.6／⑳）：链字段必须活过终态 stub——chain_stalled 是末级告警的持久面，
    // chain 是急停级联认链（3.7）与链单上限（3.3.9）的判据；丢了＝重启后链单退化成普通单。
    ...(t.chain !== undefined ? { chain: t.chain } : {}),
    ...(t.chain_via !== undefined ? { chain_via: t.chain_via } : {}),
    ...(t.chain_stalled === true ? { chain_stalled: true } : {}),
    ...(t.nudge === true ? { nudge: true } : {}), // 批 1b：催办单标记活过 stub（过期回收后审计面仍可辨 nudge 单）
    ...(t.lease_notice === true ? { lease_notice: true } : {}), // #2 分账标记活过 stub（同上理由，t-0391 P1-1 绑定件）
    ...(t.last_holder_sid !== undefined ? { last_holder_sid: t.last_holder_sid } : {}), // 修红单 t-0205：断租催办受方真据活过 stub（终态后审计面可查原持有会话）
    // 以下为 Task 接口必填的占位（终态后无写路径、无读取消费方——见拟案 v2 §2.2 消费方表）
    intent: "",
    created_at: t.created_at,
    ttl: t.ttl,
    lease_epoch: t.lease_epoch,
    schema_version: t.schema_version,
  } as unknown as Task;
}
