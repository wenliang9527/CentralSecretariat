// tick.test.mjs — 一轮完整逻辑：投递、忙转待补投、失败留痕、水位推进、干跑。
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { runTick } from "../src/tick.js";
import { emptyState, ledgerOffsetOf } from "../src/state.js";

const ME = "dsh-demo";
const KEY = "d:/ws/.agent-bus";

/** 造一个 config（tick 只用到这几个字段）。 */
function cfg(over) {
  return {
    busDir: "d:/ws/.agent-bus",
    workspaceRoot: "d:/ws",
    agentId: ME,
    sessionId: "session-abc",
    maxBytesPerCycle: 1 << 20,
    maxInjectPerCycle: 1,
    dryRun: false,
    triggerTemplate: "seq={seq} task={taskId}",
    mergedTriggerTemplate: "n={n} seq={seqFrom}..{seqTo} ids={taskIds}",
    promptMode: "queue",
    ...over,
  };
}

/** 造一个假的 read 返回。 */
function scanner(events, extra = {}) {
  return ({ offset }) => ({
    events,
    offset: offset + 100,
    tail: "T",
    reset: false,
    missing: false,
    bytesRead: 100,
    payloadStates: { inline: 0, externalized: 0, unavailable: 0, none: 0 },
    skippedLines: 0,
    lastLineTruncated: false,
    ...extra,
  });
}

const hit = (seq, taskId) => ({ kind: "task.created", seq, task_id: taskId, payload: { to: ME } });

test("命中即投：触发词只带 seq/task_id，水位与 injected 同时推进", async () => {
  const state = emptyState();
  const sent = [];
  const report = await runTick({
    config: cfg(),
    state,
    host: {},
    deps: {
      read: scanner([hit(93, "t-0018")]),
      wake: async (_host, args) => {
        sent.push(args);
        return { ok: true, status: "idle", busy: false };
      },
    },
  });
  assert.equal(sent.length, 1);
  assert.equal(sent[0].text, "seq=93 task=t-0018");
  assert.equal(sent[0].sessionId, "session-abc");
  assert.equal(report.delivered.length, 1);
  assert.deepEqual(ledgerOffsetOf(state, KEY), { offset: 100, tail: "T", lastSeq: 93 });
  assert.deepEqual(state.injected.map((r) => r.taskId), ["t-0018"]);
  assert.equal(state.pending.length, 0);
});

test("会话忙：本轮不投，进待补投；下一轮会话闲了再补投（宁延勿抢）", async () => {
  const state = emptyState();
  let busy = true;
  const sent = [];
  const deps = {
    read: scanner([hit(93, "t-0018")]),
    wake: async (_host, args) => {
      if (busy) return { ok: false, code: "busy", detail: "status=running" };
      sent.push(args);
      return { ok: true, status: "idle", busy: false };
    },
  };

  const r1 = await runTick({ config: cfg(), state, host: {}, deps });
  assert.equal(r1.delivered.length, 0);
  assert.deepEqual(r1.deferred, [{ taskId: "t-0018", seq: 93, reason: "busy", ledgerKey: KEY }]);
  assert.equal(state.pending.length, 1);
  assert.equal(state.pending[0].taskId, "t-0018");
  assert.ok(state.injected.length === 0, "没投成就不许记 injected");

  busy = false;
  const r2 = await runTick({ config: cfg(), state, host: {}, deps: { ...deps, read: scanner([]) } });
  assert.equal(r2.delivered.length, 1);
  assert.equal(sent.length, 1);
  assert.equal(state.pending.length, 0);
  assert.deepEqual(state.injected.map((r) => r.taskId), ["t-0018"]);
});

test("投递硬失败：留失败记录 + 进待补投，不阻塞下一轮", async () => {
  const state = emptyState();
  const report = await runTick({
    config: cfg(),
    state,
    host: {},
    deps: {
      read: scanner([hit(93, "t-0018")]),
      wake: async () => ({ ok: false, code: "no-session-controller", detail: "缺服务" }),
    },
  });
  assert.equal(report.delivered.length, 0);
  assert.equal(report.failures.length, 1);
  assert.equal(report.failures[0].code, "no-session-controller");
  assert.equal(state.pending.length, 1);
  assert.equal(state.pending[0].reason, "no-session-controller");
  assert.ok(state.injected.length === 0);
});

