// workspace.ts — 路径规范化（realpath + 盘符归一 + 正斜杠）与工作区注册（§4）
import fs from "node:fs";
import path from "node:path";

/**
 * 规范化：realpath 解开 junction/subst → 盘符小写 → 正斜杠。
 * win32 比较用小写全路径；存储保留原拼写（root）。
 * 目录不存在时不做 realpath（保留 resolve 归一），由调用方决定是否报错。
 */
export function normalizeWorkspaceRoot(raw: string): { key: string; root: string } {
  let p = raw.trim();
  if (p === "") throw new Error("workspace_root 为空");
  // 统一正斜杠
  p = p.replace(/\\/g, "/");
  // 去尾分隔符（保留盘根 "D:/"）
  while (p.length > 3 && p.endsWith("/")) p = p.slice(0, -1);
  let resolved = p;
  if (fs.existsSync(p)) {
    try {
      resolved = fs.realpathSync(p);
    } catch {
      resolved = path.resolve(p);
    }
    resolved = resolved.replace(/\\/g, "/");
  } else {
    resolved = path.resolve(p).replace(/\\/g, "/");
  }
  // 盘符小写
  resolved = resolved.replace(/^[A-Z]:/, (m) => m.toLowerCase());
  while (resolved.length > 3 && resolved.endsWith("/")) resolved = resolved.slice(0, -1);
  const key = process.platform === "win32" ? resolved.toLowerCase() : resolved;
  return { key, root: resolved };
}

export class WorkspaceResolution {
  /** AMBIGUOUS 错误所需：已知工作区列表（原拼写） */
  constructor(
    public readonly keys: string[],
    public readonly displayRoots: string[],
  ) {}
}

export type WorkspaceResolutionResult =
  | { ok: true; key: string; root: string }
  | { ok: false; code: "WORKSPACE_AMBIGUOUS"; known: string[] }
  | { ok: false; code: "NO_WORKSPACE"; known: string[] };

/**
 * workspace 解析（§4）：可选参数 → 规范化；
 * 未传参：已知恰 1 个 → 用之；0 个 → NO_WORKSPACE；≥2 个 → WORKSPACE_AMBIGUOUS。
 */
export function resolveWorkspace(
  param: string | undefined,
  observedKeys: string[],
  displayByKey: Map<string, string>,
  opts?: { clientCwd?: string; resolveWsAuto?: boolean },
): WorkspaceResolutionResult {
  if (param !== undefined && param !== "") {
    const { key, root } = normalizeWorkspaceRoot(param);
    return { ok: true, key, root };
  }
  const unique = [...new Set(observedKeys)];
  if (unique.length === 1) {
    const key = unique[0]!;
    return { ok: true, key, root: displayByKey.get(key) ?? key };
  }
  const known = unique.map((k) => displayByKey.get(k) ?? k);
  if (unique.length === 0) return { ok: false, code: "NO_WORKSPACE", known };
  // 解析层拟案 v2 §2.1（t-0122 堂议甲案＋御批）：显式入参缺省且观测集歧义时，以 client_cwd（shim
  // 附带的客户端 cwd 提示，非凭证——最终仍与本 agent 观测集比对）做**后代唯一命中**归一。
  // G2 设防（御史 L2 修改要求 1，逐字对齐面板 reader.js:331-334 带分隔符前缀）：候选若以另一候选
  // +"/" 为前缀（嵌套子根，如 doctor 副作用造的 /server）则排除——不带分隔符会误伤
  // `centralsecretariat-court` 型字符串前缀延伸（御史验收用例）。多候选存活仍歧义（known 列全，不猜）。
  if (opts?.resolveWsAuto === true && typeof opts.clientCwd === "string" && opts.clientCwd.trim() !== "") {
    const cwdKey = normalizeWorkspaceRoot(opts.clientCwd).key;
    const candidates = unique.filter((k) => cwdKey === k || cwdKey.startsWith(k + "/"));
    const surviving = candidates.filter((c) => !candidates.some((o) => o !== c && c.startsWith(o + "/")));
    if (surviving.length === 1) {
      const key = surviving[0]!;
      return { ok: true, key, root: displayByKey.get(key) ?? key };
    }
  }
  return { ok: false, code: "WORKSPACE_AMBIGUOUS", known };
}
