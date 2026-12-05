// acc-40.event-window-invariants.test.ts — M10 批（2026-11-23 外审全复查意见4/5，常政裁排产）：
// ① bus.started 不进 digest 事件窗/计数——重启风暴（每工作区一条）实测占全事件流 45%
//    （10 天 1215 条中 551 条），50 条增量窗被独占时「派单未认领」真任务事件被挤出可见面；
// ② 截断保留最新——原取最旧 N 条而 cursor 照推最新，超限的中间段事件永久不可见且不重放；
// ③ doctor 台账不变量探针——撞号（t-0169/0170/0172/0173 形态）/终局序（t-0168 先 completed
//    后 expired 形态；expired→completed 是合法自愈路不判罚）/event_id 唯一（e1133 双行形态）/
//    意图件缺失计数（首版直删 GC 旧伤 25 单存量一令可见）。
import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { setupAccEnv, cleanupAccEnv, T0, type AccEnv } from "./helpers.js";
import { probeLedgerInvariants, probeLedgers, type FullProbe } from "../../server/src/doctor.js";

let env: AccEnv;

beforeEach(() => {
  env = setupAccEnv([
    { id: "A", ide: "zcode", token: "tok-A" },
    { id: "B", ide: "claude-code", token: "tok-B" },
  ]);
  env.rt.principals.issued = [
    { ide: "zcode", name: "bus-zcode", token: "tok-A", agent_id: "A", at: new Date(T0).toISOString() },
    { ide: "claude-code", name: "bus-dsh", token: "tok-B", agent_id: "B", at: new Date(T0).toISOString() },
  ];
  env.rt.savePrincipals();
  fs.writeFileSync(
    path.join(env.home, "seats.json"),
    JSON.stringify({
      schema_version: 1,
      seats: [
        { seat: "中书", seal: "bus-zcode", duty: ["entry", "draft"], review: "none", resident: true },
        { seat: "参议", seal: "bus-dsh", duty: ["sort"], review: "L1-lead", resident: true },
      ],
      vacated: [],
    }),
    "utf8",
  );
  env.rt.join(env.principal("A"), env.ws("ws1"));
  env.rt.join(env.principal("B"), env.ws("ws1"));
});

afterEach(() => cleanupAccEnv(env));

interface EmitProbe {
  __internals: {
    registerWorkspace(key: string, root: string): { root: string };
    emit(ctx: { root: string }, partial: { kind: string; agent_id: string; task_id?: string }): { event_id: string; seq: number };
  };
}

interface StatusProbe {
  opStatus(p: unknown, args: { workspace_root: string }): {
    events: { seq: number; kind: string; task_id?: string }[];
    state_digest: { new: number; workspaces?: Record<string, { new: number }> };
    truncated?: boolean;
    cursor: number;
  };
  skFor(p: unknown, keys: string[]): { new: number; seq: number };
}

function ctxOf(ix: EmitProbe["__internals"]): { root: string } {
  const key = env.ws("ws1").replaceAll("\\", "/").toLowerCase();
  return ix.registerWorkspace(key, env.ws("ws1"));
}

test("acc-40①：bus.started 不进 digest 事件窗/计数（opStatus 事件列表＋dt.new＋sk.new 三面全裁）", () => {
  const ix = (env.rt as unknown as EmitProbe).__internals;
  const stp = env.rt as unknown as StatusProbe;
  const A = env.principal("A");
  const ctx = ctxOf(ix);
  // 先置游标：首个 opStatus 把 A.cursor 推到现势，后续 emit 全部落进增量窗
  stp.opStatus(A, { workspace_root: env.ws("ws1") });
  ix.emit(ctx, { kind: "bus.started", agent_id: "system" });
  ix.emit(ctx, { kind: "bus.started", agent_id: "system" });
  ix.emit(ctx, { kind: "task.created", agent_id: "A", task_id: "t-a" });
  ix.emit(ctx, { kind: "task.created", agent_id: "A", task_id: "t-b" });
  // sk 面先取：opStatus 会把游标推到现势（窗口消费），之后 sk.new 恒 0——先验噪声不计，再验窗
  const key = env.ws("ws1").replaceAll("\\", "/").toLowerCase();
  const sk = stp.skFor(A, [key]);
  assert.equal(sk.new, 2, "sk.new 不计 bus.started（重启噪声不当唤醒铃）");
  const st = stp.opStatus(A, { workspace_root: env.ws("ws1") });
  assert.equal(st.events.length, 2, "事件窗只余 2 条 task.created（bus.started 已裁）");
  assert.ok(st.events.every((e) => e.kind === "task.created"), `事件窗无 bus.started：${JSON.stringify(st.events.map((e) => e.kind))}`);
  assert.deepEqual(st.events.map((e) => e.task_id), ["t-a", "t-b"]);
  assert.equal(st.state_digest.new, 2, "dt.new 不计 bus.started");
  assert.equal(
    st.state_digest.workspaces?.[key]?.new,
    2,
    "workspaces.new 同口径裁 bus.started（t-0180 L1 P2：第四面漏裁＝同一 digest 口径分裂，风暴下逐工作区虚高）",
  );
});

