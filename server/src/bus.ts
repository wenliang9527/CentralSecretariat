// bus.ts — 状态机与 6 个工具（bus_ 前缀）＋ D7 双档 digest ＋ lease/epoch ＋ 运行时组装
// ⚠️ SDK factory 每请求执行、实例不持状态（§7.1-8）——HTTP 入口持有的 runtime 必须是 module scope 单例。
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import crypto, { createHash } from "node:crypto";
import {
  DEFAULTS,
  gcExternalPayloadsWithDigest,
  payloadRefToPath,
  SCHEMA_VERSION,
  GlobalSeq,
  HooksLog,
  LedgerStore,
  SnapshotStore,
  EventStream,
  eventToLedgerRow,
  acquireBusLock,
  releaseBusLock,
  loadPrincipals,
  savePrincipals,
  loadWorkspacesFile,
  saveWorkspacesFile,
  loadConfig,
  loadConfigChecked,
  saveConfig,
  loadDuty,
  saveDuty,
  dutyMtimeOf,
  principalsMtimeOf,
  migrateOnDutyToDuty,
  onDutyResidueCount,
  readJsonl,
  type BusEvent,
  type BusLockContent,
  type DutyEntry,
  type DutyFile,
  type EventKind,
  type LedgerRow,
  type PrincipalsFile,
  type Principal,
  type SupersededEntry,
  type ChainInfo,
  type ChainVia,
  type ReviewTier,
  type Task,
  type TerminalStatus,
  type Verdict,
  type VerdictFinding,
  type WorkspacesFile,
  TASK_TERMINAL_STATUSES,
} from "./store.js";
import { loadSeatsModel, type NormalizedSeat, type SeatsModel } from "./seats.js";
import { normalizeWorkspaceRoot, resolveWorkspace, type WorkspaceResolutionResult } from "./workspace.js";
import {
  loadPool,
  mintPool,
  savePool,
  listPools,
  normalizePoolWsKey,
  poolPathOf,
  DEFAULT_POOL_SEATS,
  type PoolFile,
} from "./pool.js";
import { BusError, imperialApprovalOf, sensitiveGateHitOf, sensitiveHitOf } from "./bus/sensitive-gate.js";
import { skillBlockFor } from "./bus/skill.js";

/**
 * 值守覆盖自报判读（t-0365 乙）：读 <home>/hook-state/active-ws.json（bus-watch 每轮自报现役 ws
 * 集合），判显式传入的 workspace_key 是否在值守圈内。弱证据宽容形态：文件缺/读不了/形状怪 →
 * unknown（不报警、不进健康面——值守器未换代或无 watch 进程都是合法部署态）。tmp 残留（rename
 * 中断）也归 unknown——半份文件不是证据。
 */
export function watchCoverageOf(home: string, wsKey: string): { status: "enrolled" | "uncovered" | "unknown"; reported_at?: string } {
  const file = path.join(home, "hook-state", "active-ws.json");
  let raw: string;
  try {
    raw = fs.readFileSync(file, "utf8");
  } catch {
    return { status: "unknown" };
  }
  let doc: unknown;
  try {
    doc = JSON.parse(raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw);
  } catch {
    return { status: "unknown" };
  }
  if (doc === null || typeof doc !== "object") return { status: "unknown" };
  const wsList = (doc as Record<string, unknown>)["ws"];
  const ts = typeof (doc as Record<string, unknown>)["ts"] === "string" ? (doc as Record<string, unknown>)["ts"] as string : undefined;
  if (!Array.isArray(wsList)) return { status: "unknown" };
  const keys = wsList.filter((k): k is string => typeof k === "string").map((k) => k.replace(/\\/g, "/").trim().replace(/\/+$/, "").toLowerCase());
  // 查询侧同归一（纵深：server 正路 normalizeWorkspaceRoot 已归一，但函数自身不信任调用方——
  // 2026-11-30 右相终检锚暴露尾斜杠/反斜杠直传边界）。
  const want = wsKey.replace(/\\/g, "/").trim().replace(/\/+$/, "").toLowerCase();
  return keys.includes(want) ? { status: "enrolled", ...(ts !== undefined ? { reported_at: ts } : {}) } : { status: "uncovered", ...(ts !== undefined ? { reported_at: ts } : {}) };
}

import { isTerminal, stableJsonOf, toForwardSlash, toPublicTask, type TaskPublic, VERDICT_CN } from "./bus/util.js";
import { assembleChainIntent, chainInflightOf, countFindings, ctxOfTask, existingLinkOf, isChainLink, validateCompleteChainArgs, validateDelegateChainArgs } from "./bus/chain.js";
import { availableTagsOf, sessionOfTag, sessionTagOf, sessionTagSourceOf, sidRecordConflictHint, sidRecordDutyPoolSids } from "./bus/duty.js";
import { assembleReceipt, hasVerdictHead, validateVerdictArgs } from "./bus/verdict.js";

// —— B 级拆分 B1（2026-11-28，拟案 v2 §1.4）：顶层纯件迁 bus/sensitive-gate.ts·bus/skill.ts·bus/util.ts ——
// 对外符号经 re-export 保持原 import 面零变化（tests/acceptance/helpers.ts:7、tools.ts:8、http.ts 取用面不动）；
// skill 正文路径随迁改 ../../templates（bus/ 子目录深一层）。
export { BusError, ERROR_CODES, SENSITIVE_PATTERNS_EN, SENSITIVE_PATTERNS_ZH, sensitiveGateHitOf, sensitiveHitOf, type ErrorCode } from "./bus/sensitive-gate.js";
export { isTerminal, stableJsonOf, toForwardSlash, toPublicTask, type TaskPublic } from "./bus/util.js";
// —— B3（2026-11-28）：闸面域软提醒族迁 bus/gates.ts（原闭包 private，仅内部 import 不 re-export；
// nudge* 原闭包 rt 引用改显式 rt2 首参，调用方传 rt 行为等价）
import { chainGateTagOf, nudgeReviewIntentWarning, nudgeReviewTierTagWarning, nudgeTierVerdictWarning, parseChainGateLine, pushAggregateWarning, REVIEW_TAG_GATE_RE } from "./bus/gates.js";

// ---------------------------------------------------------------------------
// 运行时
// ---------------------------------------------------------------------------

export interface ClientInfoSelfReport {
  name?: string; // clientInfo.name（自报，best-effort）
  version?: string;
  model?: string;
  run_id?: string;
}

export interface WorkspaceCtx {
  key: string;
  root: string; // 原拼写
  stream: EventStream;
  ledger: LedgerStore;
  snapshot: SnapshotStore;
  tasks: Map<string, Task>;
}

export interface RuntimeOptions {
  home?: string; // 覆盖 ~/.agent-bus（测试注入）
  now?: () => number; // 可注入时钟（§7.2 确定性）
  scanIntervalMs?: number;
  /** 注入段参数（测试轮转/归档用；生产缺省 50k/2 段） */
  streamOpts?: { segmentSize?: number; activeSegments?: number };
  hooksOpts?: { maxBytes?: number; keep?: number };
  /** F-A11-1 崩溃注入点：终态事件 append 之后、台账 append 之前抛出 */
  crashPoint?: "after-event-before-ledger" | null;
  onReconcileWarning?: (warnings: string[]) => void;
}

export interface Runtime {
  home: string;
  status: "starting" | "ready";
  opts: Required<Pick<RuntimeOptions, "scanIntervalMs">> & RuntimeOptions;
  now(): number;
  isoNow(): string;
  seq: GlobalSeq;
  hooks: HooksLog;
  principals: PrincipalsFile;
  workspaces: WorkspacesFile;
  /** 当值表（点卯制 P2，提案 §5.1；持久化于 home/duty.json） */
  duty: DutyFile;
  /** 严格模式开关（提案 §5.2；config.json strict_session，默认 off） */
  strictSession: boolean;
  /** 解析层拟案 v2（t-0122 堂议③）：client_cwd 后代唯一命中自动归一——默认 false（config resolve_ws_auto） */
  resolveWsAuto: boolean;
  /** 解析层拟案 v2（同）：as_tag 缺省且该 workspace 恰一个活跃 tag 时自动采用——默认 true（config as_tag_infer） */
  asTagInfer: boolean;
  /** 批 1（v4 §3.9 总闸）：auto_chain===false 时拒一切 next/auto_next（config.json，重启生效） */
  autoChain: boolean;
  /** 批 1（v4 §3.3.5）：to_sid 时限降级阈值 ms（默认 5 分钟，config.chain_to_sid_timeout_ms 可配） */
  chainToSidTimeoutMs: number;
  /** 批 1b（v4 §3.6）：催办触发阈值 ms（建单/断租后 5 分钟无人接手，config.chain_nudge_timeout_ms 可配） */
  chainNudgeTimeoutMs: number;
  /** 批 1b（v4 §3.6）：催办间隔下限 ms（≥3 分钟，config.chain_nudge_interval_ms 可配） */
  chainNudgeIntervalMs: number;
  /** 甲案（2026-12-03 御批「批准」）：定向单催办阈值 ms（建单后 30 分钟无人接手，config.directed_nudge_timeout_ms 可配） */
  directedNudgeTimeoutMs: number;
  ws: Map<string, WorkspaceCtx>;
  reconcileWarnings: string[];
  /** 启动期诊断告警条数上界（t-0370：load() 收尾定标——reconcileWarnings[0, n) 即启动期重建诊断行，
   *  其后一律运行期告警。一次性化交付按此分界：启动期行首报全文、其后只报计数；运行期行每回报。 */
  startupWarnCount: number;
  /** 每 principal 已收过全文的启动期告警指纹集（进程生命周期内存态——重启＝新会话期，自然重报全文） */
  deliveredStartupWarnings: Map<string, Set<string>>;
  /** 配置严格校验面（2026-11-25 六①修法 1/3 整批）：写了但非法/未知键/解析失败的报警——
   *  缺键零噪音；无 [key] 前缀＝全局行恒可见（㉙ 教训：带前缀会被 scope 闸当工作区 key 滤掉） */
  configWarnings: string[];
  /** 现役开关一行（修法 3：一眼看见总线实际执行什么，防「静默开」变「静默关」）——恒附骨架档 config_flags */
  configFlags: string;
  lastPayloadGcAt: number; // 外置 payload GC 节流（1h/轮，随 scan）
  load(): void;
  scan(): void;
  close(): void;
  savePrincipals(): void;
  saveDuty(): void;
  /** P-0 件 3：duty.json mtime 变了才整表重读（单一入口，requirePrincipal 统一钩子调用） */
  reloadDutyIfChanged(): void;
  // 以下由 createRuntime 闭包填充
  findPrincipal(token: string): Principal | undefined;
  ensurePrincipal(token: string, info?: ClientInfoSelfReport): Principal;
  resolveFor(principal: Principal, workspaceRootParam?: string, clientCwd?: string): WorkspaceResolutionResult;
  opStatus(p: Principal, args: StatusArgs, info?: ClientInfoSelfReport): StatusResult;
  opDelegate(p: Principal, args: DelegateArgs, info?: ClientInfoSelfReport): DelegateResult;
  opClaim(p: Principal, args: ClaimArgs, info?: ClientInfoSelfReport): ClaimResult;
  opProgress(p: Principal, args: ProgressArgs, info?: ClientInfoSelfReport): ProgressResult;
  opComplete(p: Principal, args: CompleteArgs, info?: ClientInfoSelfReport): TerminalResult;
  opFail(p: Principal, args: FailArgs, info?: ClientInfoSelfReport): TerminalResult;
  opCancel(p: Principal, args: CancelArgs, info?: ClientInfoSelfReport): CancelResult;
  /** 列编制＋当值占用现状（只读；seats.json 读不到→「编制未知」不报错，三分判定） */
  opSeats(p: Principal): SeatsResult;
  /** 在飞租约诊断视图（只读，查了才见——E2 EV-09 御批落地面 2026-11-25 三席堂议收敛） */
  opLeaseTable(p: Principal, args: LeaseTableArgs): LeaseTableResult;
  /** 认领当值（点卯/接印）；seats.json 可读且 V0–V10 过才可认席（失败返回具体 V 规则名） */
  opCheckin(p: Principal, args: CheckinArgs): CheckinResult;
  /** 释放当值（挂印）；tag 须属调用方 */
  opCheckout(p: Principal, args: CheckoutArgs): CheckoutResult;
  /** 错误路径也恒附骨架档：按给定作用域构 SK（空数组＝全局＋ambiguous） */
  skFor(p: Principal, scopeKeys: string[]): SkeletonDigest;
  /** 全局 watermark（A12 公式；测试与 doctor 用） */
  watermark(): number;
  /** 仅解析＋观测工作区（fixture 注册用；不发 task 事件；agent.joined 照常首发） */
  join(p: Principal, workspaceRootParam?: string): WorkspaceCtx;
  /** 等待全部工作区在途异步归档归零（fixture 确定性；生产关停路径可用） */
  quiesce(timeoutMs?: number): Promise<void>;
  startCrashAtLedger(): void;
}

/**
 * 会话维度（点卯制 P2，提案 §5.2）：业务工具顶层可选 as_tag——必须是本 agent 已 checkin
 * 的活跃当值 tag，否则 UNKNOWN_SESSION；不传＝旧语义（无 session_tag）。自述非认证（硬约束 2 方案 A）。
 */
export interface StatusArgs {
  since?: number;
  workspace_root?: string;
  as_tag?: string;
  /** 在场投影（2026-12-01 常政批「总线没有标志嘛」）：显式 true 才附全员三态，默认省略＝零预算增量 */
  presence?: boolean;
  /** 解析层拟案 v2：客户端 cwd（shim 自动附带；server 只读作归属解析提示，非凭证） */
  client_cwd?: string;
}
export interface DelegateArgs {
  to: string;
  intent: string;
  context_ref?: string;
  ttl?: number; // 秒
  parent_id?: string;
  workspace_root?: string;
  as_tag?: string;
  /** 解析层拟案 v2：客户端 cwd（shim 自动附带；server 只读作归属解析提示，非凭证） */
  client_cwd?: string;
  /** 项目本位 v1.1 批④：跨项目协调单标记（默认 false＝项目内单） */
  cross_project?: boolean;
  /** 复核档位：非空＝复核单（宰相层项目内唯一合法入场券，章程 v1.8 附录E） */
  review_tier?: "L0-self" | "L1-lead" | "L2-second";
  /** 批 0（自主链拟案 v4 §3.5 写法一）：显式声明本单完成须交裁决。**默认 false**——⑥b 负锚钉死
   *  「默认值改成 true 即红」，故此处禁止写成 optional-with-true 或服务端兜底 true。 */
  verdict_required?: boolean;
  /** 批 1（v4 §3.2）：开自主链。**只能设在首单**（无 parent，或 parent 非链单）；后续单由总线代建继承。
   *  开链时须同时声明 reviewer。 */
  auto_next?: boolean;
  /** 批 1（v4 §3.2/P1-2）：复核方由链主一次声明、全链继承（含复检同检方，对齐「1 检 1 改 1 复检」）。
   *  auto_next:true 必填；完成方不得自填（bus_complete 只声明 next.kind）。 */
  reviewer?: { to: string; tier?: ReviewTier };
  /** 批 1（v4 §3.2/㉚）：验收判据（≤3 条、条条可检）。原文随单贯穿到每一张接续单意图里，
   *  并写明「裁决只对这几条负责」。 */
  acceptance?: string[];
}
export interface ClaimArgs {
  task_id: string;
  workspace_root?: string;
  as_tag?: string;
  /** 租约 B（常政四裁定）：认领时定的租约时长 ms——封顶 ≤3600000（3600s），缺省 DEFAULTS.leaseTtlMs。
   *  落 task.lease_ms 后三续约点跟随（「一拍设足」）；重认领＝新租约（缺省回 600s，不继承前任）。 */
  lease_ms?: number;
  /** 解析层拟案 v2：客户端 cwd（shim 自动附带；server 只读作归属解析提示，非凭证） */
  client_cwd?: string;
}
export interface ProgressArgs {
  task_id: string;
  summary?: string;
  artifact_ref?: string;
  files_touched?: string[];
  status?: "blocked";
  workspace_root?: string;
  as_tag?: string;
  /** 解析层拟案 v2：客户端 cwd（shim 自动附带；server 只读作归属解析提示，非凭证） */
  client_cwd?: string;
}
export interface CompleteArgs {
  task_id: string;
  result_ref: string;
  summary?: string;
  /** 批 0（v4 §3.2）：裁决词。值域外的值由 opComplete 拒（不是靠 zod——HTTP 直连也须守住）。 */
  verdict?: Verdict;
  /** 批 0：发现项（≤8 条、每条 text ≤120 字、level ∈ P0/P1/P2）。上限同服务端复核。 */
  findings?: VerdictFinding[];
  /** 批 1（v4 §3.2/P1-2）：接续声明。**完成方只声明 kind，不填 to/tier**——复核方从链配置继承。
   *  review＝已送检（建复核单）；rework＝需修订、建返工单（可附 intent 交代怎么改）。 */
  next?: { kind: "review" } | { kind: "rework"; intent?: string };
  workspace_root?: string;
  as_tag?: string;
  /** 解析层拟案 v2：客户端 cwd（shim 自动附带；server 只读作归属解析提示，非凭证） */
  client_cwd?: string;
}
export interface FailArgs {
  task_id: string;
  reason: string;
  workspace_root?: string;
  as_tag?: string;
  /** 解析层拟案 v2：客户端 cwd（shim 自动附带；server 只读作归属解析提示，非凭证） */
  client_cwd?: string;
}
export interface CancelArgs {
  task_id: string;
  reason?: string;
  workspace_root?: string;
  as_tag?: string;
  /** 解析层拟案 v2：客户端 cwd（shim 自动附带；server 只读作归属解析提示，非凭证） */
  client_cwd?: string;
}

/**
 * 点卯认领当值（提案 §5.1）；席位被占须显式 takeover:true（接印，旧条目进 superseded）。
 * 当值×工作区维度提案 §2.1/§2.2 新增两入参：
 * · workspace——本工作区根路径（server 归一化为 registry 小写 key 写入条目；同席占用/takeover 判定按
 *   「同席×同工作区」比较，比较走 normalizeKey，禁止原始路径字符串相等——t-0035 大小写坑）。
 * · acting——显式代当（案 a）：席 seal≠调用方封号时必须 true 才放行；条目记 agent_id=调用方＋acting=true。
 * · session_id——〔P-0 件 0〕会话自报（zcode 读 $env:ZCODE_SESSION_ID／DSH 读 $env:DSH_SESSION_ID，
 *   取不到留空）：桥投递的唯一依据（route.js 按 workspace 匹配条目后取它投递）——P-0 单表化前必须
 *   进 P2 条目，否则桥读 duty.json 恒 blocked（t-0046 硬冲突 1 实测）；重复点卯幂等分支同步更新。
 */
export interface CheckinArgs {
  seat: string;
  tag?: string;
  takeover?: boolean;
  workspace?: string;
  acting?: boolean;
  session_id?: string;
}
/** 挂印释放当值（提案 §5.1）；tag 须属调用方 */
export interface CheckoutArgs {
  tag: string;
}

export interface SkeletonDigest {
  seq: number;
  new: number;
  pending: number;
  task_status: "idle" | "available" | "holding";
  holding?: string[];
  delegated_updates?: { done?: string[]; failed?: string[]; expired?: string[]; cancelled?: string[] };
  // delegated_inflight（#4）**只在 DetailDigest（bus_status）**——不在本接口：工具随附 SK 若携带，
  // cursor 不推进语义会让它随每次 opProgress 重复下发，打爆 D7 注入预算（验收 3/7 实测红——
  // 2026-11-21 右相裁量收窄：inflight 收归 bus_status 专属段，重报面（御史 R2）随之消解）。
  /** 对账告警（仅非空时出字段——t-0057 §三 甲案：告警必须经 bus_status 可达，写进没人读的数组＝没修） */
  reconcile_warnings?: string[];
  /** 现役开关一行（六①修法 3，2026-11-25）：恒显总线实际在执行什么——「auto_chain=off」一眼可见，
   *  防「静默开」变「静默关」（与修法 1 同批落地的理由）。恒附＝每次工具响应都在，约 60B（acc-35 预算内） */
  config_flags?: string;
  /** token P0 封顶标记（随 SK 每工具响应下发——量级=短字符串，不受 D7 注入预算约束） */
  delegated_updates_truncated?: number;
  /** 停滞告警（清账批「都开始完成」#3）：①ready 定向单无人认领超时②租约临期（含委派方视角＝
   *  承办者停摆观察窗；持有者经 opStatus 查询即续租故恒静默，sk 无续约路径故仍可见）。 */
  stall_warnings?: string[];
  /** Needs you 聚合视角（调研卷 §六-① orca needs-you-fold 吸收，2026-11-27）：作用域内「需要人
   *  介入」的单——blocked（执行让出待援，机器不自动接）＋awaiting_verdict（verdict_required 单
   *  停 ready＝让出等裁决，t-0256 实锚形态）。与 stall_warnings（per-principal 时序告警）互补：
   *  needs_you 是「哪些单卡在我这里」的**相关方视角**（t-0311 检 P2-2 修订；非公共看板）。仅非空时出
   *  字段（SK 体量纪律）。t-0314 复审 P2-3：awaiting_verdict 组删除——其唯一可达路径＝认领后断租
   *  回 ready，与 delegated_inflight 同一事实两处报（台账 21 张裁决单 3 张 lease_expired），无独立
   *  语义；让出待援统一由 blocked 组承担。 */
  needs_you?: { blocked?: string[] };
  hint: string;
  ambiguous?: boolean;
}

