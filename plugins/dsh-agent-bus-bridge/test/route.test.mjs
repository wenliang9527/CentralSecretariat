// route.test.mjs — 桥 v0.5 投递路由（P1 当值制，t-0028）
//
// 提案：docs/点卯当值制与会话维度提案-v1.md §3.1、§3.3
// 两级规则（中书 t-0028 intent 明列）：
//   ① 无任何当值条目 → 回落 config.sessionId 且日志留痕
//   ② 有条目但 session_id 缺失/不可路由 → 跳过该条目，**绝不回落**，留诊断
//   ③ 两种情况均留诊断
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import {
  ON_DUTY_SCHEMA_VERSION,
  ROUTE_SOURCE,
  defaultOnDutyPath,
  isRoutableSessionId,
  loadRoute,
  normalizeDuty,
  normalizeWsKey,
  readOnDuty,
  resolveRoute,
} from "../src/route.js";
import { runTick } from "../src/tick.js";
import { emptyState } from "../src/state.js";

const ME = "dsh-demo";
const CFG_SESSION = "session-config0000-0000-0000-000000000000";
const DUTY_SESSION = "session-onduty1111-1111-1111-111111111111";

/** 造一份当值表文档。 */
function dutyDoc(duty, over = {}) {
  return { schema_version: ON_DUTY_SCHEMA_VERSION, duty, superseded: [], ...over };
}

/** 一条可路由的当值条目。 */
function dutyRow(over = {}) {
  return {
    seat: "参议",
    seal: "bus-dsh",
    agent_id: ME,
    tag: "session-tag-demo",
    session_id: DUTY_SESSION,
    session: "参议当值会话",
    claimed_at: "2026-11-15T15:00:00.000Z",
    ...over,
  };
}

function tmpDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bridge-route-"));
  return { dir, file: path.join(dir, "on-duty.json"), cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(value), "utf8");
}

// ── 一、会话 id 形状判定 ──────────────────────────────────────────────────

test("isRoutableSessionId：只认 session- 前缀的合法形状", () => {
  assert.equal(isRoutableSessionId("session-abc123"), true);
  assert.equal(isRoutableSessionId("session-de-00001-7a41-4dbe-a30c-3ffb4a1f1b6d"), true);
  assert.equal(isRoutableSessionId("  session-abc  "), true, "两侧空白容忍");
  assert.equal(isRoutableSessionId(""), false);
  assert.equal(isRoutableSessionId("   "), false);
  assert.equal(isRoutableSessionId("abc123"), false, "无前缀＝不可路由（不猜）");
  assert.equal(isRoutableSessionId("session-"), false, "前缀后必须有内容");
  assert.equal(isRoutableSessionId(undefined), false);
  assert.equal(isRoutableSessionId(42), false);
  assert.equal(isRoutableSessionId("session-a b"), false, "含空格＝不合法");
});

// ── 二、normalizeDuty：形状校验，不做编制判定 ────────────────────────────

test("normalizeDuty：合法条目判 routable，缺 session_id 判不可路由并给原因", () => {
  const rows = normalizeDuty([dutyRow(), dutyRow({ session_id: "", tag: "session-tag-demo" })]);
  assert.equal(rows.length, 2);
  assert.equal(rows[0].routable, true);
  assert.equal(rows[0].reason, "ok");
  assert.equal(rows[0].sessionId, DUTY_SESSION);
  assert.equal(rows[1].routable, false);
  assert.match(rows[1].reason, /session_id 缺失/);
  assert.equal(rows[1].sessionId, undefined);
});

test("normalizeDuty：session_id 形状不合法 → 不可路由（不是「有值就行」）", () => {
  const rows = normalizeDuty([dutyRow({ session_id: "not-a-session" })]);
  assert.equal(rows[0].routable, false);
  assert.match(rows[0].reason, /形状不合法/);
});

test("normalizeDuty：非数组/畸形条目被丢弃，不抛", () => {
  assert.deepEqual(normalizeDuty(undefined), []);
  assert.deepEqual(normalizeDuty("nope"), []);
  assert.deepEqual(normalizeDuty([null, 42, "x", []]), []);
  // 既无 seat 又无 seal 的行无身份标识 → 丢弃
  assert.deepEqual(normalizeDuty([{ session_id: DUTY_SESSION }]), []);
});

test("normalizeDuty：只做形状校验，**不做编制判定**（那是 seats.json 的事）", () => {
  // 席位名是编造的，桥也不拦——避免桥与面板各写一套 V0–V10（t-0027 R13 教训）
  const rows = normalizeDuty([dutyRow({ seat: "编造席", seal: "bus-ghost" })]);
  assert.equal(rows[0].routable, true, "桥只管「能不能路由」，不管「该不该坐这席」");
});

// ── 三、两级路由规则（核心）──────────────────────────────────────────────

