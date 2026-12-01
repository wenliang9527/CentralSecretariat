// acc-43.verdict-receipt.test.ts — 自主链拟案 v4 批 0（t-0195·常政御裁 2026-11-24「批 0 即开工」）：
// 裁决字段（verdict/findings）＋拒单矩阵＋回执拼装＋verdict 落台账顶层字段。
//
// 覆盖 v4 §四批 0 七条：
//   ① 复核单完成带裁决——回执裁决词打头；已打头不改写；verdict 落台账行顶层
//   ② 截到 80 字节——裁决词与 P0×n P1×n P2×n 仍完整（机检形态）
//   ③ verdict_required 单完成缺 verdict——拒，报错写明下一步
//   ④ 拒单矩阵——非复核单带 verdict／准却带 P0/P1／值域外／revise 零发现项，四种都拒
//   ⑤ 反向锚：链内工作单完成不带 verdict 不被拒（防默认 true）
//   ⑥ 拼装不改真据——verdict 与 findings 原值落台账行
//   ⑥b 负锚：无 verdict_required 的老单完成不带 verdict——成功，回执不拼裁决头
//
// 变异（CONTRIBUTING.md 独立 worktree 证红）：默认值改 true → ⑤⑥b 红；去裁决必填则 ③ 红；
// 去值域校验则 ④ 红；去零发现项校验则 ④ 红；回执拼装改在截断之后则 ② 红。
// 基建坑同 acc-14/acc-15 头注：seed 直改内存态，勿「写盘＋restart」（close() 内存态回写抹盘）。
import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { setupAccEnv, cleanupAccEnv, type AccEnv } from "./helpers.js";
import { DEFAULTS, type LedgerRow } from "../../server/src/store.js";

let env: AccEnv;

beforeEach(() => {
  env = setupAccEnv([
    { id: "A", ide: "zcode", token: "tok-A" },
    { id: "B", ide: "cursor", token: "tok-B" },
  ]);
});

afterEach(() => cleanupAccEnv(env));

/** 台账行读取：裁决真据只在台账（事件 payload 是另一面，两者都要对）。 */
function ledgerRow(taskId: string): LedgerRow {
  const key = env.ws("ws1").replaceAll("\\", "/").toLowerCase();
  const w = env.rt.ws.get(key)!;
  const row = w.ledger.allRows().find((r) => r.task_id === taskId);
  assert.ok(row, `台账应有 ${taskId} 的终态行`);
  return row;
}

function joined(): [ReturnType<AccEnv["principal"]>, ReturnType<AccEnv["principal"]>] {
  const A = env.principal("A");
  const B = env.principal("B");
  env.rt.join(A, env.ws("ws1"));
  env.rt.join(B, env.ws("ws1"));
  return [A, B];
}

function receipt(name: string): string {
  const f = path.join(env.ws("ws1"), name);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, "回执正文", "utf8");
  return f;
}

test("acc-43①：裁决单完成——回执裁决词打头＋verdict/findings 落台账行顶层；已打头则不改写", () => {
  const [A, B] = joined();
  // 情形一：承办方摘要**不带**裁决头 → 总线拼
  const d1 = env.rt.opDelegate(A, { to: "B", intent: "复核：批 0 裁决回执", workspace_root: env.ws("ws1"), verdict_required: true });
  env.rt.opClaim(B, { task_id: d1.task_id, workspace_root: env.ws("ws1") });
  env.rt.opComplete(B, {
    task_id: d1.task_id,
    workspace_root: env.ws("ws1"),
    result_ref: receipt("r1.md"),
    verdict: "revise",
    findings: [
      { level: "P1", text: "回执头未机检化" },
      { level: "P2", text: "附录口径待补" },
    ],
    summary: "两项待改，细节见检单。",
  });
  const r1 = ledgerRow(d1.task_id);
  assert.ok(r1.summary, "台账行应有 summary");
  assert.match(r1.summary!, /^【需修订】P0×0 P1×1 P2×1 /, `回执头应由总线拼成【需修订】＋各级计数（实得 ${r1.summary}）`);
  assert.match(r1.summary!, /两项待改/, "摘要首段接在计数之后（展示面保留原话）");
  assert.equal(r1.verdict, "revise", "verdict 原值落台账行顶层（不挤 80B 摘要）");
  assert.equal(r1.findings?.length, 2, "findings 原值落台账行顶层");
  assert.equal(r1.findings?.[0]?.level, "P1", "findings 逐条原值不丢字段");

  // 情形二：承办方摘要**已带**裁决头 → 总线不改写（尊重人工措辞）
  const d2 = env.rt.opDelegate(A, { to: "B", intent: "复核：回执已打头", workspace_root: env.ws("ws1"), verdict_required: true });
  env.rt.opClaim(B, { task_id: d2.task_id, workspace_root: env.ws("ws1") });
  env.rt.opComplete(B, {
    task_id: d2.task_id,
    workspace_root: env.ws("ws1"),
    result_ref: receipt("r2.md"),
    verdict: "pass",
    summary: "【准】三件全落，可进御批。",
  });
  const r2 = ledgerRow(d2.task_id);
  assert.ok(!/^【准】P0×/.test(r2.summary!), `已打头不得再拼计数段（实得 ${r2.summary}）`);
  assert.match(r2.summary!, /^【准】三件全落/, "原文逐字保留");
  assert.equal(r2.verdict, "pass", "verdict 仍落顶层——摘要改写与否不影响真据");
});

