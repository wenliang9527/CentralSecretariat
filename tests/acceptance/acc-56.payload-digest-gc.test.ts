// acc-56.payload-digest-gc.test.ts — GC 删前固化终态/progress 对账摘要（#20，2026-12-01 常政批
// 御史卷三条·第三条）：旧口径「非 created 型 payload 无摘要价值，直接删」只对重建面成立——台账
// 统计对账面随七日 GC 衰减（完成回报全文只留七日；ledger-stats 靠意图的节随时间变小、--until
// 重放不可复现：11-24 外审反核「同命令 76→74」、t-0166 三卷回捞赶期限都是实例）。
// 修＝GC 删前把 summary 头 200 字＋verdict＋result_ref 固化进同一份 payload-digests.jsonl
// （digest_type:"terminal" 区别 created 型；bus.ts digestMap 恢复面只挑 intent_head 非空行——
// 本行零读侧消费、纯对账面）。与 acc-28（lease 摘要）、acc-41（ref 口径）同族。
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { gcExternalPayloadsWithDigest } from "../../server/src/store.js";

const DAY = 86_400_000;

/** 合成一个超龄外置载荷文件（mtime 直接拨回 maxAge 之外），返回 ws 根目录 */
function syntheticPayload(name: string, payload: Record<string, unknown>, ageMs = 8 * DAY): string {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), "bus-acc56-ws-"));
  const dir = path.join(ws, ".agent-bus", "events");
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, name);
  fs.writeFileSync(file, JSON.stringify(payload), "utf8");
  const past = Date.now() - ageMs;
  fs.utimesSync(file, new Date(past), new Date(past)); // mtime=写入时刻（GC 判据）
  return ws;
}

const readDigestRows = (ws: string): Record<string, unknown>[] =>
  fs
    .readFileSync(path.join(ws, ".agent-bus", "events", "payload-digests.jsonl"), "utf8")
    .split("\n")
    .filter((l) => l.trim() !== "")
    .map((l) => JSON.parse(l) as Record<string, unknown>);

test("acc-56①：终态 payload GC 前固化对账摘要（digest_type=terminal＋summary_head＋verdict＋result_ref）", () => {
  const summary = "完成回报全文".padEnd(400, "七日GC会删掉本文件摘要是唯一对账面");// ~1060 字节（无空格纯 3 字节字，确保超 800 触发截断——左相式字节账）
  const ws = syntheticPayload("e2859-2831c250.json", {
    delegator: "zc-demo",
    delegatee: "kimi-demo",
    result_ref: "D:/x/docs/卷.md",
    summary,
    verdict: "pass",
  });
  const r = gcExternalPayloadsWithDigest(ws);
  assert.equal(r.removed, 1, "超龄文件已删");
  assert.equal(r.digested, 1, "删前固化 1 行摘要");
  const rows = readDigestRows(ws);
  assert.equal(rows.length, 1);
  assert.equal(rows[0]!["event_id"], "e2859-2831c250");
  assert.equal(rows[0]!["digest_type"], "terminal", "terminal 行供 ledger-stats 降级读面（t-0391 P2-3 消费分支同批落地）");
  const head = String(rows[0]!["summary_head"]);
  assert.ok(Buffer.byteLength(head, "utf8") <= 800, "truncateUtf8 800 字节口径（左相 P2-2：slice 码元截断会切出孤立代理对）");
  const tail = head.codePointAt(head.length - 1)!;
  assert.ok(!(tail >= 0xd800 && tail <= 0xdfff), "末码元非孤立代理对（不在 GC 后读回 U+FFFD）");
  assert.equal(rows[0]!["summary_truncated"], true, "截断有标记（对账可辨「原文即此」与「截断残留」）");
  assert.equal(rows[0]!["verdict"], "pass", "verdict 固化（对账「复核通过率」的锚）");
  assert.equal(rows[0]!["result_ref"], "D:/x/docs/卷.md", "result_ref 固化（审计面可达）");
  assert.ok(!fs.existsSync(path.join(ws, ".agent-bus", "events", "e2859-2831c250.json")), "原文件已删");
});

test("acc-56②：created 行与 terminal 行共存；无 summary 的杂型不固化（防过度固化）；progress 型照固化", () => {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), "bus-acc56-ws2-"));
  const dir = path.join(ws, ".agent-bus", "events");
  fs.mkdirSync(dir, { recursive: true });
  const mk = (name: string, payload: Record<string, unknown>) => {
    const file = path.join(dir, name);
    fs.writeFileSync(file, JSON.stringify(payload), "utf8");
    const past = Date.now() - 8 * DAY;
    fs.utimesSync(file, new Date(past), new Date(past));
  };
  mk("e1-created.json", { intent: "建单意图头——重建降级恢复面用。", to: "dsh-demo", task_id: "t-1" });
  mk("e2-progress.json", { summary: "进度汇报一行——同样是对账面的一部分。" });
  mk("e3-junk.json", { delegator: "zc-demo", delegatee: "kimi-demo" }); // 无 intent 无 summary
  mk("e4-blank.json", { summary: "     " }); // 纯空白（左相 t-0391 P2-3：trim 后空不产噪声行）
  const r = gcExternalPayloadsWithDigest(ws);
  assert.equal(r.removed, 4);
  assert.equal(r.digested, 2, "junk 型与纯空白型都不产摘要行（created 1＋progress 1）");
  const rows = readDigestRows(ws);
  assert.equal(rows.length, 2);
  const createdRow = rows.find((x) => x["intent_head"] !== undefined)!;
  const progressRow = rows.find((x) => x["digest_type"] === "terminal")!;
  assert.ok(createdRow, "created 行保留 intent_head（读侧恢复面不回归）");
  assert.ok(progressRow, "progress 行走 terminal 摘要分支（summary 对账面）");
  assert.ok(!("intent_head" in progressRow), "terminal 行无 intent_head——digestMap 恢复面零污染");
  assert.ok(!("summary_truncated" in progressRow), "未截断无标记（短 summary 原样完整）");
});
