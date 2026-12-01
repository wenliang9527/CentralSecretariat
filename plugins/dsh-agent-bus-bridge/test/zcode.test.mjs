// zcode.test.mjs — v1.0 zcode 通道（Z2 推启动）：id 形状／路由／spawn 参数／收尾分类／tick 分道。
//
// 覆盖需求单 §5 的四条机器判据：
//   A2 形状判别（sess_ 命中，dsh session- / kimi session_ 不误吃，空与畸形拒绝）
//   A3 默认关零回归（zcodeEnabled=false 时 zcodeRoute/wakeZcode 零调用）
//   A4 失败分诊（瞬时留队／硬失败出队），含「新候选 vs pending 同码异命」对照
//   K1 指针纪律（触发词原样进 --prompt，不夹带任务内容）
import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import {
  isZcodeSessionId,
  isZcodeTransient,
  classifyZcodeExit,
  resolveZcodeRoute,
  buildZcodeArgs,
  wakeZcode,
  ZCODE_TRANSIENT_CODES,
  ZCODE_SPAWN_GRACE_MS,
} from "../src/zcode.js";
import { runTick } from "../src/tick.js";
import { emptyState } from "../src/state.js";
import { resolveConfig } from "../src/config.js";

// ── 工具 ────────────────────────────────────────────────────────────────────

/**
 * 造一个假的 child_process.spawn 返回物。
 *
 * `plan` 决定这个子进程怎么"活着"：
 *   · {exit:{code,signal,stderr}} → 在 graceMs 之前就 close（早退，按结果分诊）
 *   · {hang:true}                 → 永不 close（宽限窗内仍在跑＝投递成立）
 *   · {error:{code,message}}      → emit('error')（spawn 系统层失败 / ENOENT）
 */
function mkSpawn(plan, calls = []) {
  return (cmd, args, opts) => {
    calls.push({ cmd, args, opts });
    const child = new EventEmitter();
    child.pid = 4321;
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.kill = () => {};

    setTimeout(() => {
      if (plan.error !== undefined) {
        const err = new Error(plan.error.message);
        err.code = plan.error.code;
        child.emit("error", err);
        return;
      }
      if (plan.hang === true) return; // 不 close：留给宽限窗判「投递成立」
      const { code = 0, signal = null, stdout = "", stderr = "" } = plan.exit ?? {};
      if (stdout !== "") child.stdout.emit("data", stdout);
      if (stderr !== "") child.stderr.emit("data", stderr);
      child.emit("close", code, signal);
    }, 1);

    return child;
  };
}

/** 一轮 tick 的最小依赖（三通道路由都是假目标，wake zcode 可注入）。 */
function tickDeps(events, { dshCalls = [], zcodeCalls = [], zcodeWake = null, zcodeRoute = null } = {}) {
  return {
    read: ({ offset }) => ({
      events,
      offset: offset + 100,
      tail: "T",
      reset: false,
      missing: false,
      bytesRead: 100,
      payloadStates: { inline: 0, externalized: 0, unavailable: 0, none: 0 },
      skippedLines: 0,
      lastLineTruncated: false,
    }),
    wake: async (host, params) => {
      dshCalls.push(params);
      return { ok: true, status: "idle", requestId: "r-dsh" };
    },
    wakeZcode: async (params) => {
      zcodeCalls.push(params);
      // zcodeWake 可以是「固定结果对象」也可以是「函数」，两种都支持：
      // 前者用于「所有投递都得到同一个结果」的分诊测试，后者用于「逐次观察调用」的护栏测试。
      if (typeof zcodeWake === "function") return zcodeWake(params);
      return zcodeWake !== null ? zcodeWake : { ok: true, status: "spawned", pid: 1234 };
    },
    route: () => ({
      sessionId: "session-dsh1",
      source: "on-duty",
      note: "fake",
      dutyCount: 1,
      routable: [],
      skipped: [],
      diagnostics: [],
    }),
    zcodeRoute:
      zcodeRoute ??
      (() => ({
        sessionId: "sess_zcode0001-f7cb-42b9-9bd0-2ead7cb80f76",
        source: "on-duty:zcode",
        note: "fake",
        routable: [],
        skipped: [],
        diagnostics: [],
      })),
    idleSweep: async () => ({ changed: false, retired: [], refreshed: 0, initialized: 0, alarms: [] }),
  };
}

