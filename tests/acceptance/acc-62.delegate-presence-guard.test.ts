// acc-62.delegate-presence-guard.test.ts — 派单面失位守卫·两级判据（2026-12-04 常政批「批准」；
// 同日升两级——常政质询「只能靠时间默认？不对吧」：时间窗是推断不是检测，桥侧本有探活挂印闭环）。
//
// 背景：t-0427（2026-12-03 蓝屏全席离场）钓出——bus_delegate 投单历史上零在场校验，派给离场席＝
// 挂队列干等到租约过期。守卫两级：**detected（检测）**＝target 在当值表（duty）零活跃条目——桥侧
// judgeDutyEntry 时间窗扳机→probe 探活→isConclusiveDeath("sessionNotFound") 定死→自动挂印
// superseded 闭环的死实锤面；**inferred（推断）**＝当值条目在但 last_active_ms（12-03 失位闸个体
// 源）超 onlineWindowMs（人挂着 tag 久无动作的探活间隙盲窗，时间扳机级）。**软警告不拒单**；
// last_active_ms 缺键不判细节字段＝宁缺毋错。锚＝mut-acc62 两发（检测级开关/推断级阈值闸）。
import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { setupAccEnv, cleanupAccEnv, T0, type AccEnv } from "./helpers.js";

let env: AccEnv;
let A: ReturnType<AccEnv["principal"]>;
let B: ReturnType<AccEnv["principal"]>;

beforeEach(() => {
  env = setupAccEnv([
    { id: "A", ide: "zcode", token: "tok-A" },
    { id: "B", ide: "dsh", token: "tok-B" },
  ]);
  env.rt.principals.issued = [
    { ide: "zcode", name: "bus-zcode", token: "tok-A", agent_id: "A", at: new Date(T0).toISOString() },
    { ide: "dsh", name: "bus-dsh", token: "tok-B", agent_id: "B", at: new Date(T0).toISOString() },
  ];
  env.rt.savePrincipals();
  A = env.principal("A");
  B = env.principal("B");
  env.rt.join(A, env.ws("ws1"));
  env.rt.join(B, env.ws("ws1"));
});

afterEach(() => cleanupAccEnv(env));

const WS = (): string => env.ws("ws1");
/** 造 B 的活跃当值条目（守卫第二级检测面——有此条目＝「当值在」；无＝桥探活挂印闭环的死实锤面） */
const checkinB = (): void => {
  env.rt.duty.duty.push({
    tag: "dsh-20261204-a",
    seat: "左相",
    at: new Date(env.rt.now()).toISOString(),
    by: "dsh-20261204-a",
    session_id: "session-acc62-b",
    agent_id: "B",
  });
};

test("acc-62① 检测级：目标无活跃当值条目 → detected 警告（桥探活挂印闭环死实锤面）且单照常建", () => {
  B.last_active_ms = env.rt.now() - 700_000;
  const res = env.rt.opDelegate(A, { to: "B", intent: "守卫锚：派给无当值席位", workspace_root: WS() });
  assert.equal(res.ok, true, "软警告不拒单——单照投");
  assert.ok(res.target_offline_warning, "无当值条目 → 警告在场");
  assert.equal(res.target_offline_warning!.level, "detected", "检测级（非时间推断）");
  assert.equal(res.target_offline_warning!.reason, "no_active_duty");
  assert.equal(res.target_offline_warning!.agent_id, "B");
  const wsKey = WS().replaceAll("\\", "/").toLowerCase();
  assert.ok([...env.rt.ws.get(wsKey)!.tasks.values()].some((t) => t.delegatee === "B"), "任务实体已建（投递不受守卫影响）");
});

test("acc-62② 检测级·last_active_ms 缺键 → detected 警告但时间细节字段省略（宁缺毋错）", () => {
  B.last_active_ms = undefined;
  const res = env.rt.opDelegate(A, { to: "B", intent: "守卫锚：派给无当值且无活动记录席位", workspace_root: WS() });
  assert.equal(res.target_offline_warning!.level, "detected");
  assert.equal(res.target_offline_warning!.last_active_ms, undefined, "缺键不附时间细节");
  assert.equal(res.target_offline_warning!.stale_ms, undefined);
});

test("acc-62③ 推断级：当值条目在但 last_active_ms 超 onlineWindowMs → inferred 警告（探活间隙盲窗的时间扳机）", () => {
  checkinB();
  B.last_active_ms = env.rt.now() - 700_000; // 当值在（tag 活着）但 11.6min 无业务动作
  const res = env.rt.opDelegate(A, { to: "B", intent: "守卫锚：派给挂着 tag 久无动作席位", workspace_root: WS() });
  assert.equal(res.ok, true);
  assert.ok(res.target_offline_warning, "超窗 → 警告在场");
  assert.equal(res.target_offline_warning!.level, "inferred", "推断级（当值在、时间扳机）");
  assert.equal(res.target_offline_warning!.reason, "stale_activity");
  assert.ok(res.target_offline_warning!.stale_ms! > 600_000, "stale_ms 超窗");
});

test("acc-62④ 当值在且窗内活跃 → 零警告字段（默认省略＝acc-35 预算口径）", () => {
  checkinB();
  B.last_active_ms = env.rt.now() - 30_000;
  const res = env.rt.opDelegate(A, { to: "B", intent: "守卫锚：派给在窗席位", workspace_root: WS() });
  assert.equal(res.ok, true);
  assert.equal(res.target_offline_warning, undefined);
});

test("acc-62⑤ 当值在但 last_active_ms 缺键（旧数据）→ 不判零警告（宁缺毋错）", () => {
  checkinB();
  B.last_active_ms = undefined;
  const res = env.rt.opDelegate(A, { to: "B", intent: "守卫锚：派给有当值无活动记录席位", workspace_root: WS() });
  assert.equal(res.ok, true);
  assert.equal(res.target_offline_warning, undefined, "缺键不判——不因无数据而误警");
});
