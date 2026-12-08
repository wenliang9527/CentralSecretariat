// acc-47.lease-table.test.ts — 在飞租约诊断视图（bus_lease_table，御批 2026-11-25 三席堂议收敛：
// dsh 原案骨架档恒附不采〔实测 88-92B/行×峰值 5 张、SK 基线 797B 添 457B 即爆、翻转 D7 最小暴露〕，
// 改查询式：查了才付预算＋暴露阶梯＋字段白名单 4 个）。
//
// 覆盖（变异见 tools/mut-acc47.muts.json）：
//   ① 默认面＝观测区：A 只观测 ws1 → rows 不含 ws2 在飞单（本来可见的面，不扩大）；
//   ② task_id 单查全局：A 不观测 ws2 仍可单查该单（撞车诊断最小口径）；
//   ③ all_workspaces 编制内过（scope=all，含 ws2）；
//   ④ all_workspaces 编制外拒（seats.json agent_id 不命中 → VALIDATION_ERROR；seats.json 读不到同拒——无法验证≠放行）；
//   ⑤ 字段白名单：row 恰 4 键（无 active_files/owner_history/workspace_root）；
//   ⑥ blocked（主动让出清租约）不入表；完成（终态）不入表；
//   ⑦ SK 恒附面不渗漏：返回的 state_digest 不含在飞表字段（acc-35 预算门照旧）；
//   ⑧ 单查不在飞单 → rows 空（scope=task，如实空）。
import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { setupAccEnv, cleanupAccEnv, type AccEnv } from "./helpers.js";

let env: AccEnv;
let A: ReturnType<AccEnv["principal"]>;
let P: ReturnType<AccEnv["principal"]>;
let ws1Task: string;
let ws2Task: string;
let ws3Task: string;
let blockedTask: string;

beforeEach(() => {
  env = setupAccEnv([
    { id: "A", ide: "zcode", token: "tok-A" },
    { id: "P", ide: "zcode", token: "tok-P" },
  ]);
  // 编制：A 在编（seal bus-A→agent A）；P 编制外。V2 对名册 issued[].name（t-0025 坑钉）＋V3 entry
  // 恰一＋V4/V6 L1-lead 恰一且常驻——三席 seal 全部对齐名册。
  fs.writeFileSync(
    path.join(env.home, "seats.json"),
    JSON.stringify({
      schema_version: 1,
      seats: [
        { seat: "右相", seal: "bus-A", agent_id: "A", duty: ["entry", "cross-dispatch"], review: "L0-self", resident: true, channels: ["zcode"], bindings: {} },
        { seat: "左相", seal: "bus-L1", agent_id: "B2", duty: ["cross-dispatch"], review: "L1-lead", resident: true, channels: ["zcode"], bindings: {} },
        { seat: "御史", seal: "bus-L2", agent_id: "C3", duty: ["cross-dispatch"], review: "L2-second", resident: true, channels: ["zcode"], bindings: {} },
      ],
    }),
    "utf8",
  );
  env.rt.principals.issued = [
    { ide: "zcode", name: "bus-A", token: "tok-A", agent_id: "A", at: new Date().toISOString() },
    { ide: "zcode", name: "bus-P", token: "tok-P", agent_id: "P", at: new Date().toISOString() },
    // 名册条目（V2 用）：L1-lead/L2-second 席的封号须在册——agent B2/C3 仅存于名册与编制，不参与用例
    { ide: "zcode", name: "bus-L1", token: "tok-L1", agent_id: "B2", at: new Date().toISOString() },
    { ide: "zcode", name: "bus-L2", token: "tok-L2", agent_id: "C3", at: new Date().toISOString() },
  ];
  env.rt.savePrincipals();
  A = env.principal("A");
  P = env.principal("P");
  env.rt.join(A, env.ws("ws1"));
  env.rt.join(P, env.ws("ws1"));
  env.rt.join(P, env.ws("ws2"));
  env.rt.join(P, env.ws("ws3")); // ws3 只由 P 观测/持有——A 全程不触碰（①阶梯判据面）

  // ws1 在飞单：A 委派 P，P 认领持租
  ws1Task = (env.rt.opDelegate(A, { to: "P", intent: "ws1 在飞", workspace_root: env.ws("ws1") }) as { task_id: string }).task_id;
  env.rt.opClaim(P, { task_id: ws1Task, workspace_root: env.ws("ws1") });
  // ws2 在飞单：P 委派 A，A 认领（A 认领时自动 join ws2——观测区随之含 ws2，①改由 ws3 判阶梯）
  ws2Task = (env.rt.opDelegate(P, { to: "A", intent: "ws2 在飞", workspace_root: env.ws("ws2") }) as { task_id: string }).task_id;
  env.rt.opClaim(A, { task_id: ws2Task, workspace_root: env.ws("ws2") });
  // ws3 在飞单：A 未观测的第三区——seed 直改内存态（acc 基建惯例），持有人 P
  ws3Task = "t-seedws3";
  const ws3ctx = [...(env.rt as never as { ws: Map<string, { tasks: Map<string, unknown> }> }).ws.values()].find((c) => c.key.toLowerCase().includes("ws3"))!;
  ws3ctx.tasks.set(ws3Task, {
    task_id: ws3Task, workspace_root: env.ws("ws3"), status: "claimed", lease_owner: "P",
    lease_expires: Date.now() + 600_000, depth: 0, active_files: [], artifacts: [], created_at: new Date().toISOString(),
  } as never);
  // blocked 单：让出清租约（无租约态不入表——⑥）
  blockedTask = (env.rt.opDelegate(A, { to: "P", intent: "blocked 面", workspace_root: env.ws("ws1") }) as { task_id: string }).task_id;
  env.rt.opClaim(P, { task_id: blockedTask, workspace_root: env.ws("ws1") });
  env.rt.opProgress(P, { task_id: blockedTask, workspace_root: env.ws("ws1"), status: "blocked" } as never);
});

