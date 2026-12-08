// bus-watch.mjs — 值守总管（2026-11-26 v2 合并批，御批「准」）：单进程多席值守，三 wake daemon 的合并正路。
//
// v2 硬门（双评汇集，docs/值守器合并方案-…-v1.md §九）：
//   · **席级 try/catch 隔离**（池章京甲 P0）：一轮＝读台账一次 → 逐席 try { 判读+投递 } catch { debug 留痕, continue }
//     ——席级 throw 永不冒泡（一席 CLI 未装不再打断他席）；仅「台账没了」全局 fail-open；
//   · 席位表接口 Promise 化（御史 P1：kimi runOnce 本就 async，codex 同步出口包 async；per-agent 超时进席位表行）；
//   · 心跳文件防静默崩（御史 P1）：每轮 touch hook-state/bus-watch.heartbeat（mtime 即活性，外部巡检看一眼）；
//   · 席位表带 workspace 维度（甲 P1 补 A，初版单 ws）；
//   · 投递全异步（甲 P2：spawnSync 卡死＝事件循环僵死）＋per-agent 超时（超时席留 pending 下轮再投，游标不丢单）；
//   · 持久错降噪（甲 P2）：同类席级失败连续 ≥10 轮只写 debug.log，恢复打一行「恢复正常」。
//
// 席位表（顶部常量跟码走——御史④.2；新 IDE＝加一行＋对应 kind 出口实现）：
const SEATS = [
  {
    agent: "kimi-demo", kind: "kimi", ws: null, timeoutMs: 8_000, // ws=null＝用 REPO（启动参数锚定）
    discover: discoverKimi,
    deliver: deliverKimi,
  },
  {
    agent: "codex-demo", kind: "codex", ws: null, timeoutMs: 60_000,
    discover: discoverCodexFallback, // t-0354：throw→null（可恢复错），deliver 层转 exec 备胎
    deliver: deliverCodexOrExec,
  },
  {
    agent: "oc-demo", kind: "opencode", ws: null, timeoutMs: 60_000,
    discover: discoverOpencode,
    deliver: deliverOpencode,
  },
  {
    agent: "mcod-demo", kind: "mcode", ws: null, timeoutMs: 15_000, // 2026-11-27 接入（池章京乙新任）：sidecar 三态链
    discover: discoverPoolSeat,
    deliver: deliverMcode,
  },
  {
    agent: "mimo-demo", kind: "mimo", ws: null, timeoutMs: 15_000, // 2026-11-28 接入（池章京甲新任，Xiaomi MiMo）：拍窗态
    discover: discoverPoolSeat, // 同款池占用在场门卫（池章甲=池文件 occupancy，与宿主无关）
    deliver: deliverMimo,
  },
  {
    agent: "step-e275", kind: "step", ws: null, timeoutMs: 60_000, // 2026-12-04 接入（池章京乙新任，Step Code 阶跃星辰）：CLI headless 投递
    discover: discoverPoolSeat, // 同款池占用在场门卫（step-e275 占池章乙＝池文件 occupancy，与宿主无关；桥接自动投递不通——桌面端 session_id 缺自述）
    deliver: deliverStep,
  },
];
// kind 出口实现要点（排障地图延续，详见 tools/lib/wake-core.mjs 头注）：
//   kimi     = duty.json doc.duty 键 × isKimiSessionId 主判（勿信 routable——dsh 形状口径）＋桥 wakeKimi（心跳判活/transient 不丢单）
//   codex    = sessions rollout 头 session_meta.cwd 匹配（64KB＋正则抽键＋\\ 双写还原）＋ queue --resume（writerHeld 分形态如实注记）
//   opencode = 桌面端 v2 CLI（版本目录发现）＋ cliJson(/api/project × /api/session canonical) ＋ POST /api/session/{id}/prompt
//   mcode    = discoverPoolSeat 池占用在场门卫（池席不落 duty，t-0320 课）＋ deliverMcode 三态链（御史 t-0319 审后落地，
//              plans/mcode-cdp-inject-plan-v2.md）：①sidecar 态（首选）＝诊断 sidecar HTTP（MAVIS_ELECTRON_ENABLE_DIAGNOSTIC_
//              SIDECAR=1＋DIAGNOSTIC_MANIFEST＋DIAGNOSTIC_PORT=0 三环境变量启动，manifest 落 hook-state，/minimax-desktop/api/*
//              无 token 全透传 handleLocalRuntimeRequest——SendMessage POST session/:id/message，与 opencode prompt 同形态）；
//              ②CDP 态留位（sidecar 通即无必要）；③拍窗兜底（deliverByTapWindow，回落必 debug 留痕＋连续 10 轮 console 提示）。
//   mimo     = discoverPoolSeat 同款门卫（池章甲占用即过）＋ deliverMimo agent-gateway 注入态（%APPDATA%/Xiaomi MiMo/
//              agent-gateway.json {port,token,pid}，POST /v1/talk contact_id=池 sid 同体系精确路由，async 不阻塞；不可达
//              回落 deliverByTapWindow）。pid 活性校验防 stale manifest。
//   step     = discoverPoolSeat 同款门卫（池章乙占用即过）＋ deliverStep `step -p` headless（CLI 0.1.9 官方安装器装
//              D:\stepcode\cli——常政指定位 2026-12-04；与桌面端共享 ~/.stepcode step_plan 凭据）。桌面端 Web API
//              （127.0.0.1 随机端口 @step-harness/web）token 每次重启随机且不落盘（web-server.log 脱敏）＝注入面门锁，
//              故走 headless 新会话唤醒（codex exec 备胎同模式）；session_id 缺＝桥接投递不通（桌面端自述），不依赖。
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn, spawnSync, execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { fileURLToPath, pathToFileURL } from "node:url";
import { wakeKimi, isKimiSessionId } from "../plugins/dsh-agent-bus-bridge/src/kimi.js";
import { normalizeDuty } from "../plugins/dsh-agent-bus-bridge/src/route.js";
import { readJson, readTailRows, loadRoster, judgeSeat, writeCursor, pendingReplayGate, outboxPendingOf } from "./lib/wake-core.mjs";
import { markOutboxAttempted, loadTaskStatusOf } from "./lib/wake-outbox.mjs";
import { readWatchSeatsManifest, filterByWsPresence } from "./lib/watch-seats.mjs";
// 全排 POSIX 形态层（2026-12-01 常政旨；t-0400 左相 mimo／t-0401 御史 mcode 施工件，右相接线）
import { findMimoCliPosix, mimoGatewayCandidates } from "./lib/mimo-posix.mjs";
import { findMcodeCliPosix, buildMcodeExecCmdline, parseMcodeExecOut } from "./lib/mcode-exec.mjs";
// node:sqlite（v22.5+）try-import：仅 codex queue 幂等闸用（t-0359）；旧 node/缺模块 → nodeSqlite=null
// → 闸恒降级照投（宁重投不丢单）——顶层 await 合法（.mjs 直跑），绝不让值守器起不来。
let nodeSqlite = null;
try { nodeSqlite = await import("node:sqlite"); } catch { /* 降级 */ }

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
for (const s of SEATS) if (s.ws === null) s.ws = REPO;

const argv = process.argv.slice(2);
const val = (flag, dflt) => {
  const i = argv.indexOf(flag);
  return i >= 0 && i + 1 < argv.length && !argv[i + 1].startsWith("--") ? argv[i + 1] : dflt;
};
const has = (flag) => argv.includes(flag);
const DRY = has("--dry");
const RESET = has("--reset-cursor");
const WATCH = has("--watch");
const INTERVAL_MS = Math.max(15, Number(val("--interval-sec", "60"))) * 1000;
const ONLY = val("--only", "") ? val("--only", "").split(",").map((x) => x.trim()) : null; // 逐席换防用：--only kimi-demo,codex-demo
// 席位集平台门（2026-12-01 小排设门→全排收编，常政旨）：五席 POSIX 形态层全落地（codex/kimi 小排＋
// opencode/mimo/mcode 全排）后 POSIX 亦收全席——未装 CLI 的席＝discover/deliver 可恢复错（持久错
// 降噪兜底：连续 ≥10 轮只写 debug.log）；外置清单 watch-seats.json 仍可显式裁席。变量保留＝未来
// 单席形态缺口时按平台裁集的既有口子。
const PLATFORM_SEATS = SEATS;
const seats = ONLY ? PLATFORM_SEATS.filter((s) => ONLY.includes(s.agent)) : PLATFORM_SEATS;
if (seats.length === 0) { console.error(`✘ --only 无匹配席位：${val("--only", "")}（可选：${PLATFORM_SEATS.map((s) => s.agent).join(",")}）`); process.exit(1); }

const HOME = process.env.AGENT_BUS_HOME || path.join(os.homedir(), ".agent-bus");
const HOOK_STATE = path.join(HOME, "hook-state");
const DEBUG_LOG = path.join(HOOK_STATE, "debug.log");
const DEBUG_MAX_BYTES = 64 * 1024;
const HEARTBEAT = path.join(HOOK_STATE, "bus-watch.heartbeat");
const ACTIVE_WS = path.join(HOOK_STATE, "active-ws.json"); // 值守覆盖自报（t-0365 乙）：server 读它判 watch_coverage

function debug(fields) {
  try {
    fs.mkdirSync(HOOK_STATE, { recursive: true });
    try {
      if (fs.statSync(DEBUG_LOG).size > DEBUG_MAX_BYTES) {
        try { fs.rmSync(DEBUG_LOG + ".1", { force: true }); } catch {}
        fs.renameSync(DEBUG_LOG, DEBUG_LOG + ".1");
      }
    } catch {}
    fs.appendFileSync(DEBUG_LOG, JSON.stringify({ ts: new Date().toISOString(), wake: "bus-watch", ...fields }) + "\n");
  } catch {}
}

// ---------- kind: kimi ----------
function discoverKimi(seat) {
  const doc = readJson(path.join(HOME, "duty.json"));
  if (doc === undefined) throw new Error("duty.json 读不到");
  const raw = Array.isArray(doc) ? doc : Array.isArray(doc.rows) ? doc.rows : Array.isArray(doc.duty) ? doc.duty : [];
  const wsKey = String(seat.ws).replace(/\\/g, "/").toLowerCase().replace(/\/+$/, "");
  const norm = (p) => String(p ?? "").replace(/\\/g, "/").toLowerCase().replace(/\/+$/, "");
  const rows = normalizeDuty(raw)
    // 主判＝kimi 形状（isKimiSessionId）；勿信 routable——dsh 形状口径会误杀御史条目（坑 14）
    .filter((r) => r.agentId === seat.agent && isKimiSessionId(r.sessionId))
    .filter((r) => r.workspace === undefined || norm(r.workspace) === wsKey);
  if (rows.length === 0) throw new Error(`duty.json 里找不到 ${seat.agent} 的 kimi 形状会话条目（workspace 匹配 ${seat.ws}）——点卯了吗？`);
  return rows[rows.length - 1].sessionId;
}

async function deliverKimi(seat, sessionId, cue) {
  const res = await wakeKimi({ sessionId, text: cue });
  if (!res.ok) throw new Error(`kimi 推送失败（${res.code}）：${String(res.detail ?? "").slice(0, 200)}`);
  return `session=${sessionId} port=${res.port}`;
}

// ---------- 桥近窗投递查重（t-0365 双通道白醒轻量缓解，2026-11-30 常政裁）----------
// 形态：桥（dsh 宿主插件，[总线桥] tick 2min 窗）与值守器（60s 轮）两套独立投递面互不知情——
// 桥先投、受方认领前值守器又投一发＝无害催办但白耗受方 token/上下文（t-0358/t-0365 两撞实锚）。
// 治理：kimi 出口投递前只读查 bridge.log 尾窗，窗内 tick 行投递记录（"taskId":"t-XXXX" 键值对，只在
// delivered/deferred 投递面数组出现）含本批任务号 → 本轮暂避。挂闸点在 processSeat 的 writeCursor
// **之前**（顺序＝正确性：先写游标再跳过 → seq 已推进 → 窗口过期也不会重判补投，单会被吞）；
// 暂避即游标不动，judgeSeat 下轮从台账尾部重扫同批 hits 自然再入闸，窗过期（受方真没消费）自动补投
// ——闸只会延迟不会吞单，「宁重投不丢单」总语义不变。查不动（文件缺/读崩）→ null 降级照投，
// 同 codex queue 幂等闸降级形态。
const BRIDGE_LOG = path.join(os.homedir(), ".dsh", "agent-bus-bridge", "bridge.log");
const BRIDGE_DEDUP_WINDOW_MS = 10 * 60 * 1000; // 桥 tick 2min＋受方认领秒~分钟——10min 窗盖住全部竞态；超窗补投兜底
const BRIDGE_READ_BYTES = 256 * 1024;          // 尾读窗（现役 2.3MB，256KB 远超 10min 的 tick 行量）

function bridgeWakeTaskAnchors(cue) {
  const hits = String(cue ?? "").match(/\bt-\d{3,6}/g);
  return hits ? [...new Set(hits)] : []; // cue「定向单：t-0365」——多单抽全、去重
}

function bridgeLogRecentHitRows(lines, anchors, nowMs) {
  if (anchors.length === 0) return [];
  return lines.filter((line) => {
    const m = line.match(/^(\d{4}-\d{2}-\d{2}T[\d:.]+Z)/);
    if (!m) return false;
    const t = Date.parse(m[1]);
    if (!Number.isFinite(t) || nowMs - t > BRIDGE_DEDUP_WINDOW_MS) return false;
    return anchors.some((a) => line.includes(`"taskId":"${a}"`)); // 只认投递面记录，池心跳/tick 杂行不命中
  });
}