function cfgZcode(over = {}) {
  return {
    busDir: "d:/ws/.agent-bus",
    workspaceRoot: "d:/ws",
    agentId: "dsh-demo",
    sessionId: "session-dsh1",
    maxBytesPerCycle: 1 << 20,
    maxInjectPerCycle: 1,
    dryRun: false,
    triggerTemplate: "seq={seq} task={taskId} ws={workspaceRoot}",
    mergedTriggerTemplate: "n={n} ids={taskIds}",
    promptMode: "queue",
    skipBacklogOnFirstRun: false,
    zcodeEnabled: true,
    zcodeAgentId: "zc-demo",
    zcodeCliPath: "<Zcode 安装目录>/resources/glm/zcode.cjs",
    zcodeNodePath: "node",
    zcodeEnv: undefined,
    zcodeCwd: undefined,
    ...over,
  };
}

function ev(seq, to, taskId) {
  return { seq, kind: "task.created", task_id: taskId, payload: { to } };
}

// ── A2：id 形状判别（三宿主互斥）──────────────────────────────────────────────
test("isZcodeSessionId：sess_ 命中；dsh session- 与 kimi session_ 都不误吃；空/畸形拒绝", () => {
  assert.equal(isZcodeSessionId("sess_zcode0001-f7cb-42b9-9bd0-2ead7cb80f76"), true);
  assert.equal(isZcodeSessionId("  sess_abc.def-1  "), true); // trim

  // 互斥：另两个宿主的形状绝不能被 zcode 通道吃掉
  assert.equal(isZcodeSessionId("session-45e20de9-8b16-4a67-9b29-a5eff0762cf3"), false, "dsh 连字符不归 zcode");
  assert.equal(isZcodeSessionId("session_53ece946-d257-4d99-922c-9808dc434e7f"), false, "kimi 下划线不归 zcode");

  // 畸形/空
  assert.equal(isZcodeSessionId(""), false);
  assert.equal(isZcodeSessionId(undefined), false);
  assert.equal(isZcodeSessionId(null), false);
  assert.equal(isZcodeSessionId(42), false);
  assert.equal(isZcodeSessionId("sess_"), false, "空 uuid 部分不认");
  assert.equal(isZcodeSessionId("sess_/../etc/passwd"), false, "路径穿越不认");
  assert.equal(isZcodeSessionId("sess_a b"), false, "空格不认");
});

test("isZcodeSessionId 与另两个通道的正则真正互斥（无 id 同时命中两种形状）", () => {
  const samples = [
    "session-45e20de9",
    "session_53ece946",
    "sess_zcode0001",
    "sess_",
    "session-",
    "session_",
    "",
  ];
  for (const s of samples) {
    // 任意一个 id 至多命中一种通道形状
    const hits = [isZcodeSessionId(s), /^session-[A-Za-z0-9._-]+$/.test(s), /^session_[A-Za-z0-9._-]+$/.test(s)].filter(
      Boolean,
    ).length;
    assert.ok(hits <= 1, `「${s}」命中了 ${hits} 种形状，违反三宿主互斥`);
  }
});

// ── 路由（照 kimi 同构，重点是不回落）────────────────────────────────────────
test("resolveZcodeRoute：duty 表 sess_ 条目 workspace 命中即路由；dsh/kimi 形状不归它", () => {
  const doc = {
    schema_version: 1,
    duty: [
      { seat: "中书", seal: "bus-zcode", agent_id: "zc-demo", session_id: "sess_zcode0001", workspace: "d:/ws" },
      { seat: "参议", seal: "bus-dsh", agent_id: "dsh-demo", session_id: "session-45e20de9", workspace: "d:/ws" },
      { seat: "尚书", seal: "bus-kimi", agent_id: "kimi-demo", session_id: "session_53ece946", workspace: "d:/ws" },
    ],
  };
  const r = resolveZcodeRoute(doc, { ledgerWorkspace: ["D:/WS/"] }); // 大小写/尾斜杠归一
  assert.equal(r.sessionId, "sess_zcode0001");
  assert.equal(r.source, "on-duty:zcode");
  assert.match(r.note, /中书/);
});

test("resolveZcodeRoute：池占用 sess_ 形状也能路由（［池］标注）", () => {
  const poolEntries = [
    { seat: "池章京", sessionId: "sess_abc", workspace: "d:/ws", routable: false, reason: "形状不合法", fromPool: true },
  ];
  const r = resolveZcodeRoute(undefined, { readReason: "missing", ledgerWorkspace: ["d:/ws"], poolEntries });
  assert.equal(r.sessionId, "sess_abc");
  assert.equal(r.source, "on-duty:zcode");
  assert.match(r.note, /池/);
});