test("① 空表 → 回落 config，且留痕「on-duty 无条目，回落 config」", () => {
  const route = resolveRoute(dutyDoc([]), { configSessionId: CFG_SESSION });
  assert.equal(route.sessionId, CFG_SESSION);
  assert.equal(route.source, ROUTE_SOURCE.config);
  assert.equal(route.dutyCount, 0);
  assert.ok(
    route.diagnostics.some((d) => d.includes("on-duty 无条目") && d.includes("回落 config")),
    "必须留痕（否则「为什么投给了老会话」查不出来）",
  );
});

test("② 有条目但 session_id 缺失 → 跳过，**绝不回落 config**", () => {
  const route = resolveRoute(dutyDoc([dutyRow({ session_id: "" })]), { configSessionId: CFG_SESSION });
  assert.equal(route.sessionId, undefined, "不许回落——投错会话比不投更坏");
  assert.equal(route.source, ROUTE_SOURCE.blocked);
  assert.equal(route.skipped.length, 1);
  assert.ok(route.diagnostics.some((d) => d.includes("不回落 config")));
});

test("② 有条目但 session_id 形状不合法 → 同样跳过不回落", () => {
  const route = resolveRoute(dutyDoc([dutyRow({ session_id: "bad-id" })]), { configSessionId: CFG_SESSION });
  assert.equal(route.sessionId, undefined);
  assert.equal(route.source, ROUTE_SOURCE.blocked);
});

test("② 多条条目全部不可路由 → 仍跳过不回落", () => {
  const route = resolveRoute(
    dutyDoc([dutyRow({ session_id: "" }), dutyRow({ seat: "中书", session_id: "x" })]),
    { configSessionId: CFG_SESSION },
  );
  assert.equal(route.sessionId, undefined);
  assert.equal(route.skipped.length, 2);
});

test("命中当值表 → 投 session_id（不是 config）", () => {
  const route = resolveRoute(dutyDoc([dutyRow()]), { configSessionId: CFG_SESSION });
  assert.equal(route.sessionId, DUTY_SESSION);
  assert.equal(route.source, ROUTE_SOURCE.onDuty);
  assert.match(route.note, /参议/);
  assert.match(route.note, /session-tag-demo/, "note 里带上 tag，便于对账");
});

test("混合：一条可路由 + 一条不可路由 → 投可路由那条，不可路由的留诊断", () => {
  const route = resolveRoute(
    dutyDoc([dutyRow({ session_id: "" }), dutyRow({ seat: "中书", seal: "bus-zcode", session_id: DUTY_SESSION })]),
    { configSessionId: CFG_SESSION },
  );
  assert.equal(route.sessionId, DUTY_SESSION);
  assert.equal(route.source, ROUTE_SOURCE.onDuty);
  assert.equal(route.routable.length, 1);
  assert.equal(route.skipped.length, 1);
  assert.ok(route.diagnostics.some((d) => d.includes("不可路由") && d.includes("已跳过")));
});

test("多条可路由 → 取首条，其余留诊断（P1 口径：多台账→单会话）", () => {
  const route = resolveRoute(
    dutyDoc([dutyRow(), dutyRow({ seat: "中书", seal: "bus-zcode", session_id: "session-second00" })]),
    { configSessionId: CFG_SESSION },
  );
  assert.equal(route.sessionId, DUTY_SESSION, "取首条最可预测");
  assert.ok(route.diagnostics.some((d) => d.includes("取首条")));
});

test("③ 表读不到/损坏 → 回落 config 但诊断里说清原因（不是「空表」）", () => {
  for (const reason of ["missing", "corrupt-json", "version-mismatch:9"]) {
    const route = resolveRoute(undefined, { configSessionId: CFG_SESSION, readReason: reason });
    assert.equal(route.sessionId, CFG_SESSION, "旁挂文件读不到不该让桥彻底不投");
    assert.equal(route.source, ROUTE_SOURCE.configAfterReadError);
    assert.ok(route.diagnostics.some((d) => d.includes(reason)), `诊断要带原因 ${reason}`);
  }
});

// ── 四、readOnDuty：只读 + 版本 + BOM ────────────────────────────────────

test("readOnDuty：正常文件读出 doc", () => {
  const t = tmpDir();
  try {
    writeJson(t.file, dutyDoc([dutyRow()]));
    const { doc, reason } = readOnDuty(t.file);
    assert.equal(reason, undefined);
    assert.equal(doc.duty.length, 1);
  } finally {
    t.cleanup();
  }
});

test("readOnDuty：ENOENT → reason=missing（不抛）", () => {
  const t = tmpDir();
  try {
    const { doc, reason } = readOnDuty(t.file);
    assert.equal(doc, undefined);
    assert.equal(reason, "missing");
  } finally {
    t.cleanup();
  }
});

test("readOnDuty：坏 JSON → corrupt-json；顶层非对象 → not-an-object", () => {
  const t = tmpDir();
  try {
    fs.mkdirSync(t.dir, { recursive: true });
    fs.writeFileSync(t.file, "{not json", "utf8");
    assert.equal(readOnDuty(t.file).reason, "corrupt-json");

    fs.writeFileSync(t.file, JSON.stringify([1, 2]), "utf8");
    assert.equal(readOnDuty(t.file).reason, "not-an-object");
  } finally {
    t.cleanup();
  }
});

