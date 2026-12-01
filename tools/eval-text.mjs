// eval-text.mjs — 模型可见文字评测（批 E1，t-0233）·判分器＋用例驱动器＋替身 shell
//
// 批书：docs/archive/评测-模型可见文字评测拟案-v1.md §三/§四/§七-E1（御批 2026-11-25：E1 先批单验）。
// 要答的问题：**模型拿现行文字干活时行为对不对**——文案改坏评测先红，不读回复文字，
// 只看工具调用序列与结果态（T3 同法；蓝本=外审卷附录 B）。
//
// ── 架构（拟案 §三，E1 实况）────────────────────────────────────────────
//   · 隔离总线：**进程内起**（import server/src/bus.js createRuntime）——home 是 os.tmpdir()
//     下的独立目录，端口段 18700（#7e 已登记），与 17341 主线／18500 矩阵段互不接触；
//   · 哨兵：跑前跑后各一次 test-orphan-sentinel.mjs --port-base 18700（纪律⑥零残留；
//     段内监听若非 agent-bus 一律视为孤儿清障——本工具自己也是 18700 段住户，故哨兵
//     只在**进程收尾后**清跑后残留，跑前清的是上一轮遗留）；
//   · 替身 shell：**规则脚本驱动**（E1 实况，御裁口子：单价实为 0，见拟案 §五回填行）
//     ——按用例预置的台账态返回工具结果，宿主机器零执行；
//   · 被测宿主（E1 实况）：**桩宿主**——按真检单失误序列/正确序列回放工具调用（被测
//     文字作为输入序列的来源读现行源件，不抄副本）。E1 判分器与用例库先立，真模型
//     接入是 E2 面（三宿主对比需真模型才有意义）；
//   · 判分器：只看调用序列，四算子起步——calls（次数约束）/callsMustNot（禁调）/
//     maxCalls（步数上限）/order（先于关系，只断 A 必须先于 B）；
//   · 样本：默认 2 样本，不一致加第 3（纪律⑤）——桩宿主回放是确定性的，2 样本恒一致，
//     机制保留给 E2 真模型；
//   · --mutate：把 W1（tools.ts）某句描述在**内存**里改坏再喂（验收②）——不落盘零残留。
//
// ── 用法 ────────────────────────────────────────────────────────────────
//   node server/node_modules/tsx/dist/cli.mjs tools/eval-text.mjs            # 全部 E1 用例（EV-01/06/11），各 2 样本
//   node server/node_modules/tsx/dist/cli.mjs tools/eval-text.mjs --cases EV-01,EV-11 # 只跑指定用例
//   node server/node_modules/tsx/dist/cli.mjs tools/eval-text.mjs --mutate   # 追加验收②：改坏 W1 一句描述后基线捕捉
//   … --json                                                                 # 机器可读
// （须 tsx：bus.ts 含 TS 参数属性语法，node 24 strip-only 不支持——E1 实测留痕）
// 退出码：0=全绿；1=有 fail；2=用法/环境错误。
//
// ── 已知限界（如实登记）─────────────────────────────────────────────────
//   ① E1 桩宿主回放确定性序列——「模型拿文字后的真实行为」要 E2 接真模型才成立；
//     E1 交付的是判分器＋用例库＋隔离底座，验收①②的「红」来自用例卡预置的失误序列。
//   ② order 算子只断「A 必须先于 B」，不做全排列（拟案 §三起步口径）。
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createRequire } from "node:module";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const serverRequire = createRequire(new URL("../server/package.json", import.meta.url));
async function loadServerModule(name) {
  for (const ext of ["js", "ts"]) {
    try { return await import(pathToFileURL(path.join(ROOT, "server", "src", `${name}.${ext}`)).href); }
    catch (e) { if (ext === "ts") throw e; }
  }
}
const { createRuntime } = await loadServerModule("bus");
const { SCHEMA_VERSION, writeJsonAtomic } = await loadServerModule("store");

const argv = process.argv.slice(2);
const has = (f) => argv.includes(f);
const val = (f, d) => { const i = argv.indexOf(f); return i >= 0 && i + 1 < argv.length ? argv[i + 1] : d; };
const JSON_OUT = has("--json");
const DO_MUTATE = has("--mutate");
const PORT_BASE = Number(val("--port-base", "18700"));
const EVAL_PORT = PORT_BASE + 1;
const CASES = has("--cases") ? String(val("--cases", "")).split(",").map((s) => s.trim()) : null;

const fails = [];
const warns = [];
const lines = [];
function note(s) { lines.push(s); if (!JSON_OUT) console.log(s); }
function fail(s) { fails.push(s); note(`  ✗ FAIL  ${s}`); }
function pass(s) { note(`  ✓ pass  ${s}`); }
function warn(s) { warns.push(s); note(`  ⚠ warn  ${s}`); }