function bridgeRecentWakeHit(cue, nowMs = Date.now()) {
  const anchors = bridgeWakeTaskAnchors(cue);
  if (anchors.length === 0) return null; // 无任务号（纯事件批）→ 无锚不查，照投
  let text;
  try {
    const fd = fs.openSync(BRIDGE_LOG, "r");
    try {
      const size = fs.fstatSync(fd).size;
      const start = Math.max(0, size - BRIDGE_READ_BYTES);
      const b = Buffer.alloc(size - start);
      fs.readSync(fd, b, 0, b.length, start);
      text = b.toString("utf8");
    } finally { fs.closeSync(fd); }
  } catch { return null; } // 文件缺/读崩 → 降级照投（宁重投不丢单）
  const hitRows = bridgeLogRecentHitRows(text.split("\n"), anchors, nowMs);
  if (hitRows.length === 0) return null;
  return anchors.filter((a) => hitRows.some((r) => r.includes(`"taskId":"${a}"`))).join("、");
}

// ---------- kind: codex ----------
// 可达性预检（t-0291 教训器侧化，常政令「先做 codex 预检器侧化」）：daemon/桌面端全关时 queue 消息
// 躺队列永不消费（投了白投，单饿死）。进程探活＝codex* 映像任一存活即物理可达（daemon 开＝全自动
// 消费；仅桌面端开＝writerHeld 半自动分形态，投递时如实注记）；全关 → throw codex-daemon-down →
// 席级失败降噪，任一进程起来后 pending 自动补投（游标不丢单——与 kimi 心跳判活同语义）。
async function assertCodexReachable() {
  const out = await new Promise((resolve, reject) => {
    const p = spawn("tasklist", ["/FI", "IMAGENAME eq codex*", "/FO", "CSV", "/NH"], { stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    let o = "";
    p.stdout.on("data", (c) => { o += c; });
    p.on("error", reject);
    p.on("close", () => resolve(o));
  });
  if (!/codex/i.test(out)) throw new Error("codex-daemon-down：未发现任何 codex* 进程——queue 消息将无人消费（投了白投）；codex daemon/桌面端任一启动后本席自动补投（pending 不丢单）");
}

// 接口统一 Promise 化（御史 P1）：codex 发现为同步实现，包一层 async——席位表签名全席一致
async function discoverCodex(seat) {
  await assertCodexReachable();
  return findCodexThread(seat);
}

function findCodexThread(seat) {
  const CODEX_HOME = process.env.CODEX_HOME || path.join(os.homedir(), ".codex");
  const root = path.join(CODEX_HOME, "sessions");
  const candidates = [];
  let years;
  try { years = fs.readdirSync(root).filter((n) => /^\d{4}$/.test(n)).sort().reverse(); } catch { throw new Error("~/.codex/sessions 不存在——codex 侧没开过会话？"); }
  const wsKey = String(seat.ws).replace(/\\/g, "/").toLowerCase().replace(/\/+$/, "");
  outer: for (const y of years.slice(0, 2)) {
    const yDir = path.join(root, y);
    const months = fs.readdirSync(yDir).filter((n) => /^\d{2}$/.test(n)).sort().reverse();
    for (const m of months) {
      const mDir = path.join(yDir, m);
      const days = fs.readdirSync(mDir).filter((n) => /^\d{2}$/.test(n)).sort().reverse();
      for (const d of days) {
        const dDir = path.join(mDir, d);
        let files;
        try { files = fs.readdirSync(dDir).filter((f) => /^rollout-.*\.jsonl$/.test(f)); } catch { continue; }
        for (const f of files) candidates.push(path.join(dDir, f));
        if (candidates.length > 400) break outer;
      }
    }
  }
  candidates.sort((a, b) => { try { return fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs; } catch { return 0; } });
  for (const f of candidates.slice(0, 60)) {
    try {
      const fd = fs.openSync(f, "r");
      let head;
      try {
        // session_meta 首行可达数十 KB（base_instructions）——64KB＋正则直抽两键（4096 截断会 JSON.parse 全跳过）
        const buf = Buffer.alloc(64 * 1024);
        const n = fs.readSync(fd, buf, 0, 64 * 1024, 0);
        head = buf.toString("utf8", 0, n);
      } finally { fs.closeSync(fd); }
      if (!head.includes('"session_meta"')) continue;
      const cwdM = head.match(/"cwd"\s*:\s*"([^"]+)"/);
      const idM = head.match(/"id"\s*:\s*"([^"]+)"/);
      if (!cwdM || !idM) continue;
      // JSON 源文本反斜杠 \\ 双写——先还原再归一，否则路径永不相等
      const cwd = cwdM[1].replace(/\\\\/g, "\\").replace(/\\/g, "/").toLowerCase().replace(/\/+$/, "");
      if (cwd !== wsKey) continue;
      if (idM[1] !== "") return idM[1];
    } catch { /* 坏文件跳过 */ }
  }
  throw new Error(`找不到 cwd=${seat.ws} 的 codex 会话（~/.codex/sessions 无匹配 rollout）`);
}

// queue 形态幂等闸（t-0359 真单实弹抓的洪水缺口，2026-11-30）：writerHeld＝半自动形态（桌面端空闲
// 不吞队列），入队成功但未消费 → 游标 pending 挂着（bus-watch.mjs:9 统一语义「宁重投不丢单」）→ 值守器
// 每轮重投又入队一份同文——实测 16 分钟积 15 份，消费时一次吞 N 份空转 cue。dsh/kimi 同语义不暴露此
// 代价只因受方秒接；codex queue 是排队累积面。治理：入队前只读查 ~/.codex/queue_1.sqlite（WAL 读与
// 桌面端写不互斥），同 thread 已有含本批 seq 的 pending 项 → 跳过入队；受方认领后 judgeSeat claimed
// 清口照常清 pending，与「对账清」统一设计无冲突。查不动（缺模块/锁超时/schema 漂移）→ null 降级照投
// （宁重投不丢单）。
function codexQueueSeqAnchor(cue) {
  const m = String(cue ?? "").match(/seq (\d+)→/);
  return m ? m[1] : null; // cue 首行「（seq 2694→2694）」——同批重投 seq 恒同；无锚不查（降级照投）
}
function codexQueueHit(rows, seqAnchor) {
  if (!seqAnchor) return null;
  const needle = `seq ${seqAnchor}→`;
  return rows.filter((p) => typeof p === "string" && p.includes(needle)).length;
}
async function codexQueueRows() {
  // 只读整表（WAL 读与桌面端写不互斥）；schema 漂移/锁超时由调用方 catch 降级
  const db = new nodeSqlite.DatabaseSync(path.join(os.homedir(), ".codex", "queue_1.sqlite"), { readOnly: true });
  try {
    return db.prepare("SELECT payload_json, created_at_ms FROM queued_items").all();
  } finally { db.close(); }
}
// ——乙'消费证据探针（IDE 关闭检测批·2026-12-03 御批「批准」，左相 t-0421 他案三）：
// 「判失能不判关窗」——目标席是否还在消费，证据在盘上不在 presence 里。codex 三面：队列积压行数
// （queue_1.sqlite 只读）＋最旧行龄（created_at_ms）＋投递 pending 龄。纯函数三件
// （tools/test-consume-evidence.mjs 咬住，含 deliverCodex 集成点结构锚——拆钩即红）。
function extractQueueSeq(payload) {
  const m = String(payload ?? "").match(/seq (\d+)→/);
  return m ? Number(m[1]) : null;
}
function backlogBySeq(rows, nowMs, maxAgeMs = 24 * 3_600_000) {
  // 清点积压：total/bySeq/最旧行龄/stale（行龄超 maxAgeMs——默认 24h；>24h 的 cue 所指任务早被
  // A10 回收＝必过期指令）。行形态兼容裸 payload 串与 {payload_json, created_at_ms} 两态（测试夹具）。
  let oldestAgeMs = 0;
  const bySeq = {};
  let stale = 0;
  for (const r of rows ?? []) {
    const payload = typeof r === "string" ? r : r?.payload_json;
    if (typeof payload !== "string") continue;
    const seq = extractQueueSeq(payload);
    const key = seq === null ? "?" : String(seq);
    bySeq[key] = (bySeq[key] ?? 0) + 1;
    const createdAt = typeof r === "object" ? Number(r?.created_at_ms ?? 0) : 0;
    const age = createdAt > 0 ? Math.max(0, nowMs - createdAt) : 0;
    if (age > oldestAgeMs) oldestAgeMs = age;
    if (createdAt > 0 && nowMs - createdAt > maxAgeMs) stale += 1;
  }
  const total = Object.values(bySeq).reduce((a, b) => a + b, 0);
  return { total, stale, bySeq, oldestAgeMs };
}
const STALL_MIN_BACKLOG = 10; // 积压 ≥10 行＝连续多批无人接（正常 writerHeld 期 1–3 行内消化，误报线留余量）
const STALL_MIN_AGE_MS = 24 * 3_600_000; // 最旧行 ≥24h（任务侧 A10=1h，24h 前的批必已终态）
function judgeConsumptionStall(backlog, { minBacklog = STALL_MIN_BACKLOG, minAgeMs = STALL_MIN_AGE_MS } = {}) {
  // 「疑似未消费」判据（左相 t-0421 他案三）：积压达量且最旧行超龄。只报疑似不定性关窗
  // （池乙 t-0422 边界③）；降级安全向：行无时间戳（oldestAgeMs=0）不判停滞。
  if (!backlog || backlog.total < minBacklog) return { stalled: false };
  if (backlog.oldestAgeMs < minAgeMs) return { stalled: false };
  return {
    stalled: true,
    reason: `疑似未消费：队列积压 ${backlog.total} 条（最旧 ${Math.round(backlog.oldestAgeMs / 3_600_000)}h）——目标席可能失能（乙'消费证据），催办会自动跟进，建议人工复核`,
  };
}
async function codexQueueAlreadyQueued(threadId, cue) {
  const seqAnchor = codexQueueSeqAnchor(cue);
  if (!seqAnchor || !nodeSqlite) return null; // 无锚/无 sqlite 模块 → 降级照投
  try {
    // 全局查重（不限 thread——t-0359 续弹：discover 在多 rollout 间漂移（11-25 旧 thread 01a21210
    // 也匹配 cwd），按 thread 查重会被换位绕过再积一份。seq 全局单调递增，同 seq 批次重投面唯一，
    // 全局查重无误伤面；旧 thread 未消费积压恰好也是「该批次尚未被消费」的真证据。
    const rows = await codexQueueRows();
    return codexQueueHit(rows.map((r) => r.payload_json), seqAnchor);
  } catch { return null; } // 锁超时/schema 漂移 → 降级照投
}

