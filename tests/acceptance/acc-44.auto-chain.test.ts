// acc-44.auto-chain.test.ts — 自主链批 1（t-0200·自主链拟案 v4 §三设计＋§四验收 ⑦–㉔）：
// 接续代建／认领豁免／时限降级／急停级联／链单上限／总闸。
//
// 覆盖 v4 §四批 1 十八条（每条一测，变异见 tools/mut-acc44.muts.json）：
//   ⑦ 工作单完成带送检——复核单建立、受方/档位/chain/chain_via 落盘、created 行 system、delegator 链主、
//     acceptance 原文进意图；⑧ 复核需修订带返工（两种形态各钉一条退回目标）；⑨ 返工单退回宰相层会话
//     认领放行＋chain_exempt；⑩ 反向锚（非链内普通单宰相层仍拒）；⑪ 豁免只认目标会话＋无 sid 分支；
//   ⑫ 复核准/驳＝无接续单；⑬ 末检 round 已满 revise 不建单且缺 next 合法；⑭ 拒单矩阵·链面三行；
//   ⑮ next 越权三面；⑯ 回报到链主（真台账喂 wake-core selectCandidates）；⑰ 受方被叫醒（system 行
//     过 zcode/kimi 两侧门控）；⑱ 并发/深度/链单上限；⑲ 重复完成＋崩溃点只建一张；⑳ 链字段存活
//     （终态 stub／快照重载／载荷外置缺失后 delegator 仍取顶层 chain_owner）；㉑ 兼容（旧行逐字节）；
//   ㉒ 急停级联认链；㉓ 多链并行；㉔ 总闸 auto_chain:false。
//
// 基建纪律同 acc-14/15/43：seed 直改内存态（勿「写盘＋restart」）；隔离 home＋临时工作区；
// 相位用 env.advance 推时钟（scan 直调＝生产定时器同源）。
import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { setupAccEnv, cleanupAccEnv, T0, type AccEnv } from "./helpers.js";
import { BusError, type Runtime } from "../../server/src/bus.js";
import { selectCandidates, scanWithReports } from "../../packages/wake-core/src/index.js";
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
  // 名册 issued[]＋seats.json（acc-16/34 同款 seed——opCheckin 的 V0/V2 查盘上清单）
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

/** 链主 A 点卯参议（带 sid）＋复核方 B 点卯中书（带 sid）：链测试的常态前置。
 *  sid 是链单 to_sid/豁免/回报路由三类断言的比对锚，必须显式点进去。 */
function dutyBoth(): { tagA: string; tagB: string; sidA: string; sidB: string } {
  const sidA = "session-AAAA-0001";
  const sidB = "session-BBBB-0002";
  const tagA = env.rt.opCheckin(A, { seat: "参议", session_id: sidA }).tag;
  const tagB = env.rt.opCheckin(B, { seat: "中书", session_id: sidB }).tag;
  return { tagA, tagB, sidA, sidB };
}

/** 开一条链：工作单 → B 干活 → 送检给 C（reviewer）。返回首单 id 与 reviewer。 */
function openChain(opts: { acceptance?: string[] } = {}) {
  const { tagA } = dutyBoth();
  const d = env.rt.opDelegate(A, {
    to: "B",
    intent: "首单：写批 1 实现",
    workspace_root: WS(),
    as_tag: tagA,
    auto_next: true,
    reviewer: { to: "C", tier: "L1-lead" },
    ...(opts.acceptance !== undefined ? { acceptance: opts.acceptance } : {}),
  });
  return d.task_id;
}