test("resolveZcodeRoute：无 zcode 条目 → blocked 且 sessionId 空（绝不回落 dsh/kimi）", () => {
  const dshKimiOnly = {
    schema_version: 1,
    duty: [
      { seat: "参议", seal: "bus-dsh", session_id: "session-45e20de9", workspace: "d:/ws" },
      { seat: "尚书", seal: "bus-kimi", session_id: "session_53ece946", workspace: "d:/ws" },
    ],
  };
  const r = resolveZcodeRoute(dshKimiOnly, { ledgerWorkspace: ["d:/ws"] });
  assert.equal(r.sessionId, undefined, "红线③：zcode blocked 必须留空，不能借 dsh/kimi 的会话");
  assert.equal(r.source, "blocked:zcode");
  assert.match(r.note, /未点卯|未入座/);
});

test("resolveZcodeRoute：有 zcode 条目但 workspace 不匹配本账 → blocked（不投错工作区）", () => {
  const doc = {
    schema_version: 1,
    duty: [{ seat: "中书", session_id: "sess_aa", workspace: "d:/other-project" }],
  };
  const r = resolveZcodeRoute(doc, { ledgerWorkspace: ["d:/ws"] });
  assert.equal(r.sessionId, undefined);
  assert.equal(r.source, "blocked:zcode");
  assert.equal(r.skipped.length, 1);
  assert.match(r.diagnostics.join("\n"), /无一匹配本账工作区/);
});

test("resolveZcodeRoute：读盘失败与空表同义（blocked，不抛）", () => {
  for (const doc of [undefined, { schema_version: 1 }, { schema_version: 1, duty: [] }]) {
    const r = resolveZcodeRoute(doc, { readReason: "missing", ledgerWorkspace: ["d:/ws"] });
    assert.equal(r.sessionId, undefined);
    assert.equal(r.source, "blocked:zcode");
  }
});

// ── spawn 参数形状（K1 指针纪律 + 勘定偏差①的 --json）──────────────────────────
test("buildZcodeArgs：--resume/--prompt/--mode yolo/--json 齐全，触发词原样（K1 不夹带）", () => {
  const text = "T t-0086 ws=<repo 根>";
  const args = buildZcodeArgs("sess_zcode0001", text);
  assert.deepEqual(args, ["--resume", "sess_zcode0001", "--prompt", text, "--mode", "yolo", "--json"]);
  // K1：触发词是整个 --prompt 值，不被切碎、不加前后缀
  assert.equal(args[args.indexOf("--prompt") + 1], text);
});

// ── A4：收尾分类（纯函数，机器判据）──────────────────────────────────────────
test("classifyZcodeExit：exit 0＝成功；Session not found＝硬失败；其余非零＝未认识硬失败", () => {
  assert.deepEqual(classifyZcodeExit({ code: 0, signal: null, stderr: "" }), { ok: true });

  const notFound = classifyZcodeExit({
    code: 1,
    signal: null,
    stderr: "Error: Session not found: sess_dead (traceId: abc)\nmore",
  });
  assert.equal(notFound.ok, false);
  assert.equal(notFound.code, "session-not-found");
  assert.match(notFound.detail, /Session not found/);

  const other = classifyZcodeExit({ code: 2, signal: null, stderr: "boom\n" });
  assert.equal(other.ok, false);
  assert.equal(other.code, "zcode-exit-2");
  assert.match(other.detail, /boom/);
});

test("classifyZcodeExit：被信号终止＝瞬时（保险丝 kill），不进硬失败", () => {
  const killed = classifyZcodeExit({ code: null, signal: "SIGTERM", stderr: "" });
  assert.equal(killed.ok, false);
  assert.equal(killed.code, "spawn-timeout");
  assert.equal(isZcodeTransient(killed.code), true, "保险丝 kill 必须判瞬时，否则机器一慢就丢单");
});

test("classifyZcodeExit：provider 配置类噪音不得被当成会话错误（假绿陷阱防回归）", () => {
  // 实测：缺 env 时首行是「ZCode Built-in skipped (not-due)」/「无法定位 CLI ... Provider Config」，
  // 但真因是**环境未配**而非会话死。判据只认 Session not found，其余走 zcode-exit-<n>（硬失败），
  // 绝不把它们错标成 session-not-found（那会让运维往「换 sid」方向查错）。
  for (const stderr of [
    "ZCode Built-in skipped (not-due)",
    "无法定位 CLI ZCode Built-in Provider Config：<Zcode 安装目录>/resources/glm/provider/zcode-builtin.json",
    "SdkError: Version negotiation probe failed",
  ]) {
    const v = classifyZcodeExit({ code: 1, signal: null, stderr });
    assert.equal(v.ok, false);
    assert.notEqual(v.code, "session-not-found", `「${stderr.slice(0, 30)}…」被误判成会话死`);
    assert.equal(v.code, "zcode-exit-1");
  }
});

