// acc-25.resolution.test.ts — 解析层拟案 v2（t-0122 堂议＋御史 L2 修改要求落地；御批「准」）
// 覆盖：① as_tag_infer 默认开（真默认：环境 config 不写 infer 键）——单活跃省略自动回填（duty/池）、
//       多/零仍拒、P-3 交互两定案用例（回填后宰相被拦/池席放行）、显式 as_tag 不触发 infer；
// ② resolve_ws_auto——client_cwd 后代唯一命中（G2 带分隔符排除 server 型嵌套；court 型字符串前缀
//       延伸不误排——御史 L2 修改要求 1）、多候选存活仍歧义、显式 workspace_root 永远优先、
//       flag 关（默认）歧义照旧；
// ③ 「flag 关＝与旧版逐字节一致」由 acc 存量全套兑现（helpers.ts setupAccEnv 默认 as_tag_infer:false）。
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { setupAccEnv, cleanupAccEnv, T0, type AccEnv } from "./helpers.js";
import { writeJsonAtomic, saveConfig } from "../../server/src/store.js";
import { BusError } from "../../server/src/bus.js";
import { resolveWorkspace } from "../../server/src/workspace.js";
import { validateSeatsDoc } from "../../server/src/seats.js";

// infer 开环境：覆写 config 去掉 as_tag_infer 键（loadConfig 缺省 `!== false` ＝ 开）→ restart 生效
function inferOn(env: AccEnv): AccEnv {
  writeJsonAtomic(path.join(env.home, "config.json"), { schema_version: 1, port: 17341 });
  env.restart();
  assert.equal(env.rt.asTagInfer, true, "不写 infer 键＝默认开（御批「as_tag_infer 先开」）");
  return env;
}

const ROSTER = {
  schema_version: 1,
  seats: [
    { seat: "参议", seal: "bus-dsh", duty: ["sort"], review: "L1-lead", resident: true },
    { seat: "中书", seal: "bus-zcode", duty: ["entry", "draft"], review: "none", resident: true },
  ],
  vacated: [],
};

// ── 纯函数：resolveWorkspace 的 G2 排除与归属命中（御史修改要求 1 的逐字对齐基座）─────────
test("resolveWorkspace 纯函数：G2 带分隔符排除——server 型嵌套子根被排除选父根", () => {
  const display = new Map([
    ["d:/w/proj", "D:/W/proj"],
    ["d:/w/proj/server", "D:/W/proj/server"],
    ["d:/w/court", "D:/W/court"],
  ]);
  const observed = ["d:/w/proj", "d:/w/proj/server", "d:/w/court"];
  // cwd 在 /server 深层：/server 是 /proj 的嵌套子根（带分隔符前缀）→ 排除 → 唯一存活 /proj
  const r = resolveWorkspace(undefined, observed, display, { clientCwd: "D:/W/proj/server/src", resolveWsAuto: true });
  assert.deepEqual({ ok: r.ok, key: r.ok ? r.key : null }, { ok: true, key: "d:/w/proj" });
  // 御史验收用例：cwd 在 court 内——court 只是 proj 的**字符串**前缀延伸，不带分隔符前缀 → 不得误排
  const r2 = resolveWorkspace(undefined, observed, display, { clientCwd: "D:/W/court/sub", resolveWsAuto: true });
  assert.deepEqual({ ok: r2.ok, key: r2.ok ? r2.key : null }, { ok: true, key: "d:/w/court" });
  // cwd 无关 → 候选空 → 维持歧义（known 列全，不猜）
  const r3 = resolveWorkspace(undefined, observed, display, { clientCwd: "D:/elsewhere/x", resolveWsAuto: true });
  assert.equal(r3.ok, false);
  // flag 关（默认）→ 不启用，歧义照旧（「flag 关＝与旧版逐字节一致」）
  const r4 = resolveWorkspace(undefined, observed, display, { clientCwd: "D:/W/proj/server/src" });
  assert.equal(r4.ok, false);
  // 显式入参永远优先（opts 在场也不解析）
  const r5 = resolveWorkspace("D:/W/court", observed, display, { clientCwd: "D:/W/proj/server/src", resolveWsAuto: true });
  assert.deepEqual({ ok: r5.ok, key: r5.ok ? r5.key : null }, { ok: true, key: "d:/w/court" });
});

