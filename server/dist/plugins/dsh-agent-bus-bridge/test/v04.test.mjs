// v04.test.mjs — M-B 桥 v0.4「多工作区台账」验收（t-0024）。
//
// 提案 §3 三条要点，逐条钉住：
//   ① busDir 单值 → busDirs[] 数组（向后兼容单值仍收）；
//   ② state schema 升 offsets 映射，旧 state 自动升级按首跑跳过补投（宁可不投历史）；
//   ③ 触发词带工作区标识与 workspace_root；多台账→单会话（方案 A）。
import test from "node:test";
import assert from "node:assert/strict";
import { resolveConfig, renderTrigger, ledgerKeyOf, workspaceNameOf, DEFAULTS } from "../src/config.js";
import { runTick } from "../src/tick.js";
import { emptyState, ledgerOffsetOf } from "../src/state.js";
import { renderTriggers, renderMergedTrigger } from "../src/filter.js";

const ME = "dsh-demo";
const A = { key: "d:/ws-a/.agent-bus", busDir: "d:/ws-a/.agent-bus", workspaceRoot: "d:/ws-a", name: "ws-a" };
const B = { key: "d:/ws-b/.agent-bus", busDir: "d:/ws-b/.agent-bus", workspaceRoot: "d:/ws-b", name: "ws-b" };

function cfg(over) {
  return {
    ledgers: [A, B],
    busDir: A.busDir,
    workspaceRoot: A.workspaceRoot,
    agentId: ME,
    sessionId: "session-abc",
    maxBytesPerCycle: 1 << 20,
    maxInjectPerCycle: 2,
    dryRun: false,
    skipBacklogOnFirstRun: true,
    triggerTemplate: "[{workspace}] seq={seq} task={taskId} root={workspaceRoot}",
    mergedTriggerTemplate: "[{workspace}] n={n} seq={seqFrom}..{seqTo} ids={taskIds} root={workspaceRoot}",
    promptMode: "queue",
    ...over,
  };
}

/** 按 busDir 分流的假 read：每个账喂自己的事件。 */
function scannerByBusDir(map) {
  return ({ busDir, offset }) => ({
    events: map[busDir] ?? [],
    offset: offset + 100,
    tail: `T:${busDir}`,
    reset: false,
    missing: false,
    bytesRead: 100,
    payloadStates: { inline: 0, externalized: 0, unavailable: 0, none: 0 },
    skippedLines: 0,
    lastLineTruncated: false,
  });
}

const hit = (seq, taskId) => ({ kind: "task.created", seq, task_id: taskId, payload: { to: ME } });

// ── ① 配置层：busDirs[] 与向后兼容 ────────────────────────────────────────

test("v04/配置：busDirs[] 数组建多本账，各带自己的 workspaceRoot 与显示名", () => {
  const r = resolveConfig(
    {
      busDirs: ["D:/ws-a/.agent-bus", { busDir: "D:\\ws-b\\.agent-bus", name: "乙账" }],
      agentId: ME,
      sessionId: "s",
    },
    { env: {} },
  );
  assert.equal(r.ok, true);
  assert.equal(r.config.ledgers.length, 2);
  assert.equal(r.config.ledgers[0].busDir, "D:/ws-a/.agent-bus");
  assert.equal(r.config.ledgers[0].workspaceRoot, "D:/ws-a", "busDir 的父目录就是工作区根");
  assert.equal(r.config.ledgers[0].name, "ws-a");
  assert.equal(r.config.ledgers[1].name, "乙账", "显式 name 优先于目录名");
  // 反斜杠与正斜杠必须归一到同一个 key，否则同一本账会变成两本、水位各走各的
  assert.equal(r.config.ledgers[1].key, "d:/ws-b/.agent-bus");
});

