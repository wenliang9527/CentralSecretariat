// derive.test.mjs — 派生层单元测试（P2）
//
// 纯函数测试：零 IO、零 fixture 文件，全部在内存里造事件。
// 覆盖 §5.2 五条断言矩阵 + §5.3 静音模式 + V1/V3/V4/V5/V6 各视图。
//
// 运行：node --test test/derive.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  deriveTasks,
  buildTree,
  flattenTree,
  runAssertions,
  isDualCheck,
  healthOf,
  canFlipToAlarm,
  isHandoffIntent,
  TANG_PREFIX_SRC,
  deriveSealRejections,
  deriveDualCheck,
  deriveHeartbeat,
  deriveChronicle,
  deriveSnapshot,
  derivePollution,
  deriveDiscipline,
  parseTaskLevel,
  deriveLevelStats,
  LEVEL_RE,
  TERMINAL,
  LIMITS,
  ASSERTION_MODE,
} from "../src/derive.js";

// ── 事件构造器 ────────────────────────────────────────────────────────────

let seqCounter = 0;
function ev(kind, taskId, agent, payload = {}, ts) {
  seqCounter += 1;
  return {
    event_id: `e${seqCounter}`,
    seq: seqCounter,
    ts: ts ?? new Date(Date.UTC(2026, 10, 14, 0, 0, seqCounter)).toISOString(),
    agent_id: agent,
    kind,
    ...(taskId !== undefined ? { task_id: taskId } : {}),
    payload,
    _seg: 1,
    _row: seqCounter,
    _payload_state: "inline",
  };
}

function created(taskId, agent, intent, extra = {}) {
  return ev("task.created", taskId, agent, {
    intent,
    to: extra.to,
    depth: extra.depth ?? 0,
    parent_id: extra.parent_id,
    context_ref: extra.context_ref,
  });
}

function at(sec) {
  return new Date(Date.UTC(2026, 10, 14, 1, 0, sec)).toISOString();
}

// ── V1 任务树 ─────────────────────────────────────────────────────────────

test("task.created 后未认领 → status=ready（不是 unknown）", () => {
  const tasks = deriveTasks([created("t-1", "zc-demo", "[分拣:急递驿] x")]);
  assert.equal(tasks.get("t-1").status, "ready");
});

test("完整生命周期 status 推进正确", () => {
  const events = [
    created("t-1", "zc-demo", "x"),
    ev("task.claimed", "t-1", "kimi-demo"),
    ev("task.progress", "t-1", "kimi-demo", { summary: "开工" }),
    ev("task.completed", "t-1", "kimi-demo", { result_ref: "/r.md", summary: "done" }),
  ];
  const t = deriveTasks(events).get("t-1");
  assert.equal(t.status, "completed");
  assert.equal(t.result_ref, "/r.md");
  assert.equal(t.owner_history.length, 1);
  assert.equal(t.progress_count, 1);
});

test("终态后的 progress 不回退状态", () => {
  const events = [
    created("t-1", "a", "x"),
    ev("task.completed", "t-1", "a", { result_ref: "/r" }),
    ev("task.progress", "t-1", "a", { summary: "迟到的 progress" }),
  ];
  assert.equal(deriveTasks(events).get("t-1").status, "completed", "completed 不可被 progress 覆盖");
});

test("父任务缺失 → 进 roots 且标记 orphan，不静默丢弃", () => {
  const tasks = deriveTasks([created("t-1", "a", "x", { parent_id: "t-missing" })]);
  const tree = buildTree(tasks);
  assert.equal(tree.roots.length, 1);
  assert.equal(tree.orphans.length, 1);
  assert.equal(tree.orphans[0].task_id, "t-1");
});

test("flattenTree 给出正确缩进层级", () => {
  const events = [
    created("T0", "zc-demo", "[廷议] 首审", { depth: 0 }),
    created("E", "zc-demo", "[廷议] 执行", { depth: 1, parent_id: "T0" }),
    created("W1", "bus-dsh", "干活", { depth: 2, parent_id: "E" }),
  ];
  const flat = flattenTree(buildTree(deriveTasks(events)));
  assert.deepEqual(
    flat.map((f) => [f.task.task_id, f.level]),
    [
      ["T0", 0],
      ["E", 1],
      ["W1", 2],
    ],
  );
});

// ── A1 御批可回放 ─────────────────────────────────────────────────────────

