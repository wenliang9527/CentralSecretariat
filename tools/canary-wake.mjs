// canary-wake.mjs — 唤醒链金丝雀（2026-11-23 外审 ②B）
//
// 要答的问题只有一个：**面板／桥／hook 是不是真的在跑**——不是「装没装」，也不是
// 「单测绿不绿」。近 10 天真锚四类全属「静默失效」：
//   ① 面板停摆近 5h（进程活着但 tick 死了，界面上毫无异常）；
//   ② 定时任务自动暂停 ×2（宿主替你按了暂停键，无人告知）；
//   ③ 宿主跑旧 bundle（代码是新写的，跑的是旧的——/healthz 的 code_hash 只覆盖总线侧）；
//   ④ state 文件在、水位在、就是不往前走。
// 这些形态的共同点：**既有测试全是绿的**。单测验「函数对不对」，金丝雀验「这条链今天
// 有没有在喘气」——两件事，别互相冒充。
//
// ── 两档（默认无噪）──────────────────────────────────────────────────────
//   audit（默认）：只读盘上产物，不发任何请求、不打扰任何会话。
//     三通道各取「心跳新鲜度 ＋ 水位是否覆盖本账」：
//       · 桥：<DSH_HOME>/agent-bus-bridge/state.json 的 updated_at（每 tick 重写）
//              ＋ offsets[<ledgerKey>].lastSeq 对账台账 maxSeq ＋ pending 堆积；
//       · 面板：<数据目录>/bus-panel@*/bus-panel-state.json 的 log 环形末跳时间
//              ＋ ledgers[<key>].lastSeq；
//       · hook：zcode config.json / kimi config.toml 的 Stop 命令在位 ＋ cue 模板在位。
//   --live：真发一张合成靶单，走「宣告 → 送达证据 →（按受方身份）认领」判定，并回查
//     哪条通道送到的。**默认不发**——它会真的叫醒一个会话。必须同时给 --from 与 --to
//     （杜绝手滑），收尾由 delegator 自己 bus_cancel 掉，不留垃圾单。
//
// ── 退出码 ───────────────────────────────────────────────────────────────
//   0 = 无 fail（可能有 warn）；1 = 有 fail；2 = 用法/环境错误。
//
// ── 已知限界（如实登记，别当万全）────────────────────────────────────────
//   ① 面板「开过后关掉」与「卡死」在**文件面不可区分**——state 文件不随面板关闭删除。
//      故面板 stale/missing 默认记 warn 不改退出码；值守要硬判加 --require-panel。
//   ② 台账只读**当前段 events.jsonl**，不扫 archive 段（封段的 seq 必然更老，不影响
//      「最新水位」判定）。
//   ③ hook 通道只能验「配置在位 ＋ 模板在位」，**不能验它真跑过**：Stop hook 只在收轮
//      触发，idle 会话本就零日志——拿「日志新鲜度」判活会把正常 idle 判成坏。真判据
//      只有 --live 的认领回执。
//   ④ dsh 宿主无 Stop-hook 通道（设计现状：靠工作区 AGENTS.md 每轮强制 bus_status 同步）
//      ——审计里如实标注「不适用」，不计 fail。
//   ⑤ 面板数据根随宿主/部署而异，故给 --panel-data-dir（可重复）与 env CANARY_PANEL_DATA
//      两个覆盖口；都不给才用 ~/.zcode/… 与 ~/.dsh/… 两个默认根。
//   ⑥ --live 判据适配（2026-11-25 常政御批）：宰相层＋项目本位闸下「无 claimed＝不通」会假红
//      （t-0269 实锚：桥通知进了 kimi 新会话、认领被 bus.ts P-3 闸拒＝设计内）。改为**送达证据
//      即通道通**，认领面按受方身份分形态：闭环（认领回执）／闸挡（duty seat∈宰相层）／未响应
//      （busy 占位等，不判红）／无署名（duty 无条目）。送达证据阶梯：tick delivered[]（署名到
//      duty 会话）＞ state injected[]（无署名）＞ hook debug.log（zcode 受方形态）＞ duty 的
//      bridge_seen_at 刷新（弱证据，判 warn 不判红）；failures[] 命中且无送达痕＝投递失败实锤
//      判红。拿到送达证据后再等 --grace-sec（默认 45s）看认领，到点即按形态收卷。
//
// 用法：
//   node tools/canary-wake.mjs                       # audit 当前 cwd 工作区，三通道
//   node tools/canary-wake.mjs --ws D:/x/y --json    # 机器可读（矩阵/CI 用）
//   node tools/canary-wake.mjs --ws D:/x/y --require-panel   # 值守：面板 stale 也判 fail
//   node tools/canary-wake.mjs --ws D:/x/y --live --from a-1 --to b-2 [--grace-sec 45]   # 真投一单验通道
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const argv = process.argv.slice(2);
const has = (flag) => argv.includes(flag);
const val = (flag, dflt) => {
  const i = argv.indexOf(flag);
  return i >= 0 && i + 1 < argv.length && !argv[i + 1].startsWith("--") ? argv[i + 1] : dflt;
};

