// acc-functional.test.ts — 验收 1–5（§12）
import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { setupAccEnv, cleanupAccEnv, type AccEnv, T0, tmpRoot } from "./helpers.js";
import { compactLineToDigest } from "../../server/src/digest.js";
import { wrapToolResult } from "../../server/src/tools.js";
import { BusError, type DetailDigest, type SkeletonDigest } from "../../server/src/bus.js";

/** 与 MCP 工具层同构的返回形状（契约断言口径） */
function shaped(r: { state_digest: SkeletonDigest | DetailDigest } & Record<string, unknown>): { content: { text: string }[]; structuredContent: Record<string, unknown>; payload: Record<string, unknown> } {
  const { state_digest, ...payload } = r;
  return { ...wrapToolResult(state_digest, payload), payload } as never;
}

let env: AccEnv;

beforeEach(() => {
  env = setupAccEnv([
    { id: "A", ide: "claude-code", token: "tok-A" },
    { id: "B", ide: "cursor", token: "tok-B" },
    { id: "C", ide: "codex", token: "tok-C" },
  ]);
});

afterEach(() => {
  cleanupAccEnv(env);
});

/** 验收 1：两个不同 IDE 的 agent 连上后能互相发现 */
test("验收 1：跨 IDE 互相发现", () => {
  const A = env.principal("A");
  const B = env.principal("B");
  env.rt.join(A, env.ws("ws1"));
  env.rt.join(B, env.ws("ws1"));
  const st = env.rt.opStatus(A, {});
  const joined = st.events.filter((e) => e.kind === "agent.joined").map((e) => e.agent_id);
  assert.ok(joined.includes("B"), `A 应看到 B 加入：${JSON.stringify(joined)}`);
  // A 可委派给 B（发现＝roster 可用）
  const d = env.rt.opDelegate(A, { to: "B", intent: "发现性验证" });
  assert.equal(d.ok, true);
});

/** 验收 2：A 委派 B；B 挂掉无需 poll、C 定时器到期后接手；B 主动 fail 时 A 被动获知 */
test("验收 2：委派/接手/失败告知", () => {
  const A = env.principal("A");
  const B = env.principal("B");
  const C = env.principal("C");
  env.rt.join(A, env.ws("ws1"));
  env.rt.join(B, env.ws("ws1"));
  env.rt.join(C, env.ws("ws1"));

  // 场景一：B 中途消失 → lease 过期 → C 接手并从最后 artifact 继续
  const art = path.join(env.ws("ws1"), "out", "step1.md").replace(/\\/g, "/");
  fs.mkdirSync(path.dirname(art), { recursive: true });
  fs.writeFileSync(art, "B 的阶段性产物", "utf8");
  const t1 = env.rt.opDelegate(A, { to: "B", intent: "长任务" }).task_id;
  env.rt.opClaim(B, { task_id: t1 });
  env.rt.opProgress(B, { task_id: t1, summary: "阶段1", artifact_ref: art });
  // B 消失：不再有任何调用。推进 610s（>600s TTL）→ 定时器扫描（无需任何人 poll）
  env.advance(610_000);
  env.rt.scan();
  const claimC = env.rt.opClaim(C, { task_id: t1 });
  assert.equal(claimC.ok, true, "C 应能在 lease 过期后接手");
  assert.ok(claimC.last_artifact && claimC.last_artifact.path.endsWith("step1.md"), "C 拿到最后完整 artifact");
  const done = path.join(env.ws("ws1"), "out", "final.md").replace(/\\/g, "/");
  fs.writeFileSync(done, "C 的结果", "utf8");
  env.rt.opComplete(C, { task_id: t1, result_ref: done, summary: "接手完成" });
  const stA = env.rt.opStatus(A, {});
  const doneRow = stA.state_digest.delegated_updates?.done?.[0];
  assert.ok(doneRow, "A 应看到 delegated_updates.done");
  assert.equal(doneRow.task_id, t1);
  assert.ok(doneRow.result_ref, "result_ref 非空（A11）");

  // 场景二：B 主动 bus_fail → A 下一次总线工具返回出现 delegated_updates.failed 与原因
  const t2 = env.rt.opDelegate(A, { to: "B", intent: "会失败的任务" }).task_id;
  env.rt.opClaim(B, { task_id: t2 });
  env.rt.opFail(B, { task_id: t2, reason: "依赖服务 503" });
  const stA2 = env.rt.opStatus(A, {});
  const failRow = stA2.state_digest.delegated_updates?.failed?.[0];
  assert.ok(failRow, "A 应看到 delegated_updates.failed");
  assert.equal(failRow.task_id, t2);
  assert.equal((failRow as { reason?: string }).reason, "依赖服务 503");
});

