// assertions.js — §5.2 五条纪律断言（A1–A5）＋健康度＋翻挡判定＋V3 封驳链／V4 覆奏双检／V5 心跳体检。
// 自 derive.js 抽件（2026-12-04 外审批拆分件③·右相自营；行为零变化＝字面搬运）。
import { ASSERTION_MODE, ASSERTION_META, LIMITS, TERMINAL } from "./core.js";
import { isHandoffIntent, ROUND_RE, isDualCheck } from "./intent.js";

function verdictOf(applicable, violated) {
  if (!applicable) return "N/A";
  return violated ? "RED" : "GREEN";
}

/**
 * 五条纪律断言。**纯函数、可单测**，输入 tasks，输出逐条裁定。
 *
 * 上线模式取自 ASSERTION_MODE：A1/A4 为 S1（静音），其余 S2（告警）。
 * verdict 仍如实给出 RED/GREEN；是否"计入总体健康度"由调用方按 mode 决定。
 *
 * @param {Map<string, object>} tasks
 * @returns {object[]} 每条 {id,name,mode,violates,verdict,detail,offenders,applicable}
 */
export function runAssertions(tasks) {
  const list = [...tasks.values()];
  const out = [];

  const emit = (id, verdict, detail, offenders = [], applicable = true) => {
    out.push({
      id,
      name: ASSERTION_META[id].name,
      mode: ASSERTION_MODE[id],
      violates: ASSERTION_META[id].violates,
      verdict,
      detail,
      offenders,
      applicable,
    });
  };

  // A1 御批可回放：**E 承接单**的 intent 必须带 [御批:已准] + [准奏:]。
  //
  // ⚠ 两个历史误报，都修在这里：
  //   ① 换制后日常走「堂议」用 [堂议]/[堂议#N]（改称前 [合议]/[合议#N]），
  //      只认 [廷议] 会让 A1 恒 N/A——N/A 是断言悄悄失效，比红更坏。
  //   ② **首审 T₀ 不是 E**：首审 intent 形如 `[廷议] 〈旨意〉…`，本来就不带御批/准奏
  //      （御批属于下游 E 承接单）。旧实现用 includes("[廷议]") 把 T₀、重报 R_k 一并命中，
  //      真机复现：-court 区 t-0010 首审被误判 RED（health.silent_red=1）。
  //      误报训练人忽略告警，比漏报更坏。
  // 故 E 的判据按旧卷 §6.10 文法：三前缀等价组开头（非 #N）且紧跟「执行」＝承接单。
  {
    const es = list.filter((t) => isHandoffIntent(t.intent));
    const bad = es.filter((t) => !/\[御批:已准/.test(t.intent) || !/\[准奏:/.test(t.intent));
    const applicable = es.length > 0;
    emit(
      "A1",
      verdictOf(applicable, bad.length > 0),
      applicable ? `${bad.length}/${es.length} 条承接单缺 [御批:已准] 或 [准奏:]` : "无 [堂议]/[合议]/[廷议] 承接单",
      bad.map((t) => t.task_id),
      applicable,
    );
  }

  // A2 封驳不超轮：同一 T₀ 下 [堂议#N]/[合议#N]/[廷议#N] 的最大 N ≤ 3
  {
    const rounds = list
      .map((t) => {
        const m = ROUND_RE.exec(t.intent ?? "");
        return m === null ? null : { id: t.task_id, n: Number(m[1]) };
      })
      .filter((x) => x !== null);
    const max = rounds.reduce((m, x) => Math.max(m, x.n), 0);
    const applicable = rounds.length > 0;
    emit(
      "A2",
      verdictOf(applicable, max > LIMITS.sealRejectMaxRounds),
      applicable ? `最大轮次 ${max}（上限 ${LIMITS.sealRejectMaxRounds}）` : "无 [堂议#N]/[合议#N]/[廷议#N] 重报",
      rounds.filter((x) => x.n > LIMITS.sealRejectMaxRounds).map((x) => x.id),
      applicable,
    );
  }

  // A3 修复不超轮：同一 parent 下 [覆奏修复] ≤ 1
  {
    const fixes = list.filter((t) => (t.intent ?? "").includes("[覆奏修复]"));
    const byParent = new Map();
    for (const f of fixes) {
      const k = f.parent_id ?? "(无parent)";
      byParent.set(k, (byParent.get(k) ?? 0) + 1);
    }
    const over = [...byParent.entries()].filter(([, n]) => n > LIMITS.fixMaxRounds);
    const applicable = fixes.length > 0;
    emit(
      "A3",
      verdictOf(applicable, over.length > 0),
      applicable ? `${fixes.length} 个修复任务，超限 parent ${over.length} 个` : "无 [覆奏修复] 任务",
      over.map(([k]) => k),
      applicable,
    );
  }

  // A4 双检后置：F₁/F₂ 的创建时间必须晚于同一 parent 下全部 W 的终态时间
  {
    const violations = [];
    let checked = 0;
    const groups = new Map();
    for (const t of list) {
      if (t.parent_id === undefined) continue;
      if (!groups.has(t.parent_id)) groups.set(t.parent_id, []);
      groups.get(t.parent_id).push(t);
    }
    for (const kids of groups.values()) {
      const checks = kids.filter((k) => isDualCheck(k.intent ?? ""));
      if (checks.length === 0) continue;
      const works = kids.filter((k) => !isDualCheck(k.intent ?? ""));
      const terminalWs = works.filter((w) => TERMINAL.has(w.status));
      if (terminalWs.length === 0) continue;
      checked += 1;
      const lastWTerminal = Math.max(...terminalWs.map((w) => Date.parse(w.terminal_at ?? 0) || 0));
      for (const c of checks) {
        const cAt = Date.parse(c.created_at ?? 0) || 0;
        if (cAt > 0 && cAt < lastWTerminal) violations.push(c.task_id);
      }
    }
    const applicable = checked > 0;
    emit(
      "A4",
      verdictOf(applicable, violations.length > 0),
      applicable ? `${violations.length} 个双检早于 W 终态（共 ${checked} 组）` : "无可判定的双检",
      violations,
      applicable,
    );
  }

  // A5 深度不越界：任一任务 depth ≤ 3
  {
    const deep = list.filter((t) => typeof t.depth === "number" && t.depth > LIMITS.maxDepthBudget);
    const maxDepth = list.reduce((m, t) => Math.max(m, typeof t.depth === "number" ? t.depth : 0), 0);
    const applicable = list.length > 0;
    emit(
      "A5",
      verdictOf(applicable, deep.length > 0),
      `实测最大 depth=${maxDepth}（预算 ${LIMITS.maxDepthBudget}，硬顶 ${LIMITS.maxDepthHard}）`,
      deep.map((t) => t.task_id),
      applicable,
    );
  }

  return out;
}

/**
 * 汇总健康度：**只计 S2 断言**（§5.3：S1 静音不进健康度）。
 * @param {object[]} assertions
 * @returns {{ok:boolean, red:number, green:number, na:number, silent_red:number}}
 */
export function healthOf(assertions) {
  let red = 0;
  let green = 0;
  let na = 0;
  let silentRed = 0;
  for (const a of assertions) {
    if (a.mode === "S1") {
      if (a.verdict === "RED") silentRed += 1;
      else if (a.verdict === "GREEN") green += 1;
      else na += 1;
      continue;
    }
    if (a.verdict === "RED") red += 1;
    else if (a.verdict === "GREEN") green += 1;
    else na += 1;
  }
  return { ok: red === 0, red, green, na, silent_red: silentRed };
}

/**
 * 翻挡判定（§5.3）：三条全满足才允许 S1 → S2。
 * @param {{markersFinalized:boolean, skillDistributed:boolean, realSampleSeen:boolean}} cond
 * @returns {{canFlip:boolean, missing:string[]}}
 */
export function canFlipToAlarm(cond) {
  const missing = [];
  if (!cond.markersFinalized) missing.push("提案标记文法定稿");
  if (!cond.skillDistributed) missing.push("SKILL v2 已落并全量分发");
  if (!cond.realSampleSeen) missing.push("真机堂议 E 实际带出两类标记");
  return { canFlip: missing.length === 0, missing };
}

// ── V3 封驳链 ─────────────────────────────────────────────────────────────

/**
 * 封驳链：按 reason 前缀分 体例/实质/敏感（§6.3 史-1）。
 * @param {Map<string, object>} tasks
 * @returns {{items:object[], counts:Record<string,number>, total:number}}
 */
export function deriveSealRejections(tasks) {
  const items = [];
  const counts = { 体例: 0, 实质: 0, 敏感: 0, 未分类: 0 };
  for (const t of tasks.values()) {
    if (t.status !== "failed") continue;
    const r = t.reason ?? "";
    if (!r.startsWith("封驳:") && !r.startsWith("敏感:")) continue;
    let style = "未分类";
    if (r.startsWith("封驳:体例:")) style = "体例";
    else if (r.startsWith("封驳:实质:")) style = "实质";
    else if (r.startsWith("敏感:")) style = "敏感";
    counts[style] += 1;
    items.push({ task_id: t.task_id, style, reason: r.slice(0, 200) });
  }
  return { items, counts, total: items.length };
}

// ── V4 覆奏双检 ───────────────────────────────────────────────────────────

/**
 * 双检视图：每组 parent 下 F₁/F₂ 是否齐、是否后置、是否通过。
 * @param {Map<string, object>} tasks
 * @returns {object[]}
 */
export function deriveDualCheck(tasks) {
  const groups = new Map();
  for (const t of tasks.values()) {
    if (t.parent_id === undefined) continue;
    if (!groups.has(t.parent_id)) groups.set(t.parent_id, []);
    groups.get(t.parent_id).push(t);
  }
  const out = [];
  for (const [parentId, kids] of groups) {
    const checks = kids.filter((k) => isDualCheck(k.intent ?? ""));
    if (checks.length === 0) continue;
    const works = kids.filter((k) => !isDualCheck(k.intent ?? ""));
    const terminalWs = works.filter((w) => TERMINAL.has(w.status));
    const lastWTerminal = terminalWs.length > 0
      ? Math.max(...terminalWs.map((w) => Date.parse(w.terminal_at ?? 0) || 0))
      : undefined;
    out.push({
      parent_id: parentId,
      works_total: works.length,
      works_terminal: terminalWs.length,
      checks: checks.map((c) => ({
        task_id: c.task_id,
        kind: (c.intent ?? "").includes("技术检") ? "技术检" : (c.intent ?? "").includes("需求检") ? "需求检" : "未知",
        status: c.status,
        created_at: c.created_at,
        late_enough: lastWTerminal === undefined || (Date.parse(c.created_at ?? 0) || 0) >= lastWTerminal,
      })),
      all_works_terminal: works.length > 0 && terminalWs.length === works.length,
    });
  }
  return out;
}

// ── V5 心跳体检 ───────────────────────────────────────────────────────────

/**
 * 心跳体检：租约剩余时间 + 疑似空转（连续 progress 无产物）。
 *
 * §3.4/R3 补丁：`bus_progress` 既报进度又续租约，所以"一直有 progress"
 * 不能证明活着——必须看有没有实际产物变化。
 *
 * @param {Map<string, object>} tasks
 * @param {object[]} events
 * @param {number} [nowMs] 注入当前时间（便于单测）
 * @returns {object[]}
 */
export function deriveHeartbeat(tasks, events, nowMs = Date.now()) {
  // 按任务聚合 progress 事件序列，判断连续无产物次数
  const progressByTask = new Map();
  for (const ev of events) {
    if (ev.kind !== "task.progress") continue;
    if (ev.task_id === undefined) continue;
    if (!progressByTask.has(ev.task_id)) progressByTask.set(ev.task_id, []);
    progressByTask.get(ev.task_id).push(ev);
  }

  const out = [];
  for (const t of tasks.values()) {
    if (TERMINAL.has(t.status)) continue;
    const claims = events.filter((e) => e.kind === "task.claimed" && e.task_id === t.task_id && e.agent_id === t.owner_history.at(-1));
    void claims;
    // 租约起点：最后一次 claimed 或最后一次 progress 的时刻；都没有则 created_at
    const seqs = progressByTask.get(t.task_id) ?? [];
    const lastActivityTs = t.last_progress_at ?? t.created_at;
    const lastMs = Date.parse(lastActivityTs ?? 0) || 0;
    const expiresMs = lastMs > 0 ? lastMs + LIMITS.leaseTtlMs : undefined;
    const remainingMs = expiresMs === undefined ? undefined : expiresMs - nowMs;

    // 空转判定：末尾连续 progress 都没有 artifact 且没有 files_added
    let idleTail = 0;
    for (let i = seqs.length - 1; i >= 0; i -= 1) {
      const p = seqs[i].payload ?? {};
      const hasArtifact = p.artifact !== undefined;
      const hasFiles = Array.isArray(p.files_added) && p.files_added.length > 0;
      if (hasArtifact || hasFiles) break;
      idleTail += 1;
    }

    out.push({
      task_id: t.task_id,
      status: t.status,
      lease_remaining_ms: remainingMs,
      expires_soon: remainingMs !== undefined && remainingMs < LIMITS.leaseTtlMs / 4,
      expired: remainingMs !== undefined && remainingMs <= 0,
      progress_count: seqs.length,
      idle_tail: idleTail,
      suspect_idle: idleTail >= 2, // 连续两次无产物 → 疑似空转
    });
  }
  return out;
}