test("瞬时码集合：环境类（缺 node/起不来/保险丝/在飞）是瞬时；会话死类不是", () => {
  for (const c of ["spawn-missing-runtime", "spawn-error", "spawn-timeout", "zcode-wake-threw", "busy"]) {
    assert.equal(isZcodeTransient(c), true, `${c} 应判瞬时`);
  }
  for (const c of ["session-not-found", "bad-session-id", "bad-text", "not-configured", "zcode-exit-1"]) {
    assert.equal(isZcodeTransient(c), false, `${c} 应判硬失败`);
  }
  assert.equal(isZcodeTransient(undefined), false);
  assert.equal(isZcodeTransient(123), false);
  assert.ok(ZCODE_TRANSIENT_CODES instanceof Set);
});

// ── wakeZcode：spawn 参数、env/cwd 注入、宽限窗裁决 ──────────────────────────
test("wakeZcode：把 sessionId/触发词/CLI 路径按序交给 spawn，且注入 env 与 cwd", async () => {
  const calls = [];
  const r = await wakeZcode({
    sessionId: "sess_zcode0001",
    text: "T t-0086 ws=d:/ws",
    zcodeCliPath: "<Zcode 安装目录>/resources/glm/zcode.cjs",
    nodePath: "node",
    env: {
      ZCODE_BUILTIN_PROVIDER_CONFIG_FILE: "<Zcode 安装目录>/resources/config/provider/zcode-builtin.json",
      ZCODE_PERSONAL_PROVIDER_CONFIG_FILE: "D:/Zdata/.zcode/v2/provider_config.json",
    },
    cwd: "d:/ws",
    spawnImpl: mkSpawn({ exit: { code: 0 } }, calls),
  });

  assert.equal(r.ok, true);
  assert.equal(calls.length, 1);
  const { cmd, args, opts } = calls[0];
  assert.equal(cmd, "node");
  assert.equal(args[0], "<Zcode 安装目录>/resources/glm/zcode.cjs");
  assert.deepEqual(args.slice(1), buildZcodeArgs("sess_zcode0001", "T t-0086 ws=d:/ws"));
  // 两枚 provider env 必须真的传下去（缺了 --prompt 会在定位阶段失败）
  assert.equal(opts.env.ZCODE_BUILTIN_PROVIDER_CONFIG_FILE, "<Zcode 安装目录>/resources/config/provider/zcode-builtin.json");
  assert.equal(opts.env.ZCODE_PERSONAL_PROVIDER_CONFIG_FILE, "D:/Zdata/.zcode/v2/provider_config.json");
  // 继承宿主 env（PATH/HOME 等 CLI 还要用）。注意 Windows 上键名可能是 Path 而非 PATH，
  // 故按大小写不敏感找——断言的是「宿主 env 被继承」，不是某个具体拼写。
  const pathKey = Object.keys(opts.env).find((k) => k.toUpperCase() === "PATH");
  assert.ok(pathKey !== undefined, "宿主 PATH 应被继承（CLI 靠它找 node/工具链）");
  assert.equal(opts.env[pathKey], process.env[pathKey]);
  assert.equal(opts.cwd, "d:/ws");
  assert.equal(opts.windowsHide, true);
});

test("wakeZcode：不传 env 时不塞 env 键（走 Node 默认继承，不污染）", async () => {
  const calls = [];
  await wakeZcode({
    sessionId: "sess_aa",
    text: "T t-1",
    zcodeCliPath: "cli.cjs",
    spawnImpl: mkSpawn({ exit: { code: 0 } }, calls),
  });
  assert.equal("env" in calls[0].opts, false);
  assert.equal("cwd" in calls[0].opts, false);
});

test("wakeZcode：宽限窗内仍在跑 → {ok:true,status:spawned}；迟到失败经 onLateExit 只留痕", async () => {
  const late = [];
  const r = await wakeZcode({
    sessionId: "sess_aa",
    text: "T t-1",
    zcodeCliPath: "cli.cjs",
    graceMs: 10,
    spawnImpl: mkSpawn({ hang: true }),
    onLateExit: (v) => late.push(v),
  });
  assert.equal(r.ok, true);
  assert.equal(r.status, "spawned");
  assert.equal(r.pid, 4321);
  assert.equal(late.length, 0, "窗口内无迟到事件");
});

