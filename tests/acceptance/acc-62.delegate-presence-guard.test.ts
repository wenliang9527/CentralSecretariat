// acc-62.delegate-presence-guard.test.ts — 派单面失位守卫·三级判据（2026-12-04 常政批「批准」；
// 判据三改同日：①质询「只能靠时间默认？不对吧」升检测级；②裁「10 分钟没接单来判断比较合适」
// 淘汰在线钟推断级——在线钟判「人活着」，人活着≠会接这张单（忙别的/没看总线＝假阴性），
// **目标名下的躺单才是「不接单」的直接证据**；③常政旨「二类三类开工」升第三级 bridge_stale）。
//
// 背景：t-0427（2026-12-03 蓝屏全席离场）钓出 bus_delegate 投单零在场校验。守卫三级：
// **detected（检测级）**＝target 在当值表（duty）零活跃条目——桥侧 judgeDutyEntry→probe 探活→
// isConclusiveDeath("sessionNotFound")→自动挂印 superseded 闭环的死实锤面；**bridge_stale（检测
// 级·第三级）**＝有活跃条目但桥心跳（bridge_seen_at）全停跳超窗——桥死则 6h 超时挂印无人执行、
// duty 时间冻结，detected 抓不到「桥死了的离场」（12-04 晨实锚）；**idle_queue（单侧证据级，
// 常政裁主判据）**＝目标名下有超 onlineWindowMs 无人认领的躺单（催办/通知单排除——非其接单
// 意愿证据）。三级互斥单出（bridge_stale 优先）。**软警告不拒单**；内存遍历零 token。
// 锚＝mut-acc62 三发。
import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { setupAccEnv, cleanupAccEnv, T0, type AccEnv } from "./helpers.js";
import { SCHEMA_VERSION } from "../../server/src/store.js";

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
/** 造 B 的活跃当值条目（守卫检测级——有此条目＝「当值在」；无＝桥探活挂印闭环的死实锤面） */
const checkinB = (): void => {
  env.rt.duty.duty.push({
    tag: "session-tag-demo",
    seat: "左相",
    at: new Date(env.rt.now()).toISOString(),
    by: "session-tag-demo",
    session_id: "session-acc62-b",
    agent_id: "B",
  });
};
/** 直造一张派给 B 的躺单（status=ready 未认领，ageMs 可控——idle_queue 单侧证据；wsRoot 缺省＝ws1） */
const plantStaleTask = (ageMs: number, wsRoot?: string): string => {
  const now = env.rt.now();
  const wsKey = (wsRoot ?? WS()).replaceAll("\\", "/").toLowerCase();
  const ctx = env.rt.ws.get(wsKey)!;
  const id = `t-acc62-${Math.round(ageMs)}`;
  ctx.tasks.set(id, {
    task_id: id,
    workspace_root: ctx.root,
    depth: 0,
    status: "ready",
    intent: "守卫锚躺单",
    delegator: "A",
    delegatee: "B",
    lease_epoch: 0,
    active_files: [],
    ttl: 3_600_000,
    created_at: new Date(now - ageMs).toISOString(),
    last_activity_ms: now - ageMs,
    nudge_clock_at: now - ageMs,
    owner_history: [],
    artifacts: [],
    schema_version: SCHEMA_VERSION,
  });
  return id;
};

test("acc-62① 检测级：目标无活跃当值条目 → detected 警告（桥探活挂印闭环死实锤面）且单照常建", () => {
  const res = env.rt.opDelegate(A, { to: "B", intent: "守卫锚：派给无当值席位", workspace_root: WS() });
  assert.equal(res.ok, true, "软警告不拒单——单照投");
  assert.ok(res.target_offline_warning, "无当值条目 → 警告在场");
  assert.equal(res.target_offline_warning!.level, "detected", "检测级（桥探活闭环，非时间推断）");
  assert.equal(res.target_offline_warning!.reason, "no_active_duty");
  const wsKey = WS().replaceAll("\\", "/").toLowerCase();
  assert.ok([...env.rt.ws.get(wsKey)!.tasks.values()].some((t) => t.delegatee === "B"), "任务实体已建（投递不受守卫影响）");
});

