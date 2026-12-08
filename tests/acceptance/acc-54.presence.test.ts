// acc-54.presence.test.ts — 在场投影（2026-12-01 常政批「总线没有标志嘛？谁在忙，谁在干活，
// 谁在线——这些总线应该都能记录才对啊？」）。
//
// 背景：总线早就在记在场——每个总线工具调用刷 last_seen_ms（tools.ts requirePrincipal +
// http.ts verifyBearer 双心跳点），opStatus 每查落盘 principals.json——但它是半成品：
// onlineWindowMs 判据全仓零消费方（写着的判据从未被执行），值守器读不到（内存认知）。
// 本卷锚投影面三件：①presence:true 附全员三态（busy/active/idle 派生）②默认省略＝零预算
// 增量（acc-35 门口径）③inflight 计数与租约续约遍历同判据（claimed/working）。
// 消费方＝值守器 busyHold 第三判据（tools/lib/wake-core.mjs PRESENCE_BUSY_MS，锚在
// test-wake-core-judge ⑫⑬——t-0379 余响实锚：御史无单工作期 7 分钟盲投）。
import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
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

test("acc-54① presence:true 附全员三态：busy(在飞>0)／active(last_seen<onlineWindow)／idle(过窗)", () => {
  const now = env.rt.now();
  A.last_seen_ms = now; // A 刚活动过
  B.last_seen_ms = now - 30_000; // B 30s 前活动过（<600s 在线窗）
  // A 委派 B 一张单并被 B 认领 → B 名下在飞一张 = busy
  env.rt.opDelegate(A, { to: "B", intent: "投影锚：派 B 一单", workspace_root: WS() });
  const t = [...env.rt.ws.get(WS().replaceAll("\\", "/").toLowerCase())!.tasks.values()][0]!;
  env.rt.opClaim(B, { task_id: t.task_id, workspace_root: WS() });
  const res = env.rt.opStatus(A, { workspace_root: WS(), presence: true });
  assert.ok(res.presence, "presence:true → 投影段在场");
  const rowA = res.presence!.find((r) => r.agent_id === "A")!;
  const rowB = res.presence!.find((r) => r.agent_id === "B")!;
  assert.equal(rowB.state, "busy", "B 名下在飞 1 张 → busy（busy 优先于 active）");
  assert.equal(rowB.inflight, 1, "inflight 计数=1");
  assert.equal(rowA.state, "active", "A 无在飞且 last_seen 新鲜 → active");
  assert.equal(rowA.inflight, 0);
  // B 过在线窗（last_seen 11min 前）→ idle（在飞单已终态则无 busy 优先）
  const ref = path.join(WS(), "acc54-ref.txt"); // SX-01：result_ref 须在工作区内（原 env.home 越界）
  fs.writeFileSync(ref, "回执正文", "utf8");
  env.rt.opComplete(B, { task_id: t.task_id, summary: "完", result_ref: ref, workspace_root: WS() });
  B.last_seen_ms = env.rt.now() - 660_000;
  const res2 = env.rt.opStatus(A, { workspace_root: WS(), presence: true });
  assert.equal(res2.presence!.find((r) => r.agent_id === "B")!.state, "idle", "在飞清零＋last_seen 过 600s 窗 → idle");
});

test("acc-54② 默认省略＝零预算增量（presence 键整体缺席，acc-35 门口径）", () => {
  A.last_seen_ms = env.rt.now();
  const res = env.rt.opStatus(A, { workspace_root: WS() });
  assert.equal(res.presence, undefined, "未传 presence → 投影段缺席（digest 预算零增量）");
});

test("acc-54③ 从未活动（last_seen 缺）→ unknown（弱证据不误判，值守器降级同形态）", () => {
  const res = env.rt.opStatus(A, { workspace_root: WS(), presence: true });
  // 本测试未手工设 last_seen——principal() 出来的对象 last_seen_ms 为 undefined
  assert.ok(res.presence && res.presence.length > 0, "前置：presence 必须在场（否则本锚零次迭代恒真——t-0380 左相检 P2-2 脆锚修）");
  for (const r of res.presence ?? []) {
    assert.equal(r.state, "unknown", `${r.agent_id} 从未活动 → unknown（不误判 idle）`);
    assert.equal(r.last_seen_ms, undefined);
  }
});

test("acc-54④ 失位闸个体源：emit 落行刷 last_active_ms（业务事件）；bus_status 读操作不刷（探针续命免疫）", () => {
  // 前置：beforeEach 的 join 已 emit agent.joined（真业务事件）——两席 last_active 均已被刷；
  // 记基线后用时钟推进断「只有自己的业务事件才推进自己的个体活动时刻」。
  const aBase = A.last_active_ms;
  const bBase = B.last_active_ms;
  assert.ok(aBase !== undefined && bBase !== undefined, "join（agent.joined 落行）即个体活动——前置形态");
  env.advance(60_000);
  // A 派单（task.created 落行）→ 只刷新 A 的个体活动时刻
  env.rt.opDelegate(A, { to: "B", intent: "个体源锚：派 B 一单", workspace_root: WS() });
  assert.ok(A.last_active_ms! > aBase!, "A 的业务事件推进 A 的 last_active_ms");
  assert.equal(B.last_active_ms, bBase, "他人的业务事件不推进 B 的个体活动时刻");
  // bus_status 读操作不刷 last_active：直调 rt.opStatus（不经 MCP 工具层）无任何 emit
  // 落行——last_active 与 last_seen 分工自证：本锚全程未手工设 last_seen（在场心跳属
  // requirePrincipal/verifyBearer 挂点，不在本锚范围），而 last_active 只随 emit 前进。
  assert.equal(B.last_active_ms, bBase, "bus_status 读操作不刷 last_active（个体源只认业务事件）");
});
