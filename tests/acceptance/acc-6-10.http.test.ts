// acc-http.test.ts — 验收 9（双启动/冷启动不分裂）＋ 验收 10（同 token 跨工作区隔离）＋ 验收 6/7
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import net from "node:net";
import http from "node:http";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { setupAccEnv, cleanupAccEnv, type AccEnv, tmpRoot, T0, waitHealthyPort, killBusHome } from "./helpers.js";
import { startServer, type StartResult } from "../../server/src/http.js";
import { BusError } from "../../server/src/bus.js";
import { mintPrincipal, writeMarkedSection } from "../../server/src/deploy.js";
import { loadConfig, loadPrincipals, saveConfig, saveWorkspacesFile, DEFAULTS } from "../../server/src/store.js";

test("验收 6：token 不进被 git 跟踪文件；bus init 幂等", () => {
  const root = tmpRoot("bus-acc6-");
  try {
    const home = path.join(root, "home");
    fs.mkdirSync(home, { recursive: true });
    // ① 铸造幂等：同 (ide,name) 两次 → 同 token。#12 v2（2026-12-01）：明文真源在 tokens.json
    // （专用密钥文件），principals.json issued[] 只落 hash——复用仍返回同一明文（体验不变）
    const m1 = mintPrincipal({ home, ide: "cursor", name: "cursor-main" });
    const m2 = mintPrincipal({ home, ide: "cursor", name: "cursor-main" });
    assert.equal(m2.created, false);
    assert.equal(m1.token, m2.token, "连续两次 init 配置不变（同 token）");
    assert.match(m1.token, /^[0-9a-f]{64}$/, "32 字节 hex token");
    const issued0 = loadPrincipals(home).issued[0]!;
    assert.equal("token" in issued0, false, "issued 落盘不得含明文 token（#12）");
    assert.ok(issued0.token_hash, "issued 落 token_hash");
    // ② git 跟踪检测：被跟踪文件拒绝写入 token
    const repo = path.join(root, "repo");
    fs.mkdirSync(repo, { recursive: true });
    const { execFileSync } = await0();
    execFileSync("git", ["init", "-q"], { cwd: repo });
    execFileSync("git", ["config", "user.email", "t@t"], { cwd: repo });
    execFileSync("git", ["config", "user.name", "t"], { cwd: repo });
    const tracked = path.join(repo, "config.json");
    fs.writeFileSync(tracked, "{}", "utf8");
    execFileSync("git", ["add", "."], { cwd: repo });
    assert.throws(() => writeMarkedSection(tracked, "Authorization: Bearer x"), /被 git 跟踪/, "被跟踪文件必须拒绝");
    // ③ 未跟踪文件：标记段幂等写入
    const untracked = path.join(repo, "untracked.toml");
    const r1 = writeMarkedSection(untracked, "url = \"http://127.0.0.1:17341/mcp\"");
    assert.equal(r1.written, true);
    const r2 = writeMarkedSection(untracked, "url = \"http://127.0.0.1:17341/mcp\"");
    assert.equal(r2.written, false, "内容无变化不重写（幂等）");
    // ④ 模板只有占位符
    const tpl = fs.readFileSync(new URL("../../server/templates/AGENTS-fragment.md", import.meta.url), "utf8");
    assert.ok(!/[0-9a-f]{64}/.test(tpl), "模板不含真实 token");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

function await0(): typeof import("node:child_process") {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  return { execFileSync } as never;
}
import { execFileSync } from "node:child_process";

test("验收 7：同步开销 vs 共享记忆文件基线（输出比值并记录）", () => {
  const env = setupAccEnv([
    { id: "A", ide: "claude-code", token: "tok-A" },
    { id: "B", ide: "cursor", token: "tok-B" },
  ]);
  try {
    const A = env.principal("A");
    env.rt.join(A, env.ws("ws1"));
    // 与 tools/bench-injection.mjs 同一协议：20 轮 × 20 调用（18 安静持有 + 2 有动静）
    let digestBytes = 0;
    let baselineBytes = 0;
    let flagsBytes = 0; // config_flags 恒附的常量成本单列记账（2026-11-25 六①修法 3：现役开关恒显——
    //                     新增的「故意常量」不参与策略对比、但必须在输出里显式报账，acc-35 单发预算照旧把关）
    for (let round = 1; round <= 20; round++) {
      baselineBytes += 2000 + 250 * round; // 共享记忆文件随历史增长、每轮全量重读
      const t1 = env.rt.opDelegate(A, { to: "B", intent: `r${round}` }).task_id;
      env.rt.opClaim(A, { task_id: t1 });
      const flagsCost = (d: { config_flags?: string }): number =>
        d.config_flags !== undefined ? Buffer.byteLength(JSON.stringify({ config_flags: d.config_flags }).slice(1, -1), "utf8") + 1 : 0;
      for (let i = 0; i < 18; i++) {
        const r = env.rt.opProgress(A, { task_id: t1, summary: `步${i}` });
        digestBytes += Buffer.byteLength(JSON.stringify(r.state_digest), "utf8");
        flagsBytes += flagsCost(r.state_digest);
      }
      env.rt.opProgress(A, { task_id: t1, summary: "委派后" });
      const st = env.rt.opStatus(A, {});
      digestBytes += Buffer.byteLength(JSON.stringify(st.state_digest), "utf8");
      flagsBytes += flagsCost(st.state_digest);
      env.rt.opCancel(A, { task_id: t1, reason: "轮次收尾" });
    }
    const protocolBytes = digestBytes - flagsBytes; // 协议本体（剔除 config_flags 恒附常量）参与策略对比
    const ratio = protocolBytes / baselineBytes;
    console.log(`[验收 7] 总线 digest 本体=${digestBytes} B（其中 config_flags 恒附常量=${flagsBytes} B，单发预算归 acc-35 管） / 基线（增长文件每轮全量重读）=${baselineBytes} B → 协议本体比值 ${ratio.toFixed(3)}（−${((1 - ratio) * 100).toFixed(0)}%）`);
    assert.ok(ratio < 1, `注入量（协议本体，剔 config_flags 常量）应低于基线（比值 ${ratio.toFixed(3)} < 1）`);
    assert.ok(flagsBytes > 0, "config_flags 恒附必须在场（六①修法 3：一眼看见现役开关）");
  } finally {
    cleanupAccEnv(env);
  }
});

function fetchRaw(port: number, p: string, token: string): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.get({ host: "127.0.0.1", port, path: p, headers: token ? { Authorization: `Bearer ${token}` } : {}, timeout: 3000, agent: false }, (res) => {
      let body = "";
      res.on("data", (c: Buffer) => (body += c.toString("utf8")));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, body }));
    });
    req.once("error", reject);
  });
}