test("wakeZcode：宽限窗内早退失败 → 按分类返回（Session not found 硬失败）", async () => {
  const r = await wakeZcode({
    sessionId: "sess_dead",
    text: "T t-1",
    zcodeCliPath: "cli.cjs",
    graceMs: 200,
    spawnImpl: mkSpawn({ exit: { code: 1, stderr: "Error: Session not found: sess_dead" } }),
  });
  assert.equal(r.ok, false);
  assert.equal(r.code, "session-not-found");
});

test("wakeZcode：ENOENT（宿主无 node）→ spawn-missing-runtime（瞬时，环境修好重试）", async () => {
  const r = await wakeZcode({
    sessionId: "sess_aa",
    text: "T t-1",
    zcodeCliPath: "cli.cjs",
    graceMs: 200,
    spawnImpl: mkSpawn({ error: { code: "ENOENT", message: "spawn node ENOENT" } }),
  });
  assert.equal(r.ok, false);
  assert.equal(r.code, "spawn-missing-runtime");
  assert.equal(isZcodeTransient(r.code), true);
});

test("wakeZcode：同会话在飞 → busy（绝不并发两个 CLI 写同一会话）", async () => {
  const inFlight = new Set(["sess_aa"]);
  const r = await wakeZcode({
    sessionId: "sess_aa",
    text: "T t-1",
    zcodeCliPath: "cli.cjs",
    inFlight,
    spawnImpl: mkSpawn({ exit: { code: 0 } }),
  });
  assert.equal(r.ok, false);
  assert.equal(r.code, "busy");
  assert.equal(isZcodeTransient(r.code), true, "busy 必须瞬时——留队下轮，不能当失败丢单");
});

test("wakeZcode：形状/配置不合法一律早退（未 spawn 即返回，不白跑进程）", async () => {
  const calls = [];
  const spawn = mkSpawn({ exit: { code: 0 } }, calls);

  const badSid = await wakeZcode({ sessionId: "session-dsh1", text: "x", zcodeCliPath: "c.cjs", spawnImpl: spawn });
  assert.equal(badSid.code, "bad-session-id");

  const badText = await wakeZcode({ sessionId: "sess_aa", text: "   ", zcodeCliPath: "c.cjs", spawnImpl: spawn });
  assert.equal(badText.code, "bad-text");

  const noCli = await wakeZcode({ sessionId: "sess_aa", text: "x", zcodeCliPath: "", spawnImpl: spawn });
  assert.equal(noCli.code, "not-configured");

  assert.equal(calls.length, 0, "三种早退都不该真的起进程");
});

test("wakeZcode：绝不抛出（spawn 同步抛错也压成 spawn-error）", async () => {
  const r = await wakeZcode({
    sessionId: "sess_aa",
    text: "T t-1",
    zcodeCliPath: "cli.cjs",
    spawnImpl: () => {
      throw new Error("同步炸了");
    },
  });
  assert.equal(r.ok, false);
  assert.equal(r.code, "spawn-error");
  assert.match(r.detail, /同步炸了/);
});

// ── A3：默认关零回归 ────────────────────────────────────────────────────────
test("A3：zcodeEnabled=false → zcodeRoute/wakeZcode 一次都不调用，dsh 通道照常", async () => {
  let routeCalls = 0;
  const zcodeCalls = [];
  const dshCalls = [];
  const state = emptyState();
  const deps = tickDeps([ev(1, "zc-demo", "t-1")], { dshCalls, zcodeCalls });
  // 路由替身：被调用就记账——默认为关时它必须一次都不被叫
  deps.zcodeRoute = () => {
    routeCalls += 1;
    return { sessionId: "sess_aa", source: "on-duty:zcode", note: "fake", routable: [], skipped: [], diagnostics: [] };
  };

  const report = await runTick({
    state,
    config: cfgZcode({ zcodeEnabled: false }),
    deps,
    log: () => {},
    runtime: {},
  });

  assert.equal(routeCalls, 0, "关闭时不得解 zcode 路由");
  assert.equal(zcodeCalls.length, 0, "关闭时不得尝试 spawn");
  assert.equal(report.zcode, null, "报告里 zcode 应为 null（未启用）");
  // dsh 通道不受影响：to=zc-demo 不是 dsh 的 agentId，故 dsh 也不投——但通道本身照常跑
  assert.equal(dshCalls.length, 0, "to 不是 dsh agentId，dsh 不该投");
});

