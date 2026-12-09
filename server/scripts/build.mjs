// build.mjs — 将 CLI 与 HTTP 服务打包为可直接运行的 ESM 产物。
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const serverDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const outIdx = args.indexOf("--out");
const outDir = path.resolve(
  outIdx >= 0 && args[outIdx + 1] ? args[outIdx + 1] : path.join(serverDir, "dist"),
);
const lockDir = `${outDir}.build-lock`;
const tmpDir = `${outDir}.tmp-${process.pid}`;
const backupDir = `${outDir}.bak-${process.pid}`;

for (let i = 0; ; i++) {
  try {
    fs.mkdirSync(lockDir);
    break;
  } catch (e) {
    if (e.code !== "EEXIST" || i >= 100) throw e;
    await new Promise((r) => setTimeout(r, 20));
  }
}

try {
  fs.rmSync(tmpDir, { recursive: true, force: true });
  fs.rmSync(backupDir, { recursive: true, force: true });
  fs.mkdirSync(tmpDir, { recursive: true });

  await build({
    entryPoints: {
      bus: path.join(serverDir, "bin", "bus.ts"),
      http: path.join(serverDir, "src", "http.ts"),
    },
    outdir: tmpDir,
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node22",
    packages: "external",
    sourcemap: true,
    sourcesContent: false,
    outExtension: { ".js": ".mjs" },
    logLevel: "info",
  });

  fs.cpSync(path.join(serverDir, "templates"), path.join(tmpDir, "templates"), { recursive: true });
  fs.copyFileSync(path.join(serverDir, "src", "shim.mjs"), path.join(tmpDir, "shim.mjs"));
  for (const name of ["dsh-agent-bus-bridge", "dsh-agent-bus-panel"]) {
    const src = path.join(serverDir, "..", "plugins", name);
    const dest = path.join(tmpDir, "plugins", name);
    fs.mkdirSync(dest, { recursive: true });
    for (const file of ["package.json", "cordis.patch.yml", "dsh-plugin.naming.json", "LICENSE"]) {
      const from = path.join(src, file);
      if (fs.existsSync(from)) fs.copyFileSync(from, path.join(dest, file));
    }
    fs.cpSync(path.join(src, "src"), path.join(dest, "src"), { recursive: true });
  }
  if (fs.existsSync(outDir)) fs.renameSync(outDir, backupDir);
  try {
    fs.renameSync(tmpDir, outDir);
  } catch (e) {
    if (fs.existsSync(backupDir)) fs.renameSync(backupDir, outDir);
    throw e;
  }
  // t-0471 登记面：backupDir 清理用 force＋重试——Windows 下 dist.bak-<pid> 常被 AV/索引器
  // 短暂锁死（EPERM rename/rm），一失败就留下孤儿 bak 目录（acc-70④ 首跑实锚：孤儿残留后
  // 下一轮 rename 再撞）。force rm 失败也不炸主流程——孤儿只占盘不成害，下轮 build 重建。
  try {
    fs.rmSync(backupDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 120 });
  } catch {
    /* 孤儿 bak 非阻断面（dist 已就位），留待下轮 */
  }
  console.log(`build ok → ${outDir}`);
} finally {
  fs.rmSync(lockDir, { recursive: true, force: true });
  fs.rmSync(tmpDir, { recursive: true, force: true });
}
