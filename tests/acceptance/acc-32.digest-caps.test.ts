// acc-32.digest-caps.test.ts — token P0 封顶（2026-11-22 常政「都开始完成」批）：
// DT delegated_updates ≤DEFAULTS.delegatedUpdatesCap（30）条取最新＋delegated_updates_truncated
// 总数标记；游标推进独立不受封顶影响（终态行不重报，封顶仅收窄展示面）。
// workspace_roots 勘定不封：distinct 项目数天然约束（现 6 个≈200B），封顶收益不抵消费端兼容风险。
import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { setupAccEnv, cleanupAccEnv, type AccEnv } from "./helpers.js";

let env: AccEnv;

beforeEach(() => {
  env = setupAccEnv([
    { id: "A", ide: "zcode", token: "tok-A" },
    { id: "B", ide: "dsh", token: "tok-B" },
  ]);
  const A = env.principal("A");
  const B = env.principal("B");
  env.rt.join(A, env.ws("ws1"));
  env.rt.join(B, env.ws("ws1"));
});

afterEach(() => cleanupAccEnv(env));

test("token P0：delegated_updates 超 30 条封顶取最新＋truncated 标记；游标独立推进", () => {
  const A = env.principal("A");
  const B = env.principal("B");
  const N = 35;
  const ids: string[] = [];
  for (let i = 0; i < N; i++) {
    const d = env.rt.opDelegate(A, { to: "B", intent: `封顶验证 ${i}`, workspace_root: env.ws("ws1") });
    ids.push(d.task_id);
    env.rt.opCancel(A, { task_id: d.task_id }); // 边建边消：并发委派上限 8 不触顶，终态行照累积
  }
  const st = env.rt.opStatus(A, { workspace_root: env.ws("ws1") });
  const du = st.state_digest.delegated_updates!;
  let total = 0;
  const allIds: string[] = [];
  for (const arr of Object.values(du)) {
    for (const r of arr as { task_id: string }[]) {
      total += 1;
      allIds.push(r.task_id);
    }
  }
  assert.equal(total, 30, `封顶后条数=30，实际 ${total}`);
  assert.equal(st.state_digest.delegated_updates_truncated, N, "truncated=截断前总数");
  assert.ok(allIds.includes(ids[N - 1]!), "最新一条在（取最新不取最旧）");
  assert.ok(!allIds.includes(ids[0]!), "最早一条被裁");
  assert.ok(st.you.cursor > 0, "游标照常推进（封顶不影响水位）");
});

test("token P0 对照：≤30 条无 truncated 标记", () => {
  const A = env.principal("A");
  const B = env.principal("B");
  const d = env.rt.opDelegate(A, { to: "B", intent: "对照单", workspace_root: env.ws("ws1") });
  env.rt.opCancel(A, { task_id: d.task_id });
  const st = env.rt.opStatus(A, { workspace_root: env.ws("ws1") });
  assert.equal(st.state_digest.delegated_updates_truncated, undefined, "未超限＝无标记");
  assert.ok(st.state_digest.delegated_updates, "对照单在 delegated_updates 里");
});
