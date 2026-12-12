// ci-pack-smoke.mjs — 跨平台 pack→install→help→shim 首调；包名、tarball 与安装目录均从真源派生。
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { resolveNpmCli } from "./lib/npm-cli.mjs";

export function tarballNameFromPackJson(raw) {
  const filename = JSON.parse(raw)?.[0]?.filename;
  if (typeof filename !== "string" || !filename.endsWith(".tgz")) throw new Error("npm pack --json 未返回 tarball 文件名");
  return filename;
}

export function installedPackageDir(prefix, packageName) {
  const parts = String(packageName).split("/");
  if (!packageName || parts.some((p) => !p || p === "." || p === "..") || packageName.includes("\\")) {
    throw new Error(`非法包名：${packageName}`);
  }
  return path.join(prefix, "node_modules", ...parts);
}

function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.once("error", reject);
    s.listen(0, "127.0.0.1", () => {
      const addr = s.address();
      if (addr === null || typeof addr === "string") {
        reject(new Error("无法获取空闲端口"));
        return;
      }
      const port = addr.port;
      s.close((e) => (e ? reject(e) : resolve(port)));
    });
  });
}

/**
 * 发布包 shim 首调冒烟（12-12 P0）：发布包只带 dist/（无 src/），旧指纹实现读缺失目录抛异常
 * → src_hash=unknown → shim 每个新会话首调必红。旧冒烟只跑 --help，七 job 全绿也漏网。
 * 判据：冷启动态允许重试，**指纹失配一次都不许出现**；最终首调成功且 healthz 指纹非 unknown。
 */
async function shimFirstCallSmoke(packageDir, tempDir) {
  const req = createRequire(path.join(packageDir, "package.json"));
  const { Client } = req("@modelcontextprotocol/client");
  const { StdioClientTransport } = req("@modelcontextprotocol/client/stdio");
  const shimHome = path.join(tempDir, "shim-home");
  const ws = path.join(tempDir, "shim-ws");
  fs.mkdirSync(shimHome, { recursive: true });
  fs.mkdirSync(ws, { recursive: true });
  const port = await freePort();
  fs.writeFileSync(path.join(shimHome, "config.json"), JSON.stringify({ port }), "utf8");
  const env = { ...process.env, AGENT_BUS_HOME: shimHome };
  const client = new Client({ name: "ci-pack-shim", version: "0.1.0" });
  const textOf = (r) => (r.content ?? []).map((c) => c.text ?? "").join("\n");
  try {
    await client.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: [path.join(packageDir, "dist", "shim.mjs"), "--agent", "bus-cursor"],
        env,
        stderr: "pipe",
      }),
    );
    const callOnce = async () =>
      await client.callTool({ name: "bus_status", arguments: { workspace_root: ws.replaceAll("\\", "/") } });
    let last = await callOnce();
    for (let i = 0; i < 3 && last.isError; i++) {
      if (/指纹不一致|不是同一份/.test(textOf(last))) {
        throw new Error(`发布包 shim 首调报指纹失配（P0 回归）：${textOf(last).slice(0, 400)}`);
      }
      if (!/启动中|未运行/.test(textOf(last))) {
        throw new Error(`发布包 shim 首调失败：${textOf(last).slice(0, 400)}`);
      }
      await new Promise((r) => setTimeout(r, 500));
      last = await callOnce();
    }
    if (last.isError) throw new Error(`发布包 shim 首调未成功：${textOf(last).slice(0, 400)}`);
    const health = await fetch(`http://127.0.0.1:${port}/healthz`).then((r) => r.json());
    if (health?.status !== "ready") throw new Error(`shim 拉起后 healthz 未就绪：${JSON.stringify(health)}`);
    for (const key of ["code_hash", "src_hash", "bin_hash"]) {
      if (health[key] === "unknown") throw new Error(`发布包形态 ${key}=unknown（旧实现的缺失 src/ 病）：${JSON.stringify(health)}`);
    }
    return { first_call: "ok", src_hash: health.src_hash };
  } finally {
    await client.close().catch(() => {});
    try {
      execFileSync(process.execPath, [path.join(packageDir, "bin", "bus.mjs"), "down"], { env, stdio: "ignore" });
    } catch {
      /* 已停 */
    }
  }
}

export async function runPackSmoke({ serverDir, tempDir }) {
  fs.mkdirSync(tempDir, { recursive: true });
  execFileSync(process.execPath, [path.join(serverDir, "scripts", "build.mjs")], { cwd: serverDir, stdio: "ignore" });
  const raw = execFileSync(process.execPath, [resolveNpmCli(), "pack", "--json", "--ignore-scripts", "--pack-destination", tempDir], {
    cwd: serverDir,
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
  });
  const filename = tarballNameFromPackJson(raw);
  const pkg = JSON.parse(fs.readFileSync(path.join(serverDir, "package.json"), "utf8"));
  const prefix = path.join(tempDir, "bus-pack-test");
  execFileSync(process.execPath, [resolveNpmCli(), "install", "--prefix", prefix, path.join(tempDir, filename), "--no-audit", "--no-fund"], { stdio: "ignore" });
  const packageDir = installedPackageDir(prefix, pkg.name);
  const help = execFileSync(process.execPath, [path.join(packageDir, "bin", "bus.mjs"), "--help"], { encoding: "utf8" });
  if (!help.includes("agent-bus v") || !help.includes("bus setup")) throw new Error("安装后 bus --help 输出不完整");
  const shim = await shimFirstCallSmoke(packageDir, tempDir);
  return { filename, package_dir: packageDir, help_bytes: Buffer.byteLength(help), shim };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const root = path.resolve(import.meta.dirname, "..");
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "bus-ci-pack-"));
  try {
    console.log(JSON.stringify(await runPackSmoke({ serverDir: path.join(root, "server"), tempDir: temp }), null, 2));
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
}
