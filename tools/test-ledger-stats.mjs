// test-ledger-stats.mjs — [J] 唤醒账量尺的回归测试（批 2b，左相 t-0355）。
//
// 为什么单独立这个文件：拟案 §3.3 的三处缺陷（①不数终态回报唤醒 ②owner 缺则整条丢弃
// ③nudge 双计）在现役 [J] 里**同时存在且相互遮蔽**（②把催办行整条丢掉，③轮不到触发；
// 真账唯一两条 nudge 行恰好先被②跳过），只看真账数字无法判断修没修对——必须有隔离夹具。
// 复用 test-mimo-exec 的 extract 法：不 mock，直接跑真脚本、读它的 stdout。
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");
const SCRIPT = path.join(HERE, "ledger-stats.mjs");

// 造一个最小工作区：.agent-bus/events.jsonl（含内联 payload，省掉外置水合路径）。
function mkWs(rows) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "ledger-stats-"));
  const ws = path.join(home, "ws");
  fs.mkdirSync(path.join(ws, ".agent-bus", "events"), { recursive: true });
  fs.writeFileSync(path.join(ws, ".agent-bus", "events.jsonl"), rows.map((r) => JSON.stringify(r) + "\n").join(""));
  fs.writeFileSync(path.join(ws, ".agent-bus", "ledger.jsonl"), "");
  return ws;
}

function runJ(ws) {
  const out = execFileSync(process.execPath, [SCRIPT, "--roots", ws], { encoding: "utf8", maxBuffer: 32 * 1024 * 1024 });
  const line = out.split("\n").find((l) => l.includes("[J] 唤醒账"));
  assert.ok(line, "[J] 节必须存在");
  const idx = out.split("\n").indexOf(line);
  // 该节数据行：从标题下一行起，直到空行
  const body = [];
  const lines = out.split("\n");
  for (let i = idx + 1; i < lines.length && lines[i].trim() !== ""; i++) body.push(lines[i]);
  return body.join("\n");
}

// 从一行里抠出三个数字（代建/催办/终态回报）
function parseRow(text, root) {
  const line = text.split("\n").find((l) => l.includes("链 " + root + " "));
  assert.ok(line, "链 " + root + " 必须出现在 [J] 里：" + text);
  const num = (label) => {
    const m = line.match(new RegExp(label + "=(\\d+)"));
    assert.ok(m, label + " 列必须存在：" + line);
    return Number(m[1]);
  };
  return { review: num("代建发回"), nudge: num("催办"), report: num("终态回报"), total: Number((line.match(/合计=(\d+)/) || [])[1]) };
}

test("[J] 缺陷①：终态回报唤醒链主要计入（旧码完全不数，真账 t-0214 真值 2 报 0）", () => {
  const ws = mkWs([
    { seq: 1, ts: "2026-11-29T00:00:00Z", kind: "task.created", task_id: "t-A", agent_id: "zc-1", chain: { root_id: "t-A", owner_agent: "zc-1" }, payload: { to: "mimo-1" } },
    // 两个终态行，delegator 都是链主 ⇒ reportHit ×2
    { seq: 2, ts: "2026-11-29T00:01:00Z", kind: "task.completed", task_id: "t-A", agent_id: "mimo-1", payload: { delegator: "zc-1", summary: "ok" } },
    { seq: 3, ts: "2026-11-29T00:02:00Z", kind: "task.created", task_id: "t-B", agent_id: "system", payload: { to: "mimo-1", chain_root: "t-A" } },
    { seq: 4, ts: "2026-11-29T00:03:00Z", kind: "task.completed", task_id: "t-B", agent_id: "mimo-1", payload: { delegator: "zc-1", summary: "ok2" } },
  ]);
  const r = parseRow(runJ(ws), "t-A");
  assert.equal(r.report, 2, "终态回报列应计 2（delegator==链主的两条终态行）");
  assert.equal(r.review, 0, "两条都是发给 mimo-1，不是发往链主");
  assert.equal(r.total, 2, "合计 = 代建+催办+回报");
});