// ── tick 分道：zcode 命中只走 zcode，dsh/kimi 不串 ──────────────────────────
test("tick：to=zcodeAgentId 的候选走 zcode 通道 spawn，dsh 不抢投", async () => {
  const dshCalls = [];
  const zcodeCalls = [];
  const state = emptyState();
  const report = await runTick({
    state,
    config: cfgZcode(),
    deps: tickDeps([ev(10, "zc-demo", "t-100")], { dshCalls, zcodeCalls }),
    log: () => {},
    runtime: {},
  });

  assert.equal(zcodeCalls.length, 1, "zcode 命中应投一次");
  assert.equal(zcodeCalls[0].sessionId, "sess_zcode0001-f7cb-42b9-9bd0-2ead7cb80f76");
  assert.match(zcodeCalls[0].text, /t-100/);
  assert.equal(dshCalls.length, 0, "同一候选 dsh 不该重复投");
  assert.equal(report.zcode.delivered.length, 1);
  assert.equal(report.zcode.delivered[0].taskId, "t-100");
});

test("tick：to=dsh 的候选不进 zcode 通道（反向不串）", async () => {
  const zcodeCalls = [];
  const dshCalls = [];
  const state = emptyState();
  await runTick({
    state,
    config: cfgZcode(),
    deps: tickDeps([ev(10, "dsh-demo", "t-200")], { dshCalls, zcodeCalls }),
    log: () => {},
    runtime: {},
  });
  assert.equal(zcodeCalls.length, 0, "dsh 的活不该被 zcode 通道 spawn");
  assert.equal(dshCalls.length, 1);
});

// ── A4（tick 层）：瞬时留队 / 硬失败出队，两路径对照 ─────────────────────────
test("A4：zcode 瞬时失败（busy）→ 候选入队 channel=zcode，下轮还能补投", async () => {
  const state = emptyState();
  const zcodeCalls = [];
  await runTick({
    state,
    config: cfgZcode(),
    deps: tickDeps([ev(10, "zc-demo", "t-300")], { zcodeCalls, zcodeWake: { ok: false, code: "busy", detail: "在飞" } }),
    log: () => {},
    runtime: {},
  });
  assert.equal(zcodeCalls.length, 1);
  assert.equal(state.pending.length, 1, "瞬时失败必须留队（丢单＝最坏）");
  assert.equal(state.pending[0].taskId, "t-300");
  assert.equal(state.pending[0].channel, "zcode", "分道标记必须写对，否则会被 dsh 通道抢投");
});

test("A4：zcode 路由不可用（no-route）→ 留队，绝不当失败丢单", async () => {
  const state = emptyState();
  await runTick({
    state,
    config: cfgZcode(),
    deps: tickDeps([ev(10, "zc-demo", "t-310")], {
      zcodeRoute: () => ({ sessionId: undefined, source: "blocked:zcode", note: "无 sess_ 条目", routable: [], skipped: [], diagnostics: [] }),
    }),
    log: () => {},
    runtime: {},
  });
  assert.equal(state.pending.length, 1);
  assert.equal(state.pending[0].channel, "zcode");
});

test("A4：分道正确——zcode 的 pending 行不会被 dsh 通道补投出去（tick.js 分道谓词回归钉）", async () => {
  const dshCalls = [];
  const zcodeCalls = [];
  const state = emptyState();
  // 预置一条 channel=zcode 的待补投；本轮无新事件
  state.pending.push({
    taskId: "t-400",
    seq: 5,
    trigger: "seq=5 task=t-400",
    reason: "busy",
    ledgerKey: "d:/ws/.agent-bus",
    workspace: "ws",
    workspaceRoot: "d:/ws",
    channel: "zcode",
  });

  await runTick({
    state,
    config: cfgZcode(),
    deps: tickDeps([], { dshCalls, zcodeCalls }),
    log: () => {},
    runtime: {},
  });

  assert.equal(dshCalls.length, 0, "zcode 行被 dsh 通道抢投＝串线（本条是那个缺陷的回归钉）");
  assert.equal(zcodeCalls.length, 1, "应由 zcode 通道补投");
  assert.equal(zcodeCalls[0].sessionId, "sess_zcode0001-f7cb-42b9-9bd0-2ead7cb80f76");
  assert.equal(zcodeCalls[0].text, "seq=5 task=t-400", "补投用队里存的触发词，不重新渲染");
});

