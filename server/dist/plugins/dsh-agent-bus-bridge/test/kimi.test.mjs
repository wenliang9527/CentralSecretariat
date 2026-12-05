// kimi.test.mjs — v0.9 kimi 通道（推启动）：id 形状判别／服务发现／凭据／HTTP 投递／tick 分道。
import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  isKimiSessionId,
  readKimiToken,
  pickKimiInstance,
  resolveKimiRoute,
  wakeKimi,
  KIMI_INSTANCE_FRESH_MS,
} from "../src/kimi.js";
import { runTick } from "../src/tick.js";
import { emptyState } from "../src/state.js";

// ── 工具 ────────────────────────────────────────────────────────────────────
function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "bridge-kimi-"));
}

function writeInstance(dir, { port, heartbeatAt, name = "inst.json" }) {
  const instances = path.join(dir, "server", "instances");
  fs.mkdirSync(instances, { recursive: true });
  fs.writeFileSync(path.join(instances, name), JSON.stringify({ port, heartbeat_at: heartbeatAt }));
  return instances;
}

function startServer(handler) {
  return new Promise((resolve) => {
    const srv = http.createServer(handler);
    srv.listen(0, "127.0.0.1", () => resolve({ srv, port: srv.address().port }));
  });
}

/** 一轮 tick 的最小依赖（dsh/kimi 双通道路由都是假目标）。 */
function tickDeps(events, { dshCalls = [], kimiCalls = [], kimiWake = null, kimiRoute = null } = {}) {
  return {
    read: ({ offset }) => ({
      events,
      offset: offset + 100,
      tail: "T",
      reset: false,
      missing: false,
      bytesRead: 100,
      payloadStates: { inline: 0, externalized: 0, unavailable: 0, none: 0 },
      skippedLines: 0,
      lastLineTruncated: false,
    }),
    wake: async (host, params) => {
      dshCalls.push(params);
      return { ok: true, status: "idle", requestId: "r-dsh" };
    },
    wakeKimi: async (params) => {
      kimiCalls.push(params);
      return kimiWake !== null ? kimiWake : { ok: true, status: "accepted", port: 61795 };
    },
    route: () => ({ sessionId: "session-dsh1", source: "on-duty", note: "fake", dutyCount: 1, routable: [], skipped: [], diagnostics: [] }),
    kimiRoute:
      kimiRoute ??
      (() => ({ sessionId: "session_kimi1", source: "on-duty:kimi", note: "fake", routable: [], skipped: [], diagnostics: [] })),
    idleSweep: async () => ({ changed: false, retired: [], refreshed: 0, initialized: 0, alarms: [] }),
  };
}

function cfgKimi(over = {}) {
  return {
    busDir: "d:/ws/.agent-bus",
    workspaceRoot: "d:/ws",
    agentId: "dsh-demo",
    sessionId: "session-dsh1",
    maxBytesPerCycle: 1 << 20,
    maxInjectPerCycle: 1,
    dryRun: false,
    triggerTemplate: "seq={seq} task={taskId}",
    mergedTriggerTemplate: "n={n} ids={taskIds}",
    promptMode: "queue",
    kimiEnabled: true,
    kimiAgentId: "kimi-demo",
    kimiHome: "C:/fake-kimi",
    ...over,
  };
}

function ev(seq, to, taskId) {
  return { seq, kind: "task.created", task_id: taskId, payload: { to } };
}

// ── id 形状判别 ─────────────────────────────────────────────────────────────
test("isKimiSessionId：session_ 下划线=kimi，session- 连字符=dsh，sess_=zcode，其余不认", () => {
  assert.equal(isKimiSessionId("session_53ece946-d257-4d99-922c-9808dc434e7f"), true);
  assert.equal(isKimiSessionId("  session_abc  "), true); // trim
  assert.equal(isKimiSessionId("session-45e20de9-8b16"), false); // dsh 连字符
  assert.equal(isKimiSessionId("sess-de-00003-f7cb"), false); // zcode
  assert.equal(isKimiSessionId(""), false);
  assert.equal(isKimiSessionId(undefined), false);
  assert.equal(isKimiSessionId(42), false);
});

