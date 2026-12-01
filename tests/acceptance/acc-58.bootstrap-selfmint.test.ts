// acc-58.bootstrap-selfmint.test.ts — 零 init 自铸通道（2026-12-01 常政令，MCP 接入面减负）：
// POST /bootstrap（本机回环无 Bearer 开口）＋ shim 无身份自铸再连——「写好 MCP 配置即接入」，
// bus init 从 shim 通道的必需步骤降级为 HTTP 直连专用。语义面：幂等复用同 mint（#12 形态延续
// hash-only 落盘）；tokens.json 明文遗失 → 自动重铸（agent_id 换新，同人工重铸语义）；
// 验证面即时性：findPrincipal mtime-miss 重载（E1 先例）认出常驻期新铸身份。
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { mintPrincipal } from "../../server/src/deploy.js";
import { loadPrincipals, loadTokensFile, saveConfig } from "../../server/src/store.js";
import { startServer, type StartResult } from "../../server/src/http.js";

const repoRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const serverDir = path.join(repoRoot, "server");
const tsxCli = path.join(serverDir, "node_modules", "tsx", "dist", "cli.mjs");
const shimJs = path.join(serverDir, "src", "shim.mjs");
const clientRequire = createRequire(path.join(serverDir, "package.json"));
const { Client } = clientRequire("@modelcontextprotocol/client") as typeof import("@modelcontextprotocol/client");
const { StdioClientTransport } = clientRequire("@modelcontextprotocol/client/stdio") as typeof import("@modelcontextprotocol/client/stdio");

const PORT_BASE = Number(process.env.BUS_TEST_PORT_BASE ?? 18500);

function tmpHome(tag: string): { root: string; home: string } {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), `bus-acc58-${tag}-`));
  const home = path.join(root, "home");
  fs.mkdirSync(home, { recursive: true });
  return { root, home };
}

/** fetch 竞态护栏（九跑 ubuntu＋Win22 双腿实锚 2026-12-01）：undici 连接池可能把请求交给
 *  上一测试 srv.close() 刚销毁的 keep-alive socket（UND_ERR_SOCKET other side closed）——
 *  重试即愈，语义无涉。锚类测试共享端口号段，此护栏是 runner IO 适配不是判据放宽。 */
async function fetchRetry(url: string, init: RequestInit = {}, tries = 3): Promise<Response> {
  let lastErr: unknown;
  for (let i = 0; i < tries; i++) {
    try {
      return await fetch(url, { ...init, signal: AbortSignal.timeout(5000) });
    } catch (e) {
      lastErr = e;
      await new Promise((r) => setTimeout(r, 250));
    }
  }
  throw lastErr;
}

async function bootstrap(port: number, body: unknown): Promise<{ status: number; json: { agent_id?: string; token?: string; created?: boolean; error?: string } }> {
  const r = await fetchRetry(`http://127.0.0.1:${port}/bootstrap`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return { status: r.status, json: (await r.json()) as { agent_id?: string; token?: string; created?: boolean; error?: string } };
}

interface ShimHandle {
  client: Client;
  close(): Promise<void>;
}

/** 以 IDE 的方式启动 shim（stdio 子进程；零身份 home 也允许——正是本件被测形态） */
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
  const client = new Client({ name: "acc58-ide-sim", version: "0.1.0" });
  return client.connect(transport).then(() => ({ client, close: () => client.close() }));
}

