// events.ts — 事件热路径三件（emit/finishTerminal/applyEventToTasks）（bus.ts 拆分步 5/5）
//
// factory 注入纪律同窗一：deps 解构同名＝函数体逐字零逻辑变更。
// deps 逐函数实测：rt/nowFn（emit）；st.crashAfterEvent（finishTerminal F-A11-1 崩溃注入）；
// spawnChainLink（finishTerminal 接续代建——步 4 已迁 ops-delegate，deps 注入解真双向依赖）；
// rt（applyEventToTasks 重放重建）。last_active_ms 挂刷（失位闸个体源，acc-54④）随 emit 逐字保留。
import { BusError } from "./errors.js";
import type { Runtime, WorkspaceCtx } from "../bus.js";
import type {
  BusEvent,
  EventKind,
  ChainInfo,
  ChainVia,
  Principal,
  Task,
  TerminalStatus,
  VerdictFinding,
} from "../store.js";
import { SCHEMA_VERSION, DEFAULTS } from "../store.js";
import { sessionOfTag } from "./duty.js";
import { isTerminal } from "./util.js";
import { eventToLedgerRow } from "../store.js";
import { ackOutboxForTask } from "./wake-outbox.js";
import crypto from "node:crypto";

/** finishTerminal 的 deps 收束形态（spawnChainLink 经 ops-delegate wire 回传——真双向依赖的解法） */
export interface EventsDeps {
  rt: Runtime;
  nowFn: () => number;
  st: { crashAfterEvent?: boolean };
  spawnChainLink: (
    ctx: WorkspaceCtx,
    source: Task,
    next: { kind: "review" | "rework"; intent?: string; findings?: VerdictFinding[] },
    agent: Principal,
    sessionTag?: string,
  ) => Task | null;
}

