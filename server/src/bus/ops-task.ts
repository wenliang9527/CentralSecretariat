// ops-task.ts — 生命周期五 op（认领/进度/完成/失败/取消）（bus.ts 拆分步 4/5）
//
// factory 注入纪律同窗一：deps 解构同名＝函数体逐字零逻辑变更。
// deps 逐函数实测（dep-scan；t-0426 复核 P2-1 修订）：五 op 的 emit/finishTerminal 七处调用
// 全走 ix() 舱口（裸调 0 处——施工实录曾误写「裸调」，已改口）；home 实际经 rt.home。
// 实际注入：rt/nowFn/ix/resolveAndObserve/buildSK/findTaskFor/lease 三闸/inferAsTagIfSingle。
import { BusError } from "./errors.js";
import type {
  ClaimArgs,
  ClaimResult,
  ClientInfoSelfReport,
  CompleteArgs,
  CancelArgs,
  CancelResult,
  FailArgs,
  ProgressArgs,
  ProgressResult,
  Runtime,
  SkeletonDigest,
  TerminalResult,
  WorkspaceCtx,
} from "../bus.js";
import type { EventKind, ChainInfo, ChainVia, Principal, Task, VerdictFinding } from "../store.js";
import { DEFAULTS } from "../store.js";
import { listPools, normalizePoolWsKey } from "../pool.js";
import { imperialApprovalOf, sensitiveHitOf } from "./sensitive-gate.js";
import { assembleReceipt, hasVerdictHead, validateVerdictArgs } from "./verdict.js";
import { isTerminal, toForwardSlash, toPublicTask } from "./util.js";
import { guardClientPath } from "./path-guard.js";
import { ackOutboxForTask } from "./wake-outbox.js";
import { availableTagsOf, sessionOfTag, sessionTagOf, sessionTagSourceOf, sidRecordDutyPoolSids } from "./duty.js";
import { parseChainGateLine } from "./gates.js";
import { chainInflightOf, validateCompleteChainArgs } from "./chain.js";

/** op 系消费的内部舱口窄面（bus.ts RuntimeInternals 本地接口的结构投影——emit＋finishTerminal） */
interface InternalsForTask {
  emit(ctx: WorkspaceCtx, partial: { kind: EventKind; agent_id: string; ide?: string; model?: string; run_id?: string; task_id?: string; session_tag?: string; session_id?: string; chain_owner?: string; chain_via?: ChainVia; chain?: ChainInfo; lease_notice?: boolean; payload?: Record<string, unknown> }): unknown;
  finishTerminal(ctx: WorkspaceCtx, task: Task, terminal: "completed" | "failed" | "cancelled", payload: Record<string, unknown>, agent: Principal, sessionTag?: string, chainNext?: { kind: "review" | "rework"; intent?: string; findings?: VerdictFinding[] }): Task | null | undefined;
}

export interface OpsTaskDeps {
  rt: Runtime;
  nowFn: () => number;
  ix: () => InternalsForTask;
  resolveAndObserve: (principal: Principal, param: string | undefined, info?: ClientInfoSelfReport, clientCwd?: string) => WorkspaceCtx;
  buildSK: (p: Principal, scopeKeys: string[]) => SkeletonDigest;
  findTaskFor: (principal: Principal, taskId: string) => { ctx: WorkspaceCtx; task: Task };
  checkLeaseForWrite: (task: Task, agent: Principal) => void;
  checkLeaseOwnerEpoch: (task: Task, agent: Principal) => void;
  checkLeaseSession: (task: Task, sessionTag: string | undefined, ctxKey?: string, agentId?: string) => void;
  inferAsTagIfSingle: (rt2: Runtime, p: Principal, args: { as_tag?: string; workspace_root?: string; client_cwd?: string }) => string | undefined;
}

