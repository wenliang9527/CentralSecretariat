// security-probe.d.mts — security-probe.mjs 类型声明（bin/bus.ts 跨界 import 用；TS7016 防线）
export interface AclProbeResult {
  platform: "win32" | "posix" | "other";
  verdict: "safe" | "too-wide" | "unknown";
  detail: string;
  wideAccounts?: string[];
}
export declare function probeWindowsAcl(file: string): AclProbeResult;
export declare function posixTokenFileMode(file: string): { mode: number | null; narrow: boolean } | null;
