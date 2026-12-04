// acc-62.delegate-presence-guard.test.ts — 派单面失位守卫（2026-12-04 常政批「批准」）。
//
// 背景：t-0427（2026-12-03 蓝屏全席离场）钓出——bus_delegate 投单历史上零在场校验
// （last_active_ms 消费方只有桥 idle.js 唤醒/催办面，opDelegate 不查），派给离场席＝
// 挂队列干等到租约过期（t-0427 实弹：过期自动销单无人知）。守卫＝**软警告不拒单**：
// to 为已知 agent 且其 last_active_ms（12-03 失位闸个体源，emit 挂刷）超 onlineWindowMs
// → 返回附 target_offline_warning；「提前派给将到场者」（跨时区/休息归来）是合法场景；
// last_active_ms 缺键（旧数据/从未活动）不判＝宁缺毋错（12-03 失位闸同款原则）。
// 锚＝mut-acc62 两发（阈值闸/stale 计算闸），看守第七行。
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

test("acc-62① 目标 last_active_ms 超 onlineWindowMs → 附 target_offline_warning 且单照常建", () => {
  B.last_active_ms = env.rt.now() - 700_000; // 11.6min 前最后业务活动（>600s 在线窗）
  const res = env.rt.opDelegate(A, { to: "B", intent: "守卫锚：派给超窗席位的单", workspace_root: WS() });
  assert.equal(res.ok, true, "软警告不拒单——单照投");
  assert.ok(res.target_offline_warning, "超窗 → 警告在场");
  assert.equal(res.target_offline_warning!.agent_id, "B");
  assert.equal(res.target_offline_warning!.last_active_ms, env.rt.now() - 700_000);
  assert.ok(res.target_offline_warning!.stale_ms > 600_000, "stale_ms 超窗");
  const wsKey = WS().replaceAll("\\", "/").toLowerCase();
  assert.ok([...env.rt.ws.get(wsKey)!.tasks.values()].some((t) => t.delegatee === "B"), "任务实体已建（投递不受守卫影响）");
});

test("acc-62② 目标活跃（窗内）→ 无警告字段", () => {
  B.last_active_ms = env.rt.now() - 30_000; // 30s 前（窗内）
  const res = env.rt.opDelegate(A, { to: "B", intent: "守卫锚：派给在窗席位的单", workspace_root: WS() });
  assert.equal(res.ok, true);
  assert.equal(res.target_offline_warning, undefined, "窗内 → 零字段（默认省略＝acc-35 预算口径）");
});

test("acc-62③ 目标 last_active_ms 缺键（旧数据/从未活动）→ 不判零警告（宁缺毋错）", () => {
  B.last_active_ms = undefined; // 旧 principals.json 无此键（12-03 起才写入）
  const res = env.rt.opDelegate(A, { to: "B", intent: "守卫锚：派给无活动记录席位", workspace_root: WS() });
  assert.equal(res.ok, true);
  assert.equal(res.target_offline_warning, undefined, "缺键不判——宁缺毋错（不因无数据而误警）");
});
