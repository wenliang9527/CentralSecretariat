// annotate.js — P-s1 回报候选席位标注（会话级身份判据层·常政御批「全部完成」2026-11-22）：
// 回报候选附**委派时**本机在该项目池中的席位角色——收件端自辨「全局左相 vs 某项目池参议」。
// 自 tick.js 抽件（2026-12-04 外审批拆分件②·右相自营；行为零变化＝字面搬运）。
import path from "node:path";
import { normalizeWsKey, readOnDuty, readPoolEntries, seatNameOfTag } from "../route.js";

/**
 * @param {{config:object}} params
 * @returns {(candidates:Array, agentId:string, ledgerWorkspaceRoot?:string)=>void}
 */
export function createSeatAnnotator({ config }) {
  /** busHome＝duty.json 所在目录（与池路由同源口径）；onDutyPath 缺席＝旧测试，跳过标注。 */
  const busHomeForSeat = typeof config.onDutyPath === "string" && config.onDutyPath !== "" ? path.dirname(config.onDutyPath) : "";
  const annotateReportSeats = (candidates, agentId, ledgerWorkspaceRoot) => {
    if (busHomeForSeat === "" || !Array.isArray(candidates)) return;
    // 真据＝候选 session_tag（t-0157 复检 P1-甲修·方案 A：selectCandidates 按 delegationTags
    // 映射取 **created 行委派方** tag——终态行的 session_tag 是承办者的，御史实弹 8/8 相异，
    // 不可充委派方）。seatNameOfTag：duty 席名→池席名，agent_id 维度强制（P1-乙）；
    // 未解析→候选不带 seat＝不标（P3-2 口径定案：宁缺毋错，无「原 tag 兜底」）。
    let dutyRows = [];
    try {
      dutyRows = (readOnDuty(config.onDutyPath)?.doc?.duty ?? []).filter((d) => d && d.agent_id === agentId);
    } catch {
      /* duty 读失败＝降级（无 duty 名，仍可用池名） */
    }
    let poolEntries = [];
    try {
      const want = normalizeWsKey(ledgerWorkspaceRoot ?? "");
      poolEntries = readPoolEntries(busHomeForSeat)
        .filter((e) => e.agentId === agentId && (want === "" || normalizeWsKey(e.workspace) === want));
    } catch {
      /* 池读失败不抛（标注是增强非依赖） */
    }
    for (const c of candidates) {
      if (c.report !== true) continue;
      const seat = seatNameOfTag({ dutyRows, poolEntries, tag: typeof c.session_tag === "string" ? c.session_tag : "", agentId });
      if (seat !== null) c.seat = seat;
    }
  };
  return annotateReportSeats;
}
