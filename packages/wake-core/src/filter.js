// filter.js — 唤醒判定核（P2 结构批单核化：自 dsh-agent-bus-bridge/src/filter.js 原样迁入＋并入
// renderTrigger（原 config.js）。判定语义零变更——回归基线＝桥 test/filter.test.mjs（薄壳同源跑）＋
// 本包 test/gate.test.mjs 守门三件。
//
// 判定依据全部来自盘上事实（桥 filter.js 原注释保留）：
//   · `task.created` 行顶层的 agent_id 是**创建方**（delegator），不是委派对象；
//   · 委派对象在 `payload.to`（server/src/bus.ts opDelegate）；payload > 512B 会外置（payload_ref），
//     未 hydrate 无法判定对象——**不许猜**（unresolved）。
//   · 完成回报唤醒（项目本位 v1.1 批⑤·t-0114 实测缺口）：task.completed 且 payload.delegator=本机
//     ——「你委派的单完成了」。t-0122 实证：判据在库里、接线在消费者＝假接线（触发层同构病第三犯），
//     故本包另提供 scanWithReports 单入口（接线一并收拢，见 scanWithReports.js）。

/** 判定一条事件是否指向本机 agent。 */
export const TARGET = {
  /** payload.to 命中本机 agent_id */
  hit: "hit",
  /** payload.to 是别人 */
  other: "other",
  /** 事件不是任务事件 */
  notCreated: "not-created",
  /** 回报唤醒：四终态（completed/failed/cancelled/expired）且 payload.delegator=本机——
   *  「你委派的单有结果了」（t-0148 C3 常量拆分：不再写死 completed 单态） */
  reportHit: "report-hit",
  /** 事件是 task.created 但 payload 取不到（外置文件缺失/损坏）→ 无法判定 */
  unresolved: "unresolved",
};

/** 判定一条事件归属（纯函数）。 */
export function classify(event, agentId) {
  if (event === null || typeof event !== "object") return TARGET.notCreated;
  // 回报：delegator=本机的四终态行（K1：payload.summary 是收据，顺路带回——failed/cancelled/expired
  // 行 payload 无 summary，renderTriggers 判空自然缩文案）。t-0148 C4：expired 双语义——知情投递
  // （本函数）与 created 清洗（TERMINAL_TASK_EVENTS/trackTaskStatus）是两条独立机制。
  if (REPORT_TERMINAL_EVENTS.has(event.kind)) {
    const payload = event.payload;
    if (payload === null || typeof payload !== "object") return TARGET.notCreated;
    return payload.delegator === agentId ? TARGET.reportHit : TARGET.notCreated;
  }
  if (event.kind !== "task.created") return TARGET.notCreated;
  const payload = event.payload;
  if (payload === null || typeof payload !== "object") return TARGET.unresolved;
  const to = payload.to;
  if (typeof to !== "string" || to === "") return TARGET.unresolved;
  return to === agentId ? TARGET.hit : TARGET.other;
}

/**
 * 筛出一轮该投的候选（v1 骨架原样：水位去重＋taskId 去重；report 候选见 scanWithReports）。
 * taskId 声明前置（L1 t-0116 阻断项教训：引用先于声明＝穿透 catch 跳过 saveState 的死锁形态）。
 */