test("[J] 缺陷①对照：delegator≠链主 的终态行不计入（不误报）", () => {
  const ws = mkWs([
    { seq: 1, ts: "2026-11-29T00:00:00Z", kind: "task.created", task_id: "t-C", agent_id: "zc-1", chain: { root_id: "t-C", owner_agent: "zc-1" }, payload: { to: "mimo-1" } },
    { seq: 2, ts: "2026-11-29T00:01:00Z", kind: "task.completed", task_id: "t-C", agent_id: "mimo-1", payload: { delegator: "someone-else" } },
  ]);
  const r = parseRow(runJ(ws), "t-C");
  assert.equal(r.report, 0, "delegator 不是链主 ⇒ 不叫醒链主，不计");
});

test("[J] 缺陷②：催办行只有 payload.chain_root、无顶层 owner 时不再整条丢弃（真账 t-0217/t-0219 曾被静默跳过）", () => {
  const ws = mkWs([
    { seq: 1, ts: "2026-11-29T00:00:00Z", kind: "task.created", task_id: "t-D", agent_id: "zc-1", chain: { root_id: "t-D", owner_agent: "zc-1" }, payload: { to: "mimo-1" } },
    // 催办单：只有 payload.chain_root + nudge，**没有** chain_owner / chain 对象——旧码在此 continue
    { seq: 2, ts: "2026-11-29T00:01:00Z", kind: "task.created", task_id: "t-N", agent_id: "system", payload: { to: "zc-1", nudge: true, chain_root: "t-D" } },
  ]);
  const r = parseRow(runJ(ws), "t-D");
  assert.equal(r.nudge, 1, "催办行必须被收进来（旧码整条丢弃 → 0）");
  assert.equal(r.total, 1, "合计 1");
});

test("[J] 缺陷③：nudge 行不再双计（旧码同时进 review 与 nudge，一次唤醒算两次）", () => {
  const ws = mkWs([
    { seq: 1, ts: "2026-11-29T00:00:00Z", kind: "task.created", task_id: "t-E", agent_id: "zc-1", chain: { root_id: "t-E", owner_agent: "zc-1" }, payload: { to: "mimo-1" } },
    // 催办且发往链主：旧码 review+1 且 nudge+1 ⇒ 代建列变 1（双计），合计虚高
    { seq: 2, ts: "2026-11-29T00:01:00Z", kind: "task.created", task_id: "t-M", agent_id: "system", payload: { to: "zc-1", nudge: true, chain_root: "t-E" } },
    // 一条真正的代建发回
    { seq: 3, ts: "2026-11-29T00:02:00Z", kind: "task.created", task_id: "t-F", agent_id: "system", payload: { to: "zc-1", chain_root: "t-E" } },
  ]);
  const r = parseRow(runJ(ws), "t-E");
  assert.equal(r.nudge, 1, "催办 1");
  assert.equal(r.review, 1, "代建发回 1（旧码会把催办也计进来变成 2）");
  assert.equal(r.total, 2, "合计 2 —— 旧码这里是 3");
});

test("[J] 三缺陷合体夹具：真值 3 一次对齐（旧码报 1）", () => {
  const ws = mkWs([
    { seq: 1, ts: "2026-11-29T00:00:00Z", kind: "task.created", task_id: "t-G", agent_id: "zc-1", chain: { root_id: "t-G", owner_agent: "zc-1" }, payload: { to: "mimo-1" } },
    { seq: 2, ts: "2026-11-29T00:01:00Z", kind: "task.created", task_id: "t-N1", agent_id: "system", payload: { to: "zc-1", nudge: true, chain_root: "t-G" } },
    { seq: 3, ts: "2026-11-29T00:02:00Z", kind: "task.created", task_id: "t-N2", agent_id: "system", payload: { to: "zc-1", chain_root: "t-G" } },
    { seq: 4, ts: "2026-11-29T00:03:00Z", kind: "task.completed", task_id: "t-G", agent_id: "mimo-1", payload: { delegator: "zc-1" } },
  ]);
  const r = parseRow(runJ(ws), "t-G");
  assert.equal(r.review, 1, "代建发回 1");
  assert.equal(r.nudge, 1, "催办 1");
  assert.equal(r.report, 1, "终态回报 1");
  assert.equal(r.total, 3, "合计 3（真值）");
});