test("锚① 首铸：POST /bootstrap 无身份 → 200 铸新（hash-only 落盘＋tokens.json 明文）", async () => {
  const { root, home } = tmpHome("a");
  let srv: StartResult | null = null;
  try {
    saveConfig(home, PORT_BASE + 30);
    srv = await startServer({ home, port: PORT_BASE + 30 });
    const r = await bootstrap(PORT_BASE + 30, { ide: "cursor", name: "bus-cursor" });
    assert.equal(r.status, 200);
    assert.equal(r.json.created, true);
    assert.match(r.json.agent_id ?? "", /^cursor-[0-9a-f]{4}$/, "agent_id 前缀＝IDE_PREFIX 同款");
    assert.match(r.json.token ?? "", /^[0-9a-f]{64}$/, "返回 64 位 hex 明文");
    const disk = loadPrincipals(home);
    const e = disk.issued[0]!;
    assert.equal("token" in e, false, "issued 仍 hash-only（#12 形态延续）");
    assert.equal(e.token_hash, createHash("sha256").update(r.json.token!, "utf8").digest("hex"));
    assert.equal(loadTokensFile(home).tokens["cursor:bus-cursor"]?.token, r.json.token, "明文真源 tokens.json");
  } finally {
    if (srv) await srv.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("锚② 幂等复用：同 (ide,name) 二发 → 同身份同 token（created=false）", async () => {
  const { root, home } = tmpHome("b");
  let srv: StartResult | null = null;
  try {
    saveConfig(home, PORT_BASE + 30);
    srv = await startServer({ home, port: PORT_BASE + 30 });
    const r1 = await bootstrap(PORT_BASE + 30, { ide: "cursor", name: "bus-cursor" });
    const r2 = await bootstrap(PORT_BASE + 30, { ide: "cursor", name: "bus-cursor" });
    assert.equal(r2.json.created, false);
    assert.equal(r2.json.agent_id, r1.json.agent_id, "身份不换");
    assert.equal(r2.json.token, r1.json.token, "同一明文");
    assert.equal(loadPrincipals(home).issued.length, 1, "不重发条目");
  } finally {
    if (srv) await srv.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("锚③ 遗失自动重铸：tokens.json 被删 → bootstrap 换回新身份新 token（人工 init 的空串指引在无人值守不可用）", async () => {
  const { root, home } = tmpHome("c");
  let srv: StartResult | null = null;
  try {
    saveConfig(home, PORT_BASE + 30);
    const m0 = mintPrincipal({ home, ide: "cursor", name: "bus-cursor" });
    srv = await startServer({ home, port: PORT_BASE + 30 });
    fs.rmSync(path.join(home, "tokens.json"));
    const r = await bootstrap(PORT_BASE + 30, { ide: "cursor", name: "bus-cursor" });
    assert.equal(r.status, 200);
    assert.match(r.json.token ?? "", /^[0-9a-f]{64}$/, "遗失态换回可用 token（非空串）");
    assert.notEqual(r.json.agent_id, m0.agent_id, "agent_id 换新（同人工重铸语义）");
    const disk = loadPrincipals(home);
    assert.equal(disk.issued.length, 1, "旧 issued 条目已摘除");
    assert.equal(disk.issued[0]!.agent_id, r.json.agent_id, "issued 指向新身份");
    assert.ok(disk.principals.some((p) => p.agent_id === m0.agent_id), "旧 principal 条目保留（孤儿，与人工重铸今日行为一致）");
  } finally {
    if (srv) await srv.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("锚④ 验证面即时性：bootstrap 铸出的 token 当轮即可过 bearer（mtime-miss 重载，无需重启）", async () => {
  const { root, home } = tmpHome("d");
  let srv: StartResult | null = null;
  try {
    saveConfig(home, PORT_BASE + 30);
    srv = await startServer({ home, port: PORT_BASE + 30 }); // 启动时 principals 为空
    const r = await bootstrap(PORT_BASE + 30, { ide: "zcode", name: "bus-zcode" });
    const st = await fetchRetry(`http://127.0.0.1:${PORT_BASE + 30}/state?workspace_root=D:/nowhere`, {
      headers: { authorization: `Bearer ${r.json.token}` },
    });
    assert.equal(st.status, 200, "常驻期新铸身份立即可认证（findPrincipal mtime 重载）");
    const bad = await fetchRetry(`http://127.0.0.1:${PORT_BASE + 30}/state`, {
      headers: { authorization: "Bearer deadbeef" },
    });
    assert.equal(bad.status, 401, "其他 token 仍 401（铸造面没有放宽认证面）");
  } finally {
    if (srv) await srv.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("锚⑤ 门面：缺 name → 400；GET → 405；只铸身份不开台账面", async () => {
  const { root, home } = tmpHome("e");
  let srv: StartResult | null = null;
  try {
    saveConfig(home, PORT_BASE + 30);
    srv = await startServer({ home, port: PORT_BASE + 30 });
    const noName = await bootstrap(PORT_BASE + 30, { ide: "cursor" });
    assert.equal(noName.status, 400);
    const empty = await bootstrap(PORT_BASE + 30, {});
    assert.equal(empty.status, 400);
    const get = await fetchRetry(`http://127.0.0.1:${PORT_BASE + 30}/bootstrap`);
    assert.equal(get.status, 405);
    assert.equal(loadPrincipals(home).issued.length, 0, "被拒请求不铸身份");
  } finally {
    if (srv) await srv.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("锚⑥ shim 端到端零配置自铸：全新 home＋--agent → 首次 bus_status 即通（写配置即接入）", async () => {
  const { root, home } = tmpHome("f");
  let srv: StartResult | null = null;
  let shim: ShimHandle | null = null;
  try {
    saveConfig(home, PORT_BASE + 40);
    srv = await startServer({ home, port: PORT_BASE + 40 }); // home 零身份零迁移
    const wsDir = path.join(root, "ws1").replaceAll("\\", "/");
    fs.mkdirSync(wsDir, { recursive: true });
    shim = await connectShim(home, "bus-cursor"); // IDE 配置只带 --agent，无任何身份预铸
    const r = (await shim.client.callTool({ name: "bus_status", arguments: { workspace_root: wsDir } })) as { isError?: boolean; content: { text: string }[] };
    assert.notEqual(r.isError, true, `零身份 shim 首调自铸后照常转发（${r.content?.[0]?.text?.slice(0, 120)}）`);
    const tf = loadTokensFile(home);
    assert.equal(tf.tokens["cursor:bus-cursor"]?.token?.length, 64, "自铸身份落盘（下一会话直接复用）");
  } finally {
    if (shim) await shim.close();
    if (srv) await srv.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("锚⑦ shim hash-only 遗失态自愈：tokens.json 被删 → 首调自动重铸换新身份", async () => {
  const { root, home } = tmpHome("g");
  let srv: StartResult | null = null;
  let shim: ShimHandle | null = null;
  try {
    saveConfig(home, PORT_BASE + 40);
    const m0 = mintPrincipal({ home, ide: "cursor", name: "cursor-main" });
    srv = await startServer({ home, port: PORT_BASE + 40 });
    fs.rmSync(path.join(home, "tokens.json")); // 明文遗失（#12 遗失态）
    const wsDir = path.join(root, "ws1").replaceAll("\\", "/");
    fs.mkdirSync(wsDir, { recursive: true });
    shim = await connectShim(home, "cursor-main");
    const r = (await shim.client.callTool({ name: "bus_status", arguments: { workspace_root: wsDir } })) as { isError?: boolean };
    assert.notEqual(r.isError, true, "遗失态不再 exit(2)——首调自愈");
    const tf = loadTokensFile(home);
    const t = tf.tokens["cursor:cursor-main"]?.token;
    assert.equal(t?.length, 64, "新明文落盘");
    assert.notEqual(loadPrincipals(home).issued[0]!.agent_id, m0.agent_id, "身份已换新");
  } finally {
    if (shim) await shim.close();
    if (srv) await srv.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test(`收尾：无 ${PORT_BASE + 30}/${PORT_BASE + 40} 段孤儿总线`, async () => {
  await new Promise((r) => setTimeout(r, 500));
  for (const port of [PORT_BASE + 30, PORT_BASE + 40]) {
    const alive = await fetchRetry(`http://127.0.0.1:${port}/healthz`)
      .then((r) => r.json())
      .then((j) => j?.name === "agent-bus")
      .catch(() => false);
    assert.equal(alive, false, `端口 ${port} 仍残留总线实例（测试清理失败）`);
  }
});
