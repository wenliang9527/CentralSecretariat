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
const lockOwner = path.join(lockDir, "owner.pid");
const tmpDir = `${outDir}.tmp-${process.pid}`;
const backupDir = `${outDir}.bak-${process.pid}`;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** Windows 瞬时占用的错误码：文件正被别的进程打开、目录正被删除时，rename／mkdir 会报这几个码。
 *  典型来源＝杀软与索引器扫刚写出的产物、并发启动的 shim 正在读 dist；等一下再试即过。 */
const TRANSIENT = new Set(["EPERM", "EBUSY", "EACCES", "ENOTEMPTY"]);
// 故障注入（只给测试用，env BUS_BUILD_FAULT=rename:eperm-once）：本进程第一次换目录报一次 EPERM。
const injectRenameFault = process.env.BUS_BUILD_FAULT === "rename:eperm-once";
let renameFaultUsed = false;
const renameWithRetry = async (from, to) => {
  for (let i = 0; ; i++) {
    try {
      if (injectRenameFault && !renameFaultUsed) {
        renameFaultUsed = true;
        throw Object.assign(new Error(`注入的瞬时占用：rename ${from} → ${to}`), { code: "EPERM" });
      }
      fs.renameSync(from, to);
      return;
    } catch (e) {
      if (!TRANSIENT.has(e.code) || i >= 40) throw e;
      await sleep(50);
    }
  }
};

// 构建锁：同 outDir 的构建串行（矩阵里 acc-64③ 与 acc-70 各起一份 build 是常态）。
// 属主 pid 落盘——持有者异常退出（kill／断电）时 finally 不执行、锁留在盘上，后来者见属主已死
// 即接管，不必人工删锁（2026-12-13 之前锁无属主，一留就是之后每次构建都败）。
// 等待上限默认 30s；BUS_BUILD_LOCK_WAIT_MS 只给测试用。
const lockWaitMs =
  Number(process.env.BUS_BUILD_LOCK_WAIT_MS) > 0 ? Number(process.env.BUS_BUILD_LOCK_WAIT_MS) : 30_000;
const readLockOwner = () => {
  try {
    const pid = Number(fs.readFileSync(lockOwner, "utf8").trim());
    return Number.isInteger(pid) && pid > 0 ? pid : undefined;
  } catch {
    return undefined;
  }
};
const isAlive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code !== "ESRCH"; // EPERM＝进程存在但无权发信号
  }
};
/** 锁是否已无人持有。无属主文件时按锁目录的建立时间给 5s 宽限——可能是持有者刚建锁还没写。 */
const lockAbandoned = () => {
  const pid = readLockOwner();
  if (pid !== undefined) return pid !== process.pid && !isAlive(pid);
  try {
    return Date.now() - fs.statSync(lockDir).mtimeMs > 5_000;
  } catch {
    return false;
  }
};
// 先 rename 再删：rename 只对一个等待者成功，两个等待者同时判死也不会互删对方刚建的新锁。
const takeOverLock = () => {
  const stale = `${lockDir}.stale-${process.pid}`;
  try {
    fs.renameSync(lockDir, stale);
  } catch {
    return;
  }
  try {
    fs.rmSync(stale, { recursive: true, force: true, maxRetries: 3, retryDelay: 120 });
  } catch {
    /* 只占盘不成害 */
  }
};

const lockDeadline = Date.now() + lockWaitMs;
for (;;) {
  let created = false;
  try {
    fs.mkdirSync(lockDir);
    created = true;
    fs.writeFileSync(lockOwner, `${process.pid}\n`);
    break;
  } catch (e) {
    // 锁已建但属主没写上：不带属主离场（其余等待者按 5s 宽限接管）。
    if (created) throw e;
    // EEXIST＝锁被占；瞬时码＝上一个持有者正在删锁。其余直接抛。
    if (e.code !== "EEXIST" && !TRANSIENT.has(e.code)) throw e;
    if (lockAbandoned()) takeOverLock();
    if (Date.now() >= lockDeadline) {
      const holder = readLockOwner();
      throw new Error(
        `构建锁等待超时（${lockWaitMs}ms）：${lockDir} 仍被占用` +
          (holder === undefined ? "（无属主记录）" : `（持有者 pid ${holder}）`) +
          "；确认没有构建在跑后删掉该目录再试",
      );
    }
    await sleep(20);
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
  // 换目录带瞬时错误重试：紧挨着的上一次构建刚写出的 dist 可能还在被杀软／索引器扫描，
  // 此刻 rename 报 EPERM——等一下即过，不该让构建失败（全矩阵并发时实锚）。
  if (fs.existsSync(outDir)) await renameWithRetry(outDir, backupDir);
  try {
    await renameWithRetry(tmpDir, outDir);
  } catch (e) {
    if (fs.existsSync(backupDir)) await renameWithRetry(backupDir, outDir).catch(() => {});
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
  // 只清自己的锁：属主不是自己＝已被后来者接管，不动它。删不掉也不阻塞构建——空锁目录的
  // 属主已退出，后来者会按「属主已死」接管。
  if (readLockOwner() === process.pid) {
    try {
      fs.rmSync(lockDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 120 });
    } catch {
      /* 后来者接管 */
    }
  }
  try {
    fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 120 });
  } catch {
    /* 孤儿 tmp 由下一次构建持锁后清理（见上） */
  }
}
