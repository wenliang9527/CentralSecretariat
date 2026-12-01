// acc-28.lease-digest.test.ts — 租约 lease_ms（B）＋骨架档 delegated_inflight（#4）
// （租约与中间态批 v2：左相 t-0132 堂议＋御史 t-0133 预审双源吸收；常政四裁定 B/#4 攒批）
// ①claim 本体审计锚 ②cap 显式拒 ③续约跟随（progress＋bus_status＋重启后）④重认领回 600s
// ⑤digest 三拍（无变化不带字段）⑥lease_expired→ready 可见＋终态入 updates ⑦fresh 不报
// ⑧跨段重放存活（左 R1 revert 锚）⑨bootstrap 快照语义（御 R1）⑩A10 两时钟独立（御 R4 裁决①）
// ⑪非 status 操作重报锚（御 R2）⑫旧事件无 lease_ms 兼容回落 600s（御 R3）
// 时钟＝harness 假时钟（env.now/advance）——断言全部确定性精确值，不用真实时间。
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { setupAccEnv, cleanupAccEnv, T0, type AccEnv } from "./helpers.js";
import { writeJsonAtomic } from "../../server/src/store.js";
import { BusError, createRuntime, type SkeletonDigest, type Task } from "../../server/src/bus.js";

const ROSTER = {
  schema_version: 1,
  seats: [
    { seat: "参议", seal: "bus-dsh", duty: ["sort"], review: "L1-lead", resident: true },
    { seat: "中书", seal: "bus-zcode", duty: ["entry", "draft"], review: "none", resident: true },
  ],
  vacated: [],
};

function mkEnv() {
  const env = setupAccEnv([{ id: "A", ide: "claude-code", token: "tok-A" }, { id: "B", ide: "cursor", token: "tok-B" }]);
  const A = env.principal("A");
  const B = env.principal("B");
  env.rt.principals.issued = [
    { ide: "claude-code", name: "bus-dsh", token: "tok-A", agent_id: "A", at: new Date(T0).toISOString() },
    { ide: "cursor", name: "bus-zcode", token: "tok-B", agent_id: "B", at: new Date(T0).toISOString() },
  ];
  env.rt.savePrincipals();
  fs.writeFileSync(path.join(env.home, "seats.json"), JSON.stringify(ROSTER), "utf8");
  return { env, A, B };
}

function taskOf(env: AccEnv, taskId: string): Task {
  for (const w of env.rt.ws.values()) {
    const t = w.tasks.get(taskId);
    if (t) return t;
  }
  throw new Error("task not found: " + taskId);
}

function digestOf(env: AccEnv, ws: string): SkeletonDigest {
  return env.rt.opStatus(env.principal("A"), { workspace_root: ws }).state_digest;
}

/** 剩余租约＝lease_expires − 现在假时钟（确定性精确值） */
function deltaOf(env: AccEnv, t: Task): number {
  return (t.lease_expires ?? 0) - env.now();
}

function claimEventOf(env: AccEnv, ws: string, taskId: string): { payload: Record<string, unknown> } {
  const rows = (fs.readFileSync(path.join(ws, ".agent-bus", "events.jsonl"), "utf8").trim().split("\n")).map((l) => JSON.parse(l) as { kind: string; task_id?: string; payload: Record<string, unknown> });
  const row = rows.find((r) => r.kind === "task.claimed" && r.task_id === taskId);
  assert.ok(row !== undefined, "盘上应有 task.claimed 行");
  return row!;
}

/** B 以池访客点卯（tagSource=pool 不触 P-3，直达认领链） */
function poolCheckin(env: AccEnv, ws: string, sid: string): string {
  return env.rt.opCheckin(env.principal("B"), { seat: "池访客", workspace: ws, session_id: sid }).tag;
}