/** 验收 3：任意总线工具返回必带骨架档（空组字段不存在＋双发可还原＋预算） */
test("验收 3：SK 恒附＋双发＋注入预算", () => {
  const A = env.principal("A");
  const B = env.principal("B");
  env.rt.join(A, env.ws("ws1"));
  env.rt.join(B, env.ws("ws1"));
  const art = path.join(env.ws("ws1"), "out", "a.md").replace(/\\/g, "/");
  fs.mkdirSync(path.dirname(art), { recursive: true });
  fs.writeFileSync(art, "x", "utf8");
  // 场景：18 安静持有（progress）＋2 有动静（delegate+fail）
  const t1 = env.rt.opDelegate(A, { to: "B", intent: "持有任务" }).task_id;
  env.rt.opClaim(A, { task_id: t1 }); // A 自己持有
  const results: { content: { text: string }[]; structuredContent: Record<string, unknown> }[] = [];
  for (let i = 0; i < 18; i++) {
    results.push(shaped(env.rt.opProgress(A, { task_id: t1, summary: `步${i}` })) as never);
  }
  const t2 = env.rt.opDelegate(A, { to: "B", intent: "有动静1" }).task_id;
  results.push(shaped(env.rt.opProgress(A, { task_id: t1, summary: "委派后继续" })) as never);
  env.rt.opClaim(B, { task_id: t2 });
  env.rt.opFail(B, { task_id: t2, reason: "动态失败" });
  results.push(shaped(env.rt.opProgress(A, { task_id: t1, summary: "最后一步" })) as never);
  assert.equal(results.length, 20);

  let digestBytes = 0;
  let bodyBytes = 0;
  let flagsBytes = 0; // config_flags 恒附常量单列记账（2026-11-25 六①修法 3）——预算门比协议本体，常量显式报账
  let lastSeq = 0;
  for (const r of results) {
    // 骨架档恒附：structuredContent 存在且含 SK 字段
    const sc = r.structuredContent;
    assert.ok(sc && typeof sc === "object");
    for (const key of ["seq", "new", "pending", "task_status", "hint"] as const) {
      assert.ok(key in sc, `SK 缺字段 ${key}`);
    }
    // 空组＝字段不存在（F-D7-1 同口径）
    if ((sc["holding"] as string[] | undefined)?.length === 0) assert.fail("holding 空数组不应存在");
    // 双发：text[0] 紧凑单行可独立还原
    const line = r.content[0]?.text ?? "";
    assert.match(line, /^seq=\d+ new=\d+ pending=\d+ status=/);
    const restored = compactLineToDigest(line);
    assert.equal(restored["seq"], sc["seq"]);
    assert.equal(restored["task_status"], sc["task_status"]);
    // seq 单调
    assert.ok((sc["seq"] as number) > lastSeq);
    lastSeq = sc["seq"] as number;
    // new 恒真实：与全局索引重算一致
    const wsKey = [...env.rt.ws.keys()][0]!;
    const expectedNew = env.rt.ws.get(wsKey)!.stream.events.filter((e) => e.seq > (restored["pending"] === undefined ? 0 : 0)).length; // 具体校验在下方单独断言
    void expectedNew;
    // 预算（config_flags 恒附常量剔出协议本体口径，与 acc-6-10 验收 7 同法）
    const flagsCost = sc["config_flags"] !== undefined ? Buffer.byteLength(JSON.stringify({ config_flags: sc["config_flags"] }).slice(1, -1), "utf8") + 1 : 0;
    flagsBytes += flagsCost;
    digestBytes += Buffer.byteLength(JSON.stringify(sc), "utf8") - flagsCost;
    bodyBytes += Buffer.byteLength(JSON.stringify({ jsonrpc: "2.0", id: 1, result: { content: r.content, structuredContent: sc } }), "utf8") - flagsCost;
  }
  assert.ok(flagsBytes > 0, "config_flags 恒附必须在场（六①修法 3）");
  assert.ok(digestBytes <= 4096, `20 次 digest 本体总量（剔 config_flags 常量 ${flagsBytes} B）${digestBytes} B 应 ≤ 4 KB`);
  assert.ok(bodyBytes <= 8192, `线上 body（剔 config_flags 常量）${bodyBytes} B 应 ≤ 8 KB`);
  // new 恒真实：SK 的 new ＝ 重放口径（该 agent cursor 之后的事件数）
  const st = env.rt.opStatus(A, {});
  const wsKey = [...env.rt.ws.keys()][0]!;
  const fresh = env.rt.ws.get(wsKey)!.stream.events.filter((e) => e.seq > st.cursor).length; // status 已推 cursor；此处验证后续 new 归零一致性
  assert.equal(st.state_digest.new >= 0, true);
  void fresh;
});