// ══════════════════════════════════════════════════════════════════════════
// ⑦ 工作单完成带送检
// ══════════════════════════════════════════════════════════════════════════
test("acc-44⑦：工作单完成带 next:{kind:review}——复核单建立，受方/档位/chain/chain_via/acceptance 全落盘", () => {
  const acc = ["七条全绿", "变异逐条证红"];
  const first = openChain({ acceptance: acc });
  const tagA = env.rt.duty.duty.find((d) => d.agent_id === "A")!.tag;
  const t0 = taskOf(first);
  assert.ok(t0.chain, "首单落 chain（开链立即生效）");
  assert.equal(t0.chain!.root_id, first, "root_id＝首单自身");
  assert.equal(t0.chain!.reviewer_to, "C", "复核方＝链主声明的 reviewer.to");
  assert.equal(t0.chain!.reviewer_tier, "L1-lead", "档位随链落盘");
  assert.deepEqual(t0.chain!.acceptance, acc, "acceptance 原文进链配置");
  assert.equal(t0.chain!.owner_agent, "A", "链主 agent 记入链配置（接续单 delegator 取它）");

  env.rt.opClaim(B, { task_id: first, workspace_root: WS() });
  env.rt.opComplete(B, { task_id: first, workspace_root: WS(), result_ref: receipt("r7.md"), summary: "工作单完成", next: { kind: "review" } });

  const links = allTasks().filter((t) => t.chain !== undefined && t.chain_via?.from === first);
  assert.equal(links.length, 1, `应恰建 1 张复核单（实得 ${links.length}）`);
  const rev = links[0]!;
  assert.equal(rev.delegatee, "C", "受方＝链主声明的 reviewer");
  assert.equal(rev.delegator, "A", "delegator 是链主（不是 system、不是完成方）");
  assert.equal(rev.chain!.root_id, first, "接续单继承 root_id");
  assert.equal(rev.chain!.round, 0, "首检 round=0");
  assert.deepEqual(rev.chain_via, { from: first, by: "B" }, "chain_via 记源单与请求方（by 无 sid 时不写该键）");
  assert.equal(rev.verdict_required, true, "复核单总线自动置位 verdict_required");
  assert.equal(rev.depth, t0.depth, "深度沿用源单（链不消耗 hop 预算）");
  assert.match(rev.intent, /首检/, "意图点明角色");
  assert.match(rev.intent, /七条全绿/, "acceptance 原文进意图（⑰/㉚ 同源）");
  assert.match(rev.intent, /裁决只对这几条负责/, "并声明裁决只对这几条负责");
  // created 行记 system（§3.3.1）
  const raw = fs.readFileSync(path.join(WS(), ".agent-bus", "events.jsonl"), "utf8");
  const created = raw.split("\n").filter((l) => l.includes('"task.created"') && l.includes(rev.task_id)).map((l) => JSON.parse(l));
  assert.equal(created.length, 1, "恰一条 created 行");
  assert.equal(created[0].agent_id, "system", "接续单 created 行 agent_id=system");
  assert.equal(created[0].chain_owner, "A", "created 行顶层 chain_owner=链主");
  assert.equal(created[0].session_tag, tagA, "created 行 session_tag 记链主当值 tag（回报路由真据）");
  assert.equal(created[0].session_id, "session-AAAA-0001", "created 行 session_id 记链主会话");
});
// ══════════════════════════════════════════════════════════════════════════
// ⑧ 复核需修订带返工——两种形态各钉一条退回目标
// ══════════════════════════════════════════════════════════════════════════
test("acc-44⑧：复核 revise＋next:rework——形态一退回原执行方（chain_via.by_sid）、形态二退回链主（首单 session_id）", () => {
  // ── 形态一：首单是工作单。B（中书，有 sid）干活 → C 首检判 revise → 返工单退回 B 的会话
  const first = openChain();
  const sidB = "session-BBBB-0002";
  env.rt.opClaim(B, { task_id: first, workspace_root: WS() });
  // 让 B 的认领/完成带 as_tag，chain_via.by_sid 才有真据（退回目标取行的前提）
  const tagB = env.rt.opCheckin(B, { seat: "中书", session_id: sidB }).tag;
  env.rt.opComplete(B, { task_id: first, workspace_root: WS(), result_ref: receipt("r8a.md"), summary: "工作单完成", as_tag: tagB, next: { kind: "review" } });
  const rev = allTasks().find((t) => t.chain_via?.from === first)!;
  assert.ok(rev, "首检单已建");
  assert.equal(rev.chain_via!.by_sid, sidB, "复核单 chain_via.by_sid＝送检方会话（B）");
  // C 认领复核单并判 revise
  env.rt.opClaim(C, { task_id: rev.task_id, workspace_root: WS() });
  env.rt.opComplete(C, {
    task_id: rev.task_id,
    workspace_root: WS(),
    result_ref: receipt("r8b.md"),
    verdict: "revise",
    findings: [{ level: "P1", text: "口径未对齐" }],
    summary: "需修订",
    next: { kind: "rework" },
  });
  const rw = allTasks().find((t) => t.chain_via?.from === rev.task_id)!;
  assert.ok(rw, "返工单已建");
  assert.equal(rw.chain!.round, 1, "返工轮 round=1");
  assert.equal(rw.to_sid, sidB, "形态一：退回原执行方 B 的会话（取复核单 chain_via.by_sid，不是 C 自己的）");
  assert.equal(rw.delegatee, "B", "退回目标 agent＝原执行方");
  assert.match(rw.intent, /返工/, "意图点明返工角色");
  assert.match(rw.intent, /口径未对齐/, "发现项逐条进意图");

  // ── 形态二：首单即复核单（链主自营直派首检）。A 开链且首单自己就是复核单 → revise → 退回链主会话
  const first2 = env.rt.opDelegate(A, {
    to: "C",
    intent: "首单即复核单：直派首检",
    workspace_root: WS(),
    as_tag: env.rt.opCheckin(A, { seat: "参议", session_id: "session-AAAA-0001" }).tag,
    auto_next: true,
    reviewer: { to: "A", tier: "L1-lead" },
    verdict_required: true,
  }).task_id;
  env.rt.opClaim(C, { task_id: first2, workspace_root: WS() });
  env.rt.opComplete(C, {
    task_id: first2,
    workspace_root: WS(),
    result_ref: receipt("r8c.md"),
    verdict: "revise",
    findings: [{ level: "P2", text: "章节顺序" }],
    summary: "需修订",
    next: { kind: "rework" },
  });
  const rw2 = allTasks().find((t) => t.chain_via?.from === first2)!;
  assert.ok(rw2, "形态二返工单已建");
  assert.equal(rw2.to_sid, "session-AAAA-0001", "形态二：退回链主会话（首单 created 行 session_id，不是 C）");
  assert.equal(rw2.delegatee, "A", "退回目标 agent＝链主");
});

// ══════════════════════════════════════════════════════════════════════════
// ⑨⑩⑪ 认领豁免三面
// ══════════════════════════════════════════════════════════════════════════
test("acc-44⑨：链单退回宰相层会话——宰相层 tag 认领放行且落 chain_exempt:true", () => {
  // P0 场景（v4 §四⑨）：链单退回**宰相层会话**，宰相层以 duty tag 认领。用「首单即复核单」形态，
  // 返工单按 3.3.4 取首单 created 行 session_id＝链主 A 的会话——正是宰相层会话。
  const sidA = "session-AAAA-0001";
  const tagA = env.rt.opCheckin(A, { seat: "参议", session_id: sidA }).tag;
  env.rt.opCheckin(C, { seat: "访客", session_id: "session-CCCC-0003" });
  const first = env.rt.opDelegate(A, {
    to: "C",
    intent: "首单即复核单（链主自营直派首检）",
    workspace_root: WS(),
    as_tag: tagA,
    auto_next: true,
    reviewer: { to: "A", tier: "L1-lead" },
    verdict_required: true,
  }).task_id;
  env.rt.opClaim(C, { task_id: first, workspace_root: WS() });
  env.rt.opComplete(C, { task_id: first, workspace_root: WS(), result_ref: receipt("r9a.md"), verdict: "revise", findings: [{ level: "P1", text: "x" }], summary: "需修订", next: { kind: "rework" } });
  const rw = allTasks().find((t) => t.chain_via?.from === first)!;
  assert.equal(rw.to_sid, sidA, "返工单退回链主 A 的会话（宰相层会话）");
  // 宰相层（duty 来源 tag）认领链单：旧 P-3 会拒，链豁免后放行
  const c = env.rt.opClaim(A, { task_id: rw.task_id, workspace_root: WS(), as_tag: tagA });
  assert.equal(c.ok, true, "宰相层认领链单放行（链豁免）");
  const raw = fs.readFileSync(path.join(WS(), ".agent-bus", "events.jsonl"), "utf8");
  const claimed = raw.split("\n").filter((l) => l.includes('"task.claimed"') && l.includes(rw.task_id)).map((l) => JSON.parse(l));
  assert.equal(claimed.length, 1);
  assert.equal(claimed[0].payload.chain_exempt, true, "认领行落 chain_exempt:true（审计面可答凭链被接）");
});
test("acc-44⑩：反向锚——非链内普通项目内单，宰相层认领仍拒（豁免不放宽普通单）", () => {
  const tagA = env.rt.opCheckin(A, { seat: "参议", session_id: "session-AAAA-0001" }).tag;
  const d = env.rt.opDelegate(A, { to: "B", intent: "普通项目内单", workspace_root: WS() });
  const e = busThrow(() => env.rt.opClaim(A, { task_id: d.task_id, workspace_root: WS(), as_tag: tagA }), "VALIDATION_ERROR");
  assert.match(e.message, /项目本位制/, "宰相层仍被 P-3 拦");
});