test("acc-40②：截断保留最新——超限时最后一条必是最新事件（原取最旧 N 条＝中间段永久不可见）", () => {
  const ix = (env.rt as unknown as EmitProbe).__internals;
  const stp = env.rt as unknown as StatusProbe;
  const A = env.principal("A");
  const ctx = ctxOf(ix);
  stp.opStatus(A, { workspace_root: env.ws("ws1") }); // 游标置现势
  const N = 60; // > bootstrapRecentEvents(20) 与 incrementalLimit(50)，两窗都超限
  for (let i = 1; i <= N; i += 1) {
    ix.emit(ctx, { kind: "task.created", agent_id: "A", task_id: `t-e${i}` });
    if (i % 10 === 0) ix.emit(ctx, { kind: "bus.started", agent_id: "system" }); // 混入 6 条噪声
  }
  const st = stp.opStatus(A, { workspace_root: env.ws("ws1") });
  assert.equal(st.truncated, true, "前置：确已截断");
  const last = st.events[st.events.length - 1]!;
  assert.equal(last.task_id, "t-e60", "窗口最后一条＝最新事件（保留最新，不弃真事件）");
  assert.notEqual(st.events[0]!.task_id, "t-e1", "窗口首条不再是全局最旧（旧码病灶）");
  assert.ok(st.events.every((e) => e.kind !== "bus.started"), "截断窗内同样无 bus.started");
  // 游标＝全局 seq 高水位（被过滤的 bus.started 也占号），≥可见尾即可——保留最新的意义在
  // 可见面尾＝最新真事件、中间段无永久盲区，不在两数相等
  assert.ok(st.cursor >= last.seq, "游标不落后于可见尾");
});

// ---- ③ doctor 台账不变量探针 ----

function writeInvariantFixture(home: string, ledgerText: string): string {
  const wsRoot = path.join(home, "inv-ws");
  fs.mkdirSync(path.join(wsRoot, ".agent-bus", "events"), { recursive: true });
  fs.writeFileSync(path.join(wsRoot, ".agent-bus", "events.jsonl"), ledgerText, "utf8");
  fs.writeFileSync(
    path.join(home, "workspaces.json"),
    JSON.stringify({ workspaces: [{ key: "inv-ws", root: wsRoot.replaceAll("\\", "/") }] }),
    "utf8",
  );
  return wsRoot;
}

