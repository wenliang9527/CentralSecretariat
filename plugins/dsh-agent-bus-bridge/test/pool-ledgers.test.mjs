// pool-ledgers.test.mjs — 点卯即活 P-c：池占用派生账本（发现面）。
// 路由/忙不投/幂等属 P-b/v0.5 既有锚（route.test.mjs/tick.test.mjs），本卷只咬「发现面」：
// ＋账／－账清水位留 pending／单源独权不撤他面账／他席不收／不可路由与坏池文件安全向。
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { runTick } from "../src/tick.js";
import { emptyState } from "../src/state.js";

const ME = "dsh-demo";
const OCC_WS = "<工作区根>/vibe-coding/ocdup";
const CS_WS = "<repo 根>";
const OCC_KEY = "<工作区根>/vibe-coding/ocdup/.agent-bus";
const ROUTABLE_SID = "session-ef73f3df-289f-47bc-86b2-42d7f59799e8";

/** 建临时 busHome；withPools＝写一张 ocdup 池文件（occupancy 的 agent/session 可换）。 */
function mkHome(withPools = true, occupancyAgent = ME, sessionId = ROUTABLE_SID) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pool-ledgers-"));
  if (withPools) {
    const pools = path.join(dir, "identity-pools");
    fs.mkdirSync(pools, { recursive: true });
    fs.writeFileSync(
      path.join(pools, "ocdup.json"),
      JSON.stringify({
        schema_version: 1,
        workspace_key: OCC_WS,
        seats: [],
        occupancy: [
          { seat: "池参议", agent_id: occupancyAgent, session_id: sessionId, claimed_at: "2026-12-07T07:01:48.459Z" },
        ],
      }),
      "utf8",
    );
  }
  return dir;
}

function cfg(home, over = {}) {
  return {
    busDir: "d:/ws/.agent-bus",
    workspaceRoot: "d:/ws",
    agentId: ME,
    sessionId: "session-abc",
    onDutyPath: path.join(home, "duty.json"),
    maxBytesPerCycle: 1 << 20,
    maxInjectPerCycle: 1,
    dryRun: false,
    triggerTemplate: "seq={seq} task={taskId}",
    mergedTriggerTemplate: "n={n} seq={seqFrom}..{seqTo} ids={taskIds}",
    promptMode: "queue",
    ledgers: [{ key: "d:/ws/.agent-bus", busDir: "d:/ws/.agent-bus", workspaceRoot: "d:/ws", name: "ws" }],
    ...over,
  };
}

const idleRead = ({ offset }) => ({
  events: [],
  offset,
  tail: "",
  reset: false,
  missing: false,
  bytesRead: 0,
  payloadStates: { inline: 0, externalized: 0, unavailable: 0, none: 0 },
  skippedLines: 0,
  lastLineTruncated: false,
});

test("P-c① 点卯派生＋账：占用里有本机 agentId 的工作区入盯防面，首见只养水位不补投", async () => {
  const home = mkHome();
  const state = emptyState();
  const log = [];
  const report = await runTick({
    config: cfg(home),
    state,
    host: {},
    runtime: {},
    deps: { read: idleRead, log: (l) => log.push(l) },
  });
  assert.ok(report.ledgers.some((l) => l.key === OCC_KEY), "派生账入盯防面");
  assert.ok(log.some((l) => l.includes("池投递＋账[ocdup]")), "派生落日志");
  assert.equal(report.delivered.length, 0, "首见只养水位不补投（宁可不投历史）");
  assert.equal(typeof state.offsets[OCC_KEY], "object", "水位已建");
  fs.rmSync(home, { recursive: true, force: true });
});

test("P-c② 清席－账：占用消失即撤盯防＋清水位；pending 行保留", async () => {
  const home = mkHome();
  const config = cfg(home); // 真桥＝同一 config 闭包跨 tick——就地换面的持久语义以此为前提
  const state = emptyState();
  const runtime = {};
  await runTick({ config, state, host: {}, runtime, deps: { read: idleRead, log: () => {} } });
  assert.ok(runtime.poolLedgerKeys.has(OCC_KEY), "派生面记账（单源独权依据）");
  state.pending.push({
    taskId: "t-hold",
    seq: 7,
    trigger: "x",
    reason: "busy",
    ledgerKey: OCC_KEY,
    workspace: "ocdup",
    workspaceRoot: OCC_WS,
  });
  fs.writeFileSync(
    path.join(home, "identity-pools", "ocdup.json"),
    JSON.stringify({ schema_version: 1, workspace_key: OCC_WS, seats: [], occupancy: [] }),
    "utf8",
  );
  const log2 = [];
  const report2 = await runTick({
    config,
    state,
    host: {},
    runtime,
    deps: { read: idleRead, log: (l) => log2.push(l) },
  });
  assert.ok(!report2.ledgers.some((l) => l.key === OCC_KEY), "清席后撤盯防");
  assert.equal(state.offsets[OCC_KEY], undefined, "水位已清（重挂按新账语义）");
  assert.equal(state.pending.length, 1, "pending 行保留（没投出去的活不丢）");
  assert.ok(log2.some((l) => l.includes("池投递－账[ocdup]")), "撤账落日志");
  fs.rmSync(home, { recursive: true, force: true });
});