const JSON_OUT = has("--json");
const LIVE = has("--live");
const REQUIRE_PANEL = has("--require-panel");
const STALE_SEC = Number(val("--stale-sec", "150")) || 150; // 桥/面板 tick 均 30s → 5 跳容差
const TIMEOUT_SEC = Number(val("--timeout-sec", "180")) || 180;
const GRACE_SEC = Number(val("--grace-sec", "45")) || 45; // 拿到送达证据后再给认领留的窗（宰相层闸挡形态等满此后即收卷）
const PRIME_SEATS = new Set(["右相", "左相", "御史"]); // 宰相层席位名（项目本位闸 P-3 的受方身份）
const WS = slash(path.resolve(val("--ws", process.cwd())));
const CHANNELS = String(val("--channel", "bridge,panel,hook")).split(",").map((s) => s.trim()).filter(Boolean);

function slash(p) { return String(p ?? "").replace(/\\/g, "/"); }
/** 账的稳定键（与桥 config.ledgerKeyOf 同口径：正斜杠＋小写＋去尾斜杠）。**入参是 busDir**。 */
function ledgerKeyOf(busDir) { return slash(busDir).replace(/\/+$/, "").toLowerCase(); }

/**
 * 两通道的「账键」口径**不一样**（2026-11-23 金丝雀实勘，此前无人登记）：
 *   · 桥  state.offsets  键 = busDir（`…/centralsecretariat/.agent-bus`）
 *   · 面板 state.ledgers 键 = **工作区根**（`…/centralsecretariat`，无 .agent-bus）
 * 真实盘上两份文件并存，两种形态各自正确。故本工具**按通道各用各的键**，
 * 并额外做一次交叉回退：精确键取不到时，用另一种形态再找一遍（同 key 语义
 * 在任一通道被将来统一时不会静默失配——失配就会误报「没盯这本账」）。
 */
function pickLedgerEntry(map, wsRoot) {
  if (!map || typeof map !== "object") return { entry: undefined, keyUsed: null, form: null };
  const wsKey = ledgerKeyOf(wsRoot);                   // 面板口径：工作区根
  const busKey = ledgerKeyOf(path.join(wsRoot, ".agent-bus")); // 桥口径：busDir
  if (map[busKey] !== undefined) return { entry: map[busKey], keyUsed: busKey, form: "busDir" };
  if (map[wsKey] !== undefined) return { entry: map[wsKey], keyUsed: wsKey, form: "workspaceRoot" };
  return { entry: undefined, keyUsed: busKey, form: null };
}
function readJson(p) { try { return JSON.parse(fs.readFileSync(p, "utf8")); } catch { return undefined; } }
function ageSec(iso) { const t = Date.parse(iso ?? ""); return Number.isFinite(t) ? (Date.now() - t) / 1000 : null; }
function dshHome() { const e = (process.env.DSH_HOME ?? "").trim(); return e !== "" ? e : path.join(os.homedir(), ".dsh"); }

/** 台账当前段 max seq（坏行容忍——append-only 台账尾行可能残缺） */
function ledgerMaxSeq(busDir) {
  let text;
  try { text = fs.readFileSync(path.join(busDir, "events.jsonl"), "utf8"); } catch { return { maxSeq: 0, rows: 0, missing: true }; }
  let max = 0, rows = 0;
  for (const line of text.split("\n")) {
    if (line.trim() === "") continue;
    rows += 1;
    const m = line.match(/"seq":(\d+)/);
    if (m) { const n = Number(m[1]); if (n > max) max = n; }
  }
  return { maxSeq: max, rows, missing: false };
}

// ── 通道①：桥 ─────────────────────────────────────────────────────────────
function probeBridge() {
  const statePath = path.join(dshHome(), "agent-bus-bridge", "state.json");
  const out = { channel: "桥（dsh-agent-bus-bridge）", path: statePath, severity: "ok", checks: [], notes: [] };
  const st = readJson(statePath);
  if (!st) {
    out.severity = "fail";
    out.checks.push({ name: "state 文件", ok: false, detail: "不存在或不可读——桥未安装／未启动（连状态文件都没有）" });
    return out;
  }
  out.checks.push({ name: "state 文件", ok: true, detail: `schema_version=${st.schema_version}` });
  const a = ageSec(st.updated_at);
  const ageOk = a !== null && a <= STALE_SEC;
  out.checks.push({
    name: "tick 心跳",
    ok: ageOk,
    detail: a === null ? "updated_at 缺失/不可解析（无法判活）" : `${Math.round(a)}s 前（阈值 ${STALE_SEC}s，updated_at=${st.updated_at}）`,
  });
  const picked = pickLedgerEntry(st.offsets, WS);
  const off = picked.entry;
  if (!off) {
    out.checks.push({ name: "本账水位", ok: false, detail: `offsets 无本账键 ${picked.keyUsed}——桥在跑但**没盯这本账**（busDirs 未声明，属静默失效）` });
  } else {
    const lm = ledgerMaxSeq(path.join(WS, ".agent-bus"));
    const lag = Math.max(0, lm.maxSeq - Number(off.lastSeq ?? 0));
    out.checks.push({
      name: "本账水位",
      ok: !lm.missing,
      detail: lm.missing
        ? "本账 events.jsonl 读不到"
        : `lastSeq=${off.lastSeq} 台账 maxSeq=${lm.maxSeq} 滞后=${lag}（1-2 条＝正常 tick 间隙；持续大滞后＝桥读不动）`,
    });
    if (lag > 50) out.notes.push(`桥水位滞后 ${lag} 条——超 50 条值得看一眼 bridge.log`);
  }
  const pend = Array.isArray(st.pending) ? st.pending.length : 0;
  out.checks.push({ name: "待补投队列", ok: pend < 20, detail: `pending=${pend}（长期堆积＝投递一直失败，每 tick 重试）` });
  out.meta = { lastSeq: off?.lastSeq ?? null, pending: pend, updatedAt: st.updated_at ?? null };
  if (out.checks.some((c) => !c.ok)) out.severity = "fail";
  return out;
}