export interface DetailDigest extends Omit<SkeletonDigest, "delegated_updates"> {
  /** 我委派的在飞单中间态（#4·租约与中间态批 v2 §三；常政裁定「无变化不带字段」）。
   *  **bus_status 专属**（D7 预算——见 SkeletonDigest 注记）。判据＝(cursor, now] 区间有 task.*
   *  动静＋我委派＋曾被认领（lease_epoch>0）＋非终态；bootstrap（cursor 落后 watermark）退化为
   *  现状快照（列全量非终态委派单——御史 t-0133 R1，对齐 A12）。lease_expired 回 ready 无 owner
   *  ＝下游死了的可见信号。字段锁死三个（御 S1：勿塞长字段）。 */
  delegated_inflight?: { task_id: string; status: "claimed" | "working" | "blocked" | "ready"; lease_owner?: string }[];
  delegated_updates?: {
    done?: { task_id: string; terminal: "completed"; result_ref?: string; summary?: string }[];
    failed?: { task_id: string; terminal: "failed"; reason?: string }[];
    expired?: { task_id: string; terminal: "expired" }[];
    cancelled?: { task_id: string; terminal: "cancelled" }[];
  };
  /** token P0 封顶标记（2026-11-22）：delegated_updates 超过 DEFAULTS.delegatedUpdatesCap 时＝被截断，值＝截断前总条数（游标推进独立不受影响——终态行不再重报，仅展示面收窄）。 */
  delegated_updates_truncated?: number;
  /** 停滞告警（清账批「都开始完成」#3，2026-11-22）：per-principal 现算两条——①名下 ready 定向单
   *  超 unclaimedAlarmMs 无人认领（三唤醒通道全哑的兜底信号）；②名下租约临期（leaseExpireWarnMs
   *  内到期断租）。非持久、与 reconcile_warnings（server 健康面）分字段。 */
  stall_warnings?: string[];
  workspaces: Record<string, { pending: number; new: number }>;
  recent_events?: { seq: number; ts: string; kind: EventKind; task_id?: string; agent_id: string }[];
}

export interface StatusResult {
  you: { agent_id: string; ide: string; cursor: number; workspace_roots: string[] };
  state_digest: DetailDigest;
  bootstrap: boolean;
  watermark_gap?: true;
  available_from?: number;
  events: { seq: number; ts: string; kind: EventKind; task_id?: string; agent_id: string }[];
  truncated?: true;
  /** SKILL stub 化（orca B 吸收·甲案，2026-11-26）：条款正文下发块——仅「该 agent 尚未收到过
   *  当前版本」的轮次携带 body（首调/版本变更轮），同版本轮键整体缺席。模板缺失（开源快照）＝
   *  永远缺席，读方零感知（orca 降级哲学）。 */
  skill?: { version: string; body: string };
  /** 值守覆盖自报判读（t-0365 乙）：显式传 workspace_root 时才携带——enrolled＝值守圈在册／
   *  uncovered＝不在（新项目未登记，提示走 watch-enroll）；unknown＝自报文件缺/读不了（值守器
   *  未换代或无 watch 进程——弱证据不报警，不构成健康面）。 */
  watch_coverage?: { status: "enrolled" | "uncovered" | "unknown"; reported_at?: string };
  /** 在场投影（2026-12-01 常政批）：显式 presence:true 才携带——全员 {agent_id, ide, last_seen_ms,
   *  inflight, state}；state＝busy(名下在飞>0)／active(last_seen<onlineWindowMs)／idle。数据源＝
   *  requirePrincipal/verifyBearer 每调用刷新的 last_seen_ms（内存权威，opStatus 落盘）＋任务表
   *  lease_owner 计数。 */
  presence?: { agent_id: string; ide: string; last_seen_ms?: number; inflight: number; state: "busy" | "active" | "idle" | "unknown" }[];
  cursor: number;
}
export interface DelegateResult {
  ok: true;
  task_id: string;
  state_digest: SkeletonDigest;
}
export interface ClaimResult {
  ok: true;
  task_id: string;
  task: TaskPublic;
  artifacts: { n: number; kind: string; path: string }[];
  last_artifact: { n: number; kind: string; path: string } | null;
  state_digest: SkeletonDigest;
}
export interface ProgressResult {
  ok: true;
  task_id: string;
  status: "working" | "blocked";
  lease_expires?: string;
  state_digest: SkeletonDigest;
}
export interface TerminalResult {
  ok: true;
  task_id: string;
  terminal: TerminalStatus;
  /** orca A 吸收小件甲（2026-11-26）：链内完成时回传总线代建/幂等命中的接续单——完成方不再
   *  「不知道系统替我建了哪张单」（bus.ts 旧锚 spawnChainLink 返回值丢弃）。键缺席＝非链单/
   *  轮尽/建单失败（失败已留 reconcileWarnings）。旧读方不读此键即无感（降级责任同源）。 */
  next_task?: { task_id: string; kind: "review" | "rework"; to: string };
  state_digest: SkeletonDigest;
}
export interface CancelResult {
  ok: true;
  task_id: string;
  cancelled: string[];
  already_cancelled: boolean;
  terminal?: Task["status"];
  state_digest: SkeletonDigest;
}

/** bus_lease_table：在飞租约诊断视图（只读）——E2 EV-09 御批落地面（2026-11-25 三席堂议收敛，
 *  意见卷 dbcc654＋左相反馈 481b121）：「认领前先确认无人在持」需要「谁正在持什么」的查询面。
 *  设计三收敛：①查了才付预算——返回体不进骨架档恒附面（acc-35 门只管 digest）；②暴露阶梯——
 *  默认只列调用方观测区／task_id 单查全局可达／all_workspaces 跨区全表限编制内席位（宰相层）；
 *  ③字段白名单 4 个（不带 active_files/owner_history/workspace_root），blocked/ready 无租约态不入表。 */
export interface LeaseTableArgs {
  task_id?: string;
  all_workspaces?: boolean;
  as_tag?: string;
  client_cwd?: string;
}

export interface LeaseTableResult {
  ok: true;
  /** workspace=观测区默认面／task=单查／all=跨区全表（编制内） */
  scope: "workspace" | "task" | "all";
  rows: { task_id: string; status: string; lease_owner: string; lease_expires: string }[];
  state_digest: SkeletonDigest;
}

/** bus_seats：编制＋当值占用现状（只读）。seats.json 不可用 → state≠ok、label=「编制未知」、不报错 */
export interface SeatsResult {
  ok: true;
  state: SeatsModel["state"];
  label: string;
  errors: string[];
  /** duty.json 读取期丢弃畸形条目等诊断（B1：当值表坏了这里给 warning，工具不崩） */
  warnings: string[];
  v2_skipped: boolean;
  seats: { seat: string; seal: string; duty: unknown; review: string; resident: boolean; agent_id?: string; occupancy: DutyEntry[] }[];
  /** 项目身份池占用矩阵（P-b，t-0043 (c) 案）：一次 listPools 全量带出，面板/审计消费 */
  pools: { workspace_key: string; seats: { seat: string; desc?: string }[]; occupancy: { seat: string; agent_id: string; tag?: string; session_id?: string; claimed_at: string; acting?: boolean; bridge_seen_at?: string }[] }[];
  duty: DutyEntry[];
  superseded: SupersededEntry[];
  state_digest: SkeletonDigest;
}

/** bus_checkin：认领当值（点卯/接印） */
export interface CheckinResult {
  ok: true;
  seat: string;
  seal: string;
  tag: string;
  generated: boolean; // tag 是否由 server 生成（提案 §4：同日同席位扫已有取下一字母）
  takeover: boolean;
  /** P-b 池路径标记：seal="pool" 占位（仅回执展示，不参与任何比对——池席无封号不适用 V2 名册） */
  pool?: { workspace_key: string };
  superseded?: SupersededEntry;
  duty: DutyEntry[];
  state_digest: SkeletonDigest;
  /** 接印换会话防线（t-0285/0286「窗口不可见」事故，2026-11-26 御批）：sid 沿用/同值/未刷新时的软警告——
   *  server 无调用者真会话真据（session_id 由调用方自报），故警告不拒单（硬拒会误伤合法的同会话重点卯）。 */
  warning?: string;
}

/** bus_checkout：挂印释放 */
export interface CheckoutResult {
  ok: true;
  tag: string;
  seat: string;
  duty: DutyEntry[];
  state_digest: SkeletonDigest;
}

// ---------------------------------------------------------------------------
// createRuntime
// ---------------------------------------------------------------------------