/** 把台账裁到只留 tailKeep 行（其余视作已归档段，replay 不读）；state.json 写 staleTasks（模拟旧码快照缺新字段） */
function simulateArchivedSegments(env: AccEnv, ws: string, staleTasks: Task[], tailKeepCount: number): void {
  const busDir = path.join(ws, ".agent-bus");
  const lines = fs.readFileSync(path.join(busDir, "events.jsonl"), "utf8").trim().split("\n");
  const head = lines.slice(0, Math.max(0, lines.length - tailKeepCount));
  const tail = lines.slice(Math.max(0, lines.length - tailKeepCount));
  const seqOf = (l: string) => (JSON.parse(l) as { seq: number }).seq;
  fs.writeFileSync(path.join(busDir, "events.1.jsonl"), head.join("\n") + "\n", "utf8"); // 归档段
  fs.writeFileSync(path.join(busDir, "events.jsonl"), tail.join("\n") + "\n", "utf8"); // 当前段只剩 tail
  // segments.json 索引必须同步——watermarkContribution＝归档段 max_seq+1（只读索引不读文件；
  // 首版 helper 漏此件 → watermark=0 → bootstrap 不触发，⑨ 红抓住）
  writeJsonAtomic(path.join(busDir, "segments.json"), {
    schema_version: 1,
    next_seg: 2,
    segments: [
      { seg: 1, min_seq: Math.min(...head.map(seqOf)), max_seq: Math.max(...head.map(seqOf)), file: "events.1.jsonl", archived: true },
      { seg: 2, min_seq: Math.min(...tail.map(seqOf)), max_seq: Math.max(...tail.map(seqOf)), file: "events.jsonl", archived: false },
    ],
  });
  writeJsonAtomic(path.join(busDir, "state.json"), { schema_version: 1, generated_at: new Date(env.now()).toISOString(), tasks: staleTasks });
}

/** 崩溃语义重启：不经 close()（优雅快照会用活内存刷新 state.json 吞掉做旧构造）——直接新建 runtime 载入。
 *  返回新 runtime（不替换 env.rt；断言读 rt2，后续操作用 rt2.findPrincipal）。 */
function crashLoad(env: AccEnv) {
  const rt2 = createRuntime({ home: env.home, now: () => env.now() });
  rt2.load();
  return rt2;
}

function taskIn(rt2: ReturnType<typeof createRuntime>, taskId: string): Task {
  for (const w of rt2.ws.values()) {
    const t = w.tasks.get(taskId);
    if (t) return t;
  }
  throw new Error("task not found in rt2: " + taskId);
}

// ── ①② claim lease_ms：审计锚＋cap 显式拒 ──
test("①claim lease_ms：task.lease_ms 落任务＋盘上 claim payload 本体断言（审计锚）", () => {
  const { env, A, B } = mkEnv();
  try {
    const ws = env.ws("ws1");
    env.rt.join(A, ws);
    env.rt.join(B, ws);
    const tagB = poolCheckin(env, ws, "sess-acc28-1");
    const t1 = env.rt.opDelegate(A, { to: "B", intent: "①审计锚", workspace_root: ws }).task_id;
    env.rt.opClaim(env.principal("B"), { task_id: t1, workspace_root: ws, as_tag: tagB, lease_ms: 1_800_000 });
    const t = taskOf(env, t1);
    assert.equal(t.lease_ms, 1_800_000, "task.lease_ms 落任务");
    assert.equal(deltaOf(env, t), 1_800_000, "lease_expires = now+1800s（假时钟精确值）");
    const ev = claimEventOf(env, ws, t1);
    assert.equal(ev.payload.lease_ms, 1_800_000, "盘上 claim payload.lease_ms 本体（审计锚——t-0128 咬本体纪律）");
  } finally {
    cleanupAccEnv(env);
  }
});

