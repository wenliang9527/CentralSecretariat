// test-wake-core-judge.mjs — judgeSeat 清口回归（2026-11-28 滞后重复注入治理，挂矩阵第九行）
//
// judgeSeat 是值守判读唯一真相源（bus-watch daemon 五席共用）。此前零测试覆盖（t-0340 P2-1
// 结构性缺口同族——本件补 judgeSeat 清口面的锚）。四锚：
//   ①claimed 清口（新）：pending 单已 task.claimed（尾窗内）→ idle 不重投——t-0344 实景
//     （御史办单 32 分钟，宿主 latest-wins 吞并发、回合结束吐最后一发过期提醒）的咬合锚；
//   ②无 claimed 仍投（反向防误扩）：只有 created 无认领信号 → deliver（宁重投不丢单不变）；
//   ③终态清口回归（P2-3 既有行为）：task.terminal 行 → idle；
//   ④水位对账回归（口①既有行为）：principalCursor ≥ pending → idle。
//   ㉒㉓ RLY-01 持久投递面（Phase 2 线 A②，2026-12-07）：outbox 里的未结清投递并入判读面——
//     尾窗滑出后仍能投（方案卷验收门「关闭值守器 200+ 事件后恢复，定向单仍能投」的判读侧锚）；
//     且 outbox 并入**不绕过**四层防重（settled 过滤／busyHold 暂缓照旧）。
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { judgeSeat, writeCursor, PRESENCE_BUSY_MS, intentHeadsOf } from "./lib/wake-core.mjs";

const AGENT = "kimi-demo";
const ROSTER = new Set(["system", "A", AGENT]);

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "wake-judge-"));
}
/** 事件流尾窗行构造：task.created（payload 内联 → hydrate inline → classify hit）等 */
const createdRow = (seq, taskId) => ({ seq, kind: "task.created", agent_id: "A", task_id: taskId, payload: { to: AGENT, intent: "x" } });
const claimedRow = (seq, taskId, who) => ({ seq, kind: "task.claimed", agent_id: who ?? AGENT, task_id: taskId });
const doneRow = (seq, taskId) => ({ seq, kind: "task.completed", agent_id: "system", task_id: taskId, payload: { delegator: "A" } });
const leaseExpiredRow = (seq, taskId) => ({ seq, kind: "task.lease_expired", agent_id: "system", task_id: taskId, payload: { prev_owner: AGENT } });

// ── ⑰⑱ 断租静音缺口（2026-12-01 #2 实弹 t-0395 发现，常政「半小时没见新单」实景）：旧 claimedBusy
// 判「有 claimed 行且单未终态」——断租单回 ready 非终态，原 holder 被无限 ⏸（#2 通知单投递被自己的
// 判据堵死）。修＝claim 过的每单看该席视角最后状态：断租（其后同单 lease_expired）＝已回池不 busy；
// 重领打回 claimed 再算。

test("judgeSeat⑰ 断租不静音：claimed→lease_expired（单回 ready 未终态）→ busyHold false（通知单可达原 holder）", () => {
  const dir = tmpDir();
  const cursorPath = path.join(dir, "cursor.json");
  writeCursor(cursorPath, { seq: 2900, pendingWakeSeq: null, pendingTasks: [] });
  const tail = {
    rows: [
      createdRow(2905, "t-notice"),                 // #2 断租通知单（新定向单，应投）
      claimedRow(2895, "t-broke", AGENT),           // 原单曾认领
      leaseExpiredRow(2901, "t-broke"),             // 已断租（单回 ready 非终态）——旧判据在此卡死
    ],
    max: 2905,
  };
  const r = judgeSeat({ busDir: dir, ws: "w1", agent: AGENT, cursorPath, principalCursor: 2900, dry: false, tail, roster: ROSTER });
  assert.equal(r.action, "deliver");
  assert.equal(r.busyHold, false, "断租已回池 → 不 busy（投递放行——t-0395 被挡死场景的反转锚）");
});

test("judgeSeat⑱ 断租后重领 → busyHold true（重新认领打回在手，防排除面恒真）", () => {
  const dir = tmpDir();
  const cursorPath = path.join(dir, "cursor.json");
  writeCursor(cursorPath, { seq: 2900, pendingWakeSeq: null, pendingTasks: [] });
  const tail = {
    rows: [
      createdRow(2905, "t-notice"),
      claimedRow(2895, "t-broke", AGENT),
      leaseExpiredRow(2901, "t-broke"),
      claimedRow(2903, "t-broke", AGENT),           // 重领（在 t-notice 建出之前）→ 在手
    ],
    max: 2905,
  };
  const r = judgeSeat({ busDir: dir, ws: "w1", agent: AGENT, cursorPath, principalCursor: 2900, dry: false, tail, roster: ROSTER });
  assert.equal(r.action, "deliver");
  assert.equal(r.busyHold, true, "重领后单在手 → busy 照判（分账只豁免断租态，不豁免在途态）");
});

