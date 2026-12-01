// acc-37.delegate-by-sid.test.ts — P-s3-c2（2026-11-23，《会话级身份提案 v1》第四例正主）：
// to 支持 session_id 精确反查（duty/pool 占用）——跨会话委派自家池席（装机级 agent_id 相同）
// 由此可达（t-0167 to-self 误拒实弹）；to-self 防呆升会话级：同 agent_id 且同会话才拒。
import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { setupAccEnv, cleanupAccEnv, T0, type AccEnv } from "./helpers.js";
import { listPools, normalizePoolWsKey } from "../../server/src/pool.js";
import { normalizeWorkspaceRoot } from "../../server/src/workspace.js";

let env: AccEnv;

beforeEach(() => {
  env = setupAccEnv([
    { id: "A", ide: "claude-code", token: "tok-A" },
    { id: "B", ide: "zcode", token: "tok-B" },
    { id: "C", ide: "zcode", token: "tok-C" },
  ]);
  env.rt.principals.issued = [
    { ide: "claude-code", name: "bus-dsh", token: "tok-A", agent_id: "A", at: new Date(T0).toISOString() },
    { ide: "zcode", name: "bus-zcode", token: "tok-B", agent_id: "B", at: new Date(T0).toISOString() },
    { ide: "zcode", name: "bus-dsh", token: "tok-C", agent_id: "B", at: new Date(T0).toISOString() }, // C 会话同机（agent_id=B——池书场景：装机级共享；name=bus-dsh 供 C 点参议封号匹配）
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
  const C = env.principal("C");
  env.rt.join(A, env.ws("ws1"));
  env.rt.join(B, env.ws("ws1"));
  env.rt.join(C, env.ws("ws1"));
  // 同机化：C 会话与 B 装机级共享 agent_id（池书场景——t-0167 实弹形态）；principal 与 principals 同引用直改
  const pc = env.rt.principals.principals.find((x) => x.agent_id === "C");
  if (pc) pc.agent_id = "B";
});

afterEach(() => cleanupAccEnv(env));

test("P-s3-c2：to=session_id 跨会话委派自家池席成功（同 agent_id 不同会话——t-0167 误拒正解）", () => {
  const B = env.principal("B");
  const C = env.principal("C");
  const cB = env.rt.opCheckin(B, { seat: "中书", session_id: "sess_b_pool" });
  // C 点池席（池席铸造无封号匹配链——真机池书形态；同 agent_id=B 装机级共享）
  const cC = env.rt.opCheckin(C, { seat: "池中书", workspace: env.ws("ws1"), session_id: "sess_c_pool" });
  void cC;
  // B（sess-b-pool 会话）委派给 C 会话（同 agent_id=B 的另一会话）：to 传 C 会话的 sid
  const d = env.rt.opDelegate(B, { to: "sess_c_pool", intent: "跨会话委派自家池席验证", workspace_root: env.ws("ws1"), as_tag: cB.tag, review_tier: "L1" });
    assert.equal(d.ok, true, "to=sid 跨会话委派放行（to-self 误拒消除）");
  // 台账锚：delegatee 记录解析后 agent_id（审计面不变）；created 行 session_id=委派方会话（批 a 联动）
  const rows = fs.readFileSync(path.join(env.ws("ws1"), ".agent-bus", "events.jsonl"), "utf8")
    .split("\n").filter((l) => l.trim() !== "").map((l) => JSON.parse(l) as Record<string, unknown>);
  const created = rows.find((o) => o.kind === "task.created" && o.task_id === d.task_id);
  assert.equal(created?.payload && (created.payload as Record<string, unknown>).to, "B", "payload.to=解析后 agent_id（审计面不变）");
  assert.equal(created?.session_id, "sess_b_pool", "created 行随行委派方会话（批 a 联动回归锚）");
  // c2 语义回归锚（重语义化后）：无 as_tag（infer 关）判不了操作者会话 → 放行（sid 形状 to 是
  // 显式跨会话意图，误传自己 sid 仅自害无害；真机 t-0167 重派实弹场景）
  const d2 = env.rt.opDelegate(B, { to: "sess_c_pool", intent: "无 as_tag 显式跨会话意图", workspace_root: env.ws("ws1"), review_tier: "L1" });
  assert.equal(d2.ok, true, "判不了操作者会话＝放行（不阻塞合法跨会话委派）");
});

test("P-s3-c2 补账闸（t-0172 实弹缺口）：to=sid 单落账 to_sid（payload 随行）＋认领会话校验——目标会话过／同体他会话拒", () => {
  const B = env.principal("B");
  const C = env.principal("C");
  const cB = env.rt.opCheckin(B, { seat: "中书", session_id: "sess_b_gate" });
  const cC = env.rt.opCheckin(C, { seat: "池中书", workspace: env.ws("ws1"), session_id: "sess_c_gate" });
  const d = env.rt.opDelegate(B, { to: "sess_c_gate", intent: "c2 补账闸验证", workspace_root: env.ws("ws1"), as_tag: cB.tag, review_tier: "L1" });
  // 落账锚：created payload 随行 to_sid（台账/投递路由/展示面的会话级真据）
  const rows = fs.readFileSync(path.join(env.ws("ws1"), ".agent-bus", "events.jsonl"), "utf8")
    .split("\n").filter((l) => l.trim() !== "").map((l) => JSON.parse(l) as Record<string, unknown>);
  const created = rows.find((o) => o.kind === "task.created" && o.task_id === d.task_id);
  assert.equal(
    (created?.payload as Record<string, unknown> | undefined)?.to_sid,
    "sess_c_gate",
    "payload.to_sid 随行落账（旧码只有 to=agent_id——池书与右相同体时台账读作「派给右相」，t-0172 实弹）",
  );
  // 闸·拒：同体另一会话（agent_id 相同、sid 不同）认领会话级直达单 → 拒
  assert.throws(
    () => env.rt.opClaim(B, { task_id: d.task_id, workspace_root: env.ws("ws1"), as_tag: cB.tag, lease_ms: 3_600_000 }),
    (e: { code?: string }) => e.code === "CLAIM_SESSION_MISMATCH",
    "装机级 agent_id 相同不代表会话相同：非目标会话认领 to=sid 单被拒（含恢复指引=cancel 后重派）",
  );
  // 闸·放：目标会话（sid 等值）认领 → 过
  const claim = env.rt.opClaim(C, { task_id: d.task_id, workspace_root: env.ws("ws1"), as_tag: cC.tag, lease_ms: 3_600_000 });
  assert.equal(claim.ok, true, "目标会话认领放行（宁缺毋错口径同批 b：领方无 sid 亦放行）");
});

test("P-s3-c2：to=自己会话的 sid（真 self）仍拒；to=自己 agent_id 维持防呆拒", () => {
  const B = env.principal("B");
  const cB = env.rt.opCheckin(B, { seat: "中书", session_id: "sess_b_self" });
  assert.throws(
    () => env.rt.opDelegate(B, { to: "sess_b_self", intent: "真 self 验证", workspace_root: env.ws("ws1"), as_tag: cB.tag }),
    (e: { code?: string }) => e.code === "VALIDATION_ERROR",
    "同会话委派自己＝仍拒（防呆语义保持）",
  );
  assert.throws(
    () => env.rt.opDelegate(B, { to: "B", intent: "agent_id 直派自己", workspace_root: env.ws("ws1"), as_tag: cB.tag }),
    (e: { code?: string }) => e.code === "VALIDATION_ERROR",
    "agent_id 直派自己＝旧防呆拒保持",
  );
});

test("P2 锚·跨工作区四向穷举（复检 t-0169 新 P2）：同 agent 同席名占两工作区——真 self 拒×2／合法跨会话放×2", () => {
  const A = env.principal("A");
  const B = env.principal("B");
  env.rt.join(A, env.ws("ws2"));
  env.rt.join(B, env.ws("ws2"));
  const cA = env.rt.opCheckin(A, { seat: "参议", session_id: "sess_a_w2" });
  void cA;
  // 同 agent（B）同席名占两工作区：**双池席**（duty 同席名后点覆盖前点——四向场景只有池 occupancy
  // 能两占；池按 workspace_key 分文件天然并存）
  const cB1 = env.rt.opCheckin(B, { seat: "池中书", workspace: env.ws("ws1"), session_id: "sess_b_w1" });
  const cB2 = env.rt.opCheckin(B, { seat: "池中书", workspace: env.ws("ws2"), session_id: "sess_b_w2" });
  void cB2;
  const seed = (ws: string, taskId: string) => {
    // 每工作区一张复核单（delegatee=B 自己做——只测 to 解析与 to-self 闸，不认领）
    return env.rt.opDelegate(A, { to: "B", intent: `四向穷举 ${taskId}`, workspace_root: ws, as_tag: "sess_a_w2", review_tier: "L1" });
  };
  void seed;
  // 向 1：ws1 语境 to=自己当前 sid（sess-b-w1）→ 真 self 拒
  assert.throws(
    () => env.rt.opDelegate(B, { to: "sess_b_w1", intent: "向1 真self", workspace_root: env.ws("ws1"), as_tag: cB1.tag, review_tier: "L1" }),
    (e: { code?: string }) => e.code === "VALIDATION_ERROR",
    "向1：ws1 to=自己 sid＝真 self 拒",
  );
  // 向 2：ws1 语境 to=另一会话 sid（sess-b-w2）→ 合法跨会话放
  const d2 = env.rt.opDelegate(B, { to: "sess_b_w2", intent: "向2 合法跨会话", workspace_root: env.ws("ws1"), as_tag: cB1.tag, review_tier: "L1" });
  assert.equal(d2.ok, true, "向2：ws1 to=另一会话 sid＝放行");
  // 向 3：ws2 语境 to=自己当前 sid（sess-b-w2）→ 真 self 拒
  assert.throws(
    () => env.rt.opDelegate(B, { to: "sess_b_w2", intent: "向3 真self", workspace_root: env.ws("ws2"), as_tag: cB2.tag, review_tier: "L1" }),
    (e: { code?: string }) => e.code === "VALIDATION_ERROR",
    "向3：ws2 to=自己 sid＝真 self 拒",
  );
  // 向 4：ws2 语境 to=另一会话 sid（sess-b-w1）→ 合法跨会话放
  const d4 = env.rt.opDelegate(B, { to: "sess_b_w1", intent: "向4 合法跨会话", workspace_root: env.ws("ws2"), as_tag: cB2.tag, review_tier: "L1" });
  assert.equal(d4.ok, true, "向4：ws2 to=另一会话 sid＝放行");
});

test("sessionOfTag duty 路径 workspace 过滤（2026-11-28 真 bug 修复咬合）：带 workspace 的 duty 条目在带 wsKey 反查下命中——旧码 normalizeWorkspaceRoot 返回对象与 string 直比恒 false，duty 路径全靠池兜底", () => {
  const B = env.principal("B");
  // 点全局席带 workspace（真实宰相制形态：点卯挂工作区）——旧码此形态下 duty 路径恒 miss
  const cB = env.rt.opCheckin(B, { seat: "中书", workspace: env.ws("ws1"), session_id: "sess_b_duty_ws" });
  void cB;
  // delegate 带 as_tag → sessionOfTag(tag, ctx.key, agent_id) 应走 duty 路径反查成功
  const d = env.rt.opDelegate(B, { to: "A", intent: "duty workspace 过滤咬合", workspace_root: env.ws("ws1"), as_tag: cB.tag, review_tier: "L1" });
  assert.equal(d.ok, true, "委派放行");
  const rows = fs.readFileSync(path.join(env.ws("ws1"), ".agent-bus", "events.jsonl"), "utf8")
    .split("\n").filter((l) => l.trim() !== "").map((l) => JSON.parse(l) as Record<string, unknown>);
  const created = rows.filter((o) => o.kind === "task.created" && o.task_id === d.task_id);
  assert.ok(created.length >= 1, "created 行存在");
  const last = created.at(-1)!;
  assert.equal(last.session_id, "sess_b_duty_ws", "created 行 session_id＝duty 反查命中（旧码此处缺席＝duty 路径死路）");
  // P2-3 补锚（t-0337）：过滤的另一半职责——挂 ws1 的 duty 条目在 ws2 语境必须 miss
  // （删整个过滤的变异＝串工作区取 sid，此断言变红）
  const dWs2 = env.rt.opDelegate(B, { to: "A", intent: "ws2 语境排除半边", workspace_root: env.ws("ws2"), as_tag: cB.tag, review_tier: "L1" });
  assert.equal(dWs2.ok, true, "ws2 委派放行");
  const rowsWs2 = fs.readFileSync(path.join(env.ws("ws2"), ".agent-bus", "events.jsonl"), "utf8")
    .split("\n").filter((l) => l.trim() !== "").map((l) => JSON.parse(l) as Record<string, unknown>);
  const createdWs2 = rowsWs2.filter((o) => o.kind === "task.created" && o.task_id === dWs2.task_id).at(-1)!;
  assert.equal(createdWs2.session_id, undefined, "ws2 语境下挂 ws1 的 duty 条目必须 miss（不串工作区取 sid——t-0337 P2-3 补锚）");
});

test("P2-1 自愈指引（t-0337 连带面＋常政御批 2026-11-28「按右相方式处理」）：duty/池 sid 割裂时 to_sid 单拒错带冲突提示，修齐记录后同一张单放行", () => {
  const A = env.principal("A");
  const B = env.principal("B");
  const cA = env.rt.opCheckin(A, { seat: "参议", workspace: env.ws("ws1"), session_id: "sess_a_x" });
  // 割裂构造：同 agent 两处点卯用不同 sid（duty=X｜池=Y）——点卯只刷一侧的历史形态
  const cBduty = env.rt.opCheckin(B, { seat: "中书", workspace: env.ws("ws1"), session_id: "sess_b_duty_x" });
  void cBduty;
  env.rt.opCheckin(B, { seat: "池中书", workspace: env.ws("ws1"), session_id: "sess_b_pool_y" });
  // A 建 to=池 sid（Y）的会话级直达单
  const d = env.rt.opDelegate(A, { to: "sess_b_pool_y", intent: "割裂态假拒面验证", workspace_root: env.ws("ws1"), as_tag: cA.tag, review_tier: "L1" });
  // B 用 duty tag（反查=X）认领 to=Y 单 → CLAIM_SESSION_MISMATCH 且文案带自愈指引＋details 机器可读
  let caught: { code?: string; message?: string; details?: Record<string, unknown> } | undefined;
  try {
    env.rt.opClaim(B, { task_id: d.task_id, workspace_root: env.ws("ws1"), as_tag: cBduty.tag, lease_ms: 3_600_000 });
  } catch (e) {
    caught = e as { code?: string; message?: string; details?: Record<string, unknown> };
  }
  assert.ok(caught, "割裂态下 duty tag 认领 to_sid 单被拒（闸语义保持）");
  assert.equal(caught.code, "CLAIM_SESSION_MISMATCH");
  assert.match(caught.message ?? "", /重新点卯/, "报错文案带自愈指引（P2-1）");
  assert.ok(caught.details && typeof caught.details.sid_record_conflict === "string", "details.sid_record_conflict 机器可读");
  // 自愈闭环：to_sid=Y 已落账不可变——真实自愈＝duty 的 X 是陈旧值，B 重点全局席刷成现役 Y
  // （幂等沿用分支刷 sid、tag 不变）→ duty=Y 池=Y 修齐 → 同一 duty tag 认领放行
  const cBfix = env.rt.opCheckin(B, { seat: "中书", workspace: env.ws("ws1"), session_id: "sess_b_pool_y" });
  assert.equal(cBfix.warning, undefined, "修齐后重点全局席无冲突警告（duty=Y 池=Y 交集非空）");
  const claim = env.rt.opClaim(B, { task_id: d.task_id, workspace_root: env.ws("ws1"), as_tag: cBduty.tag, lease_ms: 3_600_000 });
  assert.equal(claim.ok, true, "duty 记录刷新后同一张单放行（自愈路径真通）");
});

test("P2-1 跨文件软警告（t-0339 L1 修订：按席配对判据）——同席双记割裂才报；两席各用各的会话不报（左相误伤场景转正例）；跨工作区限定锚（P2-2）", () => {
  const B = env.principal("B");
  // 左相误伤场景转正例：全局席（sid=G）与池席（sid=P）各用各的会话——宰相制常态，不报
  env.rt.opCheckin(B, { seat: "中书", workspace: env.ws("ws1"), session_id: "sess_b_global" });
  const cPool = env.rt.opCheckin(B, { seat: "池中书", workspace: env.ws("ws1"), session_id: "sess_b_pool" });
  assert.equal(cPool.warning, undefined, "两席各用各的会话＝宰相制常态不报（t-0339 P2-1 修订核心）");
  // 同席双记割裂（历史遗留数据形态——opCheckin 现行路径不产生此形态：池前缀席被 poolEarly 截走
  // 不落 duty；seed 一条「池中书」duty 条目 sid=legacy 模拟遗留，池 occupancy 是 sess_b_pool）
  env.rt.duty.duty.push({ seat: "池中书", seal: "bus-zcode", agent_id: "B", tag: "legacy-pool", claimed_at: new Date().toISOString(), workspace: env.ws("ws1"), session_id: "sess_legacy_x" });
  env.rt.saveDuty();
  const reCk = env.rt.opCheckin(B, { seat: "池中书", workspace: env.ws("ws1"), session_id: "sess_b_pool" });
  assert.ok(reCk.warning !== undefined && reCk.warning.includes("同席位在 duty 与池的会话记录不一致"), "同席双记且 sid 无交集＝真病，报");
  // 同席双记但交集非空（seed sid 改成与池一致）→不报
  const legacy = env.rt.duty.duty.find((d) => d.tag === "legacy-pool")!;
  legacy.session_id = "sess_b_pool";
  env.rt.saveDuty();
  const reOk = env.rt.opCheckin(B, { seat: "池中书", workspace: env.ws("ws1"), session_id: "sess_b_pool" });
  assert.ok(reOk.warning === undefined || !reOk.warning.includes("同席位"), "同席双记交集非空＝一致，不报");
  // P2-2 跨工作区限定锚：ws2 的 duty sid 不拉进 ws1 的比对（左相 M8 变异实证真码绿/变异红的缺口）
  env.rt.join(B, env.ws("ws2"));
  env.rt.opCheckin(B, { seat: "中书", workspace: env.ws("ws2"), session_id: "sess_b_w2" });
  const reWs2 = env.rt.opCheckin(B, { seat: "池中书", workspace: env.ws("ws1"), session_id: "sess_b_pool" });
  assert.ok(reWs2.warning === undefined || !reWs2.warning.includes("同席位"), "ws2 的 duty sid 不进 ws1 比对（跨项目并行会话不误伤——t-0339 P2-2 锚）");
});