afterEach(() => cleanupAccEnv(env));

const rowsOf = (r: { rows: { task_id: string }[] }) => r.rows.map((x) => x.task_id);

test("acc-47①：默认面＝观测区——A 未观测 ws3，rows 不含 ws3 在飞单（暴露阶梯第一级）", () => {
  const r = env.rt.opLeaseTable(A, {});
  assert.equal(r.scope, "workspace");
  assert.ok(rowsOf(r).includes(ws1Task) && rowsOf(r).includes(ws2Task), `观测区在飞单可见（rows=${JSON.stringify(rowsOf(r))}）`);
  assert.ok(!rowsOf(r).includes(ws3Task), "ws3 在飞单不可见（A 未观测 ws3——认领 ws2 自动 join 不波及 ws3）");
  assert.ok(!rowsOf(r).includes(blockedTask), "blocked 让出单不入表（无租约态）");
});

test("acc-47②：task_id 单查全局——A 不观测 ws2 仍可单查该单（撞车诊断最小口径）", () => {
  const r = env.rt.opLeaseTable(A, { task_id: ws2Task });
  assert.equal(r.scope, "task");
  assert.deepEqual(rowsOf(r), [ws2Task]);
  assert.equal(r.rows[0]!.lease_owner, "A");
});

test("acc-47③：all_workspaces 编制内过——scope=all 含 ws2 在飞单", () => {
  const r = env.rt.opLeaseTable(A, { all_workspaces: true });
  assert.equal(r.scope, "all");
  assert.ok(rowsOf(r).includes(ws1Task) && rowsOf(r).includes(ws2Task), `全表含两区（rows=${JSON.stringify(rowsOf(r))}）`);
});

test("acc-47④：all_workspaces 编制外拒——P 不在 seats.json 编制（无法验证≠放行）", () => {
  assert.throws(
    () => env.rt.opLeaseTable(P, { all_workspaces: true }),
    /编制内席位/,
    "编制外 all_workspaces 须 VALIDATION_ERROR",
  );
});

test("acc-47⑤：字段白名单——row 恰 4 键（无 active_files/owner_history/workspace_root 渗漏）", () => {
  const r = env.rt.opLeaseTable(A, { all_workspaces: true });
  for (const row of r.rows) {
    assert.deepEqual(Object.keys(row).sort(), ["lease_expires", "lease_owner", "status", "task_id"], `恰 4 键（实测 ${Object.keys(row).join(",")}）`);
  }
});

test("acc-47⑥：终态不入表——完成单不出现在 any scope（只查在飞）", () => {
  // SX-01：result_ref 须在工作区内且为普通文件（原 env.home/seats.json 既越界又非工作区产物）
  const doneRef = path.join(env.ws("ws1"), "acc47-done.md");
  fs.writeFileSync(doneRef, "完成", "utf8");
  env.rt.opComplete(P, { task_id: ws1Task, workspace_root: env.ws("ws1"), summary: "完", result_ref: doneRef });
  const r = env.rt.opLeaseTable(A, { all_workspaces: true });
  assert.ok(!rowsOf(r).includes(ws1Task), "完成单不入表");
});

test("acc-47⑦：SK 恒附面不渗漏——返回 state_digest 不含在飞表字段（acc-35 预算门照旧）", () => {
  const r = env.rt.opLeaseTable(A, { all_workspaces: true });
  const sk = JSON.stringify(r.state_digest);
  assert.ok(!sk.includes('"rows"') && !sk.includes("lease_owner"), "骨架档无在飞表渗漏");
  assert.ok(sk.length <= 1024, `SK ≤1024B（实测 ${sk.length}B——在飞表只进查询返回体不进恒附面）`);
});

test("acc-47⑧：单查不在飞单如实空——rows 空、scope=task（不假装有）", () => {
  const r = env.rt.opLeaseTable(A, { task_id: "t-nonexist" });
  assert.equal(r.scope, "task");
  assert.deepEqual(r.rows, []);
});