test("judgeSeat①：pending 单已 claimed（尾窗内）→ idle 不重投（t-0344 滞后重复注入治理锚）", () => {
  const dir = tmpDir();
  const cursorPath = path.join(dir, "cursor.json");
  writeCursor(cursorPath, { seq: 2545, pendingWakeSeq: 2550, pendingTasks: ["t-1"] });
  const tail = { rows: [createdRow(2550, "t-1"), claimedRow(2552, "t-1")], max: 2552 };
  const r = judgeSeat({ busDir: dir, ws: "w1", agent: AGENT, cursorPath, principalCursor: 2545, dry: false, tail, roster: ROSTER });
  assert.equal(r.action, "idle", `已认领在办的单必须静默（实得 ${r.action}）`);
  const cur = JSON.parse(fs.readFileSync(cursorPath, "utf8"));
  assert.equal(cur.pendingWakeSeq, null, "清口落盘（idle 轮写回无 pending）");
  assert.ok(cur.seq >= 2552, `游标前移过 claimed 行（实得 ${cur.seq}）`);
});

test("judgeSeat②：只有 created 无 claimed/terminal → deliver（宁重投不丢单语义不变）", () => {
  const dir = tmpDir();
  const cursorPath = path.join(dir, "cursor.json");
  writeCursor(cursorPath, { seq: 2545, pendingWakeSeq: 2550, pendingTasks: ["t-1"] });
  const tail = { rows: [createdRow(2550, "t-1")], max: 2550 };
  const r = judgeSeat({ busDir: dir, ws: "w1", agent: AGENT, cursorPath, principalCursor: 2545, dry: false, tail, roster: ROSTER });
  assert.equal(r.action, "deliver", `无认领信号必须保持重投（实得 ${r.action}）`);
  assert.deepEqual(r.tasks, ["t-1"]);
  assert.match(r.cue, /t-1/, "cue 点名单号");
});

test("judgeSeat③：pending 单已终态 → idle（P2-3 既有清口回归）", () => {
  const dir = tmpDir();
  const cursorPath = path.join(dir, "cursor.json");
  writeCursor(cursorPath, { seq: 2545, pendingWakeSeq: 2550, pendingTasks: ["t-1"] });
  const tail = { rows: [createdRow(2550, "t-1"), doneRow(2555, "t-1")], max: 2555 };
  const r = judgeSeat({ busDir: dir, ws: "w1", agent: AGENT, cursorPath, principalCursor: 2545, dry: false, tail, roster: ROSTER });
  assert.equal(r.action, "idle", "终态单重投无意义（t-0291）");
});

test("judgeSeat④：受方拉档水位 ≥ pending → 仍 deliver（155 支水位对账清口已废——t-0372 吞单实锚：拉档≠看过≠处理，holding 不列 ready 单，水位清活单＝吞；职能由 159 支＋活单重扫取代）", () => {
  const dir = tmpDir();
  const cursorPath = path.join(dir, "cursor.json");
  writeCursor(cursorPath, { seq: 2545, pendingWakeSeq: 2550, pendingTasks: ["t-1"] });
  const tail = { rows: [createdRow(2550, "t-1")], max: 2550 };
  const r = judgeSeat({ busDir: dir, ws: "w1", agent: AGENT, cursorPath, principalCursor: 2615, dry: false, tail, roster: ROSTER });
  assert.equal(r.action, "deliver", `活单不受水位清（旧 155 支吞 t-0372 实锚；实得 ${r.action}）`);
  assert.deepEqual(r.tasks, ["t-1"]);
});

test("judgeSeat⑤：首装吞存量——终态存量不投（首装语义回归）", () => {
  const dir = tmpDir();
  const cursorPath = path.join(dir, "cursor.json"); // 缺位 → 首装分支
  const tail = { rows: [createdRow(2550, "t-1"), doneRow(2555, "t-1")], max: 2555 };
  const r = judgeSeat({ busDir: dir, ws: "w1", agent: AGENT, cursorPath, principalCursor: 0, dry: false, tail, roster: ROSTER });
  assert.equal(r.action, "idle", "首装不回放历史（存量终态单不投）");
});

