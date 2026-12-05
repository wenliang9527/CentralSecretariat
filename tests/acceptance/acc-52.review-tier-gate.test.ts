// acc-52.review-tier-gate.test.ts — 复核标记↔review_tier 双向闸（2026-11-27 御批立项；
// t-0282→t-0318 二犯课机器化，lessons.md §15）：
// ①正向硬闸：intent 带 [复核:L*] 标记而缺 review_tier 字段＝建单拒（VALIDATION_ERROR，回显正确带法）
//   ——御史 t-0318 判读「复核标记写在字面、豁免通道没走对」的机器化；
// ②带字段重报＝过（L1-lead/L2-second/L0-self 三值全通）；
// ③反向软提醒：review_tier 有而 intent 无 [复核:L*] 标记＝建单不拒＋reconcile_warnings 聚合一条
//   （v4 t-0322 P2-2：与 ㉙ 合并为「复核类提醒（㉙＋检级）」一行双计数——重叠 54/165 双行 579B 治理）；
// ④无标记无字段＝不受影响（普通单回归）。
// 【边界声明·t-0322 P2-4】正向硬闸与软提醒**只查人手 bus_delegate 建单**；机器代建面（spawnChainLink）
// 只有 review_tier 继承在（⑤d），闸与提醒不在——唯一例外＝链返工单的手书自由文本经 scanText 进
// 提醒面（⑥e，t-0322 P2-1 取舍：链复核单有意跳过＝intent 机器模板恒含「复核方」样板无修复动作）。
import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { setupAccEnv, cleanupAccEnv, T0, type AccEnv } from "./helpers.js";

let env: AccEnv;
let A: ReturnType<AccEnv["principal"]>;
let B: ReturnType<AccEnv["principal"]>;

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
  A = env.principal("A");
  B = env.principal("B");
  env.rt.join(A, env.ws("ws1"));
  env.rt.join(B, env.ws("ws1"));
});

afterEach(() => cleanupAccEnv(env));

const WS = (): string => env.ws("ws1");
function receipt(name: string): string {
  const f = path.join(WS(), name);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, "回执正文", "utf8");
  return f;
}

// ══════════ ① 正向硬闸：标记有、字段无 → 拒 ══════════

test("acc-52①a：intent 带 [复核:L1] 缺 review_tier → 建单拒，回显正确带法", () => {
  assert.throws(
    () => env.rt.opDelegate(A, { to: "B", intent: "[复核:L1] 审这个方案卷", workspace_root: WS() }),
    (e: unknown) => {
      const err = e as { code?: string; message?: string; details?: { field?: string; gate?: string } };
      assert.equal(err.code, "VALIDATION_ERROR");
      assert.match(err.message ?? "", /review_tier/);
      assert.match(err.message ?? "", /L2-second/); // 回显正确带法
      assert.equal(err.details?.field, "review_tier");
      assert.equal(err.details?.gate, "review-tag-tier");
      return true;
    },
  );
});

test("acc-52①b：L1s 也命中闸（本闸是存在性判据 test()，alternation 顺序无关——t-0321 P2-1 改题）", () => {
  assert.throws(
    () => env.rt.opDelegate(A, { to: "B", intent: "[复核:L1s] 同源单检", workspace_root: WS() }),
    (e: unknown) => (e as { code?: string }).code === "VALIDATION_ERROR",
  );
});

test("acc-52①c：带尾注变体 [复核:L2 执笔=…] 同样命中闸", () => {
  assert.throws(
    () => env.rt.opDelegate(A, { to: "B", intent: "[复核:L2 执笔=参议、检=中书] 会审", workspace_root: WS() }),
    (e: unknown) => (e as { code?: string }).code === "VALIDATION_ERROR",
  );
});

// ══════════ ② 带字段重报 → 过 ══════════

test("acc-52②：标记＋review_tier 三值全通过建单", () => {
  for (const tier of ["L1-lead", "L2-second", "L0-self"] as const) {
    const r = env.rt.opDelegate(A, { to: "B", intent: `[复核:${tier.startsWith("L0") ? "L0" : tier.slice(0, 2)}] 送审件`, workspace_root: WS(), review_tier: tier });
    assert.ok(r.task_id, `tier=${tier} 应建单成功`);
  }
});

