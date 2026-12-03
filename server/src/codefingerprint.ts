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
// 为什么不用 git：本仓无 .git（工作区指令已载明），且生产环境未必有 git。
// 为什么用**内容哈希**（2026-11-25 御批改；原为 mtime+size）：
//   旧口径把「内容不变、mtime 变」一律判成「上游是旧码」——变异还原、git checkout、
//   编辑器重存、格式化零变更写、touch 全部误报。而**审查者做变异证红是纪律要求**，
//   其标准收尾（还原）正好是旧口径的假红触发源：两套纪律结构性冲突（t-0230 §八、
//   t-0234 御裁）。内容哈希下这些操作一律稳定，只有真改内容才变。
//   代价实测：src+bin 14 文件 419KB，全量算 **2.8 ms**（mtime 版 0.6 ms），远低于
//   healthz 热路径可接受阈值（50 ms）——故**不设 mtime 快路径**，直接全量内容哈希，
//   少一层状态、少一处漂移面。若将来源码体量涨到让此数超 50 ms，再按御裁口径补
//   「mtime+size 未变则用缓存 hash」快路径。
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";

/** 本模块所在目录（= server/src）；指纹覆盖它的 .ts/.mjs 直接成员 */
function srcDir(): string {
  return path.dirname(fileURLToPath(import.meta.url));
}

/** bin/ 亦入指纹（t-0056 §五.1：bin 改动原不被 code_hash 反映——错配保护对 bin 失效，正是 B1/S1 要防的场景换了目录） */
function binDir(): string {
  return path.join(srcDir(), "..", "bin");
}

/**
 * 计算 `server/src/**` ＋ `server/bin/**` 的源码指纹（内容哈希）。
 *
 * 口径（必须稳定，否则每次都"变"）：
 *   · 取 src／bin 目录**递归全体**的 .ts / .mjs（2026-12-03 起含子目录——bus/ 等
 *     抽出模块此前是盲区：readdirSync 非递归，改子目录文件指纹纹丝不动＝错配保护
 *     对拆分面失效；左相 t-0423 实证 709 行在盲区）；
 *   · 按相对路径排序（子目录成员带相对路径入哈希——`bus/ops-task.ts` 而非裸名，
 *     防同名混淆；bin 成员带 `bin/` 前缀同源）；
 *   · 逐文件喂 `相对路径+NUL` 与**文件内容**，sha256 取前 12 位；
 *   · 不看 mtime／size ⇒ 同内容异 mtime 恒同值（变异还原/checkout/重存不再假红）。
 *
 * @returns 12 位十六进制摘要；任何异常返回 "unknown"（绝不让指纹失败影响启动）
 */
export function codeFingerprint(): string {
  try {
    const dirs: Array<[string, string]> = [
      [srcDir(), ""],
      [binDir(), "bin/"],
    ];
    const h = createHash("sha256");
    for (const [dir, prefix] of dirs) {
      const files: Array<[string, string]> = []; // [绝对路径, 相对路径]
      collectCodeFiles(dir, prefix, files);
      files.sort((a, b) => (a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0));
      for (const [full, rel] of files) {
        // 相对路径与内容都入哈希：既防「换名不换内容」也算进去，又保证同名不同内容必变
        h.update(`${rel}\0`, "utf8");
        h.update(fs.readFileSync(full));
        h.update("\0", "utf8");
      }
    }
    return h.digest("hex").slice(0, 12);
  } catch {
    return "unknown";
  }
}

/** 递归收集 .ts/.mjs（目录条目按名排序后深入；rel 传相对路径前缀——排序与哈希键都用它） */
function collectCodeFiles(dir: string, relBase: string, out: Array<[string, string]>): void {
  const entries = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  for (const e of entries) {
    const full = path.join(dir, e.name);
    const rel = relBase === "" ? e.name : `${relBase}/${e.name}`;
    if (e.isDirectory()) collectCodeFiles(full, rel, out);
    else if (e.name.endsWith(".ts") || e.name.endsWith(".mjs")) out.push([full, rel]);
  }
}