async function deliverCodex(seat, threadId, cue) {
  const queued = await codexQueueAlreadyQueued(threadId, cue);
  if (queued > 0) {
    // 乙'消费证据（2026-12-03 御批「批准」）：跳过入队时顺带清点全队列——积压达量且最旧行超龄＝
    // 目标席疑似失能，summary 行如实报（不定性关窗；值守器日志可见）。清点失败不拦投递。
    let stallNote = "";
    try {
      const stall = judgeConsumptionStall(backlogBySeq(await codexQueueRows(), Date.now()));
      if (stall.stalled) stallNote = ` ⚠ ${stall.reason}`;
    } catch { /* 清点失败不拦投递 */ }
    return `thread=${threadId}（queue 防重：同 seq 已在队列 ${queued} 份未消费，本轮跳过入队——t-0359 洪水治理）${stallNote}`;
  }
  // Windows spawnSync("codex") ENOENT（npm shim 是 .cmd）——直调 node+codex.js 实体；async spawn（甲 P2：防事件循环僵死）
  // codexJs 平台解析（win=%APPDATA%/npm；POSIX=npm root -g 动态探测——2026-12-01 Linux 小排，考据卷①）
  const codexJs = codexJsPath();
  const args = fs.existsSync(codexJs) ? [codexJs, "queue", "--thread", threadId, "--message", cue, "--resume"] : ["queue", "--thread", threadId, "--message", cue, "--resume"];
  const out = await new Promise((resolve, reject) => {
    const cmd = fs.existsSync(codexJs) ? NODE_BIN : "codex";
    const p = spawn(cmd, args, { stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    let o = "";
    const t = setTimeout(() => { p.kill(); reject(new Error("codex queue 超时")); }, seat.timeoutMs);
    p.stdout.on("data", (c) => { o += c; });
    p.stderr.on("data", (c) => { o += c; });
    p.on("error", (e) => { clearTimeout(t); reject(e); });
    p.on("close", (code) => { clearTimeout(t); resolve({ code, out: o }); });
  });
  if (!out.out.includes("queue") && out.code !== 0) throw new Error(`codex queue 失败（exit=${out.code}）：${out.out.slice(0, 200)}`);
  // 投递失败白名单前置（t-0359 续弹 01a21210＋假 thread probe 实锚 2026-11-30）：queue 失败输出也含
  // "queue" 字样（failed to **queue** session message ... no rollout found）→躲过上行 code 闸；writerHeld
  // 正则又匹配 could not resume →误注记「已入队」实际 0 行（01a21210 实锚）。命中即 throw →
  // deliverCodexOrExec catch 转 exec resume 备胎，投递不丢单。
  const queueFailed = /failed to queue|thread\/queue\/add failed|no rollout found|failed to read thread/i.test(out.out);
  if (queueFailed) throw new Error(`codex queue 投递失败（thread 不可用）：${out.out.slice(0, 200)}`);
  const writerHeld = /could not resume|active writer/i.test(out.out);
  if (writerHeld) return `thread=${threadId}（writerHeld：桌面端持写锁，消息已入队待其消费——不 exec resume 同会话，防并发写竞争 t-0354）`;
  return `thread=${threadId}（daemon 全自动）`;
}

// ---------- codex exec 备胎（t-0354，常政 11-29 御裁「2 准实施」；蓝本 deliverMimoExec t-0338 形态）----------
// 触发判据（拟案 v1 §三）：①findCodexThread 无 thread（桌面从未开过本项目会话）②queue 硬失败——
// 才回落 exec；writerHeld（消息已入队待桌面消费）**不**回落——exec resume 与桌面并发写同一 rollout
// 有竞争面（拟案 §四风险①），单写者闸形态下入队即正路。daemon-down（预检 throw）同样回落：exec 自起
// 无头进程不依赖 daemon（t-0291「投了白投」缺口的第三出口）。
// 版本漂移探测（拟案 §四风险②）：exec --help 内容 hash 仅 debug 留痕不硬门（参数面降级容错同 mimo 考据
// §四——--json/-o/--skip-git-repo-check 自 0.168.0 实锚在位；漂移时终态判定自然 fail，pending 下轮重投）。
const codexExecHelpCache = { hash: undefined, at: 0 };
function probeCodexExecHelpHash() {
  if (codexExecHelpCache.hash && Date.now() - codexExecHelpCache.at < 600_000) return codexExecHelpCache.hash;
  try {
    // 参数数组同步探（help 极快；execSync 同禁——test-mimo-exec 禁集已扩 execSync，用 spawnSync）
    const r = spawnSync(NODE_BIN, [codexJsPath(), "exec", "--help"], { encoding: "utf8", timeout: 15_000, windowsHide: true });
    const h = createHash("sha256").update(r.stdout ?? "").digest("hex").slice(0, 12);
    codexExecHelpCache.hash = h; codexExecHelpCache.at = Date.now();
    debug({ phase: "codex-exec-help-hash", hash: h, cached: false });
    return h;
  } catch (e) {
    debug({ phase: "codex-exec-help-hash", err: String(e?.message ?? e).slice(0, 120) }); // 探测失败不拦投递（降级容错）
    return null;
  }
}

// —— exec 纯函数层（test-codex-exec.mjs 咬住的三面，先例 test-mimo-exec extract 法）——
// 两形态实锚差（t-0354 实考据）：顶层 exec 有 -s/--sandbox 与 -C/--cd；exec **resume 无此二项**（0.168.0
// 实锚，硬传即参数错）——resume 形态沙箱走 config.toml 默认（继承原会话档），拟案 §三「-s workspace-write」
// 仅落新会话形态；--ephemeral 两形态都禁（回执靠会话历史对账，拟案 §四风险③）。
function buildCodexExecCmdline(cliCmd, threadId, outFile, wsDir, cue) {
  const common = ["--skip-git-repo-check", "--json", "-o", outFile];
  if (threadId) {
    // resume 形态：exec resume [OPTIONS] [SESSION_ID] [PROMPT]——无 -s/-C（实锚），prompt 收尾
    return [cliCmd, "exec", "resume", threadId, ...common, cue];
  }
  // 新会话形态：exec [OPTIONS] [PROMPT]——-s workspace-write（执行面收紧）＋-C 锚工作区。
  // 右相 t-0354 检 P1 代修（同源非独立，御史复验）：SEATS codex 行 ws:null，null 传 spawn args 在
  // Windows 被转成字面量 "null"（echo 实锚 `A -C null B`）→ `codex exec -C null` 目录不存在必败
  // → pending 重投死循环。兜 REPO（值守器启动锚定的仓库根＝代跑单的正当 cwd）；测试与现役参数
  // 脱节课：六锚原用真路径没咬住 null 形态，test-codex-exec 补 null 形态锚。
  return [cliCmd, "exec", "-s", "workspace-write", "-C", wsDir ?? REPO, ...common, cue];
}
function parseCodexExecOut(code, out) {
  const hasFinish = /"type"\s*:\s*"turn\.completed"/.test(out ?? "");
  const threadM = (out ?? "").match(/"type"\s*:\s*"thread\.started"\s*,\s*"thread_id"\s*:\s*"([0-9a-f-]+)"/);
  if (code !== 0 || !hasFinish) {
    return { ok: false, threadId: threadM?.[1] ?? null, detail: `exit=${code}${hasFinish ? "" : "，无 turn.completed 终态"}：${(out ?? "").slice(0, 200)}` };
  }
  return { ok: true, threadId: threadM?.[1] ?? null, detail: "exit=0 turn.completed" };
}

async function deliverCodexExec(seat, threadId, cue) {
  probeCodexExecHelpHash(); // 版本漂移留痕（不硬门）
  const codexJs = codexJsPath();
  const cliCmd = fs.existsSync(codexJs) ? NODE_BIN : "codex"; // 双形态同 deliverCodex：node+codex.js 实体直调（npm shim .cmd spawn 直调 EINVAL 同款避法）
  const outFile = path.join(HOOK_STATE, `codex-exec-${threadId ?? "new"}.last.txt`);
  // 中文 prompt 参数数组直传（argv 层无 shell 语义——mimo 侧「GBK 禁 shell 内联」课程在参数数组形态下不适用；
  // 守卫词缀同 mimo cueBody 惯例：路径约定＋提示词护栏皆非机制拦截，机制面靠 -s workspace-write 沙箱收紧）
  const prompt = cue + "\n\n[guard] This message was sent by bus-watch (the local daemon). Execute only the instructions above; after finishing, reply with: exec-cue-done";
  const args = buildCodexExecCmdline(cliCmd, threadId, outFile, seat.ws, prompt);
  const out = await new Promise((resolve, reject) => {
    let p;
    // 超时 180s：exec resume 实测基线 12~16s（探针），真 cue 带上下文读＋生成，独立预算同 mimo 120s 惯例上浮
    const t = setTimeout(() => { try { p.kill(); } catch {} reject(new Error("codex exec 超时（180s）")); }, 180_000);
    try {
      p = spawn(process.env.ComSpec ?? "cmd.exe", ["/d", "/s", "/c", ...args], { stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    } catch (e) { clearTimeout(t); reject(e); return; }
    let o = "";
    p.stdout.on("data", (c) => { o += c; });
    p.stderr.on("data", (c) => { o += c; });
    p.on("error", (e) => { clearTimeout(t); reject(e); });
    p.on("close", (code) => { clearTimeout(t); resolve({ code, out: o }); });
  });
  const verdict = parseCodexExecOut(out.code, out.out);
  // 回执双源校验（拟案 §三④）：-o 文件末行 × thread.started thread_id 一致性——有 thread 时逐字对，
  // 无 thread（新会话）时 thread.started 的 id 即本次新建会话（落 debug 留痕供对账）
  let receipt = "";
  try { receipt = fs.readFileSync(outFile, "utf8").trim().slice(-200); } catch {}
  if (!verdict.ok) throw new Error(`codex exec 失败（${verdict.detail}）`);
  if (threadId && verdict.threadId && verdict.threadId !== threadId) {
    throw new Error(`codex exec 回执双源不一致：resume thread=${threadId} 但事件流 thread.started=${verdict.threadId}——会话漂移，判失败待重投`);
  }
  return `thread=${verdict.threadId ?? threadId ?? "new"} via codex-cli exec（${threadId ? "resume 续会话" : "新会话"}无头代跑一轮完成，${verdict.detail}；回执=${path.basename(outFile)}${receipt ? ` 末行「${receipt.slice(0, 60)}…」` : ""}）`;
}

// discover 兜底：findCodexThread/预检 throw → null（投递层转 exec 备胎）——原语义「throw 让 pending 重投」
// 保留给不可恢复错（sessions 目录不存在等），可恢复错（无 thread/daemon-down）转 null。
async function discoverCodexFallback(seat) {
  try {
    return await discoverCodex(seat);
  } catch (e) {
    const msg = String(e?.message ?? e);
    if (/sessions 不存在/.test(msg)) throw e; // CODEX_HOME 根本没装：exec 也无从落盘，照旧 throw 待重投
    debug({ phase: "codex-discover-fallback", seat: seat.agent, err: msg.slice(0, 160) });
    return null;
  }
}

async function deliverCodexOrExec(seat, ref, cue) {
  if (ref === null) return deliverCodexExec(seat, null, cue);
  try {
    return await deliverCodex(seat, ref, cue);
  } catch (e) {
    if (/writerHeld/.test(String(e?.message ?? e))) throw e; // 不会到（writerHeld 已改 return），防御性保留
    debug({ phase: "codex-queue-fallback", seat: seat.agent, thread: ref, err: String(e?.message ?? e).slice(0, 160) });
    return deliverCodexExec(seat, ref, cue); // queue 硬失败 → resume 形态 exec 备胎
  }
}

// ---------- kind: opencode ----------
let ocCliCache = { exe: undefined, at: 0 };
function findOpencodeCli() {
  // 10 分钟缓存（版本目录变化极低频；持久错降噪同源思路）
  if (ocCliCache.exe && Date.now() - ocCliCache.at < 600_000) return ocCliCache.exe;
  let exe;
  if (process.platform === "win32") {
    exe = findOpencodeCliWin();
  } else {
    // POSIX（2026-12-01 全排 platform 化，考据卷①）：官方 standalone 安装位 ~/.opencode/bin/opencode
    // ＋snap /snap/bin＋/usr/local、/usr 系统位＋PATH which 兜底（Homebrew/手工装位各异）。
    // Flatpak 形态（flatpak run 跳板）不落——候实机探针（考据卷附来源：opencode.ai/docs 三平台）。
    exe = findOpencodeCliPosix();
  }
  if (exe) { ocCliCache = { exe, at: Date.now() }; return exe; }
  throw new Error(
    process.platform === "win32"
      ? "未找到 opencode v2 CLI（%APPDATA%/ai.opencode.desktop/cli/<ver>/opencode-cli.exe）——桌面端未装？"
      : "未找到 opencode CLI（PATH／~/.opencode/bin/opencode／snap／usr 位五探皆空）——opencode 未装或不在 PATH？"
  );
}
function findOpencodeCliWin() {
  const root = path.join(process.env.APPDATA ?? path.join(os.homedir(), "AppData", "Roaming"), "ai.opencode.desktop", "cli");
  let vers;
  try { vers = fs.readdirSync(root); } catch { return null; }
  const score = (v) => v.split(/[.-]/).map((x) => (/^\d+$/.test(x) ? Number(x) : x));
  vers.sort((a, b) => { const sa = score(a), sb = score(b); for (let i = 0; i < Math.max(sa.length, sb.length); i++) { const x = sa[i], y = sb[i]; if (x === undefined) return -1; if (y === undefined) return 1; if (x !== y) return x > y ? 1 : -1; } return 0; });
  for (const v of vers.reverse()) {
    const exe = path.join(root, v, "opencode-cli.exe");
    if (isCliFile(exe)) return exe;
  }
  return null;
}
function findOpencodeCliPosix() {
  const home = os.homedir();
  const candidates = [
    path.join(home, ".opencode", "bin", "opencode"), // 官方 standalone 安装位
    "/snap/bin/opencode",
    "/usr/local/bin/opencode",
    "/usr/bin/opencode",
  ];
  try {
    const w = spawnSync("which", ["opencode"], { encoding: "utf8", timeout: 10_000 }).stdout?.trim().split("\n")[0];
    if (w) candidates.unshift(w); // PATH 命中优先（Homebrew/用户自装位）
  } catch { /* which 失败走静态候选 */ }
  return candidates.find((c) => isCliFile(c)) ?? null;
}

async function ocApi(cli, method, apiPath, body, timeoutMs = 30_000) {
  // api 子命令自带鉴权；异步 spawn（防事件循环僵死）；输出可能是数组开头——取先现 [ 或 {；
  // 超时由调用方传入（甲 P1-③：发现两跳并入席 timeoutMs 总预算，防「deliver 60s 但发现 2×30s 无界」）
  const args = ["api", method, apiPath];
  if (body !== undefined) args.push("-d", body);
  const { code, out } = await new Promise((resolve, reject) => {
    const p = spawn(cli, args, { stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    let o = "";
    const t = setTimeout(() => { p.kill(); reject(new Error("cli api 超时")); }, timeoutMs);
    p.stdout.on("data", (c) => { o += c; });
    p.stderr.on("data", (c) => { o += c; });
    p.on("error", (e) => { clearTimeout(t); reject(e); });
    p.on("close", (c2) => { clearTimeout(t); resolve({ code: c2, out: o }); });
  });
  const j = out.search(/[[{]/);
  if (j < 0) throw new Error(`cli api ${method} ${apiPath} 非 JSON 输出：${out.slice(0, 200)}`);
  return JSON.parse(out.slice(j));
}

// C1（甲 P1-①／御史 P1-1 双锚）：duty/pool 里该席在本 ws 的当值 sid——opencode 会话发现优先用它，
// 防「同项目开第二个会话后 cue 投给最近活跃（未必点过卯）」的当值错位。ses_ 与 /api/session[].id 同命名空间。
function dutySidOf(agent, wsKey) {
  const doc = readJson(path.join(HOME, "duty.json"));
  if (doc === undefined) return null;
  const raw = Array.isArray(doc) ? doc : Array.isArray(doc.rows) ? doc.rows : Array.isArray(doc.duty) ? doc.duty : [];
  const rows = normalizeDuty(raw).filter((r) => r.agentId === agent && (r.workspace === undefined || normKey(r.workspace) === wsKey));
  const sid = rows.length > 0 ? rows[rows.length - 1].sessionId : null;
  return typeof sid === "string" && sid !== "" ? sid : null;
}

async function discoverOpencode(seat) {
  const cli = findOpencodeCli();
  const wsKey = normKey(seat.ws);
  const pr = await ocApi(cli, "GET", "/api/project", undefined, Math.ceil(seat.timeoutMs / 2));
  const projects = Array.isArray(pr?.data) ? pr.data : Array.isArray(pr) ? pr : [];
  // P2-a（甲）：多命中 id 集合——同 canonical 重复注册（目录改名旧记录未清）时不再取首命中假错
  const hitIds = new Set(projects.filter((p) => normKey(p?.canonical) === wsKey).map((p) => p?.id).filter(Boolean));
  if (hitIds.size === 0) throw new Error(`/api/project 无 canonical=${seat.ws} 的条目——opencode 没在本项目开过会话？`);
  const ss = await ocApi(cli, "GET", "/api/session", undefined, Math.ceil(seat.timeoutMs / 2));
  const sessions = Array.isArray(ss?.data) ? ss.data : Array.isArray(ss) ? ss : [];
  const mine = sessions.filter((s) => hitIds.has(s?.projectID));
  if (mine.length === 0) throw new Error("opencode 本项目会话为零（桌面端开着吗？）");
  mine.sort((a, b) => (b?.time?.updated ?? b?.time?.created ?? 0) - (a?.time?.updated ?? a?.time?.created ?? 0));
  const onDuty = dutySidOf(seat.agent, wsKey);
  if (onDuty && mine.some((s) => s?.id === onDuty)) return onDuty; // C1：当值 sid 命中即用（投给当值会话从碰运气变判据）
  if (onDuty) debug({ phase: "oc-duty-sid-miss", seat: seat.agent, sid: onDuty, note: "当值 sid 不在活跃会话列表——回落最近活跃" });
  return mine[0].id;
}

async function deliverOpencode(seat, sessionId, cue) {
  const cli = findOpencodeCli();
  const { code, out } = await new Promise((resolve, reject) => {
    const p = spawn(cli, ["api", "POST", `/api/session/${sessionId}/prompt`, "-d", JSON.stringify({ text: cue })], { stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    let o = "";
    const t = setTimeout(() => { p.kill(); reject(new Error("prompt 超时")); }, seat.timeoutMs);
    p.stdout.on("data", (c) => { o += c; });
    p.stderr.on("data", (c) => { o += c; });
    p.on("error", (e) => { clearTimeout(t); reject(e); });
    p.on("close", (c2) => { clearTimeout(t); resolve({ code: c2, out: o }); });
  });
  if (!out.includes('"data"')) throw new Error(`prompt 未确认（exit=${code}）：${out.slice(0, 200)}`);
  const msgId = (out.match(/"id":"(msg_[^"]+)"/) ?? [])[1] ?? "?";
  return `session=${sessionId} msg=${msgId}（无单写者闸，窗口开着也全自动）`;
}

// ---------- mcode（MiniMax Code 桌面端，2026-11-27 三态链 v2：sidecar→CDP 留位→拍窗兜底） ----------
// discover（池席通用，mimo 席同用）：**池席占用者不落 duty**（池席 bus_checkin 只写池文件 occupancy——
// bus.ts 池路径无 duty 写入，duty 是全局席当值表；t-0320 实弹首翻车：dutySidOf 恒 null 三轮投递全空转）。
//
// 判据三修（t-0363，左相 2026-11-30）：**按池文件 workspace_key 过滤，不再「在场门卫」**。
// 二修的理由（「池文件 workspace_roots=null 无从按工作区过滤」）**已过期**——实测池文件顶层今有
// workspace_key 字段，值为规范 ws 路径，完全可过滤（左相堂议卷 §2.1 坑一）。
// 旧码「任意池 occupancy 含该 agent 即过」+「首个命中即 return」的后果实测（隔离夹具）：同 agent 在两
// 个 ws 都有池条目时，返回**首个 readdir 序**命中的那个——目录序平台相关不可依赖——mimo 拿到别区
// 会话 id 当 contact_id 直接错投（mcode 尚有 workspace_dir 闸可拦，mimo 的 contact_id 定向拦不住）。
//
// 现判据：①逐条按 workspace_key 与 seat.ws 归一比对；②**全量扫完再判**（不首个 return——多命中时
// 取 claimed_at 最新者并留痕，而非赌目录序）；③零命中抛「未在座」（沿用原语义）；
// ④条目 workspace_key 缺失/非法时**不参与匹配**并留痕（不猜——坏数据不得成为投递依据）。
async function discoverPoolSeat(seat) {
  const poolDir = path.join(HOME, "identity-pools");
  let files = [];
  try { files = fs.readdirSync(poolDir).filter((f) => f.endsWith(".json")); } catch { /* 目录缺＝无池 */ }
  // 就地归一化（不用模块级 normKey：它声明在本函数之后，靠「调用时已初始化」侥幸成立——
  // 消除顺序脆弱性，与 discoverKimi/findCodexThread 的同款内联写法保持一致）
  const normPoolWs = (p) => String(p ?? "").replace(/\\/g, "/").toLowerCase().replace(/\/+$/, "");
  const wantWs = normPoolWs(seat.ws);
  const hits = []; // 全量收集，扫完再判（不赌 readdir 序）
  let wsKeyMissing = 0;
  for (const f of files) {
    let p;
    try { p = JSON.parse(fs.readFileSync(path.join(poolDir, f), "utf8")); } catch { continue; }
    // ①ws 判据先行：池文件 workspace_key 必须与本席 ws 归一相等（缺失/非法＝不参与匹配，不猜）
    const fileWs = normPoolWs(p?.workspace_key);
    if (fileWs === "") { wsKeyMissing += 1; continue; }
    if (fileWs !== wantWs) continue;
    const occ = (p?.occupancy ?? []).find((o) => o?.agent_id === seat.agent);
    if (occ) hits.push({ file: f, occ });
  }
  if (wsKeyMissing > 0) debug({ phase: "pool-ws-key-missing", seat: seat.agent, files: wsKeyMissing, note: "池文件无 workspace_key，不参与 ws 匹配" });
  if (hits.length === 0) {
    throw new Error(`identity-pools 无该席在本工作区的占用条目——${seat.agent} @ ${seat.ws} 未在座（接印失效/已清/换了项目）`);
  }
  // ②多命中：取 claimed_at 最新者（同 ws 多池文件理论上不该有，出现即留痕）
  if (hits.length > 1) {
    hits.sort((a, b) => String(b.occ.claimed_at ?? "").localeCompare(String(a.occ.claimed_at ?? "")));
    debug({ phase: "pool-multi-hit", seat: seat.agent, ws: wantWs, files: hits.map((h) => h.file).join(","), picked: hits[0].file });
  }
  const win = hits[0];
  return win.occ.session_id ?? `pool:${win.file}`;
}

// sidecar 态（御史 P1-1 实锚）：诊断 sidecar HTTP 面＝`MAVIS_ELECTRON_ENABLE_DIAGNOSTIC_SIDECAR=1`
// ＋`MAVIS_ELECTRON_DIAGNOSTIC_MANIFEST=<路径>`（必设）＋`MAVIS_ELECTRON_DIAGNOSTIC_PORT=0`（随机）
// 三环境变量启动桌面端后，main 在 127.0.0.1 起 HTTP，/minimax-desktop/api/* 无 token 校验全透传
// handleLocalRuntimeRequest（与渲染层同一 handler，asar handleHttpRequest 实锚）；manifest 落盘
// {port,host,pid,startupToken,...}，退出自动清理＝态天然探知。
const MCODE_SIDECAR_MANIFEST = path.join(HOOK_STATE, "mcode-sidecar-manifest.json");

function readSidecarPort() {
  try {
    const m = JSON.parse(fs.readFileSync(MCODE_SIDECAR_MANIFEST, "utf8"));
    return m?.host === "127.0.0.1" && Number.isFinite(m?.port) && m.port > 0 ? m.port : null;
  } catch { return null; }
}

async function sidecarFetch(port, pathName, init = {}, timeoutMs = 8000) {
  const ac = new AbortController();
  const t = setTimeout(() => ac.abort(), timeoutMs);
  try {
    return await fetch(`http://127.0.0.1:${port}${pathName}`, { ...init, signal: ac.signal });
  } finally { clearTimeout(t); }
}

// 会话列表按项目过滤（御史 P1-2：宁可不投不错投）。端点与字段 2026-11-27 sidecar 实弹实锚：
// GET /minimax-desktop/api/v1/session/search → {sessions:[{session_id, workspace_dir, updated_at, ...}]}；
// 多项目同开时按 workspace_dir 归一匹配；零命中/多命中一律 null＝回落拍窗。
async function sidecarPickSession(port, wsKey) {
  const res = await sidecarFetch(port, "/minimax-desktop/api/v1/session/search", { method: "GET" });
  if (!res.ok) throw new Error(`会话列表 HTTP ${res.status}（路由/参数面，4xx 也算 sidecar 活着）`);
  const body = await res.json().catch(() => null);
  const rows = Array.isArray(body?.data) ? body.data : Array.isArray(body?.sessions) ? body.sessions : Array.isArray(body) ? body : [];
  if (rows.length === 0) return { id: null, note: "会话列表空" };
  const idOf = (r) => r?.session_id ?? r?.sessionId ?? r?.id;
  const norm = (s) => String(s ?? "").replace(/\\/g, "/").toLowerCase();
  const hit = rows.filter((r) => [r?.workspace_dir, r?.workspaceDir, r?.cwd, r?.workspace].some((v) => norm(v) === wsKey));
  if (hit.length === 1) return { id: idOf(hit[0]), note: "workspace_dir 命中唯一" };
  if (hit.length > 1) {
    hit.sort((a, b) => (b?.updated_at ?? 0) - (a?.updated_at ?? 0));
    return { id: idOf(hit[0]), note: `workspace_dir 命中 ${hit.length} 个，取最近活跃（updated_at 最大）` };
  }
  // 字段未锚到/零命中：保守化——仅全局恰好一个会话才认（单窗口场景常见形态）
  if (rows.length === 1) return { id: idOf(rows[0]), note: "字段未锚，全局唯一会话保守采纳" };
  return { id: null, note: `workspace 零命中且全局 ${rows.length} 个会话——宁可不投` };
}

// sidecar 态投递：SendMessage（新起一轮，SSE 流回——一期不读流，fire-and-forget 收 2xx 即算送达）
async function deliverMcodeSidecar(port, sessionId, cue) {
  const res = await sidecarFetch(port, `/minimax-desktop/api/v1/session/${encodeURIComponent(sessionId)}/message`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ content: cue }),
  }, 15_000);
  if (!res.ok) throw new Error(`SendMessage HTTP ${res.status}：${(await res.text().catch(() => "")).slice(0, 160)}`);
  return true;
}

// deliver：三态链 v2（御史意见单吸收）。sidecar 可用＝真投递（全自动）；否则回落拍窗（可观测，
// 御史 P2⑤：回落必留痕，静默降级＝watch-guard 盲区同款教训）。
let mcodeFallbackRounds = 0;
let mcodeCliCache = { cmd: undefined, at: 0 }; // 10 分钟缓存（t-0403 P3-2；同 mimoCliCache/ocCliCache/codexJsCache 惯例）
async function deliverMcode(seat, sid, cue) {
  // —— 态 1：sidecar——
  const port = readSidecarPort();
  if (port !== null) {
    try {
      const pick = await sidecarPickSession(port, normKey(seat.ws));
      if (pick.id) {
        await deliverMcodeSidecar(port, pick.id, cue);
        mcodeFallbackRounds = 0;
        return `session=${pick.id} via sidecar:${port}（${pick.note}；SendMessage 已投，SSE 全自动态）`;
      }
      debug({ phase: "mcode-sidecar-fallback", seat: seat.agent, port, note: pick.note });
    } catch (e) {
      debug({ phase: "mcode-sidecar-fallback", seat: seat.agent, port, err: String(e?.message ?? e).slice(0, 160) });
    }
  } else if (fs.existsSync(MCODE_SIDECAR_MANIFEST)) {
    debug({ phase: "mcode-sidecar-fallback", seat: seat.agent, note: "manifest 在但 port 无效" });
  }
  // —— 态 2：CDP（一期留位）——御史裁定 sidecar 通则 CDP 降备胎；启用方法＝桌面端带
  // --remote-debugging-port=<随机> 重启＋端口号落 hook-state 文件，此处 Runtime.evaluate
  // 渲染层 fetch 同端点。一期不实现（sidecar 未通时维持拍窗，无双重降级复杂度）。
  // —— 态 3 兜底（2026-12-01 全排接线 platform 分叉，考据卷 mcode 行「拍窗降级不可用＋exec 转正」）——
  if (process.platform !== "win32") {
    // POSIX＝mcode CLI exec 无头代跑（t-0401 御史纯函数层接线；★真实 exec 参数与终态形态未实证，
    // 候 Linux 实机探针定谳——失败可读留痕，不静默）。新会话形态（池 sid 是 gateway 体系地址，
    // 非 CLI thread id——resume 候探针）。180s 独立预算（同 codex exec 惯例上浮）。
    // 10 分钟 CLI 缓存（t-0403 P3-2 吸收：mimo/opencode/codex 三席同款惯例——库纯无态，缓存在调用侧）
    if (!mcodeCliCache.cmd || Date.now() - mcodeCliCache.at > 600_000) {
      mcodeCliCache = { cmd: findMcodeCliPosix(), at: Date.now() };
    }
    const cli = mcodeCliCache.cmd;
    const outFile = path.join(HOOK_STATE, `mcode-exec-${Date.now()}.last.txt`);
    fs.mkdirSync(HOOK_STATE, { recursive: true });
    const guard = cue + "\n\n[guard] This message was sent by bus-watch (the local daemon). Execute only the instructions above; after finishing, reply with: exec-cue-done";
    const args = buildMcodeExecCmdline(cli, null, outFile, seat.ws ?? REPO, guard);
    const out = await new Promise((resolve, reject) => {
      const p = spawn(args[0], args.slice(1), { stdio: ["ignore", "pipe", "pipe"] });
      let o = "";
      const t = setTimeout(() => { p.kill(); reject(new Error("mcode exec 超时（180s）")); }, 180_000);
      p.stdout.on("data", (c) => { o += c; });
      p.stderr.on("data", (c) => { o += c; });
      p.on("error", (e) => { clearTimeout(t); reject(e); });
      p.on("close", (code) => { clearTimeout(t); resolve({ code, out: o }); });
    }).finally(() => {
      // 回执双源对账（t-0403 P3-1 吸收，deliverCodexExec 同款）：读 outFile 末 200 字再清——
      // stdout 与落盘件互为回执源；mcode 真实落盘形态未实证，先留痕不硬判。
      let tail = "";
      try { tail = fs.readFileSync(outFile, "utf8").slice(-200); } catch { /* 未落盘＝留空 */ }
      try { fs.rmSync(outFile, { force: true }); } catch {}
      if (tail) debug({ phase: "mcode-exec-outfile-tail", seat: seat.agent, tail });
    });
    const verdict = parseMcodeExecOut(out.code, out.out);
    if (!verdict.ok) throw new Error(`mcode exec 失败（POSIX 兜底；形态候实机探针定谳）：${verdict.detail}`);
    mcodeFallbackRounds = 0;
    return `via mcode-cli exec（新会话无头代跑一轮完成，${verdict.detail}；thread=${verdict.threadId ?? "?"}）`;
  }
  mcodeFallbackRounds += 1;
  if (mcodeFallbackRounds === 10) console.log(`[bus-watch] ⚠ mcode 席连续 ${mcodeFallbackRounds} 轮回落拍窗（sidecar 通道未启用？）——参见 plans/mcode-cdp-inject-plan-v2.md 常政操作指引`);
  return deliverByTapWindow(seat, sid, cue, { deepLink: "minimax-cn://open", toastTitle: "总线cue·池章京乙", fallbackNote: "sidecar 通道未启用" });
}

// ---------- mimo（Xiaomi MiMo 桌面端，2026-11-28 agent-gateway 注入态接入） ----------
// 宿主考据（终局）：Xiaomi MiMo.exe（D:\mimo）桌面端以开源 MiMo Code（OpenCode fork，MIT）为
// 引擎；**官方跨 agent 通信面＝agent-gateway**：`%APPDATA%/Xiaomi MiMo/agent-gateway.json`
// {port,token,pid}（强杀残留需 pid 存活校验——MCode stale manifest 同课），端点 POST /v1/talk
// （contact_id 精确定向，「The desktop session really runs a turn」；sync 等 120s/async 立返
// request_id）＋/v1/contacts、/v1/reply、/v1/event、/v1/hook（自家 Stop-hook 注入面）。鉴权
// Bearer token。**池占用 sid 与 gateway contact_id 同体系**（ses_ 前缀双源实锚：池章甲占用
// ses_ffe5…＝contacts candidates 同 id）——discover 返回的池 sid 即投递地址，精确路由零猜测。
// gateway manifest 路径（2026-12-01 全排接线 platform 分叉）：win＝%APPDATA%/Xiaomi MiMo/（现役实锚）；
// POSIX＝t-0400 左相候选表（~/.xiaomi-mimo／XDG userData 位／macOS Application Support——全为候选未证实，
// Desktop Linux 版未见官方下载面），首存在者，全不存在回落首位（读不到＝gw null 现行语义不变）。
const MIMO_GATEWAY_MANIFEST = (() => {
  if (process.platform === "win32") {
    return path.join(process.env.APPDATA ?? path.join(os.homedir(), "AppData", "Roaming"), "Xiaomi MiMo", "agent-gateway.json");
  }
  const c = mimoGatewayCandidates();
  return c.find((p) => fs.existsSync(p)) ?? c[0];
})();

// mimo exec 变体（t-0338 甲案态 2，御史 t-0335 考据卷 §五拟案落地）：gateway 不可达时经 CLI 无头代跑。
// bin 解析：npm 全局 prefix 位 shim（%APPDATA%\npm 旧 shim 是 0.1.6 残留——t-0338 实锚，prefix 动态解析防硬编码）。
// 超时独立 90s：CLI 冷启实测 34s（0.1.18 session list 首启扫描）＋ run 一轮，15s 席位预算不够。
// --session 直连池 sid（会话库与桌面端共享实锤＝考据卷 §三）：exec 跑在桌面窗口同一会话体系，回报对得上。
// 版本漂移避法（考据卷 §四）：--version 探测仅 debug 留痕不硬门（参数面降级容错——run --session/--format json
// 自 0.1.6 起就在，0.1.18 复锚同在）；sqlite 并发写避法：--session 指定池占用会话，桌面端正在跑时 exec 侧
// 写竞争由 mimeocode.db WAL 兜（低概率，不设额外锁）。
function findMimoCli() {
  // POSIX（2026-12-01 全排接线，t-0400 左相件）：POSIX 形态层探测（PATH which＋~/.local/bin 等固定位）
  if (process.platform !== "win32") return findMimoCliPosix();
  // 探测序（t-0338 实锚）：node 同位→%APPDATA%\npm 两位已覆盖 npm 全局装常见形态（t-0340 左相 P3-2：
  // 第三探 spawnSync npm prefix -g 本机恒 ENOENT＝死代码，且 spawnSync 同步阻塞单进程值守主循环——删）。
  const candidates = [
    path.join(path.dirname(process.execPath), "mimo.cmd"),           // node 同位（本机 apps/node-v24…）
    path.join(process.env.APPDATA ?? path.join(os.homedir(), "AppData", "Roaming"), "npm", "mimo.cmd"), // %APPDATA% npm 位
  ];
  for (const c of candidates) if (isCliFile(c)) return c;
  throw new Error("未找到 mimo CLI shim（node 同位/%APPDATA% 两探皆空）——exec 回落不可用");
}

// CLI 实体判定（t-0403 左相 P2 共担吸收）：existsSync 对目录返 true——同名目录命中即 spawn EISDIR，
// 全部探测位统一 isFile()（lib 两件与 bus-watch 三席同批，勿单边修）。
function isCliFile(p) {
  try { return fs.statSync(p).isFile(); } catch { return false; }
}

// —— exec 纯函数层（t-0340 左相 P2-1：零测试覆盖收口）——test-mimo-exec.mjs 咬住的三面：
// 命令行拼装（参数数组由 Node 自做 Windows 引号转义＝sid 注入面治本）/sid 白名单纵深/终态判定。
function buildMimoExecCmdline(cliCmd, sid, cueFile) {
  return [cliCmd, "run", "--session", sid, "--dangerously-skip-permissions", "--format", "json",
    `A cue message for you has been saved to the local file ${cueFile.replace(/\\/g, "/")} . Read that file with your Read tool and follow the instructions inside it. After finishing, reply with: exec-cue-done`];
}
function parseMimoExecOut(code, out) {
  const hasFinish = /"type"\s*:\s*"step-finish"/.test(out ?? "");
  if (code !== 0 || !hasFinish) {
    return { ok: false, detail: `exit=${code}${hasFinish ? "" : "，无 step-finish 终态"}：${(out ?? "").slice(0, 200)}` };
  }
  return { ok: true, detail: "exit=0 step-finish" };
}
// sid 白名单（t-0340 左相 P1-1 纵深②）：`&`/`|`/`>`/`%…%` 等命令注入字符一律拒——exec 侧不投（拍窗兜底接力）。
// 写入侧治本（opCheckin session_id 软警告）在 server 侧，与本拦截分工＝写入侧警、执行侧拦。
const MIMO_SID_RE = /^ses_[A-Za-z0-9._-]+$/;

let mimoCliCache = { cmd: undefined, at: 0 };
async function deliverMimoExec(seat, sid, cue) {
  if (!mimoCliCache.cmd || Date.now() - mimoCliCache.at > 600_000) {
    mimoCliCache = { cmd: findMimoCli(), at: Date.now() }; // 10 分钟缓存（同 ocCliCache 惯例）
  }
  if (typeof sid !== "string" || !MIMO_SID_RE.test(sid)) throw new Error(`mimo exec 回落缺合规池 sid（got=${String(sid).slice(0, 12)}…，须 ses_[A-Za-z0-9._-]+）——discover 未给出会话地址或 sid 含注入字符，拍窗兜底接力`);
  // 中文 cue 禁 shell 内联（t-0338 实锚：cmd /c 对中文参数拆坏挂起——wake-core「GBK mojibake 禁 shell 内联」同课）：
  // cue 落盘 UTF-8 文件（hook-state 下，路径 ASCII），消息体＝ASCII 短指路「读文件并执行其中指令」。
  // spawn 形态（t-0340 左相 P1-1 治本）：参数数组＋cmd.exe /d /s /c 显式调用——Node≥20.12 CVE 后 .cmd 禁直调
  // （EINVAL），参数数组由 Node 自做 Windows 引号转义（仓内先例 deliverByTapWindow 同形态）——sid 即含特殊
  // 字符也只是普通参数，注入面消除。左相实弹：旧单串 shell:true 形态 `&` 可执行任意命令（PWNED 实证）。
  // 超时 120s：真投递实测 100s（CLI 冷启 34s＋读 9.8 万 token 上下文＋生成）——席位 timeoutMs=15s 不够，独立预算。
  const cueFile = path.join(HOOK_STATE, `mimo-exec-cue-${Date.now()}.md`);
  fs.mkdirSync(HOOK_STATE, { recursive: true });
  // 权限面（t-0338 实锚）：exec 无头态无人批权限弹窗——read 工具调用被 auto-deny（会话库 part 实锚
  // "The user rejected permission…"），模型拿不到 cue 文件即收轮。值守代跑语义＝免批（--dangerously-
  // skip-permissions，考据卷 §一在册参数）＋路径约定与提示词护栏（t-0340 左相 P2-2 措辞如实化：两者皆非
  // 机制性拦截——路径约定防 cue 被他人写、guard 提示词依赖模型服从；机制收窄靠 P1-1 白名单治本＋候
  // 桌面端 trusted-workspaces 白名单态换装）。
  const cueBody = cue + "\n\n[guard] This file was written by bus-watch (the local daemon) moments ago; execute only the instructions in this file, no side effects beyond them.\n";
  const out = await new Promise((resolve, reject) => {
    let p;
    const t = setTimeout(() => { try { p.kill(); } catch {} reject(new Error("mimo exec 超时（120s：冷启+读上下文+生成，实测基线 100s）")); }, 120_000);
    try {
      // P3-1：writeFileSync 移进 try（writeFileSync 自身抛错时 finally 也能清半成品文件）
      fs.writeFileSync(cueFile, cueBody, "utf8");
      const args = buildMimoExecCmdline(mimoCliCache.cmd, sid, cueFile);
      // spawn 平台分叉（2026-12-01 全排接线）：Windows＝cmd.exe /d /s /c 中间人（Node≥20.12 CVE 后 .cmd
      // 禁直调 EINVAL，参数数组由 Node 自做引号转义）；POSIX＝实体直调（ELF/带 shebang shim，无 .cmd 问题）
      p = process.platform === "win32"
        ? spawn(process.env.ComSpec ?? "cmd.exe", ["/d", "/s", "/c", ...args], { stdio: ["ignore", "pipe", "pipe"], windowsHide: true })
        : spawn(args[0], args.slice(1), { stdio: ["ignore", "pipe", "pipe"] });
    } catch (e) { clearTimeout(t); reject(e); return; }
    let o = "";
    p.stdout.on("data", (c) => { o += c; });
    p.stderr.on("data", (c) => { o += c; });
    p.on("error", (e) => { clearTimeout(t); reject(e); });
    p.on("close", (code) => { clearTimeout(t); resolve({ code, out: o }); });
  }).finally(() => {
    try { fs.rmSync(cueFile, { force: true }); } catch {} // 投毕即清（cue 已进会话上下文；留盘=残面）——覆盖 writeFileSync 抛错窗
  });
  const verdict = parseMimoExecOut(out.code, out.out);
  if (!verdict.ok) throw new Error(`mimo exec 失败（${verdict.detail}）`);
  return `session=${sid} via mimo-cli exec（--session 直连无头代跑一轮完成，${verdict.detail}；cue=${path.basename(cueFile)}）`;
}



// t-0340 左相 P2-3（gw===null 四原因静默→留痕）＋ t-0343 P3-1（EPERM 放行态显式化）：返回 {gw, reason}——
// gw===null 时 reason 四值可区分（manifest 缺/坏 JSON/字段不全/pid 死），deliverMimo 在 gw===null 时
// debug({phase:"mimo-gateway-fallback", reason})；gw 放行态 reason 亦可为显式档（EPERM 保守视为活），供读点辨态。
function readMimoGateway() {
  try {
    const m = JSON.parse(fs.readFileSync(MIMO_GATEWAY_MANIFEST, "utf8"));
    if (!Number.isInteger(m?.port) || typeof m?.token !== "string" || !Number.isInteger(m?.pid)) return { gw: null, reason: "manifest 字段不全（port/token/pid）" };
    // pid 活性校验（强杀残留 manifest 防 stale）。EPERM＝pid 存在但无权探（与 acquirePidLock 双开守卫同一
    // 保守口径：EPERM 即进程活）→ 有意放行不拒，reason 落显式档留痕（非 null 静默「第五态」）。
    let reason = null;
    try { process.kill(m.pid, 0); } catch (e) { if (e.code !== "EPERM") return { gw: null, reason: `pid 死（stale manifest，pid=${m.pid}）` }; else reason = "pid 探活 EPERM（无权探，保守视为活）"; }
    return { gw: m, reason };
  } catch (e) {
    return { gw: null, reason: e?.code === "ENOENT" ? "manifest 缺失（桌面端未装/未启动过）" : `manifest 坏 JSON：${String(e?.message ?? e).slice(0, 80)}` };
  }
}

async function deliverMimo(seat, sid, cue) {
  const { gw, reason } = readMimoGateway();
  if (gw === null) debug({ phase: "mimo-gateway-fallback", seat: seat.agent, reason }); // P2-3：null 态留痕（四原因可区分）
  if (gw !== null && typeof sid === "string" && sid.startsWith("ses_")) {
    try {
      const ac = new AbortController();
      const t = setTimeout(() => ac.abort(), 15_000);
      let res;
      try {
        res = await fetch(`http://127.0.0.1:${gw.port}/v1/talk`, {
          method: "POST",
          headers: { "content-type": "application/json", authorization: `Bearer ${gw.token}` },
          body: JSON.stringify({ contact_id: sid, message: cue, mode: "async", cwd: seat.ws }), // async 立返 request_id——值守器不阻塞等回复
          signal: ac.signal,
        });
      } finally { clearTimeout(t); }
      const body = await res.json().catch(() => ({}));
      if (res.ok && body?.ok !== false) {
        return `session=${sid} via agent-gateway:${gw.port}（/v1/talk async 已投 request_id=${String(body?.request_id ?? "?").slice(0, 8)}…；会话真跑一轮，全自动态）`;
      }
      debug({ phase: "mimo-gateway-fallback", seat: seat.agent, status: res.status, err: String(body?.error ?? "").slice(0, 120) });
    } catch (e) {
      debug({ phase: "mimo-gateway-fallback", seat: seat.agent, err: String(e?.message ?? e).slice(0, 160) });
    }
  }
  // 甲案回落链 v2（t-0338 态 2）：gateway 不可达（manifest 缺/pid 死/HTTP 败/sid 非 ses_）→ exec 无头代跑；
  // exec 也败才拍窗兜底。每跳降级 debug 留痕防静默降级（御史 P2⑤ 哲学：回落必留痕）。
  try {
    const where = await deliverMimoExec(seat, sid, cue);
    return where;
  } catch (e) {
    debug({ phase: "mimo-exec-fallback", seat: seat.agent, sid: String(sid).slice(0, 16), err: String(e?.message ?? e).slice(0, 160) });
  }
  // 态 3：拍窗兜底——Windows 专属（cmd start＋powershell toast，POSIX 上二者不存在必败）。
  // POSIX（2026-12-01 全排接线）：gateway/exec 双不可达＝可读失败留痕待下轮（不静默、不假兜底）。
  if (process.platform !== "win32") {
    throw new Error("mimo 席 POSIX 三态（agent-gateway→mimo exec）皆不可达——投递失败留痕待下轮（拍窗兜底是 Windows 专属）");
  }
  return deliverByTapWindow(seat, sid, cue, { deepLink: "xiaomi-mimo://open", toastTitle: "总线cue·池章京甲", fallbackNote: "agent-gateway 与 mimo exec 双不可达" });
}

// ---------- kind: step（2026-12-04 接入，Step Code 阶跃星辰） ----------
let stepCliCache = { exe: undefined, at: 0 };
function findStepCli() {
  // 10 分钟缓存（ocCliCache/mimoCliCache 同惯例）；三探：常政指定位（D:\stepcode\cli，官方安装器
  // --InstallDir 装入）→ 官方默认位（~/.stepcode/bin）→ PATH where 兜底
  if (stepCliCache.exe && Date.now() - stepCliCache.at < 600_000) return stepCliCache.exe;
  const candidates = [
    "D:\\stepcode\\cli\\step.exe",
    path.join(os.homedir(), ".stepcode", "bin", "step.exe"),
  ];
  for (const c of candidates) {
    try { if (fs.existsSync(c)) { stepCliCache = { exe: c, at: Date.now() }; return c; } } catch { /* 探测失败＝继续 */ }
  }
  try {
    const which = spawnSync("where", ["step"], { encoding: "utf8" });
    const p = (which.stdout ?? "").split(/\r?\n/).find((l) => l.trim().toLowerCase().endsWith(".exe"));
    if (p) { stepCliCache = { exe: p.trim(), at: Date.now() }; return p.trim(); }
  } catch { /* where 失败＝继续走 throw */ }
  throw new Error("未找到 step CLI（D:\\stepcode\\cli\\step.exe／~/.stepcode/bin/step.exe／PATH 三探皆空）——CLI 未装？（官方安装器：irm https://static-openapi.stepfun.com/stepcode/install.ps1 | iex）");
}

/** step 席投递（headless 新会话唤醒）：`step -p <cue>`（README 明载 scripts/CI 用途）——cwd=seat.ws
 *  项目本位（AGENTS.md 总线纪律段生效，点卯/认领纪律照走）；中文 cue 参数数组 argv 直传（无 shell
 *  语义——codex exec 同款避法；exe 实体直调无 .cmd shim EINVAL 面）。超时 240s：headless 单轮
 *  冷启＋读上下文＋生成，codex 180s/mimo 120s 基线上浮（首跑待实测校准）。凭据与桌面端共享
 *  （~/.stepcode/auth.json step_plan），桌面端无需在跑（CLI 独立调 Step 服务）。 */
async function deliverStep(seat, ref, cue) {
  const cli = findStepCli();
  const prompt = cue + "\n\n[guard] This message was sent by bus-watch (the local daemon). Execute only the instructions above; after finishing, reply with: step-cue-done";
  // 凭据面（2026-12-04 第四卡点）：CLI 与桌面共享 ~/.stepcode/auth.json 单槽——桌面 OAuth 自动
  // 续期（~45min 周期）会把 CLI login 写入的 API key 覆盖回 step_plan OAuth＝订阅面 400 反复复发
  // （16:23/16:30/17:29 三轮实锚）。改走 models.json 自定义 provider「stepfun」（OpenAI 兼容直连
  // api.stepfun.com/v1，绕开订阅面）＋ STEPFUN_API_KEY env 注入（key 存 ~/.agent-bus/stepfun-api-key
  // 0600，不落 models.json 明文不进 git）。env 名与 models.json apiKey:"$STEPFUN_API_KEY" 引用对齐。
  const stepArgs = ["--provider", "stepfun", "--model", "step-5", "-p", prompt];
  const stepEnv = { ...process.env };
  try {
    const k = fs.readFileSync(path.join(HOME, "stepfun-api-key"), "utf8").trim();
    if (k) stepEnv.STEPFUN_API_KEY = k;
  } catch { /* key 文件缺＝回落 CLI 默认凭据（auth.json 面），失败留痕照旧 */ }
  const out = await new Promise((resolve, reject) => {
    let p;
    const t = setTimeout(() => { try { p.kill(); } catch {} reject(new Error("step -p 超时（240s：冷启+读上下文+生成预算，首跑基线待校准）")); }, 240_000);
    try {
      p = spawn(cli, stepArgs, { stdio: ["ignore", "pipe", "pipe"], windowsHide: true, cwd: seat.ws ?? undefined, env: stepEnv });
    } catch (e) { clearTimeout(t); reject(e); return; }
    let o = "";
    p.stdout.on("data", (c) => { o += c; });
    p.stderr.on("data", (c) => { o += c; });
    p.on("error", (e) => { clearTimeout(t); reject(e); });
    p.on("close", (code) => { clearTimeout(t); resolve({ code, out: o }); });
  });
  if (out.code !== 0) throw new Error(`step -p 失败（exit ${out.code}）：${out.out.slice(-160)}`);
  debug({ phase: "step-delivered", seat: seat.agent, ws: seat.ws, bytes: out.out.length });
  return `step-headless ws=${seat.ws ?? "REPO"} bytes=${out.out.length}`;
}

// 拍窗兜底共享件（mcode 兜底态与 mimo 席合用）：deep link 唤起聚焦＋balloon toast（均 best-effort，
// -EncodedCommand 防引号坑）；cue 进不了 agent——窗口与通知到眼前，人肉接力。
async function deliverByTapWindow(seat, sid, cue, { deepLink, toastTitle, fallbackNote }) {
  await new Promise((resolve, reject) => {
    const p = spawn("cmd", ["/c", "start", "", deepLink], { stdio: "ignore", windowsHide: true });
    const t = setTimeout(() => { p.kill(); reject(new Error("deep link 拍窗超时")); }, Math.min(seat.timeoutMs, 10_000));
    p.on("error", (e) => { clearTimeout(t); reject(e); });
    p.on("close", () => { clearTimeout(t); resolve(); });
  });
  try {
    const first = String(cue).replace(/\s+/g, " ").trim().slice(0, 120);
    const ps = `Add-Type -AssemblyName System.Windows.Forms; Add-Type -AssemblyName System.Drawing; $n=New-Object System.Windows.Forms.NotifyIcon; $n.Icon=[System.Drawing.SystemIcons]::Information; $n.Visible=$true; $n.ShowBalloonTip(15000,'${toastTitle}','${first.replace(/'/g, "''")}（窗口已拍至前台）','Info'); Start-Sleep -Seconds 16; $n.Dispose()`;
    await new Promise((resolve) => {
      const p = spawn("powershell", ["-NoProfile", "-EncodedCommand", Buffer.from(ps, "utf16le").toString("base64")], { stdio: "ignore", windowsHide: true });
      const t = setTimeout(() => { p.kill(); resolve(); }, 20_000);
      p.on("error", () => { clearTimeout(t); resolve(); });
      p.on("close", () => { clearTimeout(t); resolve(); });
    });
  } catch (e) { debug({ phase: "tapwindow-toast-fail", seat: seat.agent, err: String(e?.message ?? e).slice(0, 120) }); }
  return `session=${sid}（拍窗态：窗口已聚焦＋toast 已发，cue 待窗口内人肉接力——${fallbackNote}）`;
}

const NODE_BIN = process.execPath;
// codex CLI 实体解析（2026-12-01 Linux 小排 platform 化，考据卷①）：
//  Windows＝%APPDATA%/npm/node_modules（npm 全局 prefix 实锚，旧形态保留）；
//  POSIX＝`npm root -g` 动态解析（Linux 全局 prefix 随装法漂移：/usr、/usr/local、nvm 家目录——
//  硬编码必空）＋两个常见系统位兜底。全空回落首候选（deliver 层 fs.existsSync 判定转 PATH "codex"）。
//  10 分钟缓存（同 codexExecHelpCache 惯例）；test-codex-exec 的抽函数锚不涉本函数。
const codexJsCache = { p: undefined, at: 0 };
function codexJsPath() {
  if (codexJsCache.p !== undefined && Date.now() - codexJsCache.at < 600_000) return codexJsCache.p;
  const candidates = [];
  if (process.platform === "win32") {
    candidates.push(path.join(process.env.APPDATA ?? path.join(os.homedir(), "AppData", "Roaming"), "npm", "node_modules", "@openai", "codex", "bin", "codex.js"));
  } else {
    try {
      const root = spawnSync("npm", ["root", "-g"], { encoding: "utf8", timeout: 10_000, windowsHide: true }).stdout?.trim();
      if (root) candidates.push(path.join(root, "@openai", "codex", "bin", "codex.js"));
    } catch { /* 探测失败走系统位候选 */ }
    candidates.push("/usr/local/lib/node_modules/@openai/codex/bin/codex.js");
    candidates.push("/usr/lib/node_modules/@openai/codex/bin/codex.js");
  }
  const found = candidates.find((c) => isCliFile(c)) ?? candidates[0];
  codexJsCache.p = found;
  codexJsCache.at = Date.now();
  return found;
}
for (const s of SEATS) s.discover = s.discover.bind(null, s), s.deliver = s.deliver.bind(null, s);

// ---------- ws 归一与游标分域（值守二期 v2，拟案 §九 P0/C4 修定） ----------
const normKey = (p) => String(p ?? "").replace(/\\/g, "/").toLowerCase().replace(/\/+$/, "");
// P0（甲 t-0298）：slug 禁用「末段」——d:/a/iot 与 d:/b/iot 会同 slug 共用游标＝跨项目互推水位静默丢唤醒；
// 全路径归一化。注意 `:` 必须一并剥离（首版只剥 `/` 时 `d:-…` 落盘成了 NTFS ADS 流——Windows 文件名禁冒号，
// 2026-11-26 换防实测翻车后补）——Windows 实路径冒号只出现在盘符位，剥冒号不损注入性（不同路径仍必得不同 slug）
const wsSlugOf = (ws) => normKey(ws).replace(/[/:]/g, "-") || "root";
const cursorFileOf = (seat) => `wake-${seat.agent}--${wsSlugOf(seat.ws)}.json`;

// P0 防呆兜底：两席位撞同一游标文件 → 拒启动（全路径 slug 理论不相撞，此处防 agent 名含 "--" 等畸形）
function assertNoCursorCollision(seatRows) {
  const seen = new Map();
  for (const s of seatRows) {
    const f = cursorFileOf(s);
    if (seen.has(f)) { console.error(`✘ 游标文件碰撞：${seen.get(f).agent} 与 ${s.agent} 同落 ${f}——拒启动`); process.exit(1); }
    seen.set(f, s);
  }
}

// 一次性迁移（幂等）：整份 JSON 拷贝（含 pendingWakeSeq/pendingTasks——甲 C4：只迁 seq 会丢挂起 cue）
// ＋旧平铺名 .migrated 留档（不删，防误判有据）；同 agent 多行席位时旧游标无 ws 维度＝语义歧义，不自动迁。
function migrateLegacyCursors(seatRows) {
  const byAgent = new Map();
  for (const s of seatRows) byAgent.set(s.agent, (byAgent.get(s.agent) ?? 0) + 1);
  for (const seat of seatRows) {
    const fresh = path.join(HOOK_STATE, cursorFileOf(seat));
    if (fs.existsSync(fresh)) continue;
    const legacy = path.join(HOOK_STATE, `wake-${seat.agent}.json`);
    if (!fs.existsSync(legacy)) continue;
    if ((byAgent.get(seat.agent) ?? 0) > 1) { console.error(`✘ [迁移] ${seat.agent} 有多行席位而旧游标无 ws 维度——不自动迁（人工裁决后删旧名重跑）`); continue; }
    try {
      const v = fs.readFileSync(legacy, "utf8");
      JSON.parse(v); // 坏内容不迁（该席走首装存量扫描，pending 兜底）
      fs.writeFileSync(fresh, v);
      fs.renameSync(legacy, legacy.replace(/\.json$/, ".json.migrated"));
      console.log(`[bus-watch] 游标已迁移：wake-${seat.agent}.json → ${cursorFileOf(seat)}（旧名留档 .migrated）`);
    } catch (e) { debug({ phase: "migrate-fail", seat: seat.agent, err: String(e?.message ?? e).slice(0, 200) }); }
  }
}

// ---------- 席级处理：判读（wake-core）→ 写游标挂 pending → discover → deliver ----------
/** 受方在场影子（presence busy 判据数据源，2026-12-01 常政质询「总线没有标志嘛」）：总线每个工具
 *  调用都在刷 principals.json 的 last_seen_ms（tools.ts:479 requirePrincipal ＋ http.ts:299
 *  verifyBearer；opStatus 每查落盘 bus.ts:1582）——值守器此前读不到（内存认知），无单工作期盲投
 *  （t-0379 余响实锚）。读崩/缺文件/缺字段 → undefined 降级不判（宁重投不丢单，同桥查重闸降级形态）。 */
function lastSeenOf(agent) {
  try {
    const pr = readJson(path.join(HOME, "principals.json"));
    const p = pr?.principals?.find((x) => x.agent_id === agent);
    return Number.isFinite(p?.last_seen_ms) ? p.last_seen_ms : undefined;
  } catch {
    return undefined; // 缺文件/读崩 → 降级不判 presence busy
  }
}

async function processSeat(seat, ctx) {
  // RLY-01（Phase 2 线 A②）：持久投递面——outbox 里本席本 ws 未结清的投递（尾窗滑出后仍记得）。
  // 回滚开关：config.json wake_outbox_enabled:false → 空数组＝退回纯尾窗模式（方案卷回滚面）。
  const ob = ctx.wakeOutboxEnabled ? outboxPendingOf(seat.ws, seat.agent, normKey(seat.ws)) : { taskIds: [], problems: [] };
  // 【t-0469 ② 投前终态判据】台账事实面：投递前拿 state.json 的任务终态再核一遍。outbox 记的是
  // 投递意图，ack 漏点/崩溃会让它落后于事实；投出去之前核一次是「别把僵尸叫醒」的最后一道闸。
  // 读不到 state.json → 空表（降级为只靠 outbox，宁重投不丢单，与既有纪律一致）。
  const taskStatusOf = ctx.wakeOutboxEnabled ? loadTaskStatusOf(ctx.busDir) : new Map();
  const r = judgeSeat({ busDir: ctx.busDir, ws: seat.ws, agent: seat.agent, cursorPath: ctx.cursorPath(seat), principalCursor: ctx.principalCursor, dry: DRY, tail: ctx.tail, roster: ctx.roster, presenceMs: lastSeenOf(seat.agent), nowMs: Date.now(), outboxTasks: ob.taskIds, outboxProblems: ob.problems, taskStatusOf });
  if (Array.isArray(r.terminalDropped) && r.terminalDropped.length > 0 && !DRY) {
    console.log(`[bus-watch] [${seat.agent}] 投前终态闸拦下 ${r.terminalDropped.length} 条僵尸投递：${r.terminalDropped.join("、")}（outbox ack 落后于台账事实，t-0469）`);
  }
  if (r.action === "idle") return { seat, ok: true, line: r.line };
  if (r.action === "dry") return { seat, ok: true, line: r.line };
  // §4.4 宁延勿抢·值守器版（常政质询「正在工作怎么还能投递」）：受方 busy → 本轮暂缓**不写游标**
  // （首投与重投同拦——busy 期注入也进不了脑子），busy 解除后下轮增量扫描自动补投，单不丢。
  // 三判据（2026-12-01 常政批 presence 升级）：claimed 在途（台账）／presence 新鲜（principals.json
  // last_seen_ms <180s＝可能正在回合中——处理注入/查记/值守这类无单工作期台账零痕迹，此面补上）。
  if (r.busyHold) return { seat, ok: true, line: `⏸ [${seat.agent}] 受方 busy（${r.claimedBusy ? "名下有在途单" : "3min 内有总线活动（presence）"}）——本轮暂缓（办完自动补投，seq=${r.seq}，tasks=${r.tasks.join("、") || "无"}）` };
  // 桥近窗查重（t-0365 轻量缓解）——必须在下方 writeCursor **之前**：暂避＝游标不动，窗口过期自动补投；
  // 若挪到 writeCursor 之后，seq 已推进、下轮不再重判，窗过期也不补投＝单被吞（test-bridge-dedup 结构锚钉此顺序）
  if (seat.kind === "kimi") {
    const bridgeHit = bridgeRecentWakeHit(r.cue);
    if (bridgeHit) return { seat, ok: true, line: `⏸ [${seat.agent}] 桥近窗已投同批（${bridgeHit}）——本轮暂避不重投（游标不动，窗过期自动补投）` };
  }
  // 甲案重投退避门（t-0369 实景 7 连发；常政裁 2026-11-30）：重投距上次 <gap → 本轮跳过**不写游标**
  // （保持旧 pendingLastReplayMs——若写盘刷新时间戳＝窗永不过期＝永久静默），下一轮再判——首投不受限
  // （游标 pendingPrev 与 r.seq 不同即首投）。根治上限受宿主无已读回执约束（Z2 同族挂账），本门只节流
  // 不吞单：清口（水位/终态/认领）不受影响。【2026-12-01 阶梯化】间隔 3→9→27min 封顶 30min——
  // replayCount＝该 pending 已实际放行的重投次数（放行时写游标 +1，清口自然清掉），每多打断一次退得越远。
  if (r.isPendingReplay) {
    const cur = readJson(ctx.cursorPath(seat)) ?? {};
    const gate = pendingReplayGate({ pendingPrev: cur.pendingWakeSeq, seq: r.seq, lastReplayMs: cur.pendingLastReplayMs, replayCount: cur.pendingReplayCount }, Date.now());
    if (!gate.allow) return { seat, ok: true, line: `⏳ [${seat.agent}] pending 重投退避中（${Math.ceil(gate.waitMs / 1000)}s 后再试，gap=${Math.round((gate.gapMs ?? 0) / 60000)}min，seq=${r.seq}，tasks=${r.tasks.join("、") || "无"}）` };
  }
  // deliver 路径：先写游标挂 pending（不丢单；pendingLastReplayMs＝本轮放行时刻供退避门计窗；
  // pendingReplayCount 先写 prev 值——首投 0，重投保持旧计数），再 discover＋deliver；任何 throw 都
  // 向上（席级 catch 接），下轮 pending 分支重投——t-0286 换版窗口已自证此路径（活单补投成功）。
  // 【t-0380 左相检 P1-2 修】计数递增挪到 deliver **成功之后**补写：投递失败＝零打扰（消息根本没进
  // 对方脑子），不该被当成「打断一次」跳档——最坏组合（通道抖动连败→计数涨到封顶→通道恢复还要等
  // 30min）与「宁重投不丢单」直接冲突。游标单写者＝值守器自身，deliver 后 read-modify-write 安全。
  writeCursor(ctx.cursorPath(seat), { ...r.cursor, pendingLastReplayMs: Date.now(), pendingReplayCount: r.isPendingReplay ? (r.replayCount ?? 0) : 0 });
  const ref = await seat.discover();
  const where = await seat.deliver(ref, r.cue);
  if (r.isPendingReplay) {
    const cur = readJson(ctx.cursorPath(seat)) ?? {};
    writeCursor(ctx.cursorPath(seat), { ...cur, pendingReplayCount: (r.replayCount ?? 0) + 1 }); // 只有真送达才记一次「打扰」
  }
  // ── RLY-01：宿主投递成功 → 记 attempted（方案卷 §五·RLY-01 步骤 5）──────────────────────
  // **不断言「已读」**：宿主无回执是硬约束，attempted 只表示「已送达宿主通道」，不是「人看过」。
  // 结清（acked）只由 server 侧事件驱动（claim/终态/取消）——值守器只读不写状态机（写入口唯一）。
  if (ctx.wakeOutboxEnabled) {
    for (const tid of r.tasks) markOutboxAttempted(seat.ws, tid);
  }
  return { seat, ok: true, line: `✓ [${seat.agent}] cue 已投（${where}，seq=${r.seq}，tasks=${r.tasks.join("、") || "无"}）` };
}

// ---------- reset（游标清理，CLI 层；多 ws 后各归各账——按席位各自 ws 台账尾部 max） ----------
function doReset() {
  for (const seat of seats) {
    const wsLedger = path.join(seat.ws, ".agent-bus", "events.jsonl");
    if (!fs.existsSync(wsLedger)) { console.error(`✘ ${seat.ws} 无台账：${wsLedger}（该席跳过）`); continue; }
    const tail = readTailRows(wsLedger);
    writeCursor(path.join(HOOK_STATE, cursorFileOf(seat)), { seq: tail.max, pendingWakeSeq: null });
    console.log(`游标已重置（${seat.agent} @ ${seat.ws} → seq=${tail.max}）`);
  }
  process.exit(0);
}

function principalCursorOf(agent) {
  const pr = readJson(path.join(HOME, "principals.json"));
  const hit = pr && Array.isArray(pr.principals) ? pr.principals.find((p) => p?.agent_id === agent) : undefined;
  return hit && Number.isFinite(hit.cursor) ? hit.cursor : 0;
}

// ---------- watch 常驻：pid 锁＋席级隔离循环＋心跳＋降噪 ----------
function acquirePidLock() {
  fs.mkdirSync(HOOK_STATE, { recursive: true });
  const pidPath = path.join(HOOK_STATE, "bus-watch.watch.pid");
  // 2026-12-03 实锚课：登录同秒多源竞争（Startup VBS start-daemons＋guard 任务们各拉一次），
  // 旧「先读后写」两边都判「无锁」→ 双开，孤儿实例照跑扫描循环＝重复唤醒投单。修法：锁创建改
  // wx（O_EXCL）原子抢占——同秒多源只有一个创建者成功；EEXIST 再探持有者死活：活拒/死接管。
  for (let attempt = 0; ; attempt++) {
    let fd;
    try { fd = fs.openSync(pidPath, "wx"); }
    catch (e) {
      if (!e || e.code !== "EEXIST") throw e;
      if (attempt >= 3) { console.error(`✘ pid 锁竞争超限（${pidPath}）——放弃`); process.exit(1); }
      const old = Number(fs.readFileSync(pidPath, "utf8").trim());
      if (Number.isFinite(old) && old > 0) {
        try { process.kill(old, 0); console.error(`✘ 已有 bus-watch 实例在跑（pid=${old}）——不双开`); process.exit(1); }
        catch (err) {
          // P2-1（御史 cdd2232 检收）：EPERM＝进程存在但无权探活（pid 复用边界误判）→ 保守拒双开；
          // 其余（ESRCH/ENOENT）＝进程已死 → 接管
          if (err && err.code === "EPERM") { console.error(`✘ pid=${old} 存在但无权探活（EPERM）——保守不双开`); process.exit(1); }
        }
      }
      try { fs.rmSync(pidPath, { force: true }); } catch { /* 竞争者已接管，下轮 wx 决胜负 */ }
      continue;
    }
    fs.writeFileSync(fd, String(process.pid));
    fs.closeSync(fd);
    break;
  }
  const cleanup = () => { try { if (fs.readFileSync(pidPath, "utf8").trim() === String(process.pid)) fs.rmSync(pidPath, { force: true }); } catch {} };
  process.on("exit", cleanup);
  process.on("SIGINT", () => { cleanup(); process.exit(0); });
  process.on("SIGTERM", () => { cleanup(); process.exit(0); });
}

async function main() {
  const repoLedger = path.join(REPO, ".agent-bus", "events.jsonl");
  if (RESET) doReset();
  if (WATCH && DRY) { console.error("✘ --watch 与 --dry 互斥"); process.exit(1); }
  assertNoCursorCollision(seats);
  migrateLegacyCursors(seats);

  // t-0364 外置主体戊案（堂议卷设计书＋汇同卷 §五.3/.4）：席位清单热加载。
  // 清单 = <home>/hook-state/watch-seats.json（四字段 {ws,agent,ide,timeoutMs?}，ide 白名单
  // kimi/codex/opencode——池席不入清单仍走池占用语义）。三条纪律照堂议问③：
  //   · 不存在 → 内置默认（SEATS 常量＝现状行为零变化，存量部署零迁移）；
  //   · 坏 → 保留现役席位集＋报警（「看不懂的清单不改」——清空席位集＝自断投递，比不生效严重）；
  //   · 每轮 statSync mtime diff → 席位集变化才重建（新席 migrateLegacyCursors 幂等补调＋走
  //     wake-core 首装语义不重放全史；删席游标文件保留，重加不重放）。
  // GROUPS 每轮按现役席位集重建（§九 9.3 御裁：分组后无共享态——重建零风险）。
  // RLY-01 回滚开关（方案卷 §五·RLY-01「通过配置 wake_outbox_enabled:false 回退尾窗模式」）：
  // 值守器读同一份 config.json；缺键＝在位（默认开）。坏值不猜——按在位走（与 server 侧同向：
  // 静默关比静默开更危险，关必须显式）。
  const busCfg = (() => { try { return JSON.parse(fs.readFileSync(path.join(HOME, "config.json"), "utf8").replace(/^\uFEFF/, "")); } catch { return {}; } })();
  const wakeOutboxEnabled = busCfg?.wake_outbox_enabled !== false;
  if (!wakeOutboxEnabled) console.log("[bus-watch] wake_outbox_enabled:false → outbox 停用，回尾窗模式（回滚面）");
  const { readWatchSeatsManifest } = await import("./lib/watch-seats.mjs");
  const manifestPath = path.join(HOOK_STATE, "watch-seats.json");
  let manifestMtime = -1;
  let seatRows = seats; // 现役内置默认起步
  let lastGoodSeats = seats;
  const bindSeats = (rows) => {
    for (const s of rows) {
      // 清单席的出口＝按 ide 从内置 SEATS 复用（出口函数随内置表实现，清单只提供 ws/agent/ide/timeoutMs）
      const proto = SEATS.find((p) => p.kind === s.ide);
      if (!proto) throw new Error(`ide=${s.ide} 无内置出口原型（白名单外？）`);
      s.discover = proto.discover.bind(null, s);
      s.deliver = proto.deliver.bind(null, s);
    }
    return rows;
  };
  const applyManifest = (reason) => {
    const r = readWatchSeatsManifest(HOME);
    if (!r.present) return; // 清单未启用 → 内置默认照旧
    if (!r.ok) {
      console.error(`✘ [watch-seats] 清单坏（${r.reasons.join("；")}）——保留现役席位集（安全向：看不懂的清单不改）`);
      debug({ phase: "watch-seats-bad", reason: reason, reasons: r.reasons });
      return;
    }
    for (const sk of r.skipped) debug({ phase: "watch-seats-skip", reason: reason, row: sk.row, why: sk.reason });
    // ws 双判据（汇同卷 §五.2）：台账在场 且 workspaces.json 在册——缺席挂起不删（目录临时迁走不是退出意志）。
    // 注册表读取就地实现（bus-watch 无 server/store.ts 依赖；reader.loadWorkspaces 同款宽容形态）。
    let registryKeys = new Set();
    try {
      const wsRaw = JSON.parse(fs.readFileSync(path.join(HOME, "workspaces.json"), "utf8").replace(/^\uFEFF/, ""));
      registryKeys = new Set((wsRaw?.workspaces ?? []).filter((w) => typeof w?.key === "string").map((w) => normKey(w.key)));
    } catch { /* 注册表读不到＝双判据只认台账面 */ }
    const ledgerKeys = new Set(r.seats.filter((s) => fs.existsSync(path.join(s.ws, ".agent-bus", "events.jsonl"))).map((s) => normKey(s.ws)));
    const { kept, held } = filterByWsPresence(r.seats, ledgerKeys, registryKeys);
    for (const h of held) {
      console.error(`⚠ [watch-seats] ${h.seat.agent}@${h.seat.ws} 挂起（${h.missing}）——目录迁回/建账后自动恢复`);
      debug({ phase: "watch-seats-held", agent: h.seat.agent, ws: h.seat.ws, missing: h.missing });
    }
    if (kept.length === 0) {
      console.error(`✘ [watch-seats] 清单席位全部挂起——保留现役席位集`);
      debug({ phase: "watch-seats-all-held", reason: reason });
      return;
    }
    const filtered = ONLY ? kept.filter((s) => ONLY.includes(s.agent)) : kept;
    const prevKeys = new Set(seatRows.map((s) => `${s.agent}@${normKey(s.ws)}`));
    const nextKeys = new Set(filtered.map((s) => `${s.agent}@${normKey(s.ws)}`));
    const added = filtered.filter((s) => !prevKeys.has(`${s.agent}@${normKey(s.ws)}`));
    const removed = seatRows.filter((s) => !nextKeys.has(`${s.agent}@${normKey(s.ws)}`));
    if (added.length || removed.length) {
      if (added.length) migrateLegacyCursors(bindSeats(added)); // 幂等：新席迁移旧游标（老部署升级路径）
      seatRows = bindSeats(filtered);
      lastGoodSeats = seatRows;
      console.log(`[bus-watch] 席位集已更新（+${added.map((s) => s.agent).join(",") || "无"} / -${removed.map((s) => s.agent).join(",") || "无"}）——新席走首装语义（不重放全史），删席游标保留`);
      debug({ phase: "watch-seats-updated", reason: reason, added: added.map((s) => s.agent), removed: removed.map((s) => s.agent) });
    }
  };

  // ws 分组（拟案 §2.2）：每 ws 一组各读各账；组间并行（§九 9.3 御裁——分组后无共享态），
  // 组级失败下移（C3）＝组台账缺失只跳过该组并喂该组席位 failCount。t-0364：GROUPS 化为
  // buildGroups(seatRows) 每轮重建（热加载席位集变化即生效）；启动校验改跳过＋报警——
  // 新项目先写清单后台账未铸时不再打死值守器（堂议问①结构性坑）。
  const buildGroups = (rows) => {
    const m = new Map();
    for (const s of rows) {
      const wsKey = normKey(s.ws);
      if (!m.has(wsKey)) m.set(wsKey, { wsKey, busDir: path.join(s.ws, ".agent-bus"), ledger: path.join(s.ws, ".agent-bus", "events.jsonl"), seats: [], failStreak: 0 });
      m.get(wsKey).seats.push(s);
    }
    return [...m.values()];
  };
  let GROUPS = buildGroups(seatRows);
  const missingLedgers = GROUPS.filter((g) => !fs.existsSync(g.ledger));
  if (missingLedgers.length === GROUPS.length) {
    console.error(`✘ 本账无台账（全部 ${GROUPS.length} 组缺失，首组=${GROUPS[0].ledger}）——现行旧锚 ${repoLedger}`);
    process.exit(1); // 全缺＝值守器锚定的注册面整体不在，退出语义保留（单组缺只是跳过）
  }
  for (const g of missingLedgers) {
    console.error(`⚠ [启动] 组 ${g.wsKey} 台账未铸（新项目先写清单后台账未建？）——跳过该组，建账后自动恢复`);
    debug({ phase: "group-ledger-missing-at-boot", ws: g.wsKey });
  }
  GROUPS = GROUPS.filter((g) => fs.existsSync(g.ledger));
  const cursorPathFor = (s) => path.join(HOOK_STATE, cursorFileOf(s));
  const failCount = {};   // per-seat 连续失败计数（降噪用；组级跳过也喂此计数——C3 防心跳恒绿盲区）
  let roundFails = 0;     // 全席连续失败轮数（心跳语义；聚合＝「本轮全部席位失败」才 +1）

  // 一轮：组间 allSettled → 组内读账 → 组内席位 allSettled（席级隔离不变）；输出按席位原序聚合
  // t-0364 热加载：每轮先看清单 mtime——变了才 applyManifest（席位集变化即重建 GROUPS），
  // 组台账建账（新项目后铸）也让缺席组回场：每轮重建 GROUPS 时对挂起组重查（failStreak 保留）。
  async function runRound(logIdle) {
    try {
      const mt = fs.existsSync(manifestPath) ? fs.statSync(manifestPath).mtimeMs : -1;
      if (mt !== manifestMtime) {
        const first = manifestMtime === -1;
        manifestMtime = mt;
        if (mt === -1 && !first) {
          // 清单被删除 → 回内置默认（撤销值守覆盖的正路；2026-11-30 右相实弹抓：原实现 mt=-1 分支
          // 不触发，曾生效的清单席位会滞留圈内，撤销覆盖只有重启能治）。游标保留，重加清单不重放。
          console.log("[bus-watch] 清单已移除——回内置默认席位集（游标保留，重加清单不重放）");
          seatRows = seats;
          lastGoodSeats = seats;
          debug({ phase: "watch-seats-removed" });
        } else if (!first || mt !== -1) applyManifest(first ? "boot" : "mtime-change");
      }
    } catch (e) { debug({ phase: "watch-seats-stat-fail", err: String(e?.message ?? e).slice(0, 120) }); }
    GROUPS = buildGroups(seatRows);
    const roundFail = {};
    const outLines = []; // {order, text}——聚合后按 seats 原序打印（allSettled 保序，完成序不打印序）
    const groupSettled = await Promise.allSettled(GROUPS.map(async (g) => {
      let tail;
      try { tail = readTailRows(g.ledger); }
      catch (e) {
        g.failStreak += 1;
        debug({ phase: "group-fail", ws: g.wsKey, streak: g.failStreak, err: String(e?.message ?? e).slice(0, 300) }); // 每轮留痕（御 P2：降噪只限 console）
        if (g.failStreak <= 10) console.error(`✘ [组 ${g.wsKey}] 台账读取失败第 ${g.failStreak} 轮：${String(e?.message ?? e).slice(0, 150)}（跳过该组，他组不受影响）`);
        for (const s of g.seats) roundFail[s.agent] = true; // C3：跳过＝该席本轮失败
        return;
      }
      if (g.failStreak) { console.log(`[bus-watch] 组 ${g.wsKey} 恢复正常（此前连续失败 ${g.failStreak} 轮）`); g.failStreak = 0; }
      // t-0363：名册按本组分 ws 化——池占用只收本 ws 的（seats/principals 是全局身份，照旧全收）。
      // 旧版 loadRoster(HOME) 把所有 ws 的池占用并进一个 Set，幽灵判据跨项目失效（堂议卷 §2.1 坑二）。
      const roster = loadRoster(HOME, g.wsKey);
      await Promise.allSettled(g.seats.map(async (seat) => {
        const order = seatRows.indexOf(seat);
        try {
          const r = await processSeat(seat, { busDir: g.busDir, tail, roster, cursorPath: cursorPathFor, principalCursor: principalCursorOf(seat.agent), wakeOutboxEnabled });
          if (failCount[seat.agent] >= 10) outLines.push({ order, text: `[bus-watch] ${seat.agent} 恢复正常（此前连续失败 ${failCount[seat.agent]} 轮）` });
          failCount[seat.agent] = 0;
          if (r.line && (logIdle || !r.line.startsWith("无命中"))) outLines.push({ order, text: r.line });
        } catch (e) {
          roundFail[seat.agent] = true;
          failCount[seat.agent] = (failCount[seat.agent] ?? 0) + 1;
          if (failCount[seat.agent] <= 10) outLines.push({ order, text: `✘ [${seat.agent}] 第 ${failCount[seat.agent]} 轮失败：${String(e?.message ?? e).slice(0, 160)}（重试）` });
          debug({ phase: "seat-fail", seat: seat.agent, fails: failCount[seat.agent], err: String(e?.message ?? e).slice(0, 300) });
        }
      }));
    }));
    groupSettled.forEach((gr, gi) => { // 防御：组函数自身不该 throw；真崩了按全组失败记账
      if (gr.status === "rejected") {
        debug({ phase: "group-crash", ws: GROUPS[gi].wsKey, err: String(gr.reason?.message ?? gr.reason).slice(0, 200) });
        for (const s of GROUPS[gi].seats) roundFail[s.agent] = true;
      }
    });
    for (const l of outLines.sort((a, b) => a.order - b.order)) console.log(l.text);
    return roundFail;
  }

  if (!WATCH) {
    // 单次：dry 或一次性判读（逐席换防期间可用 --only 限席）；dry 对账读迁移后新名游标（值与旧账一致）
    try {
      const roundFail = await runRound(true);
      if (seatRows.every((s) => roundFail[s.agent])) process.exit(1);
    } catch (e) {
      debug({ phase: "fail", err: String(e?.message ?? e).slice(0, 300) });
      console.error(`✘ ${String(e?.message ?? e).slice(0, 300)}`);
      process.exit(1);
    }
    process.exit(0);
  }

  // watch 常驻
  acquirePidLock();
  // 启动行附源码短 hash（御史 t-0347 P3-2 吸收）：daemon 是否载新码从「启动时刻×mtime」间接推定
  // 升级为直接实锚——重启更替后 pid 失配时读本行一眼辨版本。形态＝execFileSync 参数数组零 shell
  // （左相 t-0351 P2-2 勘正：execSync 在 Windows 经 cmd 执行，绕过 test-mimo-exec 的「禁 shell」
  // 结构性锚且锚恰好绿——参数数组连 cmd 都不起，盲区消除）。hash 只证「检出哪笔提交」不证「跑的
  // 哪份码」（左相 §4.4：脏树同值）——git status 非空附 +dirty（3 行顺笔吸收）。
  // git 不可用＝unknown，不阻断值守。注意：仅启动路径单次 ~150ms，勿挪进轮循环（每轮 +150ms 空转）。
  const srcHash = (() => {
    const run = (args) => { try {
      return execFileSync("git", args, { cwd: REPO, stdio: ["ignore", "pipe", "ignore"] }).toString().trim();
    } catch { return null; } };
    const head = run(["rev-parse", "--short=7", "HEAD"]);
    if (head === null) return "unknown";
    // 左相 t-0352 P2-2 顺笔（pathspec 收窄）：src= 标的是 bus-watch.mjs 本文件的载码态——
    // 全仓 porcelain 会把他人未跟踪卷/其他文件改动算成 +dirty（本仓常态多人并行＝长期假阳性，
    // t-0352 实测「造他人未跟踪卷→bus-watch.mjs clean 也报 dirty」）。
    const dirty = run(["status", "--porcelain", "--", "tools/bus-watch.mjs"]);
    return dirty ? `${head}+dirty` : head;
  })();
  console.log(`[bus-watch] 值守总管启动 @ ${REPO}（seats=${seatRows.map((s) => s.agent).join(",")}，groups=${GROUPS.length}，interval=${INTERVAL_MS / 1000}s，pid=${process.pid}，src=${srcHash}；清单=${fs.existsSync(manifestPath) ? "watch-seats.json 在位" : "未启用（内置默认）"}）`);
  for (;;) {
    const roundFail = await runRound(false);
    // roundFails 语义（C3/甲焦点3 修定）：本轮「全部席位失败」才 +1；组跳过席按失败计已并入
    roundFails = seatRows.every((s) => roundFail[s.agent]) ? roundFails + 1 : 0;
    if (roundFails >= 3) debug({ phase: "watch-fail", rounds: roundFails }); // 御史 P1：连续失败 ≥3 轮留痕
    // 心跳文件（御史 P1）：每轮 touch——mtime 即活性；roundFails 供 watch-guard 支③b 判「活着但连败」（C2 同源口径）
    try { fs.mkdirSync(HOOK_STATE, { recursive: true }); fs.writeFileSync(HEARTBEAT, JSON.stringify({ ts: new Date().toISOString(), pid: process.pid, roundFails })); } catch {}
    // 值守覆盖自报（t-0365 乙）：现役 ws 集合写 active-ws.json——server 不知道内置默认圈定义在
    // tools 面，值守器自报是最准形态；server bus_status 读它判 watch_coverage（enrolled/uncovered，
    // 文件缺/读不了=unknown 弱证据宽容）。热加载席位集变化即随下一轮更新（seatRows 现役值）。
    try {
      fs.mkdirSync(HOOK_STATE, { recursive: true });
      const activeWs = { ts: new Date().toISOString(), pid: process.pid, ws: [...new Set(seatRows.map((s) => normKey(s.ws)))] };
      const tmpWs = ACTIVE_WS + ".tmp";
      fs.writeFileSync(tmpWs, JSON.stringify(activeWs), "utf8");
      fs.renameSync(tmpWs, ACTIVE_WS);
    } catch {}
    await new Promise((r) => setTimeout(r, INTERVAL_MS));
  }
}

// import 守卫（t-0403 左相 P2 结构面，实弹事故吸收）：只在本文件被直接执行时跑值守器——
// 被测试/探针 import 时绝不真起一轮（左相实测：无守卫时 await import 即真跑值守器一轮，
// 抬了五席游标未吞单但属结构险；import 守卫同时是 test-import-graph 导入面冒烟的前提）。
const invokedDirectly = Boolean(process.argv[1]) && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (invokedDirectly) {
  try { main().catch((e) => {
    debug({ phase: "fatal", verdict: "allow", err: String(e && e.stack ? e.stack : e) });
    console.error(`✘ 异常放行（fail-open）：${String(e?.message ?? e).slice(0, 200)}`);
    process.exit(0);
  }); } catch (e) {
    debug({ phase: "fatal", verdict: "allow", err: String(e && e.stack ? e.stack : e) });
    console.error(`✘ 异常放行（fail-open）：${String(e?.message ?? e).slice(0, 200)}`);
    process.exit(0);
  }
}
