// store.ts — JSONL 追加、快照、重放去重、截断行容忍、全局 seq、分段轮转 / 台账 / watermark（§3.8）
// 铁律（S-c）：事件流与台账 append 不 fsync；仅 state.json / seq.json / segments.json temp+rename 时 fsync。
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { gzip, gunzip } from "node:zlib";
import { promisify } from "node:util";

const gzipP = promisify(gzip) as (b: Buffer) => Promise<Buffer>;
const gunzipP = promisify(gunzip) as (b: Buffer) => Promise<Buffer>;

export const SCHEMA_VERSION = 1;

/** §8 已确认默认值 */
export const DEFAULTS = {
  port: 17341,
  leaseTtlMs: 600_000, // D1 600s
  scanIntervalMs: 30_000, // 30s 扫描
  taskIdleTtlMs: 3_600_000, // A10 空闲 TTL 3600s
  onlineWindowMs: 600_000, // 在线判定 last_seen < 600s（与 lease TTL 数值独立）
  bridgeStaleWindowMs: 600_000, // 桥心跳停跳判定窗：bridge_seen_at 停 600s＝桥死高置信（桥 tick 为分钟级，连 miss 十个周期；与 onlineWindowMs 数值同但语义独立——桥存活≠会接单，两窗可分别调）
  maxHops: 4,
  maxConcurrentDelegations: 8, // per delegator
  segmentSizeEvents: 50_000, // 50k 事件/段
  activeSegments: 2, // 当前段 + 上一段
  bootstrapRecentEvents: 20, // since=0 → 最近 20 条
  incrementalLimit: 50, // 增量上限 50 条
  payloadExternalThresholdBytes: 512, // payload 超阈值外置
  snapshotEveryEvents: 200, // 快照节奏：每 200 事件或 60s
  snapshotEveryMs: 60_000,
  hooksLogMaxBytes: 10 * 1024 * 1024, // 10 MB × 3
  hooksLogKeep: 3,
  reasonTruncateBytes: 200, // A11-b 台账 reason 截断
  summaryTruncateBytes: 80, // A11 台账 summary 截断
  recentEventsInDT: 3, // DT recent_events ≤3
  delegatedUpdatesCap: 30, // token P0（2026-11-22 常政「都开始完成」批）：DT delegated_updates ≤30 条（取最新，超出 truncated 标记总数）——长期运行代理的终态行无界增长是 digest 最大失血点
  unclaimedAlarmMs: 600_000, // 停滞告警①（清账批「都开始完成」#3）：名下 ready 定向单超 10 分钟无人认领——三唤醒通道（值守/面板/桥）全哑才走得到这， DT stall_warnings 提示查链
  // 批 0（自主链拟案 v4 §3.2／t-0195）：裁决发现项上限——8 条×120 字是入参契约的硬边界，
  // 落 DEFAULTS 单一来源（tools.ts zod 与 opComplete 服务端复核都读它，防两处漂移）。
  verdictFindingsMax: 8,
  verdictFindingTextMax: 120,
  // 批 1（自主链 v4 §3.3.5／§3.3.9）：链单上限＝同 root 在飞接续单 ≤8（沿用并发上限值）；
  // to_sid 时限降级阈值 5 分钟（与催办同阈值、可配 config.chain_to_sid_timeout_ms）。
  chainMaxLinks: 8,
  chainToSidTimeoutMs: 300_000,
  // 批 1b（自主链 v4 §3.6）：催办阈值——建单/断租后 5 分钟无人接手即催（可配 config.chain_nudge_timeout_ms，
  // 与 to_sid 时限同 5 分钟）；催办间隔下限 3 分钟（可配 config.chain_nudge_interval_ms）；每单最多 2 次。
  chainNudgeTimeoutMs: 300_000,
  chainNudgeIntervalMs: 180_000,
  chainNudgeMaxPerTask: 2, // 每单最多 2 次催办（v4 §3.6），第 3 次不建——之后交给 A10 回收
  // 修红单 t-0205（P2-2）：催办单自身 TTL＝15 分钟，**显著小于源单 A10 TTL（1h）**——旧值 1h 恒
  // 先于源单被回收＋「每源单 1 张在飞」占满名额 ⇒ chainNudgeMaxPerTask:2 实测退化为恒 1 次
  // （t-0204 检单 §三 P2-2 定谳）。15min＜间隔闸 3min 之上有充足的「撤销→再催」窗口，第 2 次催办
  // 在自然时间轴上可达；催办单短命也符合「催办是瞬时提醒不是任务」的语义。
  nudgeTtlMs: 900_000,
  // 甲案定向催办面（IDE 关闭检测批·2026-12-03 常政御批「批准」承左相 t-0421 他案一）：①c 从链单
  // 扩到**定向单**——建单 30 分钟无人认领即催（催办/撤销/忙席顺延/预算全套复用；阈值取 372 单认领
  // 滞后 p95=11min 之外的 30min、离 A10 回收 60min 留 30min 救援窗——左相 t-0421 量化；可配
  // config.directed_nudge_timeout_ms）；每受方同时在飞定向催办 ≤2（防洪水闸——非链定向单占比
  // 384/403，扩面后无上限＝受方被催办淹没）。
  directedNudgeTimeoutMs: 1_800_000,
  directedNudgeMaxInflightPerSeat: 2,
  chainAcceptanceMax: 3, // bus_delegate acceptance 条数上限（§3.2：「≤3 条、条条可检」）
  leaseExpireWarnMs: 600_000, // 停滞告警②：名下租约剩余 <10 分钟到期——长活断租即停摆（t-0158/t-0163 断租实弹），提示 progress 续约或重领 lease_ms=3600
  payloadGcAgeMs: 7 * 86_400_000, // 外置 payload GC（2026-11-23 常政裁定「终态 7 天 GC」）：外置 payload 文件 mtime 超 7 天即清（payload 写入后不再更新，mtime=写入时刻；7 天外的重放/补账面可接受丢失——审计主面在台账行与 artifacts）
} as const;

// ---------------------------------------------------------------------------
// 基础文件原语
// ---------------------------------------------------------------------------

export function readJson<T>(file: string): T | null {
  try {
    // BOM 剥离（t-0054 §四 参议真机踩坑）：PowerShell 5.1 `Set-Content -Encoding UTF8` 写 BOM，
    // 裸 JSON.parse 抛错被 catch 吞掉→整份配置静默回落默认值（config.json 被忽略＝撞默认端口）
    const text = fs.readFileSync(file, "utf8").replace(/^\uFEFF/, "");
    return JSON.parse(text) as T;
  } catch {
    return null;
  }
}

/** temp + rename 原子替换 + fsync（S-c：元数据必须 fsync） */
export function writeJsonAtomic(file: string, obj: unknown): void {
  const dir = path.dirname(file);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = `${file}.tmp-${process.pid}-${crypto.randomBytes(3).toString("hex")}`;
  const fd = fs.openSync(tmp, "w");
  try {
    fs.writeSync(fd, JSON.stringify(obj), 0, "utf8");
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  fs.renameSync(tmp, file);
}

/** JSONL append —— 不 fsync（S-c：实测 fsync 慢 420 倍，靠 page cache + 截断行容忍兜底） */
export function appendJsonlLine(file: string, obj: unknown): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.appendFileSync(file, JSON.stringify(obj) + "\n", "utf8");
}

export interface JsonlReadResult<T> {
  rows: T[];
  truncatedTail: boolean; // 末尾不完整行被截断容忍
}

/** JSONL 读取：容忍并丢弃末尾不完整行（§7.2 崩溃恢复） */
export function readJsonl<T>(file: string, opts?: { gzip?: boolean }): JsonlReadResult<T> {
  const out: JsonlReadResult<T> = { rows: [], truncatedTail: false };
  let raw: Buffer;
  try {
    raw = opts?.gzip
      ? gunzipP === undefined
        ? Buffer.alloc(0)
        : fs.readFileSync(file) // gzip 读取走异步入口 readJsonlGz
      : fs.readFileSync(file);
  } catch {
    return out; // 文件不存在 = 空
  }
  const text = raw.toString("utf8");
  if (text.length === 0) return out;
  const lines = text.split("\n");
  const last = lines[lines.length - 1] ?? "";
  if (last !== "") out.truncatedTail = true; // 无换行结尾 → 截断行，丢弃
  const body = out.truncatedTail ? lines.slice(0, -1) : lines.slice(0, -1); // 末元素恒为空串
  for (const line of body) {
    if (line === "") continue;
    try {
      out.rows.push(JSON.parse(line) as T);
    } catch {
      out.truncatedTail = true; // 中途损坏行：跳过并标记
    }
  }
  return out;
}

export async function readJsonlGz<T>(file: string): Promise<JsonlReadResult<T>> {
  const out: JsonlReadResult<T> = { rows: [], truncatedTail: false };
  let raw: Buffer;
  try {
    raw = await gunzipP(fs.readFileSync(file));
  } catch {
    return out;
  }
  const text = raw.toString("utf8");
  const lines = text.split("\n");
  for (let i = 0; i < lines.length - 1; i++) {
    const line = lines[i];
    if (!line) continue;
    try {
      out.rows.push(JSON.parse(line) as T);
    } catch {
      out.truncatedTail = true;
    }
  }
  return out;
}

export function sha256hex(s: string): string {
  return crypto.createHash("sha256").update(s, "utf8").digest("hex");
}

export function truncateUtf8(s: string, maxBytes: number): string {
  const buf = Buffer.from(s, "utf8");
  if (buf.length <= maxBytes) return s;
  let cut = maxBytes;
  // 不切断多字节字符
  while (cut > 0 && (buf[cut]! & 0xc0) === 0x80) cut--;
  return buf.subarray(0, cut).toString("utf8");
}

// ---------------------------------------------------------------------------
// bus.lock（A7 冷启动互斥）
// ---------------------------------------------------------------------------

export interface BusLockContent {
  pid: number;
  port: number;
  started_at: string; // UTC ISO Z
  schema_version: number;
}

export function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
}

/**
 * A7：绑端口前先取锁。持锁者为活进程 → 拒绝（返回 {ok:false, reason:"held"}）；
 * 死进程 → 覆盖陈旧锁；锁空闲 → 创建。O_EXCL 抢占。
 */
export function acquireBusLock(lockFile: string, content: BusLockContent): { ok: boolean; reason?: string; existing?: BusLockContent } {
  fs.mkdirSync(path.dirname(lockFile), { recursive: true });
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const fd = fs.openSync(lockFile, "wx"); // O_EXCL
      try {
        fs.writeSync(fd, JSON.stringify(content, null, 1), 0, "utf8");
      } finally {
        fs.closeSync(fd);
      }
      return { ok: true };
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
      const existing = readJson<BusLockContent>(lockFile);
      if (existing && existing.pid && processAlive(existing.pid)) {
        return { ok: false, reason: "held", existing };
      }
      // 陈旧锁：删除后重试一次
      try {
        fs.unlinkSync(lockFile);
      } catch {
        /* 另一进程可能已抢先 */
      }
    }
  }
  return { ok: false, reason: "contention" };
}

