// wake-core.mjs — 值守判读共享核心（2026-11-26 v2 合并批，从 codex/opencode/kimi 三 wake 器抽取的唯一真相源）
//
// 纪律（御史 L2 评估 P1 收口）：
//   · 本库只收三器真正同源的部分：尾部读取／roster／游标对账＋hydrate-classify 三重抑制／CUE 拼装；
//   · hydrate/classify **保留 import bridge**（plugins/dsh-agent-bus-bridge/src），禁止把 bridge 源码抄进本库
//     （防「三份副本变四份」——池章京甲 P1 补 D）；
//   · 席位出口（codex queue／opencode prompt API／kimi HTTP）不进本库——那是各 kind 私有知识，归总管席位表实现。
//
// RLY-01（Phase 2 线 A②，2026-12-07）：**持久投递面**——judgeSeat 的 pendingTasks 除尾窗扫描外，
// 并入 outbox 里本席本 ws 的未结清投递（pending/attempted）。尾窗是**读取窗口**，outbox 是**投递
// 状态**；值守器停机 200+ 事件把 created 行挤出尾窗后，outbox 仍记得该投。四层防重一律不动：
// outbox 只是把「哪些单该投」的来源补齐，settled/busyHold/退避门/清口照旧逐层过滤（补强非替换）。
// 回滚开关 wake_outbox_enabled:false → 调用方传 outboxTasks 为空，退回纯尾窗模式。
//
// 实证底座（三器头部注释段的排障地图，抽库后在此延续）：
//   · 会话/线程发现双写转义（codex rollout 头 \\ 双写须先还原）、64KB 头＋正则抽键；
//   · opencode 两套 CLI 两套存储／MSYS_NO_PATHCONV／/api 前缀／SPA fallback；
//   · kimi：doc.duty 键（非 rows）／isKimiSessionId 主判（routable 是 dsh 形状口径会误杀）／
//     duty sid 现役性（t-0285/0286「窗口不可见」事故：换会话点卯未刷新 sid＝投递成功但窗口不可见）；
//   · cue 纪律跨 IDE 通用：点名单号＋命令式（不点名会被模型当咨询回一轮）；GBK mojibake 禁 shell 内联。
import fs from "node:fs";
import path from "node:path";
import { hydrate } from "../../plugins/dsh-agent-bus-bridge/src/scan.js";
import { outboxPendingOf, TERMINAL_TASK_STATUS } from "./wake-outbox.mjs";
export { outboxPendingOf, TERMINAL_TASK_STATUS };
import { TARGET, classify } from "../../plugins/dsh-agent-bus-bridge/src/filter.js";

export const TAIL_BYTES = 64 * 1024;
export const TAIL_MAX_LINES = 200;

export function readJson(p) { try { return JSON.parse(fs.readFileSync(p, "utf8")); } catch { return undefined; } }

/** state.json 活跃定向单补扫：尾窗漏掉旧 created 时兜底，字段不全按不可读降级。 */
function activeStateTasksOf(busDir) {
  const doc = readJson(path.join(busDir, "state.json"));
  if (!doc || !Array.isArray(doc.tasks)) return { tasks: [], warning: "state.json 不可读" };
  const tasks = doc.tasks.filter((t) => t && typeof t.task_id === "string" && typeof t.status === "string" && typeof t.delegatee === "string");
  return { tasks, warning: undefined };
}

/** ws 归一（t-0363）：反斜杠→斜杠、小写、去尾斜杠。空/非串→空串（调用方据此判「无值」）。 */
export function normWsKey(p) { return String(p ?? "").replace(/\\/g, "/").toLowerCase().replace(/\/+$/, ""); }

/** 台账尾部行（截半行丢弃）＋最大 seq——三器同款 */
export function readTailRows(ledger) {
  let text = "";
  const fd = fs.openSync(ledger, "r");
  try {
    const st = fs.fstatSync(fd);
    const start = Math.max(0, st.size - TAIL_BYTES);
    const len = st.size - start;
    const buf = Buffer.alloc(len);
    fs.readSync(fd, buf, 0, len, start);
    text = buf.toString("utf8");
  } finally { fs.closeSync(fd); }
  const nl = text.lastIndexOf("\n");
  if (nl >= 0) text = text.slice(0, nl);
  const rows = [];
  let max = 0;
  for (const line of text.split("\n")) {
    if (line.trim() === "") continue;
    try {
      const row = JSON.parse(line);
      rows.push(row);
      if (Number.isFinite(row.seq) && row.seq > max) max = row.seq;
    } catch { /* 坏行跳过 */ }
  }
  return { rows: rows.slice(-TAIL_MAX_LINES), max };
}

