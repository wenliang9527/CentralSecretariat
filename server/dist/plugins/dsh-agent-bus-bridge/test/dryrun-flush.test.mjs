// dryrun-flush.test.mjs — 真机踩到的坑：dryRun 必须连「待补投队列」都不投。
import test from "node:test";
import assert from "node:assert/strict";
import { runTick } from "../src/tick.js";
import { emptyState } from "../src/state.js";

const ME = "dsh-demo";

function cfg(over) {
  return {
    busDir: "d:/ws/.agent-bus",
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

const emptyScanner = ({ offset }) => ({
  events: [],
  offset,
  tail: "T",
  reset: false,
  missing: false,
  bytesRead: 0,
  payloadStates: { inline: 0, externalized: 0, unavailable: 0, none: 0 },
  skippedLines: 0,
  lastLineTruncated: false,
});

test("dryRun 连待补投队列也不投（真机回归：否则干跑期积压会在转 live 前被吐出）", async () => {
  const state = emptyState();
  state.pending.push({ taskId: "t-old", seq: 50, trigger: "x", reason: "busy", queued_at: "2026-11-15T00:00:00Z" });
  let calls = 0;
  const report = await runTick({
    config: cfg({ dryRun: true }),
    state,
    host: {},
    deps: {
      read: emptyScanner,
      wake: async () => {
        calls += 1;
        return { ok: true };
      },
    },
  });
  assert.equal(calls, 0, "干跑绝不能调 wake");
  assert.equal(report.delivered.length, 0);
  assert.equal(state.pending.length, 1, "队列要原样留着，等转 live 后再补投");
});

test("live 时待补投优先投出去（对照用例）", async () => {
  const state = emptyState();
  state.pending.push({ taskId: "t-old", seq: 50, trigger: "x", reason: "busy", queued_at: "2026-11-15T00:00:00Z" });
  const sent = [];
  const report = await runTick({
    config: cfg(),
    state,
    host: {},
    deps: {
      read: emptyScanner,
      wake: async (_h, args) => {
        sent.push(args.text);
        return { ok: true };
      },
    },
  });
  assert.deepEqual(sent, ["x"]);
  assert.equal(report.delivered.length, 1);
  assert.equal(state.pending.length, 0);
});
