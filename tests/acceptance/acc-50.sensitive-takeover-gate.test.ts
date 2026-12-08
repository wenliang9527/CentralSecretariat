// acc-50.sensitive-takeover-gate.test.ts — 敏感门机器闸 v2（御史 t-0302 §五产出→左相 t-0304
// 检 revise P1×4/P2×4 全吸收修订）：
//   ·主闸在 opDelegate 建单层（P1-2/P1-3：intent 由委派方书写→御批重报带 [御批:已准] 可达；
//     fresh 单同闸堵「首认即执行」绕隙）；
//   ·认领层只留存量单「真·他人接管」兜底（P1-1：owner_history 不含认领者才拦，本人断租重领
//     放行——v1 误拦章程 §8.6④ 恢复路）；位置在 status 可认领检查后（P2-7 防在飞时泄 hit）；
//   ·词表英文项词边界＋大小写不敏感（P2-5：dropdown/backdrop/secretary 不误伤，DROP TABLE
//     大写命中）；
//   ·机器对账（P2-6→v3 双向化）：词表与 skill-body.md 敏感节 md⊆code＋code⊆md 双向守恒；
//   ·真路径用例（P2-8）：owner_history 由真 opClaim 推出，不再全 seed。
// v3（t-0305 复审 P1×3＋P2×4 全吸收·御裁「继续修 v3 后收手」）：链单源头装闸（⑦）＋御批唯一
// 官方出口（删「改措辞避词」旁门）＋hit 原文回显（⑧）＋闸位移 target 解析后（⑧）＋对账双向（⑤）。
// v4（2026-11-28 择期批＝t-0306 末轮检 P2×7＋t-0322 复检裁点3）：扫描面扩 intent＋acceptance
// （⑦a 时序前置）＋御批完整文法 [御批:已准 <yyyy-MM-dd>] 才豁免（⑨ 四逃逸全堵）＋豁免面收回
// intent（⑦b⑨b·t-0322 裁点3-1）＋「改措辞」旁门回归守卫（⑩ M7 转红）＋链单闸警告 scoped/
// 去重/DT 上限（⑦c⑫）＋链断 per-chain 停滞告警＋撤链清场（⑦c）＋催办单模板回归断言（⑪）。
import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { setupAccEnv, cleanupAccEnv, T0, type AccEnv } from "./helpers.js";
import { SENSITIVE_PATTERNS_EN, SENSITIVE_PATTERNS_ZH, sensitiveHitOf } from "../../server/src/bus.js";
import { DEFAULTS } from "../../server/src/store.js";

const SKILL_BODY = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "server", "templates", "skill-body.md");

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
/** 回执文件落**指定工作区**内（SX-01：result_ref 归一后必须落在调用方工作区内——
 *  多工作区用例（⑭b 的 ws1/ws2/ws3）不能一律写 ws1，否则跨工作区即 PATH_FORBIDDEN）。 */
function receiptIn(ws: string, name: string): string {
  const f = path.join(ws, name);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, "回执正文", "utf8");
  return f;
}
function receipt(name: string): string {
  return receiptIn(WS(), name);
}
function dutyAB(): string {
  env.rt.opCheckin(A, { seat: "参议", session_id: "session-AAAA-0001" });
  env.rt.opCheckin(B, { seat: "中书", session_id: "session-BBBB-0002" });
  return env.rt.opCheckin(A, { seat: "参议", session_id: "session-AAAA-0001" }).tag;
}
function taskOf(id: string) {
  const t = env.rt.ws.get(WS().replaceAll("\\", "/").toLowerCase())!.tasks.get(id);
  assert.ok(t, "任务已建");
  return t;
}
// 模拟系统租约过期回 ready（真 claim 已把 owner_history 推真；status 翻转模拟 checkLeases 定时器，
// acc-33 手压字段同款先例）
function expireToReady(id: string): void {
  const t = taskOf(id);
  t.lease_expires = T0 - 1;
  t.status = "ready";
  t.lease_owner = undefined;
}

// ══════════════════════════════════════════════════════════════════════════
// 建单层主闸（P1-2/P1-3 吸收）
// ══════════════════════════════════════════════════════════════════════════

test("acc-50①：建单闸——intent 命中敏感门拒建（field/hit/御批指引三锚）", () => {
  dutyAB();
  assert.throws(
    () => env.rt.opDelegate(A, { to: "B", intent: "清理测试环境：rm -rf ./tmp 后重跑", workspace_root: WS(), as_tag: dutyAB() }),
    (e: unknown) => {
      const err = e as { code?: string; message?: string; details?: { hit?: string; field?: string } };
      assert.equal(err.code, "SENSITIVE_GATE");
      assert.equal(err.details?.field, "intent");
      assert.equal(err.details?.hit, "rm -rf", "hit＝第一命中项");
      assert.match(err.message ?? "", /御批:已准/, "报错自带御批逃逸指引（P1-3 出口可达性文案锚）");
      return true;
    },
    "建单层命中须拒建",
  );
});

