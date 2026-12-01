// acc-shim.test.ts — 验收 11（M2）：总线未启动时经 shim 启动 IDE 可恢复；双 IDE 冷启不双实例；token 不进 IDE 配置
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { mintPrincipal } from "../../server/src/deploy.js";
import { readJson, saveConfig, type BusLockContent } from "../../server/src/store.js";
import { startServer, type StartResult } from "../../server/src/http.js";
import { processAlive } from "../../server/src/store.js";

const repoRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const serverDir = path.join(repoRoot, "server");
const tsxCli = path.join(serverDir, "node_modules", "tsx", "dist", "cli.mjs");
const shimJs = path.join(serverDir, "src", "shim.mjs");
// tests/ 在 server/ 之外：从 server/package.json 解析其 node_modules（Client 在主入口；Stdio 传输在 /stdio 子路径）
const clientRequire = createRequire(path.join(serverDir, "package.json"));
const { Client } = clientRequire("@modelcontextprotocol/client") as typeof import("@modelcontextprotocol/client");
const { StdioClientTransport } = clientRequire("@modelcontextprotocol/client/stdio") as typeof import("@modelcontextprotocol/client/stdio");

// 测试段基口：默认 18500（18500-18599）。检员独立 worktree 并行跑测试时
// 设 BUS_TEST_PORT_BASE=N 换段（N..N+99），配合哨兵 --port-base/env 同段清障，
// 防跨树互踩（孤儿哨兵全段击杀会误杀他树测试总线）。孤儿子进程经 env 继承同值。
const PORT_BASE = Number(process.env.BUS_TEST_PORT_BASE ?? 18500);

interface ShimHandle {
  client: Client;
  close(): Promise<void>;
}

/** 以 IDE 的方式启动 shim（stdio 子进程），返回已连接的 MCP client */
function connectShim(home: string, agent: string): Promise<ShimHandle> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (typeof v === "string") env[k] = v;
  env["AGENT_BUS_HOME"] = home;
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [tsxCli, shimJs, "--agent", agent],
    env,
    stderr: "pipe",
  });
  const client = new Client({ name: "acc11-ide-sim", version: "0.1.0" });
  return client.connect(transport).then(() => ({
    client,
    async close() {
      await client.close();
    },
  }));
}

/** 杀掉 home 里 bus.lock 指向的总线实例（Windows TerminateProcess；陈旧锁由 A7 下次启动覆盖） */
function killBus(home: string): void {
  const lock = readJson<BusLockContent>(path.join(home, "bus.lock"));
  if (lock?.pid && processAlive(lock.pid)) {
    try {
      process.kill(lock.pid);
    } catch {
      /* 已死 */
    }
  }
}

function mkHome(prefix: string): { root: string; home: string } {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const home = path.join(root, "home");
  fs.mkdirSync(home, { recursive: true });
  return { root, home };
}

function waitHealthy(port: number, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  const tick = (): Promise<boolean> =>
    fetch(`http://127.0.0.1:${port}/healthz`, { signal: AbortSignal.timeout(1000) })
      .then((r) => r.json())
      .then((j) => j?.name === "agent-bus" && j?.status === "ready")
      .catch(() => false);
  return (async () => {
    while (Date.now() < deadline) {
      if (await tick()) return true;
      await new Promise((r) => setTimeout(r, 300));
    }
    return false;
  })();
}

function connectShim2(home: string, agent: string, extraEnv: Record<string, string>): Promise<ShimHandle> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (typeof v === "string") env[k] = v;
  Object.assign(env, extraEnv, { AGENT_BUS_HOME: home });
  const transport = new StdioClientTransport({ command: process.execPath, args: [tsxCli, shimJs, "--agent", agent], env, stderr: "pipe" });
  const client = new Client({ name: "acc11-ide-sim", version: "0.1.0" });
  return client.connect(transport).then(() => ({ client, close: () => client.close() }));
}

/** 换段参数化自证（t-0186 P2-5 吸收）：PORT_BASE 须等于 env 派生值——锁死 env 读取不被改坏。
 *  带 env（18400 等）跑时咬 MUT-B「恒用 18500」变异；不带 env 时咬「误读其他来源」类。 */
