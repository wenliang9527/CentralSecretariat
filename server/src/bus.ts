// bus.ts — 运行时组装层；11 个 bus_ 工具按域实现于 bus/ops-*.ts，类型域 bus/types.ts，错误码 bus/errors.ts
// （QX-03② t-0484 拆分后主壳 ≤800 行）。D7 双档 digest ＋ lease/epoch
// ⚠️ SDK factory 每请求执行、实例不持状态（§7.1-8）——HTTP 入口持有的 runtime 必须是 module scope 单例。
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import crypto, { createHash } from "node:crypto";
import {
  DEFAULTS,
  gcExternalPayloadsWithDigest,
  SCHEMA_VERSION,
  GlobalSeq,
  HooksLog,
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
  isArchiveName,
  type BusEvent,
  type BusLockContent,
  type EventKind,
  type PrincipalsFile,
  type Principal,
  type ChainInfo,
  type ChainVia,
  type Task,
  type TerminalStatus,
  type VerdictFinding,
  type WorkspacesFile,
} from "./store.js";
import { readJsonlStream } from "./store/base.js"; // QX-01 流式读（不经 store.ts 公开面：那面严格 67 名）
import { reconcileRevokeTx } from "./deploy.js"; // RLY-02：吊销事务日志启动对账（两阶段续删）
import { normalizeWorkspaceRoot, resolveWorkspace, type WorkspaceResolutionResult } from "./workspace.js";
import { wireSkeletonOps } from "./bus/ops-skeleton.js";
import { wireWorkspace } from "./bus/workspace.js";
import { wireLeaseGates } from "./bus/lease-gates.js";
import { wireOpsDuty } from "./bus/ops-duty.js";
import { wireOpsTask } from "./bus/ops-task.js";
import { wireOpsDelegate } from "./bus/ops-delegate.js";
import { wireMaintenance } from "./bus/maintenance.js";
import { wireEvents } from "./bus/events.js";
import { resolveBusHome } from "./home.js";

import { BusError } from "./bus/sensitive-gate.js";
import { existingLinkOf } from "./bus/chain.js";
import { isTerminal, stableJsonOf } from "./bus/util.js";
import { sidRecordConflictHint } from "./bus/duty.js";

// —— B 级拆分 B1（2026-11-28，拟案 v2 §1.4）：顶层纯件迁 bus/sensitive-gate.ts·bus/skill.ts·bus/util.ts ——
// 对外符号经 re-export 保持原 import 面零变化（tests/acceptance/helpers.ts:7、tools.ts:8、http.ts 取用面不动）；
// skill 正文路径随迁改 ../../templates（bus/ 子目录深一层）。
export { BusError, ERROR_CODES, type ErrorCode } from "./bus/errors.js";
export {
  SENSITIVE_PATTERNS_EN,
  SENSITIVE_PATTERNS_ZH,
  sensitiveGateHitOf,
  sensitiveHitOf,
} from "./bus/sensitive-gate.js";
import { resolvePayloadRef } from "./bus/path-guard.js";
import {
  reconcileOutbox,
  sweepOutboxTerminal,
  BACKFILL_WINDOW_MS,
  type LedgerFactOf,
} from "./bus/wake-outbox.js"; // RLY-01：持久投递面对账（t-0469 补终态对账）
// SX-01（Phase 2 线 A①）：路径安全边界模块。对外导出面（guard 四函数＋两判据）供
// bus/* 站点与 doctor 共用同一实现——「四处站点共用同一 guard」的机器可见证据。
export {
  normalizeAbsolutePath,
  resolveRealpathOrResolve,
  isWithinRoot,
  assertWithinRoot,
  assertFileExists,
  guardClientPath,
  payloadRefWithin,
  resolvePayloadRef,
} from "./bus/path-guard.js";
export { isTerminal, stableJsonOf, toForwardSlash, toPublicTask, type TaskPublic } from "./bus/util.js";
// —— QX-03②（t-0484）：类型域出册 bus/types.ts——re-export 保 API（bus/ops-* ../bus.js type import、
// tools.ts/http.ts/tests 取用面零变化）；watchCoverageOf 同批迁出。名单真源＝bus/types.ts 导出面。
import { watchCoverageOf, type Runtime, type RuntimeOptions, type WorkspaceCtx } from "./bus/types.js";
export * from "./bus/types.js";
// —— B3（2026-11-28）：闸面域软提醒族迁 bus/gates.ts（原闭包 private，仅内部 import 不 re-export；
// nudge* 原闭包 rt 引用改显式 rt2 首参，调用方传 rt 行为等价）

// ---------------------------------------------------------------------------
// createRuntime
// ---------------------------------------------------------------------------

