// acc-24.p0-pool.test.ts — 项目身份池 P-b（《项目身份池与会话级身份提案-v1》§2.2/§2.3，t-0043 (c) 案）
// 覆盖：
//   · 惰性铸池（「池」前缀才铸；非池前缀未知席不铸不认）＋5 席默认模板
//   · 池席领席回执 seal="pool" 占位＋pool.workspace_key（不进 duty.json——occupancy 落池文件）
//   · workspace 缺失即拒（池前缀）；未观测 workspace（workspace_roots 不含）即拒
//   · 池内互斥：他人占用拒；同 agent 重领＝更新 session_id（幂等，对齐 duty 口径）
//   · 池席 as_tag 即席名：opStatus 带 as_tag=池席名放行／显式 tag≠席名拒
//   · 池 checkout：tag=席名清 occupancy（走人离席）
//   · opSeats pools 矩阵
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { SCHEMA_VERSION, writeJsonAtomic } from "../../server/src/store.js";
import { loadPool, normalizePoolWsKey, poolPathOf } from "../../server/src/pool.js";
import { createRuntime, BusError, type Runtime, type Principal } from "../../server/src/bus.js";
import { T0 } from "./helpers.js";

/** 双 principal 环境（A=bus-zcode 本座／B=bus-dsh——他人占用拒用例需要第二人）。
 *  工作区一律 tmpdir 内建（t-0061 §二 必改①：真实盘根硬编码 d:/proj-* 会跨轮累积非终态任务，
 *  第 8 轮 DELEGATION_LIMIT_EXCEEDED 必红——测试卫生纪律：验收只碰 tmpdir） */
function makePoolEnv(): { root: string; home: string; ws: string; rt: Runtime; A: Principal; B: Principal } {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "bus-pool-"));
  const home = path.join(root, "home");
  const ws = path.join(root, "ws").replaceAll("\\", "/");
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(ws, { recursive: true });
  const ids = [
    { agent_id: "A", ide: "zcode", token: "tok-A", seal: "bus-zcode" },
    { agent_id: "B", ide: "claude-code", token: "tok-B", seal: "bus-dsh" },
  ];
  writeJsonAtomic(path.join(home, "principals.json"), {
    schema_version: SCHEMA_VERSION,
    principals: ids.map((p) => ({
      agent_id: p.agent_id,
      token_hash: createHash("sha256").update(p.token, "utf8").digest("hex"),
      ide: p.ide,
      cursor: 0,
      workspace_roots: [],
      joined: false,
      created_at: new Date(T0).toISOString(),
      schema_version: SCHEMA_VERSION,
    })),
    issued: ids.map((p) => ({ ide: p.ide, name: p.seal, token: p.token, agent_id: p.agent_id, at: new Date(T0).toISOString() })),
  });
  const rt = createRuntime({ home, now: () => T0 });
  rt.load();
  const find = (token: string): Principal => rt.findPrincipal(token)!;
  const A = find("tok-A");
  const B = find("tok-B");
  return { root, home, ws, rt, A, B };
}

/** 抓 BusError（要读 message/details 的断言用；acc-16 同款语义） */
function busThrowOf(fn: () => unknown): BusError {
  try {
    fn();
  } catch (e) {
    if (e instanceof BusError) return e;
    throw e;
  }
  throw new Error("预期抛 BusError，未抛");
}

test("池 1：惰性铸池＋领席——5 席模板落盘、occupancy 入池文件、回执 seal=pool（不进 duty.json）", () => {
  const env = makePoolEnv();
  try {
    env.rt.join(env.A, env.ws); // 点卯仪式第一步 bus_status/join → workspace_roots 含本项目
    const res = env.rt.opCheckin(env.A, { seat: "池章京甲", workspace: env.ws, session_id: "sess-pool-a" });
    assert.equal(res.ok, true);
    assert.equal(res.seal, "pool", "池路径 seal=pool 占位（不参与任何比对）");
    assert.equal(res.tag, "池章京甲", "池席 as_tag 即席名");
    assert.equal(res.pool?.workspace_key, env.ws.toLowerCase(), "workspace_key＝归一化 key（realpath＋小写）");
    assert.equal(env.rt.duty.duty.length, 0, "池席不进 duty.json（t-0043 硬冲突 A：(c) 案核心）");
    const pool = loadPool(env.home, normalizePoolWsKey(env.ws))!;
    assert.ok(pool !== undefined, "池文件已铸");
    assert.deepEqual(
      pool.seats.map((s) => s.seat),
      ["池中书", "池参议", "池章京甲", "池章京乙", "池访客"],
      "默认 5 席模板（常政钦定沿用现行称谓＋池前缀）",
    );
    assert.equal(pool.occupancy.length, 1);
    assert.equal(pool.occupancy[0].session_id, "sess-pool-a", "session_id 入池 occupancy（桥池路由源）");
    // bus_seats pools 矩阵
    const seats = env.rt.opSeats(env.A);
    assert.equal(seats.pools.length, 1);
    assert.equal(seats.pools[0].occupancy[0].seat, "池章京甲");
  } finally {
    fs.rmSync(env.root, { recursive: true, force: true });
  }
});