test("acc-43②：截到 80 字节后裁决词与各级计数仍完整（机检形态）", () => {
  const [A, B] = joined();
  const d = env.rt.opDelegate(A, { to: "B", intent: "复核：长文件名回执", workspace_root: env.ws("ws1"), verdict_required: true });
  env.rt.opClaim(B, { task_id: d.task_id, workspace_root: env.ws("ws1") });
  // 首段故意写长——拼装后必然越 80B，考验「裁决词＋计数在前」的顺序纪律
  const longTail = "堂议意见-自主链接续与自动催办-左相-第四轮复检最终版";
  env.rt.opComplete(B, {
    task_id: d.task_id,
    workspace_root: env.ws("ws1"),
    result_ref: receipt("r3.md"),
    verdict: "revise",
    findings: [
      { level: "P1", text: "甲" },
      { level: "P1", text: "乙" },
      { level: "P2", text: "丙" },
    ],
    summary: longTail,
  });
  const r = ledgerRow(d.task_id);
  assert.ok(Buffer.byteLength(r.summary!, "utf8") <= DEFAULTS.summaryTruncateBytes, `台账摘要应 ≤80B（实得 ${Buffer.byteLength(r.summary!, "utf8")}B）`);
  assert.match(r.summary!, /^【需修订】P0×0 P1×2 P2×1/, "80B 截断后裁决词与各级计数**完整**（机检形态；被切掉的只能是尾段）");
  assert.ok(r.summary!.length < `【需修订】P0×0 P1×2 P2×1 ${longTail}`.length, "本例确实被截断（否则 ② 无判别力）");
});

test("acc-43③：verdict_required 单完成缺 verdict——拒，且报错写明下一步", () => {
  const [A, B] = joined();
  const d = env.rt.opDelegate(A, { to: "B", intent: "复核：必交裁决", workspace_root: env.ws("ws1"), verdict_required: true });
  env.rt.opClaim(B, { task_id: d.task_id, workspace_root: env.ws("ws1") });
  const art = receipt("r4.md");
  assert.throws(
    () => env.rt.opComplete(B, { task_id: d.task_id, workspace_root: env.ws("ws1"), result_ref: art, summary: "做完了" }),
    (e: unknown) => {
      const err = e as { code?: string; message?: string };
      assert.equal(err.code, "VALIDATION_ERROR", "缺 verdict 应 VALIDATION_ERROR");
      assert.match(String(err.message), /verdict/, "报错点明缺的是 verdict");
      assert.match(String(err.message), /pass|revise|reject/, "报错列出合法值域（可行动）");
      return true;
    },
  );
  // 拒单不得留下半截终态：任务仍在进行态，补全裁决后可正常收尾
  const key = env.ws("ws1").replaceAll("\\", "/").toLowerCase();
  const t = env.rt.ws.get(key)!.tasks.get(d.task_id)!;
  assert.equal(t.status, "claimed", `拒单后任务态不得被改写（实得 ${t.status}）`);
  assert.equal(t.result_ref, undefined, "拒单后不得提前写 result_ref");
  env.rt.opComplete(B, { task_id: d.task_id, workspace_root: env.ws("ws1"), result_ref: art, verdict: "pass", summary: "无实质审查" });
  assert.equal(ledgerRow(d.task_id).verdict, "pass", "补全裁决后正常收尾");
});

