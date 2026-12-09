// acc-75.session-target.test.ts — 会话级定向 A·软警告版（拟案 v1，常政 2026-12-09 御批「准 A」）
//
// 判据面（拟案 §二 四条＋分形纪律）：
//   ① to_session 落账三面：Task 字面量（claim 回执 task.to_session）＋created payload 回显＋重放恢复
//      （重放面由 events.ts 同字段重建，此处钉 payload 键在 = 重放源在）
//   ② 同会话认领 → 零提示（session_target_warning 无键）
//   ③ 他会话认领 → **claim 仍成立**＋session_target_warning{target_session,claimer_session}
//      ＋认领事件 payload session_target_mismatch:true（审计面）
//   ④ 无 as_tag（宽限态）认领 → 放行且无提示（宁缺毋错）
//   ⑤ 账级回归：不带 to_session 的委派，任意 tag 认领零提示（旧行为逐字节兼容）
//   ⑥ 分形纪律：to=<session_id> 形（P-s3-c2 硬绑）不受 A 影响——异会话 claim 仍 CLAIM_SESSION_MISMATCH 拒，
//      同会话 claim 过；to_session 单**不写** to_sid（软硬不串线）
//   ⑦ 骨架可见：bus_status 的 DT.pending_for_session＝定向当前会话的 pending 计数（count 级不泄
//      task_id）；其他 tag 无键；无 as_tag 无键
//   ⑧ 宁缺毋错：to_session 是未点卯的裸 tag → 委派照收（tag 原值落账），认领提示带原值
//
// 测试法：pool-guard-session 同款——同一 agent 两条 duty（异 tag 异 session_id）＝「同 agent_id
// 双会话」等价复现；靶单全部 review_tier:L1-lead（宰相层项目内入场券，harness 便利；A 语义与
// 复核豁免正交）。task_status/import 面与 acc 系列一致（BUS_TEST_PORT_BASE 无关——纯 op 直调无 HTTP）。
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRuntime, BusError } from "../../server/src/bus.js";
import { writeJsonAtomic, SCHEMA_VERSION } from "../../server/src/store.js";
import { mintPrincipal } from "../../server/src/deploy.js";

let WS = "";

function tmpHome() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "bus-acc75-"));
}

/** 双 agent duty 种子：承办席（delegatee）双会话 tagA/tagB＋委派席双会话（⑥ 的跨会话自派形态） */
function seedDuty(home: string, holderA: string, holderB: string): void {
  writeJsonAtomic(path.join(home, "duty.json"), {
    schema_version: SCHEMA_VERSION,
    duty: [
      {
        seat: "池中书",
        seal: "bus-zcode",
        agent_id: holderA,
        tag: "tagA",
        claimed_at: "2026-12-09T00:00:00.000Z",
        session_id: "sess_AAAA",
        workspace: WS,
      },
      {
        seat: "中书",
        seal: "bus-zcode",
        agent_id: holderA,
        tag: "tagB",
        claimed_at: "2026-12-09T00:00:00.000Z",
        session_id: "sess_BBBB",
        workspace: WS,
      },
      {
        seat: "池书",
        seal: "bus-zcode",
        agent_id: holderB,
        tag: "dtagA",
        claimed_at: "2026-12-09T00:00:00.000Z",
        session_id: "sess_DELE_A",
        workspace: WS,
      },
      {
        seat: "书",
        seal: "bus-zcode",
        agent_id: holderB,
        tag: "dtagB",
        claimed_at: "2026-12-09T00:00:00.000Z",
        session_id: "sess_DELE_B",
        workspace: WS,
      },
    ],
    superseded: [],
  });
}

async function setup() {
  const home = tmpHome();
  WS = path.join(home, "ws");
  fs.mkdirSync(WS, { recursive: true });
  const rt = createRuntime({ home });
  const delegator = rt.findPrincipal(mintPrincipal({ home, ide: "zcode", name: "acc75-delegator" }).token)!;
  const delegatee = rt.findPrincipal(mintPrincipal({ home, ide: "dsh", name: "acc75-delegatee" }).token)!;
  await new Promise((r) => setTimeout(r, 10));
  assert.ok(delegator && delegatee, "principal 就绪");
  seedDuty(home, delegatee.agent_id, delegator.agent_id);
  rt.reloadDutyIfChanged();
  return { home, rt, delegator, delegatee };
}