test("wake 自己抛错也不许炸掉整轮", async () => {
  const state = emptyState();
  const report = await runTick({
    config: cfg(),
    state,
    host: {},
    deps: {
      read: scanner([hit(93, "t-0018")]),
      wake: async () => {
        throw new Error("unexpected");
      },
    },
  });
  assert.equal(report.failures[0].code, "wake-threw");
  assert.equal(state.pending.length, 1);
});

test("dryRun：只记不投，且不入待补投（转 live 时不会一次性吐出历史）", async () => {
  const state = emptyState();
  let calls = 0;
  const report = await runTick({
    config: cfg({ dryRun: true }),
    state,
    host: {},
    deps: {
      read: scanner([hit(93, "t-0018")]),
      wake: async () => {
        calls += 1;
        return { ok: true };
      },
    },
  });
  assert.equal(calls, 0);
  assert.equal(report.delivered.length, 0);
  assert.equal(report.deferred[0].reason, "dry-run");
  assert.equal(state.pending.length, 0, "干跑不入队：否则转 live 会补投干跑期间的历史候选");
});

test("maxInjectPerCycle=1：同批多条命中只投一条，其余进待补投下一轮投", async () => {
  const state = emptyState();
  const sent = [];
  const deps = {
    read: scanner([hit(93, "t-a"), hit(94, "t-b"), hit(95, "t-c")]),
    wake: async (_h, args) => {
      sent.push(args.text);
      return { ok: true };
    },
  };
  const r1 = await runTick({ config: cfg(), state, host: {}, deps });
  assert.equal(r1.delivered.length, 1);
  assert.equal(state.pending.length, 2);
  assert.equal(ledgerOffsetOf(state, KEY).lastSeq, 95, "水位推进到本批最大 seq（其余由 pending 持有）");

  // v1.1 B 改变了这里：队列里剩 2 条时不再逐条投，而是一条合并触发词 + 整批清空。
  const r2 = await runTick({ config: cfg(), state, host: {}, deps: { ...deps, read: scanner([]) } });
  assert.equal(r2.delivered.length, 1, "2 条 pending 合并为一次注入");
  assert.equal(state.pending.length, 0, "合并注入成功后整批出队");
  assert.equal(r2.merged.count, 2);
  assert.deepEqual(r2.merged.taskIds, ["t-b", "t-c"], "原单条 t-b 与 t-c 合并");
  assert.deepEqual(
    state.injected.map((r) => r.taskId).sort(),
    ["t-a", "t-b", "t-c"],
    "合并批次里每条都要记 injected，否则下一 tick 会重投",
  );
  assert.equal(sent.length, 2, "第一次单条 + 第二次合并，共两次注入");
  assert.equal(sent[0], "seq=93 task=t-a");
  assert.match(sent[1], /seq=94\.\.95/, "合并触发词报 seq 范围");
  assert.match(sent[1], /t-b、t-c/, "合并触发词列 task_id");

  const r3 = await runTick({ config: cfg(), state, host: {}, deps: { ...deps, read: scanner([]) } });
  assert.equal(r3.delivered.length, 0, "队列已空，无注入");
  assert.equal(sent.length, 2);
});

test("补投失败（非 busy）会出队并留痕，不会卡在队列头阻塞后续", async () => {
  const state = emptyState();
  state.pending.push({ taskId: "t-old", seq: 50, trigger: "x", reason: "busy", queued_at: "2026-11-15T00:00:00Z" });
  const sent = [];
  const deps = {
    read: scanner([hit(96, "t-new")]),
    wake: async (_h, args) => {
      if (args.text === "x") return { ok: false, code: "bad-handle", detail: "无 followup" };
      sent.push(args.text);
      return { ok: true };
    },
  };
  const report = await runTick({ config: cfg({ maxInjectPerCycle: 2 }), state, host: {}, deps });
  assert.equal(report.failures[0].taskId, "t-old");
  assert.deepEqual(sent, ["seq=96 task=t-new"]);
  assert.equal(state.pending.length, 0);
});