test("acc-44⑪：豁免只认目标会话＋无 sid 退化分支（仍放行但落 claimer_sid_unresolved 注记）", () => {
  const first = openChain();
  const tagA = env.rt.opCheckin(A, { seat: "参议", session_id: "session-AAAA-0001" }).tag;
  env.rt.opClaim(B, { task_id: first, workspace_root: WS() });
  env.rt.opComplete(B, { task_id: first, workspace_root: WS(), result_ref: receipt("r11a.md"), summary: "完成", as_tag: env.rt.opCheckin(B, { seat: "中书", session_id: "session-BBBB-0002" }).tag, next: { kind: "review" } });
  const rev = allTasks().find((t) => t.chain_via?.from === first)!;
  env.rt.opClaim(C, { task_id: rev.task_id, workspace_root: WS() });
  env.rt.opComplete(C, { task_id: rev.task_id, workspace_root: WS(), result_ref: receipt("r11b.md"), verdict: "revise", findings: [{ level: "P2", text: "x" }], summary: "需修订", next: { kind: "rework" } });
  const rw = allTasks().find((t) => t.chain_via?.from === rev.task_id)!;
  assert.equal(rw.to_sid, "session-BBBB-0002", "返工单定向给 B 会话");
  // ① 另一宰相层会话（C 点参议、sid 不同）认领 → 拒（链单会话绑定）
  const tagC2 = env.rt.opCheckin(C, { seat: "访客", session_id: "session-CCCC-0003" }).tag;
  const e = busThrow(() => env.rt.opClaim(C, { task_id: rw.task_id, workspace_root: WS(), as_tag: tagC2 }), "CLAIM_SESSION_MISMATCH");
  assert.match(e.message, /链单会话绑定/, "文案点明链单会话绑定");
  // ② 无 sid 退化分支：把 B 的当值条目 sid 抹空（模拟旧条目），B 认领仍放行且落注记
  const entry = env.rt.duty.duty.find((d) => d.agent_id === "B" && d.seat === "中书")!;
  const savedSid = entry.session_id;
  delete entry.session_id;
  env.rt.saveDuty();
  env.rt.reloadDutyIfChanged();
  const c = env.rt.opClaim(B, { task_id: rw.task_id, workspace_root: WS(), as_tag: env.rt.duty.duty.find((d) => d.agent_id === "B" && d.seat === "中书")!.tag });
  assert.equal(c.ok, true, "无 sid 时仍放行（fail-closed 会把 P0 造回来）");
  const raw = fs.readFileSync(path.join(WS(), ".agent-bus", "events.jsonl"), "utf8");
  const claimed = raw.split("\n").filter((l) => l.includes('"task.claimed"') && l.includes(rw.task_id)).map((l) => JSON.parse(l));
  assert.equal(claimed.length, 1);
  assert.equal(claimed[0].payload.claimer_sid_unresolved, true, "落 claimer_sid_unresolved 告警注记");
  // 还原（避免污染后续用例）
  env.rt.duty.duty.find((d) => d.agent_id === "B" && d.seat === "中书")!.session_id = savedSid;
  env.rt.saveDuty();
});
// ══════════════════════════════════════════════════════════════════════════
// ⑫⑬⑭⑮ 裁决与 next 的拒单矩阵（链面）
// ══════════════════════════════════════════════════════════════════════════
/** 造一张在飞的复核单（round 已用掉 n 次返工）：返回复核单 id。 */
function toReviewStage(rounds: number): { first: string; current: string } {
  const first = openChain();
  const tagB = env.rt.opCheckin(B, { seat: "中书", session_id: "session-BBBB-0002" }).tag;
  env.rt.opClaim(B, { task_id: first, workspace_root: WS() });
  env.rt.opComplete(B, { task_id: first, workspace_root: WS(), result_ref: receipt("rs0.md"), summary: "完成", as_tag: tagB, next: { kind: "review" } });
  let cur = allTasks().find((t) => t.chain_via?.from === first)!.task_id;
  for (let i = 0; i < rounds; i += 1) {
    env.rt.opClaim(C, { task_id: cur, workspace_root: WS() });
    env.rt.opComplete(C, { task_id: cur, workspace_root: WS(), result_ref: receipt(`rs${i}.md`), verdict: "revise", findings: [{ level: "P1", text: "x" }], summary: "需修订", next: { kind: "rework" } });
    const rw = allTasks().find((t) => t.chain_via?.from === cur)!;
    env.rt.opClaim(B, { task_id: rw.task_id, workspace_root: WS(), as_tag: tagB });
    env.rt.opComplete(B, { task_id: rw.task_id, workspace_root: WS(), result_ref: receipt(`rw${i}.md`), summary: "返工完", as_tag: tagB, next: { kind: "review" } });
    cur = allTasks().find((t) => t.chain_via?.from === rw.task_id)!.task_id;
  }
  return { first, current: cur };
}

test("acc-44⑫：复核判准/驳——链终，无接续单", () => {
  const { first } = toReviewStage(0);
  const rev = allTasks().find((t) => t.chain_via?.from === first)!;
  const before = allTasks().length;
  env.rt.opClaim(C, { task_id: rev.task_id, workspace_root: WS() });
  env.rt.opComplete(C, { task_id: rev.task_id, workspace_root: WS(), result_ref: receipt("r12.md"), verdict: "pass", summary: "准", findings: [{ level: "P2", text: "建议项" }] });
  assert.equal(allTasks().length, before, "准＝链终，不建任何接续单");
  assert.equal(taskOf(rev.task_id).status, "completed");
  // 驳同理
  const { first: f2 } = toReviewStage(0);
  const rev2 = allTasks().find((t) => t.chain_via?.from === f2)!;
  const before2 = allTasks().length;
  env.rt.opClaim(C, { task_id: rev2.task_id, workspace_root: WS() });
  env.rt.opComplete(C, { task_id: rev2.task_id, workspace_root: WS(), result_ref: receipt("r12b.md"), verdict: "reject", summary: "驳" });
  assert.equal(allTasks().length, before2, "驳＝链终，不建续单");
});