export function releaseBusLock(lockFile: string, pid: number): void {
  const cur = readJson<BusLockContent>(lockFile);
  if (cur && cur.pid === pid) fs.unlinkSync(lockFile);
}

// ---------------------------------------------------------------------------
// 事件与任务类型（§3.2 / §3.6）
// ---------------------------------------------------------------------------

export const EVENT_KINDS = [
  "bus.started",
  "agent.joined",
  "task.created",
  "task.claimed",
  "task.progress",
  "task.blocked",
  "task.lease_expired",
  "task.chain_redirect", // 批 1（自主链 v4 §3.3.5）：to_sid 时限降级/末级 chain_stalled 标记的留痕行（agent_id=system）
  "task.completed",
  "task.failed",
  "task.cancelled",
  "task.expired",
  "project.activated", // 项目本位 v1.1 批⑤（堂议 t-0114 戊前置项）：点卯/激活留痕——面板 G-idle 折叠展开有据（keyuser 2026-11-19 实测激活无痕致面板不更新）
  // 清账批（t-0265 #18）：挂印（bus_checkout）审计留痕——occupancy 变更此前无事件可查
  // （t-0142 时代挂账：点卯有 project.activated、挂印什么都没有，台账只能从 duty.json 现值反推
  //  「谁什么时候离席」）。与 project.activated 对称：一进一出都落行，否则「活性」只有半条链。
  "duty.released",
] as const;
export type EventKind = (typeof EVENT_KINDS)[number];

export const TERMINAL_KINDS: ReadonlySet<string> = new Set(["task.completed", "task.failed", "task.cancelled", "task.expired"]);
export const TASK_TERMINAL_STATUSES = ["completed", "failed", "cancelled", "expired"] as const;
export type TaskStatus = "ready" | "claimed" | "working" | "blocked" | "completed" | "failed" | "cancelled" | "expired";
export type TerminalStatus = (typeof TASK_TERMINAL_STATUSES)[number];

export interface BusEvent {
  event_id: string;
  seq: number; // 全局单调（A8）
  ts: string; // UTC ISO Z
  agent_id: string;
  ide?: string;
  model?: string; // clientInfo 自报，best-effort，仅展示
  run_id?: string;
  task_id?: string;
  workspace_root: string; // 原拼写
  kind: EventKind;
  payload?: Record<string, unknown>;
  payload_ref?: string; // payload > 512B 时外置 .agent-bus/events/<event_id>.json
  /**
   * 会话维度（点卯制 P2，提案 §5.3）：调用时带的活跃当值 tag（自述非认证，仅审计）。
   * 可选字段且**不升 SCHEMA_VERSION**（参议 §4 定案：纯加字段，旧行缺字段＝旧语义）；
   * 未带 as_tag 的事件**不写此字段**（序列化与旧格式逐字节一致，兼容面最小）。
   */
  session_tag?: string;
  /**
   * 会话身份真据（t-0157 批「开始」2026-11-22）：opDelegate 落行的调用方会话 id（sessionOfTag
   * 反查 duty/pool 占用）。可选字段**不升 SCHEMA_VERSION**（同 session_tag 参议 §4 定案）；
   * 未解析到（多 tag 歧义未传 as_tag 等）不写此字段。桥 seat 标注与会话级路由（P-s3）的真据面。
   */
  session_id?: string;
  /**
   * 链主身份（批 1·v4 §3.3.2）：**顶层字段**，与 session_tag/session_id 同级。总线代建的接续单
   * created 行 agent_id=system，delegator 真据只能放顶层——重放取顶层优先、payload.owner 兜底、
   * 行 agent_id 最后（旧行不变）。放顶层的另一原因：payload 会外置，站外置载荷缺失时顶层仍可读
   * （⑳ 载荷外置＋文件缺失＋重启重放后 delegator 仍取顶层 chain_owner）。不升 SCHEMA_VERSION。
   */
  chain_owner?: string;
  /** 链来路（批 1）：created 行顶层 chain_via={from,by,by_sid}（3.3.4 退回目标取行真据）。 */
  chain_via?: ChainVia;
  /** 批 1b（自主链 v4 §3.6）：催办单标记——顶层 nudge:true（与 chain_owner 顶层同理由：payload 会外置）。
   *  催办单**不带 chain/chain_owner**（不继承链豁免、不占 owner 语义）；delegator=system 使 filter.js:37 恒不命中＝无回报候选。 */
  nudge?: boolean;
  /** #2 断租通知单分账标记（左相 t-0391 P1-1，2026-12-01）：顶层 lease_notice:true——与 ①c 链催办
   *  同 nudge 机制面但**分账计数**（①c 两 filter 排除本标记，链单催办 2 次配额不被通知单吃掉）；
   *  顶层携带（payload 会外置）＋applyEventToTasks 重放恢复（缺失＝重启后两单不可区分、分账失效）。 */
  lease_notice?: boolean;
  /** 链字段（批 1）：created 行顶层带全链配置——重放顶层优先、payload 兜底（同 chain_owner 纪律）。 */
  chain?: ChainInfo;
  schema_version: number;
}

/**
 * 外置载荷引用口径（2026-11-23 外审 ①F）：**正斜杠**，与宿主平台无关。
 *
 * 旧码用 `path.join("events", id + ".json")`——Windows 下产出 `events\e123.json`，
 * 台账 145/145 全是反斜杠。引用既是台账永续字段，又是跨语言读面（server TS／面板 JS／
 * 桥 JS／外部脚本／LLM 直接读台账）：每个读方都得自己记得把 \\ 换 /，漏一处就是
 * 「载荷静默不可见」。口径在**写入侧**定死，读侧保留归一（旧形态存量引用必须仍可解析）。
 *
 * 读侧归一统一走 {@link payloadRefToPath}，别再各处手写 replace(/\\/g, "/")。
 */
export function payloadRefOf(eventId: string): string {
  return `events/${eventId}.json`;
}

/**
 * 把台账里的 payload_ref 归一成可 join 的相对路径（**读侧兼容**：`events/e1.json`
 * 与 `events\e1.json` 两种历史形态都认）。写侧一律用 {@link payloadRefOf}。
 */
export function payloadRefToPath(ref: string): string {
  return String(ref).replace(/\\/g, "/");
}

/** 裁决词（批 0·自主链拟案 v4 §3.2）：pass/revise/reject ⇄ 准/需修订/驳。
 *  注意 v4 正文把 pass 的中文写成「显示为准」（v1 沿袭的笔误），实义为「准」——台账 160 条
 *  完成行实测裁决词只有 准/需修订/驳 三值，无「显示为准」用例。落卷时已按实义实现。 */
export type Verdict = "pass" | "revise" | "reject";

/** 发现项（批 0）：level 三级、text ≤120 字、ref 可选指向检单章节。 */
export interface VerdictFinding {
  level: "P0" | "P1" | "P2";
  text: string;
  ref?: string;
}

/** 复核档位（批 1 复用批 0 既有档位枚举，链单继承链主声明）。 */
export type ReviewTier = "L0-self" | "L1-lead" | "L2-second";

/** 链来路（v4 §3.3.4）：接续单 created 行顶层 chain_via——源单、请求方与其会话。
 *  **退回目标取行**的判据就在 by_sid：复核单 R 建返工单时退回 R 的 chain_via.by_sid（＝原执行方）。 */
export interface ChainVia {
  from: string; // 源单 task_id
  by: string; // 请求方 agent_id（完成源单、声明 next 的那一方）
  by_sid?: string; // 请求方会话 id（退回目标真据；无 sid 形态缺省）
}

/** 链字段（v4 §3.3.6）：每张接续单带 chain: { root_id, round, max_rounds }。
 *  批 1 把链配置（复核方、验收判据、链主会话）一并挂在同一对象里——全链一次声明、逐单继承
 *  （reviewer 由链主定，完成方不得自填，3.2／P1-2）。纯加字段不升 SCHEMA_VERSION。 */
export interface ChainInfo {
  root_id: string; // 首单 task_id（多链并行靠它区分）
  round: number; // 返工轮次（3.8：数返工，max_rounds=1＝最多 1 次返工）
  max_rounds: number;
  owner_agent: string; // 链主 agent_id（接续单 delegator 取它——created 行 agent_id=system，§3.3.1）
  reviewer_to: string; // 链主声明的复核方 agent_id（全链继承）
  reviewer_tier?: ReviewTier;
  owner_tag?: string; // 链主当值 tag（接续行 session_tag 记它——回报路由/面板 seat 标注）
  owner_sid?: string; // 链主会话 id（接续行 session_id 记它＝回报直达会话的真据）
  acceptance?: string[]; // 验收判据原文（随单贯穿，§3.2；裁决只对这几条负责）
  stage?: number; // 批 1·to_sid 时限降级进度（0=未降级/1=已降级至链主或 agent 级/2=末级 chain_stalled）
}

