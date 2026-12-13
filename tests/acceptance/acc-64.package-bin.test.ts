// acc-64 — DX-02：npm bin 启动器、包元数据与 src/bin 指纹分级。
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { codeFingerprints } from "../../server/src/codefingerprint.js";
import { resolveNpmCli } from "../../tools/lib/npm-cli.mjs";
import { installedPackageDir, tarballNameFromPackJson } from "../../tools/ci-pack-smoke.mjs";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const serverDir = path.join(repoRoot, "server");
// 版本锚读单真源（server/package.json）——bump 自动跟随，不再死咬字面量（0.3.0 bump 漏锚课）
const PKG_VERSION = JSON.parse(fs.readFileSync(path.join(serverDir, "package.json"), "utf8")).version as string;

test("acc-64① 包元数据：private 兜底＋bin 指向 mjs＋files 白名单", () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(serverDir, "package.json"), "utf8"));
  assert.equal(pkg.private, true);
  assert.equal(pkg.bin.bus, "bin/bus.mjs");
  // bin/ 由整目录收窄为逐件列举（2026-12-13）：整目录会把 bin/bus.ts 源码入口带进发布包——
  // 启动器 dist 优先且包内无 tsx，它是死重量。四个启动器逐个在场＝比整目录更严。
  for (const item of ["bin/bus.mjs", "bin/launch.mjs", "bin/setup.mjs", "bin/shim-launcher.mjs", "templates/", "README.md", "dist/"]) {
    assert.ok(pkg.files.includes(item), `files 缺 ${item}`);
  }
  assert.ok(!pkg.files.includes("bin/"), "bin/ 不得整目录进包（会带出 bus.ts）");
  assert.ok(!pkg.files.includes("src/"), "发布包不应携带完整 src/");
  assert.ok(!pkg.dependencies?.tsx, "tsx 不应是运行时依赖");
  assert.ok(!pkg.dependencies?.esbuild, "esbuild 不应是运行时依赖");
});

test("acc-64② JS 启动器可直接运行 help", () => {
  const out = execFileSync(process.execPath, [path.join(serverDir, "bin", "bus.mjs"), "--help"], { encoding: "utf8" });
  assert.match(out, new RegExp(`agent-bus v${PKG_VERSION}`));
  assert.match(out, /bus up/);
});

test("acc-64③ npm pack→install 后 bus.mjs 可运行（覆盖依赖 hoist）", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "bus-acc64-pack-"));
  try {
    // stderr 留管道：构建失败时报错里带得出原因（此前整路 ignore，只见 exit 1——12-13 全矩阵
    // 并发实锚：build 秒退而查不到是哪一步）。
    execFileSync(process.execPath, [path.join(serverDir, "scripts", "build.mjs")], { cwd: serverDir, stdio: ["ignore", "ignore", "pipe"] });
    const raw = execFileSync(process.execPath, [resolveNpmCli(), "pack", "--json", "--ignore-scripts", "--pack-destination", tmp], { cwd: serverDir, encoding: "utf8" });
    const info = JSON.parse(raw);
    const files = info[0].files.map((f: { path: string }) => f.path);
    assert.ok(files.includes("bin/bus.mjs"));
    assert.ok(files.includes("bin/shim-launcher.mjs"));
    assert.ok(files.includes("README.md"));
    assert.ok(files.includes("dist/shim.mjs"));
    assert.ok(!files.includes("src/store.ts"), "发布包不应携带源码树");
    assert.ok(!files.some((f: string) => f.startsWith("node_modules/")));
    const tarball = path.join(tmp, info[0].filename);
    const prefix = path.join(tmp, "prefix");
    execFileSync(process.execPath, [resolveNpmCli(), "install", "--prefix", prefix, tarball, "--no-audit", "--no-fund"], { stdio: "ignore" });
    const pkg = JSON.parse(fs.readFileSync(path.join(serverDir, "package.json"), "utf8"));
    const pkgDir = path.join(prefix, "node_modules", ...pkg.name.split("/"));
    for (const dep of ["tsx", "esbuild", "@esbuild"]) {
      assert.equal(fs.existsSync(path.join(prefix, "node_modules", dep)), false, `生产安装不应包含 ${dep}`);
      assert.equal(fs.existsSync(path.join(pkgDir, "node_modules", dep)), false, `包内不应包含 ${dep}`);
    }
    const dirSize = (dir: string): number => fs.readdirSync(dir, { withFileTypes: true }).reduce((sum, ent) => {
      const p = path.join(dir, ent.name);
      return sum + (ent.isDirectory() ? dirSize(p) : fs.statSync(p).size);
    }, 0);
    const mb = dirSize(path.join(prefix, "node_modules")) / (1024 * 1024);
    // 阈值 28（2026-12-09 26→28）：lock 更新后生产树自然增长 26.3MB——26 太贴反复破；28 留 1.7MB 余量。
    assert.ok(mb < 28, `生产安装体积应 <28MB（实得 ${mb.toFixed(1)}MB——报错必带实测值，无数字的断言无法归因）`);
    const help = execFileSync(process.execPath, [path.join(pkgDir, "bin", "bus.mjs"), "--help"], { encoding: "utf8" });
    assert.match(help, new RegExp(`agent-bus v${PKG_VERSION}`));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("acc-64⑤ CI pack smoke 派生 scope tarball 与安装目录", () => {
  const raw = JSON.stringify([{ filename: "wenliang9527-agent-bus-0.2.3.tgz" }]);
  assert.equal(tarballNameFromPackJson(raw), "wenliang9527-agent-bus-0.2.3.tgz");
  assert.equal(installedPackageDir("C:/tmp/prefix", "@wenliang9527/agent-bus"), path.join("C:/tmp/prefix", "node_modules", "@wenliang9527", "agent-bus"));
});

test("acc-64④ 只改 bin 启动器：src 不变、bin 变、combined 变", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "bus-acc64-"));
  try {
    fs.cpSync(path.join(serverDir, "src"), path.join(tmp, "src"), { recursive: true });
    fs.cpSync(path.join(serverDir, "bin"), path.join(tmp, "bin"), { recursive: true });
    const before = codeFingerprints(tmp);
    fs.appendFileSync(path.join(tmp, "bin", "bus.mjs"), "\n// bin-only change\n");
    const after = codeFingerprints(tmp);
    assert.equal(after.src, before.src);
    assert.notEqual(after.bin, before.bin);
    assert.notEqual(after.combined, before.combined);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
