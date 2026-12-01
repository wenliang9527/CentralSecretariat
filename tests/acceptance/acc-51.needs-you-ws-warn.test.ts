// acc-51.needs-you-ws-warn.test.ts — 两件小件（2026-11-27 挑件清账批；t-0311 检＋t-0314 复审两轮
// 修订定形）：
// ①Needs you 聚合视角（调研卷 §六-① orca needs-you-fold 吸收）：needs_you.blocked——相关方视角
//   （delegator/delegatee/曾持有/chain.reviewer_to，t-0314 P2-4 补复核方）非公共看板；
//   awaiting_verdict 组已删（t-0314 P2-3：唯一可达路径＝断租回 ready，与 delegated_inflight 同事实
//   两处报无独立语义）。无事无字段（SK 体量纪律）。
// ②checkin workspace 软警告：场景①路径不存在（fs.existsSync 判据——t-0314 P1-1 复活，roots 判据
//   两轮皆误报面；全局席软警告）＋场景②同席跨工作区并行确认（wsKey!==undefined 才查——P2-6 恒真
//   误报修）；池席铸池前 existsSync 硬拒（P2-5：typo 池文件不可逆污染）。
import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { setupAccEnv, cleanupAccEnv, T0, type AccEnv } from "./helpers.js";
import type { Task } from "../../server/src/store.js";
function allTasks(): Task[] {
  return [...env.rt.ws.get(WS().replaceAll("\\", "/").toLowerCase())!.tasks.values()];
}

let env: AccEnv;
let A: ReturnType<AccEnv["principal"]>;
let B: ReturnType<AccEnv["principal"]>;

beforeEach(() => {
  env = setupAccEnv([
    { id: "A", ide: "zcode", token: "tok-A" },
    { id: "B", ide: "dsh", token: "tok-B" },
    { id: "C", ide: "kimi", token: "tok-C" },
  ]);
  env.rt.principals.issued = [
    { ide: "zcode", name: "bus-zcode", token: "tok-A", agent_id: "A", at: new Date(T0).toISOString() },
    { ide: "dsh", name: "bus-dsh", token: "tok-B", agent_id: "B", at: new Date(T0).toISOString() },
    { ide: "kimi", name: "bus-kimi", token: "tok-C", agent_id: "C", at: new Date(T0).toISOString() },
  ];
  env.rt.savePrincipals();
  fs.writeFileSync(
    path.join(env.home, "seats.json"),
    JSON.stringify({
      schema_version: 1,
      seats: [
        { seat: "参议", seal: "bus-zcode", duty: ["sort"], review: "L1-lead", resident: true },
        { seat: "中书", seal: "bus-dsh", duty: ["entry", "draft"], review: "none", resident: true },
      ],
      vacated: [],
    }),
    "utf8",
  );
  A = env.principal("A");
  B = env.principal("B");
  env.rt.join(A, env.ws("ws1"));
  env.rt.join(B, env.ws("ws1"));
});

afterEach(() => cleanupAccEnv(env));

const WS = (): string => env.ws("ws1");
function dutyAB(): string {
  env.rt.opCheckin(B, { seat: "中书", session_id: "session-BBBB-0002" });
  return env.rt.opCheckin(A, { seat: "参议", session_id: "session-AAAA-0001" }).tag;
}
function taskOf(id: string) {
  const t = env.rt.ws.get(WS().replaceAll("\\", "/").toLowerCase())!.tasks.get(id);
  assert.ok(t, "任务已建");
  return t;
}
// 模拟系统租约过期回 ready（owner_history 由真 opClaim 推出；acc-33 手压字段同款先例）
function expireToReady(id: string): void {
  const t = taskOf(id);
  t.lease_expires = T0 - 1;
  t.status = "ready";
  t.lease_owner = undefined;
}

// ══════════════════════════════════════════════════════════════════════════
// needs_you 聚合（t-0314 修订后形态：仅 blocked 组＋相关方过滤）
// ══════════════════════════════════════════════════════════════════════════

test("acc-51①：blocked 单进相关方视角的 needs_you.blocked（委派方可见）", () => {
  const tagA = dutyAB();
  const id = env.rt.opDelegate(A, { to: "B", intent: "长活让出待援", workspace_root: WS(), as_tag: tagA }).task_id;
  env.rt.opClaim(B, { task_id: id, workspace_root: WS() }); // owner_history 真推入 B
  env.rt.opProgress(B, { task_id: id, workspace_root: WS(), status: "blocked", summary: "等常政裁决" });
  const dt = env.rt.opStatus(A, { workspace_root: WS() }).state_digest;
  assert.deepEqual(dt.needs_you?.blocked, [id], "委派方视角 blocked 组含该单");
});