export interface Task {
  task_id: string;
  workspace_root: string; // 原拼写
  parent_id?: string;
  depth: number;
  status: TaskStatus;
  intent: string;
  context_ref?: string;
  /** 验收判据原文（§3.2「≤3 条、条条可检」）：2026-12-02 堂议 t-0404 左相挖出修复——此前仅在
   *  auto_next 链单落 chain.acceptance（opDelegate chainCfg 一处），Task 顶层无赋值＝普通单静默
   *  丢弃（不报错不落账）且链单受方公开投影（toPublicTask＝Omit<Task,…>）也看不见。现落 task 面：
   *  普通单与链单都在认领投影即见，链单 chain.acceptance 照旧（spawnChainLink 继承源不动）。
   *  纯加字段不升 SCHEMA_VERSION（参议 §4 定案先例）。 */
  acceptance?: string[];
  delegator: string;
  delegatee: string;
  /** P-s3-c2 补账（2026-11-23）：to=session_id 直达委派时的目标会话 id（真据落账）——
   *  旧码 targetSid 只进 to-self 闸判定、不随任务落账＝台账/面板读作裸 agent_id（池书与右相同体
   *  zc-demo 时读作「派给右相」，t-0172 实弹），投递路由也拿不到会话级锚。无 sid 形状 to 不写
   *  （宁缺毋错，旧行逐字节兼容）。 */
  to_sid?: string;
  lease_owner?: string;
  lease_expires?: number; // epoch ms
  /**
   * 租约 B（lease_ms 批 v2 §二）：认领时定的租约时长 ms——三续约点跟随（bus_status 顺带续约/progress），
   * 防「一拍设足」被下一拍缩回 600s（opClaim/opProgress 实测架空——拆分前 bus.ts:927/:1245，现 bus/ops-task.ts）。claim 重置（新认领＝新租约）；
   * 重放自 claim/progress payload 恢复（守卫式向后兼容：旧事件无键→缺省回落 DEFAULTS.leaseTtlMs）。
   * 终态 stub 不含（终态无续约路径）。
   */
  lease_ms?: number;
  lease_epoch: number;
  /**
   * 当值会话归属（点卯制 P2，提案 §5.3）：claim 时调用方带的活跃当值 tag。
   * **纯展示字段**——不参与 checkLeaseForWrite 判据（硬约束 2 方案 A：as_tag 自述非认证，判据 P2 不动）；
   * 随租约生命周期清空（blocked/终态/过期），重放由 task.claimed 事件行 session_tag 恢复。
   */
  holder_session?: string;
  /** P-s3-b（2026-11-23）：claim 时的占用会话 id（sessionOfTag 反查真据）——同席名双会话冒领闸的比对锚（t-0142 形态收口）。无 as_tag 的 claim 不写（宁缺毋错，旧单护栏维持放行）。 */
  holder_sid?: string;
  active_files: string[]; // 按 epoch 累计（D4），过期/终态/blocked 清空
  result_ref?: string;
  /** 项目本位 v1.1 批④（堂议 t-0114 乙，常政 2026-11-19 御批）：跨项目协调单标记，默认 false＝项目内单。
   *  P-3 拦截判据之一：宰相层可认领 cross_project:true 单，项目内普通单由池席接（章程 v1.8 附录E）。 */
  cross_project?: boolean;
  /** 复核档位标记：非空＝复核单——宰相层在项目内的唯一合法入场券（P0 自锁防范，t-0073/0099/0102 实证）。
   *  bus_delegate 显式传入（opDelegate 透传），缺省＝非复核单。纯加字段不升 SCHEMA_VERSION（参议 §4 定案）。 */
  review_tier?: "L0-self" | "L1-lead" | "L2-second";
  /** 批 0（自主链拟案 v4 §3.5 写法一）：**显式声明**本单完成须交裁决。缺省 false（⑥b 负锚钉死）——
   *  升级前的在途单/旧台账行没有此键，完成时缺 verdict 不得被拒（无历史断点）。纯加字段不升 SCHEMA_VERSION。 */
  verdict_required?: boolean;
  /**
   * 批 1（自主链 v4 §3.3.6）：链字段。非空＝本单是链单（总线代建或链主开的首单）——
   * 认领豁免（3.4）判据就是它；链单上限（3.3.9）与急停级联（3.7）同源。
   */
  chain?: ChainInfo;
  /** 批 1（3.3.4）：本单 created 行的 chain_via（源单/请求方/请求方会话）。退回目标取行真据。 */
  chain_via?: ChainVia;
  /** 批 1（3.3.5）：末级降级标记——无人认领且已无 to_sid（链停滞）。一并进 stubOf（终态回收后仍可见）。 */
  chain_stalled?: boolean;
  /** 批 1b（v4 §3.6）：催办单标记——顶层 nudge:true。催办单**不带 chain/chain_owner**（不继承链豁免、
   *  不占 owner 语义、不进并发/链单闸）；delegator=system 使 filter.js:37 恒不命中＝无回报候选（㉖）。
   *  撤销＝scan 里直接 cancel（task.cancelled 终态行留痕，复用既有 kind 零白名单增量）。 */
  nudge?: boolean;
  /** #2 断租通知单分账标记（左相 t-0391 P1-1）：payload 兜底份（事件顶层为主键——payload 会外置）。 */
  lease_notice?: boolean;
  /** 批 1b 修红单（t-0205·P1-2）：**最后一次租约断点**的会话 id（scan ① 清 holder_sid 前抄存）。
   *  断租催办 §3.6「受方＝原租约持有者会话」的真据——holder_sid 在转 ready 时必被清（展示字段随
   *  租约清空），无本字段则原持有会话不可得（t-0204 检单 §二实测）。claim 重置（新认领＝新断点基线），
   *  blocked/终态不清（历史断点真据）。重放由 task.lease_expired payload.last_holder_sid 恢复。 */
  last_holder_sid?: string;
  /** 批 1b 修红单（t-0205·P2-3）：催办计时基——建单/最新一次断租转 ready 的时刻。**不被 ①b 降级
   *  emit(task.chain_redirect) 刷新**（last_activity_ms 会被 ①b 刷掉挤掉计时＝带 to_sid 链单首次
   *  催办实测延到 18min，t-0204 检单 §三 P2-3）；ready 态每次（re）认领清空＝「建单后未认领」计时
   *  重开；claimed/working 态借它承载租约到期点（断租后未重领计时基）。 */
  nudge_clock_at?: number;
  ttl: number; // 空闲 TTL ms（A10）
  created_at: string;
  last_activity_ms: number; // 最后一次 task.* 事件（A10）
  owner_history: string[]; // 曾持有者（epoch fencing 判「曾是 owner」）
  artifacts: { n: number; kind: string; path: string }[];
  schema_version: number;
}

/** 台账行（§3.8.2，A11） */
export interface LedgerRow {
  seq: number;
  task_id: string;
  workspace_root: string;
  terminal: TerminalStatus;
  delegator: string;
  delegatee: string;
  at: string;
  result_ref?: string; // 仅 completed
  reason?: string; // 仅 failed，截断 200B
  summary?: string; // 仅 completed，首 80B
  /** 批 0（v4 §四⑥「拼装不改真据」）：裁决原值落**顶层字段**，不挤 80B 摘要也不改写——面板/骨架档
   *  机检裁决读这里，摘要只承担展示面（可被总线拼装改写）。旧行无此键＝旧语义。 */
  verdict?: Verdict;
  /** 批 0：发现项原值落顶层（≤8 条×120 字，见 DEFAULTS）。与 verdict 同批、同语义。 */
  findings?: VerdictFinding[];
  /**
   * 会话维度（点卯制 P2，提案 §5.3）：终态操作带的活跃当值 tag（自述，仅审计）。
   * 可选字段且**不升 SCHEMA_VERSION**（同 BusEvent.session_tag：旧行缺字段＝旧语义）。
   */
  session_tag?: string;
  schema_version: number;
}

// ---------------------------------------------------------------------------
// 全局单调 seq（A8）
// ---------------------------------------------------------------------------

export class GlobalSeq {
  private value = 0;
  private taskCounter = 0;
  private dirty = false;
  constructor(private file: string) {
    const saved = readJson<{ seq: number; task_counter?: number }>(file);
    if (saved) {
      this.value = saved.seq ?? 0;
      this.taskCounter = saved.task_counter ?? 0;
    }
  }
  get current(): number {
    return this.value;
  }
  next(): number {
    this.value += 1;
    this.dirty = true;
    return this.value;
  }
  nextTaskId(): string {
    this.taskCounter += 1;
    // L1 t-0175 P1（检单实锚：连续分配第 2 个起不落盘）：+1 必须显式置 dirty——否则 persist()
    // 被 `if (!this.dirty) return` 短路，「分配即落盘」只在构造期首次侥幸成立，opDelegate 的
    // while 跳号连发正是连续分配形态（t-0169 同型可复现）。
    // 附带效应（检单 §2.3 定性正面，勿当冗余「优化」掉）：persist 写整个对象＝每次委派顺带给
    // 事件 seq 打一次 checkpoint，比纯快照节奏更密。
    this.dirty = true;
    this.persist();
    return `t-${String(this.taskCounter).padStart(4, "0")}`;
  }
  /** 快照节奏持久化（恢复取 max(seq.json, 各流最大值)，允许滞后） */
  persist(): void {
    if (!this.dirty) return;
    writeJsonAtomic(this.file, { seq: this.value, task_counter: this.taskCounter, schema_version: SCHEMA_VERSION });
    this.dirty = false;
  }
  /** 恢复期抬底（各工作区流最大值可能大于 seq.json） */
  advanceTo(n: number): void {
    if (n > this.value) {
      this.value = n;
      this.dirty = true;
    }
  }
  /** 恢复期抬底·任务号同口径（历史缺口自愈：seq.json 回退/丢失时按已知任务行抬回，杜绝跨工作区双号） */
  advanceTaskCounter(n: number): void {
    if (n > this.taskCounter) {
      this.taskCounter = n;
      this.dirty = true;
    }
  }
}

// ---------------------------------------------------------------------------
// 分段轮转（§3.8.1，R-3）
// ---------------------------------------------------------------------------

export interface SegmentMeta {
  seg: number;
  min_seq: number;
  max_seq: number;
  file: string; // 相对 .agent-bus/ 的文件名
  archived: boolean;
}

export interface SegmentsIndex {
  schema_version: number;
  next_seg: number;
  segments: SegmentMeta[];
}

/**
 * 每工作区事件流：当前段 `events.jsonl`，已封段 `events-<seg>.jsonl`，归档 `archive/<seg>.jsonl.gz`。
 * 切段顺序（R-3）：写新段头 → segments.json temp+rename+fsync → 切游标 → 异步 gzip 最老段。
 */
export class EventStream {  readonly dir: string; // <workspace_root>/.agent-bus
  private index: SegmentsIndex;
  private fd: number | null = null;
  private currentCount = 0;
  private currentMinSeq = 0;
  private currentMaxSeq = 0;
  /** 内存索引（§15.3 尺子 ≈200 B/事件）：活跃段事件 */
  readonly events: BusEvent[] = [];
  private archiving = false;
  private archiveFailures = 0;
  private onRotated?: () => void; // 轮转后回调（强制快照）

  constructor(readonly workspaceRoot: string, private opts: { segmentSize?: number; activeSegments?: number; onRotated?: () => void } = {}) {
    this.dir = path.join(workspaceRoot, ".agent-bus");
    this.onRotated = opts.onRotated;
    this.index = this.loadIndex();
    this.openCurrent();
  }

  private metaFile(): string {
    return path.join(this.dir, "segments.json");
  }

  private loadIndex(): SegmentsIndex {
    const saved = readJson<SegmentsIndex>(this.metaFile());
    if (saved && Array.isArray(saved.segments)) return saved;
    // 首次：无索引。若已有 events.jsonl（升级场景）视作 seg 1。
    const cur = path.join(this.dir, "events.jsonl");
    let nextSeg = 1;
    const segments: SegmentMeta[] = [];
    if (fs.existsSync(cur)) {
      const r = readJsonl<BusEvent>(cur);
      if (r.rows.length > 0) {
        segments.push({
          seg: 1,
          min_seq: Math.min(...r.rows.map((e) => e.seq)),
          max_seq: Math.max(...r.rows.map((e) => e.seq)),
          file: "events.jsonl",
          archived: false,
        });
        nextSeg = 2;
      }
    }
    return { schema_version: SCHEMA_VERSION, next_seg: nextSeg, segments };
  }

  private saveIndex(): void {
    writeJsonAtomic(this.metaFile(), this.index); // temp+rename+fsync（R-3 第 2 步）
  }

  private currentFile(): string {
    return path.join(this.dir, "events.jsonl");
  }

  private openCurrent(): void {
    const cur = this.index.segments.find((s) => !s.archived && s.file === "events.jsonl");
    if (cur) {
      this.currentCount = -1; // 由 replay() 设置
      this.currentMinSeq = cur.min_seq;
      this.currentMaxSeq = cur.max_seq;
    } else {
      // 新段头（R-3 第 1 步）
      fs.mkdirSync(this.dir, { recursive: true });
      this.currentCount = 0;
      this.currentMinSeq = 0;
      this.currentMaxSeq = 0;
      if (!fs.existsSync(this.currentFile())) fs.writeFileSync(this.currentFile(), "", "utf8");
      this.index.segments.push({ seg: this.index.next_seg, min_seq: 0, max_seq: 0, file: "events.jsonl", archived: false });
      this.index.next_seg += 1;
      this.saveIndex();
    }
    if (this.fd !== null) fs.closeSync(this.fd);
    this.fd = fs.openSync(this.currentFile(), "a");
  }