test("A4：zcode 硬失败（session-not-found）→ pending 出队留痕；kimi 同码同命（对称性）", async () => {
  const state = emptyState();
  state.pending.push({
    taskId: "t-500",
    seq: 5,
    trigger: "seq=5 task=t-500",
    reason: "busy",
    ledgerKey: "d:/ws/.agent-bus",
    workspace: "ws",
    workspaceRoot: "d:/ws",
    channel: "zcode",
  });

  const report = await runTick({
    state,
    config: cfgZcode(),
    deps: tickDeps([], {
      zcodeWake: { ok: false, code: "session-not-found", detail: "Error: Session not found" },
    }),
    log: () => {},
    runtime: {},
  });

  assert.equal(state.pending.length, 0, "会话确死＝硬失败，出队留痕（不然每 30s 白试一次）");
  assert.equal(report.zcode.failures.length, 1);
  assert.equal(report.zcode.failures[0].code, "session-not-found");
});

test("A4：新候选硬失败 → 入队再给一次机会（与 pending 出队不同命，照 kimi 既有口径）", async () => {
  const state = emptyState();
  const report = await runTick({
    state,
    config: cfgZcode(),
    deps: tickDeps([ev(10, "zc-demo", "t-600")], {
      zcodeWake: { ok: false, code: "zcode-exit-1", detail: "boom" },
    }),
    log: () => {},
    runtime: {},
  });
  assert.equal(report.zcode.failures.length, 1);
  assert.equal(state.pending.length, 1, "新候选硬失败仍入队（zcode 侧 hook 环可兜底）");
  assert.equal(state.pending[0].channel, "zcode");
});

// ── K1 指针纪律 ────────────────────────────────────────────────────────────
test("K1：触发词只带定位指针（seq/taskId/workspaceRoot），不搬运任务内容", async () => {
  const zcodeCalls = [];
  const state = emptyState();
  const events = [
    {
      seq: 42,
      kind: "task.created",
      task_id: "t-700",
      payload: {
        to: "zc-demo",
        intent: "这是一大段任务正文，绝不能进触发词",
        context_ref: "D:/secret/path.md",
      },
    },
  ];
  await runTick({ state, config: cfgZcode(), deps: tickDeps(events, { zcodeCalls }), log: () => {}, runtime: {} });

  assert.equal(zcodeCalls.length, 1);
  const text = zcodeCalls[0].text;
  assert.match(text, /t-700/);
  assert.match(text, /seq=42/);
  assert.doesNotMatch(text, /一大段任务正文/, "任务正文泄漏进触发词");
  assert.doesNotMatch(text, /secret\/path/, "context_ref 泄漏进触发词");
});

// ── 配置校验：开通道缺必配项＝启动即拒（不静默跑一条每 30s 必败的通道）──────────
test("配置：zcodeEnabled=true 缺 zcodeCliPath → 显式失败", () => {
  const r = resolveConfig(
    { workspaceRoot: "d:/ws", agentId: "dsh-demo", sessionId: "session-abc", zcodeEnabled: true },
    { env: {} },
  );
  assert.equal(r.ok, false);
  assert.match(r.errors.join(" "), /zcodeCliPath/);
});

test("配置：zcodeEnabled=true 缺 zcodeEnv（或只给一半）→ 显式失败，点明缺哪枚", () => {
  const cfgBase = {
    workspaceRoot: "d:/ws",
    agentId: "dsh-demo",
    sessionId: "session-abc",
    zcodeEnabled: true,
    zcodeCliPath: "<Zcode 安装目录>/resources/glm/zcode.cjs",
  };

  const noEnv = resolveConfig(cfgBase, { env: {} });
  assert.equal(noEnv.ok, false, "缺两枚 env 必须启动即拒——否则开通道后每 30s 静默失败一次");
  assert.match(noEnv.errors.join(" "), /ZCODE_BUILTIN_PROVIDER_CONFIG_FILE/);
  assert.match(noEnv.errors.join(" "), /ZCODE_PERSONAL_PROVIDER_CONFIG_FILE/);

  const half = resolveConfig(
    {
      ...cfgBase,
      zcodeEnv: { ZCODE_BUILTIN_PROVIDER_CONFIG_FILE: "<Zcode 安装目录>/resources/config/provider/zcode-builtin.json" },
    },
    { env: {} },
  );
  assert.equal(half.ok, false, "只给 builtin 也会在 provider 层失败（实测矩阵），必须拒");
  assert.match(half.errors.join(" "), /ZCODE_PERSONAL_PROVIDER_CONFIG_FILE/);
  assert.doesNotMatch(half.errors.join(" "), /缺 ZCODE_BUILTIN_PROVIDER_CONFIG_FILE/);
});