test("acc-62② idle_queue 单侧证据级：目标当值在但名下有超窗躺单 → 警告附最老躺单 id＋躺龄", () => {
  checkinB();
  B.last_active_ms = env.rt.now(); // 在线钟故意新鲜——证明判据已不依赖在线钟（常政裁「人活着≠会接单」）
  const staleId = plantStaleTask(700_000); // 名下躺单 11.6min（>600s 窗）
  const res = env.rt.opDelegate(A, { to: "B", intent: "守卫锚：派给名下有躺单席位", workspace_root: WS() });
  assert.equal(res.ok, true);
  assert.ok(res.target_offline_warning, "躺单证据 → 警告在场");
  assert.equal(res.target_offline_warning!.level, "idle_queue", "单侧证据级");
  assert.equal(res.target_offline_warning!.reason, "unclaimed_backlog");
  assert.equal(res.target_offline_warning!.oldest_task_id, staleId, "最老躺单 id 附警告");
  assert.ok(res.target_offline_warning!.oldest_unclaimed_ms! > 600_000, "躺龄超窗");
});

test("acc-62③ 躺单未超窗 → 零警告（10 分钟没接单才判，常政裁）", () => {
  checkinB();
  plantStaleTask(30_000); // 名下躺单 30s（窗内）
  const res = env.rt.opDelegate(A, { to: "B", intent: "守卫锚：派给躺单新鲜席位", workspace_root: WS() });
  assert.equal(res.ok, true);
  assert.equal(res.target_offline_warning, undefined, "未超窗不判");
});

test("acc-62④ 催办/通知单不算躺单证据（排除 nudge 单——非接单意愿）", () => {
  checkinB();
  const id = plantStaleTask(700_000);
  const wsKey = WS().replaceAll("\\", "/").toLowerCase();
  env.rt.ws.get(wsKey)!.tasks.get(id)!.nudge = true; // 同一张躺单标记为催办单
  const res = env.rt.opDelegate(A, { to: "B", intent: "守卫锚：名下只有催办单", workspace_root: WS() });
  assert.equal(res.target_offline_warning, undefined, "催办单不构成接单意愿证据 → 不警");
});

test("acc-62⑤ 当值在且名下无躺单 → 零警告（last_active_ms 缺键不参与本判据＝宁缺毋错）", () => {
  checkinB();
  B.last_active_ms = undefined;
  const res = env.rt.opDelegate(A, { to: "B", intent: "守卫锚：派给干净席位", workspace_root: WS() });
  assert.equal(res.ok, true);
  assert.equal(res.target_offline_warning, undefined);
});

test("acc-62⑦ 池席（左相 P1-1 修）：池点卯后 occupancy 在席 → 不判 detected；名下躺单超窗 → idle_queue 正常进入", () => {
  env.rt.opCheckin(B, { seat: "池访客", workspace: WS() }); // 池点卯——只写 pool.occupancy 零 duty 条目（修前此处恒误判 detected「已证死」，现网 mimo/codex 实弹）
  const res1 = env.rt.opDelegate(A, { to: "B", intent: "守卫锚：派给池席干净席", workspace_root: WS() });
  assert.equal(res1.ok, true);
  assert.equal(res1.target_offline_warning, undefined, "池 occupancy 命中双源 → 不判 detected（修前恒假）");
  const staleId = plantStaleTask(700_000); // 池席名下躺单 11.6min
  const res2 = env.rt.opDelegate(A, { to: "B", intent: "守卫锚：池席名下躺单", workspace_root: WS() });
  assert.equal(res2.target_offline_warning!.level, "idle_queue", "单侧判据对池席正常进入（修前 else 分支永不达）");
  assert.equal(res2.target_offline_warning!.oldest_task_id, staleId);
});

test("acc-62⑧ 跨区范围（左相 P2-1 修）：躺单在目标 workspace_roots 之外 → 不可见不泄漏（acc-47 暴露阶梯）", () => {
  checkinB();
  env.rt.join(A, env.ws("ws2")); // 注册 ws2 ctx（A 观测面；B 未 join ws2——B 的 workspace_roots 不含它）
  const wsKey2 = env.ws("ws2").replaceAll("\\", "/").toLowerCase();
  const leakId = plantStaleTask(700_000, env.ws("ws2")); // 躺单落在 ws2（目标范围外）
  assert.equal(env.rt.ws.get(wsKey2)!.tasks.get(leakId)!.delegatee, "B", "躺单确在 ws2 且派给 B");
  const res = env.rt.opDelegate(A, { to: "B", intent: "守卫锚：目标范围外躺单", workspace_root: WS() });
  assert.equal(res.ok, true);
  assert.equal(res.target_offline_warning, undefined, "B roots 外的躺单不进扫面（修前 rt2.ws 全库扫＝泄漏 oldest_task_id）");
});

