// test-canary-wake.mjs — 唤醒链金丝雀的自测（负例夹具：每个静默失效形态必须被它自己抓到）
//
// 为什么金丝雀必须有自测：它报「绿」时没人会怀疑它。一个恒绿的看门狗比没有看门狗更坏
// ——它把「不知道」伪装成「没问题」。故每个 fail 判据都要有**能把它咬红的**夹具：
//   N1 桥 state 缺失            → fail（不是 warn：连状态文件都没有＝桥从未跑起来过）
//   N2 桥 tick 陈旧（心跳停了）→ fail
//   N3 桥没盯这本账（offsets 无本账键）→ fail（静默失效的典型形态：桥在跑、单子永远不来）
//   N4 面板从未开过            → warn（默认）／fail（--require-panel）
//   N5 面板心跳陈旧            → warn（默认，限界①：关掉 vs 卡死文件面不可分）／fail（--require-panel）
//   N6 zcode hooks.enabled=false → fail（总开关被关掉＝通道死，但界面看不出来）
//   N7 zcode Stop 未挂本脚本   → fail
//   N8 cue 模板缺失            → fail（H1 剧本源断）
//   N9 --live 缺 --from/--to   → exit 2（防手滑打扰真会话）
//   N10 --live from==to        → exit 2（总线本就拒 to-self）
// live 判定层（2026-11-25 御批适配：送达证据即通道通，认领面按受方身份分形态）：
//   P-L1 t-0269 假红形态反转绿：tick delivered[] 署名到 duty 御史会话＋无认领 → ok（闸挡＝设计内）
//   P-L1b 送达会话≠duty 现指会话 → ok 但注记换绑旧痕
//   P-L2 injected[] 无署名＋duty 无条目 → ok（认领面不判）
//   P-L3 hook debug.log＋duty 右相 → ok（zcode 受方形态，宰相层闸挡）
//   P-L4 仅 bridge_seen_at 刷新 → warn（弱证据不判红）
//   P-L5 认领回执：受方认领 → 闭环全通；他人认领 → 链内活性
//   N11 全无证据 → 判定 null（循环走 silent fail 收卷＝「无 claimed＝不通」在本形态仍红）
//   N12 failures[] 命中且无送达痕 → fail（投递失败实锤）
// 正例：全套在位 → exit 0；warn 不破 exit 0。
//
// 隔离手法：所有外部路径都由夹具造（临时 home 用 HOME/USERPROFILE 重定向，DSH_HOME 直给，
// 面板根走 --panel-data-dir，工作区给临时目录）。**绝不碰真 home**。
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { classifyLive, findDelivery, findClaim } from "./canary-wake.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const TOOL = path.join(ROOT, "tools", "canary-wake.mjs");

const iso = (ms) => new Date(ms).toISOString();
const NOW = Date.now();