// ── rt 集成：as_tag_infer 默认开 ────────────────────────────────────────────
test("infer 默认开：单 duty 活跃省略 claim → 自动回填（holder_session＋盘上 session_tag）", () => {
  const env = inferOn(setupAccEnv([{ id: "A", ide: "claude-code", token: "tok-A" }, { id: "B", ide: "cursor", token: "tok-B" }]));
  try {
    const A = env.principal("A");
    const B = env.principal("B");
    env.rt.principals.issued = [
      { ide: "claude-code", name: "bus-dsh", token: "tok-A", agent_id: "A", at: new Date(T0).toISOString() },
      { ide: "cursor", name: "bus-zcode", token: "tok-B", agent_id: "B", at: new Date(T0).toISOString() },
    ];
    env.rt.savePrincipals();
    fs.writeFileSync(path.join(env.home, "seats.json"), JSON.stringify(ROSTER), "utf8");
    const ws = env.ws("ws1");
    env.rt.join(A, ws);
    env.rt.join(B, ws);
    const tagA = env.rt.opCheckin(A, { seat: "参议" }).tag;
    const t1 = env.rt.opDelegate(B, { to: "A", intent: "单活跃省略（跨项目单，回填后放行）", workspace_root: ws, cross_project: true }).task_id;
    const r = env.rt.opClaim(A, { task_id: t1, workspace_root: ws }); // 无 as_tag → 回填路径
    assert.equal(r.ok, true, "恰一活跃 tag（点卯参议）→ 省略自动回填 → strict/claim 全链通过");
    // L1 t-0124 驳点 1 修改要求：断言必须钉住回填本体（holder_session＋盘上 session_tag）——
    // 「ok===true」在 infer 删除＋宽限放行路径下同样成立（变异 M4 假绿教训），字段落账才算数
    assert.equal((r.task as { holder_session?: string }).holder_session, tagA, "自动回填后 holder_session＝该活跃 tag");
    const t2 = env.rt.opDelegate(B, { to: "A", intent: "项目内普通单（回填后 P-3 拦截）", workspace_root: ws }).task_id; // 无 cross_project/review_tier＝普通单
    assert.throws(
      () => env.rt.opClaim(A, { task_id: t2, workspace_root: ws }), // 省略路径（不传 as_tag）→ 回填参议 → P-3 拦
      (e: unknown) => e instanceof BusError && e.code === "VALIDATION_ERROR" && /池席/.test(e.message),
      "省略→回填→P-3 拦截：宰相层项目内普通单被拦（回填路径本体，非显式路径）",
    );
    const p = env.rt.opProgress(A, { task_id: t1, summary: "省略进度", workspace_root: ws }); // 无 as_tag → 同样回填
    assert.equal(p.ok, true);
    fs.writeFileSync(path.join(ws, "out.txt"), "ok", "utf8");
    const c = env.rt.opComplete(A, { task_id: t1, result_ref: path.join(ws, "out.txt"), workspace_root: ws }); // 无 as_tag
    assert.equal(c.ok, true);
    // 盘上三段 session_tag 落账断言（claimed/progress/completed 行各带该 tag——M5 单删任一 infer 块时对应断言红）
    const evs = JSON.parse("[" + fs.readFileSync(path.join(ws, ".agent-bus", "events.jsonl"), "utf8").trim().replace(/\n/g, ",") + "]") as { kind: string; session_tag?: string }[];
    for (const kind of ["task.claimed", "task.progress", "task.completed"]) {
      const row = evs.find((e) => e.kind === kind && e.session_tag !== undefined);
      assert.ok(row !== undefined && row.session_tag === tagA, `盘上 ${kind} 行 session_tag＝回填 tag（infer 三块各自落账）`);
    }
  } finally {
    cleanupAccEnv(env);
  }
});