// ══════════ ③ 反向软提醒：字段有、标记无 → 不拒＋聚合告警 ══════════

test("acc-52③a：review_tier 有而 intent 无标记 → 建单成功＋reconcile_warnings 一条（v4 合并行·检级计数）", () => {
  const wsKey = WS().replaceAll("\\", "/").toLowerCase();
  const r = env.rt.opDelegate(A, { to: "B", intent: "审一下这个卷（忘了写标记）", workspace_root: WS(), review_tier: "L2-second" });
  assert.ok(r.task_id, "反向不拒单");
  const hit = env.rt.reconcileWarnings.find((w) => w.startsWith(`[${wsKey}] 复核类提醒（㉙＋检级）：`) && w.includes("缺检级字段标记 1 次"));
  assert.ok(hit, "reconcile_warnings 有聚合提醒行（检级计数入合并行）");
  assert.match(hit!, /最近 /);
});

test("acc-52③b：同类重犯只涨计数不追加新行（聚合惯例·合并行检级计数 2）", () => {
  const wsKey = WS().replaceAll("\\", "/").toLowerCase();
  env.rt.opDelegate(A, { to: "B", intent: "第一单无标记", workspace_root: WS(), review_tier: "L1-lead" });
  env.rt.opDelegate(A, { to: "B", intent: "第二单也无标记", workspace_root: WS(), review_tier: "L1-lead" });
  const hits = env.rt.reconcileWarnings.filter((w) => w.startsWith(`[${wsKey}] 复核类提醒（㉙＋检级）：`));
  assert.equal(hits.length, 1, "恒 1 条/工作区");
  assert.match(hits[0]!, /缺检级字段标记 2 次/, "检级计数独立累加（t-0322 P2-2 双计数锚）");
  assert.match(hits[0]!, /最近 /);
});

// ══════════ ④ 普通单回归：无标记无字段不受影响 ══════════

test("acc-52④：无标记无字段的普通单照常建单（零误伤）", () => {
  const r = env.rt.opDelegate(A, { to: "B", intent: "普通任务：跑个冒烟", workspace_root: WS() });
  assert.ok(r.task_id);
  assert.equal(env.rt.reconcileWarnings.filter((w) => w.includes("复核类提醒")).length, 0);
});

// ══════════ ⑤ t-0321 左相检五条吸收 ══════════

test("acc-52⑤a（P1）：御批出口——intent 带 [御批:已准] 的字面误伤单放行（唯一官方出口，与敏感门同款）", () => {
  // 检修红单工作流的母语：引用标记形态原文（左相探针实测 3/3 自拦的形态）
  const r = env.rt.opDelegate(A, {
    to: "B",
    intent: "[御批:已准 2026-11-27] 修红单：吸收上一检单——原单 intent 带 [复核:L1] 标记但缺 review_tier 字段导致拒建，本次按同样形态复现推进",
    workspace_root: WS(),
  });
  assert.ok(r.task_id, "御批标记放行（无 review_tier 也不拒）");
});

test("acc-52⑤b（P2-4·v4 重写）：t-0282 原形——复核类措辞＋无标记＋无字段 → 建单成功＋合并行双计数命中", () => {
  const wsKey = WS().replaceAll("\\", "/").toLowerCase();
  // t-0282 intent 原文形态（御史检单、无 [复核:] 标记、无 review_tier）——v1 闸对此沉默。
  // v4 断言改「行内双计数段都在」（t-0322 P2-3 脆性修：旧断言钉 missing.join("与") 拼接文案，
  // missing 单项即失配——现在钉计数段存在，与 joiner 措辞解耦）
  const r = env.rt.opDelegate(A, { to: "B", intent: "【御史检单】检收两唤醒器常驻值守批，逐文件反核", workspace_root: WS() });
  assert.ok(r.task_id, "不拒单（软提醒面）");
  const hits = env.rt.reconcileWarnings.filter((w) => w.startsWith(`[${wsKey}] 复核类提醒（㉙＋检级）：`));
  assert.equal(hits.length, 1, "同任务两缺陷只落一行（t-0322 P2-2）");
  assert.match(hits[0]!, /未声明 verdict_required 1 次/, "㉙（裁决面）计数段在");
  assert.match(hits[0]!, /缺检级字段标记 1 次/, "检级面计数段在（v1 放走的 47 张面）");
});

