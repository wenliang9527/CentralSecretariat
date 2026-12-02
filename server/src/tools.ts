// tools.ts — 11 个工具（bus_ 前缀）：7 业务（status/delegate/claim/progress/complete/fail/cancel）＋ 当值三工具（bus_seats/bus_checkin/bus_checkout，点卯制 P2）＋ 在飞诊断（bus_lease_table，E2 EV-09 御批落地面）；
// 骨架档恒附（D7-③ 不推 cursor）；默认双发（D7-⑤）
// P2 会话维度（提案 §5.2）：7 个业务工具加顶层可选 as_tag（自述非认证）——
// ⚠️ schema 与 shim.mjs 的 schemas 表**双份同步**（硬约束 4）：shim 的 zod 对未知键静默剥除，
// 漏改＝as_tag 静默丢失；tests/acceptance 的双 schema 一致性断言钉住这一点。
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { BusError, type Runtime, type Principal, type ClientInfoSelfReport, type SkeletonDigest, type DetailDigest } from "./bus.js";
import { dualCarrier } from "./digest.js";

interface ToolCtxLike {
  /** SDK v2：工具回调 ServerContext 的 authInfo 在 ctx.http.authInfo（factory 的 McpRequestContext 则直接在 ctx.authInfo） */
  authInfo?: { token?: string; clientId?: string };
  http?: { authInfo?: { token?: string; clientId?: string } };
  requestInfo?: unknown;
}

type CallToolResultLike = {
  content: { type: "text"; text: string }[];
  structuredContent?: unknown;
  isError?: boolean;
};

function selfReportFrom(toolCtx: ToolCtxLike | undefined): ClientInfoSelfReport {
  void toolCtx;
  return {}; // model/run_id 自报字段在 MCP 层暂不可得时为空（best-effort，仅展示）
}

/** as_tag 参数描述（7 个业务工具共用一份，防两处措辞漂移） */
const asTagParam = {
  as_tag: z
    .string()
    .optional()
    .describe("当值 tag（可选）：必须是本 agent 已 bus_checkin 的活跃 tag，否则 UNKNOWN_SESSION；省略＝旧语义（无会话标注）"),
};

/**
 * 统一装配：成功 → content[0]=紧凑单行、content[1]=操作结果 JSON（可省）、structuredContent=digest 本体。
 * 导出供 fixture runner 复用（契约对 MCP 工具返回形状断言，不复制载体实现）。
 */
export function wrapToolResult(digest: SkeletonDigest | DetailDigest, opPayload?: Record<string, unknown>): CallToolResultLike {
  const carrier = dualCarrier(digest);
  const content: CallToolResultLike["content"] = [{ type: "text", text: carrier.compact }];
  if (opPayload !== undefined) content.push({ type: "text", text: JSON.stringify(opPayload) });
  return { content, structuredContent: carrier.structured };
}

/**
 * 错误文案装配（token P2-6「错误文案瘦身」，2026-11-25 清账批左相件）。
 *
 * 目标：**主文案 ≤2 行**，且每行控宽——模型读的是两行可扫的结构，不是一坨两百字长句。
 * 反目标（明令不动）：错误指引语义是可调试性投资——「修好 config.json 后 bus restart」
 * 这类下一步指引**不删**，只把它挪到第 2 行、并砍掉重复枚举。
 *
 * 三条实现规则：
 * ① **拆行不删字**：长文案优先按既有分隔线「——」拆成「是什么／怎么办」两行；
 *    无「——」但 details 带 advice 时，用 advice 当第 2 行（把指引从 JSON 里提出来，
 *    比埋在 details 里更显眼）——这一条正是 WORKSPACE_AMBIGUOUS 的形态。
 * ② **长列表截断＋计数**：数组型 details 字段截前 3 条＋「另有 N 个」计数，
 *    WORKSPACE_AMBIGUOUS 的 known_workspaces 是点名场景（曾一次吐出 5 条长路径）。
 * ③ **宁可不拆也不自定义分隔词**：找不到「——」又没有 advice 时原样一行，
 *    不发明新的分隔语义（分隔词是文案约定，不是运行时能猜的）。
 */
const DETAIL_LIST_KEEP = 3;