test("A1 无 [廷议] 任务 → N/A（不是 GREEN，也不是 RED）", () => {
  const a = runAssertions(deriveTasks([created("t-1", "a", "[分拣:急递驿] x")])).find((x) => x.id === "A1");
  assert.equal(a.verdict, "N/A");
  assert.equal(a.applicable, false);
  assert.equal(a.mode, "S1", "A1 必须是静音模式");
});

// ⚠ 本次修复的回归守门：**首审 T₀ 不带御批是本分，不该被判 RED**
//   真机复现过：-court 区 t-0010（首审〔廷议〕〈旨意〉…，depth=0）被旧实现误判 RED，
//   health.silent_red=1。误报会训练人忽略告警，比漏报更坏。
test("A1 首审 T₀（[廷议] 〈旨意〉，非执行单）→ 不计入，N/A 而不是 RED", () => {
  const a = runAssertions(
    deriveTasks([created("T0", "zc-demo", "[廷议] 〈旨意〉跑通十步，方案见 plans/x-v1.md")]),
  ).find((x) => x.id === "A1");
  assert.equal(a.verdict, "N/A", "首审没有御批是天经地义，不许报红");
  assert.equal(a.applicable, false);
  assert.deepEqual(a.offenders, []);
});

test("A1 首审＋承接单并存 → 只判承接单，首审不株连", () => {
  const events = [
    created("T0", "zc-demo", "[廷议] 〈旨意〉方案见 plans/x-v1.md", { depth: 0 }),
    created("E", "zc-demo", "[廷议] 执行〈方案 v1〉[御批:已准 2026-11-15][准奏:T0]", {
      depth: 1,
      parent_id: "T0",
    }),
  ];
  const a = runAssertions(deriveTasks(events)).find((x) => x.id === "A1");
  assert.equal(a.verdict, "GREEN", "承接单标记齐＝绿，不能因首审缺席御批而红");
  assert.deepEqual(a.offenders, []);
});

test("A1 重报 R_k（[廷议#N]）也不带御批 → 不计入", () => {
  const a = runAssertions(deriveTasks([created("R2", "a", "[廷议#2] 改稿重报，方案见 v2")])).find(
    (x) => x.id === "A1",
  );
  assert.equal(a.verdict, "N/A", "重报是再审，同样不用御批");
});

test("isHandoffIntent：只认「前缀＋执行」，含御批不算自证", () => {
  assert.equal(isHandoffIntent("[廷议] 执行〈方案 v1〉"), true);
  assert.equal(isHandoffIntent("[合议] 执行〈方案 v1〉"), true);
  assert.equal(isHandoffIntent("[廷议] 〈旨意〉…"), false, "首审不是承接单");
  assert.equal(isHandoffIntent("[廷议#2] 重报"), false);
  assert.equal(
    isHandoffIntent("普通委派 [御批:已准 2026-11-15][准奏:t-1]"),
    false,
    "无前缀不算，否则拿标记自证",
  );
  assert.equal(isHandoffIntent(undefined), false);
});

test("A1 有 [廷议] 但缺标记 → RED", () => {
  const a = runAssertions(deriveTasks([created("E", "zc-demo", "[廷议] 执行方案")])).find(
    (x) => x.id === "A1",
  );
  assert.equal(a.verdict, "RED");
  assert.deepEqual(a.offenders, ["E"]);
});

test("A1 两类标记齐全 → GREEN", () => {
  const intent = "[廷议] 执行〈方案 v1〉[御批:已准 2026-11-14][准奏:t-0001]";
  const a = runAssertions(deriveTasks([created("E", "zc-demo", intent)])).find((x) => x.id === "A1");
  assert.equal(a.verdict, "GREEN");
});

test("A1 只带御批缺准奏 → RED（两个都必须有）", () => {
  const a = runAssertions(deriveTasks([created("E", "zc-demo", "[廷议] 执行[御批:已准 2026-11-14]")])).find(
    (x) => x.id === "A1",
  );
  assert.equal(a.verdict, "RED");
});

// ── A2 封驳不超轮 ─────────────────────────────────────────────────────────

test("A2 封驳 3 轮 → GREEN（等于上限不违规）", () => {
  const events = [created("R2", "a", "[廷议#2] x"), created("R3", "a", "[廷议#3] x")];
  const a = runAssertions(deriveTasks(events)).find((x) => x.id === "A2");
  assert.equal(a.verdict, "GREEN");
  assert.match(a.detail, /最大轮次 3/);
});

test("A2 封驳 4 轮 → RED", () => {
  const a = runAssertions(deriveTasks([created("R4", "a", "[廷议#4] x")])).find((x) => x.id === "A2");
  assert.equal(a.verdict, "RED");
  assert.deepEqual(a.offenders, ["R4"]);
});