// ── 通道②：面板 ───────────────────────────────────────────────────────────
function panelDataDirs() {
  // 面板数据根因宿主而异（zcode: ~/.zcode/cli/plugins/data；dsh 侧可能在 ~/.dsh/plugins/data），
  // 且多实例/多 home 部署不止一处——故给覆盖口（--panel-data-dir 可重复，或 env CANARY_PANEL_DATA
  // 按 path.delimiter 分隔）。覆盖为空数组时退回宿主默认两处。
  const override = [];
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === "--panel-data-dir" && i + 1 < argv.length && !argv[i + 1].startsWith("--")) override.push(argv[i + 1]);
  }
  const fromEnv = String(process.env.CANARY_PANEL_DATA ?? "").split(path.delimiter).map((x) => x.trim()).filter(Boolean);
  const roots = override.length > 0 ? override : fromEnv.length > 0 ? fromEnv
    : [path.join(os.homedir(), ".zcode", "cli", "plugins", "data"), path.join(os.homedir(), ".dsh", "plugins", "data")];
  const dirs = [];
  for (const r of roots) {
    let names;
    try { names = fs.readdirSync(r); } catch { continue; }
    for (const n of names) if (n.startsWith("bus-panel@")) dirs.push({ plugin: n, file: path.join(r, n, "bus-panel-state.json") });
  }
  return dirs;
}

function probePanel() {
  const out = { channel: "面板（zcode-bus-panel）", severity: "ok", checks: [], notes: [] };
  const dirs = panelDataDirs();
  if (dirs.length === 0) {
    out.severity = REQUIRE_PANEL ? "fail" : "warn";
    out.path = null;
    out.checks.push({ name: "面板数据目录", ok: false, detail: "~/.zcode/cli/plugins/data 下无 bus-panel@* ——面板未安装" });
    return out;
  }
  const d = dirs[0];
  out.path = d.file;
  out.plugin = d.plugin;
  const st = readJson(d.file);
  if (!st) {
    out.severity = REQUIRE_PANEL ? "fail" : "warn";
    out.checks.push({ name: "state 文件", ok: false, detail: `${d.file} 不存在或不可读——从未开过面板（随用随开＝设计内）` });
    return out;
  }
  const log = Array.isArray(st.log) ? st.log : [];
  const last = log.length > 0 ? log[log.length - 1] : null;
  const a = ageSec(last?.ts);
  const ageOk = a !== null && a <= STALE_SEC;
  out.checks.push({
    name: "tick 心跳",
    ok: ageOk,
    detail: a === null
      ? "log 环形为空/末跳无 ts（无法判活）"
      : `${Math.round(a)}s 前（阈值 ${STALE_SEC}s，末跳 phase=${last?.phase ?? "?"}）`,
  });
  const picked = pickLedgerEntry(st.ledgers, WS);
  const led = picked.entry;
  if (!led) {
    out.checks.push({ name: "本账水位", ok: false, detail: `ledgers 无本账键 ${picked.keyUsed}——面板在跑但没盯这本账` });
  } else {
    const lm = ledgerMaxSeq(path.join(WS, ".agent-bus"));
    out.checks.push({
      name: "本账水位",
      ok: !lm.missing,
      detail: lm.missing ? "本账 events.jsonl 读不到" : `lastSeq=${led.lastSeq} 台账 maxSeq=${lm.maxSeq}（fresh=${led.fresh ?? "?"}）`,
    });
    out.meta = { lastSeq: led.lastSeq ?? null, lastTs: last?.ts ?? null, logLen: log.length };
  }
  if (!ageOk) {
    out.severity = REQUIRE_PANEL ? "fail" : "warn";
    out.notes.push("面板心跳超阈值。已知歧义（限界①）：面板「开过后关掉」与「卡死」在文件面长得一样——本工具不据此断言故障，硬判请加 --require-panel。");
  } else if (out.checks.some((c) => !c.ok)) {
    out.severity = "fail";
  }
  return out;
}

