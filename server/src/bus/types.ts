// bus/types.ts — 运行时类型域（QX-03 线A② 拆分子项②，t-0484；方案卷 §六·QX-03②「bus.ts ≤800」）
//
// 拆分理由：bus.ts 主壳职责＝runtime 组装与公开类型；11 个 bus_ 工具的 Args/Result 接口＋
// Runtime/WorkspaceCtx 等 15 个 interface＋watchCoverageOf 判读函数约 470 行纯声明/纯判读，
// 与组装逻辑无耦合——出册后主壳归位「装配层」，行数达预算。
//
// 迁移纪律：**逐字搬迁，零逻辑变更**（2026-12-08 基线）。bus.ts 保持 re-export 以保 API
// （bus/ops-*.ts 的 `../bus.js` type import、tools.ts/http.ts/tests 的取用面全部零改动）。
// 本模块只依赖 store.js／seats.js（类型）——零闭包依赖、零运行时态。
import fs from "node:fs";
import path from "node:path";
import type {
  EventStream,
  GlobalSeq,
  HooksLog,
  LedgerStore,
  SnapshotStore,
  DutyEntry,
  DutyFile,
  EventKind,
  Principal,
  PrincipalsFile,
  ReviewTier,
  SupersededEntry,
  Task,
  TerminalStatus,
  Verdict,
  VerdictFinding,
  WorkspacesFile,
} from "../store.js";
import type { SeatsModel } from "../seats.js";
import type { WorkspaceResolutionResult } from "../workspace.js";
import type { TaskPublic } from "./util.js";

/**
 * 值守覆盖自报判读（t-0365 乙）：读 <home>/hook-state/active-ws.json（bus-watch 每轮自报现役 ws
 * 集合），判显式传入的 workspace_key 是否在值守圈内。弱证据宽容形态：文件缺/读不了/形状怪 →
 * unknown（不报警、不进健康面——值守器未换代或无 watch 进程都是合法部署态）。tmp 残留（rename
 * 中断）也归 unknown——半份文件不是证据。
 */
export function watchCoverageOf(
  home: string,
  wsKey: string,
): { status: "enrolled" | "uncovered" | "unknown"; reported_at?: string } {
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
  const ts =
    typeof (doc as Record<string, unknown>)["ts"] === "string"
      ? ((doc as Record<string, unknown>)["ts"] as string)
      : undefined;
  if (!Array.isArray(wsList)) return { status: "unknown" };
  const keys = wsList
    .filter((k): k is string => typeof k === "string")
    .map((k) => k.replace(/\\/g, "/").trim().replace(/\/+$/, "").toLowerCase());
  // 查询侧同归一（纵深：server 正路 normalizeWorkspaceRoot 已归一，但函数自身不信任调用方——
  // 2026-11-30 右相终检锚暴露尾斜杠/反斜杠直传边界）。
  const want = wsKey.replace(/\\/g, "/").trim().replace(/\/+$/, "").toLowerCase();
  return keys.includes(want)
    ? { status: "enrolled", ...(ts !== undefined ? { reported_at: ts } : {}) }
    : { status: "uncovered", ...(ts !== undefined ? { reported_at: ts } : {}) };
}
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
  /**
   * 任务表内容代次（QX-01⑤）：任务状态被 applyEventToTasks 改过一次就 +1。
   * bus_status 的 pending 计数缓存以此为失效键——比定时失效准（没变就永远命中）。
   * 可选：旧调用面不推进时缓存恒不命中，只是退回原全扫语义，不会算错。
   */
  tasksRev?: number;
}

