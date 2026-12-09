// ops-delegate.ts — 定向派单＋自主链代建（bus.ts 拆分步 4/5）
//
// factory 注入纪律同窗一（细案 §三 v2；t-0425 左相 P2-5 表已滚动）：deps 解构同名＝函数体逐字零逻辑变更。
// deps 逐函数实测（dep-scan；t-0426 复核 P2-1 修订）：rt/nowFn/ix/resolveAndObserve/buildSK/emit/
// inferAsTagIfSingle。（home 经 rt.home；finishTerminal/visibleWarningsOf 零调用已删——后者仅存注释提及。）
// 依赖方向（t-0426 复核判据⑤更正）：finishTerminal(events)→spawnChainLink **单向**（spawnChainLink
// 只调 emit 同向生产链，不回调 finishTerminal——v1「↔双向」系误判已纠）；spawnChainLink 迁出经
// bus.ts 装配层转发箭头回传 events（细案 §三 v2 回填形态）。
import { BusError } from "./errors.js";
import type {
  ClientInfoSelfReport,
  DelegateArgs,
  DelegateResult,
  Runtime,
  SkeletonDigest,
  WorkspaceCtx,
} from "../bus.js";
import type { EventKind, ChainInfo, ChainVia, Principal, Task, VerdictFinding } from "../store.js";
import { DEFAULTS, SCHEMA_VERSION } from "../store.js";
import { normalizeWorkspaceRoot } from "../workspace.js";
import { listPools } from "../pool.js";
import { imperialApprovalOf, sensitiveGateHitOf } from "./sensitive-gate.js";
import { chainGateTagOf, nudgeReviewIntentWarning, nudgeReviewTierTagWarning, nudgeTierVerdictWarning, pushAggregateWarning, REVIEW_TAG_GATE_RE } from "./gates.js";
import { isTerminal } from "./util.js";
import { appendOutbox, deliveryIdOf, type WakeOutboxEntry } from "./wake-outbox.js";
import { sessionOfTag, sessionTagOf } from "./duty.js";
import {
  assembleChainIntent,
  chainInflightOf,
  existingLinkOf,
  isChainLink,
  validateDelegateChainArgs,
} from "./chain.js";

/** opDelegate 消费的内部舱口窄面（bus.ts RuntimeInternals 本地接口的结构投影——本模块只调 emit） */
interface InternalsForDelegate {
  emit(ctx: WorkspaceCtx, partial: { kind: EventKind; agent_id: string; ide?: string; model?: string; run_id?: string; task_id?: string; session_tag?: string; session_id?: string; chain_owner?: string; chain_via?: ChainVia; chain?: ChainInfo; payload?: Record<string, unknown> }): unknown;
}

export interface OpsDelegateDeps {
  rt: Runtime;
  nowFn: () => number;
  ix: () => InternalsForDelegate;
  resolveAndObserve: (principal: Principal, param: string | undefined, info?: ClientInfoSelfReport, clientCwd?: string) => WorkspaceCtx;
  buildSK: (p: Principal, scopeKeys: string[]) => SkeletonDigest;
  emit: (ctx: WorkspaceCtx, partial: { kind: EventKind; agent_id: string; ide?: string; model?: string; run_id?: string; task_id?: string; session_tag?: string; session_id?: string; chain_owner?: string; chain_via?: ChainVia; chain?: ChainInfo; payload?: Record<string, unknown> }) => unknown;
  inferAsTagIfSingle: (rt2: Runtime, p: Principal, args: { as_tag?: string; workspace_root?: string; client_cwd?: string }) => string | undefined;
}

function normalizeDelegatePreset(args: DelegateArgs): DelegateArgs {
  const preset = args.preset;
  if (preset === undefined) return args;
  if (preset === "simple") {
    if (args.review_tier !== undefined || args.verdict_required !== undefined || args.auto_next !== undefined || args.reviewer !== undefined) {
      throw new BusError("VALIDATION_ERROR", "preset=simple 与高级复核/链字段冲突；需要复核请用 preset=review", { field: "preset" });
    }
    return args;
  }
  if (preset === "review") {
    if (args.auto_next !== undefined || args.reviewer !== undefined) throw new BusError("VALIDATION_ERROR", "preset=review 不开自主链；开链请用 preset=chain", { field: "preset" });
    if (args.review_tier === undefined) throw new BusError("VALIDATION_ERROR", "preset=review 必须显式带 review_tier（to 即复核方）", { field: "review_tier" });
    if (args.verdict_required === false) throw new BusError("VALIDATION_ERROR", "preset=review 必须置 verdict_required:true", { field: "verdict_required" });
    return { ...args, verdict_required: true };
  }
  if (preset === "chain") {
    if (args.auto_next === false) throw new BusError("VALIDATION_ERROR", "preset=chain 与 auto_next:false 冲突", { field: "auto_next" });
    if (args.review_tier === undefined || args.reviewer === undefined) throw new BusError("VALIDATION_ERROR", "preset=chain 必须显式带 review_tier 与 reviewer", { field: "preset" });
    if (args.verdict_required === false) throw new BusError("VALIDATION_ERROR", "preset=chain 必须置 verdict_required:true", { field: "verdict_required" });
    return { ...args, auto_next: true, verdict_required: true };
  }
  throw new BusError("VALIDATION_ERROR", `未知 preset：${String(preset)}`, { field: "preset" });
}

