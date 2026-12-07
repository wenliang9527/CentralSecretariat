// acc-38.global-seq-persist.test.ts — GlobalSeq persist 时点收紧（2026-11-23，t-0169 双号撞车实锚）：
// ① 任务号分配即落盘——nextTaskId() 冷路径同步 persist（旧码只置 dirty 等快照节奏，硬杀/restart
//    风暴窗口 seq.json 回退 → 跨工作区双号 t-0169）；② 恢复期任务号同口径抬底——
//    advanceTaskCounter 按快照任务键 ∪ 全流 task.created 集合取 max 抬回（旧码 advanceTo 只抬事件
//    seq，task 号从不抬，seq.json 一旦回退/丢失即永久缺口）。
import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { setupAccEnv, cleanupAccEnv, T0, type AccEnv } from "./helpers.js";
import { GlobalSeq, SCHEMA_VERSION, archiveNameOf, isArchiveName } from "../../server/src/store.js";

let env: AccEnv;

function seqFile(): string {
  return path.join(env.home, "seq.json");
}
function diskCounter(): number {
  const raw = JSON.parse(fs.readFileSync(seqFile(), "utf8")) as { task_counter?: number };
  return raw.task_counter ?? -1;
}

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

test("acc-38①：nextTaskId 分配即落盘且连发逐次落盘——真实 restart 后不重发旧号（t-0169 双号撞车收口）", () => {
  const seq = (env.rt as unknown as { seq: GlobalSeq }).seq;
  const id1 = seq.nextTaskId();
  assert.equal(diskCounter(), Number(id1.slice(2)), "首次分配 seq.json 立即可见");
  // 连发锚（L1 t-0175 P1：taskCounter+1 曾不置 dirty——persist 被短路，「分配即落盘」只在首次
  // 侥幸成立；opDelegate 的 while 跳号正是连续分配形态）
  const id1b = seq.nextTaskId();
  assert.equal(diskCounter(), Number(id1b.slice(2)), "连续分配逐次落盘（检单 P1 锚：第 2 个起不落盘即红）");
  // 真实 restart（L1 t-0175 P2：new GlobalSeq(file) 冒充 restart 测不到 load() 恢复链——
  // advanceTaskCounter 退化时此锚必须咬得住）：走 createRuntime.load() 全链
  env.restart();
  const seq2 = (env.rt as unknown as { seq: GlobalSeq }).seq;
  const id2 = seq2.nextTaskId();
  assert.ok(
    Number(id2.slice(2)) > Number(id1b.slice(2)),
    `重启后分配 ${id2} 必须严格大于 ${id1b}（跨工作区双号防线）`,
  );
});

test("acc-38②：恢复期任务号同口径抬底——seq.json 回退后 restart 自愈，杜绝历史缺口", () => {
  const A = env.principal("A");
  const B = env.principal("B");
  const cA = env.rt.opCheckin(A, { seat: "中书", session_id: "sess-a" });
  const d = env.rt.opDelegate(A, { to: "B", intent: "抬底素材任务", workspace_root: env.ws("ws1"), as_tag: cA.tag, review_tier: "L0-self" });
  assert.equal(d.task_id, "t-0001");
  // 清 dirty 再手推盘面（遮蔽陷阱）：opDelegate 的 emit 在 nextTaskId 的 persist **之后**发生，
  // dirty 又被置真——若不清，restart() 首步 rt.close() 会用旧内存 counter 复写盘面，把手推的
  // 回退态盖掉，抬底断言假绿（MUT-B 首跑不红即此因）
  (env.rt as unknown as { seq: GlobalSeq }).seq.persist();
  // 手推事故盘面（t-0169 定格）：task_counter 回退到 0——restart 风暴窗口持久化缺口的等价盘态
  fs.writeFileSync(seqFile(), JSON.stringify({ seq: 1, task_counter: 0, schema_version: SCHEMA_VERSION }), "utf8");
  env.restart(); // load()：重放恢复 t-0001 → 快照键∪createdIds 取 max=1 → advanceTaskCounter 抬回＋persist
  assert.equal(diskCounter(), 1, "restart 后 task_counter 自愈到已知最大任务号（旧码 advanceTo 只抬事件 seq）");
  // 抬底后继续分配：从抬回的地板之上走，不再重发旧号
  const d2 = env.rt.opDelegate(A, { to: "B", intent: "抬底后续派", workspace_root: env.ws("ws1"), as_tag: cA.tag, review_tier: "L0-self" });
  assert.equal(d2.task_id, "t-0002", "续派从抬回地板之上分配，不重发 t-0001");
});

test("acc-38③：抬底素材含归档段——seq.json 回退＋快照丢失＋高号行已归档三重故障不重发归档号（检单 P3 锚）", () => {
  const A = env.principal("A");
  const B = env.principal("B");
  const cA = env.rt.opCheckin(A, { seat: "中书", session_id: "sess-a-arc" });
  const ids: string[] = [];
  for (let i = 0; i < 5; i++) {
    ids.push(env.rt.opDelegate(A, { to: "B", intent: `归档素材 ${i}`, workspace_root: env.ws("ws1"), as_tag: cA.tag, review_tier: "L0-self" }).task_id);
  }
  assert.equal(ids[4], "t-0005", "前置：5 单已建（t-0001..t-0005）");
  // 清 dirty 再手推盘面（acc-38② 同款遮蔽陷阱：委派的 emit 在分配 persist 之后置 dirty，
  // restart() 首步 close() 会用旧内存 counter 复写手推回退态＝归档锚假绿）
  (env.rt as unknown as { seq: GlobalSeq }).seq.persist();
  // 三重故障盘面：①活跃段整体归档（高号行移出活跃段——轮转封段＋压缩的等价态）②快照对这批
  // 任务零认知（内存任务表清空＝t-0051 硬杀窗口模拟：restart 首步 close() 落盘的快照里没有这
  // 5 单）③seq.json 手推回退到 2（restart 风暴窗口持久化缺口定格）
  const busDir = path.join(env.ws("ws1"), ".agent-bus");
  const raw = fs.readFileSync(path.join(busDir, "events.jsonl"));
  fs.mkdirSync(path.join(busDir, "archive"), { recursive: true });
  // 生产写侧 archiveOldestIfNeeded() 产 `<seg>.jsonl.gz`；不要手写 read-side 才认的旧形状。
  const archiveName = archiveNameOf(1);
  assert.equal(isArchiveName(archiveName), true, "写侧归档名必须进入抬底扫描面");
  fs.writeFileSync(path.join(busDir, "archive", archiveName), zlib.gzipSync(raw));
  fs.writeFileSync(path.join(busDir, "events.jsonl"), "");
  const wsKey = env.ws("ws1").replaceAll("\\", "/").toLowerCase();
  (env.rt as unknown as { ws: Map<string, { tasks: Map<string, unknown> }> }).ws.get(wsKey)!.tasks.clear();
  fs.writeFileSync(seqFile(), JSON.stringify({ seq: 2, task_counter: 2, schema_version: SCHEMA_VERSION }), "utf8");
  env.restart(); // load()：活跃段空、快照无——抬底素材唯一来源＝归档段 task.created（展开 gz）
  const d6 = env.rt.opDelegate(A, { to: "B", intent: "三重故障后续派", workspace_root: env.ws("ws1"), as_tag: cA.tag, review_tier: "L0-self" });
  assert.equal(
    d6.task_id,
    "t-0006",
    "归档段进抬底素材：新号必须越过归档历史最大号（检单 §五：旧码封顶活跃段→重发 t-0003 撞归档号）",
  );
});
