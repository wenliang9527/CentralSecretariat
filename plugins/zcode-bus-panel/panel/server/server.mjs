// server.mjs — 总线面板（M4 面板心跳通道）的 MCP App 后端。
//
// 规格：《docs/总线唤醒-面板心跳通道-需求单-v1.md》（御批 90ef989）。
// 角色：面板 JS 每 30s callServerTool("bus_check") → 本 server 读 duty.json＋账本，
//   复用桥 filter/scan 判定（构建期内联，与 bus-stop-hook.mjs 同款单一真相源），
//   命中定向单 → 返回 cue；面板 app.sendMessage 注入（可见 user 消息）→ bus_ack_send 记账。
//
// 纪律（需求单 §3）：
//   · 账本只读；写仅 ${ZCODE_PLUGIN_DATA}/bus-panel-state.json；
//   · 轮询路径零 token（本进程是 node，不进模型；注入 cue 开轮是唯一模型消费）；
//   · cue＝K1 指针（模板构建期注入 CUE_TEMPLATE，剥 HTML 注释后插值）；
//   · 门控：process.env.ZCODE_PROJECT_DIR（宿主注入，每会话实例）对齐 duty 条目 workspace
//     才允许自动投——非正印工作区只返回状态不投（A3）；
//   · fail-open：任何异常返回结构化错误文本，绝不抛到面板白屏（H6 精神）。
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { pathToFileURL, fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { z } from "zod";
import { McpServer } from "@modelcontextprotocol/server";
import {
  registerAppTool,
  registerAppResource,
  RESOURCE_MIME_TYPE,
} from "@modelcontextprotocol/ext-apps/server";
import { scanWithReports, REPORT_VERBS } from "../../../../packages/wake-core/src/index.js";
import { hydrate } from "../../../dsh-agent-bus-bridge/src/scan.js";
import { buildZcodeArgs, classifyZcodeExit } from "../../../dsh-agent-bus-bridge/src/zcode.js";
import { spawn } from "node:child_process";

export const RESOURCE_URI = "ui://bus-panel/panel.html";
export const SURFACE_ID = "bus-panel";
// 注入通道默认值（0.7.5 起 widget＝主通道）：widget＝面板前端 app.sendMessage 宿主内直投（信任域内，
// 无 CLI/哑弹会话/信任墙——t-0163 后 #2 治本定案）；cli＝回落哑弹门铃（spawn CLI，需 cliCfg 三件套）。
// plugin.json userConfig.busInjectMode.default 与此常量须同值（test 契约用例钉两端一致）。
export const DEFAULT_INJECT_MODE = "widget";
const MAX_PANEL_BYTES = 4 * 1024 * 1024;
const TAIL_BYTES = 64 * 1024; // 与 hook 同款：只读末 64KB
const TAIL_MAX_LINES = 200;
const POLL_HINT_MS = 30_000; // 仅提示值；节奏由面板 setInterval 决定（§7 待裁点③）

const here = dirname(fileURLToPath(import.meta.url));
const HTML_CANDIDATES = [join(here, "..", "dist", "panel.html"), join(here, "dist", "panel.html")];
// cue 模板：构建期由 build.mjs 经 esbuild define 注入产物（process.env.BUS_PANEL_CUE 被替换为
// templates/cue-总线唤醒.md 剥注释后的字面量，真实环境变量不可覆盖——模板改动须重新构建，
// 由 test/bundle-fresh.test.mjs 漂移哨兵钉住）；源码态/测试态用内置兜底（与 hook 兜底同文本）。
const CUE_TEMPLATE_BUNDLED = process.env.BUS_PANEL_CUE;
const CUE_FALLBACK =
  "【总线唤醒】本席位有定向新事件（seq {since}→{seq}）。固定剧本：\n" +
  "①bus_status（显式传 workspace_root=\"{root}\"，since={since}）读骨架档；\n" +
  "②仅处置命中本席位或中书自营范围的事项，超界只留一句 cue 待接续；\n" +
  "③一两句话收尾。禁止：创建 automation、git 提交、重启等不可逆操作。";

const BUS_HOME = process.env.AGENT_BUS_HOME || join(os.homedir(), ".agent-bus");
const DATA_DIR = process.env.ZCODE_PLUGIN_DATA || BUS_HOME; // 宿主注入；测试用 AGENT_BUS_HOME 兜底
const STATE_PATH = join(DATA_DIR, "bus-panel-state.json");
const TERMINAL = new Set(["task.claimed", "task.completed", "task.cancelled", "task.failed", "task.expired"]);

const normWs = (p) => String(p ?? "").replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
// ---------------------------------------------------------------------------
// 本会话 sid 解析（批 2b 堵点①③ 会话级解封的地基）。
//
// 为什么不用 process.env.ZCODE_SESSION_ID（拟案 §2.1 B 案）：宿主**不向 MCP server 注入 session id**。
// 实锚（dsh-demo t-0355 第一手，2026-11-29）：
//   · plugin.json 展开器 nA() 对三枚 session 键直接 throw（拟案 §4.2 已记）；
//   · hTo()（zcode.cjs:4410764）给 MCP server 造 env 时基底只有 PROJECT_DIR/PLUGIN_DATA/PLUGIN_ROOT
//     六个键，**无 session 键**；process.env 全量继承也继承不到——宿主主进程自己就没有这个变量
//     （zcode.cjs 全文 process.env["ZCODE_SESSION_ID"] 命中 0；该变量只由 xHa()/oMn() 按次注入给
//     hook 与 Bash 子进程，不是进程级环境）。
//   · 实证：活面板进程 PID 8072 的环境块读取失败前，宿主日志已把答案写死——见下。
//
// 可行取法（本实现采用）：宿主每建一条 MCP 连接都会在 CLI 日志里落一条 mcp.server.connected，
// 带 context.mcpTransportPid（本 server 进程 PID）与顶层 sessionId。故本进程读自己的 uv_os 不可靠，
// 直接按 PID 反查日志即可，零宿主要求、零新增配置。实测 8ms。
// ⚠ 这是**观测面反查**，不是官方 API：日志格式若变则解析落空 → mySid 为空 → 自动退化为现状工作区级
// 判据（行为与 0.7.8 完全一致，不更坏）。
function resolveMySid(cliLogDir, pid) {
  try {
    if (typeof pid !== "number" || !Number.isFinite(pid)) return "";
    if (!cliLogDir || !fs.existsSync(cliLogDir)) return "";
    const files = fs.readdirSync(cliLogDir).filter((f) => /^zcode-\d{4}-\d{2}-\d{2}\.jsonl$/.test(f)).sort().reverse();
    const needle = String.fromCharCode(34) + "mcpTransportPid" + String.fromCharCode(34) + ":" + pid;
    for (const f of files.slice(0, 2)) { // 今日＋昨日（跨零点仍能命中）
      let txt;
      try { txt = fs.readFileSync(join(cliLogDir, f), "utf8"); } catch { continue; }
      let best = "";
      for (const line of txt.split("\n")) {
        if (!line.includes(needle)) continue;
        let o;
        try { o = JSON.parse(line); } catch { continue; }
        if (o?.context?.mcpTransportPid === pid && typeof o.sessionId === "string" && o.sessionId !== "") best = o.sessionId;
      }
      if (best !== "") return best;
    }
    return "";
  } catch { return ""; }
}

// CLI 日志目录：ZCODE_PLUGIN_DATA = <cliRoot>/plugins/data/<plugin@marketplace>，往上三级即 <cliRoot>。
// 也可由 ZCODE_CLI_LOG_DIR 显式覆盖（测试用）。取不到就不判会话（退化路径）。
function resolveCliLogDir() {
  const explicit = String(process.env.ZCODE_CLI_LOG_DIR ?? "").trim();
  if (explicit !== "") return explicit;
  try {
    const d = String(process.env.ZCODE_PLUGIN_DATA ?? "").trim();
    if (d === "") return "";
    return join(d, "..", "..", "..", "log");
  } catch { return ""; }
}

// 取某行的 payload.to_sid（按需水合单行；失败一律返回空串＝不判会话，退化到现状语义）
function toSidOf(row, busDir) {
  try {
    let p = row?.payload;
    if (p === undefined || p === null) {
      if (typeof row?.payload_ref !== "string" || row.payload_ref === "") return "";
      p = hydrate(busDir, row).event?.payload;
    }
    const v = p?.to_sid;
    return typeof v === "string" ? v.trim() : "";
  } catch { return ""; }
}

// 本 agent 在本工作区是否只有本会话一个当值条目（agent 级定向的投递归属判据）。
// 多条同 agent 条目 ⇒ 兄弟会话并存 ⇒ 谁都不抢，交给 sid 精确指定的那单。
function isSoleSessionOfAgent(entries, me, mySid) {
  try {
    const mine = (Array.isArray(entries) ? entries : []).filter((d) => String(d?.agent_id ?? "") === me);
    if (mine.length <= 1) return true;
    const sids = new Set(mine.map((d) => String(d?.session_id ?? "").trim()).filter((s) => s !== ""));
    return sids.size <= 1 && (sids.size === 0 || sids.has(mySid));
  } catch { return true; }
}

function readJson(p) {
  try { return JSON.parse(fs.readFileSync(p, "utf8")); } catch { return undefined; }
}
function writeState(obj) {
  try {
    fs.mkdirSync(path.dirname(STATE_PATH), { recursive: true });
    const tmp = STATE_PATH + ".tmp";
    fs.writeFileSync(tmp, JSON.stringify(obj));
    fs.renameSync(tmp, STATE_PATH);
    return true;
  } catch { return false; }
}
function loadState() {
  const s = readJson(STATE_PATH);
  return s && typeof s === "object" ? { reportedOnce: {}, ...s } : { lastSeq: 0, sent: {}, reportedOnce: {}, log: [] };
}
function appendLog(state, entry) {
  state.log = Array.isArray(state.log) ? state.log : [];
  state.log.push({ ts: new Date().toISOString(), ...entry });
  if (state.log.length > 100) state.log = state.log.slice(-100); // 面板诊断日志，环形
}

function readDutyZcodeEntries(busHome) {
  const duty = readJson(join(busHome, "duty.json"));
  const rows = duty && Array.isArray(duty.duty) ? duty.duty : [];
  return rows.filter((d) => String(d?.seal ?? "") === "bus-zcode" || String(d?.agent_id ?? "").startsWith("zc-"));
}

// S2 名册（与 bus-stop-hook.mjs 同口径：seats ∪ principals ∪ pools ∪ system）——幽灵行不唤醒
function loadRoster(busHome) {
  const set = new Set(["system"]);
  const seats = readJson(join(busHome, "seats.json"));
  if (seats && Array.isArray(seats.seats)) for (const s of seats.seats) if (typeof s?.agent_id === "string") set.add(s.agent_id);
  const principals = readJson(join(busHome, "principals.json"));
  if (principals && Array.isArray(principals.principals)) for (const p of principals.principals) if (typeof p?.agent_id === "string") set.add(p.agent_id);
  try {
    const poolDir = join(busHome, "identity-pools");
    for (const f of fs.readdirSync(poolDir)) {
      if (!f.endsWith(".json")) continue;
      const pool = readJson(join(poolDir, f));
      const stack = [pool];
      while (stack.length) {
        const v = stack.pop();
        if (v === null || typeof v !== "object") continue;
        if (Array.isArray(v)) { stack.push(...v); continue; }
        for (const [k, vv] of Object.entries(v)) {
          if ((k === "agent_id" || k === "occupant") && typeof vv === "string" && vv !== "") set.add(vv);
          else if (vv !== null && typeof vv === "object") stack.push(vv);
        }
      }
    }
  } catch { /* 无池目录 → 跳过 */ }
  return set;
}

function readLedgerTail(busDir) {
  const ledger = join(busDir, "events.jsonl");
  let text = "";
  try {
    const fd = fs.openSync(ledger, "r");
    try {
      const st = fs.fstatSync(fd);
      const start = Math.max(0, st.size - TAIL_BYTES);
      const buf = Buffer.alloc(st.size - start);
      fs.readSync(fd, buf, 0, buf.length, start);
      text = buf.toString("utf8");
    } finally { fs.closeSync(fd); }
  } catch {
    return { rows: [], max: 0, missing: true };
  }
  const nl = text.lastIndexOf("\n");
  if (nl >= 0) text = text.slice(0, nl); // 丢残行
  const rows = [];
  let max = 0;
  for (const line of text.split("\n")) {
    if (line.trim() === "") continue;
    try {
      const row = JSON.parse(line);
      rows.push(row);
      if (Number.isFinite(row.seq) && row.seq > max) max = row.seq;
    } catch { /* 坏行跳过 */ }
  }
  return { rows: rows.slice(-TAIL_MAX_LINES), max, missing: false };
}

function buildCue(template, since, seq, root) {
  const body = String(template ?? CUE_FALLBACK)
    .split("{since}").join(String(since))
    .split("{seq}").join(String(seq))
    .split("{root}").join(root);
  // 勘1 降级案自检句（L1 t-0099 §6 登记）：门控是工作区级，注入若误入非当值会话，见字即弃
  return body + "\n（若本会话不属于上述工作区，见字即弃：只回一句「非当值工作区，忽略」，勿展开。）";
}

// ── M4 v3：哑弹门铃制（2026-11-19 常政实测定案）──────────────────────────────
// 注入介质＝一次性定时任务：宿主第一方特权（无确认框）＋会话窗口实时可见（「由定时任务发送」
// 标注，automation-496dbd56 实测定案）。哑弹轮只按门铃不干活（常政裁定：不由 CLI 处理任务）：
//   面板命中 → CLI spawn 一发哑弹轮（唯一动作＝CronCreate 一次性任务，prompt=唤醒 cue）
//   → 宿主 ≤60s 注入 → 当值会话窗口实时可见开工。哑弹轮不 bus_status、不处理任务。
// 同窗多靶不重复按铃：cue 剧本首步 bus_status 本就覆盖全部待办；CronCreate「already belongs」报错＝铃已在途。
export function buildBellPrompt(cue, seqFrom) {
  return [
    "【总线唤醒门铃】你只做一件事：调用 CronCreate 工具创建一次性定时任务，参数：",
    '{delayMinutes: 1, recurring: false, title: "总线唤醒-seq' + String(seqFrom) + '", prompt: ' + JSON.stringify(cue) + "}",
    "。若 CronCreate 报「already belongs to a scheduled task」＝已有唤醒在途，直接回一句「已有唤醒排队」结束。",
    "创建成功后只回一句「门铃已按」结束。除此之外不要调用任何工具、不要 bus_status、不要处理任何任务。",
  ].join("\n");
}

// ── M4 v7：哑弹会话直投（2026-11-22 常政「默认 glm 5.3 flash」御批；1309＋resume 模型态双坑实弹后定案）──
// ①裸 --prompt 新轮撞 GLM Plan 过期（1309）→ 哑弹轮专用 provider config（GLM2 置首，
//   ZCODE_DUMMY_PROVIDER_CONFIG_FILE 指向 dummy——GLM-5.3-Flash 可用源，PING/PONG 实弹过）。
// ②--resume GUI 会话报「Select a model」（模型态在宿主 GUI/sqlite，CLI 不可恢复；CLI 自建
//   会话的模型态随会话持久化，PING/PONG2 resume 实弹过）→ ZCODE_DUMMY_SESSION_ID 指向
//   一个 **CLI 自建**的哑弹会话，专会话专用（只投递不干活）。
// ③CronCreate 门铃改 SendToSession 直投：automation 注入归属创建会话（哑弹会话）cue 会丢；
//   直投一跳送达且语义等价（无框＋实时可见——v0.4.0 门铃制裁定的精神），dutySid 由 gate 已知。
// 未配 ZCODE_DUMMY_SESSION_ID 时回落原门铃形态（向后兼容）。
export function buildDirectDeliverPrompt(cue, dutySid) {
  return [
    "【总线送达】你只做一件事：调用 SendToSession 工具，参数：",
    '{sessionId: ' + JSON.stringify(dutySid) + ", prompt: " + JSON.stringify(cue) + "}",
    "。发送成功后只回一句「已送达」结束。若 SendToSession 报错，原文回出错误一行即结束。",
    "除此之外不要调用任何工具、不要 bus_status、不要处理任何任务。",
  ].join("\n");
}

/**
 * 一轮检查（纯逻辑，可单测）。
 * @param {{busHome:string, projectDir:string, state:object, cueTemplate?:string}} input
 */
export function runCheck(input) {
  const busHome = input.busHome;
  const projectDir = normWs(input.projectDir);
  const state = input.state;
  const cueTemplate = input.cueTemplate ?? CUE_TEMPLATE_BUNDLED;
  const nowMs = Number.isFinite(input.now) ? input.now : Date.now();
  const out = { gate: {}, hits: [], canAutoSend: false, cue: null, hintMs: POLL_HINT_MS };

  // ① duty zcode 条目全量（#5 扩全工作区读面）；本会话条目仍是投递锚
  const entries = readDutyZcodeEntries(busHome);
  const entry = entries.find((d) => normWs(d.workspace) === projectDir) ?? null;
  // 本会话 sid（批 2b 堵点①③）：解析不到＝空串＝走现状工作区级判据（行为与 0.7.8 一致）。
  // input.mySid 供测试注入；生产路径按 PID 反查宿主日志。
  const mySid = typeof input.mySid === "string" ? input.mySid : resolveMySid(resolveCliLogDir(), process.pid);
  out.gate = {
    projectDir,
    dutyZcodeEntries: entries.length,
    dutyWorkspace: entry ? String(entry.workspace) : null,
    dutySid: entry ? String(entry.session_id ?? "") : null,
    mySid: mySid === "" ? null : mySid, // 本会话 sid（nil＝退化路径，工作区级判据）
    match: entry !== null,
  };
  if (!entry) {
    appendLog(state, { phase: "gate-miss", projectDir, duty: entries.length });
    return out; // 本会话工作区无当值条目＝无投递锚，只报状态不投（A3 原语义保持）
  }

  // ② 多账扫描（#5 单账本扩全工作区·2026-11-23 常政圈选「扩全工作区」）：
  //    读面＝duty zcode 全条目各账；投递面仍锚本会话账（他账候选只进展示面 otherWs——
  //    投错窗风险真实：多 zcode 会话并存时他账当值会话未必是本会话）；水位按账独立
  //    （state.ledgers[wsKey].lastSeq），旧单值 state.lastSeq 迁移给本会话账，**他账首见只养
  //    水位不投**（skipNewCandidates 同款——防全史重放灌噪音，桥 #6 同精神）。
  const me = String(entry.agent_id ?? "");
  const roster = loadRoster(busHome);
  if (state.ledgers === null || typeof state.ledgers !== "object") state.ledgers = {};
  const otherWs = [];
  let hit = 0, self = 0, ghost = 0, other = 0, unresolved = 0, done = 0, newRows = 0, backlog = 0;
  const hitRowsAll = [];
  const reportRowsAll = [];
  const reportEventsAll = new Map();
  let seqFromAll = Infinity, seqToAll = 0, ledgerMissingAny = false;

  // 堵点③附带缺陷（t-0349 §1.3 实测，批 2b 3b）：同 ws 有两条 duty 条目时，本循环会对**同一本账**
  // 扫两遍，hits 直接翻倍——同一 seq 在一个面板实例里计两次命中、cue 里出现两条同号。解封后同机
  // 多会话并存是常态，这条会放大成噪音源。故本会话账只扫首条条目，其余同 ws 条目跳过（他账逻辑不变）。
  const scannedOwnWs = new Set();
  for (const e of entries) {
    const wsKey = normWs(e.workspace);
    const isOwn = wsKey === projectDir;
    if (isOwn) {
      if (scannedOwnWs.has(wsKey)) continue; // 同 ws 同账已扫过（去重复命中）
      scannedOwnWs.add(wsKey);
    }
    const busDir = join(String(e.workspace), ".agent-bus");
    const { rows, max, missing } = readLedgerTail(busDir);
    if (missing) {
      if (isOwn) { appendLog(state, { phase: "ledger-missing", ws: e.workspace }); ledgerMissingAny = true; }
      continue; // 他账账本缺席＝该账没装总线/未激活，跳过不阻本会话
    }
    let bucket = state.ledgers[wsKey];
    if (bucket === null || typeof bucket !== "object") {
      // 首见账：本会话账继承旧单值水位（迁移零重放）；他账从 0 起但本轮只养水位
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
      injectedTaskIds: new Set(),
      gate: (row) => {
        if (typeof row.task_id === "string" && terminalByTask[row.task_id] > row.seq) { skipped += 1; return "skip"; } // 已认领/终态：不投
        // 堵点②（t-0349 §1.2 实测，批 2b）：旧键是裸 task_id，语义把「建单提醒已投」与「终态回报已投」
        // 混为一谈——面板投过建单提醒后，该单的终态回报行走同一键被静默吞掉（只进 done 计数），
        // 链主收不到自己派出去那单的完成回报。改按 created/report 两桶分键，互不吞。
        // 兼容：旧裸键一律按 created 解释（历史 sent 全部是建单打铃），无需迁移。
        if (typeof row.task_id === "string") {
          const bucket = row.kind === "task.created" ? "created" : "report";
          const hitOld = state.sent?.[`${row.task_id}|${bucket}`] ?? (bucket === "created" ? state.sent?.[row.task_id] : undefined);
          if (hitOld) { skipped += 1; return "skip"; }
        }
        // S1 自产闸（批 2b 堵点① 会话级）：旧码纯按 agent 判——「链主自派给本机另一会话」的单，
        // 委派方＝本席 ⇒ 被当自产丢进 self 计数，同机自派链第一跳就投不出去（t-0349 §1.1 实测 self:1）。
        // 现按会话判：知道 sid 时，看这条是不是发给**本会话**的。
        // ⚠ payload 在 gate 阶段可能未水合（scanWithReports 头注：gate 在 hydrate 之前跑，省 IO）。
        //   故这里按需就地水合**仅这一行**读 to_sid——不把整批提前水合，也不改 wake-core（拟案零改动承诺）。
        if (row.agent_id === me) {
          if (mySid === "") return "self"; // 退化路径：解析不到 sid，保持 0.7.8 原语义（不更坏）
          const toSid = toSidOf(row, busDir);
          if (toSid !== "" && toSid !== mySid) return "skip"; // 发给兄弟会话：本会话不抢
          if (toSid === "" && !isSoleSessionOfAgent(entries, me, mySid)) return "skip"; // agent 级定向且本 agent 有多个当值会话：让给兄弟
          return "self"; // 发给我自己（to_sid==本会话，或本 agent 唯一当值会话）
        }
        if (!roster.has(row.agent_id)) return "ghost"; // S2 幽灵（hook v2 同款，防 144/200 误通过）
        return "hit";
      },
      hydrate: (row) => hydrate(busDir, row).event,
    });
    hit += scanned.hit; self += scanned.self; ghost += scanned.ghost;
    other += scanned.other; unresolved += scanned.unresolved;
    done += skipped + scanned.done;
    const wsMaxNew = Math.max(since, scanned.maxSeq); // 水位推进源（skipped 行也在内——D3 ack 清零语义依赖）
    const wsHitRows = scanned.hits;
    // 回报 at-most-once（2026-11-23 常政令「现在修」）：已打过铃的回报行不再重报——宿主对 busy
    // 会话「收下排队但应答超时」，旧码把超时当未送达→90s 节流窗过后重发→同一回报两条
    // （t-0176/t-0177 重复哔哔实弹）。回报只是唤醒铃（delegated_updates 拉取面＋后台盯单制都在），
    // 宁可漏铃不可重哔；定向单 hits 不动（丢了没人认领，ack 前重报语义保留）。
    const wsReportRows = scanned.reports.filter((r) => {
      if (!state.reportedOnce?.[r.task_id]) return true;
      skipped += 1;
      return false;
    });
    const candidateCount = wsHitRows.length + wsReportRows.length;
    if (bucket.fresh === true) {
      // 首见账：只养水位不投（候选计 backlog 展示，下轮起正常判投——skipBacklogOnFirstRun 同款）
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
      if (seqs.length > 0) { seqFromAll = Math.min(seqFromAll, ...seqs); seqToAll = Math.max(seqToAll, ...seqs); }
      // 水位停在首条命中之前：注入未 ack（面板下一轮重报）或已 claimed/已投前，任务不丢。
      bucket.lastSeq = seqs.length > 0 ? Math.max(bucket.lastSeq, Math.min(...seqs) - 1) : wsMaxNew;
    } else {
      // 他账：只进展示面（不投、不置 canAutoSend、水位照常推进——知情面由 otherWs 摘要承担）
      bucket.lastSeq = wsMaxNew;
      if (candidateCount > 0) {
        // P-s3-c（2026-11-23）：otherWs 随行该账 duty 条目 session_id——展示面可辨「他账目标会话」
        // （值守撤岗后知情面；投递仍归该账会话，本面板只看不投）。sid 缺省（旧条目）＝空串不显。
        otherWs.push({ ws: String(e.workspace), sid: String(e.session_id ?? ""), hit: wsHitRows.length, reports: wsReportRows.length, seqTo: wsMaxNew });
      }
    }
  }
  // 旧单值水位同步（观察者兼容：老排障脚本/前端读 state.lastSeq）
  const allSeqs = Object.values(state.ledgers).map((b) => Number(b?.lastSeq) || 0);
  state.lastSeq = allSeqs.length > 0 ? Math.max(...allSeqs) : state.lastSeq;

  out.stats = { hit, self, ghost, other, unresolved, done, newRows, backlog };
  if (otherWs.length > 0) {
    out.otherWs = otherWs; // 他账待办摘要（前端展示面——值守撤岗后的知情面，#5 圈选语义）
  }
  out.gate.ledgerMissing = ledgerMissingAny;
  out.gate.ledgerMax = seqToAll || undefined;

  if (hitRowsAll.length > 0 || reportRowsAll.length > 0) {
    // 门铃节流（尾款1：确认框 60s 超时＋重报会叠框）：90s 内不重复按铃，铃窗过再重报。
    // 仅影响重发节奏，水位不动（任务不丢）；CLI 模式无框，节流同时抑制 spawn 重试锤击。
    const bellAt = Number(state.bell?.lastAt) || 0;
    if (bellAt > 0 && nowMs - bellAt < 90_000) {
      out.throttled = true;
      out.retryable = true;
      appendLog(state, { phase: "throttled", since: seqFromAll, maxNew: seqToAll, hits: hitRowsAll.length + reportRowsAll.length, bellAt });
      return out;
    }
    // 回报 cue 与桥 renderTriggers report 同款口径（K1：summary 是收据，截 80 字带回；
    // P-s1：终态动词按 kind 区分——四态扩后 expired 恒写「已完成」是误导）
    if (reportRowsAll.length > 0) {
      const firstEvent = reportEventsAll.get(reportRowsAll[0].task_id) ?? null;
      const summary = typeof firstEvent?.payload?.summary === "string" ? firstEvent.payload.summary.slice(0, 80) : "";
      const verb = REPORT_VERBS[reportRowsAll[0].kind] ?? "已完成";
      out.reportCue =
        `【总线回报】你委派的 ${reportRowsAll.map((r) => r.task_id).join("、")} ${verb}（workspace=${String(entry.workspace)}）` +
        `${summary ? `——回执：${summary}` : ""}。请 bus_status 收 delegated_updates 并决定下一步。`;
    }
    out.hits = [...hitRowsAll, ...reportRowsAll].map((r) => ({ seq: r.seq, taskId: r.task_id ?? null }));
    out.canAutoSend = true;
    out.cue = [
      out.reportCue,
      hit > 0 ? buildCue(cueTemplate, seqFromAll, seqToAll, String(entry.workspace)) : null,
    ].filter(Boolean).join("\n");
    state.bell = { lastAt: nowMs };
    // 打铃即记账（at-most-once 的记账点——打铃＝宿主已收单，排队/超时都不重发；节流轮提前
    // return 不到这里，候选原样留待下轮，不会因节流丢铃）
    state.reportedOnce = state.reportedOnce && typeof state.reportedOnce === "object" ? state.reportedOnce : {};
    for (const r of reportRowsAll) state.reportedOnce[r.task_id] = { seq: r.seq, at: new Date(nowMs).toISOString() };
  }
  // （throttled 提前 return 的分支不推本会话账水位——命中行原样留在下轮重评；他账水位已各自推进）
  appendLog(state, { phase: hit > 0 ? "hit" : "idle", since: Number.isFinite(seqFromAll) ? seqFromAll : 0, maxNew: seqToAll, hit, self, ghost, other, unresolved, done, backlog, otherWs: otherWs.length });
  return out;
}

