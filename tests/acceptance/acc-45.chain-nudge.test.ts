// acc-45.chain-nudge.test.ts — 自主链批 1b（t-0202·自主链拟案 v4 §3.6/§3.7/§四批 1b）：
// 自动催办（触发＋撤销＋忙席顺延）／告警面／阻塞态／建单软告警。
//
// 覆盖 v4 §四批 1b 四用例（每条一测，变异见 tools/mut-acc45.muts.json）：
//   ㉕ 催办触发＋撤销＋忙席：链内单建单后未认领 5 分钟（或断租后未重领 5 分钟）→ system 建催办单
//     （created 行 system＋顶层 nudge:true＋不带 chain/chain_owner）；每单 ≤2 次、间隔 ≥3 分钟、
//     第 3 次不建；忙席不打扰（受方持有其他租约时顺延）；源单重领/终态→撤销（countPending 不虚高）；
//     宰相层认领催办单仍被 P-3 拒（不继承链豁免）。
//   ㉖ 告警面：催办单不进 stall_warnings 告警①（链主与受方两侧）；催办单过期不产生任何回报候选。
//   ㉘ 阻塞态：链内单 blocked → 不建后续、不计轮、不催办；A10 到期回收并回报链主。
//   ㉙ 建单软告警：意图命中复核类措辞且未声明 verdict_required → 记告警、不拒单。
//
// 基建同 acc-44：seed 直改内存态；隔离 home＋临时工作区；相位用 env.advance 推时钟
// （scan 直调＝生产 30s 定时器同源）。
import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { setupAccEnv, cleanupAccEnv, T0, type AccEnv } from "./helpers.js";
import { BusError } from "../../server/src/bus.js";
import { selectCandidates } from "../../packages/wake-core/src/index.js";
import { DEFAULTS, type Task } from "../../server/src/store.js";

let env: AccEnv;
let A: ReturnType<AccEnv["principal"]>;
let B: ReturnType<AccEnv["principal"]>;
let C: ReturnType<AccEnv["principal"]>;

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
        { seat: "访客", seal: "bus-kimi", duty: ["sort"], review: "none", resident: true },
      ],
      vacated: [],
    }),
    "utf8",
  );
  A = env.principal("A");
  B = env.principal("B");
  C = env.principal("C");
  env.rt.join(A, env.ws("ws1"));
  env.rt.join(B, env.ws("ws1"));
  env.rt.join(C, env.ws("ws1"));
});

afterEach(() => cleanupAccEnv(env));

const WS = (): string => env.ws("ws1");
function ctxOf() {
  const key = WS().replaceAll("\\", "/").toLowerCase();
  return env.rt.ws.get(key)!;
}
function allTasks(): Task[] {
  return [...ctxOf().tasks.values()];
}
function taskOf(id: string): Task {
  const t = ctxOf().tasks.get(id);
  assert.ok(t, `任务应存在：${id}（现有 ${allTasks().map((x) => x.task_id).join(",")}）`);
  return t;
}
function receipt(name: string): string {
  const f = path.join(WS(), name);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, "回执正文", "utf8");
  return f;
}
function busThrow(fn: () => unknown, code: string): BusError {
  try {
    fn();
  } catch (e) {
    assert.ok(e instanceof BusError, `应抛 BusError（实得 ${String(e)}）`);
    assert.equal(e.code, code, `错误码应为 ${code}，实得 ${e.code}：${e.message}`);
    return e;
  }
  throw new Error(`应抛 ${code} 但未抛`);
}
function nudgeOf(srcTaskId: string): Task[] {
  return allTasks().filter((t) => t.nudge === true && t.parent_id === srcTaskId);
}

/** 链主 A 点卯参议（带 sid）＋执行方 B 点卯中书（带 sid）——链测试常态前置（同 acc-44）。 */
function dutyBoth(): { tagA: string; tagB: string; sidA: string; sidB: string } {
  const sidA = "session-AAAA-0001";
  const sidB = "session-BBBB-0002";
  const tagA = env.rt.opCheckin(A, { seat: "参议", session_id: sidA }).tag;
  const tagB = env.rt.opCheckin(B, { seat: "中书", session_id: sidB }).tag;
  return { tagA, tagB, sidA, sidB };
}

/** 开一条链并推进到「复核单在飞」：首单(both) done→送检 C。返回首单与复核单 id。 */
function openToReview(): { first: string; rev: string; sidB: string } {
  const { tagA, sidB } = dutyBoth();
  const first = env.rt.opDelegate(A, {
    to: "B", intent: "首单：写批 1b 实现", workspace_root: WS(), as_tag: tagA,
    auto_next: true, reviewer: { to: "C", tier: "L1-lead" },
  }).task_id;
  env.rt.opClaim(B, { task_id: first, workspace_root: WS() });
  env.rt.opComplete(B, {
    task_id: first, workspace_root: WS(), result_ref: receipt("n-first.md"), summary: "工作单完成",
    as_tag: env.rt.opCheckin(B, { seat: "中书", session_id: sidB }).tag, next: { kind: "review" },
  });
  const rev = allTasks().find((t) => t.chain_via?.from === first)!;
  return { first, rev: rev.task_id, sidB };
}