test("v04/配置：单值 busDirs / 旧 busDir / 旧 workspaceRoot 三种写法都能读（向后兼容）", () => {
  const single = resolveConfig({ busDirs: "D:/ws-a/.agent-bus", agentId: ME, sessionId: "s" }, { env: {} });
  assert.equal(single.ok, true);
  assert.equal(single.config.ledgers.length, 1);

  const legacyBusDir = resolveConfig({ busDir: "D:/ws-a/.agent-bus", agentId: ME, sessionId: "s" }, { env: {} });
  assert.equal(legacyBusDir.ok, true);
  assert.equal(legacyBusDir.config.ledgers.length, 1);
  assert.equal(legacyBusDir.config.busDir, "D:/ws-a/.agent-bus", "v0.3 兼容字段照旧可用");

  const legacyRoot = resolveConfig({ workspaceRoot: "D:/ws-a", agentId: ME, sessionId: "s" }, { env: {} });
  assert.equal(legacyRoot.ok, true);
  assert.equal(legacyRoot.config.ledgers[0].busDir.replace(/\\/g, "/"), "D:/ws-a/.agent-bus");
});

test("v04/配置：同一本账写两遍去重（大小写/分隔符不同也算同一本）", () => {
  const r = resolveConfig(
    {
      busDirs: ["D:/ws-a/.agent-bus", "d:\\ws-a\\.agent-bus", "D:/WS-A/.agent-bus/"],
      agentId: ME,
      sessionId: "s",
    },
    { env: {} },
  );
  assert.equal(r.ok, true);
  assert.equal(r.config.ledgers.length, 1, "三种写法是同一本账，重复轮询＝重复投递");
});

test("v04/配置：完全没给台账声明 → 显式失败（不静默挂一个不轮询的桥）", () => {
  const r = resolveConfig({ agentId: ME, sessionId: "s" }, { env: {} });
  assert.equal(r.ok, false);
  assert.match(r.errors.join(" "), /busDirs/);
});

test("v04/配置：ledgerKeyOf / workspaceNameOf 归一化口径", () => {
  assert.equal(ledgerKeyOf("D:\\WS\\.agent-bus\\"), "d:/ws/.agent-bus");
  assert.equal(ledgerKeyOf("d:/ws/.agent-bus"), "d:/ws/.agent-bus");
  assert.equal(workspaceNameOf("D:/a/b/c/"), "c");
  assert.equal(workspaceNameOf("D:\\a\\b"), "b");
});

// ── ③ 触发词：必须能指明查哪本账 ──────────────────────────────────────────

test("v04/触发词：默认模板带工作区名与 workspace_root（会话醒来就知道查哪本账）", () => {
  const text = renderTrigger(DEFAULTS.triggerTemplate, {
    seq: 12,
    taskId: "t-1",
    workspace: "ws-b",
    workspaceRoot: "d:/ws-b",
  });
  assert.match(text, /\[总线桥\]\[ws-b\]/);
  assert.match(text, /workspace_root=d:\/ws-b/);
  assert.match(text, /bus_status/);
});

test("v04/触发词：{workspace} 是 {workspaceRoot} 的前缀，替换顺序错了会产出「<名>Root}」", () => {
  const text = renderTrigger("name={workspace} root={workspaceRoot}", {
    seq: 1,
    taskId: "t",
    workspace: "WS",
    workspaceRoot: "d:/WS",
  });
  assert.equal(text, "name=WS root=d:/WS", "先换长占位符，再换短的");
  assert.doesNotMatch(text, /Root\}/);
});

test("v04/触发词：renderTriggers 给每条候选带上账归属，供入队与面板使用", () => {
  const rows = renderTriggers([{ seq: 5, taskId: "t-5" }], "[{workspace}] {seq}/{taskId}", B);
  assert.equal(rows[0].trigger, "[ws-b] 5/t-5");
  assert.equal(rows[0].ledgerKey, B.key);
  assert.equal(rows[0].workspace, "ws-b");
  assert.equal(rows[0].workspaceRoot, "d:/ws-b");
});

// ── ② + ③ 运行层：双台账各来一单（验收主场景）────────────────────────────