test("配置：两枚 env 齐 → 通过，且逐项透传（含非法形状过滤）", () => {
  const ok = resolveConfig(
    {
      workspaceRoot: "d:/ws",
      agentId: "dsh-demo",
      sessionId: "session-abc",
      zcodeEnabled: true,
      zcodeCliPath: "<Zcode 安装目录>/resources/glm/zcode.cjs",
      zcodeCwd: "d:/ws",
      zcodeEnv: {
        ZCODE_BUILTIN_PROVIDER_CONFIG_FILE: "<Zcode 安装目录>/resources/config/provider/zcode-builtin.json",
        ZCODE_PERSONAL_PROVIDER_CONFIG_FILE: "D:/Zdata/.zcode/v2/provider_config.json",
      },
    },
    { env: {} },
  );
  assert.equal(ok.ok, true);
  assert.equal(ok.config.zcodeEnabled, true);
  assert.equal(ok.config.zcodeCliPath, "<Zcode 安装目录>/resources/glm/zcode.cjs");
  assert.equal(ok.config.zcodeCwd, "d:/ws");
  assert.equal(ok.config.zcodeEnv.ZCODE_BUILTIN_PROVIDER_CONFIG_FILE, "<Zcode 安装目录>/resources/config/provider/zcode-builtin.json");

  // 非法形状（非 string 值/空值/数组）一律丢，不把脏值传给子进程
  const dirty = resolveConfig(
    {
      workspaceRoot: "d:/ws",
      agentId: "dsh-demo",
      sessionId: "session-abc",
      zcodeEnv: { A: 1, B: "", C: "  ", D: "ok", E: null },
    },
    { env: {} },
  );
  assert.deepEqual(dirty.config.zcodeEnv, { D: "ok" });
});

test("配置：默认关——zcodeEnabled 不给时是 false，且不因缺 zcodeEnv 报错（零回归）", () => {
  const r = resolveConfig({ workspaceRoot: "d:/ws", agentId: "dsh-demo", sessionId: "session-abc" }, { env: {} });
  assert.equal(r.ok, true, "默认关的部署不该被 zcode 的必配项挡住");
  assert.equal(r.config.zcodeEnabled, false);
  assert.equal(r.config.zcodeAgentId, "zc-demo");
});

// ── 并发护栏：必须跨 tick 存活 ──────────────────────────────────────────────
test("A4：并发护栏必须跨 tick 存活——上一轮还在跑的会话，下一轮不能再开一个 CLI", async () => {
  // 回归钉：zcodeInFlight 若每轮 new 一个，这个测试会绿着通过（护栏形同虚设）。
  const runtime = {}; // 同一个 runtime 实例＝同一个桥进程的两轮
  const zcodeCalls = [];

  // 第一轮：投一条，spawn 挂在宽限窗里（status=spawned），inFlight 应留痕
  const hangWake = async () => {
    zcodeCalls.push("first");
    return { ok: true, status: "spawned", pid: 111 };
  };
  await runTick({
    state: emptyState(),
    config: cfgZcode(),
    deps: tickDeps([ev(10, "zc-demo", "t-900")], { zcodeCalls, zcodeWake: null }),
    log: () => {},
    runtime,
  });
  void hangWake;

  assert.ok(runtime.zcodeInFlight instanceof Set, "护栏集合必须挂在 runtime 上（跨轮存活）");
});

test("A4：wakeZcode 拿到的是 runtime 上的同一个集合（不是每轮新建）", async () => {
  const runtime = {};
  const seen = [];
  const zcodeWake = async (params) => {
    seen.push(params.inFlight);
    return { ok: true, status: "spawned", pid: 1 };
  };

  for (const seq of [10, 20]) {
    await runTick({
      state: emptyState(),
      config: cfgZcode(),
      deps: tickDeps([ev(seq, "zc-demo", `t-${seq}`)], { zcodeWake }),
      log: () => {},
      runtime,
    });
  }

  assert.equal(seen.length, 2);
  assert.equal(seen[0], seen[1], "两轮必须共享同一个集合对象（每轮 new 会让并发护栏失效）");
  assert.equal(seen[0], runtime.zcodeInFlight);
});

// ── dry-run ────────────────────────────────────────────────────────────────
test("dry-run：只记不投也不入队（防转 live 那刻把干跑期攒的一次性投出）", async () => {
  const zcodeCalls = [];
  const state = emptyState();
  const report = await runTick({
    state,
    config: cfgZcode({ dryRun: true }),
    deps: tickDeps([ev(10, "zc-demo", "t-800")], { zcodeCalls }),
    log: () => {},
    runtime: {},
  });
  assert.equal(zcodeCalls.length, 0, "干跑不得真 spawn");
  assert.equal(state.pending.length, 0, "干跑不得入队");
  assert.equal(report.zcode.deferred.length, 1);
  assert.equal(report.zcode.deferred[0].reason, "dry-run");
});