/**
 * roster：seats＋principals＋**本工作区**池占用的 agent_id（system 恒含）。
 *
 * t-0363 分 ws 化（左相 2026-11-30，堂议卷 §2.1 坑二）：旧版把**所有** identity-pools 文件的
 * occupancy 一律并进一个 Set，与 ws 无关。后果：A 项目账里出现 B 项目 agent 的建单时，
 * 幽灵判据（S2 `!roster.has(row.agent_id)`）会把它当合法事件——跨项目幽灵防护形同失效。
 *
 * 现口径：
 *   · seats.json / principals.json 是**全局**编制与身份证，不分 ws——照旧全收（这是对的：
 *     同一 agent 在别处有席，不改变它「是个真身份」这一事实）；
 *   · identity-pools 按文件顶层 workspace_key 过滤，只收**本 ws** 的池占用；
 *   · ws 省略（undefined）时保持旧行为全收——向后兼容，让不关心 ws 的调用方不受影响。
 *
 * @param {string} HOME 总线家目录
 * @param {string} [ws] 本工作区根；省略＝不分 ws（旧语义）
 */
export function loadRoster(HOME, ws) {
  const set = new Set(["system"]);
  const seats = readJson(path.join(HOME, "seats.json"));
  if (seats && Array.isArray(seats.seats)) for (const s of seats.seats) if (typeof s?.agent_id === "string") set.add(s.agent_id);
  const principals = readJson(path.join(HOME, "principals.json"));
  if (principals && Array.isArray(principals.principals)) for (const p of principals.principals) if (typeof p?.agent_id === "string") set.add(p.agent_id);
  // ws 归一：null＝不分 ws（旧语义）；空串视同无值也归 null（防「传了空串就把名册清空」）
  const wantWs = ws === undefined || ws === null ? null : (normWsKey(ws) === "" ? null : normWsKey(ws));
  try {
    const poolDir = path.join(HOME, "identity-pools");
    for (const f of fs.readdirSync(poolDir)) {
      if (!f.endsWith(".json")) continue;
      const pool = readJson(path.join(poolDir, f));
      // 分 ws 时：池文件 workspace_key 缺失/不符 ⇒ 该文件占用不计入本 ws 名册（不猜、不兜底全收）
      if (wantWs !== null && normWsKey(pool?.workspace_key) !== wantWs) continue;
      const stack = [pool];
      while (stack.length) {
        const v = stack.pop();
        if (v === null || typeof v !== "object") continue;
        if (Array.isArray(v)) { stack.push(...v); continue; }
        for (const [k, vv] of Object.entries(v)) {
          if ((k === "agent_id" || k === "occupant") && typeof vv === "string" && vv !== "") set.add(vv);
          else if (vv !== null && typeof vv === "object") stack.push(vv);
        }
      }
    }
  } catch { /* 无池目录 → 跳过 */ }
  return set;
}

/** CUE 拼装（跨 IDE 通用纪律：点名单号＋命令式；④＝给人看的收尾要求——t-0283 教训＋常政「看不懂」反馈） */
/** 投递 cue 附 intent 摘要（mimo 建议②，2026-12-01 常政「没有就开工」）：intent 全文要等 claim 后
 * 才可见——认领动作的关键要求若只写在 intent，执行席按下认领键那一刻读不到（t-0394/0392 三轮实弹
 * 实证的结构性互斥，见 dispatch-intent-invisible-before-claim）。修＝cue 附各单 intent 头（≤100 字、
 * 最多前 3 单防洪水）。三级取头：①行内 payload.intent（内联）②events/<payload_ref> 外置文件
 * ③payload-digests.jsonl 的 intent_head（GC 摘要——#20 面正好复用）。全部读不到＝不附（宁缺毋错）。 */