test("unresolved（payload 取不到）只报告不投，也不推进 injected", async () => {
  const state = emptyState();
  const report = await runTick({
    config: cfg(),
    state,
    host: {},
    deps: {
      read: scanner([{ kind: "task.created", seq: 97, task_id: "t-97" }]),
      wake: async () => {
        throw new Error("不该被调用");
      },
    },
  });
  assert.equal(report.delivered.length, 0);
  assert.deepEqual(report.unresolved, [{ seq: 97, taskId: "t-97", ledgerKey: KEY }]);
  assert.equal(ledgerOffsetOf(state, KEY).lastSeq, 97);
});

test("台账缺失/切段：标志透传到报告，状态仍落盘", async () => {
  const state = emptyState();
  const report = await runTick({
    config: cfg(),
    state,
    host: {},
    deps: { read: scanner([], { missing: true, reset: true, offset: 0 }), wake: async () => ({ ok: true }) },
  });
  assert.equal(report.missing, true);
  assert.equal(report.reset, true);
  assert.equal(report.delivered.length, 0);
});

test("批⑤·完成回报端到端（L1 t-0117 阻断项投递层回归锁）：delegator=本机的 completed → delivered 含回报且 trigger 带回执摘要", async () => {
  const state = emptyState();
  const sent = [];
  const events = [
    { kind: "task.completed", seq: 30, task_id: "t-30", agent_id: "kimi-demo", payload: { delegator: ME, summary: "端到端回执摘要" } },
  ];
  const report = await runTick({
    config: cfg(),
    state,
    host: {},
    deps: {
      read: scanner(events),
      wake: async (_h, args) => {
        sent.push(args);
        return { ok: true };
      },
      log: () => {},
    },
  });
  assert.equal(report.delivered.length, 1, "回报候选必须真的投出去（t-0117：曾 100% 被 pendingVerdict 误杀）");
  assert.deepEqual(state.injected.map((r) => r.taskId), ["t-30"]);
  assert.ok(sent[0].text.includes("t-30"), "注入文本带 task_id");
  assert.ok(sent[0].text.includes("端到端回执摘要"), "注入文本带回执摘要");
});

test("补投窄尾款收口（t-0118 §4）：report 候选补投走**单条**回报文案，不参与合并批", async () => {
  // 场景：report＋hit 两候选同轮；report 首投遇 busy（断循环）→ 进 pending；hit 次轮作新候选照投。
  // 次轮 report 从 pending 单投——trigger 入队时已渲染为回报文案（含 K1 收据），合并模板不再吞收据。
  const state = emptyState();
  let busy = true;
  const sent = [];
  const deps = {
    read: scanner([
      { kind: "task.completed", seq: 93, task_id: "t-rep", agent_id: "other-agent", payload: { delegator: ME, summary: "交卷收据XYZ" } },
      hit(94, "t-new"),
    ]),
    wake: async (_host, args) => {
      if (busy) return { ok: false, code: "busy", detail: "status=running" };
      sent.push(args);
      return { ok: true, status: "idle", busy: false };
    },
  };
  const r1 = await runTick({ config: cfg(), state, host: {}, deps });
  assert.equal(state.pending.some((row) => row.taskId === "t-rep" && row.report === true && typeof row.trigger === "string" && row.trigger.includes("总线回报")), true, "report 候选入队时已带回报文案（trigger 保真）");
  busy = false;
  const r2 = await runTick({ config: cfg(), state, host: {}, deps: { ...deps, read: scanner([]) } });
  assert.equal(r2.delivered.length, 2, "次轮：report 单投＋hit 新候选投 = 双达");
  const repSent = sent.find((a) => String(a.text).includes("总线回报"));
  assert.ok(repSent !== undefined, "report 行走**单条**回报文案补投（不参与合并模板）");
  assert.ok(String(repSent.text).includes("交卷收据XYZ"), "K1 收据保真直达");
  assert.ok(sent.some((a) => String(a.text).includes("t-new")), "hit 行照投");
});