export function createRuntime(opts: RuntimeOptions = {}): Runtime {
  const home = opts.home ?? resolveBusHome();
  const nowFn = opts.now ?? (() => Date.now());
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
        return {
          performed: false,
          lines: [`⚠ 迁移失败（${detail}）：duty.json 未写、on-duty.json 未改名——下轮重启补迁`],
          reason: "migrate-threw",
        };
      }
    })(),
    /** 本进程认知的 duty.json mtime（reload/护栏的比对基准，P-0 件 3） */
    dutyMtime: dutyMtimeOf(home),
    /** 本进程认知的 principals.json mtime（findPrincipal miss 重载的比对基准——bus init 常驻期补铸身份） */
    principalsMtime: principalsMtimeOf(home),
    /** crashAfterEvent 测试钩子（startCrashAtLedger 置位，emit 落事件后模拟崩） */
    crashAfterEvent: false,
  };
  for (const line of st.dutyMigration.lines) console.log(`[agent-bus] P-0 迁移：${line}`);
  // 配置严格校验（2026-11-25 外审判读-T3Code 六①修法 1/3 整批）：一次读取＋校验——写了但非法
  // 按安全向生效并报警，缺键零噪音；现役开关显进骨架档（config_flags），与修法 1 同批防「静默开」变「静默关」
  const cfgLoad = loadConfigChecked(home);
  // config_flags 形态（六①修法 3「一眼看见总线实际执行什么」）＋预算两全（acc-50⑭ DT≤2048）：
  // boot 段**仅 off 时显**（" boot=off"）——on 是默认语义，缺省不显＝默认态零增量（+14B 的段
  // 曾把三工作区 overlap 形态 DT 顶到 2061B 破线，CI 双 job 实锚；off 必显守「防静默关」本质，
  // on 的在场由 /bootstrap 端点可达性自证）。
  const bootSeg = cfgLoad.cfg.bootstrap_enabled === false ? " boot=off" : "";
  const configFlags = `auto_chain=${cfgLoad.cfg.auto_chain === false ? "off" : "on"} strict=${cfgLoad.cfg.strict_session === true ? "on" : "off"} resolve_ws=${cfgLoad.cfg.resolve_ws_auto === true ? "on" : "off"} as_tag=${cfgLoad.cfg.as_tag_infer !== false ? "on" : "off"}${bootSeg} port=${cfgLoad.cfg.port}`;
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
    chainToSidTimeoutMs: (() => {
      const v = cfgLoad.cfg.chain_to_sid_timeout_ms;
      return typeof v === "number" && Number.isFinite(v) && v > 0 ? v : DEFAULTS.chainToSidTimeoutMs;
    })(),
    chainNudgeTimeoutMs: (() => {
      const v = cfgLoad.cfg.chain_nudge_timeout_ms;
      return typeof v === "number" && Number.isFinite(v) && v > 0 ? v : DEFAULTS.chainNudgeTimeoutMs;
    })(),
    chainNudgeIntervalMs: (() => {
      const v = cfgLoad.cfg.chain_nudge_interval_ms;
      return typeof v === "number" && Number.isFinite(v) && v > 0 ? v : DEFAULTS.chainNudgeIntervalMs;
    })(),
    directedNudgeTimeoutMs: (() => {
      const v = cfgLoad.cfg.directed_nudge_timeout_ms;
      return typeof v === "number" && Number.isFinite(v) && v > 0 ? v : DEFAULTS.directedNudgeTimeoutMs;
    })(),
    // SX-01：非法值已由 loadConfigChecked 删键（按安全向 enforce），此处只取合法值
    pathGuardMode: cfgLoad.cfg.path_guard_mode === "warn" ? "warn" : "enforce",
    pathGuardAllow: Array.isArray(cfgLoad.cfg.path_guard_allow) ? cfgLoad.cfg.path_guard_allow.slice() : [],
    // RLY-01：outbox 总闸默认开（缺省 undefined＝在位）；显式 false 才回尾窗模式
    wakeOutboxEnabled: cfgLoad.cfg.wake_outbox_enabled !== false,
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
        const issued = [
          ...fresh.issued,
          ...rt.principals.issued.filter((i) => !freshIssuedKeys.has(`${i.ide}:${i.name}`)),
        ];
        rt.principals = {
          ...rt.principals,
          schema_version: fresh.schema_version,
          principals: merged,
          issued,
        };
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
      return resolveWorkspace(param, principal.workspace_roots, displayByKey, {
        clientCwd,
        resolveWsAuto: rt.resolveWsAuto,
      });
    },
    opStatus: (p, a, i) => opStatus(rt, p, a, i),
    opDelegate: (p, a, i) => opDelegate(rt, p, a, i),
    opClaim: (p, a, i) => opClaim(rt, p, a, i),
    opProgress: (p, a, i) => opProgress(rt, p, a, i),
    opComplete: (p, a, i) => opComplete(rt, p, a, i),
    opFail: (p, a, i) => opFail(rt, p, a, i),
    opCancel: (p, a, i) => opCancel(rt, p, a, i),
    opSeats: (p, a) => opSeats(rt, p, a),
    opLeaseTable: (p, a) => opLeaseTable(rt, p, a),
    // opCheckin 适配层统一 wrap（P2-1 跨文件 sid 一致性软警告，2026-11-28）：全局席/池席两路径
    // 的全部 return 都从这里出去，单点 wrap 免逐分支补丁。自报了 session_id 才对比（无新信息
    // 不比）；对侧无记录＝无矛盾不警告；冲突拼进 warning（不拒单——软警告哲学）。
    opCheckin: (p, a) => {
      const res = opCheckin(rt, p, a);
      if (!res.ok) return res;
      const incoming =
        typeof a.session_id === "string" && a.session_id.trim() !== "" ? a.session_id.trim() : undefined;
      if (incoming === undefined) return res;
      // t-0341（MiMo exec P1-1 写入侧治本）：session_id 形状软警告——非标准形态（sess_/session[-_] 前缀）
      // 提示「非标准会话 id 形态，路由面可能失效」，不硬拒（现网多宿主 sid 形态多样防误伤；执行侧白名单
      // MIMO_SID_RE 已拦注入字符，两道分工＝写入侧警、执行侧拦）。同 war n 通道拼进 warning。
      if (!/^(sess_|ses_|session[-_])/.test(incoming)) {
        // ses_ 分支：MiMo gateway contact_id 同体系 sid（t-0342 P2-1 口径对齐——否则现网唯一可投的 mimo sid 反被警告）
        const shapeWarn = `session_id 非标准会话 id 形态（须 sess_/ses_/session- 前缀起）——路由面可能失效，值守器 exec 侧白名单会拒投（got=${incoming.slice(0, 16)}…）`;
        const wsKey =
          typeof a.workspace === "string" && a.workspace.trim() !== ""
            ? normalizeWorkspaceRoot(a.workspace).key
            : undefined;
        const hint = sidRecordConflictHint(rt, p.agent_id, wsKey);
        const parts = [shapeWarn, ...(hint !== undefined ? [hint] : [])];
        return {
          ...res,
          warning: res.warning !== undefined ? `${res.warning}；${parts.join("；")}` : parts.join("；"),
        };
      }
      const wsKey =
        typeof a.workspace === "string" && a.workspace.trim() !== ""
          ? normalizeWorkspaceRoot(a.workspace).key
          : undefined;
      const hint = sidRecordConflictHint(rt, p.agent_id, wsKey);
      if (hint === undefined) return res;
      return { ...res, warning: res.warning !== undefined ? `${res.warning}；${hint}` : hint };
    },
    opCheckout: (p, a) => opCheckout(rt, p, a),
    skFor: (p, keys) => buildSK(p, keys),
    watermark: () => computeGlobalWatermark(),
    join: (p, param) => resolveAndObserve(p, param),
    quiesce: (timeoutMs) =>
      Promise.all([...rt.ws.values()].map((w) => w.stream.quiesce(timeoutMs))).then(() => undefined),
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
  const { displayRootOf, registerWorkspace, observe, systemPrincipal, resolveAndObserve } = workspaceOps;
  gatesOps = wireLeaseGates({ rt });
  const { findTaskFor, checkLeaseForWrite, checkLeaseOwnerEpoch, checkLeaseSession } = gatesOps;

  skeletonOps = wireSkeletonOps({ rt, nowFn, sha256Local, resolveAndObserve, watchCoverageOf });
  const { opStatus, buildSK, computeGlobalWatermark } = skeletonOps;
  // ---- 当值/池面五 op（拆分步 3/5：bus/ops-duty.ts——deps 收 skeletonOps.buildSK，wire 序在后）----
  const dutyOps = wireOpsDuty({ rt, nowFn, ix, resolveAndObserve, buildSK });
  const { inferAsTagIfSingle, opSeats, opLeaseTable, opCheckin, opCheckout } = dutyOps;
  // ---- 事件热路径三件（拆分步 5/5：bus/events.ts）——wire 在 duty 后、task/delegate 前：
  // finishTerminal→spawnChainLink 真双向经转发箭头解（细案 §三 v2「延迟 getter/回填」形态——
  // 箭头体运行期引用 delegateOps 解构 const，TS 延迟求值不报）----
  const eventsOps = wireEvents({
    rt,
    nowFn,
    st,
    spawnChainLink: (
      ctx: WorkspaceCtx,
      source: Task,
      next: { kind: "review" | "rework"; intent?: string; findings?: VerdictFinding[] },
      agent: Principal,
      sessionTag?: string,
    ) => spawnChainLink(ctx, source, next, agent, sessionTag),
  });
  const { emit, finishTerminal, applyEventToTasks } = eventsOps;
  // ---- 生命周期五 op＋定向派单/自主链（拆分步 4/5：bus/ops-task.ts＋bus/ops-delegate.ts）----
  // 装配序：duty 之后（inferAsTagIfSingle 从 dutyOps 解构）；emit/finishTerminal 传闭包 hoisted
  // 函数引用（步 5 events 迁出前留守 bus.ts，finishTerminal→spawnChainLink 双向经此解）。
  const taskOps = wireOpsTask({
    rt,
    nowFn,
    ix,
    resolveAndObserve,
    buildSK,
    findTaskFor,
    checkLeaseForWrite,
    checkLeaseOwnerEpoch,
    checkLeaseSession,
    inferAsTagIfSingle,
  });
  const { opClaim, opProgress, opComplete, opFail, opCancel } = taskOps;
  const delegateOps = wireOpsDelegate({
    rt,
    nowFn,
    ix,
    resolveAndObserve,
    buildSK,
    emit,
    inferAsTagIfSingle,
  });
  const { spawnChainLink, opDelegate } = delegateOps;
  // ---- scan 四块值守子逻辑（拆分步 7：bus/maintenance.ts）——wire 在 events 后（直收 emit/
  // finishTerminal 实体引用，无 ix() 舱口需求——装配序约束只在 ops-task）＋ workspaceOps 的
  // systemPrincipal。命令函数（有副作用），返回值只表达控制流；应用顺序在 scan 主循环。----
  const maintenanceOps = wireMaintenance({ rt, nowFn, emit, finishTerminal, systemPrincipal });

  // ---- 内部工具函数（现存：wsList/sha256Local/ix；其余已迁 bus/ 各件）----

  // 把闭包函数挂到 rt 内部命名空间

  rtIx.__internals = {
    registerWorkspace,
    observe,
    emit,
    finishTerminal,
    spawnChainLink,
    displayRootOf,
    scan,
  };

  function load(): void {
    fs.mkdirSync(home, { recursive: true });
    // RLY-02 吊销事务对账：先于 principals 载入收口（半吊销态在认证面消费前续删完毕）
    const revokeTxResult = reconcileRevokeTx(home, new Date().toISOString());
    for (const agentId of revokeTxResult.done)
      rt.reconcileWarnings.push(
        `吊销事务续删完成：agent_id=${agentId}（崩溃窗口：三面删除中途死，已按 revoke-tx 日志幂等收口）`,
      );
    for (const w of revokeTxResult.warnings) rt.reconcileWarnings.push(`吊销事务对账：${w}`);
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
    const bootSeg = cl.cfg.bootstrap_enabled === false ? " boot=off" : ""; // boot 段仅 off 显（同 :572 注——默认态零增量守 acc-50⑭ 预算）
    rt.configFlags = `auto_chain=${cl.cfg.auto_chain === false ? "off" : "on"} strict=${cl.cfg.strict_session === true ? "on" : "off"} resolve_ws=${cl.cfg.resolve_ws_auto === true ? "on" : "off"} as_tag=${cl.cfg.as_tag_infer !== false ? "on" : "off"}${bootSeg} port=${cl.cfg.port}`;
    {
      const v = cl.cfg.chain_to_sid_timeout_ms;
      rt.chainToSidTimeoutMs =
        typeof v === "number" && Number.isFinite(v) && v > 0 ? v : DEFAULTS.chainToSidTimeoutMs;
    }
    {
      const v = cl.cfg.chain_nudge_timeout_ms;
      rt.chainNudgeTimeoutMs =
        typeof v === "number" && Number.isFinite(v) && v > 0 ? v : DEFAULTS.chainNudgeTimeoutMs;
    }
    {
      const v = cl.cfg.chain_nudge_interval_ms;
      rt.chainNudgeIntervalMs =
        typeof v === "number" && Number.isFinite(v) && v > 0 ? v : DEFAULTS.chainNudgeIntervalMs;
    }
    {
      const v = cl.cfg.directed_nudge_timeout_ms;
      rt.directedNudgeTimeoutMs =
        typeof v === "number" && Number.isFinite(v) && v > 0 ? v : DEFAULTS.directedNudgeTimeoutMs;
    }
    rt.pathGuardMode = cl.cfg.path_guard_mode === "warn" ? "warn" : "enforce";
    rt.pathGuardAllow = Array.isArray(cl.cfg.path_guard_allow) ? cl.cfg.path_guard_allow.slice() : [];
    rt.wakeOutboxEnabled = cl.cfg.wake_outbox_enabled !== false;
    rt.seq = new GlobalSeq(path.join(home, "seq.json"));
    rt.hooks = new HooksLog(home, opts.hooksOpts);
    const seen = new Set<string>();
    const maxSeqSeen = { v: rt.seq.current };
    const maxTaskNumSeen = { v: 0 }; // 任务号抬底素材（恢复期同口径，t-0169 双号撞车自愈）
    // S2/B6：外来代写入检测（R-A7）——只报不改。
    //
    // 依据（2026-11-16 首测 cursor-4562 批；2026-12-09 晚左相检单全量勘正）：外名册身份行的
    // **主流成因＝自测脚本「隔离 home ＋ 真仓 workspace」的注入**（冒烟/验收把真仓根当
    // workspace_root，隔离 home 的身份落到真仓台账＝不在本 home 名册；当日 seq=1 指纹 44/44
    // 全对上 ghost 身份——行数/身份数为当日读数随台账漂移，检测判据只认名册比对不依赖
    // 具体数值，t-0502 P2-B），「另一个 AGENT_BUS_HOME 常驻实例并发写」只是可能性之一
    // （bus.lock per-home，副家写入拦不住）。危害分两事：event_id 撞车会折叠重放历史段
    // （dup_event_ids，A10 治本前历史行 e1×5/e1133×2）；ghost 本身是外名册身份行（与 dup
    // 成因不同，展示层须分开讲）。
    //
    // 立场：只统计并写 reconcileWarnings，**不删行、不改台账**（append-only 是铁律），
    // 也不阻断写入（别的实例直接写盘，本实例拦不住）。
    const rosterIds = new Set(
      rt.principals.issued
        .map((i) => i.agent_id)
        .filter((x): x is string => typeof x === "string" && x !== ""),
    );
    // task.created 行解析（抬底素材＋差集告警共用）：行级 substring 预筛后才 parse，控制成本；
    // R-A7 名册过滤（外来代写入不计入）口径两处一致。
    // QX-01 子项①：改**流式逐行**——旧版先 readFileSync 整段成串、再 split 成行数组，
    // 10 万行台账下"整串+行数组"两份全量副本同时驻留。这里直接挂在 readJsonlStream 的
    // onRow 上，内存只留当前行。判据（roster 过滤 + 坏行容忍）与旧版逐字一致。
    const collectCreatedIdsFromRow = (
      parsed: { kind?: string; task_id?: string; agent_id?: string },
      into: Set<string>,
    ): void => {
      if (
        parsed.kind === "task.created" &&
        parsed.task_id &&
        typeof parsed.agent_id === "string" &&
        rosterIds.has(parsed.agent_id)
      ) {
        into.add(parsed.task_id);
      }
    };
    for (const w of rt.workspaces.workspaces) {
      const ctx = registerWorkspace(w.key, w.root);
      for (const warning of ctx.stream.recoveryWarnings) rt.reconcileWarnings.push(`[${w.key}] ${warning}`);
      // HX-04 崩点三（t-0483）：把快照覆盖水位交给重放面定界——水位之后的已索引封段必须补读，
      // 否则「封段已索引故不重放 + 快照比封段旧」两头落空，任务态静默丢（实测一次 49 条）。
      // 外来代统计的工具（QX-01）：这统计**必须看盘上原始行**（replay 会按 event_id 去重，
      // 正是 R-A7 的病灶——重放把污染行折叠掉了，事后看 events 已是「干净」的，永远统计不出重复）。
      // 故把回调挂进 replay 的流式读取，**同一趟**捎带做幽灵/重复统计与 createdIds 收集，
      // 不再为它另起一趟整段读（10 万事件实测省 ~72ms，读的是刚读过的同一批字节）。
      // 回调只看**当前段**（原实现口径就是 events.jsonl），故按行所属文件过滤。
      const createdIds = new Set<string>();
      const ghosts = new Set<string>();
      let dupEventIds = 0;
      const rawIds = new Set<string>();
      const { recovered, truncatedTail, gapSegments } = ctx.stream.replay(
        seen,
        ctx.snapshot.coveredSeq,
        (ev, isCurrent) => {
          if (!isCurrent) return;
          if (rawIds.has(ev.event_id)) dupEventIds += 1;
          else rawIds.add(ev.event_id);
          const aid = ev.agent_id;
          if (typeof aid === "string" && aid !== "" && aid !== "system" && !rosterIds.has(aid))
            ghosts.add(aid);
          collectCreatedIdsFromRow(ev, createdIds);
        },
      );
      if (truncatedTail) rt.reconcileWarnings.push(`[${w.key}] events.jsonl 末尾截断行已容忍`);
      if (gapSegments.length > 0) {
        // 可观测：这条窗口被补上时必须留痕——不然「修好了」和「本来就没坏」看起来一样。
        rt.reconcileWarnings.push(
          `[${w.key}] 快照覆盖水位 ${ctx.snapshot.coveredSeq} 之后的已索引封段已补入重放面：${gapSegments.join("、")}（HX-04 崩点三窗口，t-0483）`,
        );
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
      // QX-01：**懒采基线**（此前是重放前全表 stableJsonOf 一遍 + 重放后全表再一遍，10 万事件
      // 实测 129ms＋156ms＝285ms，只为拼一句「修正 N 条」的诊断告警）。
      // 等价性论证（不是「差不多」）：applyEventToTasks 只写 ev.task_id 指向的那一条（created
      // 另加一条），从不改别的行——所以未被任何事件触及的任务，其 stableJson 前后**逐字节相同**，
      // 永远进不了 rebuiltUpdatedIds。因此「全表比对」＝「只比对被触及过的行」，是个集合等式。
      // 采集时机仍严格在重放前（snapBefore 在 apply 前一刻调），故中间态依旧不会虚报。
      const beforeJson = new Map<string, string>();
      const touchedIds = new Set<string>();
      const snapBefore = (id: string | undefined): void => {
        if (id === undefined || touchedIds.has(id)) return;
        touchedIds.add(id);
        const t = ctx.tasks.get(id);
        if (t !== undefined) beforeJson.set(id, stableJsonOf(t)); // 全新任务无基线＝不进「状态修正」计数（另由 rebuiltFromEvents 计）
      };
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
          } catch {
            /* 坏行跳过 */
          }
        }
      } catch {
        /* 无摘要文件＝首版直删时代旧伤，走拒建口 */
      }
      // QX-01②：**只跳过「应用」这一步，不裁 recovered 本身**。
      //
      // 【踩过的坑，值得写下来】第一版我给 EventStream.replay 加了 applyFromSeq，直接把水位之前的
      // 事件从 recovered 里剔掉。tx-01a 15/15 全绿，全套却红了 6 个——全是崩溃窗口自愈用例：
      // 验收 13②/acc-44⑲/acc-50⑬/acc-50⑬b/acc-53③/F-A11-1。根因是 recovered 有**多个消费者**：
      //   ① 任务态 apply（本循环）——快照 covered_seq 保证「效果已在 tasks 里」，可以跳；
      //   ② 台账补账 ctx.ledger.reconcile(terminalEvents)（下方）——台账**不在快照里**，必须看全窗；
      //   ③ 链单补建（下方 chain_next 扫描）——同样不在快照里，必须看全窗。
      // 一句话：covered_seq 是**任务态**的水位，不是「一切副作用」的水位。共享出口上裁一刀，
      // 就把别人的活也裁了。故正确做法是在**消费者侧**各自判水位，而不是在产出侧裁。
      // 判据：seq ≤ coveredSeq 的事件，其任务态效果已落在快照里（applyEventToTasks 整条重建会把
      // 更新的 claimed/completed 打回 ready——重放它们不是保守而是错，t-0483 已论证）。
      // QX-01：不复制不重排——EventStream.replay 已在返回前按 seq 升序排定（items.sort 之后才
      // push 进 recovered），故此处的 [...recovered].sort() 是整表浅拷贝 + 二次排序（10 万事件
      // 下 2.5 万个元素白复制一遍）。顺序判据由产出侧保证，消费者直接按序读。
      for (const ev of recovered) {
        if (ev.payload === undefined && typeof ev.payload_ref === "string" && ev.payload_ref !== "") {
          // 读侧归一走 store.payloadRefToPath（写入侧已统一正斜杠，但**存量台账仍是反斜杠**——
          // 旧引用必须仍可解析，故归一保留在此：与写侧共用「归一」逻辑，不共用「产出」逻辑）。
          // SX-01⑤：读侧 payload_ref 一律约束在 <ws>/.agent-bus/ 内——与插件 scan.js 的 prefix
          // 判据收敛成同一实现（path-guard.payloadRefWithin，矢量表 acc-72⑤ 双向对账）。
          // 界外＝台账被篡改／R-A7 幽灵行的证据面：**不 throw**（拒读＋落告警，不崩总线），
          // 走下方既有的「读不到」分支（固化摘要降级 → 拒建＋聚合告警）。
          const refPath = resolvePayloadRef(path.join(w.root, ".agent-bus"), ev.payload_ref);
          try {
            // 界外引用（refPath=undefined）显式走 catch——不静默读、不当空对象
            if (refPath === undefined) throw new Error("payload_ref 越出 <ws>/.agent-bus/ 边界，拒读");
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
        // QX-01②：水位之前的事件**跳过「应用」这一步**（任务态效果已落在快照里），但仍走上方
        // 载荷水合——水合是**诊断面**（水合失败要落告警，acc-53③ 的语义边界就在这），
        // 不是任务态应用面。裁在应用侧而非循环入口，正是为了不把诊断一并裁掉（第一版裁在
        // 循环顶，水合告警随之消失，acc-53③ 当场红——详见上方多消费者注记）。
        if (ev.seq <= ctx.snapshot.coveredSeq) continue;
        if (ev.kind.startsWith("task.")) {
          // L1 检单 P0 治本：水合失败的 task.created **拒建**（空意图任务是最坏方向的静默错建，
          // t-0054 §五.1——delegatee 会成空串；拒建＋聚合告警胜于静默错建）。非 created 行照常
          // apply（无 task 可 apply 自然跳过，计数语义不变）。
          if (ev.kind === "task.created" && failedHydrationSeqs.has(String(ev.seq))) continue;
          const had = ctx.tasks.has(ev.task_id!);
          snapBefore(ev.task_id);
          applyEventToTasks(ctx, ev);
          if (!had && ctx.tasks.has(ev.task_id!)) rebuiltFromEvents += 1;
        }
      }
      const rebuiltUpdatedIds = new Set<string>();
      for (const [id, b] of beforeJson) {
        const t = ctx.tasks.get(id);
        if (t !== undefined && b !== stableJsonOf(t)) rebuiltUpdatedIds.add(id);
      }
      if (rebuiltFromEvents > 0) {
        rt.reconcileWarnings.push(
          `[${w.key}] 快照 ${beforeRebuild} 条／事件重建补全 ${rebuiltFromEvents} 条任务态（硬杀窗口丢失，已按事件流重建——P0 缺陷 t-0051 修复，不静默）`,
        );
      }
      if (rebuiltUpdatedIds.size > 0) {
        // 状态推进型修正（快照陈旧但条目在）：结果正确但事后无法从 bus_status 看出「重启修正过多少条」
        // 的可观测性缺口（t-0054 §五.2）
        rt.reconcileWarnings.push(
          `[${w.key}] 快照状态陈旧，事件流修正 ${rebuiltUpdatedIds.size} 条任务态（仅状态推进，条目已在）`,
        );
      }
      if (hydrationFailures > 0) {
        if (hydrationFailures > 0) {
          rt.reconcileWarnings.push(
            `[${w.key}] 外置载荷水合失败 ×${hydrationFailures}（最早 seq=${firstHydrationFailSeq ?? "?"}；水合失败的 task.created 已拒建不静默错建——外置载荷七日固化摘要后 GC：建单有摘要可降级恢复，完成/进度删时不留摘要〔外审判读卷六③〕）`,
          );
        }
      }
      // 差集告警（t-0054 §三）：全流 task.created 去重集合 − 重建后任务集合 ≠ ∅ → 列缺失 task_id
      // （t-0049 当初的手工差集算法机械化；防「快照损坏→任务静默消失」无告警。当前段＋已封段＋归档段
      // 均在扫描口径内——归档纳入随 t-0175 P3 批）。行级 substring 预筛后才 parse，控制成本。
      // **排除 R-A7 幽灵**（t-0057 §五）：agent_id 不在本 home 名册的外来写入已有专门告警，
      // 不进差集——否则病因指错（「疑似快照损坏」实为别的实例写盘），运维排查方向全错。
      let maxRawSeq = 0; // A10 治本②（t-0173 考据 4.2）：封段/归档行携带的 seq 高水位——advanceTo 素材扩段（回退固化的结构性成因收口）
      const busDirAbs = path.join(w.root, ".agent-bus");
      const segFiles = fs
        .readdirSync(busDirAbs)
        .filter((n) => /^events(-\d+)?\.jsonl$/.test(n))
        .map((n) => path.join(busDirAbs, n));
      // QX-01：**正常路径免全扫**。这段扫描的唯一产物是 createdIds，而 createdIds 只被用于
      // 一件事——拼「缺 N 条任务」的差集告警（下方 missingTasks）。段索引已带 created_count
      // （子项③，封段/追加时算），故可先用元数据判「有没有可能缺」：
      //   · 全部段 created_count 之和 ≤ 任务表条数 → 不可能有缺（集合差为空），整趟扫描跳过；
      //   · 否则（真出现缺口 / 元数据缺失）才全扫点名——那是异常路径，多花百来毫秒值得。
      // 判据不是「大概齐」：差集为空 ⇐ #{created} ≤ #tasks（去重后 createdIds ⊆ tasks 的必要条件），
      // 元数据之和是 createdIds 的上界（含未去重与名册外），故上界 ≤ 任务数 ⇒ 差集必为空。
      const segMetas = ctx.stream.segmentsInfo();
      const createdUpperBound = segMetas.reduce(
        (n, m) => n + (typeof m.created_count === "number" ? m.created_count : Number.POSITIVE_INFINITY),
        0,
      );
      const needFullScan = !(createdUpperBound <= ctx.tasks.size);
      if (needFullScan) {
        for (const seg of segFiles) {
          // 流式：只是要 task.created 的 id 集合，不需要把整段读成一串。
          // 行级预筛：归档那一趟早就这么做了（下方 `line.includes('"task.created"')`），
          // 活跃段这趟却对**每一行**都 JSON.parse——同一批字节两套判据。
          if (!fs.existsSync(seg)) continue;
          // 当前段已由 replay 那趟逐行扫过（同一批字节，createdIds 也在那里收集），跳过。
          if (path.basename(seg) === "events.jsonl") continue;
          readJsonlStream<{ kind?: string; task_id?: string; agent_id?: string; seq?: number }>(seg, {
            preFilter: '"task.created"',
            onRow: (row) => {
              collectCreatedIdsFromRow(row, createdIds);
            },
          });
        }
      }
      // seq 高水位改用**段索引元数据**（同一趟扫描的第二份产出，QX-01③ 已算好落盘）：
      // reconcileSegments 在构造期已把索引与磁盘逐段核对过（补录未索引封段/归档、纠正错位指针），
      // 故此处的 max_seq 是盘上权威值的缓存，不是过期提示。用它可以省掉上面那趟 10 万行逐行读 seq。
      for (const sm of ctx.stream.segmentsInfo()) {
        if (typeof sm.max_seq === "number" && sm.max_seq > maxRawSeq) maxRawSeq = sm.max_seq;
      }
      // 归档段进抬底素材（L1 t-0175 P3 配套）：「快照丢失＋高号行已归档」双边界下活跃段封顶＝
      // 重发归档号（检单 §五端到端打出 t-0004 重发——t-0169 同型）。归档段内容不可变，
      // gunzipSync 一次性成本有界；名册过滤口径与活跃段一致。
      let archiveFiles: string[] = [];
      try {
        archiveFiles = fs.readdirSync(path.join(busDirAbs, "archive")).filter((n) => isArchiveName(n));
      } catch {
        /* 无归档目录＝首启常态 */
      }
      for (const n of archiveFiles) {
        let raw = "";
        try {
          // 归档段必须整段解压（gzip 不支持随机行访问）——但解压后的字符串解析完即可回收，
          // 与原实现同量级；这里保留原形态并在下方逐行解析。
          raw = zlib.gunzipSync(fs.readFileSync(path.join(busDirAbs, "archive", n))).toString("utf8");
        } catch {
          continue; // 归档读不到（竞态/权限）不阻断启动
        }
        for (const line of raw.split("\n")) {
          if (line === "" || !line.includes('"task.created"')) {
            const m0 = /"seq":(\d+)/.exec(line);
            if (m0) {
              const v0 = Number(m0[1]);
              if (v0 > maxRawSeq) maxRawSeq = v0;
            }
            continue;
          }
          try {
            const parsed = JSON.parse(line) as {
              kind?: string;
              task_id?: string;
              agent_id?: string;
              seq?: number;
            };
            collectCreatedIdsFromRow(parsed, createdIds);
            if (typeof parsed.seq === "number" && parsed.seq > maxRawSeq) maxRawSeq = parsed.seq;
          } catch {
            /* 坏行容忍 */
          }
        }
      }
      const missingTasks = [...createdIds].filter((id) => !ctx.tasks.has(id));
      if (missingTasks.length > 0) {
        rt.reconcileWarnings.push(
          `[${w.key}] 事件流有 ${createdIds.size} 条 task.created、重建后缺 ${missingTasks.length} 条不在任务表（疑似快照损坏）：${missingTasks.join("、")}`,
        );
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
      // 之间时（崩溃窗口），重启重放只有终态行没有接续单，链会静默断。判据＝终态 payload 里的
      // chain_next（opComplete 落的声明），幂等键 existingLinkOf（chain_via.from）保证只建一张。
      {
        let rebuiltLinks = 0;
        for (const ev of recovered) {
          if (!ev.kind.startsWith("task.")) continue;
          if (!["task.completed", "task.failed", "task.cancelled", "task.expired"].includes(ev.kind))
            continue;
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
            const built = spawnChainLink(
              ctx,
              src,
              {
                kind: nxRec.kind,
                ...(nxRec.intent !== undefined ? { intent: nxRec.intent } : {}),
                ...(Array.isArray(findings)
                  ? { findings: findings as { level: "P0" | "P1" | "P2"; text: string; ref?: string }[] }
                  : {}),
              },
              systemPrincipal(),
            );
            // t-0327 左相 P2-3：闸 return null（不建，orca A 语义）不计数——无条件自增＝DT 报
            // 「补建已自愈」而链实际仍断（同一次重启出现自相矛盾两行）。被拦的留痕由链单闸警告行承担。
            if (built !== null) rebuiltLinks += 1;
          } catch (e) {
            const msg = e instanceof Error ? e.message : String(e);
            rt.reconcileWarnings.push(`[${w.key}] 链单补建失败（源单 ${src.task_id}）：${msg}`);
          }
        }
        if (rebuiltLinks > 0)
          rt.reconcileWarnings.push(
            `[${w.key}] 链单补建 ${rebuiltLinks} 张（崩溃窗口：终态行在、接续单未建，已按 chain_next 自愈）`,
          );
      }
      // 重建后从活跃段补台账（F-A11-1 自愈）
      const terminalEvents = recovered.filter(
        (e) =>
          e.kind.startsWith("task.completed") ||
          e.kind.startsWith("task.failed") ||
          e.kind.startsWith("task.cancelled") ||
          e.kind.startsWith("task.expired"),
      );
      const rec = ctx.ledger.reconcile(terminalEvents, (tid) => ctx.tasks.get(tid));
      if (rec.inserted > 0) {
        rt.reconcileWarnings.push(
          `[${w.key}] 台账缺 ${rec.inserted} 行（崩溃窗口），已按活跃段终态事件补插自愈`,
        );
      }
      ctx.snapshot.maybeWrite([...ctx.tasks.values()], nowFn(), true);
    }
    // ── RLY-01 启动对账（方案卷 §五·RLY-01 步骤 3）：把 outbox 态修到与台账一致 ──────────────
    // 位置纪律：必须在 replay 重建完 ctx.tasks 之后（台账事实已就绪）、bus.started 事件之前
    // （对账结果随启动期告警首报，属重建诊断而非运行期告警）。**不回滚已落事件**：只改 outbox 态。
    if (rt.wakeOutboxEnabled) {
      for (const ctx of rt.ws.values()) {
        // 台账事实源＝ctx.tasks（replay 已重建）+ 事件流 task.created 的 payload.to（任务表里的
        // delegatee 是判据正源，这里只用它；事件流那趟只补 created_seq 审计值）。
        // QX-01：createdSeq 只对**活单**有意义——终态单在下方 dispositionOf 里走 ack_terminal
        // 分支（只读 fact.status，不看 createdSeq），故不必为全表建映射。旧版遍历
        // ctx.stream.events（10 万行）建 Map、覆盖全部 12500 单，其中 12000+ 是终态、白建。
        // 这里只保留「仍需投递判据」的活单候选，语义等价、量级降到个位。
        const createdSeqOf = new Map<string, number>();
        for (const t of ctx.tasks.values()) {
          if (["completed", "failed", "cancelled", "expired"].includes(t.status)) continue;
          createdSeqOf.set(t.task_id, 0); // 活单兜底下界；下面若能拿到真值再覆盖
        }
        for (const ev of ctx.stream.events) {
          if (ev.kind !== "task.created") continue;
          if (typeof ev.task_id !== "string") continue;
          if (!createdSeqOf.has(ev.task_id)) continue; // 终态单不建（见上）
          createdSeqOf.set(ev.task_id, Number.isFinite(ev.seq) ? ev.seq : 0);
        }
        const ledgerFacts = new Map<string, LedgerFactOf>();
        for (const t of ctx.tasks.values()) {
          const createdMs = Date.parse(t.created_at);
          ledgerFacts.set(t.task_id, {
            status: t.status,
            targetAgent: t.delegatee,
            createdSeq: createdSeqOf.get(t.task_id) ?? 0,
            createdMs: Number.isFinite(createdMs) ? createdMs : NaN,
          });
        }
        const rec = reconcileOutbox(ctx.root, ctx.key, ledgerFacts, rt.isoNow(), nowFn());
        if (rec.rebuilt.length > 0)
          rt.reconcileWarnings.push(
            `[${ctx.key}] outbox 对账补建 ${rec.rebuilt.length} 条投递（崩溃窗口：事件已落、投递意图缺失/未升，已重建为 pending）`,
          );
        if (rec.dropped.length > 0)
          rt.reconcileWarnings.push(
            `[${ctx.key}] outbox 对账丢弃 ${rec.dropped.length} 条幽灵投递（prepared 无对应 task.created——崩在两步之间，单不存在）`,
          );
        // t-0469 实弹 P1 修：终态对账。此前无此面，启动对账把 11 月全史终态单回填成 pending。
        if (rec.ackedTerminal.length > 0)
          rt.reconcileWarnings.push(
            `[${ctx.key}] outbox 对账结清 ${rec.ackedTerminal.length} 条终态单投递（已 completed/failed/cancelled/expired——投了是僵尸唤醒，t-0469 实锚）`,
          );
        if (rec.skippedStale.length > 0)
          rt.reconcileWarnings.push(
            `[${ctx.key}] outbox 对账跳过 ${rec.skippedStale.length} 条越窗活单（created 早于回填窗 ${Math.round(BACKFILL_WINDOW_MS / 3600_000)}h——归池/催办面，启动时不复活投递）`,
          );
        for (const p of rec.problems) rt.reconcileWarnings.push(`[${ctx.key}] outbox：${p}`);
      }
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
        // —— scan 四块值守子逻辑已抽 bus/maintenance.ts（拆分步 7）——应用顺序＝①leaseExpire
        // → ①b chainRedirect → ①c nudge → ② idleTtl（顺序即语义：①命中后短路径，后续块不可再
        // 见该 task）；①/①b 返回 true＝「已处置，continue」（原 continue 短路流函数化等价；控制流
        // 反转边界与失败/重放语义见 maintenance.ts 头注）。块首原注随块迁移。①c-撤销面留守在
        // 任务循环后段（每工作区一遍——实现在下方独立段，不嵌在任务循环里重复扫）；payload GC
        // 与尾三行（seq.persist/savePrincipals/saveWorkspacesFile）同留守。
        if (maintenanceOps.leaseExpire(ctx, task, now)) continue;
        if (maintenanceOps.chainRedirect(ctx, task, now)) continue;
        maintenanceOps.nudge(ctx, task, now);
        maintenanceOps.idleTtl(ctx, task, now);
      }

      // ①c-撤销面（P2-2）：源单被重领（有活跃租约）或终态 → 总线撤销其名下在飞催办单。
      // 每工作区一遍（不嵌在任务循环里重复扫）；task.cancelled 终态行留痕——countPending 面
      // （ready 计数）自然回落不虚高（㉕ 附断言）。
      for (const t of [...ctx.tasks.values()]) {
        if (t.nudge !== true || isTerminal(t.status)) continue;
        const src = t.parent_id !== undefined ? ctx.tasks.get(t.parent_id) : undefined;
        if (src === undefined) continue;
        const srcRevived =
          (src.status === "claimed" || src.status === "working") &&
          src.lease_owner !== undefined &&
          src.lease_owner !== "";
        if (srcRevived || isTerminal(src.status)) {
          t.status = "cancelled";
          t.lease_owner = undefined;
          t.lease_expires = undefined;
          t.active_files = [];
          t.last_activity_ms = nowFn();
          finishTerminal(
            ctx,
            t,
            "cancelled",
            { reason: "nudge_auto_revoked", nudge_source: src.task_id, source_status: src.status },
            systemPrincipal(),
          );
        }
      }
      ctx.snapshot.maybeWrite([...ctx.tasks.values()], now);
      // ── t-0469 ③：运行期终态兜底 ─────────────────────────────────────────────────
      // claim/终态/取消三个 ack 入口若有漏点（直接改 state.json、ack 写盘失败、旧版残留），
      // 未结清条目会一直挂在投递面上被反复唤醒。每轮扫一遍即自愈，代价 O(outbox 条目数)。
      // 放在每 ws 的扫描尾（任务表已收敛完毕，判据最准）；故障一律不上抛——扫描不能因
      // outbox 读失败而整轮崩（那是把补强面变成单点）。
      if (rt.wakeOutboxEnabled) {
        try {
          const sw = sweepOutboxTerminal(ctx.root, ctx.tasks, rt.isoNow(), now);
          if (sw.acked.length > 0)
            rt.reconcileWarnings.push(
              `[${ctx.key}] outbox 运行期兜底结清 ${sw.acked.length} 条终态投递（ack 入口漏点自愈）`,
            );
          for (const pr of sw.problems) rt.reconcileWarnings.push(`[${ctx.key}] outbox 扫描：${pr}`);
        } catch (e) {
          rt.reconcileWarnings.push(
            `[${ctx.key}] outbox 运行期兜底失败（不阻断扫描）：${e instanceof Error ? e.message : String(e)}`,
          );
        }
      }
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
      if (gcRemoved > 0)
        rt.reconcileWarnings.push(
          `[payload-gc] 外置 payload 固化摘要后清理 ${gcRemoved} 个（摘要恢复面 ${gcDigested} 条——payload-digests.jsonl 永续）`,
        );
    }
    rt.seq.persist();
    rt.savePrincipals();
    saveWorkspacesFile(home, rt.workspaces);
  }

  // 路标：生命周期五 op（opClaim…opCancel）→ bus/ops-task.ts；派单/自主链（opDelegate/spawnChainLink/sidOfTag）→ bus/ops-delegate.ts；事件三件（emit/finishTerminal/applyEventToTasks）→ bus/events.ts。

  // —— B4 拆分注记：isChainLink/chainInflightOf/existingLinkOf/countFindings/assembleChainIntent/
  // validateDelegateChainArgs/validateCompleteChainArgs/ctxOfTask 已迁 bus/chain.ts（2026-11-28）；
  // spawnChainLink（深依赖 emit/finishTerminal）与 sidOfTag（薄包装 sessionOfTag）已随步 4 迁 bus/ops-delegate.ts（2026-12-03）。
  // 生命周期五 op 已随步 4 迁 bus/ops-task.ts；事件三件已随步 5 迁 bus/events.ts（终态路标：ops-task/ops-delegate/events）。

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
const pkgOf = JSON.parse(fs.readFileSync(new URL("../package.json", import.meta.url), "utf8")) as {
  version?: string;
};
export const VERSION: string = pkgOf.version ?? "0.0.0";