export function selectCandidates({ events, agentId, lastSeq, injectedTaskIds, delegationTags }) {
  const seen = injectedTaskIds instanceof Set ? injectedTaskIds : new Set(injectedTaskIds ?? []);
  const tags = delegationTags !== null && typeof delegationTags === "object" ? delegationTags : null;
  const candidates = [];
  const unresolved = [];
  const stats = { scanned: 0, staleSeq: 0, notCreated: 0, other: 0, unresolved: 0, duplicateTask: 0, hit: 0, reportHit: 0 };
  let maxSeq = Number.isFinite(lastSeq) ? lastSeq : 0;
  for (const event of events) {
    stats.scanned += 1;
    const seq = Number(event?.seq);
    if (Number.isFinite(seq) && seq > maxSeq) maxSeq = seq;
    const taskId = typeof event.task_id === "string" ? event.task_id : "";
    // 委派方真据归档（t-0157 复检 P1-甲修·方案 A；P-s3 路由消费 2026-11-23 #4 批升级双字段）：
    // created 行 session_tag/session_id＝**委派方**当值 tag＋会话——终态行的 session_tag 是承办者
    // 盖的（御史实弹 8/8 委派-终态对全相异），不得充委派方。映射由消费者持久持有（桥 runtime，
    // trackTaskStatus 同模式），先于 stale 剔除记账（增量扫描里 created 行常已消费，靠映射跨 scan
    // 记忆）。sessionId 服务路由直达（回报投回委派方会话，跳过 duty/池表按当前占用猜——t-0151
    // 投窗病根），tag 服务 seat 标注。旧 string 形状（升级窗口残留）消费端兼容取 tag。
    if (event.kind === "task.created" && tags !== null && taskId !== "" && typeof event.session_tag === "string" && event.session_tag !== "") {
      tags[taskId] = {
        tag: event.session_tag,
        sessionId: typeof event.session_id === "string" ? event.session_id : "",
      };
    }
    if (Number.isFinite(seq) && Number.isFinite(lastSeq) && seq <= lastSeq) {
      stats.staleSeq += 1;
      continue;
    }
    const verdict = classify(event, agentId);
    if (verdict === TARGET.notCreated) {
      stats.notCreated += 1;
      continue;
    }
    if (verdict === TARGET.reportHit) {
      // 回报候选：不做 taskId 去重也不进 seenTasks（completed 每 task 恰一次，水位去重足够）。
      // kind 随行（P-s1 判据层·御批「全部完成」2026-11-22）：renderTriggers 按终态区分文案——
      // 四态扩后 expired 单恒写「已完成」是误导（拟案 v1 §1.2 立项时的既定项）。
      stats.reportHit += 1;
      const summary = typeof event.payload?.summary === "string" ? event.payload.summary : "";
      // session_tag/session_id 行源＝delegationTags 映射里的 created 行委派方真据（t-0157 复检
      // P1-甲修·方案 A＋P-s3 路由消费 #4）；映射未及＝空串不标不路由（宁缺毋错——**不回落终态行**：
      // 那是承办者 tag，回落即 P1-甲 复辟，行源变异 M4 钉此）。旧 string 映射值（升级窗口）取 tag。
      const entry = tags !== null && taskId !== "" ? tags[taskId] : undefined;
      const delegatorTag = typeof entry === "string" ? entry : typeof entry?.tag === "string" ? entry.tag : "";
      const delegatorSid = typeof entry === "object" && entry !== null && typeof entry.sessionId === "string" ? entry.sessionId : "";
      candidates.push({ seq, taskId, trigger: null, report: true, summary, kind: event.kind, session_tag: delegatorTag, session_id: delegatorSid });
      continue;
    }
    if (verdict === TARGET.unresolved) {
      stats.unresolved += 1;
      unresolved.push({ seq, taskId });
      continue;
    }
    if (verdict === TARGET.other) {
      stats.other += 1;
      continue;
    }
    if (taskId !== "" && seen.has(taskId)) {
      stats.duplicateTask += 1;
      continue;
    }
    if (taskId !== "") seen.add(taskId);
    stats.hit += 1;
    candidates.push({ seq, taskId, trigger: null, payloadRef: typeof event.payload_ref === "string" ? event.payload_ref : "" });
  }
  return { candidates, unresolved, maxSeq, stats };
}

/** 出现这些事件后，该任务的补投就失去意义（含 claimed＝已被认领；t-0148 C3：claimed 非终态
 *  但「补投失去意义」语义正确——本集供 trackTaskStatus/pendingVerdict 补投判定，不当回报判据用）。
 *  t-0149 P1-②：补 task.expired（A10 回收）——否则 created+expired 同批白醒。 */
export const TERMINAL_TASK_EVENTS = new Set(["task.claimed", "task.completed", "task.failed", "task.cancelled", "task.expired"]);

/** 回报判据专用四终态子集（t-0148 C3：由 TERMINAL_TASK_EVENTS 派生过滤 claimed——两个集合
 *  语义不同，不得合并复用；claimed 行 payload 现无 delegator，但将来 server 加字段也不误报）。
 *  server finishTerminal 统一 emit 四终态、payload 恒带 delegator（bus.ts:655-665 一手核）。 */
export const REPORT_TERMINAL_EVENTS = new Set([...TERMINAL_TASK_EVENTS].filter((k) => k !== "task.claimed"));

/** 把一批事件里的任务终态收进内存表（就地更新；乱序/重读保护：只接受更靠后的终态）。 */
export function trackTaskStatus(map, events) {
  for (const event of events ?? []) {
    if (event === null || typeof event !== "object") continue;
    if (!TERMINAL_TASK_EVENTS.has(event.kind)) continue;
    const taskId = typeof event.task_id === "string" ? event.task_id : "";
    if (taskId === "") continue;
    const seq = Number(event.seq);
    const nextSeq = Number.isFinite(seq) ? seq : null;
    const prev = map[taskId];
    if (prev !== undefined && prev.seq !== null && nextSeq !== null && nextSeq < prev.seq) continue;
    map[taskId] = { status: event.kind, seq: nextSeq };
  }
  return map;
}