const eventsFile = () => path.join(WS, ".agent-bus", "events.jsonl");
const readEvents = () =>
  fs
    .readFileSync(eventsFile(), "utf8")
    .trim()
    .split(/\r?\n/)
    .map((l) => JSON.parse(l) as { kind: string; task_id?: string; payload?: Record<string, unknown> });

test("acc-75① to_session 落账三面：Task 面（claim 回执）＋created payload 回显＋重放源在场", async () => {
  const { home, rt, delegator, delegatee } = await setup();
  try {
    const d = rt.opDelegate(delegator, {
      to: delegatee.agent_id,
      intent: "A 软警告靶单",
      review_tier: "L1-lead",
      workspace_root: WS,
      to_session: "tagA",
    });
    // created payload 回显（重放源在场＝events.ts 同字段重建有料可恢复）
    const created = readEvents().filter((e) => e.kind === "task.created" && e.task_id === d.task_id);
    assert.equal(created.length, 1, "created 行恰一条");
    assert.equal(
      created[0]!.payload?.to_session,
      "tagA",
      "created payload 必须回显 to_session（重放恢复的源）",
    );
    // Task 面：claim 回执的 task.to_session（toPublicTask 透传）
    const c = rt.opClaim(delegatee, { task_id: d.task_id, as_tag: "tagA", workspace_root: WS });
    assert.equal(c.task.to_session, "tagA", "Task 字面量落账（toPublicTask 透传可见）");
    assert.equal(c.session_target_warning, undefined, "同会话认领零提示");
  } finally {
    rt.close();
    fs.rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 });
  }
});

test("acc-75③ 他会话认领：claim 仍成立＋session_target_warning＋事件审计面 session_target_mismatch", async () => {
  const { home, rt, delegator, delegatee } = await setup();
  try {
    const d = rt.opDelegate(delegator, {
      to: delegatee.agent_id,
      intent: "定向 tagA、tagB 来认的软警告靶单",
      review_tier: "L1-lead",
      workspace_root: WS,
      to_session: "tagA",
    });
    const c = rt.opClaim(delegatee, { task_id: d.task_id, as_tag: "tagB", workspace_root: WS });
    assert.equal(c.ok, true, "软警告不拒单（claim 成立）");
    assert.deepEqual(c.session_target_warning, { target_session: "tagA", claimer_session: "tagB" });
    const claimed = readEvents().filter((e) => e.kind === "task.claimed" && e.task_id === d.task_id);
    assert.equal(claimed[0]!.payload?.session_target_mismatch, true, "认领事件落审计标记");
  } finally {
    rt.close();
    fs.rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 });
  }
});

test("acc-75④ 无 as_tag 宽限态认领：放行且无提示（宁缺毋错）", async () => {
  const { home, rt, delegator, delegatee } = await setup();
  try {
    const d = rt.opDelegate(delegator, {
      to: delegatee.agent_id,
      intent: "无 tag 宽限认领靶单",
      review_tier: "L1-lead",
      workspace_root: WS,
      to_session: "tagA",
    });
    const c = rt.opClaim(delegatee, { task_id: d.task_id, workspace_root: WS }); // 无 as_tag
    assert.equal(c.ok, true);
    assert.equal(c.session_target_warning, undefined, "认领方无 tag＝判不了＝不提示（宁缺毋错）");
  } finally {
    rt.close();
    fs.rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 });
  }
});

test("acc-75⑤ 账级回归：不带 to_session 的委派，任意 tag 认领零提示（旧行为兼容）", async () => {
  const { home, rt, delegator, delegatee } = await setup();
  try {
    const d = rt.opDelegate(delegator, {
      to: delegatee.agent_id,
      intent: "账级靶单（无 to_session）",
      review_tier: "L1-lead",
      workspace_root: WS,
    });
    const c = rt.opClaim(delegatee, { task_id: d.task_id, as_tag: "tagB", workspace_root: WS });
    assert.equal(c.ok, true);
    assert.equal(c.session_target_warning, undefined, "账级单零提示（向后兼容）");
    assert.equal(c.task.to_session, undefined);
  } finally {
    rt.close();
    fs.rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 });
  }
});

