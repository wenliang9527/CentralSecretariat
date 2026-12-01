// probehandle.test.mjs — 句柄探针（零副作用路径：只解析会话、只看形状）。
import test from "node:test";
import assert from "node:assert/strict";
import { probeSessionHandle } from "../src/bridge.js";

test("探针成功：报告 status/busy/pending/句柄 keys/prompt 入口，且不投递", async () => {
  let followed = 0;
  const agent = {
    status: "idle",
    inbox: { nextTurn: [], nextStep: [] },
    followup: () => (followed += 1),
  };
  const host = { sessionController: { resolveAgent: async () => ({ agent }), prompt: async () => ({}) } };
  const probe = await probeSessionHandle(host, "session-abc");
  assert.equal(probe.ok, true);
  assert.equal(probe.status, "idle");
  assert.equal(probe.busy, false);
  assert.equal(probe.pending, 0);
  assert.equal(probe.promptEntry, true);
  assert.match(probe.keys, /followup/);
  assert.equal(followed, 0, "探针绝不能投递");
});

test("探针报告 prompt 入口缺失（宿主版本不符）—— 这是投递必然失败的先兆", async () => {
  const agent = { status: "idle", inbox: { nextTurn: [], nextStep: [] }, followup: () => {} };
  const host = { sessionController: { resolveAgent: async () => ({ agent }) } };
  const probe = await probeSessionHandle(host, "s");
  assert.equal(probe.ok, true);
  assert.equal(probe.promptEntry, false);
});

test("探针失败：服务缺失 / resolve 报错 / 句柄不合规，都转成结果", async () => {
  assert.equal((await probeSessionHandle({}, "s")).code, "no-session-controller");

  const notFound = { sessionController: { resolveAgent: async () => ({ error: { code: "session/not-found" } }) } };
  assert.equal((await probeSessionHandle(notFound, "s")).code, "session/not-found");

  const brokenHandle = { sessionController: { resolveAgent: async () => ({ agent: { status: "idle" } }) } };
  const r = await probeSessionHandle(brokenHandle, "s");
  assert.equal(r.code, "bad-handle");
  assert.match(r.detail, /followup/);
});