test("acc-40③：doctor 不变量探针——撞号/终局序乱/event_id 重复/意图件缺失四查齐发，合法自愈不判罚", () => {
  const wsRoot = writeInvariantFixture(
    env.home,
    [
      '{"event_id":"e1-aaaa","seq":1,"kind":"task.created","task_id":"t-901"}',
      '{"event_id":"e2-bbbb","seq":2,"kind":"task.created","task_id":"t-901"}', // 撞号（同号双 created）
      '{"event_id":"e3-cccc","seq":3,"kind":"task.created","task_id":"t-902"}',
      '{"event_id":"e4-dddd","seq":4,"kind":"task.completed","task_id":"t-902"}',
      '{"event_id":"e5-eeee","seq":5,"kind":"task.expired","task_id":"t-902"}', // 终局序乱（t-0168 形态）
      '{"event_id":"e6-ffff","seq":6,"kind":"task.created","task_id":"t-903"}',
      '{"event_id":"e7-abab","seq":7,"kind":"task.completed","task_id":"t-903"}',
      '{"event_id":"e7-abab","seq":8,"kind":"task.completed","task_id":"t-903"}', // event_id 重复＋终局多行
      '{"event_id":"e8-cdcd","seq":9,"kind":"task.created","task_id":"t-904","payload_ref":"events\\\\e404.json"}', // 意图件缺失
      '{"event_id":"e9-dede","seq":10,"kind":"task.created","task_id":"t-905"}',
      '{"event_id":"e10-efef","seq":11,"kind":"task.expired","task_id":"t-905"}',
      '{"event_id":"e11-fefe","seq":12,"kind":"task.completed","task_id":"t-905"}', // expired→completed＝合法自愈
    ].join("\n"),
  );
  const probe: FullProbe = probeLedgerInvariants(env.home);
  assert.equal(probe.level, "yellow", `四伤齐发应黄档登记：${JSON.stringify(probe)}`);
  assert.match(probe.detail, /撞号 1（t-901）/);
  assert.match(probe.detail, /终局序乱 2（t-902、t-903）/);
  assert.match(probe.detail, /event_id 重复 1（e7-abab）/);
  assert.match(probe.detail, /意图件缺失 1/);
  assert.ok(!probe.detail.includes("t-905"), "合法自愈路（expired→completed）不得判罚");
  void wsRoot;
});

test("acc-40③b：doctor 不变量探针——干净台账四查全零＝绿档", () => {
  const wsRoot = writeInvariantFixture(
    env.home,
    [
      '{"event_id":"e1-1111","seq":1,"kind":"task.created","task_id":"t-901","payload_ref":"events\\\\e1-1111.json"}',
      '{"event_id":"e2-2222","seq":2,"kind":"task.completed","task_id":"t-901"}',
    ].join("\n"),
  );
  fs.writeFileSync(path.join(wsRoot, ".agent-bus", "events", "e1-1111.json"), '{"intent":"ok"}', "utf8");
  const probe: FullProbe = probeLedgerInvariants(env.home);
  assert.equal(probe.level, "green", `干净台账应绿：${JSON.stringify(probe)}`);
  assert.match(probe.detail, /四不变量全过/);
});

test("acc-40③c：doctor 台账抽查——按 payload mtime 判 7 日 GC，事件 ts 新也不假红", async () => {
  const recentTs = new Date().toISOString();
  const oldMtime = Date.now() - 8 * 86_400_000;
  writeInvariantFixture(
    env.home,
    JSON.stringify({ event_id: "e-old", seq: 1, ts: recentTs, payload_mtime_ms: oldMtime, kind: "task.created", task_id: "t-old", payload_ref: "events/e-old.json" }),
  );
  const probe = await probeLedgers(env.home);
  assert.notEqual(probe.level, "red", `payload mtime 超 7 日缺失是 GC 设计态，不应恒红：${JSON.stringify(probe)}`);
});

test("acc-40③d：doctor 台账抽查——按 payload mtime 判 7 日 GC，事件 ts 旧也不假绿", async () => {
  const oldTs = new Date(Date.now() - 8 * 86_400_000).toISOString();
  const recentMtime = Date.now() - 60_000;
  writeInvariantFixture(
    env.home,
    JSON.stringify({ event_id: "e-new", seq: 1, ts: oldTs, payload_mtime_ms: recentMtime, kind: "task.created", task_id: "t-new", payload_ref: "events/e-new.json" }),
  );
  const probe = await probeLedgers(env.home);
  assert.equal(probe.level, "red", `payload mtime 新鲜的缺失必须报红：${JSON.stringify(probe)}`);
  assert.match(probe.detail, /e-new\.json/);
});

test("acc-40③e：doctor 不变量探针同样按 payload mtime 识别 GC 缺失", () => {
  const oldMtime = Date.now() - 8 * 86_400_000;
  writeInvariantFixture(
    env.home,
    JSON.stringify({ event_id: "e-old", seq: 1, ts: new Date().toISOString(), payload_mtime_ms: oldMtime, kind: "task.created", task_id: "t-old", payload_ref: "events/e-old.json" }),
  );
  const probe = probeLedgerInvariants(env.home);
  assert.equal(probe.level, "green", `GC 设计态不应计入意图件缺失：${JSON.stringify(probe)}`);
  assert.match(probe.detail, /意图件缺失 0/);
});