test("readOnDuty：schema_version 不认识 → version-mismatch（不猜兼容）", () => {
  const t = tmpDir();
  try {
    writeJson(t.file, dutyDoc([], { schema_version: 99 }));
    assert.equal(readOnDuty(t.file).reason, "version-mismatch:99");
  } finally {
    t.cleanup();
  }
});

test("readOnDuty：带 BOM 仍能读（PowerShell 5.1 的 -Encoding UTF8 会写 BOM）", () => {
  const t = tmpDir();
  try {
    fs.mkdirSync(t.dir, { recursive: true });
    fs.writeFileSync(t.file, `\uFEFF${JSON.stringify(dutyDoc([dutyRow()]))}`, "utf8");
    const { doc, reason } = readOnDuty(t.file);
    assert.equal(reason, undefined, "带 BOM 不该被当成损坏");
    assert.equal(doc.duty.length, 1);
  } finally {
    t.cleanup();
  }
});

test("loadRoute：读盘 + 解路由一步到位", () => {
  const t = tmpDir();
  try {
    writeJson(t.file, dutyDoc([dutyRow()]));
    const route = loadRoute({ onDutyPath: t.file, configSessionId: CFG_SESSION });
    assert.equal(route.sessionId, DUTY_SESSION);
    assert.equal(route.source, ROUTE_SOURCE.onDuty);
  } finally {
    t.cleanup();
  }
});

test("defaultOnDutyPath：落在总线 home（AGENT_BUS_HOME 优先），不是 DSH home；P-0 起默认读 duty.json", () => {
  assert.equal(defaultOnDutyPath({ AGENT_BUS_HOME: "D:/bus" }).replace(/\\/g, "/"), "D:/bus/duty.json");
  assert.match(defaultOnDutyPath({}).replace(/\\/g, "/"), /\/\.agent-bus\/duty\.json$/);
});

// ── 四b、workspace 路由维度（当值×工作区维度提案 §2.3，t-0036 意见 2）─────

test("normalizeWsKey：正斜杠＋小写＋去尾斜杠（与 server/面板同口径，禁止原始字符串相等）", () => {
  assert.equal(normalizeWsKey("<工作区根>\\Vibe-coding\\KEYuser"), "<工作区根>/vibe-coding/keyuser");
  assert.equal(normalizeWsKey("<工作区根>/KeyUser/"), "<工作区根>/keyuser");
  assert.equal(normalizeWsKey(" d:/a/b "), "d:/a/b");
  assert.equal(normalizeWsKey(undefined), "", "非字符串归一为空串（不抛）");
});

test("normalizeDuty：提取 workspace（trim；缺省＝undefined）", () => {
  const rows = normalizeDuty([
    dutyRow({ workspace: " d:/ws/a " }),
    dutyRow({ seat: "中书", seal: "bus-zcode", session_id: "session-second00" }), // 旧条目无 workspace
    dutyRow({ seat: "访客", seal: "bus-kimi", session_id: "session-third000", workspace: "" }), // 空串＝无维度
  ]);
  assert.equal(rows[0].workspace, "d:/ws/a");
  assert.equal(rows[1].workspace, undefined, "旧 5 字段条目不臆造 workspace");
  assert.equal(rows[2].workspace, undefined, "空串不算工作区维度");
});

test("workspace 匹配：两账两席并存 → 各账只投自己 workspace 条目的 session_id", () => {
  const wsA = "<repo 根>";
  const wsB = "<工作区根>/vibe-coding/keyuser";
  const sessA = "session-zcodeaaaa-1111-1111-1111-111111111111";
  const sessB = "session-dshbbbbb-2222-2222-2222-222222222222";
  const doc = dutyDoc([
    dutyRow({ seat: "中书", seal: "bus-zcode", tag: "session-tag-demo", session_id: sessA, workspace: wsA }),
    dutyRow({ seat: "参议", seal: "bus-dsh", tag: "session-tag-demo", session_id: sessB, workspace: "<工作区根>/Vibe-coding/KEYuser" }), // 大小写混合真实目录写法
  ]);
  const routeA = resolveRoute(doc, { configSessionId: CFG_SESSION, ledgerWorkspace: wsA });
  assert.equal(routeA.sessionId, sessA, "A 账投 A 工作区条目");
  assert.equal(routeA.source, ROUTE_SOURCE.onDuty);
  const routeB = resolveRoute(doc, { configSessionId: CFG_SESSION, ledgerWorkspace: wsB.toUpperCase() });
  assert.equal(routeB.sessionId, sessB, "B 账投 B 工作区条目（匹配走 normalizeWsKey，大小写写法不敏感）");
  assert.ok(routeB.note.includes("workspace="), "note 标明命中的 workspace 条目");
  assert.equal(routeA.routable.length, 1, "routable 只含本账命中条目");
});