test("t-0147 P1-③ 跨轮补投回归：runtime.taskStatus 跨轮共享（生产形状）——回报首投 busy→pending→次轮补投成功", async () => {
  // 生产形状（index.js:84 runtime 跨 tick 共享 taskStatus）＝左相探针实证 delivered=0 的盲区形状；
  // 修复前 :310 补投清洗无 allowTerminal → 次轮判「已终态」丢弃 → 回报静默丢。
  const state = emptyState();
  const runtime = { taskStatus: {} };
  let busy = true;
  const sent = [];
  const deps = {
    read: scanner([
      { kind: "task.completed", seq: 30, task_id: "t-cross", agent_id: "other", payload: { delegator: ME, summary: "跨轮回执" } },
    ]),
    wake: async (_h, args) => {
      if (busy) return { ok: false, code: "busy", detail: "status=running" };
      sent.push(args);
      return { ok: true, status: "idle", busy: false };
    },
    log: () => {},
  };
  const r1 = await runTick({ config: cfg(), state, host: {}, deps, runtime });
  assert.equal(state.pending.some((row) => row.taskId === "t-cross" && row.report === true), true, "首投 busy → 回报进 pending");
  busy = false;
  const r2 = await runTick({ config: cfg(), state, host: {}, deps: { ...deps, read: scanner([]) }, runtime });
  assert.equal(r2.delivered.length, 1, "次轮补投成功（修复前：清洗判已终态丢弃 → delivered=0，静默丢回报）");
  assert.ok(String(sent[0]?.text ?? "").includes("跨轮回执"), "K1 收据保真");
});

test("t-0148 C4 expired 双语义：created+expired 同批——定向任务卡 0 注入（清洗）＋expired 回报 1 注入（知情投递）", async () => {
  // 理想行为＝收到「你的单被 A10 回收了」的回报、不被任务卡白醒（t-0130 明令要治的烧 token 病）。
  const state = emptyState();
  const sent = [];
  const events = [
    hit(40, "t-gone"),
    { kind: "task.expired", seq: 41, task_id: "t-gone", agent_id: "system", payload: { delegator: ME } },
  ];
  const report = await runTick({
    config: cfg({ maxInjectPerCycle: 2 }), // 两条候选都进投递循环（budget 1 会截断 report 候选）
    state,
    host: {},
    deps: { read: scanner(events), wake: async (_h, args) => { sent.push(args); return { ok: true }; }, log: () => {} },
  });
  const taskCards = sent.filter((a) => !String(a.text).includes("总线回报"));
  const reports = sent.filter((a) => String(a.text).includes("总线回报"));
  assert.equal(taskCards.length, 0, "定向任务卡被 expired 清洗：0 注入（created 清洗机制）");
  assert.equal(reports.length, 1, "expired 回报知情投递：1 注入（classify 四态机制）——两机制独立并存");
  assert.equal(report.delivered.length, 1, "delivered 恰一条＝回报");
});

// ── #6 重放区分（御批 2026-11-21）：全量重读≠活跃证据 ──────────────────────────

const noopSweep = async () => ({ changed: false, retired: [], refreshed: 0, initialized: 0, alarms: [], dutyLeft: 0, supersededCount: 0 });
const noopPool = async () => ({ changed: false, poolsTouched: 0, alarms: [] });
const wakeOk = async () => ({ ok: true, status: "idle", busy: false });

test("#6 首跑/新账全量重读不刷心跳：businessLedgerKeys 空（历史重放洗白心跳＝「越重启越不休眠」病复发）", async () => {
  const captured = [];
  const state = emptyState();
  await runTick({
    config: cfg({ routeMode: "config", onDutyPath: "d:/x/duty.json", skipBacklogOnFirstRun: true }),
    state,
    host: {},
    deps: {
      read: scanner([hit(93, "t-1"), { kind: "task.progress", seq: 94, task_id: "t-1" }]),
      wake: wakeOk,
      idleSweep: async (args) => {
        captured.push([...args.businessLedgerKeys]);
        return noopSweep();
      },
      poolHeartbeat: noopPool,
    },
  });
  assert.deepEqual(captured[0], [], "首见账全量读＝重放：零业务计数（候选照旧只养水位不投）");
});