test("v04 验收主场景：双台账各来一单 → 两条触发词各带正确 workspace_root，投给同一个会话", async () => {
  const state = emptyState();
  // 两本账都已有水位（模拟桥已在跑，不是首跑）
  state.offsets[A.key] = { offset: 0, tail: "", lastSeq: 0 };
  state.offsets[B.key] = { offset: 0, tail: "", lastSeq: 0 };

  const sent = [];
  const report = await runTick({
    config: cfg(),
    state,
    host: {},
    deps: {
      read: scannerByBusDir({ [A.busDir]: [hit(11, "t-A1")], [B.busDir]: [hit(12, "t-B1")] }),
      wake: async (_h, args) => {
        sent.push(args);
        return { ok: true, status: "idle" };
      },
    },
  });

  assert.equal(sent.length, 2, "两本账各投一条");
  assert.equal(sent[0].sessionId, "session-abc");
  assert.equal(sent[1].sessionId, "session-abc", "方案 A：多台账→单会话，不许另开会话");
  assert.match(sent[0].text, /\[ws-a\]/);
  assert.match(sent[0].text, /root=d:\/ws-a/);
  assert.match(sent[1].text, /\[ws-b\]/);
  assert.match(sent[1].text, /root=d:\/ws-b/);
  assert.equal(report.delivered.length, 2);
  assert.equal(report.delivered[0].workspaceRoot, "d:/ws-a");
  assert.equal(report.delivered[1].workspaceRoot, "d:/ws-b");
});

test("v04：水位按账分开推进——两本账的 seq 空间各自独立，互不判陈旧", async () => {
  const state = emptyState();
  const sent = [];
  // A 账已推进到 seq=100；B 账只有 seq=1。共用全局水位的话 B 会被永久判「陈旧」→ 永远叫不醒。
  state.offsets[A.key] = { offset: 0, tail: "", lastSeq: 100 };
  state.offsets[B.key] = { offset: 0, tail: "", lastSeq: 0 };

  const report = await runTick({
    config: cfg(),
    state,
    host: {},
    deps: {
      read: scannerByBusDir({ [A.busDir]: [hit(99, "t-A-old")], [B.busDir]: [hit(1, "t-B1")] }),
      wake: async (_h, args) => {
        sent.push(args.text);
        return { ok: true };
      },
    },
  });

  assert.equal(sent.length, 1, "A 的 seq=99 已陈旧，B 的 seq=1 是新账活");
  assert.match(sent[0], /\[ws-b\]/);
  assert.deepEqual(ledgerOffsetOf(state, A.key), { offset: 100, tail: `T:${A.busDir}`, lastSeq: 100 });
  assert.deepEqual(ledgerOffsetOf(state, B.key), { offset: 100, tail: `T:${B.busDir}`, lastSeq: 1 });
  assert.equal(report.ledgers.length, 2);
});

test("v04：新加的账（state 里没有水位）→ 首跑跳过补投 + 留诊断，不灌历史", async () => {
  const state = emptyState();
  state.offsets[A.key] = { offset: 0, tail: "", lastSeq: 0 }; // A 是老的
  const sent = [];
  const logs = [];
  const report = await runTick({
    config: cfg({ maxInjectPerCycle: 1 }),
    state,
    host: {},
    deps: {
      // B 账是刚加进 busDirs 的，里面躺着 2 条历史候选
      read: scannerByBusDir({ [A.busDir]: [], [B.busDir]: [hit(1, "t-B-old1"), hit(2, "t-B-old2")] }),
      wake: async (_h, args) => {
        sent.push(args.text);
        return { ok: true };
      },
      log: (line) => logs.push(line),
    },
  });
  assert.equal(sent.length, 0, "新账的历史候选不许投");
  assert.equal(report.skippedBacklog, 2);
  assert.equal(ledgerOffsetOf(state, B.key).lastSeq, 2, "水位要推到末尾，否则下一轮又当新候选");
  assert.ok(logs.some((l) => l.includes("新账") && l.includes("ws-b")), "必须留诊断行");
});