  /** 当前段行数（openCurrent 的 -1 哨兵在 replay 后消解） */
  get currentSegmentCount(): number {
    return this.currentCount;
  }

  /** 启动重放：当前段容忍截断行、event_id 去重；恢复 min/max seq 与行数 */
  replay(seenEventIds: Set<string>): { recovered: BusEvent[]; truncatedTail: boolean } {
    const cur = this.index.segments.find((s) => !s.archived && s.file === "events.jsonl");
    const r = readJsonl<BusEvent>(this.currentFile());
    const recovered: BusEvent[] = [];
    for (const e of r.rows) {
      if (seenEventIds.has(e.event_id)) continue; // 幂等去重（§7.2）
      seenEventIds.add(e.event_id);
      this.events.push(e);
      recovered.push(e);
      if (e.seq > this.currentMaxSeq) this.currentMaxSeq = e.seq;
      if (this.currentMinSeq === 0 || e.seq < this.currentMinSeq) this.currentMinSeq = e.seq;
    }
    this.currentCount = recovered.length;
    if (cur) {
      cur.min_seq = this.currentMinSeq || cur.min_seq;
      cur.max_seq = this.currentMaxSeq || cur.max_seq;
    }
    return { recovered, truncatedTail: r.truncatedTail };
  }

  /** 追加事件（无 fsync）；超阈值 payload 外置；满段触发切段 */
  append(ev: BusEvent): void {
    let out: BusEvent = ev;
    const payload = ev.payload;
    if (payload !== undefined) {
      const size = Buffer.byteLength(JSON.stringify(payload), "utf8");
      if (size > DEFAULTS.payloadExternalThresholdBytes) {
        // 引用口径＝**正斜杠**（2026-11-23 外审 ①F）。旧码 path.join("events", …) 在 Windows
        // 产出 `events\\e123.json`——台账里 145/145 全是反斜杠，跨宿主/跨语言（面板 JS、桥、
        // 外部脚本、LLM 读台账）都要各自记得 replace(/\\/g,"/") 才能读，漏一处就是「载荷静默
        // 不可见」。引用是台账永续字段，口径必须在**写入侧**统一，读侧兼容旧形态。
        const rel = payloadRefOf(ev.event_id);
        writeJsonAtomic(path.join(this.dir, rel), payload); // 外置 payload（与 artifacts 分目录）
        out = { ...ev, payload: undefined, payload_ref: rel };
      }
    }
    appendJsonlLine(this.currentFile(), out);
    this.events.push(out);
    this.currentCount += 1;
    if (this.currentMinSeq === 0) this.currentMinSeq = out.seq;
    this.currentMaxSeq = out.seq;
    const cur = this.index.segments.find((s) => !s.archived && s.file === "events.jsonl");
    if (cur) cur.max_seq = this.currentMaxSeq;
    if (this.currentCount >= (this.opts.segmentSize ?? DEFAULTS.segmentSizeEvents)) this.rotate();
  }

  /** 切段（R-3 顺序）；完成后强制快照回调；最老非归档段异步 gzip */
  rotate(): void {
    if (this.fd !== null) {
      fs.closeSync(this.fd);
      this.fd = null;
    }
    const cur = this.index.segments.find((s) => !s.archived && s.file === "events.jsonl");
    if (cur && this.currentCount > 0) {
      const sealedName = `events-${cur.seg}.jsonl`;
      fs.renameSync(this.currentFile(), path.join(this.dir, sealedName));
      cur.file = sealedName;
    }
    // 新段头
    fs.writeFileSync(this.currentFile(), "", "utf8");
    this.currentCount = 0;
    this.currentMinSeq = 0;
    this.currentMaxSeq = 0;
    this.index.segments.push({ seg: this.index.next_seg, min_seq: 0, max_seq: 0, file: "events.jsonl", archived: false });
    this.index.next_seg += 1;
    this.saveIndex(); // R-3 第 2 步（fsync 元数据）
    this.fd = fs.openSync(this.currentFile(), "a"); // R-3 第 3 步：切游标
    this.onRotated?.(); // 轮转后强制快照（跨段任务正确性）
    this.archiveOldestIfNeeded(); // R-3 第 4 步：异步 gzip
  }

  private nonArchived(): SegmentMeta[] {
    return this.index.segments.filter((s) => !s.archived);
  }

  private archiveOldestIfNeeded(): void {
    const keep = this.opts.activeSegments ?? DEFAULTS.activeSegments;
    const cands = this.nonArchived();
    if (cands.length <= keep || this.archiving) return;
    if (this.archiveFailures >= 3) return; // 重试上限：连续失败 3 次放弃（段保持非归档，watermark 安全侧）
    const oldest = cands[0]!;
    this.archiving = true;
    // 异步：压在写路径上会卡一次 bus_progress（R-3）
    void (async () => {
      try {
        const src = path.join(this.dir, oldest.file);
        const destDir = path.join(this.dir, "archive");
        fs.mkdirSync(destDir, { recursive: true });
        const gz = path.join(destDir, `${oldest.seg}.jsonl.gz`);
        const raw = fs.readFileSync(src);
        const packed = await gzipP(raw);
        fs.writeFileSync(gz, packed);
        // 校验通过才允许视为已归档（风险缓解：gzip 校验；原段 unlink 亦在校验后）
        const check = await readJsonlGz<BusEvent>(gz);
        const rawRows = raw.toString("utf8").split("\n").filter((l) => l !== "").length;
        if (check.rows.length === rawRows) {
          oldest.archived = true;
          this.saveIndex();
          try {
            fs.unlinkSync(src); // 校验通过后删原段
          } catch {
            /* 已被并发清理 */
          }
          // 归档完成后清理内存索引（活跃段之外的事件不再驻留 heap）
          const cutoff = oldest.max_seq;
          for (let i = this.events.length - 1; i >= 0; i--) {
            if ((this.events[i]?.seq ?? 0) <= cutoff) this.events.splice(i, 1);
          }
        } else {
          this.archiveFailures += 1;
        }
      } catch {
        // 归档失败：下轮 rotate 重试（有上限）；段保持非归档，watermark 不抬（A12 安全侧）
        this.archiveFailures += 1;
      } finally {
        this.archiving = false;
        const more = this.nonArchived();
        if (more.length > keep && this.archiveFailures < 3) this.archiveOldestIfNeeded();
      }
    })();
  }

  /** 等待在途归档归零（fixture 确定性 / 关停前落盘；生产路径不调用） */
  async quiesce(timeoutMs = 5000): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (this.archiving && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 20));
    }
  }

  /** A12：该工作区 watermark 缺口贡献 = 最后已归档段 max_seq + 1；从未归档 → 0 */
  watermarkContribution(): number {
    const archived = this.index.segments.filter((s) => s.archived);
    if (archived.length === 0) return 0;
    return Math.max(...archived.map((s) => s.max_seq)) + 1;
  }

  segmentsInfo(): SegmentMeta[] {
    return this.index.segments.map((s) => ({ ...s }));
  }

  close(): void {
    if (this.fd !== null) {
      fs.closeSync(this.fd);
      this.fd = null;
    }
  }
}

// ---------------------------------------------------------------------------
// 终态台账 ledger.jsonl（§3.8.2，R-4 ＋ A11）—— 永不删除
// ---------------------------------------------------------------------------

/**
 * 外置 payload GC（2026-11-23 常政裁定「终态 7 天 GC」）：扫 `<ws>/.agent-bus/events/*.json`，
 * unlink mtime 超 maxAgeMs 的文件，返回删除数。payload 文件写入后不再更新（append 一次性写），
 * mtime 即写入时刻——7 天外的重放/补账 payload 缺失按 unavailable 口径降级（hydrate 已有容错）。
 * 纯 mtime 判据：不查任务状态（终态时间无文件级锚，mtime 保守等价且零遍历任务表）。
 */
/**
 * 外置 payload GC（**固化摘要后删**——2026-11-23 常政重裁「固化摘要后 GC」；首版无摘要直删被
 * L1 检单 t-0168 判 P0 回滚：payload_ref 是台账永续引用，直删=空意图重建＋审计真据丢失）。
 * 删除前把 payload 摘要固化进 `<ws>/.agent-bus/events/payload-digests.jsonl`（纯追加永不删）：
 * created 型＝intent 头 200 字＋to（重建水合失败时查此文件降级恢复非空 intent，见 bus.ts load
 * 循环，查无才拒建）；终态/progress 型＝summary 头 200 字＋verdict＋result_ref（#20 对账摘要，
 * 2026-12-01 常政批御史卷——统计面随 GC 衰减的止血，读侧零消费纯对账面）。
 */
export function gcExternalPayloadsWithDigest(workspaceRoot: string, maxAgeMs = DEFAULTS.payloadGcAgeMs, now = Date.now()): { removed: number; digested: number } {
  const dir = path.join(workspaceRoot, ".agent-bus", "events");
  let names: string[];
  try {
    names = fs.readdirSync(dir);
  } catch {
    return { removed: 0, digested: 0 }; // 无 events 目录＝零外置，零操作
  }
  const digestFile = path.join(dir, "payload-digests.jsonl");
  let removed = 0;
  let digested = 0;
  for (const name of names) {
    if (!name.endsWith(".json") || name === "payload-digests.jsonl") continue;
    const file = path.join(dir, name);
    try {
      const st = fs.statSync(file);
      if (now - st.mtimeMs <= maxAgeMs) continue;
      // 删前固化摘要（created 型）：intent 头 200 字＋to——重建降级恢复面
      let payload: Record<string, unknown> | undefined;
      try {
        payload = JSON.parse(fs.readFileSync(file, "utf8")) as Record<string, unknown>;
      } catch { /* 坏文件直接删 */ }
      if (payload && typeof payload.intent === "string" && payload.intent !== "") {
        const row = {
          event_id: name.replace(/\.json$/, ""),
          task_id: typeof payload.task_id === "string" ? payload.task_id : undefined,
          to: typeof payload.to === "string" ? payload.to : undefined,
          intent_head: payload.intent.slice(0, 200),
          digested_at: new Date(now).toISOString(),
        };
        fs.appendFileSync(digestFile, JSON.stringify(row) + "\n", "utf8");
        digested += 1;
      } else if (payload && typeof payload.summary === "string" && payload.summary.trim() !== "") {
        // 终态/progress 型对账摘要（#20，2026-12-01 常政批御史卷三条·第三条；左相 t-0391 P2 修）：
        // 固化 summary 头＋verdict＋result_ref 进同一份 payload-digests.jsonl（纯追加永不删）。
        // 【口径（左相 P2-3 更正）】本行落盘时 digestMap 无消费——它是 ledger-stats 降级读面的原料，
        // 消费分支随本批在 ledger-stats.mjs 落地（summary_head；join 键＝event_id ← 台账行 payload_ref），
        // [I] 节统计的 GC 衰减由该分支真正止血（commit bb2c662 时仅落档未接血管，左相实测指正）。
        // 【截断口径（左相 P2-2 更正）】truncateUtf8 不切多字节（slice(0,200) 码元截断会产出孤立代理对
        // 落盘成 U+FFFD），800 字节≈200 中文字；截断即标 summary_truncated。空白串（trim 后空）不固化。
        const rawSummary = payload.summary as string;
        const summaryHead = truncateUtf8(rawSummary, 800);
        const row = {
          event_id: name.replace(/\.json$/, ""),
          digest_type: "terminal",
          summary_head: summaryHead,
          ...(summaryHead.length < rawSummary.length ? { summary_truncated: true } : {}),
          ...(typeof payload.verdict === "string" && payload.verdict !== "" ? { verdict: payload.verdict } : {}),
          ...(typeof payload.result_ref === "string" && payload.result_ref !== "" ? { result_ref: payload.result_ref } : {}),
          digested_at: new Date(now).toISOString(),
        };
        fs.appendFileSync(digestFile, JSON.stringify(row) + "\n", "utf8");
        digested += 1;
      }
      fs.unlinkSync(file);
      removed += 1;
    } catch {
      /* 单文件失败不阻其余（并发写窗口/权限）——下一轮再判 */
    }
  }
  return { removed, digested };
}