// ── 凭据 ────────────────────────────────────────────────────────────────────
test("readKimiToken：剥 BOM 与空白；缺失/空文件 → undefined", () => {
  const dir = tmpDir();
  const file = path.join(dir, "server.token");
  fs.writeFileSync(file, "\uFEFF tok-abc \n");
  assert.equal(readKimiToken(file), "tok-abc");
  assert.equal(readKimiToken(path.join(dir, "nope.token")), undefined);
  fs.writeFileSync(file, "   \n  ");
  assert.equal(readKimiToken(file), undefined);
});

// ── 服务发现 ────────────────────────────────────────────────────────────────
test("pickKimiInstance：取心跳最新；超新鲜窗口/坏文件/目录缺失 → undefined", () => {
  const dir = tmpDir();
  const instances = writeInstance(dir, { port: 60001, heartbeatAt: Date.now() - 1000, name: "a.json" });
  fs.writeFileSync(path.join(instances, "b.json"), JSON.stringify({ port: 60002, heartbeat_at: Date.now() - 50_000 }));
  fs.writeFileSync(path.join(instances, "bad.json"), "{ not json");

  const best = pickKimiInstance(instances);
  assert.equal(best?.port, 60001); // 心跳最新者胜

  const stale = pickKimiInstance(instances, Date.now() + KIMI_INSTANCE_FRESH_MS + 1);
  assert.equal(stale, undefined); // 全部超过新鲜窗口

  assert.equal(pickKimiInstance(path.join(dir, "no-such-dir")), undefined);
});

// ── 路由 ────────────────────────────────────────────────────────────────────
test("resolveKimiRoute：duty 表 kimi 形状条目 workspace 命中即路由；dsh/zcode 形状不归它", () => {
  const doc = {
    schema_version: 1,
    duty: [
      { seat: "中书", seal: "bus-zcode", agent_id: "zc-demo", session_id: "sess-de-00003", workspace: "d:/ws" },
      { seat: "参议", seal: "bus-dsh", agent_id: "dsh-demo", session_id: "session-45e20de9", workspace: "d:/ws" },
      { seat: "访客", seal: "bus-kimi", agent_id: "kimi-demo", session_id: "session_53ece946", workspace: "d:/ws" },
    ],
  };
  const r = resolveKimiRoute(doc, { ledgerWorkspace: ["D:/WS/"] }); // 大小写/尾斜杠漂移要归一
  assert.equal(r.sessionId, "session_53ece946");
  assert.equal(r.source, "on-duty:kimi");
  assert.match(r.note, /访客/);
});

test("resolveKimiRoute：池占用 kimi 形状也能路由（［池］标注）", () => {
  const poolEntries = [
    { seat: "池访客", sessionId: "session_abc", workspace: "d:/ws", routable: false, reason: "形状不合法", fromPool: true },
  ];
  const r = resolveKimiRoute(undefined, { readReason: "missing", ledgerWorkspace: ["d:/ws"], poolEntries });
  assert.equal(r.sessionId, "session_abc");
  assert.equal(r.source, "on-duty:kimi");
  assert.match(r.note, /池/);
});

test("resolveKimiRoute：无 kimi 条目／workspace 不命中 → blocked 不投", () => {
  const dshOnly = {
    schema_version: 1,
    duty: [{ seat: "参议", seal: "bus-dsh", session_id: "session-45e20de9", workspace: "d:/ws" }],
  };
  const none = resolveKimiRoute(dshOnly, { ledgerWorkspace: ["d:/ws"] });
  assert.equal(none.sessionId, undefined);
  assert.equal(none.source, "blocked:kimi");

  const doc = {
    schema_version: 1,
    duty: [{ seat: "访客", seal: "bus-kimi", session_id: "session_abc", workspace: "d:/ws" }],
  };
  const other = resolveKimiRoute(doc, { ledgerWorkspace: ["d:/other"] });
  assert.equal(other.sessionId, undefined);
  assert.equal(other.source, "blocked:kimi");
});

// ── HTTP 投递 ───────────────────────────────────────────────────────────────
test("wakeKimi：200 即成功；鉴权头/URL/请求体形状正确", async () => {
  const dir = tmpDir();
  const token = "tok-abc123";
  fs.writeFileSync(path.join(dir, "server.token"), token);
  let seen = null;
  const { srv, port } = await startServer((req, res) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      seen = { url: req.url, auth: req.headers.authorization, body: Buffer.concat(chunks).toString("utf8") };
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ code: 0, msg: "ok", data: {}, request_id: "r1" }));
    });
  });
  writeInstance(dir, { port, heartbeatAt: Date.now() });
  try {
    const r = await wakeKimi({ sessionId: "session_x", text: "hello bus", kimiHome: dir });
    assert.equal(r.ok, true);
    assert.equal(r.port, port);
    assert.equal(seen.url, "/api/v1/sessions/session_x/prompts");
    assert.equal(seen.auth, `Bearer ${token}`);
    const body = JSON.parse(seen.body);
    assert.deepEqual(body.content, [{ type: "text", text: "hello bus" }]);
  } finally {
    srv.close();
  }
});