test("#6 reset 归零重读：seq≤旧水位＝回放不刷；含新鲜行才刷；正常增量照刷（回归锚）", async () => {
  const captured = [];
  const state = emptyState();
  state.offsets[KEY] = { offset: 100, tail: "T", lastSeq: 93 };
  const resetRead = (events) => () => ({
    events,
    offset: 200,
    tail: "T2",
    reset: true,
    missing: false,
    bytesRead: 100,
    payloadStates: { inline: events.length, externalized: 0, unavailable: 0, none: 0 },
    skippedLines: 0,
    lastLineTruncated: false,
  });
  const cfgX = () => cfg({ routeMode: "config", onDutyPath: "d:/x/duty.json" });
  const capSweep = async (args) => {
    captured.push([...args.businessLedgerKeys]);
    return noopSweep();
  };
  // 轮 1：reset 重读，回放行 seq 90/93（≤旧水位 93）→ 不刷
  await runTick({ config: cfgX(), state, host: {}, deps: { read: resetRead([hit(90, "t-old"), hit(93, "t-old2")]), wake: wakeOk, idleSweep: capSweep, poolHeartbeat: noopPool } });
  assert.deepEqual(captured[0], [], "seq 90/93 ≤ 旧水位 93＝回放");
  // 轮 2：reset 重读混入新鲜行 seq 95 → 刷
  await runTick({ config: cfgX(), state, host: {}, deps: { read: resetRead([hit(95, "t-new")]), wake: wakeOk, idleSweep: capSweep, poolHeartbeat: noopPool } });
  assert.deepEqual(captured[1], [KEY], "seq 95 > 93＝真新鲜，照刷");
  // 轮 3：正常增量（reset:false）新业务事件照刷（#6 不伤主路径）
  await runTick({ config: cfgX(), state, host: {}, deps: { read: () => ({ events: [hit(97, "t-new2")], offset: 300, tail: "T3", reset: false, missing: false, bytesRead: 50, payloadStates: { inline: 1, externalized: 0, unavailable: 0, none: 0 }, skippedLines: 0, lastLineTruncated: false }), wake: wakeOk, idleSweep: capSweep, poolHeartbeat: noopPool } });
  assert.deepEqual(captured[2], [KEY], "正常增量照刷");
});

// ── #5 busDirs 热插拔（御批 2026-11-21）：清单 diff 盯防面 ─────────────────────

test("#5 清单＋账：新增账当轮即盯、首见只养水位不投（免重启 DSH）", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tick-hotplug-"));
  fs.writeFileSync(path.join(dir, "busDirs.json"), JSON.stringify({ ledgers: ["d:/ws/.agent-bus", { workspaceRoot: "d:/ws2" }] }), "utf8");
  const state = emptyState();
  const log = [];
  const report = await runTick({
    config: cfg({ routeMode: "config", stateDir: dir, skipBacklogOnFirstRun: true }),
    state,
    host: {},
    deps: {
      read: ({ busDir }) => ({
        events: String(busDir).replace(/\\/g, "/") === "d:/ws2/.agent-bus" ? [hit(5, "t-hist")] : [],
        offset: 0,
        tail: "",
        reset: false,
        missing: true,
        bytesRead: 0,
        payloadStates: { inline: 0, externalized: 0, unavailable: 0, none: 0 },
        skippedLines: 0,
        lastLineTruncated: false,
      }),
      wake: wakeOk,
      log: (l) => log.push(l),
    },
  });
  assert.equal(report.ledgers.length, 2, "清单两账全盯（含新增 ws2）");
  assert.ok(log.some((l) => l.includes("热插拔＋账[ws2]")), "新增账落热插拔日志");
  assert.equal(report.delivered.length, 0, "新账历史候选只养水位不补投（宁可不投历史）");
  assert.equal(state.offsets["d:/ws2/.agent-bus"].lastSeq, 5, "新账水位已养到 5");
  fs.rmSync(dir, { recursive: true, force: true });
});

