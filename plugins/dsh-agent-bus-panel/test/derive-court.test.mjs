// derive-court.test.mjs — V7 朝堂 + 事件双计数 + progress 自述
//
// 三块新能力各自守门：
//   ① countEvents：业务事件 vs 系统信号的区分（修「7 事件全是 bus.started」的误导）
//   ② deriveTasks 的 progress_log：progress.summary 不能丢（谁在干什么的唯一来源）
//   ③ deriveCourt：presence 是推断、holding 归属、外来代分组
import { test } from "node:test";
import assert from "node:assert/strict";

import {
  countEvents,
  isBusinessEvent,
  SIGNAL_KINDS,
  deriveTasks,
  deriveCourt,
  groupCourt,
  PRESENCE,
} from "../src/derive.js";
import { buildCourt } from "../src/roles.js";

const NOW = Date.parse("2026-11-14T10:00:00.000Z");

/**
 * 席位清单 fixture（v0.5 / M-A 起编制来自 seats.json，不再是硬编码表）。
 *
 * 本文件的主题是 deriveCourt 的**派生逻辑**，不是席位来源；所以这里只喂一份最小的
 * 「校验通过」清单模型，让 buildCourt 能把身份解析成席位。席位来源本身的测试在
 * `roles.test.mjs` 与 `seats.test.mjs`。
 */
const SEATS = {
  state: "ok",
  label: "编制健康",
  seats: [
    { seat: "中书", seal: "bus-zcode", agent_id: "zc-demo", duty: ["entry", "sort"], review: "L0-self", resident: true, channels: [], bindings: {} },
    { seat: "参议", seal: "bus-dsh", agent_id: "dsh-demo", duty: ["draft"], review: "L1-lead", resident: true, channels: [], bindings: {} },
    { seat: "访客", seal: "bus-kimi", agent_id: "kimi-demo", duty: [], review: "L2-second", resident: false, channels: [], bindings: {} },
  ],
  vacated: [{ seal: "bus-cline", since: "2026-11-15", note: "去职" }],
  checks: [],
  errors: [],
  warnings: [],
  v2_skipped: false,
};

/** 造一条事件。 */
function ev(seq, kind, agent, opts = {}) {
  return {
    event_id: "e" + seq,
    seq,
    ts: opts.ts ?? new Date(NOW - (opts.agoMs ?? 0)).toISOString(),
    kind,
    agent_id: agent,
    task_id: opts.task_id,
    ide: opts.ide,
    payload: opts.payload,
    workspace_root: "d:/x",
    schema_version: 1,
    _seg: 1,
    _row: seq,
    _payload_state: "inline",
  };
}

// ── 一、业务事件 vs 系统信号 ──────────────────────────────────────────────

test("countEvents：bus.started 不算业务事件（实测 7 行里 6 行是它）", () => {
  const events = [
    ev(1, "agent.joined", "zc-demo"),
    ev(2, "bus.started", "system"),
    ev(4, "bus.started", "system"),
    ev(15, "bus.started", "system"),
    ev(30, "bus.started", "system"),
    ev(38, "bus.started", "system"),
    ev(44, "bus.started", "system"),
  ];
  const s = countEvents(events);
  assert.equal(s.total, 7);
  assert.equal(s.signal, 6, "6 条 bus.started 是信号");
  assert.equal(s.business, 1, "只有 agent.joined 算业务");
  assert.equal(s.by_kind["bus.started"], 6);
});

test("isBusinessEvent：task.* 与 agent.joined 是业务，其余信号", () => {
  for (const k of ["task.created", "task.claimed", "task.progress", "task.completed", "agent.joined"]) {
    assert.equal(isBusinessEvent({ kind: k }), true, k + " 应是业务");
  }
  for (const k of SIGNAL_KINDS) {
    assert.equal(isBusinessEvent({ kind: k }), false, k + " 应是信号");
  }
  assert.equal(isBusinessEvent({}), false, "无 kind 不算业务");
});

test("countEvents：空数组与怪异输入不炸", () => {
  const empty = countEvents([]);
  assert.equal(empty.total, 0);
  assert.equal(empty.business, 0);
  assert.equal(empty.signal, 0);
  assert.deepEqual(Object.keys(empty.by_kind), [], "by_kind 用 null 原型，比较键集合而非对象本身");
  const s = countEvents([{ kind: undefined }, null, {}]);
  assert.equal(s.total, 3);
  assert.equal(s.business, 0);
});

// ── 二、progress.summary 不能丢 ───────────────────────────────────────────

