// tx-01a.fault-injection.test.ts — TX-01A 故障注入回归（方案卷 §六·TX-01A 原文验收门）
//
// 存在理由：Phase 1 六个 P1 场景原先只有「审查期临时复现脚本」——脚本在本次审查结束后就没了，
// 下一个人改回旧写法时没有任何东西会红。本套件把那六次复现固化成正式门，并把「夹具形状保真」
// （修复原则⑦）落成机器断言：**盘面与文件名一律由生产写侧函数生成**，手写形状必须注释声明。
//
// 分组（方案卷验收门逐条）：
//   ① HX-01 /state 跨工作区隔离 ＋ HX-06 畸形入参存活（含「畸形请求后 /healthz 仍 200」联合锚）
//   ② HX-03 启动锁异常清理（load 抛错／bind 抛错／正常 close 三档 ＋ 活实例仍拒启动）
//   ③ HX-04 rotate 崩溃点三时点（rename 后／新段头后／saveIndex 后）——重启后任务态与高水位齐全
//   ④ HX-04 二次轮转不覆盖封段（改名保留形态；断言旧内容在盘上仍可读）
//   ⑤ HX-02 唤醒尾窗丢单（旧 created 被 200 条噪声挤出后仍命中；state.json 坏则不误投）
//   ⑥ RLY-03 归档抬底口径一致（写侧产出的每个归档名都能被抬底扫描匹配 ＋ 真轮转端到端抬底）
//   ⑦ SX-03＋HX-01 联合锚（收紧后仍取 server 新鲜面；降级必须可观测，不静默）
//
// 纪律：全部临时 home／临时工作区／PORT_BASE 段（默认 18900，可用 BUS_TEST_PORT_BASE 换段），
// 不触碰真实总线（17341）。本套件独立成行注册进 tools/test-all.mjs，失败自动附最小复现命令。
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import net from "node:net";
import http from "node:http";
import path from "node:path";
import zlib from "node:zlib";
import { createHash } from "node:crypto";
import { spawn, execFile } from "node:child_process";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import {
  SCHEMA_VERSION,
  DEFAULTS,
  writeJsonAtomic,
  saveWorkspacesFile,
  saveConfig,
  readJson,
  readJsonl,
  loadConfig,
  EventStream,
  SnapshotStore,
  archiveNameOf,
  sealedNameOf,
  isArchiveName,
  type BusEvent,
} from "../../server/src/store.js";
import { createRuntime, BusError, type Runtime } from "../../server/src/bus.js";
import { startServer, type StartResult } from "../../server/src/http.js";
import { mintPrincipal } from "../../server/src/deploy.js";
import { normalizeWorkspaceRoot } from "../../server/src/workspace.js";
import { setupAccEnv, cleanupAccEnv, tmpRoot, waitHealthyPort, killBusHome } from "../acceptance/helpers.js";

const PORT_BASE = Number(process.env.BUS_TEST_PORT_BASE ?? 18900);
const SERVER_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "server");
const TSX_CLI = path.join(
  path.dirname(createRequire(path.join(SERVER_DIR, "package.json")).resolve("tsx/package.json")),
  "dist",
  "cli.mjs",
);
const execFileAsync = promisify(execFile);

/** 最小复现命令：失败断言自动附上（方案卷验收门「失败时输出最小复现命令」）。 */
const REPRO =
  "cd server && node node_modules/tsx/dist/cli.mjs --test ../tests/injection/tx-01a.fault-injection.test.ts";
function group(
  name: string,
  optsOrFn: { todo?: string } | (() => Promise<void> | void),
  maybeFn?: () => Promise<void> | void,
): void {
  const fn = (typeof optsOrFn === "function" ? optsOrFn : maybeFn)!;
  const opts = typeof optsOrFn === "function" ? {} : optsOrFn;
  test(name, { ...opts }, async () => {
    try {
      await fn();
    } catch (e) {
      const original = e instanceof Error ? e : new Error(String(e));
      const hint = `\n↳ 最小复现：${REPRO} --test-name-pattern=${JSON.stringify(name)}`;
      original.message = `${original.message}${hint}`;
      throw original;
    }
  });
}

/** 临时 home／工作区底座：两名册身份（已 joined＝不额外产生 agent.joined 事件，事件数可预测）。 */
function mkHome(tmp: string): { home: string; ws: string; wKey: string } {
  const home = path.join(tmp, "home");
  const ws0 = path.join(tmp, "ws");
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(ws0, { recursive: true });
  // macOS realpath 归一（0.3.0 CI 实咬）：darwin 的 $TMPDIR 在 /var/folders＝/private/var 符号链接，
  // runtime 载入时 resolveRealpathOrResolve 会归一到 /private 形态——写盘若用原 /var 字符串，
  // 观测集两形态并存→WORKSPACE_AMBIGUOUS 假红。Windows realpathSync 无害。
  const ws = fs.realpathSync(ws0);
  // wKey 用 normalizeWorkspaceRoot 口径（server 同源）：POSIX 上手写 toLowerCase/正斜杠与
  // registerWorkspace 的 key 口径不一致＝rt.ws.get(wKey) 拿到另一个 ctx 实例（崩溃注入挂错实例
  // →「Missing expected exception」假红，CI r3 实咬）。
  const wKey = normalizeWorkspaceRoot(ws).key;
  const hash = (s: string) => createHash("sha256").update(s, "utf8").digest("hex");
  const principal = (id: string) => ({
    agent_id: id,
    token_hash: hash(`tok-${id}`),
    ide: id === "A" ? "zcode" : "dsh",
    cursor: 0,
    workspace_roots: [wKey],
    joined: true,
    created_at: new Date().toISOString(),
    schema_version: SCHEMA_VERSION,
  });
  // issued[] 必须填（生产形态）：bus.ts load() 的差集告警按 issued.agent_id 过滤 roster，
  // 空 issued 会让所有 task.created 行被当「外来代写入」滤掉——「缺失可观测」类锚会假绿。
  const issued = [
    { ide: "zcode", name: "bus-A", token: "tok-A", agent_id: "A", at: new Date().toISOString() },
    { ide: "dsh", name: "bus-B", token: "tok-B", agent_id: "B", at: new Date().toISOString() },
  ];
  writeJsonAtomic(path.join(home, "principals.json"), {
    schema_version: SCHEMA_VERSION,
    principals: [principal("A"), principal("B")],
    issued,
  });
  writeJsonAtomic(path.join(home, "config.json"), {
    schema_version: SCHEMA_VERSION,
    port: PORT_BASE + 11,
    as_tag_infer: false,
  });
  saveWorkspacesFile(home, { schema_version: 1, workspaces: [{ key: wKey, root: ws }] });
  return { home, ws, wKey };
}

function openRuntime(home: string, streamOpts?: { segmentSize?: number; activeSegments?: number }): Runtime {
  const rt = createRuntime({ home, streamOpts });
  rt.load();
  rt.join(rt.findPrincipal("tok-A")!, rt.workspaces.workspaces[0]!.root);
  return rt;
}