test("acc-44⑬：末检 round 已满仍判 revise——不建单、链终候裁，且缺 next 合法不拒", () => {
  const { first, current } = toReviewStage(1);
  const rev = taskOf(current);
  assert.equal(rev.chain!.round, 1, "末检 round=1＝max_rounds");
  const before = allTasks().length;
  env.rt.opClaim(C, { task_id: current, workspace_root: WS() });
  // 末检 revise 不带 next：合法（链终候裁，转御裁）
  env.rt.opComplete(C, { task_id: current, workspace_root: WS(), result_ref: receipt("r13.md"), verdict: "revise", findings: [{ level: "P1", text: "仍未改到位" }], summary: "复检仍需修订" });
  assert.equal(allTasks().length, before, "末检 revise 不建单（链终候裁）");
  assert.equal(taskOf(current).status, "completed", "末检单已终态");
  // 末检带 next:rework 显式拒（不许悄悄建第二轮）
  const { current: cur2 } = toReviewStage(1);
  env.rt.opClaim(C, { task_id: cur2, workspace_root: WS() });
  const e = busThrow(() => env.rt.opComplete(C, { task_id: cur2, workspace_root: WS(), result_ref: receipt("r13b.md"), verdict: "revise", findings: [{ level: "P1", text: "x" }], summary: "x", next: { kind: "rework" } }), "VALIDATION_ERROR");
  assert.match(e.message, /round 已满/, "带 next 时明说轮已满");
  assert.equal(taskOf(cur2).status, "claimed", "拒单不留半截终态（状态未被改写）");
  void first;
});

test("acc-44⑭：拒单矩阵·链面——返工单缺 next 拒／round 未满 revise 缺 next 拒／准驳带 next 拒", () => {
  // ① round 未满 revise 缺 next → 拒（链会静默断在「需修订」）
  const { first } = toReviewStage(0);
  const rev = allTasks().find((t) => t.chain_via?.from === first)!;
  env.rt.opClaim(C, { task_id: rev.task_id, workspace_root: WS() });
  const e1 = busThrow(() => env.rt.opComplete(C, { task_id: rev.task_id, workspace_root: WS(), result_ref: receipt("r14a.md"), verdict: "revise", findings: [{ level: "P1", text: "x" }], summary: "x" }), "VALIDATION_ERROR");
  assert.match(e1.message, /必须带 next/, "revise 缺 next 被拒并给出下一步");
  assert.equal(taskOf(rev.task_id).status, "claimed", "拒单不留半截终态");
  // ② 返工单（非裁决单）缺 next → 拒（活干完没人检）
  env.rt.opComplete(C, { task_id: rev.task_id, workspace_root: WS(), result_ref: receipt("r14b.md"), verdict: "revise", findings: [{ level: "P1", text: "x" }], summary: "x", next: { kind: "rework" } });
  const rw = allTasks().find((t) => t.chain_via?.from === rev.task_id)!;
  const tagB = env.rt.duty.duty.find((d) => d.agent_id === "B" && d.seat === "中书")!.tag;
  env.rt.opClaim(B, { task_id: rw.task_id, workspace_root: WS(), as_tag: tagB });
  const e2 = busThrow(() => env.rt.opComplete(B, { task_id: rw.task_id, workspace_root: WS(), result_ref: receipt("r14c.md"), summary: "返工完", as_tag: tagB }), "VALIDATION_ERROR");
  assert.match(e2.message, /必须带 next/, "链内非裁决单缺 next 被拒");
  // ③ 准/驳带 next → 拒（自相矛盾）
  const { first: f2 } = toReviewStage(0);
  const rev2 = allTasks().find((t) => t.chain_via?.from === f2)!;
  env.rt.opClaim(C, { task_id: rev2.task_id, workspace_root: WS() });
  const e3 = busThrow(() => env.rt.opComplete(C, { task_id: rev2.task_id, workspace_root: WS(), result_ref: receipt("r14d.md"), verdict: "pass", summary: "准", next: { kind: "rework" } }), "VALIDATION_ERROR");
  assert.match(e3.message, /链终，不得带 next/, "准带 next 被拒");
});

test("acc-44⑮：next 越权三面——未开链带 next／中途重开 auto_next／reviewer==完成方", () => {
  const { tagA } = dutyBoth();
  // ① 未开链的普通单带 next → 拒
  const plain = env.rt.opDelegate(A, { to: "B", intent: "普通单", workspace_root: WS(), as_tag: tagA }).task_id;
  env.rt.opClaim(B, { task_id: plain, workspace_root: WS() });
  const e1 = busThrow(() => env.rt.opComplete(B, { task_id: plain, workspace_root: WS(), result_ref: receipt("r15a.md"), summary: "x", next: { kind: "review" } }), "VALIDATION_ERROR");
  assert.match(e1.message, /不在自主链内/, "未开链带 next 被拒");
  // ② 中途设 auto_next（带 parent_id）→ 拒
  const first = openChain();
  const e2 = busThrow(() => env.rt.opDelegate(A, { to: "C", intent: "中途重开", workspace_root: WS(), as_tag: tagA, parent_id: first, auto_next: true, reviewer: { to: "C" } }), "VALIDATION_ERROR");
  assert.match(e2.message, /只能设在首单/, "中途 auto_next 被拒");
  // ③ reviewer == 完成方 → 拒（链主声明错了：复核方自己成了执行方）
  // 真实形态：首单即复核单（reviewer=链主 A）→ 判需修订 → 返工单退回链主 A → A 干完后送检
  // 就回到「A 审 A」——链设计错在源头，必须拒而不是静默建一张自审单。
  env.rt.opCheckin(C, { seat: "访客", session_id: "session-CCCC-0003" });
  const first3 = env.rt.opDelegate(A, { to: "C", intent: "首单即复核单", workspace_root: WS(), as_tag: tagA, auto_next: true, reviewer: { to: "A" }, verdict_required: true }).task_id;
  env.rt.opClaim(C, { task_id: first3, workspace_root: WS() });
  env.rt.opComplete(C, { task_id: first3, workspace_root: WS(), result_ref: receipt("r15c.md"), verdict: "revise", findings: [{ level: "P2", text: "x" }], summary: "需修订", next: { kind: "rework" } });
  const rw3 = allTasks().find((t) => t.chain_via?.from === first3)!;
  env.rt.opClaim(A, { task_id: rw3.task_id, workspace_root: WS(), as_tag: tagA });
  const e3 = busThrow(() => env.rt.opComplete(A, { task_id: rw3.task_id, workspace_root: WS(), result_ref: receipt("r15b.md"), summary: "返工完", as_tag: tagA, next: { kind: "review" } }), "VALIDATION_ERROR");
  assert.match(e3.message, /自己审自己/, "reviewer==完成方被拒且说清原因");
  // ④ 开链时 reviewer 直接指向受派方 → 建单即拒（源头堵）
  const e3b = busThrow(() => env.rt.opDelegate(A, { to: "B", intent: "错配链", workspace_root: WS(), as_tag: tagA, auto_next: true, reviewer: { to: "B" } }), "VALIDATION_ERROR");
  assert.match(e3b.message, /不能是本次受派方本身/, "reviewer=受派方在开链时即拒");
  // ④ 开链不带 reviewer → 拒（开链必填）
  const e4 = busThrow(() => env.rt.opDelegate(A, { to: "B", intent: "无复核方", workspace_root: WS(), as_tag: tagA, auto_next: true }), "VALIDATION_ERROR");
  assert.match(e4.message, /必须同时声明 reviewer/, "开链必填 reviewer");
});
// ══════════════════════════════════════════════════════════════════════════
// ⑯⑰ 回报到链主／受方被叫醒（纯函数断言，真台账喂核）
// ══════════════════════════════════════════════════════════════════════════
function ledgerRows(): Record<string, any>[] {
  const raw = fs.readFileSync(path.join(WS(), ".agent-bus", "events.jsonl"), "utf8");
  return raw.split("\n").filter((l) => l.trim() !== "").map((l) => JSON.parse(l));
}

