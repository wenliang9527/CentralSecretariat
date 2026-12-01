// acc-39.event-id-decouple.test.ts — A10 治本批（2026-11-23，t-0173 考据 4.1/4.2，常政裁「两件都排」）：
// ① event_id 解耦 seq——`e${seq}-<8位随机尾>`：GlobalSeq 回退窗口内 seq 复用不再撞车（考据实锚：
//    e1133 双行 → replay 去重吞掉后到的 task.completed → 内存永无终态 → A10 二次回收 t-0168）；
// ② 事件 seq 抬底素材扩段——maxSeqSeen 只含活跃段（且被去重）＝回退被 persist 固化的结构性成因，
//    封段/归档行高水位并入后恢复取真实水位。
import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { setupAccEnv, cleanupAccEnv, T0, type AccEnv } from "./helpers.js";
import { SCHEMA_VERSION } from "../../server/src/store.js";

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
    emit(ctx: { root: string }, partial: { kind: "bus.started"; agent_id: string }): { event_id: string; seq: number };
  };
  seq: { value: number; persist(): void };
  ws: Map<string, { tasks: Map<string, unknown> }>;
}

test("acc-39①：event_id 解耦 seq——回退窗口内 seq 复用不再撞车（t-0168 e1133 双行吞行根因收口）", () => {
  const ix = (env.rt as unknown as EmitProbe).__internals;
  const key = env.ws("ws1").replaceAll("\\", "/").toLowerCase();
  const ctx = ix.registerWorkspace(key, env.ws("ws1"));
  const e1 = ix.emit(ctx, { kind: "bus.started", agent_id: "system" });
  // 回退定格：直改内存计数器（restart 风暴窗口读回旧值的等价态——考据 §2.2 物理序实锤）
  (env.rt as unknown as EmitProbe).seq.value = e1.seq - 1;
  const e2 = ix.emit(ctx, { kind: "bus.started", agent_id: "system" });
  assert.equal(e2.seq, e1.seq, "前置：seq 已复用（回退定格成功）");
  assert.notEqual(
    e2.event_id,
    e1.event_id,
    "治本①：seq 复用 event_id 必不同（旧码 e${seq}＝同 id 双行，replay 去重吞掉后到行——t-0168 根因）",
  );
});

test("acc-39②：事件 seq 抬底素材扩封段——高水位行只在封段时恢复不回退（回退固化成因收口）", () => {
  const A = env.principal("A");
  const B = env.principal("B");
  const cA = env.rt.opCheckin(A, { seat: "中书", session_id: "sess-a-sealed" });
  env.rt.opDelegate(A, { to: "B", intent: "封段高水位素材", workspace_root: env.ws("ws1"), as_tag: cA.tag, review_tier: "L0-self" });
  // 活跃段整体搬进已封段（轮转封段等价态：封段是明文 events-N.jsonl，replay 不读、raw 扫描读）
  const busDir = path.join(env.ws("ws1"), ".agent-bus");
  const raw = fs.readFileSync(path.join(busDir, "events.jsonl"), "utf8");
  fs.writeFileSync(path.join(busDir, "events-1.jsonl"), raw);
  fs.writeFileSync(path.join(busDir, "events.jsonl"), "");
  const maxSeq = Math.max(...[...raw.matchAll(/"seq":(\d+)/g)].map((m) => Number(m[1])));
  assert.ok(maxSeq > 0, "前置：封段行有 seq 高水位");
  // 快照零认知＋清 dirty 后手推回退盘面（38②/38③ 同款遮蔽陷阱防御）
  const wsKey = env.ws("ws1").replaceAll("\\", "/").toLowerCase();
  (env.rt as unknown as EmitProbe).ws.get(wsKey)!.tasks.clear();
  (env.rt as unknown as EmitProbe).seq.persist();
  fs.writeFileSync(path.join(env.home, "seq.json"), JSON.stringify({ seq: 2, task_counter: 2, schema_version: SCHEMA_VERSION }), "utf8");
  env.restart(); // load()：活跃段空、快照零认知——seq 抬底唯一来源＝封段 raw 高水位
  const ix = (env.rt as unknown as EmitProbe).__internals;
  const ctx = ix.registerWorkspace(wsKey, env.ws("ws1"));
  const ev = ix.emit(ctx, { kind: "bus.started", agent_id: "system" });
  assert.ok(
    ev.seq > maxSeq,
    `恢复后新事件 seq=${ev.seq} 必须越过封段高水位 ${maxSeq}（旧码 advanceTo 只看活跃段→回退被 persist 固化——t-0168 成因）`,
  );
});
