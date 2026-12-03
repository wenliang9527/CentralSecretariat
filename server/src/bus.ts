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
import type { SeatsModel } from "./seats.js";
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
import { wireSkeletonOps } from "./bus/ops-skeleton.js";
import { wireWorkspace } from "./bus/workspace.js";
import { wireLeaseGates } from "./bus/lease-gates.js";
import { wireOpsDuty } from "./bus/ops-duty.js";
import { wireOpsTask } from "./bus/ops-task.js";
import { wireOpsDelegate } from "./bus/ops-delegate.js";
import { wireEvents } from "./bus/events.js";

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
    close: () => workspaceOps.close(),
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
  // ---- 骨架档投影面（拆分步 1/5：bus/ops-skeleton.ts factory 接线——细案 docs/拆分细案-bus.ts模块化-右相-20261203.md §三 v2）----
  // let（非 const）＋非空断言：声明须先于 rt 字面量（skFor/opStatus 箭头引用），wire 在 rt 组装后
  // 立即赋值——工具调用全部发生在闭包同步流完成之后，运行期恒已初始化。
  let workspaceOps!: ReturnType<typeof wireWorkspace>;
  let gatesOps!: ReturnType<typeof wireLeaseGates>;
  let skeletonOps!: ReturnType<typeof wireSkeletonOps>;

  const rtIx = rt as unknown as RuntimeInternals;
  const ix = (): RuntimeInternals["__internals"] => rtIx.__internals!;

  // ---- workspace 注册/解析＋租约三闸（拆分步 2/5：bus/workspace.ts＋bus/lease-gates.ts）----
  workspaceOps = wireWorkspace({ home, nowFn, rt, ix, streamOpts: opts.streamOpts });
  const { displayRootOf, registerWorkspace, observe, systemPrincipal, close, resolveAndObserve } = workspaceOps;
  gatesOps = wireLeaseGates({ rt });
  const { findTaskFor, checkLeaseForWrite, checkLeaseOwnerEpoch, checkLeaseSession } = gatesOps;

  skeletonOps = wireSkeletonOps({ rt, nowFn, sha256Local, resolveAndObserve, watchCoverageOf });
  const { presenceRows, opStatus, countPending, collectHolding, visibleWarningsOf, stallWarningsOf, needsYouOf, delegatedInflightOf, buildSK, computeGlobalWatermark, objectizeLedgerRows } = skeletonOps;
  // ---- 当值/池面五 op（拆分步 3/5：bus/ops-duty.ts——deps 收 skeletonOps.buildSK，wire 序在后）----
  const dutyOps = wireOpsDuty({ rt, nowFn, ix, resolveAndObserve, buildSK });
  const { emitActivated, emitReleased, inferAsTagIfSingle, sealShortName, dateStampOf, nextTagSuffix, generateTag, opSeats, opLeaseTable, opPoolCheckin, opCheckin, opCheckout } = dutyOps;
  // ---- 事件热路径三件（拆分步 5/5：bus/events.ts）——wire 在 duty 后、task/delegate 前：
  // finishTerminal→spawnChainLink 真双向经转发箭头解（细案 §三 v2「延迟 getter/回填」形态——
  // 箭头体运行期引用 delegateOps 解构 const，TS 延迟求值不报）----
  const eventsOps = wireEvents({
    rt, nowFn, st,
    spawnChainLink: (ctx: WorkspaceCtx, source: Task, next: { kind: "review" | "rework"; intent?: string; findings?: VerdictFinding[] }, agent: Principal, sessionTag?: string) => spawnChainLink(ctx, source, next, agent, sessionTag),
  });
  const { emit, finishTerminal, applyEventToTasks } = eventsOps;
  // ---- 生命周期五 op＋定向派单/自主链（拆分步 4/5：bus/ops-task.ts＋bus/ops-delegate.ts）----
  // 装配序：duty 之后（inferAsTagIfSingle 从 dutyOps 解构）；emit/finishTerminal 传闭包 hoisted
  // 函数引用（步 5 events 迁出前留守 bus.ts，finishTerminal→spawnChainLink 双向经此解）。
  const taskOps = wireOpsTask({ rt, nowFn, ix, home, resolveAndObserve, buildSK, emit, finishTerminal, findTaskFor, checkLeaseForWrite, checkLeaseOwnerEpoch, checkLeaseSession, inferAsTagIfSingle });
  const { opClaim, opProgress, opComplete, opFail, opCancel } = taskOps;
  const delegateOps = wireOpsDelegate({ rt, nowFn, ix, home, resolveAndObserve, buildSK, emit, finishTerminal, inferAsTagIfSingle, visibleWarningsOf });
  const { sidOfTag, spawnChainLink, opDelegate } = delegateOps;



  // ---- 内部工具函数 ----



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



  // ===========================================================================
  // 6 个工具操作
  // ===========================================================================


  // ===========================================================================
  // 批 1 · 自主链（接续代建／认领豁免／时限降级／急停级联／链单上限／总闸）
  // 自主链拟案 v4 §3.3–§3.9（t-0200）。闭包内函数声明（hoisted）——可被上方 emit/
  // finishTerminal 在运行期调用。
  // ===========================================================================

  // —— B4 拆分注记：isChainLink/chainInflightOf/existingLinkOf/countFindings/assembleChainIntent/
  // validateDelegateChainArgs/validateCompleteChainArgs/ctxOfTask 已迁 bus/chain.ts（2026-11-28）；
  // spawnChainLink（深依赖 emit/finishTerminal）与 sidOfTag 已随步 4 迁 bus/ops-delegate.ts（2026-12-03；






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