/**
 * 判一条待补投是否还值得投。
 * allowTerminal（L1 t-0117 阻断项修法·收敛版）：回报候选的信息就是「它终态了」——「已终态→不必
 * 叫醒」语义只对 created 候选成立。仅 report 路径传 true，判据集中此处不散落三个 if。
 */
export function pendingVerdict(map, taskId, opts = {}) {
  const allowTerminal = opts !== null && typeof opts === "object" && opts.allowTerminal === true;
  const hit = map === null || typeof map !== "object" ? undefined : map[taskId];
  if (hit === undefined || hit === null) return { drop: false };
  if (allowTerminal) return { drop: false, status: hit.status, seq: hit.seq };
  return { drop: true, status: hit.status, seq: hit.seq };
}

/** 触发词渲染（模板占位替换；自桥 config.js 迁入）。 */
export function renderTrigger(template, { seq, taskId, workspace, workspaceRoot }) {
  return String(template)
    .split("{workspaceRoot}")
    .join(workspaceRoot ?? "")
    .split("{workspace}")
    .join(workspace ?? "")
    .split("{seq}")
    .join(String(seq))
    .split("{taskId}")
    .join(String(taskId));
}

/** 给候选补触发词（ledger＝本批候选所属账；report 候选用回报文案）。 */
/** 回报文案的终态动词表（P-s1 判据层：四态扩后文案按 kind 区分——expired 说「已完成」是误导）。 */
export const REPORT_VERBS = {
  "task.completed": "已完成",
  "task.failed": "已失败",
  "task.cancelled": "已取消",
  "task.expired": "已被 A10 回收（查产物落盘，按章程 §8.6 补账）",
};

export function renderTriggers(candidates, template, ledger = {}, titles = null) {
  const workspace = typeof ledger.name === "string" ? ledger.name : "";
  const workspaceRoot = typeof ledger.workspaceRoot === "string" ? ledger.workspaceRoot : "";
  const ledgerKey = typeof ledger.key === "string" ? ledger.key : "";
  const titlesMap = titles instanceof Map ? titles : null;
  return candidates.map((c) => ({
    ...c,
    trigger:
      c.report === true
        ? `【总线回报】你委派的 ${c.taskId} ${REPORT_VERBS[c.kind] ?? "已完成"}${c.seat ? `［委派身份=${c.seat}］` : ""}（workspace=${workspace || workspaceRoot || "?"}）${c.summary ? `——回执：${c.summary}` : ""}。请 bus_status 收 delegated_updates 并决定下一步。`
        : renderTrigger(template, { seq: c.seq, taskId: c.taskId, workspace, workspaceRoot, taskTitle: titlesMap ? titlesMap.get(c.taskId) ?? "" : "" }),
    ledgerKey,
    workspace,
    workspaceRoot,
  }));
}

/** 合并触发词里最多列几个 task_id，超出写「等 N 条」。 */
const MAX_MERGED_IDS = 5;

/** 把 N≥2 条待补投渲染成一条触发词（v1 条款 B；替换顺序：{workspaceRoot} 先于 {workspace}——后者是前者前缀）。 */
export function renderMergedTrigger(pending, template, ledger = {}) {
  const rows = Array.isArray(pending) ? pending : [];
  const seqs = rows.map((row) => Number(row?.seq)).filter((n) => Number.isFinite(n));
  const seqFrom = seqs.length > 0 ? Math.min(...seqs) : 0;
  const seqTo = seqs.length > 0 ? Math.max(...seqs) : 0;
  const ids = rows.map((row) => (typeof row?.taskId === "string" ? row.taskId : "")).filter((id) => id !== "");
  const shown = ids.slice(0, MAX_MERGED_IDS).join("、");
  const idText = ids.length > MAX_MERGED_IDS ? `${shown} 等 ${ids.length} 条` : shown;
  return String(template)
    .split("{workspaceRoot}")
    .join(typeof ledger.workspaceRoot === "string" ? ledger.workspaceRoot : "")
    .split("{workspace}")
    .join(typeof ledger.name === "string" ? ledger.name : "")
    .split("{n}")
    .join(String(rows.length))
    .split("{seqFrom}")
    .join(String(seqFrom))
    .split("{seqTo}")
    .join(String(seqTo))
    .split("{taskIds}")
    .join(idText);
}