test("infer 默认开：池单活跃省略 → 自动采用池席并放行项目内普通单（P-3 交互·放行用例）", () => {
  const env = inferOn(setupAccEnv([{ id: "A", ide: "claude-code", token: "tok-A" }, { id: "B", ide: "cursor", token: "tok-B" }]));
  try {
    const A = env.principal("A");
    const B = env.principal("B");
    env.rt.join(A, env.ws("ws1"));
    env.rt.join(B, env.ws("ws1"));
    const ws = env.ws("ws1");
    env.rt.opCheckin(A, { seat: "池访客", workspace: ws }); // 池点卯（惰性铸池）——A 唯一活跃 tag＝池访客
    const t1 = env.rt.opDelegate(B, { to: "A", intent: "项目内普通单（池席应放行）", workspace_root: ws }).task_id;
    const r = env.rt.opClaim(A, { task_id: t1, workspace_root: ws }); // 无 as_tag → infer 回填「池访客」
    assert.equal(r.ok, true, "池 occupancy 单活跃 → 自动采用池席 → P-3 放行（pool 来源不入拦截）");
  } finally {
    cleanupAccEnv(env);
  }
});

test("infer 默认开：duty＋池双活跃省略 → 不回填（strict off 宽限放行／strict on 拒）；显式路径 P-3 拦对照", () => {
  const env = inferOn(setupAccEnv([{ id: "A", ide: "claude-code", token: "tok-A" }, { id: "B", ide: "cursor", token: "tok-B" }]));
  try {
    const A = env.principal("A");
    const B = env.principal("B");
    env.rt.principals.issued = [
      { ide: "claude-code", name: "bus-dsh", token: "tok-A", agent_id: "A", at: new Date(T0).toISOString() },
      { ide: "cursor", name: "bus-zcode", token: "tok-B", agent_id: "B", at: new Date(T0).toISOString() },
    ];
    env.rt.savePrincipals();
    fs.writeFileSync(path.join(env.home, "seats.json"), JSON.stringify(ROSTER), "utf8");
    const ws = env.ws("ws1");
    env.rt.join(A, ws);
    env.rt.join(B, ws);
    const tagDuty = env.rt.opCheckin(A, { seat: "参议" }).tag; // duty 活跃 1（真 tag＝{seal短名}-{YYYYMMDD}-{字母}）
    env.rt.opCheckin(A, { seat: "池访客", workspace: ws }); // 池活跃 2 → 集合大小 2 → 不猜
    const t1 = env.rt.opDelegate(B, { to: "A", intent: "双活跃省略", workspace_root: ws }).task_id;
    // strict off（本环境默认）：双活跃 → infer 不回填 → 回到「无 as_tag 宽限放行」旧语义（不是拒）；
    // 「多活跃仍拒」只在 strict on 下成立（UNKNOWN_SESSION）——两分支都钉：
    const rDual = env.rt.opClaim(A, { task_id: t1, workspace_root: ws });
    assert.equal(rDual.ok, true, "strict off：双活跃不回填＝无 as_tag 宽限放行（旧语义不回归）");
    writeJsonAtomic(path.join(env.home, "config.json"), { schema_version: 1, port: 17341, strict_session: true });
    env.restart();
    const A1 = env.principal("A");
    const t1b = env.rt.opDelegate(B, { to: "A", intent: "双活跃省略·strict on", workspace_root: ws }).task_id;
    assert.throws(
      () => env.rt.opClaim(A1, { task_id: t1b, workspace_root: ws }),
      (e: unknown) => e instanceof BusError && e.code === "UNKNOWN_SESSION",
      "strict on：双活跃省略仍拒（不猜；available_tags 列全）",
    );
    // P-3 交互·拦截用例：显式传 duty tag → 回填等价（显式路径）→ 宰相层项目内普通单被拦（文案复述豁免）
    const t2 = env.rt.opDelegate(B, { to: "A", intent: "宰相层项目内普通单", workspace_root: ws }).task_id;
    assert.throws(
      () => env.rt.opClaim(A, { task_id: t2, workspace_root: ws, as_tag: tagDuty }),
      (e: unknown) => e instanceof BusError && e.code === "VALIDATION_ERROR" && /池席/.test(e.message),
      "显式路径对照：duty tag → P-3 拦（acc-16 P3-a 已覆盖，双保险；省略路径拦截已挪用例 1 钉死）",
    );
  } finally {
    cleanupAccEnv(env);
  }
});