test("②lease_ms 越界显式拒：超 cap/0/负数/非整数 → VALIDATION_ERROR（非静默 clamp）", () => {
  const { env, A, B } = mkEnv();
  try {
    const ws = env.ws("ws1");
    env.rt.join(A, ws);
    env.rt.join(B, ws);
    const tagB = poolCheckin(env, ws, "sess-acc28-2");
    const t1 = env.rt.opDelegate(A, { to: "B", intent: "②越界", workspace_root: ws }).task_id;
    for (const bad of [3_600_001, 0, -5, 1.5]) {
      assert.throws(
        () => env.rt.opClaim(env.principal("B"), { task_id: t1, workspace_root: ws, as_tag: tagB, lease_ms: bad }),
        (e: unknown) => e instanceof BusError && e.code === "VALIDATION_ERROR",
        `lease_ms=${bad} 必须 VALIDATION_ERROR`,
      );
    }
  } finally {
    cleanupAccEnv(env);
  }
});

// ── ③④ 续约跟随＋重认领（F2 架空锚）──
test("③续约跟随：progress/bus_status 两点均按 1800s 续（非 600s）；重启后同断言（F2 架空锚核心）", () => {
  const { env, A, B } = mkEnv();
  try {
    const ws = env.ws("ws1");
    env.rt.join(A, ws);
    env.rt.join(B, ws);
    const tagB = poolCheckin(env, ws, "sess-acc28-3");
    const t1 = env.rt.opDelegate(A, { to: "B", intent: "③续约跟随", workspace_root: ws }).task_id;
    env.rt.opClaim(env.principal("B"), { task_id: t1, workspace_root: ws, as_tag: tagB, lease_ms: 1_800_000 });
    // progress 续约点
    env.rt.opProgress(env.principal("B"), { task_id: t1, summary: "续约一拍", workspace_root: ws });
    let t = taskOf(env, t1);
    assert.equal(deltaOf(env, t), 1_800_000, `progress 后仍 1800s（若 600s＝三续约点未跟随＝F2 架空）`);
    // bus_status 顺带续约点（B 自己的 lease）
    env.rt.opStatus(env.principal("B"), { workspace_root: ws });
    t = taskOf(env, t1);
    assert.equal(deltaOf(env, t), 1_800_000, "bus_status 顺带续约后仍 1800s");
    // 重启后同断言（重放恢复环——claim/progress payload 均带 lease_ms）
    env.restart();
    const B1 = env.principal("B");
    assert.equal(taskOf(env, t1).lease_ms, 1_800_000, "重启后 lease_ms 自事件重放恢复");
    env.rt.opProgress(B1, { task_id: t1, summary: "重启后续约", workspace_root: ws });
    assert.equal(deltaOf(env, taskOf(env, t1)), 1_800_000, "重启后 progress 续约仍 1800s");
  } finally {
    cleanupAccEnv(env);
  }
});

test("④重认领缺省回 600s：新认领＝新租约（不继承前任——左相 t-0132 裁点②）", () => {
  const { env, A, B } = mkEnv();
  try {
    const ws = env.ws("ws1");
    env.rt.join(A, ws);
    env.rt.join(B, ws);
    const tagB = poolCheckin(env, ws, "sess-acc28-4");
    const t1 = env.rt.opDelegate(A, { to: "B", intent: "④重认领", workspace_root: ws }).task_id;
    env.rt.opClaim(env.principal("B"), { task_id: t1, workspace_root: ws, as_tag: tagB, lease_ms: 1_800_000 });
    env.rt.opProgress(env.principal("B"), { task_id: t1, summary: "转 blocked 让出", workspace_root: ws, status: "blocked" });
    // blocked 让出后任何人可接手（owner 已清）——重认领不带 lease_ms
    env.rt.opClaim(env.principal("B"), { task_id: t1, workspace_root: ws, as_tag: tagB });
    const t = taskOf(env, t1);
    assert.equal(t.lease_ms, 600_000, "重认领缺省回 DEFAULT 600s（不继承前任 1800s）");
    assert.equal(deltaOf(env, t), 600_000);
  } finally {
    cleanupAccEnv(env);
  }
});

