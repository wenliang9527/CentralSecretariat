// acc-73.wake-outbox.test.ts — RLY-01 durable outbox／ack 收口（方案卷 §五·RLY-01 验收门，Phase 2 线 A②）
//
// 病灶（本文件**先证红**所锚）：HX-02 最小修复把「该不该投定向单」建在**日志尾窗**上——值守器停机
// 期间 task.created 行滑出 64KB／200 行尾窗后，唤醒面再也看不见这张单（方案卷验收门原话：「关闭
// 值守器超过 200 条事件后恢复，定向单仍能投递」）。尾窗是读取窗口，不是投递状态；把投递意图建在
// 读取窗口上，窗口一滑就丢单。
//
// 分组：
//   ① outbox 持久态与尾窗解耦（200+ 事件后定向单仍在 pending 面）——本锚即病灶复现
//   ② 三段式：prepared→pending；崩溃点（prepared 无 created／created 无 outbox／仍 prepared）启动对账
//   ③ ack：claim／终态／取消三入口结清，结清后不再投
//   ④ 重投无重复副作用（delivery_id 确定性；同 task 不产生第二个 delivery）
//   ⑤ outbox 损坏 fail-safe 告警不静默清空；回滚开关 wake_outbox_enabled:false
//   ⑥ 现有四层防重语义不动（settled／busyHold／pending 退避／清口 结构锚＋行为锚）
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { setupAccEnv, cleanupAccEnv, type AccEnv } from "./helpers.js";
import {
  WAKE_OUTBOX_FILE,
  outboxPath,
  deliveryIdOf,
  appendOutbox,
  readOutbox,
  outboxPendingFor,
  ackOutboxForTask,
  markAttempted,
  reconcileOutbox,
  sweepOutboxTerminal,
  dispositionOf,
  TERMINAL_TASK_STATUS,
  BACKFILL_WINDOW_MS,
  type LedgerFactOf,
} from "../../server/src/bus/wake-outbox.js";

function env0(): AccEnv {
  const env = setupAccEnv([
    { id: "A", ide: "zcode", token: "tok-A" },
    { id: "B", ide: "dsh", token: "tok-B" },
  ]);
  env.rt.join(env.principal("A"), env.ws("ws1"));
  env.rt.join(env.principal("B"), env.ws("ws1"));
  return env;
}

/** 该 ws 的规范化 key（rt.ws 以 key 为键；root 为原拼写——按 realpath 比对） */
function keyOf(env: AccEnv, ws: string): string {
  const want = fs.realpathSync(ws).replace(/\\/g, "/").toLowerCase();
  for (const [k, ctx] of env.rt.ws) {
    if (fs.realpathSync(ctx.root).replace(/\\/g, "/").toLowerCase() === want) return k;
  }
  throw new Error(`ws 未注册：${ws}`);
}

/** 造一张 A 派 B 的定向单，返回 task_id */
function delegated(env: AccEnv): string {
  return env.rt.opDelegate(env.principal("A"), { to: "B", intent: "outbox 靶单", workspace_root: env.ws("ws1") }).task_id;
}

/** 往该 ws 台账灌 n 条无关事件——模拟「值守器停机期间台账继续增长」把真单的 created 行挤出 64KB
 *  尾窗。直写 JSONL 行是**忠实**的等价手段（真实世界里那些行来自别的席位的活动，不是本席 API 调用；
 *  用本席 API 造反而失真，且会撞并发委派上限）。 */
function flood(env: AccEnv, ws: string, n: number): void {
  const file = path.join(ws, ".agent-bus", "events.jsonl");
  const pad = "x".repeat(280);
  let buf = "";
  for (let i = 0; i < n; i += 1) {
    buf += JSON.stringify({
      event_id: `e-flood-${i}`,
      seq: 900000 + i,
      ts: new Date(env.now()).toISOString(),
      agent_id: "A",
      workspace_root: ws,
      kind: "task.progress",
      payload: { summary: pad },
      schema_version: 1,
    }) + "\n";
  }
  fs.appendFileSync(file, buf, "utf8");
}

test("acc-73① 投递意图与日志尾窗解耦：派单后 200+ 事件把 created 挤出尾窗，outbox 仍列出该定向单（本锚即病灶）", () => {
  const env = env0();
  try {
    const ws = env.ws("ws1");
    const id = delegated(env);
    // outbox 必须在派单当时就落 prepared/pending——不依赖事后扫台账
    const pend0 = outboxPendingFor(ws, "B", keyOf(env, ws));
    assert.ok(pend0.taskIds.includes(id), `派单后 outbox 必须立刻可见（实得 ${JSON.stringify(pend0.taskIds)}）——修前 outbox 不存在，本锚红`);
    // 灌事件把 created 挤出尾窗
    flood(env, ws, 220);
    const tailBytes = fs.statSync(path.join(ws, ".agent-bus", "events.jsonl")).size;
    assert.ok(tailBytes > 64 * 1024, `台账已超 64KB 尾窗（实得 ${tailBytes}B）——确保 created 行确已滑出`);
    const pend1 = outboxPendingFor(ws, "B", keyOf(env, ws));
    assert.ok(pend1.taskIds.includes(id), "200+ 事件后定向单仍必须在投递面（尾窗滑出不影响 outbox）");
  } finally {
    cleanupAccEnv(env);
  }
});