export function wireOpsDelegate(deps: OpsDelegateDeps) {
  const { rt, nowFn, ix, resolveAndObserve, buildSK, emit, inferAsTagIfSingle } = deps;
  /** sessionTag → 会话 id（链单记账薄包装；duty/pool 双源走 sessionOfTag）。 */
  function sidOfTag(tag: string | undefined, wsKey: string): string | null {
    if (tag === undefined) return null;
    return sessionOfTag(rt, tag, wsKey);
  }

  /** 总线代建接续单（§3.3 记账规则全在此）：不走 opDelegate——绕开 to-self 闸与并发闸
   *  （链主自己退回给自己、链单不占名额，两闸都会误杀），校验在本函数自做。
   *  返回新任务；无建单（轮已满）返回 null。 */
  function spawnChainLink(ctx: WorkspaceCtx, source: Task, next: { kind: "review" | "rework"; intent?: string; findings?: VerdictFinding[] }, agent: Principal, sessionTag?: string): Task | null {
    const chain0 = source.chain;
    if (chain0 === undefined) return null;
    if (!rt.autoChain) {
      throw new BusError("VALIDATION_ERROR", "自主链总闸已关（config.json auto_chain:false）：总线不代建接续单。要续链请人工 bus_delegate 派下一单；要开闸请删该键后 bus restart", { auto_chain: false });
    }
    const dup = existingLinkOf(ctx, source.task_id);
    if (dup !== null) return dup;
    const inflight = chainInflightOf(ctx, chain0.root_id, source.task_id);
    if (inflight.length >= DEFAULTS.chainMaxLinks) {
      throw new BusError("DELEGATION_LIMIT_EXCEEDED", "链单上限：root " + chain0.root_id + " 已有 " + inflight.length + " 张在飞接续单（上限 " + DEFAULTS.chainMaxLinks + "）——同链接续单超限说明链在空转，请先收敛既有单或急停（cancel 首单级联认链）", { root_id: chain0.root_id, inflight: inflight.length, limit: DEFAULTS.chainMaxLinks });
    }
    const isReview = next.kind === "review";
    const round = isReview ? chain0.round : chain0.round + 1;
    if (!isReview && round > chain0.max_rounds) return null;
    let targetAgent = chain0.reviewer_to;
    let targetSid: string | undefined;
    if (isReview) {
      targetAgent = chain0.reviewer_to;
      targetSid = undefined;
    } else {
      const viaSid = source.chain_via?.by_sid;
      const viaAgent = source.chain_via?.by;
      if (viaSid !== undefined && viaSid !== "") {
        targetSid = viaSid;
        targetAgent = viaAgent ?? chain0.reviewer_to;
      } else if (chain0.owner_sid !== undefined && chain0.owner_sid !== "") {
        targetSid = chain0.owner_sid;
        targetAgent = source.delegator !== "" ? source.delegator : chain0.reviewer_to;
      } else {
        targetSid = undefined;
        targetAgent = viaAgent ?? (source.delegator !== "" ? source.delegator : chain0.reviewer_to);
      }
    }
    const depth = source.depth;
    const chain: ChainInfo = { ...chain0, round, stage: 0 };
    const bySid = sidOfTag(sessionTag, ctx.key);
    const chainVia: ChainVia = { from: source.task_id, by: agent.agent_id, ...(bySid !== null ? { by_sid: bySid } : {}) };
    const findings = next.kind === "rework" ? (next.findings ?? []) : undefined;
    const intent = assembleChainIntent({ kind: next.kind, source, chain, ...(findings !== undefined ? { findings } : {}), ...(next.intent !== undefined ? { reworkIntent: next.intent } : {}) });
    // 敏感门链单闸（v3·t-0305 复审 P1-1 吸收：链单的 acceptance/next.intent/findings 自由文本
    // 同面，机器代建源头与 opDelegate 同走建单闸。命中→**不建单**（返回 null＝finishTerminal
    // 既有「建单失败」语义，orca A 口径）＋留 reconcileWarnings 对外可见（骨架档 reconcile_warnings
    // 面）——不抛错，complete 主流程不因链单被闸中断。出口（P1-2 链单死锁解）：链单 intent 机器
    // 拼装不可事后加标记，链主 bus_cancel 后人工 bus_delegate 重派并带 [御批:已准 <日期>]。
    // v4 三修（t-0306 裁点1/P2-4 scoped 化＋t-0322 裁点3 豁免面）：①警告带 [wsKey] 前缀（scope 闸
    //   可见性归一——旧全局行任何工作区都看得见）；②按源单＋去向去重聚合（重撞改计数不追加——治
    //   无界累积 213B/条；face 上限折叠在 visibleWarningsOf）；③豁免判定收回到 source.intent
    //   （机器拼装 intent 引用了 acceptance 原文——acceptance 塞标记不再豁免整链，链面豁免以源单
    //   intent 的完整御批文法为准）。链断的 per-chain 告警面在 stallWarningsOf（P2-5，从本行反解）。
    const chainGateHit = sensitiveGateHitOf(intent, source.intent);
    if (chainGateHit !== undefined) {
      // t-0329 P2-2「两面明细行再收短」：出口句保留（t-0305 P1-2 铁律），细则句删（完整文法豁免
      // 细则已在闸报错文案与 lessons，行内不重复）
      pushAggregateWarning(rt, chainGateTagOf(ctx.key, source.task_id, next.kind), /拦截 (\d+) 次/, (n) => `第 ${n} 次拦截（命中「${chainGateHit}」）——总线不代建，链主 bus_cancel 后人工重派并带 [御批:已准 <yyyy-MM-dd>]`);
      return null;
    }
    let taskId = rt.seq.nextTaskId();
    while (ctx.tasks.has(taskId)) taskId = rt.seq.nextTaskId();
    const task: Task = {
      task_id: taskId,
      workspace_root: ctx.root,
      parent_id: source.task_id,
      depth,
      status: "ready",
      intent,
      ...(source.context_ref !== undefined ? { context_ref: source.context_ref } : {}),
      // 验收判据接续单落 task 面（v1.12 复审 t-0406 P2-3 吸收）：链判据继承自链配置——此前仅
      // 机器编入 intent（chain.ts），Task 顶层无键＝受方投影看不见；与 opDelegate「两处同批落」
      // 同纪律（Task 字面量＋emit payload＋重放恢复三面，重放面已由 t-0406 前修复覆盖）。
      ...(chain0.acceptance !== undefined && chain0.acceptance.length > 0 ? { acceptance: chain0.acceptance.slice() } : {}),
      delegator: chain0.owner_agent,
      delegatee: targetAgent,
      ...(targetSid !== undefined ? { to_sid: targetSid } : {}),
      lease_epoch: 0,
      active_files: [],
      ttl: DEFAULTS.taskIdleTtlMs,
      created_at: rt.isoNow(),
      last_activity_ms: nowFn(),
      // 修红单 t-0205（P2-3）：链单 live 建单计时基——总线代建（spawnChainLink）与 opDelegate 一样
      // 必须带 nudge_clock_at（探针实证：缺此键 live 链单 ①c 回落 last_activity_ms 被 ①b 刷，
      // P2-3 修复对链单不生效）。emit 同步触发 applyEvent 重建面已写 ev.ts，两源同值。
      nudge_clock_at: nowFn(),
      owner_history: [],
      artifacts: [],
      ...(isReview ? { verdict_required: true } : {}),
      // t-0321 左相 P2-3：链复核单继承首单 reviewer.tier——总线代建的复核单原是「复核类措辞＋
      // 无标记＋无字段」（双向闸与软提醒两头沉默的第 48 张）；入场券语义在链面靠 chainExempt
      // 豁免不受影响，此处补字段使检级可查、软提醒面口径归一。
      ...(isReview && chain0.reviewer_tier !== undefined ? { review_tier: chain0.reviewer_tier } : {}),
      chain,
      chain_via: chainVia,
      schema_version: SCHEMA_VERSION,
    };
    ctx.tasks.set(taskId, task);
    // t-0322 左相 P2-1＋P2-4（提醒面边界收口）：机器代建单此前完全不经过提醒面——台账 165 张
    // created 中 15 张机器代建、13 张按判据该提醒而永久沉默。取舍在此写明：**链返工单照调**
    // （findings/reworkIntent 是复核方手书自由文本，可能含复核类措辞且无字段无标记）——scanText
    // 只喂自由文本，样板「复核方」不计入触发面；**链复核单原则上跳过**（intent 机器模板恒含
    // 「复核方」样板＝无修复动作的纯噪音），**例外＝链主开链未声明 reviewer.tier**（t-0327 左相
    // P2-5：缺 tier 恰恰有修复动作——链主重开链带 tier 即可，t-0321 P2-3 第 48 张两头沉默族，
    // 探针实测 13/13 机器单带样板、此子案被「一律跳过」吞掉）。正向硬闸仍只管人手 bus_delegate：
    // 「双向闸只查人手建单」边界以本注释＋acc-52 文件头双重声明。
    if (!isReview) {
      const freeText = [
        ...(next.intent !== undefined && next.intent.trim() !== "" ? [next.intent] : []),
        ...(findings ?? []).map((f) => f.text),
      ].join("\n");
      if (freeText.trim() !== "") nudgeReviewTierTagWarning(rt, ctx, task, freeText);
    } else if (chain0.reviewer_tier === undefined) {
      nudgeReviewTierTagWarning(rt, ctx, task); // 机器模板整 intent 进扫描（「复核方」样板此时正是触发面）
    }
    emit(ctx, {
      kind: "task.created",
      agent_id: "system",
      task_id: taskId,
      ...(chain0.owner_tag !== undefined ? { session_tag: chain0.owner_tag } : {}),
      ...(chain0.owner_sid !== undefined ? { session_id: chain0.owner_sid } : {}),
      chain_owner: task.delegator,
      chain_via: chainVia,
      chain,
      payload: {
        intent,
        ...(chain0.acceptance !== undefined && chain0.acceptance.length > 0 ? { acceptance: chain0.acceptance.slice() } : {}),
        to: targetAgent,
        ...(targetSid !== undefined ? { to_sid: targetSid } : {}),
        ttl_ms: DEFAULTS.taskIdleTtlMs,
        depth,
        parent_id: source.task_id,
        ...(isReview ? { verdict_required: true } : {}),
        // t-0321 P2-3 配套：emit payload 同步带 review_tier——emit 同步触发 applyEvent 重建面
        // （3484 行投影已支持），漏带＝task 在 set 后立刻被无字段版覆盖（P3-b/c 同款纪律）。
        ...(isReview && chain0.reviewer_tier !== undefined ? { review_tier: chain0.reviewer_tier } : {}),
        chain_root: chain0.root_id,
        chain_round: round,
        chain_via_from: source.task_id,
        chain_owner: task.delegator,
      },
    });
    return task;
  }

  function opDelegate(rt2: Runtime, p: Principal, args: DelegateArgs, info?: ClientInfoSelfReport): DelegateResult {
    void rt2;
    args = normalizeDelegatePreset(args);
    // 单活跃自动回填（与 opClaim 同款 infer；t-0157 批「开始」2026-11-22）：委派行要带会话身份
    // 真据（桥 seat 标注/会话级路由 P-s3 地基）。多 tag 歧义＝infer 拒猜（宁缺毋错）——as_tag
    // 缺席且双活跃（如全局席＋池席并存，t-0157 左相实弹）时行不带 session_tag，桥端亦不标。
    const inferredWs = inferAsTagIfSingle(rt2, p, args);
    const sessionTag = sessionTagOf(rt, p, args.as_tag, args.workspace_root ?? inferredWs);
    if (!args.to || typeof args.to !== "string") throw new BusError("VALIDATION_ERROR", "缺少 to", { field: "to" });
    if (args.to === p.agent_id) throw new BusError("VALIDATION_ERROR", "to 不能是自己（to=self）", { field: "to", got: args.to });
    // P1-B（附录 C，已批 2026-11-14）：to 两段式解析——① agent_id 精确匹配（现行语义，优先）；
    // ② 未命中 → issued[].name 精确匹配：恰一条 → 采用其 agent_id；多条同名 → UNKNOWN_AGENT（文案注明 name 歧义）；零命中 → 落到下方现行 UNKNOWN_AGENT。
    // 台账/事件记录解析后的 agent_id（delegatee 与 payload.to），审计面零变化。
    let target = rt.principals.principals.find((x) => x.agent_id === args.to);
    if (!target) {
      const byName = rt.principals.issued.filter((x) => x.name === args.to);
      if (byName.length > 1) {
        const known = rt.principals.principals.map((x) => x.agent_id).sort();
        throw new BusError("UNKNOWN_AGENT", `name 歧义，请用 agent_id：${args.to}`, { to: args.to, known_agents: known });
      }
      if (byName.length === 1) target = rt.principals.principals.find((x) => x.agent_id === byName[0]!.agent_id);
    }
    // P-s3-c2（《会话级身份提案 v1》第四例正主，2026-11-23）：to 支持 session_id 精确反查——
    // 跨会话委派自家池席（装机级 agent_id 相同，t-0167 to-self 误拒实弹）由此可达。精确等值
    // 匹配 duty/pool 占用的 session_id；多 agent 命中＝歧义拒（宁缺毋错）。台账记录解析后的
    // agent_id（delegatee），targetSid 随行供 to-self 会话级判定。
    let targetSid: string | undefined;
    if (!target && /^(sess_|session[-_])[A-Za-z0-9._-]+$/.test(args.to)) { // 三形状：zcode sess_／dsh session-／kimi session_（SESSION_SHAPE_RES 同口径）
      const hits: string[] = [];
      for (const e of rt.duty.duty) if (String(e.session_id ?? "") === args.to && e.agent_id) hits.push(e.agent_id);
      for (const pool of listPools(rt.home)) {
        for (const o of pool.occupancy) if (String(o.session_id ?? "") === args.to && o.agent_id) hits.push(o.agent_id);
      }
      const distinct = [...new Set(hits)];
      if (distinct.length > 1) {
        throw new BusError("UNKNOWN_AGENT", `session_id 命中多个 agent：${args.to}——请改用 agent_id`, { to: args.to, known_agents: distinct.sort() });
      }
      if (distinct.length === 1) {
        target = rt.principals.principals.find((x) => x.agent_id === distinct[0]);
        targetSid = args.to;
      }
    }
    if (!target) {
      const known = rt.principals.principals.map((x) => x.agent_id).sort();
      throw new BusError("UNKNOWN_AGENT", `目标 agent 不存在：${args.to}（bus_seats 可查在编名单）`, { to: args.to, known_agents: known });
    }
    // 敏感门建单闸（v3 主闸·t-0304 检 P1-2/P1-3＋t-0305 复审 P1-3/P2-7：主闸在 opDelegate——
    // intent 由委派方书写，御批后重报在 intent 带 [御批:已准 <日期>] 即过闸＝唯一官方出口可达；
    // fresh 单同闸堵「建单方纪律失守＋受派人首认即执行」绕隙。位置在 target 解析之后（P2-7：
    // to 不存在先报 UNKNOWN_AGENT，错误优先级正且不提前泄 hit）。边界注记（t-0304 检 P1-4）：
    // 机器闸只看 intent/acceptance 字面——token 纪律禁 intent 复述方案，方案正文（context_ref
    // 所指文件）的敏感动作由建单方审议层自查＋复核阶梯兜底，机器闸不读文件语义）。
    // v4（t-0306 P2-1 时序前置＋t-0322 裁点3 豁免面）：扫描面扩为 intent＋acceptance 拼接串——
    // v3 只扫 intent＝判据带敏感文本的单先执行完、complete 时才撞链单闸（工作已发生、复核环没建
    // 起来）；豁免判定收回到 args.intent 完整文法（acceptance 塞标记不再豁免，两闸口径归一）。
    // acceptance 形状校验在 validateDelegateChainArgs——此处防御性滤非串项防 crash。
    const accScan = Array.isArray(args.acceptance) ? args.acceptance.filter((a): a is string => typeof a === "string").join("\n") : "";
    const gateScanText = args.intent + (accScan !== "" ? "\n" + accScan : "");
    const gateHit = sensitiveGateHitOf(gateScanText, args.intent);
    if (gateHit !== undefined) {
      throw new BusError("SENSITIVE_GATE", `敏感门（建单闸）：intent/acceptance 命中敏感门模式「${gateHit}」——审议必停，命中即转御裁（机器不代行不可逆副作用）。唯一出口：奏请常政御批后，重报 intent 带 [御批:已准 <yyyy-MM-dd>]（完整文法含日期——裸标记/描述性提及/acceptance 塞标记不豁免）即可过闸（词表字面误伤同样走御批豁免——闸是防线不是精确过滤器，无字面改写旁门）。词表与判据详见 skill-body.md 敏感门节`, { field: "intent", hit: gateHit, gate: "sensitive-delegate", scanned: "intent+acceptance" });
    }
    if (target.agent_id === p.agent_id) {
      // P-s3-c2（2026-11-23 第四例正主）：to-self 防呆升会话级——只在「能确凿判定同会话」时拒
      // （infer 反查命中且 sid 与目标相同）；判不了（无 as_tag/infer 未命中）放行——sid 形状的 to
      // 是显式跨会话意图，误传自己 sid 仅自害无害（任务发给自己会话自己做），不阻塞合法跨会话
      // 委派（t-0167 真机重派实弹：操作者常多占用，occupancy 集合歧义不能当拒绝依据）。
      // agent_id/封号直派（无 sid 区分）在上方早段维持防呆拒，语义分层清晰。
      // L1 检单 P1 修法（左相验证 2 行·四向复正）：wsKey 收窄到目标工作区——undefined 全域查在
      // 跨工作区场景把「同 sid 判定」三类翻转（同工作区占用 vs 全域撞名）。
      const opWsKey = args.workspace_root !== undefined ? normalizeWorkspaceRoot(args.workspace_root).key : undefined;
      const opSid = sessionTag !== undefined ? sessionOfTag(rt, sessionTag, opWsKey, p.agent_id) : null;
      const isSelfBySession = opSid !== null && targetSid !== undefined && targetSid === opSid;
      const noSessionDistinction = targetSid === undefined; // agent_id/封号直派（P1-B②防退化：封号回退解析自己仍拒）
      if (isSelfBySession || noSessionDistinction) {
        throw new BusError("VALIDATION_ERROR", "to 不能是自己（to=self；跨会话委派自家池席请传目标会话的 session_id）", { field: "to", got: args.to, ...(opSid !== null ? { session_id: opSid } : {}) });
      }
    }
    if (!args.intent || typeof args.intent !== "string") throw new BusError("VALIDATION_ERROR", "缺少 intent", { field: "intent" });
    // 会话级定向 A（拟案 v1，2026-12-09 御批「准 A」）：to_session＝目标会话 session_tag（软警告
    // 形，人可读）。非空串校验；**不做**存在性硬校验（目标会话可以还没点卯——tag 原值落账回显，
    // 宁缺毋错；与 to_sid 的 sid 反查硬解析分形）。
    if (args.to_session !== undefined && (typeof args.to_session !== "string" || args.to_session.trim() === "")) {
      throw new BusError("VALIDATION_ERROR", "to_session 须为非空 session_tag（如 session-tag-demo）", { field: "to_session", got: args.to_session });
    }
    // 复核标记↔review_tier 双向闸 v2（2026-11-27 御批立项；t-0321 左相 L1 检【须改】五条全吸收；
    // v4 t-0322 裁点3-1：豁免判定收回到 args.intent 完整文法——拼接扫描面放宽时曾把豁免面一起
    // 放宽（御批塞 acceptance 也能开闸），与敏感门只看 intent 的口径不一致，一行改两闸归一）：
    // ①正向硬闸：扫描面（intent＋acceptance 拼接——P2-2 第三通道封堵）带 [复核:L*] 标记而缺
    //   review_tier 字段＝拒，**[御批:已准 <yyyy-MM-dd>] 唯一官方出口**（字面误伤「检修红单」
    //   工作流实测 3/3 自拦，无御批出口＝只剩改措辞旁门，违反 t-0305/0306 三轮立的「唯一官方
    //   出口是御批」；豁免面只认 intent 不认 acceptance）；
    // ②反向软提醒（nudgeReviewTierTagWarning）：复核类措辞缺字段/缺标记 → reconcile_warnings
    //   聚合一条不拒单（P2-4：t-0282 原形「措辞＋无标记＋无字段」47/164 张原判据两头沉默——
    //   立项要治的第一犯，判据扩为 REVIEW_INTENT_RE 命中面）。
    if (REVIEW_TAG_GATE_RE.test(gateScanText) && args.review_tier === undefined && !imperialApprovalOf(args.intent)) {
      throw new BusError("VALIDATION_ERROR", `intent 带 [复核:L*] 标记但缺 review_tier 字段——检级闸按字段判定，intent 字面不算数（t-0282/t-0318 二犯课，lessons.md §15）。重报时带 review_tier:"L1-lead"（左相主检）或 "L2-second"（御史 L2）或 "L0-self"（右相自检档）；字面误伤（如检修红单须引用标记形态）唯一官方出口＝intent 带 [御批:已准 <yyyy-MM-dd>]`, { field: "review_tier", gate: "review-tag-tier", intent_head: args.intent.slice(0, 48) });
    }
    const ctx = resolveAndObserve(p, args.workspace_root, info, args.client_cwd);
    // 批 1（v4 §3.2/⑮）：链入参校验先于任何状态改写（auto_next 只能设首单／开链必填 reviewer／
    // acceptance ≤3 条）。校验失败不留半截单。
    validateDelegateChainArgs(rt, p, args, ctx);
    // session_id 真据（t-0157 批）：session_tag → sessionOfTag 反查（duty/pool 占用里的 session_id）。
    // 未解析到＝不写字段（旧行逐字节兼容）。
    const sessionId = sessionTag !== undefined ? sessionOfTag(rt, sessionTag, ctx.key, p.agent_id) : null;

    // parent / depth / max_hops
    let depth = 0;
    let parentId: string | undefined;
    if (args.parent_id !== undefined) {
      const parent = ctx.tasks.get(args.parent_id);
      if (!parent) throw new BusError("TASK_NOT_FOUND", `父任务不存在：${args.parent_id}`, { task_id: args.parent_id });
      depth = (parent.depth ?? 0) + 1; // 兜底（左相 t-0130 R2 乙）：跨段 stub 理论上有 depth，防其他来源 undefined 使 NaN 静默绕过 hop 限
      parentId = parent.task_id;
      if (depth > DEFAULTS.maxHops) {
        throw new BusError("HOP_LIMIT_EXCEEDED", `委派深度超限：${depth} > max_hops=${DEFAULTS.maxHops}（改为直接办，或减少中转层级）`, { depth, max_hops: DEFAULTS.maxHops });
      }
    }
    // 并发委派上限（per delegator）
    // 批 1（v4 §3.3.8 不占并发名额）：并发闸计数**排除链单**——链单由总线代建、链主没主动派，
    // 计进名额会让链在飞时链主派不出新单（⑱）。链单另有独立上限（§3.3.9，见 spawnChainLink）。
    let concurrent = 0;
    for (const w of rt.ws.values()) {
      for (const t of w.tasks.values()) {
        if (isTerminal(t.status)) continue;
        if (t.delegator !== p.agent_id) continue;
        if (isChainLink(t)) continue;
        concurrent += 1;
      }
    }
    if (concurrent >= DEFAULTS.maxConcurrentDelegations) {
      throw new BusError("DELEGATION_LIMIT_EXCEEDED", `并发委派超限：${concurrent} >= ${DEFAULTS.maxConcurrentDelegations}（等既有委派收敛后再派，或先取消一张）`, { current: concurrent, limit: DEFAULTS.maxConcurrentDelegations });
    }

    const ttlMs = args.ttl !== undefined ? args.ttl * 1000 : DEFAULTS.taskIdleTtlMs;
    let taskId = rt.seq.nextTaskId();
    while (ctx.tasks.has(taskId)) taskId = rt.seq.nextTaskId(); // 计数器滞后兜底
    // 批 1（v4 §3.2/§3.3.6）：开链首单的链配置在此定格——root_id 就是首单 id。
    // 复核方由链主一次声明（reviewer.to/tier），链主当值 tag/sid 一并記入（接续单 created 行的
    // session_tag/session_id 要记**链主**，回报才能直投链主会话——filter.js:69-74）。
    const chainCfg: ChainInfo | null = args.auto_next === true
      ? {
          root_id: taskId,
          round: 0,
          max_rounds: 1, // §3.8：返工固定 1 轮（对齐章程「1 检 1 改 1 复检」的「1 改」）
          owner_agent: p.agent_id,
          ...(sessionTag !== undefined ? { owner_tag: sessionTag } : {}),
          ...(sessionId !== undefined && sessionId !== null ? { owner_sid: sessionId } : {}),
          reviewer_to: args.reviewer!.to,
          ...(args.reviewer!.tier !== undefined ? { reviewer_tier: args.reviewer!.tier } : {}),
          ...(args.acceptance !== undefined && args.acceptance.length > 0 ? { acceptance: args.acceptance.slice() } : {}),
          stage: 0,
        }
      : null;
    const task: Task = {
      task_id: taskId,
      workspace_root: ctx.root,
      ...(parentId !== undefined ? { parent_id: parentId } : {}),
      depth,
      status: "ready",
      intent: args.intent,
      ...(args.context_ref !== undefined ? { context_ref: args.context_ref } : {}),
      // 验收判据落 task 面（v1.12 堂议 t-0404 左相挖出修复）：此前仅 chainCfg 一处——普通单静默
      // 丢弃、链单受方投影也看不见。现两形态都落顶层；链单 chain.acceptance 照旧（继承源不动）。
      ...(args.acceptance !== undefined && args.acceptance.length > 0 ? { acceptance: args.acceptance.slice() } : {}),
      delegator: p.agent_id,
      delegatee: target.agent_id,
      ...(targetSid !== undefined ? { to_sid: targetSid } : {}), // P-s3-c2 补账：目标会话真据落账（t-0172 实弹缺口）
      ...(args.to_session !== undefined ? { to_session: args.to_session } : {}), // 会话级定向 A：tag 形软警告落账（与 to_sid 硬绑分形，勿互相写）
      lease_epoch: 0,
      active_files: [],
      ttl: ttlMs,
      created_at: rt.isoNow(),
      last_activity_ms: nowFn(),
      owner_history: [],
      artifacts: [],
      ...(args.cross_project === true ? { cross_project: true } : {}),
      ...(args.review_tier !== undefined ? { review_tier: args.review_tier } : {}),
      // 批 0（v4 §3.5 写法一）：显式声明才置位——**不写 || true 兜底**（⑥b 负锚的变异点就在这）。
      ...(args.verdict_required === true ? { verdict_required: true } : {}),
      // 批 1（v4 §3.3.6）：首单即开链——chain 全字段在这一步定格（root_id=自己的 taskId），
      // 后续接续单由 spawnChainLink 继承并只改 round/stage。
      ...(chainCfg !== null ? { chain: chainCfg } : {}),
      schema_version: SCHEMA_VERSION,
    };
    // ── RLY-01 三段式·第 1 段：先原子追加 prepared（方案卷 §五·RLY-01 步骤 2）─────────────
    // 顺序纪律：prepared 落盘 **先于** task.created 事件。崩在这之后、事件之前 → 启动对账见
    // 「prepared 无对应 task.created」→ 丢弃（单不存在，投了是幽灵投递）。反过来先发事件再写
    // outbox 则崩点会造出「事件已落、投递意图丢失」＝尾窗滑出后静默丢单，正是本件要治的病。
    // created_seq 取本单将要占的 seq 之后值不可知（emit 内分配），故落 outbox 时用 seq 快照 +
    // 事件落盘后按实际 seq 补升——对账与投递面只认 task_id，seq 仅供审计排序。
    if (rt.wakeOutboxEnabled) {
      const prepared: WakeOutboxEntry = {
        delivery_id: deliveryIdOf(taskId, target.agent_id),
        task_id: taskId,
        target_agent: target.agent_id,
        workspace_key: ctx.key,
        created_seq: rt.seq.current,
        state: "prepared",
        attempts: 0,
        next_retry_at: null,
        ts: rt.isoNow(),
      };
      appendOutbox(ctx.root, prepared);
    }
    ctx.tasks.set(taskId, task);
    nudgeReviewIntentWarning(rt, ctx, task); // ㉙：建单软提醒（复核类措辞缺 verdict_required→reconcile_warnings 记告警不拒单）
    nudgeReviewTierTagWarning(rt, ctx, task); // 双向闸反向支：review_tier 有而 intent 无 [复核:L*] 标记→软提醒不拒单
    nudgeTierVerdictWarning(rt, ctx, task); // t-0327 左相附记：检级单未声明 verdict_required→裁决落不了台账（软提醒不拒单）
    ix().emit(ctx, {
      kind: "task.created",
      agent_id: p.agent_id,
      ide: p.ide,
      model: info?.model,
      run_id: info?.run_id,
      task_id: taskId,
      ...(sessionTag !== undefined ? { session_tag: sessionTag } : {}),
      ...(sessionId !== undefined && sessionId !== null ? { session_id: sessionId } : {}),
      ...(chainCfg !== null ? { chain: chainCfg } : {}),
      payload: { intent: args.intent, ...(args.context_ref !== undefined ? { context_ref: args.context_ref } : {}), ...(args.acceptance !== undefined && args.acceptance.length > 0 ? { acceptance: args.acceptance.slice() } : {}), to: target.agent_id, ...(targetSid !== undefined ? { to_sid: targetSid } : {}), ...(args.to_session !== undefined ? { to_session: args.to_session } : {}), ttl_ms: ttlMs, depth, ...(parentId !== undefined ? { parent_id: parentId } : {}), ...(args.cross_project === true ? { cross_project: true } : {}), ...(args.review_tier !== undefined ? { review_tier: args.review_tier } : {}), ...(args.verdict_required === true ? { verdict_required: true } : {}), ...(chainCfg !== null ? { chain: chainCfg } : {}) },
    });
    // ── RLY-01 三段式·第 2 段：事件已落盘 → prepared 升 pending（步骤 2）───────────────────
    // 崩在本行之前 → 启动对账见「有 task.created 但 outbox 仍 prepared」→ 补升 pending（不回滚
    // 已落事件）。故本行是**幂等可重放**的：重复执行只是再追加一条 pending，折叠后仍是 pending。
    if (rt.wakeOutboxEnabled) {
      const pendingEntry: WakeOutboxEntry = {
        delivery_id: deliveryIdOf(taskId, target.agent_id),
        task_id: taskId,
        target_agent: target.agent_id,
        workspace_key: ctx.key,
        created_seq: rt.seq.current,
        state: "pending",
        attempts: 0,
        next_retry_at: null,
        ts: rt.isoNow(),
      };
      appendOutbox(ctx.root, pendingEntry);
    }
    // 派单面失位守卫（2026-12-04 常政批「批准」；判据五改——①质询「只能靠时间默认？不对吧」升检测级；
    // ②裁「10 分钟没接单来判断比较合适」淘汰在线钟推断级；③补裁「没接单的前提是没有正在处理任务」
    // 前置 !hasInflight；④左相 t-0436 L1 P1-1 修「池席恒假」：opPoolCheckin 只写 pool.occupancy 不写
    // duty.duty（桥对池只报不清场＝池席 by construction 零 duty 条目）——原 detected 判据对池席恒触发
    // 「已证死」、idle_queue 永不进入（现网 mimo/codex 实弹），修＝**在场判据双源** duty ∪ 池 occupancy
    // （桥侧 judgeDutyEntry 早已双源，口径对齐）＋**idle_queue 扫面改目标 workspace_roots**（原 rt2.ws
    // 全库扫＝跨工作区泄漏 task_id，违反 acc-47 暴露阶梯——池席跨项目，落点按目标的 roots 扫）；
    // ⑤常政旨「二类三类开工」升第三级 bridge_stale（detected 已知边界销账）：**detected（检测级）**：
    // 双源（duty ∪ 池 occupancy）查无此人＝桥探活挂印闭环的死实锤面（judgeDutyEntry 时间窗扳机→
    // probe 探活→isConclusiveDeath("sessionNotFound") 定死→自动挂印）；**bridge_stale（检测级·第三级）**：
    // 有活跃条目但可判条目（有 bridge_seen_at）**全部停跳超 bridgeStaleWindowMs**＝宿主侧桥死→6h
    // 超时自动挂印无人执行→duty 条目时间冻结、detected 抓不到「桥死了的离场」（12-04 晨实锚：全席
    // bridge_seen_at 停跳隔夜未归）；任一条目心跳新鲜不判（一座活桥在＝单可能被接，与判据受众
    // 「这单会不会被接」自洽）、零可判条目（旧桥无心跳）不判＝宁漏勿假；**idle_queue（单侧证据级，
    // 常政裁主判据）**：目标名下无在飞在干活（!hasInflight）且其 workspace_roots 范围内存在
    // status==="ready" 未认领超 onlineWindowMs 的躺单，最老一张 id＋躺龄附警告。三级互斥单出
    // （bridge_stale 优先于 idle_queue——停跳是更强的席状态证据）。**软警告不拒单**；内存遍历零 token。
    let targetOfflineWarning: DelegateResult["target_offline_warning"];
    if (target !== undefined) {
      const hasActivePresence = rt2.duty.duty.some((d) => d.agent_id === target.agent_id) || listPools(rt2.home).some((p2) => p2.occupancy.some((o) => o.agent_id === target.agent_id));
      if (!hasActivePresence) {
        targetOfflineWarning = { agent_id: target.agent_id, level: "detected", reason: "no_active_duty" };
      } else {
        const now = nowFn();
        // 第三级 bridge_stale：收目标全部活跃条目中可判条目（有 bridge_seen_at 的，Date.parse 失败
        // ＝畸形值也不判）的心跳龄；全部停跳超窗才判，附停龄最长条目 seat/tag/停跳时长
        const heartbeatEntries: { seat: string; tag: string; seenMs: number }[] = [];
        for (const d of rt2.duty.duty) {
          if (d.agent_id !== target.agent_id) continue;
          const seenMs = d.bridge_seen_at !== undefined ? Date.parse(d.bridge_seen_at) : NaN;
          if (!Number.isNaN(seenMs)) heartbeatEntries.push({ seat: d.seat, tag: d.tag, seenMs });
        }
        for (const p2 of listPools(rt2.home)) {
          for (const o of p2.occupancy) {
            if (o.agent_id !== target.agent_id) continue;
            const seenMs = o.bridge_seen_at !== undefined ? Date.parse(o.bridge_seen_at) : NaN;
            if (!Number.isNaN(seenMs)) heartbeatEntries.push({ seat: o.seat, tag: o.tag ?? o.seat, seenMs });
          }
        }
        const hasFreshHeartbeat = heartbeatEntries.some((e) => now - e.seenMs <= DEFAULTS.bridgeStaleWindowMs);
        if (heartbeatEntries.length > 0 && !hasFreshHeartbeat) {
          const stalest = heartbeatEntries.reduce((a, b) => (b.seenMs < a.seenMs ? b : a));
          targetOfflineWarning = { agent_id: target.agent_id, level: "bridge_stale", reason: "bridge_heartbeat_stale", oldest_entry_seat: stalest.seat, oldest_entry_tag: stalest.tag, stale_for_ms: now - stalest.seenMs };
        }
        if (targetOfflineWarning === undefined) {
          let hasInflight = false;
          let oldest: { task_id: string; ageMs: number } | undefined;
          const scopeCtxs = (target.workspace_roots ?? []).map((r) => rt2.ws.get(normalizeWorkspaceRoot(r).key)).filter((c): c is WorkspaceCtx => c !== undefined);
          for (const c of scopeCtxs) {
            for (const t of c.tasks.values()) {
              if (t.delegatee !== target.agent_id) continue;
              if (t.status === "claimed" || t.status === "working") { hasInflight = true; break; }
              if (t.status !== "ready" || t.nudge === true) continue; // 躺单＝派给目标的 ready 实单（催办单/通知单非其接单意愿证据，排除）
              const ageMs = now - (t.nudge_clock_at ?? t.last_activity_ms);
              if (ageMs > DEFAULTS.onlineWindowMs && (oldest === undefined || ageMs > oldest.ageMs)) oldest = { task_id: t.task_id, ageMs };
            }
            if (hasInflight) break;
          }
          if (!hasInflight && oldest !== undefined) targetOfflineWarning = { agent_id: target.agent_id, level: "idle_queue", reason: "unclaimed_backlog", oldest_task_id: oldest.task_id, oldest_unclaimed_ms: oldest.ageMs };
        }
      }
    }
    return { ok: true, task_id: taskId, state_digest: buildSK(p, [ctx.key]), ...(targetOfflineWarning !== undefined ? { target_offline_warning: targetOfflineWarning } : {}) };
  }
  return { sidOfTag, spawnChainLink, opDelegate };
}
export type OpsDelegate = ReturnType<typeof wireOpsDelegate>;