// ── rt 集成：resolve_ws_auto（默认关；开环境验 client_cwd 归一）─────────────
test("resolve_ws_auto：client_cwd 后代唯一命中自动归一（G2 排除）；flag 关同参歧义照旧", () => {
  const env = setupAccEnv([{ id: "A", ide: "claude-code", token: "tok-A" }, { id: "B", ide: "cursor", token: "tok-B" }]);
  try {
    const A = env.principal("A");
    const B = env.principal("B");
    const parent = env.ws("proj");
    const child = path.join(parent, "server");
    const court = env.ws("court");
    fs.mkdirSync(child, { recursive: true });
    env.rt.join(A, parent);
    env.rt.join(A, court);
    env.rt.join(A, child); // doctor 副作用型嵌套子根入观测集
    env.rt.join(B, parent);
    writeJsonAtomic(path.join(env.home, "config.json"), { schema_version: 1, port: 17341, resolve_ws_auto: true, as_tag_infer: false });
    env.restart();
    const A2 = env.principal("A");
    const B2 = env.principal("B");
    const tMis = env.rt.opDelegate(B2, { to: "A", intent: "歧义断言靶单" }).task_id; // 无 workspace_root → B 单观测无歧义
    // cwd 在 child 深层：child 被 G2 排除 → 唯一存活 parent → 不抛（旧码必抛 WORKSPACE_AMBIGUOUS）
    const r = env.rt.opStatus(A2, { client_cwd: path.join(child, "src") });
    assert.equal(typeof r.cursor, "number", "G2 排除后命中 parent → opStatus 正常");
    // cwd 在 court 内：court 与 parent 无带分隔符嵌套关系 → 唯一命中 court
    const r2 = env.rt.opStatus(A2, { client_cwd: path.join(court, "sub") });
    assert.equal(typeof r2.cursor, "number", "court 型不误排（御史验收用例）");
    // cwd 无关路径 → 维持歧义报错（bus_status 有 M-e 特例不硬失败——歧义断言用 opClaim 等硬失败工具）
    assert.throws(
      () => env.rt.opClaim(A2, { task_id: tMis, client_cwd: "D:/elsewhere/deep" }),
      (e: unknown) => e instanceof BusError && e.code === "WORKSPACE_AMBIGUOUS",
      "无关 cwd → 仍歧义（不猜）",
    );
    // flag 关（默认）：同 client_cwd 场景 → 歧义照旧（与旧版逐字节一致）。
    // restart 后观测集以盘上 principals 为准——重新 join 恢复三根观测（observe 持久化时点所致）
    writeJsonAtomic(path.join(env.home, "config.json"), { schema_version: 1, port: 17341, as_tag_infer: false }); // 去 resolve_ws_auto 键＝默认关
    env.restart();
    const A3 = env.principal("A");
    env.rt.join(A3, parent);
    env.rt.join(A3, court);
    env.rt.join(A3, child);
    assert.equal(env.rt.resolveWsAuto, false, "默认 false（御批「待通路实测再评估开启」）");
    assert.throws(
      () => env.rt.opClaim(A3, { task_id: tMis, client_cwd: path.join(child, "src") }),
      (e: unknown) => e instanceof BusError && e.code === "WORKSPACE_AMBIGUOUS",
      "flag 关＝与旧版逐字节一致",
    );
  } finally {
    cleanupAccEnv(env);
  }
});

// ── V10 channels 形状（P2 结构批 §2.2；御史 L2 意见 5.1：不开校验不改形状）──────
test("V10 channels：数组/对象两形态合法；非法形状＝error 档（防静默降级）", () => {
  const env = setupAccEnv([{ id: "A", ide: "claude-code", token: "tok-A" }]);
  try {
    // duty 含 entry（V3「entry 恰好一个」——缺则整册 invalid 且 seats 清空，channels 断言无从谈起）
    const base = { schema_version: 1, vacated: [], seats: [{ seat: "参议", seal: "bus-dsh", duty: ["entry", "sort"], review: "L1-lead", resident: true }] };
    const issued = new Set<string>(["bus-dsh", "bus-zcode"]); // 双 seal 齐（V2 名册核验——缺一即毙整册）
    // 存量形态：字符串数组 → 合法
    const m1 = validateSeatsDoc({ ...base, seats: [{ ...base.seats[0], channels: ["dsh"] }] }, issued);
    assert.equal(m1.checks.find((c) => c.rule === "V10")?.ok, true, "存量 string[] 形态合法");
    // 扩展形态：对象 of {sessionIdRe} → 合法（解析层不再静默丢）
    const m2 = validateSeatsDoc({ ...base, seats: [{ ...base.seats[0], channels: { zcode: { sessionIdRe: "^sess_[A-Za-z0-9._-]+$" } } }] }, issued);
    assert.equal(m2.checks.find((c) => c.rule === "V10")?.ok, true, "对象形态合法（注册表扩展）");
    assert.equal(typeof (m2.seats[0]?.channels as { zcode?: { sessionIdRe: string } })?.zcode?.sessionIdRe, "string", "对象形态解析不丢（旧码 Array.isArray 会静默丢成 []——御史意见 5.1）");
    // 非法：对象值缺 sessionIdRe → error 档
    const m3 = validateSeatsDoc({ ...base, seats: [{ ...base.seats[0], channels: { zcode: { wrong: true } } }] }, issued);
    const v10 = m3.checks.find((c) => c.rule === "V10");
    assert.equal(v10?.ok, false, "缺 sessionIdRe → V10 error");
    assert.match(v10?.detail ?? "", /channels\.zcode/);
    // 非法：channels 为数字 → error 档
    const m4 = validateSeatsDoc({ ...base, seats: [{ ...base.seats[0], channels: 42 }] }, issued);
    assert.equal(m4.checks.find((c) => c.rule === "V10")?.ok, false, "非数组非对象 → V10 error");
    assert.equal(m4.state, "invalid", "error 档 → 名册 invalid（形状非法不上线）");
  } finally {
    cleanupAccEnv(env);
  }
});