export function formatErrorText(code: string, message: string, details: Record<string, unknown>): string {
  const lines = splitHeadline(message, details);
  // advice 若已被提到第 2 行，就不在 details 段里重复（同一句说两遍是纯浪费；
  // 这也意味着「指引」的位置从 JSON 里挪到了正文——对模型更显眼，不是删除）
  const promoted = lines.length > 1 && lines[1] === details["advice"];
  const rest: Record<string, unknown> = { ...details };
  if (promoted) delete rest["advice"];
  const slim = slimDetails(rest);
  const body = lines.join("\n");
  return `ERROR ${code}: ${body}${slim !== undefined ? ` | ${slim}` : ""}`;
}

/** 主文案拆行（≤2 行）：返回 [第1行, 第2行?]。拆法优先级：「——」分隔线 → details.advice → 不拆。 */
export function splitHeadline(message: string, details: Record<string, unknown> = {}): string[] {
  const oneLine = message.replace(/\r?\n+/g, " ").trim();
  const cut = oneLine.indexOf("——");
  if (cut > 0) {
    const head = oneLine.slice(0, cut).trim();
    const tail = oneLine.slice(cut + 2).trim();
    if (head !== "" && tail !== "") return [head, tail];
  }
  const advice = typeof details["advice"] === "string" ? details["advice"].trim() : "";
  // advice 已原样出现在正文里就不重复（否则同一句说两遍）
  if (advice !== "" && !oneLine.includes(advice)) return [oneLine, advice];
  return [oneLine];
}

/** 长数组 details 截断＋计数（无变化返回 undefined＝调用方省略 details 段）。 */
function slimDetails(details: Record<string, unknown>): string | undefined {
  const keys = Object.keys(details);
  if (keys.length === 0) return undefined;
  const out: Record<string, unknown> = {};
  const notes: string[] = [];
  for (const k of keys) {
    const v = details[k];
    if (Array.isArray(v) && v.length > DETAIL_LIST_KEEP) {
      out[k] = v.slice(0, DETAIL_LIST_KEEP);
      notes.push(`${k} 另有 ${v.length - DETAIL_LIST_KEEP} 个未列`);
    } else {
      out[k] = v;
    }
  }
  const body = JSON.stringify(out);
  return notes.length > 0 ? `${body}（${notes.join("；")}）` : body;
}

/**
 * 成功路径包装（rt/principal 仅用于未来扩展；当前载体装配全部在 wrapToolResult）。
 * 失败路径见 wrapError：isError + ERROR <CODE>: message + details，并尽量恒附骨架档（D7）。
 */
function wrapSuccess(rt: Runtime, principal: Principal, digest: SkeletonDigest | DetailDigest, opPayload?: Record<string, unknown>, toolName?: string): CallToolResultLike {
  void rt;
  void principal;
  void toolName;
  return wrapToolResult(digest, opPayload);
}

function wrapError(rt: Runtime | null, principal: Principal | null, scopeKeys: string[], e: unknown): CallToolResultLike {
  const isBus = e instanceof BusError;
  const code = isBus ? e.code : "VALIDATION_ERROR";
  const message = e instanceof Error ? e.message : String(e);
  const details = isBus ? e.details : {};
  const out: CallToolResultLike = {
    isError: true,
    content: [{ type: "text", text: formatErrorText(code, message, details) }],
  };
  if (rt && principal) {
    try {
      out.structuredContent = rt.skFor(principal, scopeKeys);
    } catch {
      /* 连骨架档都无法构建（如未解析工作区）时省略 */
    }
  }
  return out;
}