test("P-c③ 单源独权：同 ws 已被现盯防面覆盖则不重复派生、不落＋账日志", async () => {
  const home = mkHome();
  const config = cfg(home, {
    ledgers: [
      { key: "d:/ws/.agent-bus", busDir: "d:/ws/.agent-bus", workspaceRoot: "d:/ws", name: "ws" },
      { key: OCC_KEY, busDir: OCC_KEY, workspaceRoot: OCC_WS, name: "ocdup" },
    ],
  });
  const state = emptyState();
  const log = [];
  const report = await runTick({
    config,
    state,
    host: {},
    runtime: {},
    deps: { read: idleRead, log: (l) => log.push(l) },
  });
  assert.equal(report.ledgers.filter((l) => l.key === OCC_KEY).length, 1, "不重复派生");
  assert.ok(!log.some((l) => l.includes("池投递＋账")), "已覆盖不派生不落日志");
  fs.rmSync(home, { recursive: true, force: true });
});

test("P-c④ 他席占用不收：agent_id 非本机不派生（他席会话不由本桥代醒）", async () => {
  const home = mkHome(true, "someone-else");
  const state = emptyState();
  const log = [];
  const report = await runTick({
    config: cfg(home),
    state,
    host: {},
    runtime: {},
    deps: { read: idleRead, log: (l) => log.push(l) },
  });
  assert.ok(!report.ledgers.some((l) => l.key === OCC_KEY), "不派生他席工作区");
  fs.rmSync(home, { recursive: true, force: true });
});

test("P-c②b 振荡防护：清单在册且不变时，派生账不被清单 diff 代撤/重加（两 tick 日志零复读）", async () => {
  const home = mkHome();
  const config = cfg(home, { stateDir: home });
  const state = emptyState();
  const runtime = {};
  const logAll = [];
  const manifestDeps = {
    read: idleRead,
    ledgerManifest: () => ({
      present: true,
      ok: true,
      ledgers: [{ key: "d:/ws/.agent-bus", busDir: "d:/ws/.agent-bus", workspaceRoot: "d:/ws", name: "ws" }],
    }),
  };
  for (let i = 0; i < 2; i++) {
    const log = [];
    const report = await runTick({
      config,
      state,
      host: {},
      runtime,
      deps: { ...manifestDeps, log: (l) => { log.push(l); logAll.push(l); } },
    });
    assert.ok(report.ledgers.some((l) => l.key === OCC_KEY), `第 ${i + 1} tick 派生账在盯防面（就地换面持久）`);
  }
  assert.equal(logAll.filter((l) => l.includes("池投递＋账[ocdup]")).length, 1, "＋账日志只落一次（跨 tick 持久非重派）");
  assert.equal(logAll.filter((l) => l.includes("热插拔－账[ocdup]")).length, 0, "清单 diff 不代撤池面账（单源独权）");
  assert.ok(runtime.poolLedgerKeys.has(OCC_KEY), "记账面在册");
  fs.rmSync(home, { recursive: true, force: true });
});

test("P-c⑦ 定向路由隔离：池账候选进池会话、显式账候选走当值表——互不串窗（t-0454 防线）", async () => {
  const home = mkHome();
  // 当值表：左相在 CS（session-baf 形状）；池占用：池参议在 ocdup（session-ef73 形状）
  fs.writeFileSync(
    path.join(home, "duty.json"),
    JSON.stringify({
      schema_version: 1,
      duty: [
        {
          seat: "左相",
          seal: "bus-dsh",
          agent_id: ME,
          tag: "session-tag-demo",
          session_id: "session-bafda356-b4fc-4880-a5da-50148482ded6",
          workspace: CS_WS,
          claimed_at: "2026-11-20T01:41:50.547Z",
        },
      ],
    }),
    "utf8",
  );
  const CS_KEY = CS_WS + "/.agent-bus";
  const state = emptyState();
  state.offsets[CS_KEY] = { offset: 0, tail: "", lastSeq: 3400 }; // 预种水位：显式账候选首 tick 即投
  state.offsets[OCC_KEY] = { offset: 0, tail: "", lastSeq: 3400 }; // 预种水位：跳过「新账只养水位」语义直测路由
  const sent = [];
  const mkEvents = (seq) => [
    {
      event_id: `e${seq}`,
      seq,
      ts: "2026-12-07T08:00:00.000Z",
      agent_id: "zc-demo",
      ide: "zcode",
      task_id: `t-${seq}`,
      workspace_root: OCC_WS,
      kind: "task.created",
      payload: { to: ME, intent: "[实弹] 路由隔离验证" },
    },
  ];
  const read = ({ busDir, offset }) => ({
    events: busDir === OCC_KEY ? mkEvents(3402) : mkEvents(3401),
    offset,
    tail: "",
    reset: false,
    missing: false,
    bytesRead: 10,
    payloadStates: { inline: 0, externalized: 0, unavailable: 0, none: 0 },
    skippedLines: 0,
    lastLineTruncated: false,
  });
  const report = await runTick({
    config: cfg(home, {
    maxInjectPerCycle: 4,
    busDir: CS_WS + "/.agent-bus",
    workspaceRoot: CS_WS,
    ledgers: [{ key: CS_WS + "/.agent-bus", busDir: CS_WS + "/.agent-bus", workspaceRoot: CS_WS, name: "cs" }],
  }),
    state,
    host: {},
    runtime: {},
    deps: {
      read,
      wake: async (_host, args) => {
        sent.push(args);
        return { ok: true, status: "idle", busy: false };
      },
      log: () => {},
    },
  });
  assert.equal(report.delivered.length, 2, "两账候选都投出");
  const sidByWs = new Map(report.delivered.map((d) => [d.workspaceRoot, sent.find((s) => s.text.includes(String(d.taskId)))?.sessionId]));
  assert.equal(sidByWs.get(OCC_WS), ROUTABLE_SID, "池账候选进池会话（ef73）");
  assert.equal(sidByWs.get(CS_WS), "session-bafda356-b4fc-4880-a5da-50148482ded6", "显式账候选走当值表（baf）");
  fs.rmSync(home, { recursive: true, force: true });
});

