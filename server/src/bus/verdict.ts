// verdict 面纯件：回执头判定／拼装／裁决入参校验——B 级拆分 B6（2026-11-28，拟案 v2 §1.4）
// 迁自 createRuntime 闭包（原 module-private，对外面无——不经 bus.ts re-export）。
// 批 0 · 裁决与回执（自主链拟案 v4 §3.2／§3.5，t-0195）：三个纯函数＋一个校验块，全部无 IO——
// 校验在磁盘写之前完成（拒单不留半截终态）。
// 留 bus.ts：opComplete/opFail/opCancel（emit/finishTerminal 消费者——状态机核心区，B5' 修正）。
import path from "node:path";
import { DEFAULTS, type Task, type Verdict, type VerdictFinding } from "../store.js";
import { BusError } from "./sensitive-gate.js";
import { VERDICT_CN } from "./util.js";
import { countFindings } from "./chain.js";
import type { CompleteArgs } from "../bus.js";

/** 回执是否已由承办方写好裁决头（已打头＝总线不改写，尊重人工判断与措辞变化）。 */
export function hasVerdictHead(summary: string): boolean {
  const t = summary.trim().replace(/^[【\[]/, "");
  // 容忍改词（可准/须改/驳回/准奏）与带档位后缀（如「准（可进御批首停）」）——这些是章程语汇的
  // 真实变体（台账实测【收官可准】【须改】各 1 条），一律视为「已打头」不改写。
  return /^(准|需修订|驳|可准|须改|准奏|驳回)/.test(t);
}

/** 拼回执头：【裁决词】P0×n P1×n P2×n <摘要首段或文件名>。
 *  字数纪律（v4 §3.5／验收②）：裁决词＋各级计数必须落在**前 80 字节**内——故计数段紧贴裁决词，
 *  文件名/首段放最后（越界时被台账 80B 截断切掉的只有它）。实测模板 50B，安全。 */
export function assembleReceipt(verdict: Verdict, findings: VerdictFinding[] | undefined, summary: string, resultRef: string): string {
  const c = countFindings(findings);
  const head = `【${VERDICT_CN[verdict]}】P0×${c.P0} P1×${c.P1} P2×${c.P2}`;
  const firstLine = summary.split(/\r?\n/)[0]?.trim() ?? "";
  const tail = firstLine !== "" ? firstLine : path.basename(String(resultRef).replace(/\\/g, "/"));
  return tail === "" ? head : `${head} ${tail}`;
}

/** 裁决面校验（v4 §3.5 拒单条件矩阵中**属批 0 的行**；round/next 相关属批 1，此处不碰）。
 *  投错一律 VALIDATION_ERROR 且报错写明下一步——静默放过会让「裁决真据」变成空话。 */
export function validateVerdictArgs(task: Task, args: CompleteArgs): void {
  const v = args.verdict;
  const fnd = args.findings;
  // 上限（条数与字数）先校验：无论哪条路，超限都是入参错误
  if (fnd !== undefined) {
    if (!Array.isArray(fnd)) throw new BusError("VALIDATION_ERROR", "findings 必须是数组", { field: "findings" });
    if (fnd.length > DEFAULTS.verdictFindingsMax) {
      throw new BusError("VALIDATION_ERROR", `findings 最多 ${DEFAULTS.verdictFindingsMax} 条（现 ${fnd.length} 条）：请把同类合并，或在检单正文承载细节`, { field: "findings", got: fnd.length, max: DEFAULTS.verdictFindingsMax });
    }
    for (const [i, f] of fnd.entries()) {
      if (f === null || typeof f !== "object") throw new BusError("VALIDATION_ERROR", `findings[${i}] 必须是对象 {level,text,ref?}`, { field: `findings[${i}]` });
      if (f.level !== "P0" && f.level !== "P1" && f.level !== "P2") {
        throw new BusError("VALIDATION_ERROR", `findings[${i}].level 必须是 P0/P1/P2（现 ${String(f.level)}）`, { field: `findings[${i}].level`, got: f.level });
      }
      if (typeof f.text !== "string" || f.text.trim() === "") {
        throw new BusError("VALIDATION_ERROR", `findings[${i}].text 不能为空——发现项要能被下游直接执行`, { field: `findings[${i}].text` });
      }
      const chars = [...f.text].length;
      if (chars > DEFAULTS.verdictFindingTextMax) {
        throw new BusError("VALIDATION_ERROR", `findings[${i}].text 最多 ${DEFAULTS.verdictFindingTextMax} 字（现 ${chars} 字）：细节写进检单正文，此处只留可执行的一句`, { field: `findings[${i}].text`, got: chars, max: DEFAULTS.verdictFindingTextMax });
      }
    }
  }
  // 值域（不靠 zod：HTTP 直连与 op* 直调都须守住——tools.ts 只是其中一入口）
  if (v !== undefined && v !== "pass" && v !== "revise" && v !== "reject") {
    throw new BusError("VALIDATION_ERROR", `verdict 值域外：「${String(v)}」——只接受 pass（准）/revise（需修订）/reject（驳）`, { field: "verdict", got: v, allowed: ["pass", "revise", "reject"] });
  }
  // 写法一触发面（v4 §3.5）：**只认显式声明**，不做意图正则——误抓面为零，无历史断点。
  if (task.verdict_required === true && v === undefined) {
    throw new BusError("VALIDATION_ERROR", `该单声明了 verdict_required（须交裁决），完成必须带 verdict：pass（准）/revise（需修订）/reject（驳）。若本单其实不需要裁决，说明建单时误置了 verdict_required——请勿在此空转，改由委派方重派或取消后重发；若确无实质审查可带 verdict: "pass" 并在 summary 说明「无实质审查」收尾`, { field: "verdict", task_id: task.task_id, verdict_required: true });
  }
  if (task.verdict_required !== true && v !== undefined) {
    throw new BusError("VALIDATION_ERROR", `该单未声明 verdict_required，不接受 verdict（现「${String(v)}」）——裁决是复核单的专属收据，普通单带裁决会让「谁被审过」失去判据。若这是复核单，请委派方以 bus_delegate(verdict_required: true) 重派`, { field: "verdict", task_id: task.task_id, verdict_required: false, got: v });
  }
  if (v === undefined) {
    // 非裁决单带 findings 也拒（否则发现项无裁决可依附，回执头拼不出来且语义悬空）
    if (fnd !== undefined && fnd.length > 0) {
      throw new BusError("VALIDATION_ERROR", "findings 依附于 verdict：只带发现项不带裁决词会被读成「附了几条批评但没定论」。请同时给 verdict；若只是补充说明，写进 summary", { field: "findings", task_id: task.task_id });
    }
    return;
  }
  // 准/驳却带 P0/P1（v4 §3.5 矩阵第 4 行）：准了还说有 P0，判据自相矛盾
  if (v !== "revise") {
    const c = countFindings(fnd);
    if (c.P0 + c.P1 > 0) {
      throw new BusError("VALIDATION_ERROR", `裁决「${VERDICT_CN[v]}」却有 P0/P1 发现项（P0×${c.P0} P1×${c.P1}）——有 P0/P1 就不是准，请改 verdict: "revise"；若这些已修，就别再列为发现项`, { field: "findings", task_id: task.task_id, verdict: v, P0: c.P0, P1: c.P1 });
    }
  }
  // revise 且零发现项（矩阵第 5 行）：裁决无据
  if (v === "revise" && (fnd === undefined || fnd.length === 0)) {
    throw new BusError("VALIDATION_ERROR", "裁决「需修订」必须至少带 1 条 findings（P0/P1/P2 皆可）——零发现项的「需修订」对下游无信息量，返工方无从下手。若只是建议不影响验收，请改 verdict: \"pass\" 并把建议写进 summary", { field: "findings", task_id: task.task_id, verdict: v });
  }
}
