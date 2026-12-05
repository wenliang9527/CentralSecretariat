// acc-48.next-task-skill.test.ts — orca A/B 吸收小件（2026-11-26 御裁「按推荐办」，判读卷 t-0294/t-0299）：
// ①complete 返回体 next_task 回传（orca A 小件甲——spawnChainLink 返回值不再丢弃，完成方得知
//   总线代建/幂等命中的接续单；键缺席＝非链单/链终，反向锚防误带）；
// ②bus_status skill 块按版本下发（orca B SKILL stub 化甲案——条款正文每 agent 每版本一次，
//   同版本轮键整体缺席；模板缺失＝永远缺席，读方零感知）。
// 基建纪律同 acc-44：seed 直改内存态；隔离 home＋临时工作区。
import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { setupAccEnv, cleanupAccEnv, T0, type AccEnv } from "./helpers.js";
import { createRuntime } from "../../server/src/bus.js";
import type { Task } from "../../server/src/store.js";

let env: AccEnv;
let A: ReturnType<AccEnv["principal"]>;
let B: ReturnType<AccEnv["principal"]>;
let C: ReturnType<AccEnv["principal"]>;

beforeEach(() => {
  env = setupAccEnv([
    { id: "A", ide: "zcode", token: "tok-A" },
    { id: "B", ide: "dsh", token: "tok-B" },
    { id: "C", ide: "kimi", token: "tok-C" },
  ]);
  env.rt.principals.issued = [
    { ide: "zcode", name: "bus-zcode", token: "tok-A", agent_id: "A", at: new Date(T0).toISOString() },
    { ide: "dsh", name: "bus-dsh", token: "tok-B", agent_id: "B", at: new Date(T0).toISOString() },
    { ide: "kimi", name: "bus-kimi", token: "tok-C", agent_id: "C", at: new Date(T0).toISOString() },
  ];
  env.rt.savePrincipals();
  fs.writeFileSync(
    path.join(env.home, "seats.json"),
    JSON.stringify({
      schema_version: 1,
      seats: [
        { seat: "参议", seal: "bus-zcode", duty: ["sort"], review: "L1-lead", resident: true },
        { seat: "中书", seal: "bus-dsh", duty: ["entry", "draft"], review: "none", resident: true },
        { seat: "访客", seal: "bus-kimi", duty: ["sort"], review: "none", resident: true },
      ],
      vacated: [],
    }),
    "utf8",
  );
  A = env.principal("A");
  B = env.principal("B");
  C = env.principal("C");
  env.rt.join(A, env.ws("ws1"));
  env.rt.join(B, env.ws("ws1"));
  env.rt.join(C, env.ws("ws1"));
});

afterEach(() => cleanupAccEnv(env));

const WS = (): string => env.ws("ws1");
function ctxOf() {
  const key = WS().replaceAll("\\", "/").toLowerCase();
  return env.rt.ws.get(key)!;
}
function allTasks(): Task[] {
  return [...ctxOf().tasks.values()];
}
function receipt(name: string): string {
  const f = path.join(WS(), name);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, "回执正文", "utf8");
  return f;
}
function dutyBoth(): { tagA: string } {
  const tagA = env.rt.opCheckin(A, { seat: "参议", session_id: "session-AAAA-0001" }).tag;
  env.rt.opCheckin(B, { seat: "中书", session_id: "session-BBBB-0002" }).tag;
  return { tagA };
}
function openChain() {
  const { tagA } = dutyBoth();
  return env.rt
    .opDelegate(A, {
      to: "B",
      intent: "首单：写实现",
      workspace_root: WS(),
      as_tag: tagA,
      auto_next: true,
      reviewer: { to: "C", tier: "L1-lead" },
    }).task_id;
}

