// v11.test.mjs — 需求单 v1.1 两条款的验收用例（t-0020）。
//
// 条款 A：补投前 re-validate —— 已终态（claimed/completed/cancelled/failed）的任务不再补投。
// 条款 B：同批合并触发词 —— 同一 tick 的待补投 N≥2 条合成一条，单条维持原模板。
import test from "node:test";
import assert from "node:assert/strict";
import { runTick } from "../src/tick.js";
import { emptyState } from "../src/state.js";
import { pendingVerdict, renderMergedTrigger, trackTaskStatus } from "../src/filter.js";

const ME = "dsh-demo";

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

function scanner(events, extra = {}) {
  return ({ offset }) => ({
    events,
    offset: offset + 100,
    tail: "T",
    reset: false,
    missing: false,
    bytesRead: 100,
    payloadStates: { inline: 0, externalized: 0, unavailable: 0, inline0: 0 },
    skippedLines: 0,
    lastLineTruncated: false,
    ...extra,
  });
}

const hit = (seq, taskId) => ({ kind: "task.created", seq, task_id: taskId, payload: { to: ME } });
const status = (seq, taskId, kind) => ({ kind, seq, task_id: taskId, agent_id: ME });
const pend = (taskId, seq) => ({ taskId, seq, trigger: `seq=${seq} task=${taskId}`, reason: "busy", queued_at: "2026-11-15T00:00:00Z" });

// ── 条款 A ────────────────────────────────────────────────────────────────

test("A/trackTaskStatus：只收终态事件，乱序时保留更靠后的那条", () => {
  const map = {};
  trackTaskStatus(map, [
    hit(10, "t-x"), // created 不入表（不是终态）
    status(11, "t-x", "task.claimed"),
    status(15, "t-x", "task.completed"),
    status(12, "t-x", "task.failed"), // 更早的 seq → 必须被忽略
    { kind: "task.progress", seq: 16, task_id: "t-x" }, // 非终态 → 忽略
  ]);
  assert.deepEqual(map["t-x"], { status: "task.completed", seq: 15 });
});

test("A/trackTaskStatus：四种终态都认", () => {
  const map = {};
  trackTaskStatus(map, [
    status(1, "t-a", "task.claimed"),
    status(2, "t-b", "task.completed"),
    status(3, "t-c", "task.cancelled"),
    status(4, "t-d", "task.failed"),
  ]);
  assert.equal(Object.keys(map).length, 4);
  assert.equal(map["t-a"].status, "task.claimed");
  assert.equal(map["t-d"].status, "task.failed");
});

test("A/pendingVerdict：无记录放行，有终态丢弃并给出依据 seq", () => {
  const map = { "t-x": { status: "task.claimed", seq: 11 } };
  assert.deepEqual(pendingVerdict(map, "t-unknown"), { drop: false });
  assert.deepEqual(pendingVerdict(map, "t-x"), { drop: true, status: "task.claimed", seq: 11 });
  assert.deepEqual(pendingVerdict(undefined, "t-x"), { drop: false }, "表缺失时退化成照旧补投");
});

test("A 验收①：pending 里的任务已被 claimed → 补投丢弃 + 留诊断，不白醒会话", async () => {
  const state = emptyState();
  state.pending.push(pend("t-old", 50));
  const sent = [];
  const logs = [];
  const runtime = {};
  const report = await runTick({
    config: cfg(),
    state,
    host: {},
    runtime,
    deps: {
      // 本轮增量里带着 t-old 的 claimed（dsh 忙的这段时间里它已被别人认领）
      read: scanner([status(60, "t-old", "task.claimed")]),
      wake: async (_h, args) => {
        sent.push(args);
        return { ok: true };
      },
      log: (line) => logs.push(line),
    },
  });
  assert.equal(sent.length, 0, "不该叫醒会话");
  assert.equal(report.dropped.length, 1);
  assert.deepEqual(report.dropped[0], {
    taskId: "t-old",
    seq: 50,
    status: "task.claimed",
    atSeq: 60,
    ledgerKey: "d:/ws/.agent-bus",
  });
  assert.equal(state.pending.length, 0, "丢弃后出队");
  assert.ok(
    logs.some((l) => l.includes("补投丢弃") && l.includes("t-old") && l.includes("60")),
    "必须留诊断行（taskId + 原因 + 依据 seq）",
  );
});

test("A：终态表跨 tick 保留（内存表由 runtime 持有），后续 tick 仍能丢弃", async () => {
  const state = emptyState();
  const runtime = {};
  const sent = [];
  // 第一 tick：只看到 claimed，队列里此时还没有该任务
  await runTick({
    config: cfg(),
    state,
    host: {},
    runtime,
    deps: { read: scanner([status(60, "t-late", "task.completed")]), wake: async () => ({ ok: true }) },
  });
  // 第二 tick：该任务被塞进队列（模拟别的路径入队），应被第一 tick 记下的终态挡住
  state.pending.push(pend("t-late", 55));
  const report = await runTick({
    config: cfg(),
    state,
    host: {},
    runtime,
    deps: {
      read: scanner([]),
      wake: async (_h, args) => {
        sent.push(args);
        return { ok: true };
      },
    },
  });
  assert.equal(sent.length, 0);
  assert.equal(report.dropped[0].taskId, "t-late");
  assert.equal(report.dropped[0].status, "task.completed");
});