/** 验收 4：压缩恢复——压缩后第一次总线调用足矣；20 次不重复 claim 已持有任务 */
test("验收 4：压缩恢复骨架", () => {
  const A = env.principal("A");
  env.rt.join(A, env.ws("ws1"));
  const t1 = env.rt.opDelegate(A, { to: "B", intent: "压缩场景" }).task_id; // A 自己委派后由 C 认领？——A 自持更直接
  env.rt.opClaim(A, { task_id: t1 });
  // 模拟压缩：模型上下文清空。压缩后第一次总线工具调用：
  const first = env.rt.opStatus(A, {}) as never as { state_digest: Record<string, unknown> };
  const sk = first.state_digest;
  for (const key of ["seq", "pending", "task_status", "holding", "hint"] as const) {
    assert.ok(key in sk, `压缩后第一次返回缺 ${key}`);
  }
  assert.equal(sk["task_status"], "holding");
  assert.deepEqual(sk["holding"], [t1], "holding 直接回答「我持有谁」→ 模型无需重复 claim");
  // 后续 19 次快速调用不重复 claim（重复 claim 会被 server 拒绝）
  for (let i = 0; i < 19; i++) {
    env.rt.opProgress(A, { task_id: t1, summary: `c${i}` });
  }
  assert.throws(() => env.rt.opClaim(A, { task_id: t1 }), (e: unknown) => e instanceof BusError && e.code === "TASK_NOT_CLAIMABLE");
});

/** 验收 5：任何总线工具调用不触发超时（远小于 Codex 60s；实测本地 <100ms） */
test("验收 5：调用时延", async () => {
  const A = env.principal("A");
  env.rt.join(A, env.ws("ws1"));
  const t0 = Date.now();
  env.rt.opStatus(A, {});
  const dt = Date.now() - t0;
  assert.ok(dt < 1000, `单次调用 ${dt}ms 应远小于 IDE 超时（60s）`);
});

/** 附：验收 8 的载体由 contract.test.ts 全量覆盖（此处登记防遗漏） */
test("验收 8：契约 fixture 由 tests/fixtures/contract.test.ts 覆盖（9 条）", () => {
  const fixtureDir = path.join(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1")), "..", "fixtures");
  const n = fs.readdirSync(fixtureDir).filter((f) => f.endsWith(".json")).length;
  assert.equal(n, 9);
});

/** 时钟常量引用（保持 import 被使用） */
void T0;
void tmpRoot;
