// acc-70 — DX-10：dist 构建产物、包内默认入口与体验基准。
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import net from "node:net";
import { codeFingerprints } from "../../server/src/codefingerprint.js";
import { resolveNpmCli } from "../../tools/lib/npm-cli.mjs";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const serverDir = path.join(repoRoot, "server");
// 版本锚读单真源（server/package.json）——bump 自动跟随（0.3.0 bump 漏锚课，acc-64 同批）
const PKG_VERSION = JSON.parse(fs.readFileSync(path.join(serverDir, "package.json"), "utf8")).version as string;
const buildScript = path.join(serverDir, "scripts", "build.mjs");
const distDir = path.join(serverDir, "dist");

function build() {
  execFileSync(process.execPath, [buildScript], { cwd: serverDir, stdio: "pipe" });
}

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.once("error", reject);
    s.listen(0, "127.0.0.1", () => {
      const addr = s.address();
      if (addr === null || typeof addr === "string") { reject(new Error("无空闲端口")); return; }
      s.close((e) => e ? reject(e) : resolve(addr.port));
    });
  });
}

test("acc-70① 构建元数据：build script＋esbuild＋dist 文件白名单", () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(serverDir, "package.json"), "utf8"));
  assert.equal(pkg.scripts.build, "node scripts/build.mjs");
  assert.ok(pkg.devDependencies.esbuild, "esbuild 必须显式声明");
  assert.ok(pkg.files.includes("dist/"));
});

test("acc-70② 构建产物可运行且模板随行；dist 不进入源码指纹", () => {
  const before = codeFingerprints(serverDir);
  build();
  assert.ok(fs.existsSync(path.join(distDir, "bus.mjs")));
  assert.ok(fs.existsSync(path.join(distDir, "http.mjs")));
  assert.ok(fs.existsSync(path.join(distDir, "shim.mjs")));
  assert.ok(fs.existsSync(path.join(distDir, "templates", "skill-body.md")));
  assert.ok(fs.existsSync(path.join(distDir, "templates", "skill-brief.md")));
  const map = JSON.parse(fs.readFileSync(path.join(distDir, "bus.mjs.map"), "utf8"));
  assert.equal(map.sourcesContent, undefined, "source map 不得内嵌源码，避免导出泄露扫描误报");
  const help = execFileSync(process.execPath, [path.join(distDir, "bus.mjs"), "--help"], { encoding: "utf8" });
  assert.match(help, new RegExp(`agent-bus v${PKG_VERSION}`));
  assert.match(help, /bus setup/);
  assert.deepEqual(codeFingerprints(serverDir), before, "dist 构建不得改变 src/bin 指纹");
});