test("换段参数化自证：PORT_BASE 严格等于 env 派生（或回落 18500）", () => {
  const expected = Number(process.env.BUS_TEST_PORT_BASE ?? 18500);
  assert.equal(PORT_BASE, expected, "PORT_BASE 必须实时派生自 BUS_TEST_PORT_BASE env（缺省 18500）——恒写死＝换段静默失效");
  assert.ok(Number.isInteger(PORT_BASE) && PORT_BASE > 0, `PORT_BASE 须为正整数，实得 ${PORT_BASE}`);
});

/** 验收 11①-a：拉起不可行（注入坏入口）→ 首次调用返回可读错误（非阻塞、可行动） */
test("验收 11①-a：总线不可达 → 可读错误「总线启动中/未运行，请重试或运行 bus up」", async () => {
  const { root, home } = mkHome("bus-acc11a-");
  let shim: ShimHandle | null = null;
  try {
    saveConfig(home, PORT_BASE);
    mintPrincipal({ home, ide: "cursor", name: "cursor-main" });
    const t0 = Date.now();
    shim = await connectShim2(home, "cursor-main", { AGENT_BUS_ENTRY: "<broken>" });
    const handshakeMs = Date.now() - t0;
    assert.ok(handshakeMs < 8000, `stdio 握手 ${handshakeMs}ms 必须不等待总线（Codex startup_timeout_sec=10s）`);
    const tools = await shim.client.listTools();
    assert.equal(tools.tools.length, 11, "握手即有 11 工具（7 业务 + bus_seats/checkin/checkout + bus_lease_table；总线未运行也如此）");
    const first = (await shim.client.callTool({ name: "bus_status", arguments: {} })) as { isError?: boolean; content: { text: string }[] };
    assert.equal(first.isError, true);
    assert.match(first.content[0]!.text, /总线启动中\/未运行，请重试或运行 bus up/);
  } finally {
    if (shim) await shim.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

/** 验收 11①-b：正常冷启 → 后台拉起 → 无需人工干预恢复（首次调用内即恢复或重试即成功） */
test("验收 11①-b：shim 冷启自愈（后台拉起→无需人工干预恢复）", async () => {
  const { root, home } = mkHome("bus-acc11a2-");
  let shim: ShimHandle | null = null;
  try {
    saveConfig(home, PORT_BASE);
    mintPrincipal({ home, ide: "cursor", name: "cursor-main" });
    const wsDir = path.join(root, "ws1").replaceAll("\\", "/");
    fs.mkdirSync(wsDir, { recursive: true });
    shim = await connectShim(home, "cursor-main");
    // 首次调用：6s 窗口内自愈则直接成功；否则模型重试同一动作（≤20s 预算）
    let last: { isError?: boolean } | null = null;
    const deadline = Date.now() + 20000;
    while (Date.now() < deadline) {
      last = (await shim.client.callTool({ name: "bus_status", arguments: { workspace_root: wsDir } })) as { isError?: boolean };
      if (!last.isError) break;
      await new Promise((r) => setTimeout(r, 500));
    }
    assert.notEqual(last?.isError, true, "无需人工干预：同一动作重试即成功");
    assert.ok(await waitHealthy(PORT_BASE, 3000), "总线由 shim 后台拉起且 ready");
    killBus(home);
    await new Promise((r) => setTimeout(r, 300));
  } finally {
    if (shim) await shim.close();
    killBus(home);
    fs.rmSync(root, { recursive: true, force: true });
  }
});

/** 验收 11②：两个 IDE 同时冷启（两个 shim 同时拉起）→ 不产生双实例 */
test("验收 11②：双 IDE 同时冷启不双实例", async () => {
  const { root, home } = mkHome("bus-acc11b-");
  let s1: ShimHandle | null = null;
  let s2: ShimHandle | null = null;
  try {
    saveConfig(home, PORT_BASE + 10);
    mintPrincipal({ home, ide: "cursor", name: "cursor-main" });
    mintPrincipal({ home, ide: "claude-code", name: "cc-main" });
    const wsDir = path.join(root, "ws1").replaceAll("\\", "/");
    fs.mkdirSync(wsDir, { recursive: true });
    // 同时启动两个 shim（两个 IDE 同时冷启）
    const [h1, h2] = await Promise.all([connectShim(home, "cursor-main"), connectShim(home, "cc-main")]);
    s1 = h1;
    s2 = h2;
    const t1 = s1.client.listTools();
    const t2 = s2.client.listTools();
    const [r1, r2] = await Promise.all([t1, t2]);
    assert.equal(r1.tools.length, 11, "11 工具（7 业务 + 当值三工具 + 在飞诊断 bus_lease_table）");
    assert.equal(r2.tools.length, 11);
    // 两侧同时触发拉起 → bus.lock 互斥只允许一个实例
    const c1 = s1.client.callTool({ name: "bus_status", arguments: { workspace_root: wsDir } });
    const c2 = s2.client.callTool({ name: "bus_status", arguments: { workspace_root: wsDir } });
    const [a1, a2] = await Promise.all([c1, c2]) as { isError?: boolean }[];
    assert.notEqual(a1.isError, true, "IDE-1 恢复");
    assert.notEqual(a2.isError, true, "IDE-2 恢复");
    // 单实例证据：lock 指向唯一活进程 + healthz ready + 端口未被 +1 分裂
    const lock = readJson<BusLockContent>(path.join(home, "bus.lock"));
    assert.ok(lock?.pid && processAlive(lock.pid), "bus.lock 指向存活实例");
    assert.equal(lock.port, PORT_BASE + 10, "端口未被 +1（未分裂）");
    assert.equal(loadConfigPort(home), PORT_BASE + 10, "config.json 未被改写");
    assert.ok(await waitHealthy(PORT_BASE + 10, 3000));
    killBus(home);
    await new Promise((r) => setTimeout(r, 300));
  } finally {
    if (s1) await s1.close();
    if (s2) await s2.close();
    killBus(home);
    fs.rmSync(root, { recursive: true, force: true });
  }
});

function loadConfigPort(home: string): number {
  const cfg = readJson<{ port: number }>(path.join(home, "config.json"));
  return cfg?.port ?? -1;
}

/** 验收 11③：总线已运行 → shim 立即转发（不拉起、不重复实例） */
test("验收 11③：总线已运行时 shim 即时转发", async () => {
  const { root, home } = mkHome("bus-acc11c-");
  let srv: StartResult | null = null;
  let shim: ShimHandle | null = null;
  try {
    saveConfig(home, PORT_BASE + 20);
    mintPrincipal({ home, ide: "cursor", name: "cursor-main" });
    srv = await startServer({ home, port: PORT_BASE + 20 });
    shim = await connectShim(home, "cursor-main");
    const t0 = Date.now();
    // workspace_root 用 tmp 子路径（幽灵行根治 2026-11-20）：原写法传真 repoRoot——该 home 的
    // fresh server 会把真实工作区注册进台账并 mint cursor-* 幽灵行（每跑一轮套件漏 1 条，
    // 2026-11-20 实测累计 28 条）。时延测试只要求参数合法，与路径真伪无关。
    const r = (await shim.client.callTool({ name: "bus_status", arguments: { workspace_root: path.join(root, "ws").replaceAll("\\", "/") } })) as { isError?: boolean };
    const dt = Date.now() - t0;
    assert.notEqual(r.isError, true);
    assert.ok(dt < 3000, `已运行时转发应即时（实际 ${dt}ms）`);
  } finally {
    if (shim) await shim.close();
    if (srv) await srv.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

/** 验收 6 M2 条款：shim 模式下 token 不进任何 IDE 配置文件（模板层断言） */
test("验收 6-M2：shim 配置模板不含 token", () => {
  const tpl = fs.readFileSync(path.join(serverDir, "templates", "ide-configs.md"), "utf8");
  assert.ok(!/[0-9a-f]{64}/.test(tpl), "模板不得含 64 位 hex token");
  assert.match(tpl, /shim\.mjs/, "模板含 shim 用法");
});

/** 防回归：shim 进程残留检查（测试收尾不孤儿化总线） */
test(`收尾：无 ${PORT_BASE}-${PORT_BASE + 99} 段孤儿总线`, async () => {
  await new Promise((r) => setTimeout(r, 500));
  for (const port of [PORT_BASE, PORT_BASE + 10, PORT_BASE + 20]) {
    const alive = await fetch(`http://127.0.0.1:${port}/healthz`, { signal: AbortSignal.timeout(600) })
      .then((r) => r.json())
      .then((j) => j?.name === "agent-bus")
      .catch(() => false);
    assert.equal(alive, false, `端口 ${port} 仍残留总线实例（测试清理失败）`);
  }
});

void spawn;