// ── P1-1（左相 t-0128）：resolve_ws_auto 关守卫锚点 ─────────────────────────
// 为什么必须单列：存量「flag 关」用例把 as_tag_infer 也关了——inferAsTagIfSingle 第一行
// 就 return，resolveWsAuto 合取支从未被求值 → 变异（删 rt2.resolveWsAuto && 门槛）恒绿
// （t-0128 P0 实锤：变异 D 泄漏入库服役，133 全绿却咬不住）。本用例 flag 关＋infer 默认开
// ——左相实测：变异体下 holder_session 被回填（红），还原后 undefined（绿）＝真锚点。
test("P1-1 守卫锚点：resolve_ws_auto=false 显式关＋infer 默认开 → client_cwd 不触发归一（不回填本体）", () => {
  const env = setupAccEnv([{ id: "A", ide: "claude-code", token: "tok-A" }, { id: "B", ide: "cursor", token: "tok-B" }]);
  try {
    const A = env.principal("A");
    const B = env.principal("B");
    writeJsonAtomic(path.join(env.home, "config.json"), { schema_version: 1, port: 17341, resolve_ws_auto: false });
    env.restart();
    assert.equal(env.rt.resolveWsAuto, false, "flag 显式关（回滚态）");
    assert.equal(env.rt.asTagInfer, true, "infer 缺省＝开（组合态此前零覆盖）");
    env.rt.principals.issued = [
      { ide: "claude-code", name: "bus-dsh", token: "tok-A", agent_id: "A", at: new Date(T0).toISOString() },
      { ide: "cursor", name: "bus-zcode", token: "tok-B", agent_id: "B", at: new Date(T0).toISOString() },
    ];
    env.rt.savePrincipals();
    fs.writeFileSync(path.join(env.home, "seats.json"), JSON.stringify(ROSTER), "utf8");
    const ws1 = env.ws("ws1");
    env.rt.join(A, ws1);
    env.rt.join(B, ws1);
    const tagA = env.rt.opCheckin(A, { seat: "参议" }).tag;
    const t1 = env.rt.opDelegate(B, { to: "A", intent: "P1-1：flag 关不归一", workspace_root: ws1, cross_project: true }).task_id;
    const r1 = env.rt.opClaim(A, { task_id: t1, client_cwd: path.join(ws1, "deep") }); // 双省略＋client_cwd 在场
    assert.equal(r1.ok, true, "flag 关：claim 本身放行（宽限语义不变）");
    assert.equal((r1.task as { holder_session?: string }).holder_session, undefined, "flag 关 → 不归一不回填（holder_session 缺席＝守卫本体；变异体下此处=dsh-20251009-a 红）");
    assert.notEqual(tagA, undefined);
  } finally {
    cleanupAccEnv(env);
  }
});

