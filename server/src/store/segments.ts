// store/segments.ts — 全局单调 seq（A8）＋分段轮转事件流（§3.8.1，R-3）
//
// 迁自 store.ts 同段（2026-12-04，t-0443 块2；立项卷 §二 segment 域）。
// **逐字搬迁，零逻辑变更**：切段顺序、gzip 校验、watermark、截断行容忍、幂等去重一律原样。
// 出口面经 store.ts 原样 re-export（GlobalSeq／EventStream／SegmentMeta／SegmentsIndex 现名可用）。
//
// 依赖面：base 叶（读写原语＋gzipP/gunzipP＋payloadRefOf）＋node 内建；BusEvent 走类型面。
import fs from "node:fs";
import fsp from "node:fs/promises"; // RLY-02：归档热路径读写出事件循环（验收门「p95 无长尾」）
import path from "node:path";
import { gunzipSync } from "node:zlib";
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
  /** 归档完成时校验通过的字节长度（t-0471 P2-4：坏归档不致水位虚高——watermark 贡献按
   *  盘上实际 size 比对，截断/篡改的 gz 不进贡献。旧索引条目无此字段＝仅魔数校验兜底）。 */
  gz_bytes?: number;
}

export interface SegmentsIndex {
  schema_version: number;
  next_seg: number;
  segments: SegmentMeta[];
}

/** 写侧封段／归档文件名单一真源；读侧另兼容历史 `events-<seg>.jsonl.gz`。 */
export function sealedNameOf(seg: number): string {
  return `events-${seg}.jsonl`;
}

export function archiveNameOf(seg: number): string {
  return `${seg}.jsonl.gz`;
}

