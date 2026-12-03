// acc-61.directed-nudge.test.ts — 甲案定向催办面（IDE 关闭检测批·2026-12-03 常政御批「批准」
// 承左相 t-0421 他案一＋P1-3 受众修正）：①c 从链单扩到**定向单**——建单 30min 无人认领即催
// （阈值独立于链面 5min，可配 directed_nudge_timeout_ms）、每受方同时在飞定向催办 ≤2 防洪水闸、
// 撤销面 parent-based 对定向单同样生效；断租双通报——受方通知单之外派方收【断租通报】
//（「报给死者」洞的受众修正；system/自派不双发）。
//
// 变异锚（施工日亲验红）：M1=①c 条件回滚 chain-only → 本卷①②红；M2=去每受方在飞上限 → 本卷②红；
// M3=告警①受众回滚单方 → acc-33 委派方断言红；M4=断租通报单删除 → 本卷③红。
import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { setupAccEnv, cleanupAccEnv, T0, type AccEnv } from "./helpers.js";
import { DEFAULTS, type Task } from "../../server/src/store.js";

let env: AccEnv;
let A: ReturnType<AccEnv["principal"]>;
let B: ReturnType<AccEnv["principal"]>;

beforeEach(() => {
  env = setupAccEnv([
    { id: "A", ide: "zcode", token: "tok-A" },
    { id: "B", ide: "dsh", token: "tok-B" },
  ]);
  A = env.principal("A");
  B = env.principal("B");
  env.rt.join(A, env.ws("ws1"));
  env.rt.join(B, env.ws("ws1"));
});

afterEach(() => cleanupAccEnv(env));

const WS = (): string => env.ws("ws1");
function ctxOf() {
  return env.rt.ws.get(WS().replaceAll("\\", "/").toLowerCase())!;
}
function allTasks(): Task[] {
  return [...ctxOf().tasks.values()];
}
function nudgeOf(srcTaskId: string): Task[] {
  return allTasks().filter((t) => t.nudge === true && t.lease_notice !== true && t.parent_id === srcTaskId);
}
/** 回拨计时基（acc 时钟冻结惯例：now 恒 T0，idleBase 回拨即「已等待 N 分钟」） */
function backdate(taskId: string, minutes: number): void {
  const t = ctxOf().tasks.get(taskId);
  assert.ok(t, `任务应存在：${taskId}`);
  t.created_at = new Date(T0 - minutes * 60000).toISOString();
  t.last_activity_ms = T0 - minutes * 60000;
  t.nudge_clock_at = T0 - minutes * 60000;
}
const DIR_MIN = DEFAULTS.directedNudgeTimeoutMs / 60000;

// ══════════════════════════════════════════════════════════════════════════
// ① 触发＋形状＋阈值独立（30min 定向 ≠ 5min 链面）
// ══════════════════════════════════════════════════════════════════════════
test("acc-61①：定向单 30min 无人认领 → 定向催办单（intent 含派单方）；11min 只告警不催；源单重领→催办撤销", () => {
  const d = env.rt.opDelegate(A, { to: "B", intent: "定向催办验证", workspace_root: WS() });
  // 11min：过告警①阈（10min）但未到催办阈（30min）——两面对定向单的阈值阶梯
  backdate(d.task_id, 11);
  env.rt.scan();
  assert.equal(nudgeOf(d.task_id).length, 0, "11min 未到 30min 阈值不催");
  const stB = env.rt.opStatus(B, { workspace_root: WS() });
  assert.ok((stB.state_digest.stall_warnings ?? []).some((s) => s.includes("无人认领")), "受方视角告警①在（10min 阈）");
  const stA = env.rt.opStatus(A, { workspace_root: WS() });
  assert.ok((stA.state_digest.stall_warnings ?? []).some((s) => s.includes("疑似未消费")), "派方视角告警①在（受众修正）");

  // 到定向阈值：催办单建
  backdate(d.task_id, DIR_MIN + 1);
  env.rt.scan();
  const n = nudgeOf(d.task_id);
  assert.equal(n.length, 1, `应建 1 张定向催办单（实得 ${n.length}）`);
  const nudge = n[0]!;
  assert.equal(nudge.nudge, true, "顶层 nudge:true");
  assert.equal(nudge.delegator, "system", "delegator=system（不占 owner 语义）");
  assert.equal(nudge.delegatee, "B", "催办对象＝受方");
  assert.equal(nudge.chain, undefined, "不带 chain（不继承链豁免）");
  assert.equal(nudge.status, "ready", "催办单 ready");
  assert.match(nudge.intent, /定向单/, "intent 点明定向单（区别于链单文案）");
  assert.match(nudge.intent, /派单 A/, "intent 点明派单方（派方可溯——池乙边界：派方人可见）");
  assert.match(nudge.intent, /30 分钟/, "文案带 30min 阈值实测值");
  assert.match(nudge.intent, /请认领接手/, "文案含认领指引（可行动）");
  assert.ok(!/急停|cancel/.test(nudge.intent), "文案不得指向急停/cancel（A-2 同款——受方无此权限）");
  // created 行：payload.to＝受方（唤醒链据此投递）；定向单不带 chain_root
  const raw = fs.readFileSync(path.join(WS(), ".agent-bus", "events.jsonl"), "utf8");
  const rows = raw.split("\n").filter((l) => l.includes('"task.created"') && l.includes(nudge.task_id)).map((l) => JSON.parse(l));
  assert.equal(rows.length, 1, "催办单恰一条 created 行");
  assert.equal(rows[0]!.payload.to, "B", "payload.to＝受方");
  assert.equal(rows[0]!.payload.chain_root, undefined, "定向催办不带 chain_root（链单专有）");

  // 源单重领 → 撤销面（parent-based）对定向催办同样生效
  env.rt.opClaim(B, { task_id: d.task_id, workspace_root: WS() });
  env.rt.scan();
  assert.equal(nudgeOf(d.task_id)[0]!.status, "cancelled", "源单重领→催办自动撤销");
});