// ══════════════════════════════════════════════════════════════════════════
// ① orca A 小件甲：next_task 回传
// ══════════════════════════════════════════════════════════════════════════
test("acc-48①：链内 complete 带 next——返回体 next_task 与台账接续单一致（task_id/kind/to）", () => {
  const first = openChain();
  env.rt.opClaim(B, { task_id: first, workspace_root: WS() });
  const res = env.rt.opComplete(B, { task_id: first, workspace_root: WS(), result_ref: receipt("r48a.md"), summary: "完成", next: { kind: "review" } });
  const rev = allTasks().find((t) => t.chain_via?.from === first)!;
  assert.ok(rev, "接续单已建");
  assert.deepEqual(
    res.next_task,
    { task_id: rev.task_id, kind: "review", to: "C" },
    "返回体 next_task 三字段＝台账接续单真身（旧缺口：返回值被丢弃完成方不知单号）",
  );
});

test("acc-48②：非链单/链终 complete——返回体无 next_task 键（反向锚防误带）", () => {
  // ① 普通单（未开链）完成
  const { tagA } = dutyBoth();
  const plain = env.rt.opDelegate(A, { to: "B", intent: "普通单", workspace_root: WS(), as_tag: tagA }).task_id;
  env.rt.opClaim(B, { task_id: plain, workspace_root: WS() });
  const res1 = env.rt.opComplete(B, { task_id: plain, workspace_root: WS(), result_ref: receipt("r48b.md"), summary: "完成" });
  assert.equal(res1.next_task, undefined, "非链单完成不带 next_task");
  // ② 复核 pass（链终，无接续单）
  const first = openChain();
  env.rt.opClaim(B, { task_id: first, workspace_root: WS() });
  env.rt.opComplete(B, { task_id: first, workspace_root: WS(), result_ref: receipt("r48c.md"), summary: "完成", next: { kind: "review" } });
  const rev = allTasks().find((t) => t.chain_via?.from === first)!;
  env.rt.opClaim(C, { task_id: rev.task_id, workspace_root: WS() });
  const res2 = env.rt.opComplete(C, { task_id: rev.task_id, workspace_root: WS(), result_ref: receipt("r48d.md"), verdict: "pass", summary: "准" });
  assert.equal(res2.next_task, undefined, "链终（pass）不带 next_task");
});

// ══════════════════════════════════════════════════════════════════════════
// ② orca B 甲案：skill 块按版本下发
// ══════════════════════════════════════════════════════════════════════════
const SKILL_BODY = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "server", "templates", "skill-body.md");
const SKILL_BRIEF = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "server", "templates", "skill-brief.md");

test("acc-48③：bus_status skill brief/full——同版本同档位缺席；出现时形状/正文特征齐全", () => {
  const raw = fs.readFileSync(SKILL_BODY, "utf8");
  const brief = fs.readFileSync(SKILL_BRIEF, "utf8");
  const m = raw.match(/skill-body-v(\d+\.\d+\.\d+)/);
  assert.ok(m, "模板首行带版本标记（版本真源）");
  assert.match(raw, /bus_lease_table/, "full 正文含工具表特征串");
  assert.match(brief, /bus_lease_table/, "brief 正文含工具表特征串");

  const s1 = env.rt.opStatus(A, { workspace_root: WS() });
  if (s1.skill !== undefined) {
    assert.equal(s1.skill.version, m[1], "brief 版本同源");
    assert.match(s1.skill.body, /快速条款/, "默认下发 brief");
  }
  assert.equal(env.rt.opStatus(A, { workspace_root: WS() }).skill, undefined, "brief 同版本第二轮缺席");

  const f1 = env.rt.opStatus(A, { workspace_root: WS(), skill: "full" });
  if (f1.skill !== undefined) {
    assert.equal(f1.skill.version, m[1], "full 版本同源");
    assert.match(f1.skill.body, /skill-body-v/, "full body 保留版本标记");
    assert.match(f1.skill.body, /bus_lease_table/, "full body 含工具表");
  }
  assert.equal(env.rt.opStatus(A, { workspace_root: WS(), skill: "full" }).skill, undefined, "full 同版本第二轮缺席");

  const b1 = env.rt.opStatus(B, { workspace_root: WS() });
  if (b1.skill !== undefined) assert.equal(b1.skill.version, m[1], "B brief 版本同源");
  assert.equal(env.rt.opStatus(B, { workspace_root: WS() }).skill, undefined, "B brief 第二轮缺席");
});