test("A2 无重报 → N/A", () => {
  const a = runAssertions(deriveTasks([created("T0", "a", "[廷议] 首审")])).find((x) => x.id === "A2");
  assert.equal(a.verdict, "N/A");
});

// ── A3 修复不超轮 ─────────────────────────────────────────────────────────

test("A3 同 parent 一个修复 → GREEN", () => {
  const a = runAssertions(deriveTasks([created("W1", "a", "[覆奏修复] 补测试", { parent_id: "E" })])).find(
    (x) => x.id === "A3",
  );
  assert.equal(a.verdict, "GREEN");
});

test("A3 同 parent 两个修复 → RED", () => {
  const events = [
    created("W1", "a", "[覆奏修复] 一", { parent_id: "E" }),
    created("W2", "a", "[覆奏修复] 二", { parent_id: "E" }),
  ];
  const a = runAssertions(deriveTasks(events)).find((x) => x.id === "A3");
  assert.equal(a.verdict, "RED");
  assert.deepEqual(a.offenders, ["E"]);
});

// ── A1/A2 认 [合议]（政事堂章程附录 A；战时仍用 [廷议]）─────────────────

test("A1 认 [合议] 前缀：政事堂下合议任务不再落 N/A", () => {
  const bad = runAssertions(deriveTasks([created("E", "zc-demo", "[合议] 执行方案")])).find(
    (x) => x.id === "A1",
  );
  assert.equal(bad.applicable, true, "有合议任务就必须判定，不能装作没这回事");
  assert.equal(bad.verdict, "RED", "缺两类标记＝RED");
  const ok = runAssertions(
    deriveTasks([created("E", "zc-demo", "[合议] 执行[御批:已准 2026-11-15][准奏:T0]")]),
  ).find((x) => x.id === "A1");
  assert.equal(ok.verdict, "GREEN");
});

test("A1 仍认 [廷议]（战时模式不许因换制而漏判）", () => {
  const a = runAssertions(
    deriveTasks([created("E", "zc-demo", "[廷议] 执行[御批:已准 2026-11-14][准奏:T0]")]),
  ).find((x) => x.id === "A1");
  assert.equal(a.verdict, "GREEN");
});

test("A2 认 [合议#N] 轮次，上限沿用 3", () => {
  const a = runAssertions(deriveTasks([created("R4", "a", "[合议#4] x")])).find((x) => x.id === "A2");
  assert.equal(a.verdict, "RED", "第 4 轮照样超限");
  const b = runAssertions(deriveTasks([created("R3", "a", "[合议#3] x")])).find((x) => x.id === "A2");
  assert.equal(b.verdict, "GREEN");
});

// ── A4 双检后置 ───────────────────────────────────────────────────────────

test("A4 双检晚于 W 终态 → GREEN", () => {
  const events = [
    created("E", "bus-dsh", "执行", { depth: 1 }),
    created("W1", "bus-mimo", "干活", { parent_id: "E", depth: 2 }),
    ev("task.completed", "W1", "bus-mimo", { result_ref: "/w1" }, at(10)),
    created("F1", "bus-kimi", "技术检", { parent_id: "E", depth: 2 }),
  ];
  // F1 的 created_at 由 seq 决定，需手动调后端时间
  events[3].ts = at(20);
  const a = runAssertions(deriveTasks(events)).find((x) => x.id === "A4");
  assert.equal(a.verdict, "GREEN", a.detail);
});

test("A4 双检早于 W 终态 → RED（P3 违规）", () => {
  const events = [
    created("E", "bus-dsh", "执行", { depth: 1 }),
    created("W1", "bus-mimo", "干活", { parent_id: "E", depth: 2 }),
    created("F1", "bus-kimi", "技术检", { parent_id: "E", depth: 2 }),
    ev("task.completed", "W1", "bus-mimo", { result_ref: "/w1" }, at(30)),
  ];
  events[2].ts = at(10);
  const a = runAssertions(deriveTasks(events)).find((x) => x.id === "A4");
  assert.equal(a.verdict, "RED");
  assert.deepEqual(a.offenders, ["F1"]);
});

test("A4 无终态 W → N/A（无法判定）", () => {
  const events = [
    created("E", "bus-dsh", "执行", { depth: 1 }),
    created("W1", "bus-mimo", "干活", { parent_id: "E", depth: 2 }),
    created("F1", "bus-kimi", "技术检", { parent_id: "E", depth: 2 }),
  ];
  const a = runAssertions(deriveTasks(events)).find((x) => x.id === "A4");
  assert.equal(a.verdict, "N/A");
  assert.equal(a.mode, "S1");
});