// ── ⑤⑥⑦ digest：三拍／lease_expired／fresh ──
test("⑤digest 三拍：claim→inflight{claimed}→再查无字段（无变化不带字段）→progress→{working}", () => {
  const { env, A, B } = mkEnv();
  try {
    const ws = env.ws("ws1");
    env.rt.join(A, ws);
    env.rt.join(B, ws);
    const tagB = poolCheckin(env, ws, "sess-acc28-5");
    const t1 = env.rt.opDelegate(A, { to: "B", intent: "⑤三拍", workspace_root: ws }).task_id;
    env.rt.opClaim(env.principal("B"), { task_id: t1, workspace_root: ws, as_tag: tagB });
    // 拍 1：claim 动静在窗口 → inflight
    const d1 = digestOf(env, ws);
    assert.deepEqual(d1.delegated_inflight, [{ task_id: t1, status: "claimed", lease_owner: "B" }], "拍 1：inflight=claimed+owner");
    // 拍 2：cursor 已推进、无新动静 → 无变化不带字段
    const d2 = digestOf(env, ws);
    assert.equal(d2.delegated_inflight, undefined, "拍 2：无变化不带字段（常政硬约束）");
    // 拍 3：progress 动静 → working
    env.rt.opProgress(env.principal("B"), { task_id: t1, summary: "动一笔", workspace_root: ws });
    const d3 = digestOf(env, ws);
    assert.deepEqual(d3.delegated_inflight, [{ task_id: t1, status: "working", lease_owner: "B" }], "拍 3：inflight=working");
  } finally {
    cleanupAccEnv(env);
  }
});

test("⑥lease_expired 可见性：ready 无 owner＝下游死了；终态入 delegated_updates 且 inflight 不再出现", () => {
  const { env, A, B } = mkEnv();
  try {
    const ws = env.ws("ws1");
    env.rt.join(A, ws);
    env.rt.join(B, ws);
    const tagB = poolCheckin(env, ws, "sess-acc28-6");
    // 6a：lease_ms=1ms → 假时钟推进 10ms → scan → ready 无 owner
    const t1 = env.rt.opDelegate(A, { to: "B", intent: "⑥过期", workspace_root: ws }).task_id;
    env.rt.opClaim(env.principal("B"), { task_id: t1, workspace_root: ws, as_tag: tagB, lease_ms: 1 });
    env.advance(10);
    env.rt.scan();
    assert.equal(taskOf(env, t1).status, "ready", "租约过期回 ready（T4）");
    const d1 = digestOf(env, ws);
    const row = (d1.delegated_inflight ?? []).find((r) => r.task_id === t1);
    assert.ok(row !== undefined, "lease_expired 在 inflight 可见（F7 缺口覆盖）");
    assert.equal(row!.status, "ready");
    assert.equal(row!.lease_owner, undefined, "无 owner＝下游死了的信号");
    // 6b：终态走 delegated_updates，inflight 不重复
    const t2 = env.rt.opDelegate(A, { to: "B", intent: "⑥终态", workspace_root: ws }).task_id;
    env.rt.opClaim(env.principal("B"), { task_id: t2, workspace_root: ws, as_tag: tagB });
    fs.writeFileSync(path.join(ws, "out.txt"), "ok", "utf8");
    env.rt.opComplete(env.principal("B"), { task_id: t2, result_ref: path.join(ws, "out.txt"), workspace_root: ws });
    const d2 = digestOf(env, ws);
    assert.ok((d2.delegated_updates?.done ?? []).some((r) => (typeof r === "object" ? r.task_id : r) === t2), "终态入 delegated_updates.done（DT 对象形态/SK id 形态双兼容）");
    assert.equal((d2.delegated_inflight ?? []).some((r) => r.task_id === t2), false, "终态不出 inflight（不重复）");
  } finally {
    cleanupAccEnv(env);
  }
});

test("⑦fresh 委派不报：lease_epoch=0（从未被认领）不在 inflight——epoch 闸", () => {
  const { env, A, B } = mkEnv();
  try {
    const ws = env.ws("ws1");
    env.rt.join(A, ws);
    env.rt.join(B, ws);
    digestOf(env, ws); // 推进 cursor（让下面的 created 事件落在窗口内）
    const t1 = env.rt.opDelegate(A, { to: "B", intent: "⑦fresh", workspace_root: ws }).task_id;
    const d = digestOf(env, ws);
    assert.equal((d.delegated_inflight ?? []).some((r) => r.task_id === t1), false, "created 事件在窗口但 epoch=0 → 不报（fresh 委派＝委派方自知，非动静）");
  } finally {
    cleanupAccEnv(env);
  }
});