/** 造一个全绿的隔离环境；返回各覆盖口与清理函数 */
function makeEnv() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "canary-"));
  const fakeHome = path.join(root, "home");
  const dsh = path.join(root, "dsh");
  const panelData = path.join(root, "panel-data");
  const ws = path.join(root, "ws");
  for (const d of [fakeHome, dsh, panelData, ws]) fs.mkdirSync(d, { recursive: true });
  // 台账：seq 到 42
  fs.mkdirSync(path.join(ws, ".agent-bus"), { recursive: true });
  fs.writeFileSync(
    path.join(ws, ".agent-bus", "events.jsonl"),
    [1, 2, 42].map((s) => JSON.stringify({ seq: s, event_id: "`e${s}", kind: "task.created", task_id: "`t-${s}", agent_id: "A", schema_version: 1 })).join("\n") + "\n",
    "utf8",
  );
  // 两通道账键口径**不同**（金丝雀实勘所得，见工具头 ledgerKeyOf 注释）：
  //   桥 offsets 用 busDir 键；面板 ledgers 用工作区根键。夹具按各自真实口径造。
  const busLedgerKey = String(path.join(ws, ".agent-bus")).replace(/\\/g, "/").toLowerCase();
  const wsLedgerKey = String(ws).replace(/\\/g, "/").toLowerCase();

  // 桥 state：新鲜、盯本账、pending 空
  fs.mkdirSync(path.join(dsh, "agent-bus-bridge"), { recursive: true });
  const bridgeState = {
    schema_version: 2,
    offsets: { [busLedgerKey]: { offset: 100, tail: "", lastSeq: 42 } },
    injected: [],
    pending: [],
    updated_at: iso(NOW - 5_000),
    migration: null,
    idle: null,
  };
  fs.writeFileSync(path.join(dsh, "agent-bus-bridge", "state.json"), JSON.stringify(bridgeState), "utf8");

  // 面板 state：新鲜、盯本账
  const panelDir = path.join(panelData, "bus-panel@test-local");
  fs.mkdirSync(panelDir, { recursive: true });
  const panelState = {
    reportedOnce: {},
    lastSeq: 42,
    sent: {},
    log: [{ ts: iso(NOW - 10_000), phase: "idle" }],
    bell: {},
    ledgers: { [wsLedgerKey]: { lastSeq: 42, fresh: true } },
  };
  fs.writeFileSync(path.join(panelDir, "bus-panel-state.json"), JSON.stringify(panelState), "utf8");

  // zcode config：Stop 挂本脚本、hooks 开
  fs.mkdirSync(path.join(fakeHome, ".zcode", "cli"), { recursive: true });
  const zcodeCfg = {
    hooks: {
      enabled: true,
      events: {
        Stop: [{ hooks: [{ type: "process", command: "node", args: [path.join(ROOT, "tools", "bus-stop-hook.mjs")], timeoutMs: 10000 }] }],
      },
    },
  };
  fs.writeFileSync(path.join(fakeHome, ".zcode", "cli", "config.json"), JSON.stringify(zcodeCfg), "utf8");
  // kimi config：不放（未装＝不适用，正例该绿）
  // bus.lock（--live 用；正例不动它）
  fs.mkdirSync(path.join(fakeHome, ".agent-bus"), { recursive: true });

  const env = {
    DSH_HOME: dsh,
    HOME: fakeHome,
    USERPROFILE: fakeHome,
    CANARY_PANEL_DATA: panelData,
  };
  return {
    root, fakeHome, dsh, panelData, ws, busLedgerKey, wsLedgerKey, panelDir, bridgeState, panelState, zcodeCfg, env,
    cleanup() { fs.rmSync(root, { recursive: true, force: true }); },
    writeBridge(patch) {
      const next = { ...(readOr(path.join(dsh, "agent-bus-bridge", "state.json"), bridgeState)), ...patch };
      fs.writeFileSync(path.join(dsh, "agent-bus-bridge", "state.json"), JSON.stringify(next), "utf8");
    },
    writePanel(patch) {
      const next = { ...(readOr(path.join(panelDir, "bus-panel-state.json"), panelState)), ...patch };
      fs.writeFileSync(path.join(panelDir, "bus-panel-state.json"), JSON.stringify(next), "utf8");
    },
    writeZcode(patch) {
      const next = { ...(readOr(path.join(fakeHome, ".zcode", "cli", "config.json"), zcodeCfg)), ...patch };
      fs.writeFileSync(path.join(fakeHome, ".zcode", "cli", "config.json"), JSON.stringify(next), "utf8");
    },
  };
}

function readOr(p, dflt) {
  try { return JSON.parse(fs.readFileSync(p, "utf8")); } catch { return dflt; }
}

function run(env, args) {
  const r = spawnSync(process.execPath, [TOOL, "--ws", env.ws, ...args], {
    env: { ...process.env, ...env.env },
    encoding: "utf8",
  });
  let json;
  if (args.includes("--json")) { try { json = JSON.parse(r.stdout); } catch { /* 保持 undefined */ } }
  return { code: r.status, out: (r.stdout ?? "") + (r.stderr ?? ""), json };
}

function sev(env, channel) {
  const r = run(env, ["--json"]);
  return r.json.audit.find((c) => c.channel.includes(channel))?.severity;
}

test("canary 正例：三通道全在位 → exit 0，无 fail", () => {
  const env = makeEnv();
  try {
    const r = run(env, ["--json"]);
    const sevs = r.json.audit.map((c) => `${c.channel}=${c.severity}`);
    assert.equal(r.code, 0, "全绿时 exit 0；实际=" + r.code + "\n" + r.out.slice(0, 600));
    assert.ok(r.json.audit.every((c) => c.severity !== "fail"), "无 fail 通道：" + sevs.join(" | "));
  } finally { env.cleanup(); }
});