test("isDualCheck 识别技术检/需求检", () => {
  assert.equal(isDualCheck("技术检：跑测试"), true);
  assert.equal(isDualCheck("需求检：对照旨意"), true);
  assert.equal(isDualCheck("普通干活"), false);
});

// ── A5 深度 ───────────────────────────────────────────────────────────────

test("A5 depth=3 → GREEN（预算内）", () => {
  const a = runAssertions(deriveTasks([created("t", "a", "x", { depth: 3 })])).find((x) => x.id === "A5");
  assert.equal(a.verdict, "GREEN");
});

test("A5 depth=4 → RED（超预算）", () => {
  const a = runAssertions(deriveTasks([created("t", "a", "x", { depth: 4 })])).find((x) => x.id === "A5");
  assert.equal(a.verdict, "RED");
  assert.deepEqual(a.offenders, ["t"]);
});

test("A5 空任务集 → N/A", () => {
  const a = runAssertions(new Map()).find((x) => x.id === "A5");
  assert.equal(a.verdict, "N/A");
});

// ── §5.3 静音模式与健康度 ─────────────────────────────────────────────────

test("S1 断言的 RED 不进健康度（§5.3 核心）", () => {
  const assertions = [
    { id: "A1", mode: "S1", verdict: "RED" },
    { id: "A5", mode: "S2", verdict: "GREEN" },
  ];
  const h = healthOf(assertions);
  assert.equal(h.ok, true, "S1 的 RED 不得让整体变红");
  assert.equal(h.red, 0);
  assert.equal(h.silent_red, 1, "但要单独计数，界面可显示『静音中 N 项异常』");
});

test("S2 断言的 RED 进健康度", () => {
  const h = healthOf([
    { id: "A1", mode: "S1", verdict: "RED" },
    { id: "A5", mode: "S2", verdict: "RED" },
  ]);
  assert.equal(h.ok, false);
  assert.equal(h.red, 1);
});

test("全 N/A 时健康度为 ok", () => {
  const h = healthOf([
    { id: "A1", mode: "S1", verdict: "N/A" },
    { id: "A2", mode: "S2", verdict: "N/A" },
  ]);
  assert.equal(h.ok, true);
  assert.equal(h.na, 2);
});

test("ASSERTION_MODE：A1/A4 是 S1，其余 S2", () => {
  assert.equal(ASSERTION_MODE.A1, "S1");
  assert.equal(ASSERTION_MODE.A4, "S1");
  assert.equal(ASSERTION_MODE.A2, "S2");
  assert.equal(ASSERTION_MODE.A3, "S2");
  assert.equal(ASSERTION_MODE.A5, "S2");
});

test("canFlipToAlarm 三条全满足才可翻挡", () => {
  assert.equal(
    canFlipToAlarm({ markersFinalized: true, skillDistributed: true, realSampleSeen: true }).canFlip,
    true,
  );
  const r = canFlipToAlarm({ markersFinalized: false, skillDistributed: true, realSampleSeen: false });
  assert.equal(r.canFlip, false);
  assert.equal(r.missing.length, 2);
});

// ── V3 封驳链分类 ─────────────────────────────────────────────────────────

test("V3 reason 前缀正确分类为 体例/实质/敏感", () => {
  const events = [
    created("a", "x", "x"),
    created("b", "x", "x"),
    created("c", "x", "x"),
    ev("task.failed", "a", "bus-cline", { reason: "封驳:体例:R6 体量不称；请精简" }),
    ev("task.failed", "b", "bus-cline", { reason: "封驳:实质:R2 无回滚路径；请补" }),
    ev("task.failed", "c", "bus-cline", { reason: "敏感:转御裁 rm -rf" }),
  ];
  const r = deriveSealRejections(deriveTasks(events));
  assert.equal(r.total, 3);
  assert.equal(r.counts.体例, 1);
  assert.equal(r.counts.实质, 1);
  assert.equal(r.counts.敏感, 1);
});

test("V3 非封驳的 fail 不计入", () => {
  const events = [created("a", "x", "x"), ev("task.failed", "a", "x", { reason: "自己做错了" })];
  assert.equal(deriveSealRejections(deriveTasks(events)).total, 0);
});

test("V3 未分类：带 封驳: 前缀但无体例/实质", () => {
  const events = [created("a", "x", "x"), ev("task.failed", "a", "bus-cline", { reason: "封驳:太长了" })];
  assert.equal(deriveSealRejections(deriveTasks(events)).counts.未分类, 1);
});

