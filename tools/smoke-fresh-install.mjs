// smoke-fresh-install.mjs — 全新机冒烟脚本（E1）
//
// 模拟「别人拿到这个项目」的第一小时：装依赖 → 起总线 → 健康检查 → MCP 握手 →
// bus_status 显式 workspace_root 闭环 → 清场。全程隔离（AGENT_BUS_HOME=临时目录＋
// 独立端口），不碰真总线（17341 不在冒烟端口段）。
//
// 用法：node tools/smoke-fresh-install.mjs [--skip-install]
// 退出码：0=全绿；1=任一环节失败（打印到哪一步断的）。
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SERVER = path.join(ROOT, "server");
// 端口必须落在孤儿哨兵击杀段（18500-18599）之外——t-0145 P2-4：曾用 18591，与哨兵并行即被误杀。
const PORT = 18691;
const skipInstall = process.argv.includes("--skip-install");
const results = [];

function record(step, ok, note = "") {
  results.push({ step, ok, note });
  console.log(`${ok ? "✓" : "✘"} ${step}${note ? ` — ${note}` : ""}`);
}

async function main() {
  console.log(`# 全新机冒烟 · root=${ROOT}`);

  // 0. Node 版本（engines: >=20）
  const nodeMajor = Number(process.versions.node.split(".")[0]);
  record("Node >= 20", nodeMajor >= 20, `v${process.versions.node}`);
  if (nodeMajor < 20) process.exit(1);

  // 1. 依赖安装（fresh-user 视角：--omit=dev 也必须可用，tsx 已在 dependencies）
  if (!skipInstall) {
    console.log("# npm install --omit=dev（冒烟用生产依赖树）…");
    const r = spawnSync("npm", ["install", "--omit=dev", "--no-audit", "--no-fund"], { cwd: SERVER, stdio: "inherit", shell: true });
    record("npm install --omit=dev", r.status === 0, r.status === 0 ? "" : `exit ${r.status}`);
    if (r.status !== 0) process.exit(1);
  } else {
    record("npm install（跳过）", true);
  }

  // 2. 临时 home ＋ 独立端口
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "smoke-bus-home-"));
  fs.writeFileSync(path.join(home, "config.json"), JSON.stringify({ port: PORT }), "utf8");
  const env = { ...process.env, AGENT_BUS_HOME: home };

  // 3. bus up（前台子进程）→ healthz 轮询
  // 注意：node_modules/.bin/tsx 在 Windows 上是 bash shim（node 直跑必炸 SyntaxError），
  // 故一律直引 tsx 的 JS 入口 dist/cli.mjs——跨平台稳定。
  const tsxCli = path.join(SERVER, "node_modules", "tsx", "dist", "cli.mjs");
  const busTs = path.join(SERVER, "bin", "bus.ts");
  const up = spawn("node", [tsxCli, busTs, "up"], { env, stdio: ["ignore", "pipe", "pipe"] });
  up.stdout.on("data", (d) => process.stdout.write(`  [bus] ${d}`));
  up.stderr.on("data", (d) => process.stderr.write(`  [bus!] ${d}`));
  let upOk = false, lastErr = "";
  for (let i = 0; i < 50; i++) {
    await new Promise((r) => setTimeout(r, 200));
    try {
      const j = await fetch(`http://127.0.0.1:${PORT}/healthz`, { signal: AbortSignal.timeout(500) }).then((r) => r.json());
      if (j?.name === "agent-bus") { upOk = true; break; }
    } catch (e) { lastErr = String(e?.message ?? e); }
  }
  record("bus up → healthz", upOk, upOk ? `port=${PORT}` : lastErr);

  // 4. bus doctor（运行时校验档）
  const doc = spawnSync("node", [tsxCli, busTs, "doctor", "--check"], { env, encoding: "utf8", shell: true });
  record("bus doctor --check", doc.status === 0, (doc.stdout ?? "").trim().split("\n").slice(0, 3).join(" / "));

  // 5. bus init 铸身份拿 token（fresh-user 真实路径：先 init 后调用；token 只在 stdout 出现一次）
  const initOut = spawnSync("node", [tsxCli, busTs, "init", "--ide", "zcode", "--name", "smoke"], { env, encoding: "utf8", shell: true });
  const token = (initOut.stdout ?? "").match(/Bearer\s+([0-9a-f]{64})/)?.[1] ?? "";
  record("bus init（铸身份）", initOut.status === 0 && token !== "", initOut.status === 0 ? `token=${token ? "已取得（64hex）" : "stdout 未捕获 token"}` : `exit ${initOut.status}`);

  // 6. MCP 握手：initialize → tools/list → tools/call bus_status（全部带 Bearer 认证）
  const rpc = async (body) => {
    const res = await fetch(`http://127.0.0.1:${PORT}/mcp`, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...(token ? { authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(8000),
    });
    const ctype = res.headers.get("content-type") ?? "";
    let json = null;
    if (ctype.includes("text/event-stream")) {
      // SSE 响应：抓首个 data: 行解析 JSON-RPC 结果
      const text = await res.text();
      const line = text.split("\n").find((l) => l.startsWith("data:"));
      if (line) { try { json = JSON.parse(line.slice(5).trim()); } catch { /* 保持 null */ } }
    } else {
      json = await res.json().catch(() => null);
    }
    return { status: res.status, json };
  };
  const wsRoot = ROOT.replace(/\\/g, "/");
  let mcpOk = false, statusOk = false, note = "";
  try {
    const init = await rpc({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "smoke", version: "0.0.0" } } });
    mcpOk = init.status === 200 && !!init.json?.result;
    record("MCP initialize", mcpOk, `http ${init.status}`);
    if (mcpOk) {
      const list = await rpc({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} });
      const names = (list.json?.result?.tools ?? []).map((t) => t.name);
      record("MCP tools/list", list.status === 200 && names.length > 0, `${names.length} 工具`);
      const call = await rpc({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "bus_status", arguments: { workspace_root: wsRoot } } });
      statusOk = call.status === 200 && !!call.json?.result;
      record("MCP bus_status（显式 workspace_root）", statusOk, statusOk ? "最小闭环走通" : JSON.stringify(call.json?.error ?? {}).slice(0, 120));
    }
  } catch (e) { note = String(e?.message ?? e); record("MCP 握手", false, note); }

  // 6. 清场：杀进程 + down 保险 + 删 tmp
  up.kill();
  spawnSync("node", [tsxCli, busTs, "down"], { env, stdio: "ignore", shell: true });
  await new Promise((r) => setTimeout(r, 300));
  try { fs.rmSync(home, { recursive: true, force: true }); } catch { /* Windows 句柄延迟，留 tmp 不碍事 */ }
  record("清场", true, `home=${home}`);

  // 7. 还原开发依赖（步骤 1 的 --omit=dev 会 prune devDependencies；还原后仓内 node_modules 与开发态一致）
  if (!skipInstall) {
    const r2 = spawnSync("npm", ["install", "--no-audit", "--no-fund"], { cwd: SERVER, stdio: "ignore", shell: true });
    record("还原开发依赖", r2.status === 0, r2.status === 0 ? "" : `exit ${r2.status}——请手工 npm install`);
  }

  const bad = results.filter((r) => !r.ok);
  console.log(`\n===== 冒烟汇总：${results.length - bad.length}/${results.length} 过 =====`);
  process.exit(bad.length > 0 ? 1 : 0);
}

main().catch((e) => { console.error("冒烟脚本自身异常：", e); process.exit(1); });