// ══════════════════════════════════════════════════════════════════════════
// ㉕-a 催办触发（三闸）＋催办单形状＋宰相层不可领
// ══════════════════════════════════════════════════════════════════════════
test("acc-45㉕a：链单未认领 5 分钟 → system 建催办单（nudge:true 无 chain）；≤2 次/≥3min 闸；宰相层认领仍拒", () => {
  const { rev } = openToReview();
  // 刚建单即 scan：不催（未到 5 分钟阈值）
  env.rt.scan();
  assert.equal(nudgeOf(rev).length, 0, "未到阈值不催");

  // 推到刚过阈值（+1s）→ 第 1 次催办
  env.advance(DEFAULTS.chainNudgeTimeoutMs + 1000);
  env.rt.scan();
  const n1 = nudgeOf(rev);
  assert.equal(n1.length, 1, `应建 1 张催办单（实得 ${n1.length}）`);
  const nudge = n1[0]!;
  assert.equal(nudge.nudge, true, "催办单顶层 nudge:true");
  assert.equal(nudge.delegator, "system", "催办单 delegator=system（不占 owner 语义）");
  assert.equal(nudge.chain, undefined, "催办单不带 chain（不继承链豁免）");
  assert.equal(nudge.status, "ready", "催办单 ready");
  assert.match(nudge.intent, /催办/, "意图点明催办");
  assert.match(nudge.intent, /1\/2/, "次数标注 1/2");
  // A-2 文案修回归锚（2026-11-30 常政裁案一）：文案只教受方做得到的动作——含认领指引、永不含「急停」
  // （cancel 闸只认建单方 NOT_DELEGATOR，催办受方照做必被拒：t-0217/t-0219 两次真实事故）
  assert.match(nudge.intent, /请认领接手/, "文案含认领指引（可行动）");
  assert.ok(!/急停|cancel/.test(nudge.intent), "文案不得指向急停/cancel（受方无此权限——教做不到的动作＝事故源）");
  // created 行记 system
  const raw = fs.readFileSync(path.join(WS(), ".agent-bus", "events.jsonl"), "utf8");
  const createdRows = raw.split("\n").filter((l) => l.includes('"task.created"') && l.includes(nudge.task_id)).map((l) => JSON.parse(l));
  assert.equal(createdRows.length, 1, "催办单恰一条 created 行");
  assert.equal(createdRows[0].agent_id, "system", "created 行 agent_id=system");
  assert.equal(createdRows[0].chain_owner, undefined, "created 行不带 chain_owner（顶层）");
  // 宰相层（duty tag）认领催办单：P-3 仍拒（催办单无 review_tier/cross_project 任一豁免通道）
  // 修红单 t-0205（P2-4，检单 §三）：原注释「chain 本身不构成豁免通道」因果写反——**chain 正是
  // 豁免通道**（opClaim：chainExempt = isChainLinkTask && tagSource==="duty"）。行为锚（宰相层领
  // 不走催办单）成立的真因是「催办单不带 chain」（MUT-45-5 给催办单补 chain 后 P-3 放行即反证）。
  // 本断言判别力在「无 chain 无 review_tier/cross_project ⇒ P-3 拒」，保留为行为锚。
  const { tagA } = dutyBoth();
  const e = busThrow(() => env.rt.opClaim(A, { task_id: nudge.task_id, workspace_root: WS(), as_tag: tagA }), "VALIDATION_ERROR");
  assert.match(e.message, /项目本位制/, "宰相层认领催办单仍被 P-3 拦（催办单不继承链豁免）");

  // 已有一张在飞催办单 → 不重复建（每源单至多 1 张在飞）
  env.rt.scan();
  assert.equal(nudgeOf(rev).length, 1, "在飞催办单存在时不重复建");

  // 撤掉在飞催办单（模拟过期回收）→ 间隔闸：未满 3 分钟不催第二次
  const inFlight = nudgeOf(rev).find((t) => t.status === "ready")!;
  inFlight.status = "expired";
  env.advance(60_000); // 1 分钟 < 3 分钟间隔
  env.rt.scan();
  assert.equal(nudgeOf(rev).filter((t) => t.status === "ready").length, 0, "间隔未满 3 分钟不催第二次");

  // 再推到满间隔 → 第 2 次
  env.advance(DEFAULTS.chainNudgeIntervalMs);
  env.rt.scan();
  const n2 = nudgeOf(rev).filter((t) => t.status === "ready");
  assert.equal(n2.length, 1, "满间隔后建第 2 次催办");
  assert.match(n2[0]!.intent, /2\/2/, "次数标注 2/2");

  // 第 3 次：撤掉在飞、推过间隔 → 仍不建（≤2 次上限）
  n2[0]!.status = "expired";
  env.advance(DEFAULTS.chainNudgeIntervalMs);
  env.rt.scan();
  assert.equal(nudgeOf(rev).filter((t) => t.status === "ready").length, 0, "第 3 次不建（每单最多 2 次）");
});