test("P-c⑧ 池账 blocked 不投：占用不可路由时定向单挂起（no-route），绝不回落他席会话", async () => {
  const home = mkHome(true, ME, ""); // session_id 缺失 → 池条目不可路由
  fs.writeFileSync(
    path.join(home, "duty.json"),
    JSON.stringify({
      schema_version: 1,
      duty: [
        {
          seat: "左相",
          seal: "bus-dsh",
          agent_id: ME,
          tag: "session-tag-demo",
          session_id: "session-bafda356-b4fc-4880-a5da-50148482ded6",
          workspace: CS_WS,
          claimed_at: "2026-11-20T01:41:50.547Z",
        },
      ],
    }),
    "utf8",
  );
  const CS_KEY = CS_WS + "/.agent-bus";
  const state = emptyState();
  state.offsets[CS_KEY] = { offset: 0, tail: "", lastSeq: 3400 };
  state.offsets[OCC_KEY] = { offset: 0, tail: "", lastSeq: 3400 };
  const sent = [];
  const mkEvents = (seq) => [
    {
      event_id: `e${seq}`,
      seq,
      ts: "2026-12-07T08:00:00.000Z",
      agent_id: "zc-demo",
      ide: "zcode",
      task_id: `t-${seq}`,
      workspace_root: OCC_WS,
      kind: "task.created",
      payload: { to: ME, intent: "[实弹] blocked 不投验证" },
    },
  ];
  const read = ({ busDir, offset }) => ({
    events: mkEvents(3401),
    offset,
    tail: "",
    reset: false,
    missing: false,
    bytesRead: 10,
    payloadStates: { inline: 0, externalized: 0, unavailable: 0, none: 0 },
    skippedLines: 0,
    lastLineTruncated: false,
  });
  const report = await runTick({
    config: cfg(home, {
    maxInjectPerCycle: 4,
    busDir: CS_WS + "/.agent-bus",
    workspaceRoot: CS_WS,
    ledgers: [{ key: CS_WS + "/.agent-bus", busDir: CS_WS + "/.agent-bus", workspaceRoot: CS_WS, name: "cs" }],
  }),
    state,
    host: {},
    runtime: {},
    deps: {
      read,
      wake: async (_host, args) => {
        sent.push(args);
        return { ok: true, status: "idle", busy: false };
      },
      log: () => {},
    },
  });
  assert.equal(sent.length, 1, "只投显式账候选");
  assert.equal(sent[0].sessionId, "session-bafda356-b4fc-4880-a5da-50148482ded6", "显式账照走当值表");
  assert.ok(
    !report.ledgers.some((l) => l.key === OCC_KEY),
    "不可路由占用不入盯防面（宁漏勿假：派生器只收 routable 占用，绝不把无处可投的账挂上）",
  );
  assert.equal(report.delivered.length, 1, "池账未入面＝其候选不扫不投（任务留总线看板走催办路径）");
  fs.rmSync(home, { recursive: true, force: true });
});

test("P-c⑤⑥ 不可路由 session／坏池文件：安全向不收不抛", async () => {
  const home = mkHome(true, ME, ""); // session_id 缺失 → routable=false
  fs.writeFileSync(path.join(home, "identity-pools", "broken.json"), "{oops", "utf8");
  const state = emptyState();
  const log = [];
  const report = await runTick({
    config: cfg(home),
    state,
    host: {},
    runtime: {},
    deps: { read: idleRead, log: (l) => log.push(l) },
  });
  assert.ok(!report.ledgers.some((l) => l.key === OCC_KEY), "不可路由不派生");
  assert.equal(report.failures.length, 0, "坏池文件不抛");
  fs.rmSync(home, { recursive: true, force: true });
});
