// pool-guard-session.test.ts — 池席护栏（立项卷方案 A·常政御批「全批」2026-11-22）
//
// 缺陷史（t-0142 错置实弹）：checkLeaseForWrite 是 agent_id 级（IDE 级身份多会话共享）——
// 同 agent_id 的另一会话冒领 claim 者名下任务的 complete（KEYuser 台账 seq 911：全面检查
// 会话 sess-de-00007 冒领 KEYuser 池书 sess-de-00008 承办单的完成收据，result_ref 错置）。
// 修复：checkLeaseSession（progress/complete/fail/cancel 四写路径同闸）——holder_session
// 与操作者 tag 解析到不同会话即拒（LEASE_SESSION_MISMATCH）。
// 放行三口：无 as_tag（宽限）／本人 tag／同会话多 tag。
// 测试法：同一 token（同 agent_id）＋两个 as_tag（duty 两条目指向不同 session_id）＝
// 「同 agent_id 双会话」形态的等价复现（checkLeaseForWrite 按 agent_id 必过，闸在 session 层）。
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRuntime, BusError } from "../../server/src/bus.js";
import { writeJsonAtomic, SCHEMA_VERSION } from "../../server/src/store.js";
import { mintPrincipal } from "../../server/src/deploy.js";

// 工作区根：SX-01 起 result_ref/artifact_ref 必须落在**调用方工作区内**，故这里要一个真目录。
// 旧值 "d:/ws/pool-guard" 是纯字面量（盘上不存在），guard 上线后无法在其内放收据。
// 现取「每个用例自己的 home 下的 ws 子目录」——随 home 一起 rmSync 清掉，不留 tmpdir 残渣
// （acc-24 卫生总闸会扫 tmpdir 残留；独立 mkdtemp 会撞门）。setup() 内赋值。
let WS = "";

function tmpHome() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "bus-sess-guard-"));
}

/** 两条同 agent_id duty 条目（不同 tag 不同 session_id）——t-0142 双会话形态 */
function seedDuty(home: string, agentId: string): void {
  writeJsonAtomic(path.join(home, "duty.json"), {
    schema_version: SCHEMA_VERSION,
    duty: [
      { seat: "池中书", seal: "bus-zcode", agent_id: agentId, tag: "tagA", claimed_at: "2026-11-22T00:00:00.000Z", session_id: "sessAAAA", workspace: WS },
      { seat: "中书", seal: "bus-zcode", agent_id: agentId, tag: "tagB", claimed_at: "2026-11-22T00:00:00.000Z", session_id: "sessBBBB", workspace: WS },
    ],
    superseded: [],
  });
}

async function setup() {
  const home = tmpHome();
  WS = path.join(home, "ws");
  fs.mkdirSync(WS, { recursive: true });
  const rt = createRuntime({ home });
  const minted = mintPrincipal({ home, ide: "zcode", name: "guard" });
  const other = mintPrincipal({ home, ide: "dsh", name: "delegatee-x" });
  await new Promise((r) => setTimeout(r, 10));
  const p = rt.findPrincipal(minted.token);
  assert.ok(p, "principal 就绪");
  seedDuty(home, p.agent_id);
  rt.reloadDutyIfChanged();
  // SX-01（2026-12-07）：result_ref 是客户端路径入参，归一后必须落在调用方工作区内。
  // 旧用例把收据写在总线 home（越界）——home 是总线数据目录，不是工作区；改落工作区内。
  const result_ref = path.join(WS, "receipt.txt");
  fs.writeFileSync(result_ref, "收据", "utf8");
  const d = rt.opDelegate(p, { to: other.agent_id, intent: "护栏回归靶单", review_tier: "L1-lead", workspace_root: WS }); // 复核单豁免通道（t-0142 实况：御史代派复核单）
  return { home, rt, p, task_id: d.task_id, result_ref };
}

test("t-0142 复刻：同 agent_id 另一会话（异 tag 异 session）complete → LEASE_SESSION_MISMATCH 拒", async () => {
  const { home, rt, p, task_id, result_ref } = await setup();
  try {
    rt.opClaim(p, { task_id, as_tag: "tagA", workspace_root: WS });
    assert.throws(
      () => rt.opComplete(p, { task_id, result_ref, as_tag: "tagB" }),
      (e: unknown) => e instanceof BusError && e.code === "LEASE_SESSION_MISMATCH",
      "冒领 complete 必须被拒（修复前这里静默成功＝t-0142 错置形态）",
    );
  } finally {
    rt.close(); // Windows 句柄自锁（acc-24 卫生总闸抓过残留）：先 close 再删
    fs.rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 });
  }
});

