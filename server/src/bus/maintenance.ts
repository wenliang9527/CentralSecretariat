// maintenance.ts — scan 四块值守子逻辑（bus.ts 拆分步 7：细案 §49/§103 可选尾款兑现）
//
// ⚠️ 注入依赖的命令函数（有副作用：建单/改状态/emit/finishTerminal——池乙纠「不称纯函数」）。
// 返回值只表达控制流：leaseExpire/chainRedirect 返回 true＝「已处置，任务级 continue」（原
// scan 内 continue 短路流的函数化等价）；nudge/idleTtl 无短路（void）。应用顺序由 scan 主循环
// （留守 bus.ts）定：①leaseExpire → ①b chainRedirect → ①c nudge → ② idleTtl——顺序即语义
// （①命中后 ①b/①c/② 不可再见该 task，与原 continue 流严格一致）。
// 失败/重放语义：无新异常面（建单/emit/finishTerminal 行为逐字保留）；重放恢复面不变——
// 断租通知单/催办单仍靠 applyEventToTasks 重放 task.created 水合（lease_notice 顶层标记纪律照旧）。
// 逐字纪律的边界（细案 §103 预告「真重构超出逐字零改安全区」，仅此三形）：
//   ① `if (cond) { … continue; }` → `if (!cond) return false; … return true;`（控制流反转）
//   ② ② 块内 `if (hasTerminalEvidence) continue;` → `return;`（② 是任务循环末块，等价）
//   ③ 块首原位注释随块迁移，scan 原位留一行路标
// deps 直收 emit/finishTerminal 实体引用（不走 ix() 舱口——本件 wire 在 events 之后，
// 无 ops-task 的装配序约束；ops-task 走 ix() 系因其 wire 先于 events）。
// 锚随迁 6 发（MUT-44-6/45-1/45-2/45-5/45-11/45-12——from×to 双对齐：MUT-6 from 换反转后实际行＋
// to 换语义等价变异体，45 五发 from 按新缩进对齐——「from 零改」初注不实，左相 t-0436 P2-2 纠）；MUT-45-3 在
// ①c-撤销面段（每工作区一遍，非任务循环四块）留守 bus.ts 不迁。
import { DEFAULTS, SCHEMA_VERSION } from "../store.js";
import type { ChainInfo, ChainVia, EventKind, Principal, Task, TerminalStatus, VerdictFinding } from "../store.js";
import type { Runtime, WorkspaceCtx } from "../bus.js";
import { listPools } from "../pool.js";
import { isTerminal } from "./util.js";

export interface MaintenanceDeps {
  rt: Runtime;
  nowFn: () => number;
  emit: (ctx: WorkspaceCtx, partial: { kind: EventKind; agent_id: string; ide?: string; model?: string; run_id?: string; task_id?: string; session_tag?: string; session_id?: string; chain_owner?: string; chain_via?: ChainVia; chain?: ChainInfo; lease_notice?: boolean; payload?: Record<string, unknown> }) => unknown;
  finishTerminal: (ctx: WorkspaceCtx, task: Task, terminal: TerminalStatus, payload: Record<string, unknown>, agent: Principal, sessionTag?: string, chainNext?: { kind: "review" | "rework"; intent?: string; findings?: VerdictFinding[] }) => Task | null | undefined;
  systemPrincipal: () => Principal;
}