test("池 2：workspace 缺失＋池前缀 → 拒（必传 workspace 定位池）", () => {
  const env = makePoolEnv();
  try {
    env.rt.join(env.A, env.ws);
    assert.throws(
      () => env.rt.opCheckin(env.A, { seat: "池章京甲" }),
      (e: unknown) => e instanceof BusError && e.code === "VALIDATION_ERROR" && /必传 workspace/.test(e.message),
      "无法验证≠放行（t-0046 口径）",
    );
  } finally {
    fs.rmSync(env.root, { recursive: true, force: true });
  }
});

test("池 3：未观测 workspace（workspace_roots 不含）→ 拒并指路 bus_status", () => {
  const env = makePoolEnv();
  try {
    // A 不 join（workspace_roots 空）
    assert.throws(
      () => env.rt.opCheckin(env.A, { seat: "池章京甲", workspace: env.ws }),
      (e: unknown) => e instanceof BusError && /workspace_roots 不含/.test(e.message),
    );
  } finally {
    fs.rmSync(env.root, { recursive: true, force: true });
  }
});

test("池 4：非池前缀未知席 → 不铸池不认（不为任意名字建池）；池在但无此席 → 报池内可领席", () => {
  const env = makePoolEnv();
  try {
    env.rt.join(env.A, env.ws);
    assert.throws(
      () => env.rt.opCheckin(env.A, { seat: "无名师", workspace: env.ws }),
      // 无 seats.json 时非池席落「编制未知」（三分判定）、有清单时落「席位不在编制内」——两态皆不认
      (e: unknown) => e instanceof BusError && (/编制未知/.test(e.message) || /席位不在编制内/.test(e.message)),
    );
    assert.equal(loadPool(env.home, normalizePoolWsKey(env.ws)), undefined, "非池前缀不铸池");
    // 铸池后再点非池内席名 → 报池内可领席
    env.rt.opCheckin(env.A, { seat: "池章京甲", workspace: env.ws });
    assert.throws(
      () => env.rt.opCheckin(env.A, { seat: "池不存在", workspace: env.ws }),
      (e: unknown) => e instanceof BusError && /席位不在本项目池内/.test(e.message) && /池章京乙/.test(e.message),
    );
  } finally {
    fs.rmSync(env.root, { recursive: true, force: true });
  }
});

test("池 5：他人占用拒（可见＋显式接印指引）；同 agent 重领＝更新 session_id", () => {
  const env = makePoolEnv();
  try {
    env.rt.join(env.A, env.ws);
    env.rt.join(env.B, env.ws);
    env.rt.opCheckin(env.A, { seat: "池章京甲", workspace: env.ws, session_id: "sess-a1" });
    // 他人占用拒
    assert.throws(
      () => env.rt.opCheckin(env.B, { seat: "池章京甲", workspace: env.ws, session_id: "sess-b" }),
      (e: unknown) => e instanceof BusError && /已被占用/.test(e.message) && /不自动回收/.test(e.message),
      "池内互斥（§6.6：占用可见＋显式接印，不自动回收）",
    );
    // 同 agent 重领：session_id 更新（重启换会话）
    env.rt.opCheckin(env.A, { seat: "池章京甲", workspace: env.ws, session_id: "sess-a2" });
    const pool = loadPool(env.home, normalizePoolWsKey(env.ws))!;
    assert.equal(pool.occupancy[0].session_id, "sess-a2", "幂等更新 session_id（对齐 duty 口径）");
    assert.equal(pool.occupancy.length, 1, "不产生重复 occupancy");
  } finally {
    fs.rmSync(env.root, { recursive: true, force: true });
  }
});