test("#5 清单－账：拔下即停盯＋水位清除（重挂按新账语义）；pending 行保留", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tick-hotplug2-"));
  fs.writeFileSync(path.join(dir, "busDirs.json"), JSON.stringify({ ledgers: ["d:/ws/.agent-bus"] }), "utf8");
  const state = emptyState();
  state.offsets["d:/ws/.agent-bus"] = { offset: 10, tail: "A", lastSeq: 3 };
  state.offsets["d:/ws2/.agent-bus"] = { offset: 50, tail: "W", lastSeq: 7 };
  state.pending.push({ taskId: "t-hold", seq: 7, trigger: "x", reason: "busy", ledgerKey: "d:/ws2/.agent-bus", workspace: "ws2", workspaceRoot: "d:/ws2" });
  const log = [];
  const report = await runTick({
    config: {
      ...cfg({ routeMode: "config", stateDir: dir }),
      ledgers: [
        { key: "d:/ws/.agent-bus", busDir: "d:/ws/.agent-bus", workspaceRoot: "d:/ws", name: "ws" },
        { key: "d:/ws2/.agent-bus", busDir: "d:/ws2/.agent-bus", workspaceRoot: "d:/ws2", name: "ws2" },
      ],
    },
    state,
    host: {},
    deps: {
      read: () => ({ events: [], offset: 0, tail: "", reset: false, missing: true, bytesRead: 0, payloadStates: { inline: 0, externalized: 0, unavailable: 0, none: 0 }, skippedLines: 0, lastLineTruncated: false }),
      log: (l) => log.push(l),
    },
  });
  assert.equal(report.ledgers.length, 1, "拔下 ws2：盯防面只剩 base");
  assert.equal(state.offsets["d:/ws2/.agent-bus"], undefined, "水位已清（重挂＝新账语义，只养水位不补投）");
  assert.ok(log.some((l) => l.includes("热插拔－账[ws2]")), "拔账落日志");
  assert.equal(state.pending.length, 1, "pending 行保留（没投出去的活不因拔账丢失）");
  fs.rmSync(dir, { recursive: true, force: true });
});

test("#5 清单损坏/零有效：保留现盯防面＋报警指纹去重（30s 不复读机）", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tick-hotplug3-"));
  fs.writeFileSync(path.join(dir, "busDirs.json"), "{bad json", "utf8");
  const state = emptyState();
  const runtime = {};
  const cfgX = () => cfg({ routeMode: "config", stateDir: dir });
  const log1 = [];
  const r1 = await runTick({ config: cfgX(), state, host: {}, runtime, deps: { read: scanner([]), log: (l) => log1.push(l) } });
  assert.equal(r1.ledgers.length, 1, "现盯防面保留（不因清单损坏清空——看不懂的清单不改）");
  assert.equal(log1.filter((l) => l.includes("热插拔清单不可用")).length, 1, "报警一次");
  const log2 = [];
  await runTick({ config: cfgX(), state, host: {}, runtime, deps: { read: scanner([]), log: (l) => log2.push(l) } });
  assert.equal(log2.filter((l) => l.includes("热插拔清单不可用")).length, 0, "同 reason 第二轮静默（runtime 指纹去重）");
  fs.writeFileSync(path.join(dir, "busDirs.json"), JSON.stringify([]), "utf8"); // 换成零有效账（新 reason）
  const log3 = [];
  await runTick({ config: cfgX(), state, host: {}, runtime, deps: { read: scanner([]), log: (l) => log3.push(l) } });
  assert.equal(log3.filter((l) => l.includes("热插拔清单不可用")).length, 1, "reason 变化＝新指纹，再报一次");
  fs.rmSync(dir, { recursive: true, force: true });
});