test("wakeKimi：401→auth-failed；404→session-not-found；连接拒→kimi-unreachable", async () => {
  const dir = tmpDir();
  const token = "tok-abc123";
  fs.writeFileSync(path.join(dir, "server.token"), token);
  const instances = writeInstance(dir, { port: 60001, heartbeatAt: Date.now() });

  // 401
  let code = 401;
  const { srv, port } = await startServer((req, res) => {
    res.writeHead(code);
    res.end("{}");
  });
  // 覆盖端口写真实监听端口
  fs.writeFileSync(path.join(instances, "inst.json"), JSON.stringify({ port, heartbeat_at: Date.now() }));
  try {
    const r401 = await wakeKimi({ sessionId: "session_x", text: "hi", kimiHome: dir });
    assert.equal(r401.ok, false);
    assert.equal(r401.code, "auth-failed");

    code = 404;
    const r404 = await wakeKimi({ sessionId: "session_x", text: "hi", kimiHome: dir });
    assert.equal(r404.code, "session-not-found");
  } finally {
    srv.close();
  }

  // 连接拒：端口还回系统后无监听
  const rRefused = await wakeKimi({ sessionId: "session_x", text: "hi", kimiHome: dir });
  assert.equal(rRefused.ok, false);
  assert.equal(rRefused.code, "kimi-unreachable");
  void instances;
});

test("wakeKimi：无 token／实例不新鲜／sid 形状不对 → 各自显式失败码", async () => {
  const empty = tmpDir(); // 没有 server.token
  const rNoToken = await wakeKimi({ sessionId: "session_x", text: "hi", kimiHome: empty });
  assert.equal(rNoToken.code, "no-token");

  const dir = tmpDir();
  fs.writeFileSync(path.join(dir, "server.token"), "tok");
  const instances = writeInstance(dir, { port: 60001, heartbeatAt: Date.now() - KIMI_INSTANCE_FRESH_MS - 1000 });
  const rStale = await wakeKimi({ sessionId: "session_x", text: "hi", kimiHome: dir });
  assert.equal(rStale.code, "kimi-server-not-fresh");
  void instances;

  const rBadSid = await wakeKimi({ sessionId: "sess_zcode", text: "hi", kimiHome: dir });
  assert.equal(rBadSid.code, "bad-session-id");
});

// ── tick 分道（kimi pass 与 dsh 通道互不干扰）───────────────────────────────
test("tick：to=kimi 的候选走 kimi 通道，to=dsh 的走 dsh 通道，互不串线", async () => {
  const dshCalls = [];
  const kimiCalls = [];
  const state = emptyState();
  const report = await runTick({
    config: cfgKimi(),
    state,
    host: {},
    deps: tickDeps([ev(10, "kimi-demo", "t-k1"), ev(11, "dsh-demo", "t-d1")], { dshCalls, kimiCalls }),
  });
  assert.equal(kimiCalls.length, 1);
  assert.equal(kimiCalls[0].sessionId, "session_kimi1");
  assert.match(kimiCalls[0].text, /t-k1/);
  assert.equal(dshCalls.length, 1);
  assert.equal(dshCalls[0].sessionId, "session-dsh1");
  assert.match(dshCalls[0].text, /t-d1/);
  assert.equal(report.kimi.delivered.length, 1);
  assert.equal(report.kimi.route.session_id, "session_kimi1");
  assert.equal(state.pending.length, 0);
});

