// codefingerprint.ts — 总线源码指纹（B1 / S1）
//
// 问题（2026-11-16 真实事故）：总线守护进程是独立长命进程，不随 IDE 重启。
// 跑着旧代码时 /healthz 只回 version:"0.1.0"（该常量自 11-13 起未变），
// 于是「shim 已是新代码（10 工具）＋上游仍是旧代码（7 工具）」这种错配
// 只能靠人去查进程启动时间才能发现——错误表现为 `Tool bus_seats not found`，
// 指向完全错误的方向（看起来像工具没注册，实际是上游没重启）。
//
// 解法：给源码算一个**内容摘要**，/healthz 回它，shim 连上后与自身比对，
// 不一致即明确报「上游是旧代码，请 bus restart」，不再让调用莫名失败。
//
// 为什么不用 git：生产环境未必有 git，安装包/导出快照也不一定携带版本历史。
// 为什么用**内容哈希**（2026-11-25 御批改；原为 mtime+size）：
//   旧口径把「内容不变、mtime 变」一律判成「上游是旧码」——变异还原、git checkout、
//   编辑器重存、格式化零变更写、touch 全部误报。而**审查者做变异证红是纪律要求**，
//   其标准收尾（还原）正好是旧口径的假红触发源：两套纪律结构性冲突（t-0230 §八、
//   t-0234 御裁）。内容哈希下这些操作一律稳定，只有真改内容才变。
//   代价实测：src+bin 全量内容哈希约 **2.8 ms**（mtime 版 0.6 ms），远低于
//   healthz 热路径可接受阈值（50 ms）——故**不设 mtime 快路径**，直接全量内容哈希，
//   少一层状态、少一处漂移面。若将来源码体量涨到让此数超 50 ms，再按御裁口径补
//   「mtime+size 未变则用缓存 hash」快路径。
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";

export interface CodeFingerprints {
  src: string;
  bin: string;
  combined: string;
}

const bundled = path.basename(path.dirname(fileURLToPath(import.meta.url))) === "dist";

function defaultServerDir(): string {
  return path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
}

/** 递归收集 .ts/.mjs（目录条目按名排序后深入；rel 传相对路径前缀——排序与哈希键都用它） */
function collectCodeFiles(dir: string, relBase: string, out: Array<[string, string]>): void {
  const entries = fs
    .readdirSync(dir, { withFileTypes: true })
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  for (const e of entries) {
    const full = path.join(dir, e.name);
    const rel = relBase === "" ? e.name : `${relBase}/${e.name}`;
    if (e.isDirectory()) collectCodeFiles(full, rel, out);
    else if (e.name.endsWith(".ts") || e.name.endsWith(".mjs")) out.push([full, rel]);
  }
}

/**
 * 计算 server 源码指纹；serverDir 可注入，供隔离测试在临时副本上变异。
 * combined 保持历史 src+bin 口径，src/bin 分开供后续分级错配策略使用。
 *
 * 指纹域统一（12-09 晚 DSH 插件批）：bundled（发布态）进程报的 src_hash 曾经是
 * **dist 产物集**的 hash——与源码态 shim 现算的 src 集**结构性永不交汇**（bundle 字节≠
 * src 字节），叠加 shim「同一错配组合只报一次」，闸退化成「每个 shim 进程第一调必红、
 * 之后静默放行」＝左相每重开会话点卯第一调必红（「总线错误反复」真根因）。
 * 治本＝build.mjs 落盘 dist/build-info.json 烙「build 所依据的 src 指纹」，bundled 进程
 * 报烙值＝「进程跑的码对应的 src 状态」：同码必通、dist 陈旧（src 改了没 rebuild）必红。
 * 无烙值的旧 dist → fallback 现算 dist 面（旧行为；shim 侧双面兼容）。
 * `bundledOverride` 供隔离测试进入 bundled 分支（src 形态下模块级 bundled 恒 false）。
 */
export function codeFingerprints(
  serverDir = defaultServerDir(),
  bundledOverride?: boolean,
): CodeFingerprints {
  try {
    const srcHash = createHash("sha256");
    const binHash = createHash("sha256");
    const combinedHash = createHash("sha256");
    const isBundled =
      bundledOverride ?? (bundled && path.resolve(serverDir) === path.resolve(defaultServerDir()));
    let buildStampHash: string | null = null;
    let srcDir: string;
    if (isBundled) {
      try {
        const info = JSON.parse(fs.readFileSync(path.join(serverDir, "dist", "build-info.json"), "utf8")) as {
          src_hash?: unknown;
        };
        if (typeof info.src_hash === "string" && info.src_hash !== "") buildStampHash = info.src_hash;
      } catch {
        /* 旧 dist 无烙值 */
      }
      // 发布包只带 dist/（不含 src/）：烙值存在但 src 目录缺失时**绝不能**去读它——
      // readdirSync 抛 ENOENT 会落外层 catch 返回 unknown，shim 的比对面永远失配
      // （0.3.3 发布包「每个新会话首调必红」真因，2026-12-12 沙箱实锚）。
      // 无 src 可算 → 作废旧烙值，回退 dist 产物集（与 shim 的 dist 兼容面同域）。
      const srcDirExists = fs.existsSync(path.join(serverDir, "src"));
      if (!srcDirExists) buildStampHash = null;
      srcDir = buildStampHash !== null ? path.join(serverDir, "src") : path.join(serverDir, "dist");
    } else {
      srcDir = path.join(serverDir, "src");
    }
    for (const [dir, prefix, target] of [
      [srcDir, "", srcHash],
      [path.join(serverDir, "bin"), "bin/", binHash],
    ] as Array<[string, string, ReturnType<typeof createHash>]>) {
      const files: Array<[string, string]> = [];
      collectCodeFiles(dir, prefix, files);
      files.sort((a, b) => (a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0));
      for (const [full, rel] of files) {
        const content = fs.readFileSync(full);
        for (const h of [target, combinedHash]) {
          h.update(`${rel}\0`, "utf8");
          h.update(content);
          h.update("\0", "utf8");
        }
      }
    }
    return {
      src: buildStampHash ?? srcHash.digest("hex").slice(0, 12),
      bin: binHash.digest("hex").slice(0, 12),
      combined: combinedHash.digest("hex").slice(0, 12),
    };
  } catch {
    return { src: "unknown", bin: "unknown", combined: "unknown" };
  }
}

/** 历史 API：返回 combined 指纹；serverDir 可注入。 */
export function codeFingerprint(serverDir = defaultServerDir()): string {
  return codeFingerprints(serverDir).combined;
}
