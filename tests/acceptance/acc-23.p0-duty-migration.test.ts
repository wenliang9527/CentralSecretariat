// acc-23.p0-duty-migration.test.ts — P-0 当值表单化迁移（《P-0当值表单化迁移提案-v1》§3 验收断言）
// 参议两轮审（t-0046 硬冲突 1/2＋t-0047 新发现 1/2）钉死用例：
//   · 断言 1/9：迁移字段存活——bridge_seen_at/superseded_reason 原样、superseded_at→at、
//     superseded_by→retired_by（by＝接手者语义不被污染，t-0047 新发现 1）
//   · 断言 4（B）：并集迁移——P2 已有 1 条＋P1 三条（访客同键 acting:true、claimed_at 不同）→
//     迁后恰 3 条、同键以 P1 为准（真机形状，t-0046 硬冲突 2）
//   · 断言 5（C）：注入写失败 → duty.json 字节不变、on-duty.json 未改名（「先写 P2 再改名 P1」铁律）
//   · 断言 2：竞态——桥式写入 duty.json 后，opCheckin（requirePrincipal 统一钩子 reload）不覆盖桥写入
//   · 件 0：session_id 进条目＋两幂等分支（own 沿用／显式 tag selfEntry）重复点卯可更新
//   · 件 3 写护栏：磁盘新于内存时 saveDuty 抛 DUTY_CONCURRENT_WRITE（t-0046 一般 4／R-e）
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { SCHEMA_VERSION, writeJsonAtomic, loadDuty, migrateOnDutyToDuty } from "../../server/src/store.js";
import { createRuntime, BusError, type Runtime, type Principal } from "../../server/src/bus.js";
import { T0 } from "./helpers.js";

/** 最小 home（principals 一人）＋可选预置 P1/P2——迁移发生在 createRuntime 内，故预置必须先于它 */
function makeHomeWithP1(opts: { p1?: object; p2?: object } = {}): { root: string; home: string; rt: Runtime; principal: Principal } {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "bus-p0-"));
  const home = path.join(root, "home");
  fs.mkdirSync(home, { recursive: true });
  const token = "tok-A";
  writeJsonAtomic(path.join(home, "principals.json"), {
    schema_version: SCHEMA_VERSION,
    principals: [
      {
        agent_id: "A",
        token_hash: createHash("sha256").update(token, "utf8").digest("hex"),
        ide: "zcode",
        cursor: 0,
        workspace_roots: [],
        joined: false,
        created_at: new Date(T0).toISOString(),
        schema_version: SCHEMA_VERSION,
      },
    ],
    issued: [
      { ide: "zcode", name: "bus-zcode", token, agent_id: "A", at: new Date(T0).toISOString() },
      // V2 需要 bus-dsh 封号在册（参议席的 seal；本 principal 持双封号＝代当测试同款姿势）
      { ide: "dsh", name: "bus-dsh", token: "tok-dsh", agent_id: "A", at: new Date(T0).toISOString() },
    ],
  });
  if (opts.p1 !== undefined) writeJsonAtomic(path.join(home, "on-duty.json"), opts.p1);
  if (opts.p2 !== undefined) writeJsonAtomic(path.join(home, "duty.json"), opts.p2);
  const rt = createRuntime({ home, now: () => T0 });
  rt.load();
  const principal = rt.findPrincipal(token)!;
  return { root, home, rt, principal };
}

function cleanup(root: string): void {
  fs.rmSync(root, { recursive: true, force: true });
}

/** 真机形状 P1：中书/参议（可路由 DSH 形状）＋桥挂印 superseded 三件全带 */
function realShapeP1(): object {
  return {
    schema_version: 1,
    duty: [
      {
        seat: "中书", seal: "bus-zcode", agent_id: "zc-demo", tag: "session-tag-demo",
        workspace: "<repo 根>",
        session_id: "sess-de-00003", session: "zcode 常驻", claimed_at: "2026-11-16T00:11:07.000Z",
        bridge_seen_at: "2026-11-17T08:13:57.516Z",
      },
      {
        seat: "参议", seal: "bus-dsh", agent_id: "dsh-demo", tag: "session-tag-demo",
        workspace: "<repo 根>",
        session_id: "session-de-00001", session: "DSH 常驻", claimed_at: "2026-11-16T00:18:40.000Z",
        bridge_seen_at: "2026-11-17T08:13:57.516Z",
      },
    ],
    superseded: [
      {
        seat: "访客", seal: "bus-kimi", agent_id: "zc-demo", tag: "session-tag-demo",
        workspace: "<工作区根>/vibe-coding/keyuser",
        superseded_reason: "休眠超时自动失位（bridge_seen_at 心跳超 6h）——桥自动挂印",
        superseded_at: "2026-11-17T10:00:00.000Z",
        superseded_by: "bridge-idle",
      },
    ],
  };
}