// ── V4 双检视图 ───────────────────────────────────────────────────────────

test("V4 一组双检：记录 works 是否全终态、双检是否后置", () => {
  const events = [
    created("E", "bus-dsh", "执行", { depth: 1 }),
    created("W1", "bus-mimo", "干活", { parent_id: "E" }),
    ev("task.completed", "W1", "bus-mimo", { result_ref: "/w" }, at(5)),
    created("F1", "bus-kimi", "技术检", { parent_id: "E" }),
    created("F2", "bus-cline", "需求检", { parent_id: "E" }),
  ];
  const groups = deriveDualCheck(deriveTasks(events));
  assert.equal(groups.length, 1);
  assert.equal(groups[0].works_total, 1);
  assert.equal(groups[0].works_terminal, 1);
  assert.equal(groups[0].all_works_terminal, true);
  assert.equal(groups[0].checks.length, 2);
});

// ── V5 心跳体检 ───────────────────────────────────────────────────────────

test("V5 无 progress → 租约按 created_at 起算", () => {
  const t0 = Date.UTC(2026, 10, 14, 1, 0, 0);
  const events = [created("t-1", "a", "x")];
  events[0].ts = new Date(t0).toISOString();
  const hb = deriveHeartbeat(deriveTasks(events), events, t0 + 1000);
  assert.equal(hb.length, 1);
  assert.equal(hb[0].lease_remaining_ms, LIMITS.leaseTtlMs - 1000);
  assert.equal(hb[0].expired, false);
});

test("V5 租约过期标记", () => {
  const t0 = Date.UTC(2026, 10, 14, 1, 0, 0);
  const events = [created("t-1", "a", "x")];
  events[0].ts = new Date(t0).toISOString();
  const hb = deriveHeartbeat(deriveTasks(events), events, t0 + LIMITS.leaseTtlMs + 1);
  assert.equal(hb[0].expired, true);
});

test("V5 疑似空转：连续两次无产物 progress", () => {
  const events = [
    created("t-1", "a", "x"),
    ev("task.claimed", "t-1", "a"),
    ev("task.progress", "t-1", "a", { summary: "进行中 1/5" }),
    ev("task.progress", "t-1", "a", { summary: "进行中 2/5" }),
  ];
  const hb = deriveHeartbeat(deriveTasks(events), events);
  assert.equal(hb[0].idle_tail, 2);
  assert.equal(hb[0].suspect_idle, true, "只报进度不产物的心跳不算活着（R3）");
});

test("V5 有产物的 progress 打断空转计数", () => {
  const events = [
    created("t-1", "a", "x"),
    ev("task.progress", "t-1", "a", { summary: "空转1" }),
    // 真实 payload 键是 artifact（对象），来源 bus.ts:860，不是 artifact_ref
    ev("task.progress", "t-1", "a", { summary: "出货", artifact: { n: 1, kind: "artifact", path: "/a" } }),
    ev("task.progress", "t-1", "a", { summary: "空转2" }),
  ];
  const hb = deriveHeartbeat(deriveTasks(events), events);
  assert.equal(hb[0].idle_tail, 1);
  assert.equal(hb[0].suspect_idle, false);
});

test("V5 files_added 也算产物（真实 payload 键，bus.ts:861）", () => {
  const events = [
    created("t-1", "a", "x"),
    ev("task.progress", "t-1", "a", { summary: "写文件", files_touched: ["a.js"], files_added: ["a.js"] }),
    ev("task.progress", "t-1", "a", { summary: "空转" }),
  ];
  const hb = deriveHeartbeat(deriveTasks(events), events);
  assert.equal(hb[0].idle_tail, 1, "files_added 应打断空转计数");
});

test("V5 终态任务不进心跳体检", () => {
  const events = [created("t-1", "a", "x"), ev("task.completed", "t-1", "a", { result_ref: "/r" })];
  assert.equal(deriveHeartbeat(deriveTasks(events), events).length, 0);
});

// ── V6 起居注 ─────────────────────────────────────────────────────────────

test("V6 逐行原样呈现，不折叠重复 event_id", () => {
  const events = [
    {
      event_id: "e1",
      seq: 1,
      ts: "t1",
      kind: "agent.joined",
      agent_id: "cursor-a",
      _seg: 1,
      _row: 0,
      _payload_state: "inline",
    },
    {
      event_id: "e1",
      seq: 1,
      ts: "t2",
      kind: "agent.joined",
      agent_id: "cursor-b",
      _seg: 1,
      _row: 1,
      _payload_state: "inline",
    },
  ];
  const c = deriveChronicle(events);
  assert.equal(c.length, 2, "两条同 event_id 都要在（§3.4 纪律：不复制总线去重）");
  assert.notEqual(c[0].key, c[1].key, "key 必须靠 (seg,row) 区分");
});