test("N1 桥 state 缺失 → fail（连状态文件都没有＝桥从未跑起来）", () => {
  const env = makeEnv();
  try {
    fs.rmSync(path.join(env.dsh, "agent-bus-bridge", "state.json"));
    const r = run(env, ["--json"]);
    assert.equal(r.code, 1, "exit 1");
    assert.equal(r.json.audit.find((c) => c.channel.includes("桥")).severity, "fail");
  } finally { env.cleanup(); }
});

test("N2 桥 tick 心跳陈旧（进程活着但 tick 死了）→ fail", () => {
  const env = makeEnv();
  try {
    env.writeBridge({ updated_at: iso(NOW - 3600_000) });
    const r = run(env, ["--json"]);
    assert.equal(r.code, 1);
    const b = r.json.audit.find((c) => c.channel.includes("桥"));
    assert.equal(b.severity, "fail");
    assert.match(JSON.stringify(b.checks), /tick 心跳/);
  } finally { env.cleanup(); }
});

test("N3 桥没盯这本账（offsets 无本账键）→ fail（静默失效典型：桥在跑，单子永远不来）", () => {
  const env = makeEnv();
  try {
    env.writeBridge({ offsets: {} });
    const r = run(env, ["--json"]);
    assert.equal(r.code, 1);
    const b = r.json.audit.find((c) => c.channel.includes("桥"));
    assert.equal(b.severity, "fail");
    assert.match(JSON.stringify(b.checks), /没盯这本账/);
  } finally { env.cleanup(); }
});

test("N4 面板从未开过 → 默认 warn 不破 exit 0；--require-panel 则 fail", () => {
  const env = makeEnv();
  try {
    fs.rmSync(path.join(env.panelDir, "bus-panel-state.json"));
    const soft = run(env, ["--json"]);
    assert.equal(soft.code, 0, "默认 warn 不破 exit 0（限界①：随用随开是设计内）");
    assert.equal(soft.json.audit.find((c) => c.channel.includes("面板")).severity, "warn");
    const hard = run(env, ["--json", "--require-panel"]);
    assert.equal(hard.code, 1, "--require-panel 硬判 fail");
    assert.equal(hard.json.audit.find((c) => c.channel.includes("面板")).severity, "fail");
  } finally { env.cleanup(); }
});

test("N5 面板心跳陈旧 → 默认 warn（关掉 vs 卡死不可分）；--require-panel 则 fail", () => {
  const env = makeEnv();
  try {
    env.writePanel({ log: [{ ts: iso(NOW - 5 * 3600_000), phase: "idle" }] });
    const soft = run(env, ["--json"]);
    assert.equal(soft.code, 0, "默认 warn 不破 exit 0——这是**有意**的，硬判会天天误报");
    assert.equal(soft.json.audit.find((c) => c.channel.includes("面板")).severity, "warn");
    const hard = run(env, ["--json", "--require-panel"]);
    assert.equal(hard.code, 1);
  } finally { env.cleanup(); }
});

test("N6 zcode hooks.enabled=false（总开关被关掉，界面无异常）→ fail", () => {
  const env = makeEnv();
  try {
    env.writeZcode({ hooks: { enabled: false, events: env.zcodeCfg.hooks.events } });
    const r = run(env, ["--json"]);
    assert.equal(r.code, 1);
    const h = r.json.audit.find((c) => c.channel.includes("hook"));
    assert.equal(h.severity, "fail");
    assert.match(JSON.stringify(h.checks), /hooks\.enabled=false/);
  } finally { env.cleanup(); }
});

test("N7 zcode Stop 未挂 bus-stop-hook → fail", () => {
  const env = makeEnv();
  try {
    env.writeZcode({ hooks: { enabled: true, events: { Stop: [{ hooks: [{ type: "process", command: "node", args: ["other.mjs"] }] }] } } });
    const r = run(env, ["--json"]);
    assert.equal(r.code, 1);
    assert.match(JSON.stringify(r.json.audit.find((c) => c.channel.includes("hook")).checks), /未挂 bus-stop-hook/);
  } finally { env.cleanup(); }
});