test("P-0 断言 1/9：迁移字段存活——bridge_seen_at 原样、superseded_at→at、superseded_by→retired_by（by 不被污染）", () => {
  const { root, home } = makeHomeWithP1({ p1: realShapeP1() });
  try {
    const duty = loadDuty(home);
    assert.equal(duty.duty.length, 2, "两条在职全部迁入");
    const zc = duty.duty.find((d) => d.seat === "中书")!;
    assert.equal(zc.bridge_seen_at, "2026-11-17T08:13:57.516Z", "bridge_seen_at 原值存活（白名单已同扩，不被 norm 丢弃）");
    assert.equal(zc.session_id, "sess-de-00003", "session_id 随条目迁入（桥路由依据）");
    assert.equal(duty.superseded.length, 1, "superseded 合并追加");
    const s = duty.superseded[0];
    assert.equal(s.superseded_reason, "休眠超时自动失位（bridge_seen_at 心跳超 6h）——桥自动挂印", "superseded_reason 原名保留");
    assert.equal(s.at, "2026-11-17T10:00:00.000Z", "superseded_at → at（挂印时刻非空）");
    assert.equal(s.retired_by, "bridge-idle", "superseded_by → retired_by（执行者落款非空）");
    assert.equal(s.by, "", "by（接手者语义）不被污染——t-0047 新发现 1 的核心断言");
    assert.ok(!fs.existsSync(path.join(home, "on-duty.json")), "P1 退役（已改名）");
    assert.ok(fs.existsSync(path.join(home, ".migrated-on-duty.json")), "留底不删（W4 同哲学）");
  } finally {
    cleanup(root);
  }
});

test("P-0 断言 4（B）：并集迁移——P2 已有 1 条＋P1 三条（访客同键 acting:true、claimed_at 不同）→ 恰 3 条，同键以 P1 为准", () => {
  const p1 = realShapeP1() as { duty: Record<string, unknown>[] };
  // 访客条目对齐真机（acting:true 代当；claimed_at 与 P2 侧不同——同键合并 vs 覆盖的最易错分支）
  p1.duty.push({
    seat: "访客", seal: "bus-kimi", agent_id: "zc-demo", tag: "session-tag-demo",
    workspace: "<工作区根>/vibe-coding/keyuser",
    session_id: "sess-de-00100", claimed_at: "2026-11-17T04:01:10.000Z", acting: true,
    bridge_seen_at: "2026-11-17T07:28:39.551Z",
  });
  const p2 = {
    schema_version: SCHEMA_VERSION,
    duty: [
      {
        seat: "访客", seal: "bus-kimi", agent_id: "A", tag: "session-tag-demo",
        workspace: "<工作区根>/vibe-coding/keyuser",
        claimed_at: "2026-11-17T02:00:00.000Z", acting: true,
      },
    ],
    superseded: [],
  };
  const { root, home, rt } = makeHomeWithP1({ p1, p2 });
  try {
    const duty = loadDuty(home);
    assert.equal(duty.duty.length, 3, "P2 恰 3 条（不是 1 条残留、不是 4 条重复）");
    const guest = duty.duty.find((d) => d.seat === "访客")!;
    assert.equal(guest.tag, "session-tag-demo", "同键以 P1 为准（tag 随 P1）");
    assert.equal(guest.claimed_at, "2026-11-17T04:01:10.000Z", "claimed_at 随 P1（P2 侧 02:00 被替换）");
    assert.equal(guest.acting, true, "acting:true 语义随 P1 保留（代当可见）");
    assert.equal(guest.session_id, "sess-de-00100", "session_id 随 P1（可路由）");
    const warnings = rt.reconcileWarnings.join("\n");
    assert.ok(warnings.includes("P-0 迁移"), "迁移清单进 reconcileWarnings（bus_status 可见）");
    assert.ok(warnings.includes("迁入") || warnings.includes("同键以 P1 为准"), "清单含迁入/同键行");
  } finally {
    cleanup(root);
  }
});