test("池 6：as_tag 即席名——opStatus 带 as_tag=池席名放行；显式 tag≠席名拒", () => {
  const env = makePoolEnv();
  try {
    env.rt.join(env.A, env.ws);
    env.rt.opCheckin(env.A, { seat: "池章京甲", workspace: env.ws, session_id: "sess-a" });
    // as_tag=池席名 → sessionTagOf 池双源放行（不抛 UNKNOWN_SESSION；StatusResult 无 ok 字段，以 you 锚定）
    const st = env.rt.opStatus(env.A, { as_tag: "池章京甲" });
    assert.equal(st.you.agent_id, "A", "池席 as_tag 放行（sessionTagOf 池双源——不抛即放行）");
    // 显式 tag≠席名 → 拒
    assert.throws(
      () => env.rt.opCheckin(env.A, { seat: "池章京乙", workspace: env.ws, tag: "自定义tag" }),
      (e: unknown) => e instanceof BusError && /池席 as_tag 即席名本身/.test(e.message),
    );
    // 他人 as_tag 冒用池席 → UNKNOWN_SESSION
    assert.throws(
      () => env.rt.opStatus(env.B, { as_tag: "池章京甲" }),
      (e: unknown) => e instanceof BusError && e.code === "UNKNOWN_SESSION",
      "sessionTagOf 校验 occupancy 属主",
    );
    // P-c 配套·批次⑤：A 冒用他人席名 → 报错列出 A 自己的可用 tag（含其池席名「池章京甲」——池双源入列）
    const bogus = busThrowOf(() => env.rt.opStatus(env.A, { as_tag: "池章京乙" }));
    assert.match(bogus.message, /你当前可用 tag：池章京甲/, "报错列出池席名（availableTagsOf 池双源）");
    assert.deepEqual((bogus.details as { available_tags?: string[] }).available_tags, ["池章京甲"]);
  } finally {
    fs.rmSync(env.root, { recursive: true, force: true });
  }
});

test("池 7：池 checkout——tag=席名清 occupancy（走人离席）；duty tag 不受池路径干扰", () => {
  const env = makePoolEnv();
  try {
    env.rt.join(env.A, env.ws);
    env.rt.opCheckin(env.A, { seat: "池章京甲", workspace: env.ws, session_id: "sess-a" });
    const out = env.rt.opCheckout(env.A, { tag: "池章京甲" });
    assert.equal(out.ok, true);
    assert.equal(out.seat, "池章京甲");
    const pool = loadPool(env.home, normalizePoolWsKey(env.ws))!;
    assert.equal(pool.occupancy.length, 0, "occupancy 清空（走人离席）");
    assert.equal(env.rt.duty.duty.length, 0, "duty 面不受池路径影响");
  } finally {
    fs.rmSync(env.root, { recursive: true, force: true });
  }
});

test("池8·按项目绑定（t-0060 §四 乙案裁定，常政 2026-11-18）：PX 领的池席不得认领 PY 任务", () => {
  const env = makePoolEnv();
  try {
    const PX = path.join(env.root, "px").replaceAll("\\", "/");
    const PY = path.join(env.root, "py").replaceAll("\\", "/");
    env.rt.join(env.A, PX);
    env.rt.join(env.A, PY);
    env.rt.join(env.B, PX);
    env.rt.join(env.B, PY);
    env.rt.opCheckin(env.A, { seat: "池章京甲", workspace: PX, session_id: "s-px" });
    // 跨项目：PY 任务 + as_tag=池章京甲（PX 池席）→ 拒，且 PY 视角可用 tag 为空（绑定生效）
    const tPY = env.rt.opDelegate(env.B, { to: "A", intent: "PY 任务", workspace_root: PY }).task_id;
    const refused = busThrowOf(() => env.rt.opClaim(env.A, { task_id: tPY, workspace_root: PY, as_tag: "池章京甲" }));
    assert.equal(refused.code, "UNKNOWN_SESSION");
    assert.deepEqual((refused.details as { available_tags?: string[] }).available_tags, [], "PY 视角无可用池席（项目绑定）");
    // 本项目：PX 任务 + as_tag=池章京甲 → 放行（正路不受影响）
    const tPX = env.rt.opDelegate(env.B, { to: "A", intent: "PX 任务", workspace_root: PX }).task_id;
    assert.equal(env.rt.opClaim(env.A, { task_id: tPX, workspace_root: PX, as_tag: "池章京甲" }).ok, true, "本项目池席认领放行");
  } finally {
    fs.rmSync(env.root, { recursive: true, force: true });
  }
});

test("池9·junction 同形态认领（t-0061 §三 必改②）：点卯与认领走同一 realpath 归一收口", () => {
  const env = makePoolEnv();
  const realWs = path.join(env.root, "real-proj").replaceAll("\\", "/");
  fs.mkdirSync(realWs, { recursive: true });
  const linkWs = path.join(env.root, "link-proj").replaceAll("\\", "/");
  fs.symlinkSync(realWs, linkWs, "junction"); // junction 无需管理员权限；tmpdir 内建，随 root 清理
  try {
    // 点卯侧：normalizeWorkspaceRoot 解开 junction → workspace_key＝real 路径
    env.rt.join(env.A, linkWs);
    env.rt.opCheckin(env.A, { seat: "池章京甲", workspace: linkWs, session_id: "s-link" });
    const pool = loadPool(env.home, normalizePoolWsKey(realWs))!;
    assert.equal(pool.occupancy.length, 1, "occupancy 落 realpath 池（点卯侧解开 junction）");
    // 认领侧：同一 junction 形态 → normalizePoolWsKey 归一后同 key → 放行（修前裸串归一此处误拒）
    const st = env.rt.opStatus(env.A, { as_tag: "池章京甲", workspace_root: linkWs });
    assert.equal(st.you.agent_id, "A", "junction 形态认领放行（归一收口统一，t-0061 §三 probe71 场景）");
  } finally {
    try {
      fs.rmSync(linkWs, { force: true, recursive: true }); // 先拆 junction 本体再清 root（防 rmSync 跟链/残留）
    } catch {
      /* 已不存在 */
    }
    fs.rmSync(env.root, { recursive: true, force: true });
  }
});