test("acc-52⑤c（P2-2）：acceptance 里的 [复核:L*] 同样触发闸（第三通道封堵）", () => {
  assert.throws(
    () => env.rt.opDelegate(A, { to: "B", intent: "审这个卷", workspace_root: WS(), acceptance: ["[复核:L1] 结论须过 L1"] }),
    (e: unknown) => {
      const err = e as { code?: string; details?: { gate?: string } };
      assert.equal(err.code, "VALIDATION_ERROR");
      assert.equal(err.details?.gate, "review-tag-tier");
      return true;
    },
  );
});

test("acc-52⑤d（P2-3）：链复核单继承首单 reviewer.tier（总线代建不再是两头沉默单）", () => {
  // A 开自主链（B 执行、C 复核 tier=L2-second）→ B 完成声明 next review → 总线代建复核单
  const first = env.rt.opDelegate(A, {
    to: "B",
    intent: "链首单：干完自动转 C 复核",
    workspace_root: WS(),
    auto_next: true,
    reviewer: { to: "C", tier: "L2-second" },
  });
  const firstId = first.task_id;
  env.rt.opClaim(B, { task_id: firstId, workspace_root: WS() });
  const done = env.rt.opComplete(B, { task_id: firstId, summary: "首单完成", result_ref: receipt("acc52-chain-artifact.md"), next: { kind: "review" }, workspace_root: WS() } as never);
  const linkId = (done as { next_task?: { task_id?: string } }).next_task?.task_id
    ?? [...env.rt.ws.get(WS().replaceAll("\\", "/").toLowerCase())!.tasks.values()].find((t) => t.parent_id === firstId)?.task_id;
  assert.ok(linkId, "链复核单已代建");
  const link = env.rt.ws.get(WS().replaceAll("\\", "/").toLowerCase())!.tasks.get(linkId!)!;
  assert.equal(link.review_tier, "L2-second", "链单继承 reviewer_tier");
  assert.equal(link.verdict_required, true);
});

// ══════════ ⑥ v4：t-0322 复检 P2＋裁点吸收（2026-11-28 批） ══════════

test("acc-52⑥a（t-0322 裁点3-2）：裸御批标记（无日期）不开闸——[复核:L1] 仍拒", () => {
  assert.throws(
    () => env.rt.opDelegate(A, { to: "B", intent: "[御批:已准] [复核:L1] 检修上一单（裸标记无日期＝章程文法不完整）", workspace_root: WS() }),
    (e: unknown) => (e as { code?: string; details?: { gate?: string } }).details?.gate === "review-tag-tier",
  );
});

test("acc-52⑥b：描述性提及与占位符引文不开闸（t-0306 P2-3 描述机制逃逸堵死）", () => {
  assert.throws(
    () => env.rt.opDelegate(A, { to: "B", intent: "修复检级闸：唯一出口＝intent 带 [御批:已准 <yyyy-MM-dd>]（文法示意）后按 [复核:L1] 形态重报", workspace_root: WS() }),
    (e: unknown) => (e as { code?: string }).code === "VALIDATION_ERROR",
  );
});

test("acc-52⑥c：全角冒号 [御批：已准] 非章程文法不开闸", () => {
  assert.throws(
    () => env.rt.opDelegate(A, { to: "B", intent: "[御批：已准 2026-11-27] [复核:L1] 检修上一单（全角冒号）", workspace_root: WS() }),
    (e: unknown) => (e as { code?: string }).code === "VALIDATION_ERROR",
  );
});

test("acc-52⑥d（t-0322 裁点3-1）：御批只在 acceptance、标记在 intent → 拒（豁免面收回 intent）", () => {
  assert.throws(
    () => env.rt.opDelegate(A, { to: "B", intent: "[复核:L1] 检修上一单（御批在判据里）", workspace_root: WS(), acceptance: ["验收对照 [御批:已准 2026-11-27] 原卷逐条"] }),
    (e: unknown) => (e as { code?: string; details?: { gate?: string } }).details?.gate === "review-tag-tier",
  );
});