test("judgeSeat⑥：增量段同批 created+claimed（快任务）→ idle 不投（S4 白醒过滤，与桥 pendingVerdict 对齐）", () => {
  const dir = tmpDir();
  const cursorPath = path.join(dir, "cursor.json");
  writeCursor(cursorPath, { seq: 2673, pendingWakeSeq: null });
  const tail = { rows: [createdRow(2674, "t-9"), claimedRow(2675, "t-9"), { seq: 2676, kind: "task.progress", agent_id: AGENT, task_id: "t-9" }], max: 2676 };
  const r = judgeSeat({ busDir: dir, ws: "w1", agent: AGENT, cursorPath, principalCursor: 2673, dry: false, tail, roster: ROSTER });
  assert.equal(r.action, "idle", "28 秒快接的单增量判读不得白醒（t-0358 双投治理）");
  const cur = JSON.parse(fs.readFileSync(cursorPath, "utf8"));
  assert.ok(cur.seq >= 2676, "游标照常推进过同批尾（不漏后续真新单）");
});

test("judgeSeat⑦：同款序列但单未认领 → deliver（S4 反向防误扩锚，宁重投不丢单）", () => {
  const dir = tmpDir();
  const cursorPath = path.join(dir, "cursor.json");
  writeCursor(cursorPath, { seq: 2673, pendingWakeSeq: null });
  const tail = { rows: [createdRow(2674, "t-9"), { seq: 2676, kind: "task.progress", agent_id: AGENT, task_id: "t-9" }], max: 2676 };
  const r = judgeSeat({ busDir: dir, ws: "w1", agent: AGENT, cursorPath, principalCursor: 2673, dry: false, tail, roster: ROSTER });
  assert.equal(r.action, "deliver", "无 claimed 信号照投（S4 只拦同批已认领/终态）");
  assert.deepEqual(r.tasks, ["t-9"]);
});

// ── ⑤⑥⑦ pending 重投退避门（甲案，2026-11-30 常政裁；t-0369 实景：未认领期每 60s 重投 7 连发
// 堆窗口——根治上限受宿主无已读回执约束，本门只节流：3min 内重投拦下、首投恒放行、清口不受影响）。
import { pendingReplayGate } from "./lib/wake-core.mjs";

test("⑤ 退避门·首投恒放行（pendingPrev 空或不同 seq＝首投，不受 3min 窗约束）", () => {
  const NOW = Date.parse("2026-11-30T08:00:00Z");
  assert.deepEqual(pendingReplayGate({ pendingPrev: null, seq: 2756, lastReplayMs: NOW }, NOW), { allow: true }, "游标无 pending＝首投放行");
  assert.deepEqual(pendingReplayGate({ pendingPrev: 2700, seq: 2756, lastReplayMs: NOW }, NOW), { allow: true }, "不同 seq＝新 pending 首投放行");
  assert.deepEqual(pendingReplayGate({ pendingPrev: undefined, seq: 2756 }, NOW), { allow: true });
});

test("⑥ 退避门·重投窗内拦／窗过期放行（数据来源行＝nowMs-lastReplayMs 与 minGap 比较）", () => {
  const NOW = Date.parse("2026-11-30T08:00:00Z");
  const g1 = pendingReplayGate({ pendingPrev: 2756, seq: 2756, lastReplayMs: NOW - 60_000 }, NOW);
  assert.equal(g1.allow, false, "1min 前刚重投过 → 拦");
  assert.ok(g1.waitMs > 0 && g1.waitMs <= 3 * 60_000, "waitMs 报剩余等待");
  const g2 = pendingReplayGate({ pendingPrev: 2756, seq: 2756, lastReplayMs: NOW - 180_000 }, NOW);
  assert.deepEqual(g2, { allow: true }, "恰 3min → 放行");
  assert.deepEqual(pendingReplayGate({ pendingPrev: 2756, seq: 2756 }, NOW), { allow: true }, "无时间戳（老游标形态）→ 放行（宁重投不丢单）");
});

// ── ⑧⑨ §4.4 宁延勿抢·busyHold（2026-11-30 常政质询「正在工作怎么还能投递」——值守器版探忙：
// 受方名下 claimed 未终态在途单＝busy → deliver 附 busyHold，调用方拦投（游标不动，busy 解除自动补投）。
// 桥 dsh 通道既有同纪律（resolveAgent probe.busy），值守器五席此前无 busy 概念＝真缺陷，t-0369 实景 7 连发。

test("judgeSeat⑧ busyHold：受方名下有 claimed 未终态在途单 → deliver 附 busyHold（调用方拦投）", () => {
  const dir = tmpDir();
  const cursorPath = path.join(dir, "cursor.json");
  writeCursor(cursorPath, { seq: 2600, pendingWakeSeq: null, pendingTasks: [] });
  const tail = {
    rows: [
      createdRow(2605, "t-new"),            // 新定向单（应投）
      claimedRow(2602, "t-busy", AGENT),    // 受方在途单（busy 证据）——claimed 在 created 之前也须判 busy
    ],
    max: 2605,
  };
  const r = judgeSeat({ busDir: dir, ws: "w1", agent: AGENT, cursorPath, principalCursor: 2600, dry: false, tail, roster: ROSTER });
  assert.equal(r.action, "deliver", "判读仍产 deliver（busy 拦截在调用方，游标不动语义）");
  assert.equal(r.busyHold, true, "busyHold 标记必须在场（受方在途单 t-busy claimed 未终态）");
});