export function wireMaintenance(deps: MaintenanceDeps) {
  const { rt, nowFn, emit, finishTerminal, systemPrincipal } = deps;

  // ① lease 过期 → ready（非终态；清 active_files；epoch 不变）＋ 断租通知单（受方）＋ 断租通报单（派方）。
  // 返回 true＝已处置（scan 主循环 continue——①b/①c/② 不可再见该 task）。
  function leaseExpire(ctx: WorkspaceCtx, task: Task, now: number): boolean {
    if (!((task.status === "claimed" || task.status === "working") && (task.lease_expires ?? 0) < now)) return false;
      const prevOwner = task.lease_owner ?? "";
      // 修红单 t-0205（P1-2）：**清 holder_sid 前抄存**原持有会话——holder_sid 是展示字段随租约
      // 清空（硬约束 2 方案 A），不留存则「断租催办受方＝原租约持有者会话」（§3.6 末条）的真据
      // 在转 ready 这一刻永久丢失（t-0204 检单 §二实测探针）。落账走 task.lease_expired payload
      // （applyEventToTasks 重放恢复），旧事件无键＝守卫式向后兼容不写（宁缺毋错）。
      const lastHolderSid = task.holder_sid;
      task.status = "ready";
      task.lease_owner = undefined;
      task.lease_expires = undefined;
      task.holder_session = undefined; // 展示字段随租约清空（接管/过期语义不变，硬约束 2 方案 A）
      task.holder_sid = undefined;
      if (lastHolderSid !== undefined) task.last_holder_sid = lastHolderSid;
      task.nudge_clock_at = now; // 修红单 t-0205（P2-3）：断租转 ready＝催办计时基重开（见字段注释）
      task.active_files = [];
      emit(ctx, { kind: "task.lease_expired", agent_id: "system", task_id: task.task_id, payload: { prev_owner: prevOwner, ...(lastHolderSid !== undefined ? { last_holder_sid: lastHolderSid } : {}) } });
      // 断租当场通知（#2，2026-12-01 常政批御史卷三条·第二条；左相 t-0391 L1 revise 吸收）：
      // 旧态＝断租后任务回 ready 无任何主动信号打到原持有人（stall_warnings 有 10 分钟盲窗）。
      // 修＝**系统建一张断租通知单**（nudge 单同构：parent_id、TTL=nudgeTtlMs、system delegator；
      // **lease_notice:true 与 ①c 链催办分账**——左相 P1-1 实证通知单占 ①c 计数池会把链单催办
      // 从 2 次削到 1 次、首催 300s→1110s（重领 p50 3.8min/p90 16.8min 的单真要等催办），故 ①c
      // 两 filter 排除 lease_notice，两套语义分别计数；撤销面仍按 nudge===true 收口零改动）。
      // **故意不做忙席闸**（P2-1 口径注记）：断租是既成事实，延后通知无意义——与 ①c「催了也白催」
      // 的闸不同宗，勿「对齐」掉。prevOwner 空（理论不可达，防御守卫）不建。
      if (prevOwner !== "") {
        const hasInflightNotice = [...ctx.tasks.values()].some((t) => t.nudge === true && t.parent_id === task.task_id && !isTerminal(t.status));
        if (!hasInflightNotice) {
          const liveSid = lastHolderSid !== undefined && (rt.duty.duty.some((d) => d.session_id === lastHolderSid) || listPools(rt.home).some((p2) => p2.occupancy.some((o) => o.session_id === lastHolderSid)));
          const noticeIntent = `【断租通知】你认领的 ${task.task_id} 租约已过期（未按时续租），任务已回 ready——请重新认领接手（认领后立即 bus_progress 起租）；无法接手时勿操作，等待人工处置`;
          let noticeId = rt.seq.nextTaskId();
          while (ctx.tasks.has(noticeId)) noticeId = rt.seq.nextTaskId();
          const noticeTask: Task = {
            task_id: noticeId,
            workspace_root: ctx.root,
            parent_id: task.task_id, // 撤销/溯源面用（①c-撤销面按 nudge===true + parent_id 撤）
            depth: task.depth,
            status: "ready",
            intent: noticeIntent,
            delegator: "system",
            delegatee: prevOwner,
            ...(liveSid && lastHolderSid !== undefined ? { to_sid: lastHolderSid } : {}),
            lease_epoch: 0,
            active_files: [],
            ttl: DEFAULTS.nudgeTtlMs, // 15min 自灭——通知是提醒非待办（与催办单同款口径，t-0205 P2-2）；
            // 自灭后若源单仍无人接且为链内单，①c 催办 5min 计时基兜底（两级自洽，御史 t-0390 P3-1 语义）
            created_at: rt.isoNow(),
            last_activity_ms: nowFn(),
            nudge_clock_at: nowFn(),
            owner_history: [],
            artifacts: [],
            nudge: true,
            lease_notice: true, // 左相 t-0391 P1-1：与 ①c 链催办分账的关键标记——**必须进 Task 对象**并经
            // applyEventToTasks 重放恢复（只写 payload 重启后失效，通知单与催办单不可区分）
            schema_version: SCHEMA_VERSION,
          };
          ctx.tasks.set(noticeId, noticeTask);
          emit(ctx, {
            kind: "task.created",
            agent_id: "system",
            task_id: noticeId,
            lease_notice: true, // 左相 t-0391 P2：审计标记走**事件顶层**（payload 会外置 >512B，外置后顶层仍在——与 chain_owner 同款纪律），重放恢复面依赖
            payload: {
              intent: noticeIntent,
              to: prevOwner,
              ...(liveSid && lastHolderSid !== undefined ? { to_sid: lastHolderSid } : {}),
              ttl_ms: DEFAULTS.nudgeTtlMs,
              depth: task.depth,
              parent_id: task.task_id,
              nudge: true,
              lease_notice: true, // 审计区分（与 ①c 链催办单同 nudge 机制面、不同触发点；payload 兜底份）
              nudge_source: task.task_id,
            },
          });
        }
      }
      // 甲案受众修正（2026-12-03 常政御批「批准」，左相 t-0421 P1-3）：断租通报单给**派单方**——
      // 受方死/忙时「报给受方＝报给死者」（通知面受众写死受方的结构性洞），派方得知晓断租以便复核
      // 改派。system/自派（delegator=system 或 =prevOwner）不建；与受方通知单同构（nudge+lease_notice
      // 双标记——分账/撤销面/告警①豁免全沿用），TTL 15min 自灭，每源单恰一张（按 delegatee 去重）。
      const noticeToDelegator = task.delegator !== "system" && task.delegator !== prevOwner ? task.delegator : undefined;
      if (
        noticeToDelegator !== undefined &&
        ![...ctx.tasks.values()].some((t) => t.nudge === true && t.lease_notice === true && t.parent_id === task.task_id && t.delegatee === noticeToDelegator && !isTerminal(t.status))
      ) {
        const delegatorIntent = `【断租通报】你派给 ${prevOwner} 的 ${task.task_id} 租约已断（已通知原持有者重领），任务回 ready——长时间无人重领可复核改派或撤单`;
        let dNoticeId = rt.seq.nextTaskId();
        while (ctx.tasks.has(dNoticeId)) dNoticeId = rt.seq.nextTaskId();
        const dNoticeTask: Task = {
          task_id: dNoticeId,
          workspace_root: ctx.root,
          parent_id: task.task_id, // 撤销/溯源面同款（①c-撤销面按 nudge===true + parent_id 撤）
          depth: task.depth,
          status: "ready",
          intent: delegatorIntent,
          delegator: "system",
          delegatee: noticeToDelegator,
          lease_epoch: 0,
          active_files: [],
          ttl: DEFAULTS.nudgeTtlMs, // 15min 自灭——通报是提醒非待办（与受方通知单同款口径）
          created_at: rt.isoNow(),
          last_activity_ms: nowFn(),
          nudge_clock_at: nowFn(),
          owner_history: [],
          artifacts: [],
          nudge: true,
          lease_notice: true,
          schema_version: SCHEMA_VERSION,
        };
        ctx.tasks.set(dNoticeId, dNoticeTask);
        emit(ctx, {
          kind: "task.created",
          agent_id: "system",
          task_id: dNoticeId,
          lease_notice: true, // 审计标记走事件顶层（同受方通知单纪律——payload 会外置，顶层恒在）
          payload: {
            intent: delegatorIntent,
            to: noticeToDelegator,
            ttl_ms: DEFAULTS.nudgeTtlMs,
            depth: task.depth,
            parent_id: task.task_id,
            nudge: true,
            lease_notice: true,
            lease_notice_kind: "delegator", // 与受方通知单（缺省＝holder）区分的审计键
            nudge_source: task.task_id,
          },
        });
      }
    return true;
  }

  // ①b 批 1（v4 §3.3.5 to_sid 时限降级）：链单在 ready 且带 to_sid、超时无人认领 → 分级降级。
  // 三档（stage）：0→1 改指链主会话（无链主 sid 则清 to_sid 降 agent 级定向）＋留痕；
  // 1→2 末级：清 to_sid、标 chain_stalled、留痕（告警由 stallWarningsOf 现算，不落盘）。
  // 只在 ready 态动作：已认领＝有人在干，降级会打断执手。催办属批 1b，此处不发。
  // 修红单 t-0205（P2-3）：本分支 emit(task.chain_redirect) 会刷 last_activity_ms（applyEventToTasks
  // 同步）——催办计时基改用 nudge_clock_at（不被 ①b 刷新），见 ①c。
  // 返回 true＝已降级（scan 主循环 continue——①c/② 不可再见该 task）。
  function chainRedirect(ctx: WorkspaceCtx, task: Task, now: number): boolean {
    if (!(task.status === "ready" && task.chain !== undefined && task.to_sid !== undefined && !task.chain_stalled)) return false;
      const chainAge = now - task.last_activity_ms;
      if (!(chainAge > rt.chainToSidTimeoutMs)) return false;
      const stage = task.chain.stage ?? 0;
      const rootOwnerAgent = task.delegator;
      if (stage < 1) {
        const ownerSid = task.chain.owner_sid;
        const nextSid = ownerSid !== undefined && ownerSid !== "" ? ownerSid : undefined;
        const nextAgent = rootOwnerAgent !== "" ? rootOwnerAgent : task.delegatee;
        task.chain = { ...task.chain, stage: 1 };
        if (nextSid === undefined) delete task.to_sid;
        else task.to_sid = nextSid;
        task.delegatee = nextAgent;
        emit(ctx, { kind: "task.chain_redirect", agent_id: "system", task_id: task.task_id, payload: { stage: 1, to_sid: nextSid ?? null, to: nextAgent, reason: "to_sid_timeout", waited_ms: chainAge } });
      } else {
        task.chain = { ...task.chain, stage: 2 };
        task.chain_stalled = true;
        delete task.to_sid;
        emit(ctx, { kind: "task.chain_redirect", agent_id: "system", task_id: task.task_id, payload: { stage: 2, to_sid: null, to: task.delegatee, chain_stalled: true, reason: "to_sid_timeout_final", waited_ms: chainAge } });
      }
    return true;
  }

  // ①c 批 1b（自主链 v4 §3.6 自动催办）：链内自愈的机器动作。触发面＝**链内单与定向单**（甲案
  // 扩面 2026-12-03，见下方扩面注；chain 在飞含首单与接续单）建单后未认领或断租后未重领满
  // 5 分钟（链面可配 chain_nudge_timeout_ms，定向面 directed_nudge_timeout_ms 默认 30min）；
  // 三闸＝每单 ≤2 次＋间隔 ≥3 分钟（chain_nudge_interval_ms）＋忙席不打扰（受方持有其他租约
  // 时顺延下一窗口——催了也白催还添噪声，v4 P2-1 真账 15 单等待期过半受方在忙）。催办单：
  // created 行记 system＋顶层 nudge:true，**不带 chain/chain_owner**（不继承链豁免——宰相层
  // 认领催办单仍被 P-3 拦＝㉕ 附断言；不占 owner 语义）；每源单至多 1 张在飞催办单。
  // 自动撤销（P2-2）：源单被重领或终态时总线撤销其名下催办单（task.cancelled 终态行留痕，
  // 复用既有 kind 零白名单增量；countPending 面不虚高——撤销后 ready 数回落）。
  // 修红单 t-0205（P1-2＋P2-3）：计时基改 nudge_clock_at（建单/断租转 ready 时刻，**不被
  // ①b chain_redirect 刷新**——旧基 last_activity_ms 被 ①b 每次 emit 刷掉，带 to_sid 链单
  // 首次催办实测延到 18min，检单 §三 P2-3）；「原持有者会话」真据＝last_holder_sid（scan ①
  // 清 holder_sid 前抄存）→ holder_sid（历史在飞残值）→ chain.owner_sid（开链人会话兜底）。
  // 甲案扩面（2026-12-03 常政御批「批准」承左相 t-0421 他案一）：①c 从链单扩到**定向单**——
  // 超时无人接手的自愈全套（催办/撤销/忙席顺延/预算分账）现成，放开闸即复用；阈值独立 30min
  // （rt.directedNudgeTimeoutMs，可配 directed_nudge_timeout_ms）；另加「每受方同时在飞定向催办
  // ≤2」防洪水闸（DEFAULTS.directedNudgeMaxInflightPerSeat——非链定向单占比 384/403，无上限＝
  // 受方被催办淹没）。系统单（delegator=system）与断租通知单不催。
  // 无短路（void）：不满足各闸自然落空返回，后续 ② 照常判定（与原流一致）。
  function nudge(ctx: WorkspaceCtx, task: Task, now: number): void {
    if (!(!task.nudge && task.lease_notice !== true && (task.chain !== undefined || (task.delegatee !== undefined && task.delegator !== "system")) && (task.status === "ready" || task.status === "claimed" || task.status === "working"))) return;
      const isChain = task.chain !== undefined;
      const nudgeTimeoutMs = isChain ? rt.chainNudgeTimeoutMs : rt.directedNudgeTimeoutMs;
      const claimedNow = task.lease_owner !== undefined && task.lease_owner !== "";
      // 催办计时基准（t-0205 修）：nudge_clock_at＝建单时刻（claim 时重置清空，见 opClaim）或断租
      // 转 ready 时刻（scan ①）或断点让出时刻（opProgress→blocked 段借道）——都是「无人接手起算」
      // 的真起点且不被 ①b 刷新；claimed/working 态＝租约到期点（断租后未重领——租约未到期不计时
      // ＝不催活跃单）。
      const idleBase = claimedNow ? (task.lease_expires ?? now) : (task.nudge_clock_at ?? task.last_activity_ms);
      const idleMs = now - idleBase;
      if (idleMs > nudgeTimeoutMs) {
        // 每受方同时在飞定向催办 ≤2（甲案防洪水闸——只闸定向面；链面沿用「每源单 1 张在飞」不变）
        const seatCapOk =
          isChain ||
          [...ctx.tasks.values()].filter((t) => t.nudge === true && t.lease_notice !== true && t.parent_id !== task.task_id && t.delegatee === task.delegatee && !isTerminal(t.status)).length <
            DEFAULTS.directedNudgeMaxInflightPerSeat;
        const inflightNudges = [...ctx.tasks.values()].filter((t) => t.nudge === true && t.lease_notice !== true && t.parent_id === task.task_id && !isTerminal(t.status)); // P1-1(t-0391)：断租通知单分账，不占链催办配额
        if (seatCapOk && inflightNudges.length === 0) {
          const doneNudges = [...ctx.tasks.values()].filter((t) => t.nudge === true && t.lease_notice !== true && t.parent_id === task.task_id); // 同上分账
          const nudgedCount = doneNudges.length;
          const lastAt = doneNudges.reduce((mx, t) => Math.max(mx, t.last_activity_ms), 0);
          if (nudgedCount < DEFAULTS.chainNudgeMaxPerTask && (nudgedCount === 0 || now - lastAt >= rt.chainNudgeIntervalMs)) {
            // 忙席不打扰（P2-1）：受方持有其他租约（claimed/working 且 lease_owner=受方）时顺延下一窗口
            const busyElsewhere = [...ctx.tasks.values()].some((t) => t.task_id !== task.task_id && !isTerminal(t.status) && (t.status === "claimed" || t.status === "working") && t.lease_owner === task.delegatee);
            if (!busyElsewhere) {
              // 断租催办受方＝原租约持有者会话（§3.6 末条）。修红单 t-0205（P1-2，检单 §二）：
              // claimedNow=true 分支在生产结构性不可达（scan① 先清 lease_owner ⇒ ①c 恒走 false 路径；
              // 且 claimed 态 idleBase=lease_expires 未来时刻 idleMs 恒负）——真据必须在 **false 路径**
              // 从 last_holder_sid（scan① 清 holder_sid 前抄存）取。选择序：
              //   断租后 ready（false 路径）→ last_holder_sid（原持有者会话真据）
              //   claimed/working（true 路径，防御性保留）→ holder_sid 残值 → chain.owner_sid 兜底
              // live（duty/pool 在值）才带 to_sid，否则降 agent 级（宁缺毋错）。
              let nudgeTo: string | undefined = task.delegatee;
              let nudgeToSid: string | undefined;
              const brokeLease = claimedNow || task.last_holder_sid !== undefined;
              const candidateSid = claimedNow
                ? (task.holder_sid !== undefined ? task.holder_sid : (task.chain !== undefined && task.chain.owner_sid !== undefined ? task.chain.owner_sid : undefined))
                : task.last_holder_sid;
              const live = candidateSid !== undefined && (rt.duty.duty.some((d) => d.session_id === candidateSid) || listPools(rt.home).some((p2) => p2.occupancy.some((o) => o.session_id === candidateSid)));
              if (live && candidateSid !== undefined) nudgeToSid = candidateSid;
              // A-2 文案修（2026-11-30 常政裁案一「删急停指向」）：旧文案教受方「急停（cancel 级联认链）」，
              // 但 cancel 闸只认建单方（opCancel：task.delegator !== p.agent_id → NOT_DELEGATOR）——催办单
              // delegator=system，受方照做必被拒：全史 2 次触发 2 次事故（t-0217/t-0219 真实回执在台账）。
              // 新文案只教做得到的动作：认领接手／无法接手时勿操作等人工（急停能力不删——建单方/链主仍可 cancel，
              // 只是催办文案不再向无权者提及；链主失联兜底＝stall_warnings 提醒面＋人工转达）。
              const nudgeIntent = task.chain !== undefined
                ? `【催办】链单 ${task.task_id}（root ${task.chain.root_id}）${brokeLease ? "租约已断" : "建单后"}无人接手已超 ${Math.round(nudgeTimeoutMs / 60000)} 分钟——请认领接手（认领后立即 bus_progress 起租；无法接手时勿操作，等待人工处置）；第 ${nudgedCount + 1}/${DEFAULTS.chainNudgeMaxPerTask} 次催办`
                : `【催办】定向单 ${task.task_id}（派单 ${task.delegator}）${brokeLease ? "租约已断" : "建单后"}无人接手已超 ${Math.round(nudgeTimeoutMs / 60000)} 分钟——请认领接手（认领后立即 bus_progress 起租；无法接手时勿操作，等待人工处置）；第 ${nudgedCount + 1}/${DEFAULTS.chainNudgeMaxPerTask} 次催办`;
              let nudgeId = rt.seq.nextTaskId();
              while (ctx.tasks.has(nudgeId)) nudgeId = rt.seq.nextTaskId();
              const nudgeTask: Task = {
                task_id: nudgeId,
                workspace_root: ctx.root,
                parent_id: task.task_id, // 撤销/溯源面用；非链级联（nudge 单不带 chain，级联按 chain/parent 排除 nudge）
                depth: task.depth,
                status: "ready",
                intent: nudgeIntent,
                delegator: "system",
                delegatee: nudgeTo,
                ...(nudgeToSid !== undefined ? { to_sid: nudgeToSid } : {}),
                lease_epoch: 0,
                active_files: [],
                // 修红单 t-0205（P2-2）：催办单 TTL＝15min（DEFAULTS.nudgeTtlMs），显著小于源单 A10
                // TTL（1h）——旧值与源单同 1h，恒先于源单被回收＋「每源单 1 张在飞」占满名额，
                // chainNudgeMaxPerTask:2 实测退化恒 1 次（检单 §三 P2-2 定谳）。
                ttl: DEFAULTS.nudgeTtlMs,
                created_at: rt.isoNow(),
                last_activity_ms: nowFn(),
                nudge_clock_at: nowFn(), // 修红单 t-0205：催办单自身计时基（撤销面/验收用）
                owner_history: [],
                artifacts: [],
                nudge: true,
                schema_version: SCHEMA_VERSION,
              };
              ctx.tasks.set(nudgeId, nudgeTask);
              emit(ctx, {
                kind: "task.created",
                agent_id: "system",
                task_id: nudgeId,
                payload: {
                  intent: nudgeIntent,
                  to: nudgeTo,
                  ...(nudgeToSid !== undefined ? { to_sid: nudgeToSid } : {}),
                  ttl_ms: DEFAULTS.nudgeTtlMs,
                  depth: task.depth,
                  parent_id: task.task_id,
                  nudge: true,
                  nudge_source: task.task_id,
                  ...(task.chain !== undefined ? { chain_root: task.chain.root_id } : {}), // 甲案扩面：定向单无链根可带（省 payload 字节）
                },
              });
            }
          }
        }
      }
  }

  // ② 空闲 TTL（A10：自最后一次 task.* 事件起算）→ 终态 expired。
  // L1 t-0168 吸收·防再打守卫（2026-11-23 真机实锚：t-0168 completed(1133) 后 03:54 又被 A10 打
  // expired(1251)）＋ t-0173 考据吸收·判据源换台账（治标 4.3）：原判据读 ctx.stream.events＝
  // **被 replay 按 event_id 去重的投影**——GlobalSeq 回退时代撞车的 completed 行（e1133）恰不
  // 在其中＝守卫有实测绕过路径（考据 §2.4 最小复现）。台账 terminal 行是 append-only 真据、
  // 独立于事件重放（t-0168 的 completed 行 seq 1133 全程在盘）——「信台账」就信到底。
  // 无短路（void）；hasTerminalEvidence 早退原为任务级 continue——② 是末块，return 等价。
  function idleTtl(ctx: WorkspaceCtx, task: Task, now: number): void {
    if (!(now - task.last_activity_ms > task.ttl)) return;
    const hasTerminalEvidence = ctx.ledger.hasTerminalEvidence(task.task_id);
    if (hasTerminalEvidence) return;
    task.status = "expired";
    task.lease_owner = undefined;
    task.lease_expires = undefined;
    task.holder_session = undefined;
    task.active_files = [];
    finishTerminal(ctx, task, "expired", { idle_ttl_ms: task.ttl }, systemPrincipal());
  }

  return { leaseExpire, chainRedirect, nudge, idleTtl };
}
