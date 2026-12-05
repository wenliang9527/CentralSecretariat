// selftest.test.mjs — 真机投递形状自检（一次性会话上走完整 prompt 入口，验完即 cancel）。
//
// 存在理由：0.1.0 单测 63 项全绿、真机却当轮失败。自检提供「宿主到底收没收下」的真机证据，
// 且把风险关在一次性会话里。
import test from "node:test";
import assert from "node:assert/strict";
import { selfTestPromptEntry } from "../src/bridge.js";

/** 造一个能记账的假 controller：create/prompt/cancel/events。 */
function fakeController({ sourceKind = "user", accepted = true, events, throwOn = "", rpcIdMatches = true, turnStarts = true } = {}) {
  const calls = { create: 0, prompt: [], cancel: [], events: [] };
  const controller = {
    async create(request) {
      calls.create += 1;
      calls.createdWith = request;
      if (throwOn === "create") throw new Error("create boom");
      return { sessionId: "session-probe-1" };
    },
    async prompt(request, signal) {
      calls.prompt.push(request);
      if (throwOn === "prompt") {
        const error = new Error("rejected");
        error.code = "session/agent-busy";
        throw error;
      }
      return { accepted };
    },
    cancel(request) {
      calls.cancel.push(request);
    },
    async events(request) {
      calls.events.push(request);
      if (events !== undefined) return events;
      // 真实宿主形态：消息可能还停在 inbox（agent/inbox/spliced），也可能已落成 user/message。
      const rpcId = rpcIdMatches ? calls.prompt[0]?.requestId : "someone-else";
      const source = sourceKind === undefined ? undefined : { kind: sourceKind, rpcId };
      const records = [
        {
          event: {
            type: "agent/inbox/spliced",
            data: { target: "next-turn", start: 0, inserted: [{ id: "m1", role: "user", source }] },
          },
        },
      ];
      if (turnStarts) records.push({ event: { type: "turn/start", data: { turn: 1 } } });
      return { records };
    },
  };
  return { controller, calls };
}

const noop = () => {};

test("自检通过：宿主把桥投的消息按合法 kind 落盘（这就是「收下了」的硬证据）", async () => {
  const { controller, calls } = fakeController({ sourceKind: "user" });
  const r = await selfTestPromptEntry({ sessionController: controller }, { log: noop });
  assert.equal(r.ok, true);
  assert.equal(r.accepted, true);
  assert.equal(r.sourceKind, "user");
  assert.equal(r.sessionId, "session-probe-1");
  assert.equal(r.sourceRpcId, calls.prompt[0].requestId, "认的必须是我们发出去那条 rpcId");
  assert.equal(calls.create, 1);
  assert.equal(calls.prompt.length, 1);
  assert.equal("source" in calls.prompt[0], false, "自检请求同样不带 source");
  assert.equal(calls.cancel.length, 1, "验完立刻 cancel，不烧模型 token");
  assert.equal(calls.events.length, 1);
});

test("自检认 inbox 落盘形态：消息还在 agent/inbox/spliced 未消费时也能读到 source", async () => {
  // 真机实测形态：桥投完立刻 cancel，用户消息留在 data.inserted[] 里，不是 user/message。
  const records = [
    {
      event: {
        type: "agent/inbox/spliced",
        data: {
          target: "next-turn",
          start: 0,
          inserted: [{ id: "6d09", role: "user", source: { kind: "user", rpcId: "WILL_BE_FILLED" } }],
        },
      },
    },
  ];
  const { controller, calls } = fakeController({ events: { records } });
  // 把 rpcId 换成真实值（模拟宿主把我们的 requestId 原样写进 source）
  const originalPrompt = controller.prompt;
  controller.prompt = async (request, signal) => {
    records[0].event.data.inserted[0].source.rpcId = request.requestId;
    return originalPrompt(request, signal);
  };
  const r = await selfTestPromptEntry({ sessionController: controller }, { log: noop });
  assert.equal(r.ok, true);
  assert.equal(r.sourceKind, "user");
  assert.equal(r.sourceRpcId, calls.prompt[0].requestId);
});

