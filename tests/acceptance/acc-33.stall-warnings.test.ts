// acc-33.stall-warnings.test.ts — 清账批「都开始完成」#3（2026-11-22 常政「任务要完成啊」直令）：
// DT stall_warnings 两条——①名下 ready 定向单超 unclaimedAlarmMs 无人认领（三唤醒通道全哑兜底信号，
// t-0156 静默回收 1h 实弹）；②名下租约临期（leaseExpireWarnMs 内到期断租，t-0158/t-0163 断租实弹）。
// per-principal 现算非持久；未超阈值/非本机单不告警（对照）。
import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { setupAccEnv, cleanupAccEnv, T0, type AccEnv } from "./helpers.js";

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

test("停滞告警①：名下 ready 定向单超 10 分钟无人认领 → stall_warnings；新鲜单不告警", () => {
  const A = env.principal("A");
  const B = env.principal("B");
  // 旧单：委派后把 created/last_activity 回拨 20 分钟（direct memory seed，acc 时钟冻结惯例）
  const dOld = env.rt.opDelegate(A, { to: "B", intent: "陈旧定向单", workspace_root: env.ws("ws1") });
  const w = env.rt.ws.get(env.ws("ws1").replaceAll("\\", "/").toLowerCase())!;
  const tOld = w.tasks.get(dOld.task_id)!;
  tOld.created_at = new Date(T0 - 20 * 60000).toISOString();
  tOld.last_activity_ms = T0 - 20 * 60000;
  // 新鲜单：对照（刚建）
  env.rt.opDelegate(A, { to: "B", intent: "新鲜定向单", workspace_root: env.ws("ws1") });

  const st = env.rt.opStatus(B, { workspace_root: env.ws("ws1") });
  const stall = st.state_digest.stall_warnings ?? [];
  assert.equal(stall.length, 1, `仅陈旧单告警，实际 ${JSON.stringify(stall)}`);
  assert.match(stall[0]!, /停滞告警：定向单/, "文案前缀");
  assert.match(stall[0]!, /无人认领/, "文案含无人认领");
  // 委派方（A）视角（甲案受众修正 2026-12-03 御批「批准」，左相 t-0421 P1-3）：派出的单停滞 →
  // 委派方也告警（旧断言「委派方不消费」随受众修正改向）；措辞「疑似未消费」不定性关窗
  // （池乙 t-0422 边界③），动作面给派方可做的事
  const stA = env.rt.opStatus(A, { workspace_root: env.ws("ws1") });
  const stallA = stA.state_digest.stall_warnings ?? [];
  assert.equal(stallA.length, 1, `委派方恰一条告警，实际 ${JSON.stringify(stallA)}`);
  assert.match(stallA[0]!, /你派的定向单/, "派方版文案点名派出关系");
  assert.match(stallA[0]!, /疑似未消费/, "派方措辞不定性关窗");
  assert.ok(!/唤醒链/.test(stallA[0]!), "派方不收受方版文案（唤醒链自查面指向受方）");
});

test("停滞告警②：租约临期——委派方视角可见（承办者停摆观察窗）；持有者 opStatus 自续租恒静默", () => {
  const A = env.principal("A");
  const B = env.principal("B");
  const d = env.rt.opDelegate(A, { to: "B", intent: "租约临期验证", workspace_root: env.ws("ws1") });
  env.rt.opClaim(B, { task_id: d.task_id, workspace_root: env.ws("ws1"), lease_ms: 3_600_000 });
  // 手压租约到期点到 5 分钟后（< leaseExpireWarnMs 600s）
  const w = env.rt.ws.get(env.ws("ws1").replaceAll("\\", "/").toLowerCase())!;
  const t = w.tasks.get(d.task_id)!;
  t.lease_expires = T0 + 5 * 60000;
  // 委派方视角：轮询不续他人租约 → 告警可见（承办者停摆观察窗——t-0163 断租 20 分钟无人知实弹）
  const stA = env.rt.opStatus(A, { workspace_root: env.ws("ws1") });
  const stallA = stA.state_digest.stall_warnings ?? [];
  assert.equal(stallA.length, 1, `委派方视角一条，实际 ${JSON.stringify(stallA)}`);
  assert.match(stallA[0]!, /租约临期/, "文案前缀");
  assert.match(stallA[0]!, /续约|lease_ms/, "文案含处置指引");
  // 持有者视角：opStatus 顺带续租（活跃即健康）→ 自身不告警（语义注释见 stallWarningsOf）
  const stB = env.rt.opStatus(B, { workspace_root: env.ws("ws1") });
  assert.equal((stB.state_digest.stall_warnings ?? []).length, 0, "持有者 opStatus 自续租后恒静默");
});

test("停滞告警对照：无 ready 单无临期租约 → 无 stall_warnings 字段", () => {
  const A = env.principal("A");
  const B = env.principal("B");
  const d = env.rt.opDelegate(A, { to: "B", intent: "对照单", workspace_root: env.ws("ws1") });
  env.rt.opClaim(B, { task_id: d.task_id, workspace_root: env.ws("ws1"), lease_ms: 3_600_000 });
  const st = env.rt.opStatus(B, { workspace_root: env.ws("ws1") });
  assert.equal(st.state_digest.stall_warnings, undefined, "无事则无字段（旧行兼容面）");
});