// ── ⑧⑨ 跨段重放＋bootstrap（构造：state.json 做旧＋事件流裁到当前段）──
test("⑧跨段重放存活：claim 事件归档后，progress payload 的 lease_ms 仍恢复（左相 t-0132 R1 revert 锚）", () => {
  const { env, A, B } = mkEnv();
  try {
    const ws = env.ws("ws1");
    env.rt.join(A, ws);
    env.rt.join(B, ws);
    const tagB = poolCheckin(env, ws, "sess-acc28-8");
    const t1 = env.rt.opDelegate(A, { to: "B", intent: "⑧跨段", workspace_root: ws }).task_id;
    env.rt.opClaim(env.principal("B"), { task_id: t1, workspace_root: ws, as_tag: tagB, lease_ms: 1_800_000 });
    env.rt.opProgress(env.principal("B"), { task_id: t1, summary: "续约一拍", workspace_root: ws });
    // 构造跨段：created+claimed 行归档（当前段只剩 progress 行）；快照做旧（无 lease_ms——模拟旧码写的快照）
    const stale = JSON.parse(JSON.stringify(taskOf(env, t1))) as Task;
    delete (stale as Record<string, unknown>).lease_ms;
    simulateArchivedSegments(env, ws, [stale], 1);
    const rt2 = crashLoad(env); // 崩溃语义：close() 会用活内存刷新快照吞掉做旧构造（env.restart 不适用）
    const t1b = taskIn(rt2, t1);
    assert.equal(t1b.lease_ms, 1_800_000, "claim 已跨段——lease_ms 自 progress payload 恢复（拟案 v1 设计下此处 undefined＝红）");
    const B2 = rt2.findPrincipal("tok-B");
    assert.ok(B2 !== null, "B 在 rt2 可见");
    rt2.opProgress(B2, { task_id: t1, summary: "崩溃重启后续约", workspace_root: ws });
    const t = taskIn(rt2, t1);
    assert.equal((t.lease_expires ?? 0) - env.now(), 1_800_000, "跨段崩溃重启后续约仍 1800s");
  } finally {
    cleanupAccEnv(env);
  }
});

test("⑨bootstrap 快照语义：cursor 落后 watermark 时 inflight 列全量非终态委派单（御史 t-0133 R1，对齐 A12）", () => {
  const { env, A, B } = mkEnv();
  try {
    const ws = env.ws("ws1");
    env.rt.join(A, ws);
    env.rt.join(B, ws);
    digestOf(env, ws); // 推进 A.cursor 到 mid（< 后续当前段首 seq → gap bootstrap）
    const tagB = poolCheckin(env, ws, "sess-acc28-9");
    const t1 = env.rt.opDelegate(A, { to: "B", intent: "⑨bootstrap", workspace_root: ws }).task_id;
    env.rt.opClaim(env.principal("B"), { task_id: t1, workspace_root: ws, as_tag: tagB });
    // 再派一单并裁段：当前段只剩 t2.created 一行（t1 的全部事件归档——增量窗口内零 t1 动静）
    const t2 = env.rt.opDelegate(A, { to: "B", intent: "⑨段尾无关行", workspace_root: ws }).task_id;
    const stale = JSON.parse(JSON.stringify(taskOf(env, t1))) as Task;
    simulateArchivedSegments(env, ws, [stale], 1);
    const rt2 = crashLoad(env); // 崩溃语义（同 ⑧）
    // A.cursor（principals.json 持久化）< 当前段首 seq → bootstrap → 快照语义列全量（窗口零动静仍报）
    const A2 = rt2.findPrincipal("tok-A");
    assert.ok(A2 !== null, "A 在 rt2 可见");
    const d = rt2.opStatus(A2, { workspace_root: ws }).state_digest;
    const row = (d.delegated_inflight ?? []).find((r) => r.task_id === t1);
    assert.ok(row !== undefined, "bootstrap 下零窗口动静仍列现状（增量语义在截断窗口下失真——对齐 delegated_updates）");
    assert.equal(row!.status, "claimed");
    void t2;
  } finally {
    cleanupAccEnv(env);
  }
});