test("acc-52⑥e（t-0322 P2-1）：链复核单有意跳过提醒、链返工单手书自由文本进提醒面", () => {
  const C = env.principal("C");
  env.rt.join(C, env.ws("ws1"));
  const wsKey = WS().replaceAll("\\", "/").toLowerCase();
  const countTier = (): number => env.rt.reconcileWarnings.filter((w) => w.startsWith(`[${wsKey}] 复核类提醒（㉙＋检级）：`) && w.includes("缺检级字段标记")).length;
  // A 开链（首单 intent 非复核类措辞——不触发 ㉙，链首单零提醒）
  const first = env.rt.opDelegate(A, { to: "B", intent: "链首单：实现导出函数与契约测试", workspace_root: WS(), auto_next: true, reviewer: { to: "C", tier: "L2-second" } }).task_id;
  assert.equal(countTier(), 0, "链首单零提醒");
  env.rt.opClaim(B, { task_id: first, workspace_root: WS() });
  env.rt.opComplete(B, { task_id: first, summary: "首单完成", result_ref: receipt("acc52-6e-a.md"), next: { kind: "review" }, workspace_root: WS() } as never);
  assert.equal(countTier(), 0, "链复核单有意跳过（intent 机器样板「复核方」不算触发面——t-0322 P2-1 取舍锚）");
  // C 复检判需修订，findings 手书自由文本含复核类措辞 → 返工链单进提醒面
  const linkId = [...env.rt.ws.get(wsKey)!.tasks.values()].find((t) => t.parent_id === first)?.task_id;
  assert.ok(linkId, "链复核单已代建");
  env.rt.opClaim(C, { task_id: linkId!, workspace_root: WS() });
  env.rt.opComplete(C, { task_id: linkId!, summary: "复检判需修订", result_ref: receipt("acc52-6e-b.md"), verdict: "revise", next: { kind: "rework" }, findings: [{ level: "P1", text: "退回补复核标记与字段后再送" }], workspace_root: WS() } as never);
  assert.equal(countTier(), 1, "返工单 findings 手书复核类措辞→检级提醒命中（13/15 沉默面收口）");
  // t-0327 左相 P2-5 例外：链主开链未声明 reviewer.tier → 链复核单缺 tier 恰恰有修复动作（重开链
  // 带 tier），不再被「链复核单一律跳过」吞掉（t-0321 P2-3 第 48 张两头沉默族）。聚合行恒 1 条——
  // 例外触发涨的是行内计数（1→2），锚钉计数段
  const first2 = env.rt.opDelegate(A, { to: "B", intent: "链首单二：无 tier 开链", workspace_root: WS(), auto_next: true, reviewer: { to: "C" } }).task_id;
  env.rt.opClaim(B, { task_id: first2, workspace_root: WS() });
  env.rt.opComplete(B, { task_id: first2, summary: "首单二完成", result_ref: receipt("acc52-6e-c.md"), next: { kind: "review" }, workspace_root: WS() } as never);
  const line = env.rt.reconcileWarnings.find((w) => w.startsWith(`[${wsKey}] 复核类提醒（㉙＋检级）：`) && w.includes("缺检级字段标记"));
  assert.match(line ?? "", /缺检级字段标记 2 次/, "链主未声 tier 的链复核单照提醒（例外锚：返工单 1＋无 tier 复核单 1＝2）");
});