test("测试卫生总闸（t-0061 §七.3）：盘根无 proj-* 残留、tmpdir 无本套件残留", () => {
  const dRoot = fs.existsSync("d:/") ? fs.readdirSync("d:/") : [];
  const projResidue = dRoot.filter((n) => /^proj/i.test(n));
  assert.deepEqual(projResidue, [], "D:\ 根不得残留 proj-* 测试目录（历史污染已于 t-0061 返工轮清零）");
  const residue = fs.readdirSync(os.tmpdir()).filter((n) => n.startsWith("bus-pool-"));
  assert.deepEqual(residue, [], "tmpdir 无 bus-pool-* 残留（本文件自清理）");
});

test("池10·池文件损坏不静默（t-0060 §五.2）：兜底重铸保入口＋告警留痕", () => {  const env = makePoolEnv();
  try {
    env.rt.join(env.A, env.ws);
    // 先正常领席产生 occupancy，再把池文件写坏（模拟磁盘异常）
    env.rt.opCheckin(env.A, { seat: "池章京甲", workspace: env.ws, session_id: "s-a" });
    const poolFile = poolPathOf(env.home, normalizePoolWsKey(env.ws)); // 用导出的真实命名方案（sanitize+hash8），手搓路径写不坏真池
    fs.writeFileSync(poolFile, "{ this is not json", "utf8");
    // 重新点席：入口不死（兜底重铸），但损坏必须告警
    const res = env.rt.opCheckin(env.A, { seat: "池参议", workspace: env.ws, session_id: "s-b" });
    assert.equal(res.ok, true, "坏池文件不锁死点卯入口");
    const pool = loadPool(env.home, normalizePoolWsKey(env.ws))!;
    assert.equal(pool.occupancy.length, 1, "干净重铸（原 occupancy 已丢失——告警必须可见）");
    assert.match(
      env.rt.reconcileWarnings.join("\n"),
      /池文件损坏.*已兜底重铸.*原 occupancy 丢失/,
      "损坏留痕不静默（t-0060 §五.2 建议）",
    );
  } finally {
    fs.rmSync(env.root, { recursive: true, force: true });
  }
});

test("池11·bus_seats 传 workspace_root（12-12 P1）：只列该区池；未铸池照列五默认池席且不落盘", () => {
  const env = makePoolEnv();
  try {
    env.rt.join(env.A, env.ws);
    env.rt.opCheckin(env.A, { seat: "池中书", workspace: env.ws, session_id: "s-seats" });
    const ws2 = path.join(path.dirname(env.ws), "ws2").replaceAll("\\", "/");
    fs.mkdirSync(ws2, { recursive: true });
    // ① 传本区：只列请求区的池
    const r1 = env.rt.opSeats(env.A, { workspace_root: env.ws });
    assert.equal(r1.pools.length, 1, "只列请求区的池（跨区不混显）");
    assert.equal(r1.pools[0]!.workspace_key, normalizePoolWsKey(env.ws));
    // ② 传未铸池区：列五默认池席（点卯选席的数据源），且预览不落盘
    const r2 = env.rt.opSeats(env.A, { workspace_root: ws2 });
    assert.equal(r2.pools.length, 1, "未铸池也列出该区（首点即铸的预览）");
    assert.deepEqual(
      r2.pools[0]!.seats.map((s) => s.seat),
      ["池中书", "池参议", "池章京甲", "池章京乙", "池访客"],
      "未铸池照列五默认池席",
    );
    assert.equal(fs.existsSync(poolPathOf(env.home, normalizePoolWsKey(ws2))), false, "预览不得落盘（首点才铸）");
    // ③ 不传：仍列全量已铸池（旧行为不破坏）
    const r3 = env.rt.opSeats(env.A);
    assert.ok(r3.pools.some((p) => p.workspace_key === r1.pools[0]!.workspace_key), "不传参数仍列全量池");
    assert.ok(!r3.pools.some((p) => p.workspace_key === normalizePoolWsKey(ws2)), "未铸池只按区预览，不进全量列表");
  } finally {
    fs.rmSync(env.root, { recursive: true, force: true });
  }
});