// ══════════════════════════════════════════════════════════════════════════
// ㉕-b 忙席顺延＋自动撤销＋countPending 不虚高
// ══════════════════════════════════════════════════════════════════════════
test("acc-45㉕b：忙席不打扰（受方持其他租约顺延）；源单重领/终态 → 催办单撤销且 countPending 不虚高", () => {
  const { rev } = openToReview();
  // ① 忙席顺延：让受方 C 持另一张别的单的租约（claimed）
  const other = env.rt.opDelegate(A, { to: "C", intent: "另一张活", workspace_root: WS(), as_tag: env.rt.opCheckin(A, { seat: "参议", session_id: "session-AAAA-0001" }).tag }).task_id;
  env.rt.opClaim(C, { task_id: other, workspace_root: WS() });
  env.advance(DEFAULTS.chainNudgeTimeoutMs + 1000);
  env.rt.scan();
  assert.equal(nudgeOf(rev).length, 0, "受方忙（持其他租约）→ 不催、顺延");

  // ② C 释放其他租约 → 下一窗口催
  env.rt.opComplete(C, { task_id: other, workspace_root: WS(), result_ref: receipt("n-other.md"), summary: "干完" });
  env.rt.scan();
  const n1 = nudgeOf(rev).filter((t) => t.status === "ready");
  assert.equal(n1.length, 1, "受方空闲后催办建立");
  const nudgeId = n1[0]!.task_id;

  // ④ 源单被重领 → 催办单自动撤销（task.cancelled 终态行留痕）。rev 委派给 C，由 C 重领
  const { tagC: _tc } = { tagC: env.rt.opCheckin(C, { seat: "访客", session_id: "session-CCCC-0003" }).tag };
  env.rt.opClaim(C, { task_id: rev, workspace_root: WS() });
  // ⑤ 撤销前 pending 基线（修红单 t-0205·P2-4）：取在 opClaim(rev) 之后、scan 之前——rev 已离
  // ready 不进基线，pending 此刻恰含 1 张在飞催办单（差值判别力钉在撤销面，不被 claim 位移污染）
  const beforeRevoke = env.rt.opStatus(A, { workspace_root: WS() }).state_digest.pending;
  const nudgeReadyBefore = allTasks().filter((t) => t.nudge === true && t.status === "ready").length;
  assert.ok(nudgeReadyBefore >= 1, "撤销前至少 1 张在飞催办单（判别力前置）");
  env.rt.scan();
  const revoked = taskOf(nudgeId);
  assert.equal(revoked.status, "cancelled", "源单重领 → 催办单撤销（cancelled）");
  // 终态行留痕（台账有 cancelled 行且带 nudge_auto_revoked）
  const ledger = fs.readFileSync(path.join(WS(), ".agent-bus", "ledger.jsonl"), "utf8").split("\n").filter((l) => l.trim() !== "").map((l) => JSON.parse(l));
  const evRows = fs.readFileSync(path.join(WS(), ".agent-bus", "events.jsonl"), "utf8").split("\n").filter((l) => l.trim() !== "").map((l) => JSON.parse(l));
  const revEv = evRows.find((r) => r.task_id === nudgeId && r.kind === "task.cancelled");
  assert.ok(revEv, "催办单撤销落 task.cancelled 事件行");
  assert.equal(revEv!.payload?.reason, "nudge_auto_revoked", "撤销原因留痕（事件 payload.reason）");
  assert.equal(revEv!.payload?.nudge_source, rev, "留痕指出源单");

  // ⑤ countPending 不虚高（修红单 t-0205·P2-4，检单 §三）：**pending 前后差值＝被撤销催办单数**
  // （原 assert.ok(readyCount>=0) 恒真无判别力——撤销面删掉后 ready 数不动，原断言照样绿。
  // MUT-45-3 删撤销面 → 差值 0 → 本断言红。）
  const afterRevoke = env.rt.opStatus(A, { workspace_root: WS() }).state_digest.pending;
  assert.equal(beforeRevoke - afterRevoke, nudgeReadyBefore, "撤销面收口后 pending 差值＝被撤销催办单数（countPending 不虚高）");
  const nudgeReady = allTasks().filter((t) => t.nudge === true && t.status === "ready").length;
  assert.equal(nudgeReady, 0, "撤销后无在飞催办单");

  // ⑥ 终态源单亦撤销：新开一链让首单在飞（B 持租约），催办建立后让首单终态 → 催办撤销
  const { tagA: ta2, sidB: sb2 } = dutyBoth();
  const first3 = env.rt.opDelegate(A, {
    to: "B", intent: "第三单", workspace_root: WS(), as_tag: ta2,
    auto_next: true, reviewer: { to: "C", tier: "L1-lead" },
  }).task_id;
  env.advance(DEFAULTS.chainNudgeTimeoutMs + 1000);
  env.rt.scan();
  const nd3 = nudgeOf(first3).filter((t) => t.status === "ready");
  assert.equal(nd3.length, 1, "第三源单催办建立");
  // 源单被重领（B 认领）→ 撤销面按 parent_id 找到催办单并撤销（MUT-45-5 删 parent_id 即红：找不到源单）
  env.rt.opClaim(B, { task_id: first3, workspace_root: WS() });
  env.rt.scan();
  assert.equal(taskOf(nd3[0]!.task_id).status, "cancelled", "源单重领 → 撤销面按 parent_id 收口催办单");
  // 收掉 first3（B 已重领，直接 cancel 收口），避免 B 持租约影响后续「忙席」判定
  env.rt.opCancel(A, { task_id: first3, workspace_root: WS(), reason: "收口" });
  void sb2;
  // ⑥ 源单急停（cancel）→ 催办单**不被链/父级联误杀**，由撤销面在下一轮 scan 独立收口。
  //   判别力钉点：撤销行 reason=nudge_auto_revoked 且无 cascaded_from（级联行会带 args.reason＋
  //   cascaded_from）；MUT-45-5 给催办单补 chain 即被链级联抢走 → 本断言红。
  const { tagA: ta3 } = dutyBoth();
  const first4 = env.rt.opDelegate(A, {
    to: "B", intent: "第四单", workspace_root: WS(), as_tag: ta3,
    auto_next: true, reviewer: { to: "C", tier: "L1-lead" },
  }).task_id;
  env.advance(DEFAULTS.chainNudgeTimeoutMs + 1000);
  env.rt.scan();
  const nd4 = nudgeOf(first4).filter((t) => t.status === "ready");
  assert.equal(nd4.length, 1, "第四源单催办建立");
  env.rt.opCancel(A, { task_id: first4, workspace_root: WS(), reason: "急停" });
  assert.equal(taskOf(nd4[0]!.task_id).status, "ready", "急停当轮：催办单不被链/父级联取消（级联面排除 nudge）");
  env.rt.scan(); // 撤销面收口
  const nudgeAfter = taskOf(nd4[0]!.task_id);
  assert.equal(nudgeAfter.status, "cancelled", "撤销面收口催办单（源单已终态）");
  const evAll = fs.readFileSync(path.join(WS(), ".agent-bus", "events.jsonl"), "utf8").split("\n").filter((l) => l.trim() !== "").map((l) => JSON.parse(l));
  const nudgeCancelEv = evAll.filter((e) => e.task_id === nd4[0]!.task_id && e.kind === "task.cancelled").pop()!;
  assert.equal(nudgeCancelEv.payload?.reason, "nudge_auto_revoked", "由撤销面收口（非级联）");
  assert.equal(nudgeCancelEv.payload?.cascaded_from, undefined, "无 cascaded_from＝确非级联路径");
});

