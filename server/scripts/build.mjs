// build.mjs — 将 CLI 与 HTTP 服务打包为可直接运行的 ESM 产物。
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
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
  // build-info 烙值（12-09 晚 DSH 插件批）：写「build 所依据的 src 指纹」进产物——bundled 进程
  // /healthz 报它（codefingerprint.ts bundled 分支读），指纹域与源码态 shim 现算的 src 面统一：
  // 同码必通、dist 陈旧（src 改了没 rebuild）必红。曾经报 dist 产物集 hash＝与 shim 的 src 面
  // 结构性永不交汇（bundle 字节≠src 字节）＝「总线错误反复」真根因。
  // node>=22.6 原生 strip-types 直 import .ts（本仓 build 环境基线 node 24）。
  {
    const { codeFingerprints } = await import(
      pathToFileURL(path.join(serverDir, "src", "codefingerprint.ts")).href
    );
    fs.writeFileSync(
      path.join(tmpDir, "build-info.json"),
      JSON.stringify(
        { src_hash: codeFingerprints(serverDir).src, built_at: new Date().toISOString() },
        null,
        2,
      ) + "\n",
    );
  }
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
