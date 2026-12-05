// test-consume-evidence.mjs — 乙'消费证据探针纯函数回归（IDE 关闭检测批·2026-12-03 御批「批准」，
// 左相 t-0421 他案三；挂矩阵）。被测：bus-watch.mjs 三纯函数——extractQueueSeq（payload 抽 seq 锚）／
// backlogBySeq（积压清点：total/bySeq/最旧行龄/stale）／judgeConsumptionStall（疑似未消费判据——
// 积压达量＋最旧行超龄双闸；无时间戳安全向不判）。结构锚钉 deliverCodex 集成点：queue 防重跳过路径
// 必须挂 judgeConsumptionStall 清点（拆钩即红——证据只在跳过时清点，钩子拆了积压就无人报）。
// 纯函数锚天然钉数据来源行（行里没 "seq N→" 键串就不入桶——变异恒真自证在此必红）。
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SRC = fs.readFileSync(path.join(ROOT, "tools", "bus-watch.mjs"), "utf8");

// 从源码抽函数体（import bus-watch.mjs 会跑 main——直抽源码 eval 纯函数段，同 test-bridge-dedup 复刻法）
function fnSrc(name) {
  const i = SRC.indexOf(`function ${name}(`);
  assert.ok(i >= 0, `源码含 function ${name}`);
  const end = SRC.indexOf("\n}", i);
  assert.ok(end > i, `function ${name} 体完整`);
  return SRC.slice(i, end + 2);
}
function constSrc(name) {
  const i = SRC.indexOf(`const ${name} =`);
  assert.ok(i >= 0, `源码含 const ${name}`);
  const end = SRC.indexOf(";", i);
  return SRC.slice(i, end + 1);
}
const mod = new Function(
  `${fnSrc("extractQueueSeq")}\n${fnSrc("backlogBySeq")}\n${fnSrc("judgeConsumptionStall")}\n${constSrc("STALL_MIN_BACKLOG")}\n${constSrc("STALL_MIN_AGE_MS")}\nreturn { extractQueueSeq, backlogBySeq, judgeConsumptionStall, STALL_MIN_BACKLOG, STALL_MIN_AGE_MS };`,
)();
const { extractQueueSeq, backlogBySeq, judgeConsumptionStall } = mod;

const H = 3_600_000;
const NOW = 1_800_000_000_000;
const row = (seq, ageMs) => ({ payload_json: `（seq ${seq}→${seq}）【催办】请认领接手`, created_at_ms: NOW - ageMs });

test("extractQueueSeq：带锚抽号、无锚 null、非串安全", () => {
  assert.equal(extractQueueSeq("（seq 2694→2694）正文"), 2694);
  assert.equal(extractQueueSeq("无锚正文"), null);
  assert.equal(extractQueueSeq(undefined), null);
  assert.equal(extractQueueSeq(123), null);
});

test("backlogBySeq：计数/分桶/最旧行龄/stale 阈（24h）——裸串与对象行两态兼容", () => {
  const rows = [row(2154, 7 * 24 * H), row(2154, 6 * 24 * H), row(2694, 3 * 24 * H), row(2700, 2 * H), "（seq 2701→2701）裸串行", { payload_json: "无锚行", created_at_ms: NOW }];
  const b = backlogBySeq(rows, NOW);
  assert.equal(b.total, 6, "total 计满（含裸串与无锚）");
  assert.equal(b.bySeq["2154"], 2, "同 seq 多份入同桶");
  assert.equal(b.bySeq["2694"], 1);
  assert.equal(b.bySeq["2700"], 1);
  assert.equal(b.bySeq["2701"], 1);
  assert.equal(b.bySeq["?"], 1, "无锚行入 ? 桶");
  assert.equal(b.stale, 3, "超 24h 三行（7d/6d/3d）");
  assert.equal(b.oldestAgeMs, 7 * 24 * H, "最旧行龄取最老");
});

test("judgeConsumptionStall：积压＋超龄双闸；无时间戳安全向不判；阈值可参", () => {
  const stalled = judgeConsumptionStall({ total: 61, stale: 61, bySeq: {}, oldestAgeMs: 7 * 24 * H });
  assert.equal(stalled.stalled, true, "61 行最旧 7 天 → stalled");
  assert.match(stalled.reason, /疑似未消费/, "措辞不定性关窗（池乙 t-0422 边界③）");
  assert.match(stalled.reason, /61 条/, "reason 带积压数");
  assert.equal(judgeConsumptionStall({ total: 3, stale: 3, bySeq: {}, oldestAgeMs: 7 * 24 * H }).stalled, false, "积压不足不判");
  assert.equal(judgeConsumptionStall({ total: 61, stale: 0, bySeq: {}, oldestAgeMs: 2 * H }).stalled, false, "行龄不足不判（fresh 积压＝正常 writerHeld 期）");
  assert.equal(judgeConsumptionStall({ total: 61, stale: 0, bySeq: {}, oldestAgeMs: 0 }).stalled, false, "无时间戳安全向不判（降级不误报）");
  assert.equal(judgeConsumptionStall({ total: 5, stale: 5, bySeq: {}, oldestAgeMs: 7 * 24 * H }, { minBacklog: 3, minAgeMs: H }).stalled, true, "阈值可参");
});

test("结构锚：deliverCodex 防重跳过路径挂乙'清点（拆钩即红）", () => {
  const hookAt = SRC.indexOf("async function deliverCodex(");
  assert.ok(hookAt >= 0, "deliverCodex 在场");
  assert.ok(SRC.includes("judgeConsumptionStall(backlogBySeq(await codexQueueRows()"), "跳过路径挂乙'清点（防重时顺带清点积压）");
  assert.ok(SRC.indexOf("judgeConsumptionStall(backlogBySeq(await codexQueueRows()") > hookAt, "清点在 deliverCodex 体内");
  assert.ok(SRC.includes("stallNote"), "summary 行携带 ⚠ 证据注记");
});
