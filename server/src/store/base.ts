// store/base.ts — 共享原语叶：默认值／schema 版本／JSON·JSONL 读写／哈希·截断／外置载荷引用口径
//
// 迁自 store.ts 同段（2026-12-04，t-0443 块A；立项-外审批大文件拆分四件 §二「承办席可按内聚判读修订」）。
// **逐字搬迁，零逻辑变更**：行文、注释、报错文案、判据一律原样。
// 出口面经 store.ts 原样 re-export（`from "../store.js"` 现名导入零改动）。
//
// 本文件是**叶模块**（不 import 任何仓内模块）——config/segments/snapshot 三个域模块与 store.ts 主体
// 都从它取值，故不产生循环依赖。gzipP/gunzipP 为 EventStream 归档所需，本文件导出但**不经 store.ts
// 再导出**（store.js 公开面严格保持拆分前 67 名，不多不少）。
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { gzip, gunzip } from "node:zlib";
import { promisify } from "node:util";

export const gzipP = promisify(gzip) as (b: Buffer) => Promise<Buffer>;
export const gunzipP = promisify(gunzip) as (b: Buffer) => Promise<Buffer>;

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

/** 外置 payload 的 GC 年龄判据：GC 与 doctor 共用同一 mtime 口径。 */
export function isPayloadGcExpiredByMtime(
  mtimeMs: unknown,
  now = Date.now(),
  maxAgeMs = DEFAULTS.payloadGcAgeMs,
): boolean {
  return typeof mtimeMs === "number" && Number.isFinite(mtimeMs) && now - mtimeMs > maxAgeMs;
}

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

/** temp + rename 原子替换 + fsync（S-c：元数据必须 fsync）。RLY-02（t-0468）补**目录 fsync**：
 *  rename 后仅 fsync 文件 fd 不保证**目录项**落盘（POSIX 断电语义——rename 是目录操作，须对
 *  目录 fd fsync 才能把改名持久化；缺它＝崩溃后文件可能回退到旧 inode 即半写复活）。
 *  Windows 无目录句柄 fsync 等价（FlushFileBuffers 对目录句柄不支持）——边界显式登记：
 *  Windows 上跳过目录 fsync（NTFS 元数据日志已保证 rename 原子性，风险面显著小于 POSIX）。 */