test("acc-44⑯：回报到链主——真台账喂 wake-core selectCandidates，链主得 reportHit 且路由到链主会话", () => {
  const { first } = toReviewStage(0);
  const tagA = env.rt.duty.duty.find((d) => d.agent_id === "A")!.tag;
  const rev = allTasks().find((t) => t.chain_via?.from === first)!;
  env.rt.opClaim(C, { task_id: rev.task_id, workspace_root: WS() });
  env.rt.opComplete(C, { task_id: rev.task_id, workspace_root: WS(), result_ref: receipt("r16.md"), verdict: "pass", summary: "准" });
  // 真台账（含外置 payload 引用）喂 selectCandidates：链主要看到 reportHit
  const events = ledgerRows().filter((e) => (e.payload !== undefined || e.payload_ref !== undefined));
  const sel = selectCandidates({ events, agentId: "A", lastSeq: 0, injectedTaskIds: new Set(), delegationTags: {} });
  const rep = sel.candidates.filter((c: any) => c.report === true);
  const hitRev = rep.find((c: any) => c.taskId === rev.task_id);
  assert.ok(hitRev, `链主应收到 ${rev.task_id} 的回报候选（实得 ${JSON.stringify(rep.map((r: any) => r.taskId))}）`);
  assert.equal(hitRev.session_id, "session-AAAA-0001", "回报路由真据＝链主会话（来自 created 行 session_id）");
  assert.equal(hitRev.session_tag, tagA, "seat 标注＝链主当值 tag");
  // 反向锚：完成方 C 不该收到 reportHit（他不是 delegator）
  const selC = selectCandidates({ events, agentId: "C", lastSeq: 0, injectedTaskIds: new Set(), delegationTags: {} });
  assert.equal(selC.candidates.filter((c: any) => c.report === true && c.taskId === rev.task_id).length, 0, "完成方不该收到回报");
});

test("acc-44⑰：受方被叫醒——system 行在 zcode 面板闸与 kimi hook 名册都判命中（非幽灵）", () => {
  const first = openChain();
  env.rt.opClaim(B, { task_id: first, workspace_root: WS() });
  env.rt.opComplete(B, { task_id: first, workspace_root: WS(), result_ref: receipt("r17.md"), summary: "完成", next: { kind: "review" } });
  const rev = allTasks().find((t) => t.chain_via?.from === first)!;
  const rows = ledgerRows().filter((e) => e.task_id === rev.task_id && e.kind === "task.created");
  assert.equal(rows.length, 1);
  const row = rows[0]!;
  assert.equal(row.agent_id, "system", "created 行 agent_id=system");
  // zcode 面板闸：loadRoster 恒含 "system"（server.mjs:92）→ 不判 ghost；hydrate 后 payload.to=C → hit
  // hydrate：created 载荷 >512B 会被外置（payload_ref）——读回文件才算「受方可见」，
  // 这是唤醒链的真实读面（桥 tick / 面板 runCheck 都走各自 hydrate）。
  const hydrateRow = (r: any) => {
    if (r.payload !== undefined) return r;
    if (typeof r.payload_ref === "string" && r.payload_ref !== "") {
      const p = path.join(WS(), ".agent-bus", r.payload_ref.replace(/\\/g, "/"));
      try { return { ...r, payload: JSON.parse(fs.readFileSync(p, "utf8")) }; } catch { return null; }
    }
    return null;
  };
  const zc = scanWithReports({
    events: [row],
    agentId: "C",
    lastSeq: 0,
    injectedTaskIds: new Set(),
    gate: (r: any) => (r.agent_id === "system" ? "hit" : "ghost"),
    hydrate: hydrateRow,
  });
  assert.equal(zc.hit, 1, "受方 C 侧命中（created 行 payload.to=C，hydrate 后判定）");
  // kimi hook 名册过滤：knownAgents ∪ {system} → system 不被当幽灵剔除（kimi-bus-stop-hook.mjs:133）
  const knownAgents = new Set(env.rt.principals.principals.map((x) => x.agent_id));
  const kept = ledgerRows().filter((e) => knownAgents.has(e.agent_id) || e.agent_id === "system");
  assert.ok(kept.some((e) => e.task_id === rev.task_id), "kimi 侧 system 行不被幽灵过滤剔除");
  // 反向锚：外来代（不在名册）会被剔
  const ghostRow = { ...row, task_id: "t-ghost", agent_id: "cursor-deadbeef" };
  const kept2 = [ghostRow, ...kept].filter((e) => knownAgents.has(e.agent_id) || e.agent_id === "system");
  assert.equal(kept2.some((e) => e.task_id === "t-ghost"), false, "幽灵行被剔（反向锚）");
});