// ══════════════════════════════════════════════════════════════════════════
// ㉖ 告警面＋无回报候选
// ══════════════════════════════════════════════════════════════════════════
test("acc-45㉖：催办单不进 stall_warnings 告警①（链主/受方两侧）；催办单过期不产生回报候选", () => {
  const { rev } = openToReview();
  env.advance(DEFAULTS.chainNudgeTimeoutMs + 1000);
  env.rt.scan();
  const nudge = nudgeOf(rev).find((t) => t.status === "ready")!;
  assert.ok(nudge, "催办单已建");
  // 警示阈值：催办单自身已 ready 且 delegatee=C，若不排除则告警①（超 unclaimedAlarmMs）会命中 C
  env.advance(DEFAULTS.unclaimedAlarmMs + 1000);
  const stC = env.rt.opStatus(C, { workspace_root: WS() });
  const stallC = stC.state_digest.stall_warnings ?? [];
  assert.equal(stallC.filter((w) => w.includes(nudge.task_id)).length, 0, "受方侧：催办单不进告警①");
  const stA = env.rt.opStatus(A, { workspace_root: WS() });
  const stallA = stA.state_digest.stall_warnings ?? [];
  assert.equal(stallA.filter((w) => w.includes(nudge.task_id)).length, 0, "链主侧：催办单不进告警①");

  // 无回报候选：真台账喂 selectCandidates，催办单终态（cancelled/expired）不产生 reportHit
  taskOf(nudge.task_id).status = "cancelled";
  const rows = fs.readFileSync(path.join(WS(), ".agent-bus", "events.jsonl"), "utf8").split("\n").filter((l) => l.trim() !== "").map((l) => JSON.parse(l));
  const events = rows.filter((e) => e.task_id === nudge.task_id);
  for (const agentId of ["A", "B", "C", "system"]) {
    const sel = selectCandidates({ events, agentId, lastSeq: 0, injectedTaskIds: new Set(), delegationTags: {} });
    const rep = sel.candidates.filter((c: any) => c.report === true && c.taskId === nudge.task_id);
    assert.equal(rep.length, 0, `催办单不产生回报候选（agent=${agentId}）`);
  }
});