test("judgeSeat⑨ busyHold 解除：在途单终态落账 → busyHold false（办完自动补投）", () => {
  const dir = tmpDir();
  const cursorPath = path.join(dir, "cursor.json");
  writeCursor(cursorPath, { seq: 2600, pendingWakeSeq: null, pendingTasks: [] });
  const tail = {
    rows: [
      createdRow(2605, "t-new"),
      claimedRow(2602, "t-busy", AGENT),
      doneRow(2604, "t-busy"),              // 在途单已终态 → busy 解除
    ],
    max: 2605,
  };
  const r = judgeSeat({ busDir: dir, ws: "w1", agent: AGENT, cursorPath, principalCursor: 2600, dry: false, tail, roster: ROSTER });
  assert.equal(r.busyHold, false, "在途单终态 → busy 解除（补投面恢复）");
  assert.equal(r.action, "deliver", "新单照投");
});

// ── ⑩⑪ 活单重扫（t-0372 吞单实锚修，2026-11-30）────────────────────────────
// opStatus cursor=拉档时台账 maxSeq（bus.ts:1581）——御史办单期间拉档把 cursor 抬过未领单的
// created seq → 增量判读（seq>mainSeq）永不命中＝静默吞单（t-0372：无 cue、无认领、值守器 idle）。
// 修＝待办判据从「行是新的」改「单活着」（created 无 claimed 无 terminal）——尾窗活单重扫并入。

test("judgeSeat⑩ 活单重扫：created(seq≤游标) 未领单不再被水位吞——t-0372 实锚复刻", () => {
  const dir = tmpDir();
  const cursorPath = path.join(dir, "cursor.json");
  // 游标 2782（已被御史拉档推过 t-0372 的 created seq 2781）——旧码此处 idle 吞单
  writeCursor(cursorPath, { seq: 2782, pendingWakeSeq: null, pendingTasks: [] });
  const tail = {
    rows: [
      createdRow(2781, "t-0372"),              // 未领活单（created seq ≤ 游标）
      doneRow(2782, "t-0371"),                 // 上一单终态（busy 解除）
    ],
    max: 2782,
  };
  const r = judgeSeat({ busDir: dir, ws: "w1", agent: AGENT, cursorPath, principalCursor: 2782, dry: false, tail, roster: ROSTER });
  assert.equal(r.action, "deliver", `活单必须命中（旧码被水位吞＝t-0372 实锚；实得 ${r.action}）`);
  assert.deepEqual(r.tasks, ["t-0372"], "命中恰为被吞活单");
});

test("judgeSeat⑪ 活单重扫排除面：已认领/已终态不命中；pending 与活单合并投", () => {
  const dir = tmpDir();
  const cursorPath = path.join(dir, "cursor.json");
  writeCursor(cursorPath, { seq: 2700, pendingWakeSeq: 2701, pendingTasks: ["t-old"] });
  const tail = {
    rows: [
      createdRow(2701, "t-old"),
      createdRow(2703, "t-live"),              // 活单（未领未终态）
      createdRow(2704, "t-done2"),             // 已终态 → 排除
      claimedRow(2705, "t-claimed2", "A"),     // 已认领 → 排除
      doneRow(2706, "t-done2"),
    ],
    max: 2706,
  };
  const r = judgeSeat({ busDir: dir, ws: "w1", agent: AGENT, cursorPath, principalCursor: 2700, dry: false, tail, roster: ROSTER });
  assert.equal(r.action, "deliver");
  assert.ok(r.tasks.includes("t-old"), "旧 pending 保持");
  assert.ok(r.tasks.includes("t-live"), "活单并入一起投");
  assert.ok(!r.tasks.includes("t-done2"), "终态单不命中");
  assert.ok(!r.tasks.includes("t-claimed2"), "已认领单不命中");
});

// ── ⑫⑬ presence busy（2026-12-01 常政批「总线没有标志嘛」第三判据）────────────
// t-0379 余响实锚：御史处理死单注入的 7 分钟（bus_claim 被拒/查记，名下零 claimed）busyHold
// 判 idle → 重投照放。总线早就在记在场（last_seen_ms 每调用刷新＋opStatus 落盘 principals.json）
// ——信号存在，值守器此前读不到。判据升级＝claimed 在途 ∨ presence 新鲜（<PRESENCE_BUSY_MS）。