// ══════════════════════════════════════════════════════════════════════════
// ⑱ 并发、深度、链单上限
// ══════════════════════════════════════════════════════════════════════════
test("acc-44⑱：并发闸排除链单＋深度沿用＋链单独立上限（第 9 张拒且报错可行动）", () => {
  const { tagA } = dutyBoth();
  const first = openChain();
  // ① 链在飞期间链主仍能派满 8 张新单（链单不占名额）
  for (let i = 0; i < DEFAULTS.maxConcurrentDelegations; i += 1) {
    env.rt.opDelegate(A, { to: "B", intent: `新单 ${i}`, workspace_root: WS(), as_tag: tagA });
  }
  // 链首单在飞＋8 张普通单：链主名下非终态共 9 张，但链单不计 → 仍能再派到第 8 张普通单为止
  const e = busThrow(() => env.rt.opDelegate(A, { to: "B", intent: "第 9 张普通单", workspace_root: WS(), as_tag: tagA }), "DELEGATION_LIMIT_EXCEEDED");
  assert.match(e.message, /并发委派超限/, "第 9 张普通单被并发闸拒（链单未计入）");
  // ② 深度沿用源单：接续单 depth＝首单 depth（0），不因多环递增
  env.rt.opClaim(B, { task_id: first, workspace_root: WS() });
  env.rt.opComplete(B, { task_id: first, workspace_root: WS(), result_ref: receipt("r18.md"), summary: "完成", next: { kind: "review" } });
  const rev = allTasks().find((t) => t.chain_via?.from === first)!;
  assert.equal(rev.depth, 0, "深度沿用源单（不递增）");
  // ③ 链单上限：人为塞到 8 张同 root 在飞接续单 → 本次 next 被拒
  const chainCfg = { ...rev.chain! };
  for (let i = 0; i < DEFAULTS.chainMaxLinks; i += 1) {
    const id = `t-fake${i}`;
    ctxOf().tasks.set(id, { ...rev, task_id: id, status: "ready", chain: { ...chainCfg, round: 0 }, chain_via: { from: `t-src${i}`, by: "B" }, intent: "塞满上限" } as Task);
  }
  env.rt.opClaim(C, { task_id: rev.task_id, workspace_root: WS() });
  const e2 = busThrow(() => env.rt.opComplete(C, { task_id: rev.task_id, workspace_root: WS(), result_ref: receipt("r18b.md"), verdict: "revise", findings: [{ level: "P1", text: "x" }], summary: "x", next: { kind: "rework" } }), "DELEGATION_LIMIT_EXCEEDED");
  assert.match(e2.message, /链单上限/, "第 9 张在飞接续单被拒");
  assert.match(e2.message, /急停/, "报错可行动（指向急停）");
  // 清掉假条目（afterEach 会删目录，但本测后续断言仍需干净态）
  for (let i = 0; i < DEFAULTS.chainMaxLinks; i += 1) ctxOf().tasks.delete(`t-fake${i}`);
});

test("acc-44⑱④：终态链单不计入在飞上限（MUT-B4 咬合锚，2026-11-28 B4 拆分变异证红收口）", () => {
  const first = openChain();
  env.rt.opClaim(B, { task_id: first, workspace_root: WS() });
  env.rt.opComplete(B, { task_id: first, workspace_root: WS(), result_ref: receipt("r18c0.md"), summary: "x", next: { kind: "review" } });
  const rev = allTasks().find((t) => t.chain_via?.from === first)!;
  // 塞满上限张**终态**链单（completed）——chainInflightOf 只数非终态：终态单不耗上限配额
  const chainCfg = { ...rev.chain! };
  for (let i = 0; i < DEFAULTS.chainMaxLinks; i += 1) {
    const id = `t-done${i}`;
    ctxOf().tasks.set(id, { ...rev, task_id: id, status: "completed", chain: { ...chainCfg, round: 0 }, chain_via: { from: `t-donesrc${i}`, by: "B" }, intent: "终态占位" } as Task);
  }
  env.rt.opClaim(C, { task_id: rev.task_id, workspace_root: WS() });
  // 上限位被终态单占满也不拒——第 1 张真实接续单照常放行建成
  const done = env.rt.opComplete(C, { task_id: rev.task_id, workspace_root: WS(), result_ref: receipt("r18c.md"), verdict: "revise", findings: [{ level: "P1", text: "x" }], summary: "x", next: { kind: "rework" } });
  assert.equal(done.ok, true, "终态链单不计入在飞上限——完成不被上限闸拒");
  const rework = allTasks().find((t) => t.chain_via?.from === rev.task_id);
  assert.ok(rework && rework.chain !== undefined, "返工单放行建成");
  for (let i = 0; i < DEFAULTS.chainMaxLinks; i += 1) ctxOf().tasks.delete(`t-done${i}`);
});
// ══════════════════════════════════════════════════════════════════════════
// ⑲ 重复完成＋崩溃点
// ══════════════════════════════════════════════════════════════════════════
test("acc-44⑲：崩溃点（事件已落、台账未落）后重启补账——接续单只建一张", () => {
  const first = openChain();
  env.rt.opClaim(B, { task_id: first, workspace_root: WS() });
  // 注入崩溃：终态事件 append 之后、台账 append 之前抛（finishTerminal 内，接续单尚未建）
  env.rt.startCrashAtLedger();
  assert.throws(
    () => env.rt.opComplete(B, { task_id: first, workspace_root: WS(), result_ref: receipt("r19.md"), summary: "完成", next: { kind: "review" } }),
    /__CRASH_INJECTED__/,
  );
  assert.equal(allTasks().filter((t) => t.chain_via?.from === first).length, 0, "崩溃时接续单尚未建（链断在窗口里）");
  // 重启：重放 + 补台账 + 按 chain_next 补建接续单（幂等键 chain_via.from）
  env.restart();
  A = env.principal("A");
  B = env.principal("B");
  C = env.principal("C");
  const links = allTasks().filter((t) => t.chain_via?.from === first);
  assert.equal(links.length, 1, `重启后应恰补建 1 张接续单（实得 ${links.length}）`);
  const warn = (env.rt.reconcileWarnings ?? []).join(" ");
  assert.match(warn, /链单补建/, "补建留痕（不静默）");
  // 再重启一次：幂等——仍只 1 张
  env.restart();
  A = env.principal("A");
  B = env.principal("B");
  C = env.principal("C");
  assert.equal(allTasks().filter((t) => t.chain_via?.from === first).length, 1, "二次重启不重复建单（幂等）");
});

test("acc-44⑲b：重复完成（同一单终态后再 complete）——不重复建接续单", () => {
  const first = openChain();
  env.rt.opClaim(B, { task_id: first, workspace_root: WS() });
  env.rt.opComplete(B, { task_id: first, workspace_root: WS(), result_ref: receipt("r19b.md"), summary: "完成", next: { kind: "review" } });
  assert.equal(allTasks().filter((t) => t.chain_via?.from === first).length, 1);
  // 再 complete 一次（终态单）→ 必拒（checkLeaseForWrite: TASK_TERMINAL），不该建第二张
  busThrow(() => env.rt.opComplete(B, { task_id: first, workspace_root: WS(), result_ref: receipt("r19c.md"), summary: "又完成", next: { kind: "review" } }), "TASK_TERMINAL");
  assert.equal(allTasks().filter((t) => t.chain_via?.from === first).length, 1, "重复完成不重复建单");
});