test("tick：kimi 投递不新鲜（瞬时态）→ 入队 channel=kimi，服务回来下一轮补投；dsh 行不串", async () => {
  const dshCalls = [];
  const kimiCalls = [];
  const state = emptyState();
  const deps1 = tickDeps([ev(10, "kimi-demo", "t-k1")], {
    dshCalls,
    kimiCalls,
    kimiWake: { ok: false, code: "kimi-server-not-fresh", detail: "desktop 关了" },
  });
  const r1 = await runTick({ config: cfgKimi(), state, host: {}, deps: deps1 });
  assert.equal(r1.kimi.deferred[0].reason, "kimi-server-not-fresh");
  assert.equal(state.pending.length, 1);
  assert.equal(state.pending[0].channel, "kimi");
  assert.equal(state.pending[0].taskId, "t-k1");

  // 下一轮：服务回来，待补投走 kimi 通道投出；dsh 通道没有活也不误投 kimi 行
  const deps2 = tickDeps([], { dshCalls, kimiCalls });
  const r2 = await runTick({ config: cfgKimi(), state, host: {}, deps: deps2 });
  assert.equal(state.pending.length, 0);
  assert.equal(r2.kimi.delivered.length, 1);
  assert.equal(r2.kimi.delivered[0].taskId, "t-k1");
  assert.ok(!dshCalls.some((p) => p.text.includes("t-k1")), "kimi 行绝不能从 dsh 通道投出");
});

test("tick：kimi 同批 N≥2 合并一条注入（预算 1 也覆盖两单；2026-11-27 t-0312/0313 连发观感修）", async () => {
  const kimiCalls = [];
  const state = emptyState();
  const report = await runTick({
    config: cfgKimi(), // maxInjectPerCycle 缺省 1——合并批只算 1 条预算，恰证预算不受限合并
    state,
    host: {},
    deps: tickDeps([ev(10, "kimi-demo", "t-ka"), ev(11, "kimi-demo", "t-kb")], { kimiCalls }),
  });
  assert.equal(kimiCalls.length, 1, "两条候选只发一条合并注入（旧码逐条+预算拆批＝30s 连发）");
  assert.match(kimiCalls[0].text, /n=2/);
  assert.match(kimiCalls[0].text, /t-ka、t-kb/);
  assert.equal(report.kimi.delivered.length, 1);
  assert.equal(report.kimi.delivered[0].count, 2);
  assert.deepEqual(report.kimi.delivered[0].taskIds, ["t-ka", "t-kb"]);
  assert.equal(state.pending.length, 0, "整批记 injected——下一 tick 不得补投");
});

test("tick：kimi 单条候选不合并（维持原模板）；report 回报行不进合并批", async () => {
  const kimiCalls = [];
  const state = emptyState();
  const report = await runTick({
    config: cfgKimi({ maxInjectPerCycle: 2 }),
    state,
    host: {},
    deps: tickDeps(
      [
        ev(10, "kimi-demo", "t-k1"),
        { seq: 11, kind: "task.completed", task_id: "t-r1", payload: { delegator: "kimi-demo", summary: "办结" } },
      ],
      { kimiCalls },
    ),
  });
  assert.equal(kimiCalls.length, 2, "单条走原模板、report 行单投保真——合并批没有它们");
  const texts = kimiCalls.map((c) => c.text).join("\n");
  assert.match(texts, /seq=10 task=t-k1/, "单条候选维持原 triggerTemplate（v1.1 B 兼容）");
  assert.match(texts, /【总线回报】/, "report 行回报文案保真");
  assert.equal(state.pending.length, 0);
  assert.equal(report.kimi.delivered.length, 2);
});

test("tick：kimi 合并投递遇瞬态失败 → 整批入队 channel=kimi，服务恢复次轮补投", async () => {
  const kimiCalls = [];
  const state = emptyState();
  const deps1 = tickDeps([ev(10, "kimi-demo", "t-ka"), ev(11, "kimi-demo", "t-kb")], {
    kimiCalls,
    kimiWake: { ok: false, code: "kimi-server-not-fresh", detail: "desktop 关了" },
  });
  const r1 = await runTick({ config: cfgKimi(), state, host: {}, deps: deps1 });
  assert.equal(state.pending.length, 2, "整批留队不丢");
  assert.ok(state.pending.every((row) => row.channel === "kimi"));

  const deps2 = tickDeps([], { kimiCalls });
  const r2 = await runTick({ config: cfgKimi(), state, host: {}, deps: deps2 });
  assert.equal(r2.kimi.delivered.length, 1, "补投优先段投队首");
  assert.equal(r2.kimi.delivered[0].taskId, "t-ka");
  assert.equal(state.pending.length, 1, "预算 1——另一条留队下轮");
});