test("A：新候选在同一批增量里已被 claimed（快任务）→ 也不投", async () => {
  const state = emptyState();
  const sent = [];
  const report = await runTick({
    config: cfg(),
    state,
    host: {},
    runtime: {},
    deps: {
      read: scanner([hit(93, "t-fast"), status(94, "t-fast", "task.claimed")]),
      wake: async (_h, args) => {
        sent.push(args);
        return { ok: true };
      },
    },
  });
  assert.equal(sent.length, 0, "created 紧接着 claimed = 无需叫醒");
  assert.equal(report.dropped[0].taskId, "t-fast");
});

test("A：未终态的任务照旧补投（不能过度丢弃）", async () => {
  const state = emptyState();
  state.pending.push(pend("t-live", 50));
  const sent = [];
  const report = await runTick({
    config: cfg(),
    state,
    host: {},
    runtime: {},
    deps: {
      read: scanner([{ kind: "task.progress", seq: 60, task_id: "t-live" }]),
      wake: async (_h, args) => {
        sent.push(args);
        return { ok: true };
      },
    },
  });
  assert.equal(sent.length, 1, "progress 不算终态，仍要投");
  assert.equal(report.dropped.length, 0);
  assert.equal(state.pending.length, 0);
});

// ── 条款 B ────────────────────────────────────────────────────────────────

test("B/renderMergedTrigger：报 N、seq 范围、task_id 列表", () => {
  const text = renderMergedTrigger(
    [
      { taskId: "t-a", seq: 90 },
      { taskId: "t-b", seq: 92 },
      { taskId: "t-c", seq: 91 },
    ],
    "n={n} seq={seqFrom}..{seqTo} ids={taskIds}",
  );
  assert.equal(text, "n=3 seq=90..92 ids=t-a、t-b、t-c");
});

test("B/renderMergedTrigger：task_id 超 5 个写「等 N 条」", () => {
  const rows = Array.from({ length: 8 }, (_, i) => ({ taskId: `t-${i}`, seq: i }));
  const text = renderMergedTrigger(rows, "n={n} seq={seqFrom}..{seqTo} ids={taskIds}");
  assert.match(text, /n=8/);
  assert.match(text, /ids=t-0、t-1、t-2、t-3、t-4 等 8 条/);
  assert.doesNotMatch(text, /t-5/, "第 6 个及以后不再列出");
});

test("B 验收②：pending 3 条同 tick → 一条合并触发词，队列清空，整批记 injected", async () => {
  const state = emptyState();
  state.pending.push(pend("t-a", 90), pend("t-b", 91), pend("t-c", 92));
  const sent = [];
  const report = await runTick({
    config: cfg(),
    state,
    host: {},
    runtime: {},
    deps: {
      read: scanner([]),
      wake: async (_h, args) => {
        sent.push(args);
        return { ok: true, status: "idle" };
      },
    },
  });
  assert.equal(sent.length, 1, "3 条只注入一次");
  assert.equal(sent[0].text, "n=3 seq=90..92 ids=t-a、t-b、t-c");
  assert.equal(report.merged.count, 3);
  assert.deepEqual(report.merged.taskIds, ["t-a", "t-b", "t-c"]);
  assert.equal(report.merged.seqFrom, 90);
  assert.equal(report.merged.seqTo, 92);
  assert.equal(state.pending.length, 0, "整批出队");
  assert.deepEqual(state.injected.map((r) => r.taskId).sort(), ["t-a", "t-b", "t-c"], "每条都要记 injected");
});

test("B 验收③回归：pending 只有 1 条时维持原单条模板，不合并", async () => {
  const state = emptyState();
  state.pending.push(pend("t-solo", 77));
  const sent = [];
  const report = await runTick({
    config: cfg(),
    state,
    host: {},
    runtime: {},
    deps: {
      read: scanner([]),
      wake: async (_h, args) => {
        sent.push(args);
        return { ok: true };
      },
    },
  });
  assert.equal(sent.length, 1);
  assert.equal(sent[0].text, "seq=77 task=t-solo", "单条走原模板，一个字段都不变");
  assert.equal(report.merged, null, "没有发生合并");
  assert.equal(state.pending.length, 0);
});

test("B：合并注入遇 busy 时队列原样保留（下次再合并），不丢任务", async () => {
  const state = emptyState();
  state.pending.push(pend("t-a", 90), pend("t-b", 91));
  const report = await runTick({
    config: cfg(),
    state,
    host: {},
    runtime: {},
    deps: {
      read: scanner([]),
      wake: async () => ({ ok: false, code: "busy", detail: "status=running" }),
    },
  });
  assert.equal(report.merged, null);
  assert.equal(report.deferred[0].reason, "still-busy");
  assert.equal(state.pending.length, 2, "忙就不出队");
  assert.equal(state.injected.length, 0);
});

test("B+A 组合：先丢弃已终态，再用剩下的（≥2 条）合并", async () => {
  const state = emptyState();
  state.pending.push(pend("t-dead", 80), pend("t-a", 90), pend("t-b", 91));
  const sent = [];
  const report = await runTick({
    config: cfg(),
    state,
    host: {},
    runtime: {},
    deps: {
      read: scanner([status(95, "t-dead", "task.completed")]),
      wake: async (_h, args) => {
        sent.push(args);
        return { ok: true };
      },
    },
  });
  assert.equal(report.dropped.length, 1);
  assert.equal(report.dropped[0].taskId, "t-dead");
  assert.equal(sent.length, 1);
  assert.equal(sent[0].text, "n=2 seq=90..91 ids=t-a、t-b", "丢弃后剩 2 条，合并里不含 t-dead");
  assert.equal(state.pending.length, 0);
});