export function intentHeadsOf(rows, tasks, busDir, ws, maxTasks = 3, headLen = 100) {
  const heads = new Map();
  const wanted = tasks.slice(0, maxTasks);
  // GC 摘要图一次读入（无文件＝空）
  const digestMap = new Map();
  try {
    const df = path.join(busDir, "events", "payload-digests.jsonl");
    for (const line of fs.readFileSync(df, "utf8").split("\n")) {
      if (line.trim() === "") continue;
      try { const r = JSON.parse(line); if (r && r.event_id) digestMap.set(String(r.event_id), r); } catch { /* 坏行跳过 */ }
    }
  } catch { /* 无摘要文件 */ }
  const byTask = new Map();
  for (const r of rows) {
    if (r.kind === "task.created" && typeof r.task_id === "string" && wanted.includes(r.task_id)) byTask.set(r.task_id, r);
  }
  const squeeze = (t) => String(t).replace(/\s+/g, " ").trim().slice(0, headLen);
  for (const tid of wanted) {
    const row = byTask.get(tid);
    if (row === undefined) continue;
    let head = "";
    const pl = row.payload;
    if (pl && typeof pl.intent === "string" && pl.intent !== "") head = squeeze(pl.intent);
    else if (typeof row.payload_ref === "string" && row.payload_ref !== "") {
      // 外置文件（写侧统一正斜杠；存量反斜杠兼容归一）
      try {
        const pf = path.join(busDir, String(row.payload_ref).split("\\").join("/"));
        const v = JSON.parse(fs.readFileSync(pf, "utf8"));
        if (v && typeof v.intent === "string" && v.intent !== "") head = squeeze(v.intent);
      } catch { /* 外置读不到 → 降级摘要 */ }
      if (head === "") {
        const eid = String(row.payload_ref || "").replace(/^events\//, "").replace(/\.json$/, "");
        const dg = digestMap.get(eid);
        if (dg && typeof dg.intent_head === "string" && dg.intent_head !== "") head = squeeze(dg.intent_head);
      }
    }
    if (head !== "") heads.set(tid, head);
  }
  return heads;
}

export function buildCue({ agent, ws, since, seq, tasks, intentHeads }) {
  const headOf = (tid) => {
    const h = intentHeads instanceof Map ? intentHeads.get(tid) : undefined;
    return h ? `（${h}）` : "";
  };
  const extra = tasks.length > (intentHeads instanceof Map ? intentHeads.size : 0) ? "等" : "";
  const tasksTxt = tasks.length > 0
    ? `，定向单：${tasks.slice(0, 3).map((t) => t + headOf(t)).join("、")}${tasks.length > 3 ? ` 等 ${tasks.length} 单` : ""}${extra === "等" && tasks.length <= 3 ? "（部分单摘要不可得）" : ""}`
    : "";
  const todoTxt = tasks.length > 0
    ? `用 bus_claim 认领上述定向单并按单办理（认领后立即 bus_progress 续租）；`
    : `仅处置命中本席位或自营范围的事项，`;
  return (
    `【总线唤醒·值守器自动注入，无人触发】${agent} 有定向新事件（新事件 seq=${seq}，自上次回执 ${since} 以来的增量）${tasksTxt}。固定剧本：\n` +
    `①bus_status（显式传 workspace_root="${String(ws).replace(/\\/g, "/")}"，since=${since}）读骨架档；\n` +
    `②${todoTxt}超界只留一句 cue 待接续；\n` +
    `③一两句话收尾；\n` +
    `④收尾后另起一段，用两三句大白话向窗口读者交代：来了什么活、办了什么、结果如何（少用单号术语；说给人听的，勿写进 bus_complete）。\n` +
    `禁止：单验收面之外的不可逆操作（如未经单验收要求的 git 提交、重启）；单验收明列的提交/操作按单办理（t-0482 批常政裁：施工类单「独立提交」是验收面，禁令不得反噬验收）。`
  );
}

export function writeCursor(cursorPath, obj) {
  fs.mkdirSync(path.dirname(cursorPath), { recursive: true });
  fs.writeFileSync(cursorPath, JSON.stringify(obj));
}

/**
 * 判读单席（三器判读段的唯一实现）：游标对账＋首装存量扫描＋尾部增量三重抑制。
 * 返回 {action:'idle'|'dry'|'deliver', line?, cue?, seq?, tasks?, cursor?}
 *   idle   → line 已含「无命中」文案；游标已前移（dry 模式不写）
 *   dry    → cue 全文（对账 diff 用：总管 dry 与旧三器 dry 同账同判逐行可比）
 *   deliver→ cue＋seq＋tasks＋cursor（调用方先写游标挂 pending，再 discover＋deliver；失败下轮 pending 重投）
 * 仅判读域异常 throw（调用方席级 catch）；台账不存在由调用方全局级处理。
 */
/**
 * 【t-0469 实弹补漏】把**台账已终态**的单从待投面剔除。
 *
 * 为什么必须单列一个函数：投前终态闸首版只过滤了 outboxTasks，而僵尸还有**第二条路**——
 * 游标里挂着的 pendingTasks。清口判据（doneIds/claimedIds）只读 64KB/200 行尾窗，历史终态单的
 * terminal 行早已滑出窗口 → `pendingTasks.every(done||claimed)` 恒假 → pending 永不清 → 每轮重投。
 * 实锚：修完 outbox（投递面 open=0）后值守器日志仍在报 seq=3539、tasks=t-0072…t-0395 共 40 余单
 * 在 27min 退避循环里——来源正是游标，不是 outbox。**先证来源再修，别拿「outbox 已干净」当修好了。**
 *
 * 返回 { kept, dropped }：kept 保留（非终态或台账查无此单＝宁重投不丢单），dropped 剔除（已终态）。
 */
export function pruneTerminalTasks(taskIds, taskStatusOf) {
  if (!Array.isArray(taskIds) || taskStatusOf === undefined || taskStatusOf.size === 0) {
    return { kept: Array.isArray(taskIds) ? taskIds : [], dropped: [] };
  }
  const kept = [];
  const dropped = [];
  for (const tid of taskIds) {
    if (TERMINAL_TASK_STATUS.has(taskStatusOf.get(tid))) dropped.push(tid);
    else kept.push(tid);
  }
  return { kept, dropped };
}

export function judgeSeat({ busDir, ws, agent, cursorPath, principalCursor, dry, tail, roster, presenceMs, nowMs, outboxTasks = [], outboxProblems = [], taskStatusOf = new Map() }) {
  const cursorPrev = readJson(cursorPath);
  const { rows, max } = tail;
  let mainSeq, pending, pendingTasks;
  /** t-0469：本轮被终态闸剔除的 task_id（三条来源：首装 stale／游标 pending／outbox） */
  const terminalDroppedAcc = [];
  // 声明提前到函数顶部：idle/dry 分支在下方 merge 段之前就要返回它（TDZ 会抛
  // "Cannot access before initialization"——锚 ⑪ 实弹抓到过）
  const terminalDropped = terminalDroppedAcc;
  if (cursorPrev === undefined) {
    // 首装：不回放历史，只扫存量定向待办（task.created 且未终态）
    const done = new Set();
    const hits = [];
    for (const row of rows) {
      if (/^task\.(completed|failed|cancelled|expired)$/.test(row.kind ?? "") && typeof row.task_id === "string") done.add(row.task_id);
      if (row.kind !== "task.created") continue;
      if (row.agent_id === agent) continue;
      if (!roster.has(row.agent_id)) continue;
      const { event, payloadState } = hydrate(busDir, row);
      if (payloadState === "unavailable") continue;
      if (classify(event, agent) === TARGET.hit && typeof row.task_id === "string") hits.push({ taskId: row.task_id, seq: row.seq });
    }
    const stale = hits.filter((h) => !done.has(h.taskId));
    mainSeq = max;
    pending = stale.length > 0 ? Math.max(...stale.map((h) => h.seq)) : null;
    pendingTasks = stale.map((h) => h.taskId);
    // t-0469：首装路径同样要过终态闸（stale 只减了尾窗内 done，历史终态单仍在）
    const prunedFirst = pruneTerminalTasks(pendingTasks, taskStatusOf);
    pendingTasks = prunedFirst.kept;
    terminalDroppedAcc.push(...prunedFirst.dropped);
    if (pendingTasks.length === 0) pending = null;
  } else {
    mainSeq = Number.isFinite(cursorPrev.seq) ? cursorPrev.seq : 0;
    pending = Number.isFinite(cursorPrev.pendingWakeSeq) ? cursorPrev.pendingWakeSeq : null;
    pendingTasks = Array.isArray(cursorPrev.pendingTasks) ? cursorPrev.pendingTasks : [];
    // ── t-0469 实弹补漏：游标 pendingTasks 也过终态闸 ─────────────────────────────────────
    // 这是僵尸的**第二条路**（也是实测唯一仍在漏的那条）：outbox 修好后 daemon 日志仍在报
    // seq=3539 tasks=t-0072…t-0395。根因＝下方清口判据只读 64KB/200 行尾窗，历史终态单的
    // terminal 行早滑出 → every(done||claimed) 恒假 → pending 永不清。剔干净后若为空，连
    // pendingWakeSeq 一并清（否则下游 isPendingReplay 会把一次空投当重投计进退避阶梯）。
    {
      const pruned = pruneTerminalTasks(pendingTasks, taskStatusOf);
      pendingTasks = pruned.kept;
      terminalDroppedAcc.push(...pruned.dropped);
      if (pendingTasks.length === 0 && pruned.dropped.length > 0) pending = null;
    }
    // 【155 支水位对账清口已废（t-0372 吞单实锚，2026-11-30）】原支「principalCursor≥pending → 清」
    // 的推演是「受方拉过档＝看过＝知情」——对 ready 未领单从不成立：digest holding 只列已认领单，
    // 受方拉档根本看不到 ready 单（t-0372 正例：御史拉档 cursor 抬到 2782、t-0372 created=2781 被
    // 支清掉候选后连 cue 都没收到过，御史侧还误判「非定向本席」）。其职能由两支取代：159 支
    // （claimed/terminal 真处理证据清口）＋活单重扫（「单活着」就持续低频催——催到认领或终态为止）。
    // 受方拉档不再构成清口理由。
    if (pending !== null && pendingTasks.length > 0) {
      // P2-3（御史 cdd2232 检收）：cursor 未达但 pending 单已全部终态 → 直接清——终态单重投无意义
      // （只给受方灌死单 cue；t-0291 重投噪音面实景）。终态判据＝尾部窗口内的 task.terminal 行。
      const doneIds = new Set(
        rows
          .filter((r) => /^task\.(completed|failed|cancelled|expired)$/.test(r.kind ?? "") && typeof r.task_id === "string")
          .map((r) => r.task_id)
      );
      // 2026-11-28 常政令（t-0344 滞后重复注入实景治理）：pending 单已全部 **claimed**（已有人接手
      // 在办）→ 同清。缺口原貌：清口原只有「拉档水位」与「全终态」两口——受方认领后办单期间
      // （claimed→terminal 的整个生命周期）值守器每轮重投死单 cue（御史办 t-0344 实弹 32 分钟，
      // 宿主 latest-wins 吞并发、回合结束吐最后一发＝办完收一条过期提醒＋一个空转唤醒回合）。
      // 认领判据＝事件流尾窗 task.claimed 行（不判 agent_id——单被任何人接走都不该再催本席）；
      // claimed 后退单（断租回 ready）且 claimed 行已滑出尾窗 → 回退重投面恢复（宁重投不丢单），
      // 行在尾窗内的退单静默面由断租催办单（批 S 既有防线）兜底。锚＝tools/test-wake-core-judge.mjs。
      const claimedIds = new Set(
        rows
          .filter((r) => r.kind === "task.claimed" && typeof r.task_id === "string")
          .map((r) => r.task_id)
      );
      if (pendingTasks.every((t) => doneIds.has(t) || claimedIds.has(t))) {
        mainSeq = Math.max(mainSeq, pending, principalCursor);
        pending = null;
        pendingTasks = [];
        // 清后走下方增量判读（pending===null 分支）——mainSeq 已前移，不会误投
      }
    }
  }

  let hitSeq = null;
  let hitTasks = [];
  // settled＝尾窗「已认领∪已终态」task_id 全集（增量 S4 白醒过滤＋活单重扫共用唯一判据源——
  // busyHold 的 terminalIds 单独算（它只减 terminal 不减别人认领的在途单）。
  const settled = new Set(
    rows
      .filter(
        (r) =>
          (r.kind === "task.claimed" || /^task\.(completed|failed|cancelled|expired)$/.test(r.kind ?? "")) &&
          typeof r.task_id === "string",
      )
      .map((r) => r.task_id),
  );
  // §4.4 busy 判据集（busyHold 专用：受方本人认领且未终态）
  const terminalIds = new Set(
    rows.filter((r) => /^task\.(completed|failed|cancelled|expired)$/.test(r.kind ?? "") && typeof r.task_id === "string").map((r) => r.task_id),
  );
  if (pending === null) {
    const newRows = rows.filter((r) => Number.isFinite(r.seq) && r.seq > mainSeq);
    let maxNew = mainSeq;
    // 2026-11-29 常政批（t-0358 白醒治理）：增量段补「同批已认领/终态过滤」——对齐桥 pendingVerdict
    // （tick.js「同批增量里 created 之后紧跟 claimed 的快任务：投出去也是白醒」）。缺口实锚：御史
    // 28 秒快接的单，值守器增量判读仍照投（桥/值守器双通道各一发）。语义与 e0a960d 清口一致：
    // 单被任何人接走都不再白醒；断租回 ready 的补投面由 server 断租催办兜底。settled 取全尾窗，
    // 游标单调前进保证不漏真新单。
    for (const row of newRows) {
      if (Number.isFinite(row.seq) && row.seq > maxNew) maxNew = row.seq;
      if (row.agent_id === agent) continue; // S1 自产
      if (!roster.has(row.agent_id)) continue; // S2 幽灵
      if (row.kind !== "task.created") continue;
      if (typeof row.task_id === "string" && settled.has(row.task_id)) continue; // S4 同批已认领/终态——白醒过滤
      const { event, payloadState } = hydrate(busDir, row);
      if (payloadState === "unavailable") continue;
      if (classify(event, agent) === TARGET.hit) { // S3 定向命中
        hitSeq = Number.isFinite(row.seq) ? row.seq : maxNew;
        if (typeof row.task_id === "string") hitTasks.push(row.task_id);
      }
    }
    // ── 活单重扫（t-0372 吞单实锚修，2026-11-30）────────────────────────────
    // 增量水位会被 principalCursor 对账抬高（opStatus cursor=拉档时台账 maxSeq，bus.ts:1581）——
    // created(seq≤水位) 的未领单从此永不入 newRows＝静默吞单（御史办 t-0371 期间拉档把 cursor 抬到
    // 2781，t-0372 created=2781 被吞：无 cue、无认领、值守器 idle——御史侧 Stop-hook 还误判
    // 「非定向本席」）。待办判据改为「单活着」（created 无 claimed 无 terminal，不管 seq 新旧）：
    // 尾窗活单重扫并入 hits。防重复面已有四层：settled（已认领/终态）＋busyHold（受方忙延投）＋
    // pending 退避门（3min 节流）＋清口（水位/终态/认领）。
    for (const row of rows) {
      if (row.kind !== "task.created") continue;
      if (row.agent_id === agent) continue; // S1 自产
      if (!roster.has(row.agent_id)) continue; // S2 幽灵
      if (typeof row.task_id !== "string" || settled.has(row.task_id)) continue; // 只重扫「活着」的单（settled＝已认领∪已终态唯一判据源）
      if (hitTasks.includes(row.task_id)) continue; // 增量段已命中，不重复
      const { event, payloadState } = hydrate(busDir, row);
      if (payloadState === "unavailable") continue;
      if (classify(event, agent) === TARGET.hit) {
        const s = Number.isFinite(row.seq) ? row.seq : maxNew;
        hitSeq = hitSeq === null ? s : Math.max(hitSeq, s);
        hitTasks.push(row.task_id);
      }
    }
    let stateScan;
    if (hitSeq === null) {
      stateScan = activeStateTasksOf(busDir);
      for (const t of stateScan.tasks) {
        if (t.status !== "ready" || t.delegatee !== agent || settled.has(t.task_id) || hitTasks.includes(t.task_id)) continue;
        hitTasks.push(t.task_id);
      }
      if (hitTasks.length > 0) hitSeq = Math.max(maxNew, mainSeq);
    }
    // RLY-01：尾窗无命中但 outbox 有未结清投递 → 照样要投（本件存在的理由就是这个分支）
    if (hitSeq === null && outboxTasks.length > 0) {
      const live = outboxTasks.filter((tid) => !settled.has(tid) && !(taskStatusOf.size > 0 && TERMINAL_TASK_STATUS.has(taskStatusOf.get(tid))));
      if (live.length > 0) {
        pendingTasks = live;
        hitSeq = Math.max(maxNew, mainSeq);
      }
    }
    if (hitSeq === null) {
      if (!dry) writeCursor(cursorPath, { seq: Math.max(maxNew, mainSeq, principalCursor), pendingWakeSeq: null });
      const warning = stateScan?.warning ? `；state.json 补扫降级（${stateScan.warning}）` : "";
      return { action: "idle", line: `无命中（mainSeq=${mainSeq} tailMax=${rows.length ? rows[rows.length - 1].seq : "-"}）${warning}`, terminalDropped };
    }
    mainSeq = Math.max(maxNew, mainSeq);
    pendingTasks = hitTasks;
  } else {
    // pending 场景也并活单重扫：等退避的旧 pending 单＋期间被吞的新活单一起投（tasks 合并去重）
    for (const row of rows) {
      if (row.kind !== "task.created") continue;
      if (row.agent_id === agent) continue;
      if (!roster.has(row.agent_id)) continue;
      if (typeof row.task_id !== "string" || settled.has(row.task_id) || pendingTasks.includes(row.task_id)) continue;
      const { event, payloadState } = hydrate(busDir, row);
      if (payloadState === "unavailable") continue;
      if (classify(event, agent) === TARGET.hit) hitTasks.push(row.task_id);
    }
    const stateScan = activeStateTasksOf(busDir);
    for (const t of stateScan.tasks) {
      if (t.status !== "ready" || t.delegatee !== agent || settled.has(t.task_id) || pendingTasks.includes(t.task_id)) continue;
      hitTasks.push(t.task_id);
    }
    if (hitTasks.length > 0) pendingTasks = [...new Set([...pendingTasks, ...hitTasks])];
    // t-0469：本支并入后统一再过一次终态闸（活单重扫 + 增量命中的来源都可能是历史单）
    {
      const pr = pruneTerminalTasks(pendingTasks, taskStatusOf);
      pendingTasks = pr.kept;
      terminalDroppedAcc.push(...pr.dropped);
      if (pendingTasks.length === 0) { pending = null; }
    }
  }

  // ── RLY-01 持久投递面并入（Phase 2 线 A②）：outbox 里未结清的投递是本席**确定的该投单** ────────
  // 并入点必须在 settled 算完之后（用同一判据源过滤：已认领/已终态的单不投）、busyHold 之前
  // （busy 期照样暂缓，四层防重语义不动）。outbox 的价值在于「created 行已滑出尾窗」时仍记得该投——
  // 这正是方案卷验收门「关闭值守器超过 200 条事件后恢复，定向单仍能投递」的落点。
  // 宁重投不丢单：outbox 里没有、尾窗里有的单由上方两条扫描负责；两来源并集去重。
  // 【t-0469 实弹 P1 修：投前终态判据】outbox 是**投递意图**，台账才是**事实**——两者会短暂不一致
  // （server ack 写盘失败/进程崩在 ack 前/旧版回填遗留）。settled 只看尾窗（64KB/200 行），历史终态
  // 单的 claimed/terminal 行早已滑出窗口，于是 settled 对它们恒为假＝僵尸单畅通无阻地被投出去
  // （mimo t-0389~0395 在 27min 退避循环里被反复拉起，就是这个洞）。故投前再拿 state.json 的
  // 任务终态核一遍：终态即跳过，并把该条就地记进本轮的 terminalDropped 供调用方落日志。
  if (outboxTasks.length > 0) {
    for (const tid of outboxTasks) {
      if (settled.has(tid)) continue; // 已认领/已终态（尾窗面）→ 不投
      if (taskStatusOf.size > 0 && TERMINAL_TASK_STATUS.has(taskStatusOf.get(tid))) {
        terminalDropped.push(tid); // ★投前终态闸（t-0469 病灶本体）
        continue;
      }
      if (!pendingTasks.includes(tid)) pendingTasks.push(tid);
    }
  }

  // §4.4 宁延勿抢·值守器版（2026-11-30 常政质询「正在工作怎么还能投递」——真缺陷：桥 dsh 通道
  // 既有探忙不投纪律（bridge.js resolveAgent probe.busy → code:"busy"），值守器五席却无 busy 概念，
  // t-0369 实景＝御史 busy 办 t-0368 的 7 分钟里照投 7 发。判据＝本账尾窗 claimed(agent) 行减 terminal
  // 集（名下有在途单＝busy）——busyHold 时游标不动（调用方拦投），busy 解除（终态落账）后下轮增量
  // 扫描自动补投。边界：跨 ws 在途不可见（各账独立）；claimed 行滑出尾窗＝busy 漏判（窗大＋退避门兜）。
  // 【2026-12-01 常政质询补第三判据·presence busy】「之前在工作啊？没接单也会有重投？」——t-0379
  // 实景：御史处理死单注入的 7 分钟（bus_claim 被拒/bus_status 查记，名下零 claimed）busyHold 判 idle，
  // 重投照放＝无单工作期盲区。总线早就在记在场：每个总线工具调用刷 last_seen_ms（tools.ts:479 +
  // http.ts:299），opStatus 落盘 principals.json（bus.ts:1582）——信号存在，值守器此前读不到。
  // 判据升级＝claimed 在途 ∨ presence 新鲜（last_seen_ms 距今 < PRESENCE_BUSY_MS，调用方传
  // presenceMs/nowMs；缺文件/缺字段/非数＝降级不判，宁重投不丢单）。
  // 【t-0380 左相检 P1-1 修·时序判据】「每次拦截都应当能被证明他确实在干活」：活动若早于单的
  // created＝那次活动不是为这张单在忙（受方刚收尾、新单随后到＝白等 180s——真账 13/219 单 6%
  // 误 hold 全落最活跃席，合计 26 分钟）。修＝活动须晚于本批最早活单的 created 才算「在处理相关
  // 事」；created 取不到（老 pending 行已滑出尾窗/行缺 ts）→ 退化为现行为（保守向，宁 hold 不误投）。
  // 【t-0380 左相检 P2-3 修·下界钳制】last_seen 在未来（跨机时钟偏移/改表）→ ageMs 为负恒小于
  // 阈值＝永久 hold——钳 ageMs≥0，负值＝不可信 → 不判（与降级同向）。
  // 【值守静音缺口修（2026-12-01 #2 实弹 t-0395 发现）】旧判据「有 claimed 行且单未终态」会把
  // 「认领→断租→单回 ready」的原 holder 判成永远 busy——断租单不终态（回池等重领），claimed 行永在
  // → 后续投递（含 #2 断租通知单）无限 ⏸＝「办完自动补投」永不触发（单在池子里，不在它手上）。
  // 收窄语义：claim 过的每单看**该席视角最后状态**——claimed（在手）且非终态才 busy；断租（其后出现
  // 同单 lease_expired）＝已回池，不算。重新认领会把状态打回 claimed（重领后再断租仍正确循环）。
  const myClaimLast = new Map();
  for (const r of rows) {
    if (typeof r.task_id !== "string") continue;
    if (r.kind === "task.claimed" && r.agent_id === agent) myClaimLast.set(r.task_id, "claimed");
    else if (r.kind === "task.lease_expired" && myClaimLast.get(r.task_id) === "claimed") myClaimLast.set(r.task_id, "broken");
  }
  const claimedBusy = [...myClaimLast.entries()].some(([tid, st]) => st === "claimed" && !terminalIds.has(tid));
  const createdTsOf = new Map(
    rows
      .filter((r) => r.kind === "task.created" && typeof r.task_id === "string" && Number.isFinite(Date.parse(r.ts)))
      .map((r) => [r.task_id, Date.parse(r.ts)]),
  );
  const createdCands = pendingTasks.map((t) => createdTsOf.get(t)).filter((ms) => Number.isFinite(ms));
  const pendingCreatedMs = createdCands.length > 0 ? Math.min(...createdCands) : null;
  const ageMs = Number.isFinite(presenceMs) && Number.isFinite(nowMs) ? nowMs - presenceMs : NaN;
  const busyProvesWork = pendingCreatedMs === null || presenceMs > pendingCreatedMs;
  const presenceBusy = Number.isFinite(ageMs) && ageMs >= 0 && ageMs < PRESENCE_BUSY_MS && busyProvesWork;
  const busyHold = claimedBusy || presenceBusy;

  const seq = pending ?? hitSeq;
  const cue = buildCue({ agent, ws, since: mainSeq, seq, tasks: pendingTasks, intentHeads: intentHeadsOf(rows, pendingTasks, busDir, ws) }); // mimo 建议②：认领前即见 intent 要求
  if (dry) return { action: "dry", line: `[dry] ${agent} 命中 seq=${seq}（pending=${pending}）——将投该席出口：\n${cue}`, terminalDropped };
  const cursor = { seq: mainSeq, pendingWakeSeq: seq, pendingTasks };
  // 甲案重投退避标记（2026-11-30 常政裁，t-0369 实景：未认领期每 60s 重投 7 连发堆窗口）：
  // isPendingReplay＝游标此前已挂同一 pending（本轮是重投非首投）——调用方据它做退避门
  // （首投不受限；重投节流在 processSeat，判据纯函数 pendingReplayGate 供锚测）。
  // replayCount＝该 pending 已实际放行的重投次数（游标 pendingReplayCount，2026-12-01 阶梯化）——
  // gate 据它算指数间隔（3→9→27min 封顶 30min），每多打断一次退得越远。
  const isPendingReplay = pending !== null && cursorPrev !== undefined && cursorPrev.pendingWakeSeq === seq;
  return {
    action: "deliver", cue, seq, tasks: pendingTasks, cursor, busyHold, claimedBusy, presenceBusy,
    terminalDropped,
    isPendingReplay,
    replayCount: isPendingReplay ? (Number.isFinite(cursorPrev?.pendingReplayCount) ? cursorPrev.pendingReplayCount : 0) : 0,
  };
}

/** presence busy 判据常量：受方 last_seen_ms 距今小于此＝可能正在回合中（处理注入/查记/值守）→
 *  暂缓投递。180s 与旧重投退避同量级：太紧会误判（查完即闲），太松起不到「正在忙」作用。 */
export const PRESENCE_BUSY_MS = 180 * 1000;

/** pending 重投退避门（纯函数，[L] 同款可测面）：重投距上次重投 < gap → 拦下本轮（游标不动，
 *  下轮再判）；首投（pendingPrev 为空/不同 seq）恒放行。根治上限受宿主无已读回执约束——本门只节流。
 *  【2026-12-01 常政批·阶梯化】恒定 3min 在受方长忙期仍每 3min 一发（t-0379 余响：第二发被宿主
 *  排队到办结后才吐出＝纯打断）——改指数间隔 3→9→27min 封顶 30min（replayCount 每实际放行一次 +1，
 *  游标记数；首投 count=0 → 3min）。首次重投保留「迟到几分钟」场景的救单能力，后续退远不打断。 */
export function pendingReplayGate({ pendingPrev, seq, lastReplayMs, replayCount }, nowMs, minGapMs = 3 * 60 * 1000, maxGapMs = 30 * 60 * 1000) {
  const isReplay = Number.isFinite(pendingPrev) && pendingPrev === seq;
  if (!isReplay) return { allow: true };
  const count = Number.isFinite(replayCount) && replayCount > 0 ? replayCount : 0;
  const gap = Math.min(minGapMs * 3 ** count, maxGapMs);
  const wait = gap - (nowMs - (Number.isFinite(lastReplayMs) ? lastReplayMs : -Infinity));
  return wait > 0 ? { allow: false, waitMs: wait, gapMs: gap } : { allow: true };
}