test("P-0 断言 5（C）：注入写失败 → duty.json 字节不变、on-duty.json 未被改名（先写 P2 再改名 P1 铁律）", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "bus-p0-rollback-"));
  const home = path.join(root, "home");
  fs.mkdirSync(home, { recursive: true });
  try {
    // 预置：P2 已有内容（迁移会并集合并后重写）＋P1 两条
    const preP2 = { schema_version: SCHEMA_VERSION, duty: [], superseded: [] };
    writeJsonAtomic(path.join(home, "duty.json"), preP2);
    const p2Before = fs.readFileSync(path.join(home, "duty.json"), "utf8");
    writeJsonAtomic(path.join(home, "on-duty.json"), realShapeP1());
    assert.throws(() => migrateOnDutyToDuty(home, { failWrite: true }), /injected-write-failure/, "注入写失败应抛出");
    assert.equal(fs.readFileSync(path.join(home, "duty.json"), "utf8"), p2Before, "duty.json 字节不变");
    assert.ok(fs.existsSync(path.join(home, "on-duty.json")), "on-duty.json 未被改名（顺序铁律：P2 没写成功就不退役 P1）");
    assert.ok(!fs.existsSync(path.join(home, ".migrated-on-duty.json")));
  } finally {
    cleanup(root);
  }
});

test("P-0 断言 2：桥式写入 duty.json 后，opCheckin（统一钩子 reload）不覆盖桥写入", async () => {
  const { root, home, rt, principal } = makeHomeWithP1();
  try {
    // 写 seats（opCheckin 需编制）；然后模拟桥写 duty.json（带 bridge_seen_at 的条目）
    fs.writeFileSync(
      path.join(home, "seats.json"),
      // 与 acc-22 validRosterDoc 同款：参议席（L1-lead 恰一，V4）＋中书席（V6 结构性不变式）
      JSON.stringify({
        schema_version: 1,
        seats: [
          { seat: "参议", seal: "bus-dsh", duty: ["sort"], review: "L1-lead", resident: true },
          { seat: "中书", seal: "bus-zcode", duty: ["entry", "draft"], review: "none", resident: true },
        ],
        vacated: [],
      }),
      "utf8",
    );
    const bridgeDoc = {
      schema_version: SCHEMA_VERSION,
      duty: [
        {
          seat: "参议", seal: "bus-dsh", agent_id: "dsh-demo", tag: "session-tag-demo",
          workspace: "d:/ws", session_id: "session-de-00001", claimed_at: "2026-11-16T00:18:40.000Z",
          bridge_seen_at: "2026-11-17T08:13:57.516Z",
        },
      ],
      superseded: [],
    };
    writeJsonAtomic(path.join(home, "duty.json"), bridgeDoc);
    await new Promise((r) => setTimeout(r, 10)); // 确保 mtime 确实前进（护栏与 reload 都靠它）
    // reload 钩子在 requirePrincipal（MCP 入口层）；测试直调 op 层须显式触发——语义同「工具调用前」
    rt.reloadDutyIfChanged();
    rt.opCheckin(principal, { seat: "中书", workspace: "d:/WS", session_id: "sess_new" });
    const duty = loadDuty(home);
    assert.equal(duty.duty.length, 2, "桥条目与点卯条目共存（桥写入未被覆盖）");
    const bridgeEntry = duty.duty.find((d) => d.seat === "参议")!;
    assert.equal(bridgeEntry.bridge_seen_at, "2026-11-17T08:13:57.516Z", "桥的心跳字段存活（reload 生效，未拿旧内存态覆盖）");
    const mine = duty.duty.find((d) => d.seat === "中书")!;
    assert.equal(mine.session_id, "sess_new", "点卯 session_id 写入条目（件 0）");
    assert.equal(mine.workspace, "d:/ws", "workspace 归一化 key（大小写不敏感）");
  } finally {
    cleanup(root);
  }
});

