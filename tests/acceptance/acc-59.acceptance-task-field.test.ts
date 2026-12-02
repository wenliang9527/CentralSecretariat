// acc-59.acceptance-task-field.test.ts — 验收判据落 task 面（2026-12-02 堂议 t-0404 左相挖出修复）：
// bus_delegate 的 acceptance 此前只在 auto_next 链单落 chain.acceptance（opDelegate chainCfg 一处），
// Task 顶层无赋值——普通单静默丢弃（不报错不落账，全仓 0/138 条真实 intent 用过）、链单受方公开
// 投影也看不见。修复：建单时 acceptance 落 Task 顶层（TaskPublic＝Omit<Task,…> 投影自动透出，
// claim 返回体即见）；链单 chain.acceptance 照旧（spawnChainLink 继承源不动）。
// 基建坑同 acc-14/15 头注：seed 直改内存态，勿「写盘＋restart」（close() 内存态回写抹盘）。
import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { setupAccEnv, cleanupAccEnv, type AccEnv } from "./helpers.js";

let env: AccEnv;

beforeEach(() => {
  env = setupAccEnv([
    { id: "A", ide: "cursor", token: "tok-A" },
    { id: "B", ide: "zcode", token: "tok-B" },
    { id: "C", ide: "dsh", token: "tok-C" },
  ]);
});

afterEach(() => {
  cleanupAccEnv(env);
});

function joinAll(ws: string) {
  env.rt.join(env.principal("A"), env.ws(ws));
  env.rt.join(env.principal("B"), env.ws(ws));
  env.rt.join(env.principal("C"), env.ws(ws));
}

test("锚① 普通单 acceptance 落 task 面且 claim 投影可见（修复前：静默丢弃键不存在）", () => {
  joinAll("ws1");
  const A = env.principal("A");
  const B = env.principal("B");
  const d = env.rt.opDelegate(A, {
    to: "B",
    intent: "验收判据落面验证",
    acceptance: ["判据一：文件落盘", "判据二：测试绿"],
  });
  const c = env.rt.opClaim(B, { task_id: d.task_id });
  const t = c.task as { acceptance?: string[] };
  assert.deepEqual(
    t.acceptance,
    ["判据一：文件落盘", "判据二：测试绿"],
    "claim 返回 task.acceptance 可见（受方认领即见——修复前 undefined）",
  );
});

test("锚② 不带 acceptance 的普通单无该键（宁缺毋错，旧行逐字节兼容）", () => {
  joinAll("ws1");
  const A = env.principal("A");
  const B = env.principal("B");
  const d = env.rt.opDelegate(A, { to: "B", intent: "无判据单" });
  const c = env.rt.opClaim(B, { task_id: d.task_id });
  assert.equal("acceptance" in (c.task as object), false, "无键而非空数组");
});

test("锚③ 链单首单回归：chain.acceptance 照旧落链配置，首单 task 顶层同步落面（t-0406 P2-3 标题收窄：本锚只咬 opDelegate 建的首单）", () => {
  joinAll("ws1");
  const A = env.principal("A");
  const B = env.principal("B");
  const d = env.rt.opDelegate(A, {
    to: "B",
    intent: "链单 acceptance 回归锚",
    auto_next: true,
    reviewer: { to: "C" },
    acceptance: ["链判据"],
  });
  const c = env.rt.opClaim(B, { task_id: d.task_id });
  const t = c.task as { acceptance?: string[]; chain?: { acceptance?: string[] } };
  assert.deepEqual(t.chain?.acceptance, ["链判据"], "chain 配置照旧（spawnChainLink 继承源不动）");
  assert.deepEqual(t.acceptance, ["链判据"], "首单 task 顶层同步落面（修复前链单首单受方投影看不见）");
});

test("锚④ 链单接续单：spawnChainLink 代建单 acceptance 落 task 顶层＋chain 双面（t-0406 P2-3 修复面）", () => {
  joinAll("ws1");
  const A = env.principal("A");
  const B = env.principal("B");
  const C = env.principal("C");
  const d = env.rt.opDelegate(A, {
    to: "B",
    intent: "接续单 acceptance 落面锚",
    auto_next: true,
    reviewer: { to: "C" },
    acceptance: ["链判据"],
  });
  env.rt.opClaim(B, { task_id: d.task_id });
  const art = path.join(env.ws("ws1"), "art-acc59-chain.md");
  fs.writeFileSync(art, "chain artifact", "utf8");
  const done = env.rt.opComplete(B, { task_id: d.task_id, result_ref: art, next: { kind: "review", to: "C" } }) as {
    next_task?: { task_id: string };
  };
  assert.ok(done.next_task?.task_id, "完成返回体带接续单号");
  const c2 = env.rt.opClaim(C, { task_id: done.next_task!.task_id });
  const t2 = c2.task as { acceptance?: string[]; chain?: { acceptance?: string[] } };
  assert.deepEqual(t2.chain?.acceptance, ["链判据"], "接续单 chain.acceptance 继承照旧");
  assert.deepEqual(t2.acceptance, ["链判据"], "接续单 task 顶层落面（修复前键不存在——t-0406 P2-3 实锚）");
});