test("judgeSeat⑫ presence busy：受方 3min 内有总线活动（last_seen 新鲜）→ busyHold（无单工作期补盲）", () => {
  const dir = tmpDir();
  const cursorPath = path.join(dir, "cursor.json");
  writeCursor(cursorPath, { seq: 2800, pendingWakeSeq: null, pendingTasks: [] });
  const tail = { rows: [createdRow(2808, "t-0379")], max: 2808 };
  const NOW = Date.parse("2026-12-01T01:12:00Z");
  // 受方 60s 前刚调过总线工具（处理注入回合中）——台账上零 claimed，旧判据看不见
  const r = judgeSeat({ busDir: dir, ws: "w1", agent: AGENT, cursorPath, principalCursor: 2800, dry: false, tail, roster: ROSTER, presenceMs: NOW - 60_000, nowMs: NOW });
  assert.equal(r.action, "deliver", "判读仍产 deliver（busy 拦截在调用方）");
  assert.equal(r.busyHold, true, "presence 新鲜 → busyHold（无单工作期盲区补上）");
  assert.equal(r.claimedBusy, false, "台账判据本例不命中（零 claimed）——busyHold 全靠 presence");
  assert.equal(r.presenceBusy, true, "presence 判据命中标记在场");
});

test("judgeSeat⑬ presence 解除：last_seen 陈旧/缺文件（undefined）→ 不判，宁重投不丢单", () => {
  const dir = tmpDir();
  const cursorPath = path.join(dir, "cursor.json");
  writeCursor(cursorPath, { seq: 2800, pendingWakeSeq: null, pendingTasks: [] });
  const tail = { rows: [createdRow(2808, "t-0379")], max: 2808 };
  const NOW = Date.parse("2026-12-01T01:12:00Z");
  const r1 = judgeSeat({ busDir: dir, ws: "w1", agent: AGENT, cursorPath, principalCursor: 2800, dry: false, tail, roster: ROSTER, presenceMs: NOW - 10 * 60_000, nowMs: NOW });
  assert.equal(r1.busyHold, false, "last_seen 10min 前（>180s）→ presence 不命中");
  const r2 = judgeSeat({ busDir: dir, ws: "w1", agent: AGENT, cursorPath, principalCursor: 2800, dry: false, tail, roster: ROSTER, nowMs: NOW });
  assert.equal(r2.busyHold, false, "presenceMs 缺（降级）→ 不判 busy（宁重投不丢单）");
});

// ── ⑭⑮ 退避门阶梯化（2026-12-01 常政批）──────────────────────────────────
// 恒定 3min 在受方长忙期仍每 3min 一发（t-0379 余响：第二发被宿主排队到办结后吐出＝纯打断）
// ——指数间隔 3→9→27min 封顶 30min（replayCount 每实际放行一次 +1）。首投救单能力保留。

test("⑭ 退避门阶梯：count 0/1/2 → gap 3/9/27min；count≥2 封顶 30min（数据来源行＝3**count）", () => {
  const NOW = Date.parse("2026-12-01T08:00:00Z");
  const mk = (count, lastMs) => pendingReplayGate({ pendingPrev: 2808, seq: 2808, lastReplayMs: lastMs, replayCount: count }, NOW);
  assert.equal(mk(0, NOW - 2 * 60_000).allow, false, "count=0 刚投 2min → 拦（gap 3min）");
  assert.equal(mk(0, NOW - 4 * 60_000).allow, true, "count=0 过 3min → 放行");
  assert.equal(mk(1, NOW - 5 * 60_000).allow, false, "count=1 过 3min 但 gap=9min → 拦");
  assert.equal(mk(1, NOW - 10 * 60_000).allow, true, "count=1 过 9min → 放行");
  assert.equal(mk(2, NOW - 20 * 60_000).allow, false, "count=2 过 9min 但 gap=27min → 拦");
  assert.equal(mk(3, NOW - 28 * 60_000).allow, false, "count=3 gap 封顶 30min → 28min 仍拦");
  assert.equal(mk(5, NOW - 31 * 60_000).allow, true, "count=5 过 30min 封顶 → 放行");
});

test("⑮ 阶梯兼容：无 count（老游标形态）→ 视作 count=0（3min 首档，宁重投不丢单不变）", () => {
  const NOW = Date.parse("2026-12-01T08:00:00Z");
  assert.deepEqual(pendingReplayGate({ pendingPrev: 2808, seq: 2808, lastReplayMs: NOW - 4 * 60_000 }, NOW), { allow: true }, "无 replayCount → count=0 → 3min 档 → 4min 放行");
  assert.deepEqual(pendingReplayGate({ pendingPrev: 2808, seq: 2808 }, NOW), { allow: true }, "无时间戳（老游标）→ 放行");
  assert.equal(PRESENCE_BUSY_MS, 180_000, "presence 判据常量 180s（数据来源行）");
});