test("P-0 件 0：两幂等分支重复点卯可更新 session_id（own 沿用分支＋显式 tag selfEntry 分支）", () => {
  const { root, home, rt, principal } = makeHomeWithP1();
  try {
    fs.writeFileSync(
      path.join(home, "seats.json"),
      // 与 acc-22 validRosterDoc 同款：参议席（L1-lead 恰一，V4）＋中书席（V6 结构性不变式）
      JSON.stringify({
        schema_version: 1,
        seats: [
          { seat: "参议", seal: "bus-dsh", duty: ["sort"], review: "L1-lead", resident: true },
          { seat: "中书", seal: "bus-zcode", duty: ["entry", "draft"], review: "none", resident: true },
        ],
        vacated: [],
      }),
      "utf8",
    );
    // 路径一：省略 tag（own 沿用分支）——第一次写入 sid-A，重复点卯带 sid-B → 条目更新
    rt.opCheckin(principal, { seat: "中书", workspace: "d:/ws", session_id: "sess-old" });
    rt.opCheckin(principal, { seat: "中书", workspace: "d:/ws", session_id: "sess-new" });
    let mine = loadDuty(home).duty.find((d) => d.seat === "中书")!;
    assert.equal(mine.session_id, "sess-new", "own 沿用分支：重复点卯更新 session_id（重启换会话场景）");
    // 路径二：显式 tag（selfEntry 分支）——用参议席（同席显式新 tag 会撞接印判定，非幂等；
    // selfEntry 要求同人同 tag 同席，席须空闲）
    rt.opCheckin(principal, { seat: "参议", tag: "dsh-fix-1", workspace: "d:/ws", session_id: "s1" });
    rt.opCheckin(principal, { seat: "参议", tag: "dsh-fix-1", workspace: "d:/ws", session_id: "s2" });
    mine = loadDuty(home).duty.find((d) => d.tag === "dsh-fix-1")!;
    assert.equal(mine.session_id, "s2", "selfEntry 分支：显式 tag 重复点卯同样更新");
  } finally {
    cleanup(root);
  }
});

test("P-0 件 3 写护栏：磁盘新于内存时 saveDuty 抛 DUTY_CONCURRENT_WRITE（不覆盖桥）", async () => {
  const { root, home, rt, principal } = makeHomeWithP1();
  try {
    fs.writeFileSync(
      path.join(home, "seats.json"),
      // 与 acc-22 validRosterDoc 同款：参议席（L1-lead 恰一，V4）＋中书席（V6 结构性不变式）
      JSON.stringify({
        schema_version: 1,
        seats: [
          { seat: "参议", seal: "bus-dsh", duty: ["sort"], review: "L1-lead", resident: true },
          { seat: "中书", seal: "bus-zcode", duty: ["entry", "draft"], review: "none", resident: true },
        ],
        vacated: [],
      }),
      "utf8",
    );
    rt.opCheckin(principal, { seat: "中书", workspace: "d:/ws", session_id: "sess-a" }); // 建立 rt 内存基线（dutyMtime 同步）
    // 模拟桥在 rt 认知之外写盘（不经过 reload）
    const bridgeDoc = {
      schema_version: SCHEMA_VERSION,
      duty: [
        ...loadDuty(home).duty,
        {
          seat: "参议", seal: "bus-dsh", agent_id: "dsh-demo", tag: "session-tag-demo",
          workspace: "d:/ws", session_id: "session-de-00001", claimed_at: "2026-11-16T00:18:40.000Z",
          bridge_seen_at: "2026-11-17T08:13:57.516Z",
        },
      ],
      superseded: [],
    };
    writeJsonAtomic(path.join(home, "duty.json"), bridgeDoc);
    await new Promise((r) => setTimeout(r, 10));
    assert.throws(
      () => rt.saveDuty(),
      (e: unknown) => e instanceof BusError && e.code === "DUTY_CONCURRENT_WRITE",
      "磁盘新于内存 → 放弃写并报错（宁可不写，不覆盖桥）",
    );
    // 护栏后正常路径：显式 reload（同上分层语义）→ 写成功且桥条目共存
    rt.reloadDutyIfChanged();
    rt.opCheckin(principal, { seat: "参议", tag: "dsh-fix-2", workspace: "d:/ws", session_id: "sess-b", takeover: true }); // 桥条目（他人 tag）在场＝接印场景
    const duty = loadDuty(home);
    assert.equal(duty.duty.length, 2, "护栏后重试成功");
    // 桥条目被接印（takeover）＝移入 superseded 留痕（opCheckin 接印语义；其心跳随条目退役，不再进 duty 面）
    assert.ok(duty.superseded.some((x) => x.tag === "session-tag-demo"), "被接印的桥条目在 superseded 留痕");
  } finally {
    cleanup(root);
  }
});