test("acc-75⑥ 分形纪律：to=<sid> 硬绑（P-s3-c2）不受 A 影响——异会话拒、同会话过", async () => {
  const { home, rt, delegator } = await setup();
  try {
    // 跨会话自派：委派席 own sess_BBBB（duty dtagB）→ to=sess_BBBB 反查命中自己（to-self 闸放行，
    // opSid=sess_DELE_A≠targetSid=sess_BBBB——P-s3-c2 跨会话委派自家池席正主形态）
    const d = rt.opDelegate(delegator, {
      to: "sess_DELE_B",
      intent: "sid 硬绑形态靶单（A 不串线锚）",
      review_tier: "L1-lead",
      workspace_root: WS,
      to_session: undefined,
    });
    // 硬闸拒：dtagA（sess_DELE_A）≠ to_sid sess_DELE_B
    assert.throws(
      () => rt.opClaim(delegator, { task_id: d.task_id, as_tag: "dtagA", workspace_root: WS }),
      (e: unknown) => e instanceof BusError && e.code === "CLAIM_SESSION_MISMATCH",
      "sid 形单异会话认领必须硬拒（A 不改 P-s3-c2 语义）",
    );
    // 同会话过：dtagB（sess_BBBB）＝to_sid 所指（sess_DELE_B）
    const c = rt.opClaim(delegator, { task_id: d.task_id, as_tag: "dtagB", workspace_root: WS });
    assert.equal(c.ok, true);
    assert.equal(c.task.to_sid, "sess_DELE_B");
    assert.equal(c.task.to_session, undefined, "sid 形单不写 to_session（软硬不串线）");
  } finally {
    rt.close();
    fs.rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 });
  }
});

test("acc-75⑦ 骨架可见：pending_for_session 只对目标 tag 出键（count 级不泄 task_id）", async () => {
  const { home, rt, delegator, delegatee } = await setup();
  try {
    const args = { review_tier: "L1-lead", workspace_root: WS } as const;
    rt.opDelegate(delegator, { to: delegatee.agent_id, intent: "定向 tagA 一", ...args, to_session: "tagA" });
    rt.opDelegate(delegator, { to: delegatee.agent_id, intent: "定向 tagA 二", ...args, to_session: "tagA" });
    rt.opDelegate(delegator, { to: delegatee.agent_id, intent: "定向 tagB 一", ...args, to_session: "tagB" });
    const asA = rt.opStatus(delegatee, { as_tag: "tagA", workspace_root: WS });
    assert.equal(asA.state_digest.pending_for_session, 2, "tagA 视角＝2 张定向本会话 pending");
    const asB = rt.opStatus(delegatee, { as_tag: "tagB", workspace_root: WS });
    assert.equal(asB.state_digest.pending_for_session, 1, "tagB 视角＝1 张");
    const noTag = rt.opStatus(delegatee, { workspace_root: WS });
    assert.equal(noTag.state_digest.pending_for_session, undefined, "无 as_tag 不判（宁缺毋错）");
  } finally {
    rt.close();
    fs.rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 });
  }
});

test("acc-75⑧ 宁缺毋错：未点卯的裸 tag 照收，认领提示带原值", async () => {
  const { home, rt, delegator, delegatee } = await setup();
  try {
    const d = rt.opDelegate(delegator, {
      to: delegatee.agent_id,
      intent: "裸 tag 定向靶单（目标会话尚未点卯）",
      review_tier: "L1-lead",
      workspace_root: WS,
      to_session: "dsh-2099",
    });
    const c = rt.opClaim(delegatee, { task_id: d.task_id, as_tag: "tagA", workspace_root: WS });
    assert.equal(c.ok, true, "委派不因 tag 未在册而拒（宁缺毋错）");
    assert.deepEqual(c.session_target_warning, { target_session: "dsh-2099", claimer_session: "tagA" });
  } finally {
    rt.close();
    fs.rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 });
  }
});

test("acc-75② 参数面：to_session 空串拒（非空串校验）", async () => {
  const { home, rt, delegator, delegatee } = await setup();
  try {
    assert.throws(
      () =>
        rt.opDelegate(delegator, {
          to: delegatee.agent_id,
          intent: "空 tag 靶单",
          review_tier: "L1-lead",
          workspace_root: WS,
          to_session: "",
        }),
      (e: unknown) => e instanceof BusError && e.code === "VALIDATION_ERROR",
      "空串 to_session 必拒",
    );
  } finally {
    rt.close();
    fs.rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 });
  }
});