test("workspace 匹配：无匹配条目 → 跳过不回落（blocked；投错会话比不投更坏）", () => {
  const doc = dutyDoc([dutyRow({ workspace: "d:/somebody-elses/ws" })]);
  const route = resolveRoute(doc, { configSessionId: CFG_SESSION, ledgerWorkspace: "d:/mine/ws" });
  assert.equal(route.sessionId, undefined, "绝不回落 config");
  assert.equal(route.source, ROUTE_SOURCE.blocked);
  assert.ok(
    route.diagnostics.some((d) => d.includes("无一匹配本账工作区") && d.includes("不回落 config")),
    "诊断必须说清「无匹配」与「不回落」",
  );
  // 混合表：可路由条目不匹配本账、不可路由条目存在 → 仍 blocked，双诊断齐全
  const mixed = dutyDoc([dutyRow({ workspace: "d:/other/ws" }), dutyRow({ seat: "访客", seal: "bus-kimi", session_id: "" })]);
  const route2 = resolveRoute(mixed, { configSessionId: CFG_SESSION, ledgerWorkspace: "d:/mine/ws" });
  assert.equal(route2.sessionId, undefined);
  assert.equal(route2.source, ROUTE_SOURCE.blocked);
  assert.equal(route2.skipped.length, 1, "session 不可路由条目照旧进 skipped");
});

test("workspace 匹配：旧条目（无 workspace 字段）不匹配任何指定工作区（迁移窗口宁可不投不投错）", () => {
  const doc = dutyDoc([dutyRow()]); // 无 workspace 的旧条目
  const route = resolveRoute(doc, { configSessionId: CFG_SESSION, ledgerWorkspace: "d:/ws" });
  assert.equal(route.sessionId, undefined, "不带 workspace 的条目不得被当成万能条目匹配");
  assert.equal(route.source, ROUTE_SOURCE.blocked);
});

test("workspace 匹配：空表仍回落 config（与「无匹配跳过」是两条路径，提案 §2.3 明示不混用）", () => {
  const route = resolveRoute(dutyDoc([]), { configSessionId: CFG_SESSION, ledgerWorkspace: "d:/ws" });
  assert.equal(route.sessionId, CFG_SESSION);
  assert.equal(route.source, ROUTE_SOURCE.config);
  assert.ok(route.diagnostics.some((d) => d.includes("on-duty 无条目")));
});

test("workspace 匹配：数组形入参（tick 传全部在盯账工作区）——任一命中即投，外来工作区条目被排除", () => {
  const sessMine = "session-mineness-1111-1111-1111-111111111111";
  const sessForeign = "session-foreign-2222-2222-2222-222222222222";
  const doc = dutyDoc([
    dutyRow({ seat: "中书", seal: "bus-zcode", session_id: sessForeign, workspace: "d:/foreign/ws" }), // 排最前头的外来条目
    dutyRow({ session_id: sessMine, workspace: "d:/my/ws" }),
  ]);
  const route = resolveRoute(doc, { configSessionId: CFG_SESSION, ledgerWorkspace: ["d:/my/ws", "d:/my/ws2"] });
  assert.equal(route.sessionId, sessMine, "排除外来工作区条目（旧逻辑会取首条投给外来会话）");
  assert.ok(route.diagnostics.some((d) => d.includes("1 条可路由条目 workspace 不匹配本账")));
  // 命中多条取首条（可预测），留诊断
  const doc2 = dutyDoc([
    dutyRow({ session_id: sessMine, workspace: "d:/my/ws" }),
    dutyRow({ seat: "参议2", seal: "bus-dsh", session_id: "session-mineness-9999-9999-9999-999999999999", workspace: "d:/my/ws2" }),
  ]);
  const route2 = resolveRoute(doc2, { configSessionId: CFG_SESSION, ledgerWorkspace: ["d:/my/ws", "d:/my/ws2"] });
  assert.equal(route2.sessionId, sessMine, "多命中取首条");
  assert.ok(route2.diagnostics.some((d) => d.includes("命中 2 条") && d.includes("取首条")));
});

test("未带 ledgerWorkspace 的旧调用＝旧行为（取首条），向后兼容", () => {
  const doc = dutyDoc([dutyRow({ workspace: "d:/ws/a" }), dutyRow({ seat: "中书", seal: "bus-zcode", session_id: "session-second00", workspace: "d:/ws/b" })]);
  const route = resolveRoute(doc, { configSessionId: CFG_SESSION });
  assert.equal(route.sessionId, DUTY_SESSION, "旧签名取首条不回归");
  assert.ok(route.diagnostics.some((d) => d.includes("取首条")));
});

test("loadRoute 透传 ledgerWorkspace：真实文件读写全链", () => {
  const t = tmpDir();
  try {
    writeJson(t.file, dutyDoc([dutyRow({ workspace: "d:/ws/a" })]));
    const hitRoute = loadRoute({ onDutyPath: t.file, configSessionId: CFG_SESSION, ledgerWorkspace: "d:/ws/a" });
    assert.equal(hitRoute.sessionId, DUTY_SESSION);
    const missRoute = loadRoute({ onDutyPath: t.file, configSessionId: CFG_SESSION, ledgerWorkspace: "d:/ws/other" });
    assert.equal(missRoute.sessionId, undefined, "无匹配＝不投");
    assert.equal(missRoute.source, ROUTE_SOURCE.blocked);
  } finally {
    t.cleanup();
  }
});