test("acc-43④：拒单矩阵四行——非裁决单带 verdict／准带 P0P1／值域外／revise 零发现项", () => {
  const [A, B] = joined();
  const art = receipt("r5.md");

  // 行一：非 verdict_required 单带 verdict
  const d1 = env.rt.opDelegate(A, { to: "B", intent: "普通工作单", workspace_root: env.ws("ws1") });
  env.rt.opClaim(B, { task_id: d1.task_id, workspace_root: env.ws("ws1") });
  assert.throws(
    () => env.rt.opComplete(B, { task_id: d1.task_id, workspace_root: env.ws("ws1"), result_ref: art, verdict: "pass" }),
    (e: unknown) => String((e as { message?: string }).message).includes("verdict_required"),
    "非裁决单带 verdict 应拒且报错指向 verdict_required",
  );

  // 行二：准却带 P0/P1
  const d2 = env.rt.opDelegate(A, { to: "B", intent: "复核：准却带 P0", workspace_root: env.ws("ws1"), verdict_required: true });
  env.rt.opClaim(B, { task_id: d2.task_id, workspace_root: env.ws("ws1") });
  assert.throws(
    () => env.rt.opComplete(B, { task_id: d2.task_id, workspace_root: env.ws("ws1"), result_ref: art, verdict: "pass", findings: [{ level: "P0", text: "仍有一处炸点" }] }),
    (e: unknown) => /P0|P1/.test(String((e as { message?: string }).message)),
    "准却带 P0 应拒（有 P0 就不是准）",
  );

  // 行三：值域外
  assert.throws(
    () => env.rt.opComplete(B, { task_id: d2.task_id, workspace_root: env.ws("ws1"), result_ref: art, verdict: "ok" as unknown as "pass" }),
    (e: unknown) => {
      const err = e as { code?: string; message?: string };
      assert.equal(err.code, "VALIDATION_ERROR");
      assert.match(String(err.message), /pass|revise|reject/, "值域外报错须列出合法值");
      return true;
    },
    "verdict 值域外应拒（不靠 zod——HTTP 直连与 op* 直调同守）",
  );

  // 行四：revise 零发现项
  assert.throws(
    () => env.rt.opComplete(B, { task_id: d2.task_id, workspace_root: env.ws("ws1"), result_ref: art, verdict: "revise" }),
    (e: unknown) => /findings/.test(String((e as { message?: string }).message)),
    "revise 零发现项应拒（裁决无据）",
  );

  // 矩阵后任务仍可正常收尾（拒单不锁死）
  env.rt.opComplete(B, { task_id: d2.task_id, workspace_root: env.ws("ws1"), result_ref: art, verdict: "pass", summary: "复检通过" });
  assert.equal(ledgerRow(d2.task_id).verdict, "pass");
});

test("acc-43⑤：反向锚——不带 verdict_required 的普通单完成不带 verdict，不被拒", () => {
  const [A, B] = joined();
  const d = env.rt.opDelegate(A, { to: "B", intent: "链内工作单（无需裁决）", workspace_root: env.ws("ws1") });
  env.rt.opClaim(B, { task_id: d.task_id, workspace_root: env.ws("ws1") });
  env.rt.opComplete(B, { task_id: d.task_id, workspace_root: env.ws("ws1"), result_ref: receipt("r6.md"), summary: "改完了，已送检" });
  const r = ledgerRow(d.task_id);
  assert.equal(r.terminal, "completed", "普通单完成不带 verdict 必须放行（默认 false 的锚）");
  assert.equal(r.verdict, undefined, "未带 verdict 时台账行无该字段（旧语义零变化）");
  assert.match(r.summary!, /^改完了/, "无裁决单不拼裁决头");
});

test("acc-43⑥：拼装不改真据——verdict 与 findings 原值落台账行（含 ref 与顺序）", () => {
  const [A, B] = joined();
  const d = env.rt.opDelegate(A, { to: "B", intent: "复核：真据化验", workspace_root: env.ws("ws1"), verdict_required: true });
  env.rt.opClaim(B, { task_id: d.task_id, workspace_root: env.ws("ws1") });
  const findings = [
    { level: "P0" as const, text: "载荷外置后 delegator 退化", ref: "§3.3.2" },
    { level: "P1" as const, text: "断租阈值无底数", ref: "§3.6" },
    { level: "P2" as const, text: "验收缺口", ref: "四①②" },
  ];
  env.rt.opComplete(B, {
    task_id: d.task_id,
    workspace_root: env.ws("ws1"),
    result_ref: receipt("r7.md"),
    verdict: "revise",
    findings,
    summary: "三条待改",
  });
  const r = ledgerRow(d.task_id);
  assert.deepEqual(r.findings, findings, "findings 逐条原值（顺序、level、text、ref 全等）");
  assert.equal(r.verdict, "revise", "verdict 原值");
  // 拼装只改摘要展示面：摘要含拼头，但真据字段一个字节没变
  assert.match(r.summary!, /^【需修订】P0×1 P1×1 P2×1/, "计数由 findings 派生（1/1/1）");
});

