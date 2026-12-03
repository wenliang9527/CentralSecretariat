// smoke-fresh-install.mjs — 全新机冒烟脚本（E1）
//
// 模拟「别人拿到这个项目」的第一小时：装依赖 → 起总线 → 铸身份 → doctor 实质体检 → MCP 握手 →
// bus_status 显式 workspace_root 闭环 → 清场还原。全程隔离（AGENT_BUS_HOME=临时目录＋
// 独立端口），不碰真总线（17341 不在冒烟端口段）。
//
// 用法：node tools/smoke-fresh-install.mjs [--skip-install]
// 退出码：0=全绿；1=任一环节失败（打印到哪一步断的）。
//
// 2026-12-02 乙批三修（堂议 t-0409/t-0411 双席实锚）：①统一出口返回码制——失败不再中途
// process.exit（try 内 exit 连 finally 都跳过，左相探针实证），记 fatal 走 restore→汇总退出，
// 防半截 prune 树；②npm 与 node 子进程一律 process.execPath 直调去 shell:true（Windows 无
// shell 起 npm 必 EINVAL——spawnSync("npm") ENOENT／npm.cmd EINVAL，npm-cli.js OK 11.19.1）；
// ③doctor 挪到铸身份后并断言实质（ready＋tools=11＋bus_status ok）——空 home 下 doctor
// 「空洞绿」（exit 0 但 tools=undefined/bus_status=err，外部审查 P3-10）不再算过。
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SERVER = path.join(ROOT, "server");
// npm 不能无 shell 直调（Windows：npm 是 .cmd shim）——走 Node 发行版自带的 npm-cli.js。
const npmCli = path.join(path.dirname(process.execPath), "node_modules", "npm", "bin", "npm-cli.js");
let installAttempted = false; // restore 前置条件：install 实际跑过才需要还原
// 端口必须落在孤儿哨兵击杀段（18500-18599）之外——t-0145 P2-4：曾用 18591，与哨兵并行即被误杀。
const PORT = 18691;
const skipInstall = process.argv.includes("--skip-install");
const results = [];

function record(step, ok, note = "") {
  results.push({ step, ok, note });
  console.log(`${ok ? "✓" : "✘"} ${step}${note ? ` — ${note}` : ""}`);
}

