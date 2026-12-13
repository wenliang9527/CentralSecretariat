// build.mjs — 将 CLI 打包为可直接运行的 ESM 产物（入口只有 bus；HTTP server 由 bus up 动态
// 载入并已 bundle 进 bus.mjs——独立 http 入口无任何加载方，属死产物，2026-12-13 移除）。
//
// 产物不带源码注释（2026-12-13 发布包卫生）：esbuild 非 minify 模式会把源码注释原样带进 dist，
// 维护期的内部注记（任务单号/批次号）随 npm 包发给所有用户。bundle 走 minifyWhitespace，原样
// 拷贝的 shim 与插件副本走 transform——都只去空白与注释，不改标识符（插件宿主侧不假设函数
// 签名文本）。acc-70③ 对 pack 清单全量扫描「零内部任务单号」守这条线。
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build, transform } from "esbuild";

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

// 陈旧孤儿清理（2026-12-13）：上一轮构建的 bak/tmp 若因 AV/索引器占用没删净，会以未跟踪身份
// 留在工作树（.gitignore 的 server/dist/ 规则罩不住 dist.bak-*），format:check 增量面即红。
// 持锁期间不可能有别的构建在跑，所以同前缀、异 pid 的 bak/tmp 必是孤儿——尽力删，失败不阻塞。
{
  const parent = path.dirname(outDir);
  const staleRe = new RegExp(
    `^${path.basename(outDir).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\.(?:bak|tmp)-(\\d+)$`,
  );
  for (const name of fs.readdirSync(parent)) {
    const m = staleRe.exec(name);
    if (m === null || Number(m[1]) === process.pid) continue;
    try {
      fs.rmSync(path.join(parent, name), { recursive: true, force: true, maxRetries: 3, retryDelay: 120 });
    } catch {
      /* 仍被占用：下轮再清 */
    }
  }
}

try {
  fs.rmSync(tmpDir, { recursive: true, force: true });
  fs.rmSync(backupDir, { recursive: true, force: true });
  fs.mkdirSync(tmpDir, { recursive: true });

  await build({
    entryPoints: { bus: path.join(serverDir, "bin", "bus.ts") },
    outdir: tmpDir,
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node22",
    packages: "external",
    sourcemap: true,
    sourcesContent: false,
    // 剥源码注释（见头注）。sourcemap 仍生成供本机 dist 形态排障，但不进发布包
    // （package.json files 排除 *.map：包内无 src/，sources 指向断链，带出去只会占体积）。
    minifyWhitespace: true,
    legalComments: "none",
    outExtension: { ".js": ".mjs" },
    logLevel: "info",
  });

  fs.cpSync(path.join(serverDir, "templates"), path.join(tmpDir, "templates"), { recursive: true });
  // shim 与插件是纯 JS，不 bundle（shim 零依赖直启；插件由宿主按路径加载）——只做去注释。
  // 不设 target：保持原语法，既不降级也不升级。
  const strip = async (from, to) => {
    const out = await transform(fs.readFileSync(from, "utf8"), {
      loader: "js",
      format: "esm",
      minifyWhitespace: true,
      legalComments: "none",
    });
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.writeFileSync(to, out.code);
  };
  await strip(path.join(serverDir, "src", "shim.mjs"), path.join(tmpDir, "shim.mjs"));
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
  // 插件副本：.js 去注释，其余文件原样拷。
  const jobs = [];
  const copyPluginTree = (from, to) => {
    fs.mkdirSync(to, { recursive: true });
    for (const e of fs.readdirSync(from, { withFileTypes: true })) {
      const fromFile = path.join(from, e.name);
      const toFile = path.join(to, e.name);
      if (e.isDirectory()) copyPluginTree(fromFile, toFile);
      else if (e.name.endsWith(".js")) jobs.push(strip(fromFile, toFile));
      else fs.copyFileSync(fromFile, toFile);
    }
  };
  for (const name of ["dsh-agent-bus-bridge", "dsh-agent-bus-panel"]) {
    const pluginSrc = path.join(serverDir, "..", "plugins", name);
    const pluginDest = path.join(tmpDir, "plugins", name);
    fs.mkdirSync(pluginDest, { recursive: true });
    for (const file of ["package.json", "cordis.patch.yml", "dsh-plugin.naming.json", "LICENSE"]) {
      const from = path.join(pluginSrc, file);
      if (fs.existsSync(from)) fs.copyFileSync(from, path.join(pluginDest, file));
    }
    copyPluginTree(path.join(pluginSrc, "src"), path.join(pluginDest, "src"));
  }
  await Promise.all(jobs);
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
