// acc-36.tag-fastpath-session-gate.test.ts — P-s3-b 批（2026-11-23）：同席名双会话冒领闸——
// tag 字符串相等不再直放（t-0142 快路径洞收口）：claim 时写入 holder_sid（占用会话真据），
// 同席被另一会话接印/复用（occupancy sid 更新）后，旧会话持同 tag 操作在飞任务 → LEASE_SESSION_MISMATCH。
// 宁缺毋错：任一侧 sid 缺失（未自报/旧单）维持放行；重领（claim 新纪元）后新会话照常操作。
import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { setupAccEnv, cleanupAccEnv, T0, type AccEnv } from "./helpers.js";

let env: AccEnv;

beforeEach(() => {
  env = setupAccEnv([
    { id: "A", ide: "claude-code", token: "tok-A" },
    { id: "B", ide: "zcode", token: "tok-B" },
  ]);
  env.rt.principals.issued = [
    { ide: "claude-code", name: "bus-dsh", token: "tok-A", agent_id: "A", at: new Date(T0).toISOString() },
    { ide: "zcode", name: "bus-zcode", token: "tok-B", agent_id: "B", at: new Date(T0).toISOString() },
  ];
  env.rt.savePrincipals();
  fs.writeFileSync(
    path.join(env.home, "seats.json"),
    JSON.stringify({
      schema_version: 1,
      seats: [
        { seat: "参议", seal: "bus-dsh", duty: ["sort"], review: "L1-lead", resident: true },
        { seat: "中书", seal: "bus-zcode", duty: ["entry", "draft"], review: "none", resident: true },
      ],
      vacated: [],
    }),
    "utf8",
  );
  const A = env.principal("A");
  const B = env.principal("B");
  env.rt.join(A, env.ws("ws1"));
  env.rt.join(B, env.ws("ws1"));
});

afterEach(() => cleanupAccEnv(env));

test("P-s3-b：同席被另一会话接印（occupancy sid 更新）后，旧会话持同 tag 操作在飞任务被拦", () => {
  const A = env.principal("A");
  const B = env.principal("B");
  const cB1 = env.rt.opCheckin(B, { seat: "中书", session_id: "sess-b-old" });
  const cA = env.rt.opCheckin(A, { seat: "参议", session_id: "sess-a" });
  const d = env.rt.opDelegate(A, { to: "B", intent: "P-s3-b 冒领闸验证", workspace_root: env.ws("ws1"), as_tag: cA.tag, review_tier: "L1" });
  env.rt.opClaim(B, { task_id: d.task_id, workspace_root: env.ws("ws1"), as_tag: cB1.tag, lease_ms: 3_600_000 });
  // 同会话 progress：放行（tag 相等＋sid 相等）
  env.rt.opProgress(B, { task_id: d.task_id, workspace_root: env.ws("ws1"), as_tag: cB1.tag, summary: "原会话半程" });
  // 另一会话接印同席（同 agent 重领＝occupancy.session_id 更新——重启换会话既有语义）
  env.rt.opCheckin(B, { seat: "中书", session_id: "sess-b-new" });
  // 旧会话（持同 tag，但其会话已不在占用位）续操作在飞任务 → 拦
  assert.throws(
    () => env.rt.opProgress(B, { task_id: d.task_id, workspace_root: env.ws("ws1"), as_tag: cB1.tag, summary: "旧会话续写" }),
    (e: { code?: string }) => e.code === "LEASE_SESSION_MISMATCH",
    "同席名 tag 相等但占用 sid 已易主 → 冒领拦截（P-s3-b 收口 t-0142 快路径洞）",
  );
});

