// acc-70 — DX-10：dist 构建产物、包内默认入口与体验基准。
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync, type ExecFileSyncException } from "node:child_process";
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
  // 独立 http 入口已移除（2026-12-13）：全仓无加载方——bus up 动态 import 的 http 逻辑早已
  // bundle 进 bus.mjs，独立产物是 336KB 死重量。此锚防复活。
  assert.ok(!fs.existsSync(path.join(distDir, "http.mjs")), "独立 http 入口不得复活（无加载方）");
  assert.ok(fs.existsSync(path.join(distDir, "shim.mjs")));
  assert.ok(fs.existsSync(path.join(distDir, "templates", "skill-body.md")));
  assert.ok(fs.existsSync(path.join(distDir, "templates", "skill-brief.md")));
  const map = JSON.parse(fs.readFileSync(path.join(distDir, "bus.mjs.map"), "utf8"));
  assert.equal(map.sourcesContent, undefined, "source map 不得内嵌源码，避免导出泄露扫描误报");
  // 产物不带源码注释（2026-12-13）：bundle 走 minifyWhitespace，原样拷贝的 shim/插件副本走
  // transform。行首 `//` 即注释残留（`//# sourceMappingURL=` 是 esbuild 自产，豁免）。
  for (const rel of ["shim.mjs", "plugins/dsh-agent-bus-bridge/src/index.js", "plugins/dsh-agent-bus-panel/src/client.js"]) {
    const text = fs.readFileSync(path.join(distDir, ...rel.split("/")), "utf8");
    assert.ok(!/^\/\/(?!#)/m.test(text), `dist/${rel} 不应带源码注释`);
  }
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
    // 发布包卫生（2026-12-13）：map 不进包（包内无 src/，sources 指向断链）；bin/bus.ts 不进包
    // （启动器 dist 优先且包内无 tsx，源码入口是死重量）。
    const packed = (info.files as { path: string }[]).map((f) => f.path);
    assert.ok(!packed.some((p) => p.endsWith(".map")), `发布包不应带 sourcemap：${packed.filter((p) => p.endsWith(".map")).join(", ")}`);
    assert.ok(!packed.includes("bin/bus.ts"), "发布包不应带 bin/bus.ts（dist 优先，源码入口是死重量）");
    // 零内部任务单号：esbuild 非 minify 模式把源码注释原样带进 dist，维护期的「t-0NNN」注记
    // 曾随包发给所有用户（0.3.4 实测 282 处）。运行时文案里的同类注记同受此门——\u 转义先解码。
    const internalId = /\bt-0\d{3}\b/;
    const decode = (s: string): string => s.replace(/\\u([0-9a-fA-F]{4})/g, (_, h: string) => String.fromCharCode(parseInt(h, 16)));
    const leaked: string[] = [];
    for (const p of packed) {
      if (!/\.(mjs|js|ts|json|md|yml)$/.test(p)) continue;
      const hit = decode(fs.readFileSync(path.join(serverDir, p), "utf8")).match(internalId);
      if (hit !== null) leaked.push(`${p}（${hit[0]}）`);
    }
    assert.deepEqual(leaked, [], `发布包不得带内部任务单号：\n  ${leaked.join("\n  ")}`);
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

/** 临时 outDir 上跑构建（不动 server/dist——生产总线所在树）。 */
function buildTo(out: string, env: Node.ProcessEnv = {}): void {
  execFileSync(process.execPath, [buildScript, "--out", out], { cwd: serverDir, stdio: "pipe", env: { ...process.env, ...env } });
}

test("acc-70⑤ 构建锁：属主已死的锁自动接管；活锁只等不抢", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "bus-acc70-lock-"));
  try {
    const out = path.join(tmp, "dist");
    const lock = `${out}.build-lock`;
    const owner = path.join(lock, "owner.pid");
    // 属主已死（奇数 pid 在 Windows 上不存在——pid 恒为 4 的倍数）：接管后正常构建，收尾清锁。
    fs.mkdirSync(lock);
    fs.writeFileSync(owner, `${0x7fffffff}\n`);
    buildTo(out);
    assert.ok(fs.existsSync(path.join(out, "bus.mjs")), "接管陈旧锁后应正常产出");
    assert.equal(fs.existsSync(lock), false, "构建收尾清掉自己持有的锁");
    // 旧版无属主文件的锁：建立超过 5s 即视为无主。
    fs.mkdirSync(lock);
    const past = new Date(Date.now() - 60_000);
    fs.utimesSync(lock, past, past);
    buildTo(out);
    assert.equal(fs.existsSync(lock), false, "无属主的陈旧锁应被接管并清理");
    // 活锁（属主＝本测试进程）：只等不抢——等满报错指路，产物与锁都原样。
    fs.mkdirSync(lock);
    fs.writeFileSync(owner, `${process.pid}\n`);
    const before = fs.statSync(out).mtimeMs;
    let caught: ExecFileSyncException | undefined;
    try {
      buildTo(out, { BUS_BUILD_LOCK_WAIT_MS: "300" });
    } catch (e) {
      caught = e as ExecFileSyncException;
    }
    assert.ok(caught !== undefined, "活锁在场时不得开跑");
    assert.match(String(caught?.stderr), new RegExp(`构建锁等待超时[\\s\\S]*持有者 pid ${process.pid}`));
    assert.equal(fs.readFileSync(owner, "utf8").trim(), String(process.pid), "活锁不得被抢");
    assert.equal(fs.statSync(out).mtimeMs, before, "等锁期间不得动产物");
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("acc-70⑥ 换目录遇瞬时占用（EPERM）重试后成功，且不留临时目录", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "bus-acc70-rename-"));
  try {
    const out = path.join(tmp, "dist");
    buildTo(out);
    const marker = path.join(out, "from-first-build.txt");
    fs.writeFileSync(marker, "stale");
    // 紧挨着的上一次构建刚写出的目录被杀软／索引器扫着时，rename 报 EPERM——全矩阵并发实锚，
    // 真实占用无法稳定复现，用注入点模拟「第一次换目录失败一次」。
    buildTo(out, { BUS_BUILD_FAULT: "rename:eperm-once" });
    assert.ok(fs.existsSync(path.join(out, "bus.mjs")), "瞬时占用重试后应正常产出");
    assert.equal(fs.existsSync(marker), false, "旧产物应随换目录被替换");
    const leftovers = fs.readdirSync(tmp).filter((n) => /\.(?:bak|tmp|stale)-\d+$/.test(n) || n.endsWith(".build-lock"));
    assert.deepEqual(leftovers, [], `构建后不得留临时目录或锁：${leftovers.join(", ")}`);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 3, retryDelay: 120 });
  }
});
