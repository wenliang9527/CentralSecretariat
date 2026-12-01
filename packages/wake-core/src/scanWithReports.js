// scanWithReports.js — 唤醒扫描**单入口**（P2 结构批；t-0122 假接线的结构解）。
//
// t-0116（筛选层）→t-0117（投递层）→t-0122（触发层）三连的根因是同一个：判据在库里、接线在
// 消费者，各消费者自行拼装扫描循环——「有没有调用」永远只有真实事件流能验。本入口把「扫一段
// 增量 → 产出任务候选＋完成回报候选」收拢为一次调用；消费者只剩两件事：喂 hydrate/gate，消费
// 返回的 reports。返回值带 `_fromScanWithReports: true` 调用凭证——下游可断言拒绝自行拼装的数组。
//
// 语义（与桥 selectCandidates/zcode 面板扫描循环对齐，零行为变更）：
//   · 水位去重（≤lastSeq 跳过，maxSeq 汇报）；· created 行 taskId 去重（injectedTaskIds＋批内）；
//   · completed 行 = 潜在回报候选：hydrate 后 classify===reportHit（delegator=agentId）→ reports；
//     其余终态行计 done；· unresolved（外置 payload 取不到）不猜；· gate 消费者特有门控
//     （S1 自产/S2 幽灵/已投已认领等）在 hydrate **之前**跑（省 IO），返回 "skip" 即跳过。

import { TARGET, classify, REPORT_TERMINAL_EVENTS, TERMINAL_TASK_EVENTS } from "./filter.js";

/**
 * @param {object} params
 * @param {object[]} params.events 增量行（原始台账行，含 kind/seq/task_id/agent_id/payload|payload_ref）
 * @param {string} params.agentId 本机 agent_id（report 判据 delegator===agentId）
 * @param {number} [params.lastSeq] 水位（≤ 者跳过）
 * @param {Set<string>|string[]} [params.injectedTaskIds] 已投/已见 taskId 去重集
 * @param {(row: object, event: object|null) => "hit"|"self"|"ghost"|"other"|"skip"} [params.gate]
 *        消费者特有门控（缺省＝无门控）；"hit" 计入 hits，"skip" 静默跳过，其余进对应计数
 * @param {(row: object) => object|null} [params.hydrate] 外置 payload 解析（返回 null＝不可用 → unresolved）
 * @returns {{hits: object[], reports: object[], reportEvents: Map<string, object>,
 *            self: number, ghost: number, other: number, duplicates: number, unresolved: number,
 *            done: number, maxSeq: number, stats: object, _fromScanWithReports: true}}
 */
export function scanWithReports({ events, agentId, lastSeq, injectedTaskIds, gate, hydrate }) {
  const rows = Array.isArray(events) ? events : [];
  const seen = injectedTaskIds instanceof Set ? injectedTaskIds : new Set(injectedTaskIds ?? []);
  const hits = [];
  const reports = [];
  const reportEvents = new Map();
  const stats = { scanned: 0, staleSeq: 0, notCreated: 0, duplicates: 0 };
  let self = 0, ghost = 0, other = 0, unresolved = 0, done = 0, hit = 0;
  let maxSeq = Number.isFinite(lastSeq) ? lastSeq : 0;

  for (const row of rows) {
    stats.scanned += 1;
    const seq = Number(row?.seq);
    if (Number.isFinite(seq) && seq > maxSeq) maxSeq = seq;
    if (Number.isFinite(seq) && Number.isFinite(lastSeq) && seq <= lastSeq) {
      stats.staleSeq += 1;
      continue;
    }
    // 回报候选行：四终态共入口（t-0148 C1/P1-①——completed 专属分支废止，failed/cancelled/expired
    // 不再被吞成 done；REPORT_TERMINAL_EVENTS 四终态、hydrate 后判 delegator）。done 恒计全部
    // 终态行（t-0148 C2 择一：done 语义＝终态行数，reportHit 行也计入）。
    if (REPORT_TERMINAL_EVENTS.has(row.kind)) {
      done += 1;
      // ⚠ 行源警示（t-0157 复检 P1-甲）：终态行的 session_tag 是 finishTerminal 盖的**承办者** tag
      // （非委派方）——消费者不得把它当委派真据读；委派方真据走 filter.js selectCandidates
      // ＋delegationTags 映射路径（trackTaskStatus 同模式）。
      // gate 同样适门回报行（t-0157 批「开始」2026-11-22）：此前回报行绕过 gate——面板 state.sent
      // 永远拦不住已投回报＝每轮重入发送窗（t-0150/0152/0154 旧单每分钟重放实弹）＋游标楔死在
      // 首条回报之前（新事件全盲）。gate 只认 "skip" 短路——created 分支的 self/ghost/hit 判据
      // 对回报行无意义（row.agent_id 是 lease_owner 非 delegator），放行进 hydrate/classify。
      if (typeof gate === "function" && gate(row, null) === "skip") continue;
      const event = typeof hydrate === "function" ? hydrate(row) : row;
      if (event === null || typeof event !== "object") {
        unresolved += 1;
        continue;
      }
      if (classify(event, agentId) === TARGET.reportHit) {
        reports.push(row);
        reportEvents.set(typeof row.task_id === "string" ? row.task_id : "", event);
      }
      continue;
    }
    if (TERMINAL_TASK_EVENTS.has(row.kind)) {
      done += 1;
      continue;
    }
    if (row.kind !== "task.created") {
      stats.notCreated += 1;
      continue;
    }
    const taskId = typeof row.task_id === "string" ? row.task_id : "";
    if (taskId !== "" && seen.has(taskId)) {
      stats.duplicates += 1;
      continue;
    }
    const gateVerdict = typeof gate === "function" ? gate(row, null) : "hit";
    if (gateVerdict === "skip") continue;
    if (gateVerdict === "self") {
      self += 1;
      continue;
    }
    if (gateVerdict === "ghost") {
      ghost += 1;
      continue;
    }
    if (taskId !== "" && gateVerdict === "hit") seen.add(taskId); // 同批次内也去重（与桥原版对齐：仅命中行入集）
    const event = typeof hydrate === "function" ? hydrate(row) : row;
    if (event === null || typeof event !== "object") {
      unresolved += 1;
      continue;
    }
    const cls = classify(event, agentId);
    if (cls === TARGET.hit) {
      hit += 1;
      hits.push(row);
    } else if (cls === TARGET.unresolved) {
      unresolved += 1;
    } else {
      other += 1;
    }
  }

  return {
    hits,
    reports,
    reportEvents,
    hit,
    self,
    ghost,
    other,
    duplicates: stats.duplicates,
    unresolved,
    done,
    maxSeq,
    stats: { scanned: stats.scanned, staleSeq: stats.staleSeq, notCreated: stats.notCreated },
    _fromScanWithReports: true,
  };
}