test("acc-73②-a 三段式：prepared 无对应 task.created → 启动对账丢弃（崩在两步之间，单不存在）", () => {
  const env = env0();
  try {
    const ws = env.ws("ws1");
    const key = keyOf(env, ws);
    appendOutbox(ws, { delivery_id: "d-ghost", task_id: "t-ghost", target_agent: "B", workspace_key: key, created_seq: 1, state: "prepared", attempts: 0, next_retry_at: null, ts: new Date(env.now()).toISOString() });
    const r = reconcileOutbox(ws, key, new Map(), new Date(env.now()).toISOString(), env.now());
    assert.deepEqual(r.dropped, ["d-ghost"], "prepared 无 created 必须丢弃（否则幽灵投递）");
    assert.equal(readOutbox(ws).entries.get("d-ghost")?.state, "dropped");
  } finally {
    cleanupAccEnv(env);
  }
});

test("acc-73②-b 三段式：有 task.created 但 outbox 缺失 → 启动对账重建 pending（不回滚已落事件）", () => {
  const env = env0();
  try {
    const ws = env.ws("ws1");
    const key = keyOf(env, ws);
    // outbox 文件根本不存在（崩在「事件已落、outbox 未写」）
    assert.equal(fs.existsSync(outboxPath(ws)), false, "前置：outbox 不存在");
    const created = new Map([["t-x", { targetAgent: "B", createdSeq: 42, createdMs: env.now() }]]);
    const r = reconcileOutbox(ws, key, created, new Date(env.now()).toISOString(), env.now());
    assert.deepEqual(r.rebuilt, ["t-x"], "缺 outbox 必须重建为 pending");
    // 断言落到**盘上文件**（不经被测读函数回读——否则「用被测函数验被测函数」＝同义反复）
    const disk = fs.readFileSync(outboxPath(ws), "utf8").trim().split("\n").map((l) => JSON.parse(l));
    assert.equal(disk.length, 1, "补建只写一条");
    assert.equal(disk[0].state, "pending", "补建态必须是 pending");
    assert.equal(disk[0].task_id, "t-x");
    assert.equal(disk[0].target_agent, "B", "target 取自台账 task.created 的 payload.to");
  } finally {
    cleanupAccEnv(env);
  }
});

test("acc-73②-c 三段式：outbox 仍 prepared 而事件已落 → 对账升 pending（崩在「outbox 已写、态未升」）", () => {
  const env = env0();
  try {
    const ws = env.ws("ws1");
    const key = keyOf(env, ws);
    const did = deliveryIdOf("t-y", "B");
    appendOutbox(ws, { delivery_id: did, task_id: "t-y", target_agent: "B", workspace_key: key, created_seq: 7, state: "prepared", attempts: 0, next_retry_at: null, ts: new Date(env.now()).toISOString() });
    const r = reconcileOutbox(ws, key, new Map([["t-y", { targetAgent: "B", createdSeq: 7, createdMs: env.now() }]]), new Date(env.now()).toISOString(), env.now());
    assert.deepEqual(r.rebuilt, ["t-y"]);
    assert.deepEqual(r.dropped, [], "事件已落不许丢弃（不回滚已落事件）");
    // 盘上最后一条（折叠取最新）必须是 pending
    const disk = fs.readFileSync(outboxPath(ws), "utf8").trim().split("\n").map((l) => JSON.parse(l));
    assert.equal(disk[disk.length - 1].state, "pending", "升态落盘");
    assert.equal(disk[disk.length - 1].delivery_id, did, "同 delivery（id 稳定）");
    assert.equal(readOutbox(ws).entries.get(did)?.state, "pending");
  } finally {
    cleanupAccEnv(env);
  }
});

test("acc-73③-a ack：bus_claim 结清该单投递（认领后不再投——方案卷「ack 后到终态前不投」）", () => {
  const env = env0();
  try {
    const ws = env.ws("ws1");
    const key = keyOf(env, ws);
    const id = delegated(env);
    assert.ok(outboxPendingFor(ws, "B", key).taskIds.includes(id), "认领前在投递面");
    env.rt.opClaim(env.principal("B"), { task_id: id, workspace_root: ws });
    assert.deepEqual(outboxPendingFor(ws, "B", key).taskIds, [], "★认领即结清——ack 后到终态前不再投（本锚咬合方案卷验收门）");
  } finally {
    cleanupAccEnv(env);
  }
});

