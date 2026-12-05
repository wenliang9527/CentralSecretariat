// store/segments.ts — 全局单调 seq（A8）＋分段轮转事件流（§3.8.1，R-3）
//
// 迁自 store.ts 同段（2026-12-04，t-0443 块2；立项卷 §二 segment 域）。
// **逐字搬迁，零逻辑变更**：切段顺序、gzip 校验、watermark、截断行容忍、幂等去重一律原样。
// 出口面经 store.ts 原样 re-export（GlobalSeq／EventStream／SegmentMeta／SegmentsIndex 现名可用）。
//
// 依赖面：base 叶（读写原语＋gzipP/gunzipP＋payloadRefOf）＋node 内建；BusEvent 走类型面。
import fs from "node:fs";
import path from "node:path";
import { appendJsonlLine, DEFAULTS, gzipP, payloadRefOf, readJson, readJsonl, readJsonlGz, SCHEMA_VERSION, writeJsonAtomic } from "./base.js";
import type { BusEvent } from "../store.js";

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
        const payloadFile = path.join(this.dir, rel);
        writeJsonAtomic(payloadFile, payload); // 外置 payload（与 artifacts 分目录）
        const payloadMtimeMs = fs.statSync(payloadFile).mtimeMs;
        out = { ...ev, payload: undefined, payload_ref: rel, payload_mtime_ms: payloadMtimeMs };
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