test("N8 cue 模板缺失（H1 剧本源断）→ fail", () => {
  const env = makeEnv();
  try {
    // 用 --cue-template 指向一个不存在的临时路径——**不动真仓文件**（同仓他人在改，改名式夹具
    // 会连坐；这是 t-0176 git stash 误伤教训的同族）。
    const r = run(env, ["--json", "--cue-template", path.join(env.root, "no-such-cue.md")]);
    assert.equal(r.code, 1);
    assert.match(JSON.stringify(r.json.audit.find((c) => c.channel.includes("hook")).checks), /cue 模板在位/);
  } finally { env.cleanup(); }
});

test("N9 --live 缺 --from/--to → exit 2（绝不因缺参就顺手发单打扰真会话）", () => {
  const env = makeEnv();
  try {
    for (const args of [["--live"], ["--live", "--from", "A"], ["--live", "--to", "B"]]) {
      const r = run(env, args);
      assert.equal(r.code, 2, `${args.join(" ")} 应 exit 2，实际 ${r.code}`);
      assert.match(r.out, /--from/, "错误文案点明缺什么");
    }
  } finally { env.cleanup(); }
});

test("N10 --live from==to → exit 2（总线本就拒 to-self，先在此拦下）", () => {
  const env = makeEnv();
  try {
    const r = run(env, ["--live", "--from", "A", "--to", "A"]);
    assert.equal(r.code, 2);
    assert.match(r.out, /不能相同/);
  } finally { env.cleanup(); }
});

// ── live 判定层夹具（2026-11-25 御批适配）────────────────────────────────
// 判定函数已导出（canary-wake.mjs 入口守卫后导入无副作用）——t-0269 假红形态必须有
// 「反转绿」的正例夹具，无证据形态必须有仍红的反证；「从会红变不会红」要两头都验。
function makeLiveEnv() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "canary-live-"));
  const home = path.join(root, "home");
  const dsh = path.join(root, "dsh");
  const busDir = path.join(root, "ws", ".agent-bus");
  for (const d of [home, path.join(home, ".agent-bus"), dsh, path.join(dsh, "agent-bus-bridge"), busDir]) {
    fs.mkdirSync(d, { recursive: true });
  }
  const write = (p, s) => fs.writeFileSync(p, s, "utf8");
  const wDuty = (entries) => write(path.join(home, ".agent-bus", "duty.json"), JSON.stringify({ schema_version: 1, duty: entries, superseded: [] }));
  const wState = (injected = []) => write(path.join(dsh, "agent-bus-bridge", "state.json"), JSON.stringify({ schema_version: 2, offsets: {}, injected, pending: [], updated_at: iso(NOW - 5_000) }));
  const wLog = (ticks) => write(path.join(dsh, "agent-bus-bridge", "bridge.log"), ticks.join("\n") + "\n");
  const wHookLog = (lines) => { fs.mkdirSync(path.join(home, ".agent-bus", "hook-state"), { recursive: true }); write(path.join(home, ".agent-bus", "hook-state", "debug.log"), lines.join("\n") + "\n"); };
  const wEvents = (rows) => write(path.join(busDir, "events.jsonl"), rows.map((r) => JSON.stringify(r)).join("\n") + "\n");
  return { root, home, dsh, busDir, wDuty, wState, wLog, wHookLog, wEvents,
    cleanup() { fs.rmSync(root, { recursive: true, force: true }); } };
}

const TASK = "t-0269";
const TO = "kimi-demo";
const SINCE = NOW - 60_000; // 投单时刻（1 分钟前）
const dutyKimi = { seat: "御史", agent_id: TO, session_id: "session_56b4e98a-53b1-40ab-b5a1-0a44a55c8f03", workspace: "d:/x", bridge_seen_at: iso(NOW - 3600_000) }; // seen 陈旧：强证据胜出不靠 seenFresh