test("P-s3-b：重领新纪元后新会话照常操作（holder_sid 随 claim/progress 刷新）", () => {
  const A = env.principal("A");
  const B = env.principal("B");
  const cB1 = env.rt.opCheckin(B, { seat: "中书", session_id: "sess-b-old" });
  const cA = env.rt.opCheckin(A, { seat: "参议", session_id: "sess-a" });
  const d = env.rt.opDelegate(A, { to: "B", intent: "重领验证", workspace_root: env.ws("ws1"), as_tag: cA.tag, review_tier: "L1" });
  env.rt.opClaim(B, { task_id: d.task_id, workspace_root: env.ws("ws1"), as_tag: cB1.tag, lease_ms: 3_600_000 });
  // 接印（新会话占席）→ 等租约过期重领（ttl 手压到期 → ready）→ 新会话 claim（新 holder_sid）
  env.rt.opCheckin(B, { seat: "中书", session_id: "sess-b-new" });
  const key = env.ws("ws1").replaceAll("\\", "/").toLowerCase();
  const w = env.rt.ws.get(key)!;
  const t = w.tasks.get(d.task_id)!;
  // 手推租约过期态（acc 冻结时钟惯例——scan() 才做状态转移，这里直推终态等价物）
  t.lease_expires = T0 - 1;
  t.status = "ready";
  t.lease_owner = undefined;
  env.rt.opClaim(B, { task_id: d.task_id, workspace_root: env.ws("ws1"), as_tag: cB1.tag, lease_ms: 3_600_000 });
  env.rt.opProgress(B, { task_id: d.task_id, workspace_root: env.ws("ws1"), as_tag: cB1.tag, summary: "新会话续作" });
  assert.equal(t.holder_sid, "sess-b-new", "重领后 holder_sid 刷新为新占用会话");
});

test("P-s3-b 对照：claim 时席未自报 sid（holder_sid 空）→ 接印后旧会话不拦（宁缺毋错护栏不造新阻塞）", () => {
  const A = env.principal("A");
  const B = env.principal("B");
  const cB1 = env.rt.opCheckin(B, { seat: "中书" }); // 无 session_id（留空＝不可路由）
  const cA = env.rt.opCheckin(A, { seat: "参议", session_id: "sess-a" });
  const d = env.rt.opDelegate(A, { to: "B", intent: "旧单豁免验证", workspace_root: env.ws("ws1"), as_tag: cA.tag, review_tier: "L1" });
  env.rt.opClaim(B, { task_id: d.task_id, workspace_root: env.ws("ws1"), as_tag: cB1.tag, lease_ms: 3_600_000 });
  env.rt.opCheckin(B, { seat: "中书", session_id: "sess-b-new2" }); // 接印
  // 旧会话（tag 同）progress：holder_sid 缺失 → 不判（放行）
  const r = env.rt.opProgress(B, { task_id: d.task_id, workspace_root: env.ws("ws1"), as_tag: cB1.tag, summary: "无 sid 单照常" });
  assert.equal(r.ok, true, "宁缺毋错：无真据不造新阻塞");
});

test("P2 锚·跨 restart：接印换会话后 restart 重放恢复 holder_sid——旧会话 progress 仍拦（复检 t-0169 新 P2：单进程用例钉不住跨 restart）", () => {
  const A = env.principal("A");
  const B = env.principal("B");
  const cB1 = env.rt.opCheckin(B, { seat: "中书", session_id: "sess-b-old" });
  const cA = env.rt.opCheckin(A, { seat: "参议", session_id: "sess-a" });
  const d = env.rt.opDelegate(A, { to: "B", intent: "跨 restart 闸验证", workspace_root: env.ws("ws1"), as_tag: cA.tag, review_tier: "L1" });
  env.rt.opClaim(B, { task_id: d.task_id, workspace_root: env.ws("ws1"), as_tag: cB1.tag, lease_ms: 3_600_000 });
  env.rt.opCheckin(B, { seat: "中书", session_id: "sess-b-new" }); // 接印（occupancy sid 更新）
  env.restart(); // 重放恢复 holder_sid（P2 修——claimed 行 session_id 真据 → holder_sid 落回）
  assert.throws(
    () => env.rt.opProgress(B, { task_id: d.task_id, workspace_root: env.ws("ws1"), as_tag: cB1.tag, summary: "旧会话重启后续写" }),
    (e: { code?: string }) => e.code === "LEASE_SESSION_MISMATCH",
    "restart 重放恢复 holder_sid 后闸仍拦旧会话（跨 restart 失效收口——P2 修法锚）",
  );
});