test("acc-43⑥b：负锚——升级前的旧单（无 verdict_required 字段）完成不带 verdict，成功且不拼裁决头", () => {
  const [A, B] = joined();
  // 旧单形态：走 baseline 委派（不带任何新字段），模拟升级前已建出的在途单
  const d = env.rt.opDelegate(A, { to: "B", intent: "升级前在途的复核单", workspace_root: env.ws("ws1"), review_tier: "L1-lead" });
  const key = env.ws("ws1").replaceAll("\\", "/").toLowerCase();
  const t = env.rt.ws.get(key)!.tasks.get(d.task_id)!;
  assert.equal(t.verdict_required, undefined, "旧单无该字段（不写 false 也不写 true——逐字节兼容旧语义）");
  env.rt.opClaim(B, { task_id: d.task_id, workspace_root: env.ws("ws1") });
  env.rt.opComplete(B, { task_id: d.task_id, workspace_root: env.ws("ws1"), result_ref: receipt("r8.md"), summary: "老单收尾，无裁决" });
  const r = ledgerRow(d.task_id);
  assert.equal(r.terminal, "completed", "旧单完成不得因缺 verdict 被拒（历史断点为零）");
  assert.ok(!/^【(准|需修订|驳)】P0×/.test(r.summary!), `旧单回执不得被拼裁决头（实得 ${r.summary}）`);
  assert.equal(r.verdict, undefined, "无 verdict 即无字段");
});

test("acc-43⑦：findings 入参边界——超 8 条／text 超 120 字／level 非法，三种都拒", () => {
  const [A, B] = joined();
  const d = env.rt.opDelegate(A, { to: "B", intent: "复核：边界", workspace_root: env.ws("ws1"), verdict_required: true });
  env.rt.opClaim(B, { task_id: d.task_id, workspace_root: env.ws("ws1") });
  const art = receipt("r9.md");

  const nine = Array.from({ length: DEFAULTS.verdictFindingsMax + 1 }, (_, i) => ({ level: "P2" as const, text: `第 ${i + 1} 条` }));
  assert.throws(
    () => env.rt.opComplete(B, { task_id: d.task_id, workspace_root: env.ws("ws1"), result_ref: art, verdict: "revise", findings: nine }),
    (e: unknown) => /最多 8 条/.test(String((e as { message?: string }).message)),
    `findings 超 ${DEFAULTS.verdictFindingsMax} 条应拒`,
  );

  const tooLong = "甲".repeat(DEFAULTS.verdictFindingTextMax + 1);
  assert.throws(
    () => env.rt.opComplete(B, { task_id: d.task_id, workspace_root: env.ws("ws1"), result_ref: art, verdict: "revise", findings: [{ level: "P1", text: tooLong }] }),
    (e: unknown) => /120 字/.test(String((e as { message?: string }).message)),
    "单条 text 超限应拒",
  );

  assert.throws(
    () => env.rt.opComplete(B, { task_id: d.task_id, workspace_root: env.ws("ws1"), result_ref: art, verdict: "revise", findings: [{ level: "P9" as unknown as "P1", text: "越级" }] }),
    (e: unknown) => /P0\/P1\/P2/.test(String((e as { message?: string }).message)),
    "level 值域外应拒",
  );

  // 边界值正例：恰好 8 条、恰好 120 字 → 放行
  const maxOk = Array.from({ length: DEFAULTS.verdictFindingsMax }, (_, i) => ({ level: "P2" as const, text: i === 0 ? "乙".repeat(DEFAULTS.verdictFindingTextMax) : `第 ${i + 1} 条` }));
  env.rt.opComplete(B, { task_id: d.task_id, workspace_root: env.ws("ws1"), result_ref: art, verdict: "revise", findings: maxOk, summary: "边界内" });
  assert.equal(ledgerRow(d.task_id).findings?.length, DEFAULTS.verdictFindingsMax, "恰好上限应放行（边界含等号）");
});