test("P-L1 t-0269 假红形态反转绿：tick delivered[] 署名到 duty 御史会话＋无认领 → ok（宰相层闸挡＝设计内）", () => {
  const env = makeLiveEnv();
  try {
    env.wDuty([dutyKimi]);
    env.wState([]);
    env.wLog([
      `${iso(NOW - 30_000)} [agent-bus-bridge] tick {"ledgers":{},"delivered":[],"kimi":{"route":{"session_id":"${dutyKimi.session_id}"},"delivered":[{"seq":2015,"taskId":"${TASK}","at":"${iso(NOW - 10_000)}","sessionId":"${dutyKimi.session_id}"}],"failures":[]}}`,
    ]);
    env.wEvents([]); // 无认领行——旧判据在此形态会红（t-0269 实锚）
    const d = findDelivery({ homeDir: env.home, dshDir: env.dsh, busDir: env.busDir, taskId: TASK, agentId: TO, sinceMs: SINCE });
    assert.equal(d.hit, true, "送达证据命中");
    assert.equal(d.kind, "tick-delivered");
    assert.equal(d.sessionId, dutyKimi.session_id, "署名到 duty 会话");
    assert.equal(d.note, null, "署名一致无换绑注记");
    const v = classifyLive({ claim: null, delivery: d, waitedSec: 50, to: TO });
    assert.equal(v.severity, "ok", `此形态必须绿（旧判据假红）；实际=${v.severity}`);
    assert.equal(v.form, "delivered-gated");
    assert.match(v.detail, /项目本位闸/, "形态注记点名闸");
    assert.match(v.detail, /御史/);
  } finally { env.cleanup(); }
});

test("P-L1b 送达会话≠duty 现指会话 → 仍 ok，注记换绑旧痕（御史改绑后旧痕如实不掩盖）", () => {
  const env = makeLiveEnv();
  try {
    env.wDuty([dutyKimi]);
    env.wState([]);
    // 条目不带 at（kimi.delivered[] 实际形态）——时刻从 tick 行首时间戳兜底
    env.wLog([
      `${iso(NOW - 30_000)} [agent-bus-bridge] tick {"delivered":[],"kimi":{"delivered":[{"taskId":"${TASK}","sessionId":"session_OLD-OLD"}],"failures":[]}}`,
    ]);
    env.wEvents([]);
    const d = findDelivery({ homeDir: env.home, dshDir: env.dsh, busDir: env.busDir, taskId: TASK, agentId: TO, sinceMs: SINCE });
    assert.equal(d.hit, true);
    assert.ok(Number.isFinite(d.ageSec) && d.ageSec >= 25, `行首时间戳兜底成时刻（实测 ${d.ageSec}）`);
    assert.match(d.note, /不同/, "换绑注记在");
    const v = classifyLive({ claim: null, delivery: d, waitedSec: 50, to: TO });
    assert.equal(v.severity, "ok");
  } finally { env.cleanup(); }
});

test("P-L2 injected[] 无署名＋duty 无条目 → ok（认领面不判）", () => {
  const env = makeLiveEnv();
  try {
    env.wDuty([]); // 受方未点卯/已挂印
    env.wState([{ taskId: TASK, seq: 2015, at: iso(NOW - 10_000) }]);
    env.wLog([]);
    env.wEvents([]);
    const d = findDelivery({ homeDir: env.home, dshDir: env.dsh, busDir: env.busDir, taskId: TASK, agentId: TO, sinceMs: SINCE });
    assert.equal(d.hit, true);
    assert.equal(d.kind, "injected");
    const v = classifyLive({ claim: null, delivery: d, waitedSec: 50, to: TO });
    assert.equal(v.severity, "ok");
    assert.equal(v.form, "delivered-unattributed");
    assert.match(v.detail, /无受方署名/);
  } finally { env.cleanup(); }
});

test("P-L3 hook debug.log＋duty 右相 → ok（zcode 受方形态：桥不路由 zcode，宰相层闸挡注记在）", () => {
  const env = makeLiveEnv();
  try {
    env.wDuty([{ seat: "右相", agent_id: "zc-demo", session_id: "sess_abc", workspace: "d:/x", bridge_seen_at: iso(NOW - 3600_000) }]);
    env.wState([]);
    env.wLog([]);
    env.wHookLog([`${iso(NOW - 8_000)} deliver ${TASK} → sess_abc`]);
    env.wEvents([]);
    const d = findDelivery({ homeDir: env.home, dshDir: env.dsh, busDir: env.busDir, taskId: TASK, agentId: "zc-demo", sinceMs: SINCE });
    assert.equal(d.hit, true);
    assert.equal(d.kind, "hook");
    const v = classifyLive({ claim: null, delivery: d, waitedSec: 50, to: "zc-demo" });
    assert.equal(v.severity, "ok");
    assert.equal(v.form, "delivered-gated");
    assert.match(v.detail, /宰相层当值/);
  } finally { env.cleanup(); }
});