test("deriveTasks：progress 的 summary 进 progress_log（此前被丢掉）", () => {
  const events = [
    ev(1, "task.created", "zc-demo", { task_id: "t-1", payload: { intent: "x", to: "dsh-demo" } }),
    ev(2, "task.claimed", "dsh-demo", { task_id: "t-1" }),
    ev(3, "task.progress", "dsh-demo", { task_id: "t-1", agoMs: 60000, payload: { summary: "正在读代码" } }),
    ev(4, "task.progress", "dsh-demo", { task_id: "t-1", agoMs: 30000, payload: { summary: "改完 derive.js" } }),
  ];
  const t = deriveTasks(events).get("t-1");
  assert.equal(t.progress_count, 2);
  assert.equal(t.progress_log.length, 2);
  assert.deepEqual(t.progress_log.map((p) => p.summary), ["正在读代码", "改完 derive.js"]);
  assert.equal(t.progress_log[0].by, "dsh-demo", "要记住是谁说的");
  assert.equal(t.last_actor, "dsh-demo");
});

test("deriveTasks：progress 无 summary 时不产生空条目（只算计数）", () => {
  const events = [
    ev(1, "task.created", "a", { task_id: "t-1", payload: { intent: "x" } }),
    ev(2, "task.progress", "a", { task_id: "t-1", payload: { artifact: { n: 1, kind: "artifact", path: "/p" } } }),
    ev(3, "task.progress", "a", { task_id: "t-1", payload: { summary: "" } }),
  ];
  const t = deriveTasks(events).get("t-1");
  assert.equal(t.progress_count, 2, "计数照常");
  assert.equal(t.progress_log.length, 0, "空 summary 不入日志");
  assert.equal(t.artifacts.length, 1, "artifact 照收（键名是 artifact，不是 artifact_ref）");
});

// ── 三、deriveCourt ───────────────────────────────────────────────────────

function courtFixture() {
  const roster = [
    { ide: "zcode", name: "bus-zcode", agent_id: "zc-demo" },
    { ide: "dsh", name: "bus-dsh", agent_id: "dsh-demo" },
    { ide: "cline", name: "bus-cline", agent_id: "clin-demo" },
  ];
  const events = [
    ev(1, "task.created", "zc-demo", { task_id: "t-1", payload: { intent: "派活", to: "dsh-demo" }, agoMs: 10000 }),
    ev(2, "task.claimed", "dsh-demo", { task_id: "t-1", agoMs: 9000 }),
    ev(3, "task.progress", "dsh-demo", { task_id: "t-1", agoMs: 5000, payload: { summary: "干活中" } }),
    ev(4, "agent.joined", "cursor-9d53", { agoMs: 600000 }), // 外来代，久无动作
  ];
  return { roster, events, tasks: deriveTasks(events) };
}

test("deriveCourt：现役 3 人分属中书/参议/去职名录，未在名册者不出现", () => {
  const { roster, events, tasks } = courtFixture();
  const court = deriveCourt(buildCourt(roster, events, [], SEATS), events, tasks, NOW);
  const active = court.filter((c) => c.group === "active");
  assert.equal(active.length, 3);
  // 政事堂五席制：大臣（中书/参议）在前，去职名录随后
  assert.deepEqual(active.map((c) => c.role_id), ["zhongshu", "canyi", "quzhi"], "按席位表顺序");
});

test("deriveCourt：presence 由最后事件推断（活跃/久无动作/从未）", () => {
  const { roster, events, tasks } = courtFixture();
  const court = deriveCourt(buildCourt(roster, events, [], SEATS), events, tasks, NOW);
  const dsh = court.find((c) => c.agent_id === "dsh-demo");
  assert.equal(dsh.presence, "active", "5s 前有动作应为 active");
  // v0.2.2：只下发绝对时刻 last_seen_at，不再下发相对量 last_seen_ms
  assert.ok(typeof dsh.last_seen_at === "string");
  const seenMs = Date.parse(dsh.last_seen_at);
  assert.ok(NOW - seenMs <= 5000 + 1000, "绝对时刻应接近 5s 前");

  const cline = court.find((c) => c.agent_id === "clin-demo");
  assert.equal(cline.presence, "never", "零事件 → never（不是「离线」）");
  assert.equal(cline.last_seen_at, undefined);
});

test("deriveCourt 不下发相对时间（防止击穿前端内容比较）", () => {
  // 这是 v0.2.2 的性能根因：last_seen_ms 每秒都变 → useStable/memo 永远判不等。
  // 用两个间隔 60s 的 nowMs 各算一次，除 presence 档位外其余字段必须逐字节相同。
  const { roster, events, tasks } = courtFixture();
  const rows = buildCourt(roster, events, [], SEATS);
  const a = deriveCourt(rows, events, tasks, NOW);
  const b = deriveCourt(rows, events, tasks, NOW + 60000);

  for (const row of a) assert.ok(!("last_seen_ms" in row), "不得下发 last_seen_ms");

  // 内容（去掉可能因跨档变化的 presence）应完全一致
  const strip = (arr) => JSON.stringify(arr.map(({ presence, ...rest }) => rest));
  assert.equal(strip(a), strip(b), "两次不同时刻的派生结果必须一致");
});