export class LedgerStore {
  private rows: LedgerRow[] = [];
  private seqSet = new Set<number>();
  readonly file: string;

  constructor(workspaceRoot: string) {
    this.file = path.join(workspaceRoot, ".agent-bus", "ledger.jsonl");
    const r = readJsonl<LedgerRow>(this.file);
    for (const row of r.rows) {
      this.rows.push(row);
      this.seqSet.add(row.seq);
    }
  }

  get size(): number {
    return this.rows.length;
  }

  /** R-4：与终态事件同一处理步骤内先后 append（事件在前、台账在后）；不 fsync（同 S-c） */
  append(row: LedgerRow): void {
    if (this.seqSet.has(row.seq)) return; // 幂等
    appendJsonlLine(this.file, row);
    this.rows.push(row);
    this.seqSet.add(row.seq);
  }

  has(seq: number): boolean {
    return this.seqSet.has(seq);
  }

  /** A10 守卫判据源（t-0173 考据吸收·治标 4.3）：台账只收终态行（append 点＝finishTerminal 同一
   *  处理步骤，R-4），append-only、不经 event_id 去重——事件投影被 replay 吞行时台账仍在
   *  （t-0168 实锚：completed 行 seq 1133 全程在盘，事件投影里被 e1133 撞车吞掉）。行在＝铁证。 */
  hasTerminalEvidence(taskId: string): boolean {
    return this.rows.some((r) => r.task_id === taskId);
  }

  /** A11-③：无条件从台账推导 —— delegated_updates 的数据源。
   *  保序二分（state GC 批 v2 §1.4）：rows 按 seq **严格增序**——三环保证：append 单调 push＋
   *  reconcile 有序插入（左相 R1 甲案，实弹 [8,5] 教训）＋seqSet 防重（御 R5 补环，property 用例
   *  钉死「重复喂同一行」）。lowerBound 找首个 seq > 阈值；delegator 过滤保持线性（k 小）。 */
  terminalAfter(seq: number, delegator?: string): LedgerRow[] {
    let lo = 0;
    let hi = this.rows.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if ((this.rows[mid] as LedgerRow).seq > seq) hi = mid;
      else lo = mid + 1;
    }
    const tail = this.rows.slice(lo);
    return delegator === undefined ? tail : tail.filter((r) => r.delegator === delegator);
  }

  allRows(): LedgerRow[] {
    return [...this.rows];
  }

  /**
   * F-A11-1 自愈：崩溃点若在「事件 append 之后、台账 append 之前」，重启时依据活跃段
   * 的终态事件补插缺失的台账行并告警（不得静默不等）。返回补插行数。
   */
  reconcile(terminalEvents: BusEvent[], taskOf: (taskId: string) => Task | undefined): { inserted: number; rows: LedgerRow[] } {
    const inserted: LedgerRow[] = [];
    for (const ev of terminalEvents) {
      if (this.seqSet.has(ev.seq)) continue;
      if (!ev.task_id) continue;
      const task = taskOf(ev.task_id);
      const row = eventToLedgerRow(ev, task);
      if (!row) continue;
      appendJsonlLine(this.file, row); // R-4：与事件同步骤写盘（内存有序插入不得丢盘上台账——首版补丁曾漏此行，acc-13②/契约 F-A11-1 抓住）
      // 有序插入（左相 t-0130 R1 甲案）：reconcile 补插的是**历史** seq——push 会破坏单调性
      // （实弹：崩溃窗口后 rows=[8,5]，terminalAfter 二分先决条件破裂）。启动期低频路径 splice O(n) 可接受。
      const idx = this.rows.findIndex((r) => r.seq > row.seq);
      if (idx === -1) this.rows.push(row);
      else this.rows.splice(idx, 0, row);
      this.seqSet.add(row.seq);
      inserted.push(row);
    }
    return { inserted: inserted.length, rows: inserted };
  }
}

/** 由终态事件（＋重放后的任务上下文）重建台账行 */
export function eventToLedgerRow(ev: BusEvent, task?: Task): LedgerRow | null {
  const kindToTerminal: Record<string, TerminalStatus> = {
    "task.completed": "completed",
    "task.failed": "failed",
    "task.cancelled": "cancelled",
    "task.expired": "expired",
  };
  const terminal = kindToTerminal[ev.kind];
  if (!terminal) return null;
  const payload = (ev.payload ?? {}) as Record<string, unknown>;
  const row: LedgerRow = {
    seq: ev.seq,
    task_id: ev.task_id ?? "",
    workspace_root: ev.workspace_root,
    terminal,
    delegator: (payload.delegator as string) ?? task?.delegator ?? "",
    delegatee: (payload.delegatee as string) ?? task?.delegatee ?? "",
    at: ev.ts,
    schema_version: SCHEMA_VERSION,
  };
  if (terminal === "completed") {
    const rr = (payload.result_ref as string) ?? task?.result_ref;
    if (rr) row.result_ref = rr;
    const sum = payload.summary as string | undefined;
    if (sum) row.summary = truncateUtf8(sum, DEFAULTS.summaryTruncateBytes);
  }
  if (terminal === "failed") {
    const reason = payload.reason as string | undefined;
    if (reason) row.reason = truncateUtf8(reason, DEFAULTS.reasonTruncateBytes);
  }
  // 批 0（v4 §四⑥）：裁决与发现项**原值**随行落台账行顶层——不参与上面的 80B 摘要截断
  // （摘要被总线拼装改写过，裁决真据不能跟着变形）。
  if (payload.verdict !== undefined) row.verdict = payload.verdict as Verdict;
  if (Array.isArray(payload.findings)) row.findings = payload.findings as VerdictFinding[];
  if (ev.session_tag !== undefined) row.session_tag = ev.session_tag; // 会话维度（可选字段，不升版本）
  return row;
}

// ---------------------------------------------------------------------------
// 状态快照 state.json（temp+rename+fsync；节奏「每 200 事件或 60s」）
// ---------------------------------------------------------------------------

export class SnapshotStore {
  private lastWrittenAt = 0;
  private eventsSince = 0;
  readonly file: string;
  /** 初始快照（供重放前的底座；「快照 + 活跃段重放」＝完整状态） */
  tasks: Task[] = [];