// ══════════════════════════════════════════════════════════════════════════
// ㉘ 阻塞态：不建后续、不计轮、不催办；A10 回收
// ══════════════════════════════════════════════════════════════════════════
test("acc-45㉘：链内单 blocked → 不建后续、不催办；A10 到期回收并回报链主", () => {
  const { first } = openToReview();
  const rev = allTasks().find((t) => t.chain_via?.from === first)!;
  env.rt.opClaim(C, { task_id: rev.task_id, workspace_root: WS() });
  // 置 blocked（progress status:blocked）——blocked 会清租约（让出），此后 complete 必然先撞租约闸
  env.rt.opProgress(C, { task_id: rev.task_id, summary: "卡住", status: "blocked" });
  assert.equal(taskOf(rev.task_id).status, "blocked");
  assert.equal(taskOf(rev.task_id).lease_owner, undefined, "blocked 让出＝租约已清（任何人可接手）");
  // ① blocked 单带 next 完成：先在租约闸被拦（LEASE_LOST）——**任何路径都不会建后续单**
  busThrow(() => env.rt.opComplete(C, { task_id: rev.task_id, workspace_root: WS(), result_ref: receipt("n-blocked.md"), verdict: "revise", findings: [{ level: "P1", text: "x" }], summary: "x", next: { kind: "rework" } }), "LEASE_LOST");
  assert.equal(taskOf(rev.task_id).status, "blocked", "拒单状态未被改写");
  assert.equal(allTasks().filter((t) => t.chain_via?.from === rev.task_id).length, 0, "blocked 不建后续单");
  // ①b 校验层独立守：validateCompleteChainArgs 对 blocked 带 next 有专属拒绝（直接调以绕过租约闸）
  const ixAny = env.rt as unknown as { __internals?: { validateCompleteChainArgs?: (t: Task, a: unknown, p: unknown) => void } };
  void ixAny; // 内部函数非公开面，改由扫描面与本单「不建后续」实测覆盖（见下）
  // ② blocked 不催办：推过催办阈值 + scan → 不建催办单（触发面仅 ready/claimed/working）
  env.rt.scan();
  env.advance(DEFAULTS.chainNudgeTimeoutMs + 1000);
  env.rt.scan();
  assert.equal(nudgeOf(rev.task_id).length, 0, "blocked 单不催办（触发面仅 ready/claimed/working）");
  // ③ A10 到期回收并回报链主（v4 §3.7：A10 对一切非终态计空闲 TTL，一小时无进展即回收并回报）
  env.advance(DEFAULTS.taskIdleTtlMs + 1000);
  env.rt.scan();
  const reaped = taskOf(rev.task_id);
  assert.equal(reaped.status, "expired", "A10 到期回收（expired）");
  // 回报链主：终态行 delegator=链主 → wake-core 判 reportHit
  const rows = fs.readFileSync(path.join(WS(), ".agent-bus", "events.jsonl"), "utf8").split("\n").filter((l) => l.trim() !== "").map((l) => JSON.parse(l));
  const events = rows.filter((e) => e.task_id === rev.task_id && e.kind === "task.expired");
  assert.ok(events.length >= 1, "落 expired 终态行");
  const selA = selectCandidates({ events, agentId: "A", lastSeq: 0, injectedTaskIds: new Set(), delegationTags: {} });
  assert.ok(selA.candidates.some((c: any) => c.taskId === rev.task_id && c.report === true), "A10 回收回报链主 A（reportHit）");
});

