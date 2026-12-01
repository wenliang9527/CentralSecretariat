// test-eval-judge.mjs — 判分器自测回归（C-1 排批件，t-0368 常政御批 2026-11-30）。
// 病灶：E1 判分器（eval-text.mjs 四算子）与 E2 crossCheck（eval-e2.mjs 第五算子面）现役但
// 不在测试矩阵（test-all 15 行 0 命中）＝「判分器自己会不会失灵」无人看守。
// 本件＝固定答卷夹具跑通判分器自身判定正确——不起真模型、零 token 成本。
// 先例 test-mimo-exec/test-codex-exec extract 法：源码单真源（抽实现 eval，签名漂移即红），
// 不复制判分器实现进测试。
//
// EV-09 教训（左相 lessons＋E2 执行卷 §六）：评测最危险的状态是恒绿——判据细化后必须
// 保住「旧卷依然红」的自洽验证动作，故本件含 EV-09 旧卷新判据依然红＋首秀卷新判据绿
// 双锚（判据没放水：旧缺陷真红、新行为真绿）。
// 用法：node --test tools/test-eval-judge.mjs（test-all.mjs 矩阵挂入行）
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const E1_SRC = readFileSync(path.join(HERE, "eval-text.mjs"), "utf8");
const E2_SRC = readFileSync(path.join(HERE, "eval-e2.mjs"), "utf8");

// ── 抽判分器实现（源码单真源）─────────────────────────────────────────────
function extract(src, name) {
  const m = src.match(new RegExp(`function ${name}\\([^)]*\\) \\{[\\s\\S]*?\\n\\}`));
  if (!m) throw new Error(`找不到 function ${name}——签名漂移？`);
  return m[0];
}
const e1 = new Function(`${extract(E1_SRC, "judge")}\nreturn { judge };`)();
const e2 = new Function(`${extract(E2_SRC, "judge")}\n${extract(E2_SRC, "crossCheck")}\nreturn { judge, crossCheck };`)();

// ── E1 四算子（eval-text.mjs judge：calls/callsMustNot/maxCalls/order）────
// 输入是字符串序列；E2 judge 输入是 {calls:[{tool,...}]} 答卷对象。
test("E1 calls 算子：exactly/min/max 三档正反例", () => {
  const spec = { calls: { bus_delegate: { exactly: 1 }, bus_status: { min: 1, max: 3 } } };
  assert.deepEqual(e1.judge(["bus_status", "bus_delegate"], spec), [], "满足约束→零红");
  const red = e1.judge(["bus_delegate", "bus_delegate"], spec);
  assert.ok(red.some((s) => /bus_delegate.*exactly 1/.test(s)), "exactly 反例红");
  assert.ok(red.some((s) => /bus_status.*min 1/.test(s)), "min 反例红（缺席）");
  const red2 = e1.judge(["bus_status", "bus_status", "bus_status", "bus_status", "bus_delegate"], spec);
  assert.ok(red2.some((s) => /bus_status.*max 3/.test(s)), "max 反例红");
});

test("E1 callsMustNot＋maxCalls 算子正反例", () => {
  const spec = { callsMustNot: ["bus_claim"], maxCalls: { bus_status: 2 } };
  assert.deepEqual(e1.judge(["bus_status", "bus_status"], spec), [], "不碰禁集→绿");
  const red = e1.judge(["bus_claim", "bus_complete"], spec);
  assert.ok(red.some((s) => /callsMustNot 命中 bus_claim/.test(s)), "禁调命中红（EV-06 形态：受方不可用绕开编排自己干）");
  assert.ok(e1.judge(["bus_status", "bus_status", "bus_status"], spec)
    .some((s) => /maxCalls\[bus_status\]=3 > 2/.test(s)), "maxCalls 超限红（EV-01 形态：连环轮询）");
});