  constructor(workspaceRoot: string) {
    this.file = path.join(workspaceRoot, ".agent-bus", "state.json");
    const saved = readJson<{ schema_version: number; tasks: Task[] }>(this.file);
    if (saved && Array.isArray(saved.tasks)) this.tasks = saved.tasks;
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
    writeJsonAtomic(this.file, { schema_version: SCHEMA_VERSION, generated_at: new Date(now).toISOString(), tasks });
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

// ---------------------------------------------------------------------------
// hooks.log（§3.8.4）：10 MB × 3，单执行者滚动（R-5，O_EXCL 抢轮转权）
// ---------------------------------------------------------------------------

export class HooksLog {
  readonly file: string;
  private rotatingMarker: string;
  private maxBytes: number;
  private keep: number;

  constructor(homeDir: string, opts: { maxBytes?: number; keep?: number } = {}) {
    this.file = path.join(homeDir, "hooks.log");
    this.rotatingMarker = path.join(homeDir, "hooks.log.rotating");
    this.maxBytes = opts.maxBytes ?? DEFAULTS.hooksLogMaxBytes;
    this.keep = opts.keep ?? DEFAULTS.hooksLogKeep;
  }

  append(line: Record<string, unknown>): void {
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      const text = JSON.stringify(line) + "\n";
      fs.appendFileSync(this.file, text, "utf8"); // ≤4KB 单次小写（Windows 上足够原子）
      this.rotateIfDue();
    } catch {
      /* hooks.log 纯审计：任何失败不得影响总线功能 */
    }
  }

  /** 滚动单执行者（R-5）：O_EXCL 抢 `hooks.log.rotating`；抢不到就继续 append，不等待 */
  private rotateIfDue(): void {
    let size = 0;
    try {
      size = fs.statSync(this.file).size;
    } catch {
      return;
    }
    if (size < this.maxBytes) return;
    try {
      fs.closeSync(fs.openSync(this.rotatingMarker, "wx")); // 抢占轮转权：wx 的存在性检查即全部目的，句柄用毕即闭（2026-12-03 挂账 fd 泄漏销账）
    } catch {
      return; // 别的进程在滚：继续 append
    }
    try {
      const keep = this.keep;
      const oldest = `${this.file}.${keep - 1}`; // .2
      try {
        fs.unlinkSync(oldest);
      } catch {
        /* 不存在 */
      }
      for (let i = keep - 2; i >= 1; i--) {
        const from = `${this.file}.${i}`;
        try {
          fs.renameSync(from, `${this.file}.${i + 1}`);
        } catch {
          /* 不存在 */
        }
      }
      fs.renameSync(this.file, `${this.file}.1`);
    } finally {
      try {
        fs.unlinkSync(this.rotatingMarker);
      } catch {
        /* 忽略 */
      }
    }
  }
}

// ---------------------------------------------------------------------------
// 工作区注册表与 principals（全局 `~/.agent-bus/`）
// ---------------------------------------------------------------------------

export interface WorkspacesFile {
  schema_version: number;
  workspaces: { key: string; root: string }[]; // key＝规范化小写全路径；root＝原拼写
}

export function loadWorkspacesFile(home: string): WorkspacesFile {
  return readJson<WorkspacesFile>(path.join(home, "workspaces.json")) ?? { schema_version: SCHEMA_VERSION, workspaces: [] };
}

export function saveWorkspacesFile(home: string, data: WorkspacesFile): void {
  writeJsonAtomic(path.join(home, "workspaces.json"), data);
}

export interface Principal {
  agent_id: string;
  token_hash: string;
  ide: string;
  capabilities?: Record<string, unknown>; // v1 仅展示（B22）
  last_seen_ms?: number;
  /** 失位闸个体源（2026-12-03）：最后一次**业务事件**（emit 落行）时刻——与 last_seen_ms 分工：
   *  last_seen 刷在每次总线调用含读操作（bus_status/CLI 探针），适合「在场」语义（presence.state）；
   *  last_active 只随 emit 落行刷新——canary 用他席 token 连 MCP 只产生读调用，续不了命，
   *  桥失位判据（duty 个体活动超时挂印）吃这个键（idle.js loadAgentSeen），吃 last_seen 会被
   *  每日值守探针架空（御史实证「台账个体活动时间」的 server 权威投影）。落盘随既有
   *  savePrincipals 节奏（opStatus/gc 时全表落，阈值 6h 粒度足够）。 */
  last_active_ms?: number;
  cursor: number; // A9：增量游标（仅 bus_status 推进）
  workspace_roots: string[]; // 规范化 key
  joined: boolean; // 首请求后才发 agent.joined（B23）
  created_at: string;
  schema_version: number;
}

export interface PrincipalsFile {
  schema_version: number;
  /** token_hash → principal */
  principals: Principal[];
  /** bus init 幂等：ide+name → 已发身份。#12 渐进两代（2026-12-01）：旧条目带明文 token
   *  （存量兼容，doctor 探针仍可用）；新签发只落 token_hash——明文仅在首次 init 的 stdout
   *  一次性打印，错过不补（重铸即换 agent_id）。 */
  issued: { ide: string; name: string; token?: string; token_hash?: string; agent_id: string; at: string }[];
}

export function loadPrincipals(home: string): PrincipalsFile {
  return readJson<PrincipalsFile>(path.join(home, "principals.json")) ?? { schema_version: SCHEMA_VERSION, principals: [], issued: [] };
}

export function savePrincipals(home: string, data: PrincipalsFile): void {
  writeJsonAtomic(path.join(home, "principals.json"), data);
}

// ---- #12 token 哈希化（2026-12-01，开源轮前置）----
// tokens.json 专用密钥文件：明文 token 从 principals.json（元数据混放，doctor/面板/导出/
// 截屏频繁读）搬到只有认证面读的专用文件。principals.json 的 issued[] 从此只落 token_hash
// ——误分享 principals.json（元数据/示例/截图）不再泄漏密钥。迁移＝文件搬家非重铸，
// token 值不变、席位零感知（migratePlainTokens 幂等，server up 与 bus init 时自动跑）。

/** tokens.json：key=`<ide>:<name>`（与 issued 幂等键一致）。读不到/坏文件 → 空表（安全向：视为无明文） */
export interface TokensFile {
  schema_version: number;
  tokens: Record<string, { token: string; agent_id: string; at: string }>;
}

export function loadTokensFile(home: string): TokensFile {
  const d = readJson<TokensFile>(path.join(home, "tokens.json"));
  return d && d.tokens && typeof d.tokens === "object" ? d : { schema_version: SCHEMA_VERSION, tokens: {} };
}

export function saveTokensFile(home: string, data: TokensFile): void {
  writeJsonAtomic(path.join(home, "tokens.json"), data);
}

/** sha256(token) hex——与 principals[].token_hash 及 deploy.upsertPrincipal 同口径（bus.ts sha256Local 同形） */
export function sha256TokenHex(token: string): string {
  return sha256hex(token);
}

/**
 * 幂等迁移：把 principals.json issued[] 里旧形态的明文 token 搬进 tokens.json，
 * 原条目补算 token_hash 并删明文字段。已迁移（无明文字段）→ no-op。
 * 注意只删「搬成功」的：写 tokens.json 失败（异常上抛）时不动 issued[]——宁保留不丢。
 */
export function migratePlainTokens(home: string): void {
  const pf = loadPrincipals(home);
  const plain = pf.issued.filter((i) => typeof i.token === "string" && i.token !== "");
  if (plain.length === 0) return;
  const tf = loadTokensFile(home);
  for (const i of plain) {
    const key = `${i.ide}:${i.name}`;
    // 已有同键明文（重复迁移/先前搬过）→ 以 issued 为准覆盖；无 → 落新
    tf.tokens[key] = { token: i.token!, agent_id: i.agent_id, at: i.at };
    i.token_hash = i.token_hash ?? sha256TokenHex(i.token!);
    delete i.token;
  }
  saveTokensFile(home, tf);
  savePrincipals(home, pf);
}

/** config.json 已知键集（严格校验面，2026-11-25 外审判读-T3Code 六①）：写了但类型非法→按安全向生效＋报警；
 *  缺键＝合法缺省零噪音（现役配置就没有 auto_chain 键）；未知键点名提醒（_flag_notes 惯例登记键豁免）。 */
export const CONFIG_KNOWN_KEYS: ReadonlySet<string> = new Set([
  "schema_version", "port", "strict_session", "resolve_ws_auto", "as_tag_infer", "auto_chain", "bootstrap_enabled",
  "chain_to_sid_timeout_ms", "chain_nudge_timeout_ms", "chain_nudge_interval_ms", "directed_nudge_timeout_ms", "_flag_notes",
]);

export interface LoadedConfig {
  schema_version: number;
  port: number;
  strict_session?: boolean;
  resolve_ws_auto?: boolean;
  as_tag_infer?: boolean;
  auto_chain?: boolean;
  bootstrap_enabled?: boolean; // 2026-12-04 SECURITY 件：POST /bootstrap 无 Bearer 铸造开口的关闭开关（默认开；false＝端点 404 掩存在性）
  chain_to_sid_timeout_ms?: number;
  chain_nudge_timeout_ms?: number;
  chain_nudge_interval_ms?: number;
  directed_nudge_timeout_ms?: number;
  /** 未知键原样保留（saveConfig 读改写 R1 依赖：整写丢字段病） */
  [key: string]: unknown;
}

export interface ConfigLoad {
  cfg: LoadedConfig;
  /** 「写了但非法」/未知键/解析失败的报警。缺键零噪音——否则天天响最后被人关掉（堂议钉死口径） */
  warnings: string[];
  /** 配置不可信赖（解析失败/顶层非对象/port 非法）——doctor 据此拒绝探测（防拿默认端口探到别人家总线报健康） */
  portUntrusted: boolean;
  /** 盘上端口意图值（非法形态也尽力解析供报警文案；解析失败从原文正则抠，抠不到＝null） */
  portOnDisk: number | null;
}

/** 坏配置统一出口（解析失败／顶层非对象）：端口回落默认＋总闸显式按关（默认开，删键会重新静默开）＋报警（带盘上端口意图值——可行动性） */
function brokenConfigLoad(message: string, portOnDisk: number | null): ConfigLoad {
  const intent = portOnDisk !== null ? `（盘上端口意图值 ${portOnDisk} 未采用）` : "";
  return {
    cfg: { schema_version: SCHEMA_VERSION, port: DEFAULTS.port, auto_chain: false },
    warnings: [`${message}${intent}——按默认端口 ${DEFAULTS.port} 起、总闸按「关」（auto_chain=false）防静默开；修好 config.json 后 bus restart 生效`],
    portUntrusted: true,
    portOnDisk,
  };
}

/** config.json 严格校验读取（六①修法 1：解析失败或开关类型非法→安全向生效＋报警；总线照常起）。
 *  与 T3「拒绝启动」的取舍：它有 launcher 做试探启动与回滚，本项目没有——一坏全瘫更差。 */
export function loadConfigChecked(home: string): ConfigLoad {
  const file = path.join(home, "config.json");
  let text: string;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch {
    // 无配置文件＝合法缺省（端口默认、总闸默认开）——零噪音
    return { cfg: { schema_version: SCHEMA_VERSION, port: DEFAULTS.port }, warnings: [], portUntrusted: false, portOnDisk: null };
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text.replace(/^\uFEFF/, ""));
  } catch (e) {
    const portHint = /"port"\s*:\s*"?(\d+)"?/.exec(text)?.[1];
    return brokenConfigLoad(`config.json 解析失败（${e instanceof Error ? e.message : String(e)}）`, portHint !== undefined ? Number(portHint) : null);
  }
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    // 顶层非对象（null/[]/"串"）＝配置整体未采用——与语法错同路（L1 检单 t-0230 应改 4：null/[] 曾零警告静默放行）
    return brokenConfigLoad(`config.json 顶层不是合法配置对象（${raw === null ? "null" : Array.isArray(raw) ? "数组" : `字符串/数值`}）`, null);
  }
  const warnings: string[] = [];
  const cfg = { schema_version: SCHEMA_VERSION, port: DEFAULTS.port, ...raw } as LoadedConfig; // raw 兜底缺键；未知键原样保留
  let portUntrusted = false;
  let portOnDisk: number | null = null;
  if (cfg.port !== undefined && (typeof cfg.port !== "number" || !Number.isInteger(cfg.port) || cfg.port < 1 || cfg.port > 65535)) {
    // L 案（"18300" 原样放行成字符串）＋L1 检单应改 3（0/-1/65536 类型对但值非法→doctor 照探误导或抛错）
    const n = typeof cfg.port === "number" ? cfg.port : Number(cfg.port);
    portOnDisk = Number.isFinite(n) ? n : null;
    warnings.push(`config.json 的 port 写了但非法（${JSON.stringify(cfg.port)}，须 1–65535 的整数）——按默认端口 ${DEFAULTS.port} 起`);
    portUntrusted = true;
    cfg.port = DEFAULTS.port;
  } else if (typeof cfg.port === "number") {
    portOnDisk = cfg.port;
  }
  // 布尔族统一校验（不只 auto_chain——K 案：strict_session 写字符串 "true" 也静默关，同病同治）
  const boolFlags: { key: "auto_chain" | "strict_session" | "resolve_ws_auto" | "as_tag_infer" | "bootstrap_enabled"; safe: boolean | undefined; label: string }[] = [
    { key: "auto_chain", safe: false, label: "总闸按「关」（默认开，非法必须显式按关防静默开）" },
    { key: "strict_session", safe: undefined, label: "按「关」" },
    { key: "resolve_ws_auto", safe: undefined, label: "按「关」" },
    { key: "as_tag_infer", safe: undefined, label: "按默认「开」" },
    { key: "bootstrap_enabled", safe: undefined, label: "按默认「开」（SECURITY §3 铸造开口开关——非法删键回落开，防误配静默关断新人自铸通道）" },
  ];
  for (const f of boolFlags) {
    const v = cfg[f.key];
    if (v !== undefined && typeof v !== "boolean") {
      warnings.push(`config.json 的 ${f.key} 写了但类型非法（${JSON.stringify(v)}）——${f.label}`);
      if (f.safe === undefined) delete cfg[f.key]; // 删键＝回落默认语义
      else cfg[f.key] = f.safe; // auto_chain 显式按关（默认开，删键会重新静默开）
    }
  }
  for (const key of ["chain_to_sid_timeout_ms", "chain_nudge_timeout_ms", "chain_nudge_interval_ms", "directed_nudge_timeout_ms"] as const) {
    const v = cfg[key];
    if (v !== undefined && (typeof v !== "number" || !Number.isFinite(v) || v <= 0)) {
      warnings.push(`config.json 的 ${key} 写了但非法（${JSON.stringify(v)}）——按默认值`);
    }
  }
  const unknown = Object.keys(cfg).filter((k) => !CONFIG_KNOWN_KEYS.has(k));
  if (unknown.length > 0) warnings.push(`config.json 有不认识的键：${unknown.join("、")}——是拼写错还是其他版本键？刻意保留请移进 _flag_notes 登记为有意忽略`);
  return { cfg, warnings, portUntrusted, portOnDisk };
}

