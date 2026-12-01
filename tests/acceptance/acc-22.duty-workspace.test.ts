// acc-22.duty-workspace.test.ts — 当值×工作区维度（提案 v1 §2.1/§2.2/§4，御批 2026-11-17，参议审 t-0036 定案）
// 覆盖四处同改的验收断言（全部真断言防恒真）：
//   · store.ts：normDutyEntry 白名单存住 session_id/workspace/acting 三字段（t-0036 硬约束 1 实测三字段全丢的反向验证）
//   · store.ts：旧 5 字段条目仍解析（向后兼容，不升 schema_version）
//   · bus.ts opCheckin：代当分支——seal 不匹配无声明拒（文案点名 acting:true）／显式 acting:true 放行并记
//     agent_id=调用方＋acting===true（严格 boolean，"true" 字符串不认）
//   · bus.ts opCheckin：takeover 收窄为「同席×同工作区」——同席跨工作区不触发接印（并行合法）、
//     同席同工作区被占仍须 takeover；workspace 归一化为 registry 小写 key，比较走 normalizeKey（大小写不敏感）
//   · bus.ts opSeats：occupancy 数组化——多工作区同席条目全部可见（不再按 seat 取首条）
//   · tools.ts＋shim.mjs：bus_checkin schema 双份同步含 workspace/acting（硬约束 4）
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { setupAccEnv, cleanupAccEnv, T0, type AccEnv } from "./helpers.js";
import { loadDuty } from "../../server/src/store.js";
import { BusError } from "../../server/src/bus.js";
import { registerBusTools } from "../../server/src/tools.js";
import type { Runtime } from "../../server/src/bus.js";

const repoRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

// ── 合成编制（与 acc-16 同款：参议=bus-dsh、中书=bus-zcode；测试一律用临时目录）──
function validRosterDoc(): Record<string, unknown> {
  return {
    schema_version: 1,
    seats: [
      { seat: "参议", seal: "bus-dsh", duty: ["sort"], review: "L1-lead", resident: true },
      { seat: "中书", seal: "bus-zcode", duty: ["entry", "draft"], review: "none", resident: true },
    ],
    vacated: [],
  };
}
function writeSeatsFile(home: string, doc: unknown): void {
  fs.writeFileSync(path.join(home, "seats.json"), JSON.stringify(doc, null, 1), "utf8");
}

/** A=bus-dsh 封号（参议席本座）；B=bus-zcode 封号（中书席本座，认参议即代当场景） */
function setupWsDutyEnv(): AccEnv {
  const env = setupAccEnv([
    { id: "A", ide: "claude-code", token: "tok-A" },
    { id: "B", ide: "zcode", token: "tok-B" },
  ]);
  env.rt.principals.issued = [
    { ide: "claude-code", name: "bus-dsh", token: "tok-A", agent_id: "A", at: new Date(T0).toISOString() },
    { ide: "zcode", name: "bus-zcode", token: "tok-B", agent_id: "B", at: new Date(T0).toISOString() },
  ];
  env.rt.savePrincipals();
  writeSeatsFile(env.home, validRosterDoc());
  env.rt.join(env.principal("A"), env.ws("wsA"));
  env.rt.join(env.principal("B"), env.ws("wsB"));
  return env;
}

/** 断言 BusError 且命中 code；返回异常本体供细查 */
function busThrow(fn: () => unknown, code: string): BusError {
  try {
    fn();
  } catch (e) {
    assert.ok(e instanceof BusError, `应抛 BusError（实得 ${String(e)}）`);
    assert.equal(e.code, code, `错误码应为 ${code}，实得 ${e.code}：${e.message}`);
    return e;
  }
  throw new Error(`应抛 ${code} 但未抛`);
}

// ══════════════════════════════════════════════════════════════════════════
// a. store.ts：白名单三字段存住 ＋ 旧 5 字段条目兼容（四处同改之一）
// ══════════════════════════════════════════════════════════════════════════