// ── [L] 值守健康可查性两锚（E 可查性小件，2026-11-30 常政裁并入排批）──────────────
// 缺口背景（左相堂议实证）：p90/桥 tick 超时占比此前要人手 parse bridge.log——量尺加节后
// 「活着≠活着且快」一条命令可查。两锚照本文件惯例跑真脚本读 stdout，全隔离夹具。

test("[L]① 唤醒时延：created→首 claimed 配对（ISO 字符串 ts；重领不再计）", () => {
  const T = Date.parse("2026-11-30T08:00:00Z");
  const ws = mkWs([
    { event_id: "e1", kind: "task.created", task_id: "t-a", ts: new Date(T).toISOString(), payload: {} },
    { event_id: "e2", kind: "task.claimed", task_id: "t-a", ts: new Date(T + 45_000).toISOString(), payload: {} },
    // 重领不再计：同单第二次 claimed 不产出第二个配对
    { event_id: "e3", kind: "task.claimed", task_id: "t-a", ts: new Date(T + 90_000).toISOString(), payload: {} },
    // 隔离夹具环境无 AGENT_BUS_HOME 指向真 home——execFileSync 的 env 继承本进程，mkWs 是纯 tmp
  ]);
  const out = execFileSync(process.execPath, [SCRIPT, "--roots", ws], { encoding: "utf8", maxBuffer: 32 * 1024 * 1024 });
  const line = out.split("\n").find((l) => l.includes("[L] 值守健康"));
  assert.ok(line, "[L] 节必须存在");
  assert.match(line, /n=1 /, "恰 1 个配对（重领不计）：" + line);
  assert.match(line, /p50=45s/, "p50=45s（夹具真值）");
});

test("[L]② 桥 tick：间隔分位＋>120s 占比（BRIDGE_LOG 覆盖路径；重启大空洞滤除）", () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "ledger-tick-"));
  const blog = path.join(home, "bridge.log");
  const T = Date.parse("2026-11-30T08:00:00Z");
  const lines = [
    "2026-11-30T08:00:00.000Z [agent-bus-bridge] 池心跳刷新",
    "2026-11-30T08:00:30.000Z [agent-bus-bridge] 池心跳刷新",
    "2026-11-30T08:03:00.000Z [agent-bus-bridge] 池心跳刷新", // 间隔 150s＝超 120s 一发
    "2026-11-30T09:10:00.000Z [agent-bus-bridge] 池心跳刷新", // 间隔 67min＝重启大空洞，滤除
    "2026-11-30T09:10:20.000Z [agent-bus-bridge] 池心跳刷新",
  ];
  fs.writeFileSync(blog, lines.join("\n") + "\n");
  const out = execFileSync(process.execPath, [SCRIPT, "--roots", home], {
    encoding: "utf8", maxBuffer: 32 * 1024 * 1024,
    env: { ...process.env, BRIDGE_LOG: blog },
  });
  const line = out.split("\n").find((l) => l.includes("桥 tick"));
  assert.ok(line, "桥 tick 行必须存在");
  assert.match(line, /n=3/, "3 个有效间隔（5 行 4 间隔，67min 大空洞被滤 1）：" + line);
  assert.match(line, />120s 占比=33\.3%/, "1/3＝33.3%（夹具真值）");
});
