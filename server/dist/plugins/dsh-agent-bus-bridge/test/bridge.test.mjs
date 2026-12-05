// bridge.test.mjs — 投递机关：走宿主 prompt 入口（不再手搓 followup 消息）。
//
// 0.1.0 的真 bug：手搓 source:{kind:'plugin'} 被 format v4 拒，当轮即失败、消息从未落盘。
// （曾误判为「冻进历史把会话废掉」，已被用户实测推翻——坏 source 只杀当轮，不污染历史。）
// 这里把「合法 source kind」规则与「不手搓 source」两件事都钉死在单测里。
import test from "node:test";
import assert from "node:assert/strict";
import {
  buildPromptRequest,
  describeHandle,
  isAcceptedSourceKind,
  normalizeResolved,
  probeAgent,
  wakeSession,
} from "../src/bridge.js";

/** 造一个合规的假句柄。 */
function fakeAgent({ status = "idle", nextTurn = [], followup } = {}) {
  return {
    id: "session-abc",
    status,
    inbox: { nextTurn, nextStep: [] },
    followup: followup ?? (() => {}),
  };
}

/** 造一个假 sessionController：resolveAgent + prompt 都记账。 */
function fakeController({ agent, prompt } = {}) {
  const calls = { prompt: [], resolve: 0 };
  const controller = {
    resolveAgent: async () => {
      calls.resolve += 1;
      return { agent: agent ?? fakeAgent() };
    },
    prompt: async (request, signal) => {
      calls.prompt.push({ request, hasSignal: signal !== undefined });
      return prompt === undefined ? { accepted: true } : prompt(request, signal);
    },
  };
  return { controller, calls };
}

test("isAcceptedSourceKind：'plugin' 被 format v4 明确废弃，其余非空 kind 合法", () => {
  assert.equal(isAcceptedSourceKind("plugin"), false, "app.asar: value.kind === 'plugin' 直接 throw");
  assert.equal(isAcceptedSourceKind(""), false);
  assert.equal(isAcceptedSourceKind(undefined), false);
  assert.equal(isAcceptedSourceKind(42), false);
  assert.equal(isAcceptedSourceKind("user"), true);
  assert.equal(isAcceptedSourceKind("cordis-host-runner"), true);
  assert.equal(isAcceptedSourceKind("plugin:some-pkg"), true, "迁移后的 producer-owned 形态是合法的");
});

test("buildPromptRequest：只给 content 与 requestId，一个 source 字段都不碰", () => {
  const request = buildPromptRequest("hi", { sessionId: "session-abc" });
  assert.equal(request.sessionId, "session-abc");
  assert.equal(request.mode, "queue");
  assert.deepEqual(request.content, [{ type: "text", text: "hi" }]);
  assert.equal(typeof request.requestId, "string");
  assert.match(request.requestId, /^bus-bridge:/, "requestId 前缀便于在会话日志里认出是桥投的");
  assert.equal("source" in request, false, "source 由宿主在 prompt 内部铸造，桥不得提供");
  assert.equal("clientTimeZone" in request, false);
});

test("buildPromptRequest：空白 text / 空 sessionId / 未知 mode 都快速失败（宿主也会拒）", () => {
  assert.throws(() => buildPromptRequest("   ", { sessionId: "s" }), /text/);
  assert.throws(() => buildPromptRequest("hi", { sessionId: "" }), /sessionId/);
  assert.throws(() => buildPromptRequest("hi", { sessionId: "s", mode: "inject" }), /mode/);
});

test("normalizeResolved: {agent} / 直接 agent / {error} / 其它四种形态", () => {
  const agent = fakeAgent();
  assert.equal(normalizeResolved({ agent }).ok, true);
  assert.equal(normalizeResolved(agent).ok, true);

  const bad = normalizeResolved({ error: { code: "session/not-found", message: "gone" } });
  assert.equal(bad.ok, false);
  assert.equal(bad.code, "session/not-found");
  assert.match(bad.detail, /gone/);

  const noAgent = normalizeResolved({ foo: 1 });
  assert.equal(noAgent.ok, false);
  assert.match(noAgent.detail, /foo/);

  assert.equal(normalizeResolved(null).ok, false);
});