// ── 通道③：hook（配置面；真跑没跑只有 --live 能答）──────────────────────
function probeHook() {
  const out = { channel: "hook（收轮唤醒）", severity: "ok", checks: [], notes: [] };
  // cue 模板路径可覆盖（--cue-template）：自测要造「模板缺失」现场，又绝不能改真仓文件
  // （同仓他人在改，改名式夹具会连坐——t-0176 教训同族）。
  const cuePath = val("--cue-template", path.join(ROOT, "templates", "cue-总线唤醒.md"));
  const cueOk = fs.existsSync(cuePath);
  out.checks.push({ name: "cue 模板在位", ok: cueOk, detail: cueOk ? cuePath : `${cuePath} 缺失——hook 的剧本源断了（H1）` });

  // zcode：~/.zcode/cli/config.json → hooks.enabled && events.Stop[].hooks[].args 含 bus-stop-hook.mjs
  const zcodeCfgPath = path.join(os.homedir(), ".zcode", "cli", "config.json");
  const zc = readJson(zcodeCfgPath);
  if (!zc) {
    out.checks.push({ name: "zcode Stop-hook", ok: false, detail: `${zcodeCfgPath} 读不到` });
  } else {
    const enabled = zc.hooks?.enabled !== false;
    const stops = Array.isArray(zc.hooks?.events?.Stop) ? zc.hooks.events.Stop : [];
    const cmds = [];
    for (const grp of stops) for (const h of grp?.hooks ?? []) cmds.push([h?.command, ...(Array.isArray(h?.args) ? h.args : [])].filter(Boolean).join(" "));
    const hit = cmds.find((c) => c.includes("bus-stop-hook.mjs"));
    const scriptOk = hit !== undefined && fs.existsSync(path.join(ROOT, "tools", "bus-stop-hook.mjs"));
    out.checks.push({
      name: "zcode Stop-hook",
      ok: enabled && scriptOk,
      detail: !enabled ? "hooks.enabled=false ——唤醒通道被总开关关掉" : scriptOk ? hit : `Stop 事件未挂 bus-stop-hook.mjs（现有 ${cmds.length} 条）`,
    });
  }

  // kimi：~/.kimi-code/config.toml → [[hooks]] event="Stop" command 含 kimi-bus-stop-hook.mjs
  const kimiPath = path.join(os.homedir(), ".kimi-code", "config.toml");
  let kimiText = "";
  try { kimiText = fs.readFileSync(kimiPath, "utf8"); } catch { /* 未装 kimi */ }
  if (kimiText === "") {
    out.checks.push({ name: "kimi Stop-hook", ok: true, detail: `${kimiPath} 不存在（未装 kimi＝不适用，不计 fail）` });
    out.notes.push("kimi 通道未安装——若本机本应跑 kimi，这条要当红看。");
  } else {
    const blocks = kimiText.split(/^\[\[hooks\]\]\s*$/m).slice(1);
    const stops = blocks.filter((b) => /^\s*event\s*=\s*"Stop"/m.test(b));
    const hit = stops.find((b) => /kimi-bus-stop-hook\.mjs/.test(b));
    const scriptOk = hit !== undefined && fs.existsSync(path.join(ROOT, "tools", "kimi-bus-stop-hook.mjs"));
    out.checks.push({
      name: "kimi Stop-hook",
      ok: scriptOk,
      detail: scriptOk ? "event=Stop → kimi-bus-stop-hook.mjs 在位" : `Stop 块未挂 kimi-bus-stop-hook.mjs（Stop 块 ${stops.length} 个）`,
    });
  }
  out.notes.push("dsh 宿主无 Stop-hook 通道（设计现状：靠工作区 AGENTS.md 每轮强制 bus_status 同步）——「不适用」，不计 fail。");
  if (out.checks.some((c) => !c.ok)) out.severity = "fail";
  return out;
}

// ── --live：真发靶单，看回执 ──────────────────────────────────────────────
function busPort() {
  const lock = readJson(path.join(os.homedir(), ".agent-bus", "bus.lock"));
  return lock?.port ?? readJson(path.join(os.homedir(), ".agent-bus", "config.json"))?.port ?? 17341;
}

function tokenOf(agentId) {
  const home = path.join(os.homedir(), ".agent-bus");
  const pr = readJson(path.join(home, "principals.json"));
  const hit = (pr?.issued ?? []).find((i) => i?.agent_id === agentId && typeof i?.token === "string");
  if (hit?.token) return hit.token;
  // #12 哈希化 v2（3d2cdcf）双读：issued[] 只落 token_hash，明文真源＝tokens.json（key=`<ide>:<name>`）。
  // 金丝雀是第五消费面（2026-12-03 值守巡检实锚：--live 全数 exit 2「token 找不到」的回归面补课）。
  const principal = (pr?.principals ?? []).find((p) => p?.agent_id === agentId);
  const issued = (pr?.issued ?? []).find((i) => i?.agent_id === agentId);
  const ide = principal?.ide ?? issued?.ide;
  const name = issued?.name ?? principal?.name;
  if (ide && name) {
    const tk = readJson(path.join(home, "tokens.json"))?.tokens?.[`${ide}:${name}`];
    if (typeof tk?.token === "string") return tk.token;
  }
  return undefined;
}