test("验收 9a：持锁者活进程 → 第二次 up 拒绝、不 +1、不改配置", async () => {
  const root = tmpRoot("bus-acc9a-");
  let srv: StartResult | null = null;
  try {
    const home = path.join(root, "home");
    fs.mkdirSync(home, { recursive: true });
    saveConfig(home, 18300);
    srv = await startServer({ home });
    assert.equal(srv.port, 18300);
    const cfgBefore = loadConfig(home).port;
    await assert.rejects(() => startServer({ home }), /已有总线实例在运行/, "第二次启动必须拒绝");
    assert.equal(loadConfig(home).port, cfgBefore, "拒绝时不得改写端口配置");
  } finally {
    if (srv) await srv.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("验收 9b：healthz 响应体定死（name/version/pid/port/status）", async () => {
  const root = tmpRoot("bus-acc9b2-");
  let srv: StartResult | null = null;
  try {
    const home = path.join(root, "home");
    fs.mkdirSync(home, { recursive: true });
    saveConfig(home, 18304);
    srv = await startServer({ home });
    const raw = await fetchRaw(18304, "/healthz", "");
    assert.equal(raw.status, 200);
    const h = JSON.parse(raw.body) as { name: string; version: string; pid: number; port: number; status: string; schema_version: number; code_hash: string; src_hash: string; bin_hash: string };
    assert.equal(h.name, "agent-bus");
    assert.equal(h.status, "ready");
    assert.equal(h.pid, process.pid);
    assert.equal(h.port, 18304);
    assert.match(h.code_hash, /^[0-9a-f]{12}$/);
    assert.match(h.src_hash, /^[0-9a-f]{12}$/);
    assert.match(h.bin_hash, /^[0-9a-f]{12}$/);
  } finally {
    if (srv) await srv.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("验收 9c：陌生进程占用 → +1 并持久化", async () => {
  const root = tmpRoot("bus-acc9c-");
  let srv2: StartResult | null = null;
  const sockets = new Set<net.Socket>();
  let stranger: net.Server | null = null;
  try {
    stranger = net.createServer((s) => {
      sockets.add(s);
      s.destroy(); // 立即断（end() 会留半开连接，close 回调永不触发）
      s.on("close", () => sockets.delete(s));
    });
    await new Promise<void>((r) => stranger.listen(18301, "127.0.0.1", r));
    const home2 = path.join(root, "home2");
    fs.mkdirSync(home2, { recursive: true });
    saveConfig(home2, 18301);
    srv2 = await startServer({ home: home2 });
    assert.equal(srv2.port, 18302, "陌生进程占用 → +1");
    assert.equal(srv2.strangerFallback, true);
    assert.equal(loadConfig(home2).port, 18302, "+1 后持久化 config.json");
  } finally {
    if (srv2) await srv2.close();
    if (stranger) {
      await new Promise<void>((r) => stranger!.close(() => r()));
      for (const s of sockets) s.destroy();
    }
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("验收 9d：端口被另一 agent-bus（healthz 名匹配）占用且锁空闲 → 拒绝启动", async () => {
  const root = tmpRoot("bus-acc9d-");
  const squatters: net.Server[] = [];
  try {
    const impostor = http.createServer((req, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ name: "agent-bus", status: "ready", pid: 1, port: 18303, version: "0" }));
    });
    await new Promise<void>((r) => impostor.listen(18303, "127.0.0.1", r));
    squatters.push(impostor);
    const home3 = path.join(root, "home3");
    fs.mkdirSync(home3, { recursive: true });
    saveConfig(home3, 18303);
    await assert.rejects(() => startServer({ home: home3 }), /agent-bus 实例.*分裂/, "healthz=name=agent-bus → 拒绝 +1");
  } finally {
    for (const s of squatters) {
      (s as http.Server).closeAllConnections?.();
      await new Promise<void>((r) => s.close(() => r()));
    }
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("验收 9-附：/state 只读端点（bearer 认证）＋healthz 503 starting（注入未加载 runtime）", async () => {
  const root = tmpRoot("bus-acc9b-");
  let srv: StartResult | null = null;
  try {
    // 手工准备 home（不经 setupAccEnv 的 load）：固定 token principal
    const home = path.join(root, "home");
    fs.mkdirSync(home, { recursive: true });
    const { SCHEMA_VERSION, writeJsonAtomic } = await import("../../server/src/store.js");
    const { createRuntime } = await import("../../server/src/bus.js");
    const { createHash } = await import("node:crypto");
    writeJsonAtomic(path.join(home, "principals.json"), {
      schema_version: SCHEMA_VERSION,
      principals: [
        {
          agent_id: "A",
          token_hash: createHash("sha256").update("tok-A-real", "utf8").digest("hex"),
          ide: "claude-code",
          cursor: 0,
          workspace_roots: [],
          joined: false,
          created_at: new Date().toISOString(),
          schema_version: SCHEMA_VERSION,
        },
      ],
      issued: [],
    });
    const wsDir = path.join(root, "ws1");
    fs.mkdirSync(wsDir, { recursive: true });
    // 注入 runtime（未调 load → status="starting"）→ /healthz 必须 503 starting（A7②）
    const rt = createRuntime({ home, now: () => Date.now() });
    srv = await startServer({ home, runtime: rt, port: 18310 });
    const h1 = await fetchRaw(18310, "/healthz", "");
    assert.equal(h1.status, 503, "加载完成前 /healthz = 503");
    assert.equal((JSON.parse(h1.body) as { status: string }).status, "starting");
    const s1 = await fetchRaw(18310, "/state", "tok-A-real");
    assert.equal(s1.status, 503, "starting 期间 /state = 503");
    // 加载完成 → 翻 ready → /state 可访问
    rt.load();
    const A = rt.findPrincipal("tok-A-real")!;
    rt.join(A, wsDir);
    const h2 = await fetchRaw(18310, "/healthz", "");
    assert.equal(h2.status, 200);
    assert.equal((JSON.parse(h2.body) as { status: string }).status, "ready");
    const bad = await fetchRaw(18310, "/state", "");
    assert.equal(bad.status, 401, "无 token → 401");
    const good = await fetchJson(18310, "/state", "tok-A-real");
    assert.ok(Array.isArray((good as { tasks: unknown[] }).tasks));
  } finally {
    if (srv) await srv.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("HX-03：runtime.load 异常必须释放 bus.lock", async () => {
  const root = tmpRoot("bus-acc-hx03-");
  const home = path.join(root, "home");
  const wsFile = path.join(root, "not-a-directory");
  fs.mkdirSync(home, { recursive: true });
  fs.writeFileSync(wsFile, "x", "utf8");
  saveWorkspacesFile(home, {
    schema_version: 1,
    workspaces: [{ key: wsFile.replaceAll("\\", "/").toLowerCase(), root: wsFile }],
  });
  try {
    await assert.rejects(() => startServer({ home, port: 18314 }), /ENOTDIR|not a directory/);
    assert.equal(fs.existsSync(path.join(home, "bus.lock")), false, "load 失败后不得遗留启动锁");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("HX-01：/state 按 principal 工作区隔离，未观测工作区返回 403", async () => {
  const env = setupAccEnv([
    { id: "A", ide: "claude-code", token: "tok-A" },
    { id: "B", ide: "cursor", token: "tok-B" },
  ]);
  let srv: StartResult | null = null;
  try {
    const A = env.principal("A");
    const B = env.principal("B");
    env.rt.join(A, env.ws("ws1"));
    env.rt.join(B, env.ws("ws2"));
    env.rt.opDelegate(A, { to: B.agent_id, intent: "ws1 任务", workspace_root: env.ws("ws1") });
    env.rt.opDelegate(B, { to: A.agent_id, intent: "ws2 任务", workspace_root: env.ws("ws2") });
    srv = await startServer({ home: env.home, runtime: env.rt, port: 18311 });

    const own = await fetchRaw(18311, "/state", "tok-A");
    assert.equal(own.status, 200);
    const ownBody = JSON.parse(own.body) as { tasks: Array<{ workspace_root: string }> };
    assert.ok(ownBody.tasks.length > 0, "A 应看到自己工作区的活跃任务");
    assert.ok(ownBody.tasks.every((t) => t.workspace_root.includes("ws1")), "无参 /state 不得返回 ws2 任务");

    const forbidden = await fetchRaw(18311, `/state?workspace_root=${encodeURIComponent(env.ws("ws2"))}`, "tok-A");
    assert.equal(forbidden.status, 403, "显式查询未观测工作区必须 403");
  } finally {
    if (srv) await srv.close();
    else env.rt.close();
    fs.rmSync(env.root, { recursive: true, force: true });
  }
});

test("HX-06：/state 畸形 workspace_root 返回 400 且进程存活", async () => {
  const root = tmpRoot("bus-acc-hx06-");
  const home = path.join(root, "home");
  fs.mkdirSync(home, { recursive: true });
  saveConfig(home, 18312);
  const m = mintPrincipal({ home, ide: "cursor", name: "bus-hx06" });
  const serverRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "server");
  const tsxCli = path.join(serverRoot, "node_modules", "tsx", "dist", "cli.mjs");
  const child = spawn(process.execPath, [tsxCli, path.join(serverRoot, "bin", "bus.ts"), "up"], {
    env: { ...process.env, AGENT_BUS_HOME: home },
    stdio: "ignore",
  });
  try {
    assert.equal(await waitHealthyPort(18312, 15_000), true, "隔离总线应先 ready");
    assert.equal((await fetchRaw(18312, "/state?workspace_root=%20%20", "")).status, 401, "无 token 仍先 401");
    const bad = await fetchRaw(18312, "/state?workspace_root=%20%20", m.token);
    assert.equal(bad.status, 400, `纯空白 workspace_root 必须 400；实际 body=${bad.body}`);
    const health = await fetchRaw(18312, "/healthz", "");
    assert.equal(health.status, 200, "畸形请求不得杀死总线进程");
  } finally {
    killBusHome(home);
    if (child.exitCode === null && !child.killed) child.kill("SIGKILL");
    fs.rmSync(root, { recursive: true, force: true });
  }
});

async function fetchJson(port: number, p: string, token?: string): Promise<unknown> {
  const r = await fetchRaw(port, p, token ?? "");
  return JSON.parse(r.body);
}

test("验收 10：同 token 跨工作区隔离＋AMBIGUOUS", () => {
  const env = setupAccEnv([
    { id: "A", ide: "claude-code", token: "tok-A" },
    { id: "B", ide: "cursor", token: "tok-B" },
  ]);
  try {
    const A = env.principal("A");
    const B = env.principal("B");
    env.rt.join(A, env.ws("ws1"));
    env.rt.join(B, env.ws("ws2")); // B 只见 ws2
    const t1 = env.rt.opDelegate(A, { to: "B", intent: "ws1 任务" }).task_id;
    // 跨工作区 claim（task_id 直打）→ TASK_NOT_FOUND（不泄露存在性，B19）
    assert.throws(() => env.rt.opClaim(B, { task_id: t1 }), (e: unknown) => e instanceof BusError && e.code === "TASK_NOT_FOUND");
    // B 观测到 ws2（1 个）→ 无 AMBIGUOUS；A 现在观测 ws1，加入 ws2 后 → AMBIGUOUS
    env.rt.join(A, env.ws("ws2"));
    assert.throws(() => env.rt.opDelegate(A, { to: "B", intent: "没传工作区" }), (e: unknown) => e instanceof BusError && e.code === "WORKSPACE_AMBIGUOUS");
    // bus_status 容忍 AMBIGUOUS：全局计数＋ambiguous:true（M-e）
    const st = env.rt.opStatus(A, {});
    assert.equal(st.state_digest.ambiguous, true);
    assert.ok(st.state_digest.pending >= 1, "AMBIGUOUS 时 pending 取全局");
    // 显式传参恢复
    const d = env.rt.opDelegate(A, { to: "B", intent: "ws1 明确", workspace_root: env.ws("ws1") });
    assert.equal(d.ok, true);
  } finally {
    cleanupAccEnv(env);
  }
});

/** P1-B（提案附录 C，已批 2026-11-14）：to 封号（issued[].name）回退解析——agent_id 优先不变，行为为严格超集。
 *  与 acc-14.delegate-name.test.ts 互补：本测覆盖 task 记录 delegatee 归因＋同名歧义＋未知 name；acc-14 覆盖事件级 payload.to＋to-self 绕过。 */
test("验收 10-附：to 按 name 回退（唯一命中采用 agent_id；同名歧义/未知 name 报 UNKNOWN_AGENT）", () => {
  const env = setupAccEnv([
    { id: "A", ide: "claude-code", token: "tok-A" },
    { id: "B", ide: "cursor", token: "tok-B" },
    { id: "C", ide: "cursor", token: "tok-C" },
  ]);
  try {
    // seed issued[]（直改内存态，同 acc-14 范式——setupAccEnv 直注 principals[] 不写 issued；
    // 若走「写盘+restart」，restart 的 close() 会先用内存态（issued=[]）回写抹掉盘上 seed，再 load 读回空。
    // 内存直改则由后续 close/快照持久化自然落盘）：B/C 同 name「cursor」＝歧义样本；bus-unique＝B 的唯一封号
    env.rt.principals.issued = [
      { ide: "cursor", name: "cursor", token: "tok-B", agent_id: "B", at: new Date(T0).toISOString() },
      { ide: "cursor", name: "cursor", token: "tok-C", agent_id: "C", at: new Date(T0).toISOString() },
      { ide: "cursor", name: "bus-unique", token: "tok-B", agent_id: "B", at: new Date(T0).toISOString() },
    ];

    const A = env.principal("A");
    const B = env.principal("B");
    env.rt.join(A, env.ws("ws1"));
    env.rt.join(B, env.ws("ws1"));
    // ① agent_id 精确匹配仍优先（现行语义不变）
    const byId = env.rt.opDelegate(A, { to: B.agent_id, intent: "按 agent_id", workspace_root: env.ws("ws1") });
    assert.equal(byId.ok, true);
    // ② 唯一 name 命中 → 采用其 agent_id
    const byName = env.rt.opDelegate(A, { to: "bus-unique", intent: "按唯一封号", workspace_root: env.ws("ws1") });
    assert.equal(byName.ok, true);
    // 台账归因：task 记录的 delegatee＝解析后 agent_id（审计面零变化，附录 C；事件级 payload.to 由 acc-14① 覆盖）
    const t = [...env.rt.ws.values()].flatMap((w) => [...w.tasks.values()]).find((x) => x.task_id === byName.task_id)!;
    assert.equal(t.delegatee, B.agent_id, "delegatee 记解析后 agent_id");
    // ③ 同名歧义（两条 issued name 均= "cursor"）→ UNKNOWN_AGENT，文案注明 name 歧义
    assert.throws(
      () => env.rt.opDelegate(A, { to: "cursor", intent: "歧义", workspace_root: env.ws("ws1") }),
      (e: unknown) => e instanceof BusError && e.code === "UNKNOWN_AGENT" && /name 歧义/.test((e as BusError).message),
      "同名歧义必须拒绝且文案注明",
    );
    // ④ 零命中 → 现行 UNKNOWN_AGENT 不变
    assert.throws(
      () => env.rt.opDelegate(A, { to: "bus-ghost", intent: "未知", workspace_root: env.ws("ws1") }),
      (e: unknown) => e instanceof BusError && e.code === "UNKNOWN_AGENT",
      "未知 name 走现行 UNKNOWN_AGENT",
    );
  } finally {
    cleanupAccEnv(env);
  }
});

/** 生产默认段容量钉住（验收 12② 的契约前提） */
test("默认值钉住：50k/段、2 活跃段、600s lease、3600s 空闲 TTL", () => {
  assert.equal(DEFAULTS.segmentSizeEvents, 50_000);
  assert.equal(DEFAULTS.activeSegments, 2);
  assert.equal(DEFAULTS.leaseTtlMs, 600_000);
  assert.equal(DEFAULTS.taskIdleTtlMs, 3_600_000);
  assert.equal(DEFAULTS.maxHops, 4);
  assert.equal(DEFAULTS.maxConcurrentDelegations, 8);
});
