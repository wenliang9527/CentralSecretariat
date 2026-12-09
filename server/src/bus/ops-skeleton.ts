// ops-skeleton.ts — 骨架档投影面（bus.ts 拆分步 1/5，2026-12-03 常政旨下两窗·窗一）
//
// 一句话：bus_status 的 DT/SK 双载体＋presence 投影＋停滞/告警/Needs-you 各面——**只读投影为主**
// （opStatus 含两处写：opStatus 内「续租」段与「cursor 推进＋savePrincipals」段——不迁出，随函数体整体搬；
//  行号引用不写死——拆分后行号即烂，本仓口径＝文件:函数名）。
//
// factory 注入纪律（细案 §三 v2）：deps 解构出的名字与原闭包标识符**逐一同名**——13 个函数体
// 从 bus.ts 逐字搬出、零逻辑变更（diff 审读判据：搬动行可机械分辨）；行为零变化由
// `npm test` 全量＋tsc 零错＋tools/test-mutation-anchors.mjs 看守三重兜底。
//
// 搬出清单（bus.ts 原 1608–1770＋3030–3345 两段）：
//   presenceRows / opStatus / countPending / collectHolding / taskStatusOf /
//   visibleWarningsOf / stallWarningsOf / delegatedInflightOf / buildSK / needsYouOf /
//   bareLedgerGroups / objectizeLedgerRows / computeGlobalWatermark
import { BusError } from "./errors.js";
import type {
  ClientInfoSelfReport,
  DetailDigest,
  Runtime,
  SkeletonDigest,
  StatusArgs,
  StatusResult,
  WorkspaceCtx,
} from "../bus.js";
import type { Principal, EventKind, LedgerRow, Task, TerminalStatus } from "../store.js";
import { DEFAULTS } from "../store.js";
import { normalizeWorkspaceRoot } from "../workspace.js";
import { sessionTagOf } from "./duty.js";
import { parseChainGateLine } from "./gates.js";
import { skillBlockFor } from "./skill.js";
import { isTerminal } from "./util.js";

/** deps＝原闭包捕获集（逐函数实核，细案 §三 v2 表）：rt/nowFn/sha256Local/resolveAndObserve
 *  为闭包标识符同名注入；watchCoverageOf 原是 bus.ts 顶层导出（依赖注入避免模块循环）。 */
export interface SkeletonDeps {
  rt: Runtime;
  nowFn: () => number;
  sha256Local: (s: string) => string;
  resolveAndObserve: (
    principal: Principal,
    param: string | undefined,
    info?: ClientInfoSelfReport,
    clientCwd?: string,
  ) => WorkspaceCtx;
  watchCoverageOf: (
    home: string,
    wsKey: string,
  ) => { status: "enrolled" | "uncovered" | "unknown"; reported_at?: string };
}