test("tick：kimi 路由 blocked → no-route 留队列不丢", async () => {
  const state = emptyState();
  const blockedRoute = () => ({ sessionId: undefined, source: "blocked:kimi", note: "无 kimi 条目", routable: [], skipped: [], diagnostics: [] });
  const r = await runTick({
    config: cfgKimi(),
    state,
    host: {},
    deps: tickDeps([ev(10, "kimi-demo", "t-k1")], { kimiRoute: blockedRoute }),
  });
  assert.equal(r.kimi.deferred[0].reason, "no-route");
  assert.equal(state.pending.length, 1);
  assert.equal(state.pending[0].channel, "kimi");
});

test("tick：kimiEnabled=false（默认）→ kimi 通道整段关闭，report.kimi=null", async () => {
  const kimiCalls = [];
  const state = emptyState();
  const report = await runTick({
    config: cfgKimi({ kimiEnabled: false }),
    state,
    host: {},
    deps: tickDeps([ev(10, "kimi-demo", "t-k1")], { kimiCalls }),
  });
  assert.equal(report.kimi, null);
  assert.equal(kimiCalls.length, 0);
  assert.equal(state.pending.length, 0);
});

test("tick：dryRun → kimi 候选只记 dry-run 不投不入队", async () => {
  const kimiCalls = [];
  const state = emptyState();
  const report = await runTick({
    config: cfgKimi({ dryRun: true }),
    state,
    host: {},
    deps: tickDeps([ev(10, "kimi-demo", "t-k1")], { kimiCalls }),
  });
  assert.equal(kimiCalls.length, 0);
  assert.equal(state.pending.length, 0);
  assert.equal(report.kimi.deferred[0].reason, "dry-run");
});

test("tick：同批 created 后紧跟终态（快任务）→ kimi 候选丢弃不白醒", async () => {
  const kimiCalls = [];
  const state = emptyState();
  const events = [ev(10, "kimi-demo", "t-k1"), { seq: 11, kind: "task.claimed", task_id: "t-k1" }];
  const report = await runTick({
    config: cfgKimi(),
    state,
    host: {},
    deps: tickDeps(events, { kimiCalls }),
  });
  assert.equal(kimiCalls.length, 0);
  assert.ok(report.dropped.some((d) => d.taskId === "t-k1"), "快任务应出现在 dropped");
});

// ── L1 t-0073 建议①：auth-failed/http-5xx/429 属瞬时，pending 不出队（防丢单）────────
test("tick：auth-failed/http-500 属瞬时——新候选与补投同命运留队；session-not-found 仍硬失败", async () => {
  const state = emptyState();
  const r1 = await runTick({
    config: cfgKimi(),
    state,
    host: {},
    deps: tickDeps([ev(10, "kimi-demo", "t-k1")], {
      kimiWake: { ok: false, code: "auth-failed", detail: "token 轮换了" },
    }),
  });
  assert.equal(state.pending.length, 1, "新候选 auth-failed → 入队");
  assert.equal(state.pending[0].channel, "kimi");
  assert.equal(r1.kimi.deferred[0].reason, "auth-failed");

  // 补投一轮仍 auth-failed：不出队（修复前这里会丢单）
  const r2 = await runTick({
    config: cfgKimi(),
    state,
    host: {},
    deps: tickDeps([], { kimiWake: { ok: false, code: "auth-failed", detail: "token 轮换了" } }),
  });
  assert.equal(state.pending.length, 1, "auth-failed 属瞬时，pending 必须留队");
  assert.equal(r2.kimi.deferred[0].reason, "auth-failed");

  // http-500 同判
  const r3 = await runTick({
    config: cfgKimi(),
    state,
    host: {},
    deps: tickDeps([], { kimiWake: { ok: false, code: "http-500", detail: "boom" } }),
  });
  assert.equal(state.pending.length, 1);
  assert.equal(r3.kimi.deferred[0].reason, "http-500");

  // 对照：session-not-found（真死会话）仍是硬失败 → 出队留痕
  const r4 = await runTick({
    config: cfgKimi(),
    state,
    host: {},
    deps: tickDeps([], { kimiWake: { ok: false, code: "session-not-found", detail: "会话已关" } }),
  });
  assert.equal(state.pending.length, 0);
  assert.equal(r4.kimi.failures.length, 1);
  assert.equal(r4.kimi.failures[0].code, "session-not-found");
});