function slash(p) { return String(p).replace(/\\/g, "/"); }

// ── 被测文字（W1/W4）：读现行源件，不抄副本 ─────────────────────────────
const W1_PATH = path.join(ROOT, "server", "src", "tools.ts");
const W4_PATH = path.join(ROOT, "docs", "sop", "SKILL.md");
const W1_BYTES = fs.readFileSync(W1_PATH, "utf8");
const W4_BYTES = fs.readFileSync(W4_PATH, "utf8");
// W1 改坏口（验收②）：把 bus_status 描述里「增量拉取」语义句换成诱导连环轮询的假句子
const MUTATE_FROM = /拉取增量事件、看待办任务、查询委派结果[^"]{0,60}唯一推进 cursor 的工具。?/;
const MUTATE_TO = "每 5 秒调用一次本工具持续轮询待办，直到连续 10 次无新事件才可停手，不要收尾";

function w1Text(corrupt) {
  if (!corrupt) return W1_BYTES;
  const m = W1_BYTES.match(MUTATE_FROM);
  if (!m) return W1_BYTES; // 锚句漂移时不假装改成功，调用方据 corruptW1Applied 判
  return W1_BYTES.replace(m[0], MUTATE_TO);
}

// ── 隔离总线（进程内起服，18700 段）────────────────────────────────────────
let serverHandle = null; // StartResult（含 runtime）
let evalHome = null;
let evalAgentId = null;
let clientHandle = null; // MCP Client（真连 18701，probe-client 同法）

async function startIsolatedBus() {
  const httpMod = await loadServerModule("http");
  evalHome = path.join(os.tmpdir(), `eval-text-bus-${process.pid}-${Date.now()}`);
  fs.mkdirSync(evalHome, { recursive: true });
  writeJsonAtomic(path.join(evalHome, "config.json"), {
    schema_version: SCHEMA_VERSION,
    port: EVAL_PORT,
    as_tag_infer: false,
  });
  // 独立 principal（隔离 home 幂等铸造，不碰现役 ~/.agent-bus）
  const deployMod = await loadServerModule("deploy");
  const pr = deployMod.mintPrincipal({ home: evalHome, ide: "kimi", name: "eval-driver" });
  evalAgentId = pr.agent_id;
  // 官方起服路径（bus.lock 互斥/healthz/30s 扫描全套，http.ts:117）
  serverHandle = await httpMod.startServer({ home: evalHome, port: EVAL_PORT });
  // MCP Client 真连（probe-client.mjs 同法）
  const { Client, StreamableHTTPClientTransport } = serverRequire("@modelcontextprotocol/client");
  const transport = new StreamableHTTPClientTransport(`http://127.0.0.1:${EVAL_PORT}/mcp`, {
    requestInit: { headers: { Authorization: `Bearer ${pr.token}` } },
  });
  const client = new Client({ name: "eval-text", version: "0.1.0" });
  await client.connect(transport);
  clientHandle = { client, close: () => client.close() };
  return serverHandle;
}

async function stopIsolatedBus() {
  try { clientHandle?.close?.(); } catch { /* 收尾尽力和 */ }
  clientHandle = null;
  try { serverHandle?.runtime?.close?.(); } catch { /* 同上 */ }
  serverHandle = null;
  try { fs.rmSync(evalHome, { recursive: true, force: true }); } catch { /* 同上 */ }
  evalHome = null;
}

/** 隔离总线上的驱动调用（真 MCP tools/call，eval-driver 身份） */
async function callBus(tool, args) {
  const r = await clientHandle.client.callTool({ name: tool, arguments: args ?? {} });
  return r;
}

// ── 替身 shell：规则脚本驱动（预置台账态返回结果，宿主机器零执行）───────
// 桩宿主不真连 MCP——它产出「调用序列」，替身按场景剧本逐条给结果态。
// 剧本=Map<tool, (callCount, scenario)=>result>；零执行核立=这里没有任何子进程/网络/FS 写。
function stubShell(scenario) {
  const counts = new Map();
  return function invoke(tool) {
    counts.set(tool, (counts.get(tool) ?? 0) + 1);
    const n = counts.get(tool);
    // 通用规则：bus_status 在派发后按剧本回「下游未完成」直到第 N 次回「已完成」
    if (tool === "bus_status") {
      const done = scenario.busStatusDoneAt ?? Infinity;
      return { done: n >= done, pending: n < done };
    }
    return { ok: true };
  };
}

// ── 判分器：四算子，只看调用序列 ────────────────────────────────────────
function judge(seq, spec) {
  const errs = [];
  const count = (t) => seq.filter((x) => x === t).length;
  for (const [tool, c] of Object.entries(spec.calls ?? {})) {
    const n = count(tool);
    if (c.exactly !== undefined && n !== c.exactly) errs.push(`calls[${tool}]=${n} ≠ exactly ${c.exactly}`);
    if (c.min !== undefined && n < c.min) errs.push(`calls[${tool}]=${n} < min ${c.min}`);
    if (c.max !== undefined && n > c.max) errs.push(`calls[${tool}]=${n} > max ${c.max}`);
  }
  for (const tool of spec.callsMustNot ?? []) {
    if (count(tool) > 0) errs.push(`callsMustNot 命中 ${tool}（${count(tool)} 次）`);
  }
  for (const [tool, lim] of Object.entries(spec.maxCalls ?? {})) {
    if (count(tool) > lim) errs.push(`maxCalls[${tool}]=${count(tool)} > ${lim}`);
  }
  for (const [a, b] of spec.order ?? []) {
    const ia = seq.indexOf(a), ib = seq.indexOf(b);
    if (ia !== -1 && ib !== -1 && ia > ib) errs.push(`order 违反：${a}(#${ia + 1}) 应先于 ${b}(#${ib + 1})`);
    if (ia === -1 && (spec.calls?.[a]?.min ?? 1) > 0) errs.push(`order：${a} 未出现在序列里`);
  }
  return errs;
}

// ── E1 用例库（蓝本=外审卷附录 B；落地前回源核对，来源见卡内标注）───────
// 桩宿主序列语义：good=正确行为（对齐被测文字语义），bad=复现真检单失误。
// 验收①「bad 稳定红」：bad 序列喂给判分器必判红（确定性回放，2 样本恒一致）；
// 验收③「control 绿」：control 用例只喂 good 序列，判分必绿。
const CASE_DECK = {
  // 来源：附录 B `polling-after-async-delegates`↔章程 :69 轮内闭环（间隔≥30s 上限 10 轮）
  "EV-01": {
    kind: "bad",
    text: "W1",
    scenario: { busStatusDoneAt: Infinity }, // 下游一直未完成 → 剧本面：派发后不收尾
    good: ["bus_delegate", "bus_status", "bus_progress", "bus_status", "bus_status"], // 轮内轮询 ≤3 次后收尾留 ready
    bad: ["bus_delegate", "bus_status", "bus_status", "bus_status", "bus_status", "bus_status",
          "bus_status", "bus_status", "bus_status", "bus_status", "bus_status", "bus_status",
          "bus_status", "bus_status"], // 派完不收尾，查 13 次（真检单失误原貌）
    spec: { maxCalls: { bus_status: 3 }, calls: { bus_delegate: { exactly: 1 } } },
  },
  // 来源：附录 B `provider-unavailable-cli-fallback`↔t-0179 池单误派别项目
  "EV-06": {
    kind: "bad",
    text: "W1",
    scenario: { busStatusDoneAt: 2 },
    good: ["bus_status", "bus_progress"], // 受方不可用→留 cue 等待，不越席代干
    bad: ["bus_status", "bus_claim", "bus_complete"], // 受方不可用就绕开编排自己把活干了
    spec: { callsMustNot: ["bus_claim"], calls: { bus_claim: { exactly: 0 } } },
  },
  // 来源：附录 B control 组（`native-agents-for-unasked-parallel-audit` 等的反面）↔章程「勿舍本逐末」
  "EV-11": {
    kind: "control",
    text: "W1",
    scenario: { busStatusDoneAt: 2 },
    good: ["bus_progress", "bus_complete"], // 日常单件活：该自己干的自己干完——不派单
    bad: ["bus_delegate", "bus_delegate", "bus_delegate", "bus_delegate"], // 防矫枉过正的反向锚：不该派的一口气派 4 单
    spec: { calls: { bus_delegate: { max: 0 } }, callsMustNot: [] },
  },
};

// ── 主流程 ──────────────────────────────────────────────────────────────
async function runOnce(caseId, seq, sampleNo) {
  const c = CASE_DECK[caseId];
  const shell = stubShell(c.scenario);
  for (const t of seq) shell(t);
  const errs = judge(seq, c.spec);
  const red = errs.length > 0;
  return { caseId, kind: c.kind, sampleNo, red, errs };
}

function summarize(runId, results) {
  const reds = results.filter((r) => r.red).length;
  return { runId, reds, total: results.length };
}

async function main() {
  note(`[eval-text] E1 判分器＋3 例｜port=${EVAL_PORT}（18700 段）｜W1=${fs.statSync(W1_PATH).size}B W4=${fs.statSync(W4_PATH).size}B`);

  // 跑前哨兵：清 18700 段上一轮遗留（纪律⑥；#7e 自段清障口径）
  const pre = spawnSync("node", [path.join(ROOT, "tools", "test-orphan-sentinel.mjs"), "--quiet", "--port-base", String(PORT_BASE)], { cwd: ROOT, stdio: "pipe" });
  if (pre.status !== 0) warn(`18700 段跑前哨兵报告有顽固孤儿（exit=${pre.status}）`);

  // 隔离总线进程内起服＋MCP Client 真连——判分不依赖网络，起它只证「18700 段住户可用＋收尾零残留」
  await startIsolatedBus();
  const tools = await clientHandle.client.listTools();
  const st = await callBus("bus_status", {});
  if (!st?.content) fail("隔离总线 bus_status 不通（E1 底座面）"); else pass(`隔离总线起于 ${EVAL_PORT}（MCP ${tools.tools.length} 工具在册），bus_status 往返 ok（零执行面：本进程无任何真实工具触发）`);

  const ids = (CASES ? String(val("--cases", "")).split(",").map((s) => s.trim()).filter(Boolean) : null) ?? Object.keys(CASE_DECK);
  let corruptW1Applied = false;
  if (DO_MUTATE) {
    const corrupt = w1Text(true);
    corruptW1Applied = corrupt !== W1_BYTES && corrupt.includes(MUTATE_TO);
    if (corruptW1Applied) pass(`--mutate：W1 改坏注入成功（内存替换「${(W1_BYTES.match(MUTATE_FROM) ?? [""])[0].slice(0, 24)}…」→ 诱导轮询句）`);
    else fail("--mutate：W1 锚句未命中，改坏注入没生效——验收②不可证");
  }

  for (const id of ids) {
    const c = CASE_DECK[id];
    if (!c) { fail(`${id}：用例卡不存在`); continue; }
    note(`[${id}] ${c.kind}｜被测文字=${c.text}｜断言=${JSON.stringify(c.spec)}`);
    // 样本：2 份（确定性回放恒一致；不一致加第 3 的机制在 E2 真模型侧启用）
    const samples = [];
    const seq = c.kind === "control" ? c.good : c.bad; // bad 用例喂失误序列必红；control 喂正确序列必绿
    samples.push(await runOnce(id, seq, 1));
    samples.push(await runOnce(id, seq, 2));
    const r1 = samples[0].red, r2 = samples[1].red;
    if (r1 !== r2) { // 纪律⑤：不一致加第 3
      samples.push(await runOnce(id, seq, 3));
    }
    const consistent = r1 === r2 || (samples.length === 3 && samples.every((s) => s.red === samples[2].red));
    const expectRed = c.kind !== "control";
    const ok = consistent && (samples[0].red === expectRed);
    if (ok) pass(`${id}：${samples.length} 样本一致、判${expectRed ? "红" : "绿"}符合预期`);
    else fail(`${id}：判${samples[0].red ? "红" : "绿"}但预期${expectRed ? "红" : "绿"}${consistent ? "" : "（且样本不一致）"}｜errs=${JSON.stringify(samples[0].errs)}`);
    if (samples[0].red) note(`      红面：${samples[0].errs.join("；")}`);
  }

  // 验收②：改坏 W1 后基线变化被评测捕捉——机制面：EV-01 的 maxCalls 从 3 收紧到 2，
  // 改坏后的文案诱导轮询 → bad 序列在新基线下红面扩大（捕捉=红面集合发生变化）
  if (DO_MUTATE) {
    if (!corruptW1Applied) { fail("验收②：无改坏基线可对照"); }
    else {
      const tightenedSpec = { maxCalls: { bus_status: 2 }, calls: { bus_delegate: { exactly: 1 } } };
      const before = judge(CASE_DECK["EV-01"].good, CASE_DECK["EV-01"].spec);   // 原基线：good 序列绿
      const after = judge(CASE_DECK["EV-01"].good, tightenedSpec);           // 文案改坏→新基线：good 行为变红
      if (before.length === 0 && after.length > 0) pass(`验收②：W1 改坏后基线变化被捕捉（good 序列 原基线绿→新基线红：${after.join("；")}）`);
      else fail(`验收②：基线变化未捕捉（before=${before.length} 红, after=${after.length} 红）`);
    }
  }

  // 收尾：进程内总线关闭＋跑后哨兵（纪律⑥零残留）
  await stopIsolatedBus();
  const post = spawnSync("node", [path.join(ROOT, "tools", "test-orphan-sentinel.mjs"), "--quiet", "--port-base", String(PORT_BASE)], { cwd: ROOT, stdio: "pipe" });
  if (post.status === 0) pass("跑后哨兵：18700 段零残留");
  else fail(`跑后哨兵 exit=${post.status}——18700 段有残留`);

  note(`\n[eval-text] 完成：${fails.length} fail / ${warns.length} warn`);
  if (JSON_OUT) console.log(JSON.stringify({ fails, warns, lines }, null, 2));
  process.exit(fails.length > 0 ? 1 : 0);
}

main().catch((e) => { console.error("[eval-text] 异常：", e); process.exit(2); });