test("W-a1 normDutyEntry 白名单存住 session_id/workspace/acting（t-0036 硬约束 1 反向验证：造表实测三字段不再丢）", () => {
  const env = setupWsDutyEnv();
  try {
    fs.writeFileSync(
      path.join(env.home, "duty.json"),
      JSON.stringify({
        schema_version: 1,
        duty: [
          {
            seat: "参议",
            seal: "bus-dsh",
            agent_id: "A",
            tag: "session-tag-demo",
            claimed_at: "2026-11-17T00:00:00.000Z",
            session_id: "sess_KEEP_ME",
            workspace: "d:/ws/a",
            acting: true,
          },
        ],
        superseded: [],
      }),
      "utf8",
    );
    env.restart();
    const disk = loadDuty(env.home);
    const e = disk.duty[0]!;
    assert.equal(e.session_id, "sess_KEEP_ME", "session_id 不得被白名单丢弃（P2 桥路由全靠它）");
    assert.equal(e.workspace, "d:/ws/a", "workspace 不得被白名单丢弃");
    assert.equal(e.acting, true, "acting 不得被白名单丢弃");
    // 严格 boolean：字符串 "true"／false 不认（t-0036 意见 3／待审点①双侧口径的 server 侧）
    fs.writeFileSync(
      path.join(env.home, "duty.json"),
      JSON.stringify({
        schema_version: 1,
        duty: [{ seat: "参议", seal: "bus-dsh", agent_id: "A", tag: "t2", claimed_at: "", acting: "true" }],
        superseded: [],
      }),
      "utf8",
    );
    env.restart();
    const e2 = loadDuty(env.home).duty[0]!;
    assert.notEqual(e2.acting, "true", "acting 字符串不得原样透传");
    assert.notEqual(e2.acting, true, "acting=\"true\" 不得被 truthy 当真");
    assert.equal("acting" in e2 ? e2.acting : undefined, undefined, "非 true 值一律不保留 acting 字段");
  } finally {
    cleanupAccEnv(env);
  }
});

test("W-a2 旧 5 字段条目仍解析（存量兼容，不升 schema_version）：loadDuty/opSeats/幂等点卯全链不回归", () => {
  const env = setupWsDutyEnv();
  try {
    fs.writeFileSync(
      path.join(env.home, "duty.json"),
      JSON.stringify({
        schema_version: 1,
        duty: [{ seat: "参议", seal: "bus-dsh", agent_id: "A", tag: "dsh-20251009-a", claimed_at: "2025-10-09T00:00:00.000Z" }],
        superseded: [],
      }),
      "utf8",
    );
    env.restart();
    const disk = loadDuty(env.home);
    assert.equal(disk.duty.length, 1, "旧条目不丢");
    assert.equal(disk.dropped, undefined, "旧条目不计畸形");
    const e = disk.duty[0]!;
    assert.equal(e.session_id, undefined);
    assert.equal(e.workspace, undefined);
    assert.equal(e.acting, undefined);
    const A = env.principal("A");
    const s = env.rt.opSeats(A);
    assert.equal(s.seats.find((x) => x.seat === "参议")!.occupancy[0]!.tag, "dsh-20251009-a", "旧条目占用视图完好");
    // 旧条目（无 workspace）下重复点卯＝幂等沿用（sameWs undefined===undefined，老语义不回归）
    const c = env.rt.opCheckin(A, { seat: "参议" });
    assert.equal(c.ok, true);
    assert.equal(c.tag, "dsh-20251009-a", "旧条目幂等沿用原 tag");
    assert.equal(env.rt.duty.duty.length, 1, "不新增条目");
  } finally {
    cleanupAccEnv(env);
  }
});

// ══════════════════════════════════════════════════════════════════════════
// b. bus.ts opCheckin：代当分支（提案 §2.2 案 a）
// ══════════════════════════════════════════════════════════════════════════

test("W-b1 代当拒绝：seal 不匹配且无 acting 声明 → 拒绝，文案点名「非本席封号须显式 acting:true 代当」", () => {
  const env = setupWsDutyEnv();
  try {
    const B = env.principal("B"); // 封号 bus-zcode，认参议（bus-dsh 席）＝seal 不匹配
    const err = busThrow(() => env.rt.opCheckin(B, { seat: "参议", workspace: env.ws("wsB") }), "VALIDATION_ERROR");
    assert.match(err.message, /非本席封号须显式 acting:true 代当/, "错误信息必须说明代当出口（机器不哑吞）");
    assert.equal(env.rt.duty.duty.length, 0, "拒绝后不留条目");
  } finally {
    cleanupAccEnv(env);
  }
});