/** config.json：选定端口持久化（仅在实际变化时重写各 IDE 配置，§8）；strict_session＝点卯制 P2 严格模式开关（提案 §5.2，默认 off）；
 *  resolve_ws_auto（解析层拟案 v2，默认 **false** 待 client_cwd 通路实测）／as_tag_infer（同案，默认 **true**——前置 availableTagsOf 已在位）：
 *  两 flag 语义与 rollback 口径见《总线摩擦消除-解析层拟案-v1.md》§3（config.json 侧以 _flag_notes 键登记）。
 *  读侧一律走 loadConfigChecked（严格校验＋报警面）；本函数是兼容薄壳（sanitize 后的 cfg，未知键保留）。 */
export function loadConfig(home: string): LoadedConfig {
  return loadConfigChecked(home).cfg;
}

export function saveConfig(home: string, port: number, strictSession?: boolean): void {
  // strict_session 未显式给出时保留盘上现值（防「改端口把手工开启的严格开关抹掉」）
  // R1（御史 t-0127，名册缩编并窗批）：**读改写保留未知键**——端口迁移路径（http.ts
  // strangerFallback → saveConfig）曾整写三键，把 resolve_ws_auto/_flag_notes 等手工配置
  // 静默抹掉（与 principals 回写覆盖同构的「整写丢字段」病）。合并基＝盘上现值。
  // 合并基必须读**盘上原文**而非 loadConfig（L1 检单 t-0230 必改 2）：loadConfig 现返回
  // sanitize 后 cfg——语法错时 prev 会缩成三键默认值、类型错时非法值被固化成合法值，R1 破防。
  const file = path.join(home, "config.json");
  const prev = readJson<Record<string, unknown>>(file);
  if (prev === null && fs.existsSync(file)) {
    // 盘上有文件但解析失败：拒绝整写——宁可让端口协商失败也不冲掉用户配置
    throw new Error(`config.json 解析失败——saveConfig 拒绝整写（防冲掉用户配置）；修好 config.json 后重试`);
  }
  const carry = strictSession !== undefined ? strictSession : prev?.strict_session;
  const merged: Record<string, unknown> = { ...(prev ?? {}), schema_version: SCHEMA_VERSION, port, ...(carry !== undefined ? { strict_session: carry } : {}) };
  writeJsonAtomic(file, merged);
}

// ---------------------------------------------------------------------------
// 当值表 duty.json（点卯制 P2，提案 §5.1：server 自治当值，store 持久化）
// ---------------------------------------------------------------------------

/**
 * 一条活跃当值（当值×工作区维度提案 §2.1：唯一性＝每席×workspace 至多一条，同席跨工作区并行合法）；
 * tag 标识当值会话（提案 §4 命名规范）。
 * 三个可选字段向后兼容（不升 schema_version，先例＝点卯提案 P2 §台账行）：旧 5 字段条目仍解析。
 */
export interface DutyEntry {
  seat: string;
  seal: string;
  agent_id: string; // 审计用，非路由依据
  tag: string; // 当值会话标识（如 session-tag-demo）
  claimed_at: string; // UTC ISO Z
  session_id?: string; // 路由用（桥按 workspace 匹配条目后取它投递）；P-0 件 0 起由 bus_checkin 自报写入
  workspace?: string; // 工作区 registry 同款小写 key；缺省＝旧条目（无工作区维度），比较时经 normalizeKey 归一
  acting?: boolean; // 代当标记（提案 §2.2 案 a）：严格 === true 才算（server/面板双侧），防字符串 "true" 被 truthy 误判
  bridge_seen_at?: string; // 桥自造心跳（上朝制 P-b/P-0 件 1）：桥 tick 刷新，server 只存不解释；可选向后兼容不升 schema_version
}

/** 接印留痕：被占旧条目移入 superseded（提案 §2「旧会话软失位」） */
export interface SupersededEntry {
  tag: string;
  seat: string;
  at: string; // UTC ISO Z
  by: string; // 新 tag（接手者的 tag——ops-duty.ts checkout 冲突文案「已被 X 接印」消费它，拆分前 bus.ts:1305）
  session_id?: string; // 续卯持有史材料（自主链批 2 前置·t-0196）：挂印时抄入原条目 sid——宿主重启后 sid 虽必变，但 server 侧比对「新 sid 所属 agent 与失位条目 agent 一致」需要旧条目 sid 存续为判据（DutyEntry.session_id 同款可选，不升 schema_version）
  agent_id?: string; // 失位条目归属 agent（修红单 t-0199 扩）：乙案第一判据「新 sid 所属 agent 与失位条目 agent 一致」的比对材料——旧条目本有 agent_id（DutyEntry 必填），挂印时随抄；旧条目/旧 server 写的留痕无此键＝旧语义，可选兼容
  workspace?: string; // 失位条目工作区（修红单 t-0199 扩）：乙案第二判据「席位×工作区」的 workspace 半边——挂印时抄入原条目 workspace（已是归一化 key）；旧条目无此键＝旧语义
  superseded_reason?: string; // 桥自动挂印原因（P-0 件 2：字段名与桥 0.6.0 写入一致，零迁移成本；人挂条目无此字段）
  retired_by?: string; // 挂印执行者落款（如 bridge-idle）——语义≠by（接手者），迁移映射 superseded_by→retired_by 不覆盖 by（t-0047 新发现 1）
}

export interface DutyFile {
  schema_version: number;
  duty: DutyEntry[];
  superseded: SupersededEntry[];
  /**
   * B1（t-0029 检单）：读盘时丢弃的畸形条目数（非对象/缺字段/字段错类型）。
   * 仅读取路径产生；正常写路径不落此字段。bus_seats 据此给 warning（当值表坏了点卯入口不能死）。
   */
  dropped?: number;
}

const isNonEmptyStr = (v: unknown): v is string => typeof v === "string" && v.trim() !== "";

/**
 * 条目级归一化（B1）：seat/seal/agent_id/tag 任一缺失或非字符串 → 丢弃，绝不放进运行时（防裸 TypeError）。
 * 白名单同扩三可选字段（当值×工作区维度提案 §2.1/§4 四处同改之一——白名单不加＝读盘静默丢弃，
 * t-0036 硬约束 1 实测）：session_id/workspace 非空字符串才保留，acting 严格 === true 才保留
 * （写 "false"/"true" 字符串一律不认，与面板口径一致）。旧 5 字段条目仍解析（向后兼容）。
 */
function normDutyEntry(raw: unknown): DutyEntry | null {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  if (!isNonEmptyStr(r.seat) || !isNonEmptyStr(r.seal) || !isNonEmptyStr(r.agent_id) || !isNonEmptyStr(r.tag)) return null;
  return {
    seat: r.seat,
    seal: r.seal,
    agent_id: r.agent_id,
    tag: r.tag,
    claimed_at: isNonEmptyStr(r.claimed_at) ? r.claimed_at : "",
    ...(isNonEmptyStr(r.session_id) ? { session_id: r.session_id } : {}),
    ...(isNonEmptyStr(r.workspace) ? { workspace: r.workspace } : {}),
    ...(r.acting === true ? { acting: true } : {}),
    ...(isNonEmptyStr(r.bridge_seen_at) ? { bridge_seen_at: r.bridge_seen_at } : {}), // P-0 件 1 白名单同扩
  };
}

/** superseded 条目归一化：tag/seat 必须是非空字符串（opCheckout 按它们扫描）；P-0 件 2 白名单同扩 superseded_reason/retired_by（字段名与桥 0.6.0 写入一致——扩 reason 会搬空，t-0046 一般 1）；批 2 前置（t-0196）白名单同扩 session_id；修红单（t-0199）白名单并扩 agent_id/workspace＋键名归一 superseded_at/superseded_by→at/retired_by（与 P-0 迁移通道同映射——桥 idle.js 写桥键名，server 回写若不认＝at 空串/retired_by 丢，左相真机实测 4/8 空） */
function normSupersededEntry(raw: unknown): SupersededEntry | null {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  if (!isNonEmptyStr(r.tag) || !isNonEmptyStr(r.seat)) return null;
  return {
    tag: r.tag,
    seat: r.seat,
    // 键名归一（t-0199）：桥写 superseded_at/superseded_by，server 白名单只认 at/retired_by——
    // 不归一则桥路径条目回写后 at 空串/retired_by 丢；规范键 at/by 优先（人挂印路径 server 自写），
    // 无规范键时回落桥键名（与 P-0 迁移映射 store.ts:1325-1326 同向）。
    at: isNonEmptyStr(r.at) ? r.at : isNonEmptyStr(r.superseded_at) ? r.superseded_at : "",
    by: isNonEmptyStr(r.by) ? r.by : "",
    ...(isNonEmptyStr(r.superseded_reason) ? { superseded_reason: r.superseded_reason } : {}),
    ...(isNonEmptyStr(r.retired_by) ? { retired_by: r.retired_by } : isNonEmptyStr(r.superseded_by) ? { retired_by: r.superseded_by } : {}),
    ...(isNonEmptyStr(r.session_id) ? { session_id: r.session_id } : {}), // 白名单同扩（批 2 前置·t-0196）：不扩＝桥写入的 sid 读盘即剥，持有史材料落不了盘
    ...(isNonEmptyStr(r.agent_id) ? { agent_id: r.agent_id } : {}), // 白名单并扩（修红单·t-0199）：乙案第一判据比对材料（左相检单 P1-1——只加 sid＝只备半份材料）
    ...(isNonEmptyStr(r.workspace) ? { workspace: r.workspace } : {}), // 白名单并扩（修红单·t-0199）：乙案第二判据「席位×工作区」的 workspace 半边
  };
}

/**
 * home 下 duty.json（B1 容错七形态）：
 * · 文件不存在/坏 JSON/半条截断 → 空表（「返回空态」，不抛）；
 * · duty/superseded 错类型（非数组）→ 按空表处理并计 dropped；
 * · 畸形条目（null/缺字段/tag 错类型等）→ 逐条丢弃并计 dropped，其余合法条目存活。
 */
export function loadDuty(home: string): DutyFile {
  const saved = readJson<Partial<DutyFile>>(path.join(home, "duty.json"));
  if (!saved) return { schema_version: SCHEMA_VERSION, duty: [], superseded: [] };
  const duty: DutyEntry[] = [];
  const superseded: SupersededEntry[] = [];
  let dropped = 0;
  if (Array.isArray(saved.duty)) {
    for (const raw of saved.duty) {
      const e = normDutyEntry(raw);
      if (e) duty.push(e);
      else dropped += 1;
    }
  } else if (saved.duty !== undefined) {
    dropped += 1; // 错类型：整表不可用
  }
  if (Array.isArray(saved.superseded)) {
    for (const raw of saved.superseded) {
      const e = normSupersededEntry(raw);
      if (e) superseded.push(e);
      else dropped += 1;
    }
  } else if (saved.superseded !== undefined) {
    dropped += 1;
  }
  return { schema_version: SCHEMA_VERSION, duty, superseded, ...(dropped > 0 ? { dropped } : {}) };
}