/** 注册全部总线工具到 McpServer（factory 内调用；本函数不持有任何状态） */
export function registerBusTools(mcp: McpServer, getRt: () => Runtime): void {
  const wsParam = {
    workspace_root: z.string().optional().describe("工作区根目录绝对路径（可选；省略时已知恰 1 个工作区则自动用之，≥2 个报 WORKSPACE_AMBIGUOUS）"),
    client_cwd: z.string().optional().describe("客户端 cwd（解析层拟案 v2；shim 自动附带，模型一般无需手传）——server 只读作归属解析提示（观测集内后代唯一命中即自动归一），非凭证、不接受指定解析结果"),
  };

  mcp.registerTool(
    "bus_status",
    {
      title: "总线状态（拉增量＋详情档＋续约）",
      description:
        "拉取增量事件、看待办任务、查询委派结果（delegated_updates，含 result_ref/reason），顺带续约自己全部租约。唯一推进 cursor 的工具。压缩后第一次调用用它恢复状态。",
      inputSchema: z.object({ since: z.number().int().nonnegative().optional().describe("增量游标（省略＝用你上次 cursor；0＝bootstrap 自举）"), presence: z.boolean().optional().describe("显式 true 才附全员在场投影（谁在线/谁在忙三态），默认省略＝零预算增量"), ...wsParam, ...asTagParam }),
    },
    async (args: unknown, toolCtx: unknown) => {
      const rt = getRt();
      let principal: Principal | null = null;
      let scopeKeys: string[] = [];
      try {
        principal = requirePrincipal(rt, toolCtx as ToolCtxLike);
        const res = rt.opStatus(principal, args as { since?: number; workspace_root?: string; as_tag?: string; presence?: boolean }, selfReportFrom(toolCtx as ToolCtxLike));
        scopeKeys = [...principal.workspace_roots];
        // DT 的 payload（增量事件/游标/watermark）作为第二 text 块
        const { state_digest: _d, ...payload } = res;
        void _d;
        return wrapSuccess(rt, principal, res.state_digest, payload as Record<string, unknown>, "bus_status");
      } catch (e) {
        return wrapError(rt, principal, scopeKeys, e);
      }
    },
  );

  mcp.registerTool(
    "bus_delegate",
    {
      title: "委派任务",
      description: "委派任务给任意 agent_id（对等 mesh）。返回 task_id；结果会出现在你后续任意总线工具返回的 delegated_updates 里。",
      inputSchema: z.object({
        to: z.string().describe("目标 agent_id"),
        intent: z.string().describe("任务意图（给接手方看的完整上下文）"),
        context_ref: z.string().optional().describe("上下文文件引用"),
        ttl: z.number().int().positive().optional().describe("空闲 TTL 秒数（默认 3600s）"),
        parent_id: z.string().optional().describe("父任务 id（子委派；depth>max_hops=4 拒绝）"),
        cross_project: z.boolean().optional().describe("跨项目协调单标记（默认 false＝项目内单）：宰相层只可认领复核单或跨项目协调单，项目内普通单由本项目池席接（项目本位 v1.1 P-3）"),
        review_tier: z.enum(["L0-self", "L1-lead", "L2-second"]).optional().describe("复核档位标记：非空＝复核单——宰相层在项目内的唯一合法入场券（章程 v1.8 附录E）"),
        verdict_required: z.boolean().optional().describe("声明本单完成须交裁决（默认 false）。带此标记的单，bus_complete 缺 verdict 会被拒——裁决触发面用显式声明而非意图正则（自主链拟案 v4 §3.5 写法一，无历史断点）"),
        auto_next: z.boolean().optional().describe("开自主链（批 1，默认 false）：只能设在首单（不带 parent_id），后续接续单由总线代建继承链配置。开链须同时给 reviewer"),
        reviewer: z.object({ to: z.string(), tier: z.enum(["L0-self", "L1-lead", "L2-second"]).optional() }).optional().describe("链的复核方（链主一次声明、全链继承，含复检同检方）：{to: agent_id, tier?}。auto_next:true 时必填——完成方只声明 next.kind，不得自填复核方"),
        acceptance: z.array(z.string()).optional().describe("验收判据（≤3 条、条条可检）：随单落 task 面（认领即见），链单并贯穿到每张接续单意图；声明「裁决只对这几条负责」"),
        ...wsParam,
        ...asTagParam,
      }),
    },
    async (args: unknown, toolCtx: unknown) => {
      const rt = getRt();
      let principal: Principal | null = null;
      let scopeKeys: string[] = [];
      try {
        principal = requirePrincipal(rt, toolCtx as ToolCtxLike);
        const res = rt.opDelegate(principal, args as { to: string; intent: string; context_ref?: string; ttl?: number; parent_id?: string; workspace_root?: string; as_tag?: string; cross_project?: boolean; review_tier?: "L0-self" | "L1-lead" | "L2-second"; verdict_required?: boolean; auto_next?: boolean; reviewer?: { to: string; tier?: "L0-self" | "L1-lead" | "L2-second" }; acceptance?: string[] }, selfReportFrom(toolCtx as ToolCtxLike));
        const { state_digest, ...payload } = res;
        void state_digest;
        return wrapSuccess(rt, principal, res.state_digest, payload as Record<string, unknown>, "bus_delegate");
      } catch (e) {
        return wrapError(rt, principal, scopeKeys, e);
      }
    },
  );

  mcp.registerTool(
    "bus_claim",
    {
      title: "原子认领任务",
      description: "原子认领任务：写租约（缺省 600s，可 lease_ms 指定 ≤3600s——落任务上三续约点跟随）＋epoch+1，返回任务上下文、已有 artifact 列表与最后一个完整 artifact（接手从最大 n 续号）。ready/blocked 才可认领。认领前先确认无人在持：用 bus_status 的 events 增量窗核对该单最近的 task.claimed／task.lease_expired 行（holding/lease_owner 只显自己的持单，别人的租约看板不可见）——已被持租的单不得尝试认领，撞车面靠确认而非试错；租约过期回 ready 后再认领即合法接手（E2 EV-09 御批补句 2026-11-25，指路面按 dsh 一手核验修正）。",
      inputSchema: z.object({ task_id: z.string().describe("任务 id"), lease_ms: z.number().int().positive().max(3_600_000).optional().describe("租约时长 ms（≤3600000；缺省 600s。认领即定，后续续约跟随——长审单类任务设大防静默断租）"), ...wsParam, ...asTagParam }),
    },
    async (args: unknown, toolCtx: unknown) => {
      const rt = getRt();
      let principal: Principal | null = null;
      let scopeKeys: string[] = [];
      try {
        principal = requirePrincipal(rt, toolCtx as ToolCtxLike);
        const res = rt.opClaim(principal, args as { task_id: string; workspace_root?: string; as_tag?: string }, selfReportFrom(toolCtx as ToolCtxLike));
        const { state_digest, ...payload } = res;
        void state_digest;
        return wrapSuccess(rt, principal, res.state_digest, payload as Record<string, unknown>, "bus_claim");
      } catch (e) {
        return wrapError(rt, principal, scopeKeys, e);
      }
    },
  );

  mcp.registerTool(
    "bus_progress",
    {
      title: "汇报进度（顺带续约）",
      description: "写进度并顺带续约租约、刷新空闲 TTL。files_touched 并入冲突检测集；status=blocked 主动让出（清租约，任务立即可被他人认领）。artifact_ref 只引用已落盘文件。",
      inputSchema: z.object({
        task_id: z.string().describe("任务 id"),
        summary: z.string().optional().describe("进度摘要（几十字节）"),
        artifact_ref: z.string().optional().describe("已落盘产物绝对路径（正斜杠）"),
        files_touched: z.array(z.string()).optional().describe("本阶段改动的文件"),
        status: z.enum(["blocked"]).optional().describe("blocked＝主动让出"),
        ...wsParam,
        ...asTagParam,
      }),
    },
    async (args: unknown, toolCtx: unknown) => {
      const rt = getRt();
      let principal: Principal | null = null;
      let scopeKeys: string[] = [];
      try {
        principal = requirePrincipal(rt, toolCtx as ToolCtxLike);
        const res = rt.opProgress(principal, args as { task_id: string; summary?: string; artifact_ref?: string; files_touched?: string[]; status?: "blocked"; workspace_root?: string; as_tag?: string }, selfReportFrom(toolCtx as ToolCtxLike));
        const { state_digest, ...payload } = res;
        void state_digest;
        return wrapSuccess(rt, principal, res.state_digest, payload as Record<string, unknown>, "bus_progress");
      } catch (e) {
        return wrapError(rt, principal, scopeKeys, e);
      }
    },
  );

  mcp.registerTool(
    "bus_complete",
    {
      title: "完成任务",
      description: "收尾完成（仅租约持有者）：写终态事件，进委派方 delegated_updates。result_ref 必须是已落盘文件。",
      inputSchema: z.object({
        task_id: z.string().describe("任务 id"),
        result_ref: z.string().describe("结果文件绝对路径"),
        summary: z.string().optional().describe("结果摘要（台账留首 80B）。裁决单若不以裁决词打头，总线会拼【裁决词】P0×n P1×n P2×n <首段或文件名> 在最前"),
        verdict: z.enum(["pass", "revise", "reject"]).optional().describe("裁决词：pass（准）/revise（需修订）/reject（驳）。仅 verdict_required 单可带；revise 须至少 1 条 findings；准/驳不得带 P0/P1"),
        findings: z.array(z.object({ level: z.enum(["P0", "P1", "P2"]), text: z.string(), ref: z.string().optional() })).optional().describe("发现项（≤8 条、每条 ≤120 字）：level＋可执行的一句＋可选检单章节引用。原值落台账行顶层，不挤 80B 摘要"),
        next: z.union([z.object({ kind: z.literal("review") }), z.object({ kind: z.literal("rework"), intent: z.string().optional() })]).optional().describe("接续声明（仅链内单）：{kind:'review'}＝已送检（建复核单）；{kind:'rework', intent?}＝需修订、建返工单退回原执行方。完成方只声明 kind，不填 to/tier——复核方从链配置继承。非链内单带 next 拒；准/驳带 next 拒；round 未满 revise 缺 next 拒"),
        ...wsParam,
        ...asTagParam,
      }),
    },
    async (args: unknown, toolCtx: unknown) => {
      const rt = getRt();
      let principal: Principal | null = null;
      let scopeKeys: string[] = [];
      try {
        principal = requirePrincipal(rt, toolCtx as ToolCtxLike);
        const res = rt.opComplete(principal, args as { task_id: string; result_ref: string; summary?: string; verdict?: "pass" | "revise" | "reject"; findings?: { level: "P0" | "P1" | "P2"; text: string; ref?: string }[]; next?: { kind: "review" } | { kind: "rework"; intent?: string }; workspace_root?: string; as_tag?: string }, selfReportFrom(toolCtx as ToolCtxLike));
        const { state_digest, ...payload } = res;
        void state_digest;
        return wrapSuccess(rt, principal, res.state_digest, payload as Record<string, unknown>, "bus_complete");
      } catch (e) {
        return wrapError(rt, principal, scopeKeys, e);
      }
    },
  );

  mcp.registerTool(
    "bus_fail",
    {
      title: "宣告失败",
      description: "收尾失败（仅租约持有者）：写终态事件与原因，进委派方 delegated_updates.failed。曾持有但 epoch 已变 → LEASE_LOST，不得污染结果。",
      inputSchema: z.object({ task_id: z.string().describe("任务 id"), reason: z.string().describe("失败原因（台账截断 200B）"), ...wsParam, ...asTagParam }),
    },
    async (args: unknown, toolCtx: unknown) => {
      const rt = getRt();
      let principal: Principal | null = null;
      let scopeKeys: string[] = [];
      try {
        principal = requirePrincipal(rt, toolCtx as ToolCtxLike);
        const res = rt.opFail(principal, args as { task_id: string; reason: string; workspace_root?: string; as_tag?: string }, selfReportFrom(toolCtx as ToolCtxLike));
        const { state_digest, ...payload } = res;
        void state_digest;
        return wrapSuccess(rt, principal, res.state_digest, payload as Record<string, unknown>, "bus_fail");
      } catch (e) {
        return wrapError(rt, principal, scopeKeys, e);
      }
    },
  );

  mcp.registerTool(
    "bus_cancel",
    {
      title: "取消任务（级联）",
      description: "仅 delegator 可调；默认级联取消全部子任务；对已终态任务幂等成功（already_cancelled:true）。",
      inputSchema: z.object({ task_id: z.string().describe("任务 id"), reason: z.string().optional().describe("取消原因"), ...wsParam, ...asTagParam }),
    },
    async (args: unknown, toolCtx: unknown) => {
      const rt = getRt();
      let principal: Principal | null = null;
      let scopeKeys: string[] = [];
      try {
        principal = requirePrincipal(rt, toolCtx as ToolCtxLike);
        const res = rt.opCancel(principal, args as { task_id: string; reason?: string; workspace_root?: string; as_tag?: string }, selfReportFrom(toolCtx as ToolCtxLike));
        const { state_digest, ...payload } = res;
        void state_digest;
        return wrapSuccess(rt, principal, res.state_digest, payload as Record<string, unknown>, "bus_cancel");
      } catch (e) {
        return wrapError(rt, principal, scopeKeys, e);
      }
    },
  );

  // ── 点卯制 P2 当值三工具（提案 §5.1）────────────────────────────────────

  mcp.registerTool(
    "bus_seats",
    {
      title: "编制与当值现状（只读）",
      description: "列席位清单（编制）＋当前当值占用现状，点卯选席的数据源。只读。seats.json 读不到/坏 JSON 时正常返回「编制未知」不报错（三分判定）。",
      inputSchema: z.object({ client_cwd: z.string().optional().describe("客户端 cwd（解析层拟案 v2；shim 自动附带）——与全部工具同键保持双 schema 一致性（P2-a）") }),
    },
    async (args: unknown, toolCtx: unknown) => {
      const rt = getRt();
      let principal: Principal | null = null;
      let scopeKeys: string[] = [];
      try {
        void args;
        principal = requirePrincipal(rt, toolCtx as ToolCtxLike);
        const res = rt.opSeats(principal);
        scopeKeys = [...principal.workspace_roots];
        const { state_digest, ...payload } = res;
        return wrapSuccess(rt, principal, state_digest, payload as Record<string, unknown>, "bus_seats");
      } catch (e) {
        return wrapError(rt, principal, scopeKeys, e);
      }
    },
  );

  mcp.registerTool(
    "bus_lease_table",
    {
      title: "在飞租约诊断视图（只读）",
      description: "查「谁正在持什么」：当前被持租的单列表，四字段 task_id/status/lease_owner/lease_expires。默认只列你观测过的工作区；task_id 单查一张单全局可达（撞车诊断最小口径）；all_workspaces=true 跨区全表限编制内席位。查了才付预算（不进骨架档恒附面）。认领前撞车诊断用——先确认后认领，不试错（E2 EV-09 御批落地面）。只读。",
      inputSchema: z.object({
        task_id: z.string().optional().describe("单查：只看这一张单（全局可达）"),
        all_workspaces: z.boolean().optional().describe("跨区全表（默认 false）——限编制内席位（seats.json 编制 agent_id 命中，编制外拒）"),
        client_cwd: z.string().optional().describe("客户端 cwd（解析层拟案 v2；shim 自动附带）——与全部工具同键保持双 schema 一致性（P2-a）"),
      }),
    },
    async (args: unknown, toolCtx: unknown) => {
      const rt = getRt();
      let principal: Principal | null = null;
      let scopeKeys: string[] = [];
      try {
        principal = requirePrincipal(rt, toolCtx as ToolCtxLike);
        const res = rt.opLeaseTable(principal, args as { task_id?: string; all_workspaces?: boolean });
        scopeKeys = [...principal.workspace_roots];
        const { state_digest, ...payload } = res;
        return wrapSuccess(rt, principal, state_digest, payload as Record<string, unknown>, "bus_lease_table");
      } catch (e) {
        return wrapError(rt, principal, scopeKeys, e);
      }
    },
  );

  mcp.registerTool(
    "bus_checkin",
    {
      title: "点卯认领当值",
      description: "认领一个席位的当值（点卯；同席同工作区被占时＝接印，须显式 takeover:true，旧当值移入 superseded 留痕；同席跨工作区并行合法不需 takeover）。席位封号与你 token 不匹配时＝代当，须显式 acting:true（条目记 agent_id=你＋acting=true，面板可见）。tag 缺省由 server 生成（{seal短名}-{YYYYMMDD}-{序号字母}）。workspace 建议传当前工作区根（写入条目 workspace 维度，桥按它路由）。seats.json 不可读或校验未过（V0-V9）→ 拒绝并给可读原因。",
      inputSchema: z.object({
        seat: z.string().describe("要认领的席位名（编制内的 seat）"),
        tag: z.string().optional().describe("当值 tag（可选；省略由 server 生成）"),
        takeover: z.boolean().optional().describe("接印（可选）：同席同工作区被占时必须显式 true"),
        workspace: z.string().optional().describe("本工作区根目录绝对路径（可选但建议传；归一化为 registry key 写入当值条目，多工作区并行/桥路由依据）"),
        acting: z.boolean().optional().describe("代当（可选）：席位封号非你所有时必须显式 true；代当留名留痕（agent_id=调用方＋acting=true）"),
        session_id: z.string().optional().describe("会话 id 自报（P-0 件 0，桥投递的唯一依据）：zcode 读 $env:ZCODE_SESSION_ID、DSH 读 $env:DSH_SESSION_ID；取不到留空＝该条目不可路由（桥跳过不回落）。重复点卯传新值会更新已有条目"),
        client_cwd: z.string().optional().describe("客户端 cwd（解析层拟案 v2；shim 自动附带）——与全部工具同键保持双 schema 一致性（P2-a）"),
      }),
    },
    async (args: unknown, toolCtx: unknown) => {
      const rt = getRt();
      let principal: Principal | null = null;
      let scopeKeys: string[] = [];
      try {
        principal = requirePrincipal(rt, toolCtx as ToolCtxLike);
        let res: { state_digest: unknown } & Record<string, unknown>;
        try {
          res = rt.opCheckin(principal, args as { seat: string; tag?: string; takeover?: boolean; workspace?: string; acting?: boolean; session_id?: string }) as never;
        } catch (e) {
          // P-0 件 3（t-0048 一般 2）：护栏报错文案承诺「重试前会自动 reload」——这里兑现它：
          // DUTY_CONCURRENT_WRITE 一次性自动重试（reload 后重放 op；再撞仍是并发态则照常报错）
          if ((e as BusError).code === "DUTY_CONCURRENT_WRITE") {
            rt.reloadDutyIfChanged();
            res = rt.opCheckin(principal, args as { seat: string; tag?: string; takeover?: boolean; workspace?: string; acting?: boolean; session_id?: string }) as never;
          } else throw e;
        }
        scopeKeys = [...principal.workspace_roots];
        const { state_digest, ...payload } = res as Record<string, unknown> & { state_digest: unknown };
        return wrapSuccess(rt, principal, state_digest as never, payload, "bus_checkin");
      } catch (e) {
        return wrapError(rt, principal, scopeKeys, e);
      }
    },
  );

  mcp.registerTool(
    "bus_checkout",
    {
      title: "挂印释放当值",
      description: "释放自己的一个当值 tag（挂印），席位回空。tag 必须属于调用方。挂印落 duty.released 审计事件（清账批 t-0265 #18：occupancy 变更曾无事件可查）。",
      inputSchema: z.object({ tag: z.string().describe("要释放的当值 tag"), client_cwd: z.string().optional().describe("客户端 cwd（解析层拟案 v2；shim 自动附带）——与全部工具同键保持双 schema 一致性（P2-a）") }),
    },
    async (args: unknown, toolCtx: unknown) => {
      const rt = getRt();
      let principal: Principal | null = null;
      let scopeKeys: string[] = [];
      try {
        principal = requirePrincipal(rt, toolCtx as ToolCtxLike);
        let res: { state_digest: unknown } & Record<string, unknown>;
        try {
          res = rt.opCheckout(principal, args as { tag: string }) as never;
        } catch (e) {
          // P-0 件 3 同款自动重试（护栏文案承诺的兑现，见 bus_checkin 注）
          if ((e as BusError).code === "DUTY_CONCURRENT_WRITE") {
            rt.reloadDutyIfChanged();
            res = rt.opCheckout(principal, args as { tag: string }) as never;
          } else throw e;
        }
        scopeKeys = [...principal.workspace_roots];
        const { state_digest, ...payload } = res as Record<string, unknown> & { state_digest: unknown };
        return wrapSuccess(rt, principal, state_digest as never, payload, "bus_checkout");
      } catch (e) {
        return wrapError(rt, principal, scopeKeys, e);
      }
    },
  );
}

function requirePrincipal(rt: Runtime, toolCtx: ToolCtxLike | undefined): Principal {
  // P-0 件 3 统一钩子：每个工具调用前查 duty.json mtime，变了才整表重读——
  // 桥随时可能写表（挂印/心跳），rt.duty 只在启动 load 一次的旧态会让全部 op 对桥的写入视而不见
  rt.reloadDutyIfChanged();
  const token = toolCtx?.http?.authInfo?.token ?? toolCtx?.authInfo?.token;
  if (!token) throw new BusError("UNAUTHENTICATED", "缺少 Bearer token：联系用户重跑 bus init", {});
  const p = rt.findPrincipal(token);
  if (!p) throw new BusError("UNAUTHENTICATED", "token 无效：联系用户重跑 bus init", {});
  p.last_seen_ms = rt.now();
  return p;
}