// ══════════════════════════════════════════════════════════════════════════
// ② 每受方同时在飞定向催办 ≤2（防洪水闸）
// ══════════════════════════════════════════════════════════════════════════
test("acc-61②：同受方三张源单到点——前两张催、第三张被上限闸住；在飞清空后恢复", () => {
  const d1 = env.rt.opDelegate(A, { to: "B", intent: "源单一", workspace_root: WS() });
  const d2 = env.rt.opDelegate(A, { to: "B", intent: "源单二", workspace_root: WS() });
  const d3 = env.rt.opDelegate(A, { to: "B", intent: "源单三", workspace_root: WS() });
  for (const d of [d1, d2, d3]) backdate(d.task_id, DIR_MIN + 1);
  env.rt.scan();
  // 同轮逐任务判：处理 d1 时在飞 0→建；d2 时 1→建；d3 时 2→闸
  assert.equal(nudgeOf(d1.task_id).length, 1, "源单一催（在飞 0<2）");
  assert.equal(nudgeOf(d2.task_id).length, 1, "源单二催（在飞 1<2）");
  assert.equal(nudgeOf(d3.task_id).length, 0, "源单三被每受方上限闸住（在飞 2）");
  // 在飞清空（直改内存态终态化 nudge1——acc 惯例）→ 恢复
  const n1 = nudgeOf(d1.task_id)[0]!;
  n1.status = "cancelled";
  n1.lease_owner = undefined;
  n1.lease_expires = undefined;
  env.rt.scan();
  assert.equal(nudgeOf(d3.task_id).length, 1, "在飞清空后源单三恢复催办");
});

// ══════════════════════════════════════════════════════════════════════════
// ③ 断租双通报：受方通知单之外派方收【断租通报】；自派不双发
// ══════════════════════════════════════════════════════════════════════════
test("acc-61③：断租（delegator≠受方）→ 受方【断租通知】＋派方【断租通报】双张；自派只一张", () => {
  const d = env.rt.opDelegate(A, { to: "B", intent: "断租通报验证", workspace_root: WS() });
  env.rt.opClaim(B, { task_id: d.task_id, workspace_root: WS(), lease_ms: 3_600_000 });
  const t = ctxOf().tasks.get(d.task_id)!;
  t.lease_expires = T0 - 1000; // 压租约过期 → scan① 断租
  env.rt.scan();
  const notices = allTasks().filter((x) => x.nudge === true && x.lease_notice === true && x.parent_id === d.task_id);
  assert.equal(notices.length, 2, `应两张通报（受方＋派方），实得 ${notices.length}`);
  const toHolder = notices.find((x) => x.delegatee === "B")!;
  const toDelegator = notices.find((x) => x.delegatee === "A")!;
  assert.match(toHolder.intent, /【断租通知】你认领的/, "受方版原文案不变（回归锚）");
  assert.match(toDelegator.intent, /【断租通报】你派给 B 的/, "派方版文案点名派出关系");
  assert.match(toDelegator.intent, /可复核改派或撤单/, "派方版给派方可做的事");
  assert.equal(toDelegator.delegator, "system", "通报单 delegator=system（不占 owner 语义）");
  assert.equal(toDelegator.ttl, DEFAULTS.nudgeTtlMs, "通报单 15min 自灭（提醒非待办）");
  // created 行带 lease_notice_kind=delegator（审计区分）
  const raw = fs.readFileSync(path.join(WS(), ".agent-bus", "events.jsonl"), "utf8");
  const rows = raw.split("\n").filter((l) => l.includes('"task.created"') && l.includes(toDelegator.task_id)).map((l) => JSON.parse(l));
  assert.equal(rows.length, 1, "派方通报恰一条 created 行");
  assert.equal(rows[0]!.lease_notice, true, "审计标记走事件顶层");
  assert.equal(rows[0]!.payload.lease_notice_kind, "delegator", "payload 带 lease_notice_kind=delegator");

  // 自派防双发（guard 分支——opDelegate 拒 to=self【VALIDATION bus.ts:1936】，守卫属防御面：
  // 内存播种 delegator=受方 的形态验证「同席不双发」）
  const d2 = env.rt.opDelegate(A, { to: "B", intent: "自派形态播种", workspace_root: WS() });
  env.rt.opClaim(B, { task_id: d2.task_id, workspace_root: WS(), lease_ms: 3_600_000 });
  const t2 = ctxOf().tasks.get(d2.task_id)!;
  t2.delegator = "B"; // 播种：delegator=prevOwner（自派同席形态）
  t2.lease_expires = T0 - 1000;
  env.rt.scan();
  const notices2 = allTasks().filter((x) => x.nudge === true && x.lease_notice === true && x.parent_id === d2.task_id);
  assert.equal(notices2.length, 1, `自派形态只一张（实得 ${notices2.length}）`);
  assert.equal(notices2[0]!.delegatee, "B", "且是受方版（原文案）");
});