export function wireEvents(deps: EventsDeps) {
  const { rt, nowFn, st, spawnChainLink } = deps;
  function emit(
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
      lease_notice?: boolean;
      payload?: Record<string, unknown>;
    },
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
   *  完成方「不知道系统替我建了哪张单」＝建单返回值旧缺口，t-0200 修）；null＝建单失败（已留 reconcileWarnings）。 */
  function finishTerminal(
    ctx: WorkspaceCtx,
    task: Task,
    terminal: TerminalStatus,
    payload: Record<string, unknown>,
    agent: Principal,
    sessionTag?: string,
    chainNext?: { kind: "review" | "rework"; intent?: string; findings?: VerdictFinding[] },
  ): Task | null | undefined {
    const kind: EventKind = `task.${terminal}` as EventKind;
    // P-s3-a（2026-11-23 立项实现）：终态三事件（completed/failed/cancelled）随行 session_id 真据——
    // session_tag → sessionOfTag 反查（duty/pool 占用）；未解析＝不写字段（旧行逐字节兼容）。
    // completed/failed/cancelled 由 opComplete/opFail/opCancel 三入口汇入本函数，一处改全覆盖。
    const ev = emit(ctx, {
      kind,
      agent_id: task.lease_owner ?? agent.agent_id,
      task_id: task.task_id,
      ...(sessionTag !== undefined ? { session_tag: sessionTag } : {}),
      ...(sessionTag !== undefined
        ? (() => {
            const sid = sessionOfTag(rt, sessionTag, ctx.key, agent.agent_id);
            return sid ? { session_id: sid } : {};
          })()
        : {}),
      payload: { delegator: task.delegator, delegatee: task.delegatee, ...payload },
    });
    if (st.crashAfterEvent) {
      // F-A11-1 崩溃注入：事件已落、台账未落
      throw new BusError("VALIDATION_ERROR", "__CRASH_INJECTED__", {
        point: "after-event-before-ledger",
        seq: ev.seq,
      });
    }
    const row = eventToLedgerRow(ev, task);
    if (row) ctx.ledger.append(row);
    // ── RLY-01 ack（方案卷 §五·RLY-01 步骤 4）：终态三事件（completed/failed/cancelled）一律结清 ──
    // 收在 finishTerminal 这一个汇合点：opComplete／opFail／opCancel 三入口都走这里，一处改全覆盖
    // （与上方 session_id 真据同一处理位置与理由）。取消的级联单也各自过本函数，故级联一并结清。
    if (rt.wakeOutboxEnabled) ackOutboxForTask(ctx.root, task.task_id, rt.isoNow());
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
        rt.reconcileWarnings.push(
          `[${ctx.key}] 链单代建失败（源单 ${task.task_id}，next=${chainNext.kind}）：${msg}——链在此断开，请以 bus_delegate 手工接续`,
        );
        return null;
      }
    }
    return undefined;
  }
  function applyEventToTasks(ctx: WorkspaceCtx, ev: BusEvent): void {
    // QX-01⑤：任务表代次 +1——bus_status 的 pending 计数缓存以它为失效键。
    // 放在入口（任何 task.* 事件都会改变状态集合），比逐分支埋点少漏。
    ctx.tasksRev = (ctx.tasksRev ?? 0) + 1;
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
          ...(payload.review_tier !== undefined
            ? { review_tier: payload.review_tier as Task["review_tier"] }
            : {}),
          // 批 0：重放恢复（emit 同步触发本函数，漏恢复会让字段在 set 后立刻被无字段版覆盖——
          // 与 cross_project/review_tier 同款纪律，见上方注释）
          ...(payload.verdict_required === true ? { verdict_required: true } : {}),
          // 会话级定向 A：重放恢复（同款三面纪律——Task 字面量＋emit payload＋此处，漏一处＝
          // 重放后台账读作账级单，软警告闸永久失明）
          ...(payload.to_session !== undefined ? { to_session: payload.to_session as string } : {}),
          // 批 1（v4 §3.3.2/⑳）：链字段重放恢复——**顶层优先、payload 兜底**（payload 会外置，
          // 外置文件缺失时顶层仍可读；delegator 取顶层 chain_owner，旧行无此键照旧取 ev.agent_id）。
          ...(ev.chain !== undefined
            ? { chain: ev.chain }
            : payload.chain !== undefined
              ? { chain: payload.chain as Task["chain"] }
              : {}),
          ...(ev.chain_via !== undefined
            ? { chain_via: ev.chain_via }
            : payload.chain_via !== undefined
              ? { chain_via: payload.chain_via as Task["chain_via"] }
              : {}),
          ...(payload.chain_stalled === true ? { chain_stalled: true } : {}),
          ...(payload.nudge === true ? { nudge: true } : {}), // 批 1b：催办单重放恢复（nudge 单 delegator=system，不占 owner 语义）
          // #2 断租通知分账标记（左相 t-0391 P1-1 绑定件）：顶层优先、payload 兜底（payload 会外置）——
          // 恢复缺失＝重启后通知单与催办单不可区分，①c 分账过滤（lease_notice !== true）失效。
          ...(ev.lease_notice === true
            ? { lease_notice: true }
            : payload.lease_notice === true
              ? { lease_notice: true }
              : {}),
          // 修红单 t-0205（P2-3）：催办计时基＝建单时刻——emit 同步触发本函数会以无字段版覆盖 live
          // 字面量，本字段必须在重建面写回（同 to_sid/verdict_required 纪律），否则 live/重放双双丢失。
          nudge_clock_at: Date.parse(ev.ts),
          schema_version: SCHEMA_VERSION,
        };
        // 链单 delegator 真据（§3.3.2）：顶层 chain_owner 优先 → payload.owner 兜底 → 行 agent_id（旧行）。
        const evOwner =
          ev.chain_owner ??
          (typeof payload.chain_owner === "string" ? (payload.chain_owner as string) : undefined);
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
        if (typeof payload.last_holder_sid === "string" && payload.last_holder_sid !== "")
          t.last_holder_sid = payload.last_holder_sid;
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
        if (ev.kind === "task.completed" && payload.result_ref !== undefined)
          t.result_ref = payload.result_ref as string;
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
        if (t.chain !== undefined && typeof payload.stage === "number")
          t.chain = { ...t.chain, stage: payload.stage };
        if (payload.chain_stalled === true) t.chain_stalled = true;
        t.last_activity_ms = Date.parse(ev.ts);
        break;
      }
      default:
        break; // bus.started / agent.joined：无任务效应
    }
  }
  return { emit, finishTerminal, applyEventToTasks };
}
export type EventsOps = ReturnType<typeof wireEvents>;
