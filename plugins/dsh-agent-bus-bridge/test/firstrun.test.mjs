// firstrun.test.mjs — 首跑补投策略（skipBacklogOnFirstRun）。
import test from "node:test";
import assert from "node:assert/strict";
import { runTick } from "../src/tick.js";
import { emptyState, ledgerOffsetOf } from "../src/state.js";

const ME = "dsh-demo";
const KEY = "d:/ws/.agent-bus";

function cfg(over) {
  return {
    busDir: "d:/ws/.agent-bus",
    workspaceRoot: "d:/ws",
    agentId: ME,
    sessionId: "session-abc",
    maxBytesPerCycle: 1 << 20,
    maxInjectPerCycle: 1,
    dryRun: false,
    skipBacklogOnFirstRun: true,
    triggerTemplate: "seq={seq} task={taskId}",
    mergedTriggerTemplate: "n={n} seq={seqFrom}..{seqTo} ids={taskIds}",
    promptMode: "queue",
    ...over,
  };
}

function scanner(events) {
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
  });
}

const hit = (seq, taskId) => ({ kind: "task.created", seq, task_id: taskId, payload: { to: ME } });

test("首跑 + skipBacklogOnFirstRun：不投，只把水位推到末尾", async () => {
  const state = emptyState();
  const sent = [];
  const logs = [];
  const report = await runTick({
    config: cfg(),
    state,
    host: {},
    firstRun: true,
    deps: {
      read: scanner([hit(37, "t-0008"), hit(93, "t-0018")]),
      wake: async (_h, args) => {
        sent.push(args);
        return { ok: true };
      },
      log: (line) => logs.push(line),
    },
  });
  assert.equal(sent.length, 0);
  assert.equal(report.skippedBacklog, 2);
  assert.equal(report.firstRun, true);
  assert.equal(ledgerOffsetOf(state, KEY).lastSeq, 93);
  assert.equal(state.injected.length, 0);
  assert.ok(logs.some((line) => line.includes("首跑")));
});

test("首跑但 skipBacklogOnFirstRun=false：照常投", async () => {
  const state = emptyState();
  const sent = [];
  await runTick({
    config: cfg({ skipBacklogOnFirstRun: false }),
    state,
    host: {},
    firstRun: true,
    deps: {
      read: scanner([hit(93, "t-0018")]),
      wake: async (_h, args) => {
        sent.push(args);
        return { ok: true };
      },
    },
  });
  assert.equal(sent.length, 1);
});

test("首跑 + dryRun：走正常干跑路径（只记不上报，不入队）", async () => {
  const state = emptyState();
  const sent = [];
  const report = await runTick({
    config: cfg({ dryRun: true }),
    state,
    host: {},
    firstRun: true,
    deps: {
      read: scanner([hit(93, "t-0018")]),
      wake: async (_h, args) => {
        sent.push(args);
        return { ok: true };
      },
    },
  });
  assert.equal(sent.length, 0);
  assert.equal(report.skippedBacklog ?? 0, 0);
  assert.equal(state.pending.length, 0);
  assert.equal(report.deferred[0].reason, "dry-run");
});

test("第二轮起（firstRun=false）不再跳过后备：新事件照投", async () => {
  const state = emptyState();
  // 该账已有水位（不是新账）→ 不再走首跑跳过
  state.offsets[KEY] = { offset: 0, tail: "", lastSeq: 93 };
  const sent = [];
  await runTick({
    config: cfg(),
    state,
    host: {},
    firstRun: false,
    deps: {
      read: scanner([hit(96, "t-0019")]),
      wake: async (_h, args) => {
        sent.push(args);
        return { ok: true };
      },
    },
  });
  assert.equal(sent.length, 1);
  assert.equal(sent[0].text, "seq=96 task=t-0019");
});