export interface RuntimeOptions {
  home?: string; // 覆盖 ~/.agent-bus（测试注入）
  now?: () => number; // 可注入时钟（§7.2 确定性）
  scanIntervalMs?: number;
  /** 注入段参数（测试轮转/归档用；生产缺省 50k/2 段） */
  streamOpts?: { segmentSize?: number; activeSegments?: number };
  hooksOpts?: { maxBytes?: number; keep?: number };
  /** F-A11-1 崩溃注入点：终态事件 append 之后、台账 append 之前抛出 */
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
  /** SX-01 路径约束档位（config.path_guard_mode；默认 enforce）——warn＝观察期只告警不拒（回滚面） */
  pathGuardMode: "enforce" | "warn";
  /** SX-01 跨工作区显式 allowlist（config.path_guard_allow；默认空＝只认调用方工作区根） */
  pathGuardAllow: string[];
  /** RLY-01 durable outbox 总闸（config.wake_outbox_enabled；默认 true；false＝回尾窗模式，回滚面） */
  wakeOutboxEnabled: boolean;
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
  resolveFor(
    principal: Principal,
    workspaceRootParam?: string,
    clientCwd?: string,
  ): WorkspaceResolutionResult;
  opStatus(p: Principal, args: StatusArgs, info?: ClientInfoSelfReport): StatusResult;
  opDelegate(p: Principal, args: DelegateArgs, info?: ClientInfoSelfReport): DelegateResult;
  opClaim(p: Principal, args: ClaimArgs, info?: ClientInfoSelfReport): ClaimResult;
  opProgress(p: Principal, args: ProgressArgs, info?: ClientInfoSelfReport): ProgressResult;
  opComplete(p: Principal, args: CompleteArgs, info?: ClientInfoSelfReport): TerminalResult;
  opFail(p: Principal, args: FailArgs, info?: ClientInfoSelfReport): TerminalResult;
  opCancel(p: Principal, args: CancelArgs, info?: ClientInfoSelfReport): CancelResult;
  /** 列编制＋当值占用现状（只读；seats.json 读不到→「编制未知」不报错，三分判定）。
   *  传 workspace_root 只列该项目池；该区池未铸时列出五默认池席（首点即铸的预览，不落盘） */
  opSeats(p: Principal, args?: SeatsArgs): SeatsResult;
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
  /** SKILL 下发档位：默认 brief，显式 full 取完整条款；每 agent 每版本各一次。 */
  skill?: "brief" | "full";
  /** 解析层拟案 v2：客户端 cwd（shim 自动附带；server 只读作归属解析提示，非凭证） */
  client_cwd?: string;
}
export interface DelegateArgs {
  to: string;
  intent: string;
  /** 建单便捷预设；不改变状态机与 §8.7 判据。 */
  preset?: "simple" | "review" | "chain";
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
  /** 会话级定向 A·软警告版（拟案 v1，2026-12-09 御批「准 A」）：目标会话的 session_tag
   *  （人可读，duty/pool 主键）。**软语义**：他会话认领不拒、回执带 session_target_warning
   *  「确认代收继续，或放行另席会话认领」；payload/骨架回显＝错投面认领前可见。
   *  与 to=session_id 直达形（P-s3-c2 硬绑）分形并存；不传＝账级（向后兼容零破坏）。 */
  to_session?: string;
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
  /** 会话级定向 A（拟案 v1，2026-12-09 御批「准 A」）：定向给**当前会话**（as_tag 解析）的
   *  pending 单计数——count 级不泄 task_id（D7 暴露阶梯不破），仅非零时出字段（SK 体量纪律）。
   *  **bus_status 专属**。其他 tag／无 as_tag（宁缺毋错）＝无键。 */
  pending_for_session?: number;
  /** 我委派的在飞单中间态（#4·租约与中间态批 v2 §三；常政裁定「无变化不带字段」）。
   *  **bus_status 专属**（D7 预算——见 SkeletonDigest 注记）。判据＝(cursor, now] 区间有 task.*
   *  动静＋我委派＋曾被认领（lease_epoch>0）＋非终态；bootstrap（cursor 落后 watermark）退化为
   *  现状快照（列全量非终态委派单——御史 t-0133 R1，对齐 A12）。lease_expired 回 ready 无 owner
   *  ＝下游死了的可见信号。字段锁死三个（御 S1：勿塞长字段）。 */
  delegated_inflight?: {
    task_id: string;
    status: "claimed" | "working" | "blocked" | "ready";
    lease_owner?: string;
  }[];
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
  presence?: {
    agent_id: string;
    ide: string;
    last_seen_ms?: number;
    inflight: number;
    state: "busy" | "active" | "idle" | "unknown";
  }[];
  cursor: number;
}
export interface DelegateResult {
  ok: true;
  task_id: string;
  state_digest: SkeletonDigest;
  /** 派单面失位守卫（2026-12-04 常政批——t-0427 蓝屏全席离场钓出投单零在场校验；判据两级，
   * 同日按常政裁「10 分钟没接单来判断比较合适」改单侧；左相 t-0436 P1-1 修池席恒假——**检测
   * 双源 duty ∪ 池 occupancy**）：**detected（检测级）**：to 的 agent_id 在双源（当值表＋池
   * occupancy）零活跃条目＝桥探活挂印闭环（isConclusiveDeath("sessionNotFound")→自动挂印
   * superseded）的死实锤面；**bridge_stale（检测级·第三级，2026-12-04 常政旨「二类三类开工」）**：
   * 有活跃条目但可判条目（有 bridge_seen_at）**全部停跳超 bridgeStaleWindowMs**＝桥死→6h 超时
   * 自动挂印无人执行→duty 条目时间冻结、detected 抓不到「桥死了的离场」（12-04 晨实锚：全席
   * bridge_seen_at 停跳隔夜）；附停龄最长条目的 seat/tag/停跳时长；任一条目心跳新鲜或零可判
   * （旧条目无心跳）不判＝宁漏勿假；**idle_queue（单侧证据级）**：目标名下**无在飞在干活**（常政补裁
   * 「没接单的前提是没有正在处理任务」——有 claimed/working＝躺单只是排队）且其 workspace_roots
   * 范围内有超 onlineWindowMs 无人认领的躺单（「没接单」的直接事实——扫面按目标 roots 非全库，
   * 防跨工作区泄漏 task_id）。三级互斥单出（bridge_stale 优先于 idle_queue——停跳是更强的席状态
   * 证据）。**单照投不拒**（「提前派给将到场者」合法场景）；字段缺键（旧数据）不判＝宁缺毋错。 */
  target_offline_warning?: {
    agent_id: string;
    level: "detected" | "bridge_stale" | "idle_queue";
    reason: "no_active_duty" | "bridge_heartbeat_stale" | "unclaimed_backlog";
    oldest_task_id?: string;
    oldest_unclaimed_ms?: number;
    oldest_entry_seat?: string;
    oldest_entry_tag?: string;
    stale_for_ms?: number;
  };
}
export interface ClaimResult {
  ok: true;
  task_id: string;
  task: TaskPublic;
  artifacts: { n: number; kind: string; path: string }[];
  last_artifact: { n: number; kind: string; path: string } | null;
  state_digest: SkeletonDigest;
  /** 会话级定向 A·软警告（2026-12-09 御批「准 A」）：本单带 to_session 且认领会话 tag 与之
   *  不等时随回执提示（**claim 仍成立**——「确认代收继续，或放行另席会话认领」）；认领事件
   *  payload 落 session_target_mismatch:true 审计面。同会话/无 as_tag/账级单＝无此键。 */
  session_target_warning?: { target_session: string; claimer_session: string };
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

/** bus_seats 入参（12-12 P1）：传 workspace_root 只列该项目池；池未铸时列出五默认池席（首点即铸）。 */
export interface SeatsArgs {
  workspace_root?: string;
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
  seats: {
    seat: string;
    seal: string;
    duty: unknown;
    review: string;
    resident: boolean;
    agent_id?: string;
    occupancy: DutyEntry[];
  }[];
  /** 项目身份池占用矩阵（P-b，t-0043 (c) 案）：一次 listPools 全量带出，面板/审计消费 */
  pools: {
    workspace_key: string;
    seats: { seat: string; desc?: string }[];
    occupancy: {
      seat: string;
      agent_id: string;
      tag?: string;
      session_id?: string;
      claimed_at: string;
      acting?: boolean;
      bridge_seen_at?: string;
    }[];
  }[];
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