test("acc-70③ pack→install 后默认走 dist，隐藏 tsx 仍可运行", async () => {
  build();
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "bus-acc70-pack-"));
  try {
    const raw = execFileSync(process.execPath, [resolveNpmCli(), "pack", "--json", "--ignore-scripts", "--pack-destination", tmp], { cwd: serverDir, encoding: "utf8" });
    const info = JSON.parse(raw)[0];
    assert.ok(info.files.some((f: { path: string }) => f.path === "dist/bus.mjs"));
    assert.ok(info.files.some((f: { path: string }) => f.path === "dist/shim.mjs"));
    assert.ok(!info.files.some((f: { path: string }) => f.path.startsWith("src/")));
    assert.ok(!info.files.some((f: { path: string }) => f.path.startsWith("dist/plugins/") && f.path.includes("/test/")), "发布包不应包含插件测试");
    assert.ok(!info.files.some((f: { path: string }) => f.path.endsWith("/_b.log")), "发布包不应包含运行日志");
    const prefix = path.join(tmp, "prefix");
    execFileSync(process.execPath, [resolveNpmCli(), "install", "--prefix", prefix, path.join(tmp, info.filename), "--no-audit", "--no-fund"], { stdio: "ignore" });
    const pkg = JSON.parse(fs.readFileSync(path.join(serverDir, "package.json"), "utf8"));
    const pkgDir = path.join(prefix, "node_modules", ...pkg.name.split("/"));
    for (const dep of ["tsx", "esbuild", "@esbuild"]) {
      assert.equal(fs.existsSync(path.join(prefix, "node_modules", dep)), false, `隐藏前不应安装 ${dep}`);
      assert.equal(fs.existsSync(path.join(pkgDir, "node_modules", dep)), false, `包内不应安装 ${dep}`);
    }
    const moved: string[] = [];
    for (const dir of [path.join(prefix, "node_modules", "tsx"), path.join(pkgDir, "node_modules", "tsx")]) {
      if (!fs.existsSync(dir)) continue;
      const off = `${dir}.acc70-off`;
      fs.renameSync(dir, off);
      moved.push([dir, off]);
    }
    try {
      const help = execFileSync(process.execPath, [path.join(pkgDir, "bin", "bus.mjs"), "--help"], { encoding: "utf8" });
      assert.match(help, new RegExp(`agent-bus v${PKG_VERSION}`));
      const workspace = path.join(tmp, "workspace");
      fs.mkdirSync(workspace, { recursive: true });
      // TX-01③（常政「随手修」2026-12-08，指针污染六犯根源）：setup 注册面必须隔离——
      // 不带 AGENT_BUS_HOME 时 busDirs／runtime 指针写全局 ~/.agent-bus/（指针指向
      // bus-acc70-pack-* 临时树＝打包冒烟覆写全局指针六犯；同卷 shim 段同款隔离先例）。
      const setupHome = path.join(tmp, "setup-home");
      fs.mkdirSync(setupHome, { recursive: true });
      execFileSync(process.execPath, [path.join(pkgDir, "bin", "bus.mjs"), "setup", "--ide", "cursor", "--workspace", workspace, "--yes", "--with-agents"], { stdio: "ignore", env: { ...process.env, AGENT_BUS_HOME: setupHome } });
      assert.ok(fs.existsSync(path.join(workspace, ".cursor", "mcp.json")));
      assert.ok(fs.existsSync(path.join(workspace, "AGENTS.md")));
      const config = JSON.parse(fs.readFileSync(path.join(workspace, ".cursor", "mcp.json"), "utf8"));
      assert.match(config.mcpServers["agent-bus"].args[0], /agent-bus-shim\.mjs$/);

      const shimHome = path.join(tmp, "shim-home");
      fs.mkdirSync(shimHome, { recursive: true });
      const shimPort = await freePort();
      fs.writeFileSync(path.join(shimHome, "config.json"), JSON.stringify({ port: shimPort }));
      const req = createRequire(path.join(serverDir, "package.json"));
      const { Client } = req("@modelcontextprotocol/client") as typeof import("@modelcontextprotocol/client");
      const { StdioClientTransport } = req("@modelcontextprotocol/client/stdio") as typeof import("@modelcontextprotocol/client/stdio");
      const env = { ...process.env, AGENT_BUS_HOME: shimHome };
      const client = new Client({ name: "acc70-dist-shim", version: "0.1.0" });
      try {
        await client.connect(new StdioClientTransport({ command: process.execPath, args: [path.join(pkgDir, "dist", "shim.mjs"), "--agent", "bus-cursor"], env, stderr: "pipe" }));
        // 12-12 P0 收紧：旧写法「循环重试到不报错」把指纹闸的首调失败当冷启动吞了。
        // 新判据：只允许冷启动态（启动中/未运行）重试；**指纹失配一次都不许出现**；
        // 最终首调必须成功——发布包（无 src/）形态的回归在此必红。
        const callOnce = async () =>
          (await client.callTool({ name: "bus_status", arguments: { workspace_root: workspace.replaceAll("\\", "/") } })) as {
            isError?: boolean;
            content?: { text?: string }[];
          };
        const textOf = (r: { content?: { text?: string }[] }) => (r.content ?? []).map((c) => c.text ?? "").join("\n");
        let last = await callOnce();
        for (let i = 0; i < 3 && last.isError; i++) {
          assert.ok(
            !/指纹不一致|不是同一份/.test(textOf(last)),
            `发布包首调不得报指纹失配（12-12 P0 回归）：${textOf(last).slice(0, 400)}`,
          );
          assert.match(textOf(last), /启动中|未运行/, "只允许冷启动态重试，其余错误原样红");
          await new Promise((r) => setTimeout(r, 500));
          last = await callOnce();
        }
        assert.notEqual(last.isError, true, "dist shim 在总线就绪后的首调必须成功（不得被指纹闸拦）");
        const health = (await fetch(`http://127.0.0.1:${shimPort}/healthz`).then((r) => r.json())) as {
          status?: string;
          src_hash?: string;
          code_hash?: string;
          bin_hash?: string;
        };
        assert.equal(health.status, "ready");
        assert.notEqual(health.src_hash, "unknown", "发布包形态的 src_hash 不得是 unknown（旧实现读缺失 src/ 抛异常）");
        assert.notEqual(health.code_hash, "unknown", "发布包形态的 code_hash 不得是 unknown");
      } finally {
        await client.close().catch(() => {});
        try { execFileSync(process.execPath, [path.join(pkgDir, "bin", "bus.mjs"), "down"], { env, stdio: "ignore" }); } catch {}
      }
    } finally {
      for (const [dir, off] of moved) fs.renameSync(off, dir);
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("acc-70④ bench --check 达到启动、内存与 token 预算", () => {
  build();
  const raw = execFileSync(process.execPath, [path.join(repoRoot, "tools", "bench-dx.mjs"), "--check"], { cwd: repoRoot, encoding: "utf8" });
  const out = JSON.parse(raw);
  assert.equal(out.mode, "dist");
  assert.ok(out.startup_ms <= 1000, `startup ${out.startup_ms}ms > 1000ms`);
  assert.ok(out.rss_mb <= 100, `rss ${out.rss_mb}MB > 100MB`);
  assert.ok(out.bus_status_first_bytes <= 8192, `first status ${out.bus_status_first_bytes}B > 8192B`);
  assert.ok(out.bus_status_second_bytes <= 1024, `second status ${out.bus_status_second_bytes}B > 1024B`);
});
