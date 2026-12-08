// server/server.mjs
import fs2 from "node:fs";
import path2 from "node:path";
import os from "node:os";
import { pathToFileURL, fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { z } from "zod";
import { McpServer } from "@modelcontextprotocol/server";
import {
  registerAppTool,
  registerAppResource,
  RESOURCE_MIME_TYPE
} from "@modelcontextprotocol/ext-apps/server";

// ../../../packages/wake-core/src/filter.js
var TARGET = {
  /** payload.to 命中本机 agent_id */
  hit: "hit",
  /** payload.to 是别人 */
  other: "other",
  /** 事件不是任务事件 */
  notCreated: "not-created",
  /** 回报唤醒：四终态（completed/failed/cancelled/expired）且 payload.delegator=本机——
   *  「你委派的单有结果了」（t-0148 C3 常量拆分：不再写死 completed 单态） */
  reportHit: "report-hit",
  /** 事件是 task.created 但 payload 取不到（外置文件缺失/损坏）→ 无法判定 */
  unresolved: "unresolved"
};
function classify(event, agentId) {
  if (event === null || typeof event !== "object") return TARGET.notCreated;
  if (REPORT_TERMINAL_EVENTS.has(event.kind)) {
    const payload2 = event.payload;
    if (payload2 === null || typeof payload2 !== "object") return TARGET.notCreated;
    return payload2.delegator === agentId ? TARGET.reportHit : TARGET.notCreated;
  }
  if (event.kind !== "task.created") return TARGET.notCreated;
  const payload = event.payload;
  if (payload === null || typeof payload !== "object") return TARGET.unresolved;
  const to = payload.to;
  if (typeof to !== "string" || to === "") return TARGET.unresolved;
  return to === agentId ? TARGET.hit : TARGET.other;
}
var TERMINAL_TASK_EVENTS = /* @__PURE__ */ new Set(["task.claimed", "task.completed", "task.failed", "task.cancelled", "task.expired"]);
var REPORT_TERMINAL_EVENTS = new Set([...TERMINAL_TASK_EVENTS].filter((k) => k !== "task.claimed"));
var REPORT_VERBS = {
  "task.completed": "\u5DF2\u5B8C\u6210",
  "task.failed": "\u5DF2\u5931\u8D25",
  "task.cancelled": "\u5DF2\u53D6\u6D88",
  "task.expired": "\u5DF2\u88AB A10 \u56DE\u6536\uFF08\u67E5\u4EA7\u7269\u843D\u76D8\uFF0C\u6309\u7AE0\u7A0B \xA78.6 \u8865\u8D26\uFF09"
};

// ../../../packages/wake-core/src/scanWithReports.js
function scanWithReports({ events, agentId, lastSeq, injectedTaskIds, gate, hydrate: hydrate2 }) {
  const rows = Array.isArray(events) ? events : [];
  const seen = injectedTaskIds instanceof Set ? injectedTaskIds : new Set(injectedTaskIds ?? []);
  const hits = [];
  const reports = [];
  const reportEvents = /* @__PURE__ */ new Map();
  const stats = { scanned: 0, staleSeq: 0, notCreated: 0, duplicates: 0 };
  let self = 0, ghost = 0, other = 0, unresolved = 0, done = 0, hit = 0;
  let maxSeq = Number.isFinite(lastSeq) ? lastSeq : 0;
  for (const row of rows) {
    stats.scanned += 1;
    const seq = Number(row?.seq);
    if (Number.isFinite(seq) && seq > maxSeq) maxSeq = seq;
    if (Number.isFinite(seq) && Number.isFinite(lastSeq) && seq <= lastSeq) {
      stats.staleSeq += 1;
      continue;
    }
    if (REPORT_TERMINAL_EVENTS.has(row.kind)) {
      done += 1;
      if (typeof gate === "function" && gate(row, null) === "skip") continue;
      const event2 = typeof hydrate2 === "function" ? hydrate2(row) : row;
      if (event2 === null || typeof event2 !== "object") {
        unresolved += 1;
        continue;
      }
      if (classify(event2, agentId) === TARGET.reportHit) {
        reports.push(row);
        reportEvents.set(typeof row.task_id === "string" ? row.task_id : "", event2);
      }
      continue;
    }
    if (TERMINAL_TASK_EVENTS.has(row.kind)) {
      done += 1;
      continue;
    }
    if (row.kind !== "task.created") {
      stats.notCreated += 1;
      continue;
    }
    const taskId = typeof row.task_id === "string" ? row.task_id : "";
    if (taskId !== "" && seen.has(taskId)) {
      stats.duplicates += 1;
      continue;
    }
    const gateVerdict = typeof gate === "function" ? gate(row, null) : "hit";
    if (gateVerdict === "skip") continue;
    if (gateVerdict === "self") {
      self += 1;
      continue;
    }
    if (gateVerdict === "ghost") {
      ghost += 1;
      continue;
    }
    if (taskId !== "" && gateVerdict === "hit") seen.add(taskId);
    const event = typeof hydrate2 === "function" ? hydrate2(row) : row;
    if (event === null || typeof event !== "object") {
      unresolved += 1;
      continue;
    }
    const cls = classify(event, agentId);
    if (cls === TARGET.hit) {
      hit += 1;
      hits.push(row);
    } else if (cls === TARGET.unresolved) {
      unresolved += 1;
    } else {
      other += 1;
    }
  }
  return {
    hits,
    reports,
    reportEvents,
    hit,
    self,
    ghost,
    other,
    duplicates: stats.duplicates,
    unresolved,
    done,
    maxSeq,
    stats: { scanned: stats.scanned, staleSeq: stats.staleSeq, notCreated: stats.notCreated },
    _fromScanWithReports: true
  };
}

// ../../dsh-agent-bus-bridge/src/scan.js
import fs from "node:fs";
import path from "node:path";
function payloadRefWithin(busDir, ref) {
  if (typeof ref !== "string" || ref === "") return false;
  const rel = ref.replace(/\\/g, "/");
  if (path.isAbsolute(rel) || /^[a-zA-Z]:/.test(rel)) return false;
  const base = path.resolve(busDir);
  const full = path.resolve(base, rel);
  const prefix = base.endsWith(path.sep) ? base : base + path.sep;
  const eq = (a, b) => process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b;
  const starts = (a, b) => process.platform === "win32" ? a.toLowerCase().startsWith(b.toLowerCase()) : a.startsWith(b);
  return eq(full, base) || starts(full, prefix);
}
function readPayloadRef(busDir, ref) {
  if (!payloadRefWithin(busDir, ref)) return void 0;
  const full = path.resolve(path.resolve(busDir), String(ref).replace(/\\/g, "/"));
  try {
    const text = fs.readFileSync(full, "utf8");
    const value = JSON.parse(text);
    return value !== null && typeof value === "object" ? value : void 0;
  } catch {
    return void 0;
  }
}
function hydrate(busDir, row) {
  const event = { ...row };
  if (typeof event.payload_ref === "string" && event.payload_ref !== "") {
    const body = readPayloadRef(busDir, event.payload_ref);
    if (body === void 0) return { event, payloadState: "unavailable" };
    event.payload = body;
    return { event, payloadState: "externalized" };
  }
  if (event.payload !== void 0 && event.payload !== null) return { event, payloadState: "inline" };
  return { event, payloadState: "none" };
}

// ../../dsh-agent-bus-bridge/src/zcode.js
var ZCODE_SPAWN_TIMEOUT_MS = 15 * 6e4;
var OUTPUT_CAP = 8 * 1024;
function classifyZcodeExit({ code, signal, stderr }) {
  if (signal !== null && signal !== void 0) {
    return { ok: false, code: "spawn-timeout", detail: `CLI \u8FDB\u7A0B\u88AB ${signal} \u7EC8\u6B62\uFF08\u4FDD\u9669\u4E1D\u6216\u5916\u90E8 kill\uFF09` };
  }
  if (code === 0) return { ok: true };
  const tail = typeof stderr === "string" ? stderr : "";
  const firstLine = tail.split(/\r?\n/).find((l) => l.trim() !== "") ?? "";
  if (/Session not found/i.test(tail)) {
    return { ok: false, code: "session-not-found", detail: firstLine.slice(0, 300) || "Session not found\uFF08stderr\uFF09" };
  }
  return { ok: false, code: `zcode-exit-${code}`, detail: firstLine.slice(0, 300) || `CLI \u9000\u51FA\u7801 ${code}` };
}
function buildZcodeArgs(sessionId, text) {
  return ["--resume", sessionId, "--prompt", text, "--mode", "yolo", "--json"];
}

// server/server.mjs
import { spawn } from "node:child_process";
var RESOURCE_URI = "ui://bus-panel/panel.html";
var SURFACE_ID = "bus-panel";
var DEFAULT_INJECT_MODE = "widget";
var MAX_PANEL_BYTES = 4 * 1024 * 1024;
var TAIL_BYTES = 64 * 1024;
var TAIL_MAX_LINES = 200;
var POLL_HINT_MS = 3e4;
var here = dirname(fileURLToPath(import.meta.url));
var HTML_CANDIDATES = [join(here, "..", "dist", "panel.html"), join(here, "dist", "panel.html")];
var CUE_TEMPLATE_BUNDLED = '\u3010\u603B\u7EBF\u5524\u9192\u3011\u672C\u5E2D\u4F4D\u6709\u5B9A\u5411\u65B0\u4E8B\u4EF6\uFF08seq {since}\u2192{seq}\uFF09\u3002\u56FA\u5B9A\u5267\u672C\uFF1A\n\u2460bus_status\uFF08\u663E\u5F0F\u4F20 workspace_root="{root}"\uFF0Csince={since}\uFF09\u8BFB\u9AA8\u67B6\u6863\uFF1B\n\u2461\u4EC5\u5904\u7F6E\u547D\u4E2D\u672C\u5E2D\u4F4D\u6216\u4E2D\u4E66\u81EA\u8425\u8303\u56F4\u7684\u4E8B\u9879\uFF0C\u8D85\u754C\u53EA\u7559\u4E00\u53E5 cue \u5F85\u63A5\u7EED\uFF1B\n\u2462\u4E00\u4E24\u53E5\u8BDD\u6536\u5C3E\u3002\u7981\u6B62\uFF1A\u521B\u5EFA automation\u3001git \u63D0\u4EA4\u3001\u91CD\u542F\u7B49\u4E0D\u53EF\u9006\u64CD\u4F5C\u3002';
var CUE_FALLBACK = '\u3010\u603B\u7EBF\u5524\u9192\u3011\u672C\u5E2D\u4F4D\u6709\u5B9A\u5411\u65B0\u4E8B\u4EF6\uFF08seq {since}\u2192{seq}\uFF09\u3002\u56FA\u5B9A\u5267\u672C\uFF1A\n\u2460bus_status\uFF08\u663E\u5F0F\u4F20 workspace_root="{root}"\uFF0Csince={since}\uFF09\u8BFB\u9AA8\u67B6\u6863\uFF1B\n\u2461\u4EC5\u5904\u7F6E\u547D\u4E2D\u672C\u5E2D\u4F4D\u6216\u4E2D\u4E66\u81EA\u8425\u8303\u56F4\u7684\u4E8B\u9879\uFF0C\u8D85\u754C\u53EA\u7559\u4E00\u53E5 cue \u5F85\u63A5\u7EED\uFF1B\n\u2462\u4E00\u4E24\u53E5\u8BDD\u6536\u5C3E\u3002\u7981\u6B62\uFF1A\u521B\u5EFA automation\u3001git \u63D0\u4EA4\u3001\u91CD\u542F\u7B49\u4E0D\u53EF\u9006\u64CD\u4F5C\u3002';
var BUS_HOME = process.env.AGENT_BUS_HOME || join(os.homedir(), ".agent-bus");
var DATA_DIR = process.env.ZCODE_PLUGIN_DATA || BUS_HOME;
var STATE_PATH = join(DATA_DIR, "bus-panel-state.json");
var TERMINAL = /* @__PURE__ */ new Set(["task.claimed", "task.completed", "task.cancelled", "task.failed", "task.expired"]);
var normWs = (p) => String(p ?? "").replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
function resolveMySid(cliLogDir, pid) {
  try {
    if (typeof pid !== "number" || !Number.isFinite(pid)) return "";
    if (!cliLogDir || !fs2.existsSync(cliLogDir)) return "";
    const files = fs2.readdirSync(cliLogDir).filter((f) => /^zcode-\d{4}-\d{2}-\d{2}\.jsonl$/.test(f)).sort().reverse();
    const needle = String.fromCharCode(34) + "mcpTransportPid" + String.fromCharCode(34) + ":" + pid;
    for (const f of files.slice(0, 2)) {
      let txt;
      try {
        txt = fs2.readFileSync(join(cliLogDir, f), "utf8");
      } catch {
        continue;
      }
      let best = "";
      for (const line of txt.split("\n")) {
        if (!line.includes(needle)) continue;
        let o;
        try {
          o = JSON.parse(line);
        } catch {
          continue;
        }
        if (o?.context?.mcpTransportPid === pid && typeof o.sessionId === "string" && o.sessionId !== "") best = o.sessionId;
      }
      if (best !== "") return best;
    }
    return "";
  } catch {
    return "";
  }
}
function resolveCliLogDir() {
  const explicit = String(process.env.ZCODE_CLI_LOG_DIR ?? "").trim();
  if (explicit !== "") return explicit;
  try {
    const d = String(process.env.ZCODE_PLUGIN_DATA ?? "").trim();
    if (d === "") return "";
    return join(d, "..", "..", "..", "log");
  } catch {
    return "";
  }
}
function toSidOf(row, busDir) {
  try {
    let p = row?.payload;
    if (p === void 0 || p === null) {
      if (typeof row?.payload_ref !== "string" || row.payload_ref === "") return "";
      p = hydrate(busDir, row).event?.payload;
    }
    const v = p?.to_sid;
    return typeof v === "string" ? v.trim() : "";
  } catch {
    return "";
  }
}
function isSoleSessionOfAgent(entries, me, mySid) {
  try {
    const mine = (Array.isArray(entries) ? entries : []).filter((d) => String(d?.agent_id ?? "") === me);
    if (mine.length <= 1) return true;
    const sids = new Set(mine.map((d) => String(d?.session_id ?? "").trim()).filter((s) => s !== ""));
    return sids.size <= 1 && (sids.size === 0 || sids.has(mySid));
  } catch {
    return true;
  }
}
function readJson(p) {
  try {
    return JSON.parse(fs2.readFileSync(p, "utf8"));
  } catch {
    return void 0;
  }
}
function writeState(obj) {
  try {
    fs2.mkdirSync(path2.dirname(STATE_PATH), { recursive: true });
    const tmp = STATE_PATH + ".tmp";
    fs2.writeFileSync(tmp, JSON.stringify(obj));
    fs2.renameSync(tmp, STATE_PATH);
    return true;
  } catch {
    return false;
  }
}
function loadState() {
  const s = readJson(STATE_PATH);
  return s && typeof s === "object" ? { reportedOnce: {}, ...s } : { lastSeq: 0, sent: {}, reportedOnce: {}, log: [] };
}
function appendLog(state, entry) {
  state.log = Array.isArray(state.log) ? state.log : [];
  state.log.push({ ts: (/* @__PURE__ */ new Date()).toISOString(), ...entry });
  if (state.log.length > 100) state.log = state.log.slice(-100);
}
function readDutyZcodeEntries(busHome) {
  const duty = readJson(join(busHome, "duty.json"));
  const rows = duty && Array.isArray(duty.duty) ? duty.duty : [];
  return rows.filter((d) => String(d?.seal ?? "") === "bus-zcode" || String(d?.agent_id ?? "").startsWith("zc-"));
}
function loadRoster(busHome) {
  const set = /* @__PURE__ */ new Set(["system"]);
  const seats = readJson(join(busHome, "seats.json"));
  if (seats && Array.isArray(seats.seats)) {
    for (const s of seats.seats) if (typeof s?.agent_id === "string") set.add(s.agent_id);
  }
  const principals = readJson(join(busHome, "principals.json"));
  if (principals && Array.isArray(principals.principals)) {
    for (const p of principals.principals) if (typeof p?.agent_id === "string") set.add(p.agent_id);
  }
  try {
    const poolDir = join(busHome, "identity-pools");
    for (const f of fs2.readdirSync(poolDir)) {
      if (!f.endsWith(".json")) continue;
      const pool = readJson(join(poolDir, f));
      const stack = [pool];
      while (stack.length) {
        const v = stack.pop();
        if (v === null || typeof v !== "object") continue;
        if (Array.isArray(v)) {
          stack.push(...v);
          continue;
        }
        for (const [k, vv] of Object.entries(v)) {
          if ((k === "agent_id" || k === "occupant") && typeof vv === "string" && vv !== "") set.add(vv);
          else if (vv !== null && typeof vv === "object") stack.push(vv);
        }
      }
    }
  } catch {
  }
  return set;
}
function readLedgerTail(busDir) {
  const ledger = join(busDir, "events.jsonl");
  let text = "";
  try {
    const fd = fs2.openSync(ledger, "r");
    try {
      const st = fs2.fstatSync(fd);
      const start = Math.max(0, st.size - TAIL_BYTES);
      const buf = Buffer.alloc(st.size - start);
      fs2.readSync(fd, buf, 0, buf.length, start);
      text = buf.toString("utf8");
    } finally {
      fs2.closeSync(fd);
    }
  } catch {
    return { rows: [], max: 0, missing: true };
  }
  const nl = text.lastIndexOf("\n");
  if (nl >= 0) text = text.slice(0, nl);
  const rows = [];
  let max = 0;
  for (const line of text.split("\n")) {
    if (line.trim() === "") continue;
    try {
      const row = JSON.parse(line);
      rows.push(row);
      if (Number.isFinite(row.seq) && row.seq > max) max = row.seq;
    } catch {
    }
  }
  return { rows: rows.slice(-TAIL_MAX_LINES), max, missing: false };
}
function buildCue(template, since, seq, root) {
  const body = String(template ?? CUE_FALLBACK).split("{since}").join(String(since)).split("{seq}").join(String(seq)).split("{root}").join(root);
  return body + "\n\uFF08\u82E5\u672C\u4F1A\u8BDD\u4E0D\u5C5E\u4E8E\u4E0A\u8FF0\u5DE5\u4F5C\u533A\uFF0C\u89C1\u5B57\u5373\u5F03\uFF1A\u53EA\u56DE\u4E00\u53E5\u300C\u975E\u5F53\u503C\u5DE5\u4F5C\u533A\uFF0C\u5FFD\u7565\u300D\uFF0C\u52FF\u5C55\u5F00\u3002\uFF09";
}
function buildBellPrompt(cue, seqFrom) {
  return [
    "\u3010\u603B\u7EBF\u5524\u9192\u95E8\u94C3\u3011\u4F60\u53EA\u505A\u4E00\u4EF6\u4E8B\uFF1A\u8C03\u7528 CronCreate \u5DE5\u5177\u521B\u5EFA\u4E00\u6B21\u6027\u5B9A\u65F6\u4EFB\u52A1\uFF0C\u53C2\u6570\uFF1A",
    '{delayMinutes: 1, recurring: false, title: "\u603B\u7EBF\u5524\u9192-seq' + String(seqFrom) + '", prompt: ' + JSON.stringify(cue) + "}",
    "\u3002\u82E5 CronCreate \u62A5\u300Calready belongs to a scheduled task\u300D\uFF1D\u5DF2\u6709\u5524\u9192\u5728\u9014\uFF0C\u76F4\u63A5\u56DE\u4E00\u53E5\u300C\u5DF2\u6709\u5524\u9192\u6392\u961F\u300D\u7ED3\u675F\u3002",
    "\u521B\u5EFA\u6210\u529F\u540E\u53EA\u56DE\u4E00\u53E5\u300C\u95E8\u94C3\u5DF2\u6309\u300D\u7ED3\u675F\u3002\u9664\u6B64\u4E4B\u5916\u4E0D\u8981\u8C03\u7528\u4EFB\u4F55\u5DE5\u5177\u3001\u4E0D\u8981 bus_status\u3001\u4E0D\u8981\u5904\u7406\u4EFB\u4F55\u4EFB\u52A1\u3002"
  ].join("\n");
}
function buildDirectDeliverPrompt(cue, dutySid) {
  return [
    "\u3010\u603B\u7EBF\u9001\u8FBE\u3011\u4F60\u53EA\u505A\u4E00\u4EF6\u4E8B\uFF1A\u8C03\u7528 SendToSession \u5DE5\u5177\uFF0C\u53C2\u6570\uFF1A",
    "{sessionId: " + JSON.stringify(dutySid) + ", prompt: " + JSON.stringify(cue) + "}",
    "\u3002\u53D1\u9001\u6210\u529F\u540E\u53EA\u56DE\u4E00\u53E5\u300C\u5DF2\u9001\u8FBE\u300D\u7ED3\u675F\u3002\u82E5 SendToSession \u62A5\u9519\uFF0C\u539F\u6587\u56DE\u51FA\u9519\u8BEF\u4E00\u884C\u5373\u7ED3\u675F\u3002",
    "\u9664\u6B64\u4E4B\u5916\u4E0D\u8981\u8C03\u7528\u4EFB\u4F55\u5DE5\u5177\u3001\u4E0D\u8981 bus_status\u3001\u4E0D\u8981\u5904\u7406\u4EFB\u4F55\u4EFB\u52A1\u3002"
  ].join("\n");
}
function runCheck(input) {
  const busHome = input.busHome;
  const projectDir = normWs(input.projectDir);
  const state = input.state;
  const cueTemplate = input.cueTemplate ?? CUE_TEMPLATE_BUNDLED;
  const nowMs = Number.isFinite(input.now) ? input.now : Date.now();
  const out = { gate: {}, hits: [], canAutoSend: false, cue: null, hintMs: POLL_HINT_MS };
  const entries = readDutyZcodeEntries(busHome);
  const entry = entries.find((d) => normWs(d.workspace) === projectDir) ?? null;
  const mySid = typeof input.mySid === "string" ? input.mySid : resolveMySid(resolveCliLogDir(), process.pid);
  out.gate = {
    projectDir,
    dutyZcodeEntries: entries.length,
    dutyWorkspace: entry ? String(entry.workspace) : null,
    dutySid: entry ? String(entry.session_id ?? "") : null,
    mySid: mySid === "" ? null : mySid,
    // 本会话 sid（nil＝退化路径，工作区级判据）
    match: entry !== null
  };
  if (!entry) {
    appendLog(state, { phase: "gate-miss", projectDir, duty: entries.length });
    return out;
  }
  const me = String(entry.agent_id ?? "");
  const roster = loadRoster(busHome);
  if (state.ledgers === null || typeof state.ledgers !== "object") state.ledgers = {};
  const otherWs = [];
  let hit = 0, self = 0, ghost = 0, other = 0, unresolved = 0, done = 0, newRows = 0, backlog = 0;
  const hitRowsAll = [];
  const reportRowsAll = [];
  const reportEventsAll = /* @__PURE__ */ new Map();
  let seqFromAll = Infinity, seqToAll = 0, ledgerMissingAny = false;
  const scannedOwnWs = /* @__PURE__ */ new Set();
  for (const e of entries) {
    const wsKey = normWs(e.workspace);
    const isOwn = wsKey === projectDir;
    if (isOwn) {
      if (scannedOwnWs.has(wsKey)) continue;
      scannedOwnWs.add(wsKey);
    }
    const busDir = join(String(e.workspace), ".agent-bus");
    const { rows, max, missing } = readLedgerTail(busDir);
    if (missing) {
      if (isOwn) {
        appendLog(state, { phase: "ledger-missing", ws: e.workspace });
        ledgerMissingAny = true;
      }
      continue;
    }
    let bucket = state.ledgers[wsKey];
    if (bucket === null || typeof bucket !== "object") {
      bucket = state.ledgers[wsKey] = { lastSeq: isOwn && Number.isFinite(state.lastSeq) ? state.lastSeq : 0 };
      bucket.fresh = !isOwn || !Number.isFinite(state.lastSeq);
    }
    const since = Number.isFinite(bucket.lastSeq) ? bucket.lastSeq : 0;
    const newRowsWs = rows.filter((r) => Number.isFinite(r.seq) && r.seq > since);
    newRows += newRowsWs.length;
    const terminalByTask = {};
    for (const r of rows) {
      if (TERMINAL.has(r.kind) && typeof r.task_id === "string") {
        const s = Number(r.seq);
        terminalByTask[r.task_id] = Math.max(terminalByTask[r.task_id] ?? 0, Number.isFinite(s) ? s : 0);
      }
    }
    let skipped = 0;
    const scanned = scanWithReports({
      events: newRowsWs,
      agentId: me,
      lastSeq: since,
      injectedTaskIds: /* @__PURE__ */ new Set(),
      gate: (row) => {
        if (typeof row.task_id === "string" && terminalByTask[row.task_id] > row.seq) {
          skipped += 1;
          return "skip";
        }
        if (typeof row.task_id === "string") {
          const bucket2 = row.kind === "task.created" ? "created" : "report";
          const hitOld = state.sent?.[`${row.task_id}|${bucket2}`] ?? (bucket2 === "created" ? state.sent?.[row.task_id] : void 0);
          if (hitOld) {
            skipped += 1;
            return "skip";
          }
        }
        if (row.agent_id === me) {
          if (mySid === "") return "self";
          const toSid = toSidOf(row, busDir);
          if (toSid !== "" && toSid !== mySid) return "skip";
          if (toSid === "" && !isSoleSessionOfAgent(entries, me, mySid)) return "skip";
          return "self";
        }
        if (!roster.has(row.agent_id)) return "ghost";
        return "hit";
      },
      hydrate: (row) => hydrate(busDir, row).event
    });
    hit += scanned.hit;
    self += scanned.self;
    ghost += scanned.ghost;
    other += scanned.other;
    unresolved += scanned.unresolved;
    done += skipped + scanned.done;
    const wsMaxNew = Math.max(since, scanned.maxSeq);
    const wsHitRows = scanned.hits;
    const wsReportRows = scanned.reports.filter((r) => {
      if (!state.reportedOnce?.[r.task_id]) return true;
      skipped += 1;
      return false;
    });
    const candidateCount = wsHitRows.length + wsReportRows.length;
    if (bucket.fresh === true) {
      bucket.lastSeq = wsMaxNew;
      bucket.fresh = false;
      backlog += candidateCount;
      appendLog(state, { phase: "backlog-seeded", ws: wsKey, seq: wsMaxNew, backlog: candidateCount });
      continue;
    }
    if (isOwn) {
      hitRowsAll.push(...wsHitRows);
      for (const r of wsReportRows) {
        reportRowsAll.push(r);
        const ev = scanned.reportEvents.get(r.task_id);
        if (ev) reportEventsAll.set(r.task_id, ev);
      }
      const seqs = [...wsHitRows, ...wsReportRows].map((r) => r.seq);
      if (seqs.length > 0) {
        seqFromAll = Math.min(seqFromAll, ...seqs);
        seqToAll = Math.max(seqToAll, ...seqs);
      }
      bucket.lastSeq = seqs.length > 0 ? Math.max(bucket.lastSeq, Math.min(...seqs) - 1) : wsMaxNew;
    } else {
      bucket.lastSeq = wsMaxNew;
      if (candidateCount > 0) {
        otherWs.push({ ws: String(e.workspace), sid: String(e.session_id ?? ""), hit: wsHitRows.length, reports: wsReportRows.length, seqTo: wsMaxNew });
      }
    }
  }
  const allSeqs = Object.values(state.ledgers).map((b) => Number(b?.lastSeq) || 0);
  state.lastSeq = allSeqs.length > 0 ? Math.max(...allSeqs) : state.lastSeq;
  out.stats = { hit, self, ghost, other, unresolved, done, newRows, backlog };
  if (otherWs.length > 0) {
    out.otherWs = otherWs;
  }
  out.gate.ledgerMissing = ledgerMissingAny;
  out.gate.ledgerMax = seqToAll || void 0;
  if (hitRowsAll.length > 0 || reportRowsAll.length > 0) {
    const bellAt = Number(state.bell?.lastAt) || 0;
    if (bellAt > 0 && nowMs - bellAt < 9e4) {
      out.throttled = true;
      out.retryable = true;
      appendLog(state, { phase: "throttled", since: seqFromAll, maxNew: seqToAll, hits: hitRowsAll.length + reportRowsAll.length, bellAt });
      return out;
    }
    if (reportRowsAll.length > 0) {
      const firstEvent = reportEventsAll.get(reportRowsAll[0].task_id) ?? null;
      const summary = typeof firstEvent?.payload?.summary === "string" ? firstEvent.payload.summary.slice(0, 80) : "";
      const verb = REPORT_VERBS[reportRowsAll[0].kind] ?? "\u5DF2\u5B8C\u6210";
      out.reportCue = `\u3010\u603B\u7EBF\u56DE\u62A5\u3011\u4F60\u59D4\u6D3E\u7684 ${reportRowsAll.map((r) => r.task_id).join("\u3001")} ${verb}\uFF08workspace=${String(entry.workspace)}\uFF09${summary ? `\u2014\u2014\u56DE\u6267\uFF1A${summary}` : ""}\u3002\u8BF7 bus_status \u6536 delegated_updates \u5E76\u51B3\u5B9A\u4E0B\u4E00\u6B65\u3002`;
    }
    out.hits = [...hitRowsAll, ...reportRowsAll].map((r) => ({ seq: r.seq, taskId: r.task_id ?? null }));
    out.canAutoSend = true;
    out.cue = [
      out.reportCue,
      hit > 0 ? buildCue(cueTemplate, seqFromAll, seqToAll, String(entry.workspace)) : null
    ].filter(Boolean).join("\n");
    state.bell = { lastAt: nowMs };
    state.reportedOnce = state.reportedOnce && typeof state.reportedOnce === "object" ? state.reportedOnce : {};
    for (const r of reportRowsAll) state.reportedOnce[r.task_id] = { seq: r.seq, at: new Date(nowMs).toISOString() };
  }
  appendLog(state, { phase: hit > 0 ? "hit" : "idle", since: Number.isFinite(seqFromAll) ? seqFromAll : 0, maxNew: seqToAll, hit, self, ghost, other, unresolved, done, backlog, otherWs: otherWs.length });
  return out;
}
function createBusPanelServer() {
  const server = new McpServer({ name: "bus-panel", version: "0.1.0" });
  registerAppResource(server, "\u603B\u7EBF\u9762\u677F", RESOURCE_URI, { mimeType: RESOURCE_MIME_TYPE }, async () => {
    let html;
    for (const p of HTML_CANDIDATES) {
      try {
        html = await fs2.promises.readFile(p, "utf8");
        if (Buffer.byteLength(html, "utf8") > MAX_PANEL_BYTES) {
          html = `<!doctype html><meta charset="utf-8"><body style="font-family:sans-serif;padding:16px">\u9762\u677F\u8D44\u6E90\u8D85\u8FC7 4 MiB \u4E0A\u9650\uFF08\u6784\u5EFA\u4EA7\u7269\u5F02\u5E38\uFF09\uFF0C\u8BF7\u91CD\u65B0\u6784\u5EFA\u3002</body>`;
        }
        break;
      } catch {
      }
    }
    if (!html) html = `<!doctype html><meta charset="utf-8"><body style="font-family:sans-serif;padding:16px">\u9762\u677F\u8D44\u6E90\u7F3A\u5931\uFF1A\u672A\u627E\u5230 dist/panel.html\uFF0C\u8BF7\u5728 panel/ \u4E0B\u6267\u884C npm run build\u3002</body>`;
    return { contents: [{ uri: RESOURCE_URI, mimeType: RESOURCE_MIME_TYPE, text: html }] };
  });
  registerAppTool(
    server,
    "panel",
    {
      title: "\u603B\u7EBF\u9762\u677F",
      description: "\u6253\u5F00\u603B\u7EBF\u9762\u677F\uFF08\u4FA7\u680F\uFF09\uFF1A\u5F53\u503C\u72B6\u6001/\u8F6E\u8BE2/\u81EA\u52A8\u6295\u9012\u3002M4 \u9762\u677F\u5FC3\u8DF3\u901A\u9053\u3002",
      inputSchema: z.object({}),
      _meta: {
        ui: { resourceUri: RESOURCE_URI, surface: SURFACE_ID },
        "openai/ui": { preferredModelDisplayMode: "fullscreen" }
      }
    },
    async () => ({
      content: [{ type: "text", text: "\u603B\u7EBF\u9762\u677F\u5DF2\u6253\u5F00\uFF08\u4FA7\u680F\uFF09\u3002\u8F6E\u8BE2\u4E2D\uFF1A\u547D\u4E2D\u5B9A\u5411\u5355\u5C06\u81EA\u52A8\u6CE8\u5165\u53EF\u89C1 cue\u3002" }]
    })
  );
  registerAppTool(
    server,
    "bus_check",
    {
      title: "bus_check",
      description: "[\u9762\u677F\u4E13\u7528] \u8BFB\u5F53\u503C\u8868\uFF0B\u8D26\u672C\u589E\u91CF\uFF0C\u5224\u5B9A\u672C\u5DE5\u4F5C\u533A\u5B9A\u5411\u5F85\u529E\u3002\u96F6 token \u8F6E\u8BE2\u8DEF\u5F84\u3002",
      inputSchema: z.object({}),
      _meta: { ui: { resourceUri: RESOURCE_URI, visibility: ["app"] } }
    },
    async () => {
      const state = loadState();
      let result;
      try {
        result = runCheck({ busHome: BUS_HOME, projectDir: process.env.ZCODE_PROJECT_DIR, state });
      } catch (e) {
        result = { gate: { error: String(e && e.stack ? e.stack : e) }, hits: [], canAutoSend: false, cue: null };
      }
      const injectMode = (process.env.BUS_INJECT_MODE ?? "").trim() || DEFAULT_INJECT_MODE;
      const cliCfg = {
        nodePath: (process.env.ZCODE_NODE_PATH ?? "").trim() || "node",
        cliPath: (process.env.ZCODE_CLI_PATH ?? "").trim() || "<Zcode 安装目录>\\resources\\glm\\zcode.cjs",
        envBuiltin: (process.env.ZCODE_ENV_BUILTIN ?? "").trim() || "<Zcode 安装目录>\\resources\\config\\provider\\zcode-builtin.json",
        envPersonal: (process.env.ZCODE_ENV_PERSONAL ?? "").trim() || "D:\\Zdata\\.zcode\\v2\\provider_config.json",
        graceMs: (process.env.ZCODE_GRACE_MS ?? "").trim() || "5000"
      };
      result.diag = { injectMode, cliConfigured: Boolean(cliCfg.cliPath && cliCfg.envBuiltin && cliCfg.envPersonal) };
      if (result.canAutoSend && injectMode === "cli") {
        const seqFrom = result.hits.length ? Math.min(...result.hits.map((h) => h.seq)) : 0;
        const dummySid = (process.env.ZCODE_DUMMY_SESSION_ID ?? "").trim();
        const dummyCfg = (process.env.ZCODE_DUMMY_PROVIDER_CONFIG_FILE ?? "").trim();
        const bellCue = dummySid ? buildDirectDeliverPrompt(result.cue, result.gate.dutySid) : buildBellPrompt(result.cue, seqFrom);
        const verdict = await cliWake({
          nodePath: cliCfg.nodePath,
          cliPath: cliCfg.cliPath,
          sid: dummySid || result.gate.dutySid,
          cue: bellCue,
          envBuiltin: cliCfg.envBuiltin,
          envPersonal: dummySid && dummyCfg ? dummyCfg : cliCfg.envPersonal,
          cwd: result.gate.dutyWorkspace,
          graceMs: cliCfg.graceMs
        });
        if (verdict === "spawned") {
          state.sent = state.sent && typeof state.sent === "object" ? state.sent : {};
          for (const t of result.hits) state.sent[t.taskId] = { seq: t.seq, at: (/* @__PURE__ */ new Date()).toISOString(), via: "cli" };
          appendLog(state, { phase: "sent", via: "cli", tasks: result.hits.map((t) => t.taskId) });
          result.injectedVia = "cli";
          result.canAutoSend = false;
          result.cue = null;
        } else {
          appendLog(state, { phase: "send-fail", via: "cli", why: verdict, tasks: result.hits.map((t) => t.taskId) });
          result.injectFail = verdict;
          const hard = verdict === "session-not-found" || verdict === "bad-session-id" || verdict === "not-configured";
          result.retryable = !hard;
          result.canAutoSend = false;
          if (hard) {
            result.cue = null;
            state.sent = state.sent && typeof state.sent === "object" ? state.sent : {};
            for (const t of result.hits) state.sent[t.taskId] = { seq: t.seq, at: (/* @__PURE__ */ new Date()).toISOString(), via: "cli-fail:" + verdict };
          }
        }
      }
      writeState(state);
      return { content: [{ type: "text", text: JSON.stringify(result) }] };
    }
  );
  registerAppTool(
    server,
    "bus_ack_send",
    {
      title: "bus_ack_send",
      description: "[\u9762\u677F\u4E13\u7528] \u8BB0\u8D26\uFF1A\u672C\u6B21\u6CE8\u5165\u5DF2\u53D1\u9001\uFF08\u6309 taskId \u9632\u91CD\uFF09",
      inputSchema: z.object({ tasks: z.array(z.object({ taskId: z.string(), seq: z.number() })).min(1) }),
      _meta: { ui: { resourceUri: RESOURCE_URI, visibility: ["app"] } }
    },
    async (args) => {
      const state = loadState();
      state.sent = state.sent && typeof state.sent === "object" ? state.sent : {};
      for (const t of args.tasks) state.sent[t.taskId] = { seq: t.seq, at: (/* @__PURE__ */ new Date()).toISOString() };
      appendLog(state, { phase: "sent", tasks: args.tasks.map((t) => t.taskId) });
      writeState(state);
      return { content: [{ type: "text", text: JSON.stringify({ ok: true }) }] };
    }
  );
  registerAppTool(
    server,
    "bus_send_fail",
    {
      title: "bus_send_fail",
      description: "[\u9762\u677F\u4E13\u7528] \u8BB0\u8D26\uFF1A\u6CE8\u5165\u5931\u8D25\uFF08\u539F\u56E0\u7559\u76D8\uFF0C\u4EFB\u52A1\u7559\u5F85\u91CD\u62A5\uFF09",
      inputSchema: z.object({ tasks: z.array(z.object({ taskId: z.string(), seq: z.number() })).min(1), why: z.string().max(300) }),
      _meta: { ui: { resourceUri: RESOURCE_URI, visibility: ["app"] } }
    },
    async (args) => {
      const state = loadState();
      appendLog(state, { phase: "send-fail", why: args.why, tasks: args.tasks.map((t) => t.taskId) });
      writeState(state);
      return { content: [{ type: "text", text: JSON.stringify({ ok: true }) }] };
    }
  );
  return server;
}
function buildCliSpawn({ nodePath, cliPath, sid, cue, envBuiltin, envPersonal, cwd }) {
  return {
    command: String(nodePath || "node"),
    args: [String(cliPath), ...buildZcodeArgs(sid, cue)],
    env: {
      ...process.env,
      ZCODE_BUILTIN_PROVIDER_CONFIG_FILE: String(envBuiltin ?? ""),
      ZCODE_PERSONAL_PROVIDER_CONFIG_FILE: String(envPersonal ?? "")
    },
    cwd: String(cwd ?? ".")
  };
}
var cliInFlight = /* @__PURE__ */ new Map();
function cliWake({ nodePath, cliPath, sid, cue, envBuiltin, envPersonal, cwd, graceMs }) {
  return new Promise((resolve) => {
    if (!cliPath || !envBuiltin || !envPersonal) return resolve("not-configured");
    if (!/^[A-Za-z0-9._-]+$/.test(sid) || !sid.startsWith("sess_")) return resolve("bad-session-id");
    const now = Date.now();
    const inflightAt = cliInFlight.get(sid);
    if (inflightAt && now - inflightAt < 10 * 6e4) return resolve("busy");
    cliInFlight.set(sid, now);
    let child;
    let settled = false;
    let stderrText = "";
    const finish = (verdict) => {
      if (settled) return;
      settled = true;
      clearTimeout(killer);
      resolve(verdict);
    };
    const killer = setTimeout(() => {
      try {
        child.kill();
      } catch {
      }
      finish("spawn-timeout");
    }, 15 * 6e4);
    try {
      const spec = buildCliSpawn({ nodePath, cliPath, sid, cue, envBuiltin, envPersonal, cwd });
      child = spawn(spec.command, spec.args, {
        env: spec.env,
        cwd: spec.cwd,
        detached: true,
        stdio: ["ignore", "ignore", "pipe"],
        windowsHide: true
        // N2 教训：不闪黑窗
      });
      child.stderr?.on("data", (d) => {
        stderrText += String(d);
        if (stderrText.length > 4e3) stderrText = stderrText.slice(-4e3);
      });
      setTimeout(() => {
        if (settled) return;
        if (child.exitCode !== null || child.signalCode !== null) {
          const v = classifyZcodeExit({ code: child.exitCode, signal: child.signalCode, stderr: stderrText });
          finish(v.ok ? "spawned" : v.code);
        } else {
          finish("spawned");
        }
      }, Math.max(1e3, Number(graceMs) || 5e3));
      child.on("error", () => finish("spawn-error"));
      child.on("exit", (code, signal) => {
        if (!settled && Date.now() - now < Math.max(1e3, Number(graceMs) || 5e3)) {
          const v = classifyZcodeExit({ code, signal, stderr: stderrText });
          finish(v.ok ? "spawned" : v.code);
        }
      });
    } catch {
      cliInFlight.delete(sid);
      finish("spawn-error");
    }
  });
}
var isMain = Boolean(process.argv[1]) && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  const { StdioServerTransport } = await import("@modelcontextprotocol/server/stdio");
  const server = createBusPanelServer();
  await server.connect(new StdioServerTransport());
  console.error(`[bus-panel] server ready: tools panel/bus_check/bus_ack_send, resource ${RESOURCE_URI}, projectDir=${process.env.ZCODE_PROJECT_DIR ?? "(unset)"}`);
}
export {
  DEFAULT_INJECT_MODE,
  RESOURCE_URI,
  SURFACE_ID,
  buildBellPrompt,
  buildCliSpawn,
  buildDirectDeliverPrompt,
  cliWake,
  createBusPanelServer,
  runCheck
};