test("probeAgent: 没有 followup 时给带 own/proto keys 的诊断", () => {
  const broken = { status: "idle", inbox: {} };
  const r = probeAgent(broken);
  assert.equal(r.ok, false);
  assert.match(r.detail, /followup/);
  assert.match(r.detail, /own=\[/);
  assert.match(r.detail, /proto=\[/);
});

test("probeAgent: status=running 判忙；inbox 有料也判忙；idle 且 inbox 空判闲", () => {
  assert.equal(probeAgent(fakeAgent({ status: "running" })).busy, true);
  assert.equal(probeAgent(fakeAgent({ nextTurn: [{ id: "m1" }] })).busy, true);
  assert.equal(probeAgent(fakeAgent()).busy, false);
});

test("probeAgent: status 未知（老宿主无该字段）按空闲处理，靠 inbox 兜底", () => {
  const agent = fakeAgent();
  delete agent.status;
  assert.equal(probeAgent(agent).busy, false);
});

test("wakeSession: 走 controller.prompt，请求里没有 source，返回 requestId", async () => {
  const { controller, calls } = fakeController();
  const r = await wakeSession({ sessionController: controller }, { sessionId: "session-abc", text: "叫醒" });
  assert.equal(r.ok, true);
  assert.equal(r.status, "idle");
  assert.match(r.requestId, /^bus-bridge:/);
  assert.equal(calls.prompt.length, 1);
  assert.equal(calls.prompt[0].request.content[0].text, "叫醒");
  assert.equal("source" in calls.prompt[0].request, false);
  assert.equal(calls.prompt[0].hasSignal, true, "host prompt(request, signal) 需要 signal");
});

test("wakeSession: 会话忙 → ok:false code:busy，且根本没调 prompt（宁延勿抢）", async () => {
  const { controller, calls } = fakeController({ agent: fakeAgent({ status: "running" }) });
  const r = await wakeSession({ sessionController: controller }, { sessionId: "s", text: "x" });
  assert.equal(r.ok, false);
  assert.equal(r.code, "busy");
  assert.equal(calls.prompt.length, 0);
});

test("wakeSession: 宿主没有 prompt 入口 → no-prompt-entry（不回落手搓 followup）", async () => {
  const agent = fakeAgent();
  const agentCalls = [];
  agent.followup = (m) => agentCalls.push(m);
  const controller = { resolveAgent: async () => ({ agent }) };
  const r = await wakeSession({ sessionController: controller }, { sessionId: "s", text: "x" });
  assert.equal(r.ok, false);
  assert.equal(r.code, "no-prompt-entry");
  assert.equal(agentCalls.length, 0, "绝不回落手搓 followup：手搓 source 必被 format v4 拒");
});

test("wakeSession: resolveAgent 返回 error / 抛错 / 服务缺失，都转成结果不抛出", async () => {
  const notFound = { sessionController: { resolveAgent: async () => ({ error: { code: "session/not-found" } }), prompt: async () => ({}) } };
  assert.equal((await wakeSession(notFound, { sessionId: "s", text: "x" })).code, "session/not-found");

  const thrower = {
    sessionController: {
      resolveAgent: async () => {
        throw new Error("boom");
      },
      prompt: async () => ({}),
    },
  };
  const r2 = await wakeSession(thrower, { sessionId: "s", text: "x" });
  assert.equal(r2.code, "resolve-threw");
  assert.match(r2.detail, /boom/);

  const missing = {};
  assert.equal((await wakeSession(missing, { sessionId: "s", text: "x" })).code, "no-session-controller");
});

test("wakeSession: prompt 抛 RemoteError 时把宿主错误码原样带出", async () => {
  const { controller } = fakeController({
    prompt: () => {
      const error = new Error("generation continuation is unavailable");
      error.code = "session/agent-busy";
      throw error;
    },
  });
  const r = await wakeSession({ sessionController: controller }, { sessionId: "s", text: "x" });
  assert.equal(r.ok, false);
  assert.equal(r.code, "session/agent-busy");
  assert.match(r.detail, /continuation/);
});

test("wakeSession: prompt 抛普通 Error → prompt-threw", async () => {
  const { controller } = fakeController({
    prompt: () => {
      throw new Error("nope");
    },
  });
  const r = await wakeSession({ sessionController: controller }, { sessionId: "s", text: "x" });
  assert.equal(r.code, "prompt-threw");
  assert.match(r.detail, /nope/);
});

test("wakeSession: 复用调用方给的 requestId（便于与总线重投对齐；宿主按 rpcId 幂等）", async () => {
  const { controller, calls } = fakeController();
  const r = await wakeSession({ sessionController: controller }, { sessionId: "s", text: "x", requestId: "fixed-1" });
  assert.equal(r.requestId, "fixed-1");
  assert.equal(calls.prompt[0].request.requestId, "fixed-1");
});

test("describeHandle 不炸：null/proto 只有 Object 的情况都给字符串", () => {
  assert.equal(typeof describeHandle({ followup() {} }).keys, "string");
  assert.equal(typeof describeHandle(null).keys, "string");
});