// ── 汇总快照 ──────────────────────────────────────────────────────────────

test("deriveSnapshot 装配全部视图且自洽", () => {
  const events = [
    created("T0", "zc-demo", "[廷议] 首审", { depth: 0 }),
    ev("task.completed", "T0", "bus-cline", { result_ref: "/plan", summary: "准奏" }),
    created("E", "zc-demo", "[廷议] 执行〈方案 v1〉[御批:已准 2026-11-14][准奏:T0]", {
      depth: 1,
      parent_id: "T0",
    }),
  ];
  const snap = deriveSnapshot(events, { nowMs: Date.now() });
  assert.equal(snap.task_count, 2);
  assert.equal(snap.assertions.length, 5);
  assert.equal(snap.tree.length, 2);
  assert.equal(snap.health.ok, true);
  assert.ok(Array.isArray(snap.chronicle));
  assert.ok(Array.isArray(snap.heartbeat));
});

test("TERMINAL 集合与 server 同口径", () => {
  assert.deepEqual([...TERMINAL].sort(), ["cancelled", "completed", "expired", "failed"]);
});

// ── 委托级（v1.4 §2 / 提案 §6.5-6.6，t-0033）──────────────────────────────
// 这批用例的共同目标：把「级」从纸面条款变成可断言读数，并且**专测两个已知坑**——
//   ① alternation 顺序：SSS 不得被 S 吞、L1s 不得被 L1 吞（同一类 bug，两处）
//   ② 缺标记：显示 A 但必须单独计数，不能静默洗成默认

test("L1 级解析：显式 F/A/S/SSS 各自正确", () => {
  assert.deepEqual(parseTaskLevel("[务级:F] 改个错字"), { level: "F", explicit: true });
  assert.deepEqual(parseTaskLevel("[务级:A] 常规改动"), { level: "A", explicit: true });
  assert.deepEqual(parseTaskLevel("[务级:S] 多文件"), { level: "S", explicit: true });
  assert.deepEqual(parseTaskLevel("[务级:SSS] 改 server 源码"), { level: "SSS", explicit: true });
});

test("L2 缺标记 → 按默认 A 但 explicit=false（不得声称是声明）", () => {
  assert.deepEqual(parseTaskLevel("没写级标记的任务"), { level: "A", explicit: false });
  assert.deepEqual(parseTaskLevel(undefined), { level: "A", explicit: false });
});

test("L3 alternation 顺序：SSS 不得被 S 吞（同 L1s 被 L1 吞的坑）", () => {
  // 若正则写成 (F|A|S|SSS)，SSS 会先被 S 匹配，剩 "SS" 落进尾注 → 判成 S。
  // 这是参议 t-0032 在 [复核:L1s] 上用 PowerShell 实测过的同一类 bug。
  const m = LEVEL_RE.exec("[务级:SSS] x");
  assert.equal(m[1], "SSS", "长 token 必须前置");
  assert.equal(parseTaskLevel("[务级:SSS] x").level, "SSS");
  // 尾注不干扰
  assert.equal(parseTaskLevel("[务级:S 理由=多文件] x").level, "S");
});

test("L4 deriveLevelStats：F 占比 + 缺失数分开报（缺标记已算进 A）", () => {
  const events = [
    created("t-1", "zc-demo", "[务级:F] 错字"),
    created("t-2", "zc-demo", "[务级:F] 错字"),
    created("t-3", "zc-demo", "[务级:A] 常规"),
    created("t-4", "zc-demo", "忘写标记"),
  ];
  const s = deriveLevelStats(deriveTasks(events));
  assert.equal(s.total, 4);
  assert.equal(s.counts.F, 2);
  assert.equal(s.counts.A, 2, "缺标记那条按默认 A 计");
  assert.equal(s.missing, 1, "但缺失数必须单独报出来");
  assert.equal(s.f_ratio, 50);
  assert.match(s.detail, /F 2 \/ A 2/);
});

test("L5 deriveLevelStats 空台账不除零", () => {
  const s = deriveLevelStats(new Map());
  assert.equal(s.total, 0);
  assert.equal(s.f_ratio, 0);
});

