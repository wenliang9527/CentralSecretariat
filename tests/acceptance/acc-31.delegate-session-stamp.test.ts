// acc-31.delegate-session-stamp.test.ts — t-0157 批「开始」（2026-11-22 常政御批）：
// opDelegate 委派行会话身份真据。病灶实弹（t-0157）：全局左相亲笔的跨账复检单，桥 seat 标注按
// 「agent_id＋工作区查池占用」猜底 → dsh-demo 在 KEYuser 池占着 池参议 → 错标「委派身份=池参议」。
// 修＝①opDelegate 委派行落 session_tag（已有）＋session_id（sessionOfTag 反查，本批新增）；
// ②单活跃自动回填（与 opClaim 同款 infer）；③双活跃歧义不猜——行不带身份键（宁缺毋错）。
// 存量基线（acc-16 P2-b2：infer 关环境无 as_tag 轮 session_tag 0 次出现）不回归——setupAccEnv
// 默认 as_tag_infer:false，infer 开语义由本文件②专测（rt.asTagInfer 显式置真）。
import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { setupAccEnv, cleanupAccEnv, T0, type AccEnv } from "./helpers.js";
import type { DutyEntry } from "../../server/src/store.js";

let env: AccEnv;

beforeEach(() => {
  env = setupAccEnv([
    { id: "A", ide: "claude-code", token: "tok-A" },
    { id: "B", ide: "zcode", token: "tok-B" },
  ]);
  // 名册 issued[]（内存 seed＋savePrincipals 落盘——loadSeatsModel 从文件读，V2 查的是它）
  env.rt.principals.issued = [
    { ide: "claude-code", name: "bus-dsh", token: "tok-A", agent_id: "A", at: new Date(T0).toISOString() },
    { ide: "zcode", name: "bus-zcode", token: "tok-B", agent_id: "B", at: new Date(T0).toISOString() },
  ];
  env.rt.savePrincipals();
  fs.writeFileSync(
    path.join(env.home, "seats.json"),
    JSON.stringify({
      schema_version: 1,
      seats: [
        { seat: "参议", seal: "bus-dsh", duty: ["sort"], review: "L1-lead", resident: true },
        { seat: "中书", seal: "bus-zcode", duty: ["entry", "draft"], review: "none", resident: true },
      ],
      vacated: [],
    }),
    "utf8",
  );
  const A = env.principal("A");
  const B = env.principal("B");
  env.rt.join(A, env.ws("ws1"));
  env.rt.join(B, env.ws("ws1"));
});

afterEach(() => {
  cleanupAccEnv(env);
});

function createdRow(taskId: string, ws: string): Record<string, unknown> {
  const lines = fs
    .readFileSync(path.join(ws, ".agent-bus", "events.jsonl"), "utf8")
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l) as Record<string, unknown>);
  const row = lines.find((o) => o.kind === "task.created" && o.task_id === taskId);
  assert.ok(row, "task.created 事件行应存在");
  return row;
}

test("t-0157①：显式 as_tag 委派——行带 session_tag＋session_id（sessionOfTag 反查 duty 占用）", () => {
  const A = env.principal("A");
  const B = env.principal("B");
  const cB = env.rt.opCheckin(B, { seat: "中书", session_id: "sess-b01" });
  const d = env.rt.opDelegate(B, { to: "A", intent: "显式 as_tag 验证", workspace_root: env.ws("ws1"), as_tag: cB.tag });
  assert.equal(d.ok, true);
  const row = createdRow(d.task_id, env.ws("ws1"));
  assert.equal(row.session_tag, cB.tag, "session_tag＝as_tag 原文");
  assert.equal(row.session_id, "sess-b01", "session_id＝duty 占用里的会话 id（sessionOfTag 反查真据）");
});

test("t-0157②：单活跃省略（infer 开）——不传 as_tag 自动回填，双字段同样在盘", () => {
  env.rt.asTagInfer = true; // acc 存量默认关（helpers.ts 定案，基线由 acc-16 P2-b2 钉）；本用例专测 infer 开语义
  const A = env.principal("A");
  const B = env.principal("B");
  const cB = env.rt.opCheckin(B, { seat: "中书", session_id: "sess-b02" });
  const d = env.rt.opDelegate(B, { to: "A", intent: "单活跃回填验证", workspace_root: env.ws("ws1") });
  assert.equal(d.ok, true);
  const row = createdRow(d.task_id, env.ws("ws1"));
  assert.equal(row.session_tag, cB.tag, "infer 回填 → session_tag 在盘");
  assert.equal(row.session_id, "sess-b02", "session_id 随行");
});

test("t-0157③：双活跃歧义不传 as_tag——行不带 session_tag/session_id（宁缺毋错）", () => {
  env.rt.asTagInfer = true; // ③钉的是 infer 开时的「歧义拒猜」——infer 关（acc 默认）时本路径不执行，变异探不到
  const A = env.principal("A");
  const B = env.principal("B");
  env.rt.opCheckin(B, { seat: "中书", session_id: "sess-b03" });
  // 第二活跃 tag：手推 duty 条目（同 agent 双 tag＝真歧义——server 不可猜，infer 拒回填）
  const second: DutyEntry = {
    seat: "参议",
    seal: "bus-dsh",
    agent_id: "B",
    tag: "bus-session-tag-demo",
    claimed_at: new Date(T0).toISOString(),
    session_id: "sess-b04",
    workspace: env.ws("ws1"),
    schema_version: 1,
  };
  env.rt.duty.duty.push(second);
  const d = env.rt.opDelegate(B, { to: "A", intent: "双活跃歧义验证", workspace_root: env.ws("ws1") });
  assert.equal(d.ok, true);
  const row = createdRow(d.task_id, env.ws("ws1"));
  assert.ok(!("session_tag" in row), "双活跃不猜：行无 session_tag 键（旧行逐字节兼容面）");
  assert.ok(!("session_id" in row), "双活跃不猜：行无 session_id 键");
});