test("W-b2 代当放行：显式 acting:true → 放行，条目记 agent_id=调用方＋acting 严格 === true", () => {
  const env = setupWsDutyEnv();
  try {
    const B = env.principal("B");
    const c = env.rt.opCheckin(B, { seat: "参议", workspace: env.ws("wsB"), acting: true });
    assert.equal(c.ok, true, "显式代当放行");
    const e = c.duty.find((d) => d.tag === c.tag)!;
    assert.equal(e.agent_id, "B", "代当留名：agent_id=调用方（非席位封号主人）");
    assert.equal(e.acting, true, "条目记 acting=true");
    assert.ok(typeof e.acting === "boolean" && e.acting === true, "acting 必须是真 boolean true（严格 === true）");
    assert.equal(e.seal, "bus-dsh", "seal 仍是席位封号（条目忠实记录席位）");
    // 重启后 acting 仍在（落盘往返不丢）
    env.restart();
    const disk = loadDuty(env.home);
    assert.equal(disk.duty.find((d) => d.tag === c.tag)!.acting, true, "代当标记落盘存活");
  } finally {
    cleanupAccEnv(env);
  }
});

test("W-b3 代当严格 boolean：acting=\"true\"（字符串）不认——仍拒绝", () => {
  const env = setupWsDutyEnv();
  try {
    const B = env.principal("B");
    const err = busThrow(
      () => env.rt.opCheckin(B, { seat: "参议", acting: "true" as unknown as boolean }),
      "VALIDATION_ERROR",
    );
    assert.match(err.message, /acting:true/, "字符串 \"true\" 不放行（truthy 误判防线）");
    assert.equal(env.rt.duty.duty.length, 0);
    // acting:false 同拒
    busThrow(() => env.rt.opCheckin(B, { seat: "参议", acting: false }), "VALIDATION_ERROR");
    assert.equal(env.rt.duty.duty.length, 0);
  } finally {
    cleanupAccEnv(env);
  }
});

test("W-b4 封号匹配时 acting:true 不误标：本座点卯条目不带 acting（代当只属例外口径）", () => {
  const env = setupWsDutyEnv();
  try {
    const A = env.principal("A");
    const c = env.rt.opCheckin(A, { seat: "参议", acting: true });
    assert.equal(c.ok, true);
    const e = c.duty.find((d) => d.tag === c.tag)!;
    assert.equal(e.agent_id, "A");
    assert.equal(e.acting, undefined, "seal 匹配＝正常点卯，不记代当徽");
  } finally {
    cleanupAccEnv(env);
  }
});

// ══════════════════════════════════════════════════════════════════════════
// c. bus.ts opCheckin：takeover 收窄为「同席×同工作区」（提案 §2.2；normalizeKey 比较）
// ══════════════════════════════════════════════════════════════════════════

test("W-c1 同席跨工作区不 takeover：同人跨工作区并行点卯各生成各的 tag，不触发接印", () => {
  const env = setupWsDutyEnv();
  try {
    const A = env.principal("A");
    const stamp = new Date(T0);
    const pad = (n: number): string => String(n).padStart(2, "0");
    const d = `${stamp.getFullYear()}${pad(stamp.getMonth() + 1)}${pad(stamp.getDate())}`;
    const cA = env.rt.opCheckin(A, { seat: "参议", workspace: env.ws("wsA") });
    assert.equal(cA.tag, `dsh-${d}-a`);
    assert.equal(cA.takeover, false);
    // 同席同人跨工作区：不需 takeover，序号推进到 b（nextTagSuffix 遍历全表不筛 workspace，不撞车）
    const cB = env.rt.opCheckin(A, { seat: "参议", workspace: env.ws("wsB") });
    assert.equal(cB.ok, true, "跨工作区并行合法（不需 takeover）");
    assert.equal(cB.takeover, false);
    assert.equal(cB.tag, `dsh-${d}-b`, "序号推进不撞车");
    assert.equal(env.rt.duty.duty.length, 2, "两条并存");
    assert.equal(env.rt.duty.superseded.length, 0, "不产生接印留痕");
    // 条目 workspace 写归一化小写 key（registry 同款）
    const keys = env.rt.duty.duty.map((x) => x.workspace).sort();
    const wsAKey = env.ws("wsA").replace(/\\/g, "/").toLowerCase();
    const wsBKey = env.ws("wsB").replace(/\\/g, "/").toLowerCase();
    assert.deepEqual(keys, [wsAKey, wsBKey].sort(), "workspace 必须是归一化小写 key，非原始路径");
    // 幂等仍按 workspace 维度：对 wsA 再点卯沿用 cA.tag（sameWs 命中 own），不生成 c
    const cAgain = env.rt.opCheckin(A, { seat: "参议", workspace: env.ws("wsA") });
    assert.equal(cAgain.tag, cA.tag, "同席同工作区重复点卯＝幂等沿用");
    assert.equal(env.rt.duty.duty.length, 2, "仍两条");
  } finally {
    cleanupAccEnv(env);
  }
});