export function wireSkeletonOps(deps: SkeletonDeps) {
  const { rt, nowFn, sha256Local, resolveAndObserve, watchCoverageOf } = deps;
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
      const state: "busy" | "active" | "idle" | "unknown" =
        inflight > 0
          ? "busy"
          : seen === undefined
            ? "unknown"
            : now - seen < DEFAULTS.onlineWindowMs
              ? "active"
              : "idle";
      return {
        agent_id: x.agent_id,
        ide: x.ide,
        ...(seen !== undefined ? { last_seen_ms: seen } : {}),
        inflight,
        state,
      };
    });
  }

  function opStatus(rt2: Runtime, p: Principal, args: StatusArgs, info?: ClientInfoSelfReport): StatusResult {
    void rt2;
    const myTag = sessionTagOf(rt, p, args.as_tag, args.workspace_root); // as_tag 校验链（提案 §5.2）：提供了就必须是本 agent 活跃当值 tag；status 不发事件，仅校验（会话级定向 A：捕获 tag 供 pending_for_session 判）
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
      // QX-01⑤：**倒序扫 + since 早停**。stream.events 按 seq 追加有序，从尾部往前走到
      // seq<=since 即止——原来 filter 每次走完全量（事件 2.5 万条时每调一次就扫 2.5 万次）。
      //
      // 【踩过的坑，两次】首版在循环里达到 recentLimit 就 break → newCount 被低估、truncated
      // 变 undefined，acc-40② 立刻红；二版改成滑动窗（shift）仍旧红——因为 truncated 是
      // 「collected.length > recentLimit」推出来的，而 collected 已被窗口裁过，恒不成立。
      // 判据「计数/截断标记必须看全窗，取样才看窗口」——这两个面不能共用同一个数组。
      // 故此处只做「倒序收集全窗」，截断判定仍交给下方原有逻辑（零语义变更），
      // 优化点仅在于少走「表尾之前」那一大段，窗口本身通常远小于表。
      const evs: typeof w.stream.events = [];
      for (let idx = w.stream.events.length - 1; idx >= 0; idx -= 1) {
        const e = w.stream.events[idx]!;
        if (e.seq <= since) break; // 早停：走到游标边界即止（这是唯一的成本节省点）
        evs.push(e);
      }
      evs.reverse();
      for (const e of evs) {
        // M10（外审全复查 2026-11-23 意见5，常政裁排产）：bus.started 不进 digest 事件窗/计数——
        // 重启风暴（每工作区一条）实测占全事件流 45%（10 天 1215 条中 551 条），50 条增量窗被
        // 独占时「派单未认领」真任务事件被挤出可见面。只裁可见面，持久段/水位/replay 不动
        // （bus.started 本就无任务效应）。
        if (e.kind === "bus.started") continue;
        newCount += 1;
        collected.push({
          seq: e.seq,
          ts: e.ts,
          kind: e.kind,
          ...(e.task_id !== undefined ? { task_id: e.task_id } : {}),
          agent_id: e.agent_id,
        });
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
        new: (() => {
          // 同上：倒序早停（原本每工作区一次全量 filter）
          let n = 0;
          for (let idx = w.stream.events.length - 1; idx >= 0; idx -= 1) {
            const e = w.stream.events[idx]!;
            if (e.seq <= since) break;
            if (e.kind !== "bus.started") n += 1;
          }
          return n;
        })(),
      };
    }

    // recent_events ≤3（仅 new>0；DT 专属）
    const recent = newCount > 0 ? collected.slice(-DEFAULTS.recentEventsInDT) : undefined;

    const holding = collectHolding(p);
    const pendingScopeGlobal = scopeKeys.length !== 1;
    const pending = pendingScopeGlobal
      ? [...rt.ws.values()].reduce((acc, w) => acc + countPending(w), 0)
      : countPending(rt.ws.get(scopeKeys[0]!)!);
    // 会话级定向 A（拟案 v1，2026-12-09 御批「准 A」）：定向给**当前会话**的 pending 单计数——
    // count 级不泄 task_id（D7 暴露阶梯不破）；目标会话看 >0 即知「有本会话定向单」，
    // 其他 tag/无 as_tag（宁缺毋错）＝无键。
    let pendingForSession = 0;
    if (myTag !== undefined) {
      for (const k of scopeKeys) {
        const w = rt.ws.get(k);
        if (w === undefined) continue;
        for (const t of w.tasks.values()) if (t.status === "ready" && t.to_session === myTag) pendingForSession += 1;
      }
    }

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
      ...(pendingForSession > 0 ? { pending_for_session: pendingForSession } : {}),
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
      ...((skill) => (skill !== undefined ? { skill } : {}))(skillBlockFor(p.agent_id, rt.home, args.skill)),
      ...(args.workspace_root !== undefined
        ? { watch_coverage: watchCoverageOf(rt.home, normalizeWorkspaceRoot(args.workspace_root).key) }
        : {}),
      ...(args.presence ? { presence: presenceRows() } : {}),
      cursor: globalSeqNow,
    };
  }

  /**
   * ready 任务计数（QX-01⑤）。
   *
   * 原实现每次 bus_status 都全表遍历一遍 w.tasks——任务表 1.25 万条时每次调用扫 1.25 万次。
   * 但 tasks 的 Map 顺序在「状态变更」时不会移动，无法像事件那样靠尾部早停。
   * 故用**惰性计数缓存**：以 tasks.size + 「状态变更代次」为键，命中即返回；
   * 代次由 emit/applyEventToTasks 侧的版本号推进（见 WorkspaceCtx.tasksRev）。
   * 未命中才真扫一次并记下——稳态下同一 digest 内的多次调用只扫一次。
   */
  /**
   * ready 计数缓存（QX-01⑤）：key＝工作区，值＝{ rev, size, n }。
   * rev 是「任务表内容代次」，由 emit/applyEventToTasks 推进；size 兜住增删。
   * 两者都对得上才复用——比"定时失效"更准：状态没变就永远命中，变一次就失效一次。
   */
  const pendingCache = new Map<string, { rev: number; size: number; n: number }>();

  function countPending(w: WorkspaceCtx): number {
    const rev = (w as { tasksRev?: number }).tasksRev ?? -1;
    const cached = pendingCache.get(w.key);
    if (cached && rev >= 0 && cached.rev === rev && cached.size === w.tasks.size) return cached.n;
    let n = 0;
    for (const t of w.tasks.values()) if (t.status === "ready") n += 1;
    if (rev >= 0) pendingCache.set(w.key, { rev, size: w.tasks.size, n });
    return n;
  }

  function collectHolding(p: Principal): string[] {
    const ids: string[] = [];
    for (const key of p.workspace_roots) {
      const w = rt.ws.get(key);
      if (!w) continue;
      for (const t of w.tasks.values()) {
        if (t.lease_owner === p.agent_id && (t.status === "claimed" || t.status === "working"))
          ids.push(t.task_id);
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
      if (delivered !== undefined && delivered.has(key)) {
        foldedStartup += 1;
        continue;
      }
      delivered?.add(key);
      freshStartup.push(w);
    }
    const foldedLine =
      foldedStartup > 0
        ? [
            `启动期诊断告警另有 ${foldedStartup} 条已在本进程首报过（重启后重报全文；本节仅计数，逐条见首报回执）`,
          ]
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
      out.push(
        `链停滞：root ${s.root} 的接续单 ${s.tasks.join("、")} 已无 to_sid 且无人认领（to_sid 时限降级走完末级）——链在此停住，请链主接手（bus_claim 或 bus_cancel 急停级联认链）`,
      );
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
      out.push(
        `链单被敏感门拦截：另有 ${gateRoots.length - 2} 条链被拦（${foldedRoots.join("、")}）——逐链明细查台账`,
      );
    }
    for (const key of scopeKeys) {
      const w = rt.ws.get(key);
      if (!w) continue;
      for (const t of w.tasks.values()) {
        // ① ready 定向单无人认领（delegatee=本机、无租约持有者）
        // 批 1b（㉖）：催办单（nudge:true）不进告警①——催办本身就是机器动作，再告警＝自诉噪声
        if (t.nudge === true) continue;
        if (
          t.status === "ready" &&
          (t.delegatee === p.agent_id || t.delegator === p.agent_id) &&
          !t.lease_owner
        ) {
          const ageMs = nowMs - t.last_activity_ms;
          if (ageMs > DEFAULTS.unclaimedAlarmMs) {
            const remainMin = Math.max(0, Math.round((t.ttl - ageMs) / 60000));
            // 甲案受众修正（2026-12-03 常政御批「批准」，左相 t-0421 P1-3）：告警①原受众写死受方——
            // 受方死＝收件人死（「报给死者」结构性洞）。补派方视角：措辞「疑似未消费」不定性关窗
            // （池乙 t-0422 边界③），动作面给派方可做的事（复核改派/撤单）。同 p 兼两角（自派）只出受方版。
            if (t.delegator === p.agent_id && t.delegatee !== p.agent_id) {
              out.push(
                `停滞告警：你派的定向单 ${t.task_id}（受方 ${t.delegatee}）已建 ${Math.round(ageMs / 60000)} 分钟疑似未消费——可复核改派或撤单（A10 回收剩约 ${remainMin} 分钟）`,
              );
            } else {
              out.push(
                `停滞告警：定向单 ${t.task_id} 已建 ${Math.round(ageMs / 60000)} 分钟无人认领（唤醒链疑似失效——查值守 automation/面板心跳/桥通道；A10 空闲回收剩约 ${remainMin} 分钟）`,
              );
            }
          }
        }
        // ② 名下租约临期（claimed/working、剩余 < leaseExpireWarnMs）。受众＝**持有者与委派方**双视角：
        //    持有者经 opStatus 查询即顺带续租（②对持有者恒静默＝活跃即健康，正确），但委派方轮询不续
        //    他人租约——委派方视角的②＝「承办者疑似停摆」观察窗（t-0163 断租 20 分钟无人知实弹）；
        //    buildSK（工具随附 sk）无续约路径，持有者在 sk 里也能看到真剩余。
        if (
          (t.status === "claimed" || t.status === "working") &&
          typeof t.lease_expires === "number" &&
          (t.lease_owner === p.agent_id || t.delegator === p.agent_id)
        ) {
          const remainMs = t.lease_expires - nowMs;
          if (remainMs > 0 && remainMs < DEFAULTS.leaseExpireWarnMs) {
            out.push(
              `租约临期：${t.task_id} 约 ${Math.max(1, Math.round(remainMs / 60000))} 分钟后到期断租（长活请 bus_progress 续约；重领传 lease_ms=3600000，单位毫秒）`,
            );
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
  function delegatedInflightOf(
    p: Principal,
    scopeKeys: string[],
  ): NonNullable<DetailDigest["delegated_inflight"]> {
    const rows: NonNullable<DetailDigest["delegated_inflight"]> = [];
    const bootstrap = p.cursor === 0 || p.cursor < computeGlobalWatermark();
    const touched = new Set<string>();
    for (const key of scopeKeys) {
      const w = rt.ws.get(key);
      if (!w) continue;
      if (!bootstrap) {
        for (const e of w.stream.events) {
          if (e.seq > p.cursor && typeof e.task_id === "string" && e.kind.startsWith("task."))
            touched.add(e.task_id);
        }
      }
      for (const t of w.tasks.values()) {
        if (t.delegator !== p.agent_id || t.lease_epoch <= 0 || isTerminal(t.status)) continue;
        if (!bootstrap && !touched.has(t.task_id)) continue;
        rows.push({
          task_id: t.task_id,
          status: t.status as "claimed" | "working" | "blocked" | "ready",
          ...(t.lease_owner !== undefined ? { lease_owner: t.lease_owner } : {}),
        });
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
      //
      // QX-01⑤：倒序扫 + 游标早停。原 filter 每次走完全量 stream.events（重启后＝当前整段
      // 2.5 万条），而 buildSK 挂在**每一个**总线工具的返回上，是 bus_status p95 的主项。
      // 判据与 filter 逐字等价：计数 = seq > cursor 且 kind 非 bus.started 的条数。
      for (let idx = w.stream.events.length - 1; idx >= 0; idx -= 1) {
        const e = w.stream.events[idx]!;
        if (e.seq <= p.cursor) break; // 走到游标边界即止
        if (e.kind !== "bus.started") newCount += 1;
      }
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
    const rowsCapped =
      rows.length > DEFAULTS.delegatedUpdatesCap ? rows.slice(-DEFAULTS.delegatedUpdatesCap) : rows;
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
      t.delegator === p.agent_id ||
      t.delegatee === p.agent_id ||
      t.owner_history.includes(p.agent_id) ||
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
    const by: Record<
      string,
      { task_id: string; terminal: TerminalStatus; result_ref?: string; reason?: string; summary?: string }[]
    > = { done: [], failed: [], expired: [], cancelled: [] };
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

  return {
    presenceRows,
    opStatus,
    countPending,
    collectHolding,
    taskStatusOf,
    visibleWarningsOf,
    stallWarningsOf,
    delegatedInflightOf,
    buildSK,
    needsYouOf,
    bareLedgerGroups,
    objectizeLedgerRows,
    computeGlobalWatermark,
  };
}
export type SkeletonOps = ReturnType<typeof wireSkeletonOps>;
