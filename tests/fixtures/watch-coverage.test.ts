// watch-coverage.test.ts — 值守覆盖自报判读三态回归（t-0365 乙，常政裁「乙＋丙一起」；右相终检补锚）。
// 被测：server/src/bus.ts watchCoverageOf——读 <home>/hook-state/active-ws.json（bus-watch 每轮自报
// 现役 ws 集合）判显式 workspace_root 是否在值守圈。三态语义：enrolled／uncovered／unknown（弱证据
// 宽容：文件缺/读不了/形状怪/tmp 残留半份 → unknown，不报警不进健康面）。
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { watchCoverageOf } from "../../server/src/bus.js";

function mkHome(doc: unknown | null, raw?: string): string {
  const home = fs.mkdtempSync(path.join(process.env["TEMP"] ?? ".", "wc-"));
  const hs = path.join(home, "hook-state");
  fs.mkdirSync(hs, { recursive: true });
  const file = path.join(hs, "active-ws.json");
  if (raw !== undefined) fs.writeFileSync(file, raw, "utf8");
  else if (doc !== null) fs.writeFileSync(file, JSON.stringify(doc), "utf8");
  return home;
}

const GOOD = { ts: "2026-11-30T04:00:00Z", pid: 1, ws: ["<repo 根>"] };

test("coverage·enrolled：ws 在自报集合内（归一：反斜杠/大写/尾斜杠）", () => {
  const home = mkHome(GOOD);
  const r = watchCoverageOf(home, "<repo 根>/");
  assert.equal(r.status, "enrolled");
  assert.equal(r.reported_at, "2026-11-30T04:00:00Z");
  const r2 = watchCoverageOf(home, "<repo 根>");
  assert.equal(r2.status, "enrolled", "反斜杠/大小写归一后同判");
});

test("coverage·uncovered：自报文件健康但 ws 不在圈内（提示走 watch-enroll）", () => {
  const home = mkHome(GOOD);
  const r = watchCoverageOf(home, "d:/somewhere/else");
  assert.equal(r.status, "uncovered");
});

test("coverage·unknown 三面：文件缺／坏 JSON／tmp 半份（rename 中断残留）——弱证据不判死", () => {
  assert.equal(watchCoverageOf(path.join(process.env["TEMP"] ?? ".", "wc-missing-xyz"), "d:/x").status, "unknown", "文件缺=unknown");
  const bad = mkHome(null, "{ not json !!");
  assert.equal(watchCoverageOf(bad, "d:/x").status, "unknown", "坏 JSON=unknown");
  const half = mkHome(null, '{"ts":"2026-11-30T04:00:00Z","pid":1,"ws":["d:/x"');
  assert.equal(watchCoverageOf(half, "d:/x").status, "unknown", "rename 中断的半份文件=unknown");
});

test("coverage·形状怪：ws 非数组／doc 非对象 → unknown（不采用也不报警）", () => {
  const wsNotArray = mkHome({ ts: "t", pid: 1, ws: "d:/x" });
  assert.equal(watchCoverageOf(wsNotArray, "d:/x").status, "unknown");
  const docNull = mkHome(null, "null");
  assert.equal(watchCoverageOf(docNull, "d:/x").status, "unknown");
});