test("acc-73③-b ack：终态结清；③-c 取消结清", () => {
  const env = env0();
  try {
    const ws = env.ws("ws1");
    const key = keyOf(env, ws);
    const id = delegated(env);
    const good = path.join(ws, "receipt.md");
    fs.writeFileSync(good, "回执", "utf8");
    env.rt.opClaim(env.principal("B"), { task_id: id, workspace_root: ws });
    env.rt.opComplete(env.principal("B"), { task_id: id, result_ref: good, workspace_root: ws, summary: "完成" });
    assert.deepEqual(outboxPendingFor(ws, "B", key).taskIds, [], "终态后不得再投");
    const id2 = delegated(env);
    env.rt.opCancel(env.principal("A"), { task_id: id2, workspace_root: ws, reason: "取消靶单" });
    assert.deepEqual(outboxPendingFor(ws, "B", key).taskIds, [], "取消后不得再投");
  } finally {
    cleanupAccEnv(env);
  }
});

test("acc-73④ 重投无重复副作用：delivery_id 确定性（同 task 同 target 同 seq → 同 id），重投只增 attempts 不增 delivery", () => {
  const env = env0();
  try {
    const ws = env.ws("ws1");
    const key = keyOf(env, ws);
    const id = delegated(env);
    const snap = readOutbox(ws).entries;
    const before = snap.size;
    const entry = [...snap.values()].find((e) => e.task_id === id);
    assert.ok(entry !== undefined, "派单后 outbox 必须有该 task 的记录（本锚同时咬接线）");
    const did = entry!.delivery_id;
    assert.equal(did, deliveryIdOf(id, "B"), "落盘 delivery_id 必须等于确定性公式");
    assert.equal(deliveryIdOf(id, "B"), deliveryIdOf(id, "B"), "同入参必须同 id（随机 id 会让同一投递变两个 delivery）");
    markAttempted(ws, did, env.now(), new Date(env.now()).toISOString());
    markAttempted(ws, did, env.now() + 1000, new Date(env.now() + 1000).toISOString());
    const after = readOutbox(ws).entries;
    assert.equal(after.size, before, `重投不得新增 delivery（前 ${before} 后 ${after.size}）`);
    assert.equal(after.get(did)?.attempts, 2, "attempts 递增");
    assert.equal(after.get(did)?.state, "attempted", "宿主投递成功只记 attempted——不断言已读");
    assert.ok((after.get(did)?.next_retry_at ?? 0) > env.now(), "退避时刻已排");
    void key;
  } finally {
    cleanupAccEnv(env);
  }
});

test("acc-73⑤-a outbox 损坏 fail-safe：坏行跳过并上报 problems，绝不静默清空文件", () => {
  const env = env0();
  try {
    const ws = env.ws("ws1");
    const f = outboxPath(ws);
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, '{"delivery_id":"d-ok","task_id":"t-1","target_agent":"B","workspace_key":"k","created_seq":1,"state":"pending","attempts":0,"next_retry_at":null,"ts":"x"}\n{ not json\n', "utf8");
    const r = readOutbox(ws);
    assert.ok(r.problems.length > 0, "坏行必须上报 problems（fail-safe 告警）");
    assert.ok(r.entries.has("d-ok"), "好行照读（不因一行坏掉整表）");
    assert.ok(fs.existsSync(f), "★绝不静默清空 outbox 文件（方案卷验收门原话）");
    assert.ok(fs.statSync(f).size > 0, "文件内容仍在");
  } finally {
    cleanupAccEnv(env);
  }
});

test("acc-73⑤-b 回滚开关：config wake_outbox_enabled:false → 全链路不写 outbox，回尾窗模式", () => {
  const env = env0();
  try {
    const ws = env.ws("ws1");
    fs.writeFileSync(path.join(env.home, "config.json"), JSON.stringify({ schema_version: 1, port: 17341, as_tag_infer: false, wake_outbox_enabled: false }), "utf8");
    env.restart();
    env.rt.join(env.principal("A"), ws);
    env.rt.join(env.principal("B"), ws);
    delegated(env);
    assert.equal(fs.existsSync(outboxPath(ws)), false, "开关关＝零落盘（回滚面必须干净，不留半套状态）");
  } finally {
    cleanupAccEnv(env);
  }
});