// ── ⑯~⑲ t-0380 左相检 P1-1/P2-3 修（2026-12-01）────────────────────────────
// P1-1：presenceBusy 缺时序判据——活动若早于单的 created＝不是为这张单在忙（真账 13/219 单 6%
// 误 hold 全落最活跃席）。修＝活动须晚于本批最早活单 created；created 不可得 → 退化现行为（保守）。
// P2-3：last_seen 在未来（跨机时钟偏移）→ ageMs 为负恒小于阈值＝永久 hold——钳 ageMs>=0。

test("judgeSeat⑯ 时序判据：活动早于单建（受方刚收尾、新单随后到）→ 不 hold（P1-1 修，真账 6% 误 hold 场景）", () => {
  const dir = tmpDir();
  const cursorPath = path.join(dir, "cursor.json");
  writeCursor(cursorPath, { seq: 2800, pendingWakeSeq: null, pendingTasks: [] });
  const NOW = Date.parse("2026-12-01T08:00:10Z");
  const tail = { rows: [{ ...createdRow(2808, "t-new"), ts: "2026-12-01T08:00:00.000Z" }], max: 2808 };
  // 受方最后活动 08:00:00 前 10s（早于单建 08:00:00）＝那次活动与这张单无关
  const r = judgeSeat({ busDir: dir, ws: "w1", agent: AGENT, cursorPath, principalCursor: 2800, dry: false, tail, roster: ROSTER, presenceMs: NOW - 10_000, nowMs: NOW });
  assert.equal(r.busyHold, false, `活动早于单建 → busyProvesWork=false → 不 hold（实得 ${r.busyHold}）`);
  assert.equal(r.presenceBusy, false);
});

test("judgeSeat⑰ 时序判据保持：活动晚于单建（被叫醒后处理中）→ hold 保持（t-0379 真场景不削弱）", () => {
  const dir = tmpDir();
  const cursorPath = path.join(dir, "cursor.json");
  writeCursor(cursorPath, { seq: 2800, pendingWakeSeq: null, pendingTasks: [] });
  const NOW = Date.parse("2026-12-01T08:02:00Z");
  const tail = { rows: [{ ...createdRow(2808, "t-new"), ts: "2026-12-01T08:00:00.000Z" }], max: 2808 };
  // 单建 08:00:00，受方 08:01:30 有活动（晚于单建 90s）＝正在处理相关事
  const r = judgeSeat({ busDir: dir, ws: "w1", agent: AGENT, cursorPath, principalCursor: 2800, dry: false, tail, roster: ROSTER, presenceMs: NOW - 30_000, nowMs: NOW });
  assert.equal(r.busyHold, true, "活动晚于单建且新鲜 → hold 保持");
  assert.equal(r.presenceBusy, true);
});

test("judgeSeat⑱ 时序判据降级：created 行缺 ts（老 pending 滑出尾窗）→ 退化现行为（保守 hold 保持）", () => {
  const dir = tmpDir();
  const cursorPath = path.join(dir, "cursor.json");
  writeCursor(cursorPath, { seq: 2800, pendingWakeSeq: 2801, pendingTasks: ["t-old"] });
  const NOW = Date.parse("2026-12-01T08:02:00Z");
  const tail = { rows: [createdRow(2801, "t-old")], max: 2801 }; // created 行无 ts 字段
  const r = judgeSeat({ busDir: dir, ws: "w1", agent: AGENT, cursorPath, principalCursor: 2800, dry: false, tail, roster: ROSTER, presenceMs: NOW - 60_000, nowMs: NOW });
  assert.equal(r.busyHold, true, "created 不可得 → busyProvesWork=true（保守不误投）");
});

test("judgeSeat⑲ 下界钳制：last_seen 在未来（时钟偏移）→ 不 hold（P2-3 修：负 age 恒小于阈值＝永久 hold 的坑）", () => {
  const dir = tmpDir();
  const cursorPath = path.join(dir, "cursor.json");
  writeCursor(cursorPath, { seq: 2800, pendingWakeSeq: null, pendingTasks: [] });
  const NOW = Date.parse("2026-12-01T08:00:00Z");
  const tail = { rows: [{ ...createdRow(2808, "t-new"), ts: "2026-12-01T07:58:00.000Z" }], max: 2808 };
  const r1 = judgeSeat({ busDir: dir, ws: "w1", agent: AGENT, cursorPath, principalCursor: 2800, dry: false, tail, roster: ROSTER, presenceMs: NOW + 3_600_000, nowMs: NOW });
  assert.equal(r1.busyHold, false, "last_seen 未来 1h（ageMs=-3600s）→ 不判 busy（钳生效）");
  const r2 = judgeSeat({ busDir: dir, ws: "w1", agent: AGENT, cursorPath, principalCursor: 2800, dry: false, tail, roster: ROSTER, presenceMs: NOW + 5_000, nowMs: NOW });
  assert.equal(r2.busyHold, false, "last_seen 未来 5s（ageMs=-5s）→ 同钳");
});

