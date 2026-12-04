// bus.ts 顶层纯变换件——B 级拆分 B1（2026-11-28，拟案 v2 §1.4）
// 迁自 bus.ts 顶层；对外符号经 bus.ts re-export，import 面零变化。
// Runtime 仅 type-only 引用（编译擦除，无运行时循环依赖）。
import { TASK_TERMINAL_STATUSES, type Task, type Verdict } from "../store.js";
import type { Runtime } from "../bus.js";

/** 裁决词 → 中文（回执头用）。v4 正文「显示为准」是 v1 沿袭的笔误，实义＝准（台账 160 条完成行
 *  实测只有 准/需修订/驳 三值，无「显示为准」用例）——按实义实现，见 store.ts Verdict 注。
 *  原定义于 bus.ts verdict 面段；chain 校验与 verdict 面两域共用 → B4 迁共享层 util（B4·2026-11-28）。 */
export const VERDICT_CN: Record<Verdict, string> = { pass: "准", revise: "需修订", reject: "驳" };

/** 键序无关 JSON（t-0057 §四：状态修正比对用——手写/异版本快照的键序与运行时构建序不同，裸 stringify 会虚报）。
 *  undefined 值键跳过（与 JSON.parse 往返语义一致：运行时对象上的 holder_session=undefined 键在快照里本就不存在） */
export function stableJsonOf(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stableJsonOf).join(",")}]`;
  if (v !== null && typeof v === "object") {
    const o = v as Record<string, unknown>;
    return `{${Object.keys(o)
      .filter((k) => o[k] !== undefined)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${stableJsonOf(o[k])}`)
      .join(",")}}`;
  }
  return JSON.stringify(v);
}

export const isTerminal = (s: Task["status"]): boolean => (TASK_TERMINAL_STATUSES as readonly string[]).includes(s);

export type TaskPublic = Omit<Task, "lease_expires" | "last_activity_ms" | "owner_history" | "ttl"> & {
  lease_expires?: string;
};

export function toPublicTask(t: Task, _rt: Runtime): TaskPublic {
  const { lease_expires, last_activity_ms: _la, owner_history: _oh, ttl: _ttl, ...rest } = t;
  void _la;
  void _oh;
  void _ttl;
  return {
    ...rest,
    ...(lease_expires !== undefined ? { lease_expires: new Date(lease_expires).toISOString() } : {}),
  } as TaskPublic;
}

/** 工具返回统一携带 artifact 绝对路径（Windows 正斜杠，§3.2） */
export function toForwardSlash(p: string): string {
  return p.replace(/\\/g, "/");
}
