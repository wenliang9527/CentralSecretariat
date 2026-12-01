// mimo-posix.mjs — MiMo 席 POSIX 形态层（t-0400 全排施工件·左相；常政 2026-12-01 全排旨）。
//
// 缘由（考据卷 docs/宿主唤醒通道Linux-macOS形态考据-20261201.md §一 mimo 行）：
//   · MiMo Code CLI 有 Linux x64 build（SourceForge 镜像 mimocode-linux-x64-baseline-musl.tar.gz）；
//   · MiMo Desktop 的 Linux/macOS 版**未见于官方下载面**（检索日 2026-12-01）——故 agent-gateway
//     通道在 POSIX 上是「未证实形态」：本层只给探测位候选，绝不假装可用（gateway 通道候 Desktop
//     Linux 版；POSIX 落点是 CLI exec 路线，见考据卷 §一「exec 路线转正」）。
//
// 边界（t-0400 零冲突并行）：本库**不碰 tools/bus-watch.mjs**——纯探测层，无状态、无缓存、不写盘。
//   Windows 现役形态（bus-watch.mjs:666/675 实锚）＝%APPDATA%/Xiaomi MiMo/agent-gateway.json ＋
//   node 同位/%APPDATA% npm 两位的 mimo.cmd；POSIX 形态＝XDG 配置位候选 ＋ PATH/系统位可执行实体。
//   接线（deliverMimo 的 gateway→exec 链改走本层）由右相集成；10 分钟缓存口径（bus-watch
//   mimoCliCache 惯例）留在调用侧——库保持可重复调用，便于测试与探针复用（零全局态＝可并发调）。
//
// 形态差（test-mimo-posix.mjs 结构性锚咬住）：本层**代码行零 .cmd、零 APPDATA**——.cmd 批处理在
//   POSIX 无效；%APPDATA% 概念在 POSIX 不存在，对应物是 XDG Base Directory（$XDG_CONFIG_HOME）。
//
// 平台适用范围（如实）：本层是 POSIX 形态层，**Windows 现役请继续用 bus-watch.mjs findMimoCli**
//   （%APPDATA%/npm/mimo.cmd 两探位）。本层在 win32 上不会报错但语义走样——X_OK 在 Windows 退化为
//   F_OK，同名非可执行文件也会被当实体（本机实测：which mimo 命中 npm 生成的 sh shim
//   <node 同位>/mimo，属 sh 形态而非 .cmd，行为正确但证明不了 POSIX 语义）——故 win32 分支不由本层承担。
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";

/** CLI 实体名候选：Windows shim 是 mimo.cmd；Linux x64 直装包名 mimocode → 二进制名两形态都试。 */
export const MIMO_CLI_NAMES = ["mimo", "mimocode"];

/** 系统位兜底（PATH 之外的常见直装落点：tarball 解到 ~/.local/bin 或 /usr/local/bin 两法最普遍）。 */
export const MIMO_CLI_FIXED_DIRS = ["~/.local/bin", "/usr/local/bin", "/usr/bin"];

/** gateway 文件名（与 Windows 现役同物：{port,token,pid}；强杀残留须 pid 活性校验，口径不变）。 */
export const MIMO_GATEWAY_FILENAME = "agent-gateway.json";

function expandHome(p, home) {
  if (p === "~") return home;
  if (p.startsWith("~/")) return path.join(home, p.slice(2));
  return p;
}

/** 可执行实体判定（POSIX 须 X_OK——同名非可执行文件不是 CLI；Windows 上 X_OK 退化为 F_OK，无害）。
 *  t-0403 左相 P2 共担吸收：X_OK 管权限位不管文件类型——目录也过 X_OK（existsSync/accessSync 同病），
 *  补 isFile() 判目录（误建目录/包管理器残留壳命中即 spawn EISDIR）。 */