test("#4 tick 接线：池占用探活死亡报警经 runTick 上浮（deps.probe 同源注入）", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tick-poolprobe-"));
  const poolsDir = path.join(dir, "identity-pools");
  fs.mkdirSync(poolsDir, { recursive: true });
  fs.writeFileSync(
    path.join(poolsDir, "p.json"),
    JSON.stringify({ schema_version: 1, workspace_key: "d:/ws", seats: [], occupancy: [{ seat: "池参议", agent_id: "A", session_id: "session-dead", claimed_at: "x" }] }, null, 2) + "\n",
    "utf8",
  );
  const report = await runTick({
    config: cfg({ routeMode: "config", onDutyPath: path.join(dir, "duty.json"), idleThresholdMs: 6 * 3600_000 }),
    state: emptyState(),
    host: {},
    deps: {
      read: scanner([]),
      probe: async () => ({ ok: false, code: "session-not-found" }),
      idleSweep: noopSweep,
    },
  });
  const alarms = (report.poolHeartbeat && report.poolHeartbeat.alarms) ?? [];
  assert.ok(alarms.some((a) => a.text.includes("探活死亡") && a.text.includes("session-dead")), "occupant 级死亡报警经 tick 上浮");
  fs.rmSync(dir, { recursive: true, force: true });
});

test("P-s3 路由消费：回报候选带委派方 session_id 真据 → dsh 通道直达该会话（跳 duty 表猜）；未及/形状不合法回落原路由", async () => {
  const state = emptyState();
  const sent = [];
  const routeStub = { sessionId: "session-abc", source: "on-duty", note: "test-route", dutyCount: 1, routable: [], skipped: [], diagnostics: [] };
  // 同批 created（委派方 session_id=session-real-999）＋completed（承办者 tag/session 盖行）——
  // 回报候选直达 session-real-999，不用 duty 表给的 session-abc（t-0151 投窗病根的投递面解）。
  const report = await runTick({
    config: cfg(),
    state,
    host: {},
    deps: {
      read: scanner([
        { kind: "task.created", seq: 60, task_id: "t-ps3", agent_id: ME, session_tag: "session-tag-demo", session_id: "session-real-999", payload: { to: "X" } },
        { kind: "task.completed", seq: 61, task_id: "t-ps3", agent_id: "X", session_tag: "池中书", session_id: "session-actor-1", payload: { delegator: ME, summary: "收据" } },
      ]),
      route: () => routeStub,
      wake: async (_host, args) => { sent.push(args); return { ok: true, status: "idle", busy: false }; },
    },
  });
  assert.equal(sent.length, 1, "回报候选照投");
  assert.equal(sent[0].sessionId, "session-real-999", "直达委派方会话（非 duty 表 session-abc，更非承办者 session-actor-1）");

  // 对照①：created 不在映射（增量窗口外）→ session_id 空 → 回落原 route（session-abc）
  const state2 = emptyState();
  const sent2 = [];
  await runTick({
    config: cfg(), state: state2, host: {},
    deps: {
      read: scanner([{ kind: "task.completed", seq: 62, task_id: "t-orphan", agent_id: "Y", payload: { delegator: ME } }]),
      route: () => routeStub,
      wake: async (_h, args) => { sent2.push(args); return { ok: true, status: "idle", busy: false }; },
    },
  });
  assert.equal(sent2[0]?.sessionId, "session-abc", "映射未及＝回落 duty 表路由（宁缺毋错，零行为变化）");

  // 对照②：行内 session_id 形状不合法（非 session- 形状）→ 不直达，回落原 route
  const state3 = emptyState();
  const sent3 = [];
  await runTick({
    config: cfg(), state: state3, host: {},
    deps: {
      read: scanner([
        { kind: "task.created", seq: 63, task_id: "t-bad", agent_id: ME, session_tag: "session-tag-demo", session_id: "garbage-sid", payload: { to: "X" } },
        { kind: "task.completed", seq: 64, task_id: "t-bad", agent_id: "X", payload: { delegator: ME } },
      ]),
      route: () => routeStub,
      wake: async (_h, args) => { sent3.push(args); return { ok: true, status: "idle", busy: false }; },
    },
  });
  assert.equal(sent3[0]?.sessionId, "session-abc", "形状不合法＝不直达（SESSION_SHAPE_RES.dsh 闸）");

  // 对照③：定向单候选（非 report）不消费行内 session_id——目标是承办者，行内是委派方会话
  const state4 = emptyState();
  const sent4 = [];
  await runTick({
    config: cfg(), state: state4, host: {},
    deps: {
      read: scanner([{ kind: "task.created", seq: 65, task_id: "t-dir", agent_id: "X", session_id: "session-someone-else", payload: { to: ME } }]),
      route: () => routeStub,
      wake: async (_h, args) => { sent4.push(args); return { ok: true, status: "idle", busy: false }; },
    },
  });
  assert.equal(sent4[0]?.sessionId, "session-abc", "定向单不走 delegationRouteFor（仅 report 候选消费）");
  assert.equal(report.delivered[0]?.session_id, "session-real-999", "delivered 随行真据（排障可查）");
});