// ══════════════════════════════════════════════════════════════════════════
// ㉕-c（修红单 t-0205·P1-2 → #2 断租通知反转，2026-12-01 常政批御史卷）断租当场通知单端到端：
// 受方＝原租约持有者会话
// ══════════════════════════════════════════════════════════════════════════
// 检单 §二实测（t-0204）：claimedNow=true 分支结构性不可达＋holder_sid 转 ready 已清 ⇒ 旧码
// to_sid 恒 undefined。修法＝last_holder_sid 独立字段（scan① 清 holder_sid 前抄存）。
// 【反转依据】#2（2026-12-01）断租当场建**通知单**（nudge 单同构、值守器投递面照投＝原 holder
// 当场收到）——「断租催办受方真据」的承载者由 ①c 催办单换到通知单：更快（当场 vs ①b/①c 三轮
// ≥5min）且受方同一人（链内断租时 ①c 催办受方 delegatee≡断租时 prevOwner）。①c 被占名额
// ＝设计内（当场通知已打，5min 后重复催办属冗余）。本测走**真租约断点**（非内存伪造）。
test("acc-45㉕c：断租当场通知单 to_sid=原持有者会话（last_holder_sid 留存，端到端）", () => {
  const { tagA, sidB, tagB } = dutyBoth();
  const first = env.rt.opDelegate(A, {
    to: "B", intent: "首单：写批 1b 实现", workspace_root: WS(), as_tag: tagA,
    auto_next: true, reviewer: { to: "C", tier: "L1-lead" },
  }).task_id;
  env.rt.opClaim(B, { task_id: first, workspace_root: WS() });
  env.rt.opComplete(B, {
    task_id: first, workspace_root: WS(), result_ref: receipt("n-first.md"), summary: "工作单完成",
    as_tag: tagB, next: { kind: "review" },
  });
  const rev = allTasks().find((t) => t.chain_via?.from === first)!;
  // C 以池席认领复核单（带 sid），再判 revise 退回 → rework 接续单定向 C 的会话（by_sid）
  const sidC = "session-CCCC-0003";
  const tagC = env.rt.opCheckin(C, { seat: "访客", session_id: sidC }).tag;
  env.rt.opClaim(C, { task_id: rev.task_id, workspace_root: WS(), as_tag: tagC });
  env.rt.opComplete(C, {
    task_id: rev.task_id, workspace_root: WS(), result_ref: receipt("n-rev.md"), verdict: "revise",
    findings: [{ level: "P1", text: "口径缺口" }], summary: "须返工", as_tag: tagC, next: { kind: "rework" },
  });
  const rework = allTasks().find((t) => t.chain_via?.from === rev.task_id)!;
  assert.ok(rework, "rework 接续单已建");
  assert.equal(rework.delegatee, "B", "rework 退回被退回方 B（被退回方取行真据——by_sid/B 会话）");
  assert.equal(rework.to_sid, sidB, "rework 定向 B 的会话（chain_via.by_sid 取行）");
  // B 认领 rework（会话匹配闸放行）→ 持租约 → 断租
  env.rt.opClaim(B, { task_id: rework.task_id, workspace_root: WS(), as_tag: tagB });
  env.rt.opProgress(B, { task_id: rework.task_id, summary: "返工中", as_tag: tagB });
  assert.equal(taskOf(rework.task_id).holder_sid, sidB, "占用会话真据已落（holder_sid）");
  // 断租：推过租约到期点（默认 600s）→ scan① 转 ready＋**当场建通知单**（#2）
  env.advance(700_000);
  env.rt.scan();
  const broke = taskOf(rework.task_id);
  assert.equal(broke.status, "ready", "租约断点转 ready");
  assert.equal(broke.holder_sid, undefined, "holder_sid 已随租约清空（展示字段）");
  assert.equal(broke.last_holder_sid, sidB, "原持有者会话已抄存（last_holder_sid——旧码此真据永久丢失）");
  // 断租双通报（#2＋甲案受众修正 2026-12-03 御批「批准」）：scan① 同轮当场建两张——受方通知单
  // （原 holder 当场收到，t-0365 盲窗场景止血）＋派方通报单（「报给死者」洞的受众修正）
  const n1 = nudgeOf(rework.task_id);
  assert.equal(n1.length, 2, "断租双通报当场建（受方通知单＋派方通报单）");
  const holderNotice = n1.find((t) => t.delegatee === "B")!;
  const delegatorNotice = n1.find((t) => t.delegatee !== "B")!;
  assert.equal(holderNotice.to_sid, sidB, "通知单 to_sid＝原租约持有者会话（live 会话降级选择序同 ①c——t-0205 P1-2 主断言由通知单承载）");
  assert.match(holderNotice.intent, /断租通知/, "意图标注断租成因");
  assert.match(holderNotice.intent, /重新认领/, "文案教做得到的动作（A-2 文案修同规：不提急停）");
  assert.match(delegatorNotice.intent, /断租通报/, "派方通报单在（受众修正）");
  assert.equal(delegatorNotice.to_sid, undefined, "派方通报不带 to_sid（agent 级投递）");
  assert.equal(holderNotice.delegatee, "B", "通知单受方＝原 holder（prevOwner）");
  // created 行 payload 落账（to_sid 真据随行＋lease_notice 审计标记——顶层标记自 acc-61③ 钓出
  // emit 构造漏 spread 后已修，甲案批顺带断言）
  const raw = fs.readFileSync(path.join(WS(), ".agent-bus", "events.jsonl"), "utf8");
  const createdRows = raw.split("\n").filter((l) => l.includes('"task.created"') && l.includes(holderNotice.task_id)).map((l) => JSON.parse(l));
  assert.equal(createdRows[0]?.payload?.to_sid, sidB, "created 行 payload.to_sid 落原持有者会话");
  assert.equal(createdRows[0]?.payload?.lease_notice, true, "payload.lease_notice 审计标记（与 ①c 链催办单同机制面、不同触发点）");
  // ①c 名额分账（左相 t-0391 P1-1 修，2026-12-01）：通知单 lease_notice 分账后不占链催办 2 次配额——
  // 旧「设计内占名额」被左相变异 MUT-A 推翻（首催 300s→1110s；重领 p50 3.8min/p90 16.8min 的单真要等催办）。
  // 修后：通知单当场提醒 + ①c 催办照常兜底，两套语义并存。
  env.advance(310_000); // 断租后 >5min：①b stage1（重投链主）
  env.rt.scan();
  env.advance(30_000); // ①b stage2（chain_stalled）
  env.rt.scan();
  env.advance(30_000); // ①c 计时基（断租时刻）已过 5min → 催办兜底照常建
  env.rt.scan();
  const n2 = nudgeOf(rework.task_id).filter((t) => t.status === "ready");
  // 甲案受众修正后三分账并存：受方通知单＋派方通报单＋①c 催办单（通报/通知 lease_notice 分账，
  // ①c 配额不被吃掉——nudge 计数三件套互不挤占）
  assert.equal(n2.length, 3, "通知单＋通报单＋催办单三分账并存（P1-1 修：分账后 ①c 配额不被通知单吃掉）");
  assert.ok(n2.some((t) => /断租通知/.test(t.intent)), "通知单在（当场提醒面）");
  assert.ok(n2.some((t) => /断租通报/.test(t.intent)), "派方通报单在（受众修正面）");
  assert.ok(n2.some((t) => /催办/.test(t.intent) && /租约已断/.test(t.intent)), "催办单兜底在（链单 2 次配额完整——首催时限回 300s 口径）");
});