test("L6 pickTaskLite/Detail 都下发 task_level（列表徽与详情一致）", () => {
  const events = [created("t-1", "zc-demo", "[务级:S] 多文件改造")];
  const snap = deriveSnapshot(events, { nowMs: Date.now() });
  const row = snap.tree.find((t) => t.task_id === "t-1");
  assert.equal(row.task_level, "S");
  assert.equal(row.task_level_explicit, true);
  assert.ok(snap.levels, "快照必须带 levels 读数");
  assert.equal(snap.levels.counts.S, 1);
});

test("L7 D2 正则扩 L1s：L1s 与 L0/L1/L2 同等认可", () => {
  const mk = (id, lv) => {
    const e = [created(id, "zc-demo", `交付 ${lv}`)];
    e.push(ev("task.completed", id, "dsh-demo", { result_ref: `D:/x/${id}.md` }));
    return e;
  };
  for (const lv of ["L0", "L1s", "L1", "L2"]) {
    const d2 = deriveDiscipline(deriveTasks(mk(`t-${lv}`, `[复核:${lv}]`))).find((x) => x.id === "D2");
    assert.equal(d2.verdict, "GREEN", `[复核:${lv}] 应被认可`);
  }
  // 无标记 → RED（证明判据不是恒真）
  const d2bad = deriveDiscipline(deriveTasks(mk("t-x", "交付没写复核"))).find((x) => x.id === "D2");
  assert.equal(d2bad.verdict, "RED");
});

test("L8 D2 decision 文件面单列读数（intent 面只有一半）", () => {
  const events = [created("t-1", "zc-demo", "交付没写复核")];
  events.push(ev("task.completed", "t-1", "dsh-demo", { result_ref: "D:/x/t-1.md" }));
  const d2 = deriveDiscipline(deriveTasks(events), {
    decisionMarkers: { scanned: 4, marked: 3, files: [] },
  }).find((x) => x.id === "D2");
  assert.equal(d2.decision_files.scanned, 4);
  assert.equal(d2.decision_files.marked, 3);
  assert.match(d2.detail, /decision 首行 3\/4/);
});

test("L9 D3 扩检席：章京与检席分别计数", () => {
  const events = [
    created("t-1", "zc-demo", "[章京:w-001] 干活"),
    created("t-2", "zc-demo", "[检席:jj-1] 核验"),
    created("t-3", "zc-demo", "[检席:jj-2] 核验"),
    created("t-4", "zc-demo", "都没有"),
  ];
  const d3 = deriveDiscipline(deriveTasks(events)).find((x) => x.id === "D3");
  assert.equal(d3.name, "章京/检席标记（信息）");
  assert.equal(d3.counts.zhangjing, 1);
  assert.equal(d3.counts.jianxi, 2);
  assert.match(d3.detail, /章京 1 条 \/ 检席 2 条/);
  assert.equal(d3.verdict, "N/A", "信息项不判红（否则永远红的告警＝噪音）");
});

// ── 政事堂改称：三前缀等价（章程 v1.5 / SKILL v2.4，t-0034）─────────────────
// 改称映射：军机处→政事堂、军机合议→堂议。**存量语义永久双认**——
// 历史台账行不得失读，故 [廷议]/[合议]/[堂议] 三前缀必须等价，只加不改。
//
// 为什么这批用例必须存在：三前缀此前散在 3 个正则里（E 承接单判据、A1 文案、A2 轮次），
// 改称时漏一处就会得到「A1 认堂议、A2 不认堂议#N」这种半拉子状态，
// 而症状是**某条断言悄悄恒 N/A**（N/A 是失效，比红更坏）。

test("改称·三前缀等价：[堂议] 承接单必须被 A1 认（新档名）", () => {
  const bad = runAssertions(deriveTasks([created("E", "zc-demo", "[堂议] 执行方案")])).find(
    (x) => x.id === "A1",
  );
  assert.equal(bad.applicable, true, "有堂议承接单就必须判定，不能装作没这回事");
  assert.equal(bad.verdict, "RED", "缺两类标记＝RED");
  const ok = runAssertions(
    deriveTasks([created("E", "zc-demo", "[堂议] 执行[御批:已准 2026-11-16][准奏:T0]")]),
  ).find((x) => x.id === "A1");
  assert.equal(ok.verdict, "GREEN");
});

test("改称·三前缀等价：isHandoffIntent 对三个前缀都成立，且首审/重报仍排除", () => {
  // 三个日常/战时前缀都必须认
  for (const p of ["廷议", "合议", "堂议"]) {
    assert.equal(isHandoffIntent(`[${p}] 执行〈方案 v1〉`), true, `${p} 执行 必须判为承接单`);
    assert.equal(isHandoffIntent(`[${p}] 〈旨意〉…`), false, `${p} 首审不是承接单`);
    assert.equal(isHandoffIntent(`[${p}#2] 重报`), false, `${p}#N 重报不是承接单`);
  }
});