test("deriveCourt：三档 presence 都用上（active / recent / idle / never）", () => {
  const { roster, events, tasks } = courtFixture();
  const court = deriveCourt(buildCourt(roster, events, [], SEATS), events, tasks, NOW);
  // 10 分钟 → 落在 active(5min) 与 idle(30min) 之间 → recent
  const cur = court.find((c) => c.agent_id === "cursor-9d53");
  assert.equal(cur.presence, "recent", "10 分钟前动过 → recent（5–30 分钟区间）");

  // 造一个 60 分钟前动过的 → idle
  const oldEvents = [ev(1, "agent.joined", "cursor-old", { agoMs: 60 * 60 * 1000 })];
  const oldCourt = deriveCourt(buildCourt([], oldEvents, [], SEATS), oldEvents, deriveTasks(oldEvents), NOW);
  assert.equal(oldCourt[0].presence, "idle", "60 分钟前 → idle");
});

test("deriveCourt：holding 只算非终态任务，且认「最后动过的人」", () => {
  const { roster, events, tasks } = courtFixture();
  const court = deriveCourt(buildCourt(roster, events, [], SEATS), events, tasks, NOW);
  const dsh = court.find((c) => c.agent_id === "dsh-demo");
  assert.equal(dsh.holding.length, 1);
  assert.equal(dsh.holding[0].task_id, "t-1");
  assert.equal(dsh.holding[0].status, "working");
  assert.ok(dsh.holding[0].intent_head.includes("派活"));
});

test("deriveCourt：终态任务不占 holding", () => {
  const events = [
    ev(1, "task.created", "a", { task_id: "t-1", payload: { intent: "x", to: "b" } }),
    ev(2, "task.claimed", "b", { task_id: "t-1" }),
    ev(3, "task.completed", "b", { task_id: "t-1", payload: { summary: "done" } }),
  ];
  const tasks = deriveTasks(events);
  const court = deriveCourt(buildCourt([{ ide: "i", name: "n", agent_id: "b" }], events, [], SEATS), events, tasks, NOW);
  const b = court.find((c) => c.agent_id === "b");
  assert.equal(b.holding.length, 0, "已完成的不算「持有」");
});

test("deriveCourt：last_words 是该身份最后一条 progress 自述", () => {
  const { roster, events, tasks } = courtFixture();
  const court = deriveCourt(buildCourt(roster, events, [], SEATS), events, tasks, NOW);
  const dsh = court.find((c) => c.agent_id === "dsh-demo");
  assert.equal(dsh.last_words.summary, "干活中");
  assert.equal(dsh.last_words.task_id, "t-1");
});

test("deriveCourt：action_count 只数业务事件（bus.started 不计）", () => {
  const events = [
    ev(1, "bus.started", "system"),
    ev(2, "task.created", "a", { task_id: "t-1", payload: { intent: "x" } }),
    ev(3, "task.claimed", "a", { task_id: "t-1" }),
  ];
  const tasks = deriveTasks(events);
  const court = deriveCourt(buildCourt([{ ide: "i", name: "n", agent_id: "a" }], events, [], SEATS), events, tasks, NOW);
  assert.equal(court[0].action_count, 2);
});

// ── 四、分组（外来代折叠）─────────────────────────────────────────────────

test("groupCourt：现役与外来代分开，外来代给计数（29 个 cursor-* 会淹没朝堂）", () => {
  const roster = [{ ide: "zcode", name: "bus-zcode", agent_id: "zc-demo" }];
  const events = [ev(1, "agent.joined", "zc-demo")];
  for (let i = 0; i < 29; i += 1) {
    events.push(ev(10 + i, "agent.joined", "cursor-" + i, { agoMs: 600000 }));
  }
  const tasks = deriveTasks(events);
  const court = deriveCourt(buildCourt(roster, events, [], SEATS), events, tasks, NOW);
  const g = groupCourt(court);

  assert.equal(g.active.length, 1, "现役只有 1");
  assert.equal(g.foreign_count, 29, "外来代 29");
  assert.equal(g.foreign_with_actions, 29, "agent.joined 算业务动作");
  assert.ok(g.active.every((c) => c.group === "active"));
  assert.ok(g.foreign.every((c) => c.group === "foreign"));
});

test("deriveCourt 不伪造：未知身份 role 为 unassigned 而非乱猜", () => {
  const events = [ev(1, "agent.joined", "cursor-9d53")];
  const tasks = deriveTasks(events);
  const court = deriveCourt(buildCourt([], events, [], SEATS), events, tasks, NOW);
  assert.equal(court[0].role_id, "unassigned");
  assert.equal(court[0].role_title, "未封");
});

test("PRESENCE 阈值：active < 5min < idle < 30min 分界合理", () => {
  assert.equal(PRESENCE.activeMs, 5 * 60 * 1000);
  assert.equal(PRESENCE.idleMs, 30 * 60 * 1000);
  assert.ok(PRESENCE.activeMs < PRESENCE.idleMs);
});
