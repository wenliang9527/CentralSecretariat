// bus/errors.ts — 错误码＋BusError（QX-03 线A② 拆分子项①，t-0484；方案卷 §六·QX-03 最小第一步 v1.2）
//
// 拆分理由（方案卷原文）：「循环依赖的收敛点就是 bus/* 对 ../bus.js 的 value import」——
// bus/events.ts:7／bus/lease-gates.ts:5／ops-*.ts／bus/workspace.ts:6 等 bus/* 子模块为拿
// BusError 打 value import 打到总线主壳 ../bus.js，形成 bus/* ↔ bus.ts 循环依赖环。
// 把 BusError（连同错误码表，它是 BusError.code 的类型真源）迁到独立叶子模块 bus/errors.ts：
// bus/* 与主壳都改为 import 自 errors.ts——叶子不依赖任何上层，环断。
//
// 迁移纪律：**逐字搬迁，零逻辑变更**（2026-12-08 基线，迁自 bus/sensitive-gate.ts B1 件）。
// sensitive-gate.ts 保持 re-export 以保 API（其既有 import 面 chain/duty/verdict 三件零改动）；
// bus.ts 保持 re-export 以保 API（tests/acceptance/helpers.ts:7、tools.ts:8、http.ts 取用面不动）。

// ---------------------------------------------------------------------------
// 错误码（§3.7）
// ---------------------------------------------------------------------------

export const ERROR_CODES = [
  "UNAUTHENTICATED",
  "UNKNOWN_AGENT",
  "UNKNOWN_SESSION",
  "TASK_NOT_FOUND",
  "TASK_NOT_CLAIMABLE",
  "TASK_TERMINAL",
  "NOT_DELEGATOR",
  "NOT_LEASE_OWNER",
  "LEASE_LOST",
  "LEASE_SESSION_MISMATCH",
  "CLAIM_SESSION_MISMATCH",
  "DUTY_CONCURRENT_WRITE",
  "WORKSPACE_AMBIGUOUS",
  "WORKSPACE_FORBIDDEN",
  "HOP_LIMIT_EXCEEDED",
  "DELEGATION_LIMIT_EXCEEDED",
  "VALIDATION_ERROR",
  "SENSITIVE_GATE",
  // SX-01（Phase 2 线 A①／方案卷 §五.5）：路径约束两码——与 path-guard 同批加入。
  // PATH_FORBIDDEN＝越出调用方工作区边界（.. 逃逸／绝对路径／symlink 逃逸）；
  // NOT_A_FILE＝路径不是普通文件（目录／设备冒充，或不存在）。
  // 报错一律只回字段名，不回显宿主绝对路径（不把目录结构借错误文案喂给调用方）。
  "PATH_FORBIDDEN",
  "NOT_A_FILE",
] as const;
export type ErrorCode = (typeof ERROR_CODES)[number];

export class BusError extends Error {
  constructor(
    public readonly code: ErrorCode,
    message: string,
    public readonly details: Record<string, unknown> = {},
  ) {
    super(message);
    this.name = "BusError";
  }
}