test("acc-48④：skillSeen 持久化（<home>/skill-seen.json，2026-11-28 挂账收口）——盘上账写入＋跨 home（新进程语义）从盘恢复＋跨 home 隔离", () => {
  const m2 = (fs.readFileSync(SKILL_BODY, "utf8")).match(/skill-body-v(\d+\.\d+\.\d+)/)!;
  // 本 home 触发一次记账（A 可能已在③收过——无论带不带 skill 块，seen 账都应已落盘）
  env.rt.opStatus(A, { workspace_root: WS() });
  const seen1 = JSON.parse(fs.readFileSync(path.join(env.home, "skill-seen.json"), "utf8")) as Record<string, string>;
  assert.equal(seen1["A"], m2[1], "A 的已下发版本落盘（重启可恢复的持久证据）");
  // 换 home＝新进程语义（skillSeenCache 按 home path 隔离，path 变必然重读盘）：
  // 全新 home＝空账 → C 首调必重发（盘读方向锚：空盘恢复＝重发）
  const home2 = path.join(env.root, "home2");
  fs.mkdirSync(path.join(home2, "workspaces"), { recursive: true });
  fs.writeFileSync(path.join(home2, "principals.json"), fs.readFileSync(path.join(env.home, "principals.json"), "utf8"), "utf8");
  fs.writeFileSync(path.join(home2, "config.json"), JSON.stringify({ schema_version: 1, port: 17341, as_tag_infer: false }), "utf8");
  const rt2 = createRuntime({ home: home2, now: () => Date.now() });
  const pc2 = rt2.findPrincipal("tok-C");
  assert.ok(pc2, "home2 从盘恢复 principals");
  const s2 = rt2.opStatus(pc2, { workspace_root: WS() });
  assert.ok(s2.skill !== undefined, "全新 home（新进程语义）C 首调重发——空盘读得对");
  assert.equal(s2.skill.version, m2[1], "重发版本同源");
  assert.equal(rt2.opStatus(pc2, { workspace_root: WS() }).skill, undefined, "同 home 第二轮不重发");
  const seen2 = JSON.parse(fs.readFileSync(path.join(home2, "skill-seen.json"), "utf8")) as Record<string, string>;
  assert.equal(seen2["C"], m2[1], "home2 独立落盘（跨 home 隔离——home1 的 A 账不串）");
  // P2-2 补锚（t-0337）：「重启后不重发」的盘恢复语义——home3 预置 skill-seen.json＝{C: 版本}
  // （模拟「重启前收过」），新 path 必然绕过模块缓存重读盘：真码不重发；删读盘的变异在此变红
  // （「空盘重发」与「根本不读盘」在空盘上等价，故盘恢复必须用预置账验证）
  const home3 = path.join(env.root, "home3");
  fs.mkdirSync(path.join(home3, "workspaces"), { recursive: true });
  fs.writeFileSync(path.join(home3, "principals.json"), fs.readFileSync(path.join(env.home, "principals.json"), "utf8"), "utf8");
  fs.writeFileSync(path.join(home3, "config.json"), JSON.stringify({ schema_version: 1, port: 17341, as_tag_infer: false }), "utf8");
  fs.writeFileSync(path.join(home3, "skill-seen.json"), JSON.stringify({ C: m2[1] }), "utf8");
  const rt3 = createRuntime({ home: home3, now: () => Date.now() });
  const pc3 = rt3.findPrincipal("tok-C");
  assert.ok(pc3, "home3 从盘恢复 principals");
  assert.equal(rt3.opStatus(pc3, { workspace_root: WS() }).skill, undefined, "预置盘账＝重启后不重发（持久化的全部意义——t-0337 P2-2 补锚）");
});