// P1-2 结构锚：计数递增必须在 deliver 成功之后（投递失败零打扰不该跳档——左相探针 R2 实锚）
test("结构锚：pendingReplayCount 补写行在 seat.deliver 之后（P1-2——递增前置＝失败也被记打扰）", () => {
  const src = fs.readFileSync(new URL("./bus-watch.mjs", import.meta.url), "utf8");
  const iDeliver = src.indexOf("await seat.deliver(ref, r.cue)");
  const iCount = src.indexOf("pendingReplayCount: (r.replayCount ?? 0) + 1");
  assert.ok(iDeliver >= 0, "deliver 调用在场");
  assert.ok(iCount >= 0, "计数补写行在场");
  assert.ok(iDeliver < iCount, "补写必须在 deliver 之后（失败不 +1——阶梯立意「每次拦截可证明送达」）");
  const iWrite = src.indexOf("pendingReplayCount: r.isPendingReplay ? (r.replayCount ?? 0) : 0");
  assert.ok(iWrite >= 0 && iWrite < iDeliver, "游标先写（挂 pending 不丢单）且不夹带 +1");
});
// ── ⑲⑳㉑ 投递 cue 附 intent 摘要（mimo 建议②，2026-12-01「没有就开工」）：intent 认领后才可见——
// 认领关键要求写在 intent＝执行席认领时读不到（t-0394/0392 三轮实弹结构性互斥）。cue 附三级取头
// （内联 payload／外置文件／GC 摘要 intent_head），≤100 字×前 3 单防洪水。
test("judgeSeat⑲ cue 附 intent 头：内联 payload（认领前即见要求——dispatch 互斥课的机制解）", () => {
  const dir = tmpDir();
  const cursorPath = path.join(dir, "cursor.json");
  writeCursor(cursorPath, { seq: 3000, pendingWakeSeq: null, pendingTasks: [] });
  const tail = { rows: [{ seq: 3005, kind: "task.created", agent_id: "A", task_id: "t-param", payload: { to: AGENT, intent: "认领时必须带 lease_ms=120000 短租约——漏带则实验作废" } }], max: 3005 };
  const r = judgeSeat({ busDir: dir, ws: "w1", agent: AGENT, cursorPath, principalCursor: 3000, dry: false, tail, roster: ROSTER });
  assert.equal(r.action, "deliver");
  assert.ok(r.cue.includes("lease_ms=120000"), "cue 附 intent 头——执行席在认领前即见关键要求");
});

test("intentHeadsOf⑳ 外置 payload 文件（>512B 外置面）→ 头附入（纯函数直测；全链见⑲）", () => {
  const dir = tmpDir();
  const evDir = path.join(dir, "events");
  fs.mkdirSync(evDir, { recursive: true });
  fs.writeFileSync(path.join(evDir, "e3015-x.json"), JSON.stringify({ intent: "外置单的意图头——读文件面可达" }), "utf8");
  const rows = [{ seq: 3015, kind: "task.created", agent_id: "A", task_id: "t-ext", payload_ref: "events/e3015-x.json" }];
  const heads = intentHeadsOf(rows, ["t-ext"], dir, "w1");
  assert.equal(heads.get("t-ext"), "外置单的意图头——读文件面可达", "外置 payload 经文件读取取头");
});

test("judgeSeat tail 漏单：旧 created 被 200 条噪声挤出后，从 state.json 补扫活跃定向单", () => {
  const dir = tmpDir();
  const cursorPath = path.join(dir, "cursor.json");
  writeCursor(cursorPath, { seq: 0, pendingWakeSeq: null, pendingTasks: [] });
  fs.writeFileSync(path.join(dir, "state.json"), JSON.stringify({
    schema_version: 1,
    tasks: [
      { task_id: "t-old", status: "ready", delegatee: AGENT, delegator: "A" },
      { task_id: "t-done", status: "completed", delegatee: AGENT, delegator: "A" },
      { task_id: "t-other", status: "ready", delegatee: "someone-else", delegator: "A" },
    ],
  }));
  const rows = [{ seq: 1, kind: "task.created", agent_id: "A", task_id: "t-old", payload: { to: AGENT, intent: "old" } }];
  for (let i = 2; i <= 201; i++) rows.push({ seq: i, kind: "agent.joined", agent_id: "A" });
  const tail = { rows: rows.slice(-200), max: 201 };
  const r = judgeSeat({ busDir: dir, ws: "w1", agent: AGENT, cursorPath, principalCursor: 0, dry: false, tail, roster: ROSTER });
  assert.equal(r.action, "deliver", "尾窗丢掉旧 created 后必须由 state.json 补回");
  assert.deepEqual(r.tasks, ["t-old"], "只补活跃定向单，终态与他人任务排除");
});