test("acc-50②：御批逃逸可达（P1-2 反向锚）——intent 带标记建单＋认领全通", () => {
  const id = env.rt.opDelegate(A, { to: "B", intent: "[御批:已准 2026-11-27] 清理测试环境 rm -rf ./tmp（御批后重报形态）", workspace_root: WS(), as_tag: dutyAB() }).task_id;
  const res = env.rt.opClaim(B, { task_id: id, workspace_root: WS() });
  assert.equal(res.task.task_id, id, "标记在＝建单认领两关全通（v1 此路不可达）");
});

// ══════════════════════════════════════════════════════════════════════════
// 认领层存量兜底闸（P1-1 吸收：真·他人接管才拦）
// ══════════════════════════════════════════════════════════════════════════

test("acc-50③：本人断租重领放行（P1-1 反向锚·真路径——v1 此景被拒）", () => {
  const id = env.rt.opDelegate(A, { to: "B", intent: "续作判读卷 §三 对照表（普通断租重领）", workspace_root: WS(), as_tag: dutyAB() }).task_id;
  env.rt.opClaim(B, { task_id: id, workspace_root: WS() }); // owner_history 真推入 B
  expireToReady(id); // 模拟系统租约过期回 ready
  const res = env.rt.opClaim(B, { task_id: id, workspace_root: WS() }); // 本人重领
  assert.equal(res.task.task_id, id, "本人重领＝章程 §8.6④ 恢复路必须放行");
});

test("acc-50④：存量单他人接管兜底拦＋本人豁免双向锚（seed 只模拟闸前存量 intent）", () => {
  const id = env.rt.opDelegate(A, { to: "B", intent: "占位", workspace_root: WS(), as_tag: dutyAB() }).task_id;
  env.rt.opClaim(B, { task_id: id, workspace_root: WS() }); // owner_history=[B] 真推
  expireToReady(id);
  const t = taskOf(id);
  t.intent = "清理测试环境：rm -rf ./tmp 后重跑"; // seed＝模拟建单闸上线前的存量单（新单进不来此形态）
  // 他人接管（C ∉ owner_history）→ 兜底拦
  assert.throws(
    () => env.rt.opClaim(C, { task_id: id, workspace_root: WS() }),
    (e: unknown) => (e as { code?: string }).code === "SENSITIVE_GATE",
    "他人接管存量敏感单须拦",
  );
  // 同一单本人重领（B ∈ owner_history）→ 豁免放行（双向锚：拦的判据是「他人」不是「有前手」）
  const res = env.rt.opClaim(B, { task_id: id, workspace_root: WS() });
  assert.equal(res.task.task_id, id, "同一敏感存量单本人重领放行");
});

test("acc-50④b：在飞时先报 TASK_NOT_CLAIMABLE 不泄 hit（P2-7 闸位锚）", () => {
  const id = env.rt.opDelegate(A, { to: "B", intent: "占位", workspace_root: WS(), as_tag: dutyAB() }).task_id;
  env.rt.opClaim(B, { task_id: id, workspace_root: WS() }); // 在飞（claimed 未过期）
  taskOf(id).intent = "rm -rf 清理（存量模拟）";
  assert.throws(
    () => env.rt.opClaim(C, { task_id: id, workspace_root: WS() }),
    (e: unknown) => (e as { code?: string }).code === "TASK_NOT_CLAIMABLE",
    "在飞时认领先撞 status 闸，hit 细节不泄露",
  );
});

// ══════════════════════════════════════════════════════════════════════════
// 词表匹配质量（P2-5）＋机器对账（P2-6）
// ══════════════════════════════════════════════════════════════════════════

