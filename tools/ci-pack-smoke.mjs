// ci-pack-smoke.mjs — 跨平台 pack→install→help；包名、tarball 与安装目录均从真源派生。
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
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

export function runPackSmoke({ serverDir, tempDir }) {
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
  return { filename, package_dir: packageDir, help_bytes: Buffer.byteLength(help) };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const root = path.resolve(import.meta.dirname, "..");
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "bus-ci-pack-"));
  try {
    console.log(JSON.stringify(runPackSmoke({ serverDir: path.join(root, "server"), tempDir: temp }), null, 2));
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
}
