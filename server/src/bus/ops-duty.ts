// ops-duty.ts — 当值/池面五 op＋点卯/挂印审计留痕＋tag 工具（bus.ts 拆分步 3/5）
//
// factory 注入纪律同 ops-skeleton.ts（细案 §三 v2）：deps 解构同名＝函数体逐字零逻辑变更。
// deps 按逐函数闭包引用实核定：rt/nowFn/ix（emit 经舱口）/resolveAndObserve/buildSK（骨架档随附，
// wire 序＝skeletonOps 之后）。
import { BusError } from "./errors.js";
import fs from "node:fs";
import type {
  CheckinArgs,
  CheckinResult,
  CheckoutArgs,
  CheckoutResult,
  ClientInfoSelfReport,
  LeaseTableArgs,
  LeaseTableResult,
  Runtime,
  SeatsArgs,
  SeatsResult,
  SkeletonDigest,
  WorkspaceCtx,
} from "../bus.js";
import type { DutyEntry, Principal, SupersededEntry, Task } from "../store.js";
import { onDutyResidueCount } from "../store.js";
import { loadSeatsModel, type NormalizedSeat } from "../seats.js";
import { normalizeWorkspaceRoot, resolveWorkspace } from "../workspace.js";
import { loadPool, mintPool, savePool, listPools, normalizePoolWsKey, poolPathOf, DEFAULT_POOL_SEATS, type PoolFile } from "../pool.js";
import { availableTagsOf } from "./duty.js";

/** resolveAndObserve 消费的内部舱口窄面（bus.ts RuntimeInternals 本地接口的结构投影——两件） */
interface InternalsForDuty {
  emit(ctx: WorkspaceCtx, partial: { kind: "project.activated" | "duty.released"; agent_id: string; ide?: string; payload?: Record<string, unknown> }): unknown;
}

export interface OpsDutyDeps {
  rt: Runtime;
  nowFn: () => number;
  ix: () => InternalsForDuty;
  resolveAndObserve: (principal: Principal, param: string | undefined, info?: ClientInfoSelfReport, clientCwd?: string) => WorkspaceCtx;
  buildSK: (p: Principal, scopeKeys: string[]) => SkeletonDigest;
}

export function wireOpsDuty(deps: OpsDutyDeps) {
  const { rt, nowFn, ix, resolveAndObserve, buildSK } = deps;
  // ===========================================================================
  // 点卯制 P2 · 当值三工具（提案 §5.1）＋ as_tag 校验链（§5.2）
  // 并发性定案（参议复审 §2.4）：单实例＋业务操作同步执行 ⇒ 进程内无竞态；跨进程由
  // bus.lock 保证单实例（它是启动锁非操作锁，不作 checkin 互斥用）
  // ===========================================================================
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

  /** bus_seats（只读）：列编制＋当值占用现状。三分判定：读不到/坏 JSON→「编制未知」不报错。
   *  传 workspace_root：只列该项目的池；该区池未铸时列出五默认池席（首点即铸的预览，不落盘）——
   *  否则新项目「先看空席再点卯」不可行（12-12 P1）。 */
  function opSeats(rt2: Runtime, p: Principal, args: SeatsArgs = {}): SeatsResult {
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
    const reqKey =
      args.workspace_root !== undefined && args.workspace_root !== ""
        ? normalizeWorkspaceRoot(args.workspace_root).key
        : undefined;
    const pools = listPools(rt.home)
      .filter((pool) => reqKey === undefined || pool.workspace_key === reqKey)
      .map((pool) => ({
        workspace_key: pool.workspace_key,
        seats: pool.seats,
        occupancy: pool.occupancy,
      }));
    if (reqKey !== undefined && pools.length === 0) {
      pools.push({
        workspace_key: reqKey,
        seats: DEFAULT_POOL_SEATS.map((s) => ({ ...s })),
        occupancy: [],
      });
    }
    return {
      ok: true,
      state: model.state,
      label: model.label,
      errors: model.errors,
      pools,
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
            ? `session_id 与现有条目相同（${incomingSid}）——若你已更换会话，这是旧值抄写错误（沿用旧会话 id 正是「投递成功但窗口不可见」的成因）；请核对当前会话 id 后重新点卯`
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
          ? `session_id 与现有条目相同（${incomingSid2}）——若你已更换会话，这是旧值抄写错误（沿用旧会话 id 正是「投递成功但窗口不可见」的成因）；请核对当前会话 id 后重新点卯`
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
  return { emitActivated, emitReleased, inferAsTagIfSingle, sealShortName, dateStampOf, nextTagSuffix, generateTag, opSeats, opLeaseTable, opPoolCheckin, opCheckin, opCheckout };
}
export type OpsDuty = ReturnType<typeof wireOpsDuty>;