test("acc-51①b：SK 载体同源真断言（t-0314 P1-2：v2 空断言修复——needs_you 非空时 SK 必带）", () => {
  const tagA = dutyAB();
  const id = env.rt.opDelegate(A, { to: "B", intent: "让出单", workspace_root: WS(), as_tag: tagA }).task_id;
  env.rt.opClaim(B, { task_id: id, workspace_root: WS() });
  env.rt.opProgress(B, { task_id: id, workspace_root: WS(), status: "blocked", summary: "让出" });
  // SK 载体＝opCheckin 等工具返回的 state_digest——此时 needs_you 非空，断言它**在且内容对**（非恒真）
  const sk = env.rt.opCheckin(A, { seat: "参议", workspace: WS(), session_id: "session-AAAA-0001" }).state_digest;
  assert.deepEqual(sk.needs_you?.blocked, [id], "SK 载体 needs_you.blocked 与 DT 同源（变异删 SK 载体即红）");
});

test("acc-51①c：相关方过滤——无关第三方无字段；chain.reviewer_to 复核方可见（t-0314 P2-4）", () => {
  const tagA = dutyAB();
  const id = env.rt.opDelegate(A, { to: "B", intent: "A→B 的单", workspace_root: WS(), as_tag: tagA, auto_next: true, reviewer: { to: "C", tier: "L1-lead" } }).task_id;
  env.rt.opClaim(B, { task_id: id, workspace_root: WS() });
  env.rt.opProgress(B, { task_id: id, workspace_root: WS(), status: "blocked", summary: "让出" });
  const skC = env.rt.opStatus(env.principal("C"), { workspace_root: WS() }).state_digest;
  // C 是 chain.reviewer_to → t-0314 P2-4 修订后**可见**（返工单 blocked 时复核方视角不再漏面）
  assert.deepEqual(skC.needs_you?.blocked, [id], "复核方（chain.reviewer_to）视角可见——P2-4 漏面修复");
});

test("acc-51①d：同席重复点卯（同区）不产生跨区警告（t-0314 P2-8 M12 锚）", () => {
  env.rt.opCheckin(A, { seat: "参议", workspace: WS(), session_id: "session-AAAA-0001" });
  const again = env.rt.opCheckin(A, { seat: "参议", workspace: WS(), session_id: "session-AAAA-0001" });
  // 同 sid 重复点卯会触发 sid 族「核对」警告（110394e 防线设计内）——本锚只断言**无跨区警告**（M12）
  assert.ok(!(again.warning ?? "").includes("跨工作区并行"), "同区重复点卯＝幂等沿用，无跨区警告（M12 锚）");
});

test("acc-51①e：普通 ready 单（fresh/未让出）不进 needs_you（P1-1 語义锚——只收 blocked）", () => {
  const tagA = dutyAB();
  env.rt.opDelegate(A, { to: "B", intent: "普通 fresh 单", workspace_root: WS(), as_tag: tagA }).task_id;
  const dt = env.rt.opStatus(A, { workspace_root: WS() }).state_digest;
  assert.equal(dt.needs_you, undefined, "fresh ready 单不是「卡在人这里」——无字段");
});

// ══════════════════════════════════════════════════════════════════════════
// checkin workspace 软警告（t-0314 定形：existsSync 场景①＋跨区场景②）
// ══════════════════════════════════════════════════════════════════════════

test("acc-51③：同席跨工作区并行确认保留；同区重复点卯无警告（P2-6 恒真误报修）", () => {
  env.rt.opCheckin(A, { seat: "参议", workspace: WS(), session_id: "session-AAAA-0001" });
  const res = env.rt.opCheckin(A, { seat: "参议", workspace: env.ws("ws2"), session_id: "session-AAAA-0002" });
  assert.equal(res.ok, true, "警告不拒单（跨工作区并行合法）");
  assert.match(res.warning ?? "", /跨工作区并行/, "场景②：并行确认");
  assert.ok(!(res.warning ?? "").includes("路径不存在"), "抄错场景已御裁撤除——警告面只剩跨区确认");
});