test("tick 集成：config 带多本账 workspace 时按本账匹配（外来条目不再劫持路由）", async () => {
  const state = liveState();
  const sessMine = "session-mineness-1111-1111-1111-111111111111";
  const sessForeign = "session-foreign-2222-2222-2222-222222222222";
  const sent = [];
  await runTick({
    config: cfg(),
    state,
    host: {},
    runtime: {},
    deps: {
      read: scanner([hit(11, "t-A1")]),
      // tick 现把全部在盯账工作区交给路由（本桩收下入参，按 workspace 匹配口径返回）
      route: (args) =>
        resolveRoute(
          dutyDoc([
            dutyRow({ seat: "中书", seal: "bus-zcode", session_id: sessForeign, workspace: "d:/foreign/ws" }),
            dutyRow({ session_id: sessMine, workspace: "d:/ws" }),
          ]),
          { configSessionId: args.configSessionId, ledgerWorkspace: args.ledgerWorkspace },
        ),
      wake: async (_h, args2) => {
        sent.push(args2);
        return { ok: true, status: "idle" };
      },
    },
  });
  assert.equal(sent.length, 1);
  assert.equal(sent[0].sessionId, sessMine, "投本账 workspace 条目（不投排在前头的外来条目）");
});

// ── 五、tick 集成：路由真的决定投给谁 ────────────────────────────────────

function cfg(over = {}) {
  return {
    busDir: "d:/ws/.agent-bus",
    workspaceRoot: "d:/ws",
    agentId: ME,
    sessionId: CFG_SESSION,
    maxBytesPerCycle: 1 << 20,
    maxInjectPerCycle: 2,
    dryRun: false,
    skipBacklogOnFirstRun: true,
    triggerTemplate: "seq={seq} task={taskId}",
    mergedTriggerTemplate: "n={n} seq={seqFrom}..{seqTo} ids={taskIds}",
    promptMode: "queue",
    routeMode: "on-duty",
    onDutyPath: "d:/bus/on-duty.json",
    ...over,
  };
}

function scanner(events) {
  return ({ offset }) => ({
    events,
    offset: offset + 100,
    tail: "T",
    reset: false,
    missing: false,
    bytesRead: 100,
    payloadStates: { inline: 0, externalized: 0, unavailable: 0, none: 0 },
    skippedLines: 0,
    lastLineTruncated: false,
  });
}

const hit = (seq, taskId) => ({ kind: "task.created", seq, task_id: taskId, payload: { to: ME } });

/** 造一个「已建立水位」的状态（避开首跑跳过）。 */
function liveState() {
  const state = emptyState();
  state.offsets["d:/ws/.agent-bus"] = { offset: 0, tail: "", lastSeq: 0 };
  return state;
}

test("tick 验收①：空表 → 投 config.sessionId，且日志留痕「on-duty 无条目，回落 config」", async () => {
  const state = liveState();
  const sent = [];
  const logs = [];
  const report = await runTick({
    config: cfg(),
    state,
    host: {},
    runtime: {},
    deps: {
      read: scanner([hit(11, "t-A1")]),
      route: () => resolveRoute(dutyDoc([]), { configSessionId: CFG_SESSION }),
      wake: async (_h, args) => {
        sent.push(args);
        return { ok: true, status: "idle" };
      },
      log: (line) => logs.push(line),
    },
  });
  assert.equal(sent.length, 1);
  assert.equal(sent[0].sessionId, CFG_SESSION, "空表回落 config");
  assert.equal(report.route.source, ROUTE_SOURCE.config);
  assert.ok(
    logs.some((l) => l.includes("on-duty 无条目") && l.includes("回落 config")),
    "必须留痕（验收硬要求）",
  );
});

test("tick 验收②：有条目 → 投该条目的 session_id（不是 config）", async () => {
  const state = liveState();
  const sent = [];
  await runTick({
    config: cfg(),
    state,
    host: {},
    runtime: {},
    deps: {
      read: scanner([hit(11, "t-A1")]),
      route: () => resolveRoute(dutyDoc([dutyRow()]), { configSessionId: CFG_SESSION }),
      wake: async (_h, args) => {
        sent.push(args);
        return { ok: true, status: "idle" };
      },
    },
  });
  assert.equal(sent.length, 1);
  assert.equal(sent[0].sessionId, DUTY_SESSION, "投当值表里的会话");
  assert.notEqual(sent[0].sessionId, CFG_SESSION);
});

