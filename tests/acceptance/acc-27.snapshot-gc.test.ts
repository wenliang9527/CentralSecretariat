// acc-27.snapshot-gc.test.ts — state 快照瘦身（终态 stub 化）＋terminalAfter 保序二分
// （state GC 批 v2：左相 t-0130 堂议＋御史 t-0131 预审双源吸收；常政御批「准」）
// 七条用例对应拟案 v2 §二：①崩溃窗口单调性 ②跨段终态父委派 depth 锚 ③stub 字段完整性
// ④二分等价性＋防重 ⑤终态 stub 被 claim 不 crash ⑥stub 不可写 ⑦快照恢复正确性
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { setupAccEnv, cleanupAccEnv, T0, type AccEnv } from "./helpers.js";
import { writeJsonAtomic, LedgerStore, SnapshotStore, type LedgerRow, type Task } from "../../server/src/store.js";
import { BusError } from "../../server/src/bus.js";

function mkTmp(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function ledgerRow(seq: number, task_id: string, delegator = "A"): LedgerRow {
  return { seq, task_id, terminal: "completed", delegator, delegatee: "B" } as LedgerRow;
}

/** 造一个全字段 Task（含必填占位）——模拟运行态内存对象 */
function fullTask(task_id: string, status: Task["status"], depth = 0): Task {
  return {
    task_id,
    workspace_root: "d:/acc27",
    depth,
    status,
    intent: "任务意图原文（详情字段，stub 应剪掉）",
    delegator: "A",
    delegatee: "B",
    lease_epoch: 1,
    active_files: [],
    ttl: 3600_000,
    created_at: new Date(T0).toISOString(),
    last_activity_ms: T0,
    owner_history: ["A"],
    artifacts: [],
    schema_version: 1,
  };
}

// ── ① 崩溃窗口单调性（左相 t-0130 R1：reconcile 补插历史 seq 曾 push 追尾实弹 [8,5]）──
test("①崩溃窗口：reconcile 补插历史 seq 后 rows 单调，terminalAfter 与 filter 全等", () => {
  const home = mkTmp("acc27-ledger-");
  const ls = new LedgerStore(home);
  ls.append(ledgerRow(8, "t-2")); // 较晚终态正常落账
  // 崩溃窗口：seq 5 的终态事件已落、台账行缺失 → reconcile 补插历史 seq
  const ev5 = { seq: 5, task_id: "t-1", kind: "task.completed", ts: new Date(T0).toISOString(), workspace_root: "d:/acc27", payload: { delegator: "A", delegatee: "B", result_ref: "r1" }, schema_version: 1 } as never;
  const rec = ls.reconcile([ev5], () => undefined);
  assert.equal(rec.inserted, 1, "reconcile 补插 1 行");
  // 单调断言（旧 push 实现：rows=[8,5] 破坏单调——本用例在旧实现下必红）
  const rows = ls.allRows();
  for (let i = 1; i < rows.length; i++) {
    assert.ok((rows[i - 1] as LedgerRow).seq < (rows[i] as LedgerRow).seq, `rows 破坏单调：${rows.map((r) => r.seq).join(",")}`);
  }
  // 二分与 filter 全等（等价性即正确性）
  for (const q of [0, 5, 6, 8, 9]) {
    assert.deepEqual(ls.terminalAfter(q), rows.filter((r) => r.seq > q), `seq=${q} 二分须与 filter 全等`);
  }
  fs.rmSync(home, { recursive: true, force: true });
});

// ── ④ 二分等价性＋防重（御史 R5 补环：重复喂同一行不得破坏单调/等价）──
test("④二分等价性：随机 200 行＋重复喂同一行，terminalAfter ≡ filter 全等", () => {
  const home = mkTmp("acc27-ledger2-");
  const ls = new LedgerStore(home);
  const seqs = [...Array(200)].map((_, i) => i + 1);
  // 洗牌后按乱序喂入（append 仍按喂入序 push——但喂入序乱会破单调！实际 append 语义＝调用方
  // 按 seq 升序喂（重放/正常流都保序）。此处按升序喂，再单独喂乱序对照已由用例①覆盖崩溃窗口）
  for (const s of seqs) ls.append(ledgerRow(s, `t-${s}`));
  // 防重环（御 R5）：重复喂同一行必须幂等——不得产生重复行破坏严格增序
  ls.append(ledgerRow(42, "t-42"));
  assert.equal(ls.size, 200, "append 幂等：重复喂同一行不得产生重复行");
  const rows = ls.allRows();
  for (const q of [0, 1, 50, 120, 199, 200, 300]) {
    assert.deepEqual(ls.terminalAfter(q), rows.filter((r) => r.seq > q), `seq=${q} 全等`);
  }
  assert.deepEqual(ls.terminalAfter(0, "A"), rows.filter((r) => r.delegator === "A"), "delegator 线性过滤与 filter 全等");
  fs.rmSync(home, { recursive: true, force: true });
});

// ── ③+⑦ 快照 stub 化：write 剪裁＋恢复正确性（含 depth 断言，左相 R6.1）──
test("③⑦快照 stub 化：write 只剪终态、在途全字段；恢复后 stub 九字段齐、depth 保留", () => {
  const ws = mkTmp("acc27-ws-");
  fs.mkdirSync(path.join(ws, ".agent-bus"), { recursive: true });
  const store = new SnapshotStore(ws);
  const all = [fullTask("t-live", "working", 1), fullTask("t-done", "completed", 0)];
  store.write(all, T0);
  // 写盘内容断言（写态）
  const disk = JSON.parse(fs.readFileSync(path.join(ws, ".agent-bus", "state.json"), "utf8")) as { tasks: Task[] };
  const live = disk.tasks.find((t) => t.task_id === "t-live") as Task;
  const done = disk.tasks.find((t) => t.task_id === "t-done") as Task;
  assert.equal(live.intent, "任务意图原文（详情字段，stub 应剪掉）", "在途任务全字段保留（一字节不减）");
  assert.equal(done.intent, "", "终态 stub 剪掉 intent 详情");
  assert.equal(done.depth, 0, "depth 保留（跨段终态父委派 NaN 锚的字段本体）");
  assert.deepEqual(done.owner_history, [], "owner_history 空数组（opClaim 委派闸双保险）");
  assert.deepEqual(done.artifacts, [], "artifacts 空数组（checkLeaseForWrite 字段读双保险）");
  assert.equal(done.delegator, "A", "delegator 保留（reconcile fallback 覆盖）");
  // 恢复断言（读态＝恢复态）
  const store2 = new SnapshotStore(ws);
  const done2 = store2.tasks.find((t) => t.task_id === "t-done") as Task;
  assert.equal(done2.depth, 0, "恢复后 depth 保留");
  assert.equal(done2.status, "completed", "恢复后 status 终态保持");
  assert.equal(store2.tasks.find((t) => t.task_id === "t-live")?.intent, "任务意图原文（详情字段，stub 应剪掉）", "恢复后在途任务全字段");
  fs.rmSync(ws, { recursive: true, force: true });
});

// ── ②⑤⑥ rt 级：终态 stub 的委派/认领/收尾行为 ──
test("②⑤⑥终态 stub：作 parent 委派 depth 正常链式限深；被 claim 不 crash（TASK_NOT_CLAIMABLE）；不可写", () => {
  const env = setupAccEnv([{ id: "A", ide: "claude-code", token: "tok-A" }, { id: "B", ide: "cursor", token: "tok-B" }]);
  try {
    const A = env.principal("A");
    const B = env.principal("B");
    env.rt.principals.issued = [
      { ide: "claude-code", name: "bus-dsh", token: "tok-A", agent_id: "A", at: new Date(T0).toISOString() },
      { ide: "cursor", name: "bus-zcode", token: "tok-B", agent_id: "B", at: new Date(T0).toISOString() },
    ];
    env.rt.savePrincipals();
    const ROSTER = {
      schema_version: 1,
      seats: [
        { seat: "参议", seal: "bus-dsh", duty: ["sort"], review: "L1-lead", resident: true },
        { seat: "中书", seal: "bus-zcode", duty: ["entry", "draft"], review: "none", resident: true },
      ],
      vacated: [],
    };
    fs.writeFileSync(path.join(env.home, "seats.json"), JSON.stringify(ROSTER), "utf8");
    const ws = env.ws("ws1");
    env.rt.join(A, ws);
    env.rt.join(B, ws);
    // t1：A 委 B → B 点池席拿 tag（tagSource=pool 不触 P-3——直达 isTerminal 前移断言）→ claim → 完成终态
    const t1 = env.rt.opDelegate(A, { to: "B", intent: "父任务（将 stub 化）", workspace_root: ws }).task_id;
    const tagB = env.rt.opCheckin(B, { seat: "池访客", workspace: ws, session_id: "sess-acc27-b" }).tag;
    env.rt.opClaim(B, { task_id: t1, workspace_root: ws, as_tag: tagB });
    fs.writeFileSync(path.join(ws, "out1.txt"), "ok", "utf8");
    env.rt.opComplete(B, { task_id: t1, result_ref: path.join(ws, "out1.txt"), workspace_root: ws });
    // 手工 stub 化 t1（模拟「重启恢复态」＝终态 stub；跨段形态的等效——created 事件不在当前段时
    // 重放无法补回，stub 字段即唯一真相：这正是左相 R2「跨段才炸」的静态构造法）
    const sp = path.join(ws, ".agent-bus", "state.json");
    const d = JSON.parse(fs.readFileSync(sp, "utf8")) as { tasks: Task[] };
    const stubFields = ["task_id", "status", "last_activity_ms", "delegator", "delegatee", "depth", "workspace_root"];
    d.tasks = d.tasks.map((t) => {
      if (t.task_id !== t1) return t;
      const stub: Record<string, unknown> = {};
      for (const k of stubFields) stub[k] = (t as Record<string, unknown>)[k];
      stub.owner_history = [];
      stub.artifacts = [];
      stub.intent = "";
      stub.created_at = t.created_at;
      stub.ttl = t.ttl;
      stub.lease_epoch = t.lease_epoch;
      stub.schema_version = t.schema_version;
      return stub as unknown as Task;
    });
    fs.writeFileSync(sp, JSON.stringify(d), "utf8");
    env.restart();
    const A1 = env.principal("A");
    const B1 = env.principal("B");
    // ⑤ 终态 stub 被 claim → TASK_NOT_CLAIMABLE（BusError 非 TypeError——御 R1 P0 崩溃锚）
    assert.throws(
      () => env.rt.opClaim(B1, { task_id: t1, workspace_root: ws }),
      (e: unknown) => e instanceof BusError && e.code === "TASK_NOT_CLAIMABLE",
      "⑤终态 stub 被 claim 必须以 BusError TASK_NOT_CLAIMABLE 拒（御 R1：旧序会先读 stub.owner_history.length 抛 TypeError 崩溃）",
    );
    // ⑥ stub 不可写（progress/complete → BusError，行为不变锚）
    assert.throws(
      () => env.rt.opProgress(B1, { task_id: t1, summary: "对终态写", workspace_root: ws }),
      (e: unknown) => e instanceof BusError,
      "⑥终态 stub 不可 progress（行为不变锚）",
    );
    // ② 跨段终态父委派：stub 作 parent_id → 链式委派到第 5 层必须 HOP_LIMIT_EXCEEDED
    //   （depth 正常累加才会在 maxHops=4 触限；stub 无 depth 时 NaN>4 恒 false＝永不抛＝左相 R2 红锚）
    let parent = t1;
    let childId = "";
    for (let i = 1; i <= 4; i++) {
      childId = env.rt.opDelegate(A1, { to: "B", intent: `链式子任务 L${i}`, workspace_root: ws, parent_id: parent }).task_id;
      parent = childId;
    }
    assert.throws(
      () => env.rt.opDelegate(A1, { to: "B", intent: "链式子任务 L5（应触限）", workspace_root: ws, parent_id: parent }),
      (e: unknown) => e instanceof BusError && e.code === "HOP_LIMIT_EXCEEDED",
      "②stub 链式委派到 L5 必须 HOP_LIMIT_EXCEEDED（depth=NaN 时 NaN>4 恒 false＝hop 限静默失效＝左相 R2 红锚）",
    );
  } finally {
    cleanupAccEnv(env);
  }
});
