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

test("acc-64① 包元数据：private 兜底＋bin 指向 mjs＋files 白名单", () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(serverDir, "package.json"), "utf8"));
  assert.equal(pkg.private, true);
  assert.equal(pkg.bin.bus, "bin/bus.mjs");
  for (const item of ["bin/", "src/", "templates/", "README.md", "dist/"]) {
    assert.ok(pkg.files.includes(item), `files 缺 ${item}`);
  }
});

test("acc-64② JS 启动器可直接运行 help", () => {
  const out = execFileSync(process.execPath, [path.join(serverDir, "bin", "bus.mjs"), "--help"], { encoding: "utf8" });
  assert.match(out, /agent-bus v0\.1\.0/);
  assert.match(out, /bus up/);
});

test("acc-64③ npm pack→install 后 bus.mjs 可运行（覆盖依赖 hoist）", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "bus-acc64-pack-"));
  try {
    execFileSync(process.execPath, [path.join(serverDir, "scripts", "build.mjs")], { cwd: serverDir, stdio: "ignore" });
    const raw = execFileSync(process.execPath, [resolveNpmCli(), "pack", "--json", "--ignore-scripts", "--pack-destination", tmp], { cwd: serverDir, encoding: "utf8" });
    const info = JSON.parse(raw);
    const files = info[0].files.map((f: { path: string }) => f.path);
    assert.ok(files.includes("bin/bus.mjs"));
    assert.ok(files.includes("README.md"));
    assert.ok(files.includes("src/store.ts"));
    assert.ok(!files.some((f: string) => f.startsWith("node_modules/")));
    const tarball = path.join(tmp, info[0].filename);
    const prefix = path.join(tmp, "prefix");
    execFileSync(process.execPath, [resolveNpmCli(), "install", "--prefix", prefix, tarball, "--no-audit", "--no-fund"], { stdio: "ignore" });
    const pkg = JSON.parse(fs.readFileSync(path.join(serverDir, "package.json"), "utf8"));
    const pkgDir = path.join(prefix, "node_modules", ...pkg.name.split("/"));
    const help = execFileSync(process.execPath, [path.join(pkgDir, "bin", "bus.mjs"), "--help"], { encoding: "utf8" });
    assert.match(help, /agent-bus v0\.1\.0/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("acc-64⑤ CI pack smoke 派生 scope tarball 与安装目录", () => {
  const raw = JSON.stringify([{ filename: "wenliang9527-agent-bus-0.1.0.tgz" }]);
  assert.equal(tarballNameFromPackJson(raw), "wenliang9527-agent-bus-0.1.0.tgz");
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