// ── ⑩⑪⑫ 两时钟／重报锚／向后兼容 ──
test("⑩A10 两时钟独立（御 R4 裁决①）：lease_ms 长拍不豁免空闲回收——短 ttl 先到仍 expired", () => {
  const { env, A, B } = mkEnv();
  try {
    const ws = env.ws("ws1");
    env.rt.join(A, ws);
    env.rt.join(B, ws);
    const tagB = poolCheckin(env, ws, "sess-acc28-10");
    // 委派方 ttl=1s（「最久无动静」契约）vs 认领方 lease_ms=1800s
    const t1 = env.rt.opDelegate(A, { to: "B", intent: "⑩两时钟", workspace_root: ws, ttl: 1 }).task_id;
    env.rt.opClaim(env.principal("B"), { task_id: t1, workspace_root: ws, as_tag: tagB, lease_ms: 1_800_000 });
    assert.equal(taskOf(env, t1).status, "claimed", "租约在（lease_ms 长拍不改变 A10 判定本体）");
    env.advance(1200); // 越过 ttl=1s（认领方静默不 progress＝违反 5 分钟纪律的极端缩影）
    // 时序注记（左相 t-0135 非阻断观察）：scan() 里 lease 过期（①）命中即 continue 不走 A10（②）——
    // 本例 1.2s/1s 恰好未跨 lease 过期点（1800s）直达 A10；「先跨 lease 过期点再等 A10」是另一条
    // 既有路径（本批未引入），用例 ⑩ 不覆盖——后人勿以为 ⑩ 覆盖了全部时序。
    env.rt.scan();
    const t = taskOf(env, t1);
    assert.equal(t.status, "expired", "A10 先回收（两时钟独立：认领方不得单方面突破委派方回收契约）");
    const d = digestOf(env, ws);
    assert.ok((d.delegated_updates?.expired ?? []).some((r) => (typeof r === "object" ? r.task_id : r) === t1), "expired 入 delegated_updates（终态）");
    assert.equal((d.delegated_inflight ?? []).some((r) => r.task_id === t1), false, "终态不出 inflight");
  } finally {
    cleanupAccEnv(env);
  }
});

test("⑪inflight 收归 bus_status 专属段：工具随附 SK 不携带（D7 预算锚——右相裁量，L1 请裁）", () => {
  const { env, A, B } = mkEnv();
  try {
    const ws = env.ws("ws1");
    env.rt.join(A, ws);
    env.rt.join(B, ws);
    const tagB = poolCheckin(env, ws, "sess-acc28-11");
    const t1 = env.rt.opDelegate(A, { to: "B", intent: "⑪预算锚", workspace_root: ws }).task_id;
    env.rt.opClaim(env.principal("B"), { task_id: t1, workspace_root: ws, as_tag: tagB });
    // 2026-11-21 右相裁量（L1 请裁）：inflight **收归 bus_status 专属段**——非 status 工具随附 SK
    // 不携带（D7 注入预算命根：验收 3/7 实测被重复携带打爆）。御史 R2 的「重报面」随之消解：
    // 无 SK 携带即无重报；本锚反向固化＝SK 永不带 inflight（防未来回归成 carry 行为）。
    const t2 = env.rt.opDelegate(A, { to: "B", intent: "⑪另派一单", workspace_root: ws }).task_id;
    const dSk1 = env.rt.opProgress(env.principal("B"), { task_id: t1, summary: "推进", workspace_root: ws }).state_digest;
    assert.equal(dSk1.delegated_inflight, undefined, "progress 随附 SK 不带 inflight（D7 预算锚——验收 3/7 的既存守门）");
    const dSk2 = env.rt.opClaim(env.principal("B"), { task_id: t2, workspace_root: ws, as_tag: tagB }).state_digest;
    assert.equal(dSk2.delegated_inflight, undefined, "claim 随附 SK 同样不带");
    // bus_status 侧正常可见（同步点专属）
    const dDt = digestOf(env, ws);
    assert.ok((dDt.delegated_inflight ?? []).some((r) => r.task_id === t1 || r.task_id === t2), "bus_status dt 照常携带 inflight");
  } finally {
    cleanupAccEnv(env);
  }
});