async function connectMcp(port, token) {
  const dist = path.join(ROOT, "server", "node_modules", "@modelcontextprotocol", "client", "dist");
  const mod = await import(pathToFileURL(path.join(dist, "index.mjs")).href);
  const transport = new mod.StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/mcp`), {
    requestInit: { headers: { Authorization: `Bearer ${token}` } },
  });
  const client = new mod.Client({ name: "canary-wake", version: "0.1.0" });
  await client.connect(transport);
  return client;
}

function toolPayload(res) {
  // 总线契约（server/src/tools.ts:37 wrapToolResult）：content[0]=骨架档紧凑单行（非 JSON）、
  // content[1]=操作结果 JSON（可省）、structuredContent=骨架档 digest 本体。
  // 2026-11-24 金丝雀首跑 live 栽here：旧实现优先取 structuredContent＝恒拿骨架档（无 task_id），
  // 真操作结果在 content[1] 被短路——单已建出（t-0193 实锚）却报「未回 task_id」。
  // 修法：合并 content 里所有可解析 JSON 段（骨架档紧凑行非 JSON 自然跳过），structuredContent 兜底。
  const out = {};
  for (const c of res?.content ?? []) {
    if (c?.type !== "text") continue;
    try {
      const j = JSON.parse(c.text);
      if (j && typeof j === "object" && !Array.isArray(j)) Object.assign(out, j);
    } catch { /* 紧凑单行非 JSON，跳过 */ }
  }
  if (Object.keys(out).length > 0) return out;
  if (res && typeof res === "object" && res.structuredContent) return res.structuredContent;
  return {};
}

/** 台账里找某任务的认领行；agentId 缺省＝任意认领方（判「链内活性」用） */
function findClaim(busDir, taskId, agentId) {
  let text;
  try { text = fs.readFileSync(path.join(busDir, "events.jsonl"), "utf8"); } catch { return null; }
  for (const line of text.split("\n")) {
    if (!line.includes('"task.claimed"') || !line.includes(taskId)) continue;
    try {
      const o = JSON.parse(line);
      if (o.kind === "task.claimed" && o.task_id === taskId && (agentId === undefined || o.agent_id === agentId)) return o;
    } catch { /* 坏行 */ }
  }
  return null;
}

// ── 送达证据阶梯（2026-11-25 御批适配：通道通与否看送达，认领面另按身份收卷）────
/** duty.json 里某 agent 的当值条目（bridge 投递署名的唯一对照面；找不到＝未点卯/已挂印） */
function readDuty(homeDir, agentId) {
  const d = readJson(path.join(homeDir, ".agent-bus", "duty.json"));
  const arr = Array.isArray(d?.duty) ? d.duty : Array.isArray(d) ? d : [];
  return arr.find((e) => e?.agent_id === agentId) ?? null;
}

/** 只读文件尾部（bridge.log 只增不减，逐轮全读是浪费；尾部截断的半行 parse 失败自然跳过） */
function readTail(p, maxBytes = 1024 * 1024) {
  try {
    const st = fs.statSync(p);
    const fd = fs.openSync(p, "r");
    try {
      const start = Math.max(0, st.size - maxBytes);
      const len = st.size - start;
      const buf = Buffer.alloc(len);
      fs.readSync(fd, buf, 0, len, start);
      return buf.toString("utf8");
    } finally { fs.closeSync(fd); }
  } catch { return ""; }
}

/** tick 行文本 → JSON（行格式 `ISO [agent-bus-bridge] tick {…}`，取首个 { 起解析） */
function parseTickJson(line) {
  const i = line.indexOf("{");
  if (i < 0) return null;
  try { return JSON.parse(line.slice(i)); } catch { return null; }
}

/** 递归收集 tick JSON 里 delivered/failures/deferred 三类数组中命中 taskId 的条目 */
function collectFromTick(node, taskId, out = []) {
  if (!node || typeof node !== "object") return out;
  for (const [k, v] of Object.entries(node)) {
    if (Array.isArray(v) && (k === "delivered" || k === "failures" || k === "deferred")) {
      for (const it of v) if (it && typeof it === "object" && it.taskId === taskId) out.push({ array: k, item: it });
    } else if (v && typeof v === "object") {
      collectFromTick(v, taskId, out);
    }
  }
  return out;
}

/**
 * 找「本单送达受方」的证据，按阶梯取最强一档：
 *   ① tick delivered[]（有署名：sessionId 对 duty 会话）
 *   ② state injected[]（无署名：duty 无条目时署名核不了）
 *   ③ hook debug.log（zcode 受方形态——桥不路由 zcode，Stop-hook 直投）
 *   ④ duty.bridge_seen_at 晚于投单时刻（弱证据：桥扫过本账新事件，但无本单痕——判 warn）
 * failures[] 命中且以上全无＝投递失败实锤。注：不递归进 delivered 条目内部（防自引用）。
 */
function findDelivery({ homeDir = os.homedir(), dshDir = dshHome(), busDir, taskId, agentId, sinceMs }) {
  const out = { hit: false, kind: null, via: null, at: null, ageSec: null, sessionId: null, note: null,
                duty: null, failuresHit: null, seenFresh: false, seenAgeSec: null };
  const duty = readDuty(homeDir, agentId);
  out.duty = duty;
  const dutySession = duty?.session_id ?? null;

  const lines = readTail(path.join(dshDir, "agent-bus-bridge", "bridge.log")).split("\n");
  const hits = [];
  let failItem = null;
  for (let i = lines.length - 1; i >= 0 && hits.length === 0; i--) {
    const line = lines[i];
    if (!line.includes(taskId)) continue;
    const tick = parseTickJson(line);
    if (!tick) continue;
    // kimi.delivered[] 条目不带 at——取 tick 行首时间戳兜底（行格式 `ISO [agent-bus-bridge] …`）
    const lineTs = (line.match(/^(\d{4}-\d{2}-\d{2}T[^\s]+)/) ?? [])[1] ?? null;
    for (const { array, item } of collectFromTick(tick, taskId)) {
      if (array === "delivered") hits.push({ lineTs, ...item });
      else if (array === "failures" && failItem === null) failItem = item;
    }
  }
  if (hits.length > 0) {
    const last = hits[hits.length - 1];
    out.hit = true;
    out.kind = "tick-delivered";
    out.via = "桥 tick delivered[]";
    out.at = last.at ?? last.lineTs ?? null;
    out.ageSec = out.at !== null ? ageSec(out.at) : null;
    out.sessionId = last.sessionId ?? null;
    if (dutySession && out.sessionId && out.sessionId !== dutySession) {
      out.note = `送达会话与 duty 现指会话不同（log=${String(out.sessionId).slice(0, 18)}… duty=${String(dutySession).slice(0, 18)}…）——投递后换绑的旧痕，如实注记`;
    }
    return out;
  }
  if (failItem !== null) {
    out.failuresHit = String(failItem.error ?? failItem.reason ?? JSON.stringify(failItem)).slice(0, 160);
    // 不急着判红：桥有 pending 重试，可能下一 tick 重投成功——交给轮询循环再等一个 grace
  }
  const st = readJson(path.join(dshDir, "agent-bus-bridge", "state.json"));
  const inj = (Array.isArray(st?.injected) ? st.injected : []).find((r) => r?.taskId === taskId);
  if (inj) {
    out.hit = true;
    out.kind = "injected";
    out.via = "桥 state injected[]";
    out.at = inj.at ?? null;
    out.ageSec = out.at !== null ? ageSec(out.at) : null;
    return out;
  }
  const hookLog = readTail(path.join(homeDir, ".agent-bus", "hook-state", "debug.log"), 256 * 1024);
  if (hookLog.includes(taskId)) {
    out.hit = true;
    out.kind = "hook";
    out.via = "hook debug.log";
    return out;
  }
  const seen = duty?.bridge_seen_at ? Date.parse(duty.bridge_seen_at) : NaN;
  if (Number.isFinite(seen) && seen > sinceMs) {
    out.seenFresh = true;
    out.seenAgeSec = (Date.now() - seen) / 1000;
  }
  return out;
}

/**
 * live 收卷判读（纯函数，自测主战场）。返回 {ok, severity, form, detail} 或 null（证据未定，轮询继续）。
 * 认领面按受方身份分形态——宰相层当值受项目本位闸＝设计内不发生，不再当红。
 */
function classifyLive({ claim, delivery, waitedSec, to }) {
  if (claim) {
    if (claim.agent_id === to) {
      return { ok: true, severity: "ok", form: "closed-loop",
        detail: `闭环全通：认领回执 ${waitedSec}s 到达（seq=${claim.seq}，认领方 ${claim.agent_id}）——投递＋认领两跳今天都通` };
    }
    return { ok: true, severity: "ok", form: "claim-other",
      detail: `通道通：本单 ${waitedSec}s 内被 ${claim.agent_id} 认领——链内活性实锤；受方 ${to} 未接（busy 占位或身份闸，认领面按受方身份分形态）` };
  }
  if (!delivery) return null;
  if (delivery.failuresHit && !delivery.hit) {
    return { ok: false, severity: "fail", form: "delivery-failed",
      detail: `投递失败实锤：桥 failures[] 有本单（${delivery.failuresHit}）且无送达痕——通知没送到受方` };
  }
  if (delivery.hit) {
    const seat = delivery.duty?.seat ?? null;
    const atTxt = delivery.ageSec !== null ? `${Math.round(delivery.ageSec)}s 前` : "（时刻未知）";
    const viaTxt = `${delivery.via}${delivery.sessionId ? `，session=${String(delivery.sessionId).slice(0, 18)}…` : ""}${delivery.note ? `；${delivery.note}` : ""}`;
    if (seat && PRIME_SEATS.has(seat)) {
      return { ok: true, severity: "ok", form: "delivered-gated",
        detail: `通道通：送达证据 ${viaTxt}（${atTxt}，duty seat=${seat}）——认领面不发生＝设计内：宰相层当值受项目本位闸（bus.ts P-3 认领拦截，项目内普通任务由本项目池席承担），认领面按受方身份分形态` };
    }
    if (seat) {
      return { ok: true, severity: "ok", form: "delivered-no-claim",
        detail: `通道通：送达证据 ${viaTxt}（${atTxt}，duty seat=${seat}）——认领面未响应（busy 占位／待池席身份等形态；通道面已证通不判红，受方若本应接单值得人工看一眼）` };
    }
    return { ok: true, severity: "ok", form: "delivered-unattributed",
      detail: `通道通（无受方署名）：送达证据 ${viaTxt}（${atTxt}）——duty 无 ${to} 条目（未点卯或已挂印），署名核不了；认领面不判` };
  }
  if (delivery.seenFresh) {
    return { ok: true, severity: "warn", form: "seen-only",
      detail: `送达痕未找到，但 duty.bridge_seen_at 已刷新（${Math.round(delivery.seenAgeSec ?? 0)}s 前，晚于投单时刻）＝桥扫过本账新事件——本单投递痕可能被 log/state 滚动覆盖。判 warn 不判红（通道大概率通）` };
  }
  return null;
}

/** 哪条通道把这张单送到的（桥 injected ／ 面板 sent ／ hook debug.log） */
function channelEvidence(taskId) {
  const ev = {};
  const bst = readJson(path.join(dshHome(), "agent-bus-bridge", "state.json"));
  const inj = (bst?.injected ?? []).filter((r) => r?.taskId === taskId);
  ev.bridge = inj.length > 0 ? { hit: true, at: inj[inj.length - 1].at, ledgerKey: inj[inj.length - 1].ledgerKey ?? null } : { hit: false };
  const dirs = panelDataDirs();
  const pst = dirs.length > 0 ? readJson(dirs[0].file) : undefined;
  const sent = pst?.sent?.[taskId];
  ev.panel = sent ? { hit: true, at: sent.at, via: sent.via ?? null } : { hit: false };
  const hookLog = path.join(os.homedir(), ".agent-bus", "hook-state", "debug.log");
  let hookHit = null;
  try {
    for (const line of fs.readFileSync(hookLog, "utf8").split("\n")) if (line.includes(taskId)) hookHit = line;
  } catch { /* 无日志 */ }
  ev.hook = hookHit ? { hit: true, sample: hookHit.slice(0, 240) } : { hit: false };
  return ev;
}

async function runLive() {
  const from = val("--from");
  const to = val("--to");
  if (!from || !to) {
    console.error("✘ --live 必须同时给 --from <agent_id> 与 --to <agent_id>：本档会**真的叫醒一个会话**，不给双参数就发＝手滑打扰。");
    process.exit(2);
  }
  if (from === to) { console.error("✘ --from 与 --to 不能相同（总线拒 to-self）。"); process.exit(2); }
  const fromToken = tokenOf(from);
  if (!fromToken) { console.error(`✘ 名册 issued[] 里找不到 ${from} 的 token（bus_seats 可查在编名单）。`); process.exit(2); }
  const port = busPort();
  const busDir = path.join(WS, ".agent-bus");
  const report = { mode: "live", ws: WS, from, to, port, steps: [], severity: "ok" };
  let client;
  let taskId;
  try {
    client = await connectMcp(port, fromToken);
    report.steps.push({ step: "connect", ok: true, detail: `MCP 连上 127.0.0.1:${port}/mcp（as ${from}）` });
    const intent = `[canary] 唤醒链金丝雀投递自检 ${new Date().toISOString()}。**请勿执行实际工作**：本单唯一目的是验「投递→叫醒→认领」这条链今天通不通。收到即算全功，金丝雀会自动取消本单；若你已认领，直接 bus_complete 收尾即可，不需要任何代码动作。`;
    const dres = toolPayload(await client.callTool({ name: "bus_delegate", arguments: { to, intent, ttl: 300, workspace_root: WS } }));
    taskId = dres.task_id;
    if (!taskId) throw new Error(`bus_delegate 未回 task_id：${JSON.stringify(dres).slice(0, 300)}`);
    report.task_id = taskId;
    report.steps.push({ step: "delegate", ok: true, detail: `靶单 ${taskId} 已发往 ${to}（intent 首标 [canary]，ttl=300s）` });

    // 等待循环：认领回执（最强）或送达证据（御批适配）先到先收；送达证据后再等 grace 看认领
    const t0 = Date.now();
    let claim = null;
    let delivery = null;
    let evidenceAt = null;
    while (Date.now() - t0 < TIMEOUT_SEC * 1000) {
      claim = findClaim(busDir, taskId); // 任意认领方——被别人抢走也是链内活性
      if (claim) break;
      if (!delivery?.hit && !delivery?.seenFresh) {
        delivery = findDelivery({ busDir, taskId, agentId: to, sinceMs: t0 });
        if (delivery.hit || delivery.failuresHit) evidenceAt = evidenceAt ?? Date.now();
      }
      if (evidenceAt !== null && Date.now() - evidenceAt >= GRACE_SEC * 1000) break;
      if (delivery?.seenFresh && !delivery?.hit) break; // 弱证据即收卷（warn），不空耗满窗
      await new Promise((r) => setTimeout(r, 2000));
    }
    const waitedSec = Math.round((Date.now() - t0) / 1000);
    const verdict = classifyLive({ claim, delivery, waitedSec, to })
      ?? { ok: false, severity: "fail", form: "silent",
           detail: `${TIMEOUT_SEC}s 内无送达证据亦无认领——投递链不通（先看上方 audit：桥 tick／水位；再看 duty.json ${to} 条目指向哪个会话）` };
    if (verdict.severity === "fail") report.severity = "fail";
    report.delivery = { form: verdict.form, severity: verdict.severity, kind: delivery?.kind ?? null };
    report.steps.push({ step: "delivery", ok: verdict.ok, detail: verdict.detail });
    report.channels = channelEvidence(taskId);
    const hitCh = Object.entries(report.channels).filter(([, v]) => v.hit).map(([k]) => k);
    report.steps.push({
      step: "channel",
      ok: hitCh.length > 0,
      detail: hitCh.length > 0 ? `送达证据通道：${hitCh.join(" / ")}` : "三通道均无本单送达记录（可能是 hook 直投，或 state 已滚动覆盖）",
    });
  } catch (e) {
    report.severity = "fail";
    report.steps.push({ step: "error", ok: false, detail: String(e?.message ?? e).slice(0, 400) });
  } finally {
    // 收尾：delegator 取消靶单（不留垃圾单——污染台账的代价比一次 cancel 高得多）
    if (client && taskId) {
      try {
        const cres = toolPayload(await client.callTool({ name: "bus_cancel", arguments: { task_id: taskId, reason: "canary 自检收尾（金丝雀靶单不留痕）", workspace_root: WS } }));
        report.steps.push({ step: "cancel", ok: cres.ok !== false, detail: `靶单 ${taskId} 已取消（already_cancelled=${cres.already_cancelled ?? "?"}）` });
      } catch (e) {
        report.severity = "fail";
        report.steps.push({ step: "cancel", ok: false, detail: `取消失败（**请手工取消 ${taskId}**）：${String(e?.message ?? e).slice(0, 200)}` });
      }
    }
    try { await client?.close?.(); } catch { /* 关不上不影响结论 */ }
  }
  return report;
}

// ── 主流程 ────────────────────────────────────────────────────────────────
const PROBES = { bridge: probeBridge, panel: probePanel, hook: probeHook };

function render(channels) {
  const lines = [];
  const P = (s = "") => lines.push(s);
  P("═".repeat(78));
  P("唤醒链金丝雀 · audit（只读，不发请求不打扰会话）");
  P(`工作区：${WS}`);
  P(`阈值：${STALE_SEC}s（桥/面板 tick 均 30s）　通道：${CHANNELS.join(",")}`);
  P("═".repeat(78));
  for (const c of channels) {
    const mark = c.severity === "ok" ? "✓" : c.severity === "warn" ? "⚠" : "✘";
    P("");
    P(`${mark} ${c.channel}　[${c.severity}]`);
    if (c.path) P(`   ${c.path}`);
    for (const k of c.checks) P(`   ${k.ok ? "·" : "!"} ${k.name}：${k.detail}`);
    for (const n of c.notes) P(`   ※ ${n}`);
  }
  const fails = channels.filter((c) => c.severity === "fail").length;
  const warns = channels.filter((c) => c.severity === "warn").length;
  P("");
  P("─".repeat(78));
  P(fails === 0
    ? `结论：无 fail（warn ${warns}）——三通道配置与心跳面未见静默失效。`
    : `结论：${fails} 个通道 fail（warn ${warns}）——见上方 ! 行。`);
  P("注意：本档只验「产物/配置在位且心跳新鲜」，**不验投递真通**；要验真通跑 --live --from <id> --to <id>（会真的叫醒会话）。");
  return lines.join("\n");
}

// ── 入口守卫＋导出 ────────────────────────────────────────────────────────
// 自测（test-canary-wake.mjs）要 import 本文件的判定纯函数造负例夹具——脚本直跑行为不变，
// 被导入时不执行主流程（判定逻辑是红/绿的主战场，必须能被夹具咬）。
const IS_MAIN = (() => {
  try {
    return path.resolve(process.argv[1] ?? "").toLowerCase() === path.resolve(fileURLToPath(import.meta.url)).toLowerCase();
  } catch { return false; }
})();

const channels = [];
if (IS_MAIN) {
  for (const name of CHANNELS) {
    const fn = PROBES[name];
    if (!fn) { console.error(`✘ 未知通道 ${name}（可选 ${Object.keys(PROBES).join("/")}）`); process.exit(2); }
    channels.push(fn());
  }

  if (LIVE) {
    const live = await runLive();
    if (JSON_OUT) console.log(JSON.stringify({ audit: channels, live }, null, 2));
    else {
      console.log(render(channels));
      console.log("");
      console.log("═".repeat(78));
      console.log(`唤醒链金丝雀 · --live（真发靶单，from=${live.from} → to=${live.to}）`);
      console.log("═".repeat(78));
      for (const s of live.steps) console.log(`   ${s.ok ? "✓" : "✘"} ${s.step}：${s.detail}`);
      console.log("");
      const conclusion = live.severity === "fail" ? "结论：投递链**不通**——见上方 ✘ 行。"
        : live.delivery?.form === "closed-loop" ? "结论：投递链真通（闭环：认领回执到达）。"
        : live.delivery?.severity === "warn" ? "结论：通道大概率通（仅弱证据，见 delivery 行的 ⚠ 注记）。"
        : "结论：投递链通（送达证据到达；认领面按受方身份分形态，见 delivery 行）。";
      console.log(conclusion);
    }
    process.exit(live.severity === "fail" || channels.some((c) => c.severity === "fail") ? 1 : 0);
  }

  if (JSON_OUT) console.log(JSON.stringify({ audit: channels }, null, 2));
  else console.log(render(channels));
  process.exit(channels.some((c) => c.severity === "fail") ? 1 : 0);
}

export { findClaim, findDelivery, classifyLive, readDuty, parseTickJson, collectFromTick };