test("acc-73⑥ 四层防重语义不动（结构锚）：settled／busyHold／pendingReplayGate／清口 判据全部仍在 wake-core 源", () => {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const src = fs.readFileSync(path.join(here, "..", "..", "tools", "lib", "wake-core.mjs"), "utf8");
  for (const [name, re] of [
    ["settled（已认领∪已终态）", /const settled = new Set\(/],
    ["busyHold", /const busyHold = claimedBusy \|\| presenceBusy/],
    ["pendingReplayGate 退避门", /export function pendingReplayGate\(/],
    ["清口（claimed/terminal 证据）", /if \(pendingTasks\.every\(\(t\) => doneIds\.has\(t\) \|\| claimedIds\.has\(t\)\)\)/],
  ] as const) {
    assert.match(src, re, `${name} 判据必须原样在源（outbox 是补强非替换——拆掉即红）`);
  }
});

test("acc-73⑦ outbox 与台账 workspace_key 对齐（防跨 ws 串账：他 ws 的投递不出现在本 ws 投递面）", () => {
  const env = env0();
  try {
    const ws1 = env.ws("ws1");
    const ws2 = env.ws("ws2");
    const key1 = keyOf(env, ws1);
    appendOutbox(ws1, { delivery_id: "d-w2", task_id: "t-w2", target_agent: "B", workspace_key: "别的ws", created_seq: 1, state: "pending", attempts: 0, next_retry_at: null, ts: "x" });
    assert.deepEqual(outboxPendingFor(ws1, "B", key1).taskIds, [], "workspace_key 不符的投递不得进本 ws 面");
    void ws2;
  } finally {
    cleanupAccEnv(env);
  }
});

test("acc-73⑧ ackOutboxForTask 幂等：已 acked 不重复追加；无 outbox 记录的老单返回 0 不报错（补强面不要求存量单有记录）", () => {
  const env = env0();
  try {
    const ws = env.ws("ws1");
    const key = keyOf(env, ws);
    appendOutbox(ws, { delivery_id: "d-a", task_id: "t-a", target_agent: "B", workspace_key: key, created_seq: 1, state: "pending", attempts: 0, next_retry_at: null, ts: "x" });
    assert.equal(ackOutboxForTask(ws, "t-a", "t1"), 1);
    assert.equal(ackOutboxForTask(ws, "t-a", "t2"), 0, "已 acked 幂等不再追加");
    assert.equal(ackOutboxForTask(ws, "t-不存在", "t3"), 0, "老单无记录＝0，不报错");
    assert.equal(readOutbox(ws).entries.get("d-a")?.state, "acked");
  } finally {
    cleanupAccEnv(env);
  }
});

test("acc-73⑨ 写侧（server TS）与读侧（值守器 .mjs 镜像）同一份 outbox 同判：同矢量表逐例一致", async () => {
  const env = env0();
  try {
    const ws = env.ws("ws1");
    const key = keyOf(env, ws);
    const server = await import("../../server/src/bus/wake-outbox.js");
    const mirror = await import("../../tools/lib/wake-outbox.mjs");
    // 矢量表：同一份文件，两实现必须逐例同判（镜像漂移＝值守器读到的投递面与 server 写的不一致）
    const rows = [
      { delivery_id: "d-1", task_id: "t-1", target_agent: "B", workspace_key: key, created_seq: 1, state: "pending", attempts: 0, next_retry_at: null, ts: "x" },
      { delivery_id: "d-2", task_id: "t-2", target_agent: "B", workspace_key: key, created_seq: 2, state: "attempted", attempts: 1, next_retry_at: 9, ts: "x" },
      { delivery_id: "d-3", task_id: "t-3", target_agent: "B", workspace_key: key, created_seq: 3, state: "acked", attempts: 0, next_retry_at: null, ts: "x" },
      { delivery_id: "d-4", task_id: "t-4", target_agent: "B", workspace_key: key, created_seq: 4, state: "dropped", attempts: 0, next_retry_at: null, ts: "x" },
      { delivery_id: "d-5", task_id: "t-5", target_agent: "B", workspace_key: key, created_seq: 5, state: "prepared", attempts: 0, next_retry_at: null, ts: "x" },
      { delivery_id: "d-6", task_id: "t-6", target_agent: "别的席", workspace_key: key, created_seq: 6, state: "pending", attempts: 0, next_retry_at: null, ts: "x" },
      { delivery_id: "d-7", task_id: "t-7", target_agent: "B", workspace_key: "别的ws", created_seq: 7, state: "pending", attempts: 0, next_retry_at: null, ts: "x" },
      // 折叠：同 delivery 后写覆盖前写
      { delivery_id: "d-8", task_id: "t-8", target_agent: "B", workspace_key: key, created_seq: 8, state: "pending", attempts: 0, next_retry_at: null, ts: "x" },
      { delivery_id: "d-8", task_id: "t-8", target_agent: "B", workspace_key: key, created_seq: 8, state: "acked", attempts: 0, next_retry_at: null, ts: "y" },
    ];
    const f = outboxPath(ws);
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, rows.map((r) => JSON.stringify(r)).join("\n") + "\n", "utf8");

    const a = server.outboxPendingFor(ws, "B", key).taskIds;
    const b = mirror.outboxPendingOf(ws, "B", key).taskIds;
    assert.deepEqual(b, a, `读侧镜像必须与写侧同判（server=${JSON.stringify(a)} mirror=${JSON.stringify(b)}）`);
    assert.deepEqual(a, ["t-1", "t-2"], "只出 pending/attempted 且本席本 ws（acked/dropped/prepared/他席/他 ws 一律不出）");

    // workspace_key 归一一致性：反斜杠/大小写两种拼写必须同判（否则同一 ws 判成两个）
    const alt = mirror.outboxPendingOf(ws, "B", key.replace(/\//g, "\\").toUpperCase());
    assert.deepEqual(alt.taskIds, a, "workspace_key 归一：反斜杠+大写形态必须同判");

    // 坏行容错也须同向：两实现都必须跳过坏行而非整表崩
    fs.writeFileSync(f, rows.slice(0, 1).map((r) => JSON.stringify(r)).join("\n") + "\n{ 坏行\n", "utf8");
    assert.deepEqual(server.outboxPendingFor(ws, "B", key).taskIds, ["t-1"]);
    assert.deepEqual(mirror.outboxPendingOf(ws, "B", key).taskIds, ["t-1"]);
    assert.ok(server.outboxPendingFor(ws, "B", key).problems.length > 0, "server 侧上报坏行");
    assert.ok(mirror.outboxPendingOf(ws, "B", key).problems.length > 0, "镜像侧同样上报坏行（不静默）");
  } finally {
    cleanupAccEnv(env);
  }
});

test("acc-73①-b 三段式顺序锚：prepared 记录必须先于 task.created 事件落盘（崩点安全的前提）", () => {
  const env = env0();
  try {
    const ws = env.ws("ws1");
    const f = outboxPath(ws);
    const ledgerFile = path.join(ws, ".agent-bus", "events.jsonl");
    // 派单前两边都不存在
    assert.equal(fs.existsSync(f), false, "派单前 outbox 不存在");
    delegated(env);
    const obText = fs.readFileSync(f, "utf8").trim().split("\n").map((l) => JSON.parse(l));
    const states = obText.map((r) => r.state);
    // 顺序判据：日志里 prepared 必须出现在 pending **之前**（不是「最终有 pending」就行）
    const firstPrepared = states.indexOf("prepared");
    const firstPending = states.indexOf("pending");
    assert.ok(firstPrepared >= 0, `派单过程中必须落过 prepared（实得状态序 ${JSON.stringify(states)}）——只写 pending 就没有崩溃安全窗口`);
    assert.ok(firstPending > firstPrepared, `prepared 必须先于 pending 追加（实得 ${JSON.stringify(states)}）——顺序反了＝先发事件后记意图，崩在中间就丢投递`);
    // 台账侧：task.created 也在（三段式第 2 段的判据来源）
    assert.ok(fs.readFileSync(ledgerFile, "utf8").includes('"task.created"'), "task.created 已落台账");
  } finally {
    cleanupAccEnv(env);
  }
});


// ═══════════════════════════════════════════════════════════════════════════════════════════════
// t-0469（2026-12-08 实弹 P1）：**回填把僵尸单当待投**
//
// 病灶实锚：wake-outbox.jsonl 257 条里 160 条 pending，其中 156 条指向已终态任务（t-0072 起的
// 全史定向单）。启动对账只问「台账有没有这张单的 task.created」，不问「这单是不是早完了」，
// 于是把整个项目史回填成待投 —— 值守器逐条投递，mimo 被反复拉起（t-0389~0395 在 27min 退避
// 循环里），codex t-0273 已见 attempts=1。
//
// 三面修法各自一组锚：
//   ⑩ 回填面终态对账（⑩-a 终态不回填／⑩-b 回填窗／⑩-c 既有条目指向终态→就地结清）
//   ⑪ 投前终态判据（judgeSeat：outbox 说有、台账说完了 → 不投）
//   ⑫ 运行期僵尸清洗（sweepOutboxTerminal：ack 漏点每轮自愈）
// ═══════════════════════════════════════════════════════════════════════════════════════════════

const NOW = 2_000_000_000_000; // 基准"现在"（测试固定值，不取 Date.now——判据必须可控可复现）

/** 造一张台账事实。ageMs＝"多久以前创建"（正数＝past，方向别搞反：越大越老）。 */
function fact(status: string, ageMs = 0, targetAgent = "B", createdSeq = 1): LedgerFactOf {
  return { status, targetAgent, createdSeq, createdMs: NOW - ageMs };
}

test("acc-73⑩-a 回填面终态对账：11 月全史终态单绝不回填 pending（t-0469 病灶本体——此前 156 条僵尸就是这条路）", () => {
  const env = env0();
  try {
    const ws = env.ws("ws1");
    const key = keyOf(env, ws);
    // 台账事实：一张活单 + 四种终态单（全是"历史订单"，created 在回填窗内所以不会被窗挡掉，
    // 只能用终态判据拦——这样断言才只咬终态闸，不与回填窗混淆）
    const facts = new Map<string, LedgerFactOf>([
      ["t-live", fact("ready", 9 * 3600_000)],
      ["t-done", fact("completed", 9 * 3600_000)],
      ["t-fail", fact("failed", 9 * 3600_000)],
      ["t-canc", fact("cancelled", 9 * 3600_000)],
      ["t-exp", fact("expired", 9 * 3600_000)],
    ]);
    const r = reconcileOutbox(ws, key, facts, new Date(NOW).toISOString(), NOW);
    // 只有活单被回填
    assert.deepEqual(r.rebuilt, ["t-live"], `★终态单必须绝不回填（实得 rebuilt=${JSON.stringify(r.rebuilt)}）`);
    assert.deepEqual(r.ackedTerminal.sort(), ["t-canc", "t-done", "t-exp", "t-fail"], "四条终态单被识别并结清");
    // 盘上核对：绝不出现指向终态单的 pending 行
    const disk = fs.readFileSync(outboxPath(ws), "utf8").trim().split("\n").map((l) => JSON.parse(l));
    assert.equal(disk.length, 1, "只写一条 pending（活单）");
    assert.equal(disk[0].task_id, "t-live");
    assert.equal(disk[0].state, "pending");
    // 全表复核：没有任何终态单进过投递面
    assert.deepEqual(outboxPendingFor(ws, "B", key).taskIds, ["t-live"], "投递面上只有活单");
  } finally {
    cleanupAccEnv(env);
  }
});

test("acc-73⑩-b 回填窗：活但 created 早于 48h → 不回填（启动时不复活历史投递；归池/催办面）", () => {
  const env = env0();
  try {
    const ws = env.ws("ws1");
    const key = keyOf(env, ws);
    const facts = new Map<string, LedgerFactOf>([
      ["t-fresh", fact("ready", 1 * 3600_000)],                        // 1h 前：窗内
      ["t-edge-in", fact("ready", BACKFILL_WINDOW_MS - 3600_000)],     // 窗内边界侧
      ["t-edge-out", fact("ready", BACKFILL_WINDOW_MS + 3600_000)],    // 窗外边界侧
      ["t-ancient", fact("ready", 60 * 24 * 3600_000)],                // 两个多月前（t-0072 型）
    ]);
    const r = reconcileOutbox(ws, key, facts, new Date(NOW).toISOString(), NOW);
    assert.deepEqual(r.rebuilt.sort(), ["t-edge-in", "t-fresh"], "★只回填窗内活单");
    assert.deepEqual(r.skippedStale.sort(), ["t-ancient", "t-edge-out"], "窗外活单归入 skippedStale（审计可查，不进投递面）");
    assert.deepEqual(outboxPendingFor(ws, "B", key).taskIds.sort(), ["t-edge-in", "t-fresh"], "投递面只有窗内单");
    // 窗常量本身：48h
    assert.equal(BACKFILL_WINDOW_MS, 48 * 3600_000, "回填窗＝48h（崩溃恢复只需近窗，不需全史）");
  } finally {
    cleanupAccEnv(env);
  }
});

test("acc-73⑩-c 既有 pending 条目指向终态任务 → 启动对账就地结清（不再投；僵尸清洗的启动面）", () => {
  const env = env0();
  try {
    const ws = env.ws("ws1");
    const key = keyOf(env, ws);
    // 模拟 t-0469 现场：outbox 里已经躺着一条指向终态单的 pending（旧版回填遗留）
    const did = deliveryIdOf("t-old", "B");
    appendOutbox(ws, { delivery_id: did, task_id: "t-old", target_agent: "B", workspace_key: key, created_seq: 7, state: "pending", attempts: 0, next_retry_at: null, ts: "x" });
    assert.deepEqual(outboxPendingFor(ws, "B", key).taskIds, ["t-old"], "前置：终态单还挂在投递面上（病灶态）");
    const facts = new Map<string, LedgerFactOf>([["t-old", fact("completed", 5 * 3600_000)]]);
    const r = reconcileOutbox(ws, key, facts, new Date(NOW).toISOString(), NOW);
    assert.deepEqual(r.ackedTerminal, ["t-old"], "对账认出击终态单");
    // 盘上折叠态必须是 acked
    const disk = fs.readFileSync(outboxPath(ws), "utf8").trim().split("\n").map((l) => JSON.parse(l));
    assert.equal(disk[disk.length - 1].state, "acked", "★就地结清落盘");
    assert.equal(disk[disk.length - 1].delivery_id, did, "同 delivery（id 稳定，不产生第二条）");
    assert.deepEqual(outboxPendingFor(ws, "B", key).taskIds, [], "★结清后投递面清空（僵尸不再被投）");
  } finally {
    cleanupAccEnv(env);
  }
});

test("acc-73⑩-d 回填窗判据护栏：nowMs 缺省必须抛（NaN 比较会让窗静默失效而测试仍绿——本单病灶的同型）", () => {
  const env = env0();
  try {
    const ws = env.ws("ws1");
    const key = keyOf(env, ws);
    assert.throws(
      () => reconcileOutbox(ws, key, new Map(), new Date(NOW).toISOString(), undefined as unknown as number),
      /nowMs 必须是有限数值/,
      "nowMs 缺省必须显式抛错，不许静默降级（窗失效＝僵尸回填复发）",
    );
    assert.throws(
      () => sweepOutboxTerminal(ws, new Map(), new Date(NOW).toISOString(), NaN),
      /nowMs 必须是有限数值/,
    );
  } finally {
    cleanupAccEnv(env);
  }
});

test("acc-73⑪ 投前终态判据（judgeSeat）：outbox 说有、台账说已终态 → 不投（mimo 反复被拉起的那个洞）", async () => {
  const { judgeSeat } = await import("../../tools/lib/wake-core.mjs");
  const env = env0();
  try {
    const ws = env.ws("ws1");
    const busDir = path.join(ws, ".agent-bus");
    const cursorPath = path.join(env.home, "probe-cursor-11.json");
    // 台账尾部全是无关事件——关键点是**没有任何该单的 claimed/terminal 行**（已滑出尾窗），
    // 于是 settled 对它恒为假。这正是僵尸单能一路通过四层防重的原因。
    const ledger = path.join(busDir, "events.jsonl");
    fs.appendFileSync(ledger, JSON.stringify({ event_id: "e-x", seq: 990001, ts: new Date(env.now()).toISOString(), agent_id: "A", workspace_root: ws, kind: "bus.started", payload: {}, schema_version: 1 }) + "\n", "utf8");
    fs.writeFileSync(cursorPath, JSON.stringify({ seq: 990000, pendingWakeSeq: null, pendingTasks: [] }), "utf8");
    const tail = { rows: [{ seq: 990001, kind: "bus.started", agent_id: "A" }], max: 990001 };
    const roster = new Set(["A", "B", "system"]);
    // 台账事实：两张单都已终态
    const taskStatusOf = new Map([["t-zombie1", "completed"], ["t-zombie2", "expired"]]);
    const r = judgeSeat({
      busDir, ws, agent: "B", cursorPath, principalCursor: 0, dry: true, tail, roster,
      presenceMs: NaN, nowMs: Date.now(),
      outboxTasks: ["t-zombie1", "t-zombie2"], outboxProblems: [], taskStatusOf,
    });
    // dry 模式下无命中→idle；有命中→dry。无论哪条，僵尸单都不许出现在待投面。
    const line = String(r.line ?? "");
    assert.equal(line.includes("t-zombie1"), false, `★已终态单不得出现在待投面（实得：${line.slice(0, 200)}）`);
    assert.equal(line.includes("t-zombie2"), false, "★同上");
    // 对照：同一路径下**活单**必须照投（否则闸过宽＝丢单）
    const r2 = judgeSeat({
      busDir, ws, agent: "B", cursorPath, principalCursor: 0, dry: true, tail, roster,
      presenceMs: NaN, nowMs: Date.now(),
      outboxTasks: ["t-live-one"], outboxProblems: [], taskStatusOf: new Map([["t-live-one", "ready"]]),
    });
    assert.equal(String(r2.line ?? "").includes("t-live-one"), true, "★活单必须照投（闸不能把真单也拦掉——宁重投不丢单）");
  } finally {
    cleanupAccEnv(env);
  }
});

test("acc-73⑪-b 投前终态判据降级面：state.json 读不到 → 空表 → 退回只靠 outbox（宁重投不丢单）", async () => {
  const { loadTaskStatusOf, isTerminalStatus } = await import("../../tools/lib/wake-outbox.mjs");
  const env = env0();
  try {
    const ws = env.ws("ws1");
    // 不存在的 busDir：必须返回空表而非抛错（读失败不能变成投递面单点故障）
    const m = loadTaskStatusOf(path.join(ws, "no-such-dir"));
    assert.equal(m.size, 0, "读不到 state.json → 空表降级（不抛）");
    // 坏 JSON 同样降级
    const bad = path.join(env.home, "bad-busdir");
    fs.mkdirSync(bad, { recursive: true });
    fs.writeFileSync(path.join(bad, "state.json"), "{ 坏 json", "utf8");
    assert.equal(loadTaskStatusOf(bad).size, 0, "坏 state.json → 空表降级");
    // 判据表与 server 侧同口径
    for (const s of ["completed", "failed", "cancelled", "expired"]) assert.equal(isTerminalStatus(s), true, `${s} 是终态`);
    for (const s of ["ready", "claimed", "working", "blocked"]) assert.equal(isTerminalStatus(s), false, `${s} 非终态`);
    assert.deepEqual([...TERMINAL_TASK_STATUS].sort(), ["cancelled", "completed", "expired", "failed"], "终态集＝四态（与 server TERMINAL_TASK_STATUS 同口径）");
  } finally {
    cleanupAccEnv(env);
  }
});

test("acc-73⑪-c 投前终态闸第二条路：**游标 pendingTasks** 里的历史终态单也必须剔除（实弹唯一仍在漏的那条）", async () => {
  const { judgeSeat, pruneTerminalTasks } = await import("../../tools/lib/wake-core.mjs");
  const env = env0();
  try {
    const ws = env.ws("ws1");
    const busDir = path.join(ws, ".agent-bus");
    const cursorPath = path.join(env.home, "probe-cursor-11c.json");
    const tail = { rows: [{ seq: 990001, kind: "bus.started", agent_id: "A" }], max: 990001 };
    const roster = new Set(["A", "B", "system"]);
    // 实弹现场复刻：游标里挂着一串历史单（seq 恒定 3539、tasks=t-0072…），台账说它们早终态了
    fs.writeFileSync(cursorPath, JSON.stringify({
      seq: 990000, pendingWakeSeq: 990000,
      pendingTasks: ["t-0072", "t-0273", "t-0389", "t-0395"],
      pendingReplayCount: 3,
    }), "utf8");
    const taskStatusOf = new Map([["t-0072", "expired"], ["t-0273", "expired"], ["t-0389", "failed"], ["t-0395", "failed"]]);
    const r = judgeSeat({
      busDir, ws, agent: "B", cursorPath, principalCursor: 0, dry: true, tail, roster,
      presenceMs: NaN, nowMs: Date.now(), taskStatusOf,
    });
    // ★核心：游标里的历史终态单不得再出现在待投面（这是 seq=3539 恒定的那个源）
    const line = String(r.line ?? "");
    for (const tid of ["t-0072", "t-0273", "t-0389", "t-0395"]) {
      assert.equal(line.includes(tid), false, `★游标 pendingTasks 里的终态单 ${tid} 不得投（实得：${line.slice(0, 200)}）`);
    }
    assert.deepEqual((r.terminalDropped ?? []).sort(), ["t-0072", "t-0273", "t-0389", "t-0395"], "四条都被终态闸记进 terminalDropped（可观测）");
    // 纯函数面直接锚（拆掉 prune 即红）
    const pr = pruneTerminalTasks(["t-live", "t-dead"], new Map([["t-live", "ready"], ["t-dead", "completed"]]));
    assert.deepEqual(pr.kept, ["t-live"], "活单保留");
    assert.deepEqual(pr.dropped, ["t-dead"], "终态剔除");
    // ★降级面：无台账信息时不得剔任何单（宁重投不丢单）
    assert.deepEqual(pruneTerminalTasks(["t-a", "t-b"], new Map()).kept, ["t-a", "t-b"], "无台账信息＝全保留（不因读失败漏投）");
  } finally {
    cleanupAccEnv(env);
  }
});

test("acc-73⑫ 运行期僵尸清洗：sweepOutboxTerminal 把指向终态任务的未结清投递就地结清（ack 漏点自愈）", () => {
  const env = env0();
  try {
    const ws = env.ws("ws1");
    const key = keyOf(env, ws);
    // 三条挂着的：两条指向终态（ack 漏点）、一条活单（必须留着）、一条 prepared（不在扫描职责内）
    const mk = (id: string, task: string, state: "pending" | "attempted" | "prepared") =>
      appendOutbox(ws, { delivery_id: id, task_id: task, target_agent: "B", workspace_key: key, created_seq: 1, state, attempts: 0, next_retry_at: null, ts: "x" });
    mk("d-z1", "t-z1", "pending");
    mk("d-z2", "t-z2", "attempted");
    mk("d-live", "t-live", "pending");
    mk("d-prep", "t-prep", "prepared");
    const tasksById = new Map<string, { status: string }>([
      ["t-z1", { status: "completed" }],
      ["t-z2", { status: "cancelled" }],
      ["t-live", { status: "ready" }],
      ["t-prep", { status: "ready" }],
    ]);
    assert.deepEqual(outboxPendingFor(ws, "B", key).taskIds.sort(), ["t-live", "t-z1", "t-z2"], "前置：三条未结清（含两条僵尸）");
    const sw = sweepOutboxTerminal(ws, tasksById, new Date(NOW).toISOString(), NOW);
    assert.deepEqual(sw.acked.sort(), ["d-z1", "d-z2"], "★只结清指向终态的那两条");
    assert.deepEqual(outboxPendingFor(ws, "B", key).taskIds, ["t-live"], "★活单保留（不清白单）；prepared 不在运行期职责内（交启动对账）");
    // 幂等：再扫一遍零动作
    assert.deepEqual(sweepOutboxTerminal(ws, tasksById, new Date(NOW).toISOString(), NOW).acked, [], "已结清后再扫零动作（幂等）");
  } finally {
    cleanupAccEnv(env);
  }
});

test("acc-73⑬ 三面同源：回填／投前／清洗三处判据都走同一终态集（拆掉任一处即红）", () => {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const serverSrc = fs.readFileSync(path.join(here, "..", "..", "server", "src", "bus", "wake-outbox.ts"), "utf8");
  const coreSrc = fs.readFileSync(path.join(here, "..", "..", "tools", "lib", "wake-core.mjs"), "utf8");
  const mirrorSrc = fs.readFileSync(path.join(here, "..", "..", "tools", "lib", "wake-outbox.mjs"), "utf8");
  // ① server 侧唯一终态集定义 + 对账走 dispositionOf
  assert.match(serverSrc, /export const TERMINAL_TASK_STATUS: ReadonlySet<string> = new Set\(\["completed", "failed", "cancelled", "expired"\]\)/, "server 终态集单源");
  assert.match(serverSrc, /export function dispositionOf\(/, "唯一处置判据函数在源（对账与 sweep 共用）");
  assert.match(serverSrc, /if \(TERMINAL_TASK_STATUS\.has\(fact\.status\)\) return "ack_terminal"/, "★终态总闸在 dispositionOf 内");
  // ② 镜像侧同口径终态集（两实现必须同判）
  assert.match(mirrorSrc, /export const TERMINAL_TASK_STATUS = new Set\(\["completed", "failed", "cancelled", "expired"\]\)/, "镜像终态集同口径");
  // ③ 值守器投前闸真在 judgeSeat 里（不是只在注释里）
  assert.match(coreSrc, /terminalDropped\.push\(tid\)/, "★投前终态闸真在 judgeSeat 投递面（拆掉即僵尸复活）");
  assert.match(coreSrc, /taskStatusOf\.size > 0 && TERMINAL_TASK_STATUS\.has\(taskStatusOf\.get\(tid\)\)/, "投前闸判据同源");
});