test("W-c2 workspace 比较走 normalizeKey：同目录不同大小写写法＝同一工作区（幂等命中，非新条目）", () => {
  const env = setupWsDutyEnv();
  try {
    const A = env.principal("A");
    const realWs = env.ws("wsA"); // 真实目录（Windows 下盘符大写、大小写混合）
    const c1 = env.rt.opCheckin(A, { seat: "参议", workspace: realWs });
    assert.equal(c1.ok, true);
    // 全大写盘符＋全大写路径指向同一目录 → 归一化后同 key → 幂等沿用，不得生成第二条
    const upper = realWs.toUpperCase();
    const c2 = env.rt.opCheckin(A, { seat: "参议", workspace: upper });
    assert.equal(c2.ok, true);
    assert.equal(c2.tag, c1.tag, "normalizeKey 后同 key＝幂等沿用（禁止原始字符串相等比较）");
    assert.equal(env.rt.duty.duty.length, 1, "不得因大小写漂移分裂成两条");
    const e = env.rt.duty.duty[0]!;
    assert.equal(e.workspace, e.workspace!.toLowerCase(), "条目 workspace 落盘即小写 key");
    assert.equal(e.workspace, realWs.replace(/\\/g, "/").toLowerCase());
  } finally {
    cleanupAccEnv(env);
  }
});

test("W-c3 同席同工作区被占（他人代当）须 takeover：无声明拒、显式 takeover 接印并把旧条目移入 superseded", () => {
  const env = setupWsDutyEnv();
  try {
    const A = env.principal("A");
    const B = env.principal("B");
    const cA = env.rt.opCheckin(A, { seat: "参议", workspace: env.ws("wsA") });
    // B 代当参议、同 workspace：同席×同工作区被占 → 无 takeover 拒绝
    const err = busThrow(
      () => env.rt.opCheckin(B, { seat: "参议", workspace: env.ws("wsA"), acting: true }),
      "VALIDATION_ERROR",
    );
    assert.match(err.message, /takeover:true/, "接印须显式 takeover:true 的文案仍在");
    // 显式 takeover → 接印成功；旧条目（A 的 wsA 条目）进 superseded
    const cT = env.rt.opCheckin(B, { seat: "参议", workspace: env.ws("wsA"), acting: true, takeover: true });
    assert.equal(cT.ok, true);
    assert.equal(cT.takeover, true);
    assert.equal(env.rt.duty.superseded.length, 1);
    assert.equal(env.rt.duty.superseded[0]!.tag, cA.tag);
    assert.equal(env.rt.duty.duty.length, 1, "同工作区只留新条目");
    const e = env.rt.duty.duty[0]!;
    assert.equal(e.agent_id, "B");
    assert.equal(e.acting, true, "接印的代当条目仍记 acting=true");
    // 跨工作区那条不受接印影响（A 若在 wsB 的条目独立存活）——本例 A 只在 wsA，跳过
  } finally {
    cleanupAccEnv(env);
  }
});

// ══════════════════════════════════════════════════════════════════════════
// d. bus.ts opSeats：occupancy 数组化（t-0036 意见 1：多工作区同席全部可见）
// ══════════════════════════════════════════════════════════════════════════

test("W-d1 opSeats occupancy：同席两条（跨工作区）全部可见，不再按 seat 取首条静默漏显示", () => {
  const env = setupWsDutyEnv();
  try {
    const A = env.principal("A");
    const B = env.principal("B");
    const cA = env.rt.opCheckin(A, { seat: "参议", workspace: env.ws("wsA") });
    const cB = env.rt.opCheckin(A, { seat: "参议", workspace: env.ws("wsB") });
    void cB;
    const s = env.rt.opSeats(A);
    const canyi = s.seats.find((x) => x.seat === "参议")!;
    assert.equal(canyi.occupancy.length, 2, "同席两条全部可见");
    const wsBKey = env.ws("wsB").replace(/\\/g, "/").toLowerCase();
    const tagB = env.rt.duty.duty.find((x) => x.workspace === wsBKey)!.tag;
    assert.deepEqual(
      canyi.occupancy.map((x) => x.tag).sort(),
      [cA.tag, tagB].sort(),
      "occupancy 不得只显示首条",
    );
    assert.ok(canyi.occupancy.every((x) => typeof x.workspace === "string" && x.workspace !== ""), "每条带 workspace 维度");
    // 代当条目在 seats 视图里 acting 可见（面板/审计依据）
    const cAct = env.rt.opCheckin(B, { seat: "参议", workspace: path.join(env.root, "wsC"), acting: true });
    const s2 = env.rt.opSeats(A);
    const occ = s2.seats.find((x) => x.seat === "参议")!.occupancy;
    assert.equal(occ.length, 3);
    assert.equal(occ.find((x) => x.tag === cAct.tag)!.acting, true, "代当条目 acting=true 在占用视图可见");
    // 中书席仍空
    assert.equal(s2.seats.find((x) => x.seat === "中书")!.occupancy.length, 0);
  } finally {
    cleanupAccEnv(env);
  }
});