// ── P1-2（左相 t-0128）：变异残留守门 ───────────────────────────────────────
// 变异测试是常规手段，忘记还原会复发（t-0128 P0 实锤：变异 D 标记随提交入库且服役）。
// 「无残留标记」做成机械检查比要求人细心可靠。一行 git grep，零命中才算过。
// （本用例自身注释不含标记词、grep 排除本文件——守门不得自咬。）
test("P1-2 守门：全仓源码零变异残留标记", () => {
  // ESM 直 import（根 package.json type:module 后裸 require/__dirname 不再由 tsx CJS 编译兜底）
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
  let out = "";
  try {
    out = execSync('git grep -n -i -E "mutated|mutant" -- server tests plugins packages tools ":(exclude)tests/acceptance/acc-25.resolution.test.ts"', { encoding: "utf8", cwd: repoRoot });
  } catch (e) {
    const err = e as { status?: number; stdout?: string };
    // git grep 无命中时 exit 1＋空输出＝通过；有命中时 exit 0＋命中行
    out = err.stdout ?? "";
  }
  assert.equal(out.trim(), "", `发现变异残留标记（上轮变异测试忘记还原）：\n${out}`);
});

// ── R1（御史 t-0127·名册缩编并窗批）：saveConfig 读改写保留未知键 ────────────
// 端口迁移路径（http.ts strangerFallback → saveConfig）曾整写三键，把 resolve_ws_auto/
// _flag_notes 等手工配置静默抹掉（与 principals 回写覆盖同构的「整写丢字段」病）——并窗开启
// 的静默失败隐患。修复＝合并基＝盘上现值；本测试即「回归的回归」锚。
test("R1：saveConfig 读改写保留未知键——端口迁移路径不抹 resolve_ws_auto/_flag_notes", () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "acc25-saveconfig-"));
  try {
    writeJsonAtomic(path.join(home, "config.json"), {
      schema_version: 1,
      port: 17341,
      resolve_ws_auto: true,
      as_tag_infer: true,
      strict_session: true,
      _flag_notes: { resolve_ws_auto: "并窗开启 2026-11-20，回滚＝删键（御史 t-0127 R4）" },
    });
    saveConfig(home, 17342); // 不带 strictSession —— 模拟 http.ts 端口迁移调用面
    const cfg = JSON.parse(fs.readFileSync(path.join(home, "config.json"), "utf8")) as Record<string, unknown>;
    assert.equal(cfg.port, 17342, "端口正常更新");
    assert.equal(cfg.resolve_ws_auto, true, "resolve_ws_auto 必须保留（R1 回归锚）");
    assert.equal(cfg.as_tag_infer, true, "as_tag_infer 同为保留面");
    assert.equal(cfg.strict_session, true, "strict_session 保留盘上现值（原语义不变）");
    assert.deepEqual(cfg._flag_notes, { resolve_ws_auto: "并窗开启 2026-11-20，回滚＝删键（御史 t-0127 R4）" }, "未知键保留");
    // 显式 strictSession 路径同样不抹未知键
    saveConfig(home, 17343, false);
    const cfg2 = JSON.parse(fs.readFileSync(path.join(home, "config.json"), "utf8")) as Record<string, unknown>;
    assert.equal(cfg2.strict_session, false, "显式 false 落盘（显式优先语义不变）");
    assert.equal(cfg2.resolve_ws_auto, true, "显式路径同样不抹未知键");
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

// ── R3（左相 t-0126·并窗批）：双 flag 同开组合路径（M6 场景落套件）────────────
// 前情：resolve_ws_auto 的存量 acc 用例自带 as_tag_infer:false——双 flag 同开的组合路径
// 零覆盖（左相实弹：M6 探针已删、全仓无跨工作区池席用例）。并窗（resolve_ws_auto:true
// 且 as_tag_infer 默认开）前必须落本用例，且变异可红（变异记录见 L1 复核单）。
function bothFlagsOn(env: AccEnv): AccEnv {
  writeJsonAtomic(path.join(env.home, "config.json"), { schema_version: 1, port: 17341, resolve_ws_auto: true });
  env.restart();
  assert.equal(env.rt.asTagInfer, true, "不写 infer 键＝默认开");
  assert.equal(env.rt.resolveWsAuto, true, "resolve_ws_auto 显式开（并窗态）");
  return env;
}

test("R3 双 flag 同开：①client_cwd 归一＋单活跃双省略 → 回填正确 tag；②跨工作区池席双省略 → 拒且零落账", () => {
  const env = bothFlagsOn(setupAccEnv([{ id: "A", ide: "claude-code", token: "tok-A" }, { id: "B", ide: "cursor", token: "tok-B" }, { id: "C", ide: "trae", token: "tok-C" }]));
  try {
    const A = env.principal("A");
    const B = env.principal("B");
    const C = env.principal("C");
    env.rt.principals.issued = [
      { ide: "claude-code", name: "bus-dsh", token: "tok-A", agent_id: "A", at: new Date(T0).toISOString() },
      { ide: "cursor", name: "bus-zcode", token: "tok-B", agent_id: "B", at: new Date(T0).toISOString() },
      { ide: "trae", name: "bus-trae", token: "tok-C", agent_id: "C", at: new Date(T0).toISOString() },
    ];
    env.rt.savePrincipals();
    fs.writeFileSync(path.join(env.home, "seats.json"), JSON.stringify(ROSTER), "utf8");
    const ws1 = env.ws("ws1");
    const ws2 = env.ws("ws2");
    env.rt.join(A, ws1);
    env.rt.join(B, ws1);
    env.rt.join(C, ws2);
    env.rt.join(C, ws1); // R3：可见性打通（join≠点卯）——让拒必须发生在池绑定层而非「任务不可见」层
    // ① 单 duty 活跃＋workspace_root/as_tag 双省略＋client_cwd 指向 ws1 子目录
    //    → resolve_ws_auto 后代唯一命中归一 ws1 → infer 回填参议 → strict/claim 全链通过
    const tagA = env.rt.opCheckin(A, { seat: "参议" }).tag;
    const t1 = env.rt.opDelegate(B, { to: "A", intent: "双flag①：client_cwd 归一回填", workspace_root: ws1, cross_project: true }).task_id;
    const r1 = env.rt.opClaim(A, { task_id: t1, client_cwd: path.join(ws1, "deep", "inner") });
    assert.equal(r1.ok, true, "①双省略＋client_cwd 后代唯一命中 → 归一 ws1 → 回填 → 放行");
    assert.equal((r1.task as { holder_session?: string }).holder_session, tagA, "①回填本体：holder_session＝参议 tag");
    // ② 跨工作区池席＋双省略（M6 场景·t-0060 §四乙案不破）：C 在 ws2 点池席，认 ws1 的单
    env.rt.opCheckin(C, { seat: "池访客", workspace: ws2, session_id: "sess-pool-c" });
    const t2 = env.rt.opDelegate(B, { to: "C", intent: "双flag②：跨工作区池席双省略", workspace_root: ws1 }).task_id;
    // 判据＝必须拒在**池绑定层**（UNKNOWN_SESSION·终检）：C 已 join ws1 打通可见性——
    // 「任务不可见」不再是防线，只有池绑定终检能拒（修复前此 claim 曾成功＝R3 洞本体）
    let caught: unknown;
    try {
      env.rt.opClaim(C, { task_id: t2, client_cwd: path.join(ws2, "sub") });
      caught = undefined;
    } catch (e) {
      caught = e;
    }
    assert.ok(caught instanceof BusError && (caught as BusError).code === "UNKNOWN_SESSION", "②双省略必须拒在池绑定终检层（可见性已打通——咬住绑定本体非巧合防线）");
    // 不回填本体落账断言：t2 零 claimed 行（拒在 sessionTagOf 池绑定层，台账不动）
    const evs = JSON.parse("[" + fs.readFileSync(path.join(ws1, ".agent-bus", "events.jsonl"), "utf8").trim().replace(/\n/g, ",") + "]") as { kind: string; task_id?: string }[];
    assert.equal(evs.some((e) => e.kind === "task.claimed" && e.task_id === t2), false, "②拒绝路径零落账");
    // 对照（acc-24 池8 同款·双 flag 环境）：显式 ws1＋ws2 池 tag → 池绑定 UNKNOWN_SESSION
    assert.throws(
      () => env.rt.opClaim(C, { task_id: t2, workspace_root: ws1, as_tag: "池访客" }),
      (e: unknown) => e instanceof BusError && e.code === "UNKNOWN_SESSION",
      "②对照：显式 ws1＋ws2 池 tag → 池绑定拒（UNKNOWN_SESSION，绑定过滤按显式 ws）",
    );
  } finally {
    cleanupAccEnv(env);
  }
});
