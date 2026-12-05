// acc-68 — DX-06：bus_delegate preset simple/review/chain 与 §8.7 回归。
import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { setupAccEnv, cleanupAccEnv, type AccEnv } from "./helpers.js";
import { BusError } from "../../server/src/bus.js";

let env: AccEnv;
beforeEach(() => {
  env = setupAccEnv([
    { id: "A", ide: "claude-code", token: "tok-A" },
    { id: "B", ide: "zcode", token: "tok-B" },
  ]);
  env.rt.join(env.principal("A"), env.ws("ws1"));
  env.rt.join(env.principal("B"), env.ws("ws1"));
});
afterEach(() => cleanupAccEnv(env));

function delegate(extra: Record<string, unknown>) {
  return env.rt.opDelegate(env.principal("A"), {
    to: "B", intent: "预设回归任务", workspace_root: env.ws("ws1"), ...extra,
  } as never);
}

test("acc-68① simple 三参派单不产生复核/链字段", () => {
  const r = delegate({ preset: "simple" });
  const t = env.rt.ws.get(env.ws("ws1").replaceAll("\\", "/").toLowerCase())!.tasks.get(r.task_id)!;
  assert.equal(t.review_tier, undefined);
  assert.equal(t.verdict_required, undefined);
  assert.equal(t.chain, undefined);
});

test("acc-68② review 缺 review_tier 拒绝；齐备后只置 verdict_required", () => {
  assert.throws(() => delegate({ preset: "review" }), (e) => e instanceof BusError && e.code === "VALIDATION_ERROR");
  const r = delegate({ preset: "review", review_tier: "L1-lead" });
  const t = env.rt.ws.get(env.ws("ws1").replaceAll("\\", "/").toLowerCase())!.tasks.get(r.task_id)!;
  assert.equal(t.review_tier, "L1-lead");
  assert.equal(t.verdict_required, true);
  assert.equal(t.chain, undefined);
});

test("acc-68③ chain 缺 reviewer/review_tier 拒绝；齐备后开链", () => {
  assert.throws(() => delegate({ preset: "chain", review_tier: "L1-lead" }), (e) => e instanceof BusError && e.code === "VALIDATION_ERROR");
  assert.throws(() => delegate({ preset: "chain", reviewer: { to: "B", tier: "L1-lead" } }), (e) => e instanceof BusError && e.code === "VALIDATION_ERROR");
  const r = delegate({ preset: "chain", review_tier: "L1-lead", reviewer: { to: "A", tier: "L1-lead" } });
  const t = env.rt.ws.get(env.ws("ws1").replaceAll("\\", "/").toLowerCase())!.tasks.get(r.task_id)!;
  assert.equal(t.verdict_required, true);
  assert.ok(t.chain);
});

test("acc-68④ simple 与高级字段冲突显式拒绝", () => {
  assert.throws(() => delegate({ preset: "simple", review_tier: "L1-lead" }), (e) => e instanceof BusError && e.code === "VALIDATION_ERROR");
});

test("acc-68⑤ simple 的复核措辞仍触发 §8.7 软提醒", () => {
  delegate({ preset: "simple", intent: "请复核这份方案并给意见" });
  assert.ok(env.rt.reconcileWarnings.some((w) => w.includes("复核类建单缺漏聚合")), "preset 不得豁免软提醒");
});