// ══════════════════════════════════════════════════════════════════════════
// e. tools.ts＋shim.mjs：bus_checkin schema 双份同步（硬约束 4）——新入参 workspace/acting
// ══════════════════════════════════════════════════════════════════════════

test("W-e1 bus_checkin 工具 schema 双侧都收 workspace/acting（shim 漏改＝参数被静默剥除，此处必须真红）", async () => {
  // ① tools.ts 侧：假 McpServer 捕获 registerTool
  const captured = new Map<string, { inputSchema: { shape: Record<string, unknown> } }>();
  const fakeMcp = {
    registerTool(name: string, cfg: { inputSchema: { shape: Record<string, unknown> } }): void {
      captured.set(name, cfg);
    },
  };
  registerBusTools(fakeMcp as Parameters<typeof registerBusTools>[0], () => null as unknown as Runtime);
  const tsKeys = Object.keys(captured.get("bus_checkin")!.inputSchema.shape).sort();
  // ② shim.mjs 侧：动态 import 其 export 的 schemas 表（NO_SERVE 守卫 env 只属于 acc-16 进程，
  //    本进程无该 env 时 shim 会尝试连总线——故给它一个无 bus 的 home 并设守卫）
  process.env["AGENT_BUS_SHIM_NO_SERVE"] = "1";
  const shimHome = fs.mkdtempSync(path.join(os.tmpdir(), "acc22-shimhome-"));
  const prevHome = process.env["AGENT_BUS_HOME"];
  process.env["AGENT_BUS_HOME"] = shimHome;
  try {
    const shimUrl = pathToFileURL(path.join(repoRoot, "server", "src", "shim.mjs")).href;
    const shimMod = (await import(shimUrl)) as { schemas: Record<string, { shape: Record<string, unknown> }> };
    const shimKeys = Object.keys(shimMod.schemas["bus_checkin"]!.shape).sort();
    assert.deepEqual(tsKeys, ["acting", "client_cwd", "seat", "session_id", "tag", "takeover", "workspace"], "tools.ts bus_checkin 七入参（解析层拟案 v2 加 client_cwd——全工具同键，双 schema 一致性 P2-a）");
    assert.deepEqual(shimKeys, tsKeys, "shim 与 tools 键集合完全相同（双份同步硬约束 4）");
    // 解析层拟案 v2（L1 t-0124 脆面 1）：键集合一致性断言扩到**全部工具**——shim withClientCwd 是
    // 循环批量注入、tools.ts 逐工具手写，形态不对称（手写侧易漏）——逐对 deepEqual 一行循环钉死。
    const toolsCapturedAll = captured as Map<string, { inputSchema: { shape: Record<string, unknown> } }>;
    let checkedPairs = 0;
    for (const [tname, tschema] of toolsCapturedAll) {
      const shimShape = shimMod.schemas[tname]?.shape;
      assert.ok(shimShape !== undefined, `shim 缺工具 ${tname}`);
      assert.deepEqual(
        Object.keys(shimShape).sort(),
        Object.keys(tschema.inputSchema.shape).sort(),
        `${tname} 键集合 shim≡tools（双份同步硬约束 4 全工具版）`,
      );
      checkedPairs += 1;
    }
    assert.equal(checkedPairs, 11, "11 工具全部过键集合断言");
    // P-0 件 0（t-0046 硬冲突 1）反转旧断言：session_id 现在必须进 checkin 入参——
    // 它是桥投递的唯一依据，P2 单表化前不进条目＝桥读 duty.json 恒 blocked（全域投递停摆）
    assert.ok("session_id" in shimMod.schemas["bus_checkin"]!.shape, "session_id 进 checkin 入参（P-0 件 0：桥投递唯一依据，旧「P1 承载」口径废止）");
    assert.ok("session_id" in captured.get("bus_checkin")!.inputSchema.shape, "tools.ts 同上");
  } finally {
    if (prevHome === undefined) delete process.env["AGENT_BUS_HOME"];
    else process.env["AGENT_BUS_HOME"] = prevHome;
    fs.rmSync(shimHome, { recursive: true, force: true });
  }
});