test("v04：跨账不合并待补投——一条触发词只能指向一本账", async () => {
  const state = emptyState();
  state.offsets[A.key] = { offset: 0, tail: "", lastSeq: 0 };
  state.offsets[B.key] = { offset: 0, tail: "", lastSeq: 0 };
  state.pending.push(
    { taskId: "t-A1", seq: 5, trigger: "[ws-a] a", reason: "busy", queued_at: "x", ledgerKey: A.key, workspace: "ws-a", workspaceRoot: "d:/ws-a" },
    { taskId: "t-B1", seq: 6, trigger: "[ws-b] b", reason: "busy", queued_at: "x", ledgerKey: B.key, workspace: "ws-b", workspaceRoot: "d:/ws-b" },
  );
  const sent = [];
  const report = await runTick({
    config: cfg({ maxInjectPerCycle: 4 }),
    state,
    host: {},
    deps: {
      read: scannerByBusDir({ [A.busDir]: [], [B.busDir]: [] }),
      wake: async (_h, args) => {
        sent.push(args.text);
        return { ok: true };
      },
    },
  });
  assert.deepEqual(sent, ["[ws-a] a", "[ws-b] b"], "各账各自单条投，不跨账合并");
  assert.equal(report.merged, null, "没有发生合并");
  assert.equal(state.pending.length, 0);
});

test("v04：同账 N≥2 条待补投 → 合并触发词带该账的 workspace_root", async () => {
  const state = emptyState();
  state.offsets[B.key] = { offset: 0, tail: "", lastSeq: 0 };
  state.pending.push(
    { taskId: "t-B1", seq: 6, trigger: "b1", reason: "busy", queued_at: "x", ledgerKey: B.key, workspace: "ws-b", workspaceRoot: "d:/ws-b" },
    { taskId: "t-B2", seq: 7, trigger: "b2", reason: "busy", queued_at: "x", ledgerKey: B.key, workspace: "ws-b", workspaceRoot: "d:/ws-b" },
  );
  const sent = [];
  const report = await runTick({
    config: cfg({ ledgers: [B], maxInjectPerCycle: 2 }),
    state,
    host: {},
    deps: {
      read: scannerByBusDir({ [B.busDir]: [] }),
      wake: async (_h, args) => {
        sent.push(args.text);
        return { ok: true };
      },
    },
  });
  assert.equal(sent.length, 1);
  assert.match(sent[0], /\[ws-b\]/);
  assert.match(sent[0], /root=d:\/ws-b/);
  assert.equal(report.merged.count, 2);
});

test("v04：一本账投递失败不拖累另一本账（各账独立推进）", async () => {
  const state = emptyState();
  state.offsets[A.key] = { offset: 0, tail: "", lastSeq: 0 };
  state.offsets[B.key] = { offset: 0, tail: "", lastSeq: 0 };
  const sent = [];
  const report = await runTick({
    config: cfg({ maxInjectPerCycle: 2 }),
    state,
    host: {},
    deps: {
      read: scannerByBusDir({ [A.busDir]: [hit(11, "t-A1")], [B.busDir]: [hit(12, "t-B1")] }),
      wake: async (_h, args) => {
        if (args.text.includes("[ws-a]")) return { ok: false, code: "prompt-threw", detail: "boom" };
        sent.push(args.text);
        return { ok: true };
      },
    },
  });
  assert.equal(report.failures.length, 1);
  assert.equal(report.failures[0].ledgerKey, A.key);
  assert.deepEqual(sent, ["[ws-b] seq=12 task=t-B1 root=d:/ws-b"], "B 账照投");
  assert.equal(ledgerOffsetOf(state, B.key).lastSeq, 12);
  assert.equal(ledgerOffsetOf(state, B.key).offset, 100);
});

test("v04：renderMergedTrigger 兼容旧模板（无 workspace 占位时行为不变）", () => {
  const text = renderMergedTrigger(
    [
      { taskId: "t-a", seq: 90 },
      { taskId: "t-b", seq: 92 },
    ],
    "n={n} seq={seqFrom}..{seqTo} ids={taskIds}",
    A,
  );
  assert.equal(text, "n=2 seq=90..92 ids=t-a、t-b", "v1.1 的模板一字不变照旧可用");
});