export function writeJsonAtomic(file: string, obj: unknown, mode?: number): void {
  const dir = path.dirname(file);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = `${file}.tmp-${process.pid}-${crypto.randomBytes(3).toString("hex")}`;
  const fd = fs.openSync(tmp, "w", mode ?? 0o666);
  try {
    fs.writeSync(fd, JSON.stringify(obj), 0, "utf8");
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  fs.renameSync(tmp, file);
  if (process.platform !== "win32") {
    // POSIX：目录 fd fsync 把 rename 的目录项改动落盘（断电后文件名→新 inode 才可靠）
    let dirFd: number | null = null;
    try {
      dirFd = fs.openSync(dir, fs.constants.O_RDONLY | (fs.constants.O_DIRECTORY ?? 0));
      fs.fsyncSync(dirFd);
    } catch {
      /* 目录 fsync 不可用（文件系统不支持）：尽力而为，文件 fd fsync 已保证内容面 */
    } finally {
      if (dirFd !== null) fs.closeSync(dirFd);
    }
  }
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

/**
 * 流式逐行读（QX-01 子项①）：不把整个文件读成一个大字符串再 split，而是按块读、按行切。
 *
 * 为什么这能降 RSS：`readFileSync(...).toString("utf8")` + `split("\n")` 会同时持有
 * ①整段 Buffer ②整段字符串 ③行数组（每行一个 JS 字符串）——三份全量副本，10 万行 26MB 台账
 * 实测堆占用远超文件本身。流式版只持有一块（chunk）+ 一行残片，行对象解析完即交回调，
 * 峰值 ≈ 块大小 + 最长行，与文件总量无关。
 *
 * 语义与 readJsonl 逐字对齐（这是替换而非重写，判据必须一致）：
 *   · 末尾无换行的残行＝truncatedTail，丢弃；中途坏行＝truncatedTail=true 并跳过。
 *   · 空行跳过。返回 rows（也支持 onRow 逐行回调，供不想攒 big array 的调用方）。
 */
export function readJsonlStream<T>(
  file: string,
  opts: { chunkSize?: number; onRow?: (row: T) => void; preFilter?: string } = {},
): JsonlReadResult<T> {
  const out: JsonlReadResult<T> = { rows: [], truncatedTail: false };
  const chunkSize = opts.chunkSize ?? 1 << 20; // 1MB/块
  let fd: number;
  try {
    fd = fs.openSync(file, "r");
  } catch {
    return out; // 文件不存在 = 空（同 readJsonl）
  }
  const buf = Buffer.allocUnsafe(chunkSize);
  let carry = ""; // 上一块末尾的不完整行
  // preFilter（QX-01③ 配套）：调用方只关心某类行时，先用**行级 substring 预筛**再 parse。
  // 判据是「真实行一定含该子串」的**超集**——错放的行仍会被 onRow 里的 kind 判定拒掉，
  // 所以只可能少花 parse 的钱，不可能改变结果集。代价：被预筛掉的行不参与坏行检测
  // （truncatedTail），故只给不消费 truncatedTail 的调用方用。
  const picky = opts.preFilter !== undefined && opts.preFilter !== "";
  const emit = (line: string): void => {
    if (line === "") return;
    if (picky && !line.includes(opts.preFilter!)) return;
    try {
      const row = JSON.parse(line) as T;
      if (opts.onRow) opts.onRow(row);
      else out.rows.push(row);
    } catch {
      out.truncatedTail = true; // 中途损坏行：跳过并标记（同 readJsonl）
    }
  };
  try {
    for (;;) {
      const n = fs.readSync(fd, buf, 0, chunkSize, null);
      if (n <= 0) break;
      const text = carry + buf.toString("utf8", 0, n);
      const lines = text.split("\n");
      // 最后一段可能不完整（本块未以换行结尾）——留作下一块的 carry
      carry = lines.pop() ?? "";
      for (const line of lines) emit(line);
    }
    // 收尾：文件以换行结尾时 carry 为空（正常）；否则是残行＝truncatedTail
    if (carry !== "") {
      out.truncatedTail = true;
    }
  } finally {
    fs.closeSync(fd);
  }
  return out;
}

/** 分批让出可观测面（t-0476 三检 P1 终稿＝左相方案 3）：每真实触发一次让出调一次 onYield——
 *  生产调用不传＝零开销；验收锚传计数器，直接测「让出发生了多少次」（此前 yield 总计数/maxGap
 *  两版行为锚均被 await gunzip 期间的事件循环边角噪声淹没——BATCH 调大到永不触发，探针计数
 *  照样上万／maxGap 反而更小，MUT-74-B2 两版全 GREEN 假绿，左相三检与右相实测双实锚）。 */
export async function readJsonlGz<T>(
  file: string,
  opts?: { onYield?: () => void },
): Promise<JsonlReadResult<T>> {
  const out: JsonlReadResult<T> = { rows: [], truncatedTail: false };
  let raw: Buffer;
  try {
    raw = await gunzipP(fs.readFileSync(file));
  } catch {
    return out;
  }
  const text = raw.toString("utf8");
  const lines = text.split("\n");
  // RLY-02（t-0471 P2-2）：解析校验分批让出事件循环——50k 行逐行 JSON.parse 同步段实测
  // 60ms+（bus_progress 心跳被整段卡住＝p95 长尾）。每 2000 行 setImmediate 让出一次，
  // 归档校验全程不再有超心跳窗的连续同步段。
  const BATCH = 2000;
  for (let i = 0; i < lines.length - 1; i++) {
    if (i > 0 && i % BATCH === 0) {
      await new Promise<void>((r) => setImmediate(r));
      opts?.onYield?.();
    }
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