// ══════════════════════════════════════════════════════════════════════════
// ⑳ 链字段存活（stub／快照重载／载荷外置缺失）
// ══════════════════════════════════════════════════════════════════════════
test("acc-44⑳：链字段活过终态 stub、快照重载、外置载荷缺失——delegator 仍取顶层 chain_owner", () => {
  const first = openChain();
  env.rt.opClaim(B, { task_id: first, workspace_root: WS() });
  env.rt.opComplete(B, { task_id: first, workspace_root: WS(), result_ref: receipt("r20.md"), summary: "完成", next: { kind: "review" } });
  const rev = allTasks().find((t) => t.chain_via?.from === first)!;
  // ① 终态 stub 里链字段仍在（首单已完成 → 快照写盘时走 stubOf）
  env.rt.close();
  const snap = JSON.parse(fs.readFileSync(path.join(WS(), ".agent-bus", "state.json"), "utf8"));
  const stubbed = snap.tasks.find((t: Task) => t.task_id === first)!;
  assert.ok(stubbed.chain, "终态 stub 保留 chain（急停级联/链单上限判据）");
  assert.equal(stubbed.chain.root_id, first);
  // ② 重启重放后接续单的 chain/chain_via/delegator 仍在
  env.restart();
  A = env.principal("A");
  B = env.principal("B");
  C = env.principal("C");
  const rev2 = allTasks().find((t) => t.chain_via?.from === first)!;
  assert.ok(rev2, "重启后接续单仍在");
  assert.equal(rev2.delegator, "A", "delegator 取顶层 chain_owner（不是 system）");
  assert.equal(rev2.chain!.root_id, first);
  assert.equal(rev2.chain_via!.by, "B");
  // ③ 外置载荷删掉（模拟 7 天 GC/文件缺失）后再重启：chain_owner 仍在顶层 → delegator 不丢
  const evDir = path.join(WS(), ".agent-bus", "events");
  if (fs.existsSync(evDir)) {
    for (const f of fs.readdirSync(evDir)) {
      if (f.endsWith(".json")) fs.rmSync(path.join(evDir, f), { force: true });
    }
  }
  env.restart();
  A = env.principal("A");
  B = env.principal("B");
  C = env.principal("C");
  const rev3 = allTasks().find((t) => t.chain_via?.from === first);
  assert.ok(rev3, "外置载荷缺失后接续单仍在（顶层字段不依赖 payload）");
  assert.equal(rev3!.delegator, "A", "delegator 仍取顶层 chain_owner（⑳ 核心断言）");
  // ④ chain_stalled 活过 stub（⑳④ 实断——t-0201 检单 P3：原稿只 assert.ok(snap2)，探针面薄）
  //    必须先把该单**推到终态**才走 stubOf；在飞单快照留全量，删白名单行不会影响它（MUT-45-7 实测）。
  const { first: f4 } = toReviewStage(0);
  const t4 = taskOf(f4);
  t4.chain_stalled = true;
  t4.status = "expired"; // 终态 → 快照走 stubOf
  t4.lease_owner = undefined;
  t4.lease_expires = undefined;
  env.rt.close();
  const snap2 = JSON.parse(fs.readFileSync(path.join(WS(), ".agent-bus", "state.json"), "utf8"));
  const stalledRow = snap2.tasks.find((x: Task) => x.task_id === f4);
  assert.equal(stalledRow!.chain_stalled, true, "chain_stalled 活过 stub（检单 P3 扩锚实断）");
});

// ══════════════════════════════════════════════════════════════════════════
// ㉑ 兼容：旧行逐字节重放
// ══════════════════════════════════════════════════════════════════════════
test("acc-44㉑：不带新字段的旧行逐字节重放——不建链、不报错、字段不凭空出现", () => {
  const { tagA } = dutyBoth();
  const legacy = env.rt.opDelegate(A, { to: "B", intent: "旧形态普通单", workspace_root: WS(), as_tag: tagA }).task_id;
  env.rt.opClaim(B, { task_id: legacy, workspace_root: WS() });
  env.rt.opComplete(B, { task_id: legacy, workspace_root: WS(), result_ref: receipt("r21.md"), summary: "旧单完成" });
  const before = allTasks().length;
  env.restart();
  A = env.principal("A");
  B = env.principal("B");
  C = env.principal("C");
  assert.equal(allTasks().length, before, "重启不产生新任务");
  const t = taskOf(legacy);
  assert.equal(t.chain, undefined, "旧单无 chain 字段（不凭空造）");
  assert.equal(t.chain_via, undefined, "旧单无 chain_via");
  assert.equal(t.chain_stalled, undefined, "旧单无 chain_stalled");
  assert.equal(t.status, "completed");
});
// ══════════════════════════════════════════════════════════════════════════
// ㉒ 急停级联认链
// ══════════════════════════════════════════════════════════════════════════
test("acc-44㉒：cancel 已终态首单（带 chain）→ 同 root 在飞接续单被级联取消；非链主取消拒", () => {
  const first = openChain();
  env.rt.opClaim(B, { task_id: first, workspace_root: WS() });
  env.rt.opComplete(B, { task_id: first, workspace_root: WS(), result_ref: receipt("r22.md"), summary: "完成", next: { kind: "review" } });
  const rev = allTasks().find((t) => t.chain_via?.from === first)!;
  assert.equal(taskOf(first).status, "completed", "首单已终态");
  // 非链主（C）取消 → 拒
  busThrow(() => env.rt.opCancel(C, { task_id: first, workspace_root: WS() }), "NOT_DELEGATOR");
  // 链主 cancel 已终态首单 → 级联取消在飞接续单（旧序只回执 ok:true 不级联）
  const res = env.rt.opCancel(A, { task_id: first, workspace_root: WS(), reason: "急停" });
  assert.equal(res.already_cancelled, true, "首单本就终态（幂等标记）");
  assert.deepEqual(res.cancelled, [rev.task_id], "级联取消了在飞接续单");
  assert.equal(taskOf(rev.task_id).status, "cancelled", "接续单已 cancelled");
  // 反向锚：无 chain 的普通终态单 cancel 仍是「纯幂等、不级联」
  const plain = env.rt.opDelegate(A, { to: "B", intent: "普通单", workspace_root: WS() }).task_id;
  env.rt.opClaim(B, { task_id: plain, workspace_root: WS() });
  env.rt.opComplete(B, { task_id: plain, workspace_root: WS(), result_ref: receipt("r22b.md"), summary: "完成" });
  const res2 = env.rt.opCancel(A, { task_id: plain, workspace_root: WS() });
  assert.deepEqual(res2.cancelled, [], "普通单终态后 cancel 不级联任何单");
});