export function isArchiveName(name: string): boolean {
  return /^(?:events-)?\d+\.jsonl\.gz$/.test(name);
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
  /** 启动恢复发现的未索引封段；仅这些段需要额外重放，避免旧段覆盖新快照。 */
  private recoveredFiles: string[] = [];
  readonly recoveryWarnings: string[] = [];
  private archiving = false;
  private archiveFailures = 0;
  private onRotated?: () => void; // 轮转后回调（强制快照）

  constructor(readonly workspaceRoot: string, private opts: { segmentSize?: number; activeSegments?: number; onRotated?: () => void } = {}) {
    this.dir = path.join(workspaceRoot, ".agent-bus");
    this.onRotated = opts.onRotated;
    this.index = this.loadIndex();
    this.reconcileSegments();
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

  private segmentStats(file: string, archived = false): { count: number; min_seq: number; max_seq: number } {
    let text = "";
    try {
      text = archived ? gunzipSync(fs.readFileSync(file)).toString("utf8") : fs.readFileSync(file, "utf8");
    } catch {
      return { count: 0, min_seq: 0, max_seq: 0 };
    }
    let count = 0;
    let min = Number.POSITIVE_INFINITY;
    let max = 0;
    for (const line of text.split("\n")) {
      if (line === "") continue;
      try {
        const ev = JSON.parse(line) as { seq?: unknown };
        if (typeof ev.seq !== "number" || !Number.isFinite(ev.seq)) continue;
        count += 1;
        min = Math.min(min, ev.seq);
        max = Math.max(max, ev.seq);
      } catch { /* 坏行容忍；统计只采可信 seq */ }
    }
    return { count, min_seq: count > 0 ? min : 0, max_seq: max };
  }

  /** 索引是提示，磁盘是权威：补录 rename 后未提交的封段，并纠正错位指针。 */
  private reconcileSegments(): void {
    if (!fs.existsSync(this.dir)) return;
    let changed = false;
    const names = fs.readdirSync(this.dir);
    for (const name of names) {
      const m = /^events-(\d+)\.jsonl$/.exec(name);
      if (!m) continue;
      const seg = Number(m[1]);
      const file = sealedNameOf(seg);
      const full = path.join(this.dir, file);
      const stats = this.segmentStats(full);
      const entry = this.index.segments.find((s) => s.seg === seg);
      if (!entry) {
        this.index.segments.push({ seg, min_seq: stats.min_seq, max_seq: stats.max_seq, file, archived: false });
        this.recoveredFiles.push(full);
        this.recoveryWarnings.push(`补录未索引封段 ${file}`);
        changed = true;
        continue;
      }
      if (entry.file === file) {
        if (stats.count > 0 && (entry.min_seq !== stats.min_seq || entry.max_seq !== stats.max_seq)) {
          entry.min_seq = stats.min_seq;
          entry.max_seq = stats.max_seq;
          changed = true;
        }
        continue;
      }
      const existingFull = path.join(this.dir, entry.file);
      const existingStats = fs.existsSync(existingFull) ? this.segmentStats(existingFull) : { count: 0, min_seq: 0, max_seq: 0 };
      if (stats.count > 0 && stats.count >= existingStats.count) {
        entry.file = file;
        entry.min_seq = stats.min_seq;
        entry.max_seq = stats.max_seq;
        entry.archived = false;
        this.recoveredFiles.push(full);
        this.recoveryWarnings.push(`纠正封段指针 ${entry.file}（保留 ${stats.count} 行）`);
        changed = true;
      } else if (stats.count > 0) {
        const dup = `${file}.dup-${Date.now()}`;
        fs.renameSync(full, path.join(this.dir, dup));
        this.recoveryWarnings.push(`重复段号 ${seg} 行数较少，保留为 ${dup}`);
      }
    }

    const archiveDir = path.join(this.dir, "archive");
    if (fs.existsSync(archiveDir)) {
      for (const name of fs.readdirSync(archiveDir)) {
        if (!isArchiveName(name)) continue;
        const m = /^(?:events-)?(\d+)\.jsonl\.gz$/.exec(name);
        if (!m) continue;
        const seg = Number(m[1]);
        const entry = this.index.segments.find((s) => s.seg === seg);
        if (entry?.archived) continue;
        const stats = this.segmentStats(path.join(archiveDir, name), true);
        if (!entry) {
          this.index.segments.push({ seg, min_seq: stats.min_seq, max_seq: stats.max_seq, file: sealedNameOf(seg), archived: true });
          this.recoveryWarnings.push(`补录未索引归档 ${name}`);
          changed = true;
        } else if (!fs.existsSync(path.join(this.dir, entry.file))) {
          entry.archived = true;
          entry.min_seq = stats.min_seq;
          entry.max_seq = stats.max_seq;
          this.recoveryWarnings.push(`封段缺失，改记归档 ${name}`);
          changed = true;
        }
      }
    }

    const maxSeg = this.index.segments.reduce((max, s) => Math.max(max, s.seg), 0);
    if (this.index.next_seg <= maxSeg) {
      this.index.next_seg = maxSeg + 1;
      changed = true;
    }
    if (changed) {
      const backup = `${this.metaFile()}.pre-recovery`;
      if (fs.existsSync(this.metaFile()) && !fs.existsSync(backup)) fs.copyFileSync(this.metaFile(), backup);
      this.saveIndex();
    }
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

  /** 启动重放：当前段＋恢复发现的未索引封段；按 seq 排序、event_id 去重。 */
  replay(seenEventIds: Set<string>): { recovered: BusEvent[]; truncatedTail: boolean } {
    const cur = this.index.segments.find((s) => !s.archived && s.file === "events.jsonl");
    const currentFile = this.currentFile();
    const files = [currentFile, ...this.recoveredFiles.filter((f) => f !== currentFile)];
    const items: Array<{ event: BusEvent; isCurrent: boolean }> = [];
    let truncatedTail = false;
    for (const file of files) {
      const r = readJsonl<BusEvent>(file);
      truncatedTail = truncatedTail || r.truncatedTail;
      for (const event of r.rows) items.push({ event, isCurrent: file === currentFile });
    }
    items.sort((a, b) => a.event.seq - b.event.seq);
    const recovered: BusEvent[] = [];
    let currentCount = 0;
    for (const { event, isCurrent } of items) {
      if (seenEventIds.has(event.event_id)) continue; // 幂等去重（§7.2）
      seenEventIds.add(event.event_id);
      this.events.push(event);
      recovered.push(event);
      if (isCurrent) {
        currentCount += 1;
        if (event.seq > this.currentMaxSeq) this.currentMaxSeq = event.seq;
        if (this.currentMinSeq === 0 || event.seq < this.currentMinSeq) this.currentMinSeq = event.seq;
      }
    }
    this.currentCount = currentCount;
    if (cur) {
      cur.min_seq = this.currentMinSeq || cur.min_seq;
      cur.max_seq = this.currentMaxSeq || cur.max_seq;
    }
    this.recoveredFiles = [];
    return { recovered, truncatedTail };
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
      const sealedName = sealedNameOf(cur.seg);
      const target = path.join(this.dir, sealedName);
      if (fs.existsSync(target)) {
        const dup = `${sealedName}.dup-${Date.now()}`;
        fs.renameSync(target, path.join(this.dir, dup));
        this.recoveryWarnings.push(`轮转目标已存在，旧封段保留为 ${dup}`);
      }
      fs.renameSync(this.currentFile(), target);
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
    // 异步：压在写路径上会卡一次 bus_progress（R-3）。RLY-02（t-0468）补：段**读**与归档**写**
    // 也出热路径——readFileSync/writeFileSync 大段（可达数 MB）同样阻塞事件循环，验收门
    // 「归档期间 bus_progress p95 无长尾」要求读写全程异步（fs.promises）。
    void (async () => {
      try {
        const src = path.join(this.dir, oldest.file);
        const destDir = path.join(this.dir, "archive");
        await fsp.mkdir(destDir, { recursive: true });
        const gz = path.join(destDir, archiveNameOf(oldest.seg));
        const raw = await fsp.readFile(src);
        const packed = await gzipP(raw);
        // 归档写也走 temp+rename 原子替换（半写 gz 是坏归档的直接来源——「坏归档不致水位虚高」
        // 验收门的上游减量：损坏概率从「半写常驻」降到「几乎零」，readJsonlGz 校验仍保留兜底）
        const tmpGz = `${gz}.tmp-${process.pid}`;
        await fsp.writeFile(tmpGz, packed);
        await fsp.rename(tmpGz, gz);
        // 校验通过才允许视为已归档（风险缓解：gzip 校验；原段 unlink 亦在校验后）
        const check = await readJsonlGz<BusEvent>(gz);
        const rawRows = raw.toString("utf8").split("\n").filter((l) => l !== "").length;
        if (check.rows.length === rawRows) {
          oldest.archived = true;
          oldest.gz_bytes = packed.length; // P2-4：可信归档的字节基线（watermark 贡献按此对账）
          this.saveIndex();
          try {
            await fsp.unlink(src); // 校验通过后删原段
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

  /** A12：该工作区 watermark 缺口贡献 = 最后已归档段 max_seq + 1；从未归档 → 0。
   *  RLY-02（t-0471 P2-4）：「坏归档不致水位虚高」的读侧判据——贡献只数**盘上可信**的归档。
   *  可信形态两择（生产归档产物＝archive/<seg>.jsonl.gz；直放封段的旧形态＝<seg>.jsonl.gz /
   *  events-<seg>.jsonl.gz 兼容读面，segmentStats 同口径）：
   *  · archive 内 gz：魔数坏、字节长度与归档基线不符（截断/篡改）→ 不进贡献；
   *  · 目录根直放封段（历史/外部写入形态）：存在即计（与 reconcileSegments「补录未索引归档」
   *    同立场——磁盘在就别装看不见），坏内容有 segmentStats 的坏行容忍兜底。
   *  索引 archived 标记是提示，磁盘是权威。截断/半写 gz 因此抬不动水位。 */
  watermarkContribution(): number {
    const archived = this.index.segments.filter((s) => s.archived);
    let max = 0;
    for (const s of archived) {
      const f = path.join(this.dir, "archive", archiveNameOf(s.seg));
      try {
        const buf = fs.readFileSync(f);
        if (buf.length < 2 || buf[0] !== 0x1f || buf[1] !== 0x8b) continue; // 坏归档（截断/非 gzip）
        if (typeof s.gz_bytes === "number" && s.gz_bytes > 0 && buf.length !== s.gz_bytes) continue; // 字节基线不符（截断/篡改）
      } catch {
        // archive 内无 gz：查**索引 file 字段直指**的盘上文件（历史/外部写入形态：acc-28⑨ 用
        // `events.1.jsonl` 直放目录根——file 字段是唯一权威指针，按它找；指针上的文件在盘即计，
        // 与 reconcileSegments「封段缺失，改记归档」补录立场一致）。真不在盘才安全侧跳过。
        const alt = path.join(this.dir, s.file);
        try {
          if (!fs.existsSync(alt)) continue;
        } catch {
          continue;
        }
      }
      if (s.max_seq > max) max = s.max_seq;
    }
    return max === 0 ? 0 : max + 1;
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