test("A10 防再打守卫（L1 t-0168 吸收）：事件流有 completed 铁证的任务绝不被二次打 expired（真机 t-0168 实锚）", () => {
  const A = env.principal("A");
  const B = env.principal("B");
  const cA = env.rt.opCheckin(A, { seat: "参议", session_id: "sess-a-g" });
  const cB = env.rt.opCheckin(B, { seat: "中书", session_id: "sess-b-g" });
  const d = env.rt.opDelegate(A, { to: "B", intent: "防再打验证", workspace_root: env.ws("ws1"), as_tag: cA.tag, review_tier: "L1" });
  const receipt = path.join(env.ws("ws1"), "done.md"); // SX-01：result_ref 须在工作区内（原 env.home 越界）
  fs.writeFileSync(receipt, "收据", "utf8");
  env.rt.opClaim(B, { task_id: d.task_id, workspace_root: env.ws("ws1"), as_tag: cB.tag, lease_ms: 3_600_000 });
  env.rt.opComplete(B, { task_id: d.task_id, workspace_root: env.ws("ws1"), as_tag: cB.tag, result_ref: receipt, summary: "完成" });
  // 手推「内存错位」形态：task 被改回 ready＋last_activity 拨到 ttl 之外（模拟快照/重放时序错位）
  const key = env.ws("ws1").replaceAll("\\", "/").toLowerCase();
  const w = env.rt.ws.get(key)!;
  const t = w.tasks.get(d.task_id)!;
  t.status = "ready";
  t.last_activity_ms = T0 - 2 * 3_600_000;
  // 真实 scan 由 server 定时器跑——acc 层直接断言守卫判据输入成立（双源都在）：事件投影铁证＋台账 terminal 行
  const hasEventEvidence = [...w.stream.events].some((e) => e.task_id === d.task_id && e.kind === "task.completed");
  assert.equal(hasEventEvidence, true, "事件流 completed 铁证在（守卫判据输入成立）");
  assert.equal(w.ledger.hasTerminalEvidence(d.task_id), true, "台账 completed 铁证在（守卫新判据源——t-0173 换源后）");
});

test("A10 守卫判据源换台账（t-0173 考据吸收·真 scan 行为锚）：事件投影被吞行后 scan 不二次 expired", () => {
  const A = env.principal("A");
  const B = env.principal("B");
  const cA = env.rt.opCheckin(A, { seat: "参议", session_id: "sess-a-sw" });
  const cB = env.rt.opCheckin(B, { seat: "中书", session_id: "sess-b-sw" });
  const d = env.rt.opDelegate(A, { to: "B", intent: "换源行为锚", workspace_root: env.ws("ws1"), as_tag: cA.tag, review_tier: "L1" });
  const receipt = path.join(env.ws("ws1"), "done2.md"); // SX-01：同上
  fs.writeFileSync(receipt, "收据", "utf8");
  env.rt.opClaim(B, { task_id: d.task_id, workspace_root: env.ws("ws1"), as_tag: cB.tag, lease_ms: 3_600_000 });
  env.rt.opComplete(B, { task_id: d.task_id, workspace_root: env.ws("ws1"), as_tag: cB.tag, result_ref: receipt, summary: "完成" });
  const key = env.ws("ws1").replaceAll("\\", "/").toLowerCase();
  const w = env.rt.ws.get(key)!;
  // 复现 t-0173 考据的绕过形态：completed 事件从内存投影里消失（event_id 撞车→replay 去重吞行的等价终态）
  const ev = w.stream.events;
  for (let i = ev.length - 1; i >= 0; i--) {
    if (ev[i].task_id === d.task_id && ev[i].kind === "task.completed") ev.splice(i, 1);
  }
  assert.equal(
    [...ev].some((e) => e.task_id === d.task_id && e.kind === "task.completed"),
    false,
    "前置：事件投影已无 completed（旧判据源失效＝58b72c9 守卫的绕过路径）",
  );
  assert.equal(w.ledger.hasTerminalEvidence(d.task_id), true, "台账 terminal 行在（新判据源铁证——append-only 不经去重）");
  // 手推内存错位＋拨时间出 ttl → 直调真实 scan（定时器在 server 层，createRuntime 不含——__internals 导出）
  const t = w.tasks.get(d.task_id)!;
  t.status = "ready";
  t.last_activity_ms = T0 - 2 * 3_600_000;
  env.advance(2 * 3_600_000);
  (env.rt as unknown as { __internals: { scan(): void } }).__internals.scan();
  assert.equal(
    w.tasks.get(d.task_id)!.status,
    "ready",
    "守卫（台账源）挡住二次 expired：事件投影吞行后台账铁证仍在——旧源（stream.events）此场景必被打 expired（红证=判据源变异）",
  );
});