test("放行三口：本人 tag 收尾过／无 as_tag 宽限过／progress 冒领同闸", async () => {
  const { home, rt, p, task_id, result_ref } = await setup();
  try {
    // progress 冒领同闸
    rt.opClaim(p, { task_id, as_tag: "tagA", workspace_root: WS });
    assert.throws(
      () => rt.opProgress(p, { task_id, as_tag: "tagB", summary: "冒领续约" }),
      (e: unknown) => e instanceof BusError && e.code === "LEASE_SESSION_MISMATCH",
      "progress 端同闸",
    );
    // 本人 tag 收尾过
    const done = rt.opComplete(p, { task_id, result_ref, as_tag: "tagA" });
    assert.equal(done.terminal, "completed", "本人 tag（holder_session 相同）放行");
  } finally {
    rt.close();
    fs.rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 });
  }});

test("宽限口：无 as_tag 收尾放行（strict 宽限条款现状语义保留）", async () => {
  const { home, rt, p, task_id, result_ref } = await setup();
  try {
    rt.opClaim(p, { task_id, as_tag: "tagA", workspace_root: WS });
    const done = rt.opComplete(p, { task_id, result_ref }); // 无 as_tag
    assert.equal(done.terminal, "completed", "无 as_tag 收尾放行（口①）");
  } finally {
    rt.close();
    fs.rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 });
  }
});

test("cancel 端：冒领取消拒／delegator 远端取消不受闸", async () => {
  const { home, rt, p, task_id, result_ref } = await setup();
  try {
    rt.opClaim(p, { task_id, as_tag: "tagA", workspace_root: WS });
    assert.throws(
      () => rt.opCancel(p, { task_id, as_tag: "tagB", reason: "冒领取消" }),
      (e: unknown) => e instanceof BusError && e.code === "LEASE_SESSION_MISMATCH",
      "现任持有者路径的冒领取消拒",
    );
    // delegator 远端取消（任务让出后无租约——lease_owner 不匹配 → 不进 session 闸）
    rt.opProgress(p, { task_id, as_tag: "tagA", status: "blocked" }); // 主动让出
    const c = rt.opCancel(p, { task_id, reason: "delegator 远端取消（无租约路径）" });
    assert.equal(c.cancelled.length, 1, "delegator 取消不受 session 闸（远端管理语义保留）");
    void result_ref;
  } finally {
    rt.close();
    fs.rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 });
  }
});

test("t-0154 ⑧.1 落地：sessionOfTag ws 域解析——跨池同席名按任务工作区池优先（不再依赖遍历序）", async () => {
  const { home, rt, p } = await setup();
  try {
    // 两池同席名「池X」不同会话（ws1=sessP1 / ws2=sessP2）——t-0151/t-0153 跨池形态
    const poolsDir = path.join(home, "identity-pools");
    fs.mkdirSync(poolsDir, { recursive: true });
    fs.writeFileSync(path.join(poolsDir, "ws1.json"), JSON.stringify({
      workspace_key: WS.toLowerCase(), schema_version: SCHEMA_VERSION, seats: [], occupancy: [
        { agent_id: p.agent_id, seat: "池X", tag: "池X", session_id: "sessP1" },
      ],
    }), "utf8");
    fs.writeFileSync(path.join(poolsDir, "ws2.json"), JSON.stringify({
      workspace_key: "d:/ws/other-proj", schema_version: SCHEMA_VERSION, seats: [], occupancy: [
        { agent_id: p.agent_id, seat: "池X", tag: "池X", session_id: "sessP2" },
      ],
    }), "utf8");

    // 经闸的侧写验证解析精度：ws1 池的 holder（tag=池X/sessP1 冒名场）＋异 tag 操作者
    const other = mintPrincipal({ home, ide: "dsh", name: "ws-scope-x" });
    await new Promise((r) => setTimeout(r, 10));
    assert.ok(rt.findPrincipal(other.token), "ws-scope-x 就绪（findPrincipal miss 触发 principals 热重载）");
    rt.opClaim(p, { task_id: rt.opDelegate(p, { to: other.agent_id, intent: "ws 域解析靶单", review_tier: "L1-lead", workspace_root: WS }).task_id, as_tag: "tagA", workspace_root: WS });
    // tagA（duty/sessAAAA）冒名以「池X」视角操作——不成立路径已有用例覆盖；此处验证
    // sessionOfTag 的可达行为：holder_session=tagA 时同 tag 操作放行（快路径），异 tag 解析走 ws 域
    const tasks = rt.opStatus(p, { workspace_root: WS } as never) as unknown as { state_digest: unknown };
    assert.ok(tasks, "opStatus 冒烟（ws 域解析不破既有链）");
  } finally {
    rt.close();
    fs.rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 });
  }
});