export function createRuntime(opts: RuntimeOptions = {}): Runtime {
  const home = opts.home ?? path.join(process.env["AGENT_BUS_HOME"] ?? process.env["USERPROFILE"] ?? process.env["HOME"] ?? ".", ".agent-bus");
  const nowFn = opts.now ?? (() => Date.now());
  const crashPoint = opts.crashPoint ?? null;
  // —— B2（拟案 v2 §1.4，2026-11-28）：闭包可变态显式化 ——
  // recon 实况：状态主体本就在 rt/ctx 对象上（workspaces Map 在 rt、tasks Map 在 WorkspaceCtx），
  // 真闭包可变态仅此四件（dutyMigration/dutyMtime/principalsMtime/crashAfterEvent）——收拢为
  // st 供 B3~B7 迁出函数显式传参。原 crashAfterEvent 声明在 rt 字面量之后（闭包提升先引用后声明），
  // 收拢后此提升依赖消除。御史 t-0344 ①「B2 内部再分段」的前提（3,240 行取态全改）经实勘不成立
  // ——实改 ~30 行单段提交即达，分段建议在此如实消解。
  const st = {
    // P-0 并集迁移（§2.2）：启动时执行一次——on-duty.json(P1) → duty.json(P2)，先写 P2 成功再改名 P1；
    // 迁移清单落日志＋reconcileWarnings（对外可见＝骨架档 reconcile_warnings 字段，t-0057 §三 甲案——
    // 旧注释「bus_status 可见」曾是未验证前提，甲案落地后才成真）。此后 P1 退役（.migrated-on-duty.json 留底）。
    dutyMigration: (() => {
      try {
        return migrateOnDutyToDuty(home);
      } catch (error) {
        // 真实写失败（磁盘满等）不许崩启动——P1 原样未动（顺序铁律），留痕下轮重启补迁
        const detail = error instanceof Error ? error.message : String(error);
        console.log(`[agent-bus] P-0 迁移失败：${detail}`);
        return { performed: false, lines: [`⚠ 迁移失败（${detail}）：duty.json 未写、on-duty.json 未改名——下轮重启补迁`], reason: "migrate-threw" };
      }
    })(),
    /** 本进程认知的 duty.json mtime（reload/护栏的比对基准，P-0 件 3） */
    dutyMtime: dutyMtimeOf(home),
    /** 本进程认知的 principals.json mtime（findPrincipal miss 重载的比对基准——bus init 常驻期补铸身份） */
    principalsMtime: principalsMtimeOf(home),
    /** crashPoint 测试钩子（startCrashAtLedger 置位，emit 落事件后模拟崩） */
    crashAfterEvent: false,
  };
  for (const line of st.dutyMigration.lines) console.log(`[agent-bus] P-0 迁移：${line}`);
  // 配置严格校验（2026-11-25 外审判读-T3Code 六①修法 1/3 整批）：一次读取＋校验——写了但非法
  // 按安全向生效并报警，缺键零噪音；现役开关显进骨架档（config_flags），与修法 1 同批防「静默开」变「静默关」
  const cfgLoad = loadConfigChecked(home);
  const configFlags = `auto_chain=${cfgLoad.cfg.auto_chain === false ? "off" : "on"} strict=${cfgLoad.cfg.strict_session === true ? "on" : "off"} resolve_ws=${cfgLoad.cfg.resolve_ws_auto === true ? "on" : "off"} as_tag=${cfgLoad.cfg.as_tag_infer !== false ? "on" : "off"} port=${cfgLoad.cfg.port}`;
  const rt: Runtime = {
    home,
    status: "starting",
    opts: { scanIntervalMs: opts.scanIntervalMs ?? DEFAULTS.scanIntervalMs, ...opts },
    now: nowFn,
    isoNow: () => new Date(nowFn()).toISOString(),
    seq: null as unknown as GlobalSeq,
    hooks: null as unknown as HooksLog,
    principals: null as unknown as PrincipalsFile,
    workspaces: null as unknown as WorkspacesFile,
    duty: loadDuty(home),
    strictSession: cfgLoad.cfg.strict_session === true, // 严格模式（提案 §5.2，默认 off）
    resolveWsAuto: cfgLoad.cfg.resolve_ws_auto === true, // 解析层拟案 v2（t-0122 堂议议题③：默认 false，待 shim client_cwd 通路实测）
    asTagInfer: cfgLoad.cfg.as_tag_infer !== false, // 解析层拟案 v2（同议题③：默认 true，前置 availableTagsOf 已在位）
    // 批 1（v4 §3.9）：总闸默认开（auto_chain 缺省 undefined＝放行）；显式 false 才关——关闸即停，删键＋restart 回滚。
    // 六①修法 1：写了但类型非法（字符串 "false"/0）由 loadConfigChecked 显式按「关」——只有字面布尔 false 能关闸的旧病收口
    autoChain: cfgLoad.cfg.auto_chain !== false,
    chainToSidTimeoutMs: (() => { const v = cfgLoad.cfg.chain_to_sid_timeout_ms; return typeof v === "number" && Number.isFinite(v) && v > 0 ? v : DEFAULTS.chainToSidTimeoutMs; })(),
    chainNudgeTimeoutMs: (() => { const v = cfgLoad.cfg.chain_nudge_timeout_ms; return typeof v === "number" && Number.isFinite(v) && v > 0 ? v : DEFAULTS.chainNudgeTimeoutMs; })(),
    chainNudgeIntervalMs: (() => { const v = cfgLoad.cfg.chain_nudge_interval_ms; return typeof v === "number" && Number.isFinite(v) && v > 0 ? v : DEFAULTS.chainNudgeIntervalMs; })(),
    directedNudgeTimeoutMs: (() => { const v = cfgLoad.cfg.directed_nudge_timeout_ms; return typeof v === "number" && Number.isFinite(v) && v > 0 ? v : DEFAULTS.directedNudgeTimeoutMs; })(),
    ws: new Map(),
    reconcileWarnings: st.dutyMigration.lines.map((l) => `P-0 迁移：${l}`),
    startupWarnCount: 0, // load() 收尾定标（见 Runtime 字段注）
    deliveredStartupWarnings: new Map(),
    configWarnings: cfgLoad.warnings,
    configFlags,
    lastPayloadGcAt: 0,
    load,
    scan,
    close,
    savePrincipals: () => {
      // R1 写面护栏（t-0145 左相探针实证）：savePrincipals 是整表覆盖写（writeJsonAtomic），
      // 盘上有他人写入（CLI bus init 补铸身份）时直接覆盖会把新身份从盘上抹掉，且写后
      // mtime 认知刷新会把 401 锁成永久。写前比对 mtime，变了先重载盘上态再逐条合并：
      // 盘上新增条目保留、同 agent_id 条目以内存运行态为准（cursor/joined/last_seen 内存
      // 是权威）；issued[] 以盘上为准（CLI 补铸的 issued 条目丢了对不上账＝身份废，
      // #12 后新签发条目只含 token_hash——盘上为准正好保住 hash-only 形态不被内存旧代覆盖），
      // 内存独有条目追加。不能像 saveDuty 那样直接抛错——cursor/last_seen 是高频写。
      const disk = principalsMtimeOf(home);
      if (disk !== null && disk !== st.principalsMtime) {
        const fresh = loadPrincipals(home);
        const mine = new Map(rt.principals.principals.map((p) => [p.agent_id, p]));
        const merged = fresh.principals.map((p) => mine.get(p.agent_id) ?? p);
        for (const m of rt.principals.principals) {
          if (!fresh.principals.some((f) => f.agent_id === m.agent_id)) merged.push(m);
        }
        const freshIssuedKeys = new Set(fresh.issued.map((i) => `${i.ide}:${i.name}`));
        const issued = [...fresh.issued, ...rt.principals.issued.filter((i) => !freshIssuedKeys.has(`${i.ide}:${i.name}`))];
        rt.principals = { ...rt.principals, schema_version: fresh.schema_version, principals: merged, issued };
        st.principalsMtime = principalsMtimeOf(home);
      }
      savePrincipals(home, rt.principals);
      st.principalsMtime = principalsMtimeOf(home); // 写后刷新认知，防自身后续 miss 误触发重载
    },
    saveDuty: () => {
      // P-0 件 3 写面护栏（t-0046 一般 4／R-e）：磁盘认知不一致＝别的进程（桥）写过 → 放弃本次写，
      // 不拿旧内存态覆盖桥的挂印/心跳。「读不回」的反面是「写覆盖」，两侧都要堵。
      // **null 感知**（acc-23 实测补）：st.dutyMtime=null＝本进程启动时表不存在——桥随后建了文件
      // （disk 非 null）也必须视为变化，否则首次桥写入会被本进程旧内存态静默覆盖。
      const disk = dutyMtimeOf(home);
      if (disk !== st.dutyMtime) {
        throw new BusError(
          "DUTY_CONCURRENT_WRITE",
          "当值表已被其他进程（总线桥）更新——放弃本次写以防覆盖桥的挂印/心跳（P-0 写面护栏）；请重试本操作（重试前会自动 reload 最新表）",
        );
      }
      saveDuty(home, rt.duty);
      st.dutyMtime = dutyMtimeOf(home);
    },
    reloadDutyIfChanged: () => {
      // P-0 件 3 读面（t-0043 硬冲突 C）：duty.json mtime 变了才整表重读——rt.duty 全进程只 load 一次
      // 的旧态会让 op 系列对桥的写入视而不见，下一次 saveDuty 还会覆盖回去。mtime 口径不变不读；
      // null 感知同 saveDuty（文件从无到有也要 reload）。文件消失（disk=null）不重载（保守保内存态），只更新认知。
      const disk = dutyMtimeOf(home);
      if (disk !== null && disk !== st.dutyMtime) {
        rt.duty = loadDuty(home);
      }
      st.dutyMtime = disk;
    },
    findPrincipal: (token) => {
      const h = sha256Local(token);
      let p = rt.principals.principals.find((p) => p.token_hash === h);
      if (!p) {
        // E1 全新机冒烟实证：bus init（CLI 独立进程）在 server 常驻期间补铸身份后，
        // server 内存态不知新 token → 401。miss 时比对 mtime，变了才整表重载（mtime
        // 口径不变不读，同 reloadDutyIfChanged 姿势）。
        const disk = principalsMtimeOf(home);
        if (disk !== null && disk !== st.principalsMtime) {
          rt.principals = loadPrincipals(home);
          st.principalsMtime = disk;
          p = rt.principals.principals.find((p) => p.token_hash === h);
        }
      }
      return p;
    },
    ensurePrincipal(token, info) {
      const found = rt.findPrincipal(token);
      if (found) return found;
      const p: Principal = {
        agent_id: `unknown-${crypto.randomBytes(2).toString("hex")}`,
        token_hash: sha256Local(token),
        ide: info?.name ?? "unknown",
        capabilities: info ? { clientInfo: info.name, version: info.version } : undefined,
        cursor: 0,
        workspace_roots: [],
        joined: false,
        created_at: new Date(nowFn()).toISOString(),
        schema_version: SCHEMA_VERSION,
      };
      rt.principals.principals.push(p);
      savePrincipals(home, rt.principals);
      st.principalsMtime = principalsMtimeOf(home); // 写后刷新认知
      return p;
    },
    resolveFor(principal, param, clientCwd?: string) {
      const displayByKey = new Map(rt.workspaces.workspaces.map((w) => [w.key, w.root]));
      return resolveWorkspace(param, principal.workspace_roots, displayByKey, { clientCwd, resolveWsAuto: rt.resolveWsAuto });
    },
    opStatus: (p, a, i) => opStatus(rt, p, a, i),
    opDelegate: (p, a, i) => opDelegate(rt, p, a, i),
    opClaim: (p, a, i) => opClaim(rt, p, a, i),
    opProgress: (p, a, i) => opProgress(rt, p, a, i),
    opComplete: (p, a, i) => opComplete(rt, p, a, i),
    opFail: (p, a, i) => opFail(rt, p, a, i),
    opCancel: (p, a, i) => opCancel(rt, p, a, i),
    opSeats: (p) => opSeats(rt, p),
    opLeaseTable: (p, a) => opLeaseTable(rt, p, a),
    // opCheckin 适配层统一 wrap（P2-1 跨文件 sid 一致性软警告，2026-11-28）：全局席/池席两路径
    // 的全部 return 都从这里出去，单点 wrap 免逐分支补丁。自报了 session_id 才对比（无新信息
    // 不比）；对侧无记录＝无矛盾不警告；冲突拼进 warning（不拒单——软警告哲学）。
    opCheckin: (p, a) => {
      const res = opCheckin(rt, p, a);
      if (!res.ok) return res;
      const incoming = typeof a.session_id === "string" && a.session_id.trim() !== "" ? a.session_id.trim() : undefined;
      if (incoming === undefined) return res;
      // t-0341（MiMo exec P1-1 写入侧治本）：session_id 形状软警告——非标准形态（sess_/session[-_] 前缀）
      // 提示「非标准会话 id 形态，路由面可能失效」，不硬拒（现网多宿主 sid 形态多样防误伤；执行侧白名单
      // MIMO_SID_RE 已拦注入字符，两道分工＝写入侧警、执行侧拦）。同 war n 通道拼进 warning。
      if (!/^(sess_|ses_|session[-_])/.test(incoming)) { // ses_ 分支：MiMo gateway contact_id 同体系 sid（t-0342 P2-1 口径对齐——否则现网唯一可投的 mimo sid 反被警告）
        const shapeWarn = `session_id 非标准会话 id 形态（须 sess_/ses_/session- 前缀起）——路由面可能失效，值守器 exec 侧白名单会拒投（got=${incoming.slice(0, 16)}…）`;
        const wsKey = typeof a.workspace === "string" && a.workspace.trim() !== "" ? normalizeWorkspaceRoot(a.workspace).key : undefined;
        const hint = sidRecordConflictHint(rt, p.agent_id, wsKey);
        const parts = [shapeWarn, ...(hint !== undefined ? [hint] : [])];
        return { ...res, warning: res.warning !== undefined ? `${res.warning}；${parts.join("；")}` : parts.join("；") };
      }
      const wsKey = typeof a.workspace === "string" && a.workspace.trim() !== "" ? normalizeWorkspaceRoot(a.workspace).key : undefined;
      const hint = sidRecordConflictHint(rt, p.agent_id, wsKey);
      if (hint === undefined) return res;
      return { ...res, warning: res.warning !== undefined ? `${res.warning}；${hint}` : hint };
    },
    opCheckout: (p, a) => opCheckout(rt, p, a),
    skFor: (p, keys) => buildSK(p, keys),
    watermark: () => computeGlobalWatermark(),
    join: (p, param) => resolveAndObserve(p, param),
    quiesce: (timeoutMs) => Promise.all([...rt.ws.values()].map((w) => w.stream.quiesce(timeoutMs))).then(() => undefined),
    startCrashAtLedger: () => {
      st.crashAfterEvent = true;
    },
  };

  const sha256Local = (s: string): string => createHash("sha256").update(s, "utf8").digest("hex");

  /** 闭包内部函数命名空间（rt 字面量之后再挂载；调用发生在闭包执行期，恒已挂载） */
  const rtIx = rt as unknown as RuntimeInternals;
  const ix = (): RuntimeInternals["__internals"] => rtIx.__internals!;

  // ---- 内部工具函数 ----

  function displayRootOf(key: string): string {
    return rt.workspaces.workspaces.find((w) => w.key === key)?.root ?? key;
  }

  function registerWorkspace(key: string, root: string): WorkspaceCtx {
    let ctx = rt.ws.get(key);
    if (ctx) return ctx;
    ctx = {
      key,
      root,
      stream: new EventStream(root, {
        ...(opts.streamOpts ?? {}),
        onRotated: () => {
          // 轮转后强制快照：跨段任务状态由 state.json 兜底（活跃段重放覆盖不到归档历史）
          ctx!.snapshot.write([...ctx!.tasks.values()], nowFn());
          rt.seq.persist();
        },
      }),
      ledger: new LedgerStore(root),
      snapshot: new SnapshotStore(root),
      tasks: new Map(),
    };
    for (const t of ctx.snapshot.tasks) ctx.tasks.set(t.task_id, t);
    rt.ws.set(key, ctx);
    // 注册表
    if (!rt.workspaces.workspaces.some((w) => w.key === key)) {
      rt.workspaces.workspaces.push({ key, root });
      saveWorkspacesFile(home, rt.workspaces);
    }
    return ctx;
  }

  function observe(principal: Principal, key: string): void {
    if (!principal.workspace_roots.includes(key)) {
      principal.workspace_roots.push(key);
      rt.savePrincipals();
    }
  }

  function emit(
    ctx: WorkspaceCtx,
    partial: { kind: EventKind; agent_id: string; ide?: string; model?: string; run_id?: string; task_id?: string; session_tag?: string; session_id?: string; chain_owner?: string; chain_via?: ChainVia; chain?: ChainInfo; lease_notice?: boolean; payload?: Record<string, unknown> },
  ): BusEvent {
    const seq = rt.seq.next();
    const ev: BusEvent = {
      // A10 治本①（t-0173 考据 4.1，常政排产 2026-11-23）：event_id 解耦 seq——追加 8 位随机尾。
      // 根因链实测：GlobalSeq 回退 → seq 复用 → e1133 双行 → replay 按 event_id 去重把后到的
      // task.completed 吞掉 → 内存永无终态 → A10 二次回收。随机尾让撞车从「回退窗口内必然」
      // 变「概率为零」，不依赖任何持久化时序。e${seq} 前缀保留（可读性＋按 seq 定位习惯不变；
      // payload_ref 存相对路径，落盘文件名随 event_id，旧引用不受影响）。replay 去重只对真重复行
      // 生效（R-A7 幽灵统计口径不变——同 id 双行在解耦后只可能来自外部整行复制）。
      event_id: `e${seq}-${crypto.randomBytes(4).toString("hex")}`,
      seq,
      ts: new Date(nowFn()).toISOString(),
      agent_id: partial.agent_id,
      ...(partial.ide !== undefined ? { ide: partial.ide } : {}),
      ...(partial.model !== undefined ? { model: partial.model } : {}),
      ...(partial.run_id !== undefined ? { run_id: partial.run_id } : {}),
      ...(partial.task_id !== undefined ? { task_id: partial.task_id } : {}),
      // 会话维度（提案 §5.3）：只在带 as_tag 时写字段；不传＝旧语义（缺字段，旧行逐字节兼容）
      ...(partial.session_tag !== undefined ? { session_tag: partial.session_tag } : {}),
      // 会话身份真据（t-0157 批）：opDelegate 落行的调用方会话 id；未解析到不写（同上兼容面）
      ...(partial.session_id !== undefined ? { session_id: partial.session_id } : {}),
      // 批 1（v4 §3.3.2/§3.3.4/§3.3.6）：链三字段走 **事件顶层**——payload 会被外置（>512B 必外置），
      // 外置文件缺失时顶层仍在（⑳ 载荷外置＋文件缺失＋重放后 delegator 仍取顶层 chain_owner）。
      ...(partial.chain_owner !== undefined ? { chain_owner: partial.chain_owner } : {}),
      ...(partial.chain_via !== undefined ? { chain_via: partial.chain_via } : {}),
      ...(partial.chain !== undefined ? { chain: partial.chain } : {}),
      // t-0391 P2 续（2026-12-03 acc-61③ 钓出的既有潜伏 bug）：lease_notice 审计标记**签名收了、
      // 构造漏 spread**——盘上行顶层键恒缺，重放恢复全靠 payload 兜底（:applyEventToTasks 先读顶层
      // 再读 payload）才没炸；按注释所载「顶层恒在」不变量补齐。
      ...(partial.lease_notice !== undefined ? { lease_notice: partial.lease_notice } : {}),
      workspace_root: ctx.root,
      kind: partial.kind,
      ...(partial.payload !== undefined ? { payload: partial.payload } : {}),
      schema_version: SCHEMA_VERSION,
    };
    // 失位闸个体源（2026-12-03，键语义见 store.ts Principal.last_active_ms 注）：业务事件落行
    // 即刷新 actor 的个体活动时刻——system 合成事件（催办/断租通报）册上查无此人，天然跳过。
    // 只刷内存，落盘随既有 savePrincipals 节奏（opStatus/gc），不在事件热路径上加写盘。
    const actor = rt.principals.principals.find((x) => x.agent_id === partial.agent_id);
    if (actor) actor.last_active_ms = nowFn();
    ctx.stream.append(ev);
    ctx.snapshot.markEvent();
    applyEventToTasks(ctx, ev);
    ctx.snapshot.maybeWrite([...ctx.tasks.values()], nowFn());
    return ev;
  }

  /** 终态收尾（R-4：事件与台账同一处理步骤内先后 append——事件在前、台账紧随）；sessionTag＝操作者当值 tag（可选审计字段）。
   *  返回值（orca A 吸收小件甲，2026-11-26 御裁「按推荐办」）：chainNext 代建结果——undefined＝本单无 next；
   *  Task＝代建/幂等命中的接续单（opComplete 透出 next_task 回给完成方——此前返回值被丢弃，
   *  完成方「不知道系统替我建了哪张单」＝bus.ts:790 旧锚缺口）；null＝建单失败（已留 reconcileWarnings）。 */
  function finishTerminal(ctx: WorkspaceCtx, task: Task, terminal: TerminalStatus, payload: Record<string, unknown>, agent: Principal, sessionTag?: string, chainNext?: { kind: "review" | "rework"; intent?: string; findings?: VerdictFinding[] }): Task | null | undefined {
    const kind: EventKind = `task.${terminal}` as EventKind;
    // P-s3-a（2026-11-23 立项实现）：终态三事件（completed/failed/cancelled）随行 session_id 真据——
    // session_tag → sessionOfTag 反查（duty/pool 占用）；未解析＝不写字段（旧行逐字节兼容）。
    // completed/failed/cancelled 由 opComplete/opFail/opCancel 三入口汇入本函数，一处改全覆盖。
    const ev = emit(ctx, {
      kind,
      agent_id: task.lease_owner ?? agent.agent_id,
      task_id: task.task_id,
      ...(sessionTag !== undefined ? { session_tag: sessionTag } : {}),
      ...(sessionTag !== undefined ? (() => { const sid = sessionOfTag(rt, sessionTag, ctx.key, agent.agent_id); return sid ? { session_id: sid } : {}; })() : {}),
      payload: { delegator: task.delegator, delegatee: task.delegatee, ...payload },
    });
    if (st.crashAfterEvent) {
      // F-A11-1 崩溃注入：事件已落、台账未落
      throw new BusError("VALIDATION_ERROR", "__CRASH_INJECTED__", { point: "after-event-before-ledger", seq: ev.seq });
    }
    const row = eventToLedgerRow(ev, task);
    if (row) ctx.ledger.append(row);
    // 批 1（v4 §3.3）：接续单**在 finishTerminal 内代建**——不走 opDelegate（绕开 to-self 闸与
    // 并发闸：链主退回给自己、链单不占名额，两闸都会误杀）。位置在终态行落账之后：崩溃在
    // 「事件已落、台账未落」窗口时链单不建（st.crashAfterEvent 在中间），重放补账后再由下一轮
    // 完成动作建单；spawnChainLink 内的幂等键（chain_via.from＝源单）保证「只建一张」（⑲）。
    if (chainNext !== undefined) {
      try {
        return spawnChainLink(ctx, task, chainNext, agent, sessionTag);
      } catch (e) {
        // 终态已落、不可回滚；建单失败必须留痕（静默断链是最坏方向——链主以为还在跑）
        const msg = e instanceof Error ? e.message : String(e);
        rt.reconcileWarnings.push(`[${ctx.key}] 链单代建失败（源单 ${task.task_id}，next=${chainNext.kind}）：${msg}——链在此断开，请以 bus_delegate 手工接续`);
        return null;
      }
    }
    return undefined;
  }

  // 把闭包函数挂到 rt 内部命名空间
  rtIx.__internals = { registerWorkspace, observe, emit, finishTerminal, spawnChainLink, displayRootOf, scan };

  function load(): void {
    fs.mkdirSync(home, { recursive: true });
    rt.principals = loadPrincipals(home);
    st.principalsMtime = principalsMtimeOf(home); // 载入后同步认知（重载基准）
    rt.workspaces = loadWorkspacesFile(home);
    rt.duty = loadDuty(home);
    const cl = loadConfigChecked(home); // 配置严格校验（六①整批）：报警面整体替换（不叠加旧值）
    rt.strictSession = cl.cfg.strict_session === true;
    rt.resolveWsAuto = cl.cfg.resolve_ws_auto === true;
    rt.asTagInfer = cl.cfg.as_tag_infer !== false;
    rt.autoChain = cl.cfg.auto_chain !== false;
    rt.configWarnings = cl.warnings;
    rt.configFlags = `auto_chain=${cl.cfg.auto_chain === false ? "off" : "on"} strict=${cl.cfg.strict_session === true ? "on" : "off"} resolve_ws=${cl.cfg.resolve_ws_auto === true ? "on" : "off"} as_tag=${cl.cfg.as_tag_infer !== false ? "on" : "off"} port=${cl.cfg.port}`;
    { const v = cl.cfg.chain_to_sid_timeout_ms; rt.chainToSidTimeoutMs = typeof v === "number" && Number.isFinite(v) && v > 0 ? v : DEFAULTS.chainToSidTimeoutMs; }
    { const v = cl.cfg.chain_nudge_timeout_ms; rt.chainNudgeTimeoutMs = typeof v === "number" && Number.isFinite(v) && v > 0 ? v : DEFAULTS.chainNudgeTimeoutMs; }
    { const v = cl.cfg.chain_nudge_interval_ms; rt.chainNudgeIntervalMs = typeof v === "number" && Number.isFinite(v) && v > 0 ? v : DEFAULTS.chainNudgeIntervalMs; }
    { const v = cl.cfg.directed_nudge_timeout_ms; rt.directedNudgeTimeoutMs = typeof v === "number" && Number.isFinite(v) && v > 0 ? v : DEFAULTS.directedNudgeTimeoutMs; }
    rt.seq = new GlobalSeq(path.join(home, "seq.json"));
    rt.hooks = new HooksLog(home, opts.hooksOpts);
    const seen = new Set<string>();
    const maxSeqSeen = { v: rt.seq.current };
    const maxTaskNumSeen = { v: 0 }; // 任务号抬底素材（恢复期同口径，t-0169 双号撞车自愈）
    // S2/B6：外来代写入检测（R-A7）——只报不改。
    //
    // 依据（2026-11-16 实测）：工作区 events.jsonl 164 行里 32 行是 event_id=e1/seq=1 的幽灵，
    // agent_id 全不在本 home 的 principals —— 另一个 AGENT_BUS_HOME 的总线实例也在往同一工作区追加
    // （bus.lock 是 per-home 的，对副家无效）。危害不是占空间：event_id 撞车会让重放去重**折叠历史段**。
    //
    // 立场：只统计并写 reconcileWarnings，**不删行、不改台账**（append-only 是铁律），
    // 也不阻断写入（别的实例直接写盘，本实例拦不住）。
    const rosterIds = new Set(rt.principals.issued.map((i) => i.agent_id).filter((x): x is string => typeof x === "string" && x !== ""));
    // task.created 行解析（抬底素材＋差集告警共用）：行级 substring 预筛后才 parse，控制成本；
    // R-A7 名册过滤（外来代写入不计入）口径两处一致。
    const collectCreatedIds = (raw: string, into: Set<string>): void => {
      for (const line of raw.split("\n")) {
        if (!line.includes('"task.created"')) continue;
        try {
          const parsed = JSON.parse(line) as { kind?: string; task_id?: string; agent_id?: string };
          if (parsed.kind === "task.created" && parsed.task_id && typeof parsed.agent_id === "string" && rosterIds.has(parsed.agent_id)) {
            into.add(parsed.task_id);
          }
        } catch {
          /* 坏行容忍（readJsonl 同语义） */
        }
      }
    };
    for (const w of rt.workspaces.workspaces) {
      const ctx = registerWorkspace(w.key, w.root);
      const { recovered, truncatedTail } = ctx.stream.replay(seen);
      if (truncatedTail) rt.reconcileWarnings.push(`[${w.key}] events.jsonl 末尾截断行已容忍`);
      // 外来代统计：**必须直读盘上原始行**，不能用 ctx.stream.events——
      // replay(seen) 会按 event_id 去重（这正是 R-A7 的病灶：重放把污染行折叠掉了），
      // 所以 replay 之后再看 events 已经是「干净」的，永远统计不出重复。
      const ghosts = new Set<string>();
      let dupEventIds = 0;
      {
        const ids = new Set<string>();
        const rawRows = readJsonl<BusEvent>(path.join(w.root, ".agent-bus", "events.jsonl"));
        for (const ev of rawRows.rows) {
          if (ids.has(ev.event_id)) dupEventIds += 1;
          else ids.add(ev.event_id);
          const aid = ev.agent_id;
          if (typeof aid === "string" && aid !== "" && aid !== "system" && !rosterIds.has(aid)) ghosts.add(aid);
        }
      }
      if (ghosts.size > 0 || dupEventIds > 0) {
        rt.reconcileWarnings.push(
          `[${w.key}] 外来代写入：${ghosts.size} 个非本 home 身份、${dupEventIds} 条 event_id 重复（R-A7；重放去重会折叠这些行）`,
        );
      }
      for (const ev of recovered) {
        if (ev.seq > maxSeqSeen.v) maxSeqSeen.v = ev.seq;
      }
      // ── P0 修复（t-0051／参议缺陷记录「总线重启丢失任务」）────────────────
      // 根因 A：启动重放此前只填 seen/取 maxSeq/补台账，**从不把 recovered 喂给 applyEventToTasks**
      // （全仓唯一调用点在 emit，只覆盖新写入事件）→ 任务态完全依赖 state.json 快照；而 Windows 下
      // process.kill 是 TerminateProcess（SIGTERM handler 不执行 → close() 不跑），快照节奏「每 200
      // 事件或 60s」→ 最近 ≤60s 的新建/变更随进程消失，且下方 maybeWrite(force=true) 把**陈旧**快照
      // 回写盘，静默覆盖线索（全程 reconcileWarnings 空）。这违反 plan:590「快照只作加速不作业态，
      // 重放按 event_id 去重保证幂等」——重放重建是安全的（参议 t-0051 实测：真实数据重复 event_id
      // 73 组全部是 agent.joined 早期残留，不涉任务事件）。
      // 根因 B（须同批）：payload >512B 外置后 server 从不水合（唯一水合在面板 reader.js）——不水合
      // 直接 apply 会产出 intent=""/to="" 的空意图任务，比不重建更坏。故先水合 payload_ref 再 apply。
      const beforeRebuild = ctx.tasks.size;
      // 状态修正比对基线（t-0057 §四：**重放后统一比对一次**，不逐事件比——逐事件会把
      // 「created 重置→claimed 改回」的中间态也计成修正，健康重启虚报 N 条；
      // 比对用键序无关序列化，快照写盘键序与运行时构建序不同不会虚报）
      const beforeJson = new Map<string, string>();
      for (const [id, t] of ctx.tasks) beforeJson.set(id, stableJsonOf(t));
      let rebuiltFromEvents = 0;
      let hydrationFailures = 0;
      let firstHydrationFailSeq: number | null = null;
      const failedHydrationSeqs = new Set<string>();
      // 固化摘要图（「固化摘要后 GC」恢复面）：event_id → intent 头 200 字——load 一次读入
      const digestMapFile = path.join(w.root, ".agent-bus", "events", "payload-digests.jsonl");
      const payloadDigestMap = new Map<string, string>();
      try {
        for (const line of fs.readFileSync(digestMapFile, "utf8").split("\n")) {
          if (line.trim() === "") continue;
          try {
            const row = JSON.parse(line) as { event_id?: string; intent_head?: string };
            if (row.event_id && row.intent_head) payloadDigestMap.set(row.event_id, row.intent_head);
          } catch { /* 坏行跳过 */ }
        }
      } catch { /* 无摘要文件＝首版直删时代旧伤，走拒建口 */ }
      for (const ev of [...recovered].sort((a, b) => a.seq - b.seq)) {
        if (ev.payload === undefined && typeof ev.payload_ref === "string" && ev.payload_ref !== "") {
          // 读侧归一走 store.payloadRefToPath（写入侧已统一正斜杠，但**存量台账仍是反斜杠**——
          // 旧引用必须仍可解析，故归一保留在此：与写侧共用「归一」逻辑，不共用「产出」逻辑）。
          const refPath = path.join(w.root, ".agent-bus", payloadRefToPath(ev.payload_ref));
          try {
            ev.payload = JSON.parse(fs.readFileSync(refPath, "utf8")) as Record<string, unknown>;
          } catch (e) {
            // 外置载荷读不到：查固化摘要图（payload-digests.jsonl——「固化摘要后 GC」的恢复面）——
            // 有 created intent 摘要 → 降级恢复非空 intent（apply 正常，不拒建）；查无（非 created
            // 型或首版直删时代的旧伤）→ 拒建（空意图是最坏方向的静默，t-0054 §五.1）。逐条告警
            // 废止（L1 检单 P0 止血——46 条逐条=12KB 洪水破 acc-35 自门），聚合条见循环尾。
            const digest = payloadDigestMap.get(String(ev.event_id ?? ""));
            if (digest !== undefined) {
              ev.payload = { intent: `${digest}……（外置载荷已按固化摘要 GC，本行为摘要恢复的降级 intent）` };
            } else {
              hydrationFailures += 1;
              if (hydrationFailures === 1) firstHydrationFailSeq = ev.seq ?? null;
              failedHydrationSeqs.add(String(ev.seq));
            }
          }
        }
        if (ev.kind.startsWith("task.")) {
          // L1 检单 P0 治本：水合失败的 task.created **拒建**（空意图任务是最坏方向的静默错建，
          // t-0054 §五.1——delegatee 会成空串；拒建＋聚合告警胜于静默错建）。非 created 行照常
          // apply（无 task 可 apply 自然跳过，计数语义不变）。
          if (ev.kind === "task.created" && failedHydrationSeqs.has(String(ev.seq))) continue;
          const had = ctx.tasks.has(ev.task_id!);
          applyEventToTasks(ctx, ev);
          if (!had && ctx.tasks.has(ev.task_id!)) rebuiltFromEvents += 1;
        }
      }
      const rebuiltUpdatedIds = new Set<string>();
      for (const [id, t] of ctx.tasks) {
        const b = beforeJson.get(id);
        if (b !== undefined && b !== stableJsonOf(t)) rebuiltUpdatedIds.add(id);
      }
      if (rebuiltFromEvents > 0) {
        rt.reconcileWarnings.push(
          `[${w.key}] 快照 ${beforeRebuild} 条／事件重建补全 ${rebuiltFromEvents} 条任务态（硬杀窗口丢失，已按事件流重建——P0 缺陷 t-0051 修复，不静默）`,
        );
      }
      if (rebuiltUpdatedIds.size > 0) {
        // 状态推进型修正（快照陈旧但条目在）：结果正确但事后无法从 bus_status 看出「重启修正过多少条」
        // 的可观测性缺口（t-0054 §五.2）
        rt.reconcileWarnings.push(`[${w.key}] 快照状态陈旧，事件流修正 ${rebuiltUpdatedIds.size} 条任务态（仅状态推进，条目已在）`);
      }
      if (hydrationFailures > 0) {
        if (hydrationFailures > 0) {
          rt.reconcileWarnings.push(`[${w.key}] 外置载荷水合失败 ×${hydrationFailures}（最早 seq=${firstHydrationFailSeq ?? "?"}；水合失败的 task.created 已拒建不静默错建——外置载荷七日固化摘要后 GC：建单有摘要可降级恢复，完成/进度删时不留摘要〔外审判读卷六③〕）`);
        }
      }
      // 差集告警（t-0054 §三）：全流 task.created 去重集合 − 重建后任务集合 ≠ ∅ → 列缺失 task_id
      // （t-0049 当初的手工差集算法机械化；防「快照损坏→任务静默消失」无告警。当前段＋已封段＋归档段
      // 均在扫描口径内——归档纳入随 t-0175 P3 批）。行级 substring 预筛后才 parse，控制成本。
      // **排除 R-A7 幽灵**（t-0057 §五）：agent_id 不在本 home 名册的外来写入已有专门告警，
      // 不进差集——否则病因指错（「疑似快照损坏」实为别的实例写盘），运维排查方向全错。
      const createdIds = new Set<string>();
      let maxRawSeq = 0; // A10 治本②（t-0173 考据 4.2）：封段/归档行携带的 seq 高水位——advanceTo 素材扩段（回退固化的结构性成因收口）
      const busDirAbs = path.join(w.root, ".agent-bus");
      const segFiles = fs
        .readdirSync(busDirAbs)
        .filter((n) => /^events(-\d+)?\.jsonl$/.test(n))
        .map((n) => path.join(busDirAbs, n));
      for (const seg of segFiles) {
        let raw = "";
        try {
          raw = fs.readFileSync(seg, "utf8");
        } catch {
          continue; // 段文件读不到（竞态/权限）不阻断启动
        }
        collectCreatedIds(raw, createdIds);
        for (const m of raw.matchAll(/"seq":(\d+)/g)) {
          const v = Number(m[1]);
          if (v > maxRawSeq) maxRawSeq = v;
        }
      }
      // 归档段进抬底素材（L1 t-0175 P3 配套）：「快照丢失＋高号行已归档」双边界下活跃段封顶＝
      // 重发归档号（检单 §五端到端打出 t-0004 重发——t-0169 同型）。归档段内容不可变，
      // gunzipSync 一次性成本有界；名册过滤口径与活跃段一致。
      let archiveFiles: string[] = [];
      try {
        archiveFiles = fs.readdirSync(path.join(busDirAbs, "archive")).filter((n) => /^events.*\.jsonl\.gz$/.test(n));
      } catch { /* 无归档目录＝首启常态 */ }
      for (const n of archiveFiles) {
        let raw = "";
        try {
          raw = zlib.gunzipSync(fs.readFileSync(path.join(busDirAbs, "archive", n))).toString("utf8");
        } catch {
          continue; // 归档读不到（竞态/权限）不阻断启动
        }
        collectCreatedIds(raw, createdIds);
        for (const m of raw.matchAll(/"seq":(\d+)/g)) {
          const v = Number(m[1]);
          if (v > maxRawSeq) maxRawSeq = v;
        }
      }
      const missingTasks = [...createdIds].filter((id) => !ctx.tasks.has(id));
      if (missingTasks.length > 0) {
        rt.reconcileWarnings.push(`[${w.key}] 事件流有 ${createdIds.size} 条 task.created、重建后缺 ${missingTasks.length} 条不在任务表（疑似快照损坏）：${missingTasks.join("、")}`);
      }
      // 任务号抬底素材：快照任务键 ∪ 全流（活跃＋已封＋归档）task.created 去重集合——两路取 max，
      // 恢复期一次性抬回（advanceTaskCounter）。归档段纳入＝t-0175 P3 收口（快照丢失边界不再封顶于活跃段）
      for (const id of ctx.tasks.keys()) {
        const m = /^t-(\d+)$/.exec(id);
        if (m && Number(m[1]) > maxTaskNumSeen.v) maxTaskNumSeen.v = Number(m[1]);
      }
      for (const id of createdIds) {
        const m = /^t-(\d+)$/.exec(id);
        if (m && Number(m[1]) > maxTaskNumSeen.v) maxTaskNumSeen.v = Number(m[1]);
      }
      // A10 治本②（t-0173 考据 4.2）：事件 seq 抬底素材同口径扩段——maxSeqSeen 只含活跃段（且被
      // 去重）＝回退被 persist 固化的结构性成因；封段/归档行的高水位并入后，恢复取真实水位
      if (maxRawSeq > maxSeqSeen.v) maxSeqSeen.v = maxRawSeq;
      // 批 1（v4 §四⑲）：**接续单补建**（崩溃窗口自愈）——终态事件落在「台账未落／接续单未建」
      // 之间时（crashPoint），重启重放只有终态行没有接续单，链会静默断。判据＝终态 payload 里的
      // chain_next（opComplete 落的声明），幂等键 existingLinkOf（chain_via.from）保证只建一张。
      {
        let rebuiltLinks = 0;
        for (const ev of recovered) {
          if (!ev.kind.startsWith("task.")) continue;
          if (!["task.completed", "task.failed", "task.cancelled", "task.expired"].includes(ev.kind)) continue;
          const nx = (ev.payload as Record<string, unknown> | undefined)?.["chain_next"];
          if (nx === null || typeof nx !== "object") continue;
          const src = ctx.tasks.get(ev.task_id!);
          if (src === undefined || src.chain === undefined) continue;
          if (existingLinkOf(ctx, src.task_id) !== null) continue;
          try {
            const nxRec = nx as { kind: "review" | "rework"; intent?: string };
            const pl = ev.payload as Record<string, unknown> | undefined;
            // t-0327 左相 P2-2：补建须带 next.intent/findings（complete payload 的兄弟字段）——
            // v4 补建只读 chain_next.kind＝拼装 intent 缺【发现项】/【返工范围】→ 敏感门链单闸照不
            // 命中＝重启一次即绕闸（探针实锚）。修好后此类补建会被闸拦（正是应有行为），同时见 P2-3。
            const findings = pl?.["findings"];
            const built = spawnChainLink(ctx, src, {
              kind: nxRec.kind,
              ...(nxRec.intent !== undefined ? { intent: nxRec.intent } : {}),
              ...(Array.isArray(findings) ? { findings: findings as { level: "P0" | "P1" | "P2"; text: string; ref?: string }[] } : {}),
            }, systemPrincipal());
            // t-0327 左相 P2-3：闸 return null（不建，orca A 语义）不计数——无条件自增＝DT 报
            // 「补建已自愈」而链实际仍断（同一次重启出现自相矛盾两行）。被拦的留痕由链单闸警告行承担。
            if (built !== null) rebuiltLinks += 1;
          } catch (e) {
            const msg = e instanceof Error ? e.message : String(e);
            rt.reconcileWarnings.push(`[${w.key}] 链单补建失败（源单 ${src.task_id}）：${msg}`);
          }
        }
        if (rebuiltLinks > 0) rt.reconcileWarnings.push(`[${w.key}] 链单补建 ${rebuiltLinks} 张（崩溃窗口：终态行在、接续单未建，已按 chain_next 自愈）`);
      }
      // 重建后从活跃段补台账（F-A11-1 自愈）
      const terminalEvents = recovered.filter((e) => e.kind.startsWith("task.completed") || e.kind.startsWith("task.failed") || e.kind.startsWith("task.cancelled") || e.kind.startsWith("task.expired"));
      const rec = ctx.ledger.reconcile(terminalEvents, (tid) => ctx.tasks.get(tid));
      if (rec.inserted > 0) {
        rt.reconcileWarnings.push(`[${w.key}] 台账缺 ${rec.inserted} 行（崩溃窗口），已按活跃段终态事件补插自愈`);
      }
      ctx.snapshot.maybeWrite([...ctx.tasks.values()], nowFn(), true);
    }
    rt.seq.advanceTo(maxSeqSeen.v);
    rt.seq.advanceTaskCounter(maxTaskNumSeen.v); // 任务号同口径抬底——seq.json 回退/丢失时按已知任务行自愈，杜绝跨工作区双号
    rt.seq.persist();
    // bus.started 事件（每已注册工作区一条；启动本身是状态变更）
    for (const ctx of rt.ws.values()) {
      emit(ctx, { kind: "bus.started", agent_id: "system", payload: { pid: process.pid, version: VERSION } });
    }
    rt.status = "ready";
    // t-0370：定标启动期／运行期分界——此点之前 push 的全是启动期重建诊断（报表性质），之后是运行期告警
    rt.startupWarnCount = rt.reconcileWarnings.length;
  }

  function scan(): void {
    const now = nowFn();
    for (const ctx of rt.ws.values()) {
      for (const task of [...ctx.tasks.values()]) {
        if (isTerminal(task.status)) continue;
        // ① lease 过期 → ready（非终态；清 active_files；epoch 不变）
        if ((task.status === "claimed" || task.status === "working") && (task.lease_expires ?? 0) < now) {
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
          continue;
        }
        // ①b 批 1（v4 §3.3.5 to_sid 时限降级）：链单在 ready 且带 to_sid、超时无人认领 → 分级降级。
        // 三档（stage）：0→1 改指链主会话（无链主 sid 则清 to_sid 降 agent 级定向）＋留痕；
        // 1→2 末级：清 to_sid、标 chain_stalled、留痕（告警由 stallWarningsOf 现算，不落盘）。
        // 只在 ready 态动作：已认领＝有人在干，降级会打断执手。催办属批 1b，此处不发。
        // 修红单 t-0205（P2-3）：本分支 emit(task.chain_redirect) 会刷 last_activity_ms（applyEventToTasks
        // 同步）——催办计时基改用 nudge_clock_at（不被 ①b 刷新），见 ①c。
        if (task.status === "ready" && task.chain !== undefined && task.to_sid !== undefined && !task.chain_stalled) {
          const chainAge = now - task.last_activity_ms;
          if (chainAge > rt.chainToSidTimeoutMs) {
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
            continue;
          }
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
        if (!task.nudge && task.lease_notice !== true && (task.chain !== undefined || (task.delegatee !== undefined && task.delegator !== "system")) && (task.status === "ready" || task.status === "claimed" || task.status === "working")) {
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
        // ①c-撤销面（P2-2）：源单被重领（有活跃租约）或终态 → 撤销其名下在飞催办单。
        // （实现在内层循环之后的 ①c-撤销面段——每工作区一遍，不在此重复扫。）
        // ② 空闲 TTL（A10：自最后一次 task.* 事件起算）→ 终态 expired
        if (now - task.last_activity_ms > task.ttl) {
        // L1 t-0168 吸收·防再打守卫（2026-11-23 真机实锚：t-0168 completed(1133) 后 03:54 又被 A10 打
        // expired(1251)）＋ t-0173 考据吸收·判据源换台账（治标 4.3）：原判据读 ctx.stream.events＝
        // **被 replay 按 event_id 去重的投影**——GlobalSeq 回退时代撞车的 completed 行（e1133）恰不
        // 在其中＝守卫有实测绕过路径（考据 §2.4 最小复现）。台账 terminal 行是 append-only 真据、
        // 独立于事件重放（t-0168 的 completed 行 seq 1133 全程在盘）——「信台账」就信到底。
        const hasTerminalEvidence = ctx.ledger.hasTerminalEvidence(task.task_id);
        if (hasTerminalEvidence) continue;
          task.status = "expired";
          task.lease_owner = undefined;
          task.lease_expires = undefined;
          task.holder_session = undefined;
          task.active_files = [];
          finishTerminal(ctx, task, "expired", { idle_ttl_ms: task.ttl }, systemPrincipal());
        }
      }
      // ①c-撤销面（P2-2）：源单被重领（有活跃租约）或终态 → 总线撤销其名下在飞催办单。
      // 每工作区一遍（不嵌在任务循环里重复扫）；task.cancelled 终态行留痕——countPending 面
      // （ready 计数）自然回落不虚高（㉕ 附断言）。
      for (const t of [...ctx.tasks.values()]) {
        if (t.nudge !== true || isTerminal(t.status)) continue;
        const src = t.parent_id !== undefined ? ctx.tasks.get(t.parent_id) : undefined;
        if (src === undefined) continue;
        const srcRevived = (src.status === "claimed" || src.status === "working") && src.lease_owner !== undefined && src.lease_owner !== "";
        if (srcRevived || isTerminal(src.status)) {
          t.status = "cancelled";
          t.lease_owner = undefined;
          t.lease_expires = undefined;
          t.active_files = [];
          t.last_activity_ms = nowFn();
          finishTerminal(ctx, t, "cancelled", { reason: "nudge_auto_revoked", nudge_source: src.task_id, source_status: src.status }, systemPrincipal());
        }
      }
      ctx.snapshot.maybeWrite([...ctx.tasks.values()], now);
    }
    // 外置 payload GC（2026-11-23 常政重裁「**固化摘要后 GC**」——首版直删被 L1 检单 t-0168 判 P0
    // 回滚；重裁形态=删前把 created intent 头 200 字固化进 events/payload-digests.jsonl（纯追加
    // 永不删），重建水合失败查此文件降级恢复非空 intent，查无才拒建。随扫描节流 1h 一轮。）
    if (now - rt.lastPayloadGcAt > 3_600_000) {
      rt.lastPayloadGcAt = now;
      let gcRemoved = 0;
      let gcDigested = 0;
      for (const ctx of rt.ws.values()) {
        const r = gcExternalPayloadsWithDigest(ctx.root);
        gcRemoved += r.removed;
        gcDigested += r.digested;
      }
      if (gcRemoved > 0) rt.reconcileWarnings.push(`[payload-gc] 外置 payload 固化摘要后清理 ${gcRemoved} 个（摘要恢复面 ${gcDigested} 条——payload-digests.jsonl 永续）`);
    }
    rt.seq.persist();
    rt.savePrincipals();
    saveWorkspacesFile(home, rt.workspaces);
  }

  function systemPrincipal(): Principal {
    // 定时器动作的代理主体（事件 agent_id = system）
    return { agent_id: "system", token_hash: "", ide: "system", cursor: 0, workspace_roots: [], joined: true, created_at: "", schema_version: SCHEMA_VERSION };
  }

  function close(): void {
    for (const ctx of rt.ws.values()) {
      ctx.snapshot.write([...ctx.tasks.values()], nowFn());
      ctx.stream.close();
    }
    rt.seq.persist();
    rt.savePrincipals();
    saveWorkspacesFile(home, rt.workspaces);
  }

  // ---- 任务定位 ----

  function findTaskFor(principal: Principal, taskId: string): { ctx: WorkspaceCtx; task: Task } {
    // 先在 resolved/已观测工作区内找；跨工作区（未观测）即看不到（v1 隔离，B19）
    for (const key of principal.workspace_roots) {
      const ctx = rt.ws.get(key);
      const t = ctx?.tasks.get(taskId);
      if (ctx && t) return { ctx, task: t };
    }
    throw new BusError("TASK_NOT_FOUND", `任务不存在或不在你可见的工作区内：${taskId}（先 bus_status 查 holding/delegated_updates 里你持有的单）`, { task_id: taskId });
  }

  // ---- lease 校验（D1 fencing）----

  function checkLeaseForWrite(task: Task, agent: Principal): void {
    if (isTerminal(task.status)) {
      throw new BusError("TASK_TERMINAL", `任务已终态（${task.status}），不可再写入`, { task_id: task.task_id, terminal: task.status });
    }
    if (task.lease_owner === agent.agent_id) {
      if (task.status !== "claimed" && task.status !== "working") {
        // 拥有者字段残留异常态：按 LEASE_LOST 处理
        throw new BusError("LEASE_LOST", `租约已失效（当前 status=${task.status}），请从最后一个完整 artifact 继续`, {
          task_id: task.task_id,
          status: task.status,
          last_artifact: task.artifacts.at(-1)?.path ?? null,
          advice: "重新 bus_claim 认领后继续",
        });
      }
      return; // 现任 owner：epoch 天然匹配
    }
    if (task.owner_history.includes(agent.agent_id)) {
      // 曾是 owner：被回收/被接手（epoch 已变）→ LEASE_LOST（D1）
      throw new BusError("LEASE_LOST", `租约已被回收或被他人接手（当前 status=${task.status}${task.lease_owner ? `，持有者=${task.lease_owner}` : ""}）`, {
        task_id: task.task_id,
        status: task.status,
        holder: task.lease_owner ?? null,
        last_artifact: task.artifacts.at(-1)?.path ?? null,
        advice: "从最后一个完整 artifact 重开 session 继续，或放弃",
      });
    }
    throw new BusError("NOT_LEASE_OWNER", `你不是该任务的租约持有者（当前 owner=${task.lease_owner ?? "无"}；接手须等租约过期让出，或由 owner 取消后重认领）`, {
      task_id: task.task_id,
      owner: task.lease_owner ?? null,
    });
  }

  function checkLeaseOwnerEpoch(task: Task, agent: Principal): void {
    // 与 checkLeaseForWrite 相同语义；保留两个名字以贴合文档措辞（epoch 匹配＝现任 owner）
    checkLeaseForWrite(task, agent);
  }


  /** 池席护栏（立项卷方案 A·常政御批「全批」2026-11-22）：租约会话一致性——checkLeaseForWrite
   *  是 agent_id 级（IDE 级身份多会话共享），同 agent_id 的另一会话可冒领 claim 者名下任务的
   *  progress/complete/fail/cancel（t-0142 错置实弹：全面检查会话 sess-de-00007 冒领 KEYuser
   *  池书 sess-de-00008 承办单的 complete，seq 911）。claim 阶段 strict 已防（as_tag 须操作者
   *  自己点过的 tag）；此闸堵收尾/续约/取消端。
   *  放行三口：①无 as_tag（strict 宽限「已持有租约允许无 as_tag 收尾」现状语义保留）；②操作者
   *  tag == task.holder_session（claim/最近 progress 者本人）；③双 tag 解析到同一会话（防御）。
   *  接印不误伤：接印者等租约过期回 ready 后重新 claim（holder_session 随新 claim 更新）——
   *  章程现役接印流程语义。task.holder_session 为空（旧数据/无 as_tag claim）保守放行。 */
  function checkLeaseSession(task: Task, sessionTag: string | undefined, ctxKey?: string, agentId?: string): void {
    if (sessionTag === undefined) return;
    if (task.holder_session === undefined || task.holder_session === "") return;
    if (task.holder_session === sessionTag) {
      // P-s3-b（2026-11-23）：tag 字符串相等不再直放——同席名双会话（同 agent 两开同席、接印换 sid）
      // 时 tag 相等但占用 sid 已易主，旧会话冒领收尾/续约即 t-0142 形态。双方 sid 都解析得到才判
      // （任一侧缺 sid＝宁缺毋错维持放行——护栏不造新阻塞）。
      const sidOpNow = sessionOfTag(rt, sessionTag, ctxKey, agentId);
      // 比对锚=claim 时定格的 task.holder_sid（当前占用位查询在接印后会返回新会话 sid，
      // 二次反查同一条目恒相等——首版探针实证，须用定格值）。
      const sidAtClaim = task.holder_sid ?? null;
      if (sidOpNow !== null && sidAtClaim !== null && sidOpNow !== sidAtClaim) {
        throw new BusError(
          "LEASE_SESSION_MISMATCH",
          `同席名双会话冒领拦截（P-s3-b）：tag=${sessionTag} 当前占用 sid=${sidOpNow}，而租约 claim 时该席占用 sid=${task.holder_sid ?? "?"}——席已被另一会话接印/复用，旧会话不得继续操作在飞任务。接手请等租约过期后重领（epoch 新纪元），或由原会话收尾。`,
          { task_id: task.task_id, holder_session: task.holder_session, holder_sid: sidAtClaim, operator_tag: sessionTag, operator_sid: sidOpNow },
        );
      }
      return;
    }
    const sidOp = sessionOfTag(rt, sessionTag, ctxKey, agentId);
    const sidHolder = sessionOfTag(rt, task.holder_session, ctxKey, agentId);
    if (sidOp !== null && sidOp === sidHolder) return; // 同会话多 tag（防御口③；ws＋agent 精确解析——跨池同席名按任务工作区池优先）
    throw new BusError(
      "LEASE_SESSION_MISMATCH",
      `任务租约属会话（holder_session=${task.holder_session}），而操作者 tag=${sessionTag} 是同一 agent_id 的另一会话——多会话不得互相冒领收尾/续约/取消（t-0142 错置实弹护栏）。本人收尾请用 claim 时的 as_tag，或省略 as_tag（宽限条款）收尾。`,
      { task_id: task.task_id, holder_session: task.holder_session, operator_tag: sessionTag },
    );
  }

  // ---- workspace 解析＋加入 ----

  function resolveAndObserve(principal: Principal, param: string | undefined, info?: ClientInfoSelfReport, clientCwd?: string): WorkspaceCtx {
    const res = rt.resolveFor(principal, param, clientCwd);
    if (!res.ok) {
      if (res.code === "WORKSPACE_AMBIGUOUS") {
        throw new BusError("WORKSPACE_AMBIGUOUS", `你已观测到 ${res.known.length} 个工作区且本次未传 workspace_root`, { known_workspaces: res.known, advice: "传当前 cwd 绝对路径（新会话带 client_cwd 时 shim 会自动附带，观测集内后代唯一命中即自动归一）" });
      }
      throw new BusError("VALIDATION_ERROR", "尚无已知工作区：请传 workspace_root（当前 cwd 绝对路径）", { known_workspaces: res.known });
    }
    const ctx = ix().registerWorkspace(res.key, res.root);
    ix().observe(principal, res.key);
    // B23：预注册不广播，首请求才发 agent.joined
    if (!principal.joined) {
      principal.joined = true;
      rt.savePrincipals();
      ix().emit(ctx, { kind: "agent.joined", agent_id: principal.agent_id, ide: principal.ide, model: info?.model, run_id: info?.run_id, payload: { agent_id: principal.agent_id, ide: principal.ide } });
    }
    return ctx;
  }

  // ===========================================================================
  // 6 个工具操作
  // ===========================================================================

  /** 在场投影（2026-12-01 常政批「总线没有标志嘛？谁在忙，谁在干活，谁在线」）：全员三态行。
   *  数据源①last_seen_ms——requirePrincipal/verifyBearer 每个总线工具调用刷新（tools.ts:479 +
   *  http.ts:299，内存权威，opStatus 落盘 principals.json）；数据②名下在飞＝任务表 lease_owner
   *  计数（claimed/working 未终态，与租约续约遍历同判据）。state＝busy(在飞>0)／active(last_seen
   *  <onlineWindowMs)／idle／unknown(从未活动)。仅 presence:true 显式携带（默认省略＝零预算增量，
   *  acc-35 门口径不变）。 */
  function presenceRows(): NonNullable<StatusResult["presence"]> {
    const now = nowFn();
    const inflightBy = new Map<string, number>();
    for (const w of rt.ws.values()) {
      for (const t of w.tasks.values()) {
        if ((t.status === "claimed" || t.status === "working") && t.lease_owner) {
          inflightBy.set(t.lease_owner, (inflightBy.get(t.lease_owner) ?? 0) + 1);
        }
      }
    }
    return rt.principals.principals.map((x) => {
      const inflight = inflightBy.get(x.agent_id) ?? 0;
      const seen = Number.isFinite(x.last_seen_ms) ? x.last_seen_ms : undefined;
      const state: "busy" | "active" | "idle" | "unknown" = inflight > 0 ? "busy" : seen === undefined ? "unknown" : now - seen < DEFAULTS.onlineWindowMs ? "active" : "idle";
      return { agent_id: x.agent_id, ide: x.ide, ...(seen !== undefined ? { last_seen_ms: seen } : {}), inflight, state };
    });
  }

  function opStatus(rt2: Runtime, p: Principal, args: StatusArgs, info?: ClientInfoSelfReport): StatusResult {
    void rt2;
    sessionTagOf(rt, p, args.as_tag, args.workspace_root); // as_tag 校验链（提案 §5.2）：提供了就必须是本 agent 活跃当值 tag；status 不发事件，仅校验
    // M-e：≥2 个已观测工作区且未传参 → 不硬失败，取全局计数并带 ambiguous:true（其余工具仍硬失败）
    const observed = [...new Set(p.workspace_roots)];
    let ambiguous = false;
    let scopeKeys: string[];
    if (args.workspace_root === undefined && observed.length >= 2) {
      ambiguous = true;
      scopeKeys = observed;
    } else {
      const ctx = resolveAndObserve(p, args.workspace_root, info, args.client_cwd);
      scopeKeys = p.workspace_roots.length > 0 ? [...new Set(p.workspace_roots)] : [ctx.key];
    }
    const since = args.since ?? p.cursor;
    if (!Number.isInteger(since) || since < 0) {
      throw new BusError("VALIDATION_ERROR", "since 必须为非负整数", { field: "since", got: since });
    }
    // 续约全部自有 lease（IDE 原生工具不触发；bus_status 顺带续约，§3.4）
    const nowMs = nowFn();
    for (const key of p.workspace_roots) {
      const w = rt.ws.get(key);
      if (!w) continue;
      for (const t of w.tasks.values()) {
        if (t.lease_owner === p.agent_id && (t.status === "claimed" || t.status === "working")) {
          t.lease_expires = nowMs + (t.lease_ms ?? DEFAULTS.leaseTtlMs); // 租约 B：跟随认领时长（三续约点之一）
        }
      }
    }
    const globalSeqNow = rt.seq.current;
    const watermark = computeGlobalWatermark();
    const gap = since < watermark;
    const bootstrap = since === 0 || gap;
    const limit = DEFAULTS.incrementalLimit;
    const recentLimit = bootstrap ? DEFAULTS.bootstrapRecentEvents : limit;

    // 汇总增量事件（全局 seq 可比，A8）
    const collected: { seq: number; ts: string; kind: EventKind; task_id?: string; agent_id: string }[] = [];
    let newCount = 0;
    let truncated = false;
    for (const key of scopeKeys) {
      const w = rt.ws.get(key);
      if (!w) continue;
      const evs = w.stream.events.filter((e) => e.seq > since);
      for (const e of evs) {
        // M10（外审全复查 2026-11-23 意见5，常政裁排产）：bus.started 不进 digest 事件窗/计数——
        // 重启风暴（每工作区一条）实测占全事件流 45%（10 天 1215 条中 551 条），50 条增量窗被
        // 独占时「派单未认领」真任务事件被挤出可见面。只裁可见面，持久段/水位/replay 不动
        // （bus.started 本就无任务效应）。
        if (e.kind === "bus.started") continue;
        newCount += 1;
        collected.push({ seq: e.seq, ts: e.ts, kind: e.kind, ...(e.task_id !== undefined ? { task_id: e.task_id } : {}), agent_id: e.agent_id });
      }
    }
    collected.sort((a, b) => a.seq - b.seq);
    let events = collected;
    if (collected.length > recentLimit) {
      // 截断保留最新（M10 同批）：原取最旧 N 条而 cursor 照推最新——超限的中间段事件从此
      // 不可见且不会重放（since 已越过），风暴期藏真事件窗的第二成因。
      events = collected.slice(-recentLimit);
      truncated = true;
    }

    // delegated_updates：无条件从台账推导（A11-③）
    const rows: LedgerRow[] = [];
    for (const key of scopeKeys) {
      const w = rt.ws.get(key);
      if (!w) continue;
      rows.push(...w.ledger.terminalAfter(since, p.agent_id));
    }
    rows.sort((a, b) => a.seq - b.seq);

    // workspaces 分组小计（DT 专属）
    const workspaces: Record<string, { pending: number; new: number }> = {};
    for (const key of scopeKeys) {
      const w = rt.ws.get(key);
      if (!w) continue;
      workspaces[key] = {
        pending: countPending(w),
        // M10 补遗（t-0180 L1 P2）：workspaces.new 同口径裁 bus.started——dt.new 已裁而此处未裁
        // ＝同一 digest 内两处口径分裂，风暴下逐工作区虚高（检员实测 1 vs 3）。
        new: w.stream.events.filter((e) => e.seq > since && e.kind !== "bus.started").length,
      };
    }

    // recent_events ≤3（仅 new>0；DT 专属）
    const recent = newCount > 0 ? collected.slice(-DEFAULTS.recentEventsInDT) : undefined;

    const holding = collectHolding(p);
    const pendingScopeGlobal = scopeKeys.length !== 1;
    const pending = pendingScopeGlobal
      ? [...rt.ws.values()].reduce((acc, w) => acc + countPending(w), 0)
      : countPending(rt.ws.get(scopeKeys[0]!)!);

    const warnings = visibleWarningsOf(scopeKeys, p.agent_id);
    const stall = stallWarningsOf(p, scopeKeys, nowMs); // 停滞告警（#3）：无人认领超时＋租约临期
    const needsYou = needsYouOf(p, scopeKeys); // Needs you 聚合（调研 §六-①）：DT 与 SK 双载体同源
    const inflight = delegatedInflightOf(p, scopeKeys); // #4：bus_status 的 dt 与工具随附 sk 同源（实现期自纠）
    // token P0 封顶（2026-11-22）：delegated_updates 取最新 ≤cap 条＋truncated 总数标记。
    // 游标推进（globalSeqNow）与此独立——终态行不重报，封顶仅收窄展示面，任务不丢。
    const delegatedCap = DEFAULTS.delegatedUpdatesCap;
    const rowsCapped = rows.length > delegatedCap ? rows.slice(-delegatedCap) : rows;
    const dt: DetailDigest = {
      seq: globalSeqNow,
      new: newCount,
      pending,
      task_status: taskStatusOf(holding, pending),
      ...(holding.length > 0 ? { holding } : {}),
      ...(rowsCapped.length > 0 ? { delegated_updates: objectizeLedgerRows(rowsCapped) } : {}),
      ...(rows.length > rowsCapped.length ? { delegated_updates_truncated: rows.length } : {}),
      ...(stall.length > 0 ? { stall_warnings: stall } : {}),
      ...(needsYou.blocked.length > 0 ? { needs_you: { blocked: needsYou.blocked } } : {}),
      ...(inflight.length > 0 ? { delegated_inflight: inflight } : {}),
      ...(warnings.length > 0 ? { reconcile_warnings: warnings } : {}),
      config_flags: rt.configFlags, // 六①修法 3：现役开关恒显（DT/SK 双载体）
      hint: `bus_status(since=${globalSeqNow})`,
      ...(pendingScopeGlobal || ambiguous ? { ambiguous: true } : {}),
      workspaces,
      ...(recent !== undefined ? { recent_events: recent } : {}),
    };

    // 先算 digest（上面全部基于旧 cursor/since）→ 再推 cursor（A9/D7-③）
    // R2 防御性现取（t-0145 P1）：p 可能因并发重载（他人补铸触发 miss→整表替换）成孤儿
    // 引用——写点从 rt.principals 现取同 agent_id 对象再写，防 cursor 写进空气。
    // HTTP 层现链路同步、实弹窗口未抓到（左相如实标注）——修法②成本一行，防御未来重构引入 await。
    const cur = rt.principals.principals.find((x) => x.agent_id === p.agent_id) ?? p;
    cur.cursor = globalSeqNow;
    rt.savePrincipals();

    return {
      you: { agent_id: p.agent_id, ide: p.ide, cursor: cur.cursor, workspace_roots: [...p.workspace_roots] },
      state_digest: dt,
      bootstrap,
      ...(gap ? { watermark_gap: true as const, available_from: watermark } : {}),
      events,
      ...(truncated ? { truncated: true as const } : {}),
      // SKILL stub 化（orca B 吸收·甲案）：版本变更轮（含首轮）附条款全文，同版本轮零附加——
      // 池 SKILL.md 只留触发头＋工具表，「每会话恒载 16KB」改「每 agent 每版本一次」（token 关切根治）。
      // 独立顶层字段，不进 state_digest（acc-35 DT/SK 预算门口径不变）。
      ...((skill) => (skill !== undefined ? { skill } : {}))(skillBlockFor(p.agent_id, rt.home)),
      ...(args.workspace_root !== undefined ? { watch_coverage: watchCoverageOf(rt.home, normalizeWorkspaceRoot(args.workspace_root).key) } : {}),
      ...(args.presence ? { presence: presenceRows() } : {}),
      cursor: globalSeqNow,
    };
  }

  // ===========================================================================
  // 批 1 · 自主链（接续代建／认领豁免／时限降级／急停级联／链单上限／总闸）
  // 自主链拟案 v4 §3.3–§3.9（t-0200）。闭包内函数声明（hoisted）——可被上方 emit/
  // finishTerminal 在运行期调用。
  // ===========================================================================

  // —— B4 拆分注记：isChainLink/chainInflightOf/existingLinkOf/countFindings/assembleChainIntent/
  // validateDelegateChainArgs/validateCompleteChainArgs/ctxOfTask 已迁 bus/chain.ts（2026-11-28）；
  // spawnChainLink（深依赖闭包 emit/finishTerminal）与 sidOfTag（薄包装 sessionOfTag）留本文件。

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
      payload: { intent: args.intent, ...(args.context_ref !== undefined ? { context_ref: args.context_ref } : {}), ...(args.acceptance !== undefined && args.acceptance.length > 0 ? { acceptance: args.acceptance.slice() } : {}), to: target.agent_id, ...(targetSid !== undefined ? { to_sid: targetSid } : {}), ttl_ms: ttlMs, depth, ...(parentId !== undefined ? { parent_id: parentId } : {}), ...(args.cross_project === true ? { cross_project: true } : {}), ...(args.review_tier !== undefined ? { review_tier: args.review_tier } : {}), ...(args.verdict_required === true ? { verdict_required: true } : {}), ...(chainCfg !== null ? { chain: chainCfg } : {}) },
    });
    return { ok: true, task_id: taskId, state_digest: buildSK(p, [ctx.key]) };
  }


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
      payload: { epoch: task.lease_epoch, lease_expires_ms: task.lease_expires!, prev_status: prev, lease_ms: task.lease_ms, ...(chainExempt ? { chain_exempt: true } : {}), ...(chainSidUnresolved ? { claimer_sid_unresolved: true } : {}) },
    });
    const artifacts = task.artifacts.map((a) => ({ ...a }));
    return {
      ok: true,
      task_id: task.task_id,
      task: toPublicTask(task, rt),
      artifacts,
      last_artifact: artifacts.at(-1) ?? null,
      state_digest: buildSK(p, [ctx.key]),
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

    // artifact_ref：只引用已落盘文件（server 只校验存在性）
    if (args.artifact_ref !== undefined) {
      if (!fs.existsSync(args.artifact_ref)) {
        throw new BusError("VALIDATION_ERROR", `artifact_ref 指向的文件不存在（只引用已落盘文件）：${args.artifact_ref}`, { field: "artifact_ref", got: args.artifact_ref });
      }
      const n = (task.artifacts.at(-1)?.n ?? 0) + 1;
      const entry = { n, kind: "artifact", path: toForwardSlash(args.artifact_ref) };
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
    if (!fs.existsSync(args.result_ref)) {
      throw new BusError("VALIDATION_ERROR", `result_ref 指向的文件不存在：${args.result_ref}`, { field: "result_ref", got: args.result_ref });
    }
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
      return assembleReceipt(args.verdict, args.findings, raw, args.result_ref);
    })();
    task.status = "completed";
    task.result_ref = toForwardSlash(args.result_ref);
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

  // ===========================================================================
  // 点卯制 P2 · 当值三工具（提案 §5.1）＋ as_tag 校验链（§5.2）
  // 并发性定案（参议复审 §2.4）：单实例＋业务操作同步执行 ⇒ 进程内无竞态；跨进程由
  // bus.lock 保证单实例（它是启动锁非操作锁，不作 checkin 互斥用）
  // ===========================================================================

  /** as_tag 校验链：必须本 agent 已 checkin 的活跃当值 tag → 返回之；未传返回 undefined；冒用/失效 → UNKNOWN_SESSION。

  /** 项目本位 v1.1 批⑤：点卯＝激活留痕（project.activated）——面板 G-idle 折叠/展开有据
   *  （keyuser 2026-11-19 实测：激活无痕 → 面板误判休眠支部）。工作区无法定位＝不落（不猜）；
   *  留痕失败不阻断点卯（fail-open）。 */
  function emitActivated(p: Principal, wsRoot: string | undefined, seatName: string, tag: string): void {
    const root = typeof wsRoot === "string" && wsRoot.trim() !== "" ? wsRoot : p.workspace_roots[0];
    if (typeof root !== "string" || root === "") return;
    try {
      const actx = resolveAndObserve(p, root, undefined);
      ix().emit(actx, { kind: "project.activated", agent_id: p.agent_id, ide: p.ide, payload: { seat: seatName, tag, workspace_key: normalizeWorkspaceRoot(root).key } });
    } catch {
      /* 激活留痕失败不阻断点卯 */
    }
  }

  /** 清账批（t-0265 #18）：挂印＝离席留痕（duty.released）——与 emitActivated 严格对称。
   *  缺口原貌：点卯落 project.activated，挂印什么都不落，occupancy 变更在台账里查不到
   *  （只能从 duty.json 现值反推，历史即丢）。t-0142 双席撞车时代就挂账，至今未落。
   *  纪律照抄 emitActivated：工作区无法定位＝不落（不猜）；留痕失败不阻断挂印（fail-open）——
   *  审计是加法面，绝不能因为写不进审计就让用户挂不掉印。 */
  function emitReleased(p: Principal, wsRoot: string | undefined, seatName: string, tag: string, how: string): void {
    const root = typeof wsRoot === "string" && wsRoot.trim() !== "" ? wsRoot : p.workspace_roots[0];
    if (typeof root !== "string" || root === "") return;
    try {
      const actx = resolveAndObserve(p, root, undefined);
      ix().emit(actx, { kind: "duty.released", agent_id: p.agent_id, ide: p.ide, payload: { seat: seatName, tag, how, workspace_key: normalizeWorkspaceRoot(root).key } });
    } catch {
      /* 离席留痕失败不阻断挂印 */
    }
  }


  /** as_tag 单活跃省略（解析层拟案 v2 §2.2；L1 t-0124 驳点 2 修正版）：恰一活跃 tag 自动回填。
   *  ws 语义**先于**候选统计定死（L1 驳点 2：infer 早于 workspace 归一时 availableTagsOf 的池
   *  「按项目绑定」过滤失效——ws2 池席可认 ws1 单，破 t-0060 §四乙案；真机探针 CLAIMED 实证）：
   *  显式 workspace_root 优先；缺省时仅 resolve_ws_auto 开且 client_cwd 在场才自行归一（复用
   *  resolveWorkspace 同款判定含 G2 排除）；归一不出唯一根 → **宁可不回填**（不跨项目取）。
   *  落点在 strict/sessionTagOf 之前（御史 L2 修改要求 2）；回填后全链一处归一，省略不绕 P-3。 */
  function inferAsTagIfSingle(
    rt2: Runtime,
    p: Principal,
    args: { as_tag?: string; workspace_root?: string; client_cwd?: string },
  ): string | undefined {
    // 返回值＝「tag 语义的 ws」（显式优先、归一根兜底）——调用方必须把它喂给 sessionTagOf/
    // sessionTagSourceOf 的池绑定过滤。R3（左相 t-0126）实弹：只回填不回传＝归一根进不了
    // 绑定链，双省略时 sessionTagOf 收 undefined＝「无法比对，宽限放行」→ ws2 池席可认 ws1
    // 单（破 t-0060 §四乙案）。显式 as_tag 在场＝不 infer，返回显式 ws（绑定语义不变）。
    if (!rt2.asTagInfer || args.as_tag !== undefined) return args.workspace_root;
    let inferWs: string | undefined = args.workspace_root;
    if (inferWs === undefined && rt2.resolveWsAuto && typeof args.client_cwd === "string" && args.client_cwd !== "") {
      const display = new Map(rt.workspaces.workspaces.map((w) => [w.key, w.root]));
      const res = resolveWorkspace(undefined, p.workspace_roots, display, { clientCwd: args.client_cwd, resolveWsAuto: true });
      if (res.ok) inferWs = res.root;
    }
    if (inferWs === undefined) return undefined; // ws 语义定不出（多歧义/无通路）→ 不猜：跳过 infer 走原路径
    const inferTags = availableTagsOf(rt, p, inferWs);
    if (inferTags.length === 1) args.as_tag = inferTags[0]!;
    return inferWs;
  }

  /** seal 短名 = seal 第二段小写（bus-zcode → zcode）；无第二段用整串（提案 §4 命名规范） */
  function sealShortName(seal: string): string {
    const seg = seal.split("-");
    return ((seg.length >= 2 ? seg[1] : seg[0]) ?? seal).toLowerCase();
  }

  /** 本地日期戳 YYYYMMDD（「同日」以本机时区为准——点卯是人对本机的仪式） */
  function dateStampOf(ms: number): string {
    const d = new Date(ms);
    const pad = (n: number): string => String(n).padStart(2, "0");
    return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}`;
  }

  /** 同日同席位扫已有活跃 tag 取下一字母：a..z，超出再 aa..（提案 §4：序号字母） */
  function nextTagSuffix(seal: string, seat: string, stamp: string): string {
    const prefix = `${sealShortName(seal)}-${stamp}-`;
    const used = new Set<string>();
    for (const d of rt.duty.duty) {
      if (d.seat !== seat) continue;
      if (!d.tag.startsWith(prefix)) continue;
      used.add(d.tag.slice(prefix.length));
    }
    const alpha = "abcdefghijklmnopqrstuvwxyz";
    for (const a of alpha) if (!used.has(a)) return a;
    for (const a of alpha) for (const b of alpha) { const s = `${a}${b}`; if (!used.has(s)) return s; }
    return Date.now().toString(36); // 理论不可达兜底
  }

  /** 生成 tag：{seal短名}-{YYYYMMDD}-{序号字母}（提案 §4；P2 由 server 生成防手滑） */
  function generateTag(seal: string, seat: string): { tag: string; stamp: string; suffix: string } {
    const stamp = dateStampOf(nowFn());
    const suffix = nextTagSuffix(seal, seat, stamp);
    return { tag: `${sealShortName(seal)}-${stamp}-${suffix}`, stamp, suffix };
  }

  /** bus_seats（只读）：列编制＋当值占用现状。三分判定：读不到/坏 JSON→「编制未知」不报错 */
  function opSeats(rt2: Runtime, p: Principal): SeatsResult {
    void rt2;
    const model = loadSeatsModel(rt.home);
    const seats = model.seats.map((s: NormalizedSeat) => ({
      seat: s.seat,
      seal: s.seal,
      duty: s.duty,
      review: s.review,
      resident: s.resident,
      ...(s.agent_id !== undefined ? { agent_id: s.agent_id } : {}),
      // occupancy（t-0036 意见 1 定案）：该席的**全部**当值条目（每条含 workspace 维度），
      // 不再按 seat 取首条——多工作区同席并存时全部可见，不静默漏显示
      occupancy: rt.duty.duty.filter((d) => d.seat === s.seat),
    }));
    return {
      ok: true,
      state: model.state,
      label: model.label,
      errors: model.errors,
      pools: listPools(rt.home).map((pool) => ({
        workspace_key: pool.workspace_key,
        seats: pool.seats,
        occupancy: pool.occupancy,
      })),
      warnings: [
        ...(rt.duty.dropped !== undefined && rt.duty.dropped > 0 ? [`当值表（duty.json）含 ${rt.duty.dropped} 条畸形条目，读取时已丢弃——建议核查该文件或重新点卯`] : []),
        // P-0 断言 6 的落地面（t-0048 一般 4）：迁移失败/未跑时 on-duty.json 仍残留在职条目——
        // 桥读 duty.json 将看不到它们（无匹配＝跳过不回落），必须显式告警让人看见分裂
        ...(onDutyResidueCount(rt.home) > 0 ? [`P-0 迁移未完成：on-duty.json 仍有 ${onDutyResidueCount(rt.home)} 条在职条目未入 duty.json——桥（读 duty.json）将路由不到它们；重启 server 补迁或手工并表`] : []),
      ],
      v2_skipped: model.v2_skipped,
      seats,
      duty: [...rt.duty.duty],
      superseded: [...rt.duty.superseded],
      state_digest: buildSK(p, [...p.workspace_roots]),
    };
  }

  /** bus_lease_table 实现：在飞租约诊断视图（只读）。三面收敛见 LeaseTableArgs 上方注。
   *  限权判据说明：左相反馈原文「限 L1-lead 以上」按 seats.json review 字面判会在现编制下
   *  自拒 zc-demo（bus-zcode review=L0-self＝链主主力）——按限权意图（宰相层可全局诊断）
   *  实现为「编制内席位」（seats.json agent_id 命中）；提交语已报常政可一句话纠偏。 */
  function opLeaseTable(rt2: Runtime, p: Principal, args: LeaseTableArgs): LeaseTableResult {
    void rt2;
    const inFlight = (t: Task): boolean =>
      (t.status === "claimed" || t.status === "working") && (t.lease_owner ?? "") !== "";
    const rowOf = (t: Task) => ({
      task_id: t.task_id,
      status: t.status,
      lease_owner: t.lease_owner ?? "",
      lease_expires: t.lease_expires !== undefined ? new Date(t.lease_expires).toISOString() : "",
    });
    let scope: LeaseTableResult["scope"];
    let rows: LeaseTableResult["rows"] = [];
    if (args.task_id !== undefined && args.task_id !== "") {
      // 单查：全局可达——撞车诊断最小口径（一张单的持有态，无暴露扩大）
      scope = "task";
      for (const ctx of rt.ws.values()) {
        const t = ctx.tasks.get(args.task_id);
        if (t && inFlight(t)) rows.push(rowOf(t));
      }
    } else if (args.all_workspaces === true) {
      // 跨区全表：编制内席位——seats.json 读不到/损坏 → 拒（无法验证≠放行，同池席校验链精神）
      const model = loadSeatsModel(rt.home);
      const bureau = model.state === "ok" && model.seats.some((s: NormalizedSeat) => s.agent_id === p.agent_id);
      if (!bureau) {
        throw new BusError("VALIDATION_ERROR", `all_workspaces 限编制内席位（seats.json 编制 agent_id 命中）——${p.agent_id} 不在编制内；单查可传 task_id（全局可达）。`, { field: "all_workspaces" });
      }
      scope = "all";
      for (const ctx of rt.ws.values()) {
        for (const t of ctx.tasks.values()) if (inFlight(t)) rows.push(rowOf(t));
      }
    } else {
      // 默认：调用方观测区（本来可见的面——观测判定同池席校验链 normalizePoolWsKey 口径）
      scope = "workspace";
      const observed = new Set(p.workspace_roots.map((w) => normalizePoolWsKey(w)));
      for (const ctx of rt.ws.values()) {
        if (!observed.has(normalizePoolWsKey(ctx.key))) continue;
        for (const t of ctx.tasks.values()) if (inFlight(t)) rows.push(rowOf(t));
      }
    }
    return { ok: true, scope, rows, state_digest: buildSK(p, [...p.workspace_roots]) };
  }

  /**
   * 池席认领（P-b 双源第二源，t-0043 (c) 案）：全局 seats 未命中时查本项目池文件。
   * 校验链（§2.2 定案，不走 sealMismatch）：①workspace 必填（缺失即拒——无法验证≠放行）；
   * ②「池」前缀席名才惰性铸池（非池前缀未知席落回原「席位不在编制内」，不为任意名字建池）；
   * ③调用方须观测过本项目（workspace_roots 含该 key——join 时序由点卯仪式第一步 bus_status 保证）；
   * ④池内该席空闲（同席互斥；同 agent 重领＝更新 session_id——重启换会话场景，对齐 duty 幂等口径）。
   * @returns null＝非池席（调用方落回原「席位不在编制内」错误）
   */
  function opPoolCheckin(rt2: Runtime, p: Principal, args: CheckinArgs): CheckinResult | null {
    void rt2;
    const wsRaw = typeof args.workspace === "string" ? args.workspace.trim() : "";
    const seatName = args.seat.trim();
    if (wsRaw === "") {
      if (seatName.startsWith("池")) {
        throw new BusError("VALIDATION_ERROR", `池席认领必传 workspace（池按项目定位）：${seatName}（workspace=本工作区根路径，归一化定位 identity-pools 池文件）`, { field: "workspace", seat: seatName });
      }
      return null; // 非池前缀且无 ws → 无从定位池，落回原错误
    }
    const wsKey = normalizePoolWsKey(wsRaw);
    let pool_mint_deferred = false;
    let pool: PoolFile | undefined = loadPool(rt.home, wsKey);
    if (pool === undefined) {
      if (!seatName.startsWith("池")) return null; // 非池前缀未知席：不为任意名字建池
      // 池文件损坏≠缺席（t-0060 §五.2）：兜底重铸保点卯入口不死，但原 occupancy 丢失**不静默**——
      // 告警前缀＝workspace key（对齐 reconcile_warnings scope 约定）
      if (fs.existsSync(poolPathOf(rt.home, wsKey))) {
        rt.reconcileWarnings.push(`[${wsKey}] 池文件损坏（JSON 不可解析）：已兜底重铸干净五席池，原 occupancy 丢失（入口不死优先）`);
      }
      // 铸池**延迟**（t-0315 P2：先铸后校验＝拒单路径留孤儿池文件——typo 区被观测后点池席即铸出
      // 孤儿池，清理须手工；池文件是持久编制面，宁晚铸勿滥铸）：此处只记「待铸」标记走校验流
      // （席位定义面直接用 DEFAULT_POOL_SEATS 判），真正 mint 在 observed 校验之后
      pool_mint_deferred = true;
    }
    const defSeats = pool !== undefined ? pool.seats : DEFAULT_POOL_SEATS; // 待铸态席位面＝模板（t-0315 P2 调序）
    const def = defSeats.find((s) => s.seat === seatName);
    if (def === undefined) {
      if (seatName.startsWith("池")) {
        // 池在但无此席：给出池内可领席名（可读性）
        throw new BusError("VALIDATION_ERROR", `席位不在本项目池内：${seatName}（池内席位：${defSeats.map((s) => s.seat).join("、")}）`, { field: "seat", got: seatName, pool_seats: defSeats.map((s) => s.seat) });
      }
      return null; // 非池前缀且非池内席 → 落回全局（三分判定/全局查找）；**observed 校验只约束池席**——
      // 全局席（参议/中书）点新工作区无观测前置（当值×工作区维度：每席×工作区可点，不设 join 门槛）
    }
    // —— 到此确认是池席，才做观测校验（t-0048 一般 1 教训同源：约束面必须精确，不许误伤全局席）——
    const observed = p.workspace_roots.some((w) => normalizePoolWsKey(w) === wsKey);
    if (!observed) {
      throw new BusError("VALIDATION_ERROR", `池席认领须先观测过本项目：你的 workspace_roots 不含 ${wsKey}（先 bus_status 传 workspace_root 注册本项目，再点池席）`, { field: "workspace", workspace_key: wsKey, seat: seatName });
    }
    // t-0315 P2 调序收尾：observed 校验已过＝真要落座，此刻才铸池写盘（拒单路径零孤儿池）
    if (pool_mint_deferred) {
      pool = mintPool(rt.home, wsKey, DEFAULT_POOL_SEATS).pool;
      pool_mint_deferred = false;
    }
    pool = pool!; // 此点 pool 必已定义（非 deferred 路径过了 undefined 判；deferred 路径上一行已铸）——TS 控流不跨 boolean 条件收窄，显式收口
    const occ = pool.occupancy.find((o) => o.seat === seatName); // deferred 已在上两行赋真池

    const incomingSid = typeof args.session_id === "string" && args.session_id.trim() !== "" ? args.session_id.trim() : undefined;
    if (occ !== undefined && occ.agent_id !== p.agent_id) {
      throw new BusError(
        "VALIDATION_ERROR",
        `池席「${seatName}」已被占用（agent=${occ.agent_id}${occ.tag !== undefined ? ` tag=${occ.tag}` : ""}）——池占用可见＋显式接印（占用方挂印离席，或常政令清席）；不自动回收（§6.6：多一个时钟多一套阈值多一处误伤）`,
        { field: "seat", seat: seatName, occupied_by: occ.agent_id, workspace_key: wsKey },
      );
    }
    let mintedNote = "";
    if (occ !== undefined) {
      // 同 agent 重领：更新 session_id（重启换会话）——对齐 duty 幂等口径（t-0046 一般 2 同款）
      if (incomingSid !== undefined && occ.session_id !== incomingSid) {
        occ.session_id = incomingSid;
        savePool(rt.home, wsKey, pool);
      }
      const tag = occ.tag ?? occ.seat;
      return {
        ok: true, seat: seatName, seal: "pool", tag, generated: false, takeover: false,
        pool: { workspace_key: wsKey },
        duty: [...rt.duty.duty],
        state_digest: buildSK(p, [...p.workspace_roots]),
      };
    }
    void mintedNote;
    // 池席 as_tag 即席名本身（不经 generateTag seal 链，t-0043 件 B）：显式 tag 须等于席名或省略
    const explicitTag = typeof args.tag === "string" && args.tag.trim() !== "" ? args.tag.trim() : undefined;
    if (explicitTag !== undefined && explicitTag !== seatName) {
      throw new BusError("VALIDATION_ERROR", `池席 as_tag 即席名本身：${seatName}（池席无封号不经 generateTag；显式 tag 须等于席名或省略）`, { field: "tag", got: explicitTag, seat: seatName });
    }
    pool.occupancy.push({
      seat: seatName,
      agent_id: p.agent_id,
      tag: seatName,
      ...(incomingSid !== undefined ? { session_id: incomingSid } : {}),
      claimed_at: rt.isoNow(),
      ...(args.acting === true ? { acting: true } : {}),
    });
    savePool(rt.home, wsKey, pool);
    emitActivated(p, wsRaw, seatName, seatName);
    return {
      ok: true, seat: seatName, seal: "pool", tag: seatName, generated: false, takeover: false,
      pool: { workspace_key: wsKey },
      duty: [...rt.duty.duty],
      state_digest: buildSK(p, [...p.workspace_roots]),
    };
  }

  /** bus_checkin（点卯/接印）：seats 可读且 V0–V10 过才可认席；失败返回具体 V 规则名（不另造错误码） */
  function opCheckin(rt2: Runtime, p: Principal, args: CheckinArgs): CheckinResult {
    void rt2;
    if (typeof args.seat !== "string" || args.seat.trim() === "") throw new BusError("VALIDATION_ERROR", "缺少 seat（要认领的席位名）", { field: "seat" });
    // P-b 池双源（**置于三分判定之前**——池是项目编制不是朝堂编制，不适用 seats.json V0–V10／「编制未知拒点卯」
    // 前置约束；独立项目没装清单也能用池）。返回 null＝非池席 → 落回三分判定/全局查找/原错误。
    const poolEarly = opPoolCheckin(rt, p, args);
    if (poolEarly !== null) return poolEarly;
    // 三分判定（参议审硬约束 3）：文件不存在/坏 JSON＝「无法验证」→ 拒绝并给可读原因（无编制不能认席）
    const model = loadSeatsModel(rt.home);
    if (model.state === "missing") {
      throw new BusError("VALIDATION_ERROR", `无法认席——编制未知：${model.errors[0] ?? "seats.json 不存在或无法解析"}（无编制不能认全局席；出路＝①点项目池席〔先 bus_status 显式传 workspace_root 注册项目〕②\`bus init --with-seats\` 生成样例编制③bus_seats 查看现状）`, { field: "seat", seats_state: model.state, checks: model.checks.map((c) => `${c.rule} ${c.detail}`) });
    }
    if (model.state === "corrupt") {
      throw new BusError("VALIDATION_ERROR", `无法认席——seats.json 无法验证（坏 JSON/结构坏，不判非法但也不可认席）：${model.errors.join("；")}`, { field: "seat", seats_state: model.state, checks: model.checks.map((c) => `${c.rule} ${c.detail}`) });
    }
    if (model.state === "invalid") {
      // 校验失败返回具体 V 规则名（提案 §5.1：不另造错误码）
      throw new BusError("VALIDATION_ERROR", `无法认席——席位清单校验未过：${model.errors.join("；")}`, { field: "seat", seats_state: model.state, failed_rules: model.errors.map((e) => e.split(" ")[0]!), checks: model.checks.map((c) => `${c.rule} ${c.detail}`) });
    }
    const seat = model.seats.find((s) => s.seat === args.seat);
    if (!seat) {
      throw new BusError("VALIDATION_ERROR", `席位不在编制内：${args.seat}（在编：${model.seats.map((s) => s.seat).join("、") || "无"}；项目池席以「池」前缀命名并须传 workspace 定位池）`, { field: "seat", got: args.seat });
    }
    // seal 与调用方 token 匹配（提案 §5.1 校验栏）：调用方的封号＝principals.json issued[] 中其 agent_id 的 name
    // 代当分支（当值×工作区维度提案 §2.2 案 a）：seal 不匹配不再一律拒绝——args 显式 acting===true
    // （严格 boolean，"true" 字符串不认）则放行并留痕；无声明仍拒（机器不哑吞，冒用面不扩大）
    const mySeals = [...new Set(rt.principals.issued.filter((i) => i.agent_id === p.agent_id && typeof i.name === "string").map((i) => i.name))];
    const sealMismatch = !mySeals.includes(seat.seal);
    if (sealMismatch && args.acting !== true) {
      throw new BusError(
        "VALIDATION_ERROR",
        `席位「${seat.seat}」的封号 ${seat.seal} 与你的 token 不匹配（你的封号：${mySeals.length > 0 ? mySeals.join("、") : "无——本 token 无 issued 记录"}）——非本席封号须显式 acting:true 代当（代当是例外口径非默认；放行后条目记 agent_id=调用方＋acting=true，面板/审计可见「代」）`,
        { field: "acting", seat_seal: seat.seal, your_seals: mySeals, acting_required: true },
      );
    }
    // 本工作区（提案 §2.1/§2.2）：归一化为 registry 同款小写 key 写入条目；同席占用判定按「同席×同工作区」，
    // 比较走 normalizeKey 后的 key（禁止原始路径字符串相等——workspaces.json 存全小写而真实目录大小写混合）
    const wsKey = typeof args.workspace === "string" && args.workspace.trim() !== "" ? normalizeWorkspaceRoot(args.workspace).key : undefined;
    const entryWsKey = (d: DutyEntry): string | undefined =>
      typeof d.workspace === "string" && d.workspace.trim() !== "" ? normalizeWorkspaceRoot(d.workspace).key : undefined;
    const sameWs = (d: DutyEntry): boolean => entryWsKey(d) === wsKey;
    // tag：缺省 server 生成（提案 §4）；显式提供须全表活跃唯一
    let tag: string;
    let generated = false;
    if (args.tag !== undefined) {
      if (typeof args.tag !== "string" || args.tag.trim() === "") throw new BusError("VALIDATION_ERROR", "tag 必须为非空字符串（或省略由 server 生成）", { field: "tag" });
      tag = args.tag;
    } else {
      // B4（t-0029）：不传 tag 的重复点卯＝最常见的幂等场景——同席×同工作区已是自己在当值 → 直接沿用原 tag 成功，
      // 不生成新序号（否则会把「自己在占」误报成「被他人占用」，或诱导无意义的自我接印留痕）；
      // 同席跨工作区不算「自己在占」（当值×工作区维度提案 §2.1：跨工作区并行合法，各生成各的 tag）
      // B5（t-0030）：takeover:true 优先于幂等沿用——B4 文案承诺「只传 takeover:true 即换新 tag 接自己的印」，
      // 不得被本分支静默忽略（静默失效形态）；此时 tag 由 server 生成新序号，旧条目走下方 superseded 留痕
      const own = rt.duty.duty.find((d) => d.seat === seat.seat && d.agent_id === p.agent_id && sameWs(d));
      if (own && args.takeover !== true) {
        // P-0 件 0（t-0046 一般 2）：幂等沿用分支也要更新 session_id——旧条目可能无此字段或会话已换
        // （重启后 sess_* 变化）；不补则「重新点卯」对已有条目完全无效，桥永远路由不到它
        const incomingSid = typeof args.session_id === "string" && args.session_id.trim() !== "" ? args.session_id.trim() : undefined;
        let sidRefreshed = false;
        if (incomingSid !== undefined && own.session_id !== incomingSid) {
          own.session_id = incomingSid;
          rt.saveDuty();
          sidRefreshed = true;
        }
        // 接印换会话防线（t-0285/0286「窗口不可见」事故）：沿用/未刷新旧 sid 时给可读警告——
        // 投递器（桥/三 wake 器）按 duty sid 路由，sid 是旧值＝投递照常成功但现役窗口不可见（比失败更隐蔽）
        const warning = incomingSid === undefined
          ? `未传 session_id，duty 条目沿用旧值 ${own.session_id ?? "（无）"}——若你已更换会话（宿主重启/新开会话），投递将路由到旧会话（窗口不可见）；请以当前会话 id 显式重新点卯`
          : !sidRefreshed
            ? `session_id 与现有条目相同（${incomingSid}）——若你已更换会话，这是旧值抄写错误（t-0285/0286 窗口不可见事故根因）；请核对当前会话 id 后重新点卯`
            : undefined;
        return { ok: true, seat: seat.seat, seal: seat.seal, tag: own.tag, generated: false, takeover: false, ...(warning !== undefined ? { warning } : {}), duty: [...rt.duty.duty], state_digest: buildSK(p, [...p.workspace_roots]) };
      }
      tag = generateTag(seat.seal, seat.seat).tag;
      generated = true;
    }
    // 幂等：同人同 tag 同席重复点卯＝成功（先于唯一性/占用判定，不自我接印）
    const selfEntry = rt.duty.duty.find((d) => d.tag === tag && d.seat === seat.seat && d.agent_id === p.agent_id);
    if (selfEntry) {
      // P-0 件 0：同幂等口径——session_id 变化则更新（显式 tag 的重复点卯同样要能让桥路由到）
      const incomingSid2 = typeof args.session_id === "string" && args.session_id.trim() !== "" ? args.session_id.trim() : undefined;
      let sidRefreshed2 = false;
      if (incomingSid2 !== undefined && selfEntry.session_id !== incomingSid2) {
        selfEntry.session_id = incomingSid2;
        rt.saveDuty();
        sidRefreshed2 = true;
      }
      // 接印换会话防线（同分支 1，t-0285/0286 事故）
      const warning2 = incomingSid2 === undefined
        ? `未传 session_id，duty 条目沿用旧值 ${selfEntry.session_id ?? "（无）"}——若你已更换会话（宿主重启/新开会话），投递将路由到旧会话（窗口不可见）；请以当前会话 id 显式重新点卯`
        : !sidRefreshed2
          ? `session_id 与现有条目相同（${incomingSid2}）——若你已更换会话，这是旧值抄写错误（t-0285/0286 窗口不可见事故根因）；请核对当前会话 id 后重新点卯`
          : undefined;
      return { ok: true, seat: seat.seat, seal: seat.seal, tag, generated, takeover: false, ...(warning2 !== undefined ? { warning: warning2 } : {}), duty: [...rt.duty.duty], state_digest: buildSK(p, [...p.workspace_roots]) };
    }
    // 显式 tag 的活跃唯一性（幂等分支已放行本人同席条目，剩下即真冲突）
    if (args.tag !== undefined && rt.duty.duty.some((d) => d.tag === tag)) {
      throw new BusError("VALIDATION_ERROR", `tag 已被活跃当值使用：${tag}（校验只认活跃条目；换一个或省略由 server 生成）`, { field: "tag", tag });
    }
    // 占用判定：**同席×同工作区**被占须显式 takeover:true（接印）；旧条目移入 superseded 留痕（提案 §2；
    // 当值×工作区维度提案 §2.2 收窄：同席跨工作区被占不触发接印——并行合法，各占各的 workspace 条目）
    const existing = rt.duty.duty.find((d) => d.seat === seat.seat && sameWs(d));
    let superseded: SupersededEntry | undefined;
    if (existing) {
      if (args.takeover !== true) {
        // B4：区分「占用者＝你自己」与「他人当值」两种情形（各自的可动作不同）
        const selfOccupied = existing.agent_id === p.agent_id;
        throw new BusError(
          "VALIDATION_ERROR",
          selfOccupied
            ? `席位「${seat.seat}」已由你自己当值（tag=${existing.tag}）——同一当值请沿用原 tag（以 as_tag 传入）；确要换新 tag 接自己的印须显式 takeover:true（tag 可省略由 server 生成新序号，或同时传 tag 定制）`
            : `席位「${seat.seat}」已被他人占用（当值 tag=${existing.tag}，agent=${existing.agent_id}）——接印须显式 takeover:true`,
          { field: "takeover", seat: seat.seat, occupied_by: existing.tag, yours: selfOccupied },
        );
      }
      // 批 2 前置（t-0196）：接印留痕抄入原条目 sid——续卯「按持有史认定」的 server 侧判据材料（宿主重启后旧 sid 不可复现，但比对「新会话 sid 所属 agent 与失位条目 agent 一致」以旧条目 sid 存续为前提；sid 缺省＝旧条目本就不可路由，材料缺失如实留痕）。
      // 修红单（t-0199，左相检单 P1-1）：白名单只加 sid＝只备半份材料——agent_id/workspace 随抄（乙案两判据＝agent 一致＋席位×工作区；agent_id 必有、workspace 可选随原条目；superseded 的 at/retired_by 由 normSupersededEntry 键名归一管，此处不涉）
      superseded = {
        tag: existing.tag,
        seat: existing.seat,
        at: rt.isoNow(),
        by: tag,
        ...(existing.session_id !== undefined ? { session_id: existing.session_id } : {}),
        agent_id: existing.agent_id, // 失位条目归属 agent（乙案第一判据材料）
        ...(existing.workspace !== undefined ? { workspace: existing.workspace } : {}), // 失位工作区（乙案第二判据材料，已是归一化 key）
      };
      rt.duty.superseded.push(superseded);
      rt.duty.duty = rt.duty.duty.filter((d) => d !== existing);
    }
    // 写入（四处同改之二，提案 §4）：workspace 写归一化 key；代当条目记 agent_id=调用方（本就如此）＋acting=true；
    // P-0 件 0：session_id 自报写入（trim 非空才写——留空＝该条目不可路由，桥按既有口径跳过）
    const entrySessionId = typeof args.session_id === "string" && args.session_id.trim() !== "" ? args.session_id.trim() : undefined;
    // checkin workspace 软警告（t-0301 御史 P2 兑现；三轮检定形 2026-11-27）：仅存场景＝同席跨
    // 工作区并行确认（判据 wsKey!==undefined 才查——不传 workspace 恒真误报修）。「路径抄错」
    // 场景御裁撤除（t-0315 末轮 P1：roots/砍除/existsSync 三判据全败——existsSync 被 opStatus
    // 观测自污染：bus_status 传 workspace_root 即建目录，server 侧无调用者真实 cwd 真据可证，
    // 抄错防线回归纪律层＝SKILL 条款提醒），池席铸池同判（见 opPoolCheckin 注释）。
    const wsWarns: string[] = [];
    const crossWs = wsKey !== undefined
      ? rt.duty.duty.find((d) => d.agent_id === p.agent_id && d.seat === seat.seat && entryWsKey(d) !== undefined && entryWsKey(d) !== wsKey)
      : undefined;
    if (crossWs !== undefined) {
      wsWarns.push(`你同席「${seat.seat}」已在其他工作区（${crossWs.workspace ?? "?"}）当值（tag=${crossWs.tag}）——本条目为跨工作区并行（合法，各占各条目）；若非有意并行请挂印重卯`);
    }
    const entry: DutyEntry = {
      seat: seat.seat,
      seal: seat.seal,
      agent_id: p.agent_id,
      tag,
      claimed_at: rt.isoNow(),
      ...(wsKey !== undefined ? { workspace: wsKey } : {}),
      ...(sealMismatch ? { acting: true } : {}),
      ...(entrySessionId !== undefined ? { session_id: entrySessionId } : {}),
    };
    rt.duty.duty.push(entry);
    rt.saveDuty();
    emitActivated(p, args.workspace, seat.seat, tag);
    // 接印换会话防线（t-0285/0286 事故，分支 3）：新条目 sid 与被顶替条目相同＝接印换会话场景的旧值抄写
    const sidRepeat = superseded?.session_id !== undefined && entrySessionId !== undefined && superseded.session_id === entrySessionId;
    const sidWarn = sidRepeat
      ? `新条目 session_id 与被顶替条目相同（${entrySessionId}）——若本次接印是换了新会话，这是旧值抄写错误：投递仍将路由到旧会话（窗口不可见）；请以当前会话 id 重新点卯`
      : undefined;
    const warning3 = [sidWarn, ...wsWarns].filter((w) => w !== undefined).join("；") || undefined;
    return {
      ok: true,
      seat: seat.seat,
      seal: seat.seal,
      tag,
      generated,
      takeover: existing !== undefined,
      ...(warning3 !== undefined ? { warning: warning3 } : {}),
      ...(superseded !== undefined ? { superseded } : {}),
      duty: [...rt.duty.duty],
      state_digest: buildSK(p, [...p.workspace_roots]),
    };
  }

  /** bus_checkout（挂印）：tag 须属调用方（提案 §5.1）。P-b 池路径：tag 属池 occupancy（本 agent）→ 清席（走人离席） */
  function opCheckout(rt2: Runtime, p: Principal, args: CheckoutArgs): CheckoutResult {
    void rt2;
    if (typeof args.tag !== "string" || args.tag === "") throw new BusError("VALIDATION_ERROR", "缺少 tag（要释放的当值 tag）", { field: "tag" });
    // 池路径先查（duty 未命中前）：池 occupancy 的 tag＝席名
    for (const pool of listPools(rt.home)) {
      const occ = pool.occupancy.find((o) => o.agent_id === p.agent_id && (o.tag === args.tag || o.seat === args.tag));
      if (occ !== undefined) {
        pool.occupancy = pool.occupancy.filter((o) => o !== occ);
        savePool(rt.home, pool.workspace_key, pool);
        // 清账批（t-0265 #18）：池席离席也落审计行（池 occupancy 与全局当值表两条路径，
        // 只补一条＝「池席挂印仍无痕」，缺口换个位置又活）。
        emitReleased(p, pool.workspace_key, occ.seat, occ.tag ?? occ.seat, "checkout-pool");
        return { ok: true, tag: occ.tag ?? occ.seat, seat: occ.seat, duty: [...rt.duty.duty], state_digest: buildSK(p, [...p.workspace_roots]) };
      }
    }
    const entry = rt.duty.duty.find((d) => d.tag === args.tag);
    if (!entry) {
      const supersededHit = rt.duty.superseded.find((s) => s.tag === args.tag);
      throw new BusError("VALIDATION_ERROR", supersededHit ? `tag 已非活跃（已被 ${supersededHit.by} 接印）：${args.tag}` : `活跃当值中无此 tag：${args.tag}`, { field: "tag", tag: args.tag });
    }
    if (entry.agent_id !== p.agent_id) {
      throw new BusError("VALIDATION_ERROR", `tag 不属于你（当值人=${entry.agent_id}）：${args.tag}`, { field: "tag", tag: args.tag, holder: entry.agent_id });
    }
    rt.duty.duty = rt.duty.duty.filter((d) => d !== entry);
    rt.saveDuty();
    // 清账批（t-0265 #18）：挂印审计留痕（字段最小集＝seat/tag/how/workspace_key，
    // how 区分全局当值是/池占用，与 emitActivated 的 payload 形状对齐）。
    emitReleased(p, entry.workspace, entry.seat, entry.tag, "checkout");
    return { ok: true, tag: entry.tag, seat: entry.seat, duty: [...rt.duty.duty], state_digest: buildSK(p, [...p.workspace_roots]) };
  }

  // ===========================================================================
  // digest（§3.3 D7 双档）
  // ===========================================================================

  function countPending(w: WorkspaceCtx): number {
    let n = 0;
    for (const t of w.tasks.values()) if (t.status === "ready") n += 1;
    return n;
  }

  function collectHolding(p: Principal): string[] {
    const ids: string[] = [];
    for (const key of p.workspace_roots) {
      const w = rt.ws.get(key);
      if (!w) continue;
      for (const t of w.tasks.values()) {
        if (t.lease_owner === p.agent_id && (t.status === "claimed" || t.status === "working")) ids.push(t.task_id);
      }
    }
    return ids.sort(); // 字典序（fixture 确定性）
  }

  function taskStatusOf(holding: string[], pending: number): SkeletonDigest["task_status"] {
    if (holding.length > 0) return "holding"; // 优先级 holding > available > idle
    if (pending > 0) return "available";
    return "idle";
  }

  /** SK 骨架档：恒附、绝不推进 cursor（D7-③） */
  /** 告警按 scope 过滤（t-0058 §三／t-0059 §四：rt 级数组跨工作区串味——[wsKey] 前缀匹配 scopeKeys 才可见；
   *  无前缀行＝全局行（历史遗留如 P-0 迁移）照出。匹配做大小写＋斜杠方向双重归一——
   *  w.key 是规范化小写（斜杠随 path.join），workspace_roots 是原拼写，裸比必漏） */
  function visibleWarningsOf(scopeKeys: string[], agentId?: string): string[] {
    const set = new Set(scopeKeys.map((k) => k.replaceAll("\\", "/").toLowerCase()));
    // 配置严格校验报警（六①修法 1）：无前缀＝全局行恒可见，放最前
    const inScope = (w: string): boolean => {
      if (!w.startsWith("[")) return true;
      const end = w.indexOf("]");
      if (end === -1) return true;
      const prefix = w.slice(1, end).replaceAll("\\", "/").toLowerCase();
      return set.has(prefix);
    };
    // t-0370 启动期诊断一次性化：`reconcileWarnings[0, startupWarnCount)` 是 load() 收尾定标前的
    // **启动期重建诊断**（水合失败计数／快照陈旧修正条数／外来代写入／P-0 迁移清单……），报表性质、
    // 逐字不变，却跟着每一次工具回执走（实测占 bus_status payload 1000/1792B＝56%）。交付面改为：
    //  · 每 principal **每行只报全文一次**（sha 指纹去重，本进程生命周期）——重启＝新会话期，自然重报；
    //  · 已报过的折叠成一行计数——「告警必须经 bus_status 可达」不破（可达＝查得到，非每轮回放）；
    //  · 运行期告警（>= startupWarnCount：建单软提醒／敏感门拦截／链单补建／池文件损坏……）照旧每回报，
    //    它们才是「这一轮新发生的事」。
    const startupAll = rt.reconcileWarnings.slice(0, rt.startupWarnCount);
    const runtimeInScope = rt.reconcileWarnings.slice(rt.startupWarnCount).filter(inScope);
    const startup = startupAll.filter(inScope);
    let delivered = agentId !== undefined ? rt.deliveredStartupWarnings.get(agentId) : undefined;
    if (delivered === undefined && agentId !== undefined) {
      delivered = new Set<string>();
      rt.deliveredStartupWarnings.set(agentId, delivered);
    }
    const freshStartup: string[] = [];
    let foldedStartup = 0;
    for (const w of startup) {
      const key = sha256Local(w).slice(0, 16);
      if (delivered !== undefined && delivered.has(key)) { foldedStartup += 1; continue; }
      delivered?.add(key);
      freshStartup.push(w);
    }
    const foldedLine = foldedStartup > 0
      ? [`启动期诊断告警另有 ${foldedStartup} 条已在本进程首报过（重启后重报全文；本节仅计数，逐条见首报回执）`]
      : [];
    const visible = [...rt.configWarnings, ...freshStartup, ...foldedLine, ...runtimeInScope];
    // t-0306 裁点1/P2-4 ③：链单闸警告行 DT 面上限——闸每拦一次链单曾给全机 agent 的 DT +213B
    // 且永不清理（acc-35 预算门只跑典型场景，恰被这条路径绕过）。折叠＝前 2 条＋全局汇总行带被
    // 折叠源单名单（t-0328 P2-3 名单修死指针；t-0329 P2-1：阈值随 per-chain 面统一 >2——杠杆在
    // 本面（n=3 时 939B 是大头），两面同阈后天花板 3216→≈2295B（复检模拟实测）且 P3-1「两面
    // 同阈」文案自真）。stallWarningsOf 的 per-chain 反解面直读 rt.reconcileWarnings 原行。
    const gateLines = visible.filter((w) => w.includes("敏感门链单："));
    if (gateLines.length <= 2) return visible;
    const gateSet = new Set(gateLines);
    const foldedSources = gateLines.slice(2).map((w) => /源 (t-\S+) →/.exec(w)?.[1] ?? "?");
    return [
      ...visible.filter((w) => !gateSet.has(w)),
      ...gateLines.slice(0, 2),
      `敏感门链单拦截告警共 ${gateLines.length} 条（折叠源单：${foldedSources.join("、")}）`,
    ];
  }

  /** 停滞告警（清账批「都开始完成」#3，2026-11-22 常政「任务要完成啊」直令）：per-principal 现算两条。
   *  ①名下 ready 定向单超 unclaimedAlarmMs 无人认领——三唤醒通道（值守/面板/桥）全哑才走得到，
   *  DT 提示查链（t-0156 静默回收 1h 实弹）；②名下租约临期（leaseExpireWarnMs 内到期）——长活
   *  断租即停摆（t-0158/t-0163 断租实弹）。与 reconcile_warnings（server 健康面）分字段：
   *  本函数是 live 任务面现算，非持久集合。 */
  function stallWarningsOf(p: Principal, scopeKeys: string[], nowMs: number): string[] {
    const out: string[] = [];
    // scope 归一集（t-0306 P2-5 链断反解面用——与 visibleWarningsOf 同款大小写＋斜杠双归一口径）
    const scopeSet = new Set(scopeKeys.map((k) => k.replaceAll("\\", "/").toLowerCase()));
    // 批 1（v4 §3.3.5 末级／㉗）：链停滞告警**按链主聚合一行**（同一条链多张 stalled 单只报一次，
    // 链终自然消失——现算不落盘）。受众＝链主本人与在飞单的委派方。
    const stalledByRoot = new Map<string, { root: string; tasks: string[] }>();
    for (const key of scopeKeys) {
      const w = rt.ws.get(key);
      if (!w) continue;
      for (const t of w.tasks.values()) {
        if (isTerminal(t.status)) continue;
        if (t.chain_stalled !== true) continue;
        const root = t.chain?.root_id ?? t.task_id;
        if (t.delegator !== p.agent_id && t.chain?.owner_agent !== p.agent_id) continue;
        const slot = stalledByRoot.get(root) ?? { root, tasks: [] };
        slot.tasks.push(t.task_id);
        stalledByRoot.set(root, slot);
      }
    }
    for (const s of stalledByRoot.values()) {
      out.push(`链停滞：root ${s.root} 的接续单 ${s.tasks.join("、")} 已无 to_sid 且无人认领（to_sid 时限降级走完末级）——链在此停住，请链主接手（bus_claim 或 bus_cancel 急停级联认链）`);
    }
    // t-0306 P2-5：链断 per-chain 告警——链单被敏感门拦截（spawnChainLink return null 不建单）
    // 没有 stalled 单，上面 stalledByRoot 面永远沉默；scoped 警告行（spawnChainLink 写入、opCancel
    // 撤链清场）是唯一持久载体。此处经 parseChainGateLine 共用件反解源单按链主聚合（t-0327 左相
    // P3-1 收口）。源单已终态不碍事——本循环不设 isTerminal 守卫。
    // t-0327 左相 P2-1（DT 预算总账）：per-chain 行与 scoped 行同落链主 DT，两面相加 ~470B/链、
    // 3 链即破 acc-35 2048 门（父提交 6 链）。修法① v4.1 折叠 >5＝斜率压平但常数 3773B 仍 1.84×
    // 门、3 链破门点未动（t-0328 复检 P2-1 实测）——**阈值降 >2**（复检判读2：最坏 ≈2.4KB 且
    // 3 条以内全列）；修法②删面统一载体（须新事件类）经复检判「成本远大于收益，不建议」销账。
    // 汇总行带被折叠 root 名单（t-0328 P2-3 死指针修：两面同阈折叠，「见对面」指到的对面也折了——
    // 名单 ~24B/root 直接指名）。**行数有界（≤2 行/面/工作区）但字节随链数线性 ≈18B/链**（名单逐条列 id 无上限——t-0331 P3-1：40 链两行汇总 818B 比明细还长；真封顶须名单截断，台账 0 触发不做）。
    const gateBlockedByRoot = new Map<string, { sources: string[]; hit: string }>();
    for (const line of rt.reconcileWarnings) {
      const parsed = parseChainGateLine(line);
      if (parsed === null) continue;
      if (!scopeSet.has(parsed.wsKey.replaceAll("\\", "/").toLowerCase())) continue;
      const src = rt.ws.get(parsed.wsKey)?.tasks.get(parsed.sourceId);
      if (src === undefined) continue;
      if (src.delegator !== p.agent_id && src.chain?.owner_agent !== p.agent_id) continue;
      const root = src.chain?.root_id ?? src.task_id;
      const slot = gateBlockedByRoot.get(root) ?? { sources: [], hit: /命中「(.+?)」/.exec(line)?.[1] ?? "" };
      if (!slot.sources.includes(src.task_id)) slot.sources.push(src.task_id);
      gateBlockedByRoot.set(root, slot);
    }
    const gateRoots = [...gateBlockedByRoot.entries()];
    const gateLineOf = (root: string, s: { sources: string[]; hit: string }): string =>
      `链单被敏感门拦截：root ${root} 源单 ${s.sources.join("、")}（命中「${s.hit}」）未建接续单——链主 bus_cancel 后人工重派并带 [御批:已准 <yyyy-MM-dd>]`;
    for (const [root, s] of gateRoots.slice(0, 2)) out.push(gateLineOf(root, s));
    if (gateRoots.length > 2) {
      const foldedRoots = gateRoots.slice(2).map(([r]) => r);
      out.push(`链单被敏感门拦截：另有 ${gateRoots.length - 2} 条链被拦（${foldedRoots.join("、")}）——逐链明细查台账`);
    }
    for (const key of scopeKeys) {
      const w = rt.ws.get(key);
      if (!w) continue;
      for (const t of w.tasks.values()) {
        // ① ready 定向单无人认领（delegatee=本机、无租约持有者）
        // 批 1b（㉖）：催办单（nudge:true）不进告警①——催办本身就是机器动作，再告警＝自诉噪声
        if (t.nudge === true) continue;
        if (t.status === "ready" && (t.delegatee === p.agent_id || t.delegator === p.agent_id) && !t.lease_owner) {
          const ageMs = nowMs - t.last_activity_ms;
          if (ageMs > DEFAULTS.unclaimedAlarmMs) {
            const remainMin = Math.max(0, Math.round((t.ttl - ageMs) / 60000));
            // 甲案受众修正（2026-12-03 常政御批「批准」，左相 t-0421 P1-3）：告警①原受众写死受方——
            // 受方死＝收件人死（「报给死者」结构性洞）。补派方视角：措辞「疑似未消费」不定性关窗
            // （池乙 t-0422 边界③），动作面给派方可做的事（复核改派/撤单）。同 p 兼两角（自派）只出受方版。
            if (t.delegator === p.agent_id && t.delegatee !== p.agent_id) {
              out.push(`停滞告警：你派的定向单 ${t.task_id}（受方 ${t.delegatee}）已建 ${Math.round(ageMs / 60000)} 分钟疑似未消费——可复核改派或撤单（A10 回收剩约 ${remainMin} 分钟）`);
            } else {
              out.push(`停滞告警：定向单 ${t.task_id} 已建 ${Math.round(ageMs / 60000)} 分钟无人认领（唤醒链疑似失效——查值守 automation/面板心跳/桥通道；A10 空闲回收剩约 ${remainMin} 分钟）`);
            }
          }
        }
        // ② 名下租约临期（claimed/working、剩余 < leaseExpireWarnMs）。受众＝**持有者与委派方**双视角：
        //    持有者经 opStatus 查询即顺带续租（②对持有者恒静默＝活跃即健康，正确），但委派方轮询不续
        //    他人租约——委派方视角的②＝「承办者疑似停摆」观察窗（t-0163 断租 20 分钟无人知实弹）；
        //    buildSK（工具随附 sk）无续约路径，持有者在 sk 里也能看到真剩余。
        if ((t.status === "claimed" || t.status === "working") && typeof t.lease_expires === "number" && (t.lease_owner === p.agent_id || t.delegator === p.agent_id)) {
          const remainMs = t.lease_expires - nowMs;
          if (remainMs > 0 && remainMs < DEFAULTS.leaseExpireWarnMs) {
            out.push(`租约临期：${t.task_id} 约 ${Math.max(1, Math.round(remainMs / 60000))} 分钟后到期断租（长活请 bus_progress 续约；重领传 lease_ms=3600000，单位毫秒）`);
          }
        }
      }
    }
    return out;
  }

  /** delegated_inflight 收集（#4·租约与中间态批 v2 §三）：零新增追踪字段——动静从事件流导出。
   *  buildSK（工具随附 digest）与 opStatus 的 dt（DetailDigest）共用——两处必须同源，否则
   *  bus_status 看不到中间态（t-0133 实现期自纠：首版只进 buildSK，opStatus 五测全红）。
   *  已知限制（左相 t-0132 R2）：w.stream.events 只含本进程内事件（重启后仅当前段），跨段历史
   *  变化在非 bootstrap 下不可见——与 lease_expired 唤醒缺口同性质，记尾款不捆绑。 */
  function delegatedInflightOf(p: Principal, scopeKeys: string[]): NonNullable<DetailDigest["delegated_inflight"]> {
    const rows: NonNullable<DetailDigest["delegated_inflight"]> = [];
    const bootstrap = p.cursor === 0 || p.cursor < computeGlobalWatermark();
    const touched = new Set<string>();
    for (const key of scopeKeys) {
      const w = rt.ws.get(key);
      if (!w) continue;
      if (!bootstrap) {
        for (const e of w.stream.events) {
          if (e.seq > p.cursor && typeof e.task_id === "string" && e.kind.startsWith("task.")) touched.add(e.task_id);
        }
      }
      for (const t of w.tasks.values()) {
        if (t.delegator !== p.agent_id || t.lease_epoch <= 0 || isTerminal(t.status)) continue;
        if (!bootstrap && !touched.has(t.task_id)) continue;
        rows.push({ task_id: t.task_id, status: t.status as "claimed" | "working" | "blocked" | "ready", ...(t.lease_owner !== undefined ? { lease_owner: t.lease_owner } : {}) });
      }
    }
    return rows;
  }

  function buildSK(p: Principal, scopeKeys: string[]): SkeletonDigest {
    const seqNow = rt.seq.current;
    let newCount = 0;
    let pendingSum = 0;
    for (const key of scopeKeys) {
      const w = rt.ws.get(key);
      if (!w) continue;
      // M10（同 opStatus 事件窗批）：bus.started 不进「new」计数——重启噪声不当唤醒铃
      newCount += w.stream.events.filter((e) => e.seq > p.cursor && e.kind !== "bus.started").length;
    }
    const pendingScopeGlobal = scopeKeys.length !== 1;
    if (pendingScopeGlobal) {
      for (const w of rt.ws.values()) pendingSum += countPending(w);
    } else {
      pendingSum = countPending(rt.ws.get(scopeKeys[0]!)!);
    }
    const holding = collectHolding(p);
    const rows: LedgerRow[] = [];
    for (const key of scopeKeys) {
      const w = rt.ws.get(key);
      if (!w) continue;
      rows.push(...w.ledger.terminalAfter(p.cursor, p.agent_id));
    }
    // token P0 封顶（与 opStatus 的 dt 同 cap）：SK 随每次工具响应下发，无界 rows 是更大的失血面
    const rowsCapped = rows.length > DEFAULTS.delegatedUpdatesCap ? rows.slice(-DEFAULTS.delegatedUpdatesCap) : rows;
    // inflight 不进 SK（见 SkeletonDigest 注记——D7 预算守门验收 3/7）
    const warnings = visibleWarningsOf(scopeKeys, p.agent_id);
    const stall = stallWarningsOf(p, scopeKeys, nowFn()); // 停滞告警（#3）进 SK：无续约路径，持有者在此见真剩余租约
    const needsYou = needsYouOf(p, scopeKeys); // Needs you 聚合（调研 §六-①）：卡在人这里的单（p 相关方视角）
    const sk: SkeletonDigest = {
      seq: seqNow,
      new: newCount,
      pending: pendingSum,
      task_status: taskStatusOf(holding, pendingSum),
      ...(holding.length > 0 ? { holding } : {}),
      ...(rowsCapped.length > 0 ? { delegated_updates: bareLedgerGroups(rowsCapped) } : {}),
      ...(rows.length > rowsCapped.length ? { delegated_updates_truncated: rows.length } : {}),
      ...(stall.length > 0 ? { stall_warnings: stall } : {}),
      ...(needsYou.blocked.length > 0 ? { needs_you: { blocked: needsYou.blocked } } : {}),
      ...(warnings.length > 0 ? { reconcile_warnings: warnings } : {}),
      config_flags: rt.configFlags, // 六①修法 3：现役开关恒显（修法 1 同批——防静默开变静默关）
      hint: `bus_status(since=${p.cursor})`,
      ...(pendingScopeGlobal ? { ambiguous: true } : {}),
    };
    return sk;
  }

  /** Needs you 聚合（调研卷 §六-① orca needs-you-fold 吸收；t-0311 检 P1-1/P2-1/P2-2 修订）：
   *  作用域内**与 p 相关**（委派方/受派人/曾持有者）的非终态单中「卡在人这里」的两类——
   *  blocked（执行中主动让出待援）＋awaiting_verdict（verdict_required 单**曾被持有**后回 ready
   *  ＝让出等裁决）。P1-1 修订：判「曾被持有」（owner_history 非空）非「当前 ready」——fresh
   *  ready（刚建待认领）不进（台账实测 created→首 claim 中位 49s＝误报窗口），claim 后让出的
   *  裁决单才进；P2-2 修订：相关方过滤（参照 stallWarningsOf 视角口径——Needs you 是「你的」
   *  视角非公共看板，无关第三方不看全表）。 */
  function needsYouOf(p: Principal, scopeKeys: string[]): { blocked: string[] } {
    const blocked: string[] = [];
    // t-0314 复审 P2-4：相关方口径补 chain.reviewer_to（返工单 blocked 时复核方视角此前漏面——
    // review 单因 delegatee=复核方侥幸可见，返工单 delegatee=原承办方不含复核方，是真漏面）。
    const mine = (t: Task): boolean =>
      t.delegator === p.agent_id || t.delegatee === p.agent_id || t.owner_history.includes(p.agent_id) ||
      t.chain?.reviewer_to === p.agent_id;
    for (const key of scopeKeys) {
      const w = rt.ws.get(key);
      if (!w) continue;
      for (const t of w.tasks.values()) {
        if (isTerminal(t.status)) continue;
        if (!mine(t)) continue;
        if (t.status === "blocked") blocked.push(t.task_id);
      }
    }
    return { blocked };
  }

  /** SK 的 delegated_updates：裸 task_id、仅非空组（A11-②） */
  function bareLedgerGroups(rows: LedgerRow[]): NonNullable<SkeletonDigest["delegated_updates"]> {
    const groups: NonNullable<SkeletonDigest["delegated_updates"]> = {};
    const order: TerminalStatus[] = ["completed", "failed", "expired", "cancelled"];
    for (const term of order) {
      const ids = rows.filter((r) => r.terminal === term).map((r) => r.task_id);
      if (ids.length > 0) {
        const key = term === "completed" ? "done" : term;
        groups[key as keyof typeof groups] = ids;
      }
    }
    return groups;
  }

  /** DT 的 delegated_updates：对象化、无条件由台账带出（A11-①/③） */
  function objectizeLedgerRows(rows: LedgerRow[]): NonNullable<DetailDigest["delegated_updates"]> {
    const out: NonNullable<DetailDigest["delegated_updates"]> = {};
    const by: Record<string, { task_id: string; terminal: TerminalStatus; result_ref?: string; reason?: string; summary?: string }[]> = { done: [], failed: [], expired: [], cancelled: [] };
    for (const r of rows) {
      const key = r.terminal === "completed" ? "done" : r.terminal;
      by[key]!.push({
        task_id: r.task_id,
        terminal: r.terminal,
        ...(r.result_ref !== undefined ? { result_ref: r.result_ref } : {}),
        ...(r.reason !== undefined ? { reason: r.reason } : {}),
        ...(r.summary !== undefined ? { summary: r.summary } : {}), // N1（御批 2026-11-14，附录 E）：完成通知带台账 80B 截断头
      });
    }
    for (const [k, v] of Object.entries(by)) {
      if (v.length > 0) (out as Record<string, unknown>)[k] = v;
    }
    return out;
  }

  /** A12：全局 watermark = 各已注册工作区缺口贡献的 max（全 0 → 0） */
  function computeGlobalWatermark(): number {
    let max = 0;
    for (const w of rt.ws.values()) max = Math.max(max, w.stream.watermarkContribution());
    return max;
  }

  function applyEventToTasks(ctx: WorkspaceCtx, ev: BusEvent): void {
    const payload = (ev.payload ?? {}) as Record<string, unknown>;
    switch (ev.kind) {
      case "task.created": {
        const task: Task = {
          task_id: ev.task_id!,
          workspace_root: ev.workspace_root,
          ...(payload.parent_id !== undefined ? { parent_id: payload.parent_id as string } : {}),
          depth: (payload.depth as number) ?? 0,
          status: "ready",
          intent: (payload.intent as string) ?? "",
          ...(payload.context_ref !== undefined ? { context_ref: payload.context_ref as string } : {}),
          // 验收判据重放恢复（v1.12 acc-59）：emit 同步触发本函数——live 字面量落了 acceptance 也会被
          // 此处的无字段版当场覆盖（to_sid/verdict_required 同款纪律），两处必须同批落。
          ...(payload.acceptance !== undefined ? { acceptance: payload.acceptance as string[] } : {}),
          delegator: ev.agent_id,
          delegatee: (payload.to as string) ?? "",
          // P-s3-c2 补账（2026-11-23，t-0172 缺口）：目标会话真据随重建恢复——与 opDelegate 字面量
          // 同字段纪律（上方注释：emit 同步触发本函数，漏了会被无字段版当场覆盖——probe 实锚）
          ...(payload.to_sid !== undefined ? { to_sid: payload.to_sid as string } : {}),
          lease_epoch: 0,
          active_files: [],
          ttl: (payload.ttl_ms as number) ?? DEFAULTS.taskIdleTtlMs,
          created_at: ev.ts,
          last_activity_ms: Date.parse(ev.ts),
          owner_history: [],
          artifacts: [],
          // 项目本位 v1.1 批④：重放重建与 opDelegate 字面量同字段（emit 同步触发本函数——
          // 漏恢复会让字段在 set 后立刻被无字段版覆盖，P3-b/c 豁免失效）
          ...(payload.cross_project === true ? { cross_project: true } : {}),
          ...(payload.review_tier !== undefined ? { review_tier: payload.review_tier as Task["review_tier"] } : {}),
          // 批 0：重放恢复（emit 同步触发本函数，漏恢复会让字段在 set 后立刻被无字段版覆盖——
          // 与 cross_project/review_tier 同款纪律，见上方注释）
          ...(payload.verdict_required === true ? { verdict_required: true } : {}),
          // 批 1（v4 §3.3.2/⑳）：链字段重放恢复——**顶层优先、payload 兜底**（payload 会外置，
          // 外置文件缺失时顶层仍可读；delegator 取顶层 chain_owner，旧行无此键照旧取 ev.agent_id）。
          ...(ev.chain !== undefined ? { chain: ev.chain } : payload.chain !== undefined ? { chain: payload.chain as Task["chain"] } : {}),
          ...(ev.chain_via !== undefined ? { chain_via: ev.chain_via } : payload.chain_via !== undefined ? { chain_via: payload.chain_via as Task["chain_via"] } : {}),
          ...(payload.chain_stalled === true ? { chain_stalled: true } : {}),
          ...(payload.nudge === true ? { nudge: true } : {}), // 批 1b：催办单重放恢复（nudge 单 delegator=system，不占 owner 语义）
          // #2 断租通知分账标记（左相 t-0391 P1-1 绑定件）：顶层优先、payload 兜底（payload 会外置）——
          // 恢复缺失＝重启后通知单与催办单不可区分，①c 分账过滤（lease_notice !== true）失效。
          ...(ev.lease_notice === true ? { lease_notice: true } : payload.lease_notice === true ? { lease_notice: true } : {}),
          // 修红单 t-0205（P2-3）：催办计时基＝建单时刻——emit 同步触发本函数会以无字段版覆盖 live
          // 字面量，本字段必须在重建面写回（同 to_sid/verdict_required 纪律），否则 live/重放双双丢失。
          nudge_clock_at: Date.parse(ev.ts),
          schema_version: SCHEMA_VERSION,
        };
        // 链单 delegator 真据（§3.3.2）：顶层 chain_owner 优先 → payload.owner 兜底 → 行 agent_id（旧行）。
        const evOwner = ev.chain_owner ?? (typeof payload.chain_owner === "string" ? (payload.chain_owner as string) : undefined);
        if (evOwner !== undefined && evOwner !== "") task.delegator = evOwner;
        ctx.tasks.set(task.task_id, task);
        break;
      }
      case "task.claimed": {
        const t = ctx.tasks.get(ev.task_id!);
        if (!t) break;
        t.status = "claimed";
        t.lease_owner = ev.agent_id;
        t.lease_expires = payload.lease_expires_ms as number;
        t.lease_epoch = (payload.epoch as number) ?? t.lease_epoch + 1;
        if (payload.lease_ms !== undefined) t.lease_ms = payload.lease_ms as number; // 租约 B 重放恢复（守卫式：旧事件无键→回落 600s，向后兼容——御史 t-0133 R3 兼容锚）
        t.holder_session = ev.session_tag; // 会话维度：重放自事件行恢复（无 session_tag＝旧语义，清空）
        t.holder_sid = ev.session_id; // L1 检单 P2（1 行）：重放恢复占用会话 id（批 a claimed 行 session_id 真据闭环——缺失＝旧事件，闸的宁缺毋错放行口兜住）
        if (!t.owner_history.includes(ev.agent_id)) t.owner_history.push(ev.agent_id);
        t.last_activity_ms = Date.parse(ev.ts);
        delete t.nudge_clock_at; // 修红单 t-0205（P2-3）：重领＝「建单后未认领」计时重开（①c 回落 last_activity_ms＝本事件时刻）
        break;
      }
      case "task.progress": {
        const t = ctx.tasks.get(ev.task_id!);
        if (!t || isTerminal(t.status)) break; // 终态守卫（L1 t-0168 吸收批）：终态 stub（state GC 九字段）缺 active_files——重放后段 progress 行 apply 到 stub 拒建后暴露的潜伏炸点（终态后事件本就无消费方）
        if (!t.active_files) t.active_files = []; // stub 补字段双保险
        t.status = "working";
        t.lease_expires = payload.lease_expires_ms as number;
        if (payload.lease_ms !== undefined) t.lease_ms = payload.lease_ms as number; // 租约 B 重放恢复（左相 t-0132 R1：跨段后 claim 不可读时的最后来源）

        const artifact = payload.artifact as { n: number; kind: string; path: string } | undefined;
        if (artifact && !t.artifacts.some((a) => a.n === artifact.n)) t.artifacts.push(artifact);
        const added = payload.files_added as string[] | undefined;
        if (added) for (const f of added) if (!t.active_files.includes(f)) t.active_files.push(f);
        t.last_activity_ms = Date.parse(ev.ts);
        break;
      }
      case "task.blocked": {
        const t = ctx.tasks.get(ev.task_id!);
        if (!t) break;
        t.status = "blocked";
        t.lease_owner = undefined;
        t.lease_expires = undefined;
        t.holder_session = undefined; // 让出＝租约生命周期结束（展示字段随 owner 清空）
        t.active_files = [];
        t.last_activity_ms = Date.parse(ev.ts);
        t.nudge_clock_at = Date.parse(ev.ts); // 修红单 t-0205（P2-3）：断点让出＝计时基定格此刻（重领后重开）
        break;
      }
      case "task.lease_expired": {
        const t = ctx.tasks.get(ev.task_id!);
        if (!t) break;
        t.status = "ready";
        t.lease_owner = undefined;
        t.lease_expires = undefined;
        t.holder_session = undefined;
        t.active_files = [];
        t.last_activity_ms = Date.parse(ev.ts);
        // 修红单 t-0205（P1-2）：原持有会话抄存真据——旧事件无键＝守卫式不写（宁缺毋错，旧单退化为
        // holder_sid 残值/owner_sid 兜底）。
        if (typeof payload.last_holder_sid === "string" && payload.last_holder_sid !== "") t.last_holder_sid = payload.last_holder_sid;
        t.nudge_clock_at = Date.parse(ev.ts); // 修红单 t-0205（P2-3）：断租转 ready＝催办计时基重开
        break;
      }
      case "task.completed":
      case "task.failed":
      case "task.cancelled":
      case "task.expired": {
        const t = ctx.tasks.get(ev.task_id!);
        if (!t) break;
        t.status = ev.kind.slice(5) as Task["status"];
        if (ev.kind === "task.completed" && payload.result_ref !== undefined) t.result_ref = payload.result_ref as string;
        t.lease_owner = undefined;
        t.lease_expires = undefined;
        t.holder_session = undefined;
        t.active_files = [];
        t.last_activity_ms = Date.parse(ev.ts);
        break;
      }
      case "task.chain_redirect": {
        // 批 1（v4 §3.3.5）：to_sid 时限降级留痕——只改指（to_sid/to/chain.stage），不改状态与租约。
        const t = ctx.tasks.get(ev.task_id!);
        if (!t || isTerminal(t.status)) break;
        if (payload.to_sid === null) delete t.to_sid;
        else if (typeof payload.to_sid === "string") t.to_sid = payload.to_sid;
        if (typeof payload.to === "string" && payload.to !== "") t.delegatee = payload.to;
        if (t.chain !== undefined && typeof payload.stage === "number") t.chain = { ...t.chain, stage: payload.stage };
        if (payload.chain_stalled === true) t.chain_stalled = true;
        t.last_activity_ms = Date.parse(ev.ts);
        break;
      }
      default:
        break; // bus.started / agent.joined：无任务效应
    }
  }

  // 初始化（构造期即载入全局文件；工作区流在 load() 打开）
  fs.mkdirSync(home, { recursive: true });
  rt.principals = loadPrincipals(home);
  st.principalsMtime = principalsMtimeOf(home); // 载入后同步认知（重载基准）
  rt.workspaces = loadWorkspacesFile(home);
  rt.seq = new GlobalSeq(path.join(home, "seq.json"));
  rt.hooks = new HooksLog(home);

  return rt;
}