test("intentHeadsOf㉑ GC 后走 payload-digests 摘要（#20 面复用）＋洪水防（>3 单只取前 3）", () => {
  const dir = tmpDir();
  const evDir = path.join(dir, "events");
  fs.mkdirSync(evDir, { recursive: true });
  fs.writeFileSync(
    path.join(evDir, "payload-digests.jsonl"),
    JSON.stringify({ event_id: "e3020-y", intent_head: "GC 后唯一幸存的意图头" }) + "\n",
    "utf8",
  );
  const rows = [{ seq: 3020, kind: "task.created", agent_id: "A", task_id: "t-gc", payload_ref: "events/e3020-y.json" }];
  const heads = intentHeadsOf(rows, ["t-gc"], dir, "w1");
  assert.equal(heads.get("t-gc"), "GC 后唯一幸存的意图头", "外置已 GC → digest intent_head 兜底");
  const rows5 = [1, 2, 3, 4, 5].map((i) => ({ seq: 3030 + i, kind: "task.created", agent_id: "A", task_id: "t-m" + i, payload: { to: AGENT, intent: "意图" + i } }));
  const heads5 = intentHeadsOf(rows5, ["t-m1", "t-m2", "t-m3", "t-m4", "t-m5"], dir, "w1");
  assert.equal(heads5.size, 3, "最多前 3 单附头（防注入洪水）");
  assert.equal(heads5.get("t-m4"), undefined, "第 4 单起不附");
});

// ── ㉒㉓ RLY-01 持久投递面（Phase 2 线 A②）：outbox 并入判读面，但四层防重一层不减 ──────────
test("judgeSeat㉒ RLY-01：尾窗无命中但 outbox 有未结清投递 → deliver（尾窗滑出后仍投——本件存在的理由）", () => {
  const dir = tmpDir();
  const cursorPath = path.join(dir, "cursor.json");
  writeCursor(cursorPath, { seq: 5000, pendingWakeSeq: null, pendingTasks: [] });
  // 尾窗里完全没有该单的 created 行（模拟已被 200+ 事件挤出）
  const tail = { rows: [{ seq: 5001, kind: "task.progress", agent_id: "A", task_id: "t-other" }], max: 5001 };
  const r = judgeSeat({
    busDir: dir, ws: "w1", agent: AGENT, cursorPath, principalCursor: 5000, dry: false, tail, roster: ROSTER,
    outboxTasks: ["t-lost"], outboxProblems: [],
  });
  assert.equal(r.action, "deliver", "outbox 记得该投 → 必须投（修前尾窗无命中直接 idle＝静默丢单）");
  assert.deepEqual(r.tasks, ["t-lost"]);
});

test("judgeSeat㉓ RLY-01：outbox 并入不绕过四层防重——已 settled 的过滤掉；busyHold 时仍暂缓", () => {
  const dir = tmpDir();
  const cursorPath = path.join(dir, "cursor.json");
  writeCursor(cursorPath, { seq: 6000, pendingWakeSeq: null, pendingTasks: [] });
  // t-done 已在尾窗出现 claimed → settled；t-live 未结清
  const tail = { rows: [createdRow(5999, "t-done"), claimedRow(6001, "t-done")], max: 6001 };
  const r1 = judgeSeat({
    busDir: dir, ws: "w1", agent: AGENT, cursorPath, principalCursor: 6000, dry: false, tail, roster: ROSTER,
    outboxTasks: ["t-done", "t-live"], outboxProblems: [],
  });
  assert.equal(r1.action, "deliver");
  assert.ok(!r1.tasks.includes("t-done"), "已认领/终态的单即使 outbox 仍列也不得投（settled 过滤不动）");
  assert.ok(r1.tasks.includes("t-live"), "未结清的单照投");

  // busyHold：本席名下有在途单 → 暂缓（outbox 不豁免 busy 判据）
  const dir2 = tmpDir();
  const cursor2 = path.join(dir2, "cursor.json");
  writeCursor(cursor2, { seq: 7000, pendingWakeSeq: null, pendingTasks: [] });
  const tail2 = { rows: [createdRow(6990, "t-mine"), claimedRow(6991, "t-mine", AGENT)], max: 7000 };
  const r2 = judgeSeat({
    busDir: dir2, ws: "w1", agent: AGENT, cursorPath: cursor2, principalCursor: 7000, dry: false, tail: tail2, roster: ROSTER,
    outboxTasks: ["t-live"], outboxProblems: [],
  });
  assert.equal(r2.busyHold, true, "★outbox 并入不豁免 busyHold——四层防重是补强非替换的反向锚");
});