test("⑫向后兼容：旧事件 payload 无 lease_ms → 重放缺省 → 续约回落 600s（御史 t-0133 R3 兼容锚）", () => {
  const { env, A, B } = mkEnv();
  try {
    const ws = env.ws("ws1");
    env.rt.join(A, ws);
    env.rt.join(B, ws);
    const tagB = poolCheckin(env, ws, "sess-acc28-12");
    const t1 = env.rt.opDelegate(A, { to: "B", intent: "⑫兼容", workspace_root: ws }).task_id;
    env.rt.opClaim(env.principal("B"), { task_id: t1, workspace_root: ws, as_tag: tagB, lease_ms: 1_800_000 });
    // 手工剥掉盘上 claim 行的 lease_ms（模拟部署前的旧事件）
    const f = path.join(ws, ".agent-bus", "events.jsonl");
    const lines = fs.readFileSync(f, "utf8").trim().split("\n").map((l) => {
      const r = JSON.parse(l) as { kind: string; task_id?: string; payload: Record<string, unknown> };
      if (r.kind === "task.claimed" && r.task_id === t1) delete r.payload.lease_ms;
      return JSON.stringify(r);
    });
    fs.writeFileSync(f, lines.join("\n") + "\n", "utf8");
    const rt2 = crashLoad(env); // 崩溃语义（同 ⑧——env.restart 的 close 快照会带 lease_ms 吞掉剥键构造）
    const t1b = taskIn(rt2, t1);
    assert.equal(t1b.lease_ms, undefined, "旧事件重放后 lease_ms 缺省（守卫分支不造值）");
    const B2 = rt2.findPrincipal("tok-B");
    assert.ok(B2 !== null);
    rt2.opProgress(B2, { task_id: t1, summary: "续约", workspace_root: ws });
    const t = taskIn(rt2, t1);
    assert.equal((t.lease_expires ?? 0) - env.now(), 600_000, "续约回落 600s");
  } finally {
    cleanupAccEnv(env);
  }
});

// ── ⑬ claim payload 重放恢复（ζ 锚）：claimed 事件在当前段且无 progress 跟随时唯一来源 ──
test("⑬claim payload 重放恢复：崩溃重启后 lease_ms 自 claimed 事件恢复（无 progress 跟随）", () => {
  const { env, A, B } = mkEnv();
  try {
    const ws = env.ws("ws1");
    env.rt.join(A, ws);
    env.rt.join(B, ws);
    const tagB = poolCheckin(env, ws, "sess-acc28-13");
    const t1 = env.rt.opDelegate(A, { to: "B", intent: "⑬claim 恢复", workspace_root: ws }).task_id;
    env.rt.opClaim(env.principal("B"), { task_id: t1, workspace_root: ws, as_tag: tagB, lease_ms: 1_800_000 });
    const rt2 = crashLoad(env); // claimed 事件在当前段——payload.lease_ms 是唯一恢复源（progress 尚未发生）
    const t1b = taskIn(rt2, t1);
    assert.equal(t1b.lease_ms, 1_800_000, "lease_ms 自 claimed payload 恢复（ζ 删除此分支 → 红）");
    const B2 = rt2.findPrincipal("tok-B");
    assert.ok(B2 !== null);
    rt2.opProgress(B2, { task_id: t1, summary: "续约", workspace_root: ws });
    const t = taskIn(rt2, t1);
    assert.equal((t.lease_expires ?? 0) - env.now(), 1_800_000, "恢复后续约仍 1800s");
  } finally {
    cleanupAccEnv(env);
  }
});