// ══════════════════════════════════════════════════════════════════════════
// ㉓ 多链并行
// ══════════════════════════════════════════════════════════════════════════
test("acc-44㉓：同一链主两条链——root_id 不串，各链独立计链单上限", () => {
  const { tagA } = dutyBoth();
  const c1 = env.rt.opDelegate(A, { to: "B", intent: "链一", workspace_root: WS(), as_tag: tagA, auto_next: true, reviewer: { to: "C" } }).task_id;
  const c2 = env.rt.opDelegate(A, { to: "B", intent: "链二", workspace_root: WS(), as_tag: tagA, auto_next: true, reviewer: { to: "C" } }).task_id;
  assert.notEqual(c1, c2);
  env.rt.opClaim(B, { task_id: c1, workspace_root: WS() });
  env.rt.opComplete(B, { task_id: c1, workspace_root: WS(), result_ref: receipt("r23a.md"), summary: "链一完成", next: { kind: "review" } });
  env.rt.opClaim(B, { task_id: c2, workspace_root: WS() });
  env.rt.opComplete(B, { task_id: c2, workspace_root: WS(), result_ref: receipt("r23b.md"), summary: "链二完成", next: { kind: "review" } });
  const r1 = allTasks().find((t) => t.chain_via?.from === c1)!;
  const r2 = allTasks().find((t) => t.chain_via?.from === c2)!;
  assert.equal(r1.chain!.root_id, c1, "链一接续单 root=c1");
  assert.equal(r2.chain!.root_id, c2, "链二接续单 root=c2（不串）");
  // 各链独立上限：塞满链一的 root 不影响链二
  for (let i = 0; i < DEFAULTS.chainMaxLinks; i += 1) {
    const id = `t-fill1-${i}`;
    ctxOf().tasks.set(id, { ...r1, task_id: id, status: "ready", chain: { ...r1.chain!, round: 0 }, chain_via: { from: `t-s1-${i}`, by: "B" }, intent: "塞链一" } as Task);
  }
  env.rt.opClaim(C, { task_id: r2.task_id, workspace_root: WS() });
  // 链二仍可建返工单（上限各自独立）
  env.rt.opComplete(C, { task_id: r2.task_id, workspace_root: WS(), result_ref: receipt("r23c.md"), verdict: "revise", findings: [{ level: "P1", text: "x" }], summary: "需修订", next: { kind: "rework" } });
  assert.ok(allTasks().find((t) => t.chain_via?.from === r2.task_id), "链二仍能建返工单（链一塞满不影响）");
  for (let i = 0; i < DEFAULTS.chainMaxLinks; i += 1) ctxOf().tasks.delete(`t-fill1-${i}`);
});

// ══════════════════════════════════════════════════════════════════════════
// ㉔ 总闸
// ══════════════════════════════════════════════════════════════════════════
test("acc-44㉔：auto_chain:false 时开链与 next 都拒且报错可行动；关闸不伤在飞单", () => {
  const { tagA } = dutyBoth();
  // ① 关闸后开链被拒
  env.rt.autoChain = false;
  const e1 = busThrow(() => env.rt.opDelegate(A, { to: "B", intent: "关闸开链", workspace_root: WS(), as_tag: tagA, auto_next: true, reviewer: { to: "C" } }), "VALIDATION_ERROR");
  assert.match(e1.message, /总闸已关|auto_chain/, "开链被拒且说明总闸");
  // ② 在飞链单完成带 next 被拒
  env.rt.autoChain = true;
  const first = openChain();
  env.rt.opClaim(B, { task_id: first, workspace_root: WS() });
  env.rt.autoChain = false;
  const e2 = busThrow(() => env.rt.opComplete(B, { task_id: first, workspace_root: WS(), result_ref: receipt("r24.md"), summary: "完成", next: { kind: "review" } }), "VALIDATION_ERROR");
  assert.match(e2.message, /总闸已关|auto_chain/, "带 next 被拒且说明总闸");
  // ③ 关闸不伤在飞单：不带 next 照常收尾（不因关闸被卡死在「必须带 next」）
  env.rt.opComplete(B, { task_id: first, workspace_root: WS(), result_ref: receipt("r24b.md"), summary: "关闸下按普通单收尾" });
  assert.equal(taskOf(first).status, "completed", "关闸下在飞单可正常终态");
  assert.equal(allTasks().filter((t) => t.chain_via?.from === first).length, 0, "关闸下不建接续单");
  env.rt.autoChain = true;
});

// ══════════════════════════════════════════════════════════════════════════
// 补：to_sid 时限降级（§3.3.5／㉗ 中属批 1 的部分——催办留批 1b）
// ══════════════════════════════════════════════════════════════════════════
test("acc-44㉗a：to_sid 5 分钟无人认领 → stage1 降级改指链主；再超时 → stage2 末级无 sid＋chain_stalled＋聚合告警", () => {
  const first = openChain();
  env.rt.opClaim(B, { task_id: first, workspace_root: WS() });
  env.rt.opComplete(B, { task_id: first, workspace_root: WS(), result_ref: receipt("r27.md"), summary: "完成", as_tag: env.rt.opCheckin(B, { seat: "中书", session_id: "session-BBBB-0002" }).tag, next: { kind: "review" } });
  const rev = allTasks().find((t) => t.chain_via?.from === first)!;
  // 复核单不带 to_sid（reviewer 异装机形态）：手工塞一个到不存在的会话，模拟「定向给无人认领的会话」
  const t = taskOf(rev.task_id);
  t.to_sid = "session-NOBODY-9999";
  t.last_activity_ms = T0 - DEFAULTS.chainToSidTimeoutMs - 1000;
  env.rt.scan();
  const t1 = taskOf(rev.task_id);
  assert.equal(t1.chain!.stage, 1, "第一次超时降级到 stage1");
  assert.equal(t1.to_sid, "session-AAAA-0001", "改指链主会话");
  assert.equal(t1.delegatee, "A", "受方改指链主");
  // 再超时 → 末级
  t1.last_activity_ms = T0 - DEFAULTS.chainToSidTimeoutMs - 1000;
  env.rt.scan();
  const t2 = taskOf(rev.task_id);
  assert.equal(t2.chain!.stage, 2, "第二次超时进末级");
  assert.equal(t2.to_sid, undefined, "末级不带 to_sid（降 agent 级）");
  assert.equal(t2.chain_stalled, true, "标 chain_stalled");
  // 告警现算：链主可见一行（按 root 聚合）
  const st = env.rt.opStatus(A, { workspace_root: WS() });
  const stall = st.state_digest.stall_warnings ?? [];
  const chainWarn = stall.filter((w) => w.includes("链停滞"));
  assert.equal(chainWarn.length, 1, `链主应见恰 1 条链停滞告警（实得 ${JSON.stringify(stall)}）`);
  assert.match(chainWarn[0]!, new RegExp(first), "告警点明 root");
  // 反向锚：与己无关者（C）看不到该告警
  const stC = env.rt.opStatus(C, { workspace_root: WS() });
  assert.equal((stC.state_digest.stall_warnings ?? []).filter((w) => w.includes("链停滞")).length, 0, "非链主看不到链停滞告警");
});