test("P-L4 仅 bridge_seen_at 刷新（无本单痕）→ warn（弱证据不判红也不冒充实锤）", () => {
  const env = makeLiveEnv();
  try {
    env.wDuty([{ seat: "御史", agent_id: TO, session_id: "session_56b4e98a", workspace: "d:/x", bridge_seen_at: iso(NOW - 5_000) }]); // 晚于投单
    env.wState([]);
    env.wLog([]);
    env.wEvents([]);
    const d = findDelivery({ homeDir: env.home, dshDir: env.dsh, busDir: env.busDir, taskId: TASK, agentId: TO, sinceMs: SINCE });
    assert.equal(d.hit, false);
    assert.equal(d.seenFresh, true);
    const v = classifyLive({ claim: null, delivery: d, waitedSec: 50, to: TO });
    assert.equal(v.severity, "warn", "弱证据=warn：不判红也不冒充送达实锤");
    assert.match(v.detail, /bridge_seen_at/);
  } finally { env.cleanup(); }
});

test("P-L5 认领回执：受方认领 → 闭环全通；他人认领 → 链内活性注记", () => {
  const env = makeLiveEnv();
  try {
    env.wEvents([
      { seq: 3000, kind: "task.claimed", task_id: TASK, agent_id: TO },
    ]);
    const c = findClaim(env.busDir, TASK);
    assert.equal(c.agent_id, TO);
    const v = classifyLive({ claim: c, delivery: null, waitedSec: 12, to: TO });
    assert.equal(v.severity, "ok");
    assert.equal(v.form, "closed-loop");
    assert.match(v.detail, /闭环全通/);
    // 他人认领（受方没接但链活着——busy 占位形态也不再假红）
    const v2 = classifyLive({ claim: { seq: 3001, agent_id: "dsh-demo" }, delivery: null, waitedSec: 20, to: TO });
    assert.equal(v2.form, "claim-other");
    assert.match(v2.detail, /dsh-demo/);
  } finally { env.cleanup(); }
});

test("N11 全无证据 → classifyLive null（循环走 silent fail 收卷——「无 claimed＝不通」在本形态仍红）", () => {
  const env = makeLiveEnv();
  try {
    env.wDuty([dutyKimi]); // duty 在但 bridge_seen_at 陈旧（连弱证据都不成立）
    env.wState([]);
    env.wLog([]);
    env.wEvents([]);
    const d = findDelivery({ homeDir: env.home, dshDir: env.dsh, busDir: env.busDir, taskId: TASK, agentId: TO, sinceMs: SINCE });
    assert.equal(d.hit, false, "无送达痕");
    assert.equal(d.seenFresh, false, "弱证据也不成立");
    assert.equal(d.failuresHit, null);
    const v = classifyLive({ claim: null, delivery: d, waitedSec: 180, to: TO });
    assert.equal(v, null, "证据未定→null；runLive 收卷为 silent fail（无证据即不通，反证面）");
  } finally { env.cleanup(); }
});

test("N12 failures[] 命中且无送达痕 → fail（投递失败实锤——新判据仍要能咬红）", () => {
  const env = makeLiveEnv();
  try {
    env.wDuty([dutyKimi]);
    env.wState([]);
    env.wLog([
      `${iso(NOW - 10_000)} [agent-bus-bridge] tick {"delivered":[],"kimi":{"delivered":[],"failures":[{"taskId":"${TASK}","error":"send-fail: widget 确认框无人点"}]}}`,
    ]);
    env.wEvents([]);
    const d = findDelivery({ homeDir: env.home, dshDir: env.dsh, busDir: env.busDir, taskId: TASK, agentId: TO, sinceMs: SINCE });
    assert.equal(d.hit, false);
    assert.match(d.failuresHit, /send-fail/);
    const v = classifyLive({ claim: null, delivery: d, waitedSec: 50, to: TO });
    assert.equal(v.severity, "fail", "投递失败实锤=红（判据没放水）");
    assert.equal(v.form, "delivery-failed");
  } finally { env.cleanup(); }
});

