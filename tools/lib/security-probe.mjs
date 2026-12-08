// security-probe.mjs — SX-02 件三（Phase 2 线B③）：凭据面安全探测纯函数层。
// ① Windows ACL 探测（PowerShell 5.1 兼容 Get-Acl 只读命令；仅当前用户/SYSTEM/Administrators
//    完全控制视为安全，其余告警；PowerShell 缺失＝显式降级不静默；非 Windows 跳过注明）。
// ② tokens.json 0600 权限钉锚（POSIX stat mode 判定；Windows 无 POSIX 位——ACL 面接管）。
// 不引入原生模块（方案卷 §五.4 纪律）；全部只读（Get-Acl 不改任何 DACL）。
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";

/**
 * @typedef {{ platform: "win32"|"posix"|"other", verdict: "safe"|"too-wide"|"unknown", detail: string, wideAccounts?: string[] }} AclProbeResult
 */

/** Windows ACL 探测（Get-Acl 只读；PowerShell 5.1 兼容——不用 -PipelineVariable/三元链等 PS7 语法）。
 *  判据：Access 里 IdentityReference 解析后非「当前用户/SYSTEM/Administrators」的条目＝过宽。
 *  PowerShell 不在 PATH/执行失败 → unknown（显式降级，不静默当 safe）。 */
export function probeWindowsAcl(file) {
  if (process.platform !== "win32") {
    return { platform: "posix", verdict: "unknown", detail: "非 Windows：ACL 探测跳过（POSIX 用 stat mode 面）" };
  }
  let out;
  try {
    // 只读命令：Get-Acl 不改 DACL；-ErrorAction Stop 让「文件不存在」进 catch（unknown 而非误 safe）。
    // 尾部 $Error 计数显式转非零退出——PS 5.1 非终止错误（如 DriveNotFound）exit code=0 且走 stderr，
    // 否则空 stdout 会被误判 safe（空输出≠安全；实弹 Z: 场景咬出）。
    out = execFileSync(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-Command",
        `$acl = Get-Acl -LiteralPath '${file.replace(/'/g, "''")}' -ErrorAction Stop; ` +
        `$me = [System.Security.Principal.WindowsIdentity]::GetCurrent().Name; ` +
        `foreach ($r in $acl.Access) { '{0}|{1}|{2}' -f $r.IdentityReference.Value, $r.AccessControlType, $r.FileSystemRights }; ` +
        `if ($Error.Count -gt 0) { exit 3 }`],
      { encoding: "utf8", timeout: 15_000, windowsHide: true },
    );
  } catch (e) {
    return { platform: "win32", verdict: "unknown", detail: `ACL 探测不可用（PowerShell 缺失/执行失败/路径不可达：${String(e instanceof Error ? e.message : e).slice(0, 120)}）——请手动核对该文件权限` };
  }
  const me = os.userInfo().username;
  const wideAccounts = [];
  const wideRead = [];
  // 白名单归一化：PS 输出是 DOMAIN\全名（wenliang\WENLIANG），os.userInfo 可能是裸名——
  // 统一 short name＋大小写不敏感比对（本机账户两形态都有；实弹 doctor --security 咬出的错配）。
  const norm = (s) => (s.split("\\").pop() ?? s).toLowerCase();
  const meN = norm(me);
  const whitelist = new Set(["system", "administrators", "trustedinstaller", meN]);
  for (const line of out.split("\n")) {
    const trimmed = line.trim();
    if (trimmed === "") continue;
    const [identity, type, rights] = trimmed.split("|");
    if (type !== "Allow" || !rights) continue;
    const id = identity ?? "";
    if (whitelist.has(norm(id))) continue;
    // P2-1 修法（t-0463 检单 §三）：tokens.json 是**明文凭据**——读权限即泄漏面，告警线从
    // 「可写」降到方案卷 §五.3 原文的「可读」（Everyone:(R) 也必须 too-wide——旧判据只看写
    // 权限，Everyone 只读漏报 safe＝恒绿看门狗）。读权限单列（Read/ReadAndExecute/Navigate
    // 及通配 Read*）；写权限（FullControl/Modify/Write*）含读能力，按更高档单列进 wideAccounts。
    const isReadish = /Read|Navigate|ListDirectory/i.test(rights);
    const isWriteish = /FullControl|Modify|Write/i.test(rights);
    if (!isReadish && !isWriteish) continue;
    if (isWriteish) wideAccounts.push(`${id} (${rights})`);
    else wideRead.push(`${id} (${rights})`);
  }
  if (wideAccounts.length > 0) {
    return { platform: "win32", verdict: "too-wide", detail: `tokens.json 写权限过宽：${wideAccounts.join("；")}——本机其他可写账户可篡改凭据`, wideAccounts };
  }
  if (wideRead.length > 0) {
    return { platform: "win32", verdict: "too-wide", detail: `tokens.json 读权限过宽：${wideRead.join("；")}——tokens.json 是明文凭据，读权限即泄漏面（本机其他账户可读出全部凭据）`, wideAccounts: wideRead };
  }
  return { platform: "win32", verdict: "safe", detail: "ACL 收敛（仅当前用户/SYSTEM/Administrators 可读）" };
}

/** POSIX 0600 钉锚：tokens.json 应为 owner rw-only（mode & 0o077 === 0）。Windows 返回 null（ACL 面接管）。
 *  文件不存在 → { mode: null }（doctor 汇总报「无凭据文件」非异常）。 */
export function posixTokenFileMode(file) {
  if (process.platform === "win32") return null; // Windows 无 POSIX 位——ACL 探测面接管
  let st;
  try {
    st = fs.statSync(file);
  } catch {
    return { mode: null, narrow: false }; // 无文件＝无凭据（init 前常态，不算过宽）
  }
  const narrow = (st.mode & 0o077) === 0; // group/other 无任何位＝0600 收敛
  return { mode: st.mode & 0o777, narrow };
}
