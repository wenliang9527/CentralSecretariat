// acc-15.delegated-summary.test.ts — N1 增量覆盖（提案附录 E，御批 2026-11-14）：
// 完成通知 done 行补 summary（＝台账 80B 截断头）——K1 实证「完成通知协议性零内容
// （objectizeLedgerRows done 行只映射 task_id/terminal/result_ref，80B summary 零消费者）」的代码层修复。
// 基建坑同 acc-14 头注：seed 直改内存态，勿「写盘＋restart」（close() 内存态回写抹盘）。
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
  ]);
});

afterEach(() => {
  cleanupAccEnv(env);
});

test("N1：委派方 detail 档 delegated_updates.done[].summary ＝ 台账 80B 截断头", () => {
  const A = env.principal("A");
  const B = env.principal("B");
  env.rt.join(A, env.ws("ws1"));
  env.rt.join(B, env.ws("ws1"));
  const d = env.rt.opDelegate(A, { to: "B", intent: "N1 完成通知摘要验证" });
  env.rt.opClaim(B, { task_id: d.task_id });
  // result_ref 必须是已存在文件（opComplete 存在性校验，bus.ts:875）
  const art = path.join(env.ws("ws1"), "art-n1.md");
  fs.writeFileSync(art, "N1 artifact", "utf8");
  // summary 远超 80B → 台账截断；truncateUtf8 不切断多字节字符（store.ts:132-139）→ 截断头必为原文前缀
  const long = "完成摘要头部结论：五项工单全落，双账收口；".repeat(8);
  env.rt.opComplete(B, { task_id: d.task_id, result_ref: art, summary: long });

  const st = env.rt.opStatus(A, { since: 0 });
  const done = st.state_digest.delegated_updates?.done?.find((x) => x.task_id === d.task_id);
  assert.ok(done, "委派方应看到 done 行");
  assert.ok(done.summary, "N1：done 行必须带 summary（修复前协议性零内容，只有 task_id/terminal/result_ref）");
  assert.ok(Buffer.byteLength(done.summary, "utf8") <= 80, "summary 应为台账 80B 截断头（summaryTruncateBytes，store.ts:34）");
  assert.ok(long.startsWith(done.summary), "截断头应为原文前缀（truncateUtf8 字符边界安全）");
});
