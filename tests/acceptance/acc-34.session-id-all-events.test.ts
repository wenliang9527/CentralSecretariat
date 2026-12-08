// acc-34.session-id-all-events.test.ts — P-s3-a 批（2026-11-23《会话级身份提案 v1》立项实现）：
// 台账五事件 session_id 强制齐——created（5154254 已有）/claimed/progress/blocked/终态三事件
// （completed/failed/cancelled 共 finishTerminal 入口）。审计面可答「出自哪个会话」。
// 各归各真据：委派行=委派方会话，承办行=承办者会话；无 as_tag（infer 关）＝不带（宁缺毋错旧兼容）。
import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { setupAccEnv, cleanupAccEnv, T0, type AccEnv } from "./helpers.js";

let env: AccEnv;

beforeEach(() => {
  env = setupAccEnv([
    { id: "A", ide: "claude-code", token: "tok-A" },
    { id: "B", ide: "zcode", token: "tok-B" },
  ]);
  // 名册 issued[]＋seats.json（acc-31 同款 seed——opCheckin V0/V2 查盘上清单）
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

afterEach(() => cleanupAccEnv(env));

function ledgerRows(ws: string): Record<string, unknown>[] {
  const f = path.join(ws, ".agent-bus", "events.jsonl");
  return fs
    .readFileSync(f, "utf8")
    .split("\n")
    .filter((l) => l.trim() !== "")
    .map((l) => JSON.parse(l) as Record<string, unknown>);
}

test("P-s3-a：全链五事件 session_id 各归各（created=委派方会话；claimed/progress/completed=承办者会话）", () => {
  const A = env.principal("A");
  const B = env.principal("B");
  const cA = env.rt.opCheckin(A, { seat: "参议", session_id: "sess-a-delegator" });
  const cB = env.rt.opCheckin(B, { seat: "中书", session_id: "sess-b-holder" });
  const d = env.rt.opDelegate(A, { to: "B", intent: "P-s3-a 全链验证", workspace_root: env.ws("ws1"), as_tag: cA.tag, review_tier: "L1" });
  env.rt.opClaim(B, { task_id: d.task_id, workspace_root: env.ws("ws1"), as_tag: cB.tag, lease_ms: 3_600_000 });
  env.rt.opProgress(B, { task_id: d.task_id, workspace_root: env.ws("ws1"), as_tag: cB.tag, summary: "半程" });
  // result_ref 落**工作区内**（SX-01：路径入参归一后必须落在调用方工作区内——旧用例写 env.home
  // 是总线 home 而非工作区，guard 上线后属越界；文件本身的性质（已落盘普通文件）不变）
  const receipt = path.join(env.ws("ws1"), "out.md");
  fs.writeFileSync(receipt, "回执", "utf8");
  env.rt.opComplete(B, { task_id: d.task_id, workspace_root: env.ws("ws1"), as_tag: cB.tag, result_ref: receipt, summary: "收据" });

  const rows = ledgerRows(env.ws("ws1"));
  const byKind = (k: string) => rows.find((o) => o.kind === k && o.task_id === d.task_id);
  const created = byKind("task.created"), claimed = byKind("task.claimed"), progress = byKind("task.progress"), completed = byKind("task.completed");
  assert.equal(created?.session_id, "sess-a-delegator", "created＝委派方会话（5154254 既有语义回归锚）");
  assert.equal(claimed?.session_id, "sess-b-holder", "claimed＝承办者会话（本批新增）");
  assert.equal(progress?.session_id, "sess-b-holder", "progress＝承办者会话（本批新增）");
  assert.equal(completed?.session_id, "sess-b-holder", "completed＝承办者会话（finishTerminal 一处改三终态覆盖）");
});

test("P-s3-a：blocked 让出与 failed 失败两事件同样随行会话真据", () => {
  const A = env.principal("A");
  const B = env.principal("B");
  const cA = env.rt.opCheckin(A, { seat: "参议", session_id: "sess-a2" });
  const cB = env.rt.opCheckin(B, { seat: "中书", session_id: "sess-b2" });
  const d1 = env.rt.opDelegate(A, { to: "B", intent: "blocked 验证", workspace_root: env.ws("ws1"), as_tag: cA.tag, review_tier: "L1" });
  env.rt.opClaim(B, { task_id: d1.task_id, workspace_root: env.ws("ws1"), as_tag: cB.tag, lease_ms: 3_600_000 });
  env.rt.opProgress(B, { task_id: d1.task_id, workspace_root: env.ws("ws1"), as_tag: cB.tag, status: "blocked" });
  const d2 = env.rt.opDelegate(A, { to: "B", intent: "failed 验证", workspace_root: env.ws("ws1"), as_tag: cA.tag, review_tier: "L1" });
  env.rt.opClaim(B, { task_id: d2.task_id, workspace_root: env.ws("ws1"), as_tag: cB.tag, lease_ms: 3_600_000 });
  env.rt.opFail(B, { task_id: d2.task_id, workspace_root: env.ws("ws1"), as_tag: cB.tag, reason: "卡死" });

  const rows = ledgerRows(env.ws("ws1"));
  const blocked = rows.find((o) => o.kind === "task.blocked" && o.task_id === d1.task_id);
  const failed = rows.find((o) => o.kind === "task.failed" && o.task_id === d2.task_id);
  assert.equal(blocked?.session_id, "sess-b2", "blocked＝让出者会话（本批新增）");
  assert.equal(failed?.session_id, "sess-b2", "failed＝承办者会话（finishTerminal 覆盖）");
});

test("P-s3-a 对照：无 as_tag（infer 关默认）＝行不带 session_tag/session_id（宁缺毋错，旧行兼容面）", () => {
  const A = env.principal("A");
  const B = env.principal("B");
  env.rt.opCheckin(B, { seat: "中书", session_id: "sess-b3" }); // 有占用但调用不传 as_tag
  const d = env.rt.opDelegate(A, { to: "B", intent: "无 as_tag 对照", workspace_root: env.ws("ws1") });
  const rows = ledgerRows(env.ws("ws1"));
  const created = rows.find((o) => o.kind === "task.created" && o.task_id === d.task_id);
  assert.equal(created?.session_tag, undefined, "无 as_tag 不落 session_tag（既有语义）");
  assert.equal(created?.session_id, undefined, "无 as_tag 不猜 session_id（P-3-2 宁缺毋错口径）");
});
