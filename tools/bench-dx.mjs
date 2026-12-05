// bench-dx.mjs — 首次开发者体验基准；默认测当前安装，--measure-install 额外测干净 npm ci。
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import net from "node:net";
import { spawn, execFileSync } from "node:child_process";
import { performance } from "node:perf_hooks";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { resolveNpmCli } from "./lib/npm-cli.mjs";

const ROOT = path.resolve(import.meta.dirname, "..");
const SERVER = path.join(ROOT, "server");
const require = createRequire(path.join(SERVER, "package.json"));
const tsx = path.join(path.dirname(require.resolve("tsx/package.json")), "dist", "cli.mjs");
const bus = path.join(SERVER, "bin", "bus.ts");
const distBus = path.join(SERVER, "dist", "bus.mjs");
const useDist = fs.existsSync(distBus) && !process.argv.includes("--source");
const busArgs = useDist ? [distBus] : [tsx, bus];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.once("error", reject);
    s.listen(0, "127.0.0.1", () => {
      const p = s.address().port;
      s.close((e) => e ? reject(e) : resolve(p));
    });
  });
}

function dirSize(dir) {
  let total = 0;
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, ent.name);
    if (ent.isDirectory()) total += dirSize(p);
    else if (ent.isFile()) total += fs.statSync(p).size;
  }
  return total;
}

function procMetrics(pid) {
  if (process.platform === "win32") {
    const script = `$p=Get-Process -Id ${pid}; [pscustomobject]@{ws=$p.WorkingSet64;priv=$p.PrivateMemorySize64;cpu=$p.CPU}|ConvertTo-Json -Compress`;
    return JSON.parse(execFileSync("powershell", ["-NoProfile", "-Command", script], { encoding: "utf8" }));
  }
  if (process.platform === "darwin") {
    const kb = Number(execFileSync("ps", ["-o", "rss=", "-p", String(pid)], { encoding: "utf8" }).trim());
    const rss = kb * 1024;
    return { ws: rss, priv: rss, cpu: 0 };
  }
  const status = fs.readFileSync(`/proc/${pid}/status`, "utf8");
  const rss = Number(/VmRSS:\s+(\d+)/.exec(status)?.[1] ?? 0) * 1024;
  return { ws: rss, priv: rss, cpu: 0 };
}

async function measureInstall() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "bus-dx-install-"));
  try {
    for (const f of ["package.json", "package-lock.json"]) fs.copyFileSync(path.join(SERVER, f), path.join(tmp, f));
    const started = performance.now();
    execFileSync(process.execPath, [resolveNpmCli(), "ci", "--prefix", tmp, "--no-audit", "--no-fund"], { stdio: "ignore" });
    return { ms: Math.round(performance.now() - started), node_modules_mb: +(dirSize(path.join(tmp, "node_modules")) / 1048576).toFixed(1) };
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

async function main() {
  const out = { node: process.version, platform: process.platform, mode: useDist ? "dist" : "source" };
  if (process.argv.includes("--measure-install")) out.install = await measureInstall();
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "bus-dx-home-"));
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), "bus-dx-ws-"));
  const port = await freePort();
  fs.writeFileSync(path.join(home, "config.json"), JSON.stringify({ port }));
  const env = { ...process.env, AGENT_BUS_HOME: home };
  const runBus = (args, opts = {}) => execFileSync(process.execPath, [...busArgs, ...args], { env, stdio: "ignore", ...opts });
  let child;
  try {
    runBus(["init", "--ide", "cursor", "--name", "bus-cursor"]);
    const started = performance.now();
    child = spawn(process.execPath, [...busArgs, "up"], { env, stdio: ["ignore", "pipe", "pipe"] });
    let log = "";
    child.stdout.on("data", (b) => { log += b; });
    child.stderr.on("data", (b) => { log += b; });
    let health;
    for (let i = 0; i < 200; i++) {
      try {
        const r = await fetch(`http://127.0.0.1:${port}/healthz`, { signal: AbortSignal.timeout(200) });
        const j = await r.json();
        if (j.status === "ready") { health = j; break; }
      } catch {}
      await sleep(50);
    }
    if (!health) throw new Error(`bus not ready: ${log}`);
    out.startup_ms = Math.round(performance.now() - started);
    await sleep(300);
    const m1 = procMetrics(health.pid);
    const t1 = performance.now();
    await sleep(3000);
    const m2 = procMetrics(health.pid);
    out.rss_mb = +(m2.ws / 1048576).toFixed(1);
    out.private_mb = +(m2.priv / 1048576).toFixed(1);
    out.idle_cpu_pct_one_core = process.platform === "win32" ? +(((m2.cpu - m1.cpu) * 1000) / (performance.now() - t1)).toFixed(2) : null;

    const tokens = JSON.parse(fs.readFileSync(path.join(home, "tokens.json"), "utf8")).tokens;
    const token = Object.values(tokens)[0].token;
    const { Client, StreamableHTTPClientTransport } = await import(pathToFileURL(require.resolve("@modelcontextprotocol/client")));
    const client = new Client({ name: "bus-dx-bench", version: "0.1.0" });
    await client.connect(new StreamableHTTPClientTransport(`http://127.0.0.1:${port}/mcp`, { requestInit: { headers: { Authorization: `Bearer ${token}` } } }));
    const t = performance.now();
    const tools = await client.listTools();
    out.tools_list_ms = +(performance.now() - t).toFixed(1);
    out.tools_list_bytes = Buffer.byteLength(JSON.stringify(tools));
    const s1t = performance.now();
    const s1 = await client.callTool({ name: "bus_status", arguments: { workspace_root: ws } });
    out.bus_status_first_ms = +(performance.now() - s1t).toFixed(1);
    out.bus_status_first_bytes = Buffer.byteLength(JSON.stringify(s1));
    const s2t = performance.now();
    const s2 = await client.callTool({ name: "bus_status", arguments: { workspace_root: ws } });
    out.bus_status_second_ms = +(performance.now() - s2t).toFixed(1);
    out.bus_status_second_bytes = Buffer.byteLength(JSON.stringify(s2));
    await client.close();
    if (process.argv.includes("--check")) {
      const limits = [
        ["startup_ms", 1000, "ms"],
        ["rss_mb", 100, "MB"],
        ["bus_status_first_bytes", 8192, "B"],
        ["bus_status_second_bytes", 1024, "B"],
      ];
      const exceeded = limits.filter(([key, max]) => Number(out[key]) > Number(max));
      if (exceeded.length) throw new Error(`体验预算超限：${exceeded.map(([key, max, unit]) => `${key}=${out[key]}${unit} > ${max}${unit}`).join("；")}`);
    }
    console.log(JSON.stringify(out, null, 2));
  } finally {
    try { runBus(["down"]); } catch {}
    child?.kill();
    fs.rmSync(home, { recursive: true, force: true });
    fs.rmSync(ws, { recursive: true, force: true });
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
