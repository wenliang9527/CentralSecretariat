// scan.js — 按字节水位增量读取总线台账（纯函数，无 DSH 依赖，可单测）。
//
// 盘上事实（探针实测，见 docs/总线桥插件-outline-v1.md）：
//   · 台账 = <busDir>/events.jsonl，append-only，每行一个 JSON 对象；
//   · 事件超过 512B 的 payload 会被外置成 <busDir>/events/<event_id>.json，
//     行内只留 `payload_ref`（server/src/store.ts:449-452）——不解析就等于丢掉所有大任务单；
//   · 满 50000 条会切段：events.jsonl 改名 events-<seg>.jsonl 并新建空文件
//     （server/src/store.ts:466-485）——此时字节偏移量失真，**只能靠 seq 去重兜底**。
import fs from "node:fs";
import path from "node:path";

/**
 * payload_ref 是否落在 busDir 之内（SX-01⑤，2026-12-07）。
 *
 * **与 server 侧同一判据**：`server/src/bus/path-guard.ts` 的 `payloadRefWithin` 是本判据的
 * TS 实现，两侧共用同一矢量表对账（acc-72⑤ 双向一致）。本文件是纯函数无 DSH 依赖的 JS 副本
 * （插件包不依赖 server 源码，构建产物亦不带 server），故判据须逐字同构：
 *   · 反斜杠旧形态归一（存量台账 145/145 是反斜杠——不认＝所有旧外置载荷读不出）；
 *   · 绝对路径（盘符／UNC／前导 /）一律拒（引用是相对 busDir 的）；
 *   · 归一后必须落在 base 之内（Windows 大小写不敏感）。
 *
 * 任一侧改判据都必须同批改另一侧，否则「桥读得到、server 读不到」这类劈叉会静默出现。
 *
 * @param {string} busDir
 * @param {string} ref
 * @returns {boolean}
 */
export function payloadRefWithin(busDir, ref) {
  if (typeof ref !== "string" || ref === "") return false;
  const rel = ref.replace(/\\/g, "/");
  if (path.isAbsolute(rel) || /^[a-zA-Z]:/.test(rel)) return false;
  const base = path.resolve(busDir);
  const full = path.resolve(base, rel);
  const prefix = base.endsWith(path.sep) ? base : base + path.sep;
  const eq = (a, b) => (process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b);
  const starts = (a, b) => (process.platform === "win32" ? a.toLowerCase().startsWith(b.toLowerCase()) : a.startsWith(b));
  return eq(full, base) || starts(full, prefix);
}

/**
 * 读 payload_ref 指向的外置载荷，带路径逃逸防护（判据见 payloadRefWithin）。
 *
 * @param {string} busDir
 * @param {string} ref 形如 `events\\e93.json`
 * @returns {object|undefined} 读不到返回 undefined（绝不静默当空对象）
 */
export function readPayloadRef(busDir, ref) {
  if (!payloadRefWithin(busDir, ref)) return undefined; // 逃逸防护（与 server 同一判据）
  const full = path.resolve(path.resolve(busDir), String(ref).replace(/\\/g, "/"));
  try {
    const text = fs.readFileSync(full, "utf8");
    const value = JSON.parse(text);
    return value !== null && typeof value === "object" ? value : undefined;
  } catch {
    return undefined;
  }
}

/**
 * 把一行 JSON 补全成事件对象（解析 payload_ref）。
 *
 * @param {string} busDir
 * @param {object} row
 * @returns {{event:object, payloadState:'inline'|'externalized'|'unavailable'|'none'}}
 */
export function hydrate(busDir, row) {
  const event = { ...row };
  if (typeof event.payload_ref === "string" && event.payload_ref !== "") {
    const body = readPayloadRef(busDir, event.payload_ref);
    if (body === undefined) return { event, payloadState: "unavailable" };
    event.payload = body;
    return { event, payloadState: "externalized" };
  }
  if (event.payload !== undefined && event.payload !== null) return { event, payloadState: "inline" };
  return { event, payloadState: "none" };
}

/**
 * 从一段文本里切出完整行（最后一段若是残行则返回 remainder）。
 *
 * @param {string} text
 * @returns {{lines:string[], remainder:string}}
 */