async function main() {
  let fatal = false; // 统一出口返回码制：失败记 fatal，走 restore→汇总退出（无中途 exit）
  console.log(`# 全新机冒烟 · root=${ROOT}`);

  // 0. Node 版本（engines: >=22.5——22.0~22.4 会让 codex queue 幂等闸静默失效，见已知限制）
  const [nodeMajor, nodeMinor] = process.versions.node.split(".").map(Number);
  const nodeOk = nodeMajor > 22 || (nodeMajor === 22 && nodeMinor >= 5);
  record("Node >= 22.5", nodeOk, `v${process.versions.node}`);
  if (!nodeOk) fatal = true;

  // 1. 依赖安装（fresh-user 视角：--omit=dev 也必须可用，tsx 已在 dependencies）
  if (!skipInstall && !fatal) {
    console.log("# npm install --omit=dev（冒烟用生产依赖树）…");
    installAttempted = true;
    const r = spawnSync(process.execPath, [npmCli, "install", "--omit=dev", "--no-audit", "--no-fund"], { cwd: SERVER, stdio: "inherit" });
    record("npm install --omit=dev", r.status === 0, r.status === 0 ? "" : `exit ${r.status}`);
    if (r.status !== 0) fatal = true;
  } else {
    record(skipInstall ? "npm install（跳过）" : "npm install（Node 版本不达，跳过）", true);
  }
  if (fatal) { restore(); summarizeExit(); return; }

  // 2. 临时 home ＋ 独立端口
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "smoke-bus-home-"));
  fs.writeFileSync(path.join(home, "config.json"), JSON.stringify({ port: PORT }), "utf8");
  const env = { ...process.env, AGENT_BUS_HOME: home };

  // 3. bus up（前台子进程）→ healthz 轮询
  // 注意：node_modules/.bin/tsx 在 Windows 上是 bash shim（node 直跑必炸 SyntaxError），
  // 故一律直引 tsx 的 JS 入口 dist/cli.mjs——跨平台稳定。
  const tsxCli = path.join(SERVER, "node_modules", "tsx", "dist", "cli.mjs");
  const busTs = path.join(SERVER, "bin", "bus.ts");
  const up = spawn(process.execPath, [tsxCli, busTs, "up"], { env, stdio: ["ignore", "pipe", "pipe"] });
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

  // 4. bus init 铸身份拿 token（fresh-user 真实路径：先 init 后 doctor/调用；token 只在 stdout 出现一次）
  const initOut = spawnSync(process.execPath, [tsxCli, busTs, "init", "--ide", "zcode", "--name", "smoke"], { env, encoding: "utf8" });
  const token = (initOut.stdout ?? "").match(/Bearer\s+([0-9a-f]{64})/)?.[1] ?? "";
  record("bus init（铸身份）", initOut.status === 0 && token !== "", initOut.status === 0 ? `token=${token ? "已取得（64hex）" : "stdout 未捕获 token"}` : `exit ${initOut.status}`);

  // 4b. bus init --with-seats（新人路径批 单乙 2026-12-03）：样例编制按刚铸身份生成——seal 本机自洽，
  //     不再有「复制样例必撞 V2 名册查无此人」（左相 t-0414 实弹病根）；幂等复用同身份
  const initSeats = spawnSync(process.execPath, [tsxCli, busTs, "init", "--ide", "zcode", "--name", "smoke", "--with-seats"], { env, encoding: "utf8" });
  const seatsOk = initSeats.status === 0 && fs.existsSync(path.join(home, "seats.json"));
  record("bus init --with-seats（样例编制落盘）", seatsOk, seatsOk ? "seats.json 已生成（过 V0–V10）" : `exit ${initSeats.status}`);

  // 5. bus doctor（挪到铸身份后＋断言实质：空 home 下 exit 0 是「空洞绿」——曾出
  //    tools=undefined/bus_status=err 却打 ✓（外部审查 P3-10）；真信号=status=ready＋tools=11＋bus_status=ok）
  const doc = spawnSync(process.execPath, [tsxCli, busTs, "doctor", "--check"], { env, encoding: "utf8" });
  const docOut = (doc.stdout ?? "").trim();
  const docGood = doc.status === 0 && /status=ready/.test(docOut) && /tools=11/.test(docOut) && /bus_status=ok/.test(docOut);
  record("bus doctor --check（ready＋11 工具＋bus_status ok）", docGood, docOut.split("\n").slice(0, 2).join(" / "));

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
      // 5b. 点卯两步（新人路径批 单乙 2026-12-03）：冒烟 checkin 覆盖曾为 0（二轮复检 P1-2 补课）——
      //     全局样例席（--with-seats 生成，seal 本机自洽）＋池席（首点即铸，无清单也可走的入口）
      if (statusOk) {
        const ck = await rpc({ jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "bus_checkin", arguments: { seat: "主理" } } });
        const ckOk = ck.status === 200 && ck.json?.result?.isError !== true;
        record("MCP bus_checkin（全局样例席主理）", ckOk, ckOk ? "全局席点卯走通" : JSON.stringify(ck.json?.result?.content?.[0]?.text ?? ck.json?.error ?? {}).slice(0, 140));
        const ckPool = await rpc({ jsonrpc: "2.0", id: 5, method: "tools/call", params: { name: "bus_checkin", arguments: { seat: "池章京甲", workspace: wsRoot } } });
        const ckPoolOk = ckPool.status === 200 && ckPool.json?.result?.isError !== true;
        record("MCP bus_checkin（池席池章京甲·首点即铸）", ckPoolOk, ckPoolOk ? "池席点卯走通" : JSON.stringify(ckPool.json?.result?.content?.[0]?.text ?? ckPool.json?.error ?? {}).slice(0, 140));
        if (!ckOk || !ckPoolOk) fatal = true;
      }
    }
  } catch (e) { note = String(e?.message ?? e); record("MCP 握手", false, note); }

  // 6. 清场：杀进程 + down 保险 + 删 tmp
  up.kill();
  spawnSync(process.execPath, [tsxCli, busTs, "down"], { env, stdio: "ignore" });
  await new Promise((r) => setTimeout(r, 300));
  try { fs.rmSync(home, { recursive: true, force: true }); } catch { /* Windows 句柄延迟，留 tmp 不碍事 */ }
  record("清场", true, `home=${home}`);

  restore();
  summarizeExit();
}

// 还原开发依赖（步骤 1 的 --omit=dev 会 prune devDependencies；还原后仓内 node_modules 与开发态一致）。
// 统一出口的一环：任何失败路径都先经此再退出——中途 process.exit 会连 finally 一起跳过
// （左相 t-0409 探针实证），故本脚本无中途 exit，只有 restore→summarizeExit。
function restore() {
  if (skipInstall || !installAttempted) return;
  const r = spawnSync(process.execPath, [npmCli, "install", "--no-audit", "--no-fund"], { cwd: SERVER, stdio: "ignore" });
  record("还原开发依赖", r.status === 0, r.status === 0 ? "" : `exit ${r.status}——请手工 npm install`);
}

function summarizeExit() {
  const bad = results.filter((r) => !r.ok);
  console.log(`\n===== 冒烟汇总：${results.length - bad.length}/${results.length} 过 =====`);
  process.exit(bad.length > 0 ? 1 : 0);
}

main().catch((e) => { console.error("冒烟脚本自身异常：", e); process.exit(1); });