export function wireOpsTask(deps: OpsTaskDeps) {
  const { rt, nowFn, ix, resolveAndObserve, buildSK, findTaskFor, checkLeaseForWrite, checkLeaseOwnerEpoch, checkLeaseSession, inferAsTagIfSingle } = deps;
  function opClaim(rt2: Runtime, p: Principal, args: ClaimArgs, info?: ClientInfoSelfReport): ClaimResult {
    // lease_ms 校验（租约 B·常政裁定封顶 3600s；显式报错非静默 clamp）
    if (args.lease_ms !== undefined && (!Number.isInteger(args.lease_ms) || args.lease_ms <= 0 || args.lease_ms > 3_600_000)) {
      throw new BusError("VALIDATION_ERROR", `lease_ms 必须为正整数且 ≤3600000（3600s 封顶）：${args.lease_ms}`, { field: "lease_ms", got: args.lease_ms });
    }
    // as_tag 单活跃省略（解析层拟案 v2 §2.2；御史 L2 修改要求 2＋L1 t-0124 驳点 2 修正）：
    // 恰一活跃 tag 自动回填；ws 语义先于候选统计定死（池按项目绑定 t-0060 §四乙案）。
    // 落点在 strict/sessionTagOf 之前；回填后 strict→P-3→holder_session→台账一处归一全生效
    // （省略不得成为绕过 P-3 的洞——acc-25 回填路径用例钉死）。
    const inferredWs = inferAsTagIfSingle(rt2, p, args);
    const wsForTag = args.workspace_root ?? inferredWs; // R3：归一根进绑定链（防「无法比对，宽限放行」洞）
    
    const sessionTag = sessionTagOf(rt, p, args.as_tag, wsForTag);
    if (!args.task_id) throw new BusError("VALIDATION_ERROR", "缺少 task_id", { field: "task_id" });
    // 严格模式（提案 §5.2，常政拍板默认 off）：**任何** agent 的新 claim 必须带合法 as_tag——
    // t-0052 §三 定案（常政 2026-11-18 御批选甲「全员强制」）：「是否当值」由点卯/挂印自决，
    // 旧规格「仅当值者受约束」＝挂印即免检，强制大面积空转；「认领可归因」与「当值」正交。
    // 宽限窗口不变：已持有租约的任务允许无 as_tag 收尾（progress/complete/fail 不强制）
    if (rt.strictSession && sessionTag === undefined) {
      const avail = availableTagsOf(rt, p, wsForTag);
      const hint = avail.length > 0 ? `你当前可用 tag：${avail.join("、")}` : "你当前无任何当值 tag（先 bus_checkin 点卯认席）";
      throw new BusError("UNKNOWN_SESSION", `严格模式（strict_session=on）：认领任务必须带合法 as_tag（先 bus_checkin 点卯，再以 as_tag 认领；已持有租约的任务允许无 as_tag 收尾）。${hint}`, { field: "as_tag", strict_session: true, available_tags: avail });
    }
    resolveAndObserve(p, args.workspace_root, info, args.client_cwd);
    const { ctx, task } = findTaskFor(p, args.task_id);
    // P-3 认领拦截（项目本位 v1.1 批④，常政 2026-11-19 御批「准，按你提议来」；堂议 t-0114 甲/乙/己）：
    // 宰相层（session_tag 来源=duty.json）不接项目内普通任务——项目内工作由本项目班子（池席）承担。
    // 豁免两通道（章程 v1.8 附录E 定案，文案必须复述——防后人当 bug 移除）：
    //   ①复核单 review_tier 非空（复核=宰相层在项目内唯一合法入场券；P0 自锁防范，t-0073/0099/0102 实证）
    //   ②跨项目协调单 cross_project:true
    // fail-closed 不依赖 workspace_root（判据=解析来源+任务标记）；与 strict 宽限「已持有租约允许
    // 无 as_tag 收尾」互不覆盖（那是收尾不是认领）。插入位置：resolveAndObserve 之后（勿盖「先点卯」提示）。
    // 注（复检 t-0117 §5）：本拦截位于 strict 校验之后，但**不一定是调用方遇到的第一道闸**——
    // 无 as_tag/无效 tag 会先在 sessionTagOf/strict 段抛 UNKNOWN_SESSION；排障时以报错自带的引导为准。
    const tagSource = sessionTagSourceOf(rt, p, args.as_tag, wsForTag);
    // 池绑定终检（R3·左相 t-0126）：tag 来自池时，池席所属项目必须＝任务所在项目。
    // sessionTagOf 的过滤按「调用方 ws」（显式或归一根）**找 tag**——找命中≠绑对该任务：
    // 双省略时调用方在 ws2、任务在 ws1，「在 ws2 合法」的池 tag 去认 ws1 的活＝破 t-0060 §四乙案
    // （wsForTag 只保证 tag 在调用方侧合法；终检才钉住 tag×任务的项目一致）。
    if (tagSource === "pool" && sessionTag !== undefined) {
      const boundPool = listPools(rt.home).find((pool) =>
        pool.occupancy.some((o) => o.agent_id === p.agent_id && (o.seat === sessionTag || o.tag === sessionTag)));
      if (boundPool !== undefined && normalizePoolWsKey(boundPool.workspace_key) !== ctx.key) {
        throw new BusError("UNKNOWN_SESSION", `池绑定（t-0060 §四乙案）：池席「${sessionTag}」属 ${boundPool.workspace_key}，不得认领 ${ctx.key} 的任务——池席是项目编制非人的属性；先在任务所在项目点本项目池席（bus_checkin seat=池X workspace=任务工作区根）`, { field: "as_tag", session_tag: sessionTag, pool_workspace: boundPool.workspace_key, task_workspace: ctx.key });
      }
    }
    // 批 1（v4 §3.4 认领豁免·甲案＋两道绑＋无 sid 退化分支）：链单是宰相层在项目内的**第三张入场券**。
    // 判据＝顶层 chain（总线代建或链主开的首单）；只对「本条链」生效，不放宽普通单（⑩ 反向锚）。
    // 两道绑：①只放行 to_sid 所指会话（CLAIM_SESSION_MISMATCH 已在下方独立生效，此处不重复）；
    // ②认领行落 chain_exempt:true（审计面可答「这条凭链被接的」）。
    // 无 sid 退化分支：claimerSid 解析为空（旧当值条目缺 session_id）时**仍放行**——fail-closed 会把
    // P0 原样造回来（宰相层接不了项目内活）；但认领行同时落 claimer_sid_unresolved 告警注记（⑪）。
    const claimerSidForChain = sessionTag !== undefined ? sessionOfTag(rt, sessionTag, ctx.key, p.agent_id) : null;
    // 只对**接续单**（总线代建，root_id ≠ 自身）生效——首单由链主以 bus_delegate 普通派单产生，
    // 按普通单规则走（复核单首单另有 review_tier 入场券，不占本豁免）。
    const isChainLinkTask = task.chain !== undefined && task.chain.root_id !== task.task_id;
    const chainExempt = isChainLinkTask && tagSource === "duty";
    const chainSidUnresolved = chainExempt && task.to_sid !== undefined && (claimerSidForChain === null || claimerSidForChain === "");
    if (chainExempt && task.to_sid !== undefined && claimerSidForChain !== null && claimerSidForChain !== "" && claimerSidForChain !== task.to_sid) {
      // 链单的会话级绑（比普通单的 CLAIM_SESSION_MISMATCH 更早、文案更贴链语境）
      // P2-1 自愈指引（t-0337＋常政御批 2026-11-28）：duty/池记录割裂是「假拒」的可自愈成因——
      // 拒得对（t-0142 护栏语义）但指路人得在（agent 看到不一致提示就知道重卯即愈，不必猜）
      const sidInfo = sidRecordDutyPoolSids(rt, p.agent_id, ctx.key);
      throw new BusError("CLAIM_SESSION_MISMATCH", `链单会话绑定：本单定向给会话 ${task.to_sid}，你当前会话（${claimerSidForChain}）不是目标会话。链单只放行 to_sid 所指会话——换会话请让链主以 to=新会话 session_id 重派，或等 to_sid 时限降级（5 分钟无人认领自动重投）${sidInfo !== undefined ? `。另：你有 duty/池双份会话记录（实况见 sid_record_conflict 字段；若记录已过期，重新点卯刷齐后再试）` : ""}`, { task_id: task.task_id, to_sid: task.to_sid, claimer_sid: claimerSidForChain, ...(sidInfo !== undefined ? { sid_record_conflict: sidInfo } : {}) });
    }
    if (tagSource === "duty" && task.review_tier === undefined && task.cross_project !== true && !chainExempt) {
      throw new BusError("VALIDATION_ERROR", `项目本位制：宰相层当值（${sessionTag}）不接项目内普通任务——项目内工作由本项目班子（池席）承担。豁免两通道：①复核单（bus_delegate 带 review_tier）②跨项目协调单（cross_project:true）——复核是宰相层在项目内的唯一合法入场券（章程 v1.8 附录E 定案，本豁免为设计非缺陷）。项目内执行请先点本项目池席：bus_checkin(seat=池X, workspace=本工作区根)。`, { field: "as_tag", session_tag: sessionTag, task_id: task.task_id, review_tier: task.review_tier ?? null, cross_project: task.cross_project ?? false, source: tagSource });
    }
    // 终态短路（state GC 批 v2 §1.3，御 R1 P0——t-0131 实锤）：**必须前移**到一切字段读取
    // （owner_history 等）之前——终态任务在快照里是 stub（九字段），旧序会先读
    // task.owner_history.length 抛 TypeError（进程崩溃非 BusError）。stub 也填 owner_history/
    // artifacts 空数组双保险，但次序纪律不依赖它。
    if (isTerminal(task.status)) {
      throw new BusError("TASK_NOT_CLAIMABLE", `任务已终态（${task.status}），不可认领`, { task_id: task.task_id, status: task.status });
    }
    // delegatee 校验（t-0051 一般意见：参议误 claim 自己委派的单被放行）——拦「fresh 单被旁人抢」
    // （委派后从未有持有者，受派单定向给 delegatee）。**owner_history 非空则放行**：lease 过期回
    // ready／blocked 让出＝无主任务，任何人可接手（验收 2 场景一「C 接手 B 失联任务」御批语义，
    // SKILL「接手失联任务：…任何人可 bus_claim」）；委派方 claim＝接管亦放行。
    if (
      task.delegatee !== undefined && task.delegatee !== "" && task.delegatee !== p.agent_id &&
      task.delegator !== p.agent_id && task.owner_history.length === 0
    ) {
      throw new BusError("VALIDATION_ERROR", `该任务委派给 ${task.delegatee}，不是你的（fresh 受派单仅受派人与委派方可认领；lease 过期/blocked 让出后任何人可接手；接他人委派单请经委派方改派或取消重发）`, { field: "task_id", task_id: task.task_id, delegatee: task.delegatee, delegator: task.delegator });
    }
    // P-s3-c2 补账闸（2026-11-23，t-0172 实弹缺口收口）：to=sid 直达单的会话级认领校验——
    // 任务带 to_sid（目标会话真据）时，认领会话 sid 与之不等 → 拒（装机级 agent_id 相同，
    // delegatee 校验拦不住自家另一会话冒领——池书与右相同体 zc-demo 形态）。宁缺毋错口径同批 b：
    // 领方无 sid（未自报/旧会话）放行；目标会话已弃用的恢复路＝委派方 bus_cancel 后以
    // to=新会话 session_id 重派（t-0167 既有形态，报错文案自带指引）。
    if (task.to_sid !== undefined && sessionTag !== undefined) {
      const claimerSid = sessionOfTag(rt, sessionTag, ctx.key, p.agent_id);
      if (claimerSid && claimerSid !== task.to_sid) {
        // P2-1 自愈指引（同链单处）：duty/池 sid 割裂时 agent 用 duty tag 认领 to=池 sid 单会被
        // 此处拒——数据修好（重卯刷齐）即放行，提示句把这条路点亮
        const sidInfo = sidRecordDutyPoolSids(rt, p.agent_id, ctx.key);
        throw new BusError("CLAIM_SESSION_MISMATCH", `该单是会话级直达单（to_sid=${task.to_sid}），你当前会话（${claimerSid}）不是目标会话——装机级 agent_id 相同不代表会话相同；目标会话已弃用时由委派方 bus_cancel 后以 to=新会话 session_id 重派${sidInfo !== undefined ? `。另：你有 duty/池双份会话记录（实况见 sid_record_conflict 字段；两席各用各的会话属正常，本提示只在你确认只用一个会话时有意义——若 duty 记录已过期，重新点卯刷齐后再试）` : ""}`, { task_id: task.task_id, to_sid: task.to_sid, claimer_sid: claimerSid, ...(sidInfo !== undefined ? { sid_record_conflict: sidInfo } : {}) });
      }
    }
    // 会话级定向 A·软警告（拟案 v1，2026-12-09 御批「准 A」）：to_session（tag 形）单的他会话
    // 认领**不拒**、随回执提示「确认代收继续，或放行另席会话认领」——转达/注记单的合理代收保留，
    // 目标会话死掉的单可被他席会话救走（对比：to_sid sid 形＝P-s3-c2 硬绑，上方已拒）。
    // 同会话/无 as_tag（宽限态，宁缺毋错）/账级单＝无提示。
    let sessionTargetWarning: { target_session: string; claimer_session: string } | undefined;
    if (task.to_session !== undefined && sessionTag !== undefined && sessionTag !== task.to_session) {
      sessionTargetWarning = { target_session: task.to_session, claimer_session: sessionTag };
    }
    if (task.status !== "ready" && task.status !== "blocked") {
      throw new BusError("TASK_NOT_CLAIMABLE", `任务当前不可认领（status=${task.status}${task.lease_owner ? `，holder=${task.lease_owner}` : ""}；lease 过期/blocked 让出后即可接手）`, {
        task_id: task.task_id,
        status: task.status,
        holder: task.lease_owner ?? null,
      });
    }
    const prev = task.status;
    // 敏感门接管兜底闸（v2·检 P1-1 吸收：判据收窄「真·他人接管」——v1 用 owner_history 非空
    // 误拦本人断租重领（opClaim 首认即 push 自己，章程 §8.6④「租约过期回 ready 任何人重 claim
    // 续作」恢复路被拦死）；现在 owner_history 不含认领者才拦＝本人重领放行、他人接管兜底）。
    // 位置在 status 可认领检查之后（检 P2-7：在飞时先报 TASK_NOT_CLAIMABLE 不泄 hit 细节）。
    // 本闸只兜「建单闸上线前的存量单」——新单在建单层已拦（opDelegate，见该处注释）。
    if (task.owner_history.length > 0 && !task.owner_history.includes(p.agent_id) && !imperialApprovalOf(task.intent)) {
      const hit = sensitiveHitOf(task.intent);
      if (hit !== undefined) {
        const isChain = task.chain !== undefined && task.chain.root_id !== task.task_id;
        throw new BusError("SENSITIVE_GATE", `敏感门（接管兜底）：本单为存量单（建单闸上线前建），intent 命中敏感门模式「${hit}」且本次为他人接管——照走敏感门（防绕审议层重放不可逆副作用）。唯一出口：委派方/链主 bus_cancel 后重派并在 intent 带 [御批:已准 <yyyy-MM-dd>]（${isChain ? "链单 intent 机器拼装不可事后加标记，须链主撤链人工重派" : "普通单重报即"}），或转御裁奏请常政`, { task_id: task.task_id, hit, gate: "sensitive-takeover" });
      }
    }
    task.status = "claimed";
    task.lease_owner = p.agent_id;
    task.lease_ms = args.lease_ms ?? DEFAULTS.leaseTtlMs; // 租约 B：新认领＝新租约（重认领缺省回 600s 不继承前任——左相 t-0132 裁点②：继承会让前任时长转嫁接手方且违 epoch 新纪元语义）
    task.lease_expires = nowFn() + task.lease_ms;
    task.lease_epoch += 1; // D1：每次 claim 递增
    task.holder_session = sessionTag; // 纯展示字段（硬约束 2 方案 A）：不参与租约判据；无 as_tag 时清空（新租约＝无会话归属）
    if (sessionTag !== undefined) {
      const claimSid = sessionOfTag(rt, sessionTag, ctx.key, p.agent_id);
      if (claimSid) task.holder_sid = claimSid; // P-s3-b：claim 时占用会话真据（冒领闸比对锚）
      else task.holder_sid = undefined;
    } else task.holder_sid = undefined;
    // 修红单 t-0205（P1-2/P2-3）：重领＝「断租后未重领」计时收口——nudge_clock_at 清空（live 侧；
    // 重放侧在 task.claimed 分支同步 delete），①c ready 计时基回落 last_activity_ms＝本事件时刻。
    delete task.nudge_clock_at;
    if (!task.owner_history.includes(p.agent_id)) task.owner_history.push(p.agent_id);
    task.last_activity_ms = nowFn();
    ix().emit(ctx, {
      kind: "task.claimed",
      agent_id: p.agent_id,
      ide: p.ide,
      model: info?.model,
      run_id: info?.run_id,
      task_id: task.task_id,
      ...(sessionTag !== undefined ? { session_tag: sessionTag } : {}),
      // P-s3-a：认领事件随行操作会话真据（同 opDelegate 反查模式；未解析不写）
      ...(sessionTag !== undefined ? (() => { const sid = sessionOfTag(rt, sessionTag, ctx.key, p.agent_id); return sid ? { session_id: sid } : {}; })() : {}),
      payload: { epoch: task.lease_epoch, lease_expires_ms: task.lease_expires!, prev_status: prev, lease_ms: task.lease_ms, ...(chainExempt ? { chain_exempt: true } : {}), ...(chainSidUnresolved ? { claimer_sid_unresolved: true } : {}), ...(sessionTargetWarning !== undefined ? { session_target_mismatch: true } : {}) },
    });
    // ── RLY-01 ack（方案卷 §五·RLY-01 步骤 4）：认领即结清该单投递 ───────────────────────
    // 语义＝「已被接手，不必再唤醒任何人」。ack 后到终态前不再投（方案卷验收门「不设 24h 这类
    // 无判据的时长」——结清判据是**事件**不是时间）。断租回 ready 时由 server 断租催办另开新单，
    // outbox 旧 delivery 保持 acked（不复活：复活会让同一投递反复投，正是要防的重复副作用）。
    if (rt.wakeOutboxEnabled) ackOutboxForTask(ctx.root, task.task_id, rt.isoNow());
    const artifacts = task.artifacts.map((a) => ({ ...a }));
    return {
      ok: true,
      task_id: task.task_id,
      task: toPublicTask(task, rt),
      artifacts,
      last_artifact: artifacts.at(-1) ?? null,
      state_digest: buildSK(p, [ctx.key]),
      ...(sessionTargetWarning !== undefined ? { session_target_warning: sessionTargetWarning } : {}),
    };
  }

  function opProgress(rt2: Runtime, p: Principal, args: ProgressArgs, info?: ClientInfoSelfReport): ProgressResult {
    // 宽限语义（提案 §5.2）：progress/complete/fail 无 as_tag 恒放行（记录不强制）；提供了则必须合法。
    // as_tag 单活跃省略同 opClaim（单 tag 收尾自动落 session_tag；多 tag 宽限路径不变）
    const inferredWs = inferAsTagIfSingle(rt2, p, args);
    const wsForTag = args.workspace_root ?? inferredWs; // R3：归一根进绑定链（同 opClaim）
    
    const sessionTag = sessionTagOf(rt, p, args.as_tag, wsForTag);
    if (!args.task_id) throw new BusError("VALIDATION_ERROR", "缺少 task_id", { field: "task_id" });
    const { ctx, task } = (() => {
      resolveAndObserve(p, args.workspace_root, info, args.client_cwd);
      return findTaskFor(p, args.task_id);
    })();
    checkLeaseForWrite(task, p);
    checkLeaseSession(task, sessionTag, ctx.key, p.agent_id); // 池席护栏（t-0142 实弹）：progress 端同闸
    const nowMs = nowFn();

    if (args.status === "blocked") {
      // 主动让出：清 owner/expires 与 active_files；epoch 不变（下次 claim 再 +1）
      const prevOwner = task.lease_owner ?? "";
      task.status = "blocked";
      task.lease_owner = undefined;
      task.lease_expires = undefined;
      task.active_files = [];
      task.last_activity_ms = nowMs;
      task.nudge_clock_at = nowMs; // 修红单 t-0205（P2-3）：断点让出＝计时基定格此刻（重领后重开；重放侧 task.blocked 分支同口径）
      ix().emit(ctx, {
        kind: "task.blocked",
        agent_id: p.agent_id,
        ide: p.ide,
        task_id: task.task_id,
        ...(sessionTag !== undefined ? { session_tag: sessionTag } : {}),
        ...(sessionTag !== undefined ? (() => { const sid = sessionOfTag(rt, sessionTag, ctx.key, p.agent_id); return sid ? { session_id: sid } : {}; })() : {}),
        payload: { lease_owner_before: prevOwner },
      });
      return { ok: true, task_id: task.task_id, status: "blocked", state_digest: buildSK(p, [ctx.key]) };
    }

    // artifact_ref：SX-01（Phase 2 线 A①）——客户端可控路径入参，走统一 path guard：
    // 根边界（PATH_FORBIDDEN）→ 普通文件（NOT_A_FILE）。修前只有 existsSync，越界与目录冒充都放行。
    // files_touched 不纳（只做冲突匹配，允许相对路径、不要求存在——方案卷 §五.2）。
    if (args.artifact_ref !== undefined) {
      const guardedArtifact = guardClientPath("artifact_ref", args.artifact_ref, ctx.root, {
        mode: rt.pathGuardMode,
        allow: rt.pathGuardAllow,
        warn: (msg) => rt.reconcileWarnings.push(msg),
      });
      const n = (task.artifacts.at(-1)?.n ?? 0) + 1;
      const entry = { n, kind: "artifact", path: toForwardSlash(guardedArtifact) };
      task.artifacts.push(entry);
    }
    if (task.status === "claimed") task.status = "working"; // 首次 progress：claimed→working（不单独设工具）
    task.lease_expires = nowMs + (task.lease_ms ?? DEFAULTS.leaseTtlMs); // 续约（租约 B：时长只由 claim 定，progress 只跟随）
    if (sessionTag !== undefined) task.holder_session = sessionTag; // 展示字段随手刷新（无 as_tag 不清——宽限收尾保留原归属展示）
    if (sessionTag !== undefined) {
      const pSid = sessionOfTag(rt, sessionTag, ctx.key, p.agent_id);
      if (pSid) task.holder_sid = pSid; // P-s3-b：progress 随手刷新（换会话重领后 holder_sid 跟随新会话）
    }
    task.last_activity_ms = nowMs; // 刷新空闲 TTL（A10）
    if (args.files_touched) {
      for (const f of args.files_touched) {
        if (!task.active_files.includes(f)) task.active_files.push(f); // 并入当前 epoch 累计集（D4）
      }
    }
    ix().emit(ctx, {
      kind: "task.progress",
      agent_id: p.agent_id,
      ide: p.ide,
      model: info?.model,
      run_id: info?.run_id,
      task_id: task.task_id,
      ...(sessionTag !== undefined ? { session_tag: sessionTag } : {}),
      // P-s3-a：进度事件随行操作会话真据（审计面可答「出自哪个会话」——t-0142 四角色并占形态）
      ...(sessionTag !== undefined ? (() => { const sid = sessionOfTag(rt, sessionTag, ctx.key, p.agent_id); return sid ? { session_id: sid } : {}; })() : {}),
      payload: {
        ...(args.summary !== undefined ? { summary: args.summary } : {}),
        ...(args.artifact_ref !== undefined ? { artifact: { n: task.artifacts.at(-1)!.n, kind: "artifact", path: toForwardSlash(args.artifact_ref) } } : {}),
        ...(args.files_touched ? { files_added: args.files_touched } : {}),
        status_after: task.status,
        lease_expires_ms: task.lease_expires!,
        lease_ms: task.lease_ms, // 租约 B（左相 t-0132 R1）：progress payload 也带——跨段重启后 claim 事件不可读时，重放恢复的最后来源
      },
    });
    return {
      ok: true,
      task_id: task.task_id,
      status: task.status as "working",
      lease_expires: new Date(task.lease_expires!).toISOString(),
      state_digest: buildSK(p, [ctx.key]),
    };
  }

  function opComplete(rt2: Runtime, p: Principal, args: CompleteArgs, info?: ClientInfoSelfReport): TerminalResult {
    // as_tag 单活跃省略同 opClaim/opProgress（单 tag 收尾自动落 session_tag；多 tag 宽限路径不变）
    const inferredWs = inferAsTagIfSingle(rt2, p, args);
    const wsForTag = args.workspace_root ?? inferredWs; // R3：归一根进绑定链（同 opClaim）
    
    const sessionTag = sessionTagOf(rt, p, args.as_tag, wsForTag); // 宽限语义：无 as_tag 恒放行，提供了则必须合法
    if (!args.task_id) throw new BusError("VALIDATION_ERROR", "缺少 task_id", { field: "task_id" });
    if (!args.result_ref) throw new BusError("VALIDATION_ERROR", "缺少 result_ref", { field: "result_ref" });
    const { ctx, task } = (() => {
      resolveAndObserve(p, args.workspace_root, info, args.client_cwd);
      return findTaskFor(p, args.task_id);
    })();
    checkLeaseOwnerEpoch(task, p);
    checkLeaseSession(task, sessionTag, ctx.key, p.agent_id); // 池席护栏（t-0142 实弹）：complete 端同闸——冒领收据从这里堵
    // SX-01（Phase 2 线 A①）：result_ref 同走统一 path guard——根边界 → 普通文件。
    // 修前只有 existsSync：`../../etc/passwd` 式引用、目录冒充、symlink 逃逸全放行。
    const guardedResultRef = guardClientPath("result_ref", args.result_ref, ctx.root, {
      mode: rt.pathGuardMode,
      allow: rt.pathGuardAllow,
      warn: (msg) => rt.reconcileWarnings.push(msg),
    });
    // 批 0（v4 §3.5）：裁决面校验**先于任何状态改写**——拒单不得留下半截终态
    // （task.status/result_ref 已改而事件未落＝内存态与台账劈叉，A10 守卫靠台账反而看不出）。
    validateVerdictArgs(task, args);
    // 批 1（v4 §3.5 拒单矩阵链面／⑬⑭⑮）：next 合法性先于任何状态改写——拒单不留半截终态。
    // 放在 validateVerdictArgs 之后：裁决面（批 0）先判，链面再判；两处都 throw，顺序只影响
    // 同时投错时报哪一条（先报入参更基础的裁决面）。
    validateCompleteChainArgs(rt, task, args, p);
    // 回执拼装（v4 §3.5／验收①）：承办方已写裁决头则**不改写**（尊重人工措辞变体）；否则总线拼。
    // 拼装只动 summary 这一个展示面——verdict/findings 原值另走 payload 落台账顶层（验收⑥）。
    const receiptSummary = (() => {
      if (args.verdict === undefined) return args.summary;
      const raw = args.summary ?? "";
      if (hasVerdictHead(raw)) return raw;
      return assembleReceipt(args.verdict, args.findings, raw, guardedResultRef);
    })();
    task.status = "completed";
    task.result_ref = toForwardSlash(guardedResultRef);
    task.lease_owner = undefined;
    task.lease_expires = undefined;
    task.active_files = [];
    task.last_activity_ms = nowFn();
    const nextLink = ix().finishTerminal(
      ctx,
      task,
      "completed",
      { result_ref: task.result_ref, ...(receiptSummary !== undefined ? { summary: receiptSummary } : {}), ...(args.verdict !== undefined ? { verdict: args.verdict } : {}), ...(args.findings !== undefined ? { findings: args.findings } : {}), ...(args.next !== undefined ? { chain_next: args.next } : {}) },
      p,
      sessionTag,
      // 批 1（v4 §3.3／⑲）：接续声明随终态一并下传——finishTerminal 在**台账落账之后**代建接续单
      args.next !== undefined ? { kind: args.next.kind, ...(args.next.kind === "rework" && args.next.intent !== undefined ? { intent: args.next.intent } : {}), ...(args.findings !== undefined ? { findings: args.findings } : {}) } : undefined,
    );
    // orca A 吸收小件甲：代建/幂等命中的接续单号回传完成方（返回体新字段，旧读方不读即无感——
    // 降级责任同源；键缺席＝未开链/轮尽/建单失败，对齐 orca「no next → 文本不变」哲学）。
    // 落返回体不落 summary：80B 截断纪律（K1）与「收据捎话」双禁（判读卷判据二）。
    return {
      ok: true,
      task_id: task.task_id,
      terminal: "completed",
      ...(nextLink ? { next_task: { task_id: nextLink.task_id, kind: args.next!.kind, to: nextLink.delegatee } } : {}),
      state_digest: buildSK(p, [ctx.key]),
    };
  }

  function opFail(rt2: Runtime, p: Principal, args: FailArgs, info?: ClientInfoSelfReport): TerminalResult {
    void rt2;
    const sessionTag = sessionTagOf(rt, p, args.as_tag, args.workspace_root); // 宽限语义：无 as_tag 恒放行，提供了则必须合法
    if (!args.task_id) throw new BusError("VALIDATION_ERROR", "缺少 task_id", { field: "task_id" });
    if (!args.reason) throw new BusError("VALIDATION_ERROR", "缺少 reason", { field: "reason" });
    const { ctx, task } = (() => {
      resolveAndObserve(p, args.workspace_root, info, args.client_cwd);
      return findTaskFor(p, args.task_id);
    })();
    checkLeaseOwnerEpoch(task, p);
    checkLeaseSession(task, sessionTag, ctx.key, p.agent_id); // 池席护栏（t-0142 实弹）：fail 端同闸
    task.status = "failed";
    task.lease_owner = undefined;
    task.lease_expires = undefined;
    task.active_files = [];
    task.last_activity_ms = nowFn();
    ix().finishTerminal(ctx, task, "failed", { reason: args.reason }, p, sessionTag);
    return { ok: true, task_id: task.task_id, terminal: "failed", state_digest: buildSK(p, [ctx.key]) };
  }

  function opCancel(rt2: Runtime, p: Principal, args: CancelArgs, info?: ClientInfoSelfReport): CancelResult {
    void rt2;
    const sessionTag = sessionTagOf(rt, p, args.as_tag, args.workspace_root);
    if (!args.task_id) throw new BusError("VALIDATION_ERROR", "缺少 task_id", { field: "task_id" });
    resolveAndObserve(p, args.workspace_root, info);
    const { ctx, task } = findTaskFor(p, args.task_id);
    if (task.delegator !== p.agent_id) {
      throw new BusError("NOT_DELEGATOR", `仅 delegator 可取消（当前 delegator=${task.delegator}）`, { task_id: task.task_id, delegator: task.delegator });
    }
    if (task.lease_owner === p.agent_id) {
      checkLeaseSession(task, sessionTag, ctx.key, p.agent_id); // 池席护栏（t-0142 实弹）：cancel 端同闸（仅现任持有者路径——delegator 远端取消不受限）
    }
    // t-0306 P2-5 配套：撤链清场——链主 cancel（含终态根的级联认链路）＝已处置链断，该链源单的
    // 敏感门拦截行随之移除（行载体见 spawnChainLink 注释；不清＝链主处置后警告死后纠缠）。
    // 解析走 parseChainGateLine 共用件（t-0327 左相 P3-1：v4 此处散置正则且不锚前缀——靠「查不到
    // 就跳过」巧合而非格式约束，收进共用件）。
    const cancelRootId = task.chain?.root_id;
    if (cancelRootId !== undefined) {
      for (let i = rt.reconcileWarnings.length - 1; i >= 0; i--) {
        const parsed = parseChainGateLine(rt.reconcileWarnings[i]!);
        if (parsed === null) continue;
        const src = ctx.tasks.get(parsed.sourceId);
        if (src !== undefined && src.chain?.root_id === cancelRootId) rt.reconcileWarnings.splice(i, 1);
      }
    }
    if (isTerminal(task.status)) {
      // 批 1（v4 §3.7 急停级联认链·P2-3）：首单已终态时**先认链**再幂等返回——模型的自然动作恰是
      // 「cancel 那张首单」，而旧序（终态短路在级联之前）会回执 ok:true 而链照跑。判据＝首单带
      // chain（无论终态与否），同 root 的在飞接续单一并取消；无链单则维持原幂等语义。
      if (task.chain !== undefined) {
        const cascaded: string[] = [];
        for (const t of chainInflightOf(ctx, task.chain.root_id, task.task_id)) {
          t.status = "cancelled";
          t.lease_owner = undefined;
          t.lease_expires = undefined;
          t.active_files = [];
          t.last_activity_ms = nowFn();
          ix().finishTerminal(ctx, t, "cancelled", { ...(args.reason !== undefined ? { reason: args.reason } : {}), cascaded_from: task.task_id, chain_root: task.chain.root_id }, p, sessionTag);
          cascaded.push(t.task_id);
        }
        return { ok: true, task_id: task.task_id, cancelled: cascaded, already_cancelled: true, terminal: task.status, state_digest: buildSK(p, [ctx.key]) };
      }
      // 幂等成功（D2/B15）
      return { ok: true, task_id: task.task_id, cancelled: [], already_cancelled: true, terminal: task.status, state_digest: buildSK(p, [ctx.key]) };
    }
    // 级联取消全部子任务（D2 默认级联）
    const cancelled: string[] = [];
    const queue: Task[] = [task];
    while (queue.length > 0) {
      const cur = queue.shift()!;
      cur.status = "cancelled";
      cur.lease_owner = undefined;
      cur.lease_expires = undefined;
      cur.active_files = [];
      cur.last_activity_ms = nowFn();
      ix().finishTerminal(ctx, cur, "cancelled", { ...(args.reason !== undefined ? { reason: args.reason } : {}), ...(cur !== task ? { cascaded_from: task.task_id } : {}) }, p, sessionTag);
      cancelled.push(cur.task_id);
      for (const t of ctx.tasks.values()) {
        if (t.parent_id === cur.task_id && !isTerminal(t.status) && t.nudge !== true) queue.push(t); // 批 1b：nudge 单不进 parent 级联（终态源自动撤销面管它）
      }
      // 批 1（v4 §3.7）：cancel 命中带 chain 的单（首单或在飞接续单）→ 同 root 全部在飞接续单一并取消。
      // 沿 root 而非仅 parent：parent 链在代建上是线性的，但 cap/急停要保证「按链清场」。
      if (cur.chain !== undefined) {
        for (const t of chainInflightOf(ctx, cur.chain.root_id, cur.task_id)) {
          if (!queue.includes(t)) queue.push(t);
        }
      }
    }
    return { ok: true, task_id: task.task_id, cancelled, already_cancelled: false, state_digest: buildSK(p, [ctx.key]) };
  }
  return { opClaim, opProgress, opComplete, opFail, opCancel };
}
export type OpsTask = ReturnType<typeof wireOpsTask>;