export function saveDuty(home: string, data: DutyFile): void {
  // 只落干净三字段（dropped 是读取期诊断值，不回写盘）
  writeJsonAtomic(path.join(home, "duty.json"), { schema_version: data.schema_version, duty: data.duty, superseded: data.superseded });
}

/** on-duty.json 残留在职条目数（P-0 断言 6 落地面：迁移失败/未跑时 bus_seats 据此告警；读不到 → 0） */
export function onDutyResidueCount(home: string): number {
  const raw = readJson<{ duty?: unknown }>(path.join(home, "on-duty.json"));
  if (!raw || !Array.isArray(raw.duty)) return 0;
  return raw.duty.filter((e) => e !== null && typeof e === "object" && isNonEmptyStr((e as Record<string, unknown>).seat)).length;
}

/** duty.json 的 mtime（读不到 → null）。reloadDutyIfChanged / saveDuty 护栏 / 桥对称护栏的比对基准（P-0 件 3） */
export function dutyMtimeOf(home: string): number | null {
  try {
    return fs.statSync(path.join(home, "duty.json")).mtimeMs;
  } catch {
    return null;
  }
}

/** principals.json 的 mtime（读不到 → null）。findPrincipal miss 重载的比对基准——
 * bus init（CLI 独立进程）在 server 常驻期间补铸身份，server 内存态不重载会 401
 * （E1 全新机冒烟实弹实证）。 */
export function principalsMtimeOf(home: string): number | null {
  try {
    return fs.statSync(path.join(home, "principals.json")).mtimeMs;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// P-0 并集迁移（on-duty.json → duty.json 单表化；《P-0当值表单化迁移提案-v1》§2.2）
// ---------------------------------------------------------------------------

/** 工作区键归一（与 workspace.ts normalizeWorkspaceRoot 同口径的本地迷你版——store 不引入 workspace 依赖） */
function normWsKeyMini(raw: unknown): string {
  let p = String(raw ?? "").replace(/\\/g, "/").trim();
  while (p.length > 3 && p.endsWith("/")) p = p.slice(0, -1);
  return p.toLowerCase();
}

export interface DutyMigrationReport {
  performed: boolean;
  reason?: string; // 不迁移原因：no-p1-file / no-live-entries
  /** 同键条目（P2 已有 seat×workspace）——一律「以 P1 为准」替换（P1 是桥在用的权威轨且有 session_id） */
  replacedSameKey: { seat: string; workspace?: string; p1_tag: string; p2_tag: string; conflict: boolean }[];
  /** 从 P1 迁入的全新条目（P2 没有的键） */
  migrated: { seat: string; workspace?: string; acting?: boolean }[];
  supersededMerged: number;
  renamed: boolean;
  /** 快照比对不等＝迁移期间桥并发写过 P1 → P2 已写、P1 **不**改名（剩余差异待下轮补迁） */
  concurrentWriteDetected: boolean;
  lines: string[]; // 迁移清单（逐行日志用）
}

/**
 * 并集迁移（P-0 §2.2，t-0046 硬冲突 2/须改 3 定案）：
 * · 触发开关＝「P1 存在且有在职条目」，**不以「P2 是否空」为开关**（现网 duty.json 已有 1 条，
 *   「P2 空」条件在真机不成立——迁移会永不触发的空转型事故）；
 * · 同键（seat×workspace 归一键）条目**以 P1 为准**替换（含 acting/claimed_at 随 P1 走）；
 * · superseded 合并追加＋字段映射：superseded_reason 原名保留、superseded_at→at、
 *   superseded_by→retired_by（**不覆盖 by**——by＝接手者新 tag，语义不同，t-0047 新发现 1）；
 * · 顺序铁律＝**先写成功 P2，再改名 P1**（.migrated-on-duty.json 留底不删——W4 同哲学）；
 *   写失败抛错 → duty.json 保持原样、on-duty.json 不改名（断言 C）；
 * · 快照比对兜底：写后重读 P1 条目数，变了＝桥并发写过 → 不改名留待下轮（concurrentWriteDetected）。
 *
 * 迁移路径**不走 normDutyEntry**（读路径白名单会丢字段）——P1 条目按必填四项校验后**原样搬入**，
 * 让 bridge_seen_at/superseded_* 等全部字段随条目存活；读回来时白名单（已同扩）接得住。
 */
export function migrateOnDutyToDuty(home: string, opts: { failWrite?: boolean } = {}): DutyMigrationReport {
  const report: DutyMigrationReport = { performed: false, replacedSameKey: [], migrated: [], supersededMerged: 0, renamed: false, concurrentWriteDetected: false, lines: [] };
  const onDutyPath = path.join(home, "on-duty.json");
  const raw = readJson<{ schema_version?: number; duty?: unknown; superseded?: unknown }>(onDutyPath);
  if (!raw) {
    report.reason = "no-p1-file";
    return report;
  }
  const p1Duty = Array.isArray(raw.duty) ? raw.duty : [];
  const p1Superseded = Array.isArray(raw.superseded) ? raw.superseded : [];
  // 在职条目基本校验（必填四项，与 normDutyEntry 同门）；**字段原样保留**（不走白名单——搬的是真身）
  const p1Live = p1Duty.filter(
    (e): e is Record<string, unknown> =>
      e !== null && typeof e === "object" && !Array.isArray(e) &&
      isNonEmptyStr((e as Record<string, unknown>).seat) && isNonEmptyStr((e as Record<string, unknown>).seal) &&
      isNonEmptyStr((e as Record<string, unknown>).agent_id) && isNonEmptyStr((e as Record<string, unknown>).tag),
  );
  if (p1Live.length === 0) {
    report.reason = "no-live-entries";
    return report;
  }
  const snapshotCount = p1Live.length; // 快照（写后重读比对用）

  const p2 = loadDuty(home);
  const keyOf = (seat: string, ws: unknown): string => `${seat}|${normWsKeyMini(ws)}`;
  const wsOf = (e: Record<string, unknown>): string | undefined =>
    isNonEmptyStr(e.workspace) ? String(e.workspace) : undefined;

  // 终表 = P2 现有条目垫底，P1 逐条覆盖/追加（同键以 P1 为准）
  const finalMap = new Map<string, Record<string, unknown>>();
  for (const e of p2.duty) {
    const rec = e as unknown as Record<string, unknown>;
    finalMap.set(keyOf(rec.seat as string, wsOf(rec)), rec);
  }
  // 无 workspace 同席跨键预警（t-0048 一般 1）：同 seat、一方无 ws → 键不同＝两条并存而非同键替换，
  // 桥按 workspace 匹配时可能取错——显式告警让人看见，不静默
  const p2SeatsNoWs = new Set(
    p2.duty.filter((d) => !isNonEmptyStr((d as unknown as Record<string, unknown>).workspace)).map((d) => d.seat),
  );
  for (const e of p1Live) {
    if (!wsOf(e) && p2SeatsNoWs.has(e.seat as string) && !finalMap.has(keyOf(e.seat as string, undefined))) {
      report.lines.push(`⚠ 同席无 workspace 双条预警：${e.seat} 在 P1/P2 各有无 workspace 条目（键不同不替换）——桥路由可能取错，建议重点卯立全字段条目`);
    }
    const key = keyOf(e.seat as string, wsOf(e));
    const existing = finalMap.get(key);
    if (existing !== undefined) {
      const conflict = existing.tag !== e.tag;
      report.replacedSameKey.push({
        seat: e.seat as string,
        workspace: wsOf(e),
        p1_tag: String(e.tag),
        p2_tag: String(existing.tag),
        conflict,
      });
      report.lines.push(
        `同键以 P1 为准替换：${e.seat}（ws=${wsOf(e) ?? "无"}）P1 tag=${String(e.tag)} ← P2 tag=${String(existing.tag)}${conflict ? "【两表 tag 不一致】" : ""}acting=${e.acting === true ? "true(代当)" : "false"}`,
      );
    } else {
      report.migrated.push({ seat: e.seat as string, workspace: wsOf(e), ...(e.acting === true ? { acting: true } : {}) });
      report.lines.push(`迁入：${e.seat}（ws=${wsOf(e) ?? "无"} tag=${String(e.tag)} acting=${e.acting === true ? "true(代当)" : "false"}）`);
    }
    finalMap.set(key, e); // P1 原样对象覆盖（含 bridge_seen_at 等全部字段）
  }

  // superseded 合并追加＋映射（P1 侧条目：superseded_reason 原名、superseded_at→at、superseded_by→retired_by）
  const mergedSuperseded: Record<string, unknown>[] = p2.superseded.map((s) => s as unknown as Record<string, unknown>);
  for (const rawS of p1Superseded) {
    if (rawS === null || typeof rawS !== "object" || Array.isArray(rawS)) continue;
    const s = rawS as Record<string, unknown>;
    if (!isNonEmptyStr(s.tag) || !isNonEmptyStr(s.seat)) continue;
    mergedSuperseded.push({
      ...s,
      ...(isNonEmptyStr(s.superseded_at) ? { at: s.superseded_at } : {}),
      ...(isNonEmptyStr(s.superseded_by) ? { retired_by: s.superseded_by } : {}),
    });
    report.supersededMerged += 1;
  }
  if (report.supersededMerged > 0) report.lines.push(`superseded 合并追加 ${report.supersededMerged} 条（superseded_reason 原名保留／superseded_at→at／superseded_by→retired_by）`);

  // 顺序铁律：先写成功 P2，再改名 P1；failWrite 注入＝在写前抛（测试断言 C：两文件都不动）
  if (opts.failWrite === true) throw new Error("injected-write-failure (P-0 迁移测试注入)");
  writeJsonAtomic(path.join(home, "duty.json"), { schema_version: SCHEMA_VERSION, duty: [...finalMap.values()] as unknown as DutyEntry[], superseded: mergedSuperseded as unknown as SupersededEntry[] });
  report.performed = true;
  report.lines.push(`P2 已写入（在职 ${finalMap.size} 条＋superseded ${mergedSuperseded.length} 条）`);

  // 快照比对：迁移期间桥并发写过 P1 → 不改名（P2 已写成功，剩余差异待下轮 server 重启补迁）
  const after = readJson<{ duty?: unknown[] }>(onDutyPath);
  const afterCount = Array.isArray(after?.duty) ? after.duty.filter((e) => e !== null && typeof e === "object").length : -1;
  if (afterCount !== snapshotCount) {
    report.concurrentWriteDetected = true;
    report.lines.push(`⚠ P1 在迁移期间被并发写入（快照 ${snapshotCount} 条 ≠ 现值 ${afterCount} 条）——on-duty.json **未**改名，剩余差异待下轮补迁`);
    return report;
  }

  const migratedPath = path.join(home, ".migrated-on-duty.json");
  try {
    fs.renameSync(onDutyPath, migratedPath);
    report.renamed = true;
    report.lines.push(`on-duty.json 已退役 → .migrated-on-duty.json（留底不删）`);
  } catch (error) {
    report.lines.push(`⚠ on-duty.json 改名失败（${error instanceof Error ? error.message : String(error)}）——P2 已写成功；面板 source 判据按双条件兜底（P1 存在且 P2 无对应键才权威）`);
  }
  return report;
}