interface RuntimeInternals {
  __internals: {
    registerWorkspace(key: string, root: string): WorkspaceCtx;
    observe(p: Principal, key: string): void;
    emit(
      ctx: WorkspaceCtx,
      partial: {
        kind: EventKind;
        agent_id: string;
        ide?: string;
        model?: string;
        run_id?: string;
        task_id?: string;
        session_tag?: string;
        session_id?: string;
        chain_owner?: string;
        chain_via?: ChainVia;
        chain?: ChainInfo;
        payload?: Record<string, unknown>;
      },
    ): BusEvent;
    finishTerminal(
      ctx: WorkspaceCtx,
      task: Task,
      terminal: TerminalStatus,
      payload: Record<string, unknown>,
      agent: Principal,
      sessionTag?: string,
      chainNext?: { kind: "review" | "rework"; intent?: string; findings?: VerdictFinding[] },
    ): Task | null | undefined;
    spawnChainLink(
      ctx: WorkspaceCtx,
      source: Task,
      next: { kind: "review" | "rework"; intent?: string; findings?: VerdictFinding[] },
      agent: Principal,
      sessionTag?: string,
    ): Task | null;
    displayRootOf(key: string): string;
    /** scan 供测试直调（守卫/A10 行为锚：定时器在 server 层起，createRuntime 不含）——生产路径不受影响 */
    scan(): void;
  };
}

export { acquireBusLock, releaseBusLock, loadConfig, saveConfig, normalizeWorkspaceRoot };
export type { BusLockContent, WorkspaceResolutionResult, Principal };