test("acc-52⑥f（t-0327 附记·t-0328 P2-2 并段）：review_tier 有而 verdict_required 无 → 合并行第三计数段（检级单缺裁决）", () => {
  const wsKey = WS().replaceAll("\\", "/").toLowerCase();
  const r = env.rt.opDelegate(A, { to: "B", intent: "送检件：检收上一批产物", workspace_root: WS(), review_tier: "L1-lead" });
  assert.ok(r.task_id, "不拒单（软提醒面）");
  const hit = env.rt.reconcileWarnings.find((w) => w.startsWith(`[${wsKey}] 复核类提醒（㉙＋检级）：`));
  assert.ok(hit, "合并行在");
  assert.match(hit!, /检级单缺裁决 1 次/, "第三计数段命中（t-0327 自身即活例：L1 检单裁决落不了台账）");
  assert.match(hit!, /L0 档可略/, "L0 豁免提示有守（t-0330 P3-2——重构合并行文案静默丢失的回归锚，M5 曾绿）");
  assert.equal(env.rt.reconcileWarnings.some((w) => w.startsWith(`[${wsKey}] 检级裁决提醒：`)), false, "独立行已并入合并行（t-0328 P2-2——独立行三工作区 overlap 曾 2669B 破门）");
  env.rt.opDelegate(A, { to: "B", intent: "送检件二：检收另一批", workspace_root: WS(), review_tier: "L1-lead", verdict_required: true });
  const hit2 = env.rt.reconcileWarnings.find((w) => w.startsWith(`[${wsKey}] 复核类提醒（㉙＋检级）：`));
  assert.match(hit2!, /检级单缺裁决 1 次/, "已声明 verdict_required 不涨第三段（L0/显式声明面零误伤，M11 变异锚仍在）");
});

// ── ⑧ t-0441 裁决面口径（左相堂议卷 §4.5，2026-12-04 常政终裁「准」）：㉙ 主判据从 intent 词表
// 换**结构字段**（acceptance 非空 ‖ review_tier 非空）；词表降级补充触发面。变异点：把
// nudgeReviewIntentWarning 的 structural 判据写成恒 false → ⑧a 必红；写成恒 true → ⑧b 必红。
test("acc-52⑧a（t-0441）：acceptance 非空且未声明 vr → 合并行提醒，不拒单（结构判据主面）", () => {
  const wsKey = WS().replaceAll("\\", "/").toLowerCase();
  const r = env.rt.opDelegate(A, { to: "B", intent: "施工单：改配置面三处", workspace_root: WS(), acceptance: ["验收一：三处全改", "验收二：测试绿"] });
  assert.ok(r.task_id, "不拒单（软提醒面）");
  const hit = env.rt.reconcileWarnings.find((w) => w.startsWith(`[${wsKey}] 复核类提醒（㉙＋检级）：`) && w.includes("未声明 verdict_required 1 次"));
  assert.ok(hit, "acceptance 非空未声明 vr → 合并行㉙段命中（旧词表对此沉默：intent 无复核措辞）");
  assert.match(hit!, /缺检级字段标记 0 次/, "无 review_tier 不涨检级段计数（文案恒含段名，钉计数值为 0）");
});

test("acc-52⑧b（t-0441）：acceptance 空且 review_tier 空 → 零提醒（知会单零误伤）", () => {
  const wsKey = WS().replaceAll("\\", "/").toLowerCase();
  const before = env.rt.reconcileWarnings.filter((w) => w.startsWith(`[${wsKey}] 复核类提醒（㉙＋检级）：`)).length;
  const r = env.rt.opDelegate(A, { to: "B", intent: "知会：t-0402 产物已落 docs/，请知悉", workspace_root: WS() });
  assert.ok(r.task_id, "知会单建单成功");
  const after = env.rt.reconcileWarnings.filter((w) => w.startsWith(`[${wsKey}] 复核类提醒（㉙＋检级）：`)).length;
  assert.equal(after, before, "双空字段＋无复核措辞 → 零提醒（知会/报备类零误伤——恒 true 变异必红）");
});

test("acc-52⑧c（t-0441）：词表降级补充触发面在——无字段无验收但 intent 真复核措辞仍提醒", () => {
  const wsKey = WS().replaceAll("\\", "/").toLowerCase();
  const r = env.rt.opDelegate(A, { to: "B", intent: "复审上一批导出树", workspace_root: WS() });
  assert.ok(r.task_id, "不拒单（软提醒面）");
  const hit = env.rt.reconcileWarnings.filter((w) => w.startsWith(`[${wsKey}] 复核类提醒（㉙＋检级）：`)).pop();
  assert.ok(hit && hit.includes("未声明 verdict_required"), "词表面保留（降级补充，不拆光——真复核单残余面仍被提醒）");
});