test("改称·三前缀等价：A2 认 [堂议#N] 轮次，上限沿用 3", () => {
  const a = runAssertions(deriveTasks([created("R4", "a", "[堂议#4] x")])).find((x) => x.id === "A2");
  assert.equal(a.verdict, "RED", "第 4 轮照样超限");
  const b = runAssertions(deriveTasks([created("R3", "a", "[堂议#3] x")])).find((x) => x.id === "A2");
  assert.equal(b.verdict, "GREEN");
});

test("改称·存量不失读：[合议]/[廷议] 在改称后仍被同等对待（只加判据不改旧判据）", () => {
  // 三前缀在 A1/A2 上必须给出**完全一致**的裁定——这就是「永久双认」的机器判据
  const mk = (p) =>
    runAssertions(deriveTasks([created("E", "zc-demo", `[${p}] 执行[御批:已准 2026-11-16][准奏:T0]`)])).find(
      (x) => x.id === "A1",
    ).verdict;
  assert.equal(mk("廷议"), mk("合议"), "廷议与合议必须同判");
  assert.equal(mk("合议"), mk("堂议"), "合议与堂议必须同判（存量双认）");
  // 轮次同理
  const mkR = (p) =>
    runAssertions(deriveTasks([created("R4", "a", `[${p}#4] x`)])).find((x) => x.id === "A2").verdict;
  assert.equal(mkR("廷议"), mkR("堂议"));
  assert.equal(mkR("合议"), mkR("堂议"));
});

test("改称·单源常量：TANG_PREFIX_SRC 必须含全部三前缀（防漏改）", () => {
  for (const p of ["廷议", "合议", "堂议"]) {
    assert.ok(TANG_PREFIX_SRC.includes(p), `等价组必须含 ${p}`);
  }
});

// ── 12-09 晚 DSH 插件批：derivePollution 近窗分级（ghost_recent/ghost_stale）──
// 真根因：历史测试临时身份（acc 各轮 zc-XXXX 系、bus-demo-*）残留行 append-only 永远在账，
// 全量报「需处置」＝每次开面板红同一批数字＝报警疲劳。分级后近窗才红、陈年折叠注记。
test("derivePollution 近窗分级：24h 内行入 ghost_recent，陈年行入 ghost_stale，总和不变", () => {
  const now = Date.parse("2026-12-09T20:00:00Z");
  const roster = new Set(["dsh-demo", "zc-demo"]);
  const events = [
    { event_id: "e1", agent_id: "dsh-demo", ts: "2026-12-09T19:00:00Z" },
    { event_id: "e2", agent_id: "zc-deadbeef", ts: "2026-12-09T08:00:00Z" }, // 12h 前＝近窗
    { event_id: "e3", agent_id: "zc-old0001", ts: "2026-12-01T08:00:00Z" }, // 8 天前＝陈年
    { event_id: "e4", agent_id: "zc-old0002", ts: "2026-11-01T08:00:00Z" }, // 陈年
    { event_id: "e5", agent_id: "system", ts: "2026-12-09T19:30:00Z" }, // system 不计 ghost
    { event_id: "e6", agent_id: "", ts: "2026-12-09T19:31:00Z" }, // 空 id 不计
  ];
  const pr = derivePollution(events, roster, { nowMs: now });
  assert.equal(pr.ghost_count, 3, "ghost 总量＝e2/e3/e4（system 与空 id 不计）");
  assert.equal(pr.ghost_recent, 1, "近窗（24h）只有 e2");
  assert.equal(pr.ghost_stale, 2, "陈年＝e3/e4");
  assert.equal(pr.ghost_recent + pr.ghost_stale, pr.ghost_count, "分档总和守恒");
  assert.deepEqual(pr.ghost_agents, ["zc-deadbeef", "zc-old0001", "zc-old0002"]);
});

test("derivePollution 分级默认窗＝24h；缺 ts 行按陈年保守处理（不误红）", () => {
  const now = Date.parse("2026-12-09T20:00:00Z");
  const roster = new Set();
  const events = [
    { event_id: "a", agent_id: "ghost-x", ts: "2026-12-09T19:59:00Z" }, // 1 分钟前＝近窗
    { event_id: "b", agent_id: "ghost-y" }, // 无 ts＝保守陈年
  ];
  const pr = derivePollution(events, roster, { nowMs: now });
  assert.equal(pr.ghost_recent, 1);
  assert.equal(pr.ghost_stale, 1);
});