test("自检只认自己那条消息：rpcId 对不上的 event 不算证据", async () => {
  const { controller } = fakeController({ sourceKind: "user", rpcIdMatches: false });
  const r = await selfTestPromptEntry({ sessionController: controller }, { log: noop });
  assert.equal(r.ok, false);
  assert.equal(r.code, "source-kind-missing-or-illegal");
  assert.equal(r.sourceKind, undefined);
});

test("自检判红：落盘 source.kind 是 'plugin' 时不许报绿（0.1.0 的失败形态）", async () => {
  const { controller } = fakeController({ sourceKind: "plugin" });
  const r = await selfTestPromptEntry({ sessionController: controller }, { log: noop });
  assert.equal(r.ok, false);
  assert.equal(r.code, "source-kind-missing-or-illegal");
  assert.equal(r.sourceKind, "plugin");
});

test("自检判红：读不到 user/message（source 缺失）时不许报绿", async () => {
  const { controller } = fakeController({ events: { records: [] } });
  const r = await selfTestPromptEntry({ sessionController: controller }, { log: noop });
  assert.equal(r.ok, false);
  assert.equal(r.code, "source-kind-missing-or-illegal");
  assert.equal(r.sourceKind, undefined);
});

test("自检判红：宿主 prompt 拒绝时把宿主错误码带出，且不读事件", async () => {
  const { controller, calls } = fakeController({ throwOn: "prompt" });
  const r = await selfTestPromptEntry({ sessionController: controller }, { log: noop });
  assert.equal(r.ok, false);
  assert.equal(r.code, "session/agent-busy");
  assert.match(r.detail, /rejected/);
  assert.equal(calls.events.length, 0);
});

test("自检判红：accepted=false（宿主明确没接受）也不许报绿", async () => {
  const { controller } = fakeController({ accepted: false, sourceKind: "user" });
  const r = await selfTestPromptEntry({ sessionController: controller }, { log: noop });
  assert.equal(r.ok, false);
  assert.equal(r.code, "not-accepted");
});

test("唤醒判据：waitTurnMs>0 时必须看到 turn/start，否则 turn-not-started", async () => {
  // 消息合法但没开轮 —— 这正是 0.1.0 「followup 石沉大海」的那一半。
  const { controller } = fakeController({ sourceKind: "user", turnStarts: false });
  const r = await selfTestPromptEntry({ sessionController: controller }, { log: noop, waitTurnMs: 1 });
  assert.equal(r.ok, false);
  assert.equal(r.code, "turn-not-started");
  assert.equal(r.turned, false);
  assert.equal(r.sourceKind, "user");
});

test("唤醒判据：turn/start 出现时验绿（waitTurnMs>0）", async () => {
  const { controller } = fakeController({ sourceKind: "user", turnStarts: true });
  const r = await selfTestPromptEntry({ sessionController: controller }, { log: noop, waitTurnMs: 1 });
  assert.equal(r.ok, true);
  assert.equal(r.turned, true);
});

test("waitTurnMs=0 时只看形状、不要求开轮（形状自检与唤醒自检可分离）", async () => {
  const { controller } = fakeController({ sourceKind: "user", turnStarts: false });
  const r = await selfTestPromptEntry({ sessionController: controller }, { log: noop, waitTurnMs: 0 });
  assert.equal(r.ok, true);
  assert.equal(r.turned, false);
});

test("自检前置：缺 create/prompt/cancel/events 任一方法就报 no-<method>，绝不半吊子跑", async () => {
  const missingEvents = { sessionController: { create: async () => ({ sessionId: "s" }), prompt: async () => ({}), cancel: () => {} } };
  const r = await selfTestPromptEntry(missingEvents, { log: noop });
  assert.equal(r.code, "no-events");

  assert.equal((await selfTestPromptEntry({}, { log: noop })).code, "no-session-controller");
});

test("自检前置：create 抛错/没给 sessionId 都转成失败结果", async () => {
  const { controller } = fakeController({ throwOn: "create" });
  assert.equal((await selfTestPromptEntry({ sessionController: controller }, { log: noop })).code, "probe-create-threw");

  const empty = { sessionController: { create: async () => ({}), prompt: async () => ({}), cancel: () => {}, events: async () => ({ records: [] }) } };
  assert.equal((await selfTestPromptEntry(empty, { log: noop })).code, "probe-create-empty");
});