test("acc-62⑥ 常政补裁：名下有在飞在干活（claimed）→ 躺单只是排队不判 idle_queue（没接单的前提是没有正在处理任务）", () => {
  checkinB();
  plantStaleTask(700_000); // 名下躺单 11.6min
  const wsKey = WS().replaceAll("\\", "/").toLowerCase();
  const now = env.rt.now();
  env.rt.ws.get(wsKey)!.tasks.set("t-acc62-inflight", {
    task_id: "t-acc62-inflight",
    workspace_root: env.rt.ws.get(wsKey)!.root,
    depth: 0,
    status: "claimed", // 在飞在干活
    intent: "守卫锚在飞单",
    delegator: "A",
    delegatee: "B",
    lease_epoch: 1,
    lease_owner: "B",
    lease_expires: now + 600_000, // 租约活
    active_files: [],
    ttl: 3_600_000,
    created_at: new Date(now - 60_000).toISOString(),
    last_activity_ms: now - 30_000,
    nudge_clock_at: now - 60_000,
    owner_history: [],
    artifacts: [],
    schema_version: SCHEMA_VERSION,
  });
  const res = env.rt.opDelegate(A, { to: "B", intent: "守卫锚：派给在飞干活席位", workspace_root: WS() });
  assert.equal(res.ok, true);
  assert.equal(res.target_offline_warning, undefined, "在飞在干活＝躺单是排队不警（常政补裁）");
});

test("acc-62⑨ 检测级·第三级 bridge_stale：当值在但桥心跳停跳超窗 → 警告附停龄最长条目 seat/tag/停跳时长（互斥单出优先于 idle_queue）", () => {
  checkinB();
  env.rt.duty.duty[0]!.bridge_seen_at = new Date(env.rt.now() - 700_000).toISOString(); // 心跳停 11.6min（>600s 窗）＝桥死→6h 挂印无人执行→duty 冻结，detected 抓不到（12-04 晨实锚形态）
  plantStaleTask(700_000); // 名下躺单也超窗——验证 bridge_stale 优先（更强的席状态证据）
  const res = env.rt.opDelegate(A, { to: "B", intent: "守卫锚：桥心跳停跳", workspace_root: WS() });
  assert.equal(res.ok, true, "软警告不拒单");
  assert.equal(res.target_offline_warning!.level, "bridge_stale", "第三级（detected 已知边界销账）");
  assert.equal(res.target_offline_warning!.reason, "bridge_heartbeat_stale");
  assert.equal(res.target_offline_warning!.oldest_entry_seat, "左相", "停龄最长条目 seat 附告");
  assert.equal(res.target_offline_warning!.oldest_entry_tag, "session-tag-demo", "tag 附告");
  assert.ok(res.target_offline_warning!.stale_for_ms! > 600_000, "停跳时长超窗");
  assert.equal(res.target_offline_warning!.oldest_task_id, undefined, "互斥单出：bridge_stale 优先，不再附 idle_queue 字段");
});

test("acc-62⑩ bridge_stale 双不判面：任一条目心跳新鲜不判（一座活桥在＝单可能被接）；心跳键缺省（旧条目）不判＝宁漏勿假", () => {
  checkinB();
  env.rt.duty.duty[0]!.bridge_seen_at = new Date(env.rt.now() - 30_000).toISOString(); // 心跳新鲜（30s 前 tick）
  const res1 = env.rt.opDelegate(A, { to: "B", intent: "守卫锚：心跳新鲜", workspace_root: WS() });
  assert.equal(res1.ok, true);
  assert.equal(res1.target_offline_warning, undefined, "心跳新鲜 → 桥活 → 不判 bridge_stale");
  env.rt.duty.duty[0]!.bridge_seen_at = undefined; // 旧桥没写过心跳（缺键＝零可判条目）
  const res2 = env.rt.opDelegate(A, { to: "B", intent: "守卫锚：无心跳数据", workspace_root: WS() });
  assert.equal(res2.target_offline_warning, undefined, "零可判条目 → 不判（宁漏勿假——缺数据不推断）");
});