test("tick 验收③：条目缺 session_id → **不投**，候选进 pending 不丢，留诊断", async () => {
  const state = liveState();
  let calls = 0;
  const logs = [];
  const report = await runTick({
    config: cfg(),
    state,
    host: {},
    runtime: {},
    deps: {
      read: scanner([hit(11, "t-A1")]),
      route: () => resolveRoute(dutyDoc([dutyRow({ session_id: "" })]), { configSessionId: CFG_SESSION }),
      wake: async () => {
        calls += 1;
        return { ok: true };
      },
      log: (line) => logs.push(line),
    },
  });
  assert.equal(calls, 0, "绝不投（更不许回落 config）");
  assert.equal(report.delivered.length, 0);
  assert.equal(report.deferred[0].reason, "no-route");
  assert.equal(state.pending.length, 1, "候选进待补投，不丢任务");
  assert.equal(state.pending[0].taskId, "t-A1");
  assert.ok(logs.some((l) => l.includes("不回落 config")));
});

test("tick：路由恢复后，pending 里的任务照投（no-route 只是暂缓）", async () => {
  const state = liveState();
  state.pending.push({
    taskId: "t-A1",
    seq: 11,
    trigger: "seq=11 task=t-A1",
    reason: "no-route",
    queued_at: "2026-11-15T00:00:00Z",
    ledgerKey: "d:/ws/.agent-bus",
    workspace: "ws",
    workspaceRoot: "d:/ws",
  });
  const sent = [];
  await runTick({
    config: cfg(),
    state,
    host: {},
    runtime: {},
    deps: {
      read: scanner([]),
      // 当值表已修好
      route: () => resolveRoute(dutyDoc([dutyRow()]), { configSessionId: CFG_SESSION }),
      wake: async (_h, args) => {
        sent.push(args);
        return { ok: true, status: "idle" };
      },
    },
  });
  assert.equal(sent.length, 1, "路由恢复后必须补投出去");
  assert.equal(sent[0].sessionId, DUTY_SESSION);
  assert.equal(state.pending.length, 0);
});

test("tick：no-route 不记 injected（否则下轮永远不投）", async () => {
  const state = liveState();
  await runTick({
    config: cfg(),
    state,
    host: {},
    runtime: {},
    deps: {
      read: scanner([hit(11, "t-A1")]),
      route: () => resolveRoute(dutyDoc([dutyRow({ session_id: "" })]), { configSessionId: CFG_SESSION }),
      wake: async () => ({ ok: true }),
    },
  });
  assert.equal(state.injected.length, 0, "没投成就绝不许记 injected");
});

test("tick：routeMode=config → 完全不读当值表（旧行为可回退）", async () => {
  const state = liveState();
  const sent = [];
  let routeCalled = 0;
  const report = await runTick({
    config: cfg({ routeMode: "config" }),
    state,
    host: {},
    runtime: {},
    deps: {
      read: scanner([hit(11, "t-A1")]),
      route: () => {
        routeCalled += 1;
        return resolveRoute(dutyDoc([dutyRow()]), { configSessionId: CFG_SESSION });
      },
      wake: async (_h, args) => {
        sent.push(args);
        return { ok: true, status: "idle" };
      },
    },
  });
  assert.equal(routeCalled, 0, "routeMode=config 时不该读当值表");
  assert.equal(sent[0].sessionId, CFG_SESSION);
  assert.equal(report.route.source, "config");
});

test("tick：一轮只解一次路由（多账不会分裂到两个会话）", async () => {
  const state = emptyState();
  state.offsets["d:/ws/.agent-bus"] = { offset: 0, tail: "", lastSeq: 0 };
  state.offsets["d:/ws2/.agent-bus"] = { offset: 0, tail: "", lastSeq: 0 };
  let routeCalls = 0;
  const sent = [];
  await runTick({
    config: cfg({
      ledgers: [
        { key: "d:/ws/.agent-bus", busDir: "d:/ws/.agent-bus", workspaceRoot: "d:/ws", name: "ws" },
        { key: "d:/ws2/.agent-bus", busDir: "d:/ws2/.agent-bus", workspaceRoot: "d:/ws2", name: "ws2" },
      ],
      maxInjectPerCycle: 4,
    }),
    state,
    host: {},
    runtime: {},
    deps: {
      read: ({ busDir }) => ({
        events: [hit(busDir.includes("ws2") ? 12 : 11, busDir.includes("ws2") ? "t-B1" : "t-A1")],
        offset: 100,
        tail: "T",
        reset: false,
        missing: false,
        bytesRead: 100,
        payloadStates: { inline: 0, externalized: 0, unavailable: 0, none: 0 },
        skippedLines: 0,
        lastLineTruncated: false,
      }),
      route: () => {
        routeCalls += 1;
        return resolveRoute(dutyDoc([dutyRow()]), { configSessionId: CFG_SESSION });
      },
      wake: async (_h, args) => {
        sent.push(args);
        return { ok: true, status: "idle" };
      },
    },
  });
  assert.equal(routeCalls, 1, "全局当值表，一轮只解一次");
  assert.equal(sent.length, 2, "两本账各投一条");
  assert.ok(sent.every((s) => s.sessionId === DUTY_SESSION), "多账共享同一路由目标（方案 A）");
});