function delegate(rt: Runtime, intent: string): string {
  // workspace_root 显式传（t-0498 后 CI linux 实咬）：无参形态走 resolveFor 的观测歧义判，
  // createRuntime 直跑链下观测集可能出现同串双条（registerWorkspace 有去重但 known 判据按条数），
  // POSIX runner 上炸 WORKSPACE_AMBIGUOUS——显式命中不进歧义判，三平台一致。
  return rt.opDelegate(rt.findPrincipal("tok-A")!, {
    to: "B",
    intent,
    workspace_root: rt.workspaces.workspaces[0]!.root,
  }).task_id;
}

async function fetchRaw(port: number, p: string, token?: string): Promise<{ status: number; body: string }> {
  const r = await fetch(`http://127.0.0.1:${port}${p}`, {
    headers: token ? { authorization: `Bearer ${token}` } : {},
    signal: AbortSignal.timeout(5000),
  });
  return { status: r.status, body: await r.text() };
}

// ─────────────────────────────────────────────────────────────────────────────
// ① HX-01＋HX-06：/state 工作区隔离与畸形入参存活（联合锚）
// ─────────────────────────────────────────────────────────────────────────────
group("ⅰ HX-01 跨工作区隔离＋HX-06 畸形入参存活：403/400/401 三级分离且进程不死", async () => {
  const env = setupAccEnv([
    { id: "A", ide: "zcode", token: "tok-A" },
    { id: "B", ide: "dsh", token: "tok-B" },
  ]);
  let srv: StartResult | null = null;
  const port = PORT_BASE + 11;
  try {
    const A = env.principal("A");
    const B = env.principal("B");
    env.rt.join(A, env.ws("ws1"));
    env.rt.join(B, env.ws("ws2"));
    env.rt.opDelegate(A, { to: B.agent_id, intent: "ws1 任务", workspace_root: env.ws("ws1") });
    env.rt.opDelegate(B, { to: A.agent_id, intent: "ws2 任务", workspace_root: env.ws("ws2") });
    srv = await startServer({ home: env.home, runtime: env.rt, port });
    const pid = srv.pid;

    // 本工作区正常返回
    const own = await fetchRaw(port, "/state", "tok-A");
    assert.equal(own.status, 200, "本工作区 /state 应 200");
    const ownBody = JSON.parse(own.body) as { tasks: { workspace_root: string }[] };
    assert.ok(ownBody.tasks.length > 0, "A 应看到 ws1 活跃任务");
    assert.ok(
      ownBody.tasks.every((t) => t.workspace_root.includes("ws1")),
      "无参 /state 不得混入 ws2",
    );

    // 跨工作区 → 403，且文案不回显路径（不泄露存在性）
    const forbidden = await fetchRaw(
      port,
      `/state?workspace_root=${encodeURIComponent(env.ws("ws2"))}`,
      "tok-A",
    );
    assert.equal(forbidden.status, 403, "显式查询未观测工作区必须 403");
    assert.ok(forbidden.body.includes("WORKSPACE_FORBIDDEN"), "403 应带 WORKSPACE_FORBIDDEN 码");
    assert.ok(!forbidden.body.includes("ws2"), "403 文案不得回显请求路径（不泄露存在性）");
    assert.ok(!forbidden.body.includes(env.root.replaceAll("\\", "/")), "403 文案不得回显临时根路径");

    // 无 token 仍 401（认证面先于入参归一）
    assert.equal((await fetchRaw(port, "/state")).status, 401, "无 token → 401");
    assert.equal(
      (await fetchRaw(port, `/state?workspace_root=${encodeURIComponent(env.ws("ws2"))}`)).status,
      401,
      "无 token 且跨区 → 仍先 401（不因入参先泄 403）",
    );

    // HX-06：畸形入参 → 400，绝不杀进程
    for (const bad of ["", "%20", "%20%20", "%09"]) {
      const r = await fetchRaw(port, `/state?workspace_root=${bad}`, "tok-A");
      assert.equal(r.status, 400, `workspace_root=${JSON.stringify(bad)} 必须 400（修前进程直接退出）`);
      assert.ok(r.body.includes("INVALID"), "400 应带 INVALID 码");
      assert.ok(r.body.includes("workspace_root"), "400 应标出字段名");
    }
    // 联合锚：畸形请求后 /healthz 仍 200 且同一 pid（进程存活，不是被守护器重启）
    const health = await fetchRaw(port, "/healthz");
    assert.equal(health.status, 200, "畸形请求后 /healthz 必须仍 200");
    const hj = JSON.parse(health.body) as { status: string; pid: number; name: string };
    assert.equal(hj.name, "agent-bus");
    assert.equal(hj.status, "ready", "总线仍 ready");
    assert.equal(hj.pid, pid, "同一进程（pid 未变）——存活而非被重启");
  } finally {
    if (srv) await srv.close();
    cleanupAccEnv(env);
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// ② HX-03：启动锁统一收口——四条路径都必须把 bus.lock 还回去
// ─────────────────────────────────────────────────────────────────────────────
// 修前病灶（方案卷 HX-03）：取锁后真正会泄漏的只有两段——createRuntime()/runtime.load() 与
// srv.listen()；bindWithPortChoice()/saveConfig() 已各自 releaseBusLock 后 rethrow，不得再包一层。
group("ⅱ-a HX-03 load 抛错（ENOTDIR）后 bus.lock 不得残留", async () => {
  const tmp = tmpRoot("tx01a-hx03a-");
  try {
    const home = path.join(tmp, "home");
    const notDir = path.join(tmp, "not-a-directory");
    fs.mkdirSync(home, { recursive: true });
    fs.writeFileSync(notDir, "x", "utf8");
    saveWorkspacesFile(home, {
      schema_version: 1,
      workspaces: [{ key: notDir.replaceAll("\\", "/").toLowerCase(), root: notDir }],
    });
    await assert.rejects(() => startServer({ home, port: PORT_BASE + 12 }), /ENOTDIR|not a directory/);
    assert.equal(fs.existsSync(path.join(home, "bus.lock")), false, "load 失败后不得遗留启动锁");
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

group("ⅱ-b HX-03 端口绑定失败后 bus.lock 不得残留", async () => {
  const tmp = tmpRoot("tx01a-hx03b-");
  try {
    const home = path.join(tmp, "home");
    fs.mkdirSync(home, { recursive: true });
    // 越界端口直传（不走 config——saveConfig 会拒非法端口，落不到盘）：bindWithPortChoice
    // 逐号探 70000..70019 全部 listen 失败 → 抛「无法找到可用端口」。
    await assert.rejects(
      () => startServer({ home, port: 70000 }),
      /无法找到可用端口|EADDRNOTAVAIL|ERR_SOCKET_BAD_PORT|options\.port/i,
    );
    assert.equal(fs.existsSync(path.join(home, "bus.lock")), false, "绑定失败后不得遗留启动锁");
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

group("ⅱ-c HX-03 正常 close 后 bus.lock 不得残留", async () => {
  const tmp = tmpRoot("tx01a-hx03c-");
  let srv: StartResult | null = null;
  try {
    const { home } = mkHome(tmp);
    srv = await startServer({ home, port: PORT_BASE + 13 });
    assert.equal(fs.existsSync(path.join(home, "bus.lock")), true, "运行期锁应在位");
    await srv.close();
    srv = null;
    assert.equal(fs.existsSync(path.join(home, "bus.lock")), false, "正常 close 后锁必须消失");
  } finally {
    if (srv) await srv.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

group("ⅱ-d HX-03 活实例持锁时仍拒绝启动，且不得改写既有锁", async () => {
  const tmp = tmpRoot("tx01a-hx03d-");
  try {
    const { home } = mkHome(tmp);
    const lockFile = path.join(home, "bus.lock");
    writeJsonAtomic(lockFile, {
      pid: process.pid,
      port: PORT_BASE + 14,
      started_at: new Date().toISOString(),
      schema_version: SCHEMA_VERSION,
    });
    const before = fs.readFileSync(lockFile, "utf8");
    await assert.rejects(() => startServer({ home, port: PORT_BASE + 14 }), /已有总线实例在运行/);
    assert.equal(fs.readFileSync(lockFile, "utf8"), before, "被拒启动不得改写既有锁（别人的锁不许动）");
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

// ─────────────────────────────────────────────────────────────────────────────

// ─────────────────────────────────────────────────────────────────────────────
// ─────────────────────────────────────────────────────────────────────────────
// ③ HX-04 rotate 崩溃点三时点（验收门「三个崩溃点重启后任务状态与事件高水位正确」）
// ─────────────────────────────────────────────────────────────────────────────
// rotate() 真实顺序（store/segments.ts）：关 fd → rename 封段 → 建新段头 → push 索引
// → saveIndex()（提交）→ onRotated()（轮转强制快照＋seq.persist）→ 异步 gzip。
//   · 崩点一：rename 后、新段头未建（events.jsonl 已移走，新空段头尚未 writeFileSync）
//   · 崩点二：新段头已建、saveIndex 未提交（盘上索引仍写 seg1 → events.jsonl）
//   · 崩点三：saveIndex 已提交、onRotated 的强制快照未写
// 三时点全走**真 Runtime**（onRotated 由 bus/workspace.ts 注入）＋真 opDelegate 产事件，
// 不手搭 EventStream 冒充——生产接线里的强制快照正是崩点三的关键行为。

// 【本组夹具的关键约束，踩过的坑记在此】**崩点一/二必须只派一张单**：segmentSize=2 时
// bus.started＋task.created 恰好填满第 1 段并触发轮转，第 2 张单会落进新段头——那不是崩点
// 一/二的盘面（那两个时点新段头里还没有任何行），用它去断言「重启后每张单都在」是造了个
// 不存在的状态再怪源码。

// 【崩点一/二夹具的两条铁律（都是踩过的坑）】
// ① 必须让 saveIndex **抛错**，不能只是「吞掉不写」。吞掉的话 rotate 会继续跑到 onRotated，
//    强制快照把任务写进 state.json，重启时靠快照就恢复了 —— 锚照样绿，但它测的是快照而非
//    重放面，MUT「删 recoveredFiles 登记」因此咬不住（本项目实测：吞写法下变异 GREEN）。
//    真崩溃进程已死，onRotated 根本不会执行，所以抛错才是忠实形态。
// ② 崩点一/二必须只派一张单：segmentSize=2 时 bus.started＋task.created 恰好填满第 1 段并触发
//    轮转；第 2 张单会落进新段头，那不是崩点一/二的盘面。

/** 造崩点一/二的盘面：rotate 的 saveIndex 抛错（＝索引提交前进程死，onRotated 不会执行）。 */
function crashAfterRename(
  tmp: string,
  dropNewHead: boolean,
): { home: string; ws: string; wKey: string; made: string[]; rt: Runtime } {
  const { home, ws, wKey } = mkHome(tmp);
  const rt = openRuntime(home, { segmentSize: 2 });
  const ctx = rt.ws.get(wKey)!;
  const stream = ctx.stream as unknown as { saveIndex(): void };
  const realSave = stream.saveIndex.bind(ctx.stream);
  let swallowed = false;
  stream.saveIndex = () => {
    if (swallowed) throw new Error("__CRASH_BEFORE_INDEX__");
    realSave();
  };
  swallowed = true;
  assert.throws(
    () => delegate(rt, "崩点单"),
    /__CRASH_BEFORE_INDEX__/,
    "第 2 条事件触发轮转并在 saveIndex 处崩",
  );
  stream.saveIndex = realSave;
  // 【判据来源＝盘上封段行，不是 opDelegate 返回值】delegate 在崩点抛错，返回值拿不到 task_id；
  // 若靠返回值收集「应恢复的 id」，集合恒空 → 断言恒真（假绿）。封段行是「盘上确实发生过」的唯一权威。
  const sealedPath = path.join(ws, ".agent-bus", sealedNameOf(1));
  assert.equal(fs.existsSync(sealedPath), true, "封段已 rename 落盘");
  const made = readJsonl<BusEvent>(sealedPath)
    .rows.filter((r) => r.kind === "task.created" && typeof r.task_id === "string")
    .map((r) => r.task_id!);
  assert.ok(made.length > 0, "封段内确有 task.created 行（判据非空，否则本锚无判别力）");
  // 前置：崩前确实没有这批任务的可信快照（否则恢复靠快照，本锚咬不住重放面）
  const snapBefore = readJson<{ tasks: { task_id: string }[] }>(path.join(ws, ".agent-bus", "state.json"));
  assert.equal(
    (snapBefore?.tasks ?? []).some((x) => made.includes(x.task_id)),
    false,
    "崩前快照不得已含该单（本锚要测重放面，不是快照）",
  );
  if (dropNewHead) {
    // 崩点一：新段头尚未创建（rename 把 events.jsonl 移走后、writeFileSync 之前）。
    // 删空段头＝忠实还原该时点盘面：生产在那一行崩溃就是这个形状。
    fs.rmSync(path.join(ws, ".agent-bus", "events.jsonl"), { force: true });
  }
  const idx = readJson<{ segments: { seg: number; file: string }[] }>(
    path.join(ws, ".agent-bus", "segments.json"),
  )!;
  assert.equal(
    idx.segments.find((s) => s.seg === 1)!.file,
    "events.jsonl",
    "盘上索引未提交（仍指 events.jsonl）——本崩点的定义",
  );
  return { home, ws, wKey, made, rt };
}

group("ⅲ-a HX-04 崩点一（rename 后、新段头未建、索引未提交）：重启补录封段并重建任务态", async () => {
  const tmp = tmpRoot("tx01a-hx04a-");
  let rt: Runtime | null = null;
  try {
    const c = crashAfterRename(tmp, true);
    rt = c.rt;
    // 硬杀：不 close（Windows TerminateProcess 语义），直接新实例 load
    const rt2 = createRuntime({ home: c.home, streamOpts: { segmentSize: 2 } });
    rt2.load();
    const ctx2 = rt2.ws.get(c.wKey)!;
    for (const id of c.made) assert.ok(ctx2.tasks.has(id), `崩点一重启后 ${id} 必须被重放恢复`);
    assert.ok(
      fs.existsSync(path.join(c.ws, ".agent-bus", "segments.json.pre-recovery")),
      "首次恢复前保留索引备份（可显式回退）",
    );
    assert.ok(
      rt2.reconcileWarnings.some((w) => w.includes("纠正封段指针") || w.includes("补录未索引封段")),
      "封段补录/指针纠正必须有可观测告警（不静默）",
    );
    rt2.close();
  } finally {
    try {
      rt?.close();
    } catch {
      /* 崩点态 */
    }
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

group("ⅲ-b HX-04 崩点二（新段头已建、索引未提交）：重启后任务态与事件高水位均齐全", async () => {
  const tmp = tmpRoot("tx01a-hx04b-");
  let rt: Runtime | null = null;
  try {
    const c = crashAfterRename(tmp, false);
    rt = c.rt;
    assert.equal(fs.statSync(path.join(c.ws, ".agent-bus", "events.jsonl")).size, 0, "新段头已建（空文件）");
    const highBefore = readJson<{ task_counter?: number }>(path.join(c.home, "seq.json"))!.task_counter ?? 0;
    const rt2 = createRuntime({ home: c.home, streamOpts: { segmentSize: 2 } });
    rt2.load();
    const ctx2 = rt2.ws.get(c.wKey)!;
    for (const id of c.made) assert.ok(ctx2.tasks.has(id), `崩点二重启后 ${id} 必须被重放恢复`);
    assert.ok(
      rt2.seq.current >= highBefore,
      `事件 seq 高水位不得回退（重启 ${rt2.seq.current} ≥ 崩前 ${highBefore}）`,
    );
    const nextId = delegate(rt2, "崩点二续派");
    assert.ok(
      Number(nextId.slice(2)) > Number(c.made[c.made.length - 1]!.slice(2)),
      `续派号 ${nextId} 必须越过崩前最大号（不重发 task_id）`,
    );
    rt2.close();
  } finally {
    try {
      rt?.close();
    } catch {
      /* 崩点态 */
    }
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
// ── 崩点三：saveIndex 已提交、onRotated 的强制快照未写 ────────────────────────────
// 【本锚由 todo 转真绿（t-0483 返工）：HX-04 崩点三窗口已闭合，判据一字未改】
// 病灶原貌（TX-01A 施工期实测，t-0477 上报／t-0481 御史独立判定成立）：
//   · 封段 events-1.jsonl 已 rename **且已进索引**（saveIndex 已提交）→ 不进 recoveredFiles
//   · state.json 在该时点还没写 → 重放底座为空
//   · replay() 只读「当前段 ∪ recoveredFiles」＝只读到空了的新段头 → 任务表 0 条
// 生产比例实测（segmentSize=500／快照每 200 事件）：一次这样的崩点丢 49 条任务态
// （made 249 / snapshot 200，丢 t-0201..t-0249；seq 与 task 号抬底正常，只丢任务条目）。
//
// 修法（方向一，左卷优选，取舍留痕见执行卷 t-0483）：快照自带覆盖水位 covered_seq，
// replay 面扩到「快照未覆盖的已索引封段」（max_seq > coveredSeq 的段）。
// 为什么必须用水位定界、不能一律全重放：applyEventToTasks 对 task.created 是**整条重建**，
// 重放一个比快照更旧的 created 会把已推进到 claimed/completed 的任务打回 ready——
// 「多读一段」不是保守，是错。故「快照覆盖到哪」必须由写侧记下、读侧照办。
//
// 【判据取自盘面而非返回值】opDelegate 在崩点抛错，返回值拿不到 task_id——若按返回值收集
// 「应恢复的 id」，集合会是空的，deepEqual([], []) 恒真＝假绿（本仓反复登记的坑）。故判据一律
// 从封段行里读 task.created 的 task_id：那是「盘上确实发生过的建单」的唯一权威记录。
group("ⅲ-c HX-04 崩点三（saveIndex 已提交、强制快照未写）：重启后封段内每张单都必须重建", async () => {
  const tmp = tmpRoot("tx01a-hx04c-");
  let rt: Runtime | null = null;
  try {
    const { home, ws, wKey } = mkHome(tmp);
    rt = openRuntime(home, { segmentSize: 2 });
    const ctx = rt.ws.get(wKey)!;
    // 精确落点：onRotated 的第一件事就是 ctx.snapshot.write(...)，按实例替换即可拦在 saveIndex 之后。
    const snapRef = ctx.snapshot as unknown as { write(t: unknown, n: number): void };
    const realWrite = snapRef.write.bind(snapRef);
    let armed = true;
    snapRef.write = (t: unknown, n: number) => {
      if (armed) {
        armed = false;
        throw new Error("__CRASH_AFTER_SAVEINDEX__");
      }
      realWrite(t, n);
    };
    assert.throws(
      () => delegate(rt!, "崩点三"),
      /__CRASH_AFTER_SAVEINDEX__/,
      "第 2 条事件触发轮转，强制快照被拦下",
    );
    snapRef.write = realWrite as unknown as typeof snapRef.write;
    armed = false;
    const busDir = path.join(ws, ".agent-bus");
    const idx = readJson<{ segments: { seg: number; file: string }[] }>(path.join(busDir, "segments.json"))!;
    assert.ok(
      idx.segments.some((s) => s.file === sealedNameOf(1)),
      "封段已进索引（本崩点的定义：saveIndex 已提交）",
    );
    // 判据来源＝盘上封段行（不是 opDelegate 返回值——它在崩点已抛错）
    const sealedRows = readJsonl<BusEvent>(path.join(busDir, sealedNameOf(1))).rows;
    const createdIds = sealedRows
      .filter((r) => r.kind === "task.created" && typeof r.task_id === "string")
      .map((r) => r.task_id!);
    assert.ok(createdIds.length > 0, "封段内确有 task.created 行（判据非空，否则本锚无判别力）");
    const rt2 = createRuntime({ home, streamOpts: { segmentSize: 2 } });
    rt2.load();
    const ctx2 = rt2.ws.get(wKey)!;
    const lost = createdIds.filter((id) => !ctx2.tasks.has(id));
    assert.deepEqual(
      lost,
      [],
      `崩点三重启后封段内的单不得丢（丢 ${lost.length}/${createdIds.length}：${lost.join(",")}）——封段已索引故被排除在重放面外：盘上有行、内存无单`,
    );
    rt2.close();
  } finally {
    try {
      rt?.close();
    } catch {
      /* 崩点态 */
    }
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// ④ HX-04 二次轮转不得覆盖既有封段（验收门「覆盖／改名两形态均断言」）
// ─────────────────────────────────────────────────────────────────────────────
// 病灶（方案卷 HX-04「更重的次生伤害」）：`next_seg` 未提交时下一次轮转会把新 events.jsonl
// 再 rename 成**同名** events-<seg>.jsonl——POSIX 直接覆盖、Windows 通常亦按 replace 覆盖。
// 即用新段整段盖掉本该抢救的封段。修法＝切段前若目标名已存在，先改名 .dup-<ts> 并告警（宁留两份不丢一份）。
// 本组断言「旧封段内容在盘上仍逐字可读」——不是断言发生了 rename，而是断言**内容没丢**（行为面）。
group("ⅳ HX-04 二次轮转不覆盖：同名旧封段内容必须逐字保留在盘上", async () => {
  const tmp = tmpRoot("tx01a-hx04dup-");
  let rt: Runtime | null = null;
  try {
    const { home, ws, wKey } = mkHome(tmp);
    rt = openRuntime(home, { segmentSize: 2 });
    const busDir = path.join(ws, ".agent-bus");
    const sealed = path.join(busDir, sealedNameOf(1));
    // 造「本该抢救的旧封段」：写一行可辨识的合法事件行（内容即判据，不靠文件名）。
    const sentinel = JSON.stringify({
      event_id: "e-sentinel",
      seq: 999001,
      ts: new Date().toISOString(),
      agent_id: "A",
      workspace_root: ws.replaceAll("\\", "/"),
      kind: "agent.joined",
      payload: { mark: "__OLD_SEALED__" },
      schema_version: SCHEMA_VERSION,
    });
    fs.writeFileSync(sealed, sentinel + "\n", "utf8");
    // 让索引以为 seg1 仍指向 events.jsonl（＝next_seg 未提交的等价态），使下一次轮转想占用同名目标。
    writeJsonAtomic(path.join(busDir, "segments.json"), {
      schema_version: SCHEMA_VERSION,
      next_seg: 2,
      segments: [{ seg: 1, min_seq: 0, max_seq: 0, file: "events.jsonl", archived: false }],
    });
    // 真派单跑满一段（segmentSize=2：bus.started＋created 即触发轮转）→ 轮转目标名与旧封段同名
    const ctx = rt.ws.get(wKey)!;
    void ctx;
    delegate(rt, "覆盖测试");
    const siblings = fs.readdirSync(busDir).filter((n) => n.startsWith(sealedNameOf(1) + ".dup-"));
    assert.equal(
      siblings.length,
      1,
      `同名旧封段应被改名为 .dup-<ts> 保留一份（实得 ${siblings.length} 份：${siblings.join(",")}）`,
    );
    const kept = fs.readFileSync(path.join(busDir, siblings[0]!), "utf8");
    assert.ok(
      kept.includes("__OLD_SEALED__"),
      "旧封段内容必须逐字保留（不得被新段覆盖——覆盖即「本该抢救的段被整段盖掉」）",
    );
    // 反向：新封段确实写到了目标名，且不是那行 sentinel（两件事都要真发生，否则锚可能两边都没做）
    const now = fs.readFileSync(sealed, "utf8");
    assert.ok(!now.includes("__OLD_SEALED__"), "目标名已被新段占用（旧内容已让位，不是原地保留）");
    assert.ok(now.trim() !== "", "新封段有内容（不是被清空）");
  } finally {
    try {
      rt?.close();
    } catch {
      /* 幂等 */
    }
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// ⑤ HX-02 唤醒尾窗丢单：旧 created 被 200 条噪声挤出后仍命中；state.json 坏则不误投
// ─────────────────────────────────────────────────────────────────────────────
// 判读层在 tools/lib/wake-core.mjs（值守器五席共用的唯一真相源），故本组直测 judgeSeat；
// 但**场景**照方案卷原文：seq=1 定向单 ＋ seq=2..201 噪声、游标为 0，必须仍能命中。
// 反向锚同样要：state.json 不可读时不得凭猜投递（宁漏一拍不误投死单）。
group("ⅴ HX-02 唤醒尾窗丢单：旧 created 被 200 条噪声挤出后仍命中（state.json 补扫）", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tx01a-hx02-"));
  try {
    const { judgeSeat, writeCursor } = await import("../../tools/lib/wake-core.mjs");
    const AGENT = "kimi-tx01a";
    const ROSTER = new Set(["system", "A", AGENT]);
    const cursorPath = path.join(dir, "cursor.json");
    writeCursor(cursorPath, { seq: 0, pendingWakeSeq: null, pendingTasks: [] });
    fs.writeFileSync(
      path.join(dir, "state.json"),
      JSON.stringify({
        schema_version: 1,
        tasks: [
          { task_id: "t-old", status: "ready", delegatee: AGENT, delegator: "A" },
          { task_id: "t-done", status: "completed", delegatee: AGENT, delegator: "A" },
          { task_id: "t-other", status: "ready", delegatee: "someone-else", delegator: "A" },
        ],
      }),
      "utf8",
    );
    // seq=1 定向单 ＋ seq=2..201 噪声；尾窗只留最后 200 行 → created 被挤出
    const rows: { seq: number; kind: string; agent_id: string; task_id?: string; payload?: unknown }[] = [
      {
        seq: 1,
        kind: "task.created",
        agent_id: "A",
        task_id: "t-old",
        payload: { to: AGENT, intent: "old" },
      },
    ];
    for (let i = 2; i <= 201; i += 1) rows.push({ seq: i, kind: "agent.joined", agent_id: "A" });
    const tail = { rows: rows.slice(-200), max: 201 };
    assert.ok(
      !tail.rows.some((r) => r.task_id === "t-old"),
      "前置：created 行确已滑出尾窗（否则本锚不测到病灶）",
    );
    const r = judgeSeat({
      busDir: dir,
      ws: "w1",
      agent: AGENT,
      cursorPath,
      principalCursor: 0,
      dry: false,
      tail,
      roster: ROSTER,
    });
    assert.equal(r.action, "deliver", "尾窗丢掉旧 created 后必须由 state.json 补回（修前静默丢单）");
    assert.deepEqual(r.tasks, ["t-old"], "只补活跃定向单：终态与他人任务一律排除");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

group("ⅴ-b HX-02 fail-safe：state.json 不可读时不得误投（宁漏一拍不投死单）", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tx01a-hx02b-"));
  try {
    const { judgeSeat, writeCursor } = await import("../../tools/lib/wake-core.mjs");
    const AGENT = "kimi-tx01a";
    const ROSTER = new Set(["system", "A", AGENT]);
    const cursorPath = path.join(dir, "cursor.json");
    writeCursor(cursorPath, { seq: 0, pendingWakeSeq: null, pendingTasks: [] });
    fs.writeFileSync(path.join(dir, "state.json"), "{ 这不是 JSON", "utf8");
    const rows = [
      {
        seq: 1,
        kind: "task.created",
        agent_id: "A",
        task_id: "t-old",
        payload: { to: AGENT, intent: "old" },
      },
    ];
    for (let i = 2; i <= 201; i += 1) rows.push({ seq: i, kind: "agent.joined", agent_id: "A" });
    const tail = { rows: rows.slice(-200), max: 201 };
    const r = judgeSeat({
      busDir: dir,
      ws: "w1",
      agent: AGENT,
      cursorPath,
      principalCursor: 0,
      dry: false,
      tail,
      roster: ROSTER,
    });
    assert.equal(r.action, "idle", "坏 state.json 不得凭猜投递（fail-safe：保留尾窗结果、不猜目标）");
    assert.match(r.line, /state\.json 补扫降级/, "降级必须可观测（不许静默吞掉）");
    // 【本锚只断言「不误投」，不断言「游标不动」——那条曾经写过，是错的判据】
    // judgeSeat 在 idle 分支照常推进 mainSeq 到尾窗 max（201）：尾窗里确实没有该单，
    // 推进水位是**正确**的增量语义（不推进＝每轮重扫全窗）。补投责任已由 RLY-01 durable outbox
    // 承担（acc-73㉒：outbox 记得该投就照投，与尾窗水位无关）——把「游标不动」写成断言，
    // 等于把已废弃的「水位即投递状态」旧模型重新钉进门里。
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// ⑥ RLY-03 归档段文件名与抬底口径统一（验收门「写侧产出的每个归档名都能被抬底扫描匹配」）
// ─────────────────────────────────────────────────────────────────────────────
// 病灶：写侧 archiveOldestIfNeeded() 产 archive/<seg>.jsonl.gz（实测 1.jsonl.gz），而启动期
// 「归档段进抬底素材」的扫描只收 ^events.*\.jsonl\.gz$ —— 两者互斥，真实归档段永不进
// seq/task_id 抬底。旧 acc-38③ 手写 events-1.jsonl.gz 恰好过闸＝夹具形状≠生产形状的假绿。
// 本组两件：①机器断言「写侧名 ∈ 读侧面」（集合包含，不是抽样）②真轮转端到端抬底。
group("ⅵ RLY-03 写侧产出的每个归档名都能被抬底扫描匹配（机器断言，非抽样）", async () => {
  // 写侧命名函数与读侧判据都从 store 取（单一真源）；此处断言的是两者的**集合关系**。
  const segs = Array.from({ length: 200 }, (_, i) => i + 1);
  for (const seg of segs) {
    const written = archiveNameOf(seg);
    assert.equal(
      isArchiveName(written),
      true,
      `写侧产出的归档名 ${written} 必须进入读侧扫描面（否则该段永不参与抬底）`,
    );
    // 反向防误扩：读侧不得把非归档名当归档（否则抬底会去 gunzip 普通段文件）
    assert.equal(isArchiveName(sealedNameOf(seg)), false, `封段名 ${sealedNameOf(seg)} 不得被当归档名`);
  }
  assert.equal(isArchiveName("events.jsonl"), false, "当前段名不得被当归档名");
  assert.equal(isArchiveName("1.jsonl"), false, "未压缩段不得被当归档名");
  assert.equal(
    isArchiveName("events-1.jsonl.gz"),
    true,
    "存量历史形态 events-<seg>.jsonl.gz 读侧仍须认（存量容忍，写侧不再产）",
  );
});

group("ⅵ-b RLY-03 真轮转端到端：归档后重启仍能从归档段抬底 task_id／seq", async () => {
  const tmp = tmpRoot("tx01a-rly03-");
  let rt: Runtime | null = null;
  try {
    const { home, ws, wKey } = mkHome(tmp);
    // activeSegments=1 让「当前段 + 上一段」之外的最老段被真归档（不是手写 gz）
    rt = openRuntime(home, { segmentSize: 2, activeSegments: 1 });
    const made: string[] = [];
    for (let i = 0; i < 8; i += 1) made.push(delegate(rt, `归档素材 ${i}`));
    await rt.quiesce(8000); // 等异步 gzip 落定
    const busDir = path.join(ws, ".agent-bus");
    const archiveDir = path.join(busDir, "archive");
    const archived = fs.existsSync(archiveDir)
      ? fs.readdirSync(archiveDir).filter((n) => isArchiveName(n))
      : [];
    assert.ok(
      archived.length >= 1,
      `必须已有真归档产物（实得 ${archived.length} 个：${archived.join(",")}）——activeSegments=1 下 8 张单必然推满多段`,
    );
    assert.ok(
      archived.some((n) => /^\d+\.jsonl\.gz$/.test(n)),
      `归档名必须是写侧形态 <seg>.jsonl.gz（实得：${archived.join(",")}）`,
    );
    // 三重故障：①归档段含高号行 ②快照对这批任务零认知 ③seq.json 回退到 1
    const maxMade = Number(made[made.length - 1]!.slice(2));
    const ctx = rt.ws.get(wKey)!;
    ctx.tasks.clear(); // ②快照零认知（内存任务表清空＝硬杀窗口）
    writeJsonAtomic(path.join(home, "seq.json"), { seq: 1, task_counter: 1, schema_version: SCHEMA_VERSION });
    rt.close();
    rt = null;
    // 重启：活跃段已空、快照无——抬底素材唯一来源＝归档段 task.created
    const rt2 = createRuntime({ home, streamOpts: { segmentSize: 2, activeSegments: 1 } });
    rt2.load();
    const nextId = delegate(rt2, "归档后新派");
    const nextNum = Number(nextId.slice(2));
    assert.ok(
      nextNum > maxMade,
      `归档段必须进 task_id 抬底：新号 ${nextId} 必须越过归档历史最大号 t-${String(maxMade).padStart(4, "0")}（修前封顶活跃段→重发归档号）`,
    );
    rt2.close();
  } finally {
    try {
      rt?.close();
    } catch {
      /* 幂等 */
    }
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// ⑦ SX-03＋HX-01 联合锚：/state 收紧后 bus check-staged 仍取 server 新鲜面，降级必须可观测
// ─────────────────────────────────────────────────────────────────────────────
// 接缝（方案卷验收门原话）：「与 SX-03 联合：HX-01 收紧后 bus check-staged 仍取到
// server :<port> 新鲜面，不得静默降级到陈旧 state.json」。收紧带来的新失败模式是
// 凭据挑错（挑了不观测本工作区的身份）→ /state 回 403 → 回落 state.json。
// 回落本身允许，**静默不允许**——必须打出原因，否则陈旧面被当成新鲜面用。
const CHECK_STAGED = path.join(SERVER_DIR, "bin", "bus.ts");

async function runCheckStaged(home: string, ws: string): Promise<{ stdout: string; stderr: string }> {
  const r = await execFileAsync(
    process.execPath,
    [TSX_CLI, CHECK_STAGED, "check-staged", "--files", "a.ts", "--workspace_root", ws],
    { env: { ...process.env, AGENT_BUS_HOME: home }, encoding: "utf8" },
  );
  return { stdout: String(r.stdout), stderr: String(r.stderr) };
}

group("ⅶ SX-03＋HX-01 联合：收紧后 check-staged 仍取 server 新鲜面（不静默降级）", async () => {
  const tmp = tmpRoot("tx01a-sx03-");
  let srv: StartResult | null = null;
  const port = PORT_BASE + 15;
  try {
    const home = path.join(tmp, "home");
    const ws = path.join(tmp, "ws");
    fs.mkdirSync(home, { recursive: true });
    fs.mkdirSync(ws, { recursive: true });
    saveConfig(home, port);
    // 三个身份：MINE 观测本工作区；SYS 也观测（负责派单）；LATE 不观测且**最后铸**。
    // 「LATE 最后铸」是这条锚的判别力所在：pickCheckStagedToken 退化时（按 at 倒序取最新，
    // 不看 workspace_roots）会挑到 LATE → /state 回 403 → 回落陈旧面 → 本锚转红。
    // 若最新那个恰好也观测本区，退化与正确行为挑中的是同一个 token，本锚就分辨不出来（假绿）。
    const mine = mintPrincipal({ home, ide: "cursor", name: "bus-tx01a-mine" });
    const sys = mintPrincipal({ home, ide: "cursor", name: "bus-tx01a-sys" });
    const late = mintPrincipal({ home, ide: "cursor", name: "bus-tx01a-zzlate" });
    void late;
    const rt = createRuntime({ home });
    rt.load();
    rt.join(rt.findPrincipal(mine.token)!, ws); // 只有 MINE 观测 ws
    rt.join(rt.findPrincipal(sys.token)!, ws);
    const t1 = rt.opDelegate(rt.findPrincipal(sys.token)!, {
      to: mine.agent_id,
      intent: "占文件",
      workspace_root: ws,
    }).task_id;
    rt.opClaim(rt.findPrincipal(mine.token)!, { task_id: t1, workspace_root: ws });
    rt.opProgress(rt.findPrincipal(mine.token)!, {
      task_id: t1,
      files_touched: ["a.ts"],
      workspace_root: ws,
    });
    // 三枚 at 显式拉开（同毫秒并列时 sort 不稳定，锚会时红时绿）——LATE 必须是无争议的最新一枚。
    {
      const { loadTokensFile, saveTokensFile } = await import("../../server/src/store.js");
      const tf = loadTokensFile(home);
      const base = Date.now() - 60_000;
      const stamp = (name: string, ms: number) => {
        for (const [k, v] of Object.entries(tf.tokens))
          if (k.endsWith(":" + name)) v.at = new Date(ms).toISOString();
      };
      stamp("bus-tx01a-mine", base);
      stamp("bus-tx01a-sys", base + 1000);
      stamp("bus-tx01a-zzlate", base + 2000); // 最新且不观测本区
      saveTokensFile(home, tf);
    }
    srv = await startServer({ home, runtime: rt, port });
    // 前置：server 面确实能直连（否则后面的「新鲜面」断言没意义）
    const direct = await fetchRaw(port, `/state?workspace_root=${encodeURIComponent(ws)}`, mine.token);
    assert.equal(direct.status, 200, `座架前置：MINE 直连 /state 必须 200（实得 ${direct.status}）`);
    const { stdout, stderr } = await runCheckStaged(home, ws);
    // 【踩过的坑】冲突命中时 check-staged 走 console.warn → **stderr**（"无冲突"才走 stdout），
    // 所以判据必须合流看，只读 stdout 会得到空串并误判「没取到新鲜面」。分写原因断言仍按流分。
    const all = `${stdout}\n${stderr}`;
    assert.match(
      all,
      new RegExp(`server :${port}`),
      `check-staged 必须取 server 新鲜面（HX-01 收紧后仍取得到）；stdout=${stdout} stderr=${stderr}`,
    );
    assert.ok(!/回落 state\.json/.test(all), `不得降级到陈旧面；stderr=${stderr}`);
    assert.match(all, new RegExp(t1), "新鲜面里应能看到该在飞单（内容也走了 server，不是空跑）");
  } finally {
    if (srv) await srv.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

group("ⅶ-b SX-03 降级可观测：server 不在时必须明说数据来源是陈旧面", async () => {
  const tmp = tmpRoot("tx01a-sx03b-");
  try {
    const home = path.join(tmp, "home");
    const ws = path.join(tmp, "ws");
    fs.mkdirSync(home, { recursive: true });
    fs.mkdirSync(ws, { recursive: true });
    saveConfig(home, PORT_BASE + 16); // 该端口没人监听
    mintPrincipal({ home, ide: "cursor", name: "bus-tx01a-off" });
    const { stdout, stderr } = await runCheckStaged(home, ws);
    const all = `${stdout}\n${stderr}`; // 同 ⅶ：警告走 stderr，来源标签在两处都可能出现
    assert.match(
      all,
      /来源 state\.json（≤60s 滞后）/,
      `来源标签必须出现在输出里（否则读者会把陈旧面当新鲜面）；stdout=${stdout} stderr=${stderr}`,
    );
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// ⑧ QX-01 段元数据门（created 上界判据）——双向锚
//
// 背景：QX-01 为省启动时的一趟全扫，把「事件流 created 集合 − 任务表」的差集告警
// 改成先用段索引元数据（created_count 之和）判「有没有可能缺」，上界 ≤ 任务数就跳过全扫。
// 这个门**朝两个方向都可能是假绿**，故正反各钉一锚：
//   ⑧-a 真缺口必须仍报（元数据门不得把告警吞掉）——否则「快照损坏→任务静默消失」重新变成看不见；
//   ⑧-b 健康盘面不得误报（门不能把正常启动变成噪声源）。
// 两者缺一：只测 ⑧-a 会让「永远全扫」也算过（没有优化）；只测 ⑧-b 会让「永远跳过」也算过（丢告警）。
// ─────────────────────────────────────────────────────────────────────────────

/** 造两个封段＋一份快照，段索引元数据如实标注（形状对齐 EventStream 写侧产物）。 */
function mkSegmentedLedger(
  tmp: string,
  snapTasks: string[],
  coveredSeq: number,
): { home: string; ws: string; wKey: string } {
  const { home, ws, wKey } = mkHome(tmp);
  const busDir = path.join(ws, ".agent-bus");
  fs.mkdirSync(busDir, { recursive: true });
  const row = (seq: number, tid: string): string =>
    JSON.stringify({
      event_id: `e${seq}`,
      seq,
      ts: new Date(1_790_000_000_000 + seq * 1000).toISOString(),
      agent_id: "A",
      ide: "zcode",
      task_id: tid,
      workspace_root: wKey,
      kind: "task.created",
      payload: { to: "B", intent: `合成 ${tid}`, ttl_ms: 3_600_000, depth: 0 },
      schema_version: SCHEMA_VERSION,
    });
  fs.writeFileSync(path.join(busDir, "events-1.jsonl"), `${row(1, "t-0001")}\n${row(2, "t-0002")}\n`, "utf8");
  fs.writeFileSync(path.join(busDir, "events-2.jsonl"), `${row(3, "t-0003")}\n`, "utf8");
  fs.writeFileSync(path.join(busDir, "events.jsonl"), "", "utf8");
  const s1 = fs.statSync(path.join(busDir, "events-1.jsonl"));
  const s2 = fs.statSync(path.join(busDir, "events-2.jsonl"));
  writeJsonAtomic(path.join(busDir, "segments.json"), {
    schema_version: 1,
    next_seg: 4,
    segments: [
      {
        seg: 1,
        min_seq: 1,
        max_seq: 2,
        file: "events-1.jsonl",
        archived: false,
        event_count: 2,
        max_task_num: 2,
        created_count: 2,
        meta_bytes: s1.size,
        meta_mtime_ms: s1.mtimeMs,
      },
      {
        seg: 2,
        min_seq: 3,
        max_seq: 3,
        file: "events-2.jsonl",
        archived: false,
        event_count: 1,
        max_task_num: 3,
        created_count: 1,
        meta_bytes: s2.size,
        meta_mtime_ms: s2.mtimeMs,
      },
      {
        seg: 3,
        min_seq: 0,
        max_seq: 0,
        file: "events.jsonl",
        archived: false,
        event_count: 0,
        max_task_num: 0,
        created_count: 0,
      },
    ],
  });
  const stub = (id: string) => ({
    task_id: id,
    status: "completed",
    last_activity_ms: 1_790_000_000_000,
    delegator: "A",
    delegatee: "B",
    depth: 0,
    workspace_root: wKey,
    owner_history: [],
    artifacts: [],
    intent: "",
    created_at: "2026-01-01T00:00:00.000Z",
    ttl: 3_600_000,
    lease_epoch: 1,
    schema_version: SCHEMA_VERSION,
  });
  writeJsonAtomic(path.join(busDir, "state.json"), {
    schema_version: SCHEMA_VERSION,
    generated_at: new Date(1_790_000_000_000).toISOString(),
    covered_seq: coveredSeq,
    tasks: snapTasks.map(stub),
  });
  return { home, ws, wKey };
}

group("ⅷ-a QX-01 元数据门：真缺口仍须报「疑似快照损坏」并点名（门不得吞告警）", async () => {
  const tmp = tmpRoot("tx01a-qx01-gap-");
  try {
    // covered_seq=3 声称已覆盖全部三条，但快照只放了 t-0001 → t-0002/t-0003 是真缺口。
    // 元数据 created 上界＝3 > 任务表 1 → 门放行全扫 → 差集告警必须点名两条。
    const { home } = mkSegmentedLedger(tmp, ["t-0001"], 3);
    const rt = openRuntime(home);
    try {
      const warn = rt.reconcileWarnings.filter((x) => x.includes("疑似快照损坏"));
      assert.equal(warn.length, 1, `必须报一条快照损坏告警；实得 ${JSON.stringify(rt.reconcileWarnings)}`);
      assert.match(warn[0]!, /缺 2 条/, "必须报出缺口条数");
      assert.match(warn[0]!, /t-0002/, "必须点名缺失任务 t-0002（不点名＝读者无法定位）");
      assert.match(warn[0]!, /t-0003/, "必须点名缺失任务 t-0003");
    } finally {
      rt.close();
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

group("ⅷ-b QX-01 元数据门：健康盘面不得误报（门不得把正常启动变噪声源）", async () => {
  const tmp = tmpRoot("tx01a-qx01-ok-");
  try {
    // 快照齐备且水位覆盖到 3 → 差集为空，元数据门跳过全扫；断言「无告警」且任务齐全。
    const { home } = mkSegmentedLedger(tmp, ["t-0001", "t-0002", "t-0003"], 3);
    const rt = openRuntime(home);
    try {
      const warn = rt.reconcileWarnings.filter((x) => x.includes("疑似快照损坏"));
      assert.deepEqual(warn, [], `健康盘面不得报快照损坏；实得 ${JSON.stringify(warn)}`);
      const ctx = [...rt.ws.values()][0]!;
      assert.deepEqual(
        [...ctx.tasks.keys()].sort(),
        ["t-0001", "t-0002", "t-0003"],
        "三条任务都要在（缺一条就是静默丢态）",
      );
    } finally {
      rt.close();
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// ⑧-c 水位守卫哨（P2-1 补哨，t-0497 检单判据）：covered_seq 之前的 task.created 行不得
// 「apply」到快照已持有的任务上。守卫在位＝快照态是水位前任务态的唯一真据（不被事件流
// 覆盖重建打回）；删守卫（MUT：bus.ts 水位 continue 一行）＝重放 created 覆盖式重建
// （status 打回 ready、lease_owner/holder_session 全丢）→ 本例必红。
// 盘面＝「claimed 推进只存在于快照」的合成态（对应现实：claimed 事件已随归档清理不在流）——
// 此时快照是唯一任务态真据，水位守卫是最后一道防覆盖闸。t-0497 MUT-T497-B 实证删守卫
// 全套不红（事件流完整的常态盘下终态相同）——本例补的就是这个哨盲区。
// 双向防假绿：断言 t-0002 ready（水位后事件正常 apply——防「整段漏读」也算过）。
// ─────────────────────────────────────────────────────────────────────────────

group("ⅷ-c 水位守卫哨：水位前 created 行不得覆盖快照已持有的 claimed 任务（删守卫必红）", async () => {
  const tmp = tmpRoot("tx01a-qx01-watermark-");
  try {
    const { home, ws, wKey } = mkHome(tmp);
    const busDir = path.join(ws, ".agent-bus");
    fs.mkdirSync(busDir, { recursive: true });
    const row = (seq: number, tid: string): string =>
      JSON.stringify({
        event_id: `e${seq}`,
        seq,
        ts: new Date(1_790_000_000_000 + seq * 1000).toISOString(),
        agent_id: "A",
        ide: "zcode",
        task_id: tid,
        workspace_root: wKey,
        kind: "task.created",
        payload: { to: "B", intent: `合成 ${tid}`, ttl_ms: 3_600_000, depth: 0 },
        schema_version: SCHEMA_VERSION,
      });
    // t-0001 的 claimed 推进只存在于快照（事件行已随归档清理不在流）。
    fs.writeFileSync(
      path.join(busDir, "events-1.jsonl"),
      `${row(1, "t-0001")}\n${row(2, "t-0002")}\n`,
      "utf8",
    );
    fs.writeFileSync(path.join(busDir, "events.jsonl"), "", "utf8");
    const s1 = fs.statSync(path.join(busDir, "events-1.jsonl"));
    writeJsonAtomic(path.join(busDir, "segments.json"), {
      schema_version: 1,
      next_seg: 2,
      segments: [
        {
          seg: 1,
          min_seq: 1,
          max_seq: 2,
          file: "events-1.jsonl",
          archived: false,
          event_count: 2,
          max_task_num: 2,
          created_count: 2,
          meta_bytes: s1.size,
          meta_mtime_ms: s1.mtimeMs,
        },
        {
          seg: 2,
          min_seq: 0,
          max_seq: 0,
          file: "events.jsonl",
          archived: false,
          event_count: 0,
          max_task_num: 0,
          created_count: 0,
        },
      ],
    });
    const claimedStub = {
      task_id: "t-0001",
      status: "claimed",
      last_activity_ms: 1_790_000_000_000,
      delegator: "A",
      delegatee: "B",
      depth: 0,
      workspace_root: wKey,
      owner_history: ["A"],
      artifacts: [],
      intent: "合成 t-0001",
      created_at: "2026-01-01T00:00:00.000Z",
      ttl: 3_600_000,
      lease_epoch: 1,
      lease_owner: "B",
      lease_ms: 600_000,
      lease_expires: 1_790_000_060_000,
      holder_session: "session-tag-demo",
      schema_version: SCHEMA_VERSION,
    };
    writeJsonAtomic(path.join(busDir, "state.json"), {
      schema_version: SCHEMA_VERSION,
      generated_at: new Date(1_790_000_000_000).toISOString(),
      covered_seq: 1,
      tasks: [claimedStub],
    });
    const rt = openRuntime(home);
    try {
      const ctx = [...rt.ws.values()][0]!;
      const t1 = ctx.tasks.get("t-0001");
      assert.ok(t1, "t-0001 必须在（快照恢复）");
      assert.equal(
        t1.status,
        "claimed",
        `水位守卫必须在位：水位前 created 行不得把快照已持有的 claimed 任务覆盖重建打回 ready（实得 ${t1.status}）`,
      );
      assert.equal(t1.lease_owner, "B", "覆盖式重建会清掉 lease_owner——快照的持有面必须原样保留");
      const t2 = ctx.tasks.get("t-0002");
      assert.equal(t2?.status, "ready", "水位后事件必须正常 apply（t-0002 ready——防「整段漏读」假绿）");
    } finally {
      rt.close();
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