test("acc-50⑤：词表机器对账——md⊆code（投单探针）＋code⊆md（常量在档）双向守恒（t-0305 复审 P2-4 修）", () => {
  const body = fs.readFileSync(SKILL_BODY, "utf8");
  assert.match(body, /skill-body-v(\d+\.\d+\.\d+)/, "版本标记在（版本真源）");
  const start = body.indexOf("## 敏感门");
  const end = body.indexOf("## 标记文法");
  assert.ok(start >= 0 && end > start, "敏感节定位");
  const sec = body.slice(start, end);
  const items = new Set<string>();
  for (const line of sec.split("\n")) {
    if (!line.startsWith("- ")) continue;
    for (const seg0 of line.slice(2).split("、")) {
      const seg = seg0.replace(/（[^）]*）|\([^)]*\)/g, ""); // 剥括号注（如「裸 token 不触发」）
      const stripped = seg.includes(":") ? seg.slice(seg.indexOf(":") + 1) : seg; // 剥「类名:」前缀残渣（t-0305 实锚）
      const m = stripped.match(/`([^`]+)`/);
      if (m) { items.add(m[1].trim().toLowerCase()); continue; }
      const bare = stripped.trim();
      if (bare !== "") items.add(bare.toLowerCase());
    }
  }
  const mdWords = [...items].filter((w) => w !== "" && w !== "token"); // 精确排除裸 token（排除注本体）
  // 方向一（md⊆code）：md 侧每词投单探针，server 闸必须命中（代码缺词即红——v2 已有）
  for (const w of mdWords) {
    assert.throws(
      () => env.rt.opDelegate(A, { to: "B", intent: `对账探针 ${w}`, workspace_root: WS(), as_tag: dutyAB() }),
      (e: unknown) => (e as { code?: string }).code === "SENSITIVE_GATE",
      `md 词项「${w}」server 闸必须命中（代码侧缺词即红）`,
    );
  }
  // 方向二（code⊆md）：server 常量每词必须在 md 解析集（文档删词即红——v2 缺此向＝M4 静默根因）
  for (const w of [...SENSITIVE_PATTERNS_EN, ...SENSITIVE_PATTERNS_ZH]) {
    assert.ok(
      items.has(w.toLowerCase()),
      `server 词项「${w}」必须在 skill-body.md 敏感节（文档侧缺词即红——双源漂移守恒）`,
    );
  }
});

test("acc-50⑦a（t-0306 P2-1 时序前置）：acceptance 带敏感文本 → 建单层即拒（v3 只扫 intent＝执行完才断链）", () => {
  dutyAB();
  assert.throws(
    () => env.rt.opDelegate(A, { to: "B", intent: "首单：写实现", workspace_root: WS(), as_tag: dutyAB(), acceptance: ["验收 rm -rf 清理旧产物后重跑"] }),
    (e: unknown) => {
      const err = e as { code?: string; details?: { hit?: string; scanned?: string } };
      assert.equal(err.code, "SENSITIVE_GATE");
      assert.equal(err.details?.hit, "rm -rf", "hit＝acceptance 面第一命中项");
      assert.equal(err.details?.scanned, "intent+acceptance", "扫描面注记（t-0306 P2-1）");
      return true;
    },
    "判据面敏感文本在建单层就拦（v3 时序＝工作先发生、complete 时才断链，复核环没建起来）",
  );
});

test("acc-50⑦b（t-0322 裁点3-1）：acceptance 塞御批标记不豁免（t-0306 PROBE-13 整链逃逸堵死）", () => {
  dutyAB();
  assert.throws(
    () => env.rt.opDelegate(A, { to: "B", intent: "首单：写实现", workspace_root: WS(), as_tag: dutyAB(), acceptance: ["验收 [御批:已准 2026-11-27] rm -rf 清理旧产物"] }),
    (e: unknown) => (e as { code?: string }).code === "SENSITIVE_GATE",
  );
});

test("acc-50⑦c：链单闸经复核单 findings 面（真链两步：首单→复核→判需修订；findings 进返工单拼装）——complete 成功、返工链单不建、scoped 警告＋per-chain 停滞告警＋撤链清场", () => {
  const first = env.rt.opDelegate(A, { to: "B", intent: "首单：写实现", workspace_root: WS(), as_tag: dutyAB(), auto_next: true, reviewer: { to: "C", tier: "L1-lead" } }).task_id;
  env.rt.opClaim(B, { task_id: first, workspace_root: WS() });
  env.rt.opComplete(B, { task_id: first, workspace_root: WS(), result_ref: receipt("r50chain.md"), summary: "完成", next: { kind: "review" } });
  const wsKey = WS().replaceAll("\\", "/").toLowerCase();
  const linkId = [...env.rt.ws.get(wsKey)!.tasks.values()].find((t) => t.parent_id === first)!.task_id;
  env.rt.opClaim(C, { task_id: linkId, workspace_root: WS() });
  const warnsBefore = env.rt.reconcileWarnings.length;
  const res = env.rt.opComplete(C, { task_id: linkId, workspace_root: WS(), result_ref: receipt("r50chain-rev.md"), summary: "复检判需修订", verdict: "revise", next: { kind: "rework" }, findings: [{ level: "P1", text: "重跑前 rm -rf 清理旧产物再验" }] });
  assert.equal(res.next_task, undefined, "链单被闸＝不代建，next_task 缺席（orca A 建单失败语义）");
  assert.equal(taskOf(linkId).status, "completed", "complete 主流程不因链单被闸中断");
  const warn = env.rt.reconcileWarnings.slice(warnsBefore).find((w) => w.includes("敏感门链单：源"));
  assert.ok(warn, "reconcile_warnings 留痕（对外可见面）");
  assert.match(warn!, new RegExp(`^\\[${wsKey}\\] 敏感门链单：源 ${linkId}`), "警告带 [wsKey] 前缀 scoped（t-0306 P2-4①——旧全局行任何工作区可见的串味已修）");
  assert.match(warn!, /御批:已准/, "警告自带链主撤链重派出口");
  // P2-5：per-chain 面——链断按链主聚合进停滞告警（v3 链断无痕：stalledByRoot 无 stalled 单可报）
  const st = env.rt.opStatus(A, { workspace_root: WS() });
  const stall = ((st.state_digest as { stall_warnings?: string[] }).stall_warnings ?? []).join("\n");
  assert.match(stall, /链单被敏感门拦截：root /, "链断聚合行进链主停滞告警");
  assert.match(stall, /御批:已准/, "per-chain 面出口句有守（t-0330 P3-1——t-0305 P1-2 铁律两面都须有回归锚，M7 曾绿）");
  assert.match(stall, new RegExp(`源单 ${linkId}`), "聚合行点名源单（复核单 id，root 归首单）");
  // 撤链清场（P2-5 配套）：A cancel 首单（终态根级联认链路）→ 警告行与停滞告警同步退场
  env.rt.opCancel(A, { task_id: first, workspace_root: WS() });
  assert.equal(env.rt.reconcileWarnings.filter((w) => w.includes(`敏感门链单：源 ${linkId}`)).length, 0, "撤链后警告行清场");
  const st2 = env.rt.opStatus(A, { workspace_root: WS() });
  const stall2 = ((st2.state_digest as { stall_warnings?: string[] }).stall_warnings ?? []).join("\n");
  assert.ok(!stall2.includes("链单被敏感门拦截"), "撤链后 per-chain 告警退场（链主已处置不死后纠缠）");
});

test("acc-50⑧：hit 原文回显（P2-6）＋闸位错误优先级（P2-7）", () => {
  const tag = dutyAB();
  // hit 保原文大小写：DROP 原样回显（非小写化 drop）
  assert.throws(
    () => env.rt.opDelegate(A, { to: "B", intent: "执行 DROP TABLE 旧表清理", workspace_root: WS(), as_tag: tag }),
    (e: unknown) => {
      const err = e as { code?: string; details?: { hit?: string } };
      assert.equal(err.code, "SENSITIVE_GATE");
      assert.equal(err.details?.hit, "DROP", "hit＝原文切片（大小写保真，报错可原文搜到）");
      return true;
    },
  );
  // 闸位在 target 解析之后：to 不存在＋敏感 intent → UNKNOWN_AGENT 先报（错误优先级正，不泄 hit）
  assert.throws(
    () => env.rt.opDelegate(A, { to: "ghost-agent", intent: "rm -rf 清理", workspace_root: WS(), as_tag: tag }),
    (e: unknown) => (e as { code?: string }).code === "UNKNOWN_AGENT",
    "to 不存在先报 UNKNOWN_AGENT（v2 闸位过早泄 hit 修正）",
  );
});

test("acc-50⑥：匹配质量——工程词不误伤＋大写变体命中（P2-5 两头错修复锚）", () => {
  const tag = dutyAB();
  // 不误伤：dropdown/backdrop/secretary/含敏感词的工作区路径字样
  for (const ok of ["实现 dropdown 组件", "重构 backdrop 样式", "secretary 命名讨论", "排查 dropdown 位置"]) {
    const id = env.rt.opDelegate(A, { to: "B", intent: ok, workspace_root: WS(), as_tag: tag }).task_id;
    assert.ok(id, `「${ok}」不误伤`);
  }
  // 大写命中：DROP TABLE / Deploy to Production（小写化后进词边界匹配）
  for (const bad of ["执行 DROP TABLE 旧表清理", "Deploy to Production 环境验证"]) {
    assert.throws(
      () => env.rt.opDelegate(A, { to: "B", intent: bad, workspace_root: WS(), as_tag: tag }),
      (e: unknown) => (e as { code?: string }).code === "SENSITIVE_GATE",
      `「${bad}」大写变体必须命中`,
    );
  }
});

// ══════════════════════════════════════════════════════════════════════════
// v4（t-0306 末轮检 P2×7＋t-0322 裁点3 择期批）
// ══════════════════════════════════════════════════════════════════════════

test("acc-50⑨（t-0306 P2-3）：御批完整文法才豁免——裸标记/描述提及/全角/占位符四逃逸全堵", () => {
  const tag = dutyAB();
  for (const bad of [
    "[御批:已准] 清理测试环境 rm -rf ./dist（裸标记无日期）",
    "复核敏感门：判据含 [御批:已准 字样即豁免？rm -rf 补测（描述机制）",
    "[御批：已准 2026-11-27] 清理测试环境 rm -rf ./dist（全角冒号非章程文法）",
    "[御批:已准 <yyyy-MM-dd>] 清理测试环境 rm -rf ./dist（占位符引文）",
  ]) {
    assert.throws(
      () => env.rt.opDelegate(A, { to: "B", intent: bad, workspace_root: WS(), as_tag: tag }),
      (e: unknown) => (e as { code?: string }).code === "SENSITIVE_GATE",
      `「${bad.slice(0, 20)}…」须拦——完整文法 [御批:已准 <yyyy-MM-dd>] 才豁免（「提到这个词就豁免」三版都在的洞收口）`,
    );
  }
});

test("acc-50⑨b（t-0322 裁点3-1 链面）：链面豁免以源单 intent 完整文法为准——源单带完整标记＋acceptance 敏感文本 → 链单照建", () => {
  const first = env.rt.opDelegate(A, { to: "B", intent: "[御批:已准 2026-11-27] 清理旧产物验收链（御批后重报形态）", workspace_root: WS(), as_tag: dutyAB(), auto_next: true, reviewer: { to: "C", tier: "L1-lead" }, acceptance: ["验收 rm -rf 清理旧产物后重跑"] }).task_id;
  env.rt.opClaim(B, { task_id: first, workspace_root: WS() });
  const res = env.rt.opComplete(B, { task_id: first, workspace_root: WS(), result_ref: receipt("r50chain2.md"), summary: "完成", next: { kind: "review" } });
  assert.ok(res.next_task, "源单 intent 完整文法＝链面豁免（链单照建；acceptance 塞标记无豁免力）");
});

test("acc-50⑩（t-0306 P2-2/M7 变异守）：报错文案无「改措辞」旁门（御批是唯一出口的回归锚）", () => {
  dutyAB();
  assert.throws(
    () => env.rt.opDelegate(A, { to: "B", intent: "清理测试环境 rm -rf ./tmp", workspace_root: WS(), as_tag: dutyAB() }),
    (e: unknown) => {
      const err = e as { code?: string; message?: string };
      assert.equal(err.code, "SENSITIVE_GATE");
      assert.ok(!/改措辞/.test(err.message ?? ""), "「改措辞」旁门不得出现在报错文案（t-0306 M7 变异曾绿＝无覆盖）");
      assert.match(err.message ?? "", /御批:已准/, "唯一出口指引在");
      return true;
    },
  );
});

test("acc-50⑪（t-0306 P2-7·左相 PROBE-22 可抄）：催办单 intent 纯系统模板过敏感门为空（模板加自由文本即红）", () => {
  env.rt.join(C, env.ws("ws1"));
  const first = env.rt.opDelegate(A, { to: "B", intent: "链首单：实现导出函数（等复核）", workspace_root: WS(), as_tag: dutyAB(), auto_next: true, reviewer: { to: "C", tier: "L2-second" } }).task_id;
  env.rt.opClaim(B, { task_id: first, workspace_root: WS() });
  env.rt.opComplete(B, { task_id: first, workspace_root: WS(), result_ref: receipt("r50nudge.md"), summary: "完成", next: { kind: "review" } });
  env.advance(DEFAULTS.chainNudgeTimeoutMs + 1000);
  env.rt.scan(); // scan 直调＝生产 30s 定时器同源（acc-45 先例）
  const nudge = [...env.rt.ws.get(WS().replaceAll("\\", "/").toLowerCase())!.tasks.values()].find((t) => t.nudge === true);
  assert.ok(nudge, "催办单已生成");
  assert.equal(sensitiveHitOf(nudge.intent), undefined, "催办单 intent 纯模板零敏感命中——模板将来加自由文本（如原意图摘要）此断言即红");
});

test("acc-50⑫（t-0306 裁点1/P2-4③＋t-0327 P2-1）：两面折叠——DT 面 >5 条折叠（前 5＋汇总）＋per-chain 停滞面同款折叠（7 条构造＝御史 P3-1 上线界双半边）", () => {
  for (let i = 0; i < 7; i++) {
    const first = env.rt.opDelegate(A, { to: "B", intent: `首单 ${i}：写实现`, workspace_root: WS(), as_tag: dutyAB(), auto_next: true, reviewer: { to: "C", tier: "L1-lead" } }).task_id;
    env.rt.opClaim(B, { task_id: first, workspace_root: WS() });
    env.rt.opComplete(B, { task_id: first, workspace_root: WS(), result_ref: receipt(`r50cap${i}.md`), summary: "完成", next: { kind: "review" } });
    const wsKey = WS().replaceAll("\\", "/").toLowerCase();
    const linkId = [...env.rt.ws.get(wsKey)!.tasks.values()].find((t) => t.parent_id === first)!.task_id;
    env.rt.opClaim(C, { task_id: linkId, workspace_root: WS() });
    env.rt.opComplete(C, { task_id: linkId, workspace_root: WS(), result_ref: receipt(`r50cap${i}-rev.md`), summary: "复检判需修订", verdict: "revise", next: { kind: "rework" }, findings: [{ level: "P1", text: `第 ${i} 轮返工：重跑前 rm -rf 清理旧产物` }] });
  }
  const raw = env.rt.reconcileWarnings.filter((w) => w.includes("敏感门链单：")).length;
  assert.equal(raw, 7, "内存面 7 条全在（折叠只在展示面，反解面直读原行）");
  const st = env.rt.opStatus(A, { workspace_root: WS() });
  const vis = ((st.state_digest as { reconcile_warnings?: string[] }).reconcile_warnings ?? []);
  const visGate = vis.filter((w) => w.includes("敏感门链单："));
  assert.equal(visGate.length, 2, "DT 面 2 条明细上限（t-0329 P2-1：scoped 阈值随 per-chain 面统一 >2——汇总行不带冒号不计入本筛）");
  assert.match(vis.find((w) => w.includes("共 7 条")) ?? "", /共 7 条（折叠源单：t-/, "全局汇总行带折叠源单名单（御史 P3-1 七条构造＋t-0328 P2-3 名单）");
  // t-0327 左相 P2-1＋t-0328 复检：per-chain 面阈值 >2（3 链内全列，最坏 ≈2.4KB）——7 链全断 →
  // A（链主）stall 面 2 行明细＋汇总行带被折叠 root 名单（P2-3 死指针修）
  const stall = ((st.state_digest as { stall_warnings?: string[] }).stall_warnings ?? []).filter((w) => w.includes("链单被敏感门拦截"));
  assert.equal(stall.filter((w) => !w.includes("另有")).length, 2, "per-chain 面 2 行上限（t-0328 P2-1 阈值 >2）");
  assert.match(stall.find((w) => w.includes("另有")) ?? "", /另有 5 条链被拦（t-/, "per-chain 汇总行带被折叠 root 名单（P2-3 死指针修——两面同阈，「见对面」已不成立）");
});

test("acc-50⑫b（t-0326 M6 覆盖缺口补齐）：≤2 条两面都不折叠——阈值条件写反/被删的回归锚", () => {
  for (let i = 0; i < 2; i++) {
    const first = env.rt.opDelegate(A, { to: "B", intent: `首单乙 ${i}：写实现`, workspace_root: WS(), as_tag: dutyAB(), auto_next: true, reviewer: { to: "C", tier: "L1-lead" } }).task_id;
    env.rt.opClaim(B, { task_id: first, workspace_root: WS() });
    env.rt.opComplete(B, { task_id: first, workspace_root: WS(), result_ref: receipt(`r50b${i}.md`), summary: "完成", next: { kind: "review" } });
    const wsKey = WS().replaceAll("\\", "/").toLowerCase();
    const linkId = [...env.rt.ws.get(wsKey)!.tasks.values()].find((t) => t.parent_id === first)!.task_id;
    env.rt.opClaim(C, { task_id: linkId, workspace_root: WS() });
    env.rt.opComplete(C, { task_id: linkId, workspace_root: WS(), result_ref: receipt(`r50b${i}-rev.md`), summary: "复检判需修订", verdict: "revise", next: { kind: "rework" }, findings: [{ level: "P1", text: `第乙${i} 轮返工：重跑前 rm -rf 清理旧产物` }] });
  }
  const st = env.rt.opStatus(A, { workspace_root: WS() });
  const visGate = ((st.state_digest as { reconcile_warnings?: string[] }).reconcile_warnings ?? []).filter((w) => w.includes("敏感门链单："));
  assert.equal(visGate.length, 2, "DT 面 2 条原样（≤2 不折叠半边）");
  assert.equal(visGate.some((w) => w.includes("共 2 条")), false, "无折叠汇总行（M6 阈值半边锚）");
  const stall = ((st.state_digest as { stall_warnings?: string[] }).stall_warnings ?? []).filter((w) => w.includes("链单被敏感门拦截"));
  assert.equal(stall.length, 2, "per-chain 面 2 行（≤2 不折叠半边）");
  assert.equal(stall.some((w) => w.includes("另有")), false, "per-chain 无汇总行");
});

test("acc-50⑬（t-0327 P2-2/P2-3）：崩溃窗口补建带 findings 进闸——重启不再绕闸＋被闸 null 不计「已自愈」", () => {
  const first = env.rt.opDelegate(A, { to: "B", intent: "首单：写实现", workspace_root: WS(), as_tag: dutyAB(), auto_next: true, reviewer: { to: "C", tier: "L1-lead" } }).task_id;
  env.rt.opClaim(B, { task_id: first, workspace_root: WS() });
  env.rt.opComplete(B, { task_id: first, workspace_root: WS(), result_ref: receipt("r50rb.md"), summary: "完成", next: { kind: "review" } });
  const wsKey = WS().replaceAll("\\", "/").toLowerCase();
  const linkId = [...env.rt.ws.get(wsKey)!.tasks.values()].find((t) => t.parent_id === first)!.task_id;
  env.rt.opClaim(C, { task_id: linkId, workspace_root: WS() });
  // 崩溃注入＝「事件已落、台账未落」窗口（acc-11-13 先例）：completed 事件带 chain_next＋findings
  // 落盘、台账行与接续单都没落——重启重放 recovered 必经补建路径（普通 restart 快照水位内
  // recovered 为空，走不到该路径）
  env.rt.startCrashAtLedger();
  assert.throws(
    () => env.rt.opComplete(C, { task_id: linkId, workspace_root: WS(), result_ref: receipt("r50rb-rev.md"), summary: "复检判需修订", verdict: "revise", next: { kind: "rework" }, findings: [{ level: "P1", text: "重跑前 rm -rf 清理旧产物再验" }] }),
    /__CRASH_INJECTED__/,
  );
  env.restart();
  // t-0327 左相 P2-2：v4 补建只读 chain_next.kind＝拼装缺【发现项】→ 闸照不命中＝重启一次绕闸
  // （探针实锚）；v4.1 补建把 findings/next.intent 一并进拼装 → 闸照命中＝返工链单仍不建
  assert.equal(
    [...env.rt.ws.get(wsKey)!.tasks.values()].filter((t) => t.chain?.root_id === first && t.task_id !== first && t.task_id !== linkId).length,
    0,
    "重启后返工链单仍不建（排除 root 自身与复核链单——修复前此计数为 1＝绕闸实证）",
  );
  const warns = env.rt.reconcileWarnings.filter((w) => w.includes("敏感门链单：源"));
  assert.equal(warns.length, 1, "补建路径同面进闸留痕（新运行态计数 1）");
  assert.equal(env.rt.reconcileWarnings.some((w) => w.includes("链单补建")), false, "被闸 null 不计「补建已自愈」——DT 不再出现自相矛盾两行（t-0327 P2-3 锚）");
});

test("acc-50⑬b（t-0328 P3-1/M6）：崩溃窗补建 next.intent 单独带敏感文本即够——返工范围半边守", () => {
  const first = env.rt.opDelegate(A, { to: "B", intent: "首单丙：写实现", workspace_root: WS(), as_tag: dutyAB(), auto_next: true, reviewer: { to: "C", tier: "L1-lead" } }).task_id;
  env.rt.opClaim(B, { task_id: first, workspace_root: WS() });
  env.rt.opComplete(B, { task_id: first, workspace_root: WS(), result_ref: receipt("r50rbi.md"), summary: "完成", next: { kind: "review" } });
  const wsKey = WS().replaceAll("\\", "/").toLowerCase();
  const linkId = [...env.rt.ws.get(wsKey)!.tasks.values()].find((t) => t.parent_id === first)!.task_id;
  env.rt.opClaim(C, { task_id: linkId, workspace_root: WS() });
  // findings 干净、敏感文本只在 next.intent（【返工范围】段）——左相 M6 变异（补建丢 next.intent）
  // 曾绿＝无覆盖；本用例补齐后该变异转红
  env.rt.startCrashAtLedger();
  assert.throws(
    () => env.rt.opComplete(C, { task_id: linkId, workspace_root: WS(), result_ref: receipt("r50rbi-rev.md"), summary: "复检判需修订", verdict: "revise", next: { kind: "rework", intent: "重跑前 rm -rf 清理旧产物再验" }, findings: [{ level: "P1", text: "补齐命名与单元测试" }] }),
    /__CRASH_INJECTED__/,
  );
  env.restart();
  assert.equal(
    [...env.rt.ws.get(wsKey)!.tasks.values()].filter((t) => t.chain?.root_id === first && t.task_id !== first && t.task_id !== linkId).length,
    0,
    "重启后返工链单仍不建——next.intent 单独进拼装即触发闸（P2-2 修法的另一半有守了）",
  );
  assert.equal(env.rt.reconcileWarnings.filter((w) => w.includes("敏感门链单：源")).length, 1, "补建路径闸行留痕");
});

test("acc-50⑭（t-0328 复检·「下一批提醒」兑现）：多工作区 overlap 形态 DT 预算断言——告警面加行先算总账", () => {
  env.rt.join(A, env.ws("ws2"));
  env.rt.join(A, env.ws("ws3"));
  for (const w of ["ws1", "ws2", "ws3"]) {
    env.rt.opDelegate(A, { to: "B", intent: "复核这份检单的口径是否齐全", workspace_root: env.ws(w), review_tier: "L1-lead" });
  }
  const st = env.rt.opStatus(A, { workspace_root: WS() });
  const bytes = Buffer.byteLength(JSON.stringify(st.state_digest), "utf8");
  assert.ok(
    bytes <= 2048,
    `三工作区 overlap 形态 DT ${bytes}B 须 ≤2048——独立检级裁决行形态曾 2669B 破门（左相探针 F 实测），三计数段并入后回落；告警面此后加新行必先过本断言（t-0328「同一形状还会有第五次」预防）`,
  );
  const merged = ((st.state_digest as { reconcile_warnings?: string[] }).reconcile_warnings ?? []).filter((w) => w.includes("复核类建单缺漏聚合"));
  assert.equal(merged.length, 3, "三工作区各一行（聚合惯例）");
  assert.match(merged[0]!, /未声明 verdict_required 1 次／缺检级字段标记 1 次／检级单缺裁决 1 次/, "同单三缺陷一行三段各计 1（t-0328 P2-2 并段形态锚）");
});

test("acc-50⑭b（t-0329 P2-2）：链闸面纳入 DT 预算守卫——3 工作区×1 被拦链 ≤2048（加字段/加行必红锚）", () => {
  env.rt.join(A, env.ws("ws2"));
  env.rt.join(A, env.ws("ws3"));
  env.rt.join(C, env.ws("ws2"));
  env.rt.join(C, env.ws("ws3"));
  // 形态取径说明：左相原案「各 3 条」实测 4935B——出口句是 t-0305 P1-2 铁律不可删，明细行已收短
  // 仍放不进 2048；改「各 1 条」＋两面告警字节口径（dt 全体含 A 名下委托终态行 ≈760B 恒定噪声，
  // 不属告警面账——t-0330 复检判「准，且你改得比我原案对」）。v4.5（t-0331 P2-1）：绝对 ≤1200
  // 余量 245B 只够 1 条链增长（每链 +54B，构造改各 2 条就假红）——改**线性预算口径**：基线 910
  // ＋25B/链（常量自左相 t-0331 探针数据推导：3 链 955B、斜率 ≈18B/链，25 留余量），链数增长同抬
  // 预算不假红；新字段的加成超过斜率余量即红。两点构造自验斜率模型本身。
  const buildBlockedChain = (w: string, i: number): void => {
    const first = env.rt.opDelegate(A, { to: "B", intent: `${w} 首单 ${i}：写实现`, workspace_root: env.ws(w), auto_next: true, reviewer: { to: "C", tier: "L1-lead" } }).task_id;
    env.rt.opClaim(B, { task_id: first, workspace_root: env.ws(w) });
    env.rt.opComplete(B, { task_id: first, workspace_root: env.ws(w), result_ref: receiptIn(env.ws(w), `r50cb-${w}-${i}.md`), summary: "完成", next: { kind: "review" } });
    const key = env.ws(w).replaceAll("\\", "/").toLowerCase();
    const linkId = [...env.rt.ws.get(key)!.tasks.values()].find((t) => t.parent_id === first)!.task_id;
    env.rt.opClaim(C, { task_id: linkId, workspace_root: env.ws(w) });
    env.rt.opComplete(C, { task_id: linkId, workspace_root: env.ws(w), result_ref: receiptIn(env.ws(w), `r50cb-${w}-${i}-rev.md`), summary: "复检判需修订", verdict: "revise", next: { kind: "rework" }, findings: [{ level: "P1", text: `重跑前 rm -rf 清理旧产物（${w}-${i}）` }] });
  };
  const warnBytes = (): number => {
    const st = env.rt.opStatus(A, { workspace_root: WS() });
    const sd = st.state_digest as { reconcile_warnings?: string[]; stall_warnings?: string[] };
    return Buffer.byteLength(JSON.stringify([...(sd.reconcile_warnings ?? []), ...(sd.stall_warnings ?? [])]), "utf8");
  };
  for (const w of ["ws1", "ws2", "ws3"]) buildBlockedChain(w, 0); // 3 链
  const bytes3 = warnBytes();
  assert.ok(
    bytes3 <= 910 + 25 * 3,
    `三工作区×1 链（3 链）两面告警 ${bytes3}B 超线性预算 ${910 + 25 * 3}B——链闸面预算守卫（t-0331 P2-1 线性口径）`,
  );
  for (const w of ["ws1", "ws2", "ws3"]) for (const i of [1, 2]) buildBlockedChain(w, i); // 各 +2 链＝9 链
  const bytes9 = warnBytes();
  assert.ok(
    bytes9 <= 910 + 25 * 9,
    `三工作区×3 链（9 链）两面告警 ${bytes9}B 超线性预算 ${910 + 25 * 9}B——斜率模型两点自验（实测斜率 ≈18B/链，预算 25B/链留新字段余量）`,
  );
});

test("acc-50⑫c（t-0330 P2-2/P2-3）：判定条件与名单一致性——5 条构造（阈值/名单起点改坏即静默消失的回归）", () => {
  for (let i = 0; i < 5; i++) {
    const first = env.rt.opDelegate(A, { to: "B", intent: `首单丁 ${i}：写实现`, workspace_root: WS(), as_tag: dutyAB(), auto_next: true, reviewer: { to: "C", tier: "L1-lead" } }).task_id;
    env.rt.opClaim(B, { task_id: first, workspace_root: WS() });
    env.rt.opComplete(B, { task_id: first, workspace_root: WS(), result_ref: receipt(`r50d${i}.md`), summary: "完成", next: { kind: "review" } });
    const wsKey = WS().replaceAll("\\", "/").toLowerCase();
    const linkId = [...env.rt.ws.get(wsKey)!.tasks.values()].find((t) => t.parent_id === first)!.task_id;
    env.rt.opClaim(C, { task_id: linkId, workspace_root: WS() });
    env.rt.opComplete(C, { task_id: linkId, workspace_root: WS(), result_ref: receipt(`r50d${i}-rev.md`), summary: "复检判需修订", verdict: "revise", next: { kind: "rework" }, findings: [{ level: "P1", text: `第丁${i} 轮返工：重跑前 rm -rf 清理旧产物` }] });
  }
  const st = env.rt.opStatus(A, { workspace_root: WS() });
  const vis = ((st.state_digest as { reconcile_warnings?: string[] }).reconcile_warnings ?? []);
  // 判定条件锚（t-0330 M1 曾绿）：5 条 >2 必须已折叠——判定改回 <=5 则 5 条全列无汇总＝第 3~5 条静默消失
  const summary = vis.find((w) => w.includes("共 5 条"));
  assert.ok(summary, "5 条构造必有 scoped 汇总行（判定条件 <=2 改坏即红）");
  assert.equal(vis.filter((w) => w.includes("敏感门链单：")).length, 2, "明细 2 条");
  // 名单起点锚（t-0330 M3 曾绿）：名单项数 === 总条数-2——slice(2) 改坏即名单错位
  const list = /折叠源单：([^）]*)/.exec(summary!)?.[1] ?? "";
  assert.equal(list.split("、").filter((x) => x.startsWith("t-")).length, 3, "scoped 名单 3 项＝5-2（名单起点改坏即红）");
  // per-chain 面 N↔名单一致性（t-0330 P2-3 同件）：N 说几条、名单就列几个 root
  const stall = ((st.state_digest as { stall_warnings?: string[] }).stall_warnings ?? []).filter((w) => w.includes("链单被敏感门拦截"));
  const sSummary = stall.find((w) => w.includes("另有"));
  assert.ok(sSummary, "per-chain 5 条必有汇总行");
  const n = Number(/另有 (\d+) 条/.exec(sSummary!)?.[1] ?? 0);
  const roots = /被拦（([^）]*)）/.exec(sSummary!)?.[1] ?? "";
  assert.equal(roots.split("、").filter((x) => x.startsWith("t-")).length, n, `per-chain 名单项数 === N=${n}（名单截断即红）`);
});