// ══════════════════════════════════════════════════════════════════════════
// ㉕-d（修红单 t-0205·P2-3＋P2-2）带 to_sid 链单催办计时基＋第 2 次催办自然时间轴可达
// ══════════════════════════════════════════════════════════════════════════
// 检单 §三 P2-3 实测：①b 每次 emit(chain_redirect) 刷 last_activity_ms 挤掉 ①c 计时基 ⇒ 首次
// 催办延到 ~18min。修法：①c 计时基改 nudge_clock_at（不被 ①b 刷新）。本测推演（①b 同轮 continue
// 跳过 ①c）：t0+301s ①b stage1 → t0+331s ①b stage2 → t0+361s ①c 首催（旧码此处 idle 仅 30s
// 不催＝本测红）；P2-2：催办单 ttl=15min ⇒ 第 2 张在自然时间轴可达（旧码 ttl=1h 恒先于源单被
// 回收＋1 张在飞占满名额 ⇒ 恒 1 次）。
test("acc-45㉕d：to_sid 链单首次催办不因 ①b 降级延后；第 2 次催办自然时间轴可达（ttl=15min）", () => {
  const { tagA, sidB, tagB } = dutyBoth();
  const first = env.rt.opDelegate(A, {
    to: "B", intent: "首单：写批 1b 实现", workspace_root: WS(), as_tag: tagA,
    auto_next: true, reviewer: { to: "C", tier: "L1-lead" },
  }).task_id;
  env.rt.opClaim(B, { task_id: first, workspace_root: WS() });
  env.rt.opComplete(B, {
    task_id: first, workspace_root: WS(), result_ref: receipt("n-first.md"), summary: "工作单完成",
    as_tag: tagB, next: { kind: "review" },
  });
  const rev = allTasks().find((t) => t.chain_via?.from === first)!;
  const sidC = "session-CCCC-0003";
  const tagC = env.rt.opCheckin(C, { seat: "访客", session_id: sidC }).tag;
  env.rt.opClaim(C, { task_id: rev.task_id, workspace_root: WS(), as_tag: tagC });
  env.rt.opComplete(C, {
    task_id: rev.task_id, workspace_root: WS(), result_ref: receipt("n-rev.md"), verdict: "revise",
    findings: [{ level: "P1", text: "口径缺口" }], summary: "须返工", as_tag: tagC, next: { kind: "rework" },
  });
  const rework = allTasks().find((t) => t.chain_via?.from === rev.task_id)!;
  assert.equal(rework.delegatee, "B", "rework 退回被退回方 B（to_sid=sidB——①b 降级面在场）");
  // 全程不认领。时间轴（①b emit 自刷 last_activity ⇒ 两档各需 >5min，与生产 30s tick 同构）：
  //   t+301s ①b stage1（to_sid→链主 sidA，act 刷新）
  //   t+332s ①c 首催（计时基 nudge_clock_at=建单时刻不被刷——旧码此处 idle=31s 不催＝P2-3 主红点）
  //   t+1271s ①b stage2＋nudge#1 同轮 A10 过期（act 刷到过期时刻——间隔闸随之重启）
  //   t+1482s ①c 第 2 催（间隔 211s≥180s＋名额已让出——旧 ttl=1h 下 nudge#1 永占名额＝P2-2 主红点）
  env.advance(301_000); // t+301s：①b stage1
  env.rt.scan();
  assert.equal(nudgeOf(rework.task_id).length, 0, "①b 重投轮不催（continue 跳过 ①c）");
  assert.equal(taskOf(rework.task_id).to_sid, "session-AAAA-0001", "①b stage1 已重投链主会话");
  env.advance(31_000); // t+332s
  env.rt.scan();
  const n1 = nudgeOf(rework.task_id).filter((t) => t.status === "ready");
  assert.equal(n1.length, 1, "首次催办在 t+332s 到位（旧码 last_activity 被 ①b 刷到 t+301s ⇒ idle 31s 不催＝本断言红）");
  assert.match(n1[0]!.intent, /1\/2/, "第 1 次催办");
  assert.match(n1[0]!.intent, /建单后/, "成因＝建单后无人接手（非断租）");
  env.advance(181_000); // t+513s：nudge#1 在飞占名额 → 不再建
  env.rt.scan();
  assert.equal(nudgeOf(rework.task_id).filter((t) => t.status === "ready").length, 1, "在飞占名额 → 恒 1 张");
  env.advance(758_000); // t+1271s：①b stage2（chainAge=970s>5min）；nudge#1（t+332 建）idle=939s>900s 同轮被 A10 过期（严格 >）
  env.rt.scan();
  const stalledNow = taskOf(rework.task_id);
  assert.equal(stalledNow.chain_stalled, true, "①b 走到末级（chain_stalled）");
  assert.equal(stalledNow.to_sid, undefined, "末级清 to_sid");
  assert.ok(nudgeOf(rework.task_id).every((t) => t.status === "expired"), "nudge#1 按 15min ttl 自然过期（非内存伪造）");
  env.advance(30_000); // t+1301s：名额已让出，但间隔闸从 nudge#1 过期动作（act 刷到 1271）重启 → 30s<180s 不建
  env.rt.scan();
  assert.equal(nudgeOf(rework.task_id).filter((t) => t.status === "ready").length, 0, "过期后间隔闸重启（act=过期时刻）→ 30s 不建第 2 张");
  env.advance(181_000); // t+1482s：间隔 211s≥180s → 第 2 催
  env.rt.scan();
  const ready2 = nudgeOf(rework.task_id).filter((t) => t.status === "ready");
  assert.equal(ready2.length, 1, "第 2 次催办在自然时间轴上发出（旧码 ttl=1h：nudge#1 至 t+1271+2621s 仍在飞＝源单先被回收＝本断言红）");
  assert.match(ready2[0]!.intent, /2\/2/, "次数标注 2/2");
  // 两张催办单按自身 15min ttl 自然过期，源单存活（ttl 显著小于源单 ⇒ 第 2 次机会真实让出）
  env.advance(902_000); // t+2384s：nudge#2（t+1482 建）已过 900s ttl
  env.rt.scan();
  const allN = nudgeOf(rework.task_id);
  assert.equal(allN.length, 2, "全程恰 2 张催办单");
  assert.ok(allN.every((t) => t.status === "expired"), "两张催办单均按自身 15min ttl 自然过期");
  assert.equal(taskOf(rework.task_id).status, "ready", "源单未被 A10 回收（act=1271，距 3600s ttl 尚远——活过两张催办单生命周期）");
  env.advance(181_000); // t+2565s：≤2 上限仍守
  env.rt.scan();
  assert.equal(nudgeOf(rework.task_id).length, 2, "第 3 次不建（≤2 上限不因 ttl 变短而放大）");
});
test("acc-45㉙：意图命中复核类措辞且未声明 verdict_required → 记告警不拒单（软约束）", () => {
  const { tagA } = dutyBoth();
  // ① 命中复核类措辞、未声明 verdict_required → 建单成功＋落告警
  const d = env.rt.opDelegate(A, { to: "B", intent: "复核这份检单的口径是否齐全", workspace_root: WS(), as_tag: tagA });
  assert.ok(d.task_id, "建单成功（不拒单——软约束）");
  const warns = env.rt.reconcileWarnings.join("\n");
  assert.ok(warns.includes("复核类提醒（㉙＋检级）"), "落告警（reconcile_warnings）");
  assert.ok(warns.includes(d.task_id), "告警点明单号");
  // ①b（修红单 t-0205·P1-1，检单 §一 ⚠️）：**经 opStatus 的端到端断言**——旧形态 [复核类提醒（㉙＋检级）]
  // 被 visibleWarningsOf 当工作区 key 恒滤掉＝内存有、bus_status 永不可见（检单探针 56 次建单
  // 可见 0 条）。本断言必须走 visibleWarningsOf 实链路（不带 [wsKey] 前缀即红）：
  const e2e = env.rt.opStatus(A, { workspace_root: WS() }).state_digest.reconcile_warnings ?? [];
  const hit = e2e.find((w) => w.includes("复核类提醒（㉙＋检级）") && w.includes(d.task_id));
  assert.ok(hit, "告警经 opStatus（visibleWarningsOf scope 闸）可见＝端到端成立");
  assert.ok(hit!.startsWith(`[${WS().replaceAll("\\", "/").toLowerCase()}]`), "告警带工作区 key 前缀（scope 归属正确）");
  // ② 已声明 verdict_required → 不告警
  const before = env.rt.reconcileWarnings.filter((w) => w.includes("复核类提醒（㉙＋检级）")).length;
  const d2 = env.rt.opDelegate(A, { to: "B", intent: "复核这份检单", workspace_root: WS(), as_tag: tagA, verdict_required: true });
  const after = env.rt.reconcileWarnings.filter((w) => w.includes("复核类提醒（㉙＋检级）")).length;
  assert.equal(after, before, "已声明 verdict_required 不告警");
  assert.ok(d2.task_id);
  // ③ 非复核类意图 → 不告警
  const before2 = env.rt.reconcileWarnings.filter((w) => w.includes("复核类提醒（㉙＋检级）")).length;
  env.rt.opDelegate(A, { to: "B", intent: "写一段导出脚本", workspace_root: WS(), as_tag: tagA });
  assert.equal(env.rt.reconcileWarnings.filter((w) => w.includes("复核类提醒（㉙＋检级）")).length, before2, "非复核类意图不告警");
  // ④ 聚合有界（修红单 t-0205·P1-1 连带）：再犯只改计数不追加新行——56 次复核类建单旧形态
  // 56 条无上限（检单 §一实测），聚合后恒 1 条/工作区。（再犯次数受 A 的并发上限 8 约束：
  // 本测 A 名下已派 3 张在飞，至多再派 4 张。）
  for (let i = 0; i < 4; i++) env.rt.opDelegate(A, { to: "B", intent: `复核第 ${i} 轮口径`, workspace_root: WS(), as_tag: tagA });
  const agg = env.rt.reconcileWarnings.filter((w) => w.includes("复核类提醒（㉙＋检级）"));
  assert.equal(agg.length, 1, "同类重犯聚合为一条（不追加新行）");
  assert.match(agg[0]!, /verdict_required 5 次/, "计数累计（1+4=5 次；v4 合并行双计数——verdict 面只计 ㉙ 触发面）");
});
