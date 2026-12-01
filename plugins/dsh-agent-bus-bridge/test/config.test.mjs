// config.test.mjs — 配置解析与触发词渲染。
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DEFAULTS, resolveConfig, renderTrigger, defaultDshHome, readLedgerManifest } from "../src/config.js";

const base = {
  workspaceRoot: "d:/ws",
  agentId: "dsh-demo",
  sessionId: "session-abc",
};

test("缺关键字段就显式失败，不静默降级", () => {
  const r = resolveConfig({}, { env: {} });
  assert.equal(r.ok, false);
  assert.equal(r.errors.length, 3); // workspaceRoot/busDir、agentId、sessionId
  assert.match(r.errors.join(" "), /workspaceRoot/);
  assert.match(r.errors.join(" "), /agentId/);
  assert.match(r.errors.join(" "), /sessionId/);
});

test("默认值补齐：busDir 由 workspaceRoot 推导，状态目录落在 DSH home 下", () => {
  const r = resolveConfig(base, { env: { DSH_HOME: "C:/h/.dsh" } });
  assert.equal(r.ok, true);
  assert.equal(path.resolve(r.config.busDir), path.resolve("d:/ws/.agent-bus"));
  assert.equal(path.resolve(r.config.stateDir), path.resolve("C:/h/.dsh/agent-bus-bridge"));
  assert.equal(r.config.intervalMs, DEFAULTS.intervalMs);
  assert.equal(r.config.dryRun, false);
});

test("显式 busDir 覆盖推导值，且 workspaceRoot 回落到其父目录", () => {
  const r = resolveConfig({ ...base, workspaceRoot: undefined, busDir: "d:/other/.agent-bus" }, { env: {} });
  assert.equal(r.ok, true);
  assert.equal(path.resolve(r.config.busDir), path.resolve("d:/other/.agent-bus"));
  assert.equal(path.resolve(r.config.workspaceRoot), path.resolve("d:/other"));
});

test("间隔夹在 5s..1h，非法值回落默认", () => {
  assert.equal(resolveConfig({ ...base, intervalMs: 0 }, { env: {} }).config.intervalMs, 5_000);
  assert.equal(resolveConfig({ ...base, intervalMs: 10_000_000 }, { env: {} }).config.intervalMs, 3_600_000);
  assert.equal(resolveConfig({ ...base, intervalMs: "abc" }, { env: {} }).config.intervalMs, DEFAULTS.intervalMs);
});

test("dryRun 只认真正的 true", () => {
  assert.equal(resolveConfig({ ...base, dryRun: "true" }, { env: {} }).config.dryRun, false);
  assert.equal(resolveConfig({ ...base, dryRun: true }, { env: {} }).config.dryRun, true);
});

test("DSH home: env 优先，否则 ~/.dsh", () => {
  assert.equal(defaultDshHome({ DSH_HOME: "D:/dsh" }), "D:/dsh");
  assert.match(defaultDshHome({}), /\.dsh$/);
});

test("触发词只带 seq 与 task_id，不搬内容", () => {
  const text = renderTrigger("seq={seq} task={taskId}", { seq: 93, taskId: "t-0018" });
  assert.equal(text, "seq=93 task=t-0018");
  const real = renderTrigger(DEFAULTS.triggerTemplate, { seq: 93, taskId: "t-0018" });
  assert.match(real, /seq=93/);
  assert.match(real, /task_id=t-0018/);
  assert.match(real, /bus_status/);
});

// ── #5 busDirs 热插拔清单（readLedgerManifest，御批 2026-11-21）────────────────

test("清单缺省：无 busDirs.json = present:false（热插拔未启用，盯防面照旧）", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cfg-manifest-"));
  assert.deepEqual(readLedgerManifest(dir), { present: false });
  fs.rmSync(dir, { recursive: true, force: true });
});

test("清单合法：对象形态归一化（busDir↔workspaceRoot 互补、正斜杠、key 小写）", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cfg-manifest-"));
  fs.writeFileSync(path.join(dir, "busDirs.json"), JSON.stringify({ ledgers: ["D:/WS/.agent-bus", { workspaceRoot: "d:\\ws2" }] }), "utf8");
  const r = readLedgerManifest(dir);
  assert.equal(r.ok, true);
  assert.deepEqual(r.ledgers.map((l) => l.key), ["d:/ws/.agent-bus", "d:/ws2/.agent-bus"]);
  assert.deepEqual(r.ledgers.map((l) => l.name), ["WS", "ws2"], "key 小写化，name 保留原大小写（显示名非身份）");
  fs.rmSync(dir, { recursive: true, force: true });
});

test("清单合法：裸数组与条目内显式 name 同收", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cfg-manifest-"));
  fs.writeFileSync(path.join(dir, "busDirs.json"), JSON.stringify([{ busDir: "d:/a/.agent-bus", name: "分堂甲" }]), "utf8");
  const r = readLedgerManifest(dir);
  assert.equal(r.ok, true);
  assert.equal(r.ledgers[0].name, "分堂甲");
  assert.equal(r.ledgers[0].workspaceRoot, "d:/a");
  fs.rmSync(dir, { recursive: true, force: true });
});

test("清单损坏/不是列表/零有效账 → ok:false（调用方保留现盯防面）", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cfg-manifest-"));
  fs.writeFileSync(path.join(dir, "busDirs.json"), "{bad json", "utf8");
  assert.equal(readLedgerManifest(dir).reason, "corrupt-json");
  fs.writeFileSync(path.join(dir, "busDirs.json"), JSON.stringify({ foo: 1 }), "utf8");
  assert.match(readLedgerManifest(dir).reason, /not-a-list/);
  fs.writeFileSync(path.join(dir, "busDirs.json"), JSON.stringify([{}, {}]), "utf8");
  assert.match(readLedgerManifest(dir).reason, /zero-valid-ledgers/);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("清单带 BOM 照常解析（人手写盘三处先例同款防线）；清单内重复账去重", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cfg-manifest-"));
  fs.writeFileSync(path.join(dir, "busDirs.json"), "\uFEFF" + JSON.stringify({ ledgers: ["d:/a/.agent-bus", "d:/a/.agent-bus"] }), "utf8");
  const r = readLedgerManifest(dir);
  assert.equal(r.ok, true);
  assert.equal(r.ledgers.length, 1, "同 key 写两遍去重（与 resolveConfig 同源 normalizeLedgers）");
  fs.rmSync(dir, { recursive: true, force: true });
});