// ---------------------------------------------------------------------------
// 杂项
// ---------------------------------------------------------------------------

// 版本单真源＝server/package.json（发布工具链/npm/tag 以包为准，代码跟包走——B 级版本基线 2026-11-28）。
// 读盘失败兜底 "0.0.0" 仅防启动面炸（正常路径包内必有 version 字段）。
const pkgOf = JSON.parse(fs.readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version?: string };
export const VERSION: string = pkgOf.version ?? "0.0.0";

interface RuntimeInternals {
  __internals: {
    registerWorkspace(key: string, root: string): WorkspaceCtx;
    observe(p: Principal, key: string): void;
    emit(ctx: WorkspaceCtx, partial: { kind: EventKind; agent_id: string; ide?: string; model?: string; run_id?: string; task_id?: string; session_tag?: string; session_id?: string; chain_owner?: string; chain_via?: ChainVia; chain?: ChainInfo; payload?: Record<string, unknown> }): BusEvent;
    finishTerminal(ctx: WorkspaceCtx, task: Task, terminal: TerminalStatus, payload: Record<string, unknown>, agent: Principal, sessionTag?: string, chainNext?: { kind: "review" | "rework"; intent?: string; findings?: VerdictFinding[] }): Task | null | undefined;
    spawnChainLink(ctx: WorkspaceCtx, source: Task, next: { kind: "review" | "rework"; intent?: string; findings?: VerdictFinding[] }, agent: Principal, sessionTag?: string): Task | null;
    displayRootOf(key: string): string;
    /** scan 供测试直调（守卫/A10 行为锚：定时器在 server 层起，createRuntime 不含）——生产路径不受影响 */
    scan(): void;
  };
}

export { acquireBusLock, releaseBusLock, loadConfig, saveConfig, normalizeWorkspaceRoot };
export type { BusLockContent, WorkspaceResolutionResult, Principal };