export function splitCompleteLines(text) {
  if (text === "") return { lines: [], remainder: "" };
  const lastBreak = text.lastIndexOf("\n");
  if (lastBreak < 0) return { lines: [], remainder: text };
  const head = text.slice(0, lastBreak);
  const remainder = text.slice(lastBreak + 1);
  const lines = head.split("\n").filter((line) => line.trim() !== "");
  return { lines, remainder };
}

/** 尾部指纹长度：用于识别「同一偏移量的内容已经换了一批」（切段/重建）。 */
export const TAIL_BYTES = 128;

/** 取尾部指纹（对齐到字节，读不到就给空串）。 */
function readTail(file, offset, size) {
  const length = Math.min(TAIL_BYTES, offset, size);
  if (length <= 0) return "";
  const buffer = Buffer.alloc(length);
  const fd = fs.openSync(file, "r");
  try {
    fs.readSync(fd, buffer, 0, length, offset - length);
  } finally {
    fs.closeSync(fd);
  }
  return buffer.toString("utf8");
}

/**
 * 增量读一轮。
 *
 * 水位规则（四条，缺一即丢事件或重复投递）：
 *   1. 文件变短 → 判为切段/重建，offset 归零重读全量（并由 seq 水位去重兜底）；
 *   2. **尾部指纹不符** → 同偏移量处的内容已经换了一批（切段后新段恰好更大时，
 *      单看文件大小看不出来），同样归零；
 *   3. 末尾残行不消费：offset 只推进到最后一个换行处，残行下次补全再读；
 *   4. 文件不存在 → 不动 offset（总线可能还没起来）。
 *
 * @param {{busDir:string, offset:number, maxBytes:number, expectedTail?:string}} params
 * @returns {{events:object[], offset:number, tail:string, reset:boolean, missing:boolean, bytesRead:number,
 *            payloadStates:Record<string,number>, skippedLines:number, lastLineTruncated:boolean}}
 */
export function readIncrement({ busDir, offset, maxBytes, expectedTail }) {
  const file = path.join(busDir, "events.jsonl");
  /** @type {Record<string,number>} */
  const payloadStates = { inline: 0, externalized: 0, unavailable: 0, none: 0 };
  const empty = {
    events: [],
    offset: offset ?? 0,
    tail: typeof expectedTail === "string" ? expectedTail : "",
    reset: false,
    missing: false,
    bytesRead: 0,
    payloadStates,
    skippedLines: 0,
    lastLineTruncated: false,
  };

  let stat;
  try {
    stat = fs.statSync(file);
  } catch {
    return { ...empty, missing: true };
  }

  const start = Number.isFinite(offset) && offset >= 0 ? offset : 0;
  const shrunk = start > stat.size;
  const tailMismatch =
    !shrunk && start > 0 && typeof expectedTail === "string" && expectedTail !== "" && readTail(file, start, stat.size) !== expectedTail;
  const reset = shrunk || tailMismatch;
  const from = reset ? 0 : start;
  if (stat.size === from) {
    return { ...empty, offset: from, reset, tail: from === 0 ? "" : readTail(file, from, stat.size) };
  }

  const length = Math.min(stat.size - from, Math.max(0, maxBytes));
  const buffer = Buffer.alloc(length);
  let bytesRead = 0;
  const fd = fs.openSync(file, "r");
  try {
    bytesRead = fs.readSync(fd, buffer, 0, length, from);
  } finally {
    fs.closeSync(fd);
  }

  const text = buffer.subarray(0, bytesRead).toString("utf8");
  const { lines, remainder } = splitCompleteLines(text);
  /** @type {object[]} */
  const events = [];
  let skippedLines = 0;
  for (const line of lines) {
    let row;
    try {
      row = JSON.parse(line);
    } catch {
      skippedLines += 1; // 半行落在上一次读区边界时可能解析失败：跳过但记账
      continue;
    }
    const { event, payloadState } = hydrate(busDir, row);
    payloadStates[payloadState] += 1;
    events.push(event);
  }

  // 只把「已完整消费的行」计入水位：byte 长度在 UTF-8 下要用 Buffer 计。
  const consumedText = remainder === "" ? text : text.slice(0, text.length - remainder.length);
  const consumedBytes = Buffer.byteLength(consumedText, "utf8");
  const nextOffset = from + consumedBytes;
  return {
    events,
    offset: nextOffset,
    tail: nextOffset === 0 ? "" : readTail(file, nextOffset, stat.size),
    reset,
    missing: false,
    bytesRead,
    payloadStates,
    skippedLines,
    lastLineTruncated: remainder !== "",
  };
}