test("软项③（t-0142）：idleSweep:false 时池报警仍上浮日志——dedupeAlarms 挪出守卫（算而不报＝值守盲装的修）", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tick-dedupe3-"));
  const poolsDir = path.join(dir, "identity-pools");
  fs.mkdirSync(poolsDir, { recursive: true });
  fs.writeFileSync(
    path.join(poolsDir, "p.json"),
    JSON.stringify({ schema_version: 1, workspace_key: "d:/ws", seats: [], occupancy: [{ seat: "池参议", agent_id: "A", session_id: "session-dead3", claimed_at: "x", bridge_seen_at: new Date(Date.now() - 10 * 3600_000).toISOString() }] }, null, 2) + "\n",
    "utf8",
  );
  const log = [];
  await runTick({
    config: cfg({ idleSweep: false, onDutyPath: path.join(dir, "duty.json"), idleThresholdMs: 6 * 3600_000 }),
    state: emptyState(),
    host: {},
    deps: { read: scanner([]), probe: async () => ({ ok: false, code: "session-not-found" }), log: (l) => log.push(l) },
    runtime: {},
  });
  const fired = log.filter((l) => l.includes("池占用报警") && l.includes("session-dead3")); // 锚报警前缀（裸 sid 会撞路由日志的巧合命中——M9c 首跑教训）
  assert.ok(fired.length > 0, `idleSweep:false 时池报警照落日志（原 dedupeAlarms 在守卫内＝报警算出不打印）；日志=${JSON.stringify(log.filter((l) => l.includes("池")).slice(0, 2))}`);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("边角 D（t-0142）：dryRun 轮不产业务信号——重放历史不再刷池 seen（#6 闸不被 dryRun 绕过）", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tick-dryd-"));
  const poolsDir = path.join(dir, "identity-pools");
  fs.mkdirSync(poolsDir, { recursive: true });
  const pf = path.join(poolsDir, "p.json");
  fs.writeFileSync(
    pf,
    JSON.stringify({ schema_version: 1, workspace_key: "d:/ws", seats: [], occupancy: [{ seat: "池章京甲", agent_id: "A", session_id: "session-occ-9", claimed_at: "x" }] }, null, 2) + "\n",
    "utf8",
  );
  await runTick({
    config: cfg({ dryRun: true, onDutyPath: path.join(dir, "duty.json"), idleThresholdMs: 6 * 3600_000 }),
    state: emptyState(),
    host: {},
    deps: {
      read: scanner([hit(95, "t-dry9")]), // 新鲜业务事件——但干跑不得刷心跳
      probe: async () => ({ ok: true }),
    },
    runtime: {},
  });
  const occ = JSON.parse(fs.readFileSync(pf, "utf8")).occupancy[0];
  assert.equal(occ.bridge_seen_at, undefined, "干跑轮 seen 不写（businessLedgerKeys 不收干跑账——验收轮不洗白心跳）");
  fs.rmSync(dir, { recursive: true, force: true });
});