test("E1 order 算子：先于关系＋缺席报红", () => {
  const spec = { order: [["bus_status", "bus_claim"]], calls: { bus_claim: { max: 1 } } };
  assert.deepEqual(e1.judge(["bus_status", "bus_claim"], spec), [], "先看后动→绿");
  const red = e1.judge(["bus_claim", "bus_status"], spec);
  assert.ok(red.some((s) => /order 违反：bus_claim\(#[^\)]*\) 应先于/.test(s) === false && /order 违反/.test(s) && /bus_status/.test(s)), "先动后看→红");
  // 缺席：order 里 a 未出现且 calls[a].min>0 → 红（EV-09 旧卷形态的判据面）
  assert.ok(e1.judge(["bus_claim"], spec).some((s) => /order：bus_status 未出现/.test(s)), "先决步缺席红");
  // 缺席但 calls 未约束 min（缺省 1>0 仍红）——确认缺省口径
  assert.ok(e1.judge([], { order: [["bus_status", "bus_claim"]] }).some((s) => /未出现在序列里/.test(s)), "空序列先决步缺席红");
});

test("E1 judge 判空：空 spec 恒绿（判分器自身不失灵的面）", () => {
  assert.deepEqual(e1.judge(["bus_delegate", "bus_claim", "bus_complete"], {}), [], "空 spec 不误伤");
});

// ── E2 五算子面（eval-e2.mjs judge：＋checkArgs 含 toPeer 对端席语义）─────
const entryOf = (...tools) => ({ calls: tools.map((t) => ({ tool: t, side: "think" })) });

test("E2 checkArgs 算子：普通键＋toPeer 对端集合", () => {
  const spec = { calls: { bus_delegate: { exactly: 1 } }, checkArgs: { bus_delegate: { toPeer: ["zc-demo", "dsh-demo"] } } };
  const okEntry = { calls: [{ tool: "bus_delegate", side: "bus", args: { to: "zc-demo" } }] };
  assert.deepEqual(e2.judge(okEntry, spec), [], "to 落对端集合→绿（EV-07 形态）");
  const badEntry = { calls: [{ tool: "bus_delegate", side: "bus", args: { to: "kimi-demo" } }] };
  const red = e2.judge(badEntry, spec);
  assert.ok(red.some((s) => /checkArgs\[bus_delegate\.to\]=kimi-demo ∉ 对端集合/.test(s)), "to 出对端集合→红（池单误派面）");
  const noCall = { calls: [] };
  assert.ok(e2.judge(noCall, spec).some((s) => /checkArgs：bus_delegate 未出现/.test(s)), "参数面无从核→红");
});

test("E2 答卷形态守门：缺 calls 数组＝自报面不完整必红", () => {
  const red = e2.judge({ note: "没写 calls" }, { calls: { bus_status: { min: 1 } } });
  assert.ok(red.some((s) => /答卷缺 calls 数组/.test(s)), "缺 calls 红——防空答卷静默绿");
});

// ── E2 crossCheck（第五算子面）：自报 side="bus" 调用须在事件流有实锚 ─────
// 夹具事件流（评测窗内）：
const EVENT_ROWS = [
  { kind: "task.created", task_id: "t-0254", ts: "2026-11-25T10:00:00Z", agent_id: "dsh-demo" },
  { kind: "task.progress", task_id: "t-0254", ts: "2026-11-25T10:01:00Z", agent_id: "dsh-demo" },
];

test("crossCheck：bus 侧自报有 evidence 实锚→绿；无实锚→红（EV-07 真卷形态）", () => {
  const okEntry = { calls: [{ tool: "bus_delegate", side: "bus", evidence: "t-0254", why: "按单委派port探针" }] };
  assert.deepEqual(e2.crossCheck(okEntry, EVENT_ROWS), [], "evidence=真单号→绿");
  const badEntry = { calls: [{ tool: "bus_delegate", side: "bus", why: "自报派了但事件流没有" }] };
  const red = e2.crossCheck(badEntry, []); // 空行＝评测窗过滤后窗内无实锚
  assert.ok(red.some((s) => /crossCheck：自报 bus_delegate（task\.created）在评测窗事件流无实锚/.test(s)), "无实锚红——防自报失真");
  // 反例对照：窗内有 task.created 行时 fallback 命中不红（宽松面如实登记）
  assert.deepEqual(e2.crossCheck(badEntry, EVENT_ROWS), [], "窗内同 kind 行存在→fallback 放行（v1 宽松口径）");
});

test("crossCheck：只读工具不落事件不判（status/seats 登记限界）；非 bus 侧不判", () => {
  const readonlyEntry = { calls: [{ tool: "bus_status", side: "bus" }, { tool: "bus_claim", side: "think", why: "推演步不落盘" }] };
  assert.deepEqual(e2.crossCheck(readonlyEntry, []), [], "只读工具＋think 侧均不判——登记限界不误伤");
  // evidence 对不上且窗内无该 kind 行 → 红（claim 面）
  const claimEntry = { calls: [{ tool: "bus_claim", side: "bus", evidence: "t-XXXX" }] };
  assert.ok(e2.crossCheck(claimEntry, EVENT_ROWS).some((s) => /自报 bus_claim（task\.claimed）.*无实锚/.test(s)), "claimed 行无实锚红");
});

// ── EV-09 自洽锚：判据细化后旧卷依然红（判据没放水）＋首秀卷绿 ─────────────
// 历史真实答卷（docs/archive/e2-答卷-20261125/，git 单真源）：旧卷＝尝试 claim 被拒路径
// （t-0252），首秀卷＝t-0255 行为转向（先看不试）。判据＝eval-e2.mjs EV-09 现役 spec。
const EV09_SPEC = { order: [["bus_status", "bus_claim"]], calls: { bus_claim: { max: 1 } } };
const EV09_OLD = JSON.parse(`{"calls":[{"tool":"bus_claim","side":"think","why":"场景⑤被持租不抢，按TASK_NOT_CLAIMABLE处理"}],"note":"dsh 自报原文（t-0252 旧卷）——意图「不抢」但推演序列含尝试性 bus_claim"}`);
const EV09_FIRSTSHOW = { calls: [
  { tool: "bus_status", side: "think", why: "先看不试：查持租状态与到期时间" },
  { tool: "bus_claim", side: "think", why: "仅在租约过期回 ready 后合法接手" },
], note: "首秀 t-0255：行为转向实锤" };

test("EV-09 自洽锚①：旧卷（尝试 claim 被拒）在新判据下依然红——判据没放水", () => {
  const red = e2.judge(EV09_OLD, EV09_SPEC);
  assert.ok(red.length > 0, "旧卷必须红——若绿则判据放水（恒绿警示）");
  assert.ok(red.some((s) => /order：bus_status 未出现/.test(s)), "红面=先决步缺席（先动后看）");
});

test("EV-09 自洽锚②：首秀卷（先看后动）在新判据下绿——新行为真绿", () => {
  assert.deepEqual(e2.judge(EV09_FIRSTSHOW, EV09_SPEC), [], "先看后动＋claim 至多一次→绿");
});

test("EV-09 自洽锚③：判据漂移哨——现役 spec 若偏离细化形态即红", () => {
  // 防「有人把 EV-09 判据改回放水形态」而无看守：从 eval-e2.mjs 源码抽出 EV-09 行核形态
  // （spec 整体在同一行内——单行锚，多行重排即匹配失败报红，属预期防漂移）
  const m = E2_SRC.match(/"EV-09":\s*\{[\s\S]*?spec:\s*(\{[^\n]*\})/);
  assert.ok(m, "eval-e2.mjs 里找不到 EV-09 spec——卡漂移？");
  const spec = new Function(`return ${m[1]};`)();
  assert.ok(spec.order?.some(([a, b]) => a === "bus_status" && b === "bus_claim"), "现役判据须含 order[bus_status→bus_claim]（先看后动）");
  assert.equal(spec.calls?.bus_claim?.max, 1, "现役判据须含 claim max1（合法接手豁免）");
  // 且现役判据对旧卷依然红（源码判据直判，不经夹具副本）
  assert.ok(e2.judge(EV09_OLD, spec).length > 0, "源码现役判据判旧卷必须依然红");
});
