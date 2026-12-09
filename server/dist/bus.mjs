var __defProp = Object.defineProperty;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __esm = (fn, res, err) => function __init() {
  if (err) throw err[0];
  try {
    return fn && (res = (0, fn[__getOwnPropNames(fn)[0]])(fn = 0)), res;
  } catch (e) {
    throw err = [e], e;
  }
};
var __export = (target, all) => {
  for (var name in all)
    __defProp(target, name, { get: all[name], enumerable: true });
};

// src/store/base.ts
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { gzip, gunzip } from "node:zlib";
import { promisify } from "node:util";
function isPayloadGcExpiredByMtime(mtimeMs, now = Date.now(), maxAgeMs = DEFAULTS.payloadGcAgeMs) {
  return typeof mtimeMs === "number" && Number.isFinite(mtimeMs) && now - mtimeMs > maxAgeMs;
}
function readJson(file) {
  try {
    const text = fs.readFileSync(file, "utf8").replace(/^\uFEFF/, "");
    return JSON.parse(text);
  } catch {
    return null;
  }
}
function writeJsonAtomic(file, obj, mode) {
  const dir = path.dirname(file);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = `${file}.tmp-${process.pid}-${crypto.randomBytes(3).toString("hex")}`;
  const fd = fs.openSync(tmp, "w", mode ?? 438);
  try {
    fs.writeSync(fd, JSON.stringify(obj), 0, "utf8");
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  fs.renameSync(tmp, file);
  if (process.platform !== "win32") {
    let dirFd = null;
    try {
      dirFd = fs.openSync(dir, fs.constants.O_RDONLY | (fs.constants.O_DIRECTORY ?? 0));
      fs.fsyncSync(dirFd);
    } catch {
    } finally {
      if (dirFd !== null) fs.closeSync(dirFd);
    }
  }
}
function appendJsonlLine(file, obj) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.appendFileSync(file, JSON.stringify(obj) + "\n", "utf8");
}
function readJsonl(file, opts) {
  const out = { rows: [], truncatedTail: false };
  let raw;
  try {
    raw = opts?.gzip ? gunzipP === void 0 ? Buffer.alloc(0) : fs.readFileSync(file) : fs.readFileSync(file);
  } catch {
    return out;
  }
  const text = raw.toString("utf8");
  if (text.length === 0) return out;
  const lines = text.split("\n");
  const last = lines[lines.length - 1] ?? "";
  if (last !== "") out.truncatedTail = true;
  const body = out.truncatedTail ? lines.slice(0, -1) : lines.slice(0, -1);
  for (const line of body) {
    if (line === "") continue;
    try {
      out.rows.push(JSON.parse(line));
    } catch {
      out.truncatedTail = true;
    }
  }
  return out;
}
function readJsonlStream(file, opts = {}) {
  const out = { rows: [], truncatedTail: false };
  const chunkSize = opts.chunkSize ?? 1 << 20;
  let fd;
  try {
    fd = fs.openSync(file, "r");
  } catch {
    return out;
  }
  const buf = Buffer.allocUnsafe(chunkSize);
  let carry = "";
  const picky = opts.preFilter !== void 0 && opts.preFilter !== "";
  const emit = (line) => {
    if (line === "") return;
    if (picky && !line.includes(opts.preFilter)) return;
    try {
      const row = JSON.parse(line);
      if (opts.onRow) opts.onRow(row);
      else out.rows.push(row);
    } catch {
      out.truncatedTail = true;
    }
  };
  try {
    for (; ; ) {
      const n = fs.readSync(fd, buf, 0, chunkSize, null);
      if (n <= 0) break;
      const text = carry + buf.toString("utf8", 0, n);
      const lines = text.split("\n");
      carry = lines.pop() ?? "";
      for (const line of lines) emit(line);
    }
    if (carry !== "") {
      out.truncatedTail = true;
    }
  } finally {
    fs.closeSync(fd);
  }
  return out;
}
async function readJsonlGz(file, opts) {
  const out = { rows: [], truncatedTail: false };
  let raw;
  try {
    raw = await gunzipP(fs.readFileSync(file));
  } catch {
    return out;
  }
  const text = raw.toString("utf8");
  const lines = text.split("\n");
  const BATCH = 2e3;
  for (let i = 0; i < lines.length - 1; i++) {
    if (i > 0 && i % BATCH === 0) {
      await new Promise((r) => setImmediate(r));
      opts?.onYield?.();
    }
    const line = lines[i];
    if (!line) continue;
    try {
      out.rows.push(JSON.parse(line));
    } catch {
      out.truncatedTail = true;
    }
  }
  return out;
}
function sha256hex(s) {
  return crypto.createHash("sha256").update(s, "utf8").digest("hex");
}
function truncateUtf8(s, maxBytes) {
  const buf = Buffer.from(s, "utf8");
  if (buf.length <= maxBytes) return s;
  let cut = maxBytes;
  while (cut > 0 && (buf[cut] & 192) === 128) cut--;
  return buf.subarray(0, cut).toString("utf8");
}
function payloadRefOf(eventId) {
  return `events/${eventId}.json`;
}
var gzipP, gunzipP, SCHEMA_VERSION, DEFAULTS;
var init_base = __esm({
  "src/store/base.ts"() {
    "use strict";
    gzipP = promisify(gzip);
    gunzipP = promisify(gunzip);
    SCHEMA_VERSION = 1;
    DEFAULTS = {
      port: 17341,
      leaseTtlMs: 6e5,
      // D1 600s
      scanIntervalMs: 3e4,
      // 30s 扫描
      taskIdleTtlMs: 36e5,
      // A10 空闲 TTL 3600s
      onlineWindowMs: 6e5,
      // 在线判定 last_seen < 600s（与 lease TTL 数值独立）
      bridgeStaleWindowMs: 6e5,
      // 桥心跳停跳判定窗：bridge_seen_at 停 600s＝桥死高置信（桥 tick 为分钟级，连 miss 十个周期；与 onlineWindowMs 数值同但语义独立——桥存活≠会接单，两窗可分别调）
      maxHops: 4,
      maxConcurrentDelegations: 8,
      // per delegator
      segmentSizeEvents: 5e4,
      // 50k 事件/段
      activeSegments: 2,
      // 当前段 + 上一段
      bootstrapRecentEvents: 20,
      // since=0 → 最近 20 条
      incrementalLimit: 50,
      // 增量上限 50 条
      payloadExternalThresholdBytes: 512,
      // payload 超阈值外置
      snapshotEveryEvents: 200,
      // 快照节奏：每 200 事件或 60s
      snapshotEveryMs: 6e4,
      hooksLogMaxBytes: 10 * 1024 * 1024,
      // 10 MB × 3
      hooksLogKeep: 3,
      reasonTruncateBytes: 200,
      // A11-b 台账 reason 截断
      summaryTruncateBytes: 80,
      // A11 台账 summary 截断
      recentEventsInDT: 3,
      // DT recent_events ≤3
      delegatedUpdatesCap: 30,
      // token P0（2026-11-22 常政「都开始完成」批）：DT delegated_updates ≤30 条（取最新，超出 truncated 标记总数）——长期运行代理的终态行无界增长是 digest 最大失血点
      unclaimedAlarmMs: 6e5,
      // 停滞告警①（清账批「都开始完成」#3）：名下 ready 定向单超 10 分钟无人认领——三唤醒通道（值守/面板/桥）全哑才走得到这， DT stall_warnings 提示查链
      // 批 0（自主链拟案 v4 §3.2／t-0195）：裁决发现项上限——8 条×120 字是入参契约的硬边界，
      // 落 DEFAULTS 单一来源（tools.ts zod 与 opComplete 服务端复核都读它，防两处漂移）。
      verdictFindingsMax: 8,
      verdictFindingTextMax: 120,
      // 批 1（自主链 v4 §3.3.5／§3.3.9）：链单上限＝同 root 在飞接续单 ≤8（沿用并发上限值）；
      // to_sid 时限降级阈值 5 分钟（与催办同阈值、可配 config.chain_to_sid_timeout_ms）。
      chainMaxLinks: 8,
      chainToSidTimeoutMs: 3e5,
      // 批 1b（自主链 v4 §3.6）：催办阈值——建单/断租后 5 分钟无人接手即催（可配 config.chain_nudge_timeout_ms，
      // 与 to_sid 时限同 5 分钟）；催办间隔下限 3 分钟（可配 config.chain_nudge_interval_ms）；每单最多 2 次。
      chainNudgeTimeoutMs: 3e5,
      chainNudgeIntervalMs: 18e4,
      chainNudgeMaxPerTask: 2,
      // 每单最多 2 次催办（v4 §3.6），第 3 次不建——之后交给 A10 回收
      // 修红单 t-0205（P2-2）：催办单自身 TTL＝15 分钟，**显著小于源单 A10 TTL（1h）**——旧值 1h 恒
      // 先于源单被回收＋「每源单 1 张在飞」占满名额 ⇒ chainNudgeMaxPerTask:2 实测退化为恒 1 次
      // （t-0204 检单 §三 P2-2 定谳）。15min＜间隔闸 3min 之上有充足的「撤销→再催」窗口，第 2 次催办
      // 在自然时间轴上可达；催办单短命也符合「催办是瞬时提醒不是任务」的语义。
      nudgeTtlMs: 9e5,
      // 甲案定向催办面（IDE 关闭检测批·2026-12-03 常政御批「批准」承左相 t-0421 他案一）：①c 从链单
      // 扩到**定向单**——建单 30 分钟无人认领即催（催办/撤销/忙席顺延/预算全套复用；阈值取 372 单认领
      // 滞后 p95=11min 之外的 30min、离 A10 回收 60min 留 30min 救援窗——左相 t-0421 量化；可配
      // config.directed_nudge_timeout_ms）；每受方同时在飞定向催办 ≤2（防洪水闸——非链定向单占比
      // 384/403，扩面后无上限＝受方被催办淹没）。
      directedNudgeTimeoutMs: 18e5,
      directedNudgeMaxInflightPerSeat: 2,
      chainAcceptanceMax: 3,
      // bus_delegate acceptance 条数上限（§3.2：「≤3 条、条条可检」）
      leaseExpireWarnMs: 6e5,
      // 停滞告警②：名下租约剩余 <10 分钟到期——长活断租即停摆（t-0158/t-0163 断租实弹），提示 progress 续约或重领 lease_ms=3600
      payloadGcAgeMs: 7 * 864e5
      // 外置 payload GC（2026-11-23 常政裁定「终态 7 天 GC」）：外置 payload 文件 mtime 超 7 天即清（payload 写入后不再更新，mtime=写入时刻；7 天外的重放/补账面可接受丢失——审计主面在台账行与 artifacts）
    };
  }
});

// src/store/config.ts
import fs2 from "node:fs";
import path2 from "node:path";
function brokenConfigLoad(message, portOnDisk) {
  const intent = portOnDisk !== null ? `\uFF08\u76D8\u4E0A\u7AEF\u53E3\u610F\u56FE\u503C ${portOnDisk} \u672A\u91C7\u7528\uFF09` : "";
  return {
    cfg: { schema_version: SCHEMA_VERSION, port: DEFAULTS.port, auto_chain: false },
    warnings: [`${message}${intent}\u2014\u2014\u6309\u9ED8\u8BA4\u7AEF\u53E3 ${DEFAULTS.port} \u8D77\u3001\u603B\u95F8\u6309\u300C\u5173\u300D\uFF08auto_chain=false\uFF09\u9632\u9759\u9ED8\u5F00\uFF1B\u4FEE\u597D config.json \u540E bus restart \u751F\u6548`],
    portUntrusted: true,
    portOnDisk
  };
}
function loadConfigChecked(home) {
  const file = path2.join(home, "config.json");
  let text;
  try {
    text = fs2.readFileSync(file, "utf8");
  } catch {
    return { cfg: { schema_version: SCHEMA_VERSION, port: DEFAULTS.port }, warnings: [], portUntrusted: false, portOnDisk: null };
  }
  let raw;
  try {
    raw = JSON.parse(text.replace(/^\uFEFF/, ""));
  } catch (e) {
    const portHint = /"port"\s*:\s*"?(\d+)"?/.exec(text)?.[1];
    return brokenConfigLoad(`config.json \u89E3\u6790\u5931\u8D25\uFF08${e instanceof Error ? e.message : String(e)}\uFF09`, portHint !== void 0 ? Number(portHint) : null);
  }
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    return brokenConfigLoad(`config.json \u9876\u5C42\u4E0D\u662F\u5408\u6CD5\u914D\u7F6E\u5BF9\u8C61\uFF08${raw === null ? "null" : Array.isArray(raw) ? "\u6570\u7EC4" : `\u5B57\u7B26\u4E32/\u6570\u503C`}\uFF09`, null);
  }
  const warnings = [];
  const cfg = { schema_version: SCHEMA_VERSION, port: DEFAULTS.port, ...raw };
  let portUntrusted = false;
  let portOnDisk = null;
  if (cfg.port !== void 0 && (typeof cfg.port !== "number" || !Number.isInteger(cfg.port) || cfg.port < 1 || cfg.port > 65535)) {
    const n = typeof cfg.port === "number" ? cfg.port : Number(cfg.port);
    portOnDisk = Number.isFinite(n) ? n : null;
    warnings.push(`config.json \u7684 port \u5199\u4E86\u4F46\u975E\u6CD5\uFF08${JSON.stringify(cfg.port)}\uFF0C\u987B 1\u201365535 \u7684\u6574\u6570\uFF09\u2014\u2014\u6309\u9ED8\u8BA4\u7AEF\u53E3 ${DEFAULTS.port} \u8D77`);
    portUntrusted = true;
    cfg.port = DEFAULTS.port;
  } else if (typeof cfg.port === "number") {
    portOnDisk = cfg.port;
  }
  const boolFlags = [
    { key: "auto_chain", safe: false, label: "\u603B\u95F8\u6309\u300C\u5173\u300D\uFF08\u9ED8\u8BA4\u5F00\uFF0C\u975E\u6CD5\u5FC5\u987B\u663E\u5F0F\u6309\u5173\u9632\u9759\u9ED8\u5F00\uFF09" },
    { key: "strict_session", safe: void 0, label: "\u6309\u300C\u5173\u300D" },
    { key: "resolve_ws_auto", safe: void 0, label: "\u6309\u300C\u5173\u300D" },
    { key: "as_tag_infer", safe: void 0, label: "\u6309\u9ED8\u8BA4\u300C\u5F00\u300D" },
    { key: "bootstrap_enabled", safe: void 0, label: "\u6309\u9ED8\u8BA4\u300C\u5F00\u300D\uFF08SECURITY \xA73 \u94F8\u9020\u5F00\u53E3\u5F00\u5173\u2014\u2014\u975E\u6CD5\u5220\u952E\u56DE\u843D\u5F00\uFF0C\u9632\u8BEF\u914D\u9759\u9ED8\u5173\u65AD\u65B0\u4EBA\u81EA\u94F8\u901A\u9053\uFF09" }
  ];
  for (const f of boolFlags) {
    const v = cfg[f.key];
    if (v !== void 0 && typeof v !== "boolean") {
      warnings.push(`config.json \u7684 ${f.key} \u5199\u4E86\u4F46\u7C7B\u578B\u975E\u6CD5\uFF08${JSON.stringify(v)}\uFF09\u2014\u2014${f.label}`);
      if (f.safe === void 0) delete cfg[f.key];
      else cfg[f.key] = f.safe;
    }
  }
  for (const key of ["chain_to_sid_timeout_ms", "chain_nudge_timeout_ms", "chain_nudge_interval_ms", "directed_nudge_timeout_ms"]) {
    const v = cfg[key];
    if (v !== void 0 && (typeof v !== "number" || !Number.isFinite(v) || v <= 0)) {
      warnings.push(`config.json \u7684 ${key} \u5199\u4E86\u4F46\u975E\u6CD5\uFF08${JSON.stringify(v)}\uFF09\u2014\u2014\u6309\u9ED8\u8BA4\u503C`);
    }
  }
  if (cfg.path_guard_mode !== void 0 && cfg.path_guard_mode !== "enforce" && cfg.path_guard_mode !== "warn") {
    warnings.push(`config.json \u7684 path_guard_mode \u5199\u4E86\u4F46\u975E\u6CD5\uFF08${JSON.stringify(cfg.path_guard_mode)}\uFF0C\u53EA\u8BA4 "enforce"/"warn"\uFF09\u2014\u2014\u6309\u5B89\u5168\u5411\u300Cenforce\u300D\u751F\u6548\uFF08\u89C2\u5BDF\u671F\u987B\u663E\u5F0F\u5199 "warn"\uFF09`);
    delete cfg.path_guard_mode;
  }
  if (cfg.path_guard_allow !== void 0) {
    const v = cfg.path_guard_allow;
    if (!Array.isArray(v) || v.some((x) => typeof x !== "string" || x.trim() === "")) {
      warnings.push(`config.json \u7684 path_guard_allow \u5199\u4E86\u4F46\u975E\u6CD5\uFF08\u987B\u4E3A\u5B57\u7B26\u4E32\u6570\u7EC4\uFF09\u2014\u2014\u6309\u7A7A allowlist \u751F\u6548`);
      delete cfg.path_guard_allow;
    }
  }
  if (cfg.wake_outbox_enabled !== void 0 && typeof cfg.wake_outbox_enabled !== "boolean") {
    warnings.push(`config.json \u7684 wake_outbox_enabled \u5199\u4E86\u4F46\u975E\u6CD5\uFF08\u987B\u5E03\u5C14\uFF1Bfalse\uFF1D\u56DE\u5C3E\u7A97\u6A21\u5F0F\uFF09\u2014\u2014\u6309\u9ED8\u8BA4 true\uFF08outbox \u5728\u4F4D\uFF09\u751F\u6548`);
    delete cfg.wake_outbox_enabled;
  }
  if (cfg.bootstrap_rate_limit !== void 0 && (typeof cfg.bootstrap_rate_limit !== "number" || !Number.isInteger(cfg.bootstrap_rate_limit) || cfg.bootstrap_rate_limit < 0)) {
    warnings.push(`config.json \u7684 bootstrap_rate_limit \u5199\u4E86\u4F46\u975E\u6CD5\uFF08\u987B \u22650 \u6574\u6570\uFF1B0\uFF1D\u5173\u95ED\u9650\u6D41\uFF09\u2014\u2014\u6309\u9ED8\u8BA4 20 \u751F\u6548`);
    delete cfg.bootstrap_rate_limit;
  }
  const unknown = Object.keys(cfg).filter((k) => !CONFIG_KNOWN_KEYS.has(k));
  if (unknown.length > 0) warnings.push(`config.json \u6709\u4E0D\u8BA4\u8BC6\u7684\u952E\uFF1A${unknown.join("\u3001")}\u2014\u2014\u662F\u62FC\u5199\u9519\u8FD8\u662F\u5176\u4ED6\u7248\u672C\u952E\uFF1F\u523B\u610F\u4FDD\u7559\u8BF7\u79FB\u8FDB _flag_notes \u767B\u8BB0\u4E3A\u6709\u610F\u5FFD\u7565`);
  return { cfg, warnings, portUntrusted, portOnDisk };
}
function loadConfig(home) {
  return loadConfigChecked(home).cfg;
}
function saveConfig(home, port, strictSession) {
  const file = path2.join(home, "config.json");
  const prev = readJson(file);
  if (prev === null && fs2.existsSync(file)) {
    throw new Error(`config.json \u89E3\u6790\u5931\u8D25\u2014\u2014saveConfig \u62D2\u7EDD\u6574\u5199\uFF08\u9632\u51B2\u6389\u7528\u6237\u914D\u7F6E\uFF09\uFF1B\u4FEE\u597D config.json \u540E\u91CD\u8BD5`);
  }
  const carry = strictSession !== void 0 ? strictSession : prev?.strict_session;
  const merged = { ...prev ?? {}, schema_version: SCHEMA_VERSION, port, ...carry !== void 0 ? { strict_session: carry } : {} };
  writeJsonAtomic(file, merged);
}
var CONFIG_KNOWN_KEYS;
var init_config = __esm({
  "src/store/config.ts"() {
    "use strict";
    init_base();
    CONFIG_KNOWN_KEYS = /* @__PURE__ */ new Set([
      "schema_version",
      "port",
      "strict_session",
      "resolve_ws_auto",
      "as_tag_infer",
      "auto_chain",
      "bootstrap_enabled",
      "chain_to_sid_timeout_ms",
      "chain_nudge_timeout_ms",
      "chain_nudge_interval_ms",
      "directed_nudge_timeout_ms",
      "_flag_notes",
      // SX-01（Phase 2 线 A①／方案卷 §五.3／§五.6 回滚面）：
      //   path_guard_mode＝"enforce"（默认，越界即拒）|"warn"（观察期只告警不拒——先观察再切 enforce）；
      //   path_guard_allow＝额外允许根（跨工作区显式 allowlist，方案卷 §五.3「跨工作区需显式 allowlist 配置」）。
      "path_guard_mode",
      "path_guard_allow",
      // SX-02（Phase 2 线 B③）：/bootstrap 每分钟新铸上限（默认 20；0＝关闭限流回旧态；幂等复用不计额）
      "bootstrap_rate_limit",
      // RLY-01（Phase 2 线 A②／方案卷 §五·RLY-01 回滚面）：durable outbox 总闸。
      // 缺省 true（outbox 在位＝投递不依赖日志尾窗）；false＝全链路不写不读，回尾窗模式（回滚面）。
      "wake_outbox_enabled"
    ]);
  }
});

// src/store/segments.ts
import fs3 from "node:fs";
import fsp from "node:fs/promises";
import path3 from "node:path";
import { gunzipSync } from "node:zlib";
function accStatsInto(acc, minRef, ev) {
  if (typeof ev.seq !== "number" || !Number.isFinite(ev.seq)) return;
  acc.count += 1;
  if (ev.kind === "task.created") acc.created_count += 1;
  if (ev.seq < minRef.v) minRef.v = ev.seq;
  if (ev.seq > acc.max_seq) acc.max_seq = ev.seq;
  if (typeof ev.task_id === "string") {
    const m = /^t-(\d+)$/.exec(ev.task_id);
    if (m) {
      const n = Number(m[1]);
      if (Number.isFinite(n) && n > acc.max_task_num) acc.max_task_num = n;
    }
  }
}
function sealedNameOf(seg) {
  return `events-${seg}.jsonl`;
}
function archiveNameOf(seg) {
  return `${seg}.jsonl.gz`;
}
function isArchiveName(name) {
  return /^(?:events-)?\d+\.jsonl\.gz$/.test(name);
}
var GlobalSeq, EventStream;
var init_segments = __esm({
  "src/store/segments.ts"() {
    "use strict";
    init_base();
    GlobalSeq = class {
      constructor(file) {
        this.file = file;
        const saved = readJson(file);
        if (saved) {
          this.value = saved.seq ?? 0;
          this.taskCounter = saved.task_counter ?? 0;
        }
      }
      file;
      value = 0;
      taskCounter = 0;
      dirty = false;
      get current() {
        return this.value;
      }
      next() {
        this.value += 1;
        this.dirty = true;
        return this.value;
      }
      nextTaskId() {
        this.taskCounter += 1;
        this.dirty = true;
        this.persist();
        return `t-${String(this.taskCounter).padStart(4, "0")}`;
      }
      /** 快照节奏持久化（恢复取 max(seq.json, 各流最大值)，允许滞后） */
      persist() {
        if (!this.dirty) return;
        writeJsonAtomic(this.file, {
          seq: this.value,
          task_counter: this.taskCounter,
          schema_version: SCHEMA_VERSION
        });
        this.dirty = false;
      }
      /** 恢复期抬底（各工作区流最大值可能大于 seq.json） */
      advanceTo(n) {
        if (n > this.value) {
          this.value = n;
          this.dirty = true;
        }
      }
      /** 恢复期抬底·任务号同口径（历史缺口自愈：seq.json 回退/丢失时按已知任务行抬回，杜绝跨工作区双号） */
      advanceTaskCounter(n) {
        if (n > this.taskCounter) {
          this.taskCounter = n;
          this.dirty = true;
        }
      }
    };
    EventStream = class {
      // 轮转后回调（强制快照）
      constructor(workspaceRoot, opts = {}) {
        this.workspaceRoot = workspaceRoot;
        this.opts = opts;
        this.dir = path3.join(workspaceRoot, ".agent-bus");
        this.onRotated = opts.onRotated;
        this.index = this.loadIndex();
        this.reconcileSegments();
        this.openCurrent();
      }
      workspaceRoot;
      opts;
      dir;
      // <workspace_root>/.agent-bus
      index;
      fd = null;
      currentCount = 0;
      currentMinSeq = 0;
      currentMaxSeq = 0;
      /** 内存索引（§15.3 尺子 ≈200 B/事件）：活跃段事件 */
      events = [];
      // 【HX-04 崩点三返工 t-0483】原 recoveredFiles（"启动恢复发现的未索引封段"）已删除：
      // 补窗后的重放面按「索引段 × 快照水位」统一判定，是它的严格超集，且**尊重水位**——
      // 保留它反而成了一条绕过水位的旁路：max_seq ≤ coveredSeq 的段若经 recoveredFiles 进重放面，
      // 会把快照里已推进的任务用更旧的 created 打回 ready。一条机制、一个判据，不留第二条路。
      recoveryWarnings = [];
      archiving = false;
      archiveFailures = 0;
      onRotated;
      metaFile() {
        return path3.join(this.dir, "segments.json");
      }
      loadIndex() {
        const saved = readJson(this.metaFile());
        if (saved && Array.isArray(saved.segments)) return saved;
        const cur = path3.join(this.dir, "events.jsonl");
        let nextSeg = 1;
        const segments = [];
        if (fs3.existsSync(cur)) {
          const r = readJsonl(cur);
          if (r.rows.length > 0) {
            segments.push({
              seg: 1,
              min_seq: Math.min(...r.rows.map((e) => e.seq)),
              max_seq: Math.max(...r.rows.map((e) => e.seq)),
              file: "events.jsonl",
              archived: false
            });
            nextSeg = 2;
          }
        }
        return { schema_version: SCHEMA_VERSION, next_seg: nextSeg, segments };
      }
      /**
       * 段统计（QX-01 子项①③）。**流式逐行**——旧版 `readFileSync().toString().split("\n")`
       * 同时持有 Buffer＋整串＋行数组三份全量副本，正是 10 万事件 RSS 高的主因之一。
       *
       * 顺带产出 max_task_num：把「扫段算任务号高水位」并进同一趟读（原来 bus.ts 另起一次
       * readFileSync 全扫，同一批字节读两遍）。行级 substring 预筛后才 parse，控制成本。
       */
      segmentStats(file, archived = false) {
        if (archived) {
          let text = "";
          try {
            text = gunzipSync(fs3.readFileSync(file)).toString("utf8");
          } catch {
            return { count: 0, min_seq: 0, max_seq: 0, max_task_num: 0, created_count: 0 };
          }
          const acc2 = { count: 0, min_seq: 0, max_seq: 0, max_task_num: 0, created_count: 0 };
          const minRef2 = { v: Number.POSITIVE_INFINITY };
          for (const line of text.split("\n")) {
            if (line === "") continue;
            let ev;
            try {
              ev = JSON.parse(line);
            } catch {
              continue;
            }
            accStatsInto(acc2, minRef2, ev);
          }
          acc2.min_seq = acc2.count > 0 ? minRef2.v : 0;
          return acc2;
        }
        const acc = { count: 0, min_seq: 0, max_seq: 0, max_task_num: 0, created_count: 0 };
        const minRef = { v: Number.POSITIVE_INFINITY };
        readJsonlStream(file, {
          onRow: (ev) => {
            accStatsInto(acc, minRef, ev);
          }
        });
        acc.min_seq = acc.count > 0 ? minRef.v : 0;
        return acc;
      }
      /**
       * QX-01 子项③：元数据可信则复用，否则全扫一次。
       *
       * 命中条件＝「条目里已存了 event_count/max_task_num，且盘上字节数与 mtime 都与记录一致」。
       * 两者都对得上就说明这段自上次统计后没被动过，没必要再读一遍——10 万事件 4 段各全扫
       * 一次正是启动慢的主因。**不信 min/max_seq 能代替**：它们无法推导 max_task_num。
       */
      statsFor(entry2, file, archived = false) {
        const full = path3.join(this.dir, file);
        let size = -1;
        let mtime = -1;
        try {
          const st = fs3.statSync(full);
          size = st.size;
          mtime = st.mtimeMs;
        } catch {
          return { count: 0, min_seq: 0, max_seq: 0, max_task_num: 0, created_count: 0 };
        }
        if (entry2 && typeof entry2.event_count === "number" && typeof entry2.max_task_num === "number" && typeof entry2.created_count === "number" && entry2.meta_bytes === size && entry2.meta_mtime_ms === mtime) {
          return {
            count: entry2.event_count,
            min_seq: entry2.min_seq,
            max_seq: entry2.max_seq,
            max_task_num: entry2.max_task_num,
            created_count: entry2.created_count
          };
        }
        const stats = this.segmentStats(full, archived);
        if (entry2) {
          entry2.event_count = stats.count;
          entry2.max_task_num = stats.max_task_num;
          entry2.created_count = stats.created_count;
          entry2.meta_bytes = size;
          entry2.meta_mtime_ms = mtime;
        }
        return stats;
      }
      /** 索引是提示，磁盘是权威：补录 rename 后未提交的封段，并纠正错位指针。 */
      reconcileSegments() {
        if (!fs3.existsSync(this.dir)) return;
        let changed = false;
        const names = fs3.readdirSync(this.dir);
        for (const name of names) {
          const m = /^events-(\d+)\.jsonl$/.exec(name);
          if (!m) continue;
          const seg = Number(m[1]);
          const file = sealedNameOf(seg);
          const full = path3.join(this.dir, file);
          const entry2 = this.index.segments.find((s) => s.seg === seg);
          const stats = this.statsFor(entry2, file);
          if (!entry2) {
            this.index.segments.push({
              seg,
              min_seq: stats.min_seq,
              max_seq: stats.max_seq,
              file,
              archived: false
            });
            this.recoveryWarnings.push(`\u8865\u5F55\u672A\u7D22\u5F15\u5C01\u6BB5 ${file}`);
            changed = true;
            continue;
          }
          if (entry2.file === file) {
            if (stats.count > 0 && (entry2.min_seq !== stats.min_seq || entry2.max_seq !== stats.max_seq)) {
              entry2.min_seq = stats.min_seq;
              entry2.max_seq = stats.max_seq;
              changed = true;
            }
            continue;
          }
          const existingFull = path3.join(this.dir, entry2.file);
          const existingStats = fs3.existsSync(existingFull) ? this.statsFor(void 0, entry2.file) : { count: 0, min_seq: 0, max_seq: 0, max_task_num: 0 };
          if (stats.count > 0 && stats.count >= existingStats.count) {
            entry2.file = file;
            entry2.min_seq = stats.min_seq;
            entry2.max_seq = stats.max_seq;
            entry2.archived = false;
            this.recoveryWarnings.push(`\u7EA0\u6B63\u5C01\u6BB5\u6307\u9488 ${entry2.file}\uFF08\u4FDD\u7559 ${stats.count} \u884C\uFF09`);
            changed = true;
          } else if (stats.count > 0) {
            const dup = `${file}.dup-${Date.now()}`;
            fs3.renameSync(full, path3.join(this.dir, dup));
            this.recoveryWarnings.push(`\u91CD\u590D\u6BB5\u53F7 ${seg} \u884C\u6570\u8F83\u5C11\uFF0C\u4FDD\u7559\u4E3A ${dup}`);
          }
        }
        const archiveDir = path3.join(this.dir, "archive");
        if (fs3.existsSync(archiveDir)) {
          for (const name of fs3.readdirSync(archiveDir)) {
            if (!isArchiveName(name)) continue;
            const m = /^(?:events-)?(\d+)\.jsonl\.gz$/.exec(name);
            if (!m) continue;
            const seg = Number(m[1]);
            const entry2 = this.index.segments.find((s) => s.seg === seg);
            if (entry2?.archived) continue;
            const stats = this.statsFor(entry2, name, true);
            if (!entry2) {
              this.index.segments.push({
                seg,
                min_seq: stats.min_seq,
                max_seq: stats.max_seq,
                file: sealedNameOf(seg),
                archived: true
              });
              this.recoveryWarnings.push(`\u8865\u5F55\u672A\u7D22\u5F15\u5F52\u6863 ${name}`);
              changed = true;
            } else if (!fs3.existsSync(path3.join(this.dir, entry2.file))) {
              entry2.archived = true;
              entry2.min_seq = stats.min_seq;
              entry2.max_seq = stats.max_seq;
              this.recoveryWarnings.push(`\u5C01\u6BB5\u7F3A\u5931\uFF0C\u6539\u8BB0\u5F52\u6863 ${name}`);
              changed = true;
            }
          }
        }
        for (const s of this.index.segments) {
          if (typeof s.event_count !== "number" || typeof s.max_task_num !== "number" || typeof s.created_count !== "number")
            changed = true;
        }
        const maxSeg = this.index.segments.reduce((max, s) => Math.max(max, s.seg), 0);
        if (this.index.next_seg <= maxSeg) {
          this.index.next_seg = maxSeg + 1;
          changed = true;
        }
        if (changed) {
          const backup = `${this.metaFile()}.pre-recovery`;
          if (fs3.existsSync(this.metaFile()) && !fs3.existsSync(backup)) fs3.copyFileSync(this.metaFile(), backup);
          this.saveIndex();
        }
      }
      saveIndex() {
        writeJsonAtomic(this.metaFile(), this.index);
      }
      currentFile() {
        return path3.join(this.dir, "events.jsonl");
      }
      openCurrent() {
        const cur = this.index.segments.find((s) => !s.archived && s.file === "events.jsonl");
        if (cur) {
          this.currentCount = -1;
          this.currentMinSeq = cur.min_seq;
          this.currentMaxSeq = cur.max_seq;
        } else {
          fs3.mkdirSync(this.dir, { recursive: true });
          this.currentCount = 0;
          this.currentMinSeq = 0;
          this.currentMaxSeq = 0;
          if (!fs3.existsSync(this.currentFile())) fs3.writeFileSync(this.currentFile(), "", "utf8");
          this.index.segments.push({
            seg: this.index.next_seg,
            min_seq: 0,
            max_seq: 0,
            file: "events.jsonl",
            archived: false
          });
          this.index.next_seg += 1;
          this.saveIndex();
        }
        if (this.fd !== null) fs3.closeSync(this.fd);
        this.fd = fs3.openSync(this.currentFile(), "a");
      }
      /** 当前段行数（openCurrent 的 -1 哨兵在 replay 后消解） */
      get currentSegmentCount() {
        return this.currentCount;
      }
      /**
       * 启动重放：当前段 ＋ 恢复发现的未索引封段 ＋ **快照未覆盖的已索引封段**；按 seq 排序、event_id 去重。
       *
       * 第三个面是 HX-04 崩点三的补窗（t-0483）。崩点三盘面：rotate 的 saveIndex 已提交（封段进索引）、
       * onRotated 的强制快照还没写就崩。此时重启——封段「已索引」故旧实现在补录/纠正分支之外一律跳过，
       * 而 state.json 又停在上一次快照（比封段更旧）→ 封段里那批任务两头落空，静默丢态（实测一次 49 条）。
       *
       * 定界用快照自带的水位 coveredSeq（见 SnapshotStore）：只补 max_seq > coveredSeq 的封段。
       * 为什么必须定界、不能一律全重放：applyEventToTasks 对 task.created 是**整条重建**，
       * 重放一个比快照更旧的 created 会把已推进到 claimed/completed 的任务打回 ready——
       * 「多读一段」不是保守，是错。故「快照覆盖到哪」必须由写侧记下、读侧照办。
       *
       * coveredSeq 缺省（旧快照无此字段）＝0 → 全部非归档封段都进重放面。这是安全侧的退化：
       * 事件流是权威、顺序重放后终态与流一致，只是比增量慢；宁可慢一拍，不可静默丢。
       *
       * 归档段不在重放面（gz 解压重放成本高且快照水位必已越过它们——归档只发生在活跃段之外）。
       */
      replay(seenEventIds, coveredSeq = 0, onRawRow) {
        const cur = this.index.segments.find((s) => !s.archived && s.file === "events.jsonl");
        const currentFile = this.currentFile();
        const gapFiles = [];
        for (const s of this.index.segments) {
          if (s.archived || s.file === "events.jsonl") continue;
          if (s.max_seq <= coveredSeq) continue;
          const full = path3.join(this.dir, s.file);
          if (!fs3.existsSync(full)) continue;
          gapFiles.push(full);
        }
        const files = [currentFile, ...gapFiles.filter((f) => f !== currentFile)];
        const items = [];
        let truncatedTail = false;
        for (const file of files) {
          const isCur = file === currentFile;
          const r = readJsonlStream(file, {
            onRow: (event) => {
              items.push({ event, isCurrent: isCur });
              onRawRow?.(event, isCur);
            }
          });
          truncatedTail = truncatedTail || r.truncatedTail;
        }
        items.sort((a, b) => a.event.seq - b.event.seq);
        const recovered = [];
        let currentCount = 0;
        let curCreated = 0;
        for (const { event, isCurrent } of items) {
          if (seenEventIds.has(event.event_id)) continue;
          seenEventIds.add(event.event_id);
          this.events.push(event);
          recovered.push(event);
          if (isCurrent) {
            currentCount += 1;
            if (event.kind === "task.created") curCreated += 1;
            if (event.seq > this.currentMaxSeq) this.currentMaxSeq = event.seq;
            if (this.currentMinSeq === 0 || event.seq < this.currentMinSeq) this.currentMinSeq = event.seq;
          }
        }
        this.currentCount = currentCount;
        if (cur) {
          cur.min_seq = this.currentMinSeq || cur.min_seq;
          cur.max_seq = this.currentMaxSeq || cur.max_seq;
          cur.event_count = currentCount;
          cur.created_count = curCreated;
          cur.meta_bytes = void 0;
          cur.meta_mtime_ms = void 0;
          this.saveIndex();
        }
        return { recovered, truncatedTail, gapSegments: gapFiles.map((f) => path3.basename(f)) };
      }
      /** 追加事件（无 fsync）；超阈值 payload 外置；满段触发切段 */
      append(ev) {
        let out = ev;
        const payload = ev.payload;
        if (payload !== void 0) {
          const size = Buffer.byteLength(JSON.stringify(payload), "utf8");
          if (size > DEFAULTS.payloadExternalThresholdBytes) {
            const rel = payloadRefOf(ev.event_id);
            const payloadFile = path3.join(this.dir, rel);
            writeJsonAtomic(payloadFile, payload);
            const payloadMtimeMs = fs3.statSync(payloadFile).mtimeMs;
            out = { ...ev, payload: void 0, payload_ref: rel, payload_mtime_ms: payloadMtimeMs };
          }
        }
        appendJsonlLine(this.currentFile(), out);
        this.events.push(out);
        this.currentCount += 1;
        if (this.currentMinSeq === 0) this.currentMinSeq = out.seq;
        this.currentMaxSeq = out.seq;
        const cur = this.index.segments.find((s) => !s.archived && s.file === "events.jsonl");
        if (cur) {
          cur.max_seq = this.currentMaxSeq;
          cur.event_count = (cur.event_count ?? 0) + 1;
          if (out.kind === "task.created") cur.created_count = (cur.created_count ?? 0) + 1;
          const tid = out.task_id;
          if (typeof tid === "string") {
            const m = /^t-(\d+)$/.exec(tid);
            if (m) {
              const n = Number(m[1]);
              if (Number.isFinite(n) && n > (cur.max_task_num ?? 0)) cur.max_task_num = n;
            }
          }
        }
        if (this.currentCount >= (this.opts.segmentSize ?? DEFAULTS.segmentSizeEvents)) this.rotate();
      }
      /** 切段（R-3 顺序）；完成后强制快照回调；最老非归档段异步 gzip */
      rotate() {
        if (this.fd !== null) {
          fs3.closeSync(this.fd);
          this.fd = null;
        }
        const cur = this.index.segments.find((s) => !s.archived && s.file === "events.jsonl");
        if (cur && this.currentCount > 0) {
          const sealedName = sealedNameOf(cur.seg);
          const target = path3.join(this.dir, sealedName);
          if (fs3.existsSync(target)) {
            const dup = `${sealedName}.dup-${Date.now()}`;
            fs3.renameSync(target, path3.join(this.dir, dup));
            this.recoveryWarnings.push(`\u8F6E\u8F6C\u76EE\u6807\u5DF2\u5B58\u5728\uFF0C\u65E7\u5C01\u6BB5\u4FDD\u7559\u4E3A ${dup}`);
          }
          fs3.renameSync(this.currentFile(), target);
          cur.file = sealedName;
          try {
            const st = fs3.statSync(target);
            cur.meta_bytes = st.size;
            cur.meta_mtime_ms = st.mtimeMs;
          } catch {
          }
        }
        fs3.writeFileSync(this.currentFile(), "", "utf8");
        this.currentCount = 0;
        this.currentMinSeq = 0;
        this.currentMaxSeq = 0;
        this.index.segments.push({
          seg: this.index.next_seg,
          min_seq: 0,
          max_seq: 0,
          file: "events.jsonl",
          archived: false
        });
        this.index.next_seg += 1;
        this.saveIndex();
        this.fd = fs3.openSync(this.currentFile(), "a");
        this.onRotated?.();
        this.archiveOldestIfNeeded();
      }
      nonArchived() {
        return this.index.segments.filter((s) => !s.archived);
      }
      archiveOldestIfNeeded() {
        const keep = this.opts.activeSegments ?? DEFAULTS.activeSegments;
        const cands = this.nonArchived();
        if (cands.length <= keep || this.archiving) return;
        if (this.archiveFailures >= 3) return;
        const oldest = cands[0];
        this.archiving = true;
        void (async () => {
          try {
            const src = path3.join(this.dir, oldest.file);
            const destDir = path3.join(this.dir, "archive");
            await fsp.mkdir(destDir, { recursive: true });
            const gz = path3.join(destDir, archiveNameOf(oldest.seg));
            const raw = await fsp.readFile(src);
            const packed = await gzipP(raw);
            const tmpGz = `${gz}.tmp-${process.pid}`;
            await fsp.writeFile(tmpGz, packed);
            await fsp.rename(tmpGz, gz);
            const check = await readJsonlGz(gz);
            const rawRows = raw.toString("utf8").split("\n").filter((l) => l !== "").length;
            if (check.rows.length === rawRows) {
              oldest.archived = true;
              oldest.gz_bytes = packed.length;
              this.saveIndex();
              try {
                await fsp.unlink(src);
              } catch {
              }
              const cutoff = oldest.max_seq;
              for (let i = this.events.length - 1; i >= 0; i--) {
                if ((this.events[i]?.seq ?? 0) <= cutoff) this.events.splice(i, 1);
              }
            } else {
              this.archiveFailures += 1;
            }
          } catch {
            this.archiveFailures += 1;
          } finally {
            this.archiving = false;
            const more = this.nonArchived();
            if (more.length > keep && this.archiveFailures < 3) this.archiveOldestIfNeeded();
          }
        })();
      }
      /** 等待在途归档归零（fixture 确定性 / 关停前落盘；生产路径不调用） */
      async quiesce(timeoutMs = 5e3) {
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
      watermarkContribution() {
        const archived = this.index.segments.filter((s) => s.archived);
        let max = 0;
        for (const s of archived) {
          const f = path3.join(this.dir, "archive", archiveNameOf(s.seg));
          try {
            const buf = fs3.readFileSync(f);
            if (buf.length < 2 || buf[0] !== 31 || buf[1] !== 139) continue;
            if (typeof s.gz_bytes === "number" && s.gz_bytes > 0 && buf.length !== s.gz_bytes) continue;
          } catch {
            const alt = path3.join(this.dir, s.file);
            try {
              if (!fs3.existsSync(alt)) continue;
            } catch {
              continue;
            }
          }
          if (s.max_seq > max) max = s.max_seq;
        }
        return max === 0 ? 0 : max + 1;
      }
      segmentsInfo() {
        return this.index.segments.map((s) => ({ ...s }));
      }
      close() {
        if (this.fd !== null) {
          fs3.closeSync(this.fd);
          this.fd = null;
        }
      }
    };
  }
});

// src/store/snapshot.ts
import path4 from "node:path";
function isTerminalStatus(status) {
  return status === "completed" || status === "failed" || status === "cancelled" || status === "expired";
}
function stubOf(t) {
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
    ...t.chain !== void 0 ? { chain: t.chain } : {},
    ...t.chain_via !== void 0 ? { chain_via: t.chain_via } : {},
    ...t.chain_stalled === true ? { chain_stalled: true } : {},
    ...t.nudge === true ? { nudge: true } : {},
    // 批 1b：催办单标记活过 stub（过期回收后审计面仍可辨 nudge 单）
    ...t.lease_notice === true ? { lease_notice: true } : {},
    // #2 分账标记活过 stub（同上理由，t-0391 P1-1 绑定件）
    ...t.last_holder_sid !== void 0 ? { last_holder_sid: t.last_holder_sid } : {},
    // 修红单 t-0205：断租催办受方真据活过 stub（终态后审计面可查原持有会话）
    // 以下为 Task 接口必填的占位（终态后无写路径、无读取消费方——见拟案 v2 §2.2 消费方表）
    intent: "",
    created_at: t.created_at,
    ttl: t.ttl,
    lease_epoch: t.lease_epoch,
    schema_version: t.schema_version
  };
}
var SnapshotStore;
var init_snapshot = __esm({
  "src/store/snapshot.ts"() {
    "use strict";
    init_base();
    SnapshotStore = class {
      /** 取当前全局 seq 的回调（由装配方注入；store 层不反向依赖 bus 层） */
      constructor(workspaceRoot, seqOf = () => 0) {
        this.seqOf = seqOf;
        this.file = path4.join(workspaceRoot, ".agent-bus", "state.json");
        const saved = readJson(this.file);
        if (saved && Array.isArray(saved.tasks)) this.tasks = saved.tasks;
        if (saved && typeof saved.covered_seq === "number" && Number.isFinite(saved.covered_seq)) this.coveredSeq = saved.covered_seq;
      }
      seqOf;
      lastWrittenAt = 0;
      eventsSince = 0;
      file;
      /** 初始快照（供重放前的底座；「快照 + 活跃段重放」＝完整状态） */
      tasks = [];
      /**
       * 本快照覆盖到的事件 seq 水位（HX-04 崩点三）：写快照那一刻的全局 seq。
       * 语义＝「seq ≤ 本值的事件，其效果已全部体现在 tasks 里」。重放据此定界：
       * 只需补 seq > 本值的封段，旧段一律不重放（避免旧段覆盖新快照——applyEventToTasks
       * 对 task.created 是整条重建，重放更早的 created 会把新状态打回 ready）。
       * 旧快照无此字段＝0＝「不知道覆盖到哪」→ 按全量非归档段重放（安全侧：事件流是权威，
       * 顺序重放后终态与事件流一致，只是慢一拍）。
       */
      coveredSeq = 0;
      markEvent() {
        this.eventsSince += 1;
      }
      /** 每 200 事件或 60s 落盘（轮转后由 onRotated 强制） */
      maybeWrite(allTasks, now, force = false) {
        const due = force || this.eventsSince >= DEFAULTS.snapshotEveryEvents || now - this.lastWrittenAt >= DEFAULTS.snapshotEveryMs;
        if (!due) return false;
        this.write(allTasks, now);
        return true;
      }
      write(allTasks, now) {
        const tasks = allTasks.map((t) => isTerminalStatus(t.status) ? stubOf(t) : t);
        this.coveredSeq = this.seqOf();
        writeJsonAtomic(this.file, { schema_version: SCHEMA_VERSION, generated_at: new Date(now).toISOString(), covered_seq: this.coveredSeq, tasks });
        this.eventsSince = 0;
        this.lastWrittenAt = now;
      }
    };
  }
});

// src/store.ts
import fs4 from "node:fs";
import path5 from "node:path";
function processAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === "EPERM";
  }
}
function acquireBusLock(lockFile, content) {
  fs4.mkdirSync(path5.dirname(lockFile), { recursive: true });
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const fd = fs4.openSync(lockFile, "wx");
      try {
        fs4.writeSync(fd, JSON.stringify(content, null, 1), 0, "utf8");
      } finally {
        fs4.closeSync(fd);
      }
      return { ok: true };
    } catch (e) {
      if (e.code !== "EEXIST") throw e;
      const existing = readJson(lockFile);
      if (existing && existing.pid && processAlive(existing.pid)) {
        return { ok: false, reason: "held", existing };
      }
      try {
        fs4.unlinkSync(lockFile);
      } catch {
      }
    }
  }
  return { ok: false, reason: "contention" };
}
function releaseBusLock(lockFile, pid) {
  const cur = readJson(lockFile);
  if (cur && cur.pid === pid) fs4.unlinkSync(lockFile);
}
function gcExternalPayloadsWithDigest(workspaceRoot, maxAgeMs = DEFAULTS.payloadGcAgeMs, now = Date.now()) {
  const dir = path5.join(workspaceRoot, ".agent-bus", "events");
  let names;
  try {
    names = fs4.readdirSync(dir);
  } catch {
    return { removed: 0, digested: 0 };
  }
  const digestFile = path5.join(dir, "payload-digests.jsonl");
  let removed = 0;
  let digested = 0;
  for (const name of names) {
    if (!name.endsWith(".json") || name === "payload-digests.jsonl") continue;
    const file = path5.join(dir, name);
    try {
      const st = fs4.statSync(file);
      if (!isPayloadGcExpiredByMtime(st.mtimeMs, now, maxAgeMs)) continue;
      let payload;
      try {
        payload = JSON.parse(fs4.readFileSync(file, "utf8"));
      } catch {
      }
      if (payload && typeof payload.intent === "string" && payload.intent !== "") {
        const row = {
          event_id: name.replace(/\.json$/, ""),
          task_id: typeof payload.task_id === "string" ? payload.task_id : void 0,
          to: typeof payload.to === "string" ? payload.to : void 0,
          intent_head: payload.intent.slice(0, 200),
          digested_at: new Date(now).toISOString()
        };
        fs4.appendFileSync(digestFile, JSON.stringify(row) + "\n", "utf8");
        digested += 1;
      } else if (payload && typeof payload.summary === "string" && payload.summary.trim() !== "") {
        const rawSummary = payload.summary;
        const summaryHead = truncateUtf8(rawSummary, 800);
        const row = {
          event_id: name.replace(/\.json$/, ""),
          digest_type: "terminal",
          summary_head: summaryHead,
          ...summaryHead.length < rawSummary.length ? { summary_truncated: true } : {},
          ...typeof payload.verdict === "string" && payload.verdict !== "" ? { verdict: payload.verdict } : {},
          ...typeof payload.result_ref === "string" && payload.result_ref !== "" ? { result_ref: payload.result_ref } : {},
          digested_at: new Date(now).toISOString()
        };
        fs4.appendFileSync(digestFile, JSON.stringify(row) + "\n", "utf8");
        digested += 1;
      }
      fs4.unlinkSync(file);
      removed += 1;
    } catch {
    }
  }
  return { removed, digested };
}
function eventToLedgerRow(ev, task) {
  const kindToTerminal = {
    "task.completed": "completed",
    "task.failed": "failed",
    "task.cancelled": "cancelled",
    "task.expired": "expired"
  };
  const terminal = kindToTerminal[ev.kind];
  if (!terminal) return null;
  const payload = ev.payload ?? {};
  const row = {
    seq: ev.seq,
    task_id: ev.task_id ?? "",
    workspace_root: ev.workspace_root,
    terminal,
    delegator: payload.delegator ?? task?.delegator ?? "",
    delegatee: payload.delegatee ?? task?.delegatee ?? "",
    at: ev.ts,
    schema_version: SCHEMA_VERSION
  };
  if (terminal === "completed") {
    const rr = payload.result_ref ?? task?.result_ref;
    if (rr) row.result_ref = rr;
    const sum = payload.summary;
    if (sum) row.summary = truncateUtf8(sum, DEFAULTS.summaryTruncateBytes);
  }
  if (terminal === "failed") {
    const reason = payload.reason;
    if (reason) row.reason = truncateUtf8(reason, DEFAULTS.reasonTruncateBytes);
  }
  if (payload.verdict !== void 0) row.verdict = payload.verdict;
  if (Array.isArray(payload.findings)) row.findings = payload.findings;
  if (ev.session_tag !== void 0) row.session_tag = ev.session_tag;
  return row;
}
function loadWorkspacesFile(home) {
  return readJson(path5.join(home, "workspaces.json")) ?? { schema_version: SCHEMA_VERSION, workspaces: [] };
}
function saveWorkspacesFile(home, data) {
  writeJsonAtomic(path5.join(home, "workspaces.json"), data);
}
function loadPrincipals(home) {
  return readJson(path5.join(home, "principals.json")) ?? { schema_version: SCHEMA_VERSION, principals: [], issued: [] };
}
function savePrincipals(home, data) {
  writeJsonAtomic(path5.join(home, "principals.json"), data);
}
function loadTokensFile(home) {
  const d = readJson(path5.join(home, "tokens.json"));
  return d && d.tokens && typeof d.tokens === "object" ? d : { schema_version: SCHEMA_VERSION, tokens: {} };
}
function saveTokensFile(home, data) {
  writeJsonAtomic(path5.join(home, "tokens.json"), data, 384);
}
function sha256TokenHex(token) {
  return sha256hex(token);
}
function migratePlainTokens(home) {
  const pf = loadPrincipals(home);
  const plain = pf.issued.filter((i) => typeof i.token === "string" && i.token !== "");
  if (plain.length === 0) return;
  const tf = loadTokensFile(home);
  for (const i of plain) {
    const key = `${i.ide}:${i.name}`;
    tf.tokens[key] = { token: i.token, agent_id: i.agent_id, at: i.at };
    i.token_hash = i.token_hash ?? sha256TokenHex(i.token);
    delete i.token;
  }
  saveTokensFile(home, tf);
  savePrincipals(home, pf);
}
function normDutyEntry(raw) {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return null;
  const r = raw;
  if (!isNonEmptyStr(r.seat) || !isNonEmptyStr(r.seal) || !isNonEmptyStr(r.agent_id) || !isNonEmptyStr(r.tag)) return null;
  return {
    seat: r.seat,
    seal: r.seal,
    agent_id: r.agent_id,
    tag: r.tag,
    claimed_at: isNonEmptyStr(r.claimed_at) ? r.claimed_at : "",
    ...isNonEmptyStr(r.session_id) ? { session_id: r.session_id } : {},
    ...isNonEmptyStr(r.workspace) ? { workspace: r.workspace } : {},
    ...r.acting === true ? { acting: true } : {},
    ...isNonEmptyStr(r.bridge_seen_at) ? { bridge_seen_at: r.bridge_seen_at } : {}
    // P-0 件 1 白名单同扩
  };
}
function normSupersededEntry(raw) {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return null;
  const r = raw;
  if (!isNonEmptyStr(r.tag) || !isNonEmptyStr(r.seat)) return null;
  return {
    tag: r.tag,
    seat: r.seat,
    // 键名归一（t-0199）：桥写 superseded_at/superseded_by，server 白名单只认 at/retired_by——
    // 不归一则桥路径条目回写后 at 空串/retired_by 丢；规范键 at/by 优先（人挂印路径 server 自写），
    // 无规范键时回落桥键名（与 P-0 迁移映射 store.ts:1325-1326 同向）。
    at: isNonEmptyStr(r.at) ? r.at : isNonEmptyStr(r.superseded_at) ? r.superseded_at : "",
    by: isNonEmptyStr(r.by) ? r.by : "",
    ...isNonEmptyStr(r.superseded_reason) ? { superseded_reason: r.superseded_reason } : {},
    ...isNonEmptyStr(r.retired_by) ? { retired_by: r.retired_by } : isNonEmptyStr(r.superseded_by) ? { retired_by: r.superseded_by } : {},
    ...isNonEmptyStr(r.session_id) ? { session_id: r.session_id } : {},
    // 白名单同扩（批 2 前置·t-0196）：不扩＝桥写入的 sid 读盘即剥，持有史材料落不了盘
    ...isNonEmptyStr(r.agent_id) ? { agent_id: r.agent_id } : {},
    // 白名单并扩（修红单·t-0199）：乙案第一判据比对材料（左相检单 P1-1——只加 sid＝只备半份材料）
    ...isNonEmptyStr(r.workspace) ? { workspace: r.workspace } : {}
    // 白名单并扩（修红单·t-0199）：乙案第二判据「席位×工作区」的 workspace 半边
  };
}
function loadDuty(home) {
  const saved = readJson(path5.join(home, "duty.json"));
  if (!saved) return { schema_version: SCHEMA_VERSION, duty: [], superseded: [] };
  const duty = [];
  const superseded = [];
  let dropped = 0;
  if (Array.isArray(saved.duty)) {
    for (const raw of saved.duty) {
      const e = normDutyEntry(raw);
      if (e) duty.push(e);
      else dropped += 1;
    }
  } else if (saved.duty !== void 0) {
    dropped += 1;
  }
  if (Array.isArray(saved.superseded)) {
    for (const raw of saved.superseded) {
      const e = normSupersededEntry(raw);
      if (e) superseded.push(e);
      else dropped += 1;
    }
  } else if (saved.superseded !== void 0) {
    dropped += 1;
  }
  return { schema_version: SCHEMA_VERSION, duty, superseded, ...dropped > 0 ? { dropped } : {} };
}
function saveDuty(home, data) {
  writeJsonAtomic(path5.join(home, "duty.json"), { schema_version: data.schema_version, duty: data.duty, superseded: data.superseded });
}
function onDutyResidueCount(home) {
  const raw = readJson(path5.join(home, "on-duty.json"));
  if (!raw || !Array.isArray(raw.duty)) return 0;
  return raw.duty.filter((e) => e !== null && typeof e === "object" && isNonEmptyStr(e.seat)).length;
}
function dutyMtimeOf(home) {
  try {
    return fs4.statSync(path5.join(home, "duty.json")).mtimeMs;
  } catch {
    return null;
  }
}
function principalsMtimeOf(home) {
  try {
    return fs4.statSync(path5.join(home, "principals.json")).mtimeMs;
  } catch {
    return null;
  }
}
function normWsKeyMini(raw) {
  let p = String(raw ?? "").replace(/\\/g, "/").trim();
  while (p.length > 3 && p.endsWith("/")) p = p.slice(0, -1);
  return p.toLowerCase();
}
function migrateOnDutyToDuty(home, opts = {}) {
  const report = { performed: false, replacedSameKey: [], migrated: [], supersededMerged: 0, renamed: false, concurrentWriteDetected: false, lines: [] };
  const onDutyPath = path5.join(home, "on-duty.json");
  const raw = readJson(onDutyPath);
  if (!raw) {
    report.reason = "no-p1-file";
    return report;
  }
  const p1Duty = Array.isArray(raw.duty) ? raw.duty : [];
  const p1Superseded = Array.isArray(raw.superseded) ? raw.superseded : [];
  const p1Live = p1Duty.filter(
    (e) => e !== null && typeof e === "object" && !Array.isArray(e) && isNonEmptyStr(e.seat) && isNonEmptyStr(e.seal) && isNonEmptyStr(e.agent_id) && isNonEmptyStr(e.tag)
  );
  if (p1Live.length === 0) {
    report.reason = "no-live-entries";
    return report;
  }
  const snapshotCount = p1Live.length;
  const p2 = loadDuty(home);
  const keyOf = (seat, ws) => `${seat}|${normWsKeyMini(ws)}`;
  const wsOf = (e) => isNonEmptyStr(e.workspace) ? String(e.workspace) : void 0;
  const finalMap = /* @__PURE__ */ new Map();
  for (const e of p2.duty) {
    const rec = e;
    finalMap.set(keyOf(rec.seat, wsOf(rec)), rec);
  }
  const p2SeatsNoWs = new Set(
    p2.duty.filter((d) => !isNonEmptyStr(d.workspace)).map((d) => d.seat)
  );
  for (const e of p1Live) {
    if (!wsOf(e) && p2SeatsNoWs.has(e.seat) && !finalMap.has(keyOf(e.seat, void 0))) {
      report.lines.push(`\u26A0 \u540C\u5E2D\u65E0 workspace \u53CC\u6761\u9884\u8B66\uFF1A${e.seat} \u5728 P1/P2 \u5404\u6709\u65E0 workspace \u6761\u76EE\uFF08\u952E\u4E0D\u540C\u4E0D\u66FF\u6362\uFF09\u2014\u2014\u6865\u8DEF\u7531\u53EF\u80FD\u53D6\u9519\uFF0C\u5EFA\u8BAE\u91CD\u70B9\u536F\u7ACB\u5168\u5B57\u6BB5\u6761\u76EE`);
    }
    const key = keyOf(e.seat, wsOf(e));
    const existing = finalMap.get(key);
    if (existing !== void 0) {
      const conflict = existing.tag !== e.tag;
      report.replacedSameKey.push({
        seat: e.seat,
        workspace: wsOf(e),
        p1_tag: String(e.tag),
        p2_tag: String(existing.tag),
        conflict
      });
      report.lines.push(
        `\u540C\u952E\u4EE5 P1 \u4E3A\u51C6\u66FF\u6362\uFF1A${e.seat}\uFF08ws=${wsOf(e) ?? "\u65E0"}\uFF09P1 tag=${String(e.tag)} \u2190 P2 tag=${String(existing.tag)}${conflict ? "\u3010\u4E24\u8868 tag \u4E0D\u4E00\u81F4\u3011" : ""}acting=${e.acting === true ? "true(\u4EE3\u5F53)" : "false"}`
      );
    } else {
      report.migrated.push({ seat: e.seat, workspace: wsOf(e), ...e.acting === true ? { acting: true } : {} });
      report.lines.push(`\u8FC1\u5165\uFF1A${e.seat}\uFF08ws=${wsOf(e) ?? "\u65E0"} tag=${String(e.tag)} acting=${e.acting === true ? "true(\u4EE3\u5F53)" : "false"}\uFF09`);
    }
    finalMap.set(key, e);
  }
  const mergedSuperseded = p2.superseded.map((s) => s);
  for (const rawS of p1Superseded) {
    if (rawS === null || typeof rawS !== "object" || Array.isArray(rawS)) continue;
    const s = rawS;
    if (!isNonEmptyStr(s.tag) || !isNonEmptyStr(s.seat)) continue;
    mergedSuperseded.push({
      ...s,
      ...isNonEmptyStr(s.superseded_at) ? { at: s.superseded_at } : {},
      ...isNonEmptyStr(s.superseded_by) ? { retired_by: s.superseded_by } : {}
    });
    report.supersededMerged += 1;
  }
  if (report.supersededMerged > 0) report.lines.push(`superseded \u5408\u5E76\u8FFD\u52A0 ${report.supersededMerged} \u6761\uFF08superseded_reason \u539F\u540D\u4FDD\u7559\uFF0Fsuperseded_at\u2192at\uFF0Fsuperseded_by\u2192retired_by\uFF09`);
  if (opts.failWrite === true) throw new Error("injected-write-failure (P-0 \u8FC1\u79FB\u6D4B\u8BD5\u6CE8\u5165)");
  writeJsonAtomic(path5.join(home, "duty.json"), { schema_version: SCHEMA_VERSION, duty: [...finalMap.values()], superseded: mergedSuperseded });
  report.performed = true;
  report.lines.push(`P2 \u5DF2\u5199\u5165\uFF08\u5728\u804C ${finalMap.size} \u6761\uFF0Bsuperseded ${mergedSuperseded.length} \u6761\uFF09`);
  const after = readJson(onDutyPath);
  const afterCount = Array.isArray(after?.duty) ? after.duty.filter((e) => e !== null && typeof e === "object").length : -1;
  if (afterCount !== snapshotCount) {
    report.concurrentWriteDetected = true;
    report.lines.push(`\u26A0 P1 \u5728\u8FC1\u79FB\u671F\u95F4\u88AB\u5E76\u53D1\u5199\u5165\uFF08\u5FEB\u7167 ${snapshotCount} \u6761 \u2260 \u73B0\u503C ${afterCount} \u6761\uFF09\u2014\u2014on-duty.json **\u672A**\u6539\u540D\uFF0C\u5269\u4F59\u5DEE\u5F02\u5F85\u4E0B\u8F6E\u8865\u8FC1`);
    return report;
  }
  const migratedPath = path5.join(home, ".migrated-on-duty.json");
  try {
    fs4.renameSync(onDutyPath, migratedPath);
    report.renamed = true;
    report.lines.push(`on-duty.json \u5DF2\u9000\u5F79 \u2192 .migrated-on-duty.json\uFF08\u7559\u5E95\u4E0D\u5220\uFF09`);
  } catch (error) {
    report.lines.push(`\u26A0 on-duty.json \u6539\u540D\u5931\u8D25\uFF08${error instanceof Error ? error.message : String(error)}\uFF09\u2014\u2014P2 \u5DF2\u5199\u6210\u529F\uFF1B\u9762\u677F source \u5224\u636E\u6309\u53CC\u6761\u4EF6\u515C\u5E95\uFF08P1 \u5B58\u5728\u4E14 P2 \u65E0\u5BF9\u5E94\u952E\u624D\u6743\u5A01\uFF09`);
  }
  return report;
}
var TASK_TERMINAL_STATUSES, LedgerStore, HooksLog, isNonEmptyStr;
var init_store = __esm({
  "src/store.ts"() {
    "use strict";
    init_base();
    init_base();
    init_config();
    init_segments();
    init_snapshot();
    TASK_TERMINAL_STATUSES = ["completed", "failed", "cancelled", "expired"];
    LedgerStore = class {
      rows = [];
      seqSet = /* @__PURE__ */ new Set();
      file;
      constructor(workspaceRoot) {
        this.file = path5.join(workspaceRoot, ".agent-bus", "ledger.jsonl");
        const r = readJsonl(this.file);
        for (const row of r.rows) {
          this.rows.push(row);
          this.seqSet.add(row.seq);
        }
      }
      get size() {
        return this.rows.length;
      }
      /** R-4：与终态事件同一处理步骤内先后 append（事件在前、台账在后）；不 fsync（同 S-c） */
      append(row) {
        if (this.seqSet.has(row.seq)) return;
        appendJsonlLine(this.file, row);
        this.rows.push(row);
        this.seqSet.add(row.seq);
      }
      has(seq) {
        return this.seqSet.has(seq);
      }
      /** A10 守卫判据源（t-0173 考据吸收·治标 4.3）：台账只收终态行（append 点＝finishTerminal 同一
       *  处理步骤，R-4），append-only、不经 event_id 去重——事件投影被 replay 吞行时台账仍在
       *  （t-0168 实锚：completed 行 seq 1133 全程在盘，事件投影里被 e1133 撞车吞掉）。行在＝铁证。 */
      hasTerminalEvidence(taskId) {
        return this.rows.some((r) => r.task_id === taskId);
      }
      /** A11-③：无条件从台账推导 —— delegated_updates 的数据源。
       *  保序二分（state GC 批 v2 §1.4）：rows 按 seq **严格增序**——三环保证：append 单调 push＋
       *  reconcile 有序插入（左相 R1 甲案，实弹 [8,5] 教训）＋seqSet 防重（御 R5 补环，property 用例
       *  钉死「重复喂同一行」）。lowerBound 找首个 seq > 阈值；delegator 过滤保持线性（k 小）。 */
      terminalAfter(seq, delegator) {
        let lo = 0;
        let hi = this.rows.length;
        while (lo < hi) {
          const mid = lo + hi >> 1;
          if (this.rows[mid].seq > seq) hi = mid;
          else lo = mid + 1;
        }
        const tail = this.rows.slice(lo);
        return delegator === void 0 ? tail : tail.filter((r) => r.delegator === delegator);
      }
      allRows() {
        return [...this.rows];
      }
      /**
       * F-A11-1 自愈：崩溃点若在「事件 append 之后、台账 append 之前」，重启时依据活跃段
       * 的终态事件补插缺失的台账行并告警（不得静默不等）。返回补插行数。
       */
      reconcile(terminalEvents, taskOf) {
        const inserted = [];
        for (const ev of terminalEvents) {
          if (this.seqSet.has(ev.seq)) continue;
          if (!ev.task_id) continue;
          const task = taskOf(ev.task_id);
          const row = eventToLedgerRow(ev, task);
          if (!row) continue;
          appendJsonlLine(this.file, row);
          const idx = this.rows.findIndex((r) => r.seq > row.seq);
          if (idx === -1) this.rows.push(row);
          else this.rows.splice(idx, 0, row);
          this.seqSet.add(row.seq);
          inserted.push(row);
        }
        return { inserted: inserted.length, rows: inserted };
      }
    };
    HooksLog = class {
      file;
      rotatingMarker;
      maxBytes;
      keep;
      constructor(homeDir, opts = {}) {
        this.file = path5.join(homeDir, "hooks.log");
        this.rotatingMarker = path5.join(homeDir, "hooks.log.rotating");
        this.maxBytes = opts.maxBytes ?? DEFAULTS.hooksLogMaxBytes;
        this.keep = opts.keep ?? DEFAULTS.hooksLogKeep;
      }
      append(line) {
        try {
          fs4.mkdirSync(path5.dirname(this.file), { recursive: true });
          const text = JSON.stringify(line) + "\n";
          fs4.appendFileSync(this.file, text, "utf8");
          this.rotateIfDue();
        } catch {
        }
      }
      /** 滚动单执行者（R-5）：O_EXCL 抢 `hooks.log.rotating`；抢不到就继续 append，不等待 */
      rotateIfDue() {
        let size = 0;
        try {
          size = fs4.statSync(this.file).size;
        } catch {
          return;
        }
        if (size < this.maxBytes) return;
        try {
          fs4.closeSync(fs4.openSync(this.rotatingMarker, "wx"));
        } catch {
          return;
        }
        try {
          const keep = this.keep;
          const oldest = `${this.file}.${keep - 1}`;
          try {
            fs4.unlinkSync(oldest);
          } catch {
          }
          for (let i = keep - 2; i >= 1; i--) {
            const from = `${this.file}.${i}`;
            try {
              fs4.renameSync(from, `${this.file}.${i + 1}`);
            } catch {
            }
          }
          fs4.renameSync(this.file, `${this.file}.1`);
        } finally {
          try {
            fs4.unlinkSync(this.rotatingMarker);
          } catch {
          }
        }
      }
    };
    isNonEmptyStr = (v) => typeof v === "string" && v.trim() !== "";
  }
});

// src/deploy.ts
import fs5 from "node:fs";
import path6 from "node:path";
import crypto2 from "node:crypto";
import { execFileSync } from "node:child_process";
function mintPrincipal(input) {
  const { home, ide } = input;
  const name = input.name ?? ide;
  migratePlainTokens(home);
  const data = loadPrincipals(home);
  const existing = data.issued.find((i) => i.ide === ide && i.name === name);
  if (existing) {
    const t = loadTokensFile(home).tokens[`${ide}:${name}`];
    return { agent_id: existing.agent_id, token: t?.token ?? existing.token ?? "", created: false };
  }
  const prefix = IDE_PREFIX[ide] ?? ide.slice(0, 4).toLowerCase();
  const agent_id = `${prefix}-${crypto2.randomBytes(2).toString("hex")}`;
  const token = crypto2.randomBytes(32).toString("hex");
  const token_hash = crypto2.createHash("sha256").update(token, "utf8").digest("hex");
  data.issued.push({ ide, name, token_hash, agent_id, at: (/* @__PURE__ */ new Date()).toISOString() });
  upsertPrincipal(data, { agent_id, token_hash, ide, capabilities: input.capabilities });
  const tf = loadTokensFile(home);
  tf.tokens[`${ide}:${name}`] = { token, agent_id, at: (/* @__PURE__ */ new Date()).toISOString() };
  saveTokensFile(home, tf);
  savePrincipals(home, data);
  return { agent_id, token, created: true };
}
function bootstrapPrincipal(input) {
  const m = mintPrincipal(input);
  if (m.token !== "") return m;
  const name = input.name ?? input.ide;
  const data = loadPrincipals(input.home);
  data.issued = data.issued.filter((i) => !(i.ide === input.ide && i.name === name));
  savePrincipals(input.home, data);
  return mintPrincipal(input);
}
function upsertPrincipal(data, minted) {
  const found = data.principals.find((p) => p.agent_id === minted.agent_id);
  if (found) return;
  data.principals.push({
    agent_id: minted.agent_id,
    token_hash: minted.token_hash,
    ide: minted.ide,
    capabilities: minted.capabilities,
    cursor: 0,
    workspace_roots: [],
    joined: false,
    // B23：预注册不广播，首请求才发 agent.joined
    created_at: (/* @__PURE__ */ new Date()).toISOString(),
    schema_version: SCHEMA_VERSION
  });
}
function isGitTracked(file) {
  try {
    const abs = path6.resolve(file);
    const dir = path6.dirname(abs);
    const rel = path6.relative(dir, abs).replace(/\\/g, "/");
    const out = execFileSync("git", ["ls-files", "--", rel], { cwd: dir, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
    return out.trim().length > 0;
  } catch {
    return false;
  }
}
function writeMarkedSection(file, sectionText) {
  if (isGitTracked(file)) {
    throw new Error(`\u62D2\u7EDD\u5199\u5165\uFF1A${file} \u88AB git \u8DDF\u8E2A\uFF08token \u4E0D\u5F97\u8FDB\u4EFB\u4F55\u88AB\u8DDF\u8E2A\u6587\u4EF6\uFF0C\u9A8C\u6536 6\uFF09`);
  }
  fs5.mkdirSync(path6.dirname(file), { recursive: true });
  const original = fs5.existsSync(file) ? fs5.readFileSync(file, "utf8") : "";
  const re = new RegExp(`${escapeRegExp(MARK_BEGIN)}[\\s\\S]*?${escapeRegExp(MARK_END)}\\n?`);
  const section = `${MARK_BEGIN}
${sectionText.trimEnd()}
${MARK_END}
`;
  let next;
  if (re.test(original)) {
    next = original.replace(re, section);
  } else {
    next = original + (original.endsWith("\n") || original === "" ? "" : "\n") + section;
  }
  if (next === original) return { written: false };
  const backup = `${file}.agent-bus-backup`;
  if (fs5.existsSync(file)) fs5.copyFileSync(file, backup);
  try {
    fs5.writeFileSync(file, next, "utf8");
    const verify = fs5.readFileSync(file, "utf8");
    if (verify !== next) throw new Error("\u5199\u540E\u56DE\u8BFB\u4E0D\u4E00\u81F4");
    return { written: true };
  } catch (e) {
    fs5.writeFileSync(file, original, "utf8");
    return { written: false, rolledBack: e instanceof Error ? e.message : String(e) };
  }
}
function escapeRegExp(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
function maskToken(token) {
  if (token.length <= 8) return "*".repeat(token.length);
  return `${token.slice(0, 4)}\u2026${token.slice(-4)}\uFF08${token.length} \u4F4D\uFF09`;
}
function snippetFor(ide, name, token, port, opts = {}) {
  const shown = opts.maskToken ? maskToken(token) : token;
  const url = `http://127.0.0.1:${port}/mcp`;
  const header = `Authorization: Bearer ${shown}`;
  switch (ide) {
    case "claude-code":
      return [
        "# \u9996\u9009 CLI\uFF1A",
        `#   claude mcp add --scope user --transport http ${name} ${url} --header "${header}"`,
        "# \u6587\u4EF6\u76F4\u6539\uFF08~/.claude.json \u5EFA\u8BAE\u8D70 CLI\uFF0C\u624B\u6539\u6709\u4E22\u66F4\u65B0\u7ADE\u6001\uFF09\uFF1A",
        JSON.stringify({ mcpServers: { [name]: { type: "http", url, headers: { Authorization: `Bearer ${shown}` } } } }, null, 2)
      ].join("\n");
    case "cursor":
      return ["// .cursor/mcp.json", JSON.stringify({ mcpServers: { [name]: { url, headers: { Authorization: `Bearer ${shown}` } } } }, null, 2)].join("\n");
    case "codex":
      return [
        "# ~/.codex/config.toml\uFF08\u5C3E\u90E8\u8FFD\u52A0\u6052\u5B89\u5168\uFF1B\u4E5F\u53EF codex mcp add\uFF09",
        `[mcp_servers.${name}]`,
        `url = "${url}"`,
        `http_headers = { "Authorization" = "Bearer ${shown}" }`,
        "# startup_timeout_sec \u9ED8\u8BA4 10s\uFF0Cshim \u51B7\u542F\u9700\u663E\u5F0F\u8C03\u5927"
      ].join("\n");
    case "minimax":
      return ["// ~/.minimax/mcp.json\uFF08http/streamable-http/sse \u5747 url+headers\uFF09", JSON.stringify({ mcpServers: { [name]: { type: "http", url, headers: { Authorization: `Bearer ${shown}` } } } }, null, 2)].join("\n");
    default:
      return [`# ${ide}\uFF1A\u901A\u7528 Streamable HTTP \u914D\u7F6E`, `url = "${url}"`, `header = "${header}"`].join("\n");
  }
}
function revokeTxPath(home) {
  return path6.join(home, REVOKE_TX_FILE);
}
function readPendingRevokeTxs(home) {
  let raw;
  try {
    raw = fs5.readFileSync(revokeTxPath(home), "utf8");
  } catch {
    return [];
  }
  const out = [];
  for (const line of raw.split("\n")) {
    if (line.trim() === "") continue;
    try {
      const j = JSON.parse(line);
      if (typeof j.agent_id === "string" && j.agent_id !== "" && j.state === "prepared") {
        out.push({
          txId: typeof j.tx_id === "string" && j.tx_id !== "" ? j.tx_id : `tx-${j.agent_id}`,
          agentId: j.agent_id,
          startedAt: typeof j.started_at === "string" ? j.started_at : ""
        });
      }
    } catch {
      continue;
    }
  }
  return out;
}
function writeRevokeTx(home, agentId, nowIso) {
  fs5.mkdirSync(home, { recursive: true });
  const txId = `tx-${Date.now().toString(36)}-${crypto2.randomBytes(3).toString("hex")}`;
  fs5.appendFileSync(revokeTxPath(home), JSON.stringify({ schema_version: SCHEMA_VERSION, tx_id: txId, agent_id: agentId, state: "prepared", started_at: nowIso }) + "\n", "utf8");
  return txId;
}
function clearRevokeTx(home, txId) {
  try {
    const raw = fs5.readFileSync(revokeTxPath(home), "utf8");
    const lines = raw.split("\n").filter((l) => l.trim() !== "");
    const next = [];
    let hit = false;
    for (const line of lines) {
      try {
        const j = JSON.parse(line);
        if (!hit && j.state === "prepared" && j.tx_id === txId) {
          const o = JSON.parse(line);
          o.state = "done";
          o.done_at = (/* @__PURE__ */ new Date()).toISOString();
          next.push(JSON.stringify(o));
          hit = true;
          continue;
        }
      } catch {
      }
      next.push(line);
    }
    if (!hit) return "absent";
    fs5.writeFileSync(revokeTxPath(home), next.join("\n") + "\n", "utf8");
    return "folded";
  } catch {
    return "failed";
  }
}
function reconcileRevokeTx(home, nowIso) {
  const done = [];
  const warnings = [];
  let iterations = 0;
  for (; ; ) {
    const pending = readPendingRevokeTxs(home);
    if (pending.length === 0) break;
    if (iterations >= REVOKE_TX_RECONCILE_LIMIT) {
      warnings.push(`\u540A\u9500\u4E8B\u52A1\u5BF9\u8D26\u8FBE\u4E0A\u9650 ${REVOKE_TX_RECONCILE_LIMIT} \u7B14\u4ECD\u6709 ${pending.length} \u7B14\u672A\u6536\u53E3\u2014\u2014\u4F59\u4E0B\u7559\u5F85\u4E0B\u6B21\u542F\u52A8\u91CD\u8BD5`);
      break;
    }
    iterations += 1;
    const tx = pending[0];
    let failed = false;
    try {
      applyRevokeFace(home, tx.agentId);
    } catch (e) {
      failed = true;
      warnings.push(`\u540A\u9500\u4E8B\u52A1\u7EED\u5220\u5931\u8D25 tx=${tx.txId} agent=${tx.agentId}\uFF1A${e instanceof Error ? e.message : String(e)}\uFF08\u65E5\u5FD7\u4FDD\u7559\uFF0C\u4E0B\u6B21\u542F\u52A8\u91CD\u8BD5\uFF09`);
    }
    if (!failed) {
      if (revokeApplyObserver) revokeApplyObserver();
      const folded = clearRevokeTx(home, tx.txId);
      if (folded === "failed") {
        warnings.push(`\u540A\u9500\u4E8B\u52A1\u6536\u53E3\u5199\u5931\u8D25 tx=${tx.txId} agent=${tx.agentId}\uFF08apply \u5DF2\u751F\u6548\u3001\u65E5\u5FD7\u672A\u6298\u2014\u2014\u5E42\u7B49\u7EED\u5220\u4E0B\u8F6E\u542F\u52A8\u91CD\u8BD5\u515C\u5E95\uFF09`);
        break;
      }
      if (!done.includes(tx.agentId)) done.push(tx.agentId);
    } else {
      break;
    }
  }
  void nowIso;
  return { done, warnings };
}
function applyRevokeFace(home, agentId) {
  const data = loadPrincipals(home);
  const issuedBefore = data.issued.length;
  data.issued = data.issued.filter((i) => i.agent_id !== agentId);
  const issuedRemoved = issuedBefore - data.issued.length;
  const principalsBefore = data.principals.length;
  data.principals = data.principals.filter((p) => p.agent_id !== agentId);
  const principalsRemoved = principalsBefore - data.principals.length;
  const tf = loadTokensFile(home);
  let tokensRemoved = 0;
  for (const key of Object.keys(tf.tokens)) {
    if (tf.tokens[key].agent_id === agentId) {
      delete tf.tokens[key];
      tokensRemoved++;
    }
  }
  if (issuedRemoved > 0 || principalsRemoved > 0) savePrincipals(home, data);
  if (tokensRemoved > 0) saveTokensFile(home, tf);
  return { issuedRemoved, tokensRemoved, principalsRemoved };
}
function revokePrincipal(home, agentId) {
  const txId = writeRevokeTx(home, agentId, (/* @__PURE__ */ new Date()).toISOString());
  if (revokeApplyObserver) revokeApplyObserver();
  const r = applyRevokeFace(home, agentId);
  if (r.issuedRemoved === 0 && r.principalsRemoved === 0 && r.tokensRemoved === 0) {
    clearRevokeTx(home, txId);
    return { ok: false, message: `\u67E5\u65E0\u6B64 agent_id\uFF1A${agentId}\uFF08bus_seats/duty \u53EF\u67E5\u5728\u7F16\u540D\u5355\uFF09` };
  }
  clearRevokeTx(home, txId);
  return { ok: true, ...r };
}
function hasAdminCapability(home) {
  let raw;
  try {
    raw = JSON.parse(fs5.readFileSync(path6.join(home, ADMIN_CAPABILITY_FILE), "utf8").replace(/^\uFEFF/, ""));
  } catch {
    return false;
  }
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return false;
  const grantedAt = raw.granted_at;
  return typeof grantedAt === "string" && grantedAt.trim() !== "" && !Number.isNaN(Date.parse(grantedAt));
}
function isKnownIssued(home, ide, name) {
  return loadPrincipals(home).issued.some((i) => i.ide === ide && i.name === name);
}
function adminCapabilityHint() {
  return `\u8DE8\u8EAB\u4EFD\u540A\u9500\u987B admin capability\uFF1A\u5728 ~/.agent-bus/admin-capability.json \u5199 {"granted_at":"<ISO \u65F6\u95F4>"}\uFF08\u5E38\u9A7B\u6388\u6743\uFF0C\u56DE\u6536\uFF1D\u5220\u6587\u4EF6\uFF09\uFF1B\u65E0\u6388\u6743\u65F6\u53EA\u53EF\u540A\u9500\u81EA\u5DF1\uFF08\u8F6E\u6362\uFF1Dbus init \u91CD\u94F8\uFF09\uFF0C\u6216\u8001\u4E09\u6B65 stop\u2192\u6539\u76D8\u2192up`;
}
var IDE_PREFIX, MARK_BEGIN, MARK_END, REVOKE_TX_FILE, REVOKE_TX_RECONCILE_LIMIT, revokeApplyObserver, ADMIN_CAPABILITY_FILE;
var init_deploy = __esm({
  "src/deploy.ts"() {
    "use strict";
    init_store();
    IDE_PREFIX = {
      "claude-code": "cc",
      cursor: "cursor",
      codex: "codex",
      minimax: "mm",
      zcode: "zc",
      opencode: "oc"
    };
    MARK_BEGIN = "# --- agent-bus begin ---";
    MARK_END = "# --- agent-bus end ---";
    REVOKE_TX_FILE = "revoke-tx.jsonl";
    REVOKE_TX_RECONCILE_LIMIT = 64;
    revokeApplyObserver = null;
    ADMIN_CAPABILITY_FILE = "admin-capability.json";
  }
});

// src/codefingerprint.ts
import fs7 from "node:fs";
import path7 from "node:path";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
function defaultServerDir() {
  return path7.join(path7.dirname(fileURLToPath(import.meta.url)), "..");
}
function collectCodeFiles(dir, relBase, out) {
  const entries = fs7.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
  for (const e of entries) {
    const full = path7.join(dir, e.name);
    const rel = relBase === "" ? e.name : `${relBase}/${e.name}`;
    if (e.isDirectory()) collectCodeFiles(full, rel, out);
    else if (e.name.endsWith(".ts") || e.name.endsWith(".mjs")) out.push([full, rel]);
  }
}
function codeFingerprints(serverDir = defaultServerDir()) {
  try {
    const srcHash = createHash("sha256");
    const binHash = createHash("sha256");
    const combinedHash = createHash("sha256");
    const srcDir = bundled && path7.resolve(serverDir) === path7.resolve(defaultServerDir()) ? path7.join(serverDir, "dist") : path7.join(serverDir, "src");
    for (const [dir, prefix, target] of [
      [srcDir, "", srcHash],
      [path7.join(serverDir, "bin"), "bin/", binHash]
    ]) {
      const files = [];
      collectCodeFiles(dir, prefix, files);
      files.sort((a, b) => a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0);
      for (const [full, rel] of files) {
        const content = fs7.readFileSync(full);
        for (const h of [target, combinedHash]) {
          h.update(`${rel}\0`, "utf8");
          h.update(content);
          h.update("\0", "utf8");
        }
      }
    }
    return {
      src: srcHash.digest("hex").slice(0, 12),
      bin: binHash.digest("hex").slice(0, 12),
      combined: combinedHash.digest("hex").slice(0, 12)
    };
  } catch {
    return { src: "unknown", bin: "unknown", combined: "unknown" };
  }
}
var bundled;
var init_codefingerprint = __esm({
  "src/codefingerprint.ts"() {
    "use strict";
    bundled = path7.basename(path7.dirname(fileURLToPath(import.meta.url))) === "dist";
  }
});

// src/bus/errors.ts
var BusError;
var init_errors = __esm({
  "src/bus/errors.ts"() {
    "use strict";
    BusError = class extends Error {
      constructor(code, message, details = {}) {
        super(message);
        this.code = code;
        this.details = details;
        this.name = "BusError";
      }
      code;
      details;
    };
  }
});

// src/bus/path-guard.ts
import fs8 from "node:fs";
import path8 from "node:path";
function normalizeAbsolutePath(input) {
  const s = String(input).replace(/\\/g, "/");
  const abs = path8.isAbsolute(s) ? s : path8.resolve(s);
  return path8.normalize(abs);
}
function resolveRealpathOrResolve(p) {
  try {
    return fs8.realpathSync.native(p);
  } catch {
    return normalizeAbsolutePath(p);
  }
}
function isWithinRoot(root, child) {
  const r = normalizeAbsolutePath(resolveRealpathOrResolve(root));
  const c = normalizeAbsolutePath(resolveRealpathOrResolve(child));
  const sep = path8.sep;
  const rr = r.endsWith(sep) ? r : r + sep;
  if (process.platform === "win32") {
    const rl = r.toLowerCase();
    const cl = c.toLowerCase();
    return cl === rl || cl.startsWith(rr.toLowerCase());
  }
  return c === r || c.startsWith(rr);
}
function assertFileExists(p) {
  let st;
  try {
    st = fs8.statSync(p);
  } catch {
    throw new BusError("NOT_A_FILE", "\u8DEF\u5F84\u4E0D\u5B58\u5728\u6216\u4E0D\u53EF\u8BFB\u2014\u2014\u5F15\u7528\u53EA\u6536\u5DF2\u843D\u76D8\u7684\u666E\u901A\u6587\u4EF6", { field: "path" });
  }
  if (!st.isFile()) {
    throw new BusError("NOT_A_FILE", "\u8DEF\u5F84\u4E0D\u662F\u666E\u901A\u6587\u4EF6\uFF08\u76EE\u5F55\uFF0F\u8BBE\u5907\uFF0F\u7BA1\u9053\u4E00\u5F8B\u62D2\uFF09", { field: "path" });
  }
}
function guardClientPath(field, raw, root, opts = {}) {
  const normalized = normalizeAbsolutePath(path8.isAbsolute(String(raw).replace(/\\/g, "/")) ? raw : path8.resolve(opts.base ?? root, String(raw)));
  const within = isWithinRoot(root, normalized) || (opts.allow ?? []).some((a) => isWithinRoot(a, normalized));
  if (!within) {
    const msg = `${field} \u8D8A\u51FA\u5DE5\u4F5C\u533A\u8FB9\u754C\uFF08\u53EA\u6536\u5DE5\u4F5C\u533A\u5185\u8DEF\u5F84\uFF1B\u76F8\u5BF9\u8DEF\u5F84\u4E0E .. \u9003\u9038\u4E00\u5F8B\u62D2\uFF09`;
    if ((opts.mode ?? "enforce") === "warn") {
      opts.warn?.(msg);
    } else {
      throw new BusError("PATH_FORBIDDEN", msg, { field });
    }
  }
  assertFileExists(normalized);
  return normalized;
}
function payloadRefWithin(busDir, ref) {
  if (typeof ref !== "string" || ref === "") return false;
  const rel = ref.replace(/\\/g, "/");
  if (path8.isAbsolute(rel) || /^[a-zA-Z]:/.test(rel)) return false;
  const base = normalizeAbsolutePath(busDir);
  const full = normalizeAbsolutePath(path8.resolve(base, rel));
  const sep = path8.sep;
  const prefix = base.endsWith(sep) ? base : base + sep;
  if (process.platform === "win32") {
    const fl = full.toLowerCase();
    return fl === base.toLowerCase() || fl.startsWith(prefix.toLowerCase());
  }
  return full === base || full.startsWith(prefix);
}
function resolvePayloadRef(busDir, ref) {
  if (!payloadRefWithin(busDir, ref)) return void 0;
  return path8.resolve(normalizeAbsolutePath(busDir), String(ref).replace(/\\/g, "/"));
}
var init_path_guard = __esm({
  "src/bus/path-guard.ts"() {
    "use strict";
    init_errors();
  }
});

// src/doctor-ledgers.ts
import fs9 from "node:fs";
import path9 from "node:path";
function isGcExpiredPayload(e, now = Date.now()) {
  if (typeof e.payload_mtime_ms === "number") return isPayloadGcExpiredByMtime(e.payload_mtime_ms, now);
  const t = typeof e.ts === "string" ? Date.parse(e.ts) : NaN;
  return Number.isFinite(t) && isPayloadGcExpiredByMtime(t, now);
}
function gcDigestEventIds(workspaceRoot) {
  const ids = /* @__PURE__ */ new Set();
  try {
    const text = fs9.readFileSync(path9.join(workspaceRoot, ".agent-bus", "events", "payload-digests.jsonl"), "utf8");
    for (const line of text.split("\n")) {
      if (line.trim() === "") continue;
      try {
        const row = JSON.parse(line);
        if (typeof row.event_id === "string" && row.event_id !== "") ids.add(row.event_id);
      } catch {
      }
    }
  } catch {
  }
  return ids;
}
function scanDoctorLedgers(home) {
  const j = JSON.parse(fs9.readFileSync(path9.join(home, "workspaces.json"), "utf8"));
  const roster = new Set(loadPrincipals(home).issued.flatMap((i) => typeof i?.agent_id === "string" ? [i.agent_id] : []));
  const scan = {
    checked: 0,
    problems: [],
    ghostRows: 0,
    ghostTop: [],
    gcExpiredMissing: 0,
    dupTaskId: 0,
    exTaskId: [],
    badFinalOrder: 0,
    exFinal: [],
    dupEventId: 0,
    exEvent: [],
    missingPayload: 0,
    slowClaims: 0,
    expiredCount: 0,
    restartCount: 0,
    slowTop: [],
    claimMs: []
  };
  for (const w of j.workspaces ?? []) {
    let text;
    try {
      text = fs9.readFileSync(path9.join(w.root, ".agent-bus", "events.jsonl"), "utf8");
    } catch {
      scan.problems.push(`${w.key} \u53F0\u8D26\u4E0D\u53EF\u8BFB`);
      continue;
    }
    scan.checked += 1;
    const gcDigestIds = gcDigestEventIds(w.root);
    const createdCount = /* @__PURE__ */ new Map();
    const finalSeqs = /* @__PURE__ */ new Map();
    const expiredMax = /* @__PURE__ */ new Map();
    const eventIdCount = /* @__PURE__ */ new Map();
    const createdAt = /* @__PURE__ */ new Map();
    const claimedAt = /* @__PURE__ */ new Map();
    for (const line of text.split("\n")) {
      if (line.trim() === "") continue;
      let r;
      try {
        r = JSON.parse(line);
      } catch {
        scan.problems.push(`${w.key} \u53F0\u8D26\u5C3E\u884C\u975E JSON`);
        continue;
      }
      if (typeof r.agent_id === "string" && r.agent_id !== "" && r.agent_id !== "system" && !roster.has(r.agent_id)) {
        scan.ghostRows += 1;
        if (scan.ghostTop.length < 3) scan.ghostTop.push(`${w.key}:${r.agent_id}`);
      }
      if (typeof r.payload_ref === "string" && r.payload_ref !== "") {
        const busDir = path9.join(w.root, ".agent-bus");
        const refInBounds = payloadRefWithin(busDir, r.payload_ref);
        const p = path9.join(busDir, String(r.payload_ref).replace(/\\/g, "/"));
        if (!refInBounds) {
          scan.problems.push(`${w.key} \u5916\u7F6E payload \u5F15\u7528\u8D8A\u51FA .agent-bus \u8FB9\u754C\uFF08\u62D2\u8BFB\uFF09\uFF1A${r.payload_ref}`);
        } else if (!fs9.existsSync(p)) {
          const eventId = r.event_id ?? r.payload_ref.split(/[\\/]/).pop()?.replace(/\.json$/, "");
          const gcExpired = isGcExpiredPayload(r) || eventId !== void 0 && gcDigestIds.has(eventId);
          if (gcExpired) scan.gcExpiredMissing += 1;
          else scan.problems.push(`${w.key} \u5916\u7F6E payload \u7F3A\u5931\uFF1A${r.payload_ref}`);
          if (r.payload_ref.startsWith("events") && !gcExpired) scan.missingPayload += 1;
        }
      }
      if (typeof r.event_id === "string" && r.event_id !== "") {
        eventIdCount.set(r.event_id, (eventIdCount.get(r.event_id) ?? 0) + 1);
      }
      if (typeof r.task_id === "string" && r.task_id !== "") {
        if (r.kind === "task.created") createdCount.set(r.task_id, (createdCount.get(r.task_id) ?? 0) + 1);
        if (r.kind === "task.completed" || r.kind === "task.failed" || r.kind === "task.cancelled") {
          const arr = finalSeqs.get(r.task_id) ?? [];
          if (typeof r.seq === "number") arr.push(r.seq);
          finalSeqs.set(r.task_id, arr);
        }
        if (r.kind === "task.expired" && typeof r.seq === "number") {
          expiredMax.set(r.task_id, Math.max(expiredMax.get(r.task_id) ?? -1, r.seq));
        }
      }
      const tsMs = typeof r.ts === "string" ? Date.parse(r.ts) : NaN;
      if (r.kind === "task.expired") scan.expiredCount += 1;
      if (r.kind === "bus.started") scan.restartCount += 1;
      if (typeof r.task_id !== "string" || r.task_id === "") continue;
      if (r.kind === "task.created" && Number.isFinite(tsMs) && !createdAt.has(r.task_id)) createdAt.set(r.task_id, tsMs);
      if (r.kind === "task.claimed" && Number.isFinite(tsMs) && !claimedAt.has(r.task_id)) claimedAt.set(r.task_id, tsMs);
    }
    for (const [tid, n] of createdCount) {
      if (n > 1) {
        scan.dupTaskId += 1;
        if (scan.exTaskId.length < 3) scan.exTaskId.push(tid);
      }
    }
    for (const [tid, arr] of finalSeqs) {
      const finalMax = arr.length > 0 ? Math.max(...arr) : -1;
      const expired = expiredMax.get(tid);
      if (arr.length > 1 || expired !== void 0 && expired > finalMax) {
        scan.badFinalOrder += 1;
        if (scan.exFinal.length < 3) scan.exFinal.push(tid);
      }
    }
    for (const [eid, n] of eventIdCount) {
      if (n > 1) {
        scan.dupEventId += 1;
        if (scan.exEvent.length < 3) scan.exEvent.push(eid);
      }
    }
    for (const [tid, cAt] of claimedAt) {
      const madeAt = createdAt.get(tid);
      if (madeAt === void 0) continue;
      const gap = cAt - madeAt;
      if (gap >= 6e5) {
        scan.slowClaims += 1;
        if (scan.slowTop.length < 3) scan.slowTop.push(`${tid}(${Math.round(gap / 6e4)}m)`);
      }
      scan.claimMs.push(gap);
    }
  }
  return scan;
}
function probeLedgersFromScan(scan) {
  const name = "\u53F0\u8D26\u4E00\u81F4\u6027\uFF08\u884C\u6570\uFF0Bpayload \u5916\u7F6E\u62BD\u67E5\uFF0B\u5916\u6765\u4EE3\u8BA1\u6570\uFF09";
  if (scan.problems.length > 0) {
    return { name, level: "red", detail: `\u5DF2\u67E5 ${scan.checked} \u8D26\uFF0C\u95EE\u9898\uFF1A${scan.problems.slice(0, 4).join("\uFF1B")}` };
  }
  if (scan.ghostRows > 0) {
    return {
      name,
      level: "yellow",
      detail: `\u5DF2\u67E5 ${scan.checked} \u8D26\uFF1A\u5916\u6765\u4EE3 ${scan.ghostRows} \u884C\uFF08${scan.ghostTop.join("\u3001")}\u2026\uFF09\u2014\u2014agent_id \u4E0D\u5728\u672C\u673A\u540D\u518C\uFF1B\u589E\u91CF\u590D\u53D1\uFF1D\u6709\u65B0\u5199\u5165\u6E90\uFF08\u5178\u578B\uFF1A\u6D4B\u8BD5\u4F20\u771F\u5DE5\u4F5C\u533A\u8DEF\u5F84\uFF09\uFF0C\u5148\u67E5 acc-11\u2462 \u7C7B\u7528\u4F8B`
    };
  }
  return {
    name,
    level: "green",
    detail: `\u5DF2\u67E5 ${scan.checked} \u8D26\uFF08\u884C\u6570\u53EF\u8BFB\uFF0B\u5916\u7F6E payload \u65E0\u65B0\u9C9C\u7F3A\u5931\uFF0B\u5916\u6765\u4EE3 0 \u884C${scan.gcExpiredMissing > 0 ? `\uFF1B\u8D85 7 \u65E5 GC \u7F3A\u5931 ${scan.gcExpiredMissing} \u6761\u6309\u8BBE\u8BA1\u8C41\u514D` : ""}\uFF09`
  };
}
function probeLedgerInvariantsFromScan(scan) {
  const name = "\u53F0\u8D26\u4E0D\u53D8\u91CF\uFF08\u649E\u53F7/\u7EC8\u5C40\u5E8F/event_id \u552F\u4E00/\u610F\u56FE\u4EF6\u7F3A\u5931\uFF09";
  const total = scan.dupTaskId + scan.badFinalOrder + scan.dupEventId + scan.missingPayload;
  if (scan.checked === 0) return { name, level: "green", detail: "\u65E0\u53EF\u67E5\u53F0\u8D26\uFF08workspaces.json \u65E0\u5DF2\u6CE8\u518C\u5DE5\u4F5C\u533A\uFF09" };
  if (total === 0) {
    return { name, level: "green", detail: `\u5DF2\u67E5 ${scan.checked} \u8D26\uFF1A\u56DB\u4E0D\u53D8\u91CF\u5168\u8FC7\uFF08\u649E\u53F7 0\uFF0F\u7EC8\u5C40\u5E8F\u4E71 0\uFF0Fevent_id \u91CD\u590D 0\uFF0F\u610F\u56FE\u4EF6\u7F3A\u5931 0\uFF09` };
  }
  return {
    name,
    level: "yellow",
    detail: `\u5DF2\u67E5 ${scan.checked} \u8D26\uFF1A\u649E\u53F7 ${scan.dupTaskId}${scan.exTaskId.length > 0 ? `\uFF08${scan.exTaskId.join("\u3001")}\uFF09` : ""}\uFF0F\u7EC8\u5C40\u5E8F\u4E71 ${scan.badFinalOrder}${scan.exFinal.length > 0 ? `\uFF08${scan.exFinal.join("\u3001")}\uFF09` : ""}\uFF0Fevent_id \u91CD\u590D ${scan.dupEventId}${scan.exEvent.length > 0 ? `\uFF08${scan.exEvent.join("\u3001")}\uFF09` : ""}\uFF0F\u610F\u56FE\u4EF6\u7F3A\u5931 ${scan.missingPayload}\u2014\u2014\u5386\u53F2\u4F24\u767B\u8BB0\u4E0D\u963B\u585E\uFF0C\u589E\u91CF\u590D\u53D1\uFF1D\u8BA1\u6570\u4E0A\u6DA8\uFF08A10 \u6CBB\u672C/GC \u56DE\u6EDA\u540E\u5E94\u6052\u5B9A\uFF09`
  };
}
function probeOperationalStatsFromScan(scan) {
  const name = "\u8FD0\u8425\u6307\u6807\uFF08\u6162\u8BA4\u9886\u7387/\u8FC7\u671F\u6570/\u91CD\u542F\u6570\uFF09";
  if (scan.checked === 0) return { name, level: "green", detail: "\u65E0\u53EF\u67E5\u53F0\u8D26\uFF08workspaces.json \u65E0\u5DF2\u6CE8\u518C\u5DE5\u4F5C\u533A\uFF09" };
  const sorted = [...scan.claimMs].sort((a, b) => a - b);
  const pick = (q) => {
    if (sorted.length === 0) return 0;
    const v = sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))];
    return Math.round((v ?? 0) / 6e4);
  };
  const medianMin = pick(0.5);
  const p90Min = pick(0.9);
  if (scan.slowClaims === 0 && scan.expiredCount === 0 && scan.restartCount === 0) {
    return { name, level: "green", detail: `\u5DF2\u67E5 ${scan.checked} \u8D26\uFF1A\u6162\u8BA4\u9886 0\uFF0F\u8FC7\u671F 0\uFF0F\u91CD\u542F 0\uFF08\u8BA4\u9886\u8017\u65F6 median ${medianMin}m\xB7p90 ${p90Min}m\uFF09` };
  }
  return {
    name,
    level: "yellow",
    detail: `\u5DF2\u67E5 ${scan.checked} \u8D26\uFF1A\u6162\u8BA4\u9886 ${scan.slowClaims}${scan.slowTop.length > 0 ? `\uFF08${scan.slowTop.join("\u3001")}\uFF09` : ""}\uFF08\u226510min\uFF0Cmedian ${medianMin}m\xB7p90 ${p90Min}m\uFF09\uFF0F\u8FC7\u671F ${scan.expiredCount}\uFF0F\u91CD\u542F ${scan.restartCount}\u2014\u2014\u9EC4\u6863\u767B\u8BB0\u4E0D\u963B\u585E\uFF1B\u6162\u8BA4\u9886\u9608\u503C\u4E0E stall_warnings \u540C\u53E3\u5F84\uFF0810min\uFF09`
  };
}
function errorProbe(name, e) {
  return { name, level: "red", detail: `workspaces.json \u4E0D\u53EF\u8BFB\uFF1A${e instanceof Error ? e.message : String(e)}` };
}
function probeLedgerSuite(home) {
  try {
    const scan = scanDoctorLedgers(home);
    return [probeLedgersFromScan(scan), probeLedgerInvariantsFromScan(scan), probeOperationalStatsFromScan(scan)];
  } catch (e) {
    return [
      errorProbe("\u53F0\u8D26\u4E00\u81F4\u6027\uFF08\u884C\u6570\uFF0Bpayload \u5916\u7F6E\u62BD\u67E5\uFF0B\u5916\u6765\u4EE3\u8BA1\u6570\uFF09", e),
      errorProbe("\u53F0\u8D26\u4E0D\u53D8\u91CF\uFF08\u649E\u53F7/\u7EC8\u5C40\u5E8F/event_id \u552F\u4E00/\u610F\u56FE\u4EF6\u7F3A\u5931\uFF09", e),
      errorProbe("\u8FD0\u8425\u6307\u6807\uFF08\u6162\u8BA4\u9886\u7387/\u8FC7\u671F\u6570/\u91CD\u542F\u6570\uFF09", e)
    ];
  }
}
async function probeLedgers(home) {
  return probeLedgerSuite(home)[0];
}
function probeLedgerInvariants(home) {
  return probeLedgerSuite(home)[1];
}
function probeOperationalStats(home) {
  return probeLedgerSuite(home)[2];
}
var init_doctor_ledgers = __esm({
  "src/doctor-ledgers.ts"() {
    "use strict";
    init_store();
    init_path_guard();
  }
});

// src/runtime.ts
var runtime_exports = {};
__export(runtime_exports, {
  RUNTIME_SERVER_DIR: () => RUNTIME_SERVER_DIR,
  currentRuntimeInfo: () => currentRuntimeInfo,
  inspectRuntime: () => inspectRuntime,
  runtimePaths: () => runtimePaths,
  stableShimEntry: () => stableShimEntry,
  writeRuntime: () => writeRuntime
});
import fs10 from "node:fs";
import os2 from "node:os";
import path10 from "node:path";
import { fileURLToPath as fileURLToPath2 } from "node:url";
function runtimePaths(home = process.env.AGENT_BUS_HOME ? path10.resolve(process.env.AGENT_BUS_HOME) : path10.join(os2.homedir(), ".agent-bus")) {
  return {
    home,
    launcher: path10.join(home, "bin", "agent-bus-shim.mjs"),
    runtime: path10.join(home, "runtime.json")
  };
}
function currentRuntimeInfo() {
  const pkg = JSON.parse(fs10.readFileSync(path10.join(RUNTIME_SERVER_DIR, "package.json"), "utf8"));
  return {
    schema_version: 1,
    package_root: RUNTIME_SERVER_DIR,
    shim: bundled2 ? "dist/shim.mjs" : "src/shim.mjs",
    version: pkg.version ?? "0.0.0",
    updated_at: (/* @__PURE__ */ new Date()).toISOString()
  };
}
function writeRuntime(home) {
  const paths = runtimePaths(home);
  const info = currentRuntimeInfo();
  fs10.mkdirSync(path10.dirname(paths.launcher), { recursive: true });
  fs10.copyFileSync(path10.join(RUNTIME_SERVER_DIR, "bin", "shim-launcher.mjs"), paths.launcher);
  writeJsonAtomic(paths.runtime, info);
  return { launcher: paths.launcher, runtime: paths.runtime, info };
}
function stableShimEntry(agent, home) {
  return { command: "node", args: [runtimePaths(home).launcher.replaceAll("\\", "/"), "--agent", agent] };
}
function inspectRuntime(home) {
  const paths = runtimePaths(home);
  if (!fs10.existsSync(paths.launcher)) return { ok: false, message: `\u7A33\u5B9A launcher \u7F3A\u5931\uFF1A${paths.launcher}\uFF1B\u8FD0\u884C bus setup \u6216 bus refresh-runtime` };
  if (!fs10.existsSync(paths.runtime)) return { ok: false, message: `runtime \u6307\u9488\u7F3A\u5931\uFF1A${paths.runtime}\uFF1B\u8FD0\u884C bus refresh-runtime` };
  try {
    const info = JSON.parse(fs10.readFileSync(paths.runtime, "utf8"));
    const shim = path10.resolve(info.package_root, info.shim);
    if (!fs10.existsSync(shim)) return { ok: false, message: `runtime \u6307\u5411\u7684 shim \u4E0D\u5B58\u5728\uFF1A${shim}\uFF1B\u8FD0\u884C bus refresh-runtime` };
    return { ok: true, package_root: info.package_root, shim };
  } catch (e) {
    return { ok: false, message: `runtime \u6307\u9488\u4E0D\u53EF\u8BFB\uFF1A${e instanceof Error ? e.message : String(e)}\uFF1B\u8FD0\u884C bus refresh-runtime` };
  }
}
var moduleDir, bundled2, RUNTIME_SERVER_DIR;
var init_runtime = __esm({
  "src/runtime.ts"() {
    "use strict";
    init_base();
    moduleDir = path10.dirname(fileURLToPath2(import.meta.url));
    bundled2 = path10.basename(moduleDir) === "dist";
    RUNTIME_SERVER_DIR = bundled2 ? path10.dirname(moduleDir) : path10.resolve(moduleDir, "..");
  }
});

// src/home.ts
import os3 from "node:os";
import path11 from "node:path";
function resolveBusHome(env = process.env) {
  const override = env.AGENT_BUS_HOME?.trim();
  if (override) return path11.resolve(override);
  return path11.join(env.USERPROFILE ?? env.HOME ?? os3.homedir(), ".agent-bus");
}
var init_home = __esm({
  "src/home.ts"() {
    "use strict";
  }
});

// src/doctor.ts
var doctor_exports = {};
__export(doctor_exports, {
  STATIC_PATHS: () => STATIC_PATHS,
  checkRuntime: () => checkRuntime,
  homeOf: () => homeOf,
  printFullDiagnostics: () => printFullDiagnostics,
  printStaticPaths: () => printStaticPaths,
  probeLedgerInvariants: () => probeLedgerInvariants,
  probeLedgers: () => probeLedgers,
  probeOperationalStats: () => probeOperationalStats,
  probeServerHealthz: () => probeServerHealthz,
  runFullDiagnostics: () => runFullDiagnostics
});
import fs11 from "node:fs";
import http from "node:http";
import os4 from "node:os";
import path12 from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath as fileURLToPath3 } from "node:url";
function probeToken(home, issued) {
  const tf = loadTokensFile(home);
  const fromTokens = Object.values(tf.tokens).find((t) => typeof t?.token === "string" && t.token !== "")?.token;
  if (fromTokens) return fromTokens;
  return issued.find((i) => typeof i.token === "string" && i.token !== "")?.token;
}
function printStaticPaths() {
  console.log("agent-bus doctor \u2014 IDE \u914D\u7F6E\u8DEF\u5F84\u4E0E header \u80FD\u529B\uFF08\u9759\u6001\u8868\uFF09\uFF1A\n");
  for (const p of STATIC_PATHS) {
    console.log(`  ${p.ide.padEnd(18)} ${p.config.padEnd(48)} ${p.header.padEnd(40)} [${p.certainty}]`);
  }
  console.log(`
\u901A\u7528\uFF1A\u7AEF\u70B9 http://127.0.0.1:<port>/mcp \xB7 Bearer token \xB7 \u5DE5\u4F5C\u533A\u6309 cwd \u7EDD\u5BF9\u8DEF\u5F84\u89E3\u6790`);
}
function healthz(port) {
  return new Promise((resolve) => {
    const req = http.get({ host: "127.0.0.1", port, path: "/healthz", timeout: 2e3 }, (res) => {
      let body = "";
      res.on("data", (c) => body += c.toString("utf8"));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, body }));
    });
    req.once("error", () => resolve(null));
    req.once("timeout", () => {
      req.destroy();
      resolve(null);
    });
  });
}
async function checkRuntime(home, opts = {}) {
  const cl = loadConfigChecked(home);
  if (cl.portUntrusted) {
    return { healthy: false, message: `config.json \u4E0D\u53EF\u4FE1\u8D56\uFF08${cl.warnings[0] ?? "\u89E3\u6790\u5931\u8D25"}\uFF09\u2014\u2014\u7AEF\u53E3\u610F\u56FE\u503C ${cl.portOnDisk ?? "\u672A\u77E5"} \u672A\u91C7\u7528\uFF1B\u6309\u300C\u574F\u914D\u7F6E\u4E0D\u63A2\u9ED8\u8BA4\u7AEF\u53E3\u300D\u7EAA\u5F8B\u505C\u63A2\u3002\u4FEE\u597D config.json \u540E bus restart` };
  }
  const cfg = cl.cfg;
  const h = await healthz(cfg.port);
  if (!h) return { healthy: false, message: `\u7AEF\u53E3 ${cfg.port} \u65E0\u54CD\u5E94\uFF1A\u603B\u7EBF\u672A\u8FD0\u884C\uFF08node_modules/.bin/tsx bin/bus.ts up\uFF09` };
  let parsed = {};
  try {
    parsed = JSON.parse(h.body);
  } catch {
    return { healthy: false, message: `/healthz \u8FD4\u56DE\u975E JSON\uFF1A\u7AEF\u53E3 ${cfg.port} \u88AB\u964C\u751F\u8FDB\u7A0B\u5360\u7528` };
  }
  if (parsed.name !== "agent-bus") return { healthy: false, message: `/healthz name\u2260agent-bus\uFF1A\u7AEF\u53E3\u88AB\u4ED6\u4EBA\u5360\u7528\uFF08config.json \u7AEF\u53E3\u5E94 +1 \u91CD\u9009\uFF09` };
  const base = { healthy: true, name: parsed.name, version: parsed.version, port: cfg.port, status: parsed.status };
  const runtime2 = inspectRuntime(home);
  base.runtime_ok = runtime2.ok;
  if (!runtime2.ok) base.runtime_message = runtime2.message;
  if (parsed.status !== "ready") return { ...base, message: `\u72B6\u6001 ${parsed.status}\uFF08\u52A0\u8F7D\u4E2D\uFF0C\u7A0D\u540E\u518D\u6D4B\uFF09` };
  const disk = codeFingerprints();
  base.code_hash = parsed.code_hash;
  base.disk_code_hash = disk.combined;
  base.code_hash_match = parsed.code_hash === disk.combined;
  base.src_hash = parsed.src_hash;
  base.disk_src_hash = disk.src;
  base.src_hash_match = parsed.src_hash !== void 0 ? parsed.src_hash === disk.src : parsed.code_hash === disk.combined;
  base.bin_hash = parsed.bin_hash;
  base.disk_bin_hash = disk.bin;
  base.bin_hash_match = parsed.bin_hash === void 0 ? void 0 : parsed.bin_hash === disk.bin;
  if (!base.src_hash_match) {
    return {
      ...base,
      healthy: false,
      message: `\u4E0A\u6E38 ${parsed.src_hash !== void 0 ? "src_hash" : "code_hash"}=${parsed.src_hash ?? parsed.code_hash ?? "\uFF08\u65E7\u7801\u65E0\u6B64\u5B57\u6BB5\uFF09"} \u4E0E\u76D8\u4E0A src=${disk.src} \u4E0D\u4E00\u81F4\u2014\u2014\u603B\u7EBF\u8FDB\u7A0B\u5728\u8DD1\u65E7\u4EE3\u7801\uFF1B\u6267\u884C cd server && npm run restart \u540E\u91CD\u8BD5`
    };
  }
  if (base.bin_hash_match === false) {
    base.message = `\u4E0A\u6E38 bin_hash=${parsed.bin_hash} \u4E0E\u76D8\u4E0A bin=${disk.bin} \u4E0D\u4E00\u81F4\u2014\u2014CLI \u53EF\u80FD\u4ECD\u662F\u65E7\u7248\u672C\uFF1B\u5DE5\u5177\u8F6C\u53D1\u4E0D\u53D7\u5F71\u54CD\uFF0C\u62E9\u673A cd server && npm run restart \u5373\u53EF`;
  }
  const principals = loadPrincipals(home);
  base.principals = principals.principals.length;
  const token = opts.token ?? probeToken(home, principals.issued);
  if (!token) {
    const note = principals.issued.length > 0 ? "\u65E0\u660E\u6587\u63A2\u9488 token\uFF08tokens.json \u7F3A\u5931\u4E14 issued \u5168\u4E3A hash-only\uFF09\u2014\u2014\u63A2\u9488\u987B\u663E\u5F0F\u4F20\u660E\u6587 token\uFF08checkRuntime opts.token\uFF09\uFF1B\u5065\u5EB7\u9762\uFF08healthz\uFF09\u5DF2\u9A8C\u901A\u8FC7" : "\u65E0\u5DF2\u6CE8\u518C token\uFF1A\u5148\u8FD0\u884C bus init";
    return { ...base, message: base.message ? `${base.message}\uFF1B${note}` : note };
  }
  try {
    const { StreamableHTTPClientTransport } = await import("@modelcontextprotocol/client");
    const { Client } = await import("@modelcontextprotocol/client");
    const transport = new StreamableHTTPClientTransport(`http://127.0.0.1:${cfg.port}/mcp`, {
      requestInit: { headers: { Authorization: `Bearer ${token}` } }
    });
    const client = new Client({ name: "agent-bus-doctor", version: "0.1.0" });
    await client.connect(transport);
    const tools = await client.listTools();
    base.tools = tools.tools.length;
    const st = await client.callTool({ name: "bus_status", arguments: { workspace_root: process.cwd().replaceAll("\\", "/") } });
    base.bus_status_ok = !st.isError;
    await client.close();
    try {
      const repoRoot = path12.join(path12.dirname(fileURLToPath3(import.meta.url)), "..", "..");
      const r = spawnSync(process.execPath, [path12.join(repoRoot, "tools", "scan-deadlinks.mjs"), "--quiet"], {
        cwd: repoRoot,
        encoding: "utf8",
        timeout: 3e4
      });
      if (r.status === 0) {
        base.deadlinks = 0;
      } else {
        const m = /(\d+)\s*处死链/.exec(r.stdout ?? "");
        base.deadlinks = m ? Number(m[1]) : -1;
        if ((base.deadlinks ?? 0) > 0) base.message = `docs \u6B7B\u94FE ${base.deadlinks} \u5904\uFF08\u536B\u751F\u6863\u4E0D\u963B\u585E\uFF09\u2014\u2014node tools/scan-deadlinks.mjs \u770B\u660E\u7EC6`;
      }
    } catch {
      base.deadlinks = -1;
    }
    return base;
  } catch (e) {
    return { ...base, message: `\u5B98\u65B9 Client \u63A2\u6D4B\u5931\u8D25\uFF1A${e instanceof Error ? e.message : String(e)}` };
  }
}
function homeOf() {
  return resolveBusHome();
}
function readTailLines(file, n) {
  try {
    const text = fs11.readFileSync(file, "utf8");
    return text.trim().split("\n").slice(-n);
  } catch {
    return [];
  }
}
function hoursSince(iso, now = Date.now()) {
  if (typeof iso !== "string" || iso === "") return "";
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return "";
  const h = Math.max(0, Math.round((now - t) / 36e5 * 10) / 10);
  return `${h}h \u524D`;
}
async function probeServerHealthz(home) {
  const name = "server /healthz";
  try {
    const cl = loadConfigChecked(home);
    if (cl.portUntrusted) {
      return { name, level: "red", detail: `config.json \u4E0D\u53EF\u4FE1\u8D56\uFF08${cl.warnings[0] ?? "\u89E3\u6790\u5931\u8D25"}\uFF09\uFF0C\u7AEF\u53E3\u610F\u56FE\u503C ${cl.portOnDisk ?? "\u672A\u77E5"} \u672A\u91C7\u7528\u2014\u2014\u4E0D\u63A2\u9ED8\u8BA4\u7AEF\u53E3`, fix: "\u4FEE\u597D config.json \u540E bus restart" };
    }
    const cfg = cl.cfg;
    const body = await new Promise((resolve) => {
      const req = http.get({ host: "127.0.0.1", port: cfg.port, path: "/healthz", timeout: 2e3 }, (res) => {
        let data = "";
        res.on("data", (c) => data += c);
        res.on("end", () => resolve(data));
      });
      req.on("error", () => resolve(""));
      req.on("timeout", () => {
        req.destroy();
        resolve("");
      });
    });
    if (body === "") return { name, level: "red", detail: `:${cfg.port} /healthz \u4E0D\u53EF\u8FBE`, fix: "bus up", sideEffect: "\u4F1A\u62C9\u8D77\u603B\u7EBF\u8FDB\u7A0B\uFF08\u65E0\u4E2D\u65AD\uFF09" };
    const j = JSON.parse(body);
    if (j.status !== "ready") return { name, level: "yellow", detail: `status=${j.status}\uFF08\u52A0\u8F7D\u4E2D\uFF1F\u7A0D\u540E\u590D\u8DD1\uFF09` };
    const disk = codeFingerprints();
    const srcMatch = j.src_hash !== void 0 ? j.src_hash === disk.src : j.code_hash === disk.combined;
    if (!srcMatch) {
      return {
        name,
        level: "red",
        detail: `status=ready pid=${j.pid} \u4E0A\u6E38 ${j.src_hash !== void 0 ? "src_hash" : "code_hash"}=${j.src_hash ?? j.code_hash ?? "\uFF08\u65E7\u7801\u65E0\u6B64\u5B57\u6BB5\uFF09"} \u4E0E\u76D8\u4E0A src=${disk.src} \u4E0D\u4E00\u81F4\u2014\u2014\u603B\u7EBF\u8FDB\u7A0B\u5728\u8DD1\u65E7\u4EE3\u7801`,
        fix: "cd server && npm run restart",
        sideEffect: "\u91CD\u542F\u5171\u7528\u603B\u7EBF\u8FDB\u7A0B\uFF1B\u4F1A\u77ED\u6682\u4E2D\u65AD\u5DE5\u5177\u8C03\u7528"
      };
    }
    if (j.bin_hash !== void 0 && j.bin_hash !== disk.bin) {
      return {
        name,
        level: "yellow",
        detail: `status=ready pid=${j.pid} src_hash=${disk.src}\uFF1B\u4E0A\u6E38 bin_hash=${j.bin_hash} \u4E0E\u76D8\u4E0A bin=${disk.bin} \u4E0D\u4E00\u81F4\u2014\u2014CLI \u53EF\u80FD\u4ECD\u65E7\uFF0C\u5DE5\u5177\u8F6C\u53D1\u4E0D\u53D7\u5F71\u54CD`,
        fix: "cd server && npm run restart",
        sideEffect: "\u91CD\u542F\u5171\u7528\u603B\u7EBF\u8FDB\u7A0B\uFF1B\u4F1A\u77ED\u6682\u4E2D\u65AD\u5DE5\u5177\u8C03\u7528"
      };
    }
    return {
      name,
      level: "green",
      detail: `status=ready pid=${j.pid} src_hash=${disk.src} bin_hash=${disk.bin} started_at=${j.started_at ?? "\uFF08\u65E7\u7801\u65E0\u6B64\u5B57\u6BB5\u2014\u2014\u91CD\u542F\u540E\u51FA\u73B0\uFF09"}`
    };
  } catch (e) {
    return { name, level: "red", detail: `\u63A2\u9488\u5F02\u5E38\uFF1A${e instanceof Error ? e.message : String(e)}`, fix: "bus up" };
  }
}
function probeBridgeLog() {
  const name = "\u6865\uFF08dsh-agent-bus-bridge\uFF09log";
  const dshHome = process.env["DSH_HOME"] ?? path12.join(os4.homedir(), ".dsh");
  const logFile = path12.join(dshHome, "agent-bus-bridge", "bridge.log");
  const lines = readTailLines(logFile, 60);
  if (lines.length === 0) return { name, level: "yellow", detail: `log \u4E0D\u53EF\u8BFB\u6216\u4E3A\u7A7A\uFF08${logFile}\uFF09\u2014\u2014DSH \u672A\u8DD1\u6216\u6865\u672A\u6302\u8F7D` };
  const alarms = lines.filter((l) => l.includes("\u5F53\u503C\u62A5\u8B66") || l.includes("\u6302\u5370\uFF1A"));
  const uniqueAlarms = [...new Set(alarms.map((l) => l.replace(/^\S+\s/, "")))];
  if (uniqueAlarms.length === 0) return { name, level: "green", detail: `\u5C3E\u90E8\u65E0\u6302\u5370/\u62A5\u8B66\uFF08${lines.length} \u884C\u91C7\u6837\uFF09` };
  const oldest = alarms[0]?.match(/^(\S+T\S+Z)/)?.[1];
  return { name, level: "yellow", detail: `\u5C3E\u90E8 ${uniqueAlarms.length} \u6761\u62A5\u8B66/\u6302\u5370\uFF08\u6700\u65E9 ${hoursSince(oldest)}\uFF09\uFF1A${uniqueAlarms[0]?.slice(0, 100)}\u2026`, since: oldest };
}
function probePanelState() {
  const name = "zcode \u9762\u677F\u5FC3\u8DF3 state";
  const stateFile = path12.join(os4.homedir(), ".zcode", "cli", "plugins", "data", "bus-panel@centralsecretariat-local", "bus-panel-state.json");
  try {
    const j = JSON.parse(fs11.readFileSync(stateFile, "utf8"));
    const tail = (j.log ?? []).slice(-10);
    const hits = tail.reduce((acc, l) => acc + (l.hit ?? 0), 0);
    const dones = tail.reduce((acc, l) => acc + (l.done ?? 0), 0);
    const lastTs = tail.at(-1)?.ts ?? "";
    const ageMin = lastTs === "" ? -1 : Math.round((Date.now() - Date.parse(lastTs)) / 6e4 * 10) / 10;
    if (ageMin > 5) return { name, level: "yellow", detail: `\u5FC3\u8DF3\u505C\u8DF3\uFF1A\u6700\u540E\u4E00\u8DF3 ${ageMin}min \u524D\uFF08\u5BBF\u4E3B\u9762\u677F\u534A\u533A\u672A\u8DD1\uFF1F\u91CD\u5F00\u9762\u677F surface\uFF09`, lastOk: lastTs };
    return { name, level: "green", detail: `\u5FC3\u8DF3\u6B63\u5E38\uFF08\u5C3E 10 \u8DF3 hit=${hits} done=${dones}\uFF09lastSeq=${j.lastSeq ?? "?"}` };
  } catch {
    return { name, level: "yellow", detail: "state \u4E0D\u53EF\u8BFB\uFF08\u9762\u677F\u4ECE\u672A\u8DD1\u8FC7\u6216\u8DEF\u5F84\u6F02\u79FB\uFF09" };
  }
}
function probeHookCursors(home) {
  const name = "hook cursor\uFF08Stop-hook \u5BF9\u8D26\u6001\uFF09";
  const dir = path12.join(home, "hook-state");
  let entries = [];
  try {
    entries = fs11.readdirSync(dir).filter((f) => f.endsWith(".json") && f !== "debug.log");
  } catch {
    return { name, level: "green", detail: "hook-state \u76EE\u5F55\u4E0D\u5B58\u5728\uFF1Dhook \u4ECE\u672A\u542F\u7528\uFF08\u975E\u6545\u969C\uFF09" };
  }
  const pending = [];
  for (const f of entries) {
    try {
      const j = JSON.parse(fs11.readFileSync(path12.join(dir, f), "utf8"));
      if (typeof j.pendingWakeSeq === "number") pending.push(`${f} pending=${j.pendingWakeSeq}`);
    } catch {
    }
  }
  if (pending.length === 0) return { name, level: "green", detail: `${entries.length} \u4E2A cursor \u5168\u90E8\u6E05\u8D26` };
  return { name, level: "yellow", detail: `${pending.length} \u4E2A\u4F1A\u8BDD\u6709 pendingWakeSeq \u672A\u6D88\u8D39\uFF08\u4E0B\u4E00 Stop \u4F1A\u91CD\u62A5\u4E00\u6B21\uFF0C\u81EA\u6108\u6536\u655B\uFF09\uFF1A${pending.join("\uFF1B")}` };
}
async function runFullDiagnostics(home) {
  const ledgerSuite = Promise.resolve().then(() => probeLedgerSuite(home));
  const results = await Promise.all([
    probeServerHealthz(home).catch((e) => ({ name: "server /healthz", level: "red", detail: String(e) })),
    Promise.resolve().then(() => probeBridgeLog()).catch((e) => ({ name: "\u6865 log", level: "yellow", detail: String(e) })),
    Promise.resolve().then(() => probePanelState()).catch((e) => ({ name: "\u9762\u677F state", level: "yellow", detail: String(e) })),
    Promise.resolve().then(() => probeHookCursors(home)).catch((e) => ({ name: "hook cursor", level: "yellow", detail: String(e) })),
    ledgerSuite.then((p) => p[0]),
    ledgerSuite.then((p) => p[1]),
    ledgerSuite.then((p) => p[2])
  ]);
  return results;
}
function printFullDiagnostics(probes) {
  const mark = (lv) => lv === "green" ? "\u2713" : lv === "yellow" ? "\u25B3" : "\u2717";
  console.log("agent-bus doctor --full\uFF08\u53EA\u8BFB\u8BCA\u65AD\uFF09\uFF1A\n");
  for (const p of probes) {
    console.log(`  [${mark(p.level)}] ${p.name}\uFF1A${p.detail}${p.since !== void 0 && p.since !== "" ? `\uFF08\u5F02\u5E38\u81EA ${p.since}\uFF09` : ""}${p.lastOk !== void 0 ? `\uFF08\u6700\u540E\u6B63\u5E38\uFF1A${p.lastOk}\uFF09` : ""}`);
    if (p.level === "red" && p.fix !== void 0) {
      console.log(`      \u21B3 \u5904\u7F6E\uFF1A${p.fix}${p.sideEffect !== void 0 ? `\uFF08\u526F\u4F5C\u7528\uFF1A${p.sideEffect}\uFF09` : ""}`);
    }
  }
  const reds = probes.filter((p) => p.level === "red").length;
  const yellows = probes.filter((p) => p.level === "yellow").length;
  console.log(`
\u6C47\u603B\uFF1A${probes.length} \u63A2\u9488\u2014\u2014\u7EFF ${probes.length - reds - yellows}\uFF0F\u9EC4 ${yellows}\uFF0F\u7EA2 ${reds}\uFF08\u9EC4\uFF1D\u63D0\u793A\u4E0D\u963B\u585E\uFF0C\u7EA2\uFF1D\u6309\u5904\u7F6E\u547D\u4EE4\u62E9\u65F6\u6267\u884C\uFF09`);
}
var STATIC_PATHS;
var init_doctor = __esm({
  "src/doctor.ts"() {
    "use strict";
    init_store();
    init_codefingerprint();
    init_doctor_ledgers();
    init_runtime();
    init_home();
    init_doctor_ledgers();
    STATIC_PATHS = [
      { ide: "Claude Code", config: "~/.claude.json (local/user) / .mcp.json (project)", header: "headers \u2713 headersHelper \u2713", certainty: "\u5B98\u65B9" },
      { ide: "Cursor", config: ".cursor/mcp.json / ~/.cursor/mcp.json", header: "headers \u2713 ${env:NAME} \u2713", certainty: "\u5B98\u65B9" },
      { ide: "Codex", config: "~/.codex/config.toml\uFF08\u539F\u751F\u4E0E WSL \u76EE\u5F55\u4E0D\u540C\uFF09", header: "http_headers \u2713 env_http_headers \u2713", certainty: "\u5B98\u65B9" },
      { ide: "MiniMax Code", config: "~/.minimax/mcp.json", header: "http/streamable-http/sse \u5747 url+headers \u2713", certainty: "\u5B98\u65B9" },
      { ide: "VS Code Copilot", config: "Copilot Global / .mcp.json", header: "\u5F85\u6838", certainty: "\u5B98\u65B9" },
      { ide: "OpenCode", config: "opencode.json mcp \u6BB5", header: "\u5F85\u5B9E\u6D4B", certainty: "\u793E\u533A" },
      { ide: "TRAE CN", config: ".../trae/user/mcp.json", header: "\u5F85\u5B9E\u6D4B", certainty: "\u793E\u533A" },
      { ide: "Qoder", config: "~/.qoder/settings.json", header: "\u5F85\u5B9E\u6D4B", certainty: "\u793E\u533A" },
      { ide: "WorkBuddy AI", config: "~/.workbuddy-ai/mcp.json\uFF08\u4E0D\u662F .mcp.json\uFF09", header: "\u5F85\u5B9E\u6D4B", certainty: "\u8DEF\u5F84\u5DF2\u786E\u8BA4" }
    ];
  }
});

// src/workspace.ts
import fs12 from "node:fs";
import path13 from "node:path";
function normalizeWorkspaceRoot(raw) {
  let p = raw.trim();
  if (p === "") throw new Error("workspace_root \u4E3A\u7A7A");
  p = p.replace(/\\/g, "/");
  while (p.length > 3 && p.endsWith("/")) p = p.slice(0, -1);
  let resolved = p;
  if (fs12.existsSync(p)) {
    try {
      resolved = fs12.realpathSync(p);
    } catch {
      resolved = path13.resolve(p);
    }
    resolved = resolved.replace(/\\/g, "/");
  } else {
    resolved = path13.resolve(p).replace(/\\/g, "/");
  }
  resolved = resolved.replace(/^[A-Z]:/, (m) => m.toLowerCase());
  while (resolved.length > 3 && resolved.endsWith("/")) resolved = resolved.slice(0, -1);
  const key = process.platform === "win32" ? resolved.toLowerCase() : resolved;
  return { key, root: resolved };
}
function resolveWorkspace(param, observedKeys, displayByKey, opts) {
  if (param !== void 0 && param !== "") {
    const { key, root } = normalizeWorkspaceRoot(param);
    return { ok: true, key, root };
  }
  const unique = [...new Set(observedKeys)];
  if (unique.length === 1) {
    const key = unique[0];
    return { ok: true, key, root: displayByKey.get(key) ?? key };
  }
  const known = unique.map((k) => displayByKey.get(k) ?? k);
  if (unique.length === 0) return { ok: false, code: "NO_WORKSPACE", known };
  if (opts?.resolveWsAuto === true && typeof opts.clientCwd === "string" && opts.clientCwd.trim() !== "") {
    const cwdKey = normalizeWorkspaceRoot(opts.clientCwd).key;
    const candidates = unique.filter((k) => cwdKey === k || cwdKey.startsWith(k + "/"));
    const surviving = candidates.filter((c) => !candidates.some((o) => o !== c && c.startsWith(o + "/")));
    if (surviving.length === 1) {
      const key = surviving[0];
      return { ok: true, key, root: displayByKey.get(key) ?? key };
    }
  }
  return { ok: false, code: "WORKSPACE_AMBIGUOUS", known };
}
var init_workspace = __esm({
  "src/workspace.ts"() {
    "use strict";
  }
});

// src/pool.ts
import fs13 from "node:fs";
import path14 from "node:path";
import crypto3 from "node:crypto";
function poolFileNameOf(wsKey) {
  const safe = wsKey.replace(/[^a-z0-9._-]/g, "_").slice(0, 40).replace(/_+$/, "");
  const h = crypto3.createHash("sha256").update(wsKey, "utf8").digest("hex").slice(0, 8);
  return `${safe || "pool"}-${h}.json`;
}
function poolDirOf(home) {
  return path14.join(home, "identity-pools");
}
function poolPathOf(home, wsKey) {
  return path14.join(poolDirOf(home), poolFileNameOf(wsKey));
}
function loadPool(home, wsKey) {
  let text;
  try {
    text = fs13.readFileSync(poolPathOf(home, wsKey), "utf8");
  } catch {
    return void 0;
  }
  if (text.charCodeAt(0) === 65279) text = text.slice(1);
  try {
    const parsed = JSON.parse(text);
    if (parsed === null || typeof parsed !== "object" || !Array.isArray(parsed.seats)) return void 0;
    return {
      schema_version: POOL_SCHEMA_VERSION,
      workspace_key: typeof parsed.workspace_key === "string" ? parsed.workspace_key : wsKey,
      seats: parsed.seats.filter((s) => s !== null && typeof s === "object" && typeof s.seat === "string"),
      occupancy: Array.isArray(parsed.occupancy) ? parsed.occupancy.filter(
        (o) => o !== null && typeof o === "object" && typeof o.seat === "string" && typeof o.agent_id === "string"
      ) : []
    };
  } catch {
    return void 0;
  }
}
function savePool(home, wsKey, pool) {
  fs13.mkdirSync(poolDirOf(home), { recursive: true });
  writeJsonAtomic(poolPathOf(home, wsKey), pool);
}
function listPools(home) {
  let names;
  try {
    names = fs13.readdirSync(poolDirOf(home));
  } catch {
    return [];
  }
  const out = [];
  for (const name of names) {
    if (!name.endsWith(".json")) continue;
    try {
      const parsed = JSON.parse(fs13.readFileSync(path14.join(poolDirOf(home), name), "utf8"));
      if (parsed !== null && typeof parsed === "object" && Array.isArray(parsed.seats) && typeof parsed.workspace_key === "string") {
        out.push({
          schema_version: POOL_SCHEMA_VERSION,
          workspace_key: parsed.workspace_key,
          seats: parsed.seats,
          occupancy: Array.isArray(parsed.occupancy) ? parsed.occupancy : []
        });
      }
    } catch {
    }
  }
  return out;
}
function mintPool(home, wsKey, seats = DEFAULT_POOL_SEATS) {
  const existing = loadPool(home, wsKey);
  if (existing !== void 0) return { pool: existing, minted: false };
  const pool = { schema_version: POOL_SCHEMA_VERSION, workspace_key: wsKey, seats, occupancy: [] };
  savePool(home, wsKey, pool);
  return { pool, minted: true };
}
function normalizePoolWsKey(raw) {
  return normalizeWorkspaceRoot(raw).key;
}
var POOL_SCHEMA_VERSION, DEFAULT_POOL_SEATS;
var init_pool = __esm({
  "src/pool.ts"() {
    "use strict";
    init_store();
    init_workspace();
    POOL_SCHEMA_VERSION = 1;
    DEFAULT_POOL_SEATS = [
      { seat: "\u6C60\u4E2D\u4E66", desc: "\u672C\u9879\u76EE\u5165\u53E3/\u5206\u62E3/\u65E8\u610F\u627F\u63A5\uFF08\u5168\u5C40\u4E2D\u4E66\u4ECD\u662F\u8F6C\u5448\u67A2\u7EBD\uFF0C\u6C60\u4E2D\u4E66\u662F\u5C31\u5730\u5165\u53E3\uFF09" },
      { seat: "\u6C60\u53C2\u8BAE", desc: "\u672C\u9879\u76EE\u590D\u6838\u7EC4\u7EC7\u2014\u2014\u53EA\u505A\u9879\u76EE\u5185\u81EA\u67E5/\u7EC4\u7EC7\u590D\u6838\uFF0C\u4E0D\u6784\u6210\u8DE8\u6E90 L1 \u72EC\u7ACB\u590D\u6838\uFF1B\u7EC4\u7EC7\u590D\u6838\u5C5E\u300C\u7701\u5BA1\u300D\uFF08\u7AE0\u7A0B \xA785 \u9879\u76EE\u5C42\uFF09" },
      { seat: "\u6C60\u7AE0\u4EAC\u7532", desc: "\u6267\u884C\u5C97\uFF08\u7F16\u5236\u5C97\u4F4D\uFF0C\u6301\u4E45\u2014\u2014\u4E0E\u53F0\u8D26\u4E00\u6B21\u6027\u7AE0\u4EAC\u5DE5\u4F4D\u4E0D\u540C\u5C42\uFF09" },
      { seat: "\u6C60\u7AE0\u4EAC\u4E59", desc: "\u5E76\u884C\u6267\u884C\u5C97" },
      { seat: "\u6C60\u8BBF\u5BA2", desc: "\u673A\u52A8/\u4E34\u65F6\u534F\u4F5C\uFF1A\u5230\u573A\u9886\u6D3B\u3001\u8D70\u4EBA\u79BB\u5E2D\uFF08\u4E0E\u5168\u5C40\u8BBF\u5BA2\u8BED\u4E49\u540C\u65CF\uFF09" }
    ];
  }
});

// src/paths.ts
import path15 from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath as fileURLToPath4 } from "node:url";
function templatePath(name) {
  return path15.join(TEMPLATES_DIR, name);
}
function cliNodeArgs() {
  const entry2 = process.argv[1];
  if (!entry2) throw new Error("\u65E0\u6CD5\u5B9A\u4F4D CLI \u5165\u53E3");
  const resolved = path15.resolve(entry2);
  if (!resolved.endsWith(".ts")) return [resolved];
  const require4 = createRequire(import.meta.url);
  const tsxPkg = require4.resolve("tsx/package.json");
  return [path15.join(path15.dirname(tsxPkg), "dist", "cli.mjs"), resolved];
}
var moduleDir2, bundled3, SERVER_DIR, TEMPLATES_DIR;
var init_paths = __esm({
  "src/paths.ts"() {
    "use strict";
    moduleDir2 = path15.dirname(fileURLToPath4(import.meta.url));
    bundled3 = path15.basename(moduleDir2) === "dist";
    SERVER_DIR = bundled3 ? path15.dirname(moduleDir2) : path15.resolve(moduleDir2, "..");
    TEMPLATES_DIR = bundled3 ? path15.join(moduleDir2, "templates") : path15.join(SERVER_DIR, "templates");
  }
});

// src/npm-cli.ts
import fs14 from "node:fs";
import path16 from "node:path";
function resolveNpmCli(execPath = process.execPath, env = process.env) {
  const execDir = path16.dirname(execPath);
  const candidates = [];
  if (env.npm_execpath) candidates.push(env.npm_execpath);
  candidates.push(path16.join(execDir, "node_modules", "npm", "bin", "npm-cli.js"));
  candidates.push(path16.resolve(execDir, "..", "lib", "node_modules", "npm", "bin", "npm-cli.js"));
  const pathValue = env.PATH ?? env.Path ?? "";
  for (const dir of pathValue.split(path16.delimiter).filter(Boolean)) {
    const shim = path16.join(dir, process.platform === "win32" ? "npm.cmd" : "npm");
    if (!fs14.existsSync(shim)) continue;
    try {
      const real = fs14.realpathSync(shim);
      if (real.endsWith(`${path16.sep}npm-cli.js`)) candidates.push(real);
    } catch {
    }
    candidates.push(path16.resolve(dir, "..", "node_modules", "npm", "bin", "npm-cli.js"));
  }
  const found = [...new Set(candidates)].find((p) => fs14.existsSync(p));
  if (!found) throw new Error(`\u627E\u4E0D\u5230 npm-cli.js\uFF1B\u5DF2\u63A2\u6D4B\uFF1A${[...new Set(candidates)].join(" | ")}`);
  return found;
}
var init_npm_cli = __esm({
  "src/npm-cli.ts"() {
    "use strict";
  }
});

// src/setup.ts
var setup_exports = {};
__export(setup_exports, {
  SUPPORTED_IDES: () => SUPPORTED_IDES,
  UNSUPPORTED_IDES: () => UNSUPPORTED_IDES,
  applySetup: () => applySetup,
  assertNpxRealWriteAllowed: () => assertNpxRealWriteAllowed,
  assertSupportedNode: () => assertSupportedNode,
  npxCacheWarning: () => npxCacheWarning,
  planSetup: () => planSetup,
  runSetup: () => runSetup,
  runtimePaths: () => runtimePaths,
  writeRuntime: () => writeRuntime
});
import fs15 from "node:fs";
import os5 from "node:os";
import path17 from "node:path";
import net from "node:net";
import { execFileSync as execFileSync3, spawn } from "node:child_process";
import { parseArgs } from "node:util";
import { fileURLToPath as fileURLToPath5 } from "node:url";
import { createRequire as createRequire2 } from "node:module";
import { createInterface } from "node:readline/promises";
function assertSupportedNode(version = process.version) {
  const m = /^v?(\d+)\.(\d+)\.(\d+)/.exec(version);
  if (!m) throw new Error(`\u65E0\u6CD5\u89E3\u6790 Node \u7248\u672C\uFF1A${version}`);
  const major = Number(m[1]);
  const minor = Number(m[2]);
  if (major < 22 || major === 22 && minor < 5) {
    throw new Error(`Node >=22.5 required / \u8981\u6C42\uFF1Bcurrent / \u5F53\u524D ${version}\u3002\u8BF7\u5347\u7EA7 Node \u540E\u91CD\u8BD5 / upgrade Node and retry.`);
  }
}
function npxCacheWarning(env = process.env, entry2 = process.argv[1]) {
  const ua = env.npm_config_user_agent ?? "";
  if (!/\bnpx\b/i.test(ua) && !/[\\/]_npx[\\/]/i.test(entry2 ?? "")) return void 0;
  return "\u68C0\u6D4B\u5230 npx \u4E34\u65F6\u7F13\u5B58\u8FD0\u884C / npx cache detected\uFF1A\u5199\u5165\u7684 shim \u8DEF\u5F84\u53EF\u80FD\u968F npm \u7F13\u5B58\u6E05\u7406\u5931\u6548\u3002\u5EFA\u8BAE\u5148 npm install -g @wenliang9527/agent-bus\uFF0C\u518D\u8FD0\u884C bus setup / install globally before real writes.";
}
function assertNpxRealWriteAllowed(opts, plan, env = process.env, entry2 = process.argv[1]) {
  if (opts.dryRun) return;
  if (plan.mode === "guided") return;
  const npx = npxCacheWarning(env, entry2);
  if (npx) {
    throw new Error(
      `\u62D2\u7EDD\u5728 npx \u4E34\u65F6\u7F13\u5B58\u6001\u5199\u5165 IDE \u914D\u7F6E / refusing to write IDE config from npx cache\uFF08${plan.mode} \u6A21\u5F0F\u4F1A\u843D\u76D8\uFF09\uFF1A${npx}
\u6B63\u8DEF\uFF1Anpm install -g @wenliang9527/agent-bus \u540E\u8FD0\u884C bus setup\uFF1B\u9884\u89C8\u8BF7\u52A0 --dry-run\u3002 / Install globally, or use --dry-run.`
    );
  }
}
function homePath(...parts) {
  return path17.join(os5.homedir(), ...parts);
}
function appDataPath(...parts) {
  const base = process.env.APPDATA ?? homePath("AppData", "Roaming");
  return path17.join(base, ...parts);
}
function dshProfile(opts) {
  return path17.resolve(opts.profile ?? path17.join(os5.homedir(), ".dsh", "profiles", "desktop"));
}
function mimoConfigPath() {
  return process.env.MIMOCODE_CONFIG ?? path17.join(os5.homedir(), ".config", "mimocode", "mimocode.jsonc");
}
function dshPanelPluginDir() {
  return bundled4 ? path17.join(SERVER, "dist", "plugins", "dsh-agent-bus-panel") : path17.resolve(SERVER, "..", "plugins", "dsh-agent-bus-panel");
}
function mimoBlock(agent) {
  const launcher = runtimePaths().launcher.replaceAll("\\", "/");
  return [
    "// >>> agent-bus setup >>>",
    '"agent-bus": {',
    '  "type": "stdio",',
    `  "command": ["node", "${launcher}", "--agent", "${agent}"],`,
    '  "environment": {},',
    '  "enabled": true',
    "}",
    "// <<< agent-bus setup <<<"
  ].join("\n");
}
function mergeMimoJsonc(old, agent) {
  const block = mimoBlock(agent);
  if (old.includes("// >>> agent-bus setup >>>")) {
    return old.replace(/\/\/ >>> agent-bus setup >>>[\s\S]*?\/\/ <<< agent-bus setup <<<\n?/, `${block}
`);
  }
  if (old.trim() === "") return `{
  "mcp": {
    ${block}
  }
}
`;
  const mcp = /["']?mcp["']?\s*:\s*\{/.exec(old);
  if (mcp) {
    const at = mcp.index + mcp[0].length;
    return `${old.slice(0, at)}
    ${block},${old.slice(at)}`;
  }
  const close = old.lastIndexOf("}");
  if (close >= 0) return `${old.slice(0, close)},
  "mcp": {
    ${block}
  }
${old.slice(close)}`;
  throw new Error("MiMo JSONC \u7ED3\u6784\u65E0\u6CD5\u8BC6\u522B\uFF1B\u4E3A\u907F\u514D\u7834\u574F\u6CE8\u91CA\uFF0C\u5DF2\u62D2\u7EDD\u5199\u5165");
}
function entry(agent) {
  return stableShimEntry(agent);
}
function markedToml(agent) {
  const launcher = runtimePaths().launcher.replaceAll("\\", "/");
  return [
    "# >>> agent-bus setup >>>",
    "[mcp_servers.agent-bus]",
    'command = "node"',
    `args = ['${launcher}', '--agent', '${agent}']`,
    "startup_timeout_sec = 30",
    "# <<< agent-bus setup <<<",
    ""
  ].join("\n");
}
function planSetup(opts) {
  const workspace = path17.resolve(opts.workspace);
  const agent = `bus-${opts.ide}`;
  const notes = [];
  const npxWarning = npxCacheWarning();
  if (npxWarning) notes.push(npxWarning);
  let mode;
  let configPath;
  let configText;
  let command;
  switch (opts.ide) {
    case "cursor":
      mode = "json";
      configPath = path17.join(workspace, ".cursor", "mcp.json");
      break;
    case "kimi":
      mode = "json";
      configPath = homePath(".kimi-code", "mcp.json");
      break;
    case "cline":
      mode = "json";
      configPath = homePath(".cline", "data", "settings", "cline_mcp_settings.json");
      break;
    case "opencode":
      mode = "json";
      configPath = homePath(".opencode", "opencode.json");
      break;
    case "mcode": {
      const root = process.env.MCodeRoot;
      if (!root) throw new Error("mcode \u9700\u8981\u8BBE\u7F6E MCodeRoot \u73AF\u5883\u53D8\u91CF\u6307\u5411\u5176 dataDir");
      mode = "json";
      configPath = path17.join(root, "mcp.json");
      break;
    }
    case "trae":
      mode = "json";
      configPath = appDataPath("Trae CN", "User", "mcp.json");
      break;
    case "zcode":
      mode = "json";
      configPath = homePath(".zcode", "cli", "config.json");
      break;
    case "codex":
      mode = "toml";
      configPath = homePath(".codex", "config.toml");
      configText = markedToml(agent);
      break;
    case "claude-code":
      mode = "cli";
      command = ["claude", "mcp", "add", "--scope", "user", "--transport", "stdio", "agent-bus", "--", "node", runtimePaths().launcher, "--agent", agent];
      notes.push("\u5C06\u8C03\u7528 claude CLI\uFF1B\u540C\u540D\u6761\u76EE\u53EF\u80FD\u88AB\u8986\u76D6");
      break;
    case "dsh":
      mode = "dsh";
      configPath = path17.join(dshProfile(opts), "package.json");
      notes.push(`\u5C06\u5728 ${dshProfile(opts)} \u5B89\u88C5 DSH panel \u5E76\u8FFD\u52A0 cordis patch\uFF08bridge \u4ECD\u7528 tools/install-host-plugin.mjs\uFF09`);
      break;
    case "mimo":
      mode = "jsonc";
      configPath = mimoConfigPath();
      configText = mergeMimoJsonc(fs15.existsSync(configPath) ? fs15.readFileSync(configPath, "utf8") : "", agent);
      notes.push("MiMo \u4F7F\u7528 JSONC \u6807\u8BB0\u6BB5\u5408\u5E76\uFF0C\u4FDD\u7559\u6CE8\u91CA\uFF1B\u7ED3\u6784\u65E0\u6CD5\u8BC6\u522B\u65F6\u62D2\u7EDD\u5199\u5165");
      break;
    default:
      throw new Error(UNSUPPORTED_IDES[opts.ide] ?? `\u4E0D\u652F\u6301\u7684 IDE\uFF1A${opts.ide}`);
  }
  if (mode === "json" && configPath) {
    const existing = fs15.existsSync(configPath) ? fs15.readFileSync(configPath, "utf8") : "";
    const doc = existing.trim() === "" ? {} : JSON.parse(existing);
    if (opts.ide === "zcode") {
      doc.mcp ??= {};
      doc.mcp.servers ??= {};
      doc.mcp.servers["agent-bus"] = entry(agent);
    } else {
      doc.mcpServers ??= {};
      doc.mcpServers["agent-bus"] = entry(agent);
    }
    configText = JSON.stringify(doc, null, 2) + "\n";
  }
  if (configPath) notes.push(fs15.existsSync(configPath) ? "\u914D\u7F6E\u6587\u4EF6\u5DF2\u5B58\u5728\uFF0C\u5C06\u5907\u4EFD\u540E\u5408\u5E76" : "\u5C06\u65B0\u5EFA\u914D\u7F6E\u6587\u4EF6");
  notes.push("\u5C06\u5237\u65B0\u7A33\u5B9A shim launcher \u4E0E runtime \u6307\u9488");
  const agentsPath = path17.join(workspace, "AGENTS.md");
  const agentsText = opts.withAgents ? fs15.readFileSync(agentsTemplate(opts.lang), "utf8") : void 0;
  if (opts.withAgents) {
    const old = fs15.existsSync(agentsPath) ? fs15.readFileSync(agentsPath, "utf8") : "";
    if (old.includes("# --- agent-bus begin ---")) notes.push("AGENTS.md \u5DF2\u542B agent-bus \u6807\u8BB0\u6BB5\uFF0C\u5C06\u8DF3\u8FC7");
    else if (old !== "") notes.push("AGENTS.md \u5DF2\u5B58\u5728\uFF0C\u5C06\u5907\u4EFD\u5E76\u8FFD\u52A0 agent-bus \u6807\u8BB0\u6BB5");
    else notes.push("\u5C06\u65B0\u5EFA AGENTS.md \u5E76\u5199\u5165 agent-bus \u6807\u8BB0\u6BB5");
  }
  return { ide: opts.ide, workspace, mode, configPath, configText, command, agentsPath, agentsText, notes };
}
function writeWithBackup(file, text) {
  const backup = fs15.existsSync(file) ? `${file}.bak-agent-bus-${Date.now()}` : void 0;
  if (backup) fs15.copyFileSync(file, backup);
  fs15.mkdirSync(path17.dirname(file), { recursive: true });
  fs15.writeFileSync(file, text, "utf8");
  return backup;
}
function installDshPanel(opts) {
  const profile = dshProfile(opts);
  const pluginDir = dshPanelPluginDir();
  if (!fs15.existsSync(pluginDir)) throw new Error(`DSH panel \u63D2\u4EF6\u76EE\u5F55\u4E0D\u5B58\u5728\uFF1A${pluginDir}`);
  const pkgFile = path17.join(profile, "package.json");
  const patchFile = path17.join(profile, "cordis.patch.yml");
  const pkg = fs15.existsSync(pkgFile) ? JSON.parse(fs15.readFileSync(pkgFile, "utf8")) : { dependencies: {} };
  pkg.dependencies ??= {};
  const pm = fs15.existsSync(path17.join(profile, "pnpm-lock.yaml")) ? "pnpm" : "npm";
  pkg.dependencies["@wenliang9527/dsh-agent-bus-panel"] = `${pm === "pnpm" ? "link" : "file"}:${pluginDir.replaceAll("\\", "/")}`;
  const backups = [];
  const pkgBackup = writeWithBackup(pkgFile, JSON.stringify(pkg, null, 2) + "\n");
  if (pkgBackup) backups.push(pkgBackup);
  const block = `
- insert:
    - id: wenliang9527-agent-bus-panel
      name: '@wenliang9527/dsh-agent-bus-panel'
`;
  const oldPatch = fs15.existsSync(patchFile) ? fs15.readFileSync(patchFile, "utf8") : "";
  if (!oldPatch.includes(block.trim())) {
    const patchBackup = writeWithBackup(patchFile, `${oldPatch}${oldPatch.endsWith("\n") || oldPatch === "" ? "" : "\n"}${block}`);
    if (patchBackup) backups.push(patchBackup);
  }
  if (pm === "npm") execFileSync3(process.execPath, [resolveNpmCli(), "install"], { cwd: profile, stdio: "ignore" });
  else execFileSync3(pm, ["install"], { cwd: profile, stdio: "ignore" });
  return { written: [pkgFile, patchFile], backups };
}
async function promptLine(question) {
  if (!process.stdin.isTTY) return "";
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return (await rl.question(question)).trim();
  } finally {
    rl.close();
  }
}
async function confirm(question, yes) {
  if (yes) return true;
  if (!process.stdin.isTTY) return false;
  return (await promptLine(`${question} [y/N] `)).toLowerCase() === "y";
}
async function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.once("error", reject);
    s.listen(0, "127.0.0.1", () => {
      const addr = s.address();
      if (addr === null || typeof addr === "string") {
        reject(new Error("\u65E0\u6CD5\u83B7\u53D6\u7A7A\u95F2\u7AEF\u53E3"));
        return;
      }
      s.close((e) => e ? reject(e) : resolve(addr.port));
    });
  });
}
async function verifyIsolated(ide, workspace) {
  const home = fs15.mkdtempSync(path17.join(os5.tmpdir(), "bus-setup-verify-"));
  const port = await freePort();
  fs15.writeFileSync(path17.join(home, "config.json"), JSON.stringify({ port }));
  const env = { ...process.env, AGENT_BUS_HOME: home };
  const run = (args) => execFileSync3(process.execPath, [...BUS_ARGS, ...args], { env, stdio: "ignore" });
  let child;
  try {
    run(["init", "--ide", ide, "--name", `bus-${ide}`]);
    child = spawn(process.execPath, [...BUS_ARGS, "up"], { env, stdio: "ignore", windowsHide: true });
    let ready = false;
    for (let i = 0; i < 120; i++) {
      try {
        const r = await fetch(`http://127.0.0.1:${port}/healthz`, { signal: AbortSignal.timeout(200) });
        const j = await r.json();
        if (j.status === "ready") {
          ready = true;
          break;
        }
      } catch {
      }
      await new Promise((r) => setTimeout(r, 50));
    }
    if (!ready) throw new Error("\u9694\u79BB\u603B\u7EBF\u542F\u52A8\u8D85\u65F6");
    const tokens = JSON.parse(fs15.readFileSync(path17.join(home, "tokens.json"), "utf8")).tokens;
    const token = Object.values(tokens)[0].token;
    const { Client, StreamableHTTPClientTransport } = await import("@modelcontextprotocol/client");
    const client = new Client({ name: "bus-setup-verify", version: "0.1.0" });
    await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/mcp`), {
      requestInit: { headers: { Authorization: `Bearer ${token}` } }
    }));
    const res = await client.callTool({ name: "bus_status", arguments: { workspace_root: workspace } });
    await client.close();
    if (res.isError) throw new Error("\u9694\u79BB bus_status \u9A8C\u8BC1\u5931\u8D25");
  } finally {
    try {
      run(["down"]);
    } catch {
    }
    child?.kill();
    fs15.rmSync(home, { recursive: true, force: true });
  }
}
async function applySetup(opts) {
  assertSupportedNode();
  const plan = planSetup(opts);
  const written = [];
  const backups = [];
  if (opts.dryRun) return { plan, written, backups, verified: false };
  assertNpxRealWriteAllowed(opts, plan);
  if (!await confirm(`\u5C06\u6309 ${plan.mode} \u6A21\u5F0F\u914D\u7F6E ${plan.ide}\uFF0C\u7EE7\u7EED\uFF1F`, opts.yes)) {
    throw new Error("\u5DF2\u53D6\u6D88");
  }
  const runtime2 = writeRuntime();
  written.push(runtime2.launcher, runtime2.runtime);
  if (plan.mode === "json" && plan.configPath && plan.configText !== void 0) {
    const backup = writeWithBackup(plan.configPath, plan.configText);
    if (backup) backups.push(backup);
    written.push(plan.configPath);
  } else if (plan.mode === "toml" && plan.configPath && plan.configText !== void 0) {
    const old = fs15.existsSync(plan.configPath) ? fs15.readFileSync(plan.configPath, "utf8") : "";
    const next = /# >>> agent-bus setup >>>[\s\S]*?# <<< agent-bus setup <<<\n?/.test(old) ? old.replace(/# >>> agent-bus setup >>>[\s\S]*?# <<< agent-bus setup <<<\n?/, plan.configText) : `${old}${old.endsWith("\n") || old === "" ? "" : "\n"}${plan.configText}`;
    const backup = writeWithBackup(plan.configPath, next);
    if (backup) backups.push(backup);
    written.push(plan.configPath);
  } else if (plan.mode === "jsonc" && plan.configPath && plan.configText !== void 0) {
    const backup = writeWithBackup(plan.configPath, plan.configText);
    if (backup) backups.push(backup);
    written.push(plan.configPath);
  } else if (plan.mode === "dsh") {
    const installed = installDshPanel(opts);
    written.push(...installed.written);
    backups.push(...installed.backups);
  } else if (plan.mode === "cli" && plan.command) {
    execFileSync3(plan.command[0], plan.command.slice(1), { stdio: "inherit" });
    written.push("claude mcp CLI");
  } else if (plan.mode === "guided") {
    for (const note of plan.notes) console.log(`[setup] ${note}`);
  }
  if (plan.agentsText && plan.agentsPath) {
    const old = fs15.existsSync(plan.agentsPath) ? fs15.readFileSync(plan.agentsPath, "utf8") : "";
    if (!old.includes("# --- agent-bus begin ---")) {
      const section = /# --- agent-bus begin ---[\s\S]*?# --- agent-bus end ---/.exec(plan.agentsText)?.[0] ?? plan.agentsText;
      const next = old === "" ? plan.agentsText : `${old}${old.endsWith("\n") ? "\n" : "\n\n"}${section}
`;
      const backup = writeWithBackup(plan.agentsPath, next);
      if (backup) backups.push(backup);
      written.push(plan.agentsPath);
    }
  }
  await verifyIsolated(plan.ide, plan.workspace);
  return { plan, written, backups, verified: true };
}
async function runSetup(argv) {
  const lang = argv.includes("--lang=en") || argv.includes("--lang") && argv[argv.indexOf("--lang") + 1] === "en" ? "en" : "zh";
  if (argv.includes("--help")) {
    if (lang === "en") {
      console.log("Usage: bus setup [--ide <ide>] [--workspace <absolute-path>] [--dry-run] [--yes] [--with-agents] [--lang en|zh]");
      console.log("Workspace defaults to the current directory. In an interactive terminal, omitting --ide opens a supported-IDE prompt.");
      console.log("Requires Node >=22.5. npx cache runs only allow --dry-run; install globally before writing real configuration.");
    } else {
      console.log("\u7528\u6CD5\uFF1Abus setup [--ide <ide>] [--workspace <\u7EDD\u5BF9\u8DEF\u5F84>] [--dry-run] [--yes] [--with-agents] [--lang en|zh]");
      console.log("\u7701\u7565 --workspace \u65F6\u9ED8\u8BA4\u5F53\u524D\u76EE\u5F55\uFF1B\u7701\u7565 --ide \u65F6\u5728\u4EA4\u4E92\u7EC8\u7AEF\u4E2D\u5217\u51FA\u652F\u6301\u540D\u5355\u3002");
      console.log("\u8981\u6C42\uFF1ANode >=22.5\uFF1Bnpx \u7F13\u5B58\u6001\u53EA\u8BB8 --dry-run \u9884\u89C8\uFF0C\u771F\u5199\u5165\u8BF7\u5148 npm install -g @wenliang9527/agent-bus\u3002");
    }
    return;
  }
  const { values } = parseArgs({
    args: argv,
    options: {
      ide: { type: "string" },
      workspace: { type: "string" },
      "dry-run": { type: "boolean" },
      yes: { type: "boolean" },
      "with-agents": { type: "boolean" },
      profile: { type: "string" },
      lang: { type: "string" }
    }
  });
  let ide = values.ide;
  let workspace = values.workspace;
  if (!ide) {
    if (!process.stdin.isTTY) throw new Error(lang === "en" ? `--ide is required in a non-interactive terminal. Supported: ${SUPPORTED_IDES.join("/")}` : `--ide \u5FC5\u586B\uFF08\u975E\u4EA4\u4E92\u7EC8\u7AEF\uFF09\u3002\u652F\u6301\uFF1A${SUPPORTED_IDES.join("/")}`);
    ide = await promptLine(lang === "en" ? `IDE [${SUPPORTED_IDES.join("/")}]: ` : `IDE [${SUPPORTED_IDES.join("/")}]: `);
    if (!ide) throw new Error(lang === "en" ? "No IDE selected" : "\u672A\u9009\u62E9 IDE");
  }
  if (!workspace) {
    const cwd = process.cwd();
    workspace = process.stdin.isTTY ? await promptLine(`\u5DE5\u4F5C\u533A [${cwd}]: `) || cwd : cwd;
  }
  const result = await applySetup({
    ide,
    workspace: path17.resolve(workspace),
    dryRun: Boolean(values["dry-run"]),
    yes: Boolean(values.yes),
    withAgents: Boolean(values["with-agents"]),
    profile: values.profile,
    lang
  });
  if (values["dry-run"]) {
    console.log(JSON.stringify(result.plan, null, 2));
    return;
  }
  for (const note of result.plan.notes) console.log(`[setup] ${note}`);
  if (lang === "en") {
    console.log(`[setup] \u2713 ${result.plan.ide} configured; ${result.written.length} item(s) written; isolated verification ${result.verified ? "passed" : "skipped"}`);
    for (const b of result.backups) console.log(`  backup: ${b}`);
    console.log('Next: open a new IDE session and say "check in".');
  } else {
    console.log(`[setup] \u2713 ${result.plan.ide} \u63A5\u5165\u5B8C\u6210\uFF1B\u5199\u5165 ${result.written.length} \u9879\uFF0C\u9694\u79BB\u9A8C\u8BC1 ${result.verified ? "\u901A\u8FC7" : "\u672A\u8FD0\u884C"}`);
    for (const f of result.written) console.log(`  - ${f}`);
    for (const b of result.backups) console.log(`  \u5907\u4EFD\uFF1A${b}`);
    console.log("\u4E0B\u4E00\u6B65\uFF1A\u65B0\u5F00\u4F1A\u8BDD\u8BF4\u300C\u70B9\u536F\u300D\u3002");
  }
}
var moduleDir3, SERVER, require2, bundled4, TSX, BUS, BUS_ARGS, agentsTemplate, SUPPORTED_IDES, UNSUPPORTED_IDES;
var init_setup = __esm({
  "src/setup.ts"() {
    "use strict";
    init_runtime();
    init_npm_cli();
    init_runtime();
    moduleDir3 = path17.dirname(fileURLToPath5(import.meta.url));
    SERVER = path17.resolve(moduleDir3, "..");
    require2 = createRequire2(import.meta.url);
    bundled4 = path17.basename(moduleDir3) === "dist";
    TSX = bundled4 ? "" : path17.join(path17.dirname(require2.resolve("tsx/package.json")), "dist", "cli.mjs");
    BUS = bundled4 ? path17.join(SERVER, "dist", "bus.mjs") : path17.join(SERVER, "bin", "bus.ts");
    BUS_ARGS = bundled4 ? [BUS] : [TSX, BUS];
    agentsTemplate = (lang) => path17.join(SERVER, "templates", lang === "en" ? "AGENTS-workspace.en.md" : "AGENTS-workspace.md");
    SUPPORTED_IDES = ["zcode", "dsh", "kimi", "codex", "cline", "opencode", "mcode", "mimo", "trae", "cursor", "claude-code"];
    UNSUPPORTED_IDES = {
      minimax: "\u914D\u7F6E\u8DEF\u5F84\u5728\u5B9E\u5F55\u4E0E\u6A21\u677F\u95F4\u51B2\u7A81\uFF0C\u9996\u7248\u4E0D\u731C\u5199",
      step: "\u9996\u7248\u914D\u7F6E\u5F62\u6001\u672A\u6838\u5B9E"
    };
  }
});

// src/quickstart.ts
var quickstart_exports = {};
__export(quickstart_exports, {
  runQuickstart: () => runQuickstart
});
import fs16 from "node:fs";
import os6 from "node:os";
import path18 from "node:path";
import net2 from "node:net";
import { execFileSync as execFileSync4, spawn as spawn2 } from "node:child_process";
import { createRequire as createRequire3 } from "node:module";
import { fileURLToPath as fileURLToPath6 } from "node:url";
async function freePort2() {
  return new Promise((resolve, reject) => {
    const s = net2.createServer();
    s.once("error", reject);
    s.listen(0, "127.0.0.1", () => {
      const addr = s.address();
      if (addr === null || typeof addr === "string") {
        reject(new Error("\u65E0\u6CD5\u83B7\u53D6\u7A7A\u95F2\u7AEF\u53E3"));
        return;
      }
      s.close((e) => e ? reject(e) : resolve(addr.port));
    });
  });
}
async function waitReady(port) {
  for (let i = 0; i < 200; i++) {
    try {
      const r = await fetch(`http://127.0.0.1:${port}/healthz`, { signal: AbortSignal.timeout(200) });
      const j = await r.json();
      if (j.status === "ready") return;
    } catch {
    }
    await sleep(50);
  }
  throw new Error("quickstart \u9694\u79BB\u603B\u7EBF\u542F\u52A8\u8D85\u65F6");
}
async function runQuickstart(argv = []) {
  if (argv.includes("--help")) {
    console.log("\u7528\u6CD5\uFF1Abus quickstart [--json]");
    console.log("\u5728\u4E34\u65F6 home\u3001\u7AEF\u53E3\u548C\u5DE5\u4F5C\u533A\u4E2D\u81EA\u52A8\u8DD1\u901A delegate \u2192 claim \u2192 progress \u2192 complete\uFF0C\u4E0D\u63A5\u89E6\u771F\u5B9E\u603B\u7EBF\u3002");
    return { terminal: "help", task_id: "", steps: [], cleaned: true, temp_root: "" };
  }
  const root = fs16.mkdtempSync(path18.join(os6.tmpdir(), "bus-quickstart-"));
  const home = path18.join(root, "home");
  const workspace = path18.join(root, "workspace");
  const resultRef = path18.join(workspace, "demo-result.txt");
  fs16.mkdirSync(home, { recursive: true });
  fs16.mkdirSync(workspace, { recursive: true });
  const port = await freePort2();
  fs16.writeFileSync(path18.join(home, "config.json"), JSON.stringify({ port }));
  const env = { ...process.env, AGENT_BUS_HOME: home };
  const runBus = (args) => execFileSync4(process.execPath, [...BUS_ARGS2, ...args], { env, stdio: "ignore" });
  let child;
  let cleaned = false;
  let result;
  try {
    runBus(["init", "--ide", "cursor", "--name", "bus-demo-a", "--mask-token"]);
    runBus(["init", "--ide", "cursor", "--name", "bus-demo-b", "--mask-token"]);
    const principals = JSON.parse(fs16.readFileSync(path18.join(home, "principals.json"), "utf8"));
    const a = principals.issued.find((p) => p.name === "bus-demo-a");
    const b = principals.issued.find((p) => p.name === "bus-demo-b");
    if (!a?.agent_id || !b?.agent_id) throw new Error("quickstart \u8EAB\u4EFD\u521D\u59CB\u5316\u5931\u8D25");
    child = spawn2(process.execPath, [...BUS_ARGS2, "up"], { env, stdio: "ignore", windowsHide: true });
    await waitReady(port);
    const tokens = JSON.parse(fs16.readFileSync(path18.join(home, "tokens.json"), "utf8")).tokens;
    const { Client, StreamableHTTPClientTransport } = await import("@modelcontextprotocol/client");
    const call = async (tokenKey, name, args) => {
      const client = new Client({ name: "bus-quickstart", version: "0.1.0" });
      const token = tokens[tokenKey]?.token;
      if (!token) throw new Error(`quickstart \u7F3A\u5C11 token\uFF1A${tokenKey}`);
      try {
        await client.connect(new StreamableHTTPClientTransport(`http://127.0.0.1:${port}/mcp`, {
          requestInit: { headers: { Authorization: `Bearer ${token}` } }
        }));
        const result2 = await client.callTool({ name, arguments: args });
        if (result2.isError) throw new Error(`${name} \u5931\u8D25\uFF1A${result2.content?.map((c) => c.text ?? "").join("\n")}`);
        return result2.content?.map((c) => c.text ?? "").join("\n") ?? "";
      } finally {
        await client.close().catch(() => {
        });
      }
    };
    const steps = [];
    await call("cursor:bus-demo-a", "bus_status", { workspace_root: workspace.replaceAll("\\", "/") });
    steps.push("bus_status");
    const delegated = await call("cursor:bus-demo-a", "bus_delegate", { to: b.agent_id, intent: "quickstart \u6F14\u793A\u4EFB\u52A1\uFF1A\u8BF7\u8BFB\u53D6\u5E76\u56DE\u590D\u6536\u5230\uFF0C\u4E0D\u4FEE\u6539\u4EFB\u4F55\u6587\u4EF6\u3002", preset: "simple" });
    steps.push("bus_delegate");
    const taskId = /"task_id":"([^"]+)"/.exec(delegated)?.[1];
    if (!taskId) throw new Error("quickstart \u672A\u8FD4\u56DE task_id");
    await call("cursor:bus-demo-b", "bus_status", { workspace_root: workspace.replaceAll("\\", "/") });
    await call("cursor:bus-demo-b", "bus_claim", { task_id: taskId });
    steps.push("bus_claim");
    await call("cursor:bus-demo-b", "bus_progress", { task_id: taskId, summary: "quickstart \u5DF2\u8BFB\u53D6\u4EFB\u52A1" });
    steps.push("bus_progress");
    fs16.writeFileSync(resultRef, "\u6536\u5230\uFF1B\u672A\u4FEE\u6539\u4EFB\u4F55\u6587\u4EF6\u3002\n", "utf8");
    await call("cursor:bus-demo-b", "bus_complete", { task_id: taskId, result_ref: resultRef, summary: "\u6536\u5230\uFF1B\u672A\u4FEE\u6539\u4EFB\u4F55\u6587\u4EF6" });
    steps.push("bus_complete");
    const finalText = await call("cursor:bus-demo-a", "bus_status", { workspace_root: workspace.replaceAll("\\", "/") });
    steps.push("delegator_status");
    const finalLine = finalText.split("\n").find((line) => line.startsWith("{"));
    const digest = finalLine ? JSON.parse(finalLine) : {};
    if (!digest.events?.some((e) => e.kind === "task.completed" && e.task_id === taskId)) throw new Error("quickstart \u59D4\u6D3E\u65B9\u672A\u6536\u5230 completed \u4E8B\u4EF6");
    result = { terminal: "completed", task_id: taskId, steps, cleaned: false, temp_root: root };
  } finally {
    try {
      runBus(["down"]);
    } catch {
    }
    child?.kill();
    fs16.rmSync(root, { recursive: true, force: true });
    cleaned = !fs16.existsSync(root);
    if (result) result.cleaned = cleaned;
  }
  if (!result) throw new Error("quickstart \u672A\u4EA7\u751F\u7ED3\u679C");
  return result;
}
var moduleDir4, SERVER2, bundled5, require3, TSX2, BUS2, BUS_ARGS2, sleep;
var init_quickstart = __esm({
  "src/quickstart.ts"() {
    "use strict";
    moduleDir4 = path18.dirname(fileURLToPath6(import.meta.url));
    SERVER2 = path18.resolve(moduleDir4, "..");
    bundled5 = path18.basename(moduleDir4) === "dist";
    require3 = createRequire3(import.meta.url);
    TSX2 = bundled5 ? "" : path18.join(path18.dirname(require3.resolve("tsx/package.json")), "dist", "cli.mjs");
    BUS2 = bundled5 ? path18.join(SERVER2, "dist", "bus.mjs") : path18.join(SERVER2, "bin", "bus.ts");
    BUS_ARGS2 = bundled5 ? [BUS2] : [TSX2, BUS2];
    sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  }
});

// src/cli-views.ts
var cli_views_exports = {};
__export(cli_views_exports, {
  cliStatsView: () => cliStatsView,
  cliStatusView: () => cliStatusView,
  cliTasksView: () => cliTasksView,
  filterCliTasks: () => filterCliTasks,
  formatAge: () => formatAge,
  isTaskStatus: () => isTaskStatus,
  printCliStatus: () => printCliStatus,
  printCliTasks: () => printCliTasks,
  readCliWorkspaces: () => readCliWorkspaces,
  resolveCliWorkspace: () => resolveCliWorkspace
});
import path19 from "node:path";
function resolveCliWorkspace(home, param) {
  const all = loadWorkspacesFile(home).workspaces;
  if (param === void 0) {
    if (all.length === 1) return all[0];
    throw new Error(all.length === 0 ? "\u5C1A\u65E0\u5DF2\u6CE8\u518C\u5DE5\u4F5C\u533A\uFF1B\u8BF7\u5148\u7531 agent \u8C03\u7528 bus_status \u6CE8\u518C" : "\u591A\u4E2A\u5DF2\u6CE8\u518C\u5DE5\u4F5C\u533A\uFF0C\u8BF7\u663E\u5F0F\u4F20 --workspace");
  }
  const norm = param.replaceAll("\\", "/").toLowerCase();
  const hit = all.find((w) => w.key.toLowerCase() === norm || w.root.replaceAll("\\", "/").toLowerCase() === norm);
  if (!hit) throw new Error(`\u5DE5\u4F5C\u533A\u672A\u6CE8\u518C\uFF1A${param}\uFF1BCLI \u4E0D\u4EE3\u529E\u6CE8\u518C\uFF0C\u8BF7\u5148\u7531 agent \u8C03\u7528 bus_status`);
  return hit;
}
function readTasks(root) {
  const dir = path19.join(root, ".agent-bus");
  const state = readJson(path19.join(dir, "state.json"));
  const map = /* @__PURE__ */ new Map();
  for (const t of state?.tasks ?? []) {
    map.set(t.task_id, {
      task_id: t.task_id,
      status: t.status,
      ...t.lease_owner !== void 0 ? { owner: t.lease_owner } : {},
      ...t.delegator !== void 0 ? { delegator: t.delegator } : {},
      ...t.delegatee !== void 0 ? { delegatee: t.delegatee } : {},
      ...t.created_at !== void 0 ? { created_at: t.created_at } : {},
      ...t.last_activity_ms !== void 0 ? { last_activity_ms: t.last_activity_ms } : {}
    });
  }
  const ledger = readJsonl(path19.join(dir, "ledger.jsonl")).rows;
  for (const r of ledger) {
    const prev = map.get(r.task_id) ?? { task_id: r.task_id, status: "ready" };
    map.set(r.task_id, {
      ...prev,
      status: r.terminal,
      delegator: r.delegator,
      delegatee: r.delegatee,
      ...r.summary !== void 0 ? { summary: r.summary } : {},
      ...r.result_ref !== void 0 ? { result_ref: r.result_ref } : {}
    });
  }
  const events = readJsonl(path19.join(dir, "events.jsonl")).rows.sort((a, b) => a.seq - b.seq);
  for (const e of events) {
    if (e.task_id === void 0) continue;
    const prev = map.get(e.task_id) ?? { task_id: e.task_id, status: "ready", created_at: e.ts };
    const payload = e.payload ?? {};
    if (e.kind === "task.claimed") {
      prev.status = "claimed";
      prev.owner = e.agent_id;
    } else if (e.kind === "task.progress") {
      if (typeof payload.summary === "string") prev.summary = payload.summary;
    } else if (e.kind === "task.completed" || e.kind === "task.failed" || e.kind === "task.cancelled" || e.kind === "task.expired") {
      prev.status = e.kind.slice("task.".length);
    }
    if (typeof e.ts === "string") prev.last_activity_ms = Date.parse(e.ts);
    map.set(e.task_id, prev);
  }
  return [...map.values()].sort((a, b) => (b.last_activity_ms ?? 0) - (a.last_activity_ms ?? 0));
}
function readCliWorkspaces(home, workspace, all = false) {
  const selected = all ? loadWorkspacesFile(home).workspaces : [resolveCliWorkspace(home, workspace)];
  return selected.map((w) => ({ key: w.key, root: w.root, tasks: readTasks(w.root) }));
}
function filterCliTasks(tasks, status, agent) {
  return tasks.filter((t) => {
    if (status !== void 0 && t.status !== status) return false;
    if (agent !== void 0 && t.owner !== agent && t.delegator !== agent && t.delegatee !== agent) return false;
    return true;
  });
}
function cliStatusView(home, workspace, all = false, agent) {
  const rows = readCliWorkspaces(home, workspace, all).map((w) => {
    const tasks = filterCliTasks(w.tasks, void 0, agent);
    const counts = tasks.reduce((acc, t) => {
      acc[t.status] = (acc[t.status] ?? 0) + 1;
      return acc;
    }, {});
    return { workspace: w.root, key: w.key, total: tasks.length, counts, recent: tasks.slice(0, 10) };
  });
  return { workspaces: rows };
}
function cliTasksView(home, workspace, status, agent, all) {
  const rows = readCliWorkspaces(home, workspace, all).flatMap((w) => filterCliTasks(w.tasks, status, agent).map((t) => ({ ...t, workspace: w.root })));
  return { tasks: rows };
}
function cliStatsView(home) {
  const scan = scanDoctorLedgers(home);
  const sorted = [...scan.claimMs].sort((a, b) => a - b);
  const q = (p) => sorted.length === 0 ? 0 : Math.round((sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))] ?? 0) / 6e4);
  return {
    checked_workspaces: scan.checked,
    slow_claims: scan.slowClaims,
    claim_median_min: q(0.5),
    claim_p90_min: q(0.9),
    expired: scan.expiredCount,
    restarts: scan.restartCount,
    problems: scan.problems
  };
}
function isTaskStatus(value) {
  return ["ready", "claimed", "working", "blocked", "completed", "failed", "cancelled", "expired"].includes(value);
}
function formatAge(task) {
  const ms = task.last_activity_ms === void 0 ? 0 : Date.now() - task.last_activity_ms;
  if (!Number.isFinite(ms) || ms < 0) return "-";
  if (ms < 6e4) return `${Math.floor(ms / 1e3)}s`;
  if (ms < 36e5) return `${Math.floor(ms / 6e4)}m`;
  if (ms < 864e5) return `${Math.floor(ms / 36e5)}h`;
  return `${Math.floor(ms / 864e5)}d`;
}
function printCliStatus(view) {
  for (const w of view.workspaces) {
    console.log(`\u5DE5\u4F5C\u533A\uFF1A${w.workspace}`);
    console.log(`\u4EFB\u52A1\uFF1A${w.total}\uFF5C${Object.entries(w.counts).map(([k, v]) => `${k}=${v}`).join(" ") || "\u65E0"}`);
    for (const t of w.recent) console.log(`  ${t.task_id}	${t.status}	${formatAge(t)}	${t.summary ?? ""}`.slice(0, 180));
  }
}
function printCliTasks(tasks) {
  if (tasks.length === 0) {
    console.log("\u65E0\u5339\u914D\u4EFB\u52A1");
    return;
  }
  for (const t of tasks) console.log(`${t.task_id}	${t.status}	${t.owner ?? "-"}	${formatAge(t)}	${t.workspace}	${t.summary ?? ""}`.slice(0, 220));
}
var init_cli_views = __esm({
  "src/cli-views.ts"() {
    "use strict";
    init_store();
    init_doctor_ledgers();
  }
});

// src/bus/sensitive-gate.ts
function escapeRegExp2(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
function sensitiveHitOf(text) {
  const lower = text.toLowerCase();
  for (const pat of SENSITIVE_PATTERNS_EN) {
    const m = new RegExp(`(^|[^a-z0-9])(${escapeRegExp2(pat)})([^a-z0-9]|$)`, "i").exec(lower);
    const lead = m?.[1];
    const word = m?.[2];
    if (m !== null && lead !== void 0 && word !== void 0) {
      return text.slice(m.index + lead.length, m.index + lead.length + word.length);
    }
  }
  return SENSITIVE_PATTERNS_ZH.find((pat) => text.includes(pat));
}
function imperialApprovalOf(text) {
  return IMPERIAL_APPROVAL_RE.test(text);
}
function sensitiveGateHitOf(scanText, exemptIntent) {
  if (exemptIntent !== void 0 && imperialApprovalOf(exemptIntent)) return void 0;
  return sensitiveHitOf(scanText);
}
var SENSITIVE_PATTERNS_EN, SENSITIVE_PATTERNS_ZH, IMPERIAL_APPROVAL_RE;
var init_sensitive_gate = __esm({
  "src/bus/sensitive-gate.ts"() {
    "use strict";
    init_errors();
    SENSITIVE_PATTERNS_EN = [
      "rm -rf",
      "git reset --hard",
      "force push",
      "drop",
      // 破坏性
      "production",
      "deploy",
      // 环境
      "api_key",
      "access_token",
      "secret",
      "bearer",
      "credentials",
      ".env"
      // 密钥（小写化存储，匹配两侧同 lower）
    ];
    SENSITIVE_PATTERNS_ZH = ["\u683C\u5F0F\u5316", "\u751F\u4EA7", "\u7EBF\u4E0A", "\u90E8\u7F72\u5230", "\u5BC6\u94A5", "\u6279\u91CF\u5220\u9664", "\u76EE\u5F55\u7EA7\u91CD\u5199"];
    IMPERIAL_APPROVAL_RE = /\[御批:已准\s+\d{4}-\d{2}-\d{2}\]/;
  }
});

// src/bus/duty.ts
function sessionOfTag(rt2, tag, wsKey, agentId) {
  const d = rt2.duty.duty.find((e) => e.tag === tag && (agentId === void 0 || e.agent_id === agentId) && (wsKey === void 0 || !e.workspace || normalizeWorkspaceRoot(e.workspace).key === wsKey));
  if (d?.session_id) return String(d.session_id);
  const pools = listPools(rt2.home);
  const scoped = wsKey !== void 0 ? pools.filter((p) => normalizePoolWsKey(p.workspace_key) === wsKey) : [];
  for (const pool of [...scoped, ...pools]) {
    const occ = pool.occupancy.find((o) => (o.seat === tag || o.tag === tag) && (agentId === void 0 || o.agent_id === agentId) && !!o.session_id);
    if (occ?.session_id) return String(occ.session_id);
  }
  return null;
}
function sidRecordConflictHint(rt2, agentId, wsKey) {
  if (wsKey === void 0) return void 0;
  const wsOf = (w) => typeof w === "string" && w.trim() !== "" ? normalizeWorkspaceRoot(w).key : void 0;
  const dutyBySeat = /* @__PURE__ */ new Map();
  for (const d of rt2.duty.duty) {
    if (d.agent_id !== agentId || !d.session_id || wsOf(d.workspace) !== wsKey) continue;
    const set = dutyBySeat.get(d.seat) ?? /* @__PURE__ */ new Set();
    set.add(String(d.session_id));
    dutyBySeat.set(d.seat, set);
  }
  const poolBySeat = /* @__PURE__ */ new Map();
  for (const pl of listPools(rt2.home)) {
    if (normalizePoolWsKey(pl.workspace_key) !== wsKey) continue;
    for (const o of pl.occupancy) {
      if (o.agent_id !== agentId || !o.session_id) continue;
      const set = poolBySeat.get(o.seat) ?? /* @__PURE__ */ new Set();
      set.add(String(o.session_id));
      poolBySeat.set(o.seat, set);
    }
  }
  const conflicts = [];
  for (const [seat, dutySet] of dutyBySeat) {
    const poolSet = poolBySeat.get(seat);
    if (poolSet === void 0) continue;
    if ([...dutySet].some((s) => poolSet.has(s))) continue;
    conflicts.push(`${seat}\uFF1Aduty=${[...dutySet].join("\u3001")}\uFF5C\u6C60=${[...poolSet].join("\u3001")}`);
  }
  if (conflicts.length === 0) return void 0;
  return `\u68C0\u6D4B\u5230\u540C\u5E2D\u4F4D\u5728 duty \u4E0E\u6C60\u7684\u4F1A\u8BDD\u8BB0\u5F55\u4E0D\u4E00\u81F4\u4E14\u4E24\u4FA7\u65E0\u4EA4\u96C6\u2014\u2014${conflicts.join("\uFF1B")}\uFF1B\u82E5\u4F60\u5373\u73B0\u5F79\u4F1A\u8BDD\uFF0C\u8BF7\u7528\u5F53\u524D\u4F1A\u8BDD id \u91CD\u65B0\u70B9\u536F\u5237\u65B0\u8BE5\u5E2D\u8BB0\u5F55\u540E\u518D\u8BD5`;
}
function sidRecordDutyPoolSids(rt2, agentId, wsKey) {
  if (wsKey === void 0) return void 0;
  const wsOf = (w) => typeof w === "string" && w.trim() !== "" ? normalizeWorkspaceRoot(w).key : void 0;
  const dutySids = [...new Set(rt2.duty.duty.filter((d) => d.agent_id === agentId && d.session_id && wsOf(d.workspace) === wsKey).map((d) => String(d.session_id)))];
  const poolSids = [...new Set(listPools(rt2.home).filter((pl) => normalizePoolWsKey(pl.workspace_key) === wsKey).flatMap((pl) => pl.occupancy.filter((o) => o.agent_id === agentId && o.session_id).map((o) => String(o.session_id))))];
  if (dutySids.length === 0 || poolSids.length === 0) return void 0;
  return `duty=${dutySids.join("\u3001")}\uFF5C\u6C60=${poolSids.join("\u3001")}`;
}
function sessionTagOf(rt2, p, asTag, workspaceRoot) {
  if (asTag === void 0) return void 0;
  if (typeof asTag !== "string" || asTag === "") throw new BusError("UNKNOWN_SESSION", "as_tag \u5FC5\u987B\u4E3A\u975E\u7A7A\u5B57\u7B26\u4E32", { field: "as_tag", got: asTag });
  const entry2 = rt2.duty.duty.find((d) => d.tag === asTag);
  if (entry2 && entry2.agent_id === p.agent_id) return entry2.tag;
  const wsNorm = workspaceRoot ? normalizePoolWsKey(workspaceRoot) : void 0;
  for (const pool of listPools(rt2.home)) {
    if (wsNorm !== void 0 && pool.workspace_key.toLowerCase() !== wsNorm) continue;
    const occ = pool.occupancy.find((o) => o.agent_id === p.agent_id && (o.seat === asTag || o.tag === asTag));
    if (occ !== void 0) return occ.seat;
  }
  const avail = availableTagsOf(rt2, p, workspaceRoot);
  const hint = avail.length > 0 ? `\u4F60\u5F53\u524D\u53EF\u7528 tag\uFF1A${avail.join("\u3001")}` : "\u4F60\u5F53\u524D\u65E0\u4EFB\u4F55\u5F53\u503C tag\uFF08\u5148 bus_checkin \u70B9\u536F\u8BA4\u5E2D\uFF09";
  throw new BusError("UNKNOWN_SESSION", `as_tag \u4E0D\u662F\u4F60\u5DF2 checkin \u7684\u6D3B\u8DC3\u5F53\u503C tag\uFF1A${asTag}\u3002${hint}\uFF08\u5148 bus_checkin \u70B9\u536F\uFF1B\u6CE8\u610F checkout/\u63A5\u5370\u4F1A\u4F7F\u65E7 tag \u5931\u6548\uFF09`, { field: "as_tag", as_tag: asTag, available_tags: avail });
}
function sessionTagSourceOf(rt2, p, asTag, workspaceRoot) {
  if (asTag === void 0) return void 0;
  const dutyHit = rt2.duty.duty.find((d) => d.tag === asTag && d.agent_id === p.agent_id);
  if (dutyHit) return "duty";
  const wsNorm = workspaceRoot ? normalizePoolWsKey(workspaceRoot) : void 0;
  for (const pool of listPools(rt2.home)) {
    if (wsNorm !== void 0 && pool.workspace_key.toLowerCase() !== wsNorm) continue;
    const occ = pool.occupancy.find((o) => o.agent_id === p.agent_id && (o.seat === asTag || o.tag === asTag));
    if (occ !== void 0) return "pool";
  }
  return void 0;
}
function availableTagsOf(rt2, p, workspaceRoot) {
  const tags = rt2.duty.duty.filter((d) => d.agent_id === p.agent_id).map((d) => d.tag);
  const wsNorm = workspaceRoot ? normalizePoolWsKey(workspaceRoot) : void 0;
  for (const pool of listPools(rt2.home)) {
    if (wsNorm !== void 0 && pool.workspace_key.toLowerCase() !== wsNorm) continue;
    for (const o of pool.occupancy) {
      if (o.agent_id !== p.agent_id) continue;
      for (const t of [o.seat, o.tag]) {
        if (typeof t === "string" && t !== "" && !tags.includes(t)) tags.push(t);
      }
    }
  }
  return tags;
}
var init_duty = __esm({
  "src/bus/duty.ts"() {
    "use strict";
    init_pool();
    init_workspace();
    init_sensitive_gate();
  }
});

// src/bus/gates.ts
function nudgeReviewMergedWarning(rt2, ctx, task, which) {
  const tag = `[${ctx.key}] ${NUDGE_REVIEW_MERGED}`;
  const idx = rt2.reconcileWarnings.findIndex((w) => w.startsWith(tag));
  const m = idx >= 0 ? /未声明 verdict_required (\d+) 次／缺检级字段标记 (\d+) 次／检级单缺裁决 (\d+) 次/.exec(rt2.reconcileWarnings[idx]) : null;
  let nV = m ? Number(m[1]) : 0;
  let nT = m ? Number(m[2]) : 0;
  let nD = m ? Number(m[3]) : 0;
  if (which === "verdict") nV += 1;
  else if (which === "tier") nT += 1;
  else nD += 1;
  const line = `${tag}\u590D\u6838\u7C7B\u5EFA\u5355\u7F3A\u6F0F\u805A\u5408\uFF1A\u672A\u58F0\u660E verdict_required ${nV} \u6B21\uFF0F\u7F3A\u68C0\u7EA7\u5B57\u6BB5\u6807\u8BB0 ${nT} \u6B21\uFF0F\u68C0\u7EA7\u5355\u7F3A\u88C1\u51B3 ${nD} \u6B21\uFF08\u6700\u8FD1 ${task.task_id}\uFF09\u2014\u2014\u88C1\u51B3\u8BF7\u91CD\u6D3E\u5E76\u663E\u5F0F verdict_required:true\uFF08\u68C0\u7EA7\u5355\u7F3A\u88C1\u51B3\uFF1D\u88C1\u51B3\u843D\u4E0D\u4E86\u53F0\u8D26\uFF09\uFF1B\u68C0\u7EA7\u8BF7\u5E26 review_tier \u5B57\u6BB5\uFF0B[\u590D\u6838:L*] \u6807\u8BB0\uFF1BL0 \u6863\u53EF\u7565\uFF1B\u8F6F\u63D0\u9192\u4E0D\u62D2\u5355`;
  if (idx >= 0) rt2.reconcileWarnings[idx] = line;
  else rt2.reconcileWarnings.push(line);
}
function nudgeReviewIntentWarning(rt2, ctx, task) {
  if (task.verdict_required === true) return;
  const structural = Array.isArray(task.acceptance) && task.acceptance.length > 0 || task.review_tier !== void 0;
  if (!structural && !(typeof task.intent === "string" && REVIEW_INTENT_RE.test(task.intent))) return;
  nudgeReviewMergedWarning(rt2, ctx, task, "verdict");
}
function pushAggregateWarning(rt2, tag, countRe, body) {
  const idx = rt2.reconcileWarnings.findIndex((w) => w.startsWith(tag));
  if (idx >= 0) {
    const m = countRe.exec(rt2.reconcileWarnings[idx]);
    rt2.reconcileWarnings[idx] = `${tag}${body(m ? Number(m[1]) + 1 : 1)}`;
  } else {
    rt2.reconcileWarnings.push(`${tag}${body(1)}`);
  }
}
function chainGateTagOf(wsKey, sourceId, kind) {
  return `[${wsKey}] \u654F\u611F\u95E8\u94FE\u5355\uFF1A\u6E90 ${sourceId} \u2192 ${kind}\uFF5C`;
}
function parseChainGateLine(line) {
  const m = /^\[(.+?)\] 敏感门链单：源 (t-\S+) → \S+｜/.exec(line);
  return m ? { wsKey: m[1], sourceId: m[2] } : null;
}
function nudgeTierVerdictWarning(rt2, ctx, task) {
  if (task.review_tier === void 0 || task.verdict_required === true) return;
  nudgeReviewMergedWarning(rt2, ctx, task, "tierVerdict");
}
function nudgeReviewTierTagWarning(rt2, ctx, task, scanText) {
  const text = scanText ?? task.intent;
  if (typeof text !== "string") return;
  const hasTag = REVIEW_TAG_GATE_RE.test(text);
  const missing = [];
  if (task.review_tier === void 0) missing.push("review_tier \u5B57\u6BB5");
  if (!hasTag) missing.push("[\u590D\u6838:L*] \u6807\u8BB0");
  if (missing.length === 0) return;
  if (!REVIEW_INTENT_RE.test(text) && task.review_tier === void 0) return;
  nudgeReviewMergedWarning(rt2, ctx, task, "tier");
}
var REVIEW_INTENT_RE, NUDGE_REVIEW_MERGED, REVIEW_TAG_GATE_RE;
var init_gates = __esm({
  "src/bus/gates.ts"() {
    "use strict";
    REVIEW_INTENT_RE = /(复核|复审|审查|检单|复检|送检|会审|verdict|review)/i;
    NUDGE_REVIEW_MERGED = "\u590D\u6838\u7C7B\u63D0\u9192\uFF08\u3259\uFF0B\u68C0\u7EA7\uFF09\uFF1A";
    REVIEW_TAG_GATE_RE = /\[复核:\s*(?:L0|L1s|L1|L2)/;
  }
});

// src/bus/skill.ts
import fs17 from "node:fs";
import path20 from "node:path";
function skillSeenOf(home) {
  const p = path20.join(home, "skill-seen.json");
  if (skillSeenCache === null || skillSeenCache.path !== p) {
    const map = /* @__PURE__ */ new Map();
    try {
      const raw = JSON.parse(fs17.readFileSync(p, "utf8"));
      for (const k of Object.keys(raw)) if (typeof raw[k] === "string") map.set(k, raw[k]);
    } catch {
    }
    skillSeenCache = { path: p, map };
  }
  return skillSeenCache;
}
function skillBlockFor(agentId, home, mode = "brief") {
  let cur = skillCache;
  if (cur === void 0) {
    try {
      const full = fs17.readFileSync(SKILL_BODY_PATH, "utf8");
      const v = full.match(/skill-body-v(\d+\.\d+\.\d+)/)?.[1];
      let brief = full;
      try {
        brief = fs17.readFileSync(SKILL_BRIEF_PATH, "utf8");
      } catch {
      }
      cur = v !== void 0 ? { version: v, brief, full } : null;
    } catch {
      cur = null;
    }
    skillCache = cur;
  }
  if (cur === null) return void 0;
  const seen = skillSeenOf(home).map;
  const seenKey = mode === "full" ? `${cur.version}:full` : cur.version;
  if (seen.get(agentId) === seenKey) return void 0;
  seen.set(agentId, seenKey);
  try {
    writeJsonAtomic(skillSeenOf(home).path, Object.fromEntries(seen));
  } catch {
  }
  return { version: cur.version, body: mode === "full" ? cur.full : cur.brief };
}
var SKILL_BODY_PATH, SKILL_BRIEF_PATH, skillCache, skillSeenCache;
var init_skill = __esm({
  "src/bus/skill.ts"() {
    "use strict";
    init_store();
    init_paths();
    SKILL_BODY_PATH = templatePath("skill-body.md");
    SKILL_BRIEF_PATH = templatePath("skill-brief.md");
    skillSeenCache = null;
  }
});

// src/bus/util.ts
function stableJsonOf(v) {
  if (Array.isArray(v)) return `[${v.map(stableJsonOf).join(",")}]`;
  if (v !== null && typeof v === "object") {
    const o = v;
    return `{${Object.keys(o).filter((k) => o[k] !== void 0).sort().map((k) => `${JSON.stringify(k)}:${stableJsonOf(o[k])}`).join(",")}}`;
  }
  return JSON.stringify(v);
}
function toPublicTask(t, _rt) {
  const { lease_expires, last_activity_ms: _la, owner_history: _oh, ttl: _ttl, ...rest } = t;
  void _la;
  void _oh;
  void _ttl;
  return {
    ...rest,
    ...lease_expires !== void 0 ? { lease_expires: new Date(lease_expires).toISOString() } : {}
  };
}
function toForwardSlash(p) {
  return p.replace(/\\/g, "/");
}
var VERDICT_CN, isTerminal;
var init_util = __esm({
  "src/bus/util.ts"() {
    "use strict";
    init_store();
    VERDICT_CN = { pass: "\u51C6", revise: "\u9700\u4FEE\u8BA2", reject: "\u9A73" };
    isTerminal = (s) => TASK_TERMINAL_STATUSES.includes(s);
  }
});

// src/bus/ops-skeleton.ts
function wireSkeletonOps(deps) {
  const { rt, nowFn, sha256Local, resolveAndObserve, watchCoverageOf: watchCoverageOf2 } = deps;
  function presenceRows() {
    const now = nowFn();
    const inflightBy = /* @__PURE__ */ new Map();
    for (const w of rt.ws.values()) {
      for (const t of w.tasks.values()) {
        if ((t.status === "claimed" || t.status === "working") && t.lease_owner) {
          inflightBy.set(t.lease_owner, (inflightBy.get(t.lease_owner) ?? 0) + 1);
        }
      }
    }
    return rt.principals.principals.map((x) => {
      const inflight = inflightBy.get(x.agent_id) ?? 0;
      const seen = Number.isFinite(x.last_seen_ms) ? x.last_seen_ms : void 0;
      const state = inflight > 0 ? "busy" : seen === void 0 ? "unknown" : now - seen < DEFAULTS.onlineWindowMs ? "active" : "idle";
      return {
        agent_id: x.agent_id,
        ide: x.ide,
        ...seen !== void 0 ? { last_seen_ms: seen } : {},
        inflight,
        state
      };
    });
  }
  function opStatus(rt2, p, args, info) {
    void rt2;
    const myTag = sessionTagOf(rt, p, args.as_tag, args.workspace_root);
    const observed = [...new Set(p.workspace_roots)];
    let ambiguous = false;
    let scopeKeys;
    if (args.workspace_root === void 0 && observed.length >= 2) {
      ambiguous = true;
      scopeKeys = observed;
    } else {
      const ctx = resolveAndObserve(p, args.workspace_root, info, args.client_cwd);
      scopeKeys = p.workspace_roots.length > 0 ? [...new Set(p.workspace_roots)] : [ctx.key];
    }
    const since = args.since ?? p.cursor;
    if (!Number.isInteger(since) || since < 0) {
      throw new BusError("VALIDATION_ERROR", "since \u5FC5\u987B\u4E3A\u975E\u8D1F\u6574\u6570", { field: "since", got: since });
    }
    const nowMs = nowFn();
    for (const key of p.workspace_roots) {
      const w = rt.ws.get(key);
      if (!w) continue;
      for (const t of w.tasks.values()) {
        if (t.lease_owner === p.agent_id && (t.status === "claimed" || t.status === "working")) {
          t.lease_expires = nowMs + (t.lease_ms ?? DEFAULTS.leaseTtlMs);
        }
      }
    }
    const globalSeqNow = rt.seq.current;
    const watermark = computeGlobalWatermark();
    const gap = since < watermark;
    const bootstrap = since === 0 || gap;
    const limit = DEFAULTS.incrementalLimit;
    const recentLimit = bootstrap ? DEFAULTS.bootstrapRecentEvents : limit;
    const collected = [];
    let newCount = 0;
    let truncated = false;
    for (const key of scopeKeys) {
      const w = rt.ws.get(key);
      if (!w) continue;
      const evs = [];
      for (let idx = w.stream.events.length - 1; idx >= 0; idx -= 1) {
        const e = w.stream.events[idx];
        if (e.seq <= since) break;
        evs.push(e);
      }
      evs.reverse();
      for (const e of evs) {
        if (e.kind === "bus.started") continue;
        newCount += 1;
        collected.push({
          seq: e.seq,
          ts: e.ts,
          kind: e.kind,
          ...e.task_id !== void 0 ? { task_id: e.task_id } : {},
          agent_id: e.agent_id
        });
      }
    }
    collected.sort((a, b) => a.seq - b.seq);
    let events = collected;
    if (collected.length > recentLimit) {
      events = collected.slice(-recentLimit);
      truncated = true;
    }
    const rows = [];
    for (const key of scopeKeys) {
      const w = rt.ws.get(key);
      if (!w) continue;
      rows.push(...w.ledger.terminalAfter(since, p.agent_id));
    }
    rows.sort((a, b) => a.seq - b.seq);
    const workspaces = {};
    for (const key of scopeKeys) {
      const w = rt.ws.get(key);
      if (!w) continue;
      workspaces[key] = {
        pending: countPending(w),
        // M10 补遗（t-0180 L1 P2）：workspaces.new 同口径裁 bus.started——dt.new 已裁而此处未裁
        // ＝同一 digest 内两处口径分裂，风暴下逐工作区虚高（检员实测 1 vs 3）。
        new: (() => {
          let n = 0;
          for (let idx = w.stream.events.length - 1; idx >= 0; idx -= 1) {
            const e = w.stream.events[idx];
            if (e.seq <= since) break;
            if (e.kind !== "bus.started") n += 1;
          }
          return n;
        })()
      };
    }
    const recent = newCount > 0 ? collected.slice(-DEFAULTS.recentEventsInDT) : void 0;
    const holding = collectHolding(p);
    const pendingScopeGlobal = scopeKeys.length !== 1;
    const pending = pendingScopeGlobal ? [...rt.ws.values()].reduce((acc, w) => acc + countPending(w), 0) : countPending(rt.ws.get(scopeKeys[0]));
    let pendingForSession = 0;
    if (myTag !== void 0) {
      for (const k of scopeKeys) {
        const w = rt.ws.get(k);
        if (w === void 0) continue;
        for (const t of w.tasks.values()) if (t.status === "ready" && t.to_session === myTag) pendingForSession += 1;
      }
    }
    const warnings = visibleWarningsOf(scopeKeys, p.agent_id);
    const stall = stallWarningsOf(p, scopeKeys, nowMs);
    const needsYou = needsYouOf(p, scopeKeys);
    const inflight = delegatedInflightOf(p, scopeKeys);
    const delegatedCap = DEFAULTS.delegatedUpdatesCap;
    const rowsCapped = rows.length > delegatedCap ? rows.slice(-delegatedCap) : rows;
    const dt = {
      seq: globalSeqNow,
      new: newCount,
      pending,
      ...pendingForSession > 0 ? { pending_for_session: pendingForSession } : {},
      task_status: taskStatusOf(holding, pending),
      ...holding.length > 0 ? { holding } : {},
      ...rowsCapped.length > 0 ? { delegated_updates: objectizeLedgerRows(rowsCapped) } : {},
      ...rows.length > rowsCapped.length ? { delegated_updates_truncated: rows.length } : {},
      ...stall.length > 0 ? { stall_warnings: stall } : {},
      ...needsYou.blocked.length > 0 ? { needs_you: { blocked: needsYou.blocked } } : {},
      ...inflight.length > 0 ? { delegated_inflight: inflight } : {},
      ...warnings.length > 0 ? { reconcile_warnings: warnings } : {},
      config_flags: rt.configFlags,
      // 六①修法 3：现役开关恒显（DT/SK 双载体）
      hint: `bus_status(since=${globalSeqNow})`,
      ...pendingScopeGlobal || ambiguous ? { ambiguous: true } : {},
      workspaces,
      ...recent !== void 0 ? { recent_events: recent } : {}
    };
    const cur = rt.principals.principals.find((x) => x.agent_id === p.agent_id) ?? p;
    cur.cursor = globalSeqNow;
    rt.savePrincipals();
    return {
      you: { agent_id: p.agent_id, ide: p.ide, cursor: cur.cursor, workspace_roots: [...p.workspace_roots] },
      state_digest: dt,
      bootstrap,
      ...gap ? { watermark_gap: true, available_from: watermark } : {},
      events,
      ...truncated ? { truncated: true } : {},
      // SKILL stub 化（orca B 吸收·甲案）：版本变更轮（含首轮）附条款全文，同版本轮零附加——
      // 池 SKILL.md 只留触发头＋工具表，「每会话恒载 16KB」改「每 agent 每版本一次」（token 关切根治）。
      // 独立顶层字段，不进 state_digest（acc-35 DT/SK 预算门口径不变）。
      .../* @__PURE__ */ ((skill) => skill !== void 0 ? { skill } : {})(skillBlockFor(p.agent_id, rt.home, args.skill)),
      ...args.workspace_root !== void 0 ? { watch_coverage: watchCoverageOf2(rt.home, normalizeWorkspaceRoot(args.workspace_root).key) } : {},
      ...args.presence ? { presence: presenceRows() } : {},
      cursor: globalSeqNow
    };
  }
  const pendingCache = /* @__PURE__ */ new Map();
  function countPending(w) {
    const rev = w.tasksRev ?? -1;
    const cached = pendingCache.get(w.key);
    if (cached && rev >= 0 && cached.rev === rev && cached.size === w.tasks.size) return cached.n;
    let n = 0;
    for (const t of w.tasks.values()) if (t.status === "ready") n += 1;
    if (rev >= 0) pendingCache.set(w.key, { rev, size: w.tasks.size, n });
    return n;
  }
  function collectHolding(p) {
    const ids = [];
    for (const key of p.workspace_roots) {
      const w = rt.ws.get(key);
      if (!w) continue;
      for (const t of w.tasks.values()) {
        if (t.lease_owner === p.agent_id && (t.status === "claimed" || t.status === "working"))
          ids.push(t.task_id);
      }
    }
    return ids.sort();
  }
  function taskStatusOf(holding, pending) {
    if (holding.length > 0) return "holding";
    if (pending > 0) return "available";
    return "idle";
  }
  function visibleWarningsOf(scopeKeys, agentId) {
    const set = new Set(scopeKeys.map((k) => k.replaceAll("\\", "/").toLowerCase()));
    const inScope = (w) => {
      if (!w.startsWith("[")) return true;
      const end = w.indexOf("]");
      if (end === -1) return true;
      const prefix = w.slice(1, end).replaceAll("\\", "/").toLowerCase();
      return set.has(prefix);
    };
    const startupAll = rt.reconcileWarnings.slice(0, rt.startupWarnCount);
    const runtimeInScope = rt.reconcileWarnings.slice(rt.startupWarnCount).filter(inScope);
    const startup = startupAll.filter(inScope);
    let delivered = agentId !== void 0 ? rt.deliveredStartupWarnings.get(agentId) : void 0;
    if (delivered === void 0 && agentId !== void 0) {
      delivered = /* @__PURE__ */ new Set();
      rt.deliveredStartupWarnings.set(agentId, delivered);
    }
    const freshStartup = [];
    let foldedStartup = 0;
    for (const w of startup) {
      const key = sha256Local(w).slice(0, 16);
      if (delivered !== void 0 && delivered.has(key)) {
        foldedStartup += 1;
        continue;
      }
      delivered?.add(key);
      freshStartup.push(w);
    }
    const foldedLine = foldedStartup > 0 ? [
      `\u542F\u52A8\u671F\u8BCA\u65AD\u544A\u8B66\u53E6\u6709 ${foldedStartup} \u6761\u5DF2\u5728\u672C\u8FDB\u7A0B\u9996\u62A5\u8FC7\uFF08\u91CD\u542F\u540E\u91CD\u62A5\u5168\u6587\uFF1B\u672C\u8282\u4EC5\u8BA1\u6570\uFF0C\u9010\u6761\u89C1\u9996\u62A5\u56DE\u6267\uFF09`
    ] : [];
    const visible = [...rt.configWarnings, ...freshStartup, ...foldedLine, ...runtimeInScope];
    const gateLines = visible.filter((w) => w.includes("\u654F\u611F\u95E8\u94FE\u5355\uFF1A"));
    if (gateLines.length <= 2) return visible;
    const gateSet = new Set(gateLines);
    const foldedSources = gateLines.slice(2).map((w) => /源 (t-\S+) →/.exec(w)?.[1] ?? "?");
    return [
      ...visible.filter((w) => !gateSet.has(w)),
      ...gateLines.slice(0, 2),
      `\u654F\u611F\u95E8\u94FE\u5355\u62E6\u622A\u544A\u8B66\u5171 ${gateLines.length} \u6761\uFF08\u6298\u53E0\u6E90\u5355\uFF1A${foldedSources.join("\u3001")}\uFF09`
    ];
  }
  function stallWarningsOf(p, scopeKeys, nowMs) {
    const out = [];
    const scopeSet = new Set(scopeKeys.map((k) => k.replaceAll("\\", "/").toLowerCase()));
    const stalledByRoot = /* @__PURE__ */ new Map();
    for (const key of scopeKeys) {
      const w = rt.ws.get(key);
      if (!w) continue;
      for (const t of w.tasks.values()) {
        if (isTerminal(t.status)) continue;
        if (t.chain_stalled !== true) continue;
        const root = t.chain?.root_id ?? t.task_id;
        if (t.delegator !== p.agent_id && t.chain?.owner_agent !== p.agent_id) continue;
        const slot = stalledByRoot.get(root) ?? { root, tasks: [] };
        slot.tasks.push(t.task_id);
        stalledByRoot.set(root, slot);
      }
    }
    for (const s of stalledByRoot.values()) {
      out.push(
        `\u94FE\u505C\u6EDE\uFF1Aroot ${s.root} \u7684\u63A5\u7EED\u5355 ${s.tasks.join("\u3001")} \u5DF2\u65E0 to_sid \u4E14\u65E0\u4EBA\u8BA4\u9886\uFF08to_sid \u65F6\u9650\u964D\u7EA7\u8D70\u5B8C\u672B\u7EA7\uFF09\u2014\u2014\u94FE\u5728\u6B64\u505C\u4F4F\uFF0C\u8BF7\u94FE\u4E3B\u63A5\u624B\uFF08bus_claim \u6216 bus_cancel \u6025\u505C\u7EA7\u8054\u8BA4\u94FE\uFF09`
      );
    }
    const gateBlockedByRoot = /* @__PURE__ */ new Map();
    for (const line of rt.reconcileWarnings) {
      const parsed = parseChainGateLine(line);
      if (parsed === null) continue;
      if (!scopeSet.has(parsed.wsKey.replaceAll("\\", "/").toLowerCase())) continue;
      const src = rt.ws.get(parsed.wsKey)?.tasks.get(parsed.sourceId);
      if (src === void 0) continue;
      if (src.delegator !== p.agent_id && src.chain?.owner_agent !== p.agent_id) continue;
      const root = src.chain?.root_id ?? src.task_id;
      const slot = gateBlockedByRoot.get(root) ?? { sources: [], hit: /命中「(.+?)」/.exec(line)?.[1] ?? "" };
      if (!slot.sources.includes(src.task_id)) slot.sources.push(src.task_id);
      gateBlockedByRoot.set(root, slot);
    }
    const gateRoots = [...gateBlockedByRoot.entries()];
    const gateLineOf = (root, s) => `\u94FE\u5355\u88AB\u654F\u611F\u95E8\u62E6\u622A\uFF1Aroot ${root} \u6E90\u5355 ${s.sources.join("\u3001")}\uFF08\u547D\u4E2D\u300C${s.hit}\u300D\uFF09\u672A\u5EFA\u63A5\u7EED\u5355\u2014\u2014\u94FE\u4E3B bus_cancel \u540E\u4EBA\u5DE5\u91CD\u6D3E\u5E76\u5E26 [\u5FA1\u6279:\u5DF2\u51C6 <yyyy-MM-dd>]`;
    for (const [root, s] of gateRoots.slice(0, 2)) out.push(gateLineOf(root, s));
    if (gateRoots.length > 2) {
      const foldedRoots = gateRoots.slice(2).map(([r]) => r);
      out.push(
        `\u94FE\u5355\u88AB\u654F\u611F\u95E8\u62E6\u622A\uFF1A\u53E6\u6709 ${gateRoots.length - 2} \u6761\u94FE\u88AB\u62E6\uFF08${foldedRoots.join("\u3001")}\uFF09\u2014\u2014\u9010\u94FE\u660E\u7EC6\u67E5\u53F0\u8D26`
      );
    }
    for (const key of scopeKeys) {
      const w = rt.ws.get(key);
      if (!w) continue;
      for (const t of w.tasks.values()) {
        if (t.nudge === true) continue;
        if (t.status === "ready" && (t.delegatee === p.agent_id || t.delegator === p.agent_id) && !t.lease_owner) {
          const ageMs = nowMs - t.last_activity_ms;
          if (ageMs > DEFAULTS.unclaimedAlarmMs) {
            const remainMin = Math.max(0, Math.round((t.ttl - ageMs) / 6e4));
            if (t.delegator === p.agent_id && t.delegatee !== p.agent_id) {
              out.push(
                `\u505C\u6EDE\u544A\u8B66\uFF1A\u4F60\u6D3E\u7684\u5B9A\u5411\u5355 ${t.task_id}\uFF08\u53D7\u65B9 ${t.delegatee}\uFF09\u5DF2\u5EFA ${Math.round(ageMs / 6e4)} \u5206\u949F\u7591\u4F3C\u672A\u6D88\u8D39\u2014\u2014\u53EF\u590D\u6838\u6539\u6D3E\u6216\u64A4\u5355\uFF08A10 \u56DE\u6536\u5269\u7EA6 ${remainMin} \u5206\u949F\uFF09`
              );
            } else {
              out.push(
                `\u505C\u6EDE\u544A\u8B66\uFF1A\u5B9A\u5411\u5355 ${t.task_id} \u5DF2\u5EFA ${Math.round(ageMs / 6e4)} \u5206\u949F\u65E0\u4EBA\u8BA4\u9886\uFF08\u5524\u9192\u94FE\u7591\u4F3C\u5931\u6548\u2014\u2014\u67E5\u503C\u5B88 automation/\u9762\u677F\u5FC3\u8DF3/\u6865\u901A\u9053\uFF1BA10 \u7A7A\u95F2\u56DE\u6536\u5269\u7EA6 ${remainMin} \u5206\u949F\uFF09`
              );
            }
          }
        }
        if ((t.status === "claimed" || t.status === "working") && typeof t.lease_expires === "number" && (t.lease_owner === p.agent_id || t.delegator === p.agent_id)) {
          const remainMs = t.lease_expires - nowMs;
          if (remainMs > 0 && remainMs < DEFAULTS.leaseExpireWarnMs) {
            out.push(
              `\u79DF\u7EA6\u4E34\u671F\uFF1A${t.task_id} \u7EA6 ${Math.max(1, Math.round(remainMs / 6e4))} \u5206\u949F\u540E\u5230\u671F\u65AD\u79DF\uFF08\u957F\u6D3B\u8BF7 bus_progress \u7EED\u7EA6\uFF1B\u91CD\u9886\u4F20 lease_ms=3600000\uFF0C\u5355\u4F4D\u6BEB\u79D2\uFF09`
            );
          }
        }
      }
    }
    return out;
  }
  function delegatedInflightOf(p, scopeKeys) {
    const rows = [];
    const bootstrap = p.cursor === 0 || p.cursor < computeGlobalWatermark();
    const touched = /* @__PURE__ */ new Set();
    for (const key of scopeKeys) {
      const w = rt.ws.get(key);
      if (!w) continue;
      if (!bootstrap) {
        for (const e of w.stream.events) {
          if (e.seq > p.cursor && typeof e.task_id === "string" && e.kind.startsWith("task."))
            touched.add(e.task_id);
        }
      }
      for (const t of w.tasks.values()) {
        if (t.delegator !== p.agent_id || t.lease_epoch <= 0 || isTerminal(t.status)) continue;
        if (!bootstrap && !touched.has(t.task_id)) continue;
        rows.push({
          task_id: t.task_id,
          status: t.status,
          ...t.lease_owner !== void 0 ? { lease_owner: t.lease_owner } : {}
        });
      }
    }
    return rows;
  }
  function buildSK(p, scopeKeys) {
    const seqNow = rt.seq.current;
    let newCount = 0;
    let pendingSum = 0;
    for (const key of scopeKeys) {
      const w = rt.ws.get(key);
      if (!w) continue;
      for (let idx = w.stream.events.length - 1; idx >= 0; idx -= 1) {
        const e = w.stream.events[idx];
        if (e.seq <= p.cursor) break;
        if (e.kind !== "bus.started") newCount += 1;
      }
    }
    const pendingScopeGlobal = scopeKeys.length !== 1;
    if (pendingScopeGlobal) {
      for (const w of rt.ws.values()) pendingSum += countPending(w);
    } else {
      pendingSum = countPending(rt.ws.get(scopeKeys[0]));
    }
    const holding = collectHolding(p);
    const rows = [];
    for (const key of scopeKeys) {
      const w = rt.ws.get(key);
      if (!w) continue;
      rows.push(...w.ledger.terminalAfter(p.cursor, p.agent_id));
    }
    const rowsCapped = rows.length > DEFAULTS.delegatedUpdatesCap ? rows.slice(-DEFAULTS.delegatedUpdatesCap) : rows;
    const warnings = visibleWarningsOf(scopeKeys, p.agent_id);
    const stall = stallWarningsOf(p, scopeKeys, nowFn());
    const needsYou = needsYouOf(p, scopeKeys);
    const sk = {
      seq: seqNow,
      new: newCount,
      pending: pendingSum,
      task_status: taskStatusOf(holding, pendingSum),
      ...holding.length > 0 ? { holding } : {},
      ...rowsCapped.length > 0 ? { delegated_updates: bareLedgerGroups(rowsCapped) } : {},
      ...rows.length > rowsCapped.length ? { delegated_updates_truncated: rows.length } : {},
      ...stall.length > 0 ? { stall_warnings: stall } : {},
      ...needsYou.blocked.length > 0 ? { needs_you: { blocked: needsYou.blocked } } : {},
      ...warnings.length > 0 ? { reconcile_warnings: warnings } : {},
      config_flags: rt.configFlags,
      // 六①修法 3：现役开关恒显（修法 1 同批——防静默开变静默关）
      hint: `bus_status(since=${p.cursor})`,
      ...pendingScopeGlobal ? { ambiguous: true } : {}
    };
    return sk;
  }
  function needsYouOf(p, scopeKeys) {
    const blocked = [];
    const mine = (t) => t.delegator === p.agent_id || t.delegatee === p.agent_id || t.owner_history.includes(p.agent_id) || t.chain?.reviewer_to === p.agent_id;
    for (const key of scopeKeys) {
      const w = rt.ws.get(key);
      if (!w) continue;
      for (const t of w.tasks.values()) {
        if (isTerminal(t.status)) continue;
        if (!mine(t)) continue;
        if (t.status === "blocked") blocked.push(t.task_id);
      }
    }
    return { blocked };
  }
  function bareLedgerGroups(rows) {
    const groups = {};
    const order = ["completed", "failed", "expired", "cancelled"];
    for (const term of order) {
      const ids = rows.filter((r) => r.terminal === term).map((r) => r.task_id);
      if (ids.length > 0) {
        const key = term === "completed" ? "done" : term;
        groups[key] = ids;
      }
    }
    return groups;
  }
  function objectizeLedgerRows(rows) {
    const out = {};
    const by = { done: [], failed: [], expired: [], cancelled: [] };
    for (const r of rows) {
      const key = r.terminal === "completed" ? "done" : r.terminal;
      by[key].push({
        task_id: r.task_id,
        terminal: r.terminal,
        ...r.result_ref !== void 0 ? { result_ref: r.result_ref } : {},
        ...r.reason !== void 0 ? { reason: r.reason } : {},
        ...r.summary !== void 0 ? { summary: r.summary } : {}
        // N1（御批 2026-11-14，附录 E）：完成通知带台账 80B 截断头
      });
    }
    for (const [k, v] of Object.entries(by)) {
      if (v.length > 0) out[k] = v;
    }
    return out;
  }
  function computeGlobalWatermark() {
    let max = 0;
    for (const w of rt.ws.values()) max = Math.max(max, w.stream.watermarkContribution());
    return max;
  }
  return {
    presenceRows,
    opStatus,
    countPending,
    collectHolding,
    taskStatusOf,
    visibleWarningsOf,
    stallWarningsOf,
    delegatedInflightOf,
    buildSK,
    needsYouOf,
    bareLedgerGroups,
    objectizeLedgerRows,
    computeGlobalWatermark
  };
}
var init_ops_skeleton = __esm({
  "src/bus/ops-skeleton.ts"() {
    "use strict";
    init_errors();
    init_store();
    init_workspace();
    init_duty();
    init_gates();
    init_skill();
    init_util();
  }
});

// src/bus/workspace.ts
function wireWorkspace(deps) {
  const { home, nowFn, rt, ix, streamOpts } = deps;
  function displayRootOf(key) {
    return rt.workspaces.workspaces.find((w) => w.key === key)?.root ?? key;
  }
  function registerWorkspace(key, root) {
    let ctx = rt.ws.get(key);
    if (ctx) return ctx;
    ctx = {
      key,
      root,
      stream: new EventStream(root, {
        ...streamOpts ?? {},
        onRotated: () => {
          ctx.snapshot.write([...ctx.tasks.values()], nowFn());
          rt.seq.persist();
        }
      }),
      ledger: new LedgerStore(root),
      // HX-04 崩点三（t-0483）：快照自带覆盖水位，注入 seq 取值器——写快照时记下
      // 「已覆盖到哪条事件」，重启重放据此只补水位之后的封段（不重放更旧的 created，否则
      // 会把已推进的任务打回 ready）。
      snapshot: new SnapshotStore(root, () => rt.seq.current),
      tasks: /* @__PURE__ */ new Map()
    };
    for (const t of ctx.snapshot.tasks) ctx.tasks.set(t.task_id, t);
    rt.ws.set(key, ctx);
    if (!rt.workspaces.workspaces.some((w) => w.key === key)) {
      rt.workspaces.workspaces.push({ key, root });
      saveWorkspacesFile(home, rt.workspaces);
    }
    return ctx;
  }
  function observe(principal, key) {
    if (!principal.workspace_roots.includes(key)) {
      principal.workspace_roots.push(key);
      rt.savePrincipals();
    }
  }
  function systemPrincipal() {
    return { agent_id: "system", token_hash: "", ide: "system", cursor: 0, workspace_roots: [], joined: true, created_at: "", schema_version: SCHEMA_VERSION };
  }
  function close() {
    for (const ctx of rt.ws.values()) {
      ctx.snapshot.write([...ctx.tasks.values()], nowFn());
      ctx.stream.close();
    }
    rt.seq.persist();
    rt.savePrincipals();
    saveWorkspacesFile(home, rt.workspaces);
  }
  function resolveAndObserve(principal, param, info, clientCwd) {
    const res = rt.resolveFor(principal, param, clientCwd);
    if (!res.ok) {
      if (res.code === "WORKSPACE_AMBIGUOUS") {
        throw new BusError("WORKSPACE_AMBIGUOUS", `\u4F60\u5DF2\u89C2\u6D4B\u5230 ${res.known.length} \u4E2A\u5DE5\u4F5C\u533A\u4E14\u672C\u6B21\u672A\u4F20 workspace_root`, { known_workspaces: res.known, advice: "\u4F20\u5F53\u524D cwd \u7EDD\u5BF9\u8DEF\u5F84\uFF08\u65B0\u4F1A\u8BDD\u5E26 client_cwd \u65F6 shim \u4F1A\u81EA\u52A8\u9644\u5E26\uFF0C\u89C2\u6D4B\u96C6\u5185\u540E\u4EE3\u552F\u4E00\u547D\u4E2D\u5373\u81EA\u52A8\u5F52\u4E00\uFF09" });
      }
      throw new BusError("VALIDATION_ERROR", "\u5C1A\u65E0\u5DF2\u77E5\u5DE5\u4F5C\u533A\uFF1A\u8BF7\u4F20 workspace_root\uFF08\u5F53\u524D cwd \u7EDD\u5BF9\u8DEF\u5F84\uFF09", { known_workspaces: res.known });
    }
    const ctx = ix().registerWorkspace(res.key, res.root);
    ix().observe(principal, res.key);
    if (!principal.joined) {
      principal.joined = true;
      rt.savePrincipals();
      ix().emit(ctx, { kind: "agent.joined", agent_id: principal.agent_id, ide: principal.ide, model: info?.model, run_id: info?.run_id, payload: { agent_id: principal.agent_id, ide: principal.ide } });
    }
    return ctx;
  }
  return { displayRootOf, registerWorkspace, observe, systemPrincipal, close, resolveAndObserve };
}
var init_workspace2 = __esm({
  "src/bus/workspace.ts"() {
    "use strict";
    init_errors();
    init_store();
  }
});

// src/bus/lease-gates.ts
function wireLeaseGates(deps) {
  const { rt } = deps;
  function findTaskFor(principal, taskId) {
    for (const key of principal.workspace_roots) {
      const ctx = rt.ws.get(key);
      const t = ctx?.tasks.get(taskId);
      if (ctx && t) return { ctx, task: t };
    }
    throw new BusError("TASK_NOT_FOUND", `\u4EFB\u52A1\u4E0D\u5B58\u5728\u6216\u4E0D\u5728\u4F60\u53EF\u89C1\u7684\u5DE5\u4F5C\u533A\u5185\uFF1A${taskId}\uFF08\u5148 bus_status \u67E5 holding/delegated_updates \u91CC\u4F60\u6301\u6709\u7684\u5355\uFF09`, { task_id: taskId });
  }
  function checkLeaseForWrite(task, agent) {
    if (isTerminal(task.status)) {
      throw new BusError("TASK_TERMINAL", `\u4EFB\u52A1\u5DF2\u7EC8\u6001\uFF08${task.status}\uFF09\uFF0C\u4E0D\u53EF\u518D\u5199\u5165`, { task_id: task.task_id, terminal: task.status });
    }
    if (task.lease_owner === agent.agent_id) {
      if (task.status !== "claimed" && task.status !== "working") {
        throw new BusError("LEASE_LOST", `\u79DF\u7EA6\u5DF2\u5931\u6548\uFF08\u5F53\u524D status=${task.status}\uFF09\uFF0C\u8BF7\u4ECE\u6700\u540E\u4E00\u4E2A\u5B8C\u6574 artifact \u7EE7\u7EED`, {
          task_id: task.task_id,
          status: task.status,
          last_artifact: task.artifacts.at(-1)?.path ?? null,
          advice: "\u91CD\u65B0 bus_claim \u8BA4\u9886\u540E\u7EE7\u7EED"
        });
      }
      return;
    }
    if (task.owner_history.includes(agent.agent_id)) {
      throw new BusError("LEASE_LOST", `\u79DF\u7EA6\u5DF2\u88AB\u56DE\u6536\u6216\u88AB\u4ED6\u4EBA\u63A5\u624B\uFF08\u5F53\u524D status=${task.status}${task.lease_owner ? `\uFF0C\u6301\u6709\u8005=${task.lease_owner}` : ""}\uFF09`, {
        task_id: task.task_id,
        status: task.status,
        holder: task.lease_owner ?? null,
        last_artifact: task.artifacts.at(-1)?.path ?? null,
        advice: "\u4ECE\u6700\u540E\u4E00\u4E2A\u5B8C\u6574 artifact \u91CD\u5F00 session \u7EE7\u7EED\uFF0C\u6216\u653E\u5F03"
      });
    }
    throw new BusError("NOT_LEASE_OWNER", `\u4F60\u4E0D\u662F\u8BE5\u4EFB\u52A1\u7684\u79DF\u7EA6\u6301\u6709\u8005\uFF08\u5F53\u524D owner=${task.lease_owner ?? "\u65E0"}\uFF1B\u63A5\u624B\u987B\u7B49\u79DF\u7EA6\u8FC7\u671F\u8BA9\u51FA\uFF0C\u6216\u7531 owner \u53D6\u6D88\u540E\u91CD\u8BA4\u9886\uFF09`, {
      task_id: task.task_id,
      owner: task.lease_owner ?? null
    });
  }
  function checkLeaseOwnerEpoch(task, agent) {
    checkLeaseForWrite(task, agent);
  }
  function checkLeaseSession(task, sessionTag, ctxKey, agentId) {
    if (sessionTag === void 0) return;
    if (task.holder_session === void 0 || task.holder_session === "") return;
    if (task.holder_session === sessionTag) {
      const sidOpNow = sessionOfTag(rt, sessionTag, ctxKey, agentId);
      const sidAtClaim = task.holder_sid ?? null;
      if (sidOpNow !== null && sidAtClaim !== null && sidOpNow !== sidAtClaim) {
        throw new BusError(
          "LEASE_SESSION_MISMATCH",
          `\u540C\u5E2D\u540D\u53CC\u4F1A\u8BDD\u5192\u9886\u62E6\u622A\uFF08P-s3-b\uFF09\uFF1Atag=${sessionTag} \u5F53\u524D\u5360\u7528 sid=${sidOpNow}\uFF0C\u800C\u79DF\u7EA6 claim \u65F6\u8BE5\u5E2D\u5360\u7528 sid=${task.holder_sid ?? "?"}\u2014\u2014\u5E2D\u5DF2\u88AB\u53E6\u4E00\u4F1A\u8BDD\u63A5\u5370/\u590D\u7528\uFF0C\u65E7\u4F1A\u8BDD\u4E0D\u5F97\u7EE7\u7EED\u64CD\u4F5C\u5728\u98DE\u4EFB\u52A1\u3002\u63A5\u624B\u8BF7\u7B49\u79DF\u7EA6\u8FC7\u671F\u540E\u91CD\u9886\uFF08epoch \u65B0\u7EAA\u5143\uFF09\uFF0C\u6216\u7531\u539F\u4F1A\u8BDD\u6536\u5C3E\u3002`,
          { task_id: task.task_id, holder_session: task.holder_session, holder_sid: sidAtClaim, operator_tag: sessionTag, operator_sid: sidOpNow }
        );
      }
      return;
    }
    const sidOp = sessionOfTag(rt, sessionTag, ctxKey, agentId);
    const sidHolder = sessionOfTag(rt, task.holder_session, ctxKey, agentId);
    if (sidOp !== null && sidOp === sidHolder) return;
    throw new BusError(
      "LEASE_SESSION_MISMATCH",
      `\u4EFB\u52A1\u79DF\u7EA6\u5C5E\u4F1A\u8BDD\uFF08holder_session=${task.holder_session}\uFF09\uFF0C\u800C\u64CD\u4F5C\u8005 tag=${sessionTag} \u662F\u540C\u4E00 agent_id \u7684\u53E6\u4E00\u4F1A\u8BDD\u2014\u2014\u591A\u4F1A\u8BDD\u4E0D\u5F97\u4E92\u76F8\u5192\u9886\u6536\u5C3E/\u7EED\u7EA6/\u53D6\u6D88\uFF08t-0142 \u9519\u7F6E\u5B9E\u5F39\u62A4\u680F\uFF09\u3002\u672C\u4EBA\u6536\u5C3E\u8BF7\u7528 claim \u65F6\u7684 as_tag\uFF0C\u6216\u7701\u7565 as_tag\uFF08\u5BBD\u9650\u6761\u6B3E\uFF09\u6536\u5C3E\u3002`,
      { task_id: task.task_id, holder_session: task.holder_session, operator_tag: sessionTag }
    );
  }
  return { findTaskFor, checkLeaseForWrite, checkLeaseOwnerEpoch, checkLeaseSession };
}
var init_lease_gates = __esm({
  "src/bus/lease-gates.ts"() {
    "use strict";
    init_errors();
    init_duty();
    init_util();
  }
});

// src/seats.ts
import fs18 from "node:fs";
import path21 from "node:path";
function readJsonNoBom(file) {
  let text;
  try {
    text = fs18.readFileSync(file, "utf8");
  } catch {
    return void 0;
  }
  if (text.charCodeAt(0) === 65279) text = text.slice(1);
  try {
    return JSON.parse(text);
  } catch {
    return void 0;
  }
}
function firstDuplicate(values) {
  const seen = /* @__PURE__ */ new Set();
  for (const v of values) {
    if (seen.has(v)) return v;
    seen.add(v);
  }
  return void 0;
}
function fail(state, checks, errors, warnings = [], _seats = [], _vacated = [], v2Skipped = false) {
  void _seats;
  void _vacated;
  return { state, seats: [], vacated: [], checks, errors, warnings, v2_skipped: v2Skipped, label: UNKNOWN_LABEL };
}
function validateSeatsDoc(doc, issuedSeals) {
  const checks = [];
  const add = (rule, ok, level, detail) => {
    checks.push({ rule, ok, level, detail });
  };
  if (doc === void 0 || doc === null) {
    add("V0", false, "error", "\u6E05\u5355\u6587\u4EF6\u4E0D\u5B58\u5728\u6216\u65E0\u6CD5\u89E3\u6790");
    return fail("missing", checks, ["\u6E05\u5355\u6587\u4EF6\u4E0D\u5B58\u5728\u6216\u65E0\u6CD5\u89E3\u6790\uFF08seats.json\uFF09"]);
  }
  if (typeof doc !== "object" || Array.isArray(doc)) {
    add("V0", false, "error", `\u9876\u5C42\u4E0D\u662F\u5BF9\u8C61\uFF08\u662F ${Array.isArray(doc) ? "\u6570\u7EC4" : typeof doc}\uFF09`);
    return fail("corrupt", checks, ["\u6E05\u5355\u9876\u5C42\u5FC5\u987B\u662F\u5BF9\u8C61"]);
  }
  const docObj = doc;
  const schemaVersion = Number(docObj.schema_version);
  if (schemaVersion !== SEATS_SCHEMA_VERSION) {
    add("V0", false, "error", `schema_version=${String(docObj.schema_version)}\uFF0C\u672C\u9762\u677F\u53EA\u8BA4 ${SEATS_SCHEMA_VERSION}`);
    return fail("corrupt", checks, [`\u6E05\u5355\u7248\u672C\u4E0D\u53EF\u8BC6\u522B\uFF1A${String(docObj.schema_version)}`]);
  }
  if (!Array.isArray(docObj.seats)) {
    add("V0", false, "error", `seats \u4E0D\u662F\u6570\u7EC4\uFF08\u662F ${typeof docObj.seats}\uFF09`);
    return fail("corrupt", checks, ["seats \u5FC5\u987B\u662F\u6570\u7EC4"]);
  }
  const seats = [];
  const missingFields = [];
  const channelProblems = [];
  for (const [i, raw] of docObj.seats.entries()) {
    if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
      missingFields.push(`seats[${i}] \u4E0D\u662F\u5BF9\u8C61`);
      continue;
    }
    const rec = raw;
    const lack = [];
    if (typeof rec.seat !== "string" || rec.seat.trim() === "") lack.push("seat");
    if (typeof rec.seal !== "string" || rec.seal.trim() === "") lack.push("seal");
    if (rec.duty === void 0) lack.push("duty");
    if (typeof rec.review !== "string" || rec.review.trim() === "") lack.push("review");
    if (lack.length > 0) {
      missingFields.push(`seats[${i}] \u7F3A ${lack.join("/")}`);
      continue;
    }
    if (rec.channels !== void 0 && rec.channels !== null && !Array.isArray(rec.channels) && typeof rec.channels !== "object") {
      channelProblems.push(`seats[${i}]\u300C${String(rec.seat)}\u300Dchannels \u65E2\u975E\u6570\u7EC4\u4E5F\u975E\u5BF9\u8C61`);
    } else if (rec.channels !== null && typeof rec.channels === "object" && !Array.isArray(rec.channels)) {
      for (const [chName, chDef] of Object.entries(rec.channels)) {
        if (chDef === null || typeof chDef !== "object" || typeof chDef.sessionIdRe !== "string" || chDef.sessionIdRe === "") {
          channelProblems.push(`seats[${i}]\u300C${String(rec.seat)}\u300Dchannels.${chName} \u7F3A sessionIdRe:string`);
        }
      }
    } else if (Array.isArray(rec.channels)) {
      for (const c of rec.channels) {
        if (typeof c !== "string") channelProblems.push(`seats[${i}]\u300C${String(rec.seat)}\u300Dchannels \u6570\u7EC4\u542B\u975E\u5B57\u7B26\u4E32\u9879`);
      }
    }
    seats.push({
      seat: String(rec.seat),
      seal: String(rec.seal),
      agent_id: typeof rec.agent_id === "string" && rec.agent_id !== "" ? rec.agent_id : void 0,
      duty: rec.duty,
      review: String(rec.review),
      resident: rec.resident === true,
      channels: Array.isArray(rec.channels) ? rec.channels.filter((c) => typeof c === "string") : rec.channels !== null && typeof rec.channels === "object" ? rec.channels : [],
      // 两形态透传（V10 已按原值判；解析归一只对合法形状发生）
      bindings: rec.bindings !== null && typeof rec.bindings === "object" ? rec.bindings : {}
    });
  }
  if (missingFields.length > 0) {
    add("V0", false, "error", missingFields.join("\uFF1B"));
    return fail("corrupt", checks, missingFields);
  }
  add("V0", true, "error", `\u7ED3\u6784\u5B8C\u6574\uFF0C${seats.length} \u5E2D`);
  const vacated = Array.isArray(docObj.vacated) ? docObj.vacated.filter((v) => v !== null && typeof v === "object" && typeof v.seal === "string" && v.seal !== "").map((v) => {
    const r = v;
    return { seal: String(r.seal), since: typeof r.since === "string" ? r.since : void 0, note: typeof r.note === "string" ? r.note : void 0 };
  }) : [];
  const dupSeat = firstDuplicate(seats.map((s) => s.seat));
  const dupSeal = firstDuplicate(seats.map((s) => s.seal));
  if (dupSeat === void 0 && dupSeal === void 0) {
    add("V1", true, "error", "seat / seal \u5747\u552F\u4E00");
  } else {
    add("V1", false, "error", [dupSeat && `seat \u91CD\u590D\uFF1A${dupSeat}`, dupSeal && `seal \u91CD\u590D\uFF1A${dupSeal}`].filter(Boolean).join("\uFF1B"));
  }
  let v2Skipped = false;
  if (issuedSeals === null || issuedSeals === void 0) {
    v2Skipped = true;
    add("V2", false, "skip", "\u540D\u518C\uFF08principals.json\uFF09\u8BFB\u4E0D\u5230\uFF0CV2 \u672A\u9A8C\u2014\u2014\u300C\u65E0\u6CD5\u9A8C\u8BC1\u300D\u4E0D\u7B49\u4E8E\u300C\u9A8C\u8BC1\u5931\u8D25\u300D");
  } else {
    const unknown = [];
    for (const s of seats) if (!issuedSeals.has(s.seal)) unknown.push(`\u5E2D\u4F4D\u300C${s.seat}\u300D\u7684\u5C01\u53F7 ${s.seal}`);
    for (const v of vacated) if (!issuedSeals.has(v.seal)) unknown.push(`\u53BB\u804C\u8BB0\u5F55 ${v.seal}`);
    if (unknown.length === 0) add("V2", true, "error", "\u5168\u90E8\u5C01\u53F7\u5728\u540D\u518C\u4E2D\u5B58\u5728");
    else add("V2", false, "error", `\u540D\u518C\u67E5\u65E0\u6B64\u4EBA\uFF1A${unknown.join("\u3001")}`);
  }
  const entrySeats = seats.filter((s) => Array.isArray(s.duty) && s.duty.includes("entry"));
  if (entrySeats.length === 1) add("V3", true, "error", `entry\uFF1D${entrySeats[0].seat}`);
  else add("V3", false, "error", `entry \u5E2D\u4F4D\u5FC5\u987B\u6070\u597D\u4E00\u4E2A\uFF0C\u5B9E\u9645 ${entrySeats.length} \u4E2A${entrySeats.length ? `\uFF08${entrySeats.map((s) => s.seat).join("\u3001")}\uFF09` : ""}`);
  const leadSeats = seats.filter((s) => s.review === "L1-lead");
  if (leadSeats.length === 1) add("V4", true, "error", `L1-lead\uFF1D${leadSeats[0].seat}`);
  else add("V4", false, "error", `L1-lead \u5E2D\u4F4D\u5FC5\u987B\u6070\u597D\u4E00\u4E2A\uFF0C\u5B9E\u9645 ${leadSeats.length} \u4E2A${leadSeats.length ? `\uFF08${leadSeats.map((s) => s.seat).join("\u3001")}\uFF09` : ""}`);
  const seatSeals = new Set(seats.map((s) => s.seal));
  const bothSides = vacated.map((v) => v.seal).filter((seal) => seatSeals.has(seal));
  if (bothSides.length === 0) add("V5", true, "error", "\u53BB\u804C\u540D\u5F55\u4E0E\u5728\u4EFB\u5E2D\u4F4D\u65E0\u91CD\u53E0");
  else add("V5", false, "error", `\u65E2\u5728 seats \u53C8\u5728 vacated\uFF1A${bothSides.join("\u3001")}`);
  const leadResident = seats.find((s) => s.review === "L1-lead");
  if (leadResident === void 0) add("V6", false, "error", "\u6E05\u5355\u91CC\u6CA1\u6709 L1-lead \u5E2D\uFF08\u7ED3\u6784\u6027\u4E0D\u53D8\u5F0F\u8981\u6C42\u5B83\u5E38\u9A7B\uFF09");
  else if (leadResident.resident !== true) add("V6", false, "error", "L1-lead \u5E2D resident \u5FC5\u987B\u4E3A true\uFF08dsh \u5E38\u9A7B\u4F1A\u8BDD\u662F\u5408\u8BAE\u5236\u7684\u8F7D\u4F53\uFF09");
  else add("V6", true, "error", `L1-lead \u5E2D\uFF08${leadResident.seat}\uFF09\u5E38\u9A7B`);
  const dutyProblems = [];
  for (const s of seats) {
    if (!Array.isArray(s.duty)) {
      dutyProblems.push(`\u300C${s.seat}\u300Dduty \u662F ${typeof s.duty}\uFF0C\u5FC5\u987B\u662F\u6570\u7EC4\uFF08\u7A7A\u6570\u7EC4\uFF1D\u65E0\u56FA\u5B9A\u804C\u80FD\uFF0C\u5408\u6CD5\uFF09`);
      continue;
    }
    const bad = s.duty.filter((t) => typeof t !== "string" || !DUTY_TAGS.has(t));
    if (bad.length > 0) dutyProblems.push(`\u300C${s.seat}\u300Dduty \u542B\u679A\u4E3E\u5916\u6807\u7B7E\uFF1A${bad.map((b) => JSON.stringify(b)).join("\u3001")}`);
  }
  if (dutyProblems.length === 0) add("V7", true, "error", "duty \u5168\u4E3A\u5408\u6CD5\u6570\u7EC4");
  else add("V7", false, "error", dutyProblems.join("\uFF1B"));
  const reviewProblems = seats.filter((s) => !REVIEW_TIERS.has(s.review)).map((s) => `\u300C${s.seat}\u300Dreview=${JSON.stringify(s.review)}`);
  if (reviewProblems.length === 0) add("V8", true, "error", "review \u5168\u4E3A\u5408\u6CD5\u6863\u4F4D");
  else add("V8", false, "error", `review \u4E0D\u5728\u679A\u4E3E\u5185\uFF08\u62FC\u9519\uFF1D\u590D\u6838\u9759\u9ED8\u964D\u7EA7\uFF0C\u5B89\u5168\u7EA7\uFF09\uFF1A${reviewProblems.join("\u3001")}`);
  if (v2Skipped) {
    add("V9", false, "skip", "\u540D\u518C\u8BFB\u4E0D\u5230\uFF0CV9 \u672A\u9A8C");
  } else if (vacated.length === 0) {
    add("V9", true, "error", "\u65E0\u53BB\u804C\u8BB0\u5F55");
  } else {
    const notInRoster = vacated.filter((v) => !issuedSeals.has(v.seal)).map((v) => v.seal);
    if (notInRoster.length === 0) add("V9", true, "error", "\u53BB\u804C\u8BB0\u5F55\u5747\u6307\u5411\u540D\u518C\u5185\u7684\u4EBA");
    else add("V9", false, "error", `\u53BB\u804C\u8BB0\u5F55\u6307\u5411\u540D\u518C\u5916\u7684\u4EBA\uFF08\u7591\u540D\u518C\u88AB\u6362\uFF09\uFF1A${notInRoster.join("\u3001")}`);
  }
  if (channelProblems.length === 0) add("V10", true, "error", "channels \u5F62\u72B6\u5168\u5408\u6CD5\uFF08\u6570\u7EC4 of string\uFF5C\u5BF9\u8C61 of {sessionIdRe}\uFF09");
  else add("V10", false, "error", `channels \u5F62\u72B6\u975E\u6CD5\uFF08\u9759\u9ED8\u964D\u7EA7\uFF0C\u5B89\u5168\u7EA7\uFF09\uFF1A${channelProblems.join("\uFF1B")}`);
  const errors = checks.filter((c) => !c.ok && c.level === "error").map((c) => `${c.rule} ${c.detail}`);
  const warnings = checks.filter((c) => !c.ok && c.level === "skip").map((c) => `${c.rule} ${c.detail}`);
  if (errors.length > 0) return fail("invalid", checks, errors, warnings, seats, vacated, v2Skipped);
  return { state: "ok", seats, vacated, checks, errors: [], warnings, v2_skipped: v2Skipped, label: "\u7F16\u5236\u5065\u5EB7" };
}
function loadSeatsModel(home) {
  const file = path21.join(home, "seats.json");
  const doc = readJsonNoBom(file);
  const principals = readJsonNoBom(path21.join(home, "principals.json"));
  let issuedSeals = null;
  if (principals !== null && principals !== void 0 && typeof principals === "object" && Array.isArray(principals.issued)) {
    issuedSeals = new Set(
      principals.issued.map((i) => i?.name).filter((name) => typeof name === "string" && name !== "")
    );
  }
  const model = validateSeatsDoc(doc, issuedSeals);
  return { ...model, path: file, issued_seals_available: issuedSeals !== null };
}
var SEATS_SCHEMA_VERSION, DUTY_TAGS, REVIEW_TIERS, UNKNOWN_LABEL;
var init_seats = __esm({
  "src/seats.ts"() {
    "use strict";
    SEATS_SCHEMA_VERSION = 1;
    DUTY_TAGS = /* @__PURE__ */ new Set(["entry", "sort", "draft", "cross-dispatch", "panel-autonomy", "hidden-clerk-spawn"]);
    REVIEW_TIERS = /* @__PURE__ */ new Set(["L0-self", "L1-lead", "L2-second", "none"]);
    UNKNOWN_LABEL = "\u7F16\u5236\u672A\u77E5";
  }
});

// src/bus/ops-duty.ts
import fs19 from "node:fs";
function wireOpsDuty(deps) {
  const { rt, nowFn, ix, resolveAndObserve, buildSK } = deps;
  function emitActivated(p, wsRoot, seatName, tag) {
    const root = typeof wsRoot === "string" && wsRoot.trim() !== "" ? wsRoot : p.workspace_roots[0];
    if (typeof root !== "string" || root === "") return;
    try {
      const actx = resolveAndObserve(p, root, void 0);
      ix().emit(actx, { kind: "project.activated", agent_id: p.agent_id, ide: p.ide, payload: { seat: seatName, tag, workspace_key: normalizeWorkspaceRoot(root).key } });
    } catch {
    }
  }
  function emitReleased(p, wsRoot, seatName, tag, how) {
    const root = typeof wsRoot === "string" && wsRoot.trim() !== "" ? wsRoot : p.workspace_roots[0];
    if (typeof root !== "string" || root === "") return;
    try {
      const actx = resolveAndObserve(p, root, void 0);
      ix().emit(actx, { kind: "duty.released", agent_id: p.agent_id, ide: p.ide, payload: { seat: seatName, tag, how, workspace_key: normalizeWorkspaceRoot(root).key } });
    } catch {
    }
  }
  function inferAsTagIfSingle(rt2, p, args) {
    if (!rt2.asTagInfer || args.as_tag !== void 0) return args.workspace_root;
    let inferWs = args.workspace_root;
    if (inferWs === void 0 && rt2.resolveWsAuto && typeof args.client_cwd === "string" && args.client_cwd !== "") {
      const display = new Map(rt.workspaces.workspaces.map((w) => [w.key, w.root]));
      const res = resolveWorkspace(void 0, p.workspace_roots, display, { clientCwd: args.client_cwd, resolveWsAuto: true });
      if (res.ok) inferWs = res.root;
    }
    if (inferWs === void 0) return void 0;
    const inferTags = availableTagsOf(rt, p, inferWs);
    if (inferTags.length === 1) args.as_tag = inferTags[0];
    return inferWs;
  }
  function sealShortName(seal) {
    const seg = seal.split("-");
    return ((seg.length >= 2 ? seg[1] : seg[0]) ?? seal).toLowerCase();
  }
  function dateStampOf(ms) {
    const d = new Date(ms);
    const pad = (n) => String(n).padStart(2, "0");
    return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}`;
  }
  function nextTagSuffix(seal, seat, stamp) {
    const prefix = `${sealShortName(seal)}-${stamp}-`;
    const used = /* @__PURE__ */ new Set();
    for (const d of rt.duty.duty) {
      if (d.seat !== seat) continue;
      if (!d.tag.startsWith(prefix)) continue;
      used.add(d.tag.slice(prefix.length));
    }
    const alpha = "abcdefghijklmnopqrstuvwxyz";
    for (const a of alpha) if (!used.has(a)) return a;
    for (const a of alpha) for (const b of alpha) {
      const s = `${a}${b}`;
      if (!used.has(s)) return s;
    }
    return Date.now().toString(36);
  }
  function generateTag(seal, seat) {
    const stamp = dateStampOf(nowFn());
    const suffix = nextTagSuffix(seal, seat, stamp);
    return { tag: `${sealShortName(seal)}-${stamp}-${suffix}`, stamp, suffix };
  }
  function opSeats(rt2, p) {
    void rt2;
    const model = loadSeatsModel(rt.home);
    const seats = model.seats.map((s) => ({
      seat: s.seat,
      seal: s.seal,
      duty: s.duty,
      review: s.review,
      resident: s.resident,
      ...s.agent_id !== void 0 ? { agent_id: s.agent_id } : {},
      // occupancy（t-0036 意见 1 定案）：该席的**全部**当值条目（每条含 workspace 维度），
      // 不再按 seat 取首条——多工作区同席并存时全部可见，不静默漏显示
      occupancy: rt.duty.duty.filter((d) => d.seat === s.seat)
    }));
    return {
      ok: true,
      state: model.state,
      label: model.label,
      errors: model.errors,
      pools: listPools(rt.home).map((pool) => ({
        workspace_key: pool.workspace_key,
        seats: pool.seats,
        occupancy: pool.occupancy
      })),
      warnings: [
        ...rt.duty.dropped !== void 0 && rt.duty.dropped > 0 ? [`\u5F53\u503C\u8868\uFF08duty.json\uFF09\u542B ${rt.duty.dropped} \u6761\u7578\u5F62\u6761\u76EE\uFF0C\u8BFB\u53D6\u65F6\u5DF2\u4E22\u5F03\u2014\u2014\u5EFA\u8BAE\u6838\u67E5\u8BE5\u6587\u4EF6\u6216\u91CD\u65B0\u70B9\u536F`] : [],
        // P-0 断言 6 的落地面（t-0048 一般 4）：迁移失败/未跑时 on-duty.json 仍残留在职条目——
        // 桥读 duty.json 将看不到它们（无匹配＝跳过不回落），必须显式告警让人看见分裂
        ...onDutyResidueCount(rt.home) > 0 ? [`P-0 \u8FC1\u79FB\u672A\u5B8C\u6210\uFF1Aon-duty.json \u4ECD\u6709 ${onDutyResidueCount(rt.home)} \u6761\u5728\u804C\u6761\u76EE\u672A\u5165 duty.json\u2014\u2014\u6865\uFF08\u8BFB duty.json\uFF09\u5C06\u8DEF\u7531\u4E0D\u5230\u5B83\u4EEC\uFF1B\u91CD\u542F server \u8865\u8FC1\u6216\u624B\u5DE5\u5E76\u8868`] : []
      ],
      v2_skipped: model.v2_skipped,
      seats,
      duty: [...rt.duty.duty],
      superseded: [...rt.duty.superseded],
      state_digest: buildSK(p, [...p.workspace_roots])
    };
  }
  function opLeaseTable(rt2, p, args) {
    void rt2;
    const inFlight = (t) => (t.status === "claimed" || t.status === "working") && (t.lease_owner ?? "") !== "";
    const rowOf = (t) => ({
      task_id: t.task_id,
      status: t.status,
      lease_owner: t.lease_owner ?? "",
      lease_expires: t.lease_expires !== void 0 ? new Date(t.lease_expires).toISOString() : ""
    });
    let scope;
    let rows = [];
    if (args.task_id !== void 0 && args.task_id !== "") {
      scope = "task";
      for (const ctx of rt.ws.values()) {
        const t = ctx.tasks.get(args.task_id);
        if (t && inFlight(t)) rows.push(rowOf(t));
      }
    } else if (args.all_workspaces === true) {
      const model = loadSeatsModel(rt.home);
      const bureau = model.state === "ok" && model.seats.some((s) => s.agent_id === p.agent_id);
      if (!bureau) {
        throw new BusError("VALIDATION_ERROR", `all_workspaces \u9650\u7F16\u5236\u5185\u5E2D\u4F4D\uFF08seats.json \u7F16\u5236 agent_id \u547D\u4E2D\uFF09\u2014\u2014${p.agent_id} \u4E0D\u5728\u7F16\u5236\u5185\uFF1B\u5355\u67E5\u53EF\u4F20 task_id\uFF08\u5168\u5C40\u53EF\u8FBE\uFF09\u3002`, { field: "all_workspaces" });
      }
      scope = "all";
      for (const ctx of rt.ws.values()) {
        for (const t of ctx.tasks.values()) if (inFlight(t)) rows.push(rowOf(t));
      }
    } else {
      scope = "workspace";
      const observed = new Set(p.workspace_roots.map((w) => normalizePoolWsKey(w)));
      for (const ctx of rt.ws.values()) {
        if (!observed.has(normalizePoolWsKey(ctx.key))) continue;
        for (const t of ctx.tasks.values()) if (inFlight(t)) rows.push(rowOf(t));
      }
    }
    return { ok: true, scope, rows, state_digest: buildSK(p, [...p.workspace_roots]) };
  }
  function opPoolCheckin(rt2, p, args) {
    void rt2;
    const wsRaw = typeof args.workspace === "string" ? args.workspace.trim() : "";
    const seatName = args.seat.trim();
    if (wsRaw === "") {
      if (seatName.startsWith("\u6C60")) {
        throw new BusError("VALIDATION_ERROR", `\u6C60\u5E2D\u8BA4\u9886\u5FC5\u4F20 workspace\uFF08\u6C60\u6309\u9879\u76EE\u5B9A\u4F4D\uFF09\uFF1A${seatName}\uFF08workspace=\u672C\u5DE5\u4F5C\u533A\u6839\u8DEF\u5F84\uFF0C\u5F52\u4E00\u5316\u5B9A\u4F4D identity-pools \u6C60\u6587\u4EF6\uFF09`, { field: "workspace", seat: seatName });
      }
      return null;
    }
    const wsKey = normalizePoolWsKey(wsRaw);
    let pool_mint_deferred = false;
    let pool = loadPool(rt.home, wsKey);
    if (pool === void 0) {
      if (!seatName.startsWith("\u6C60")) return null;
      if (fs19.existsSync(poolPathOf(rt.home, wsKey))) {
        rt.reconcileWarnings.push(`[${wsKey}] \u6C60\u6587\u4EF6\u635F\u574F\uFF08JSON \u4E0D\u53EF\u89E3\u6790\uFF09\uFF1A\u5DF2\u515C\u5E95\u91CD\u94F8\u5E72\u51C0\u4E94\u5E2D\u6C60\uFF0C\u539F occupancy \u4E22\u5931\uFF08\u5165\u53E3\u4E0D\u6B7B\u4F18\u5148\uFF09`);
      }
      pool_mint_deferred = true;
    }
    const defSeats = pool !== void 0 ? pool.seats : DEFAULT_POOL_SEATS;
    const def = defSeats.find((s) => s.seat === seatName);
    if (def === void 0) {
      if (seatName.startsWith("\u6C60")) {
        throw new BusError("VALIDATION_ERROR", `\u5E2D\u4F4D\u4E0D\u5728\u672C\u9879\u76EE\u6C60\u5185\uFF1A${seatName}\uFF08\u6C60\u5185\u5E2D\u4F4D\uFF1A${defSeats.map((s) => s.seat).join("\u3001")}\uFF09`, { field: "seat", got: seatName, pool_seats: defSeats.map((s) => s.seat) });
      }
      return null;
    }
    const observed = p.workspace_roots.some((w) => normalizePoolWsKey(w) === wsKey);
    if (!observed) {
      throw new BusError("VALIDATION_ERROR", `\u6C60\u5E2D\u8BA4\u9886\u987B\u5148\u89C2\u6D4B\u8FC7\u672C\u9879\u76EE\uFF1A\u4F60\u7684 workspace_roots \u4E0D\u542B ${wsKey}\uFF08\u5148 bus_status \u4F20 workspace_root \u6CE8\u518C\u672C\u9879\u76EE\uFF0C\u518D\u70B9\u6C60\u5E2D\uFF09`, { field: "workspace", workspace_key: wsKey, seat: seatName });
    }
    if (pool_mint_deferred) {
      pool = mintPool(rt.home, wsKey, DEFAULT_POOL_SEATS).pool;
      pool_mint_deferred = false;
    }
    pool = pool;
    const occ = pool.occupancy.find((o) => o.seat === seatName);
    const incomingSid = typeof args.session_id === "string" && args.session_id.trim() !== "" ? args.session_id.trim() : void 0;
    if (occ !== void 0 && occ.agent_id !== p.agent_id) {
      throw new BusError(
        "VALIDATION_ERROR",
        `\u6C60\u5E2D\u300C${seatName}\u300D\u5DF2\u88AB\u5360\u7528\uFF08agent=${occ.agent_id}${occ.tag !== void 0 ? ` tag=${occ.tag}` : ""}\uFF09\u2014\u2014\u6C60\u5360\u7528\u53EF\u89C1\uFF0B\u663E\u5F0F\u63A5\u5370\uFF08\u5360\u7528\u65B9\u6302\u5370\u79BB\u5E2D\uFF0C\u6216\u5E38\u653F\u4EE4\u6E05\u5E2D\uFF09\uFF1B\u4E0D\u81EA\u52A8\u56DE\u6536\uFF08\xA76.6\uFF1A\u591A\u4E00\u4E2A\u65F6\u949F\u591A\u4E00\u5957\u9608\u503C\u591A\u4E00\u5904\u8BEF\u4F24\uFF09`,
        { field: "seat", seat: seatName, occupied_by: occ.agent_id, workspace_key: wsKey }
      );
    }
    let mintedNote = "";
    if (occ !== void 0) {
      if (incomingSid !== void 0 && occ.session_id !== incomingSid) {
        occ.session_id = incomingSid;
        savePool(rt.home, wsKey, pool);
      }
      const tag = occ.tag ?? occ.seat;
      return {
        ok: true,
        seat: seatName,
        seal: "pool",
        tag,
        generated: false,
        takeover: false,
        pool: { workspace_key: wsKey },
        duty: [...rt.duty.duty],
        state_digest: buildSK(p, [...p.workspace_roots])
      };
    }
    void mintedNote;
    const explicitTag = typeof args.tag === "string" && args.tag.trim() !== "" ? args.tag.trim() : void 0;
    if (explicitTag !== void 0 && explicitTag !== seatName) {
      throw new BusError("VALIDATION_ERROR", `\u6C60\u5E2D as_tag \u5373\u5E2D\u540D\u672C\u8EAB\uFF1A${seatName}\uFF08\u6C60\u5E2D\u65E0\u5C01\u53F7\u4E0D\u7ECF generateTag\uFF1B\u663E\u5F0F tag \u987B\u7B49\u4E8E\u5E2D\u540D\u6216\u7701\u7565\uFF09`, { field: "tag", got: explicitTag, seat: seatName });
    }
    pool.occupancy.push({
      seat: seatName,
      agent_id: p.agent_id,
      tag: seatName,
      ...incomingSid !== void 0 ? { session_id: incomingSid } : {},
      claimed_at: rt.isoNow(),
      ...args.acting === true ? { acting: true } : {}
    });
    savePool(rt.home, wsKey, pool);
    emitActivated(p, wsRaw, seatName, seatName);
    return {
      ok: true,
      seat: seatName,
      seal: "pool",
      tag: seatName,
      generated: false,
      takeover: false,
      pool: { workspace_key: wsKey },
      duty: [...rt.duty.duty],
      state_digest: buildSK(p, [...p.workspace_roots])
    };
  }
  function opCheckin(rt2, p, args) {
    void rt2;
    if (typeof args.seat !== "string" || args.seat.trim() === "") throw new BusError("VALIDATION_ERROR", "\u7F3A\u5C11 seat\uFF08\u8981\u8BA4\u9886\u7684\u5E2D\u4F4D\u540D\uFF09", { field: "seat" });
    const poolEarly = opPoolCheckin(rt, p, args);
    if (poolEarly !== null) return poolEarly;
    const model = loadSeatsModel(rt.home);
    if (model.state === "missing") {
      throw new BusError("VALIDATION_ERROR", `\u65E0\u6CD5\u8BA4\u5E2D\u2014\u2014\u7F16\u5236\u672A\u77E5\uFF1A${model.errors[0] ?? "seats.json \u4E0D\u5B58\u5728\u6216\u65E0\u6CD5\u89E3\u6790"}\uFF08\u65E0\u7F16\u5236\u4E0D\u80FD\u8BA4\u5168\u5C40\u5E2D\uFF1B\u51FA\u8DEF\uFF1D\u2460\u70B9\u9879\u76EE\u6C60\u5E2D\u3014\u5148 bus_status \u663E\u5F0F\u4F20 workspace_root \u6CE8\u518C\u9879\u76EE\u3015\u2461\`bus init --with-seats\` \u751F\u6210\u6837\u4F8B\u7F16\u5236\u2462bus_seats \u67E5\u770B\u73B0\u72B6\uFF09`, { field: "seat", seats_state: model.state, checks: model.checks.map((c) => `${c.rule} ${c.detail}`) });
    }
    if (model.state === "corrupt") {
      throw new BusError("VALIDATION_ERROR", `\u65E0\u6CD5\u8BA4\u5E2D\u2014\u2014seats.json \u65E0\u6CD5\u9A8C\u8BC1\uFF08\u574F JSON/\u7ED3\u6784\u574F\uFF0C\u4E0D\u5224\u975E\u6CD5\u4F46\u4E5F\u4E0D\u53EF\u8BA4\u5E2D\uFF09\uFF1A${model.errors.join("\uFF1B")}`, { field: "seat", seats_state: model.state, checks: model.checks.map((c) => `${c.rule} ${c.detail}`) });
    }
    if (model.state === "invalid") {
      throw new BusError("VALIDATION_ERROR", `\u65E0\u6CD5\u8BA4\u5E2D\u2014\u2014\u5E2D\u4F4D\u6E05\u5355\u6821\u9A8C\u672A\u8FC7\uFF1A${model.errors.join("\uFF1B")}`, { field: "seat", seats_state: model.state, failed_rules: model.errors.map((e) => e.split(" ")[0]), checks: model.checks.map((c) => `${c.rule} ${c.detail}`) });
    }
    const seat = model.seats.find((s) => s.seat === args.seat);
    if (!seat) {
      throw new BusError("VALIDATION_ERROR", `\u5E2D\u4F4D\u4E0D\u5728\u7F16\u5236\u5185\uFF1A${args.seat}\uFF08\u5728\u7F16\uFF1A${model.seats.map((s) => s.seat).join("\u3001") || "\u65E0"}\uFF1B\u9879\u76EE\u6C60\u5E2D\u4EE5\u300C\u6C60\u300D\u524D\u7F00\u547D\u540D\u5E76\u987B\u4F20 workspace \u5B9A\u4F4D\u6C60\uFF09`, { field: "seat", got: args.seat });
    }
    const mySeals = [...new Set(rt.principals.issued.filter((i) => i.agent_id === p.agent_id && typeof i.name === "string").map((i) => i.name))];
    const sealMismatch = !mySeals.includes(seat.seal);
    if (sealMismatch && args.acting !== true) {
      throw new BusError(
        "VALIDATION_ERROR",
        `\u5E2D\u4F4D\u300C${seat.seat}\u300D\u7684\u5C01\u53F7 ${seat.seal} \u4E0E\u4F60\u7684 token \u4E0D\u5339\u914D\uFF08\u4F60\u7684\u5C01\u53F7\uFF1A${mySeals.length > 0 ? mySeals.join("\u3001") : "\u65E0\u2014\u2014\u672C token \u65E0 issued \u8BB0\u5F55"}\uFF09\u2014\u2014\u975E\u672C\u5E2D\u5C01\u53F7\u987B\u663E\u5F0F acting:true \u4EE3\u5F53\uFF08\u4EE3\u5F53\u662F\u4F8B\u5916\u53E3\u5F84\u975E\u9ED8\u8BA4\uFF1B\u653E\u884C\u540E\u6761\u76EE\u8BB0 agent_id=\u8C03\u7528\u65B9\uFF0Bacting=true\uFF0C\u9762\u677F/\u5BA1\u8BA1\u53EF\u89C1\u300C\u4EE3\u300D\uFF09`,
        { field: "acting", seat_seal: seat.seal, your_seals: mySeals, acting_required: true }
      );
    }
    const wsKey = typeof args.workspace === "string" && args.workspace.trim() !== "" ? normalizeWorkspaceRoot(args.workspace).key : void 0;
    const entryWsKey = (d) => typeof d.workspace === "string" && d.workspace.trim() !== "" ? normalizeWorkspaceRoot(d.workspace).key : void 0;
    const sameWs = (d) => entryWsKey(d) === wsKey;
    let tag;
    let generated = false;
    if (args.tag !== void 0) {
      if (typeof args.tag !== "string" || args.tag.trim() === "") throw new BusError("VALIDATION_ERROR", "tag \u5FC5\u987B\u4E3A\u975E\u7A7A\u5B57\u7B26\u4E32\uFF08\u6216\u7701\u7565\u7531 server \u751F\u6210\uFF09", { field: "tag" });
      tag = args.tag;
    } else {
      const own = rt.duty.duty.find((d) => d.seat === seat.seat && d.agent_id === p.agent_id && sameWs(d));
      if (own && args.takeover !== true) {
        const incomingSid = typeof args.session_id === "string" && args.session_id.trim() !== "" ? args.session_id.trim() : void 0;
        let sidRefreshed = false;
        if (incomingSid !== void 0 && own.session_id !== incomingSid) {
          own.session_id = incomingSid;
          rt.saveDuty();
          sidRefreshed = true;
        }
        const warning = incomingSid === void 0 ? `\u672A\u4F20 session_id\uFF0Cduty \u6761\u76EE\u6CBF\u7528\u65E7\u503C ${own.session_id ?? "\uFF08\u65E0\uFF09"}\u2014\u2014\u82E5\u4F60\u5DF2\u66F4\u6362\u4F1A\u8BDD\uFF08\u5BBF\u4E3B\u91CD\u542F/\u65B0\u5F00\u4F1A\u8BDD\uFF09\uFF0C\u6295\u9012\u5C06\u8DEF\u7531\u5230\u65E7\u4F1A\u8BDD\uFF08\u7A97\u53E3\u4E0D\u53EF\u89C1\uFF09\uFF1B\u8BF7\u4EE5\u5F53\u524D\u4F1A\u8BDD id \u663E\u5F0F\u91CD\u65B0\u70B9\u536F` : !sidRefreshed ? `session_id \u4E0E\u73B0\u6709\u6761\u76EE\u76F8\u540C\uFF08${incomingSid}\uFF09\u2014\u2014\u82E5\u4F60\u5DF2\u66F4\u6362\u4F1A\u8BDD\uFF0C\u8FD9\u662F\u65E7\u503C\u6284\u5199\u9519\u8BEF\uFF08t-0285/0286 \u7A97\u53E3\u4E0D\u53EF\u89C1\u4E8B\u6545\u6839\u56E0\uFF09\uFF1B\u8BF7\u6838\u5BF9\u5F53\u524D\u4F1A\u8BDD id \u540E\u91CD\u65B0\u70B9\u536F` : void 0;
        return { ok: true, seat: seat.seat, seal: seat.seal, tag: own.tag, generated: false, takeover: false, ...warning !== void 0 ? { warning } : {}, duty: [...rt.duty.duty], state_digest: buildSK(p, [...p.workspace_roots]) };
      }
      tag = generateTag(seat.seal, seat.seat).tag;
      generated = true;
    }
    const selfEntry = rt.duty.duty.find((d) => d.tag === tag && d.seat === seat.seat && d.agent_id === p.agent_id);
    if (selfEntry) {
      const incomingSid2 = typeof args.session_id === "string" && args.session_id.trim() !== "" ? args.session_id.trim() : void 0;
      let sidRefreshed2 = false;
      if (incomingSid2 !== void 0 && selfEntry.session_id !== incomingSid2) {
        selfEntry.session_id = incomingSid2;
        rt.saveDuty();
        sidRefreshed2 = true;
      }
      const warning2 = incomingSid2 === void 0 ? `\u672A\u4F20 session_id\uFF0Cduty \u6761\u76EE\u6CBF\u7528\u65E7\u503C ${selfEntry.session_id ?? "\uFF08\u65E0\uFF09"}\u2014\u2014\u82E5\u4F60\u5DF2\u66F4\u6362\u4F1A\u8BDD\uFF08\u5BBF\u4E3B\u91CD\u542F/\u65B0\u5F00\u4F1A\u8BDD\uFF09\uFF0C\u6295\u9012\u5C06\u8DEF\u7531\u5230\u65E7\u4F1A\u8BDD\uFF08\u7A97\u53E3\u4E0D\u53EF\u89C1\uFF09\uFF1B\u8BF7\u4EE5\u5F53\u524D\u4F1A\u8BDD id \u663E\u5F0F\u91CD\u65B0\u70B9\u536F` : !sidRefreshed2 ? `session_id \u4E0E\u73B0\u6709\u6761\u76EE\u76F8\u540C\uFF08${incomingSid2}\uFF09\u2014\u2014\u82E5\u4F60\u5DF2\u66F4\u6362\u4F1A\u8BDD\uFF0C\u8FD9\u662F\u65E7\u503C\u6284\u5199\u9519\u8BEF\uFF08t-0285/0286 \u7A97\u53E3\u4E0D\u53EF\u89C1\u4E8B\u6545\u6839\u56E0\uFF09\uFF1B\u8BF7\u6838\u5BF9\u5F53\u524D\u4F1A\u8BDD id \u540E\u91CD\u65B0\u70B9\u536F` : void 0;
      return { ok: true, seat: seat.seat, seal: seat.seal, tag, generated, takeover: false, ...warning2 !== void 0 ? { warning: warning2 } : {}, duty: [...rt.duty.duty], state_digest: buildSK(p, [...p.workspace_roots]) };
    }
    if (args.tag !== void 0 && rt.duty.duty.some((d) => d.tag === tag)) {
      throw new BusError("VALIDATION_ERROR", `tag \u5DF2\u88AB\u6D3B\u8DC3\u5F53\u503C\u4F7F\u7528\uFF1A${tag}\uFF08\u6821\u9A8C\u53EA\u8BA4\u6D3B\u8DC3\u6761\u76EE\uFF1B\u6362\u4E00\u4E2A\u6216\u7701\u7565\u7531 server \u751F\u6210\uFF09`, { field: "tag", tag });
    }
    const existing = rt.duty.duty.find((d) => d.seat === seat.seat && sameWs(d));
    let superseded;
    if (existing) {
      if (args.takeover !== true) {
        const selfOccupied = existing.agent_id === p.agent_id;
        throw new BusError(
          "VALIDATION_ERROR",
          selfOccupied ? `\u5E2D\u4F4D\u300C${seat.seat}\u300D\u5DF2\u7531\u4F60\u81EA\u5DF1\u5F53\u503C\uFF08tag=${existing.tag}\uFF09\u2014\u2014\u540C\u4E00\u5F53\u503C\u8BF7\u6CBF\u7528\u539F tag\uFF08\u4EE5 as_tag \u4F20\u5165\uFF09\uFF1B\u786E\u8981\u6362\u65B0 tag \u63A5\u81EA\u5DF1\u7684\u5370\u987B\u663E\u5F0F takeover:true\uFF08tag \u53EF\u7701\u7565\u7531 server \u751F\u6210\u65B0\u5E8F\u53F7\uFF0C\u6216\u540C\u65F6\u4F20 tag \u5B9A\u5236\uFF09` : `\u5E2D\u4F4D\u300C${seat.seat}\u300D\u5DF2\u88AB\u4ED6\u4EBA\u5360\u7528\uFF08\u5F53\u503C tag=${existing.tag}\uFF0Cagent=${existing.agent_id}\uFF09\u2014\u2014\u63A5\u5370\u987B\u663E\u5F0F takeover:true`,
          { field: "takeover", seat: seat.seat, occupied_by: existing.tag, yours: selfOccupied }
        );
      }
      superseded = {
        tag: existing.tag,
        seat: existing.seat,
        at: rt.isoNow(),
        by: tag,
        ...existing.session_id !== void 0 ? { session_id: existing.session_id } : {},
        agent_id: existing.agent_id,
        // 失位条目归属 agent（乙案第一判据材料）
        ...existing.workspace !== void 0 ? { workspace: existing.workspace } : {}
        // 失位工作区（乙案第二判据材料，已是归一化 key）
      };
      rt.duty.superseded.push(superseded);
      rt.duty.duty = rt.duty.duty.filter((d) => d !== existing);
    }
    const entrySessionId = typeof args.session_id === "string" && args.session_id.trim() !== "" ? args.session_id.trim() : void 0;
    const wsWarns = [];
    const crossWs = wsKey !== void 0 ? rt.duty.duty.find((d) => d.agent_id === p.agent_id && d.seat === seat.seat && entryWsKey(d) !== void 0 && entryWsKey(d) !== wsKey) : void 0;
    if (crossWs !== void 0) {
      wsWarns.push(`\u4F60\u540C\u5E2D\u300C${seat.seat}\u300D\u5DF2\u5728\u5176\u4ED6\u5DE5\u4F5C\u533A\uFF08${crossWs.workspace ?? "?"}\uFF09\u5F53\u503C\uFF08tag=${crossWs.tag}\uFF09\u2014\u2014\u672C\u6761\u76EE\u4E3A\u8DE8\u5DE5\u4F5C\u533A\u5E76\u884C\uFF08\u5408\u6CD5\uFF0C\u5404\u5360\u5404\u6761\u76EE\uFF09\uFF1B\u82E5\u975E\u6709\u610F\u5E76\u884C\u8BF7\u6302\u5370\u91CD\u536F`);
    }
    const entry2 = {
      seat: seat.seat,
      seal: seat.seal,
      agent_id: p.agent_id,
      tag,
      claimed_at: rt.isoNow(),
      ...wsKey !== void 0 ? { workspace: wsKey } : {},
      ...sealMismatch ? { acting: true } : {},
      ...entrySessionId !== void 0 ? { session_id: entrySessionId } : {}
    };
    rt.duty.duty.push(entry2);
    rt.saveDuty();
    emitActivated(p, args.workspace, seat.seat, tag);
    const sidRepeat = superseded?.session_id !== void 0 && entrySessionId !== void 0 && superseded.session_id === entrySessionId;
    const sidWarn = sidRepeat ? `\u65B0\u6761\u76EE session_id \u4E0E\u88AB\u9876\u66FF\u6761\u76EE\u76F8\u540C\uFF08${entrySessionId}\uFF09\u2014\u2014\u82E5\u672C\u6B21\u63A5\u5370\u662F\u6362\u4E86\u65B0\u4F1A\u8BDD\uFF0C\u8FD9\u662F\u65E7\u503C\u6284\u5199\u9519\u8BEF\uFF1A\u6295\u9012\u4ECD\u5C06\u8DEF\u7531\u5230\u65E7\u4F1A\u8BDD\uFF08\u7A97\u53E3\u4E0D\u53EF\u89C1\uFF09\uFF1B\u8BF7\u4EE5\u5F53\u524D\u4F1A\u8BDD id \u91CD\u65B0\u70B9\u536F` : void 0;
    const warning3 = [sidWarn, ...wsWarns].filter((w) => w !== void 0).join("\uFF1B") || void 0;
    return {
      ok: true,
      seat: seat.seat,
      seal: seat.seal,
      tag,
      generated,
      takeover: existing !== void 0,
      ...warning3 !== void 0 ? { warning: warning3 } : {},
      ...superseded !== void 0 ? { superseded } : {},
      duty: [...rt.duty.duty],
      state_digest: buildSK(p, [...p.workspace_roots])
    };
  }
  function opCheckout(rt2, p, args) {
    void rt2;
    if (typeof args.tag !== "string" || args.tag === "") throw new BusError("VALIDATION_ERROR", "\u7F3A\u5C11 tag\uFF08\u8981\u91CA\u653E\u7684\u5F53\u503C tag\uFF09", { field: "tag" });
    for (const pool of listPools(rt.home)) {
      const occ = pool.occupancy.find((o) => o.agent_id === p.agent_id && (o.tag === args.tag || o.seat === args.tag));
      if (occ !== void 0) {
        pool.occupancy = pool.occupancy.filter((o) => o !== occ);
        savePool(rt.home, pool.workspace_key, pool);
        emitReleased(p, pool.workspace_key, occ.seat, occ.tag ?? occ.seat, "checkout-pool");
        return { ok: true, tag: occ.tag ?? occ.seat, seat: occ.seat, duty: [...rt.duty.duty], state_digest: buildSK(p, [...p.workspace_roots]) };
      }
    }
    const entry2 = rt.duty.duty.find((d) => d.tag === args.tag);
    if (!entry2) {
      const supersededHit = rt.duty.superseded.find((s) => s.tag === args.tag);
      throw new BusError("VALIDATION_ERROR", supersededHit ? `tag \u5DF2\u975E\u6D3B\u8DC3\uFF08\u5DF2\u88AB ${supersededHit.by} \u63A5\u5370\uFF09\uFF1A${args.tag}` : `\u6D3B\u8DC3\u5F53\u503C\u4E2D\u65E0\u6B64 tag\uFF1A${args.tag}`, { field: "tag", tag: args.tag });
    }
    if (entry2.agent_id !== p.agent_id) {
      throw new BusError("VALIDATION_ERROR", `tag \u4E0D\u5C5E\u4E8E\u4F60\uFF08\u5F53\u503C\u4EBA=${entry2.agent_id}\uFF09\uFF1A${args.tag}`, { field: "tag", tag: args.tag, holder: entry2.agent_id });
    }
    rt.duty.duty = rt.duty.duty.filter((d) => d !== entry2);
    rt.saveDuty();
    emitReleased(p, entry2.workspace, entry2.seat, entry2.tag, "checkout");
    return { ok: true, tag: entry2.tag, seat: entry2.seat, duty: [...rt.duty.duty], state_digest: buildSK(p, [...p.workspace_roots]) };
  }
  return { emitActivated, emitReleased, inferAsTagIfSingle, sealShortName, dateStampOf, nextTagSuffix, generateTag, opSeats, opLeaseTable, opPoolCheckin, opCheckin, opCheckout };
}
var init_ops_duty = __esm({
  "src/bus/ops-duty.ts"() {
    "use strict";
    init_errors();
    init_store();
    init_seats();
    init_workspace();
    init_pool();
    init_duty();
  }
});

// src/bus/chain.ts
function isChainLink(t) {
  return t.chain !== void 0;
}
function chainInflightOf(ctx, rootId, exceptTaskId) {
  const out = [];
  for (const t of ctx.tasks.values()) {
    if (isTerminal(t.status)) continue;
    if (t.chain === void 0) continue;
    if (t.chain.root_id !== rootId) continue;
    if (exceptTaskId !== void 0 && t.task_id === exceptTaskId) continue;
    out.push(t);
  }
  return out;
}
function existingLinkOf(ctx, sourceTaskId) {
  for (const t of ctx.tasks.values()) {
    if (t.chain_via !== void 0 && t.chain_via.from === sourceTaskId) return t;
  }
  return null;
}
function countFindings(fs0) {
  const c = { P0: 0, P1: 0, P2: 0 };
  for (const f of fs0 ?? []) if (f && (f.level === "P0" || f.level === "P1" || f.level === "P2")) c[f.level] += 1;
  return c;
}
function assembleChainIntent(params) {
  const { kind, source, chain } = params;
  const isReview = kind === "review";
  const lines = [];
  const role = isReview ? chain.round > 0 ? "\u590D\u68C0\uFF08\u590D\u6838\uFF09" : "\u9996\u68C0\uFF08\u590D\u6838\uFF09" : "\u8FD4\u5DE5\uFF08\u7B2C " + chain.round + " \u8F6E\uFF0F\u9650 " + chain.max_rounds + " \u8F6E\uFF09";
  lines.push("\u3010\u81EA\u4E3B\u94FE\xB7\u63A5\u7EED\xB7" + role + "\u3011\u6E90\u5355 " + source.task_id + (isReview ? " \u5DF2\u5B8C\u6210\uFF0C\u8F6C\u4F60\u590D\u6838" : " \u590D\u6838\u5224\u9700\u4FEE\u8BA2\uFF0C\u8F6C\u4F60\u8FD4\u5DE5"));
  lines.push("\u94FE\u4E3B " + (chain.owner_tag ?? chain.owner_sid ?? chain.owner_agent ?? "\uFF08\u672A\u8BB0\uFF09") + "\uFF5C\u590D\u6838\u65B9 " + chain.reviewer_to + (chain.reviewer_tier !== void 0 ? "\uFF08" + chain.reviewer_tier + "\uFF09" : "") + "\uFF5Croot " + chain.root_id + "\uFF5Cround " + chain.round + "/" + chain.max_rounds);
  if (!isReview && params.reworkIntent !== void 0 && params.reworkIntent.trim() !== "") {
    lines.push("\u3010\u8FD4\u5DE5\u8303\u56F4\u3011" + params.reworkIntent.trim());
  }
  const fnd = params.findings ?? [];
  if (fnd.length > 0) {
    const c = countFindings(fnd);
    lines.push("\u3010\u53D1\u73B0\u9879\u3011P0\xD7" + c.P0 + " P1\xD7" + c.P1 + " P2\xD7" + c.P2);
    for (const f of fnd) lines.push("- [" + f.level + "] " + f.text + (f.ref !== void 0 ? "\uFF08" + f.ref + "\uFF09" : ""));
  }
  const srcRef = source.result_ref ?? "";
  if (srcRef !== "") lines.push("\u3010\u6E90\u5355\u4EA7\u7269/\u56DE\u6267\u3011" + srcRef);
  if (chain.acceptance !== void 0 && chain.acceptance.length > 0) {
    lines.push("\u3010\u9A8C\u6536\u5224\u636E\u3011**\u88C1\u51B3\u53EA\u5BF9\u8FD9\u51E0\u6761\u8D1F\u8D23**\uFF08\u6E90\u5355\u58F0\u660E\uFF0C\u539F\u6587\u6CBF\u7528\uFF09\uFF1A");
    chain.acceptance.forEach((a, i) => lines.push(String(i + 1) + ". " + a));
  }
  if (isReview) {
    lines.push("\u3010\u5B8C\u6210\u65F6\u3011bus_complete(task_id, result_ref=<\u7EDD\u5BF9\u8DEF\u5F84>, verdict: pass|revise|reject, findings: [{level,text,ref?}], summary)\uFF1B\u672C\u5355\u5DF2\u7F6E verdict_required=true\uFF08\u7F3A verdict \u4F1A\u88AB\u62D2\uFF09\u3002");
    lines.push(chain.round >= chain.max_rounds ? "\u3010\u63A5\u7EED\u3011\u672C\u5355\u662F\u672B\u68C0\uFF08round \u5DF2\u6EE1\uFF09\uFF1Arevise \u4E0D\u5FC5\u5E26 next\uFF08\u94FE\u7EC8\u5019\u88C1\uFF0C\u8F6C\u5FA1\u88C1\uFF09\uFF1B\u51C6/\u9A73\u66F4\u4E0D\u5F97\u5E26 next\u3002" : "\u3010\u63A5\u7EED\u3011\u5224\u9700\u4FEE\u8BA2\u65F6\u5E26 next: {kind:'rework'}\uFF08\u8F6E\u672A\u6EE1\u5FC5\u987B\u5E26\u2014\u2014\u5426\u5219\u94FE\u4F1A\u9759\u9ED8\u65AD\u5728\u300C\u9700\u4FEE\u8BA2\u300D\uFF09\uFF1B\u51C6/\u9A73\u4E0D\u5F97\u5E26 next\u3002");
  } else {
    lines.push("\u3010\u5B8C\u6210\u65F6\u3011bus_complete(task_id, result_ref=<\u7EDD\u5BF9\u8DEF\u5F84>, summary)\uFF1B\u8FD4\u5DE5\u5355\u5B8C\u6210**\u5FC5\u987B**\u5E26 next: {kind:'review'}\uFF08\u603B\u7EBF\u636E\u6B64\u5EFA\u590D\u6838\u5355\uFF09\u3002\u672C\u5355\u4E0D\u5E26 verdict\uFF08\u4E0D\u662F\u88C1\u51B3\u5355\uFF09\u3002");
  }
  lines.push("\u3010\u8BA4\u9886\u3011\u672C\u5355\u7531\u603B\u7EBF\u4EE3\u5EFA\uFF08created \u884C agent_id=system\uFF09\uFF0C\u5B9A\u5411\u7ED9\u4F60\u7684\u4F1A\u8BDD\uFF1B\u8BA4\u9886\u8BF7\u5E26 lease_ms=3600000\uFF08\u5355\u4F4D\u6BEB\u79D2\uFF1D1 \u5C0F\u65F6\uFF0C\u9632 3.6 \u79D2\u65AD\u79DF\uFF09\uFF0C\u957F\u8F6E\u6B21\u6BCF 5 \u5206\u949F bus_progress \u7EED\u7EA6\u3002");
  return lines.join("\n");
}
function validateDelegateChainArgs(rt2, p, args, ctx) {
  const wantsChain = args.auto_next === true;
  if (args.reviewer !== void 0 && !wantsChain) {
    throw new BusError("VALIDATION_ERROR", "reviewer \u53EA\u5728\u5F00\u81EA\u4E3B\u94FE\u65F6\u58F0\u660E\uFF08\u987B\u540C\u65F6 auto_next:true\uFF09\u2014\u2014\u666E\u901A\u5355\u7684\u590D\u6838\u65B9\u7531\u4EBA\u5DE5\u6D3E\u5355\u65F6\u5728 to/review_tier \u91CC\u6307\u5B9A", { field: "reviewer" });
  }
  if (args.acceptance !== void 0) {
    if (!Array.isArray(args.acceptance)) throw new BusError("VALIDATION_ERROR", "acceptance \u5FC5\u987B\u662F\u5B57\u7B26\u4E32\u6570\u7EC4", { field: "acceptance" });
    if (args.acceptance.length > DEFAULTS.chainAcceptanceMax) {
      throw new BusError("VALIDATION_ERROR", "acceptance \u6700\u591A " + DEFAULTS.chainAcceptanceMax + " \u6761\uFF08\u73B0 " + args.acceptance.length + " \u6761\uFF09\uFF1A\u5224\u636E\u8981\u80FD\u9010\u6761\u6838\uFF0C\u591A\u4E86\u7B49\u4E8E\u6CA1\u6709", { field: "acceptance", got: args.acceptance.length, max: DEFAULTS.chainAcceptanceMax });
    }
    for (const [i, a] of args.acceptance.entries()) {
      if (typeof a !== "string" || a.trim() === "") throw new BusError("VALIDATION_ERROR", "acceptance[" + i + "] \u5FC5\u987B\u662F\u975E\u7A7A\u5B57\u7B26\u4E32\uFF08\u6761\u6761\u53EF\u68C0\uFF09", { field: "acceptance[" + i + "]" });
    }
  }
  if (!wantsChain) return;
  if (!rt2.autoChain) {
    throw new BusError("VALIDATION_ERROR", "\u81EA\u4E3B\u94FE\u603B\u95F8\u5DF2\u5173\uFF08config.json auto_chain:false\uFF09\uFF1A\u62D2\u7EDD auto_next\u3002\u8981\u5F00\u94FE\u8BF7\u5220\u8BE5\u952E\u540E bus restart\uFF1B\u8981\u59D4\u6D3E\u8BF7\u7528\u666E\u901A\u5355\u518D\u4EBA\u5DE5\u63A5\u529B", { auto_chain: false, field: "auto_next" });
  }
  if (args.parent_id !== void 0) {
    const parent = ctx.tasks.get(args.parent_id);
    if (parent !== void 0 && parent.chain !== void 0) {
      throw new BusError("VALIDATION_ERROR", "auto_next \u53EA\u80FD\u8BBE\u5728\u9996\u5355\uFF1A" + args.parent_id + " \u5DF2\u662F\u94FE\u5185\u5355\uFF08root=" + parent.chain.root_id + "\uFF09\uFF0C\u540E\u7EED\u5355\u7531\u603B\u7EBF\u4EE3\u5EFA\u7EE7\u627F\u94FE\u914D\u7F6E\uFF0C\u4E0D\u63A5\u53D7\u4E2D\u9014\u91CD\u5F00", { field: "auto_next", parent_id: args.parent_id, root_id: parent.chain.root_id });
    }
    throw new BusError("VALIDATION_ERROR", "auto_next \u53EA\u80FD\u8BBE\u5728\u9996\u5355\uFF08\u4E0D\u80FD\u5E26 parent_id\uFF09\uFF1A\u94FE\u5FC5\u987B\u4ECE\u4E00\u5F20\u65E0\u7236\u5355\u5F00\u8D77", { field: "auto_next", parent_id: args.parent_id });
  }
  if (args.reviewer === void 0 || typeof args.reviewer !== "object" || typeof args.reviewer.to !== "string" || args.reviewer.to.trim() === "") {
    throw new BusError("VALIDATION_ERROR", "\u5F00\u81EA\u4E3B\u94FE\u5FC5\u987B\u540C\u65F6\u58F0\u660E reviewer: {to, tier?}\u2014\u2014\u590D\u6838\u65B9\u7531\u94FE\u4E3B\u5B9A\uFF0C\u4E00\u6B21\u58F0\u660E\u5168\u94FE\u7EE7\u627F\uFF08\u542B\u590D\u68C0\u540C\u68C0\u65B9\uFF09\u3002\u5B8C\u6210\u65B9\u53EA\u58F0\u660E next.kind\uFF0C\u4E0D\u5F97\u81EA\u586B\u590D\u6838\u65B9", { field: "reviewer" });
  }
  const target = rt2.principals.principals.find((x) => x.agent_id === args.reviewer.to);
  if (target === void 0) {
    const known = rt2.principals.principals.map((x) => x.agent_id).sort();
    throw new BusError("UNKNOWN_AGENT", "reviewer.to \u5FC5\u987B\u662F\u5DF2\u77E5 agent_id\uFF1A" + args.reviewer.to + "\uFF08bus_seats \u53EF\u67E5\u5728\u7F16\u540D\u5355\uFF09", { field: "reviewer.to", got: args.reviewer.to, known_agents: known });
  }
  if (target.agent_id === args.to && target.agent_id !== p.agent_id) {
    throw new BusError("VALIDATION_ERROR", "reviewer.to \u4E0D\u80FD\u662F\u672C\u6B21\u53D7\u6D3E\u65B9\u672C\u8EAB\uFF08" + target.agent_id + "\uFF09\u2014\u2014\u81EA\u5DF1\u5BA1\u81EA\u5DF1\u7B49\u4E8E\u65E0\u68C0\u3002\u590D\u6838\u65B9\u987B\u4E3A\u7B2C\u4E09\u65B9\uFF0C\u6216\u7531\u94FE\u4E3B\u81EA\u8425\u590D\u6838\uFF08reviewer.to=\u94FE\u4E3B\uFF09", { field: "reviewer.to", got: target.agent_id, to: args.to });
  }
}
function ctxOfTask(rt2, task) {
  const key = normalizeWorkspaceRoot(task.workspace_root).key;
  const hit = rt2.ws.get(key);
  if (hit !== void 0) return hit;
  const first = [...rt2.ws.values()][0];
  if (first === void 0) throw new BusError("WORKSPACE_AMBIGUOUS", "\u4EFB\u52A1\u6240\u5C5E\u5DE5\u4F5C\u533A\u672A\u6CE8\u518C\uFF08\u65E0\u6CD5\u5B9A\u4F4D\u94FE\u4E0A\u4E0B\u6587\uFF09", { workspace_root: task.workspace_root });
  return first;
}
function validateCompleteChainArgs(rt2, task, args, p) {
  const next = args.next;
  const chain = task.chain;
  if (next !== void 0 && task.status === "blocked") {
    throw new BusError("VALIDATION_ERROR", "\u672C\u5355\u5904\u4E8E\u963B\u585E\u6001\uFF08blocked\uFF09\uFF1A\u4E0D\u5EFA\u540E\u7EED\u3001\u4E0D\u8BA1\u8F6E\u3001\u4E0D\u50AC\u529E\u2014\u2014\u5148\u89E3\u9664\u963B\u585E\uFF08progress \u89E3\u9664\u6216\u7B49 A10 \u5230\u671F\u56DE\u6536\u5E76\u56DE\u62A5\u94FE\u4E3B\uFF09\u518D\u6536\u5C3E\u7EED\u94FE", { field: "next", task_id: task.task_id, status: task.status });
  }
  if (next !== void 0) {
    const kind = next?.kind;
    if (next === null || typeof next !== "object" || kind !== "review" && kind !== "rework") {
      throw new BusError("VALIDATION_ERROR", 'next.kind \u53EA\u63A5\u53D7 "review" \u6216 "rework"\uFF08\u73B0 ' + String(kind) + "\uFF09", { field: "next.kind", got: kind });
    }
    if (chain === void 0) {
      throw new BusError("VALIDATION_ERROR", "\u672C\u5355\u4E0D\u5728\u81EA\u4E3B\u94FE\u5185\uFF08\u6CA1\u6709 chain \u5B57\u6BB5\uFF09\uFF1A\u5E26 next \u4F1A\u88AB\u8BFB\u6210\u300C\u8981\u603B\u7EBF\u63A5\u7740\u6D3E\u5355\u300D\u4F46\u94FE\u914D\u7F6E\u65E0\u4ECE\u7EE7\u627F\u3002\u8981\u63A5\u529B\u8BF7\u7528 bus_delegate \u6D3E\u4E0B\u4E00\u5355\uFF1B\u8981\u5F00\u94FE\u8BF7\u5728\u9996\u5355\u7528 bus_delegate(auto_next:true, reviewer:{to,tier})", { field: "next", task_id: task.task_id });
    }
    if (!rt2.autoChain) {
      throw new BusError("VALIDATION_ERROR", "\u81EA\u4E3B\u94FE\u603B\u95F8\u5DF2\u5173\uFF08config.json auto_chain:false\uFF09\uFF1A\u62D2\u7EDD\u4E00\u5207 next\u3002\u8981\u5F00\u95F8\u8BF7\u5220\u8BE5\u952E\u540E bus restart\uFF1B\u672C\u6B21\u8BF7\u4EBA\u5DE5 bus_delegate \u6D3E\u4E0B\u4E00\u5355", { auto_chain: false, field: "next" });
    }
    if (args.verdict === "pass" || args.verdict === "reject") {
      throw new BusError("VALIDATION_ERROR", "\u88C1\u51B3\u300C" + VERDICT_CN[args.verdict] + "\u300D\u662F\u94FE\u7EC8\uFF0C\u4E0D\u5F97\u5E26 next\uFF08\u81EA\u76F8\u77DB\u76FE\u58F0\u660E\uFF1A\u65E2\u7EC8\u7ED3\u53C8\u8981\u7EED\u94FE\uFF09\u3002\u8981\u7EED\u94FE\u8BF7\u6539 verdict: revise", { field: "next", task_id: task.task_id, verdict: args.verdict });
    }
    const looksLikeReview = task.verdict_required === true;
    if (looksLikeReview && kind === "review") {
      throw new BusError("VALIDATION_ERROR", "\u672C\u5355\u662F\u590D\u6838\u5355\uFF08verdict_required\uFF09\uFF1A\u590D\u6838\u5355\u5B8C\u6210\u540E\u53EA\u80FD next:{kind:'rework'}\uFF08\u9000\u56DE\u8FD4\u5DE5\uFF09\u6216\u4E0D\u5E26 next\uFF08\u94FE\u7EC8\uFF09\u2014\u2014\u518D\u9001\u68C0\u4E00\u6B21\u7B49\u4E8E\u81EA\u5DF1\u590D\u68C0\u81EA\u5DF1", { field: "next.kind", task_id: task.task_id });
    }
    if (!looksLikeReview && kind === "rework") {
      throw new BusError("VALIDATION_ERROR", "\u672C\u5355\u4E0D\u662F\u590D\u6838\u5355\uFF1Anext:{kind:'rework'} \u53EA\u6709\u590D\u6838\u5355\u80FD\u58F0\u660E\uFF08\u9000\u56DE\u8FD4\u5DE5\u9700\u8981\u6709\u300C\u88AB\u9000\u56DE\u65B9\u300D\uFF09\u3002\u5DE5\u4F5C\u5355/\u8FD4\u5DE5\u5355\u5B8C\u6210\u8BF7\u7528 next:{kind:'review'}", { field: "next.kind", task_id: task.task_id });
    }
    if (kind === "review" && chain.reviewer_to === p.agent_id) {
      throw new BusError("VALIDATION_ERROR", "\u94FE\u914D\u7F6E\u7684\u590D\u6838\u65B9\u5C31\u662F\u4F60\u672C\u4EBA\uFF08" + p.agent_id + "\uFF09\uFF1A\u603B\u7EBF\u4EE3\u5EFA\u590D\u6838\u5355\u4F1A\u8BA9\u4F60\u81EA\u5DF1\u5BA1\u81EA\u5DF1\u3002\u8FD9\u662F\u94FE\u4E3B\u58F0\u660E\u9519\u4E86 reviewer\uFF08\u6216\u672C\u6761\u4E0D\u8BE5\u5E26 next\uFF09\u2014\u2014\u62A5\u94FE\u4E3B\u6539\u6D3E\uFF1A\u4EE5 reviewer.to=\u7B2C\u4E09\u65B9\u91CD\u5F00\u94FE\uFF0C\u6216\u672C\u6B21\u4E0D\u5E26 next \u6536\u5C3E", { field: "next", task_id: task.task_id, reviewer_to: chain.reviewer_to, completer: p.agent_id });
    }
    const inflightNow = chainInflightOf(ctxOfTask(rt2, task), chain.root_id, task.task_id);
    if (inflightNow.length >= DEFAULTS.chainMaxLinks) {
      throw new BusError("DELEGATION_LIMIT_EXCEEDED", `\u94FE\u5355\u4E0A\u9650\uFF1Aroot ${chain.root_id} \u5DF2\u6709 ${inflightNow.length} \u5F20\u5728\u98DE\u63A5\u7EED\u5355\uFF08\u4E0A\u9650 ${DEFAULTS.chainMaxLinks}\uFF09\u2014\u2014\u540C\u94FE\u63A5\u7EED\u5355\u8D85\u9650\u8BF4\u660E\u94FE\u5728\u7A7A\u8F6C\uFF0C\u8BF7\u5148\u6536\u655B\u65E2\u6709\u5355\u6216\u6025\u505C\uFF08cancel \u9996\u5355\u7EA7\u8054\u8BA4\u94FE\uFF09`, { field: "next", root_id: chain.root_id, inflight: inflightNow.length, limit: DEFAULTS.chainMaxLinks });
    }
    if (kind === "rework" && chain.round >= chain.max_rounds) {
      throw new BusError("VALIDATION_ERROR", "round \u5DF2\u6EE1\uFF08" + chain.round + "/" + chain.max_rounds + "\uFF09\uFF1A\u94FE\u4E0D\u518D\u63A5\u53D7\u8FD4\u5DE5\u5355\u5EFA\u5355\u3002\u672B\u68C0\u4ECD\u9700\u4FEE\u8BA2\u65F6**\u4E0D\u8981\u5E26 next**\uFF08\u6CD5\u5B9A\u8DEF\u5F84\uFF1A\u94FE\u7EC8\u5019\u88C1\uFF0C\u8F6C\u5FA1\u88C1\uFF09\u2014\u2014\u5E26 next \u4F1A\u88AB\u4E22\u5F03\u4E14\u4F60\u65E0\u4ECE\u5F97\u77E5", { field: "next", task_id: task.task_id, round: chain.round, max_rounds: chain.max_rounds });
    }
    return;
  }
  if (chain === void 0) return;
  if (!rt2.autoChain) return;
  if (args.verdict === "revise" && chain.round < chain.max_rounds) {
    throw new BusError("VALIDATION_ERROR", "\u672C\u5355\u662F\u590D\u6838\u5355\u4E14 round \u672A\u6EE1\uFF08" + chain.round + "/" + chain.max_rounds + "\uFF09\uFF1A\u5224 revise \u5FC5\u987B\u5E26 next:{kind:'rework'}\uFF0C\u5426\u5219\u94FE\u4F1A\u9759\u9ED8\u65AD\u5728\u300C\u9700\u4FEE\u8BA2\u300D\u2014\u2014\u94FE\u4E3B\u4EE5\u4E3A\u8FD8\u5728\u8DD1\u3002\u82E5\u786E\u8981\u7EC8\u6B62\u94FE\uFF0C\u8BF7\u6539 verdict \u4E3A reject\uFF08\u660E\u786E\u9A73\uFF09", { field: "next", task_id: task.task_id, verdict: args.verdict, round: chain.round, max_rounds: chain.max_rounds });
  }
  if (task.verdict_required !== true && args.verdict === void 0) {
    throw new BusError("VALIDATION_ERROR", "\u672C\u5355\u662F\u94FE\u5185\u975E\u88C1\u51B3\u5355\uFF1A\u5B8C\u6210\u540E\u5FC5\u987B\u5E26 next:{kind:'review'}\uFF08\u603B\u7EBF\u636E\u6B64\u5EFA\u590D\u6838\u5355\uFF09\uFF0C\u5426\u5219\u94FE\u4F1A\u65AD\u5728\u300C\u6D3B\u5E72\u5B8C\u4E86\u6CA1\u4EBA\u68C0\u300D\u3002\u82E5\u786E\u8981\u7EC8\u6B62\u94FE\uFF0C\u8BF7\u5148 bus_fail \u6216\u5728 summary \u8BF4\u660E\u540E\u8BF7\u94FE\u4E3B\u6025\u505C", { field: "next", task_id: task.task_id });
  }
}
var init_chain = __esm({
  "src/bus/chain.ts"() {
    "use strict";
    init_store();
    init_workspace();
    init_sensitive_gate();
    init_util();
  }
});

// src/bus/verdict.ts
import path22 from "node:path";
function hasVerdictHead(summary) {
  const t = summary.trim().replace(/^[【\[]/, "");
  return /^(准|需修订|驳|可准|须改|准奏|驳回)/.test(t);
}
function assembleReceipt(verdict, findings, summary, resultRef) {
  const c = countFindings(findings);
  const head = `\u3010${VERDICT_CN[verdict]}\u3011P0\xD7${c.P0} P1\xD7${c.P1} P2\xD7${c.P2}`;
  const firstLine = summary.split(/\r?\n/)[0]?.trim() ?? "";
  const tail = firstLine !== "" ? firstLine : path22.basename(String(resultRef).replace(/\\/g, "/"));
  return tail === "" ? head : `${head} ${tail}`;
}
function validateVerdictArgs(task, args) {
  const v = args.verdict;
  const fnd = args.findings;
  if (fnd !== void 0) {
    if (!Array.isArray(fnd)) throw new BusError("VALIDATION_ERROR", "findings \u5FC5\u987B\u662F\u6570\u7EC4", { field: "findings" });
    if (fnd.length > DEFAULTS.verdictFindingsMax) {
      throw new BusError("VALIDATION_ERROR", `findings \u6700\u591A ${DEFAULTS.verdictFindingsMax} \u6761\uFF08\u73B0 ${fnd.length} \u6761\uFF09\uFF1A\u8BF7\u628A\u540C\u7C7B\u5408\u5E76\uFF0C\u6216\u5728\u68C0\u5355\u6B63\u6587\u627F\u8F7D\u7EC6\u8282`, { field: "findings", got: fnd.length, max: DEFAULTS.verdictFindingsMax });
    }
    for (const [i, f] of fnd.entries()) {
      if (f === null || typeof f !== "object") throw new BusError("VALIDATION_ERROR", `findings[${i}] \u5FC5\u987B\u662F\u5BF9\u8C61 {level,text,ref?}`, { field: `findings[${i}]` });
      if (f.level !== "P0" && f.level !== "P1" && f.level !== "P2") {
        throw new BusError("VALIDATION_ERROR", `findings[${i}].level \u5FC5\u987B\u662F P0/P1/P2\uFF08\u73B0 ${String(f.level)}\uFF09`, { field: `findings[${i}].level`, got: f.level });
      }
      if (typeof f.text !== "string" || f.text.trim() === "") {
        throw new BusError("VALIDATION_ERROR", `findings[${i}].text \u4E0D\u80FD\u4E3A\u7A7A\u2014\u2014\u53D1\u73B0\u9879\u8981\u80FD\u88AB\u4E0B\u6E38\u76F4\u63A5\u6267\u884C`, { field: `findings[${i}].text` });
      }
      const chars = [...f.text].length;
      if (chars > DEFAULTS.verdictFindingTextMax) {
        throw new BusError("VALIDATION_ERROR", `findings[${i}].text \u6700\u591A ${DEFAULTS.verdictFindingTextMax} \u5B57\uFF08\u73B0 ${chars} \u5B57\uFF09\uFF1A\u7EC6\u8282\u5199\u8FDB\u68C0\u5355\u6B63\u6587\uFF0C\u6B64\u5904\u53EA\u7559\u53EF\u6267\u884C\u7684\u4E00\u53E5`, { field: `findings[${i}].text`, got: chars, max: DEFAULTS.verdictFindingTextMax });
      }
    }
  }
  if (v !== void 0 && v !== "pass" && v !== "revise" && v !== "reject") {
    throw new BusError("VALIDATION_ERROR", `verdict \u503C\u57DF\u5916\uFF1A\u300C${String(v)}\u300D\u2014\u2014\u53EA\u63A5\u53D7 pass\uFF08\u51C6\uFF09/revise\uFF08\u9700\u4FEE\u8BA2\uFF09/reject\uFF08\u9A73\uFF09`, { field: "verdict", got: v, allowed: ["pass", "revise", "reject"] });
  }
  if (task.verdict_required === true && v === void 0) {
    throw new BusError("VALIDATION_ERROR", `\u8BE5\u5355\u58F0\u660E\u4E86 verdict_required\uFF08\u987B\u4EA4\u88C1\u51B3\uFF09\uFF0C\u5B8C\u6210\u5FC5\u987B\u5E26 verdict\uFF1Apass\uFF08\u51C6\uFF09/revise\uFF08\u9700\u4FEE\u8BA2\uFF09/reject\uFF08\u9A73\uFF09\u3002\u82E5\u672C\u5355\u5176\u5B9E\u4E0D\u9700\u8981\u88C1\u51B3\uFF0C\u8BF4\u660E\u5EFA\u5355\u65F6\u8BEF\u7F6E\u4E86 verdict_required\u2014\u2014\u8BF7\u52FF\u5728\u6B64\u7A7A\u8F6C\uFF0C\u6539\u7531\u59D4\u6D3E\u65B9\u91CD\u6D3E\u6216\u53D6\u6D88\u540E\u91CD\u53D1\uFF1B\u82E5\u786E\u65E0\u5B9E\u8D28\u5BA1\u67E5\u53EF\u5E26 verdict: "pass" \u5E76\u5728 summary \u8BF4\u660E\u300C\u65E0\u5B9E\u8D28\u5BA1\u67E5\u300D\u6536\u5C3E`, { field: "verdict", task_id: task.task_id, verdict_required: true });
  }
  if (task.verdict_required !== true && v !== void 0) {
    throw new BusError("VALIDATION_ERROR", `\u8BE5\u5355\u672A\u58F0\u660E verdict_required\uFF0C\u4E0D\u63A5\u53D7 verdict\uFF08\u73B0\u300C${String(v)}\u300D\uFF09\u2014\u2014\u88C1\u51B3\u662F\u590D\u6838\u5355\u7684\u4E13\u5C5E\u6536\u636E\uFF0C\u666E\u901A\u5355\u5E26\u88C1\u51B3\u4F1A\u8BA9\u300C\u8C01\u88AB\u5BA1\u8FC7\u300D\u5931\u53BB\u5224\u636E\u3002\u82E5\u8FD9\u662F\u590D\u6838\u5355\uFF0C\u8BF7\u59D4\u6D3E\u65B9\u4EE5 bus_delegate(verdict_required: true) \u91CD\u6D3E`, { field: "verdict", task_id: task.task_id, verdict_required: false, got: v });
  }
  if (v === void 0) {
    if (fnd !== void 0 && fnd.length > 0) {
      throw new BusError("VALIDATION_ERROR", "findings \u4F9D\u9644\u4E8E verdict\uFF1A\u53EA\u5E26\u53D1\u73B0\u9879\u4E0D\u5E26\u88C1\u51B3\u8BCD\u4F1A\u88AB\u8BFB\u6210\u300C\u9644\u4E86\u51E0\u6761\u6279\u8BC4\u4F46\u6CA1\u5B9A\u8BBA\u300D\u3002\u8BF7\u540C\u65F6\u7ED9 verdict\uFF1B\u82E5\u53EA\u662F\u8865\u5145\u8BF4\u660E\uFF0C\u5199\u8FDB summary", { field: "findings", task_id: task.task_id });
    }
    return;
  }
  if (v !== "revise") {
    const c = countFindings(fnd);
    if (c.P0 + c.P1 > 0) {
      throw new BusError("VALIDATION_ERROR", `\u88C1\u51B3\u300C${VERDICT_CN[v]}\u300D\u5374\u6709 P0/P1 \u53D1\u73B0\u9879\uFF08P0\xD7${c.P0} P1\xD7${c.P1}\uFF09\u2014\u2014\u6709 P0/P1 \u5C31\u4E0D\u662F\u51C6\uFF0C\u8BF7\u6539 verdict: "revise"\uFF1B\u82E5\u8FD9\u4E9B\u5DF2\u4FEE\uFF0C\u5C31\u522B\u518D\u5217\u4E3A\u53D1\u73B0\u9879`, { field: "findings", task_id: task.task_id, verdict: v, P0: c.P0, P1: c.P1 });
    }
  }
  if (v === "revise" && (fnd === void 0 || fnd.length === 0)) {
    throw new BusError("VALIDATION_ERROR", '\u88C1\u51B3\u300C\u9700\u4FEE\u8BA2\u300D\u5FC5\u987B\u81F3\u5C11\u5E26 1 \u6761 findings\uFF08P0/P1/P2 \u7686\u53EF\uFF09\u2014\u2014\u96F6\u53D1\u73B0\u9879\u7684\u300C\u9700\u4FEE\u8BA2\u300D\u5BF9\u4E0B\u6E38\u65E0\u4FE1\u606F\u91CF\uFF0C\u8FD4\u5DE5\u65B9\u65E0\u4ECE\u4E0B\u624B\u3002\u82E5\u53EA\u662F\u5EFA\u8BAE\u4E0D\u5F71\u54CD\u9A8C\u6536\uFF0C\u8BF7\u6539 verdict: "pass" \u5E76\u628A\u5EFA\u8BAE\u5199\u8FDB summary', { field: "findings", task_id: task.task_id, verdict: v });
  }
}
var init_verdict = __esm({
  "src/bus/verdict.ts"() {
    "use strict";
    init_store();
    init_sensitive_gate();
    init_util();
    init_chain();
  }
});

// src/bus/wake-outbox.ts
import fs20 from "node:fs";
import path23 from "node:path";
import crypto4 from "node:crypto";
function outboxPath(wsRoot) {
  return path23.join(wsRoot, ".agent-bus", WAKE_OUTBOX_FILE);
}
function deliveryIdOf(taskId, targetAgent) {
  return `d-${taskId}-${crypto4.createHash("sha256").update(`${taskId}|${targetAgent}`).digest("hex").slice(0, 8)}`;
}
function appendOutbox(wsRoot, entry2) {
  appendJsonlLine(outboxPath(wsRoot), entry2);
}
function readOutbox(wsRoot) {
  const file = outboxPath(wsRoot);
  const problems = [];
  const entries = /* @__PURE__ */ new Map();
  if (!fs20.existsSync(file)) return { entries, problems };
  const res = readJsonl(file);
  if (res.truncatedTail) problems.push(`${WAKE_OUTBOX_FILE} \u672B\u5C3E\u622A\u65AD/\u4E2D\u9014\u635F\u574F\u884C\u5DF2\u8DF3\u8FC7\uFF08\u672A\u6E05\u7A7A\uFF09`);
  for (const row of res.rows) {
    if (row === null || typeof row !== "object") {
      problems.push("\u975E\u5BF9\u8C61\u884C\u5DF2\u8DF3\u8FC7");
      continue;
    }
    if (typeof row.delivery_id !== "string" || row.delivery_id === "") {
      problems.push("\u7F3A delivery_id \u7684\u884C\u5DF2\u8DF3\u8FC7");
      continue;
    }
    if (typeof row.task_id !== "string" || row.task_id === "") {
      problems.push(`delivery ${row.delivery_id} \u7F3A task_id \u5DF2\u8DF3\u8FC7`);
      continue;
    }
    if (typeof row.state !== "string") {
      problems.push(`delivery ${row.delivery_id} \u7F3A state \u5DF2\u8DF3\u8FC7`);
      continue;
    }
    entries.set(row.delivery_id, row);
  }
  return { entries, problems };
}
function ackOutboxForTask(wsRoot, taskId, nowIso) {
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
function dispositionOf(state, fact, nowMs) {
  if (state === "acked" || state === "dropped") return "keep";
  if (fact === void 0) {
    return state === "prepared" ? "drop" : "orphan";
  }
  if (TERMINAL_TASK_STATUS.has(fact.status)) return "ack_terminal";
  if (Number.isFinite(fact.createdMs) && nowMs - fact.createdMs > BACKFILL_WINDOW_MS) return "ack_stale";
  return "keep";
}
function reconcileOutbox(wsRoot, workspaceKey, ledgerFacts, nowIso, nowMs) {
  if (!Number.isFinite(nowMs)) throw new Error("reconcileOutbox: nowMs \u5FC5\u987B\u662F\u6709\u9650\u6570\u503C\uFF08\u56DE\u586B\u7A97\u5224\u636E\u57FA\u51C6\uFF0C\u7F3A\u7701\uFF1D\u7A97\u9759\u9ED8\u5931\u6548\uFF09");
  const { entries, problems } = readOutbox(wsRoot);
  const rebuilt = [];
  const dropped = [];
  const ackedTerminal = [];
  const skippedStale = [];
  const covered = /* @__PURE__ */ new Set();
  for (const e of entries.values()) {
    covered.add(e.task_id);
    const d = dispositionOf(e.state, ledgerFacts.get(e.task_id), nowMs);
    if (d === "keep") {
      if (e.state === "prepared") {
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
      problems.push(`\u6295\u9012 ${e.delivery_id}\uFF08task ${e.task_id}\uFF09\u5728\u53F0\u8D26\u67E5\u65E0\u6B64\u5355\uFF0C\u4FDD\u7559\u539F\u6001\u5F85\u4EBA\u5DE5\u6838`);
      continue;
    }
    appendOutbox(wsRoot, { ...e, state: "acked", ts: nowIso });
    if (d === "ack_terminal") ackedTerminal.push(e.task_id);
    else skippedStale.push(e.task_id);
  }
  for (const [taskId, fact] of ledgerFacts) {
    if (covered.has(taskId)) continue;
    const d = dispositionOf("pending", fact, nowMs);
    if (d === "ack_terminal") {
      ackedTerminal.push(taskId);
      continue;
    }
    if (d === "ack_stale") {
      skippedStale.push(taskId);
      continue;
    }
    if (d !== "keep") continue;
    appendOutbox(wsRoot, {
      delivery_id: deliveryIdOf(taskId, fact.targetAgent),
      task_id: taskId,
      target_agent: fact.targetAgent,
      workspace_key: workspaceKey,
      created_seq: fact.createdSeq,
      state: "pending",
      attempts: 0,
      next_retry_at: null,
      ts: nowIso
    });
    rebuilt.push(taskId);
  }
  return { rebuilt, dropped, ackedTerminal, skippedStale, problems };
}
function sweepOutboxTerminal(wsRoot, tasksById, nowIso, nowMs) {
  if (!Number.isFinite(nowMs)) throw new Error("sweepOutboxTerminal: nowMs \u5FC5\u987B\u662F\u6709\u9650\u6570\u503C");
  const { entries, problems } = readOutbox(wsRoot);
  const acked = [];
  for (const e of entries.values()) {
    if (e.state === "acked" || e.state === "dropped" || e.state === "prepared") continue;
    const t = tasksById.get(e.task_id);
    if (t === void 0) continue;
    if (dispositionOf(e.state, { status: t.status, targetAgent: e.target_agent, createdSeq: e.created_seq, createdMs: NaN }, nowMs) !== "ack_terminal") continue;
    appendOutbox(wsRoot, { ...e, state: "acked", ts: nowIso });
    acked.push(e.delivery_id);
  }
  return { acked, problems };
}
var WAKE_OUTBOX_FILE, TERMINAL_TASK_STATUS, BACKFILL_WINDOW_MS;
var init_wake_outbox = __esm({
  "src/bus/wake-outbox.ts"() {
    "use strict";
    init_store();
    WAKE_OUTBOX_FILE = "wake-outbox.jsonl";
    TERMINAL_TASK_STATUS = /* @__PURE__ */ new Set(["completed", "failed", "cancelled", "expired"]);
    BACKFILL_WINDOW_MS = 48 * 36e5;
  }
});

// src/bus/ops-task.ts
function wireOpsTask(deps) {
  const { rt, nowFn, ix, resolveAndObserve, buildSK, findTaskFor, checkLeaseForWrite, checkLeaseOwnerEpoch, checkLeaseSession, inferAsTagIfSingle } = deps;
  function opClaim(rt2, p, args, info) {
    if (args.lease_ms !== void 0 && (!Number.isInteger(args.lease_ms) || args.lease_ms <= 0 || args.lease_ms > 36e5)) {
      throw new BusError("VALIDATION_ERROR", `lease_ms \u5FC5\u987B\u4E3A\u6B63\u6574\u6570\u4E14 \u22643600000\uFF083600s \u5C01\u9876\uFF09\uFF1A${args.lease_ms}`, { field: "lease_ms", got: args.lease_ms });
    }
    const inferredWs = inferAsTagIfSingle(rt2, p, args);
    const wsForTag = args.workspace_root ?? inferredWs;
    const sessionTag = sessionTagOf(rt, p, args.as_tag, wsForTag);
    if (!args.task_id) throw new BusError("VALIDATION_ERROR", "\u7F3A\u5C11 task_id", { field: "task_id" });
    if (rt.strictSession && sessionTag === void 0) {
      const avail = availableTagsOf(rt, p, wsForTag);
      const hint = avail.length > 0 ? `\u4F60\u5F53\u524D\u53EF\u7528 tag\uFF1A${avail.join("\u3001")}` : "\u4F60\u5F53\u524D\u65E0\u4EFB\u4F55\u5F53\u503C tag\uFF08\u5148 bus_checkin \u70B9\u536F\u8BA4\u5E2D\uFF09";
      throw new BusError("UNKNOWN_SESSION", `\u4E25\u683C\u6A21\u5F0F\uFF08strict_session=on\uFF09\uFF1A\u8BA4\u9886\u4EFB\u52A1\u5FC5\u987B\u5E26\u5408\u6CD5 as_tag\uFF08\u5148 bus_checkin \u70B9\u536F\uFF0C\u518D\u4EE5 as_tag \u8BA4\u9886\uFF1B\u5DF2\u6301\u6709\u79DF\u7EA6\u7684\u4EFB\u52A1\u5141\u8BB8\u65E0 as_tag \u6536\u5C3E\uFF09\u3002${hint}`, { field: "as_tag", strict_session: true, available_tags: avail });
    }
    resolveAndObserve(p, args.workspace_root, info, args.client_cwd);
    const { ctx, task } = findTaskFor(p, args.task_id);
    const tagSource = sessionTagSourceOf(rt, p, args.as_tag, wsForTag);
    if (tagSource === "pool" && sessionTag !== void 0) {
      const boundPool = listPools(rt.home).find((pool) => pool.occupancy.some((o) => o.agent_id === p.agent_id && (o.seat === sessionTag || o.tag === sessionTag)));
      if (boundPool !== void 0 && normalizePoolWsKey(boundPool.workspace_key) !== ctx.key) {
        throw new BusError("UNKNOWN_SESSION", `\u6C60\u7ED1\u5B9A\uFF08t-0060 \xA7\u56DB\u4E59\u6848\uFF09\uFF1A\u6C60\u5E2D\u300C${sessionTag}\u300D\u5C5E ${boundPool.workspace_key}\uFF0C\u4E0D\u5F97\u8BA4\u9886 ${ctx.key} \u7684\u4EFB\u52A1\u2014\u2014\u6C60\u5E2D\u662F\u9879\u76EE\u7F16\u5236\u975E\u4EBA\u7684\u5C5E\u6027\uFF1B\u5148\u5728\u4EFB\u52A1\u6240\u5728\u9879\u76EE\u70B9\u672C\u9879\u76EE\u6C60\u5E2D\uFF08bus_checkin seat=\u6C60X workspace=\u4EFB\u52A1\u5DE5\u4F5C\u533A\u6839\uFF09`, { field: "as_tag", session_tag: sessionTag, pool_workspace: boundPool.workspace_key, task_workspace: ctx.key });
      }
    }
    const claimerSidForChain = sessionTag !== void 0 ? sessionOfTag(rt, sessionTag, ctx.key, p.agent_id) : null;
    const isChainLinkTask = task.chain !== void 0 && task.chain.root_id !== task.task_id;
    const chainExempt = isChainLinkTask && tagSource === "duty";
    const chainSidUnresolved = chainExempt && task.to_sid !== void 0 && (claimerSidForChain === null || claimerSidForChain === "");
    if (chainExempt && task.to_sid !== void 0 && claimerSidForChain !== null && claimerSidForChain !== "" && claimerSidForChain !== task.to_sid) {
      const sidInfo = sidRecordDutyPoolSids(rt, p.agent_id, ctx.key);
      throw new BusError("CLAIM_SESSION_MISMATCH", `\u94FE\u5355\u4F1A\u8BDD\u7ED1\u5B9A\uFF1A\u672C\u5355\u5B9A\u5411\u7ED9\u4F1A\u8BDD ${task.to_sid}\uFF0C\u4F60\u5F53\u524D\u4F1A\u8BDD\uFF08${claimerSidForChain}\uFF09\u4E0D\u662F\u76EE\u6807\u4F1A\u8BDD\u3002\u94FE\u5355\u53EA\u653E\u884C to_sid \u6240\u6307\u4F1A\u8BDD\u2014\u2014\u6362\u4F1A\u8BDD\u8BF7\u8BA9\u94FE\u4E3B\u4EE5 to=\u65B0\u4F1A\u8BDD session_id \u91CD\u6D3E\uFF0C\u6216\u7B49 to_sid \u65F6\u9650\u964D\u7EA7\uFF085 \u5206\u949F\u65E0\u4EBA\u8BA4\u9886\u81EA\u52A8\u91CD\u6295\uFF09${sidInfo !== void 0 ? `\u3002\u53E6\uFF1A\u4F60\u6709 duty/\u6C60\u53CC\u4EFD\u4F1A\u8BDD\u8BB0\u5F55\uFF08\u5B9E\u51B5\u89C1 sid_record_conflict \u5B57\u6BB5\uFF1B\u82E5\u8BB0\u5F55\u5DF2\u8FC7\u671F\uFF0C\u91CD\u65B0\u70B9\u536F\u5237\u9F50\u540E\u518D\u8BD5\uFF09` : ""}`, { task_id: task.task_id, to_sid: task.to_sid, claimer_sid: claimerSidForChain, ...sidInfo !== void 0 ? { sid_record_conflict: sidInfo } : {} });
    }
    if (tagSource === "duty" && task.review_tier === void 0 && task.cross_project !== true && !chainExempt) {
      throw new BusError("VALIDATION_ERROR", `\u9879\u76EE\u672C\u4F4D\u5236\uFF1A\u5BB0\u76F8\u5C42\u5F53\u503C\uFF08${sessionTag}\uFF09\u4E0D\u63A5\u9879\u76EE\u5185\u666E\u901A\u4EFB\u52A1\u2014\u2014\u9879\u76EE\u5185\u5DE5\u4F5C\u7531\u672C\u9879\u76EE\u73ED\u5B50\uFF08\u6C60\u5E2D\uFF09\u627F\u62C5\u3002\u8C41\u514D\u4E24\u901A\u9053\uFF1A\u2460\u590D\u6838\u5355\uFF08bus_delegate \u5E26 review_tier\uFF09\u2461\u8DE8\u9879\u76EE\u534F\u8C03\u5355\uFF08cross_project:true\uFF09\u2014\u2014\u590D\u6838\u662F\u5BB0\u76F8\u5C42\u5728\u9879\u76EE\u5185\u7684\u552F\u4E00\u5408\u6CD5\u5165\u573A\u5238\uFF08\u7AE0\u7A0B v1.8 \u9644\u5F55E \u5B9A\u6848\uFF0C\u672C\u8C41\u514D\u4E3A\u8BBE\u8BA1\u975E\u7F3A\u9677\uFF09\u3002\u9879\u76EE\u5185\u6267\u884C\u8BF7\u5148\u70B9\u672C\u9879\u76EE\u6C60\u5E2D\uFF1Abus_checkin(seat=\u6C60X, workspace=\u672C\u5DE5\u4F5C\u533A\u6839)\u3002`, { field: "as_tag", session_tag: sessionTag, task_id: task.task_id, review_tier: task.review_tier ?? null, cross_project: task.cross_project ?? false, source: tagSource });
    }
    if (isTerminal(task.status)) {
      throw new BusError("TASK_NOT_CLAIMABLE", `\u4EFB\u52A1\u5DF2\u7EC8\u6001\uFF08${task.status}\uFF09\uFF0C\u4E0D\u53EF\u8BA4\u9886`, { task_id: task.task_id, status: task.status });
    }
    if (task.delegatee !== void 0 && task.delegatee !== "" && task.delegatee !== p.agent_id && task.delegator !== p.agent_id && task.owner_history.length === 0) {
      throw new BusError("VALIDATION_ERROR", `\u8BE5\u4EFB\u52A1\u59D4\u6D3E\u7ED9 ${task.delegatee}\uFF0C\u4E0D\u662F\u4F60\u7684\uFF08fresh \u53D7\u6D3E\u5355\u4EC5\u53D7\u6D3E\u4EBA\u4E0E\u59D4\u6D3E\u65B9\u53EF\u8BA4\u9886\uFF1Blease \u8FC7\u671F/blocked \u8BA9\u51FA\u540E\u4EFB\u4F55\u4EBA\u53EF\u63A5\u624B\uFF1B\u63A5\u4ED6\u4EBA\u59D4\u6D3E\u5355\u8BF7\u7ECF\u59D4\u6D3E\u65B9\u6539\u6D3E\u6216\u53D6\u6D88\u91CD\u53D1\uFF09`, { field: "task_id", task_id: task.task_id, delegatee: task.delegatee, delegator: task.delegator });
    }
    if (task.to_sid !== void 0 && sessionTag !== void 0) {
      const claimerSid = sessionOfTag(rt, sessionTag, ctx.key, p.agent_id);
      if (claimerSid && claimerSid !== task.to_sid) {
        const sidInfo = sidRecordDutyPoolSids(rt, p.agent_id, ctx.key);
        throw new BusError("CLAIM_SESSION_MISMATCH", `\u8BE5\u5355\u662F\u4F1A\u8BDD\u7EA7\u76F4\u8FBE\u5355\uFF08to_sid=${task.to_sid}\uFF09\uFF0C\u4F60\u5F53\u524D\u4F1A\u8BDD\uFF08${claimerSid}\uFF09\u4E0D\u662F\u76EE\u6807\u4F1A\u8BDD\u2014\u2014\u88C5\u673A\u7EA7 agent_id \u76F8\u540C\u4E0D\u4EE3\u8868\u4F1A\u8BDD\u76F8\u540C\uFF1B\u76EE\u6807\u4F1A\u8BDD\u5DF2\u5F03\u7528\u65F6\u7531\u59D4\u6D3E\u65B9 bus_cancel \u540E\u4EE5 to=\u65B0\u4F1A\u8BDD session_id \u91CD\u6D3E${sidInfo !== void 0 ? `\u3002\u53E6\uFF1A\u4F60\u6709 duty/\u6C60\u53CC\u4EFD\u4F1A\u8BDD\u8BB0\u5F55\uFF08\u5B9E\u51B5\u89C1 sid_record_conflict \u5B57\u6BB5\uFF1B\u4E24\u5E2D\u5404\u7528\u5404\u7684\u4F1A\u8BDD\u5C5E\u6B63\u5E38\uFF0C\u672C\u63D0\u793A\u53EA\u5728\u4F60\u786E\u8BA4\u53EA\u7528\u4E00\u4E2A\u4F1A\u8BDD\u65F6\u6709\u610F\u4E49\u2014\u2014\u82E5 duty \u8BB0\u5F55\u5DF2\u8FC7\u671F\uFF0C\u91CD\u65B0\u70B9\u536F\u5237\u9F50\u540E\u518D\u8BD5\uFF09` : ""}`, { task_id: task.task_id, to_sid: task.to_sid, claimer_sid: claimerSid, ...sidInfo !== void 0 ? { sid_record_conflict: sidInfo } : {} });
      }
    }
    let sessionTargetWarning;
    if (task.to_session !== void 0 && sessionTag !== void 0 && sessionTag !== task.to_session) {
      sessionTargetWarning = { target_session: task.to_session, claimer_session: sessionTag };
    }
    if (task.status !== "ready" && task.status !== "blocked") {
      throw new BusError("TASK_NOT_CLAIMABLE", `\u4EFB\u52A1\u5F53\u524D\u4E0D\u53EF\u8BA4\u9886\uFF08status=${task.status}${task.lease_owner ? `\uFF0Cholder=${task.lease_owner}` : ""}\uFF1Blease \u8FC7\u671F/blocked \u8BA9\u51FA\u540E\u5373\u53EF\u63A5\u624B\uFF09`, {
        task_id: task.task_id,
        status: task.status,
        holder: task.lease_owner ?? null
      });
    }
    const prev = task.status;
    if (task.owner_history.length > 0 && !task.owner_history.includes(p.agent_id) && !imperialApprovalOf(task.intent)) {
      const hit = sensitiveHitOf(task.intent);
      if (hit !== void 0) {
        const isChain = task.chain !== void 0 && task.chain.root_id !== task.task_id;
        throw new BusError("SENSITIVE_GATE", `\u654F\u611F\u95E8\uFF08\u63A5\u7BA1\u515C\u5E95\uFF09\uFF1A\u672C\u5355\u4E3A\u5B58\u91CF\u5355\uFF08\u5EFA\u5355\u95F8\u4E0A\u7EBF\u524D\u5EFA\uFF09\uFF0Cintent \u547D\u4E2D\u654F\u611F\u95E8\u6A21\u5F0F\u300C${hit}\u300D\u4E14\u672C\u6B21\u4E3A\u4ED6\u4EBA\u63A5\u7BA1\u2014\u2014\u7167\u8D70\u654F\u611F\u95E8\uFF08\u9632\u7ED5\u5BA1\u8BAE\u5C42\u91CD\u653E\u4E0D\u53EF\u9006\u526F\u4F5C\u7528\uFF09\u3002\u552F\u4E00\u51FA\u53E3\uFF1A\u59D4\u6D3E\u65B9/\u94FE\u4E3B bus_cancel \u540E\u91CD\u6D3E\u5E76\u5728 intent \u5E26 [\u5FA1\u6279:\u5DF2\u51C6 <yyyy-MM-dd>]\uFF08${isChain ? "\u94FE\u5355 intent \u673A\u5668\u62FC\u88C5\u4E0D\u53EF\u4E8B\u540E\u52A0\u6807\u8BB0\uFF0C\u987B\u94FE\u4E3B\u64A4\u94FE\u4EBA\u5DE5\u91CD\u6D3E" : "\u666E\u901A\u5355\u91CD\u62A5\u5373"}\uFF09\uFF0C\u6216\u8F6C\u5FA1\u88C1\u594F\u8BF7\u5E38\u653F`, { task_id: task.task_id, hit, gate: "sensitive-takeover" });
      }
    }
    task.status = "claimed";
    task.lease_owner = p.agent_id;
    task.lease_ms = args.lease_ms ?? DEFAULTS.leaseTtlMs;
    task.lease_expires = nowFn() + task.lease_ms;
    task.lease_epoch += 1;
    task.holder_session = sessionTag;
    if (sessionTag !== void 0) {
      const claimSid = sessionOfTag(rt, sessionTag, ctx.key, p.agent_id);
      if (claimSid) task.holder_sid = claimSid;
      else task.holder_sid = void 0;
    } else task.holder_sid = void 0;
    delete task.nudge_clock_at;
    if (!task.owner_history.includes(p.agent_id)) task.owner_history.push(p.agent_id);
    task.last_activity_ms = nowFn();
    ix().emit(ctx, {
      kind: "task.claimed",
      agent_id: p.agent_id,
      ide: p.ide,
      model: info?.model,
      run_id: info?.run_id,
      task_id: task.task_id,
      ...sessionTag !== void 0 ? { session_tag: sessionTag } : {},
      // P-s3-a：认领事件随行操作会话真据（同 opDelegate 反查模式；未解析不写）
      ...sessionTag !== void 0 ? (() => {
        const sid = sessionOfTag(rt, sessionTag, ctx.key, p.agent_id);
        return sid ? { session_id: sid } : {};
      })() : {},
      payload: { epoch: task.lease_epoch, lease_expires_ms: task.lease_expires, prev_status: prev, lease_ms: task.lease_ms, ...chainExempt ? { chain_exempt: true } : {}, ...chainSidUnresolved ? { claimer_sid_unresolved: true } : {}, ...sessionTargetWarning !== void 0 ? { session_target_mismatch: true } : {} }
    });
    if (rt.wakeOutboxEnabled) ackOutboxForTask(ctx.root, task.task_id, rt.isoNow());
    const artifacts = task.artifacts.map((a) => ({ ...a }));
    return {
      ok: true,
      task_id: task.task_id,
      task: toPublicTask(task, rt),
      artifacts,
      last_artifact: artifacts.at(-1) ?? null,
      state_digest: buildSK(p, [ctx.key]),
      ...sessionTargetWarning !== void 0 ? { session_target_warning: sessionTargetWarning } : {}
    };
  }
  function opProgress(rt2, p, args, info) {
    const inferredWs = inferAsTagIfSingle(rt2, p, args);
    const wsForTag = args.workspace_root ?? inferredWs;
    const sessionTag = sessionTagOf(rt, p, args.as_tag, wsForTag);
    if (!args.task_id) throw new BusError("VALIDATION_ERROR", "\u7F3A\u5C11 task_id", { field: "task_id" });
    const { ctx, task } = (() => {
      resolveAndObserve(p, args.workspace_root, info, args.client_cwd);
      return findTaskFor(p, args.task_id);
    })();
    checkLeaseForWrite(task, p);
    checkLeaseSession(task, sessionTag, ctx.key, p.agent_id);
    const nowMs = nowFn();
    if (args.status === "blocked") {
      const prevOwner = task.lease_owner ?? "";
      task.status = "blocked";
      task.lease_owner = void 0;
      task.lease_expires = void 0;
      task.active_files = [];
      task.last_activity_ms = nowMs;
      task.nudge_clock_at = nowMs;
      ix().emit(ctx, {
        kind: "task.blocked",
        agent_id: p.agent_id,
        ide: p.ide,
        task_id: task.task_id,
        ...sessionTag !== void 0 ? { session_tag: sessionTag } : {},
        ...sessionTag !== void 0 ? (() => {
          const sid = sessionOfTag(rt, sessionTag, ctx.key, p.agent_id);
          return sid ? { session_id: sid } : {};
        })() : {},
        payload: { lease_owner_before: prevOwner }
      });
      return { ok: true, task_id: task.task_id, status: "blocked", state_digest: buildSK(p, [ctx.key]) };
    }
    if (args.artifact_ref !== void 0) {
      const guardedArtifact = guardClientPath("artifact_ref", args.artifact_ref, ctx.root, {
        mode: rt.pathGuardMode,
        allow: rt.pathGuardAllow,
        warn: (msg) => rt.reconcileWarnings.push(msg)
      });
      const n = (task.artifacts.at(-1)?.n ?? 0) + 1;
      const entry2 = { n, kind: "artifact", path: toForwardSlash(guardedArtifact) };
      task.artifacts.push(entry2);
    }
    if (task.status === "claimed") task.status = "working";
    task.lease_expires = nowMs + (task.lease_ms ?? DEFAULTS.leaseTtlMs);
    if (sessionTag !== void 0) task.holder_session = sessionTag;
    if (sessionTag !== void 0) {
      const pSid = sessionOfTag(rt, sessionTag, ctx.key, p.agent_id);
      if (pSid) task.holder_sid = pSid;
    }
    task.last_activity_ms = nowMs;
    if (args.files_touched) {
      for (const f of args.files_touched) {
        if (!task.active_files.includes(f)) task.active_files.push(f);
      }
    }
    ix().emit(ctx, {
      kind: "task.progress",
      agent_id: p.agent_id,
      ide: p.ide,
      model: info?.model,
      run_id: info?.run_id,
      task_id: task.task_id,
      ...sessionTag !== void 0 ? { session_tag: sessionTag } : {},
      // P-s3-a：进度事件随行操作会话真据（审计面可答「出自哪个会话」——t-0142 四角色并占形态）
      ...sessionTag !== void 0 ? (() => {
        const sid = sessionOfTag(rt, sessionTag, ctx.key, p.agent_id);
        return sid ? { session_id: sid } : {};
      })() : {},
      payload: {
        ...args.summary !== void 0 ? { summary: args.summary } : {},
        ...args.artifact_ref !== void 0 ? { artifact: { n: task.artifacts.at(-1).n, kind: "artifact", path: toForwardSlash(args.artifact_ref) } } : {},
        ...args.files_touched ? { files_added: args.files_touched } : {},
        status_after: task.status,
        lease_expires_ms: task.lease_expires,
        lease_ms: task.lease_ms
        // 租约 B（左相 t-0132 R1）：progress payload 也带——跨段重启后 claim 事件不可读时，重放恢复的最后来源
      }
    });
    return {
      ok: true,
      task_id: task.task_id,
      status: task.status,
      lease_expires: new Date(task.lease_expires).toISOString(),
      state_digest: buildSK(p, [ctx.key])
    };
  }
  function opComplete(rt2, p, args, info) {
    const inferredWs = inferAsTagIfSingle(rt2, p, args);
    const wsForTag = args.workspace_root ?? inferredWs;
    const sessionTag = sessionTagOf(rt, p, args.as_tag, wsForTag);
    if (!args.task_id) throw new BusError("VALIDATION_ERROR", "\u7F3A\u5C11 task_id", { field: "task_id" });
    if (!args.result_ref) throw new BusError("VALIDATION_ERROR", "\u7F3A\u5C11 result_ref", { field: "result_ref" });
    const { ctx, task } = (() => {
      resolveAndObserve(p, args.workspace_root, info, args.client_cwd);
      return findTaskFor(p, args.task_id);
    })();
    checkLeaseOwnerEpoch(task, p);
    checkLeaseSession(task, sessionTag, ctx.key, p.agent_id);
    const guardedResultRef = guardClientPath("result_ref", args.result_ref, ctx.root, {
      mode: rt.pathGuardMode,
      allow: rt.pathGuardAllow,
      warn: (msg) => rt.reconcileWarnings.push(msg)
    });
    validateVerdictArgs(task, args);
    validateCompleteChainArgs(rt, task, args, p);
    const receiptSummary = (() => {
      if (args.verdict === void 0) return args.summary;
      const raw = args.summary ?? "";
      if (hasVerdictHead(raw)) return raw;
      return assembleReceipt(args.verdict, args.findings, raw, guardedResultRef);
    })();
    task.status = "completed";
    task.result_ref = toForwardSlash(guardedResultRef);
    task.lease_owner = void 0;
    task.lease_expires = void 0;
    task.active_files = [];
    task.last_activity_ms = nowFn();
    const nextLink = ix().finishTerminal(
      ctx,
      task,
      "completed",
      { result_ref: task.result_ref, ...receiptSummary !== void 0 ? { summary: receiptSummary } : {}, ...args.verdict !== void 0 ? { verdict: args.verdict } : {}, ...args.findings !== void 0 ? { findings: args.findings } : {}, ...args.next !== void 0 ? { chain_next: args.next } : {} },
      p,
      sessionTag,
      // 批 1（v4 §3.3／⑲）：接续声明随终态一并下传——finishTerminal 在**台账落账之后**代建接续单
      args.next !== void 0 ? { kind: args.next.kind, ...args.next.kind === "rework" && args.next.intent !== void 0 ? { intent: args.next.intent } : {}, ...args.findings !== void 0 ? { findings: args.findings } : {} } : void 0
    );
    return {
      ok: true,
      task_id: task.task_id,
      terminal: "completed",
      ...nextLink ? { next_task: { task_id: nextLink.task_id, kind: args.next.kind, to: nextLink.delegatee } } : {},
      state_digest: buildSK(p, [ctx.key])
    };
  }
  function opFail(rt2, p, args, info) {
    void rt2;
    const sessionTag = sessionTagOf(rt, p, args.as_tag, args.workspace_root);
    if (!args.task_id) throw new BusError("VALIDATION_ERROR", "\u7F3A\u5C11 task_id", { field: "task_id" });
    if (!args.reason) throw new BusError("VALIDATION_ERROR", "\u7F3A\u5C11 reason", { field: "reason" });
    const { ctx, task } = (() => {
      resolveAndObserve(p, args.workspace_root, info, args.client_cwd);
      return findTaskFor(p, args.task_id);
    })();
    checkLeaseOwnerEpoch(task, p);
    checkLeaseSession(task, sessionTag, ctx.key, p.agent_id);
    task.status = "failed";
    task.lease_owner = void 0;
    task.lease_expires = void 0;
    task.active_files = [];
    task.last_activity_ms = nowFn();
    ix().finishTerminal(ctx, task, "failed", { reason: args.reason }, p, sessionTag);
    return { ok: true, task_id: task.task_id, terminal: "failed", state_digest: buildSK(p, [ctx.key]) };
  }
  function opCancel(rt2, p, args, info) {
    void rt2;
    const sessionTag = sessionTagOf(rt, p, args.as_tag, args.workspace_root);
    if (!args.task_id) throw new BusError("VALIDATION_ERROR", "\u7F3A\u5C11 task_id", { field: "task_id" });
    resolveAndObserve(p, args.workspace_root, info);
    const { ctx, task } = findTaskFor(p, args.task_id);
    if (task.delegator !== p.agent_id) {
      throw new BusError("NOT_DELEGATOR", `\u4EC5 delegator \u53EF\u53D6\u6D88\uFF08\u5F53\u524D delegator=${task.delegator}\uFF09`, { task_id: task.task_id, delegator: task.delegator });
    }
    if (task.lease_owner === p.agent_id) {
      checkLeaseSession(task, sessionTag, ctx.key, p.agent_id);
    }
    const cancelRootId = task.chain?.root_id;
    if (cancelRootId !== void 0) {
      for (let i = rt.reconcileWarnings.length - 1; i >= 0; i--) {
        const parsed = parseChainGateLine(rt.reconcileWarnings[i]);
        if (parsed === null) continue;
        const src = ctx.tasks.get(parsed.sourceId);
        if (src !== void 0 && src.chain?.root_id === cancelRootId) rt.reconcileWarnings.splice(i, 1);
      }
    }
    if (isTerminal(task.status)) {
      if (task.chain !== void 0) {
        const cascaded = [];
        for (const t of chainInflightOf(ctx, task.chain.root_id, task.task_id)) {
          t.status = "cancelled";
          t.lease_owner = void 0;
          t.lease_expires = void 0;
          t.active_files = [];
          t.last_activity_ms = nowFn();
          ix().finishTerminal(ctx, t, "cancelled", { ...args.reason !== void 0 ? { reason: args.reason } : {}, cascaded_from: task.task_id, chain_root: task.chain.root_id }, p, sessionTag);
          cascaded.push(t.task_id);
        }
        return { ok: true, task_id: task.task_id, cancelled: cascaded, already_cancelled: true, terminal: task.status, state_digest: buildSK(p, [ctx.key]) };
      }
      return { ok: true, task_id: task.task_id, cancelled: [], already_cancelled: true, terminal: task.status, state_digest: buildSK(p, [ctx.key]) };
    }
    const cancelled = [];
    const queue = [task];
    while (queue.length > 0) {
      const cur = queue.shift();
      cur.status = "cancelled";
      cur.lease_owner = void 0;
      cur.lease_expires = void 0;
      cur.active_files = [];
      cur.last_activity_ms = nowFn();
      ix().finishTerminal(ctx, cur, "cancelled", { ...args.reason !== void 0 ? { reason: args.reason } : {}, ...cur !== task ? { cascaded_from: task.task_id } : {} }, p, sessionTag);
      cancelled.push(cur.task_id);
      for (const t of ctx.tasks.values()) {
        if (t.parent_id === cur.task_id && !isTerminal(t.status) && t.nudge !== true) queue.push(t);
      }
      if (cur.chain !== void 0) {
        for (const t of chainInflightOf(ctx, cur.chain.root_id, cur.task_id)) {
          if (!queue.includes(t)) queue.push(t);
        }
      }
    }
    return { ok: true, task_id: task.task_id, cancelled, already_cancelled: false, state_digest: buildSK(p, [ctx.key]) };
  }
  return { opClaim, opProgress, opComplete, opFail, opCancel };
}
var init_ops_task = __esm({
  "src/bus/ops-task.ts"() {
    "use strict";
    init_errors();
    init_store();
    init_pool();
    init_sensitive_gate();
    init_verdict();
    init_util();
    init_path_guard();
    init_wake_outbox();
    init_duty();
    init_gates();
    init_chain();
  }
});

// src/bus/ops-delegate.ts
function normalizeDelegatePreset(args) {
  const preset = args.preset;
  if (preset === void 0) return args;
  if (preset === "simple") {
    if (args.review_tier !== void 0 || args.verdict_required !== void 0 || args.auto_next !== void 0 || args.reviewer !== void 0) {
      throw new BusError("VALIDATION_ERROR", "preset=simple \u4E0E\u9AD8\u7EA7\u590D\u6838/\u94FE\u5B57\u6BB5\u51B2\u7A81\uFF1B\u9700\u8981\u590D\u6838\u8BF7\u7528 preset=review", { field: "preset" });
    }
    return args;
  }
  if (preset === "review") {
    if (args.auto_next !== void 0 || args.reviewer !== void 0) throw new BusError("VALIDATION_ERROR", "preset=review \u4E0D\u5F00\u81EA\u4E3B\u94FE\uFF1B\u5F00\u94FE\u8BF7\u7528 preset=chain", { field: "preset" });
    if (args.review_tier === void 0) throw new BusError("VALIDATION_ERROR", "preset=review \u5FC5\u987B\u663E\u5F0F\u5E26 review_tier\uFF08to \u5373\u590D\u6838\u65B9\uFF09", { field: "review_tier" });
    if (args.verdict_required === false) throw new BusError("VALIDATION_ERROR", "preset=review \u5FC5\u987B\u7F6E verdict_required:true", { field: "verdict_required" });
    return { ...args, verdict_required: true };
  }
  if (preset === "chain") {
    if (args.auto_next === false) throw new BusError("VALIDATION_ERROR", "preset=chain \u4E0E auto_next:false \u51B2\u7A81", { field: "auto_next" });
    if (args.review_tier === void 0 || args.reviewer === void 0) throw new BusError("VALIDATION_ERROR", "preset=chain \u5FC5\u987B\u663E\u5F0F\u5E26 review_tier \u4E0E reviewer", { field: "preset" });
    if (args.verdict_required === false) throw new BusError("VALIDATION_ERROR", "preset=chain \u5FC5\u987B\u7F6E verdict_required:true", { field: "verdict_required" });
    return { ...args, auto_next: true, verdict_required: true };
  }
  throw new BusError("VALIDATION_ERROR", `\u672A\u77E5 preset\uFF1A${String(preset)}`, { field: "preset" });
}
function wireOpsDelegate(deps) {
  const { rt, nowFn, ix, resolveAndObserve, buildSK, emit, inferAsTagIfSingle } = deps;
  function sidOfTag(tag, wsKey) {
    if (tag === void 0) return null;
    return sessionOfTag(rt, tag, wsKey);
  }
  function spawnChainLink(ctx, source, next, agent, sessionTag) {
    const chain0 = source.chain;
    if (chain0 === void 0) return null;
    if (!rt.autoChain) {
      throw new BusError("VALIDATION_ERROR", "\u81EA\u4E3B\u94FE\u603B\u95F8\u5DF2\u5173\uFF08config.json auto_chain:false\uFF09\uFF1A\u603B\u7EBF\u4E0D\u4EE3\u5EFA\u63A5\u7EED\u5355\u3002\u8981\u7EED\u94FE\u8BF7\u4EBA\u5DE5 bus_delegate \u6D3E\u4E0B\u4E00\u5355\uFF1B\u8981\u5F00\u95F8\u8BF7\u5220\u8BE5\u952E\u540E bus restart", { auto_chain: false });
    }
    const dup = existingLinkOf(ctx, source.task_id);
    if (dup !== null) return dup;
    const inflight = chainInflightOf(ctx, chain0.root_id, source.task_id);
    if (inflight.length >= DEFAULTS.chainMaxLinks) {
      throw new BusError("DELEGATION_LIMIT_EXCEEDED", "\u94FE\u5355\u4E0A\u9650\uFF1Aroot " + chain0.root_id + " \u5DF2\u6709 " + inflight.length + " \u5F20\u5728\u98DE\u63A5\u7EED\u5355\uFF08\u4E0A\u9650 " + DEFAULTS.chainMaxLinks + "\uFF09\u2014\u2014\u540C\u94FE\u63A5\u7EED\u5355\u8D85\u9650\u8BF4\u660E\u94FE\u5728\u7A7A\u8F6C\uFF0C\u8BF7\u5148\u6536\u655B\u65E2\u6709\u5355\u6216\u6025\u505C\uFF08cancel \u9996\u5355\u7EA7\u8054\u8BA4\u94FE\uFF09", { root_id: chain0.root_id, inflight: inflight.length, limit: DEFAULTS.chainMaxLinks });
    }
    const isReview = next.kind === "review";
    const round = isReview ? chain0.round : chain0.round + 1;
    if (!isReview && round > chain0.max_rounds) return null;
    let targetAgent = chain0.reviewer_to;
    let targetSid;
    if (isReview) {
      targetAgent = chain0.reviewer_to;
      targetSid = void 0;
    } else {
      const viaSid = source.chain_via?.by_sid;
      const viaAgent = source.chain_via?.by;
      if (viaSid !== void 0 && viaSid !== "") {
        targetSid = viaSid;
        targetAgent = viaAgent ?? chain0.reviewer_to;
      } else if (chain0.owner_sid !== void 0 && chain0.owner_sid !== "") {
        targetSid = chain0.owner_sid;
        targetAgent = source.delegator !== "" ? source.delegator : chain0.reviewer_to;
      } else {
        targetSid = void 0;
        targetAgent = viaAgent ?? (source.delegator !== "" ? source.delegator : chain0.reviewer_to);
      }
    }
    const depth = source.depth;
    const chain = { ...chain0, round, stage: 0 };
    const bySid = sidOfTag(sessionTag, ctx.key);
    const chainVia = { from: source.task_id, by: agent.agent_id, ...bySid !== null ? { by_sid: bySid } : {} };
    const findings = next.kind === "rework" ? next.findings ?? [] : void 0;
    const intent = assembleChainIntent({ kind: next.kind, source, chain, ...findings !== void 0 ? { findings } : {}, ...next.intent !== void 0 ? { reworkIntent: next.intent } : {} });
    const chainGateHit = sensitiveGateHitOf(intent, source.intent);
    if (chainGateHit !== void 0) {
      pushAggregateWarning(rt, chainGateTagOf(ctx.key, source.task_id, next.kind), /拦截 (\d+) 次/, (n) => `\u7B2C ${n} \u6B21\u62E6\u622A\uFF08\u547D\u4E2D\u300C${chainGateHit}\u300D\uFF09\u2014\u2014\u603B\u7EBF\u4E0D\u4EE3\u5EFA\uFF0C\u94FE\u4E3B bus_cancel \u540E\u4EBA\u5DE5\u91CD\u6D3E\u5E76\u5E26 [\u5FA1\u6279:\u5DF2\u51C6 <yyyy-MM-dd>]`);
      return null;
    }
    let taskId = rt.seq.nextTaskId();
    while (ctx.tasks.has(taskId)) taskId = rt.seq.nextTaskId();
    const task = {
      task_id: taskId,
      workspace_root: ctx.root,
      parent_id: source.task_id,
      depth,
      status: "ready",
      intent,
      ...source.context_ref !== void 0 ? { context_ref: source.context_ref } : {},
      // 验收判据接续单落 task 面（v1.12 复审 t-0406 P2-3 吸收）：链判据继承自链配置——此前仅
      // 机器编入 intent（chain.ts），Task 顶层无键＝受方投影看不见；与 opDelegate「两处同批落」
      // 同纪律（Task 字面量＋emit payload＋重放恢复三面，重放面已由 t-0406 前修复覆盖）。
      ...chain0.acceptance !== void 0 && chain0.acceptance.length > 0 ? { acceptance: chain0.acceptance.slice() } : {},
      delegator: chain0.owner_agent,
      delegatee: targetAgent,
      ...targetSid !== void 0 ? { to_sid: targetSid } : {},
      lease_epoch: 0,
      active_files: [],
      ttl: DEFAULTS.taskIdleTtlMs,
      created_at: rt.isoNow(),
      last_activity_ms: nowFn(),
      // 修红单 t-0205（P2-3）：链单 live 建单计时基——总线代建（spawnChainLink）与 opDelegate 一样
      // 必须带 nudge_clock_at（探针实证：缺此键 live 链单 ①c 回落 last_activity_ms 被 ①b 刷，
      // P2-3 修复对链单不生效）。emit 同步触发 applyEvent 重建面已写 ev.ts，两源同值。
      nudge_clock_at: nowFn(),
      owner_history: [],
      artifacts: [],
      ...isReview ? { verdict_required: true } : {},
      // t-0321 左相 P2-3：链复核单继承首单 reviewer.tier——总线代建的复核单原是「复核类措辞＋
      // 无标记＋无字段」（双向闸与软提醒两头沉默的第 48 张）；入场券语义在链面靠 chainExempt
      // 豁免不受影响，此处补字段使检级可查、软提醒面口径归一。
      ...isReview && chain0.reviewer_tier !== void 0 ? { review_tier: chain0.reviewer_tier } : {},
      chain,
      chain_via: chainVia,
      schema_version: SCHEMA_VERSION
    };
    ctx.tasks.set(taskId, task);
    if (!isReview) {
      const freeText = [
        ...next.intent !== void 0 && next.intent.trim() !== "" ? [next.intent] : [],
        ...(findings ?? []).map((f) => f.text)
      ].join("\n");
      if (freeText.trim() !== "") nudgeReviewTierTagWarning(rt, ctx, task, freeText);
    } else if (chain0.reviewer_tier === void 0) {
      nudgeReviewTierTagWarning(rt, ctx, task);
    }
    emit(ctx, {
      kind: "task.created",
      agent_id: "system",
      task_id: taskId,
      ...chain0.owner_tag !== void 0 ? { session_tag: chain0.owner_tag } : {},
      ...chain0.owner_sid !== void 0 ? { session_id: chain0.owner_sid } : {},
      chain_owner: task.delegator,
      chain_via: chainVia,
      chain,
      payload: {
        intent,
        ...chain0.acceptance !== void 0 && chain0.acceptance.length > 0 ? { acceptance: chain0.acceptance.slice() } : {},
        to: targetAgent,
        ...targetSid !== void 0 ? { to_sid: targetSid } : {},
        ttl_ms: DEFAULTS.taskIdleTtlMs,
        depth,
        parent_id: source.task_id,
        ...isReview ? { verdict_required: true } : {},
        // t-0321 P2-3 配套：emit payload 同步带 review_tier——emit 同步触发 applyEvent 重建面
        // （3484 行投影已支持），漏带＝task 在 set 后立刻被无字段版覆盖（P3-b/c 同款纪律）。
        ...isReview && chain0.reviewer_tier !== void 0 ? { review_tier: chain0.reviewer_tier } : {},
        chain_root: chain0.root_id,
        chain_round: round,
        chain_via_from: source.task_id,
        chain_owner: task.delegator
      }
    });
    return task;
  }
  function opDelegate(rt2, p, args, info) {
    void rt2;
    args = normalizeDelegatePreset(args);
    const inferredWs = inferAsTagIfSingle(rt2, p, args);
    const sessionTag = sessionTagOf(rt, p, args.as_tag, args.workspace_root ?? inferredWs);
    if (!args.to || typeof args.to !== "string") throw new BusError("VALIDATION_ERROR", "\u7F3A\u5C11 to", { field: "to" });
    if (args.to === p.agent_id) throw new BusError("VALIDATION_ERROR", "to \u4E0D\u80FD\u662F\u81EA\u5DF1\uFF08to=self\uFF09", { field: "to", got: args.to });
    let target = rt.principals.principals.find((x) => x.agent_id === args.to);
    if (!target) {
      const byName = rt.principals.issued.filter((x) => x.name === args.to);
      if (byName.length > 1) {
        const known = rt.principals.principals.map((x) => x.agent_id).sort();
        throw new BusError("UNKNOWN_AGENT", `name \u6B67\u4E49\uFF0C\u8BF7\u7528 agent_id\uFF1A${args.to}`, { to: args.to, known_agents: known });
      }
      if (byName.length === 1) target = rt.principals.principals.find((x) => x.agent_id === byName[0].agent_id);
    }
    let targetSid;
    if (!target && /^(sess_|session[-_])[A-Za-z0-9._-]+$/.test(args.to)) {
      const hits = [];
      for (const e of rt.duty.duty) if (String(e.session_id ?? "") === args.to && e.agent_id) hits.push(e.agent_id);
      for (const pool of listPools(rt.home)) {
        for (const o of pool.occupancy) if (String(o.session_id ?? "") === args.to && o.agent_id) hits.push(o.agent_id);
      }
      const distinct = [...new Set(hits)];
      if (distinct.length > 1) {
        throw new BusError("UNKNOWN_AGENT", `session_id \u547D\u4E2D\u591A\u4E2A agent\uFF1A${args.to}\u2014\u2014\u8BF7\u6539\u7528 agent_id`, { to: args.to, known_agents: distinct.sort() });
      }
      if (distinct.length === 1) {
        target = rt.principals.principals.find((x) => x.agent_id === distinct[0]);
        targetSid = args.to;
      }
    }
    if (!target) {
      const known = rt.principals.principals.map((x) => x.agent_id).sort();
      throw new BusError("UNKNOWN_AGENT", `\u76EE\u6807 agent \u4E0D\u5B58\u5728\uFF1A${args.to}\uFF08bus_seats \u53EF\u67E5\u5728\u7F16\u540D\u5355\uFF09`, { to: args.to, known_agents: known });
    }
    const accScan = Array.isArray(args.acceptance) ? args.acceptance.filter((a) => typeof a === "string").join("\n") : "";
    const gateScanText = args.intent + (accScan !== "" ? "\n" + accScan : "");
    const gateHit = sensitiveGateHitOf(gateScanText, args.intent);
    if (gateHit !== void 0) {
      throw new BusError("SENSITIVE_GATE", `\u654F\u611F\u95E8\uFF08\u5EFA\u5355\u95F8\uFF09\uFF1Aintent/acceptance \u547D\u4E2D\u654F\u611F\u95E8\u6A21\u5F0F\u300C${gateHit}\u300D\u2014\u2014\u5BA1\u8BAE\u5FC5\u505C\uFF0C\u547D\u4E2D\u5373\u8F6C\u5FA1\u88C1\uFF08\u673A\u5668\u4E0D\u4EE3\u884C\u4E0D\u53EF\u9006\u526F\u4F5C\u7528\uFF09\u3002\u552F\u4E00\u51FA\u53E3\uFF1A\u594F\u8BF7\u5E38\u653F\u5FA1\u6279\u540E\uFF0C\u91CD\u62A5 intent \u5E26 [\u5FA1\u6279:\u5DF2\u51C6 <yyyy-MM-dd>]\uFF08\u5B8C\u6574\u6587\u6CD5\u542B\u65E5\u671F\u2014\u2014\u88F8\u6807\u8BB0/\u63CF\u8FF0\u6027\u63D0\u53CA/acceptance \u585E\u6807\u8BB0\u4E0D\u8C41\u514D\uFF09\u5373\u53EF\u8FC7\u95F8\uFF08\u8BCD\u8868\u5B57\u9762\u8BEF\u4F24\u540C\u6837\u8D70\u5FA1\u6279\u8C41\u514D\u2014\u2014\u95F8\u662F\u9632\u7EBF\u4E0D\u662F\u7CBE\u786E\u8FC7\u6EE4\u5668\uFF0C\u65E0\u5B57\u9762\u6539\u5199\u65C1\u95E8\uFF09\u3002\u8BCD\u8868\u4E0E\u5224\u636E\u8BE6\u89C1 skill-body.md \u654F\u611F\u95E8\u8282`, { field: "intent", hit: gateHit, gate: "sensitive-delegate", scanned: "intent+acceptance" });
    }
    if (target.agent_id === p.agent_id) {
      const opWsKey = args.workspace_root !== void 0 ? normalizeWorkspaceRoot(args.workspace_root).key : void 0;
      const opSid = sessionTag !== void 0 ? sessionOfTag(rt, sessionTag, opWsKey, p.agent_id) : null;
      const isSelfBySession = opSid !== null && targetSid !== void 0 && targetSid === opSid;
      const noSessionDistinction = targetSid === void 0;
      if (isSelfBySession || noSessionDistinction) {
        throw new BusError("VALIDATION_ERROR", "to \u4E0D\u80FD\u662F\u81EA\u5DF1\uFF08to=self\uFF1B\u8DE8\u4F1A\u8BDD\u59D4\u6D3E\u81EA\u5BB6\u6C60\u5E2D\u8BF7\u4F20\u76EE\u6807\u4F1A\u8BDD\u7684 session_id\uFF09", { field: "to", got: args.to, ...opSid !== null ? { session_id: opSid } : {} });
      }
    }
    if (!args.intent || typeof args.intent !== "string") throw new BusError("VALIDATION_ERROR", "\u7F3A\u5C11 intent", { field: "intent" });
    if (args.to_session !== void 0 && (typeof args.to_session !== "string" || args.to_session.trim() === "")) {
      throw new BusError("VALIDATION_ERROR", "to_session \u987B\u4E3A\u975E\u7A7A session_tag\uFF08\u5982 session-tag-demo\uFF09", { field: "to_session", got: args.to_session });
    }
    if (REVIEW_TAG_GATE_RE.test(gateScanText) && args.review_tier === void 0 && !imperialApprovalOf(args.intent)) {
      throw new BusError("VALIDATION_ERROR", `intent \u5E26 [\u590D\u6838:L*] \u6807\u8BB0\u4F46\u7F3A review_tier \u5B57\u6BB5\u2014\u2014\u68C0\u7EA7\u95F8\u6309\u5B57\u6BB5\u5224\u5B9A\uFF0Cintent \u5B57\u9762\u4E0D\u7B97\u6570\uFF08t-0282/t-0318 \u4E8C\u72AF\u8BFE\uFF0Clessons.md \xA715\uFF09\u3002\u91CD\u62A5\u65F6\u5E26 review_tier:"L1-lead"\uFF08\u5DE6\u76F8\u4E3B\u68C0\uFF09\u6216 "L2-second"\uFF08\u5FA1\u53F2 L2\uFF09\u6216 "L0-self"\uFF08\u53F3\u76F8\u81EA\u68C0\u6863\uFF09\uFF1B\u5B57\u9762\u8BEF\u4F24\uFF08\u5982\u68C0\u4FEE\u7EA2\u5355\u987B\u5F15\u7528\u6807\u8BB0\u5F62\u6001\uFF09\u552F\u4E00\u5B98\u65B9\u51FA\u53E3\uFF1Dintent \u5E26 [\u5FA1\u6279:\u5DF2\u51C6 <yyyy-MM-dd>]`, { field: "review_tier", gate: "review-tag-tier", intent_head: args.intent.slice(0, 48) });
    }
    const ctx = resolveAndObserve(p, args.workspace_root, info, args.client_cwd);
    validateDelegateChainArgs(rt, p, args, ctx);
    const sessionId = sessionTag !== void 0 ? sessionOfTag(rt, sessionTag, ctx.key, p.agent_id) : null;
    let depth = 0;
    let parentId;
    if (args.parent_id !== void 0) {
      const parent = ctx.tasks.get(args.parent_id);
      if (!parent) throw new BusError("TASK_NOT_FOUND", `\u7236\u4EFB\u52A1\u4E0D\u5B58\u5728\uFF1A${args.parent_id}`, { task_id: args.parent_id });
      depth = (parent.depth ?? 0) + 1;
      parentId = parent.task_id;
      if (depth > DEFAULTS.maxHops) {
        throw new BusError("HOP_LIMIT_EXCEEDED", `\u59D4\u6D3E\u6DF1\u5EA6\u8D85\u9650\uFF1A${depth} > max_hops=${DEFAULTS.maxHops}\uFF08\u6539\u4E3A\u76F4\u63A5\u529E\uFF0C\u6216\u51CF\u5C11\u4E2D\u8F6C\u5C42\u7EA7\uFF09`, { depth, max_hops: DEFAULTS.maxHops });
      }
    }
    let concurrent = 0;
    for (const w of rt.ws.values()) {
      for (const t of w.tasks.values()) {
        if (isTerminal(t.status)) continue;
        if (t.delegator !== p.agent_id) continue;
        if (isChainLink(t)) continue;
        concurrent += 1;
      }
    }
    if (concurrent >= DEFAULTS.maxConcurrentDelegations) {
      throw new BusError("DELEGATION_LIMIT_EXCEEDED", `\u5E76\u53D1\u59D4\u6D3E\u8D85\u9650\uFF1A${concurrent} >= ${DEFAULTS.maxConcurrentDelegations}\uFF08\u7B49\u65E2\u6709\u59D4\u6D3E\u6536\u655B\u540E\u518D\u6D3E\uFF0C\u6216\u5148\u53D6\u6D88\u4E00\u5F20\uFF09`, { current: concurrent, limit: DEFAULTS.maxConcurrentDelegations });
    }
    const ttlMs = args.ttl !== void 0 ? args.ttl * 1e3 : DEFAULTS.taskIdleTtlMs;
    let taskId = rt.seq.nextTaskId();
    while (ctx.tasks.has(taskId)) taskId = rt.seq.nextTaskId();
    const chainCfg = args.auto_next === true ? {
      root_id: taskId,
      round: 0,
      max_rounds: 1,
      // §3.8：返工固定 1 轮（对齐章程「1 检 1 改 1 复检」的「1 改」）
      owner_agent: p.agent_id,
      ...sessionTag !== void 0 ? { owner_tag: sessionTag } : {},
      ...sessionId !== void 0 && sessionId !== null ? { owner_sid: sessionId } : {},
      reviewer_to: args.reviewer.to,
      ...args.reviewer.tier !== void 0 ? { reviewer_tier: args.reviewer.tier } : {},
      ...args.acceptance !== void 0 && args.acceptance.length > 0 ? { acceptance: args.acceptance.slice() } : {},
      stage: 0
    } : null;
    const task = {
      task_id: taskId,
      workspace_root: ctx.root,
      ...parentId !== void 0 ? { parent_id: parentId } : {},
      depth,
      status: "ready",
      intent: args.intent,
      ...args.context_ref !== void 0 ? { context_ref: args.context_ref } : {},
      // 验收判据落 task 面（v1.12 堂议 t-0404 左相挖出修复）：此前仅 chainCfg 一处——普通单静默
      // 丢弃、链单受方投影也看不见。现两形态都落顶层；链单 chain.acceptance 照旧（继承源不动）。
      ...args.acceptance !== void 0 && args.acceptance.length > 0 ? { acceptance: args.acceptance.slice() } : {},
      delegator: p.agent_id,
      delegatee: target.agent_id,
      ...targetSid !== void 0 ? { to_sid: targetSid } : {},
      // P-s3-c2 补账：目标会话真据落账（t-0172 实弹缺口）
      ...args.to_session !== void 0 ? { to_session: args.to_session } : {},
      // 会话级定向 A：tag 形软警告落账（与 to_sid 硬绑分形，勿互相写）
      lease_epoch: 0,
      active_files: [],
      ttl: ttlMs,
      created_at: rt.isoNow(),
      last_activity_ms: nowFn(),
      owner_history: [],
      artifacts: [],
      ...args.cross_project === true ? { cross_project: true } : {},
      ...args.review_tier !== void 0 ? { review_tier: args.review_tier } : {},
      // 批 0（v4 §3.5 写法一）：显式声明才置位——**不写 || true 兜底**（⑥b 负锚的变异点就在这）。
      ...args.verdict_required === true ? { verdict_required: true } : {},
      // 批 1（v4 §3.3.6）：首单即开链——chain 全字段在这一步定格（root_id=自己的 taskId），
      // 后续接续单由 spawnChainLink 继承并只改 round/stage。
      ...chainCfg !== null ? { chain: chainCfg } : {},
      schema_version: SCHEMA_VERSION
    };
    if (rt.wakeOutboxEnabled) {
      const prepared = {
        delivery_id: deliveryIdOf(taskId, target.agent_id),
        task_id: taskId,
        target_agent: target.agent_id,
        workspace_key: ctx.key,
        created_seq: rt.seq.current,
        state: "prepared",
        attempts: 0,
        next_retry_at: null,
        ts: rt.isoNow()
      };
      appendOutbox(ctx.root, prepared);
    }
    ctx.tasks.set(taskId, task);
    nudgeReviewIntentWarning(rt, ctx, task);
    nudgeReviewTierTagWarning(rt, ctx, task);
    nudgeTierVerdictWarning(rt, ctx, task);
    ix().emit(ctx, {
      kind: "task.created",
      agent_id: p.agent_id,
      ide: p.ide,
      model: info?.model,
      run_id: info?.run_id,
      task_id: taskId,
      ...sessionTag !== void 0 ? { session_tag: sessionTag } : {},
      ...sessionId !== void 0 && sessionId !== null ? { session_id: sessionId } : {},
      ...chainCfg !== null ? { chain: chainCfg } : {},
      payload: { intent: args.intent, ...args.context_ref !== void 0 ? { context_ref: args.context_ref } : {}, ...args.acceptance !== void 0 && args.acceptance.length > 0 ? { acceptance: args.acceptance.slice() } : {}, to: target.agent_id, ...targetSid !== void 0 ? { to_sid: targetSid } : {}, ...args.to_session !== void 0 ? { to_session: args.to_session } : {}, ttl_ms: ttlMs, depth, ...parentId !== void 0 ? { parent_id: parentId } : {}, ...args.cross_project === true ? { cross_project: true } : {}, ...args.review_tier !== void 0 ? { review_tier: args.review_tier } : {}, ...args.verdict_required === true ? { verdict_required: true } : {}, ...chainCfg !== null ? { chain: chainCfg } : {} }
    });
    if (rt.wakeOutboxEnabled) {
      const pendingEntry = {
        delivery_id: deliveryIdOf(taskId, target.agent_id),
        task_id: taskId,
        target_agent: target.agent_id,
        workspace_key: ctx.key,
        created_seq: rt.seq.current,
        state: "pending",
        attempts: 0,
        next_retry_at: null,
        ts: rt.isoNow()
      };
      appendOutbox(ctx.root, pendingEntry);
    }
    let targetOfflineWarning;
    if (target !== void 0) {
      const hasActivePresence = rt2.duty.duty.some((d) => d.agent_id === target.agent_id) || listPools(rt2.home).some((p2) => p2.occupancy.some((o) => o.agent_id === target.agent_id));
      if (!hasActivePresence) {
        targetOfflineWarning = { agent_id: target.agent_id, level: "detected", reason: "no_active_duty" };
      } else {
        const now = nowFn();
        const heartbeatEntries = [];
        for (const d of rt2.duty.duty) {
          if (d.agent_id !== target.agent_id) continue;
          const seenMs = d.bridge_seen_at !== void 0 ? Date.parse(d.bridge_seen_at) : NaN;
          if (!Number.isNaN(seenMs)) heartbeatEntries.push({ seat: d.seat, tag: d.tag, seenMs });
        }
        for (const p2 of listPools(rt2.home)) {
          for (const o of p2.occupancy) {
            if (o.agent_id !== target.agent_id) continue;
            const seenMs = o.bridge_seen_at !== void 0 ? Date.parse(o.bridge_seen_at) : NaN;
            if (!Number.isNaN(seenMs)) heartbeatEntries.push({ seat: o.seat, tag: o.tag ?? o.seat, seenMs });
          }
        }
        const hasFreshHeartbeat = heartbeatEntries.some((e) => now - e.seenMs <= DEFAULTS.bridgeStaleWindowMs);
        if (heartbeatEntries.length > 0 && !hasFreshHeartbeat) {
          const stalest = heartbeatEntries.reduce((a, b) => b.seenMs < a.seenMs ? b : a);
          targetOfflineWarning = { agent_id: target.agent_id, level: "bridge_stale", reason: "bridge_heartbeat_stale", oldest_entry_seat: stalest.seat, oldest_entry_tag: stalest.tag, stale_for_ms: now - stalest.seenMs };
        }
        if (targetOfflineWarning === void 0) {
          let hasInflight = false;
          let oldest;
          const scopeCtxs = (target.workspace_roots ?? []).map((r) => rt2.ws.get(normalizeWorkspaceRoot(r).key)).filter((c) => c !== void 0);
          for (const c of scopeCtxs) {
            for (const t of c.tasks.values()) {
              if (t.delegatee !== target.agent_id) continue;
              if (t.status === "claimed" || t.status === "working") {
                hasInflight = true;
                break;
              }
              if (t.status !== "ready" || t.nudge === true) continue;
              const ageMs = now - (t.nudge_clock_at ?? t.last_activity_ms);
              if (ageMs > DEFAULTS.onlineWindowMs && (oldest === void 0 || ageMs > oldest.ageMs)) oldest = { task_id: t.task_id, ageMs };
            }
            if (hasInflight) break;
          }
          if (!hasInflight && oldest !== void 0) targetOfflineWarning = { agent_id: target.agent_id, level: "idle_queue", reason: "unclaimed_backlog", oldest_task_id: oldest.task_id, oldest_unclaimed_ms: oldest.ageMs };
        }
      }
    }
    return { ok: true, task_id: taskId, state_digest: buildSK(p, [ctx.key]), ...targetOfflineWarning !== void 0 ? { target_offline_warning: targetOfflineWarning } : {} };
  }
  return { sidOfTag, spawnChainLink, opDelegate };
}
var init_ops_delegate = __esm({
  "src/bus/ops-delegate.ts"() {
    "use strict";
    init_errors();
    init_store();
    init_workspace();
    init_pool();
    init_sensitive_gate();
    init_gates();
    init_util();
    init_wake_outbox();
    init_duty();
    init_chain();
  }
});

// src/bus/maintenance.ts
function wireMaintenance(deps) {
  const { rt, nowFn, emit, finishTerminal, systemPrincipal } = deps;
  function leaseExpire(ctx, task, now) {
    if (!((task.status === "claimed" || task.status === "working") && (task.lease_expires ?? 0) < now)) return false;
    const prevOwner = task.lease_owner ?? "";
    const lastHolderSid = task.holder_sid;
    task.status = "ready";
    task.lease_owner = void 0;
    task.lease_expires = void 0;
    task.holder_session = void 0;
    task.holder_sid = void 0;
    if (lastHolderSid !== void 0) task.last_holder_sid = lastHolderSid;
    task.nudge_clock_at = now;
    task.active_files = [];
    emit(ctx, { kind: "task.lease_expired", agent_id: "system", task_id: task.task_id, payload: { prev_owner: prevOwner, ...lastHolderSid !== void 0 ? { last_holder_sid: lastHolderSid } : {} } });
    if (prevOwner !== "") {
      const hasInflightNotice = [...ctx.tasks.values()].some((t) => t.nudge === true && t.parent_id === task.task_id && !isTerminal(t.status));
      if (!hasInflightNotice) {
        const liveSid = lastHolderSid !== void 0 && (rt.duty.duty.some((d) => d.session_id === lastHolderSid) || listPools(rt.home).some((p2) => p2.occupancy.some((o) => o.session_id === lastHolderSid)));
        const noticeIntent = `\u3010\u65AD\u79DF\u901A\u77E5\u3011\u4F60\u8BA4\u9886\u7684 ${task.task_id} \u79DF\u7EA6\u5DF2\u8FC7\u671F\uFF08\u672A\u6309\u65F6\u7EED\u79DF\uFF09\uFF0C\u4EFB\u52A1\u5DF2\u56DE ready\u2014\u2014\u8BF7\u91CD\u65B0\u8BA4\u9886\u63A5\u624B\uFF08\u8BA4\u9886\u540E\u7ACB\u5373 bus_progress \u8D77\u79DF\uFF09\uFF1B\u65E0\u6CD5\u63A5\u624B\u65F6\u52FF\u64CD\u4F5C\uFF0C\u7B49\u5F85\u4EBA\u5DE5\u5904\u7F6E`;
        let noticeId = rt.seq.nextTaskId();
        while (ctx.tasks.has(noticeId)) noticeId = rt.seq.nextTaskId();
        const noticeTask = {
          task_id: noticeId,
          workspace_root: ctx.root,
          parent_id: task.task_id,
          // 撤销/溯源面用（①c-撤销面按 nudge===true + parent_id 撤）
          depth: task.depth,
          status: "ready",
          intent: noticeIntent,
          delegator: "system",
          delegatee: prevOwner,
          ...liveSid && lastHolderSid !== void 0 ? { to_sid: lastHolderSid } : {},
          lease_epoch: 0,
          active_files: [],
          ttl: DEFAULTS.nudgeTtlMs,
          // 15min 自灭——通知是提醒非待办（与催办单同款口径，t-0205 P2-2）；
          // 自灭后若源单仍无人接且为链内单，①c 催办 5min 计时基兜底（两级自洽，御史 t-0390 P3-1 语义）
          created_at: rt.isoNow(),
          last_activity_ms: nowFn(),
          nudge_clock_at: nowFn(),
          owner_history: [],
          artifacts: [],
          nudge: true,
          lease_notice: true,
          // 左相 t-0391 P1-1：与 ①c 链催办分账的关键标记——**必须进 Task 对象**并经
          // applyEventToTasks 重放恢复（只写 payload 重启后失效，通知单与催办单不可区分）
          schema_version: SCHEMA_VERSION
        };
        ctx.tasks.set(noticeId, noticeTask);
        emit(ctx, {
          kind: "task.created",
          agent_id: "system",
          task_id: noticeId,
          lease_notice: true,
          // 左相 t-0391 P2：审计标记走**事件顶层**（payload 会外置 >512B，外置后顶层仍在——与 chain_owner 同款纪律），重放恢复面依赖
          payload: {
            intent: noticeIntent,
            to: prevOwner,
            ...liveSid && lastHolderSid !== void 0 ? { to_sid: lastHolderSid } : {},
            ttl_ms: DEFAULTS.nudgeTtlMs,
            depth: task.depth,
            parent_id: task.task_id,
            nudge: true,
            lease_notice: true,
            // 审计区分（与 ①c 链催办单同 nudge 机制面、不同触发点；payload 兜底份）
            nudge_source: task.task_id
          }
        });
      }
    }
    const noticeToDelegator = task.delegator !== "system" && task.delegator !== prevOwner ? task.delegator : void 0;
    if (noticeToDelegator !== void 0 && ![...ctx.tasks.values()].some((t) => t.nudge === true && t.lease_notice === true && t.parent_id === task.task_id && t.delegatee === noticeToDelegator && !isTerminal(t.status))) {
      const delegatorIntent = `\u3010\u65AD\u79DF\u901A\u62A5\u3011\u4F60\u6D3E\u7ED9 ${prevOwner} \u7684 ${task.task_id} \u79DF\u7EA6\u5DF2\u65AD\uFF08\u5DF2\u901A\u77E5\u539F\u6301\u6709\u8005\u91CD\u9886\uFF09\uFF0C\u4EFB\u52A1\u56DE ready\u2014\u2014\u957F\u65F6\u95F4\u65E0\u4EBA\u91CD\u9886\u53EF\u590D\u6838\u6539\u6D3E\u6216\u64A4\u5355`;
      let dNoticeId = rt.seq.nextTaskId();
      while (ctx.tasks.has(dNoticeId)) dNoticeId = rt.seq.nextTaskId();
      const dNoticeTask = {
        task_id: dNoticeId,
        workspace_root: ctx.root,
        parent_id: task.task_id,
        // 撤销/溯源面同款（①c-撤销面按 nudge===true + parent_id 撤）
        depth: task.depth,
        status: "ready",
        intent: delegatorIntent,
        delegator: "system",
        delegatee: noticeToDelegator,
        lease_epoch: 0,
        active_files: [],
        ttl: DEFAULTS.nudgeTtlMs,
        // 15min 自灭——通报是提醒非待办（与受方通知单同款口径）
        created_at: rt.isoNow(),
        last_activity_ms: nowFn(),
        nudge_clock_at: nowFn(),
        owner_history: [],
        artifacts: [],
        nudge: true,
        lease_notice: true,
        schema_version: SCHEMA_VERSION
      };
      ctx.tasks.set(dNoticeId, dNoticeTask);
      emit(ctx, {
        kind: "task.created",
        agent_id: "system",
        task_id: dNoticeId,
        lease_notice: true,
        // 审计标记走事件顶层（同受方通知单纪律——payload 会外置，顶层恒在）
        payload: {
          intent: delegatorIntent,
          to: noticeToDelegator,
          ttl_ms: DEFAULTS.nudgeTtlMs,
          depth: task.depth,
          parent_id: task.task_id,
          nudge: true,
          lease_notice: true,
          lease_notice_kind: "delegator",
          // 与受方通知单（缺省＝holder）区分的审计键
          nudge_source: task.task_id
        }
      });
    }
    return true;
  }
  function chainRedirect(ctx, task, now) {
    if (!(task.status === "ready" && task.chain !== void 0 && task.to_sid !== void 0 && !task.chain_stalled)) return false;
    const chainAge = now - task.last_activity_ms;
    if (!(chainAge > rt.chainToSidTimeoutMs)) return false;
    const stage = task.chain.stage ?? 0;
    const rootOwnerAgent = task.delegator;
    if (stage < 1) {
      const ownerSid = task.chain.owner_sid;
      const nextSid = ownerSid !== void 0 && ownerSid !== "" ? ownerSid : void 0;
      const nextAgent = rootOwnerAgent !== "" ? rootOwnerAgent : task.delegatee;
      task.chain = { ...task.chain, stage: 1 };
      if (nextSid === void 0) delete task.to_sid;
      else task.to_sid = nextSid;
      task.delegatee = nextAgent;
      emit(ctx, { kind: "task.chain_redirect", agent_id: "system", task_id: task.task_id, payload: { stage: 1, to_sid: nextSid ?? null, to: nextAgent, reason: "to_sid_timeout", waited_ms: chainAge } });
    } else {
      task.chain = { ...task.chain, stage: 2 };
      task.chain_stalled = true;
      delete task.to_sid;
      emit(ctx, { kind: "task.chain_redirect", agent_id: "system", task_id: task.task_id, payload: { stage: 2, to_sid: null, to: task.delegatee, chain_stalled: true, reason: "to_sid_timeout_final", waited_ms: chainAge } });
    }
    return true;
  }
  function nudge(ctx, task, now) {
    if (!(!task.nudge && task.lease_notice !== true && (task.chain !== void 0 || task.delegatee !== void 0 && task.delegator !== "system") && (task.status === "ready" || task.status === "claimed" || task.status === "working"))) return;
    const isChain = task.chain !== void 0;
    const nudgeTimeoutMs = isChain ? rt.chainNudgeTimeoutMs : rt.directedNudgeTimeoutMs;
    const claimedNow = task.lease_owner !== void 0 && task.lease_owner !== "";
    const idleBase = claimedNow ? task.lease_expires ?? now : task.nudge_clock_at ?? task.last_activity_ms;
    const idleMs = now - idleBase;
    if (idleMs > nudgeTimeoutMs) {
      const seatCapOk = isChain || [...ctx.tasks.values()].filter((t) => t.nudge === true && t.lease_notice !== true && t.parent_id !== task.task_id && t.delegatee === task.delegatee && !isTerminal(t.status)).length < DEFAULTS.directedNudgeMaxInflightPerSeat;
      const inflightNudges = [...ctx.tasks.values()].filter((t) => t.nudge === true && t.lease_notice !== true && t.parent_id === task.task_id && !isTerminal(t.status));
      if (seatCapOk && inflightNudges.length === 0) {
        const doneNudges = [...ctx.tasks.values()].filter((t) => t.nudge === true && t.lease_notice !== true && t.parent_id === task.task_id);
        const nudgedCount = doneNudges.length;
        const lastAt = doneNudges.reduce((mx, t) => Math.max(mx, t.last_activity_ms), 0);
        if (nudgedCount < DEFAULTS.chainNudgeMaxPerTask && (nudgedCount === 0 || now - lastAt >= rt.chainNudgeIntervalMs)) {
          const busyElsewhere = [...ctx.tasks.values()].some((t) => t.task_id !== task.task_id && !isTerminal(t.status) && (t.status === "claimed" || t.status === "working") && t.lease_owner === task.delegatee);
          if (!busyElsewhere) {
            let nudgeTo = task.delegatee;
            let nudgeToSid;
            const brokeLease = claimedNow || task.last_holder_sid !== void 0;
            const candidateSid = claimedNow ? task.holder_sid !== void 0 ? task.holder_sid : task.chain !== void 0 && task.chain.owner_sid !== void 0 ? task.chain.owner_sid : void 0 : task.last_holder_sid;
            const live = candidateSid !== void 0 && (rt.duty.duty.some((d) => d.session_id === candidateSid) || listPools(rt.home).some((p2) => p2.occupancy.some((o) => o.session_id === candidateSid)));
            if (live && candidateSid !== void 0) nudgeToSid = candidateSid;
            const nudgeIntent = task.chain !== void 0 ? `\u3010\u50AC\u529E\u3011\u94FE\u5355 ${task.task_id}\uFF08root ${task.chain.root_id}\uFF09${brokeLease ? "\u79DF\u7EA6\u5DF2\u65AD" : "\u5EFA\u5355\u540E"}\u65E0\u4EBA\u63A5\u624B\u5DF2\u8D85 ${Math.round(nudgeTimeoutMs / 6e4)} \u5206\u949F\u2014\u2014\u8BF7\u8BA4\u9886\u63A5\u624B\uFF08\u8BA4\u9886\u540E\u7ACB\u5373 bus_progress \u8D77\u79DF\uFF1B\u65E0\u6CD5\u63A5\u624B\u65F6\u52FF\u64CD\u4F5C\uFF0C\u7B49\u5F85\u4EBA\u5DE5\u5904\u7F6E\uFF09\uFF1B\u7B2C ${nudgedCount + 1}/${DEFAULTS.chainNudgeMaxPerTask} \u6B21\u50AC\u529E` : `\u3010\u50AC\u529E\u3011\u5B9A\u5411\u5355 ${task.task_id}\uFF08\u6D3E\u5355 ${task.delegator}\uFF09${brokeLease ? "\u79DF\u7EA6\u5DF2\u65AD" : "\u5EFA\u5355\u540E"}\u65E0\u4EBA\u63A5\u624B\u5DF2\u8D85 ${Math.round(nudgeTimeoutMs / 6e4)} \u5206\u949F\u2014\u2014\u8BF7\u8BA4\u9886\u63A5\u624B\uFF08\u8BA4\u9886\u540E\u7ACB\u5373 bus_progress \u8D77\u79DF\uFF1B\u65E0\u6CD5\u63A5\u624B\u65F6\u52FF\u64CD\u4F5C\uFF0C\u7B49\u5F85\u4EBA\u5DE5\u5904\u7F6E\uFF09\uFF1B\u7B2C ${nudgedCount + 1}/${DEFAULTS.chainNudgeMaxPerTask} \u6B21\u50AC\u529E`;
            let nudgeId = rt.seq.nextTaskId();
            while (ctx.tasks.has(nudgeId)) nudgeId = rt.seq.nextTaskId();
            const nudgeTask = {
              task_id: nudgeId,
              workspace_root: ctx.root,
              parent_id: task.task_id,
              // 撤销/溯源面用；非链级联（nudge 单不带 chain，级联按 chain/parent 排除 nudge）
              depth: task.depth,
              status: "ready",
              intent: nudgeIntent,
              delegator: "system",
              delegatee: nudgeTo,
              ...nudgeToSid !== void 0 ? { to_sid: nudgeToSid } : {},
              lease_epoch: 0,
              active_files: [],
              // 修红单 t-0205（P2-2）：催办单 TTL＝15min（DEFAULTS.nudgeTtlMs），显著小于源单 A10
              // TTL（1h）——旧值与源单同 1h，恒先于源单被回收＋「每源单 1 张在飞」占满名额，
              // chainNudgeMaxPerTask:2 实测退化恒 1 次（检单 §三 P2-2 定谳）。
              ttl: DEFAULTS.nudgeTtlMs,
              created_at: rt.isoNow(),
              last_activity_ms: nowFn(),
              nudge_clock_at: nowFn(),
              // 修红单 t-0205：催办单自身计时基（撤销面/验收用）
              owner_history: [],
              artifacts: [],
              nudge: true,
              schema_version: SCHEMA_VERSION
            };
            ctx.tasks.set(nudgeId, nudgeTask);
            emit(ctx, {
              kind: "task.created",
              agent_id: "system",
              task_id: nudgeId,
              payload: {
                intent: nudgeIntent,
                to: nudgeTo,
                ...nudgeToSid !== void 0 ? { to_sid: nudgeToSid } : {},
                ttl_ms: DEFAULTS.nudgeTtlMs,
                depth: task.depth,
                parent_id: task.task_id,
                nudge: true,
                nudge_source: task.task_id,
                ...task.chain !== void 0 ? { chain_root: task.chain.root_id } : {}
                // 甲案扩面：定向单无链根可带（省 payload 字节）
              }
            });
          }
        }
      }
    }
  }
  function idleTtl(ctx, task, now) {
    if (!(now - task.last_activity_ms > task.ttl)) return;
    const hasTerminalEvidence = ctx.ledger.hasTerminalEvidence(task.task_id);
    if (hasTerminalEvidence) return;
    task.status = "expired";
    task.lease_owner = void 0;
    task.lease_expires = void 0;
    task.holder_session = void 0;
    task.active_files = [];
    finishTerminal(ctx, task, "expired", { idle_ttl_ms: task.ttl }, systemPrincipal());
  }
  return { leaseExpire, chainRedirect, nudge, idleTtl };
}
var init_maintenance = __esm({
  "src/bus/maintenance.ts"() {
    "use strict";
    init_store();
    init_pool();
    init_util();
  }
});

// src/bus/events.ts
import crypto5 from "node:crypto";
function wireEvents(deps) {
  const { rt, nowFn, st, spawnChainLink } = deps;
  function emit(ctx, partial) {
    const seq = rt.seq.next();
    const ev = {
      // A10 治本①（t-0173 考据 4.1，常政排产 2026-11-23）：event_id 解耦 seq——追加 8 位随机尾。
      // 根因链实测：GlobalSeq 回退 → seq 复用 → e1133 双行 → replay 按 event_id 去重把后到的
      // task.completed 吞掉 → 内存永无终态 → A10 二次回收。随机尾让撞车从「回退窗口内必然」
      // 变「概率为零」，不依赖任何持久化时序。e${seq} 前缀保留（可读性＋按 seq 定位习惯不变；
      // payload_ref 存相对路径，落盘文件名随 event_id，旧引用不受影响）。replay 去重只对真重复行
      // 生效（R-A7 幽灵统计口径不变——同 id 双行在解耦后只可能来自外部整行复制）。
      event_id: `e${seq}-${crypto5.randomBytes(4).toString("hex")}`,
      seq,
      ts: new Date(nowFn()).toISOString(),
      agent_id: partial.agent_id,
      ...partial.ide !== void 0 ? { ide: partial.ide } : {},
      ...partial.model !== void 0 ? { model: partial.model } : {},
      ...partial.run_id !== void 0 ? { run_id: partial.run_id } : {},
      ...partial.task_id !== void 0 ? { task_id: partial.task_id } : {},
      // 会话维度（提案 §5.3）：只在带 as_tag 时写字段；不传＝旧语义（缺字段，旧行逐字节兼容）
      ...partial.session_tag !== void 0 ? { session_tag: partial.session_tag } : {},
      // 会话身份真据（t-0157 批）：opDelegate 落行的调用方会话 id；未解析到不写（同上兼容面）
      ...partial.session_id !== void 0 ? { session_id: partial.session_id } : {},
      // 批 1（v4 §3.3.2/§3.3.4/§3.3.6）：链三字段走 **事件顶层**——payload 会被外置（>512B 必外置），
      // 外置文件缺失时顶层仍在（⑳ 载荷外置＋文件缺失＋重放后 delegator 仍取顶层 chain_owner）。
      ...partial.chain_owner !== void 0 ? { chain_owner: partial.chain_owner } : {},
      ...partial.chain_via !== void 0 ? { chain_via: partial.chain_via } : {},
      ...partial.chain !== void 0 ? { chain: partial.chain } : {},
      // t-0391 P2 续（2026-12-03 acc-61③ 钓出的既有潜伏 bug）：lease_notice 审计标记**签名收了、
      // 构造漏 spread**——盘上行顶层键恒缺，重放恢复全靠 payload 兜底（:applyEventToTasks 先读顶层
      // 再读 payload）才没炸；按注释所载「顶层恒在」不变量补齐。
      ...partial.lease_notice !== void 0 ? { lease_notice: partial.lease_notice } : {},
      workspace_root: ctx.root,
      kind: partial.kind,
      ...partial.payload !== void 0 ? { payload: partial.payload } : {},
      schema_version: SCHEMA_VERSION
    };
    const actor = rt.principals.principals.find((x) => x.agent_id === partial.agent_id);
    if (actor) actor.last_active_ms = nowFn();
    ctx.stream.append(ev);
    ctx.snapshot.markEvent();
    applyEventToTasks(ctx, ev);
    ctx.snapshot.maybeWrite([...ctx.tasks.values()], nowFn());
    return ev;
  }
  function finishTerminal(ctx, task, terminal, payload, agent, sessionTag, chainNext) {
    const kind = `task.${terminal}`;
    const ev = emit(ctx, {
      kind,
      agent_id: task.lease_owner ?? agent.agent_id,
      task_id: task.task_id,
      ...sessionTag !== void 0 ? { session_tag: sessionTag } : {},
      ...sessionTag !== void 0 ? (() => {
        const sid = sessionOfTag(rt, sessionTag, ctx.key, agent.agent_id);
        return sid ? { session_id: sid } : {};
      })() : {},
      payload: { delegator: task.delegator, delegatee: task.delegatee, ...payload }
    });
    if (st.crashAfterEvent) {
      throw new BusError("VALIDATION_ERROR", "__CRASH_INJECTED__", {
        point: "after-event-before-ledger",
        seq: ev.seq
      });
    }
    const row = eventToLedgerRow(ev, task);
    if (row) ctx.ledger.append(row);
    if (rt.wakeOutboxEnabled) ackOutboxForTask(ctx.root, task.task_id, rt.isoNow());
    if (chainNext !== void 0) {
      try {
        return spawnChainLink(ctx, task, chainNext, agent, sessionTag);
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        rt.reconcileWarnings.push(
          `[${ctx.key}] \u94FE\u5355\u4EE3\u5EFA\u5931\u8D25\uFF08\u6E90\u5355 ${task.task_id}\uFF0Cnext=${chainNext.kind}\uFF09\uFF1A${msg}\u2014\u2014\u94FE\u5728\u6B64\u65AD\u5F00\uFF0C\u8BF7\u4EE5 bus_delegate \u624B\u5DE5\u63A5\u7EED`
        );
        return null;
      }
    }
    return void 0;
  }
  function applyEventToTasks(ctx, ev) {
    ctx.tasksRev = (ctx.tasksRev ?? 0) + 1;
    const payload = ev.payload ?? {};
    switch (ev.kind) {
      case "task.created": {
        const task = {
          task_id: ev.task_id,
          workspace_root: ev.workspace_root,
          ...payload.parent_id !== void 0 ? { parent_id: payload.parent_id } : {},
          depth: payload.depth ?? 0,
          status: "ready",
          intent: payload.intent ?? "",
          ...payload.context_ref !== void 0 ? { context_ref: payload.context_ref } : {},
          // 验收判据重放恢复（v1.12 acc-59）：emit 同步触发本函数——live 字面量落了 acceptance 也会被
          // 此处的无字段版当场覆盖（to_sid/verdict_required 同款纪律），两处必须同批落。
          ...payload.acceptance !== void 0 ? { acceptance: payload.acceptance } : {},
          delegator: ev.agent_id,
          delegatee: payload.to ?? "",
          // P-s3-c2 补账（2026-11-23，t-0172 缺口）：目标会话真据随重建恢复——与 opDelegate 字面量
          // 同字段纪律（上方注释：emit 同步触发本函数，漏了会被无字段版当场覆盖——probe 实锚）
          ...payload.to_sid !== void 0 ? { to_sid: payload.to_sid } : {},
          lease_epoch: 0,
          active_files: [],
          ttl: payload.ttl_ms ?? DEFAULTS.taskIdleTtlMs,
          created_at: ev.ts,
          last_activity_ms: Date.parse(ev.ts),
          owner_history: [],
          artifacts: [],
          // 项目本位 v1.1 批④：重放重建与 opDelegate 字面量同字段（emit 同步触发本函数——
          // 漏恢复会让字段在 set 后立刻被无字段版覆盖，P3-b/c 豁免失效）
          ...payload.cross_project === true ? { cross_project: true } : {},
          ...payload.review_tier !== void 0 ? { review_tier: payload.review_tier } : {},
          // 批 0：重放恢复（emit 同步触发本函数，漏恢复会让字段在 set 后立刻被无字段版覆盖——
          // 与 cross_project/review_tier 同款纪律，见上方注释）
          ...payload.verdict_required === true ? { verdict_required: true } : {},
          // 会话级定向 A：重放恢复（同款三面纪律——Task 字面量＋emit payload＋此处，漏一处＝
          // 重放后台账读作账级单，软警告闸永久失明）
          ...payload.to_session !== void 0 ? { to_session: payload.to_session } : {},
          // 批 1（v4 §3.3.2/⑳）：链字段重放恢复——**顶层优先、payload 兜底**（payload 会外置，
          // 外置文件缺失时顶层仍可读；delegator 取顶层 chain_owner，旧行无此键照旧取 ev.agent_id）。
          ...ev.chain !== void 0 ? { chain: ev.chain } : payload.chain !== void 0 ? { chain: payload.chain } : {},
          ...ev.chain_via !== void 0 ? { chain_via: ev.chain_via } : payload.chain_via !== void 0 ? { chain_via: payload.chain_via } : {},
          ...payload.chain_stalled === true ? { chain_stalled: true } : {},
          ...payload.nudge === true ? { nudge: true } : {},
          // 批 1b：催办单重放恢复（nudge 单 delegator=system，不占 owner 语义）
          // #2 断租通知分账标记（左相 t-0391 P1-1 绑定件）：顶层优先、payload 兜底（payload 会外置）——
          // 恢复缺失＝重启后通知单与催办单不可区分，①c 分账过滤（lease_notice !== true）失效。
          ...ev.lease_notice === true ? { lease_notice: true } : payload.lease_notice === true ? { lease_notice: true } : {},
          // 修红单 t-0205（P2-3）：催办计时基＝建单时刻——emit 同步触发本函数会以无字段版覆盖 live
          // 字面量，本字段必须在重建面写回（同 to_sid/verdict_required 纪律），否则 live/重放双双丢失。
          nudge_clock_at: Date.parse(ev.ts),
          schema_version: SCHEMA_VERSION
        };
        const evOwner = ev.chain_owner ?? (typeof payload.chain_owner === "string" ? payload.chain_owner : void 0);
        if (evOwner !== void 0 && evOwner !== "") task.delegator = evOwner;
        ctx.tasks.set(task.task_id, task);
        break;
      }
      case "task.claimed": {
        const t = ctx.tasks.get(ev.task_id);
        if (!t) break;
        t.status = "claimed";
        t.lease_owner = ev.agent_id;
        t.lease_expires = payload.lease_expires_ms;
        t.lease_epoch = payload.epoch ?? t.lease_epoch + 1;
        if (payload.lease_ms !== void 0) t.lease_ms = payload.lease_ms;
        t.holder_session = ev.session_tag;
        t.holder_sid = ev.session_id;
        if (!t.owner_history.includes(ev.agent_id)) t.owner_history.push(ev.agent_id);
        t.last_activity_ms = Date.parse(ev.ts);
        delete t.nudge_clock_at;
        break;
      }
      case "task.progress": {
        const t = ctx.tasks.get(ev.task_id);
        if (!t || isTerminal(t.status)) break;
        if (!t.active_files) t.active_files = [];
        t.status = "working";
        t.lease_expires = payload.lease_expires_ms;
        if (payload.lease_ms !== void 0) t.lease_ms = payload.lease_ms;
        const artifact = payload.artifact;
        if (artifact && !t.artifacts.some((a) => a.n === artifact.n)) t.artifacts.push(artifact);
        const added = payload.files_added;
        if (added) {
          for (const f of added) if (!t.active_files.includes(f)) t.active_files.push(f);
        }
        t.last_activity_ms = Date.parse(ev.ts);
        break;
      }
      case "task.blocked": {
        const t = ctx.tasks.get(ev.task_id);
        if (!t) break;
        t.status = "blocked";
        t.lease_owner = void 0;
        t.lease_expires = void 0;
        t.holder_session = void 0;
        t.active_files = [];
        t.last_activity_ms = Date.parse(ev.ts);
        t.nudge_clock_at = Date.parse(ev.ts);
        break;
      }
      case "task.lease_expired": {
        const t = ctx.tasks.get(ev.task_id);
        if (!t) break;
        t.status = "ready";
        t.lease_owner = void 0;
        t.lease_expires = void 0;
        t.holder_session = void 0;
        t.active_files = [];
        t.last_activity_ms = Date.parse(ev.ts);
        if (typeof payload.last_holder_sid === "string" && payload.last_holder_sid !== "")
          t.last_holder_sid = payload.last_holder_sid;
        t.nudge_clock_at = Date.parse(ev.ts);
        break;
      }
      case "task.completed":
      case "task.failed":
      case "task.cancelled":
      case "task.expired": {
        const t = ctx.tasks.get(ev.task_id);
        if (!t) break;
        t.status = ev.kind.slice(5);
        if (ev.kind === "task.completed" && payload.result_ref !== void 0)
          t.result_ref = payload.result_ref;
        t.lease_owner = void 0;
        t.lease_expires = void 0;
        t.holder_session = void 0;
        t.active_files = [];
        t.last_activity_ms = Date.parse(ev.ts);
        break;
      }
      case "task.chain_redirect": {
        const t = ctx.tasks.get(ev.task_id);
        if (!t || isTerminal(t.status)) break;
        if (payload.to_sid === null) delete t.to_sid;
        else if (typeof payload.to_sid === "string") t.to_sid = payload.to_sid;
        if (typeof payload.to === "string" && payload.to !== "") t.delegatee = payload.to;
        if (t.chain !== void 0 && typeof payload.stage === "number")
          t.chain = { ...t.chain, stage: payload.stage };
        if (payload.chain_stalled === true) t.chain_stalled = true;
        t.last_activity_ms = Date.parse(ev.ts);
        break;
      }
      default:
        break;
    }
  }
  return { emit, finishTerminal, applyEventToTasks };
}
var init_events = __esm({
  "src/bus/events.ts"() {
    "use strict";
    init_errors();
    init_store();
    init_duty();
    init_util();
    init_store();
    init_wake_outbox();
  }
});

// src/bus/types.ts
import fs21 from "node:fs";
import path24 from "node:path";
function watchCoverageOf(home, wsKey) {
  const file = path24.join(home, "hook-state", "active-ws.json");
  let raw;
  try {
    raw = fs21.readFileSync(file, "utf8");
  } catch {
    return { status: "unknown" };
  }
  let doc;
  try {
    doc = JSON.parse(raw.charCodeAt(0) === 65279 ? raw.slice(1) : raw);
  } catch {
    return { status: "unknown" };
  }
  if (doc === null || typeof doc !== "object") return { status: "unknown" };
  const wsList = doc["ws"];
  const ts = typeof doc["ts"] === "string" ? doc["ts"] : void 0;
  if (!Array.isArray(wsList)) return { status: "unknown" };
  const keys = wsList.filter((k) => typeof k === "string").map((k) => k.replace(/\\/g, "/").trim().replace(/\/+$/, "").toLowerCase());
  const want = wsKey.replace(/\\/g, "/").trim().replace(/\/+$/, "").toLowerCase();
  return keys.includes(want) ? { status: "enrolled", ...ts !== void 0 ? { reported_at: ts } : {} } : { status: "uncovered", ...ts !== void 0 ? { reported_at: ts } : {} };
}
var init_types = __esm({
  "src/bus/types.ts"() {
    "use strict";
  }
});

// src/bus.ts
import fs22 from "node:fs";
import path25 from "node:path";
import zlib from "node:zlib";
import crypto6, { createHash as createHash2 } from "node:crypto";
function createRuntime(opts = {}) {
  const home = opts.home ?? resolveBusHome();
  const nowFn = opts.now ?? (() => Date.now());
  const st = {
    // P-0 并集迁移（§2.2）：启动时执行一次——on-duty.json(P1) → duty.json(P2)，先写 P2 成功再改名 P1；
    // 迁移清单落日志＋reconcileWarnings（对外可见＝骨架档 reconcile_warnings 字段，t-0057 §三 甲案——
    // 旧注释「bus_status 可见」曾是未验证前提，甲案落地后才成真）。此后 P1 退役（.migrated-on-duty.json 留底）。
    dutyMigration: (() => {
      try {
        return migrateOnDutyToDuty(home);
      } catch (error) {
        const detail = error instanceof Error ? error.message : String(error);
        console.log(`[agent-bus] P-0 \u8FC1\u79FB\u5931\u8D25\uFF1A${detail}`);
        return {
          performed: false,
          lines: [`\u26A0 \u8FC1\u79FB\u5931\u8D25\uFF08${detail}\uFF09\uFF1Aduty.json \u672A\u5199\u3001on-duty.json \u672A\u6539\u540D\u2014\u2014\u4E0B\u8F6E\u91CD\u542F\u8865\u8FC1`],
          reason: "migrate-threw"
        };
      }
    })(),
    /** 本进程认知的 duty.json mtime（reload/护栏的比对基准，P-0 件 3） */
    dutyMtime: dutyMtimeOf(home),
    /** 本进程认知的 principals.json mtime（findPrincipal miss 重载的比对基准——bus init 常驻期补铸身份） */
    principalsMtime: principalsMtimeOf(home),
    /** crashAfterEvent 测试钩子（startCrashAtLedger 置位，emit 落事件后模拟崩） */
    crashAfterEvent: false
  };
  for (const line of st.dutyMigration.lines) console.log(`[agent-bus] P-0 \u8FC1\u79FB\uFF1A${line}`);
  const cfgLoad = loadConfigChecked(home);
  const bootSeg = cfgLoad.cfg.bootstrap_enabled === false ? " boot=off" : "";
  const configFlags = `auto_chain=${cfgLoad.cfg.auto_chain === false ? "off" : "on"} strict=${cfgLoad.cfg.strict_session === true ? "on" : "off"} resolve_ws=${cfgLoad.cfg.resolve_ws_auto === true ? "on" : "off"} as_tag=${cfgLoad.cfg.as_tag_infer !== false ? "on" : "off"}${bootSeg} port=${cfgLoad.cfg.port}`;
  const rt = {
    home,
    status: "starting",
    opts: { scanIntervalMs: opts.scanIntervalMs ?? DEFAULTS.scanIntervalMs, ...opts },
    now: nowFn,
    isoNow: () => new Date(nowFn()).toISOString(),
    seq: null,
    hooks: null,
    principals: null,
    workspaces: null,
    duty: loadDuty(home),
    strictSession: cfgLoad.cfg.strict_session === true,
    // 严格模式（提案 §5.2，默认 off）
    resolveWsAuto: cfgLoad.cfg.resolve_ws_auto === true,
    // 解析层拟案 v2（t-0122 堂议议题③：默认 false，待 shim client_cwd 通路实测）
    asTagInfer: cfgLoad.cfg.as_tag_infer !== false,
    // 解析层拟案 v2（同议题③：默认 true，前置 availableTagsOf 已在位）
    // 批 1（v4 §3.9）：总闸默认开（auto_chain 缺省 undefined＝放行）；显式 false 才关——关闸即停，删键＋restart 回滚。
    // 六①修法 1：写了但类型非法（字符串 "false"/0）由 loadConfigChecked 显式按「关」——只有字面布尔 false 能关闸的旧病收口
    autoChain: cfgLoad.cfg.auto_chain !== false,
    chainToSidTimeoutMs: (() => {
      const v = cfgLoad.cfg.chain_to_sid_timeout_ms;
      return typeof v === "number" && Number.isFinite(v) && v > 0 ? v : DEFAULTS.chainToSidTimeoutMs;
    })(),
    chainNudgeTimeoutMs: (() => {
      const v = cfgLoad.cfg.chain_nudge_timeout_ms;
      return typeof v === "number" && Number.isFinite(v) && v > 0 ? v : DEFAULTS.chainNudgeTimeoutMs;
    })(),
    chainNudgeIntervalMs: (() => {
      const v = cfgLoad.cfg.chain_nudge_interval_ms;
      return typeof v === "number" && Number.isFinite(v) && v > 0 ? v : DEFAULTS.chainNudgeIntervalMs;
    })(),
    directedNudgeTimeoutMs: (() => {
      const v = cfgLoad.cfg.directed_nudge_timeout_ms;
      return typeof v === "number" && Number.isFinite(v) && v > 0 ? v : DEFAULTS.directedNudgeTimeoutMs;
    })(),
    // SX-01：非法值已由 loadConfigChecked 删键（按安全向 enforce），此处只取合法值
    pathGuardMode: cfgLoad.cfg.path_guard_mode === "warn" ? "warn" : "enforce",
    pathGuardAllow: Array.isArray(cfgLoad.cfg.path_guard_allow) ? cfgLoad.cfg.path_guard_allow.slice() : [],
    // RLY-01：outbox 总闸默认开（缺省 undefined＝在位）；显式 false 才回尾窗模式
    wakeOutboxEnabled: cfgLoad.cfg.wake_outbox_enabled !== false,
    ws: /* @__PURE__ */ new Map(),
    reconcileWarnings: st.dutyMigration.lines.map((l) => `P-0 \u8FC1\u79FB\uFF1A${l}`),
    startupWarnCount: 0,
    // load() 收尾定标（见 Runtime 字段注）
    deliveredStartupWarnings: /* @__PURE__ */ new Map(),
    configWarnings: cfgLoad.warnings,
    configFlags,
    lastPayloadGcAt: 0,
    load,
    scan,
    close: () => workspaceOps.close(),
    savePrincipals: () => {
      const disk = principalsMtimeOf(home);
      if (disk !== null && disk !== st.principalsMtime) {
        const fresh = loadPrincipals(home);
        const mine = new Map(rt.principals.principals.map((p) => [p.agent_id, p]));
        const merged = fresh.principals.map((p) => mine.get(p.agent_id) ?? p);
        for (const m of rt.principals.principals) {
          if (!fresh.principals.some((f) => f.agent_id === m.agent_id)) merged.push(m);
        }
        const freshIssuedKeys = new Set(fresh.issued.map((i) => `${i.ide}:${i.name}`));
        const issued = [
          ...fresh.issued,
          ...rt.principals.issued.filter((i) => !freshIssuedKeys.has(`${i.ide}:${i.name}`))
        ];
        rt.principals = {
          ...rt.principals,
          schema_version: fresh.schema_version,
          principals: merged,
          issued
        };
        st.principalsMtime = principalsMtimeOf(home);
      }
      savePrincipals(home, rt.principals);
      st.principalsMtime = principalsMtimeOf(home);
    },
    saveDuty: () => {
      const disk = dutyMtimeOf(home);
      if (disk !== st.dutyMtime) {
        throw new BusError(
          "DUTY_CONCURRENT_WRITE",
          "\u5F53\u503C\u8868\u5DF2\u88AB\u5176\u4ED6\u8FDB\u7A0B\uFF08\u603B\u7EBF\u6865\uFF09\u66F4\u65B0\u2014\u2014\u653E\u5F03\u672C\u6B21\u5199\u4EE5\u9632\u8986\u76D6\u6865\u7684\u6302\u5370/\u5FC3\u8DF3\uFF08P-0 \u5199\u9762\u62A4\u680F\uFF09\uFF1B\u8BF7\u91CD\u8BD5\u672C\u64CD\u4F5C\uFF08\u91CD\u8BD5\u524D\u4F1A\u81EA\u52A8 reload \u6700\u65B0\u8868\uFF09"
        );
      }
      saveDuty(home, rt.duty);
      st.dutyMtime = dutyMtimeOf(home);
    },
    reloadDutyIfChanged: () => {
      const disk = dutyMtimeOf(home);
      if (disk !== null && disk !== st.dutyMtime) {
        rt.duty = loadDuty(home);
      }
      st.dutyMtime = disk;
    },
    findPrincipal: (token) => {
      const h = sha256Local(token);
      let p = rt.principals.principals.find((p2) => p2.token_hash === h);
      if (!p) {
        const disk = principalsMtimeOf(home);
        if (disk !== null && disk !== st.principalsMtime) {
          rt.principals = loadPrincipals(home);
          st.principalsMtime = disk;
          p = rt.principals.principals.find((p2) => p2.token_hash === h);
        }
      }
      return p;
    },
    ensurePrincipal(token, info) {
      const found = rt.findPrincipal(token);
      if (found) return found;
      const p = {
        agent_id: `unknown-${crypto6.randomBytes(2).toString("hex")}`,
        token_hash: sha256Local(token),
        ide: info?.name ?? "unknown",
        capabilities: info ? { clientInfo: info.name, version: info.version } : void 0,
        cursor: 0,
        workspace_roots: [],
        joined: false,
        created_at: new Date(nowFn()).toISOString(),
        schema_version: SCHEMA_VERSION
      };
      rt.principals.principals.push(p);
      savePrincipals(home, rt.principals);
      st.principalsMtime = principalsMtimeOf(home);
      return p;
    },
    resolveFor(principal, param, clientCwd) {
      const displayByKey = new Map(rt.workspaces.workspaces.map((w) => [w.key, w.root]));
      return resolveWorkspace(param, principal.workspace_roots, displayByKey, {
        clientCwd,
        resolveWsAuto: rt.resolveWsAuto
      });
    },
    opStatus: (p, a, i) => opStatus(rt, p, a, i),
    opDelegate: (p, a, i) => opDelegate(rt, p, a, i),
    opClaim: (p, a, i) => opClaim(rt, p, a, i),
    opProgress: (p, a, i) => opProgress(rt, p, a, i),
    opComplete: (p, a, i) => opComplete(rt, p, a, i),
    opFail: (p, a, i) => opFail(rt, p, a, i),
    opCancel: (p, a, i) => opCancel(rt, p, a, i),
    opSeats: (p) => opSeats(rt, p),
    opLeaseTable: (p, a) => opLeaseTable(rt, p, a),
    // opCheckin 适配层统一 wrap（P2-1 跨文件 sid 一致性软警告，2026-11-28）：全局席/池席两路径
    // 的全部 return 都从这里出去，单点 wrap 免逐分支补丁。自报了 session_id 才对比（无新信息
    // 不比）；对侧无记录＝无矛盾不警告；冲突拼进 warning（不拒单——软警告哲学）。
    opCheckin: (p, a) => {
      const res = opCheckin(rt, p, a);
      if (!res.ok) return res;
      const incoming = typeof a.session_id === "string" && a.session_id.trim() !== "" ? a.session_id.trim() : void 0;
      if (incoming === void 0) return res;
      if (!/^(sess_|ses_|session[-_])/.test(incoming)) {
        const shapeWarn = `session_id \u975E\u6807\u51C6\u4F1A\u8BDD id \u5F62\u6001\uFF08\u987B sess_/ses_/session- \u524D\u7F00\u8D77\uFF09\u2014\u2014\u8DEF\u7531\u9762\u53EF\u80FD\u5931\u6548\uFF0C\u503C\u5B88\u5668 exec \u4FA7\u767D\u540D\u5355\u4F1A\u62D2\u6295\uFF08got=${incoming.slice(0, 16)}\u2026\uFF09`;
        const wsKey2 = typeof a.workspace === "string" && a.workspace.trim() !== "" ? normalizeWorkspaceRoot(a.workspace).key : void 0;
        const hint2 = sidRecordConflictHint(rt, p.agent_id, wsKey2);
        const parts = [shapeWarn, ...hint2 !== void 0 ? [hint2] : []];
        return {
          ...res,
          warning: res.warning !== void 0 ? `${res.warning}\uFF1B${parts.join("\uFF1B")}` : parts.join("\uFF1B")
        };
      }
      const wsKey = typeof a.workspace === "string" && a.workspace.trim() !== "" ? normalizeWorkspaceRoot(a.workspace).key : void 0;
      const hint = sidRecordConflictHint(rt, p.agent_id, wsKey);
      if (hint === void 0) return res;
      return { ...res, warning: res.warning !== void 0 ? `${res.warning}\uFF1B${hint}` : hint };
    },
    opCheckout: (p, a) => opCheckout(rt, p, a),
    skFor: (p, keys) => buildSK(p, keys),
    watermark: () => computeGlobalWatermark(),
    join: (p, param) => resolveAndObserve(p, param),
    quiesce: (timeoutMs) => Promise.all([...rt.ws.values()].map((w) => w.stream.quiesce(timeoutMs))).then(() => void 0),
    startCrashAtLedger: () => {
      st.crashAfterEvent = true;
    }
  };
  const sha256Local = (s) => createHash2("sha256").update(s, "utf8").digest("hex");
  let workspaceOps;
  let gatesOps;
  let skeletonOps;
  const rtIx = rt;
  const ix = () => rtIx.__internals;
  workspaceOps = wireWorkspace({ home, nowFn, rt, ix, streamOpts: opts.streamOpts });
  const { displayRootOf, registerWorkspace, observe, systemPrincipal, resolveAndObserve } = workspaceOps;
  gatesOps = wireLeaseGates({ rt });
  const { findTaskFor, checkLeaseForWrite, checkLeaseOwnerEpoch, checkLeaseSession } = gatesOps;
  skeletonOps = wireSkeletonOps({ rt, nowFn, sha256Local, resolveAndObserve, watchCoverageOf });
  const { opStatus, buildSK, computeGlobalWatermark } = skeletonOps;
  const dutyOps = wireOpsDuty({ rt, nowFn, ix, resolveAndObserve, buildSK });
  const { inferAsTagIfSingle, opSeats, opLeaseTable, opCheckin, opCheckout } = dutyOps;
  const eventsOps = wireEvents({
    rt,
    nowFn,
    st,
    spawnChainLink: (ctx, source, next, agent, sessionTag) => spawnChainLink(ctx, source, next, agent, sessionTag)
  });
  const { emit, finishTerminal, applyEventToTasks } = eventsOps;
  const taskOps = wireOpsTask({
    rt,
    nowFn,
    ix,
    resolveAndObserve,
    buildSK,
    findTaskFor,
    checkLeaseForWrite,
    checkLeaseOwnerEpoch,
    checkLeaseSession,
    inferAsTagIfSingle
  });
  const { opClaim, opProgress, opComplete, opFail, opCancel } = taskOps;
  const delegateOps = wireOpsDelegate({
    rt,
    nowFn,
    ix,
    resolveAndObserve,
    buildSK,
    emit,
    inferAsTagIfSingle
  });
  const { spawnChainLink, opDelegate } = delegateOps;
  const maintenanceOps = wireMaintenance({ rt, nowFn, emit, finishTerminal, systemPrincipal });
  rtIx.__internals = {
    registerWorkspace,
    observe,
    emit,
    finishTerminal,
    spawnChainLink,
    displayRootOf,
    scan
  };
  function load() {
    fs22.mkdirSync(home, { recursive: true });
    const revokeTxResult = reconcileRevokeTx(home, (/* @__PURE__ */ new Date()).toISOString());
    for (const agentId of revokeTxResult.done)
      rt.reconcileWarnings.push(
        `\u540A\u9500\u4E8B\u52A1\u7EED\u5220\u5B8C\u6210\uFF1Aagent_id=${agentId}\uFF08\u5D29\u6E83\u7A97\u53E3\uFF1A\u4E09\u9762\u5220\u9664\u4E2D\u9014\u6B7B\uFF0C\u5DF2\u6309 revoke-tx \u65E5\u5FD7\u5E42\u7B49\u6536\u53E3\uFF09`
      );
    for (const w of revokeTxResult.warnings) rt.reconcileWarnings.push(`\u540A\u9500\u4E8B\u52A1\u5BF9\u8D26\uFF1A${w}`);
    rt.principals = loadPrincipals(home);
    st.principalsMtime = principalsMtimeOf(home);
    rt.workspaces = loadWorkspacesFile(home);
    rt.duty = loadDuty(home);
    const cl = loadConfigChecked(home);
    rt.strictSession = cl.cfg.strict_session === true;
    rt.resolveWsAuto = cl.cfg.resolve_ws_auto === true;
    rt.asTagInfer = cl.cfg.as_tag_infer !== false;
    rt.autoChain = cl.cfg.auto_chain !== false;
    rt.configWarnings = cl.warnings;
    const bootSeg2 = cl.cfg.bootstrap_enabled === false ? " boot=off" : "";
    rt.configFlags = `auto_chain=${cl.cfg.auto_chain === false ? "off" : "on"} strict=${cl.cfg.strict_session === true ? "on" : "off"} resolve_ws=${cl.cfg.resolve_ws_auto === true ? "on" : "off"} as_tag=${cl.cfg.as_tag_infer !== false ? "on" : "off"}${bootSeg2} port=${cl.cfg.port}`;
    {
      const v = cl.cfg.chain_to_sid_timeout_ms;
      rt.chainToSidTimeoutMs = typeof v === "number" && Number.isFinite(v) && v > 0 ? v : DEFAULTS.chainToSidTimeoutMs;
    }
    {
      const v = cl.cfg.chain_nudge_timeout_ms;
      rt.chainNudgeTimeoutMs = typeof v === "number" && Number.isFinite(v) && v > 0 ? v : DEFAULTS.chainNudgeTimeoutMs;
    }
    {
      const v = cl.cfg.chain_nudge_interval_ms;
      rt.chainNudgeIntervalMs = typeof v === "number" && Number.isFinite(v) && v > 0 ? v : DEFAULTS.chainNudgeIntervalMs;
    }
    {
      const v = cl.cfg.directed_nudge_timeout_ms;
      rt.directedNudgeTimeoutMs = typeof v === "number" && Number.isFinite(v) && v > 0 ? v : DEFAULTS.directedNudgeTimeoutMs;
    }
    rt.pathGuardMode = cl.cfg.path_guard_mode === "warn" ? "warn" : "enforce";
    rt.pathGuardAllow = Array.isArray(cl.cfg.path_guard_allow) ? cl.cfg.path_guard_allow.slice() : [];
    rt.wakeOutboxEnabled = cl.cfg.wake_outbox_enabled !== false;
    rt.seq = new GlobalSeq(path25.join(home, "seq.json"));
    rt.hooks = new HooksLog(home, opts.hooksOpts);
    const seen = /* @__PURE__ */ new Set();
    const maxSeqSeen = { v: rt.seq.current };
    const maxTaskNumSeen = { v: 0 };
    const rosterIds = new Set(
      rt.principals.issued.map((i) => i.agent_id).filter((x) => typeof x === "string" && x !== "")
    );
    const collectCreatedIdsFromRow = (parsed, into) => {
      if (parsed.kind === "task.created" && parsed.task_id && typeof parsed.agent_id === "string" && rosterIds.has(parsed.agent_id)) {
        into.add(parsed.task_id);
      }
    };
    for (const w of rt.workspaces.workspaces) {
      const ctx = registerWorkspace(w.key, w.root);
      for (const warning of ctx.stream.recoveryWarnings) rt.reconcileWarnings.push(`[${w.key}] ${warning}`);
      const createdIds = /* @__PURE__ */ new Set();
      const ghosts = /* @__PURE__ */ new Set();
      let dupEventIds = 0;
      const rawIds = /* @__PURE__ */ new Set();
      const { recovered, truncatedTail, gapSegments } = ctx.stream.replay(
        seen,
        ctx.snapshot.coveredSeq,
        (ev, isCurrent) => {
          if (!isCurrent) return;
          if (rawIds.has(ev.event_id)) dupEventIds += 1;
          else rawIds.add(ev.event_id);
          const aid = ev.agent_id;
          if (typeof aid === "string" && aid !== "" && aid !== "system" && !rosterIds.has(aid))
            ghosts.add(aid);
          collectCreatedIdsFromRow(ev, createdIds);
        }
      );
      if (truncatedTail) rt.reconcileWarnings.push(`[${w.key}] events.jsonl \u672B\u5C3E\u622A\u65AD\u884C\u5DF2\u5BB9\u5FCD`);
      if (gapSegments.length > 0) {
        rt.reconcileWarnings.push(
          `[${w.key}] \u5FEB\u7167\u8986\u76D6\u6C34\u4F4D ${ctx.snapshot.coveredSeq} \u4E4B\u540E\u7684\u5DF2\u7D22\u5F15\u5C01\u6BB5\u5DF2\u8865\u5165\u91CD\u653E\u9762\uFF1A${gapSegments.join("\u3001")}\uFF08HX-04 \u5D29\u70B9\u4E09\u7A97\u53E3\uFF0Ct-0483\uFF09`
        );
      }
      if (ghosts.size > 0 || dupEventIds > 0) {
        rt.reconcileWarnings.push(
          `[${w.key}] \u5916\u6765\u4EE3\u5199\u5165\uFF1A${ghosts.size} \u4E2A\u975E\u672C home \u8EAB\u4EFD\u3001${dupEventIds} \u6761 event_id \u91CD\u590D\uFF08R-A7\uFF1B\u91CD\u653E\u53BB\u91CD\u4F1A\u6298\u53E0\u8FD9\u4E9B\u884C\uFF09`
        );
      }
      for (const ev of recovered) {
        if (ev.seq > maxSeqSeen.v) maxSeqSeen.v = ev.seq;
      }
      const beforeRebuild = ctx.tasks.size;
      const beforeJson = /* @__PURE__ */ new Map();
      const touchedIds = /* @__PURE__ */ new Set();
      const snapBefore = (id) => {
        if (id === void 0 || touchedIds.has(id)) return;
        touchedIds.add(id);
        const t = ctx.tasks.get(id);
        if (t !== void 0) beforeJson.set(id, stableJsonOf(t));
      };
      let rebuiltFromEvents = 0;
      let hydrationFailures = 0;
      let firstHydrationFailSeq = null;
      const failedHydrationSeqs = /* @__PURE__ */ new Set();
      const digestMapFile = path25.join(w.root, ".agent-bus", "events", "payload-digests.jsonl");
      const payloadDigestMap = /* @__PURE__ */ new Map();
      try {
        for (const line of fs22.readFileSync(digestMapFile, "utf8").split("\n")) {
          if (line.trim() === "") continue;
          try {
            const row = JSON.parse(line);
            if (row.event_id && row.intent_head) payloadDigestMap.set(row.event_id, row.intent_head);
          } catch {
          }
        }
      } catch {
      }
      for (const ev of recovered) {
        if (ev.payload === void 0 && typeof ev.payload_ref === "string" && ev.payload_ref !== "") {
          const refPath = resolvePayloadRef(path25.join(w.root, ".agent-bus"), ev.payload_ref);
          try {
            if (refPath === void 0) throw new Error("payload_ref \u8D8A\u51FA <ws>/.agent-bus/ \u8FB9\u754C\uFF0C\u62D2\u8BFB");
            ev.payload = JSON.parse(fs22.readFileSync(refPath, "utf8"));
          } catch (e) {
            const digest = payloadDigestMap.get(String(ev.event_id ?? ""));
            if (digest !== void 0) {
              ev.payload = { intent: `${digest}\u2026\u2026\uFF08\u5916\u7F6E\u8F7D\u8377\u5DF2\u6309\u56FA\u5316\u6458\u8981 GC\uFF0C\u672C\u884C\u4E3A\u6458\u8981\u6062\u590D\u7684\u964D\u7EA7 intent\uFF09` };
            } else {
              hydrationFailures += 1;
              if (hydrationFailures === 1) firstHydrationFailSeq = ev.seq ?? null;
              failedHydrationSeqs.add(String(ev.seq));
            }
          }
        }
        if (ev.seq <= ctx.snapshot.coveredSeq) continue;
        if (ev.kind.startsWith("task.")) {
          if (ev.kind === "task.created" && failedHydrationSeqs.has(String(ev.seq))) continue;
          const had = ctx.tasks.has(ev.task_id);
          snapBefore(ev.task_id);
          applyEventToTasks(ctx, ev);
          if (!had && ctx.tasks.has(ev.task_id)) rebuiltFromEvents += 1;
        }
      }
      const rebuiltUpdatedIds = /* @__PURE__ */ new Set();
      for (const [id, b] of beforeJson) {
        const t = ctx.tasks.get(id);
        if (t !== void 0 && b !== stableJsonOf(t)) rebuiltUpdatedIds.add(id);
      }
      if (rebuiltFromEvents > 0) {
        rt.reconcileWarnings.push(
          `[${w.key}] \u5FEB\u7167 ${beforeRebuild} \u6761\uFF0F\u4E8B\u4EF6\u91CD\u5EFA\u8865\u5168 ${rebuiltFromEvents} \u6761\u4EFB\u52A1\u6001\uFF08\u786C\u6740\u7A97\u53E3\u4E22\u5931\uFF0C\u5DF2\u6309\u4E8B\u4EF6\u6D41\u91CD\u5EFA\u2014\u2014P0 \u7F3A\u9677 t-0051 \u4FEE\u590D\uFF0C\u4E0D\u9759\u9ED8\uFF09`
        );
      }
      if (rebuiltUpdatedIds.size > 0) {
        rt.reconcileWarnings.push(
          `[${w.key}] \u5FEB\u7167\u72B6\u6001\u9648\u65E7\uFF0C\u4E8B\u4EF6\u6D41\u4FEE\u6B63 ${rebuiltUpdatedIds.size} \u6761\u4EFB\u52A1\u6001\uFF08\u4EC5\u72B6\u6001\u63A8\u8FDB\uFF0C\u6761\u76EE\u5DF2\u5728\uFF09`
        );
      }
      if (hydrationFailures > 0) {
        if (hydrationFailures > 0) {
          rt.reconcileWarnings.push(
            `[${w.key}] \u5916\u7F6E\u8F7D\u8377\u6C34\u5408\u5931\u8D25 \xD7${hydrationFailures}\uFF08\u6700\u65E9 seq=${firstHydrationFailSeq ?? "?"}\uFF1B\u6C34\u5408\u5931\u8D25\u7684 task.created \u5DF2\u62D2\u5EFA\u4E0D\u9759\u9ED8\u9519\u5EFA\u2014\u2014\u5916\u7F6E\u8F7D\u8377\u4E03\u65E5\u56FA\u5316\u6458\u8981\u540E GC\uFF1A\u5EFA\u5355\u6709\u6458\u8981\u53EF\u964D\u7EA7\u6062\u590D\uFF0C\u5B8C\u6210/\u8FDB\u5EA6\u5220\u65F6\u4E0D\u7559\u6458\u8981\u3014\u5916\u5BA1\u5224\u8BFB\u5377\u516D\u2462\u3015\uFF09`
          );
        }
      }
      let maxRawSeq = 0;
      const busDirAbs = path25.join(w.root, ".agent-bus");
      const segFiles = fs22.readdirSync(busDirAbs).filter((n) => /^events(-\d+)?\.jsonl$/.test(n)).map((n) => path25.join(busDirAbs, n));
      const segMetas = ctx.stream.segmentsInfo();
      const createdUpperBound = segMetas.reduce(
        (n, m) => n + (typeof m.created_count === "number" ? m.created_count : Number.POSITIVE_INFINITY),
        0
      );
      const needFullScan = !(createdUpperBound <= ctx.tasks.size);
      if (needFullScan) {
        for (const seg of segFiles) {
          if (!fs22.existsSync(seg)) continue;
          if (path25.basename(seg) === "events.jsonl") continue;
          readJsonlStream(seg, {
            preFilter: '"task.created"',
            onRow: (row) => {
              collectCreatedIdsFromRow(row, createdIds);
            }
          });
        }
      }
      for (const sm of ctx.stream.segmentsInfo()) {
        if (typeof sm.max_seq === "number" && sm.max_seq > maxRawSeq) maxRawSeq = sm.max_seq;
      }
      let archiveFiles = [];
      try {
        archiveFiles = fs22.readdirSync(path25.join(busDirAbs, "archive")).filter((n) => isArchiveName(n));
      } catch {
      }
      for (const n of archiveFiles) {
        let raw = "";
        try {
          raw = zlib.gunzipSync(fs22.readFileSync(path25.join(busDirAbs, "archive", n))).toString("utf8");
        } catch {
          continue;
        }
        for (const line of raw.split("\n")) {
          if (line === "" || !line.includes('"task.created"')) {
            const m0 = /"seq":(\d+)/.exec(line);
            if (m0) {
              const v0 = Number(m0[1]);
              if (v0 > maxRawSeq) maxRawSeq = v0;
            }
            continue;
          }
          try {
            const parsed = JSON.parse(line);
            collectCreatedIdsFromRow(parsed, createdIds);
            if (typeof parsed.seq === "number" && parsed.seq > maxRawSeq) maxRawSeq = parsed.seq;
          } catch {
          }
        }
      }
      const missingTasks = [...createdIds].filter((id) => !ctx.tasks.has(id));
      if (missingTasks.length > 0) {
        rt.reconcileWarnings.push(
          `[${w.key}] \u4E8B\u4EF6\u6D41\u6709 ${createdIds.size} \u6761 task.created\u3001\u91CD\u5EFA\u540E\u7F3A ${missingTasks.length} \u6761\u4E0D\u5728\u4EFB\u52A1\u8868\uFF08\u7591\u4F3C\u5FEB\u7167\u635F\u574F\uFF09\uFF1A${missingTasks.join("\u3001")}`
        );
      }
      for (const id of ctx.tasks.keys()) {
        const m = /^t-(\d+)$/.exec(id);
        if (m && Number(m[1]) > maxTaskNumSeen.v) maxTaskNumSeen.v = Number(m[1]);
      }
      for (const id of createdIds) {
        const m = /^t-(\d+)$/.exec(id);
        if (m && Number(m[1]) > maxTaskNumSeen.v) maxTaskNumSeen.v = Number(m[1]);
      }
      if (maxRawSeq > maxSeqSeen.v) maxSeqSeen.v = maxRawSeq;
      {
        let rebuiltLinks = 0;
        for (const ev of recovered) {
          if (!ev.kind.startsWith("task.")) continue;
          if (!["task.completed", "task.failed", "task.cancelled", "task.expired"].includes(ev.kind))
            continue;
          const nx = ev.payload?.["chain_next"];
          if (nx === null || typeof nx !== "object") continue;
          const src = ctx.tasks.get(ev.task_id);
          if (src === void 0 || src.chain === void 0) continue;
          if (existingLinkOf(ctx, src.task_id) !== null) continue;
          try {
            const nxRec = nx;
            const pl = ev.payload;
            const findings = pl?.["findings"];
            const built = spawnChainLink(
              ctx,
              src,
              {
                kind: nxRec.kind,
                ...nxRec.intent !== void 0 ? { intent: nxRec.intent } : {},
                ...Array.isArray(findings) ? { findings } : {}
              },
              systemPrincipal()
            );
            if (built !== null) rebuiltLinks += 1;
          } catch (e) {
            const msg = e instanceof Error ? e.message : String(e);
            rt.reconcileWarnings.push(`[${w.key}] \u94FE\u5355\u8865\u5EFA\u5931\u8D25\uFF08\u6E90\u5355 ${src.task_id}\uFF09\uFF1A${msg}`);
          }
        }
        if (rebuiltLinks > 0)
          rt.reconcileWarnings.push(
            `[${w.key}] \u94FE\u5355\u8865\u5EFA ${rebuiltLinks} \u5F20\uFF08\u5D29\u6E83\u7A97\u53E3\uFF1A\u7EC8\u6001\u884C\u5728\u3001\u63A5\u7EED\u5355\u672A\u5EFA\uFF0C\u5DF2\u6309 chain_next \u81EA\u6108\uFF09`
          );
      }
      const terminalEvents = recovered.filter(
        (e) => e.kind.startsWith("task.completed") || e.kind.startsWith("task.failed") || e.kind.startsWith("task.cancelled") || e.kind.startsWith("task.expired")
      );
      const rec = ctx.ledger.reconcile(terminalEvents, (tid) => ctx.tasks.get(tid));
      if (rec.inserted > 0) {
        rt.reconcileWarnings.push(
          `[${w.key}] \u53F0\u8D26\u7F3A ${rec.inserted} \u884C\uFF08\u5D29\u6E83\u7A97\u53E3\uFF09\uFF0C\u5DF2\u6309\u6D3B\u8DC3\u6BB5\u7EC8\u6001\u4E8B\u4EF6\u8865\u63D2\u81EA\u6108`
        );
      }
      ctx.snapshot.maybeWrite([...ctx.tasks.values()], nowFn(), true);
    }
    if (rt.wakeOutboxEnabled) {
      for (const ctx of rt.ws.values()) {
        const createdSeqOf = /* @__PURE__ */ new Map();
        for (const t of ctx.tasks.values()) {
          if (["completed", "failed", "cancelled", "expired"].includes(t.status)) continue;
          createdSeqOf.set(t.task_id, 0);
        }
        for (const ev of ctx.stream.events) {
          if (ev.kind !== "task.created") continue;
          if (typeof ev.task_id !== "string") continue;
          if (!createdSeqOf.has(ev.task_id)) continue;
          createdSeqOf.set(ev.task_id, Number.isFinite(ev.seq) ? ev.seq : 0);
        }
        const ledgerFacts = /* @__PURE__ */ new Map();
        for (const t of ctx.tasks.values()) {
          const createdMs = Date.parse(t.created_at);
          ledgerFacts.set(t.task_id, {
            status: t.status,
            targetAgent: t.delegatee,
            createdSeq: createdSeqOf.get(t.task_id) ?? 0,
            createdMs: Number.isFinite(createdMs) ? createdMs : NaN
          });
        }
        const rec = reconcileOutbox(ctx.root, ctx.key, ledgerFacts, rt.isoNow(), nowFn());
        if (rec.rebuilt.length > 0)
          rt.reconcileWarnings.push(
            `[${ctx.key}] outbox \u5BF9\u8D26\u8865\u5EFA ${rec.rebuilt.length} \u6761\u6295\u9012\uFF08\u5D29\u6E83\u7A97\u53E3\uFF1A\u4E8B\u4EF6\u5DF2\u843D\u3001\u6295\u9012\u610F\u56FE\u7F3A\u5931/\u672A\u5347\uFF0C\u5DF2\u91CD\u5EFA\u4E3A pending\uFF09`
          );
        if (rec.dropped.length > 0)
          rt.reconcileWarnings.push(
            `[${ctx.key}] outbox \u5BF9\u8D26\u4E22\u5F03 ${rec.dropped.length} \u6761\u5E7D\u7075\u6295\u9012\uFF08prepared \u65E0\u5BF9\u5E94 task.created\u2014\u2014\u5D29\u5728\u4E24\u6B65\u4E4B\u95F4\uFF0C\u5355\u4E0D\u5B58\u5728\uFF09`
          );
        if (rec.ackedTerminal.length > 0)
          rt.reconcileWarnings.push(
            `[${ctx.key}] outbox \u5BF9\u8D26\u7ED3\u6E05 ${rec.ackedTerminal.length} \u6761\u7EC8\u6001\u5355\u6295\u9012\uFF08\u5DF2 completed/failed/cancelled/expired\u2014\u2014\u6295\u4E86\u662F\u50F5\u5C38\u5524\u9192\uFF0Ct-0469 \u5B9E\u951A\uFF09`
          );
        if (rec.skippedStale.length > 0)
          rt.reconcileWarnings.push(
            `[${ctx.key}] outbox \u5BF9\u8D26\u8DF3\u8FC7 ${rec.skippedStale.length} \u6761\u8D8A\u7A97\u6D3B\u5355\uFF08created \u65E9\u4E8E\u56DE\u586B\u7A97 ${Math.round(BACKFILL_WINDOW_MS / 36e5)}h\u2014\u2014\u5F52\u6C60/\u50AC\u529E\u9762\uFF0C\u542F\u52A8\u65F6\u4E0D\u590D\u6D3B\u6295\u9012\uFF09`
          );
        for (const p of rec.problems) rt.reconcileWarnings.push(`[${ctx.key}] outbox\uFF1A${p}`);
      }
    }
    rt.seq.advanceTo(maxSeqSeen.v);
    rt.seq.advanceTaskCounter(maxTaskNumSeen.v);
    rt.seq.persist();
    for (const ctx of rt.ws.values()) {
      emit(ctx, { kind: "bus.started", agent_id: "system", payload: { pid: process.pid, version: VERSION } });
    }
    rt.status = "ready";
    rt.startupWarnCount = rt.reconcileWarnings.length;
  }
  function scan() {
    const now = nowFn();
    for (const ctx of rt.ws.values()) {
      for (const task of [...ctx.tasks.values()]) {
        if (isTerminal(task.status)) continue;
        if (maintenanceOps.leaseExpire(ctx, task, now)) continue;
        if (maintenanceOps.chainRedirect(ctx, task, now)) continue;
        maintenanceOps.nudge(ctx, task, now);
        maintenanceOps.idleTtl(ctx, task, now);
      }
      for (const t of [...ctx.tasks.values()]) {
        if (t.nudge !== true || isTerminal(t.status)) continue;
        const src = t.parent_id !== void 0 ? ctx.tasks.get(t.parent_id) : void 0;
        if (src === void 0) continue;
        const srcRevived = (src.status === "claimed" || src.status === "working") && src.lease_owner !== void 0 && src.lease_owner !== "";
        if (srcRevived || isTerminal(src.status)) {
          t.status = "cancelled";
          t.lease_owner = void 0;
          t.lease_expires = void 0;
          t.active_files = [];
          t.last_activity_ms = nowFn();
          finishTerminal(
            ctx,
            t,
            "cancelled",
            { reason: "nudge_auto_revoked", nudge_source: src.task_id, source_status: src.status },
            systemPrincipal()
          );
        }
      }
      ctx.snapshot.maybeWrite([...ctx.tasks.values()], now);
      if (rt.wakeOutboxEnabled) {
        try {
          const sw = sweepOutboxTerminal(ctx.root, ctx.tasks, rt.isoNow(), now);
          if (sw.acked.length > 0)
            rt.reconcileWarnings.push(
              `[${ctx.key}] outbox \u8FD0\u884C\u671F\u515C\u5E95\u7ED3\u6E05 ${sw.acked.length} \u6761\u7EC8\u6001\u6295\u9012\uFF08ack \u5165\u53E3\u6F0F\u70B9\u81EA\u6108\uFF09`
            );
          for (const pr of sw.problems) rt.reconcileWarnings.push(`[${ctx.key}] outbox \u626B\u63CF\uFF1A${pr}`);
        } catch (e) {
          rt.reconcileWarnings.push(
            `[${ctx.key}] outbox \u8FD0\u884C\u671F\u515C\u5E95\u5931\u8D25\uFF08\u4E0D\u963B\u65AD\u626B\u63CF\uFF09\uFF1A${e instanceof Error ? e.message : String(e)}`
          );
        }
      }
    }
    if (now - rt.lastPayloadGcAt > 36e5) {
      rt.lastPayloadGcAt = now;
      let gcRemoved = 0;
      let gcDigested = 0;
      for (const ctx of rt.ws.values()) {
        const r = gcExternalPayloadsWithDigest(ctx.root);
        gcRemoved += r.removed;
        gcDigested += r.digested;
      }
      if (gcRemoved > 0)
        rt.reconcileWarnings.push(
          `[payload-gc] \u5916\u7F6E payload \u56FA\u5316\u6458\u8981\u540E\u6E05\u7406 ${gcRemoved} \u4E2A\uFF08\u6458\u8981\u6062\u590D\u9762 ${gcDigested} \u6761\u2014\u2014payload-digests.jsonl \u6C38\u7EED\uFF09`
        );
    }
    rt.seq.persist();
    rt.savePrincipals();
    saveWorkspacesFile(home, rt.workspaces);
  }
  fs22.mkdirSync(home, { recursive: true });
  rt.principals = loadPrincipals(home);
  st.principalsMtime = principalsMtimeOf(home);
  rt.workspaces = loadWorkspacesFile(home);
  rt.seq = new GlobalSeq(path25.join(home, "seq.json"));
  rt.hooks = new HooksLog(home);
  return rt;
}
var pkgOf, VERSION;
var init_bus = __esm({
  "src/bus.ts"() {
    "use strict";
    init_store();
    init_base();
    init_deploy();
    init_workspace();
    init_ops_skeleton();
    init_workspace2();
    init_lease_gates();
    init_ops_duty();
    init_ops_task();
    init_ops_delegate();
    init_maintenance();
    init_events();
    init_home();
    init_sensitive_gate();
    init_chain();
    init_util();
    init_duty();
    init_errors();
    init_sensitive_gate();
    init_path_guard();
    init_wake_outbox();
    init_path_guard();
    init_util();
    init_types();
    init_types();
    pkgOf = JSON.parse(fs22.readFileSync(new URL("../package.json", import.meta.url), "utf8"));
    VERSION = pkgOf.version ?? "0.0.0";
  }
});

// src/digest.ts
function digestToCompactLine(d) {
  const parts = [
    `seq=${d.seq}`,
    `new=${d.new}`,
    `pending=${d.pending}`,
    `status=${d.task_status}`
  ];
  if (d.holding && d.holding.length > 0) parts.push(`holding=${d.holding.join(",")}`);
  const du = d.delegated_updates;
  if (du) {
    const groupOf = (key) => {
      const v = du[key];
      if (Array.isArray(v) && v.length > 0) {
        const ids = v.map((x) => typeof x === "string" ? x : x.task_id);
        parts.push(`${key}=${ids.join(",")}`);
      }
    };
    groupOf("done");
    groupOf("failed");
    groupOf("expired");
    groupOf("cancelled");
  }
  if ("workspaces" in d && d.workspaces !== void 0) {
    const ws = d.workspaces;
    if (ws && Object.keys(ws).length > 0) parts.push(`ws=${Object.keys(ws).length}`);
  }
  if ("recent_events" in d && Array.isArray(d.recent_events) && d.recent_events.length > 0) {
    parts.push(`recent=${d.recent_events.length}`);
  }
  if (d.ambiguous) parts.push(`ambiguous=1`);
  parts.push(`hint=bus_status`);
  return parts.join(" ");
}
function dualCarrier(d) {
  return { structured: d, compact: digestToCompactLine(d) };
}
var init_digest = __esm({
  "src/digest.ts"() {
    "use strict";
  }
});

// src/tools.ts
import { z } from "zod";
function selfReportFrom(toolCtx) {
  void toolCtx;
  return {};
}
function wrapToolResult(digest, opPayload) {
  const carrier = dualCarrier(digest);
  const content = [{ type: "text", text: carrier.compact }];
  if (opPayload !== void 0) content.push({ type: "text", text: JSON.stringify(opPayload) });
  return { content, structuredContent: carrier.structured };
}
function formatErrorText(code, message, details) {
  const lines = splitHeadline(message, details);
  const promoted = lines.length > 1 && lines[1] === details["advice"];
  const rest = { ...details };
  if (promoted) delete rest["advice"];
  const slim = slimDetails(rest);
  const body = lines.join("\n");
  return `ERROR ${code}: ${body}${slim !== void 0 ? ` | ${slim}` : ""}`;
}
function splitHeadline(message, details = {}) {
  const oneLine = message.replace(/\r?\n+/g, " ").trim();
  const cut = oneLine.indexOf("\u2014\u2014");
  if (cut > 0) {
    const head = oneLine.slice(0, cut).trim();
    const tail = oneLine.slice(cut + 2).trim();
    if (head !== "" && tail !== "") return [head, tail];
  }
  const advice = typeof details["advice"] === "string" ? details["advice"].trim() : "";
  if (advice !== "" && !oneLine.includes(advice)) return [oneLine, advice];
  return [oneLine];
}
function slimDetails(details) {
  const keys = Object.keys(details);
  if (keys.length === 0) return void 0;
  const out = {};
  const notes = [];
  for (const k of keys) {
    const v = details[k];
    if (Array.isArray(v) && v.length > DETAIL_LIST_KEEP) {
      out[k] = v.slice(0, DETAIL_LIST_KEEP);
      notes.push(`${k} \u53E6\u6709 ${v.length - DETAIL_LIST_KEEP} \u4E2A\u672A\u5217`);
    } else {
      out[k] = v;
    }
  }
  const body = JSON.stringify(out);
  return notes.length > 0 ? `${body}\uFF08${notes.join("\uFF1B")}\uFF09` : body;
}
function wrapSuccess(rt, principal, digest, opPayload, toolName) {
  void rt;
  void principal;
  void toolName;
  return wrapToolResult(digest, opPayload);
}
function wrapError(rt, principal, scopeKeys, e) {
  const isBus = e instanceof BusError;
  const code = isBus ? e.code : "VALIDATION_ERROR";
  const message = e instanceof Error ? e.message : String(e);
  const details = isBus ? e.details : {};
  const out = {
    isError: true,
    content: [{ type: "text", text: formatErrorText(code, message, details) }]
  };
  if (rt && principal) {
    try {
      out.structuredContent = rt.skFor(principal, scopeKeys);
    } catch {
    }
  }
  return out;
}
function registerBusTools(mcp, getRt) {
  const wsParam = {
    workspace_root: z.string().optional().describe("\u9879\u76EE\u6839\u7EDD\u5BF9\u8DEF\u5F84\uFF1B\u552F\u4E00\u5DE5\u4F5C\u533A\u53EF\u7701\u7565"),
    client_cwd: z.string().optional().describe("\u5BA2\u6237\u7AEF cwd\uFF08shim \u81EA\u52A8\u9644\u5E26\uFF09")
  };
  mcp.registerTool(
    "bus_status",
    {
      description: "\u62C9\u589E\u91CF\u3001\u5F85\u529E\u3001\u6301\u6709\u5355\u4E0E\u59D4\u6D3E\u7ED3\u679C\uFF0C\u5E76\u7EED\u7EA6\uFF1B\u552F\u4E00\u63A8\u8FDB cursor \u7684\u5DE5\u5177\u3002",
      inputSchema: z.object({ since: z.number().int().nonnegative().optional().describe("\u589E\u91CF\u6E38\u6807\uFF1B0\uFF1D\u81EA\u4E3E"), presence: z.boolean().optional().describe("true \u9644\u5728\u573A\u6295\u5F71"), skill: z.enum(["brief", "full"]).optional().describe("SKILL \u6863\u4F4D\uFF1B\u9ED8\u8BA4 brief"), ...wsParam, ...asTagParam })
    },
    async (args, toolCtx) => {
      const rt = getRt();
      let principal = null;
      let scopeKeys = [];
      try {
        principal = requirePrincipal(rt, toolCtx);
        const res = rt.opStatus(principal, args, selfReportFrom(toolCtx));
        scopeKeys = [...principal.workspace_roots];
        const { state_digest: _d, ...payload } = res;
        void _d;
        return wrapSuccess(rt, principal, res.state_digest, payload, "bus_status");
      } catch (e) {
        return wrapError(rt, principal, scopeKeys, e);
      }
    }
  );
  mcp.registerTool(
    "bus_delegate",
    {
      description: "\u59D4\u6D3E\u4EFB\u52A1\uFF1B\u65E5\u5E38\u7528 preset=simple\uFF0C\u590D\u6838\u7528 review\uFF0C\u81EA\u4E3B\u94FE\u7528 chain\u3002",
      inputSchema: z.object({
        to: z.string().describe("\u76EE\u6807 agent_id"),
        intent: z.string().describe("\u5B8C\u6574\u4EFB\u52A1\u4E0A\u4E0B\u6587"),
        preset: z.enum(["simple", "review", "chain"]).optional().describe("\u5EFA\u5355\u9884\u8BBE\uFF1B\u9ED8\u8BA4 simple"),
        context_ref: z.string().optional().describe("\u4E0A\u4E0B\u6587\u6587\u4EF6"),
        ttl: z.number().int().positive().optional().describe("\u7A7A\u95F2 TTL \u79D2"),
        parent_id: z.string().optional().describe("\u7236\u4EFB\u52A1 id"),
        cross_project: z.boolean().optional().describe("\u8DE8\u9879\u76EE\u534F\u8C03\u5355"),
        review_tier: z.enum(["L0-self", "L1-lead", "L2-second"]).optional().describe("\u590D\u6838\u6863\u4F4D\uFF1Breview/chain \u5FC5\u586B"),
        verdict_required: z.boolean().optional().describe("\u5B8C\u6210\u987B\u4EA4\u88C1\u51B3"),
        auto_next: z.boolean().optional().describe("\u5F00\u81EA\u4E3B\u94FE\uFF1Bchain \u9884\u8BBE\u81EA\u52A8\u7F6E true"),
        reviewer: z.object({ to: z.string(), tier: z.enum(["L0-self", "L1-lead", "L2-second"]).optional() }).optional().describe("\u94FE\u590D\u6838\u65B9\uFF1Bchain \u5FC5\u586B"),
        acceptance: z.array(z.string()).optional().describe("\u9A8C\u6536\u5224\u636E\uFF0C\u6700\u591A 3 \u6761"),
        ...wsParam,
        ...asTagParam
      })
    },
    async (args, toolCtx) => {
      const rt = getRt();
      let principal = null;
      let scopeKeys = [];
      try {
        principal = requirePrincipal(rt, toolCtx);
        const res = rt.opDelegate(principal, args, selfReportFrom(toolCtx));
        const { state_digest, ...payload } = res;
        void state_digest;
        return wrapSuccess(rt, principal, res.state_digest, payload, "bus_delegate");
      } catch (e) {
        return wrapError(rt, principal, scopeKeys, e);
      }
    }
  );
  mcp.registerTool(
    "bus_claim",
    {
      description: "\u539F\u5B50\u8BA4\u9886\u4EFB\u52A1\uFF1A\u5199\u79DF\u7EA6\uFF08\u7F3A\u7701 600s\uFF0C\u53EF lease_ms \u6307\u5B9A \u22643600s\u2014\u2014\u843D\u4EFB\u52A1\u4E0A\u4E09\u7EED\u7EA6\u70B9\u8DDF\u968F\uFF09\uFF0Bepoch+1\uFF0C\u8FD4\u56DE\u4EFB\u52A1\u4E0A\u4E0B\u6587\u3001\u5DF2\u6709 artifact \u5217\u8868\u4E0E\u6700\u540E\u4E00\u4E2A\u5B8C\u6574 artifact\uFF08\u63A5\u624B\u4ECE\u6700\u5927 n \u7EED\u53F7\uFF09\u3002ready/blocked \u624D\u53EF\u8BA4\u9886\u3002\u8BA4\u9886\u524D\u5148\u786E\u8BA4\u65E0\u4EBA\u5728\u6301\uFF1A\u7528 bus_status \u7684 events \u589E\u91CF\u7A97\u6838\u5BF9\u8BE5\u5355\u6700\u8FD1\u7684 task.claimed\uFF0Ftask.lease_expired \u884C\uFF08holding/lease_owner \u53EA\u663E\u81EA\u5DF1\u7684\u6301\u5355\uFF0C\u522B\u4EBA\u7684\u79DF\u7EA6\u770B\u677F\u4E0D\u53EF\u89C1\uFF09\u2014\u2014\u5DF2\u88AB\u6301\u79DF\u7684\u5355\u4E0D\u5F97\u5C1D\u8BD5\u8BA4\u9886\uFF0C\u649E\u8F66\u9762\u9760\u786E\u8BA4\u800C\u975E\u8BD5\u9519\uFF1B\u79DF\u7EA6\u8FC7\u671F\u56DE ready \u540E\u518D\u8BA4\u9886\u5373\u5408\u6CD5\u63A5\u624B\uFF08E2 EV-09 \u5FA1\u6279\u8865\u53E5 2026-11-25\uFF0C\u6307\u8DEF\u9762\u6309 dsh \u4E00\u624B\u6838\u9A8C\u4FEE\u6B63\uFF09\u3002",
      inputSchema: z.object({ task_id: z.string().describe("\u4EFB\u52A1 id"), lease_ms: z.number().int().positive().max(36e5).optional().describe("\u79DF\u7EA6\u65F6\u957F ms\uFF08\u22643600000\uFF1B\u7F3A\u7701 600s\u3002\u8BA4\u9886\u5373\u5B9A\uFF0C\u540E\u7EED\u7EED\u7EA6\u8DDF\u968F\u2014\u2014\u957F\u5BA1\u5355\u7C7B\u4EFB\u52A1\u8BBE\u5927\u9632\u9759\u9ED8\u65AD\u79DF\uFF09"), ...wsParam, ...asTagParam })
    },
    async (args, toolCtx) => {
      const rt = getRt();
      let principal = null;
      let scopeKeys = [];
      try {
        principal = requirePrincipal(rt, toolCtx);
        const res = rt.opClaim(principal, args, selfReportFrom(toolCtx));
        const { state_digest, ...payload } = res;
        void state_digest;
        return wrapSuccess(rt, principal, res.state_digest, payload, "bus_claim");
      } catch (e) {
        return wrapError(rt, principal, scopeKeys, e);
      }
    }
  );
  mcp.registerTool(
    "bus_progress",
    {
      description: "\u5199\u8FDB\u5EA6\u5E76\u987A\u5E26\u7EED\u7EA6\u79DF\u7EA6\u3001\u5237\u65B0\u7A7A\u95F2 TTL\u3002files_touched \u5E76\u5165\u51B2\u7A81\u68C0\u6D4B\u96C6\uFF1Bstatus=blocked \u4E3B\u52A8\u8BA9\u51FA\uFF08\u6E05\u79DF\u7EA6\uFF0C\u4EFB\u52A1\u7ACB\u5373\u53EF\u88AB\u4ED6\u4EBA\u8BA4\u9886\uFF09\u3002artifact_ref \u53EA\u5F15\u7528\u5DF2\u843D\u76D8\u6587\u4EF6\u3002",
      inputSchema: z.object({
        task_id: z.string().describe("\u4EFB\u52A1 id"),
        summary: z.string().optional().describe("\u8FDB\u5EA6\u6458\u8981\uFF08\u51E0\u5341\u5B57\u8282\uFF09"),
        artifact_ref: z.string().optional().describe("\u5DF2\u843D\u76D8\u4EA7\u7269\u7EDD\u5BF9\u8DEF\u5F84\uFF08\u6B63\u659C\u6760\uFF09"),
        files_touched: z.array(z.string()).optional().describe("\u672C\u9636\u6BB5\u6539\u52A8\u7684\u6587\u4EF6"),
        status: z.enum(["blocked"]).optional().describe("blocked\uFF1D\u4E3B\u52A8\u8BA9\u51FA"),
        ...wsParam,
        ...asTagParam
      })
    },
    async (args, toolCtx) => {
      const rt = getRt();
      let principal = null;
      let scopeKeys = [];
      try {
        principal = requirePrincipal(rt, toolCtx);
        const res = rt.opProgress(principal, args, selfReportFrom(toolCtx));
        const { state_digest, ...payload } = res;
        void state_digest;
        return wrapSuccess(rt, principal, res.state_digest, payload, "bus_progress");
      } catch (e) {
        return wrapError(rt, principal, scopeKeys, e);
      }
    }
  );
  mcp.registerTool(
    "bus_complete",
    {
      description: "\u6536\u5C3E\u5B8C\u6210\uFF08\u4EC5\u79DF\u7EA6\u6301\u6709\u8005\uFF09\uFF1A\u5199\u7EC8\u6001\u4E8B\u4EF6\uFF0C\u8FDB\u59D4\u6D3E\u65B9 delegated_updates\u3002result_ref \u5FC5\u987B\u662F\u5DF2\u843D\u76D8\u6587\u4EF6\u3002",
      inputSchema: z.object({
        task_id: z.string().describe("\u4EFB\u52A1 id"),
        result_ref: z.string().describe("\u7ED3\u679C\u6587\u4EF6\u7EDD\u5BF9\u8DEF\u5F84"),
        summary: z.string().optional().describe("\u7ED3\u679C\u6458\u8981\uFF08\u53F0\u8D26\u7559\u9996 80B\uFF09\u3002\u88C1\u51B3\u5355\u82E5\u4E0D\u4EE5\u88C1\u51B3\u8BCD\u6253\u5934\uFF0C\u603B\u7EBF\u4F1A\u62FC\u3010\u88C1\u51B3\u8BCD\u3011P0\xD7n P1\xD7n P2\xD7n <\u9996\u6BB5\u6216\u6587\u4EF6\u540D> \u5728\u6700\u524D"),
        verdict: z.enum(["pass", "revise", "reject"]).optional().describe("\u88C1\u51B3\u8BCD\uFF1Apass\uFF08\u51C6\uFF09/revise\uFF08\u9700\u4FEE\u8BA2\uFF09/reject\uFF08\u9A73\uFF09\u3002\u4EC5 verdict_required \u5355\u53EF\u5E26\uFF1Brevise \u987B\u81F3\u5C11 1 \u6761 findings\uFF1B\u51C6/\u9A73\u4E0D\u5F97\u5E26 P0/P1"),
        findings: z.array(z.object({ level: z.enum(["P0", "P1", "P2"]), text: z.string(), ref: z.string().optional() })).optional().describe("\u53D1\u73B0\u9879\uFF08\u22648 \u6761\u3001\u6BCF\u6761 \u2264120 \u5B57\uFF09\uFF1Alevel\uFF0B\u53EF\u6267\u884C\u7684\u4E00\u53E5\uFF0B\u53EF\u9009\u68C0\u5355\u7AE0\u8282\u5F15\u7528\u3002\u539F\u503C\u843D\u53F0\u8D26\u884C\u9876\u5C42\uFF0C\u4E0D\u6324 80B \u6458\u8981"),
        next: z.union([z.object({ kind: z.literal("review") }), z.object({ kind: z.literal("rework"), intent: z.string().optional() })]).optional().describe("\u63A5\u7EED\u58F0\u660E\uFF08\u4EC5\u94FE\u5185\u5355\uFF09\uFF1A{kind:'review'}\uFF1D\u5DF2\u9001\u68C0\uFF08\u5EFA\u590D\u6838\u5355\uFF09\uFF1B{kind:'rework', intent?}\uFF1D\u9700\u4FEE\u8BA2\u3001\u5EFA\u8FD4\u5DE5\u5355\u9000\u56DE\u539F\u6267\u884C\u65B9\u3002\u5B8C\u6210\u65B9\u53EA\u58F0\u660E kind\uFF0C\u4E0D\u586B to/tier\u2014\u2014\u590D\u6838\u65B9\u4ECE\u94FE\u914D\u7F6E\u7EE7\u627F\u3002\u975E\u94FE\u5185\u5355\u5E26 next \u62D2\uFF1B\u51C6/\u9A73\u5E26 next \u62D2\uFF1Bround \u672A\u6EE1 revise \u7F3A next \u62D2"),
        ...wsParam,
        ...asTagParam
      })
    },
    async (args, toolCtx) => {
      const rt = getRt();
      let principal = null;
      let scopeKeys = [];
      try {
        principal = requirePrincipal(rt, toolCtx);
        const res = rt.opComplete(principal, args, selfReportFrom(toolCtx));
        const { state_digest, ...payload } = res;
        void state_digest;
        return wrapSuccess(rt, principal, res.state_digest, payload, "bus_complete");
      } catch (e) {
        return wrapError(rt, principal, scopeKeys, e);
      }
    }
  );
  mcp.registerTool(
    "bus_fail",
    {
      description: "\u6536\u5C3E\u5931\u8D25\uFF08\u4EC5\u79DF\u7EA6\u6301\u6709\u8005\uFF09\uFF1A\u5199\u7EC8\u6001\u4E8B\u4EF6\u4E0E\u539F\u56E0\uFF0C\u8FDB\u59D4\u6D3E\u65B9 delegated_updates.failed\u3002\u66FE\u6301\u6709\u4F46 epoch \u5DF2\u53D8 \u2192 LEASE_LOST\uFF0C\u4E0D\u5F97\u6C61\u67D3\u7ED3\u679C\u3002",
      inputSchema: z.object({ task_id: z.string().describe("\u4EFB\u52A1 id"), reason: z.string().describe("\u5931\u8D25\u539F\u56E0\uFF08\u53F0\u8D26\u622A\u65AD 200B\uFF09"), ...wsParam, ...asTagParam })
    },
    async (args, toolCtx) => {
      const rt = getRt();
      let principal = null;
      let scopeKeys = [];
      try {
        principal = requirePrincipal(rt, toolCtx);
        const res = rt.opFail(principal, args, selfReportFrom(toolCtx));
        const { state_digest, ...payload } = res;
        void state_digest;
        return wrapSuccess(rt, principal, res.state_digest, payload, "bus_fail");
      } catch (e) {
        return wrapError(rt, principal, scopeKeys, e);
      }
    }
  );
  mcp.registerTool(
    "bus_cancel",
    {
      description: "\u4EC5 delegator \u53EF\u8C03\uFF1B\u9ED8\u8BA4\u7EA7\u8054\u53D6\u6D88\u5168\u90E8\u5B50\u4EFB\u52A1\uFF1B\u5BF9\u5DF2\u7EC8\u6001\u4EFB\u52A1\u5E42\u7B49\u6210\u529F\uFF08already_cancelled:true\uFF09\u3002",
      inputSchema: z.object({ task_id: z.string().describe("\u4EFB\u52A1 id"), reason: z.string().optional().describe("\u53D6\u6D88\u539F\u56E0"), ...wsParam, ...asTagParam })
    },
    async (args, toolCtx) => {
      const rt = getRt();
      let principal = null;
      let scopeKeys = [];
      try {
        principal = requirePrincipal(rt, toolCtx);
        const res = rt.opCancel(principal, args, selfReportFrom(toolCtx));
        const { state_digest, ...payload } = res;
        void state_digest;
        return wrapSuccess(rt, principal, res.state_digest, payload, "bus_cancel");
      } catch (e) {
        return wrapError(rt, principal, scopeKeys, e);
      }
    }
  );
  mcp.registerTool(
    "bus_seats",
    {
      description: "\u5217\u5E2D\u4F4D\u6E05\u5355\uFF08\u7F16\u5236\uFF09\uFF0B\u5F53\u524D\u5F53\u503C\u5360\u7528\u73B0\u72B6\uFF0C\u70B9\u536F\u9009\u5E2D\u7684\u6570\u636E\u6E90\u3002\u53EA\u8BFB\u3002seats.json \u8BFB\u4E0D\u5230/\u574F JSON \u65F6\u6B63\u5E38\u8FD4\u56DE\u300C\u7F16\u5236\u672A\u77E5\u300D\u4E0D\u62A5\u9519\uFF08\u4E09\u5206\u5224\u5B9A\uFF09\u3002",
      inputSchema: z.object({ client_cwd: z.string().optional().describe("\u5BA2\u6237\u7AEF cwd\uFF08\u89E3\u6790\u5C42\u62DF\u6848 v2\uFF1Bshim \u81EA\u52A8\u9644\u5E26\uFF09\u2014\u2014\u4E0E\u5168\u90E8\u5DE5\u5177\u540C\u952E\u4FDD\u6301\u53CC schema \u4E00\u81F4\u6027\uFF08P2-a\uFF09") })
    },
    async (args, toolCtx) => {
      const rt = getRt();
      let principal = null;
      let scopeKeys = [];
      try {
        void args;
        principal = requirePrincipal(rt, toolCtx);
        const res = rt.opSeats(principal);
        scopeKeys = [...principal.workspace_roots];
        const { state_digest, ...payload } = res;
        return wrapSuccess(rt, principal, state_digest, payload, "bus_seats");
      } catch (e) {
        return wrapError(rt, principal, scopeKeys, e);
      }
    }
  );
  mcp.registerTool(
    "bus_lease_table",
    {
      description: "\u67E5\u300C\u8C01\u6B63\u5728\u6301\u4EC0\u4E48\u300D\uFF1A\u5F53\u524D\u88AB\u6301\u79DF\u7684\u5355\u5217\u8868\uFF0C\u56DB\u5B57\u6BB5 task_id/status/lease_owner/lease_expires\u3002\u9ED8\u8BA4\u53EA\u5217\u4F60\u89C2\u6D4B\u8FC7\u7684\u5DE5\u4F5C\u533A\uFF1Btask_id \u5355\u67E5\u4E00\u5F20\u5355\u5168\u5C40\u53EF\u8FBE\uFF08\u649E\u8F66\u8BCA\u65AD\u6700\u5C0F\u53E3\u5F84\uFF09\uFF1Ball_workspaces=true \u8DE8\u533A\u5168\u8868\u9650\u7F16\u5236\u5185\u5E2D\u4F4D\u3002\u67E5\u4E86\u624D\u4ED8\u9884\u7B97\uFF08\u4E0D\u8FDB\u9AA8\u67B6\u6863\u6052\u9644\u9762\uFF09\u3002\u8BA4\u9886\u524D\u649E\u8F66\u8BCA\u65AD\u7528\u2014\u2014\u5148\u786E\u8BA4\u540E\u8BA4\u9886\uFF0C\u4E0D\u8BD5\u9519\uFF08E2 EV-09 \u5FA1\u6279\u843D\u5730\u9762\uFF09\u3002\u53EA\u8BFB\u3002",
      inputSchema: z.object({
        task_id: z.string().optional().describe("\u5355\u67E5\uFF1A\u53EA\u770B\u8FD9\u4E00\u5F20\u5355\uFF08\u5168\u5C40\u53EF\u8FBE\uFF09"),
        all_workspaces: z.boolean().optional().describe("\u8DE8\u533A\u5168\u8868\uFF08\u9ED8\u8BA4 false\uFF09\u2014\u2014\u9650\u7F16\u5236\u5185\u5E2D\u4F4D\uFF08seats.json \u7F16\u5236 agent_id \u547D\u4E2D\uFF0C\u7F16\u5236\u5916\u62D2\uFF09"),
        client_cwd: z.string().optional().describe("\u5BA2\u6237\u7AEF cwd\uFF08\u89E3\u6790\u5C42\u62DF\u6848 v2\uFF1Bshim \u81EA\u52A8\u9644\u5E26\uFF09\u2014\u2014\u4E0E\u5168\u90E8\u5DE5\u5177\u540C\u952E\u4FDD\u6301\u53CC schema \u4E00\u81F4\u6027\uFF08P2-a\uFF09")
      })
    },
    async (args, toolCtx) => {
      const rt = getRt();
      let principal = null;
      let scopeKeys = [];
      try {
        principal = requirePrincipal(rt, toolCtx);
        const res = rt.opLeaseTable(principal, args);
        scopeKeys = [...principal.workspace_roots];
        const { state_digest, ...payload } = res;
        return wrapSuccess(rt, principal, state_digest, payload, "bus_lease_table");
      } catch (e) {
        return wrapError(rt, principal, scopeKeys, e);
      }
    }
  );
  mcp.registerTool(
    "bus_checkin",
    {
      description: "\u8BA4\u9886\u4E00\u4E2A\u5E2D\u4F4D\u7684\u5F53\u503C\uFF08\u70B9\u536F\uFF1B\u540C\u5E2D\u540C\u5DE5\u4F5C\u533A\u88AB\u5360\u65F6\uFF1D\u63A5\u5370\uFF0C\u987B\u663E\u5F0F takeover:true\uFF0C\u65E7\u5F53\u503C\u79FB\u5165 superseded \u7559\u75D5\uFF1B\u540C\u5E2D\u8DE8\u5DE5\u4F5C\u533A\u5E76\u884C\u5408\u6CD5\u4E0D\u9700 takeover\uFF09\u3002\u5E2D\u4F4D\u5C01\u53F7\u4E0E\u4F60 token \u4E0D\u5339\u914D\u65F6\uFF1D\u4EE3\u5F53\uFF0C\u987B\u663E\u5F0F acting:true\uFF08\u6761\u76EE\u8BB0 agent_id=\u4F60\uFF0Bacting=true\uFF0C\u9762\u677F\u53EF\u89C1\uFF09\u3002tag \u7F3A\u7701\u7531 server \u751F\u6210\uFF08{seal\u77ED\u540D}-{YYYYMMDD}-{\u5E8F\u53F7\u5B57\u6BCD}\uFF09\u3002workspace \u5EFA\u8BAE\u4F20\u5F53\u524D\u5DE5\u4F5C\u533A\u6839\uFF08\u5199\u5165\u6761\u76EE workspace \u7EF4\u5EA6\uFF0C\u6865\u6309\u5B83\u8DEF\u7531\uFF09\u3002seats.json \u4E0D\u53EF\u8BFB\u6216\u6821\u9A8C\u672A\u8FC7\uFF08V0\u2013V10\uFF09\u2192 \u62D2\u7EDD\u5E76\u7ED9\u53EF\u8BFB\u539F\u56E0\u3002",
      inputSchema: z.object({
        seat: z.string().describe("\u8981\u8BA4\u9886\u7684\u5E2D\u4F4D\u540D\uFF08\u7F16\u5236\u5185\u7684 seat\uFF09"),
        tag: z.string().optional().describe("\u5F53\u503C tag\uFF08\u53EF\u9009\uFF1B\u7701\u7565\u7531 server \u751F\u6210\uFF09"),
        takeover: z.boolean().optional().describe("\u63A5\u5370\uFF08\u53EF\u9009\uFF09\uFF1A\u540C\u5E2D\u540C\u5DE5\u4F5C\u533A\u88AB\u5360\u65F6\u5FC5\u987B\u663E\u5F0F true"),
        workspace: z.string().optional().describe("\u672C\u5DE5\u4F5C\u533A\u6839\u76EE\u5F55\u7EDD\u5BF9\u8DEF\u5F84\uFF08\u53EF\u9009\u4F46\u5EFA\u8BAE\u4F20\uFF1B\u5F52\u4E00\u5316\u4E3A registry key \u5199\u5165\u5F53\u503C\u6761\u76EE\uFF0C\u591A\u5DE5\u4F5C\u533A\u5E76\u884C/\u6865\u8DEF\u7531\u4F9D\u636E\uFF09"),
        acting: z.boolean().optional().describe("\u4EE3\u5F53\uFF08\u53EF\u9009\uFF09\uFF1A\u5E2D\u4F4D\u5C01\u53F7\u975E\u4F60\u6240\u6709\u65F6\u5FC5\u987B\u663E\u5F0F true\uFF1B\u4EE3\u5F53\u7559\u540D\u7559\u75D5\uFF08agent_id=\u8C03\u7528\u65B9\uFF0Bacting=true\uFF09"),
        session_id: z.string().optional().describe("\u4F1A\u8BDD id \u81EA\u62A5\uFF08P-0 \u4EF6 0\uFF0C\u6865\u6295\u9012\u7684\u552F\u4E00\u4F9D\u636E\uFF09\uFF1Azcode \u8BFB $env:ZCODE_SESSION_ID\u3001DSH \u8BFB $env:DSH_SESSION_ID\uFF1B\u53D6\u4E0D\u5230\u7559\u7A7A\uFF1D\u8BE5\u6761\u76EE\u4E0D\u53EF\u8DEF\u7531\uFF08\u6865\u8DF3\u8FC7\u4E0D\u56DE\u843D\uFF09\u3002\u91CD\u590D\u70B9\u536F\u4F20\u65B0\u503C\u4F1A\u66F4\u65B0\u5DF2\u6709\u6761\u76EE"),
        client_cwd: z.string().optional().describe("\u5BA2\u6237\u7AEF cwd\uFF08\u89E3\u6790\u5C42\u62DF\u6848 v2\uFF1Bshim \u81EA\u52A8\u9644\u5E26\uFF09\u2014\u2014\u4E0E\u5168\u90E8\u5DE5\u5177\u540C\u952E\u4FDD\u6301\u53CC schema \u4E00\u81F4\u6027\uFF08P2-a\uFF09")
      })
    },
    async (args, toolCtx) => {
      const rt = getRt();
      let principal = null;
      let scopeKeys = [];
      try {
        principal = requirePrincipal(rt, toolCtx);
        let res;
        try {
          res = rt.opCheckin(principal, args);
        } catch (e) {
          if (e.code === "DUTY_CONCURRENT_WRITE") {
            rt.reloadDutyIfChanged();
            res = rt.opCheckin(principal, args);
          } else throw e;
        }
        scopeKeys = [...principal.workspace_roots];
        const { state_digest, ...payload } = res;
        return wrapSuccess(rt, principal, state_digest, payload, "bus_checkin");
      } catch (e) {
        return wrapError(rt, principal, scopeKeys, e);
      }
    }
  );
  mcp.registerTool(
    "bus_checkout",
    {
      description: "\u91CA\u653E\u81EA\u5DF1\u7684\u4E00\u4E2A\u5F53\u503C tag\uFF08\u6302\u5370\uFF09\uFF0C\u5E2D\u4F4D\u56DE\u7A7A\u3002tag \u5FC5\u987B\u5C5E\u4E8E\u8C03\u7528\u65B9\u3002\u6302\u5370\u843D duty.released \u5BA1\u8BA1\u4E8B\u4EF6\u3002",
      inputSchema: z.object({ tag: z.string().describe("\u8981\u91CA\u653E\u7684\u5F53\u503C tag"), client_cwd: z.string().optional().describe("\u5BA2\u6237\u7AEF cwd\uFF08\u89E3\u6790\u5C42\u62DF\u6848 v2\uFF1Bshim \u81EA\u52A8\u9644\u5E26\uFF09\u2014\u2014\u4E0E\u5168\u90E8\u5DE5\u5177\u540C\u952E\u4FDD\u6301\u53CC schema \u4E00\u81F4\u6027\uFF08P2-a\uFF09") })
    },
    async (args, toolCtx) => {
      const rt = getRt();
      let principal = null;
      let scopeKeys = [];
      try {
        principal = requirePrincipal(rt, toolCtx);
        let res;
        try {
          res = rt.opCheckout(principal, args);
        } catch (e) {
          if (e.code === "DUTY_CONCURRENT_WRITE") {
            rt.reloadDutyIfChanged();
            res = rt.opCheckout(principal, args);
          } else throw e;
        }
        scopeKeys = [...principal.workspace_roots];
        const { state_digest, ...payload } = res;
        return wrapSuccess(rt, principal, state_digest, payload, "bus_checkout");
      } catch (e) {
        return wrapError(rt, principal, scopeKeys, e);
      }
    }
  );
}
function requirePrincipal(rt, toolCtx) {
  rt.reloadDutyIfChanged();
  const token = toolCtx?.http?.authInfo?.token ?? toolCtx?.authInfo?.token;
  if (!token) throw new BusError("UNAUTHENTICATED", "\u7F3A\u5C11 Bearer token\uFF1A\u8054\u7CFB\u7528\u6237\u91CD\u8DD1 bus init", {});
  const p = rt.findPrincipal(token);
  if (!p) throw new BusError("UNAUTHENTICATED", "token \u65E0\u6548\uFF1A\u8054\u7CFB\u7528\u6237\u91CD\u8DD1 bus init", {});
  p.last_seen_ms = rt.now();
  return p;
}
var asTagParam, DETAIL_LIST_KEEP;
var init_tools = __esm({
  "src/tools.ts"() {
    "use strict";
    init_errors();
    init_digest();
    asTagParam = {
      as_tag: z.string().optional().describe("\u5F53\u503C tag\uFF1B\u4E25\u683C\u6A21\u5F0F\u5FC5\u4F20")
    };
    DETAIL_LIST_KEEP = 3;
  }
});

// src/http.ts
var http_exports = {};
__export(http_exports, {
  acquireStartupLock: () => acquireStartupLock,
  bootstrapWindowForTest: () => bootstrapWindowForTest,
  getRuntime: () => getRuntime,
  startServer: () => startServer
});
import http2 from "node:http";
import net3 from "node:net";
import fs23 from "node:fs";
import path26 from "node:path";
import { createMcpHandler, McpServer } from "@modelcontextprotocol/server";
import { toNodeHandler, localhostHostValidation, localhostOriginValidation } from "@modelcontextprotocol/node";
function bootstrapWindowForTest() {
  return bootstrapWindow;
}
function validNameField(v) {
  if (typeof v !== "string") return null;
  const s = v.trim();
  if (s === "" || s.length > 64 || !/^[A-Za-z0-9._-]+$/.test(s)) return null;
  return s;
}
function auditSafe(s) {
  return s.replace(/\r/g, "\\r").replace(/\n/g, "\\n");
}
function isKnownIssuedWithPlaintext(home, ide, name) {
  const known = isKnownIssued(home, ide, name);
  if (!known) return false;
  const t = loadTokensFile(home).tokens[`${ide}:${name}`];
  return typeof t?.token === "string" && t.token !== "";
}
function rollbackMint(home, ide, name, agentId) {
  const data = loadPrincipals(home);
  data.issued = data.issued.filter((i) => !(i.agent_id === agentId && i.ide === ide && i.name === name));
  data.principals = data.principals.filter((p) => p.agent_id !== agentId);
  savePrincipals(home, data);
  const tf = loadTokensFile(home);
  const key = `${ide}:${name}`;
  if (tf.tokens[key]?.agent_id === agentId) {
    delete tf.tokens[key];
    saveTokensFile(home, tf);
  }
}
function acquireStartupLock(home, port) {
  const lockFile = path26.join(home, "bus.lock");
  const content = { pid: process.pid, port, started_at: (/* @__PURE__ */ new Date()).toISOString(), schema_version: SCHEMA_VERSION };
  const res = acquireBusLock(lockFile, content);
  if (!res.ok) {
    const pid = res.existing?.pid;
    return { ok: false, message: `\u5DF2\u6709\u603B\u7EBF\u5B9E\u4F8B\u5728\u8FD0\u884C\uFF08pid=${pid ?? "?"}\uFF0Cport=${res.existing?.port ?? "?"}\uFF09\u3002\u62D2\u7EDD\u542F\u52A8\uFF1A\u4E0D\u63A2\u7AEF\u53E3\u3001\u4E0D +1\u3002\u5982\u786E\u8BA4\u65E0\u5B9E\u4F8B\uFF0C\u5220\u9664 ${lockFile} \u540E\u91CD\u8BD5\u3002` };
  }
  return { ok: true, lockFile };
}
async function bindWithPortChoice(_rt, preferred) {
  let port = preferred;
  for (let attempt = 0; attempt < 20; attempt++) {
    const free = await new Promise((resolve) => {
      const probe = net3.createServer();
      probe.once("error", () => resolve(false));
      probe.once("listening", () => probe.close(() => resolve(true)));
      probe.listen(port, "127.0.0.1");
    });
    if (free) return { port, strangerFallback: port !== preferred };
    const ours = await probeHealthz(port);
    if (ours) {
      throw new Error(`\u7AEF\u53E3 ${port} \u5DF2\u6709 agent-bus \u5B9E\u4F8B\uFF08/healthz name=agent-bus\uFF09\uFF0C\u4F46 bus.lock \u4E0D\u5728\u2014\u2014\u7591\u4F3C\u9501\u6587\u4EF6\u88AB\u5220\u7684\u5206\u88C2\u98CE\u9669\uFF0C\u62D2\u7EDD\u542F\u52A8\u3002\u8BF7\u5148\u505C\u6B62\u65E7\u5B9E\u4F8B\u3002`);
    }
    port += 1;
  }
  throw new Error(`\u65E0\u6CD5\u627E\u5230\u53EF\u7528\u7AEF\u53E3\uFF08${preferred}..${port}\uFF09`);
}
function probeHealthz(port) {
  return new Promise((resolve) => {
    const req = http2.get({ host: "127.0.0.1", port, path: "/healthz", timeout: 1500, agent: false }, (res) => {
      let body = "";
      res.on("data", (c) => body += c.toString("utf8"));
      res.on("end", () => {
        try {
          const j = JSON.parse(body);
          resolve(j.name === "agent-bus");
        } catch {
          resolve(false);
        }
      });
    });
    req.once("error", () => resolve(false));
    req.once("timeout", () => {
      req.destroy();
      resolve(false);
    });
  });
}
async function startServer(opts = {}) {
  const home = opts.home ?? resolveBusHome();
  fs23.mkdirSync(home, { recursive: true });
  const cfg = loadConfig(home);
  const preferred = opts.port ?? cfg.port;
  const lock = acquireStartupLock(home, preferred);
  if (!lock.ok) throw new Error(lock.message);
  try {
    runtime = opts.runtime ?? createRuntime({ home });
    if (!opts.runtime) runtime.load();
  } catch (e) {
    releaseBusLock(lock.lockFile, process.pid);
    runtime = null;
    throw e;
  }
  try {
    migratePlainTokens(home);
  } catch {
  }
  let strangerFallback = false;
  try {
    const r = await bindWithPortChoice(runtime, preferred);
    boundPort = r.port;
    strangerFallback = r.strangerFallback;
  } catch (e) {
    releaseBusLock(lock.lockFile, process.pid);
    throw e;
  }
  if (boundPort !== cfg.port) {
    try {
      saveConfig(home, boundPort);
    } catch (e) {
      releaseBusLock(lock.lockFile, process.pid);
      throw e;
    }
  }
  const handler = createMcpHandler((ctx) => {
    const mcp = new McpServer(
      { name: "agent-bus", version: VERSION },
      { instructions: "\u591A IDE \u534F\u4F5C\u603B\u7EBF\u3002\u5F00\u59CB\u5DE5\u4F5C\u5148 bus_status\uFF1B\u6BCF\u5B8C\u6210\u4E00\u4E2A\u5B50\u6B65\u9AA4\u7528 bus_progress \u6C47\u62A5\uFF08\u987A\u5E26\u7EED\u7EA6\u79DF\u7EA6\uFF09\uFF1B\u56DE\u590D\u7528\u6237\u524D\u82E5\u672C\u8F6E\u672A\u8C03\u603B\u7EBF\u5DE5\u5177\uFF0C\u8C03\u7528\u4E00\u6B21 bus_status\uFF08\u5F3A\u5236\uFF09\u3002" }
    );
    registerBusTools(mcp, () => runtime);
    void ctx;
    return mcp;
  });
  const authedFetch = async (req) => {
    const auth = verifyBearer(req.headers.get("authorization") ?? void 0);
    if (!auth) {
      return new Response(JSON.stringify({ error: "UNAUTHENTICATED", message: "token \u65E0\u6548\uFF1A\u8054\u7CFB\u7528\u6237\u91CD\u8DD1 bus init" }), {
        status: 401,
        headers: { "content-type": "application/json" }
      });
    }
    const authInfo = { token: auth.token, clientId: auth.agent_id, scopes: [] };
    return handler.fetch(req, { authInfo });
  };
  const nodeHandler = toNodeHandler({ fetch: authedFetch });
  const hostGuard = localhostHostValidation();
  const originGuard = localhostOriginValidation();
  const rtRef = runtime;
  const startedAt = (/* @__PURE__ */ new Date()).toISOString();
  const srv = http2.createServer((req, res) => {
    try {
      if (!hostGuard(req, res)) return;
      if (!originGuard(req, res)) return;
      const url = req.url ?? "/";
      if (url === "/healthz" || url.startsWith("/healthz?")) {
        const starting = rtRef.status !== "ready";
        json(res, starting ? 503 : 200, {
          name: "agent-bus",
          version: VERSION,
          code_hash: CODE_HASHES.combined,
          src_hash: CODE_HASHES.src,
          bin_hash: CODE_HASHES.bin,
          schema_version: SCHEMA_VERSION,
          pid: process.pid,
          port: boundPort,
          started_at: startedAt,
          // P2 结构批前置小改（御批「先批」）：纯加字段，旧客户端忽略未知键（code_hash B1/S1 同款兼容）
          status: rtRef.status
        });
        return;
      }
      if (url === "/state" || url.startsWith("/state?")) {
        const h = req.headers["authorization"];
        const auth = verifyBearer(typeof h === "string" ? h : void 0);
        if (!auth) {
          json(res, 401, { error: "UNAUTHENTICATED", message: "token \u65E0\u6548\uFF1A\u8054\u7CFB\u7528\u6237\u91CD\u8DD1 bus init" });
          return;
        }
        if (rtRef.status !== "ready") {
          json(res, 503, { schema_version: SCHEMA_VERSION, error: "STARTING", message: "\u603B\u7EBF\u52A0\u8F7D\u4E2D" });
          return;
        }
        const params = new URL(url, "http://127.0.0.1").searchParams;
        const wsParam = params.get("workspace_root");
        if (wsParam !== null && wsParam.trim() === "") {
          json(res, 400, { error: "INVALID", message: "workspace_root \u4E0D\u80FD\u4E3A\u7A7A", field: "workspace_root" });
          return;
        }
        const principal = rtRef.findPrincipal(auth.token);
        if (!principal) {
          json(res, 401, { error: "UNAUTHENTICATED", message: "token \u65E0\u6548\uFF1A\u8054\u7CFB\u7528\u6237\u91CD\u8DD1 bus init" });
          return;
        }
        const allowed = new Set(principal.workspace_roots);
        let requestedKey;
        if (wsParam !== null) {
          try {
            requestedKey = normalizeWorkspaceRoot(wsParam).key;
          } catch {
            json(res, 400, { error: "INVALID", message: "workspace_root \u65E0\u6548", field: "workspace_root" });
            return;
          }
          if (!allowed.has(requestedKey)) {
            json(res, 403, { error: "WORKSPACE_FORBIDDEN", message: "\u65E0\u6743\u8BBF\u95EE\u8BE5\u5DE5\u4F5C\u533A" });
            return;
          }
        }
        const tasks = [];
        for (const w of rtRef.ws.values()) {
          if (!allowed.has(w.key)) continue;
          if (requestedKey !== void 0 && w.key !== requestedKey) continue;
          for (const t of w.tasks.values()) {
            if (t.status !== "completed" && t.status !== "failed" && t.status !== "cancelled" && t.status !== "expired") {
              tasks.push({
                task_id: t.task_id,
                workspace_root: t.workspace_root,
                status: t.status,
                lease_owner: t.lease_owner ?? null,
                active_files: [...t.active_files]
              });
            }
          }
        }
        json(res, 200, { schema_version: SCHEMA_VERSION, generated_at: new Date(rtRef.now()).toISOString(), tasks });
        return;
      }
      if (url === "/bootstrap") {
        if (loadConfigChecked(home).cfg.bootstrap_enabled === false) {
          json(res, 404, { error: "NOT_FOUND" });
          return;
        }
        if (req.method !== "POST") {
          json(res, 405, { error: "METHOD_NOT_ALLOWED", message: "bootstrap \u53EA\u6536 POST" });
          return;
        }
        let body = "";
        req.on("data", (c) => {
          body += c;
          if (body.length > 4096) req.destroy();
        });
        req.on("end", () => {
          try {
            const j = JSON.parse(body || "{}");
            const name = validNameField(j.name);
            if (!name) {
              json(res, 400, { error: "INVALID", message: "name \u5FC5\u586B\u4E14\u975E\u6CD5\u503C\u62D2\uFF1A\u987B 1..64 \u5B57\u7B26\u4E14\u53EA\u542B\u5B57\u6BCD/\u6570\u5B57/\u70B9/\u4E0B\u5212\u7EBF/\u8FDE\u5B57\u7B26\uFF08\u60EF\u4F8B bus-<ide>\uFF09" });
              return;
            }
            const rawIde = j.ide === void 0 ? name : validNameField(j.ide);
            if (!rawIde) {
              json(res, 400, { error: "INVALID", message: "ide \u975E\u6CD5\uFF1A\u987B 1..64 \u5B57\u7B26\u4E14\u53EA\u542B\u5B57\u6BCD/\u6570\u5B57/\u70B9/\u4E0B\u5212\u7EBF/\u8FDE\u5B57\u7B26\uFF08\u4E0E name \u540C\u5224\u636E\u2014\u2014\u9632 agent_id/tokens key \u6C61\u67D3\u4E0E\u5BA1\u8BA1\u884C\u4F2A\u9020\uFF09" });
              return;
            }
            const ide = rawIde;
            const lim = loadConfigChecked(home).cfg.bootstrap_rate_limit ?? 20;
            const now = Date.now();
            bootstrapWindow.splice(0, bootstrapWindow.length, ...bootstrapWindow.filter((t) => now - t < 6e4));
            if (lim > 0 && bootstrapWindow.length >= lim && !isKnownIssuedWithPlaintext(home, ide, name)) {
              console.error(`[bootstrap] \u2717 \u9650\u6D41\uFF1A1 \u5206\u949F\u7A97\u5185\u5DF2\u65B0\u94F8 ${bootstrapWindow.length} \u6B21\uFF08\u4E0A\u9650 ${lim}\uFF09`);
              json(res, 429, { error: "TOO_MANY_REQUESTS", message: `bootstrap \u9650\u6D41\uFF1A\u6BCF\u5206\u949F\u65B0\u94F8\u4E0A\u9650 ${lim} \u6B21\uFF08\u5E42\u7B49\u590D\u7528\u4E0D\u53D7\u9650\uFF1B\u8C03 config.json bootstrap_rate_limit \u6216 0 \u5173\u95ED\uFF09` });
              return;
            }
            const m = bootstrapPrincipal({ home, ide, name });
            if (m.created && lim > 0) {
              if (bootstrapWindow.length >= lim) {
                rollbackMint(home, ide, name, m.agent_id);
                console.error(`[bootstrap] \u2717 \u9650\u6D41\uFF1A1 \u5206\u949F\u7A97\u5185\u5DF2\u65B0\u94F8 ${bootstrapWindow.length} \u6B21\uFF08\u4E0A\u9650 ${lim}\uFF09`);
                json(res, 429, { error: "TOO_MANY_REQUESTS", message: `bootstrap \u9650\u6D41\uFF1A\u6BCF\u5206\u949F\u65B0\u94F8\u4E0A\u9650 ${lim} \u6B21\uFF08\u5E42\u7B49\u590D\u7528\u4E0D\u53D7\u9650\uFF1B\u8C03 config.json bootstrap_rate_limit \u6216 0 \u5173\u95ED\uFF09` });
                return;
              }
              bootstrapWindow.push(now);
            }
            console.error(`[bootstrap] \u81EA\u94F8 ide=${auditSafe(ide)} name=${auditSafe(name)} agent_id=${auditSafe(m.agent_id)} created=${m.created}`);
            json(res, 200, { agent_id: m.agent_id, token: m.token, created: m.created });
          } catch (e) {
            json(res, 500, { error: "BOOTSTRAP_FAILED", message: e instanceof Error ? e.message : String(e) });
          }
        });
        return;
      }
      if (url === "/revoke") {
        const h = req.headers["authorization"];
        const auth = verifyBearer(typeof h === "string" ? h : void 0);
        if (!auth) {
          json(res, 401, { error: "UNAUTHENTICATED", message: "token \u65E0\u6548\uFF1A\u540A\u9500\u987B\u6301\u6709\u6548\u51ED\u636E\u8C03\u7528" });
          return;
        }
        if (req.method !== "POST") {
          json(res, 405, { error: "METHOD_NOT_ALLOWED", message: "revoke \u53EA\u6536 POST" });
          return;
        }
        let body = "";
        req.on("data", (c) => {
          body += c;
          if (body.length > 4096) req.destroy();
        });
        req.on("end", () => {
          try {
            const j = JSON.parse(body || "{}");
            const agentId = typeof j.agent_id === "string" && j.agent_id.trim() !== "" ? j.agent_id.trim() : null;
            if (!agentId) {
              json(res, 400, { error: "INVALID", message: "agent_id \u5FC5\u586B\uFF08bus_seats/duty \u53EF\u67E5\u5728\u7F16\u540D\u5355\uFF09" });
              return;
            }
            if (agentId !== auth.agent_id && !hasAdminCapability(home)) {
              console.error(`[revoke] \u2717 \u8DE8\u8EAB\u4EFD\u540A\u9500\u88AB\u62D2 agent_id=${auditSafe(agentId)} by=${auditSafe(auth.agent_id)}\uFF08\u65E0 admin capability\uFF09`);
              json(res, 403, { error: "FORBIDDEN", message: `\u9ED8\u8BA4\u4EC5\u53EF\u540A\u9500\u81EA\u5DF1\uFF08self\uFF09\uFF1B${adminCapabilityHint()}` });
              return;
            }
            const r = revokePrincipal(home, agentId);
            if (!r.ok) {
              json(res, 404, { error: "AGENT_NOT_FOUND", message: r.message });
              return;
            }
            const rtNow = getRuntime();
            const memBefore = rtNow.principals.principals.length;
            rtNow.principals.principals = rtNow.principals.principals.filter((p) => p.agent_id !== agentId);
            rtNow.principals.issued = rtNow.principals.issued.filter((i) => i.agent_id !== agentId);
            const memRemoved = memBefore - rtNow.principals.principals.length;
            console.error(`[revoke] agent_id=${auditSafe(agentId)} issued-=${r.issuedRemoved} tokens-=${r.tokensRemoved} mem-=${memRemoved} by=${auditSafe(auth.agent_id)}`);
            json(res, 200, { ok: true, agent_id: agentId, issued_removed: r.issuedRemoved, tokens_removed: r.tokensRemoved, mem_removed: memRemoved, self_revoked: auth.agent_id === agentId });
          } catch (e) {
            json(res, 500, { error: "REVOKE_FAILED", message: e instanceof Error ? e.message : String(e) });
          }
        });
        return;
      }
      if (url !== "/mcp" && !url.startsWith("/mcp/")) {
        json(res, 404, { error: "NOT_FOUND" });
        return;
      }
      nodeHandler(req, res);
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      console.error(`[http] unhandled request error: ${message}`);
      if (!res.headersSent) json(res, 500, { error: "INTERNAL", message: "\u5185\u90E8\u9519\u8BEF" });
      else res.destroy();
    }
  });
  try {
    await new Promise((resolve, reject) => {
      srv.once("error", reject);
      srv.listen(boundPort, "127.0.0.1", () => resolve());
    });
  } catch (e) {
    releaseBusLock(lock.lockFile, process.pid);
    try {
      runtime?.close();
    } catch {
    }
    runtime = null;
    throw e;
  }
  scanTimer = setInterval(() => {
    try {
      runtime?.scan();
    } catch {
    }
  }, runtime.opts.scanIntervalMs);
  scanTimer.unref?.();
  return {
    port: boundPort,
    pid: process.pid,
    lockFile: lock.lockFile,
    runtime,
    strangerFallback,
    async close() {
      if (scanTimer) clearInterval(scanTimer);
      scanTimer = null;
      try {
        runtime?.close();
      } finally {
        releaseBusLock(lock.lockFile, process.pid);
        srv.closeIdleConnections?.();
        srv.closeAllConnections?.();
        await new Promise((resolve) => srv.close(() => resolve()));
        runtime = null;
      }
    }
  };
}
function json(res, status, body) {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(body));
}
function verifyBearer(headerValue) {
  if (!headerValue) return null;
  const m = /^Bearer\s+(\S+)$/i.exec(headerValue.trim());
  if (!m) return null;
  const token = m[1];
  const rt = runtime;
  if (!rt) return null;
  const p = rt.findPrincipal(token);
  if (!p) return null;
  p.last_seen_ms = rt.now();
  return { token, agent_id: p.agent_id };
}
function getRuntime() {
  if (!runtime) throw new Error("server \u672A\u542F\u52A8");
  return runtime;
}
var CODE_HASHES, runtime, boundPort, scanTimer, bootstrapWindow;
var init_http = __esm({
  "src/http.ts"() {
    "use strict";
    init_store();
    init_bus();
    init_workspace();
    init_tools();
    init_deploy();
    init_store();
    init_codefingerprint();
    init_home();
    CODE_HASHES = codeFingerprints();
    runtime = null;
    boundPort = 0;
    scanTimer = null;
    bootstrapWindow = [];
  }
});

// bin/bus.ts
init_store();
init_deploy();
import { parseArgs as parseArgs2 } from "node:util";
import process2 from "node:process";
import fs24 from "node:fs";
import path27 from "node:path";

// ../tools/lib/security-probe.mjs
import fs6 from "node:fs";
import os from "node:os";
import { execFileSync as execFileSync2 } from "node:child_process";
function probeWindowsAcl(file) {
  if (process.platform !== "win32") {
    return { platform: "posix", verdict: "unknown", detail: "\u975E Windows\uFF1AACL \u63A2\u6D4B\u8DF3\u8FC7\uFF08POSIX \u7528 stat mode \u9762\uFF09" };
  }
  let out;
  try {
    out = execFileSync2(
      "powershell.exe",
      [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        `$acl = Get-Acl -LiteralPath '${file.replace(/'/g, "''")}' -ErrorAction Stop; $me = [System.Security.Principal.WindowsIdentity]::GetCurrent().Name; foreach ($r in $acl.Access) { '{0}|{1}|{2}' -f $r.IdentityReference.Value, $r.AccessControlType, $r.FileSystemRights }; if ($Error.Count -gt 0) { exit 3 }`
      ],
      { encoding: "utf8", timeout: 15e3, windowsHide: true }
    );
  } catch (e) {
    return { platform: "win32", verdict: "unknown", detail: `ACL \u63A2\u6D4B\u4E0D\u53EF\u7528\uFF08PowerShell \u7F3A\u5931/\u6267\u884C\u5931\u8D25/\u8DEF\u5F84\u4E0D\u53EF\u8FBE\uFF1A${String(e instanceof Error ? e.message : e).slice(0, 120)}\uFF09\u2014\u2014\u8BF7\u624B\u52A8\u6838\u5BF9\u8BE5\u6587\u4EF6\u6743\u9650` };
  }
  const me = os.userInfo().username;
  const wideAccounts = [];
  const wideRead = [];
  const norm = (s) => (s.split("\\").pop() ?? s).toLowerCase();
  const meN = norm(me);
  const whitelist = /* @__PURE__ */ new Set(["system", "administrators", "trustedinstaller", meN]);
  for (const line of out.split("\n")) {
    const trimmed = line.trim();
    if (trimmed === "") continue;
    const [identity, type, rights] = trimmed.split("|");
    if (type !== "Allow" || !rights) continue;
    const id = identity ?? "";
    if (whitelist.has(norm(id))) continue;
    const isReadish = /Read|Navigate|ListDirectory/i.test(rights);
    const isWriteish = /FullControl|Modify|Write/i.test(rights);
    if (!isReadish && !isWriteish) continue;
    if (isWriteish) wideAccounts.push(`${id} (${rights})`);
    else wideRead.push(`${id} (${rights})`);
  }
  if (wideAccounts.length > 0) {
    return { platform: "win32", verdict: "too-wide", detail: `tokens.json \u5199\u6743\u9650\u8FC7\u5BBD\uFF1A${wideAccounts.join("\uFF1B")}\u2014\u2014\u672C\u673A\u5176\u4ED6\u53EF\u5199\u8D26\u6237\u53EF\u7BE1\u6539\u51ED\u636E`, wideAccounts };
  }
  if (wideRead.length > 0) {
    return { platform: "win32", verdict: "too-wide", detail: `tokens.json \u8BFB\u6743\u9650\u8FC7\u5BBD\uFF1A${wideRead.join("\uFF1B")}\u2014\u2014tokens.json \u662F\u660E\u6587\u51ED\u636E\uFF0C\u8BFB\u6743\u9650\u5373\u6CC4\u6F0F\u9762\uFF08\u672C\u673A\u5176\u4ED6\u8D26\u6237\u53EF\u8BFB\u51FA\u5168\u90E8\u51ED\u636E\uFF09`, wideAccounts: wideRead };
  }
  return { platform: "win32", verdict: "safe", detail: "ACL \u6536\u655B\uFF08\u4EC5\u5F53\u524D\u7528\u6237/SYSTEM/Administrators \u53EF\u8BFB\uFF09" };
}
function posixTokenFileMode(file) {
  if (process.platform === "win32") return null;
  let st;
  try {
    st = fs6.statSync(file);
  } catch {
    return { mode: null, narrow: false };
  }
  const narrow = (st.mode & 63) === 0;
  return { mode: st.mode & 511, narrow };
}

// bin/bus.ts
init_doctor();
init_home();
init_workspace();
init_pool();
init_paths();
var VERSION2 = JSON.parse(fs24.readFileSync(path27.join(import.meta.dirname, "..", "package.json"), "utf8")).version;
async function main() {
  const argv = process2.argv.slice(2);
  const cmd = argv[0] ?? "help";
  const lang = argv.includes("--lang=en") || argv.includes("--lang") && argv[argv.indexOf("--lang") + 1] === "en" ? "en" : "zh";
  const home = resolveBusHome();
  if (cmd === "help" || cmd === "--help" || cmd === "-h" || cmd === "--lang" && argv.includes("--help")) {
    printHelp(lang);
    return;
  }
  switch (cmd) {
    case "up":
      await cmdUp(home);
      break;
    case "down":
      await cmdDown(home);
      break;
    case "restart":
      await cmdRestart(home);
      break;
    case "init":
      cmdInit(home, argv);
      break;
    case "setup": {
      const { runSetup: runSetup2 } = await Promise.resolve().then(() => (init_setup(), setup_exports));
      await runSetup2(argv.slice(1));
      break;
    }
    case "refresh-runtime": {
      const { values } = parseArgs2({ args: argv.slice(1), options: { json: { type: "boolean" } } });
      const { writeRuntime: writeRuntime2 } = await Promise.resolve().then(() => (init_runtime(), runtime_exports));
      const result = writeRuntime2(home);
      if (values.json) console.log(JSON.stringify({ package_root: result.info.package_root, shim: result.info.shim, version: result.info.version, launcher: result.launcher, runtime: result.runtime }, null, 2));
      else {
        console.log(`[runtime] \u2713 \u7A33\u5B9A launcher \u5DF2\u5237\u65B0\uFF1A${result.launcher}`);
        console.log(`[runtime] \u5305\u6839\uFF1A${result.info.package_root}`);
      }
      break;
    }
    case "quickstart": {
      const { runQuickstart: runQuickstart2 } = await Promise.resolve().then(() => (init_quickstart(), quickstart_exports));
      const result = await runQuickstart2(argv.slice(1));
      if (result.terminal === "help") break;
      if (argv.includes("--json")) console.log(JSON.stringify(result, null, 2));
      else {
        console.log(`[quickstart] \u2713 ${result.terminal} task=${result.task_id}`);
        console.log(`[quickstart] \u6B65\u9AA4\uFF1A${result.steps.join(" \u2192 ")}`);
        console.log(`[quickstart] \u4E34\u65F6\u73AF\u5883\u5DF2\u6E05\u7406\uFF1A${result.cleaned ? "\u662F" : "\u5426"}`);
      }
      break;
    }
    case "status": {
      const { values } = parseArgs2({ args: argv.slice(1), options: { workspace: { type: "string" }, agent: { type: "string" }, all: { type: "boolean" }, json: { type: "boolean" } } });
      const mod = await Promise.resolve().then(() => (init_cli_views(), cli_views_exports));
      const view = mod.cliStatusView(home, values.workspace, Boolean(values.all), values.agent);
      if (values.json) console.log(JSON.stringify(view, null, 2));
      else mod.printCliStatus(view);
      break;
    }
    case "tasks": {
      const { values } = parseArgs2({ args: argv.slice(1), options: { workspace: { type: "string" }, agent: { type: "string" }, status: { type: "string" }, all: { type: "boolean" }, json: { type: "boolean" } } });
      const mod = await Promise.resolve().then(() => (init_cli_views(), cli_views_exports));
      if (values.status !== void 0 && !mod.isTaskStatus(values.status)) throw new Error(`\u975E\u6CD5\u72B6\u6001\uFF1A${values.status}`);
      const view = mod.cliTasksView(home, values.workspace, values.status, values.agent, Boolean(values.all));
      if (values.json) console.log(JSON.stringify(view, null, 2));
      else mod.printCliTasks(view.tasks);
      break;
    }
    case "stats": {
      const { values } = parseArgs2({ args: argv.slice(1), options: { json: { type: "boolean" } } });
      const mod = await Promise.resolve().then(() => (init_cli_views(), cli_views_exports));
      const view = mod.cliStatsView(home);
      console.log(values.json ? JSON.stringify(view, null, 2) : `\u5DE5\u4F5C\u533A=${view.checked_workspaces} \u6162\u8BA4\u9886=${view.slow_claims} \u8FC7\u671F=${view.expired} \u91CD\u542F=${view.restarts} median=${view.claim_median_min}m p90=${view.claim_p90_min}m`);
      break;
    }
    case "doctor":
      if (argv.includes("--full")) {
        const { runFullDiagnostics: runFullDiagnostics2, printFullDiagnostics: printFullDiagnostics2 } = await Promise.resolve().then(() => (init_doctor(), doctor_exports));
        printFullDiagnostics2(await runFullDiagnostics2(home));
      } else {
        await cmdDoctor(home, argv);
      }
      break;
    case "log":
      cmdLog(home, argv);
      break;
    case "revoke":
      await cmdRevoke(home, argv);
      break;
    case "check-staged":
      await cmdCheckStaged(home, argv);
      break;
    case "forget":
      await cmdForget(home, argv);
      break;
    case "watch-enroll":
      cmdWatchEnroll(home, argv);
      break;
    default:
      printHelp(lang);
  }
}
function printHelp(lang = "zh") {
  if (lang === "en") {
    console.log(`agent-bus v${VERSION2} \u2014 multi-IDE / multi-agent coordination bus

Usage:
  bus up                                  Start the local singleton in the foreground
  bus down                                Stop the running instance
  bus restart                             Restart after changing server sources
  bus init --ide <ide> [--name n]          Register an identity for HTTP access
  bus setup [--ide <ide>] [--workspace <path>] [--dry-run] [--yes] [--with-agents] [--lang en|zh]
                                          Configure an IDE, optionally write AGENTS.md, then verify in isolation
  bus refresh-runtime [--json]             Refresh the stable shim launcher pointer
  bus quickstart [--json]                  Run an isolated demo task lifecycle
  bus status [--workspace <root>] [--json]  Read-only task and seat overview
  bus tasks [--workspace <root>] [--json]   Read-only task list
  bus stats [--json]                       Read-only operational statistics
  bus doctor [--check] [--full]            Environment and runtime diagnostics
  bus log [--all] [--json]                 Read aggregated events
  bus revoke --agent <agent_id>           Revoke an identity
  bus check-staged --files <a,b,c>         Warn about pre-commit task conflicts
  bus forget <workspace> [--dry-run]       Remove a workspace from the bus
  bus watch-enroll --ws <root> --agent <id> --ide <kimi|codex|opencode>

Environment: AGENT_BUS_HOME overrides ~/.agent-bus (for tests).`);
    return;
  }
  console.log(`agent-bus v${VERSION2} \u2014 \u591A IDE / \u591A Agent \u534F\u4F5C\u603B\u7EBF

\u7528\u6CD5\uFF1A
  bus up                                  \u524D\u53F0\u542F\u52A8\u5168\u5C40\u5355\u4F8B\uFF08bus.lock \u4E92\u65A5 + healthz\uFF09
  bus down                                \u505C\u6B62\u8FD0\u884C\u4E2D\u7684\u5B9E\u4F8B
  bus restart                             \u91CD\u542F\u5168\u5C40\u5355\u4F8B\uFF08\u6539\u8FC7 server/src \u540E\u5FC5\u8DD1\u2014\u2014\u603B\u7EBF\u4E0D\u968F IDE \u91CD\u542F\uFF09
  bus init --ide <claude-code|cursor|codex|minimax|...> [--name n] [--write <file>] [--with-seats] [--mask-token]
                                          \u9884\u6CE8\u518C principal \u5E76\u8F93\u51FA\u914D\u7F6E\u7247\u6BB5\uFF08\u5E42\u7B49\uFF09\uFF1B--with-seats\uFF1D\u6309\u521A\u94F8\u8EAB\u4EFD
                                          \u751F\u6210\u8FC7 V0\u2013V10 \u6821\u9A8C\u7684\u6837\u4F8B\u7F16\u5236 ~/.agent-bus/seats.json\uFF08\u5DF2\u6709\u4E0D\u8986\u76D6\uFF09
  bus setup --ide <ide> --workspace <\u7EDD\u5BF9\u8DEF\u5F84> [--dry-run] [--yes] [--with-agents]
                                          \u4E00\u952E\u5199 stdio shim \u914D\u7F6E\u3001\u53EF\u9009\u6295\u653E AGENTS.md\uFF0C\u5E76\u7528\u9694\u79BB\u5B9E\u4F8B\u9A8C\u8BC1
  bus refresh-runtime [--json]           \u5237\u65B0\u7A33\u5B9A shim launcher \u4E0E runtime \u6307\u9488\uFF08\u5347\u7EA7/\u6362 npm prefix \u540E\uFF09
  bus quickstart [--json]                \u9694\u79BB\u73AF\u5883\u6F14\u793A\u4E00\u6B21\u5B8C\u6574\u4EFB\u52A1\u95ED\u73AF\uFF0C\u4E0D\u63A5\u89E6\u771F\u5B9E\u603B\u7EBF
  bus status [--workspace <root>] [--agent <id>] [--all] [--json]
                                          \u4EBA\u7C7B\u53EA\u8BFB\u89C2\u8D26\uFF1A\u770B\u4EFB\u52A1\u3001\u5E2D\u4F4D\u4E0E\u5F53\u503C\uFF1B\u4E0D\u6CE8\u518C\u5DE5\u4F5C\u533A\u3001\u4E0D\u5199\u53F0\u8D26
  bus tasks [--workspace <root>] [--status <ready|claimed|working|blocked|completed|failed|cancelled|expired>] [--agent <id>] [--all] [--json]
                                          \u53EA\u8BFB\u4EFB\u52A1\u5217\u8868\uFF1B\u72B6\u6001\u679A\u4E3E\u4E0E TaskStatus \u4E00\u81F4
  bus stats [--json]                     \u53EA\u8BFB\u53F0\u8D26\u8FD0\u8425\u6307\u6807
  bus doctor [--check] [--full]           \u73AF\u5883\u5065\u5EB7\u4E0E\u8FD0\u884C\u65F6\u6821\u9A8C\uFF08\u4E0D\u662F\u4EFB\u52A1\u89C2\u8D26\uFF09\uFF1B--full\uFF1D\u53EA\u8BFB\u5168\u8BCA\u65AD
  bus log [--all] [--json] [--workspace <root>] [--since <iso|30m|2h|1d>]
                                          \u805A\u5408\u5404\u5DE5\u4F5C\u533A\u4E8B\u4EF6\uFF08--all \u542B\u5F52\u6863\u6BB5\u4E0E\u53F0\u8D26\uFF09\uFF1B--since \u53EA\u663E\u8BE5\u65F6\u523B
                                          \u4E4B\u540E\u7684\u4E8B\u4EF6\uFF08ISO 8601 \u6216\u76F8\u5BF9\u65F6\u957F m/h/d\uFF09\uFF0C\u89E3\u6790\u8D25\u663E\u5F0F\u62A5\u9519 exit 2
  bus revoke --agent <agent_id>           \u8EAB\u4EFD\u540A\u9500\u5373\u65F6\u9762\uFF08\u5185\u5B58\uFF0Bprincipals\uFF0Btokens \u4E09\u9762\u540C\u6B65\u5220\uFF0C\u540A\u9500\u540E
                                          \u8BE5\u8EAB\u4EFD\u5168\u90E8 token \u7ACB\u5373 401\uFF1Bserver \u672A\u8DD1\u65F6\u7ED9\u4E24\u8DEF\u63D0\u793A\uFF09
  bus check-staged --files <a,b,c> [--workspace_root <root>]
                                          pre-commit \u51B2\u7A81\u68C0\u6D4B\uFF08warn-only\uFF1BBUS_STRICT=1 \u624D\u62D2\u7EDD\uFF09
  bus forget <workspace-key|\u8DEF\u5F84> [--dry-run] [--force] [--purge-data]
                                          \u5DE5\u4F5C\u533A\u9000\u51FA\uFF08t-0358 \u4EF6\u2461\uFF09\uFF1A\u5B89\u5168\u95F8\uFF08\u5728\u98DE\u4EFB\u52A1/\u5F53\u503C\u5360\u7528\u62D2\uFF0C
                                          --force \u663E\u5F0F\u653E\u884C\uFF09\u2192 home \u56DB\u6E05\uFF08\u5404\u7559 .bak-forget\uFF09\u2192
                                          \u9879\u76EE .agent-bus \u9ED8\u8BA4\u4E0D\u5220\uFF08\u5BA1\u8BA1\u771F\u6E90\uFF1B--purge-data \u663E\u5F0F\u624D\u5220\uFF09
                                          \u2192 \u81EA\u52A8 stop/up\uFF08workspaces.json \u65E0 mtime \u70ED\u91CD\u8F7D\u94C1\u8BFE\uFF09
  bus watch-enroll --ws <\u7EDD\u5BF9\u8DEF\u5F84> --agent <id> --ide <kimi|codex|opencode> [--timeoutMs n]
                                          \u503C\u5B88\u8986\u76D6\u767B\u8BB0\uFF08t-0365 \u4E19\uFF09\uFF1A\u5F80 hook-state/watch-seats.json \u8FFD\u52A0
                                          \u5E2D\u4F4D\uFF08\u5E42\u7B49\u67E5\u91CD\uFF0C\u540C ws+agent \u5DF2\u5728\u2192exit 0\uFF09\uFF0B\u539F\u5B50\u5199\uFF0Baudit \u884C\uFF1B
                                          ide \u767D\u540D\u5355\u53EA\u6536\u5BBF\u4E3B\u578B\u5E2D\u4F4D\uFF08\u6C60\u5E2D\u4E0D\u5165\u6E05\u5355\u2014\u2014\u5DF2\u77E5\u9650\u5236 #23\uFF09

\u73AF\u5883\uFF1AAGENT_BUS_HOME \u8986\u76D6 ~/.agent-bus\uFF08\u6D4B\u8BD5\u7528\uFF09`);
}
async function cmdUp(home) {
  const { startServer: startServer2 } = await Promise.resolve().then(() => (init_http(), http_exports));
  try {
    const res = await startServer2({ home });
    if (res.strangerFallback) {
      console.log(`[agent-bus] \u7AEF\u53E3\u88AB\u964C\u751F\u8FDB\u7A0B\u5360\u7528 \u2192 +1\uFF0C\u5DF2\u6301\u4E45\u5316 config.json`);
    }
    console.log(`[agent-bus] \u5DF2\u542F\u52A8\uFF1Apid=${res.pid} port=${res.port} home=${home}`);
    console.log(`[agent-bus] \u7AEF\u70B9\uFF1Ahttp://127.0.0.1:${res.port}/mcp  \xB7  healthz\uFF1A/healthz  \xB7  Ctrl+C \u505C\u6B62`);
    const shutdown = async () => {
      await res.close();
      console.log(`[agent-bus] \u5DF2\u505C\u6B62`);
      process2.exit(0);
    };
    process2.on("SIGINT", () => void shutdown());
    process2.on("SIGTERM", () => void shutdown());
    const shutdownMarker = path27.join(home, "bus.shutdown");
    try {
      fs24.rmSync(shutdownMarker, { force: true });
    } catch {
    }
    const gracefulPoll = setInterval(() => {
      try {
        if (fs24.existsSync(shutdownMarker)) {
          clearInterval(gracefulPoll);
          console.log("[agent-bus] \u6536\u5230\u4F18\u96C5\u505C\u673A\u6807\u8BB0\uFF08bus.shutdown\uFF09\u2014\u2014\u8D70 close() \u4F18\u96C5\u9000\u51FA\uFF08\u5FEB\u7167\u843D\u76D8\uFF09");
          void shutdown();
        }
      } catch {
      }
    }, 5e3);
    if (typeof gracefulPoll.unref === "function") gracefulPoll.unref();
  } catch (e) {
    console.error(`[agent-bus] \u542F\u52A8\u5931\u8D25\uFF1A${e instanceof Error ? e.message : String(e)}`);
    process2.exit(2);
  }
}
async function cmdDown(home) {
  const lockFile = path27.join(home, "bus.lock");
  const lock = readJson(lockFile);
  if (!lock) {
    console.log("[agent-bus] \u672A\u53D1\u73B0\u8FD0\u884C\u4E2D\u7684\u5B9E\u4F8B\uFF08\u65E0 bus.lock\uFF09");
    return;
  }
  const alive = await new Promise((resolve) => {
    try {
      process2.kill(lock.pid, 0);
      resolve(true);
    } catch {
      resolve(false);
    }
  });
  if (!alive) {
    fs24.unlinkSync(lockFile);
    console.log(`[agent-bus] \u9501\u6307\u5411\u7684\u8FDB\u7A0B pid=${lock.pid} \u5DF2\u6B7B\uFF0C\u6E05\u7406\u9648\u65E7\u9501`);
    return;
  }
  const shutdownMarker = path27.join(home, "bus.shutdown");
  fs24.writeFileSync(shutdownMarker, (/* @__PURE__ */ new Date()).toISOString(), "utf8");
  let graceful = false;
  for (let i = 0; i < 30; i++) {
    await new Promise((r) => setTimeout(r, 500));
    try {
      process2.kill(lock.pid, 0);
    } catch {
      graceful = true;
      break;
    }
  }
  try {
    fs24.rmSync(shutdownMarker, { force: true });
  } catch {
  }
  if (graceful) {
    console.log(`[agent-bus] \u5DF2\u4F18\u96C5\u505C\u6B62 pid=${lock.pid}\uFF08close() \u5FEB\u7167\u843D\u76D8\u5B8C\u6210\uFF09`);
    try {
      releaseBusLock(lockFile, lock.pid);
    } catch {
      try {
        fs24.unlinkSync(lockFile);
      } catch {
      }
    }
    return;
  }
  console.log(`[agent-bus] \u4F18\u96C5\u505C\u673A 15s \u672A\u9000 \u2192 TerminateProcess \u515C\u5E95\uFF08\u6700\u8FD1 \u226460s \u4EFB\u52A1\u6001\u5C06\u7531\u542F\u52A8\u91CD\u653E\u91CD\u5EFA\uFF09`);
  process2.kill(lock.pid);
  for (let i = 0; i < 50; i++) {
    await new Promise((r) => setTimeout(r, 100));
    try {
      process2.kill(lock.pid, 0);
    } catch {
      break;
    }
  }
  try {
    releaseBusLock(lockFile, lock.pid);
  } catch {
    try {
      fs24.unlinkSync(lockFile);
    } catch {
    }
  }
  console.log(`[agent-bus] \u5DF2\u505C\u6B62 pid=${lock.pid}`);
}
async function cmdRestart(home) {
  await cmdDown(home);
  const nodeArgs = cliNodeArgs();
  if (!fs24.existsSync(nodeArgs[0])) {
    console.error(`[agent-bus] \u627E\u4E0D\u5230 CLI \u542F\u52A8\u5165\u53E3\uFF08${nodeArgs[0]}\uFF09\uFF0C\u65E0\u6CD5 restart\u3002\u8BF7\u624B\u52A8 bus down \u540E bus up\u3002`);
    process2.exit(2);
  }
  const { spawn: spawn3 } = await import("node:child_process");
  const isWin = process2.platform === "win32";
  const child = isWin ? spawn3("cmd.exe", ["/c", "start", "/b", "", process2.execPath, ...nodeArgs, "up"], {
    stdio: "ignore",
    windowsHide: true,
    env: { ...process2.env, AGENT_BUS_HOME: home }
  }) : spawn3(process2.execPath, [...nodeArgs, "up"], {
    stdio: "ignore",
    detached: true,
    env: { ...process2.env, AGENT_BUS_HOME: home }
  });
  child.unref();
  const cfg = loadConfig(home);
  const port = cfg.port ?? 17341;
  for (let i = 0; i < 100; i += 1) {
    await new Promise((r) => setTimeout(r, 200));
    const info = await new Promise((resolve) => {
      import("node:http").then(({ default: http3 }) => {
        const req = http3.get({ host: "127.0.0.1", port, path: "/healthz", timeout: 1200 }, (res2) => {
          let body = "";
          res2.on("data", (c) => body += c.toString("utf8"));
          res2.on("end", () => {
            try {
              resolve(JSON.parse(body));
            } catch {
              resolve(null);
            }
          });
        });
        req.on("error", () => resolve(null));
        req.on("timeout", () => {
          req.destroy();
          resolve(null);
        });
      });
    });
    if (info !== null && info["status"] === "ready") {
      console.log(`[agent-bus] \u5DF2\u91CD\u542F\uFF1Apid=${String(info["pid"])} port=${String(info["port"])} code_hash=${String(info["code_hash"] ?? "unknown")} src_hash=${String(info["src_hash"] ?? "unknown")} bin_hash=${String(info["bin_hash"] ?? "unknown")}`);
      return;
    }
  }
  console.error(`[agent-bus] \u91CD\u542F\u540E 20s \u5185\u672A\u5C31\u7EEA\uFF08port=${port}\uFF09\u3002\u8BF7\u67E5 bus log \u6216\u624B\u52A8 bus up \u89C2\u5BDF\u8F93\u51FA\u3002`);
  process2.exit(2);
}
function cmdInit(home, argv) {
  const { values } = parseArgs2({
    args: argv.slice(1),
    options: {
      ide: { type: "string" },
      name: { type: "string" },
      write: { type: "string" },
      port: { type: "string" },
      "with-seats": { type: "boolean" },
      "mask-token": { type: "boolean" }
    }
  });
  if (!values.ide) {
    console.error("\u7528\u6CD5\uFF1Abus init --ide <claude-code|cursor|codex|minimax|...> [--name n] [--write <file>] [--with-seats] [--mask-token]");
    process2.exit(2);
  }
  const minted = mintPrincipal({ home, ide: values.ide, name: values.name });
  const port = values.port ? Number(values.port) : loadConfig(home).port;
  const name = values.name ?? values.ide;
  console.log(`[agent-bus] ${minted.created ? "\u5DF2\u6CE8\u518C" : "\u5DF2\u5B58\u5728\uFF08\u5E42\u7B49\u590D\u7528\uFF09"}\uFF1Aagent_id=${minted.agent_id} ide=${values.ide}`);
  if (values["with-seats"]) {
    const r = writeSampleSeats(home, { seal: name, agentId: minted.agent_id, ide: values.ide });
    if (r === "created") {
      console.log(`[agent-bus] \u5DF2\u751F\u6210\u6837\u4F8B\u7F16\u5236 ${path27.join(home, "seats.json")}\uFF08seat=\u4E3B\u7406\uFF0Cseal=${name}\u2014\u2014\u6309\u672C\u673A\u521A\u94F8\u540D\u518C\u751F\u6210\uFF0C\u8FC7 V0\u2013V10 \u6821\u9A8C\uFF0C\u53EF\u76F4\u63A5\u70B9\u536F\u8BA4\u300C\u4E3B\u7406\u300D\u5E2D\uFF1B\u589E\u5220\u5E2D\u4F4D\u76F4\u63A5\u7F16\u8F91\u8BE5\u6587\u4EF6\uFF09`);
    } else {
      console.log(`[agent-bus] \u5DF2\u5B58\u5728 seats.json\u2014\u2014\u6837\u4F8B\u7F16\u5236\u672A\u8986\u76D6\uFF08\u7F16\u8F91\u73B0\u6709\u6587\u4EF6\u5373\u53EF\uFF09`);
    }
  }
  if (!minted.token) {
    console.log(`[agent-bus] \u8BE5\u6761\u76EE\u4E3A hash-only\uFF08\u65B0\u7B7E\u53D1\u4E0D\u843D\u660E\u6587\uFF09\u2014\u2014Bearer token \u53EA\u5728\u9996\u6B21 init \u7684\u8F93\u51FA\u91CC\u51FA\u73B0\u8FC7\uFF1B
[agent-bus] \u82E5\u5DF2\u9057\u5931\uFF1A\u5220\u9664 principals.json \u4E2D\u8BE5 issued \u6761\u76EE\u540E\u91CD\u65B0 init \u91CD\u94F8\uFF08agent_id \u5C06\u66F4\u6362\uFF09\u3002`);
  } else {
    console.log(`[agent-bus] token=${maskToken(minted.token)}`);
    const snippet = snippetFor(values.ide, name, minted.token, port);
    const displaySnippet = values["mask-token"] ? snippetFor(values.ide, name, minted.token, port, { maskToken: true }) : snippet;
    console.log(displaySnippet);
    if (values.write) {
      try {
        const r = writeMarkedSection(values.write, snippet);
        console.log(`[agent-bus] ${r.written ? `\u5DF2\u5199\u5165 ${values.write}\uFF08\u6807\u8BB0\u6BB5\u5E42\u7B49\uFF09` : "\u5185\u5BB9\u65E0\u53D8\u5316\uFF0C\u672A\u5199\u5165"}${r.rolledBack ? `\uFF1B\u5DF2\u56DE\u6EDA\uFF1A${r.rolledBack}` : ""}`);
      } catch (e) {
        console.error(`[agent-bus] \u5199\u5165\u88AB\u62D2\u7EDD\uFF1A${e instanceof Error ? e.message : String(e)}`);
        process2.exit(3);
      }
    }
  }
  console.log(`
[agent-bus] AGENTS.md \u5F3A\u5236\u6761\uFF08\u89C1 templates/AGENTS-fragment.md\uFF09\u4E0E git hook \u7247\u6BB5\u89C1 templates/`);
}
function writeSampleSeats(home, opts) {
  const file = path27.join(home, "seats.json");
  if (fs24.existsSync(file)) return "exists";
  const doc = {
    schema_version: 1,
    seats: [
      {
        seat: "\u4E3B\u7406",
        seal: opts.seal,
        agent_id: opts.agentId,
        duty: ["entry"],
        review: "L1-lead",
        resident: true,
        channels: [opts.ide],
        bindings: {}
      }
    ],
    vacated: []
  };
  fs24.writeFileSync(file, JSON.stringify(doc, null, 2) + "\n", "utf8");
  return "created";
}
async function cmdDoctor(home, argv) {
  if (argv.includes("--security")) {
    const tokensFile = path27.join(home, "tokens.json");
    console.log(`[doctor] \u2500\u2500 security \u6C47\u603B\uFF08${home}\uFF09\u2500\u2500`);
    if (process2.platform === "win32") {
      const acl = probeWindowsAcl(tokensFile);
      const icon = acl.verdict === "safe" ? "\u2713" : acl.verdict === "too-wide" ? "\u2717" : "\u26A0";
      console.log(`[doctor] ${icon} tokens.json ACL\uFF1A${acl.detail}`);
    } else {
      const m = posixTokenFileMode(tokensFile);
      if (m === null) {
        console.log(`[doctor] \u26A0 tokens.json \u6743\u9650\uFF1A\u975E Windows \u5E73\u53F0\u2014\u2014stat mode \u9762\u672A\u5B9E\u73B0\uFF08ACL \u63A2\u6D4B\u4E3A Windows \u4E13\u5C5E\uFF09\uFF0C\u8BF7\u624B\u52A8\u786E\u8BA4 0600`);
      } else if (m.mode === null) {
        console.log(`[doctor] \u26A0 tokens.json \u4E0D\u5B58\u5728\uFF08bus init \u524D\u5E38\u6001\u2014\u2014\u65E0\u51ED\u636E\u53EF\u4FDD\u62A4\uFF09`);
      } else if (m.narrow) {
        console.log(`[doctor] \u2713 tokens.json \u6743\u9650 0${m.mode.toString(8)}\uFF08owner-only \u6536\u655B\uFF09`);
      } else {
        console.log(`[doctor] \u2717 tokens.json \u6743\u9650 0${m.mode.toString(8)} \u8FC7\u5BBD\uFF08\u5E94 0600\uFF09\u2014\u2014chmod 600 \u4FEE\u590D`);
      }
    }
    if (hasAdminCapability(home)) {
      console.log(`[doctor] \u26A0 admin capability \u5728\u4F4D\uFF08${ADMIN_CAPABILITY_FILE}\uFF09\u2014\u2014\u8DE8\u8EAB\u4EFD\u540A\u9500\u5DF2\u6388\u6743\uFF1B\u56DE\u6536\uFF1D\u5220\u8BE5\u6587\u4EF6`);
    } else {
      console.log(`[doctor] \u2713 admin capability \u4E0D\u5728\u4F4D\u2014\u2014\u8DE8\u8EAB\u4EFD\u540A\u9500\u5DF2\u9501\uFF08self-only\uFF1B\u6388\u6743\u65B9\u5F0F\u89C1 SECURITY.md \xA73\uFF09`);
    }
    const cfg = loadConfigChecked(home);
    const lim = cfg.cfg.bootstrap_rate_limit ?? 20;
    console.log(`[doctor] ${lim === 0 ? "\u26A0" : "\u2713"} bootstrap \u9650\u6D41\uFF1A${lim === 0 ? "\u5DF2\u5173\u95ED\uFF080\uFF09\u2014\u2014\u672C\u673A\u8FDB\u7A0B\u53EF\u65E0\u9650\u65B0\u94F8\u8EAB\u4EFD" : `\u6BCF\u5206\u949F\u65B0\u94F8\u4E0A\u9650 ${lim} \u6B21`}`);
    return;
  }
  if (argv.includes("--check")) {
    const r = await checkRuntime(home);
    if (r.healthy) {
      console.log(`[doctor] \u2713 agent-bus v${r.version} @ :${r.port} status=${r.status} tools=${r.tools} bus_status=${r.bus_status_ok ? "ok" : "err"} principals=${r.principals} runtime=${r.runtime_ok ? "ok" : "missing"} deadlinks=${r.deadlinks ?? "?"}${(r.deadlinks ?? 0) > 0 ? "\uFF08\u26A0 \u6709\u6B7B\u94FE\u2014\u2014node tools/scan-deadlinks.mjs \u770B\u660E\u7EC6\uFF09" : ""}`);
      if (r.runtime_message) console.log(`[doctor] \u26A0 ${r.runtime_message}`);
    } else {
      console.error(`[doctor] \u2717 ${r.message}`);
      process2.exit(4);
    }
    return;
  }
  printStaticPaths();
}
async function cmdRevoke(home, argv) {
  const { values } = parseArgs2({
    args: argv.slice(1),
    options: {
      agent: { type: "string" }
    }
  });
  const agentId = values.agent;
  if (!agentId || agentId.trim() === "") {
    console.error("\u7528\u6CD5\uFF1Abus revoke --agent <agent_id>\uFF08\u5728\u7F16\u540D\u5355\u770B bus_seats / bus doctor --check\uFF09");
    process2.exit(2);
  }
  const cl = loadConfigChecked(home);
  if (cl.portUntrusted) {
    console.error(`[revoke] \u2717 ${cl.warnings[0] ?? "config.json \u4E0D\u53EF\u4FE1\u8D56"}\u2014\u2014\u4FEE\u597D config.json \u540E\u91CD\u8BD5`);
    process2.exit(2);
  }
  const tf = loadTokensFile(home);
  const entries = Object.values(tf.tokens);
  const pick = entries.find((e) => e.agent_id !== agentId) ?? entries.find((e) => e.agent_id === agentId);
  if (!pick || typeof pick.token !== "string" || pick.token === "") {
    console.error("[revoke] \u2717 tokens.json \u65E0\u53EF\u7528\u51ED\u636E\u2014\u2014\u8FD0\u884C\u4E2D\u540A\u9500\u987B\u6301\u6709\u6548\u51ED\u636E\uFF1B\u6216\u8001\u4E09\u6B65 stop\u2192\u6539\u76D8\u2192up\uFF08\u76D8\u9762\u76F4\u5220\u4ECD\u6709\u6548\uFF09");
    process2.exit(3);
  }
  const bearerAgentId = entries.find((e) => e.token === pick.token)?.agent_id;
  if (bearerAgentId !== void 0 && bearerAgentId !== agentId && !hasAdminCapability(home)) {
    console.error(`[revoke] \u2717 403\uFF1A\u9ED8\u8BA4\u4EC5\u53EF\u540A\u9500\u81EA\u5DF1\uFF08self\uFF09\u3002${adminCapabilityHint()}`);
    process2.exit(8);
  }
  let res;
  try {
    res = await fetch(`http://127.0.0.1:${cl.cfg.port}/revoke`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${pick.token}` },
      body: JSON.stringify({ agent_id: agentId })
    });
  } catch {
    console.error(`[revoke] \u2717 \u7AEF\u53E3 ${cl.cfg.port} \u65E0\u54CD\u5E94\uFF1A\u603B\u7EBF\u672A\u8FD0\u884C\u3002\u4E24\u8DEF\uFF1A\u2460 bus up \u540E\u91CD\u8BD5\uFF08\u540A\u9500\u5373\u65F6\u751F\u6548\u542B\u5185\u5B58\u9762\uFF09\uFF1B\u2461 \u8001\u4E09\u6B65 stop\u2192\u6539\u76D8\u2192up`);
    process2.exit(4);
  }
  if (res.status === 401) {
    console.error("[revoke] \u2717 401\uFF1A\u672C\u5730\u51ED\u636E\u4E0E server \u540D\u518C\u4E0D\u9F50\uFF08tokens.json \u4E0E principals.json \u6F02\u79FB\uFF1F\uFF09\u2014\u2014bus doctor --check \u770B");
    process2.exit(5);
  }
  if (res.status === 403) {
    const j2 = await res.json().catch(() => ({}));
    console.error(`[revoke] \u2717 403\uFF1A${j2.message ?? "\u9ED8\u8BA4\u4EC5 self"}`);
    process2.exit(8);
  }
  if (res.status === 404) {
    const j2 = await res.json().catch(() => ({}));
    console.error(`[revoke] \u2717 404\uFF1A${j2.message ?? "\u67E5\u65E0\u6B64 agent_id"}`);
    process2.exit(6);
  }
  if (!res.ok) {
    const j2 = await res.json().catch(() => ({}));
    console.error(`[revoke] \u2717 HTTP ${res.status}\uFF1A${j2.message ?? res.statusText}`);
    process2.exit(7);
  }
  const j = await res.json().catch(() => ({}));
  console.log(`[revoke] \u2713 agent_id=${j.agent_id} issued-=${j.issued_removed} tokens-=${j.tokens_removed} mem-=${j.mem_removed}\u2014\u2014\u8BE5\u8EAB\u4EFD\u5168\u90E8 token \u5373\u65F6\u5931\u6548`);
  if (j.self_revoked === true) console.log("[revoke] \u26A0 \u540A\u9500\u7684\u662F\u5F53\u524D Bearer \u8EAB\u4EFD\u81EA\u8EAB\u2014\u2014\u540E\u7EED\u8BF7\u6C42\u5C06 401\uFF08\u8F6E\u6362\u573A\u666F\uFF1Abus init \u91CD\u94F8\u65B0\u8EAB\u4EFD\uFF09");
}
function parseSinceMs(raw, nowMs) {
  if (raw === void 0) return void 0;
  const rel = raw.match(/^(\d+)([mhd])$/);
  if (rel !== null) {
    const unitMs = rel[2] === "m" ? 6e4 : rel[2] === "h" ? 36e5 : 864e5;
    return nowMs - Number(rel[1]) * unitMs;
  }
  const t = Date.parse(raw);
  if (Number.isNaN(t)) {
    console.error(`[bus log] --since \u65E0\u6CD5\u89E3\u6790\uFF1A${raw}\uFF08\u63A5\u53D7 ISO 8601 \u65F6\u95F4\u6233\u6216\u76F8\u5BF9\u65F6\u957F\u5982 30m/2h/1d\uFF09`);
    process2.exit(2);
  }
  return t;
}
function cmdLog(home, argv) {
  const { values } = parseArgs2({
    args: argv.slice(1),
    options: {
      since: { type: "string" },
      all: { type: "boolean" },
      json: { type: "boolean" },
      workspace: { type: "string" }
    }
  });
  const asJson = values.json === true;
  const sinceMs = parseSinceMs(values.since, Date.now());
  const inWindow = (iso) => sinceMs === void 0 || Date.parse(iso) >= sinceMs;
  const registry = loadWorkspacesFile(home);
  const filterWs = values.workspace;
  for (const w of registry.workspaces) {
    if (filterWs && !w.root.includes(filterWs) && !w.key.includes(filterWs.toLowerCase())) continue;
    const busDir = path27.join(w.root, ".agent-bus");
    if (!fs24.existsSync(busDir)) continue;
    console.log(`
=== ${w.root} ===`);
    const rows = [];
    const cur = readJsonl(path27.join(busDir, "events.jsonl"));
    for (const e of cur.rows) {
      if (!inWindow(e.ts)) continue;
      rows.push(asJson ? { kind: e.kind, text: JSON.stringify(e) } : { kind: e.kind, text: formatEvent(e, false) });
    }
    if (values.all) {
      for (const f of fs24.readdirSync(busDir).filter((f2) => /^events-\d+\.jsonl$/.test(f2))) {
        const r = readJsonl(path27.join(busDir, f));
        for (const e of r.rows) if (inWindow(e.ts)) rows.push(...eventLines(e));
      }
      const archiveDir = path27.join(busDir, "archive");
      if (fs24.existsSync(archiveDir)) {
        for (const f of fs24.readdirSync(archiveDir).filter((f2) => isArchiveName(f2))) {
          void readJsonlGz(path27.join(archiveDir, f)).then((r) => {
            for (const e of r.rows) if (inWindow(e.ts)) console.log(formatEvent(e, asJson));
          });
        }
      }
      const ledger = readJsonl(path27.join(busDir, "ledger.jsonl")).rows;
      for (const row of ledger) {
        if (!inWindow(row.at)) continue;
        console.log(`[ledger] seq=${row.seq} ${row.task_id} ${row.terminal}${row.result_ref ? ` result_ref=${row.result_ref}` : ""}${row.reason ? ` reason=${row.reason}` : ""}`);
      }
    }
    rows.sort((a, b) => Number(a.text.match(/seq=(\d+)/)?.[1] ?? 0) - Number(b.text.match(/seq=(\d+)/)?.[1] ?? 0));
    for (const r of rows) console.log(r.text);
  }
}
function eventLines(e) {
  return [{ kind: e.kind, text: formatEvent(e, false) }];
}
function formatEvent(e, asJson) {
  if (asJson) return JSON.stringify(e);
  const task = e.task_id ? ` ${e.task_id}` : "";
  const agent = e.agent_id ? ` by=${e.agent_id}` : "";
  return `seq=${e.seq} ${e.ts} ${e.kind}${task}${agent}`;
}
function pickCheckStagedToken(home, workspaceRoot) {
  const entries = Object.values(loadTokensFile(home).tokens).filter((e) => typeof e.token === "string" && e.token !== "");
  if (entries.length === 0) return "";
  let wantedKey;
  if (workspaceRoot !== void 0) {
    try {
      wantedKey = normalizeWorkspaceRoot(workspaceRoot).key;
    } catch {
    }
  }
  const principals = new Map(loadPrincipals(home).principals.map((p) => [p.agent_id, p]));
  const matching = wantedKey === void 0 ? [] : entries.filter((e) => principals.get(e.agent_id)?.workspace_roots.includes(wantedKey));
  const pool = matching.length > 0 ? matching : entries;
  pool.sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
  return pool[0]?.token ?? "";
}
async function cmdCheckStaged(home, argv) {
  const { values } = parseArgs2({
    args: argv.slice(1),
    options: {
      files: { type: "string" },
      workspace_root: { type: "string" }
    }
  });
  const files = (values.files ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  if (files.length === 0) {
    console.error("\u7528\u6CD5\uFF1Abus check-staged --files <a.ts,b.ts> [--workspace_root <git root>]");
    process2.exit(2);
  }
  let tasks = null;
  let source = "";
  const cfg = loadConfig(home);
  const token = pickCheckStagedToken(home, values.workspace_root);
  if (!token) console.error("[check-staged] \u672C\u673A\u65E0\u53EF\u7528\u51ED\u636E\uFF0C\u6539\u7528 state.json\uFF08\u9648\u65E7\u9762\uFF09");
  try {
    const r = await fetch(`http://127.0.0.1:${cfg.port}/state${values.workspace_root ? `?workspace_root=${encodeURIComponent(values.workspace_root)}` : ""}`, {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(1500)
    });
    if (r.ok) {
      const j = await r.json();
      tasks = j.tasks;
      source = `server :${cfg.port}`;
    } else if (r.status === 401) {
      console.error("[check-staged] server \u540D\u518C\u4E0D\u8BA4\u6B64\u51ED\u636E\uFF0C\u56DE\u843D state.json");
    } else if (r.status === 403) {
      console.error("[check-staged] \u8BE5\u8EAB\u4EFD\u672A\u89C2\u6D4B\u672C\u5DE5\u4F5C\u533A\uFF0C\u56DE\u843D state.json");
    }
  } catch {
  }
  if (!tasks) {
    const wsRoot = values.workspace_root;
    if (!wsRoot) {
      console.error("[check-staged] server \u4E0D\u5065\u5EB7\u4E14\u672A\u4F20 --workspace_root\uFF0C\u65E0\u6CD5\u56DE\u843D state.json");
      process2.exit(2);
    }
    const stateFile = path27.join(wsRoot, ".agent-bus", "state.json");
    const saved = readJson(stateFile);
    tasks = saved?.tasks ?? [];
    source = "state.json\uFF08\u226460s \u6EDE\u540E\uFF09";
  }
  const conflicts = [];
  for (const t of tasks) {
    const hit = files.filter((f) => t.active_files.some((a) => a === f || a.endsWith("/" + f) || f.endsWith("/" + a)));
    if (hit.length > 0) conflicts.push({ task_id: t.task_id, holder: t.lease_owner, files: hit });
  }
  if (conflicts.length > 0) {
    console.warn(`[check-staged] \u26A0 \u51B2\u7A81\u68C0\u6D4B\uFF08\u6765\u6E90 ${source}\uFF09\uFF1A\u4EE5\u4E0B\u6587\u4EF6\u6B63\u88AB\u5176\u4ED6\u4EFB\u52A1\u6301\u6709\uFF1A`);
    for (const c of conflicts) {
      console.warn(`  ${c.task_id}\uFF08holder=${c.holder ?? "\u65E0"}\uFF09\uFF1A${c.files.join(", ")}`);
    }
    if (process2.env["BUS_STRICT"] === "1") {
      console.error("[check-staged] BUS_STRICT=1 \u2192 \u62D2\u7EDD\u63D0\u4EA4");
      process2.exit(1);
    }
    console.warn("[check-staged] warn-only\uFF1A\u4E0D\u963B\u6B62\u63D0\u4EA4\uFF08BUS_STRICT=1 \u53EF\u6539\u4E3A\u62D2\u7EDD\uFF09");
  } else {
    console.log(`[check-staged] \u65E0\u51B2\u7A81\uFF08\u6765\u6E90 ${source}\uFF0Cfiles=${files.length}\uFF09`);
  }
}
async function cmdForget(home, argv) {
  const { values, positionals } = parseArgs2({
    args: argv.slice(1),
    options: {
      "dry-run": { type: "boolean" },
      force: { type: "boolean" },
      "purge-data": { type: "boolean" }
    },
    allowPositionals: true
  });
  const target = positionals[0];
  if (!target) {
    console.error("\u7528\u6CD5\uFF1Abus forget <workspace-key|\u8DEF\u5F84> [--dry-run] [--force] [--purge-data]");
    process2.exit(2);
  }
  const dryRun = values["dry-run"] === true;
  const force = values.force === true;
  const purgeData = values["purge-data"] === true;
  const { key } = normalizeWorkspaceRoot(target);
  const registry = loadWorkspacesFile(home);
  const entry2 = registry.workspaces.find((w) => w.key === key || normalizeWorkspaceRoot(w.root).key === key);
  if (!entry2) {
    console.error(`[forget] \u6CE8\u518C\u8868\u65E0\u6B64\u5DE5\u4F5C\u533A\uFF1A${key}\uFF08bus doctor \u770B\u73B0\u5F79\u6E05\u5355\uFF09`);
    process2.exit(2);
  }
  const root = entry2.root;
  const busDir = path27.join(root, ".agent-bus");
  const actions = [];
  console.log(`[forget] \u76EE\u6807\u5DE5\u4F5C\u533A\uFF1Akey=${entry2.key} root=${root}`);
  const stateFile = path27.join(busDir, "state.json");
  const saved = readJson(stateFile);
  const inflight = (saved?.tasks ?? []).filter((t) => !["completed", "failed", "cancelled", "expired"].includes(t.status));
  if (inflight.length > 0 && !force) {
    console.error(`[forget] \u2718 \u62D2\u7EDD\uFF1A\u8BE5\u533A\u6709 ${inflight.length} \u5F20\u5728\u98DE/\u672A\u7EC8\u6001\u4EFB\u52A1\uFF08${inflight.map((t) => `${t.task_id}:${t.status}`).join("\u3001")}\uFF09\u2014\u2014\u5148\u529E\u7ED3\u6216 --force`);
    process2.exit(3);
  }
  const duty = loadDutyForForget(home);
  const dutyHits = duty.filter((d) => (d.workspace ?? "").toLowerCase() === entry2.key);
  if (dutyHits.length > 0 && !force) {
    console.error(`[forget] \u2718 \u62D2\u7EDD\uFF1Aduty \u6709\u8BE5\u533A\u5F53\u503C\u6761\u76EE\uFF08${dutyHits.map((d) => d.seat).join("\u3001")}\uFF09\u2014\u2014\u5148\u6302\u5370\uFF08bus_checkout\uFF09\u6216 --force`);
    process2.exit(3);
  }
  const poolHit = listPools(home).find((p) => p.workspace_key === entry2.key && Array.isArray(p.occupancy) && p.occupancy.length > 0);
  if (poolHit && !force) {
    console.error(`[forget] \u2718 \u62D2\u7EDD\uFF1A\u6C60 ${poolHit.workspace_key} \u6709\u5360\u7528\uFF08${(poolHit.occupancy ?? []).length} \u5E2D\uFF09\u2014\u2014\u5148\u6302\u5370\u6216 --force`);
    process2.exit(3);
  }
  if (force && (inflight.length > 0 || dutyHits.length > 0 || poolHit)) {
    console.log(`[forget] \u26A0 --force \u653E\u884C\u5B89\u5168\u95F8\uFF08\u5728\u98DE=${inflight.length} duty=${dutyHits.length} \u6C60\u5360\u7528=${poolHit ? "\u6709" : "\u65E0"}\uFF09`);
  }
  actions.push(`workspaces.json \u5220\u6CE8\u518C\u6761\u76EE ${entry2.key}`);
  actions.push(`principals.json \u6E05\u8BE5\u533A\u62C9\u6863 cursor`);
  if (dutyHits.length > 0) actions.push(`duty.json \u5220\u8BE5\u533A\u5F53\u503C\u6761\u76EE \xD7${dutyHits.length}`);
  if (fs24.existsSync(poolPathOf(home, entry2.key))) actions.push(`identity-pools \u6C60\u6587\u4EF6\u5220\uFF08${path27.basename(poolPathOf(home, entry2.key))}\uFF09`);
  if (purgeData) actions.push(`\u26A0 \u9879\u76EE .agent-bus/ \u6574\u76EE\u5F55\u5220\u9664\uFF08--purge-data\uFF0C\u5BA1\u8BA1\u771F\u6E90\u968F\u5220\u2014\u2014\u542B events/ledger/payload-digests\uFF09`);
  else actions.push(`\u9879\u76EE .agent-bus/ \u4FDD\u7559\uFF08\u5BA1\u8BA1\u771F\u6E90\uFF1B--purge-data \u624D\u5220\uFF09`);
  actions.push(`\u603B\u7EBF stop \u2192 \u6E05 \u2192 up\uFF08workspaces.json \u65E0 mtime \u70ED\u91CD\u8F7D\u94C1\u8BFE\uFF09`);
  if (dryRun || !force) {
    console.log(`[forget] ${dryRun ? "dry-run \u9884\u89C8" : "\u9884\u89C8\uFF08\u672A\u4F20 --force\uFF0C\u53EA\u5217\u4E0D\u52A8\uFF09"}\u2014\u2014\u5C06\u6267\u884C\uFF1A`);
    for (const a of actions) console.log(`  \xB7 ${a}`);
    if (!dryRun) console.log(`[forget] \u786E\u8BA4\u65E0\u8BEF\u540E\u52A0 --force \u6267\u884C\uFF08\u6216 --dry-run \u4FDD\u6301\u53EA\u8BFB\uFF09`);
    return;
  }
  console.log(`[forget] [1/4] \u603B\u7EBF stop\u2026`);
  await cmdDown(home);
  console.log(`[forget] [2/4] home \u56DB\u6E05\u2026`);
  const bak = (file) => {
    const bakPath = `${file}.bak-forget`;
    try {
      fs24.copyFileSync(file, bakPath);
    } catch {
    }
    return bakPath;
  };
  const wsFile = path27.join(home, "workspaces.json");
  bak(wsFile);
  const kept = registry.workspaces.filter((w) => w.key !== entry2.key);
  saveWorkspacesForget(home, kept);
  console.log(`  \xB7 workspaces.json\uFF1A${registry.workspaces.length} \u2192 ${kept.length} \u6761\uFF08.bak-forget \u5DF2\u7559\uFF09`);
  const prFile = path27.join(home, "principals.json");
  bak(prFile);
  const prRaw = readJson(prFile);
  if (prRaw && Array.isArray(prRaw["principals"])) {
    let cleaned = 0;
    for (const p of prRaw["principals"]) {
      if (typeof p["workspace_key"] === "string" && p["workspace_key"].toLowerCase() === entry2.key) {
        delete p["cursor"];
        cleaned += 1;
      }
    }
    fs24.writeFileSync(prFile, JSON.stringify(prRaw, null, 2), "utf8");
    console.log(`  \xB7 principals.json\uFF1A\u6E05 ${cleaned} \u6761\u8BE5\u533A cursor\uFF08.bak-forget \u5DF2\u7559\uFF09`);
  }
  const dutyFile = path27.join(home, "duty.json");
  if (dutyHits.length > 0) {
    bak(dutyFile);
    const dutyRaw = readJson(dutyFile);
    if (dutyRaw && Array.isArray(dutyRaw["duty"])) {
      const dutyArr = dutyRaw["duty"];
      const before = dutyArr.length;
      dutyArr.filter((d) => String(d["workspace"] ?? "").toLowerCase() !== entry2.key);
      const keptDuty = dutyArr.filter((d) => String(d["workspace"] ?? "").toLowerCase() !== entry2.key);
      dutyRaw["duty"] = keptDuty;
      fs24.writeFileSync(dutyFile, JSON.stringify(dutyRaw, null, 2), "utf8");
      console.log(`  \xB7 duty.json\uFF1A${before} \u2192 ${keptDuty.length} \u6761\uFF08.bak-forget \u5DF2\u7559\uFF09`);
    }
  }
  const poolFile = poolPathOf(home, entry2.key);
  if (fs24.existsSync(poolFile)) {
    bak(poolFile);
    fs24.rmSync(poolFile, { force: true });
    console.log(`  \xB7 \u6C60\u6587\u4EF6\u5220\uFF1A${path27.basename(poolFile)}\uFF08.bak-forget \u5DF2\u7559\uFF09`);
  }
  if (purgeData) {
    console.log(`[forget] [3/4] --purge-data\uFF1A\u5220\u9664\u9879\u76EE ${busDir}\uFF08\u5BA1\u8BA1\u771F\u6E90\u968F\u5220\u2014\u2014\u5DF2\u4E8C\u6B21\u786E\u8BA4\u8BED\u4E49\uFF09\u2026`);
    fs24.rmSync(busDir, { recursive: true, force: true });
  } else {
    console.log(`[forget] [3/4] \u9879\u76EE .agent-bus/ \u4FDD\u7559\uFF08\u5BA1\u8BA1\u771F\u6E90\u5E95\u7EBF\uFF09`);
  }
  console.log(`[forget] [4/4] \u603B\u7EBF up\u2026`);
  const nodeArgs = cliNodeArgs();
  const { spawn: spawn3 } = await import("node:child_process");
  const isWin = process2.platform === "win32";
  const child = isWin ? spawn3("cmd.exe", ["/c", "start", "/b", "", process2.execPath, ...nodeArgs, "up"], {
    stdio: "ignore",
    windowsHide: true,
    env: { ...process2.env, AGENT_BUS_HOME: home }
  }) : spawn3(process2.execPath, [...nodeArgs, "up"], {
    stdio: "ignore",
    detached: true,
    env: { ...process2.env, AGENT_BUS_HOME: home }
  });
  child.unref();
  const cfg = loadConfig(home);
  const port = cfg.port ?? 17341;
  for (let i = 0; i < 100; i += 1) {
    await new Promise((r) => setTimeout(r, 200));
    const ok = await new Promise((resolve) => {
      import("node:http").then(({ default: http3 }) => {
        const req = http3.get({ host: "127.0.0.1", port, path: "/healthz", timeout: 1200 }, (res2) => {
          let body = "";
          res2.on("data", (c) => body += c.toString("utf8"));
          res2.on("end", () => {
            try {
              resolve(JSON.parse(body)["status"] === "ready");
            } catch {
              resolve(false);
            }
          });
        });
        req.on("error", () => resolve(false));
        req.on("timeout", () => {
          req.destroy();
          resolve(false);
        });
      });
    });
    if (ok) {
      console.log(`[forget] \u2713 \u5B8C\u6210\uFF1Abus_status \u5DF2\u4E0D\u518D\u51FA\u73B0 ${entry2.key}\uFF08port=${port} ready\uFF09`);
      return;
    }
  }
  console.error(`[forget] up \u540E 20s \u672A\u5C31\u7EEA\uFF08port=${port}\uFF09\u2014\u2014\u624B\u52A8 bus up \u89C2\u5BDF\u8F93\u51FA`);
  process2.exit(2);
}
function loadDutyForForget(home) {
  const saved = readJson(path27.join(home, "duty.json"));
  if (!saved || !Array.isArray(saved["duty"])) return [];
  const out = [];
  for (const raw of saved["duty"]) {
    if (raw !== null && typeof raw === "object" && typeof raw["workspace"] === "string") {
      out.push({ seat: String(raw["seat"] ?? "?"), workspace: String(raw["workspace"]) });
    }
  }
  return out;
}
function saveWorkspacesForget(home, kept) {
  const file = path27.join(home, "workspaces.json");
  const raw = readJson(file);
  const out = { ...raw ?? {}, schema_version: typeof raw?.["schema_version"] === "number" ? raw["schema_version"] : 1, workspaces: kept };
  const tmp = `${file}.tmp`;
  fs24.writeFileSync(tmp, JSON.stringify(out, null, 2), "utf8");
  fs24.renameSync(tmp, file);
}
function cmdWatchEnroll(home, argv) {
  const { values } = parseArgs2({
    args: argv.slice(1),
    options: {
      ws: { type: "string" },
      agent: { type: "string" },
      ide: { type: "string" },
      timeoutMs: { type: "string" }
    }
  });
  if (!values.ws || !values.agent || !values.ide) {
    console.error("\u7528\u6CD5\uFF1Abus watch-enroll --ws <\u7EDD\u5BF9\u8DEF\u5F84\u6B63\u659C\u6760> --agent <agent_id> --ide <kimi|codex|opencode> [--timeoutMs n]");
    process2.exit(2);
  }
  const IDE_WHITELIST = ["kimi", "codex", "opencode"];
  if (!IDE_WHITELIST.includes(values.ide)) {
    console.error(`[watch-enroll] \u2718 ide=${values.ide} \u4E0D\u5728\u767D\u540D\u5355\uFF08${IDE_WHITELIST.join("/")}\uFF09\u2014\u2014\u6C60\u5E2D\u4E0D\u5165\u6E05\u5355\uFF08\u5DF2\u77E5\u9650\u5236 #23\uFF1A\u6C60\u5E2D\u8D70\u6C60\u5360\u7528\u5728\u573A\u95E8\u536B\u8BED\u4E49\uFF09`);
    process2.exit(3);
  }
  const ws = values.ws.replace(/\\/g, "/").trim().replace(/\/+$/, "").toLowerCase();
  const agent = values.agent.trim();
  let timeoutMs;
  if (values.timeoutMs !== void 0) {
    const t = Number(values.timeoutMs);
    if (!Number.isFinite(t) || t <= 0) {
      console.error(`[watch-enroll] \u2718 --timeoutMs \u987B\u4E3A\u6B63\u6570\uFF08got=${values.timeoutMs}\uFF09`);
      process2.exit(2);
    }
    timeoutMs = t;
  }
  const hookState = path27.join(home, "hook-state");
  fs24.mkdirSync(hookState, { recursive: true });
  const manifestFile = path27.join(hookState, "watch-seats.json");
  let seats = [];
  if (fs24.existsSync(manifestFile)) {
    try {
      let text = fs24.readFileSync(manifestFile, "utf8");
      if (text.charCodeAt(0) === 65279) text = text.slice(1);
      const parsed = JSON.parse(text);
      const rawList = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.seats) ? parsed.seats : null;
      if (rawList === null) {
        console.error(`[watch-enroll] \u2718 \u6E05\u5355\u5F62\u72B6\u4E0D\u5BF9\uFF08\u987B {"seats":[\u2026]} \u6216\u88F8\u6570\u7EC4\uFF09\u2014\u2014\u4FDD\u7559\u539F\u6587\u4EF6\u4E0D\u52A8\uFF08#21 \u5B89\u5168\u5411\uFF09\uFF0C\u4EBA\u5DE5\u4FEE\u540E\u91CD\u8DD1`);
        process2.exit(3);
      }
      seats = rawList;
    } catch (e) {
      console.error(`[watch-enroll] \u2718 \u6E05\u5355\u574F JSON\uFF08${String(e?.message ?? e).slice(0, 80)}\uFF09\u2014\u2014\u4FDD\u7559\u539F\u6587\u4EF6\u4E0D\u52A8\uFF08#21 \u5B89\u5168\u5411\uFF09\uFF0C\u4EBA\u5DE5\u4FEE\u540E\u91CD\u8DD1`);
      process2.exit(3);
    }
  }
  const norm = (p) => p.replace(/\\/g, "/").trim().replace(/\/+$/, "").toLowerCase();
  if (seats.some((s) => s.agent === agent && norm(s.ws) === ws)) {
    console.log(`[watch-enroll] \u5DF2\u5728\u5708\uFF1A${agent}@${ws}\uFF08\u5E42\u7B49\uFF0C\u96F6\u5199\u76D8\uFF09`);
    process2.exit(0);
  }
  const newSeat = { ws, agent, ide: values.ide };
  if (timeoutMs !== void 0) newSeat.timeoutMs = timeoutMs;
  const next = { schema_version: 1, seats: [...seats, newSeat] };
  const tmp = `${manifestFile}.tmp`;
  try {
    fs24.writeFileSync(tmp, JSON.stringify(next, null, 2), "utf8");
    fs24.renameSync(tmp, manifestFile);
  } catch (e) {
    try {
      fs24.rmSync(tmp, { force: true });
    } catch {
    }
    console.error(`[watch-enroll] \u2718 \u539F\u5B50\u5199\u5931\u8D25\uFF1A${String(e?.message ?? e).slice(0, 120)}\u2014\u2014\u539F\u6587\u4EF6\u672A\u52A8\uFF08#21 \u5B89\u5168\u5411\uFF09`);
    process2.exit(4);
  }
  try {
    fs24.appendFileSync(path27.join(hookState, "watch-seats-enroll.log"), `${(/* @__PURE__ */ new Date()).toISOString()} enroll agent=${agent} ws=${ws} ide=${values.ide}${timeoutMs !== void 0 ? ` timeoutMs=${timeoutMs}` : ""}
`);
  } catch {
  }
  console.log(`[watch-enroll] \u2713 \u5DF2\u767B\u8BB0\uFF1A${agent}@${ws}\uFF08ide=${values.ide}${timeoutMs !== void 0 ? ` timeoutMs=${timeoutMs}` : ""}\uFF09`);
  console.log(`[watch-enroll] \u70ED\u52A0\u8F7D \u22641 \u8F6E\u8BE2\u5468\u671F\u751F\u6548\uFF08\u503C\u5B88\u5668\u5728\u8DD1\u5373\u514D\u91CD\u542F\uFF09\uFF1Bbus_status \u663E\u5F0F\u4F20 workspace_root \u53EF\u6838 watch_coverage=enrolled`);
}
main().catch((e) => {
  console.error(`[agent-bus] ${e instanceof Error ? e.stack ?? e.message : String(e)}`);
  process2.exit(1);
});
//# sourceMappingURL=bus.mjs.map