export function createBusPanelServer() {
  const server = new McpServer({ name: "bus-panel", version: "0.1.0" });

  registerAppResource(server, "总线面板", RESOURCE_URI, { mimeType: RESOURCE_MIME_TYPE }, async () => {
    let html;
    for (const p of HTML_CANDIDATES) {
      try {
        html = await fs.promises.readFile(p, "utf8");
        if (Buffer.byteLength(html, "utf8") > MAX_PANEL_BYTES) {
          html = `<!doctype html><meta charset="utf-8"><body style="font-family:sans-serif;padding:16px">面板资源超过 4 MiB 上限（构建产物异常），请重新构建。</body>`;
        }
        break;
      } catch { /* 下一个候选 */ }
    }
    if (!html) html = `<!doctype html><meta charset="utf-8"><body style="font-family:sans-serif;padding:16px">面板资源缺失：未找到 dist/panel.html，请在 panel/ 下执行 npm run build。</body>`;
    return { contents: [{ uri: RESOURCE_URI, mimeType: RESOURCE_MIME_TYPE, text: html }] };
  });

  // 锚点工具：打开面板（照 quick-send/ocdup 实测纪律——显示模式写 _meta["openai/ui"]）
  registerAppTool(
    server,
    "panel",
    {
      title: "总线面板",
      description: "打开总线面板（侧栏）：当值状态/轮询/自动投递。M4 面板心跳通道。",
      inputSchema: z.object({}),
      _meta: {
        ui: { resourceUri: RESOURCE_URI, surface: SURFACE_ID },
        "openai/ui": { preferredModelDisplayMode: "fullscreen" },
      },
    },
    async () => ({
      content: [{ type: "text", text: "总线面板已打开（侧栏）。轮询中：命中定向单将自动注入可见 cue。" }],
    }),
  );

  // 轮询：面板每 30s 调一次（零 token，node 读盘）
  registerAppTool(
    server,
    "bus_check",
    {
      title: "bus_check",
      description: "[面板专用] 读当值表＋账本增量，判定本工作区定向待办。零 token 轮询路径。",
      inputSchema: z.object({}),
      _meta: { ui: { resourceUri: RESOURCE_URI, visibility: ["app"] } },
    },
    async () => {
      const state = loadState();
      let result;
      try {
        result = runCheck({ busHome: BUS_HOME, projectDir: process.env.ZCODE_PROJECT_DIR, state });
      } catch (e) {
        // fail-open：结构性异常返回诊断，不抛（面板持续轮询可见错误）
        result = { gate: { error: String(e && e.stack ? e.stack : e) }, hits: [], canAutoSend: false, cue: null };
      }
      // M4 v2：注入通道分发。0.7.5 起 widget＝主通道（前端 app.sendMessage 宿主内直投），
      // cli＝回落哑弹门铃。env 兜底＝manifest userConfig 默认值（宿主对 ${user_config.*} 的
      // env 解析可能落空串——空串视同默认，两处默认值须同步＝DEFAULT_INJECT_MODE 常量，test 钉）。
      const injectMode = (process.env.BUS_INJECT_MODE ?? "").trim() || DEFAULT_INJECT_MODE;
      const cliCfg = {
        nodePath: (process.env.ZCODE_NODE_PATH ?? "").trim() || "node",
        cliPath: (process.env.ZCODE_CLI_PATH ?? "").trim() || "<Zcode 安装目录>\\resources\\glm\\zcode.cjs",
        envBuiltin: (process.env.ZCODE_ENV_BUILTIN ?? "").trim() || "<Zcode 安装目录>\\resources\\config\\provider\\zcode-builtin.json",
        envPersonal: (process.env.ZCODE_ENV_PERSONAL ?? "").trim() || "D:\\Zdata\\.zcode\\v2\\provider_config.json",
        graceMs: (process.env.ZCODE_GRACE_MS ?? "").trim() || "5000",
      };
      result.diag = { injectMode, cliConfigured: Boolean(cliCfg.cliPath && cliCfg.envBuiltin && cliCfg.envPersonal) };
      if (result.canAutoSend && injectMode === "cli") {
        // M4 v3 哑弹门铃：spawn 的 prompt 不是任务 cue，而是「按门铃」指令（唯一动作＝CronCreate
        // 一次性任务 prompt=任务 cue）。宿主 ≤60s 注入 cue（无确认框、窗口实时可见），当值会话开工。
        const seqFrom = result.hits.length ? Math.min(...result.hits.map((h) => h.seq)) : 0;
        // v0.7.1 哑弹会话直投（1309＋resume 模型态双坑实弹后定案，详见 buildDirectDeliverPrompt 注释块）：
        // ZCODE_DUMMY_SESSION_ID 指向 CLI 自建哑弹会话＋ZCODE_DUMMY_PROVIDER_CONFIG_FILE 指向
        // GLM2 置首专用 config——两枚齐备走直投形态；未配则回落原门铃（向后兼容）。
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
          graceMs: cliCfg.graceMs,
        });
        if (verdict === "spawned") {
          // 已送达（门铃已按＝一次性任务在途）：server 直接记账（canAutoSend 置 false 防旧面板 JS 双发）
          state.sent = state.sent && typeof state.sent === "object" ? state.sent : {};
          for (const t of result.hits) state.sent[t.taskId] = { seq: t.seq, at: new Date().toISOString(), via: "cli" };
          appendLog(state, { phase: "sent", via: "cli", tasks: result.hits.map((t) => t.taskId) });
          result.injectedVia = "cli";
          result.canAutoSend = false;
          result.cue = null;
        } else {
          // L1 t-0099 §4.2：暂态与硬失败语义分离——暂态保留 cue＋retryable（面板 UI 可示「下轮重试」），硬失败清空＋停投
          appendLog(state, { phase: "send-fail", via: "cli", why: verdict, tasks: result.hits.map((t) => t.taskId) });
          result.injectFail = verdict;
          const hard = verdict === "session-not-found" || verdict === "bad-session-id" || verdict === "not-configured";
          result.retryable = !hard;
          result.canAutoSend = false;
          if (hard) {
            result.cue = null;
            state.sent = state.sent && typeof state.sent === "object" ? state.sent : {};
            for (const t of result.hits) state.sent[t.taskId] = { seq: t.seq, at: new Date().toISOString(), via: "cli-fail:" + verdict };
          }
        }
      }
      writeState(state);
      return { content: [{ type: "text", text: JSON.stringify(result) }] };
    },
  );

  // 投递回执：面板 sendMessage 成功后调（防重复投）
  registerAppTool(
    server,
    "bus_ack_send",
    {
      title: "bus_ack_send",
      description: "[面板专用] 记账：本次注入已发送（按 taskId 防重）",
      inputSchema: z.object({ tasks: z.array(z.object({ taskId: z.string(), seq: z.number() })).min(1) }),
      _meta: { ui: { resourceUri: RESOURCE_URI, visibility: ["app"] } },
    },
    async (args) => {
      const state = loadState();
      state.sent = state.sent && typeof state.sent === "object" ? state.sent : {};
      for (const t of args.tasks) state.sent[t.taskId] = { seq: t.seq, at: new Date().toISOString() };
      appendLog(state, { phase: "sent", tasks: args.tasks.map((t) => t.taskId) });
      writeState(state);
      return { content: [{ type: "text", text: JSON.stringify({ ok: true }) }] };
    },
  );

  // 投递失败记账：宿主拒发/抛错时面板上报（A1 排障：失败原因落盘可查）
  registerAppTool(
    server,
    "bus_send_fail",
    {
      title: "bus_send_fail",
      description: "[面板专用] 记账：注入失败（原因留盘，任务留待重报）",
      inputSchema: z.object({ tasks: z.array(z.object({ taskId: z.string(), seq: z.number() })).min(1), why: z.string().max(300) }),
      _meta: { ui: { resourceUri: RESOURCE_URI, visibility: ["app"] } },
    },
    async (args) => {
      const state = loadState();
      appendLog(state, { phase: "send-fail", why: args.why, tasks: args.tasks.map((t) => t.taskId) });
      writeState(state);
      return { content: [{ type: "text", text: JSON.stringify({ ok: true }) }] };
    },
  );

  return server;
}