function isExecutable(p) {
  try {
    if (!fs.statSync(p).isFile()) return false;
    fs.accessSync(p, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/** PATH 扫描兜底（which 自身缺席时用：精简容器/最小 distro 只保证 command -v，不保证 which 二进制）。 */
function scanPathSync(name, env) {
  const raw = (env && (env.PATH || env.Path)) || "";
  for (const d of String(raw).split(path.delimiter)) {
    if (!d) continue;
    const c = path.join(d, name);
    if (isExecutable(c)) return c;
  }
  return null;
}

function whichSync(name, env) {
  // win32 门（右相集成补，九跑同款 runner IO 适配精神）：POSIX 形态层不做 win32 探测——
  // CreateProcess 用**父进程** PATH 定位 which.exe，stub env 拦不住（t-0400 交卷环境差实锚：
  // 本机 which mimo 命中 npm sh shim＝语义走样）。win32 现役由 bus-watch findMimoCli 承担。
  if (process.platform === "win32") return scanPathSync(name, env);
  let r = null;
  try {
    r = spawnSync("which", [name], { encoding: "utf8", timeout: 5000, env });
  } catch {
    r = null; // which 起不来（跨平台探测层绝不因自身异常拖垮调用方）
  }
  if (r && r.status === 0) {
    const hit = String(r.stdout || "").split("\n").map((s) => s.trim()).filter(Boolean)[0];
    if (hit) return hit;
  }
  // 分支语义：which 不在/起不来（r 空或 r.error）→ 内置 PATH 扫描兜底；
  // which 在且正常执行但查无此名（status≠0）＝真没装，不兜底（避免把同名非 CLI 文件当实体）。
  if (!r || r.error) return scanPathSync(name, env);
  return null;
}

/**
 * MiMo Code CLI 实体探测（POSIX）。
 * 候选序：PATH（which mimo／mimocode）→ ~/.local/bin／/usr/local/bin／/usr/bin 固定位。
 * 全空 throw 可读错（口径同 bus-watch findMimoCli「exec 回落不可用」：调用方 catch 后接力拍窗兜底，
 * 逐跳降级必 debug 留痕——御史 P2⑤「回落必留痕」哲学不变）。
 * @param {{env?:object, home?:string, names?:string[], fixedDirs?:string[]}} [opts] 注入位供测试；缺省读真环境
 * @returns {string} 命中实体的绝对路径（从 PATH 或绝对固定位拼出，故恒绝对）
 */
export function findMimoCliPosix(opts) {
  const o = opts || {};
  const env = o.env || process.env;
  const home = o.home || os.homedir();
  const names = o.names || MIMO_CLI_NAMES;
  const fixedDirs = o.fixedDirs || MIMO_CLI_FIXED_DIRS;
  for (const n of names) {
    const hit = whichSync(n, env);
    if (hit) return hit;
  }
  for (const d of fixedDirs) {
    const dir = expandHome(d, home);
    for (const n of names) {
      const c = path.join(dir, n);
      if (isExecutable(c)) return c;
    }
  }
  throw new Error(
    "未找到 mimo CLI 实体（POSIX：PATH which " + names.join("/") + " ＋ " + fixedDirs.join("／") +
      " 皆空）——exec 回落不可用（考据卷 §一 mimo 行：Linux x64 build 存在但须实机装并进 PATH）"
  );
}

/**
 * agent-gateway.json 的 POSIX 探测位候选（有序、去重；**全为候选、未证实**——调用方须逐个
 * fs.existsSync ＋ pid 活性校验，bus-watch 现役 stale manifest 口径不变）。
 * 依据：Electron userData 常规位＝$XDG_CONFIG_HOME/<productName>（缺省 ~/.config/）；
 * macOS＝~/Library/Application Support/<productName>。productName 大小写/连字符三形态都列，
 * 防官方发行时定名与仓内猜测不符——Desktop Linux/macOS 版未见于官方下载面（检索日 2026-12-01），
 * 本表一律标候，不写「已验证」。
 * @param {{env?:object, home?:string}} [opts]
 * @returns {string[]} 绝对路径候选数组（非空恒成立）
 */
export function mimoGatewayCandidates(opts) {
  const o = opts || {};
  const env = o.env || process.env;
  const home = String(o.home || os.homedir());
  const xdg = String((env && env.XDG_CONFIG_HOME) || "").trim() || path.join(home, ".config");
  const dirs = [
    path.join(home, ".xiaomi-mimo"), // ① 扁平隐藏目录形态（t-0400 点名首位）
    path.join(xdg, "Xiaomi MiMo"), // ② Electron userData 常规位（$XDG_CONFIG_HOME/<productName>）
    path.join(xdg, "xiaomi-mimo"), // ③ 小写连字符变体（未证实，标候）
    path.join(home, "Library", "Application Support", "Xiaomi MiMo"), // ④ macOS Electron userData
  ];
  const out = [];
  for (const d of dirs) {
    const c = path.join(d, MIMO_GATEWAY_FILENAME);
    if (!out.includes(c)) out.push(c);
  }
  return out;
}