test("tick：路由诊断只在变化时打一次（30s 一轮不刷屏）", async () => {
  const state = liveState();
  const logs = [];
  const runtime = {};
  const deps = {
    read: scanner([]),
    route: () => resolveRoute(dutyDoc([]), { configSessionId: CFG_SESSION }),
    wake: async () => ({ ok: true }),
    log: (line) => logs.push(line),
  };
  await runTick({ config: cfg(), state, host: {}, runtime, deps });
  const first = logs.filter((l) => l.includes("路由")).length;
  assert.ok(first > 0, "第一次要打");

  logs.length = 0;
  await runTick({ config: cfg(), state, host: {}, runtime, deps });
  assert.equal(logs.filter((l) => l.includes("路由")).length, 0, "路由没变就不再打");

  // 路由变了 → 要重新打
  logs.length = 0;
  await runTick({
    config: cfg(),
    state,
    host: {},
    runtime,
    deps: { ...deps, route: () => resolveRoute(dutyDoc([dutyRow()]), { configSessionId: CFG_SESSION }) },
  });
  assert.ok(logs.some((l) => l.includes("路由")), "路由变了必须打");
});

test("tick：报告里带 route 摘要（面板与验收断言用）", async () => {
  const state = liveState();
  const report = await runTick({
    config: cfg(),
    state,
    host: {},
    runtime: {},
    deps: {
      read: scanner([]),
      route: () => resolveRoute(dutyDoc([dutyRow()]), { configSessionId: CFG_SESSION }),
      wake: async () => ({ ok: true }),
    },
  });
  assert.equal(report.route.source, ROUTE_SOURCE.onDuty);
  assert.equal(report.route.session_id, DUTY_SESSION);
  assert.equal(report.route.duty_count, 1);
  assert.equal(report.route.routable, 1);
});

// ── P-0：schema_version 缺失给显式诊断（配错路径不许与「表为空」同文案）──────

test("readOnDuty：schema_version 缺失 → missing-schema_version 显式诊断（非 version-mismatch:undefined）", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "route-noschema-"));
  const file = path.join(dir, "duty.json");
  fs.writeFileSync(file, JSON.stringify({ duty: [], superseded: [] }), "utf8");
  const { doc, reason } = readOnDuty(file);
  assert.equal(doc, undefined);
  assert.match(String(reason), /missing-schema_version/, "配错路径必须一眼可辨");
  fs.rmSync(dir, { recursive: true, force: true });
});

// ── P-0 断言 3A 端到端（t-0048 须处置 2）：迁移产物形状 → resolveRoute=on-duty 非 blocked ──

test("P-0 断言 3A：迁移后真实 duty.json 形状 → resolveRoute source=on-duty（t-0046 硬冲突 1 根治钉死）", () => {
  const doc = {
    schema_version: 1,
    duty: [
      { seat: "中书", seal: "bus-zcode", agent_id: "zc-demo", tag: "session-tag-demo", workspace: "<repo 根>", session_id: "sess-de-00003-f7cb", claimed_at: "2026-11-16T00:11:07.000Z", bridge_seen_at: "2026-11-17T08:13:57.516Z" },
      { seat: "参议", seal: "bus-dsh", agent_id: "dsh-demo", tag: "session-tag-demo", workspace: "<repo 根>", session_id: "session-de-00001-7a41-4dbe-a30c-3ffb4a1f1b6d", claimed_at: "2026-11-16T00:18:40.000Z", bridge_seen_at: "2026-11-17T08:13:57.516Z" },
      { seat: "访客", seal: "bus-kimi", agent_id: "zc-demo", tag: "session-tag-demo", workspace: "<工作区根>/vibe-coding/keyuser", session_id: "sess-de-00100", claimed_at: "2026-11-17T04:01:10.000Z", acting: true, bridge_seen_at: "2026-11-17T07:28:39.551Z" },
    ],
    superseded: [],
  };
  const r = resolveRoute(doc, {
    configSessionId: "session-config-fallback",
    ledgerWorkspace: ["<repo 根>"],
  });
  assert.equal(r.source, ROUTE_SOURCE.onDuty, "P-0 后迁移产物可路由——不是 blocked（t-0046 硬冲突 1 墓碑）");
  assert.equal(r.sessionId, "session-de-00001-7a41-4dbe-a30c-3ffb4a1f1b6d");
});

// ── P-b 池路由源（身份池提案 §3 桥行，t-0043 (c) 案）────────────────────────

import { readPoolEntries } from "../src/route.js";