// ── M4 v2：CLI 推启动（宿主级无确认注入，Z2 同款通道） ──────────────────────────
// 组装 spawn 参数/env（纯函数，可单测）。env 两枚 provider 配置必注入（Z2 勘定：缺任一 --prompt 必败假绿）。
export function buildCliSpawn({ nodePath, cliPath, sid, cue, envBuiltin, envPersonal, cwd }) {
  return {
    command: String(nodePath || "node"),
    args: [String(cliPath), ...buildZcodeArgs(sid, cue)],
    env: {
      ...process.env,
      ZCODE_BUILTIN_PROVIDER_CONFIG_FILE: String(envBuiltin ?? ""),
      ZCODE_PERSONAL_PROVIDER_CONFIG_FILE: String(envPersonal ?? ""),
    },
    cwd: String(cwd ?? "."),
  };
}

const cliInFlight = new Map(); // sid → startedAt（本 server 每会话一实例，单射手）

/**
 * 推启动一次（照 Z2 wakeZcode 姿势：spawn→宽限窗→classify；硬失败出队留痕，spawned 视为已送达）。
 * @returns {Promise<'spawned'|'session-not-found'|'busy'|'spawn-error'|'spawn-timeout'|'bad-session-id'|'not-configured'>}
 */
export function cliWake({ nodePath, cliPath, sid, cue, envBuiltin, envPersonal, cwd, graceMs }) {
  return new Promise((resolve) => {
    if (!cliPath || !envBuiltin || !envPersonal) return resolve("not-configured");
    if (!/^[A-Za-z0-9._-]+$/.test(sid) || !sid.startsWith("sess_")) return resolve("bad-session-id");
    const now = Date.now();
    const inflightAt = cliInFlight.get(sid);
    if (inflightAt && now - inflightAt < 10 * 60_000) return resolve("busy");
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
    // graceMs 时间敏感参数（复检建议留意）：窗边抖动会让「窗内退出」与「仍在跑」的判定互换——
    // 真实 CLI --prompt 分钟级远超窗，实际恒走「仍在跑→spawned」路径；坏 sid 早退 3.6-3.8s 落窗内。调它前先想清楚这两个分界。
    const killer = setTimeout(() => {
      try { child.kill(); } catch {}
      finish("spawn-timeout");
    }, 15 * 60_000); // CLI 同步跑完整轮（分钟级）；宽限判定只看前 graceMs
    try {
      const spec = buildCliSpawn({ nodePath, cliPath, sid, cue, envBuiltin, envPersonal, cwd });
      child = spawn(spec.command, spec.args, {
        env: spec.env,
        cwd: spec.cwd,
        detached: true,
        stdio: ["ignore", "ignore", "pipe"],
        windowsHide: true, // N2 教训：不闪黑窗
      });
      child.stderr?.on("data", (d) => { stderrText += String(d); if (stderrText.length > 4000) stderrText = stderrText.slice(-4000); });
      setTimeout(() => {
        // 宽限窗判定（照 Z2）：窗内退出→按退出分类；仍在跑→视为已送达。
        // verdict 归一为字符串（L1 t-0099 §2：classifyZcodeExit 返回对象，直接 finish 会类型错配废掉失败分诊）
        if (settled) return;
        if (child.exitCode !== null || child.signalCode !== null) {
          const v = classifyZcodeExit({ code: child.exitCode, signal: child.signalCode, stderr: stderrText });
          finish(v.ok ? "spawned" : v.code);
        } else {
          finish("spawned");
        }
      }, Math.max(1000, Number(graceMs) || 5000));
      child.on("error", () => finish("spawn-error"));
      child.on("exit", (code, signal) => {
        // 宽限窗后退出不再改判（已 resolve("spawned")）；窗内退出由上面的 setTimeout 判定
        if (!settled && Date.now() - now < Math.max(1000, Number(graceMs) || 5000)) {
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

// ── stdio 入口（被 plugin.json 拉起）──
const isMain = Boolean(process.argv[1]) && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  const { StdioServerTransport } = await import("@modelcontextprotocol/server/stdio");
  const server = createBusPanelServer();
  await server.connect(new StdioServerTransport());
  console.error(`[bus-panel] server ready: tools panel/bus_check/bus_ack_send, resource ${RESOURCE_URI}, projectDir=${process.env.ZCODE_PROJECT_DIR ?? "(unset)"}`);
}
