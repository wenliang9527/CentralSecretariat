// path-guard.ts — 路径安全边界（SX-01，Phase 2 线 A①／方案卷 §五·SX-01）
//
// 病灶：`context_ref`／`artifact_ref`／`result_ref` 是**客户端可控**路径入参，修前只有
// `fs.existsSync` 存在性检查、无任何根目录边界——越界引用（`..`）、目录冒充、symlink 逃逸
// 全部放行。`payload_ref` 是**写侧产物**（store/base.ts payloadRefOf），只作**读侧**风险面
// （台账被外部篡改／R-A7 幽灵行），与前者不同面、同一套判据。
//
// 四条纪律：
// ① **只收客户端入参**：files_touched 不纳（只做冲突匹配，允许相对路径、不要求存在）；
// ② **同一实现**：插件 scan.js 的 prefix 判据与 server 的 path.join 收敛到本模块
//    （`payloadRefWithin` 是唯一判据点，两侧共用矢量表 acc-72⑤ 双向对账）；
// ③ **不泄宿主细节**：报错只回字段名＋归一后的相对形态，不回显绝对路径（避免把宿主目录结构
//    借错误文案喂给调用方）；
// ④ **warn→enforce 两档**：默认 enforce，可配 `path_guard_mode:"warn"` 观察期只告警不拒
//    （回滚面——方案卷 §五「guard 可配置为 warn 模式观察，再切 enforce」）。
import fs from "node:fs";
import path from "node:path";
import { BusError } from "./errors.js";

/** 归一成绝对路径（不触碰盘）：去尾分隔符、解析 `.`/`..`、Windows 盘符统一。
 *  **不**在此做根边界判定——判定要拿真实路径（见 resolveRealpathOrResolve）。 */
export function normalizeAbsolutePath(input: string): string {
  const s = String(input).replace(/\\/g, "/");
  const abs = path.isAbsolute(s) ? s : path.resolve(s);
  return path.normalize(abs);
}

/** 取真实路径；路径不存在（或无法解析）时退回归一后的字面路径。
 *  用途：symlink 逃逸检测——字面路径在根内而真实路径在根外必须能看出来。 */
export function resolveRealpathOrResolve(p: string): string {
  try {
    return fs.realpathSync.native(p);
  } catch {
    return normalizeAbsolutePath(p);
  }
}

/** 判断 child 是否落在 root 之内（含 root 自身）。两侧都先归一；Windows 大小写不敏感。 */
export function isWithinRoot(root: string, child: string): boolean {
  const r = normalizeAbsolutePath(resolveRealpathOrResolve(root));
  const c = normalizeAbsolutePath(resolveRealpathOrResolve(child));
  const sep = path.sep;
  const rr = r.endsWith(sep) ? r : r + sep;
  if (process.platform === "win32") {
    const rl = r.toLowerCase();
    const cl = c.toLowerCase();
    return cl === rl || cl.startsWith(rr.toLowerCase());
  }
  return c === r || c.startsWith(rr);
}

/** 必须存在且是普通文件（目录／设备／管道一律拒——`existsSync` 对目录为 true 是旧病根源）。 */
export function assertFileExists(p: string): void {
  let st: fs.Stats;
  try {
    st = fs.statSync(p);
  } catch {
    throw new BusError("NOT_A_FILE", "路径不存在或不可读——引用只收已落盘的普通文件", { field: "path" });
  }
  if (!st.isFile()) {
    throw new BusError("NOT_A_FILE", "路径不是普通文件（目录／设备／管道一律拒）", { field: "path" });
  }
}

/** 根边界断言（越界即 PATH_FORBIDDEN）。判据见 {@link isWithinRoot}。 */
export function assertWithinRoot(root: string, child: string, field = "path"): void {
  if (!isWithinRoot(root, child)) {
    throw new BusError("PATH_FORBIDDEN", `${field} 越出工作区边界（只收工作区内路径；相对路径与 .. 逃逸一律拒）`, { field });
  }
}

/** 客户端路径入参的统一闸：根边界 → 存在性 → 普通文件。
 *  `field` 只用于报错点名（不回显绝对路径）。 */
export function guardClientPath(
  field: string,
  raw: string,
  root: string,
  opts: { mode?: "warn" | "enforce"; warn?: (msg: string) => void; base?: string; allow?: string[] } = {},
): string {
  // 相对路径按 base（默认＝工作区根）解析——不按进程 cwd：server 的 cwd 与调用方的工作区
  // 无关，按 cwd 解析会让「docs/x.md」落到总线自己的目录里（口径漂移 + 越界误判）。
  const normalized = normalizeAbsolutePath(path.isAbsolute(String(raw).replace(/\\/g, "/")) ? raw : path.resolve(opts.base ?? root, String(raw)));
  // 根边界：调用方工作区根 ∪ 显式 allowlist（方案卷 §五.3「跨工作区需显式 allowlist 配置」）
  const within = isWithinRoot(root, normalized) || (opts.allow ?? []).some((a) => isWithinRoot(a, normalized));
  if (!within) {
    const msg = `${field} 越出工作区边界（只收工作区内路径；相对路径与 .. 逃逸一律拒）`;
    if ((opts.mode ?? "enforce") === "warn") {
      opts.warn?.(msg);
    } else {
      throw new BusError("PATH_FORBIDDEN", msg, { field });
    }
  }
  assertFileExists(normalized);
  return normalized;
}

/** 读侧 payload_ref 判据：引用必须落在 `<busDir>`（＝`<ws>/.agent-bus`）之内。
 *  与插件 `scan.js` 的 prefix 判据**同一实现**——两侧共用 acc-72⑤ 矢量表对账。
 *  归一保留（旧台账反斜杠形态仍须可解析），但逃逸一律不读。 */
export function payloadRefWithin(busDir: string, ref: string): boolean {
  if (typeof ref !== "string" || ref === "") return false;
  const rel = ref.replace(/\\/g, "/");
  // 绝对路径引用（含盘符／UNC／前导 /）一律拒——引用是相对 <busDir> 的
  if (path.isAbsolute(rel) || /^[a-zA-Z]:/.test(rel)) return false;
  const base = normalizeAbsolutePath(busDir);
  const full = normalizeAbsolutePath(path.resolve(base, rel));
  const sep = path.sep;
  const prefix = base.endsWith(sep) ? base : base + sep;
  if (process.platform === "win32") {
    const fl = full.toLowerCase();
    return fl === base.toLowerCase() || fl.startsWith(prefix.toLowerCase());
  }
  return full === base || full.startsWith(prefix);
}

/** 读侧 payload_ref 的取路径口：界内返回绝对路径，界外返回 undefined（调用方走「读不到」分支）。
 *  设计取舍：不 throw——读侧坏引用是台账被篡改的证据面，拒读＋告警比崩总线正确。 */
export function resolvePayloadRef(busDir: string, ref: string): string | undefined {
  if (!payloadRefWithin(busDir, ref)) return undefined;
  return path.resolve(normalizeAbsolutePath(busDir), String(ref).replace(/\\/g, "/"));
}