test("P-b 池路由：池 occupancy 并入候选——迁移后 duty 空缺由池条目兜底路由（非 blocked/非回落）", () => {
  // 场景：全局 duty 表有条目但 workspace 均不命中本账；池里有本项目的池中书占用（可路由）
  const doc = {
    schema_version: 1,
    duty: [
      { seat: "参议", seal: "bus-dsh", agent_id: "dsh-demo", tag: "dsh-a", workspace: "d:/elsewhere", session_id: "session-de-00001" },
    ],
    superseded: [],
  };
  const poolEntries = [
    { seat: "池中书", sessionId: "sess-de-00006-c57f", workspace: "d:/proj-keyuser", routable: false, reason: "session_id 形状不合法（sess-de-00006-c57f）", fromPool: true },
    { seat: "池章京甲", sessionId: "session-pool-abc", workspace: "d:/proj-keyuser", routable: true, reason: "ok", fromPool: true },
  ];
  const r = resolveRoute(doc, {
    configSessionId: "session-config-fallback",
    ledgerWorkspace: ["d:/proj-keyuser"],
    poolEntries,
  });
  assert.equal(r.source, ROUTE_SOURCE.onDuty, "池条目命中本账 workspace → on-duty 路由（池路由源生效）");
  assert.equal(r.sessionId, "session-pool-abc", "投给池席会话");
});

test("P-b 池路由：duty 与池同 workspace 并存 → duty 优先（全局席先于项目池）", () => {
  const doc = {
    schema_version: 1,
    duty: [{ seat: "参议", seal: "bus-dsh", agent_id: "dsh-demo", tag: "dsh-a", workspace: "d:/proj", session_id: "session-global" }],
    superseded: [],
  };
  const poolEntries = [{ seat: "池中书", sessionId: "session-pool", workspace: "d:/proj", routable: true, reason: "ok", fromPool: true }];
  const r = resolveRoute(doc, { configSessionId: "session-fb", ledgerWorkspace: ["d:/proj"], poolEntries });
  assert.equal(r.sessionId, "session-global", "duty 优先（两层并存不互斥，全局席在前）");
});

test("P-b 池路由：duty 表缺失而池有占用 → 仍路由（不因全局表缺席而盲）", () => {
  const poolEntries = [{ seat: "池章京甲", sessionId: "session-pool-x", workspace: "d:/proj", routable: true, reason: "ok", fromPool: true }];
  const r = resolveRoute(undefined, { configSessionId: "session-fb", readReason: "missing", ledgerWorkspace: ["d:/proj"], poolEntries });
  assert.equal(r.source, ROUTE_SOURCE.onDuty, "池兜底——不回落 config 不 blocked");
  assert.equal(r.sessionId, "session-pool-x");
});

test("P-b readPoolEntries：坏池文件跳过、sess_ 形状不可路由照标", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "route-pools-"));
  fs.writeFileSync(path.join(dir, "identity-pools-x.json"), "not in dir", "utf8"); // 不在 identity-pools/ 内
  const poolsDir = path.join(dir, "identity-pools");
  fs.mkdirSync(poolsDir, { recursive: true });
  fs.writeFileSync(path.join(poolsDir, "good.json"), JSON.stringify({ workspace_key: "d:/proj", seats: [], occupancy: [{ seat: "池章京甲", agent_id: "A", session_id: "session-ok" }] }), "utf8");
  fs.writeFileSync(path.join(poolsDir, "bad.json"), "{broken", "utf8");
  const entries = readPoolEntries(dir);
  assert.equal(entries.length, 1, "坏池文件跳过");
  assert.equal(entries[0].routable, true);
  assert.equal(entries[0].fromPool, true);
  fs.rmSync(dir, { recursive: true, force: true });
});

// ── t-0157 复检 P1-乙/P3-2 修（2026-11-22）：seatNameOfTag agent_id 维度强制＋未解析 null ──
// P1-乙：无 agent_id 维度＝他人同名 tag 可冒认（跨席错挂第二病床）；P3-2：「原 tag 兜底」与
// 「宁缺毋错不标」两句口径打架——定案=未解析 null 不标，兜底废止。
test("seatNameOfTag（复检修）：agent_id 维度强制；未解析→null 不标（P3-2 口径定案）", async () => {
  const { seatNameOfTag } = await import("../src/route.js");
  const dutyRows = [{ tag: "session-tag-demo", seat: "左相", agent_id: "dsh-demo" }];
  const poolEntries = [{ tag: "池参议", seat: "池参议", agentId: "dsh-demo" }];
  assert.equal(seatNameOfTag({ dutyRows, poolEntries, tag: "session-tag-demo", agentId: "dsh-demo" }), "左相", "duty tag→席名（本人）");
  assert.equal(seatNameOfTag({ dutyRows, poolEntries, tag: "session-tag-demo", agentId: "zc-demo" }), null, "他人 duty tag 不冒认（P1-乙）");
  assert.equal(seatNameOfTag({ poolEntries, tag: "池参议", agentId: "dsh-demo" }), "池参议", "池席名命中（本人）");
  assert.equal(seatNameOfTag({ dutyRows, poolEntries, tag: "zzz-unknown", agentId: "dsh-demo" }), null, "未解析→null 不标（P3-2：废原 tag 兜底）");
  assert.equal(seatNameOfTag({ dutyRows, poolEntries, tag: "", agentId: "dsh-demo" }), null, "空 tag→null");
  assert.equal(seatNameOfTag({ dutyRows, poolEntries, tag: "session-tag-demo" }), null, "缺 agentId→null（维度强制）");
});
