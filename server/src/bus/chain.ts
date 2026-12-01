// 链面域：自主链判定／在飞／幂等／意图拼装／入参校验／工作区定位——B 级拆分 B4（2026-11-28，拟案 v2 §1.4）
// 迁自 createRuntime 闭包（原 module-private，对外面无——不经 bus.ts re-export）。
// 拆分边界（实勘依赖网修正拟案预排）：
// - spawnChainLink **留 bus.ts**：深依赖闭包 emit/finishTerminal（内部工具域，迁出后再议 deps 注入）；
// - sidOfTag 留 bus.ts：薄包装 sessionOfTag（B5 当值查询件未迁）；
// - validate*/ctxOfTask 的 rt 闭包引用改显式 rt2 首参（B2 显式化兑现），调用方传 rt 行为等价。
import { DEFAULTS, type ChainInfo, type Task, type VerdictFinding } from "../store.js";
import { normalizeWorkspaceRoot } from "../workspace.js";
import { BusError } from "./sensitive-gate.js";
import { VERDICT_CN, isTerminal } from "./util.js";
import type { CompleteArgs, DelegateArgs, Runtime, WorkspaceCtx } from "../bus.js";
import type { Principal } from "../store.js";

/** 链单判定（§3.3.8/§3.3.9 共用判据）：带 chain 即链单（与终态无关，调用方各自补终态判）。
 *  催办单不带 chain，天然不算（§3.6 末段）。 */
export function isChainLink(t: Task): boolean {
  return t.chain !== undefined;
}

/** 同 root 在飞接续单（§3.3.9 链单独立上限）：只数非终态、root_id 相同者。 */
export function chainInflightOf(ctx: WorkspaceCtx, rootId: string, exceptTaskId?: string): Task[] {
  const out: Task[] = [];
  for (const t of ctx.tasks.values()) {
    if (isTerminal(t.status)) continue;
    if (t.chain === undefined) continue;
    if (t.chain.root_id !== rootId) continue;
    if (exceptTaskId !== undefined && t.task_id === exceptTaskId) continue;
    out.push(t);
  }
  return out;
}

/** 代建幂等键（§四⑲）：同账里已有 chain_via.from === 源单 的接续单 → 不再建第二张。
 *  崩溃窗口（事件已落、台账未落）重放补账后会再走一次完成路径，此处挡住重复建单。 */
export function existingLinkOf(ctx: WorkspaceCtx, sourceTaskId: string): Task | null {
  for (const t of ctx.tasks.values()) {
    if (t.chain_via !== undefined && t.chain_via.from === sourceTaskId) return t;
  }
  return null;
}

/** 发现项各级条数（回执头 P0×n P1×n P2×n）。原 verdict 面纯函数，assembleChainIntent 亦用——
 *  先随 B4 迁此共享（B6 verdict 面迁出时经 chain.ts 复用）。 */
export function countFindings(fs0: VerdictFinding[] | undefined): { P0: number; P1: number; P2: number } {
  const c = { P0: 0, P1: 0, P2: 0 };
  for (const f of fs0 ?? []) if (f && (f.level === "P0" || f.level === "P1" || f.level === "P2")) c[f.level] += 1;
  return c;
}

/** 链意图拼装（§3.8 末段）：角色／第几环／源单与检单位置／逐条发现项／acceptance 原文＋
 *  「裁决只对这几条负责」／完成时该怎么回／认领建议。**dsh 与 kimi 不读 zcode 侧 SKILL，
 *  协议必须随单走**——本函数产出的文案就是协议本体，改文案等于改协议。 */
export function assembleChainIntent(params: {
  kind: "review" | "rework";
  source: Task;
  chain: ChainInfo;
  findings?: VerdictFinding[];
  reworkIntent?: string;
}): string {
  const { kind, source, chain } = params;
  const isReview = kind === "review";
  const lines: string[] = [];
  const role = isReview
    ? chain.round > 0
      ? "复检（复核）"
      : "首检（复核）"
    : "返工（第 " + chain.round + " 轮／限 " + chain.max_rounds + " 轮）";
  lines.push("【自主链·接续·" + role + "】源单 " + source.task_id + (isReview ? " 已完成，转你复核" : " 复核判需修订，转你返工"));
  lines.push("链主 " + (chain.owner_tag ?? chain.owner_sid ?? chain.owner_agent ?? "（未记）") + "｜复核方 " + chain.reviewer_to + (chain.reviewer_tier !== undefined ? "（" + chain.reviewer_tier + "）" : "") + "｜root " + chain.root_id + "｜round " + chain.round + "/" + chain.max_rounds);
  if (!isReview && params.reworkIntent !== undefined && params.reworkIntent.trim() !== "") {
    lines.push("【返工范围】" + params.reworkIntent.trim());
  }
  const fnd = params.findings ?? [];
  if (fnd.length > 0) {
    const c = countFindings(fnd);
    lines.push("【发现项】P0×" + c.P0 + " P1×" + c.P1 + " P2×" + c.P2);
    for (const f of fnd) lines.push("- [" + f.level + "] " + f.text + (f.ref !== undefined ? "（" + f.ref + "）" : ""));
  }
  const srcRef = source.result_ref ?? "";
  if (srcRef !== "") lines.push("【源单产物/回执】" + srcRef);
  if (chain.acceptance !== undefined && chain.acceptance.length > 0) {
    lines.push("【验收判据】**裁决只对这几条负责**（源单声明，原文沿用）：");
    chain.acceptance.forEach((a, i) => lines.push(String(i + 1) + ". " + a));
  }
  if (isReview) {
    lines.push("【完成时】bus_complete(task_id, result_ref=<绝对路径>, verdict: pass|revise|reject, findings: [{level,text,ref?}], summary)；本单已置 verdict_required=true（缺 verdict 会被拒）。");
    lines.push(chain.round >= chain.max_rounds
      ? "【接续】本单是末检（round 已满）：revise 不必带 next（链终候裁，转御裁）；准/驳更不得带 next。"
      : "【接续】判需修订时带 next: {kind:'rework'}（轮未满必须带——否则链会静默断在「需修订」）；准/驳不得带 next。");
  } else {
    lines.push("【完成时】bus_complete(task_id, result_ref=<绝对路径>, summary)；返工单完成**必须**带 next: {kind:'review'}（总线据此建复核单）。本单不带 verdict（不是裁决单）。");
  }
  lines.push("【认领】本单由总线代建（created 行 agent_id=system），定向给你的会话；认领请带 lease_ms=3600000（单位毫秒＝1 小时，防 3.6 秒断租），长轮次每 5 分钟 bus_progress 续约。");
  return lines.join("\n");
}

/** bus_delegate 侧链入参校验（§3.2/⑮）：auto_next 只能设首单；开链必填 reviewer 且总闸放行。
 *  通过则返回 null（具体 ChainInfo 在 opDelegate 里拼——需 sessionTag/sid 与 taskId）。 */
export function validateDelegateChainArgs(rt2: Runtime, p: Principal, args: DelegateArgs, ctx: WorkspaceCtx): void {
  const wantsChain = args.auto_next === true;
  if (args.reviewer !== undefined && !wantsChain) {
    throw new BusError("VALIDATION_ERROR", "reviewer 只在开自主链时声明（须同时 auto_next:true）——普通单的复核方由人工派单时在 to/review_tier 里指定", { field: "reviewer" });
  }
  if (args.acceptance !== undefined) {
    if (!Array.isArray(args.acceptance)) throw new BusError("VALIDATION_ERROR", "acceptance 必须是字符串数组", { field: "acceptance" });
    if (args.acceptance.length > DEFAULTS.chainAcceptanceMax) {
      throw new BusError("VALIDATION_ERROR", "acceptance 最多 " + DEFAULTS.chainAcceptanceMax + " 条（现 " + args.acceptance.length + " 条）：判据要能逐条核，多了等于没有", { field: "acceptance", got: args.acceptance.length, max: DEFAULTS.chainAcceptanceMax });
    }
    for (const [i, a] of args.acceptance.entries()) {
      if (typeof a !== "string" || a.trim() === "") throw new BusError("VALIDATION_ERROR", "acceptance[" + i + "] 必须是非空字符串（条条可检）", { field: "acceptance[" + i + "]" });
    }
  }
  if (!wantsChain) return;
  if (!rt2.autoChain) {
    throw new BusError("VALIDATION_ERROR", "自主链总闸已关（config.json auto_chain:false）：拒绝 auto_next。要开链请删该键后 bus restart；要委派请用普通单再人工接力", { auto_chain: false, field: "auto_next" });
  }
  if (args.parent_id !== undefined) {
    const parent = ctx.tasks.get(args.parent_id);
    if (parent !== undefined && parent.chain !== undefined) {
      throw new BusError("VALIDATION_ERROR", "auto_next 只能设在首单：" + args.parent_id + " 已是链内单（root=" + parent.chain.root_id + "），后续单由总线代建继承链配置，不接受中途重开", { field: "auto_next", parent_id: args.parent_id, root_id: parent.chain.root_id });
    }
    throw new BusError("VALIDATION_ERROR", "auto_next 只能设在首单（不能带 parent_id）：链必须从一张无父单开起", { field: "auto_next", parent_id: args.parent_id });
  }
  if (args.reviewer === undefined || typeof args.reviewer !== "object" || typeof args.reviewer.to !== "string" || args.reviewer.to.trim() === "") {
    throw new BusError("VALIDATION_ERROR", "开自主链必须同时声明 reviewer: {to, tier?}——复核方由链主定，一次声明全链继承（含复检同检方）。完成方只声明 next.kind，不得自填复核方", { field: "reviewer" });
  }
  const target = rt2.principals.principals.find((x) => x.agent_id === args.reviewer!.to);
  if (target === undefined) {
    const known = rt2.principals.principals.map((x) => x.agent_id).sort();
    throw new BusError("UNKNOWN_AGENT", "reviewer.to 必须是已知 agent_id：" + args.reviewer.to + "（bus_seats 可查在编名单）", { field: "reviewer.to", got: args.reviewer.to, known_agents: known });
  }
  if (target.agent_id === args.to && target.agent_id !== p.agent_id) {
    throw new BusError("VALIDATION_ERROR", "reviewer.to 不能是本次受派方本身（" + target.agent_id + "）——自己审自己等于无检。复核方须为第三方，或由链主自营复核（reviewer.to=链主）", { field: "reviewer.to", got: target.agent_id, to: args.to });
  }
}

/** 任务所属 WorkspaceCtx（按 workspace_root 归一 key 反查；找不到回退首个工作区——单工作区常态）。 */
export function ctxOfTask(rt2: Runtime, task: Task): WorkspaceCtx {
  const key = normalizeWorkspaceRoot(task.workspace_root).key;
  const hit = rt2.ws.get(key);
  if (hit !== undefined) return hit;
  const first = [...rt2.ws.values()][0];
  if (first === undefined) throw new BusError("WORKSPACE_AMBIGUOUS", "任务所属工作区未注册（无法定位链上下文）", { workspace_root: task.workspace_root });
  return first;
}

/** bus_complete 侧链入参校验（⑬⑭⑮）：next 合法性、轮次语义、复核方自检。**先于任何状态改写**。 */
export function validateCompleteChainArgs(rt2: Runtime, task: Task, args: CompleteArgs, p: Principal): void {
  const next = args.next;
  const chain = task.chain;
  // ㉘（批 1b·v4 §3.7 阻塞态）：链内单 blocked → 不建后续、不计轮、不催办。总线对 blocked 单
  // 只认终局回收（A10）——带 next 视为对阻塞单强行续链，拒且报错可行动（状态改写前抛＝无半截终态）。
  // 修红单 t-0205（P2-1，检单 §三）：**本分支为防御性不可达**——blocked 必然 lease_owner=undefined
  // （让出语义），opComplete 一进来 checkLeaseOwnerEpoch 即抛 LEASE_LOST，真闸是租约闸；生产路径
  // 到不了这里。保留不删＝双读语义（入参层独立可测），后人勿当作「第二道生产闸」。
  if (next !== undefined && task.status === "blocked") {
    throw new BusError("VALIDATION_ERROR", "本单处于阻塞态（blocked）：不建后续、不计轮、不催办——先解除阻塞（progress 解除或等 A10 到期回收并回报链主）再收尾续链", { field: "next", task_id: task.task_id, status: task.status });
  }
  if (next !== undefined) {
    const kind = (next as { kind?: unknown } | null | undefined)?.kind;
    if (next === null || typeof next !== "object" || (kind !== "review" && kind !== "rework")) {
      throw new BusError("VALIDATION_ERROR", "next.kind 只接受 \"review\" 或 \"rework\"（现 " + String(kind) + "）", { field: "next.kind", got: kind });
    }
    if (chain === undefined) {
      throw new BusError("VALIDATION_ERROR", "本单不在自主链内（没有 chain 字段）：带 next 会被读成「要总线接着派单」但链配置无从继承。要接力请用 bus_delegate 派下一单；要开链请在首单用 bus_delegate(auto_next:true, reviewer:{to,tier})", { field: "next", task_id: task.task_id });
    }
    if (!rt2.autoChain) {
      throw new BusError("VALIDATION_ERROR", "自主链总闸已关（config.json auto_chain:false）：拒绝一切 next。要开闸请删该键后 bus restart；本次请人工 bus_delegate 派下一单", { auto_chain: false, field: "next" });
    }
    if (args.verdict === "pass" || args.verdict === "reject") {
      throw new BusError("VALIDATION_ERROR", "裁决「" + VERDICT_CN[args.verdict] + "」是链终，不得带 next（自相矛盾声明：既终结又要续链）。要续链请改 verdict: revise", { field: "next", task_id: task.task_id, verdict: args.verdict });
    }
    const looksLikeReview = task.verdict_required === true;
    if (looksLikeReview && kind === "review") {
      throw new BusError("VALIDATION_ERROR", "本单是复核单（verdict_required）：复核单完成后只能 next:{kind:'rework'}（退回返工）或不带 next（链终）——再送检一次等于自己复检自己", { field: "next.kind", task_id: task.task_id });
    }
    if (!looksLikeReview && kind === "rework") {
      throw new BusError("VALIDATION_ERROR", "本单不是复核单：next:{kind:'rework'} 只有复核单能声明（退回返工需要有「被退回方」）。工作单/返工单完成请用 next:{kind:'review'}", { field: "next.kind", task_id: task.task_id });
    }
    if (kind === "review" && chain.reviewer_to === p.agent_id) {
      throw new BusError("VALIDATION_ERROR", "链配置的复核方就是你本人（" + p.agent_id + "）：总线代建复核单会让你自己审自己。这是链主声明错了 reviewer（或本条不该带 next）——报链主改派：以 reviewer.to=第三方重开链，或本次不带 next 收尾", { field: "next", task_id: task.task_id, reviewer_to: chain.reviewer_to, completer: p.agent_id });
    }
    // ⑱ 链单独立上限（§3.3.9）：在飞接续单已到上限 → **终态之前**就拒（可行动报错），
    // 不能等到 spawnChainLink 里抛（那里已落终态，只能降级成告警，调用方看不到）。
    const inflightNow = chainInflightOf(ctxOfTask(rt2, task), chain.root_id, task.task_id);
    if (inflightNow.length >= DEFAULTS.chainMaxLinks) {
      throw new BusError("DELEGATION_LIMIT_EXCEEDED", `链单上限：root ${chain.root_id} 已有 ${inflightNow.length} 张在飞接续单（上限 ${DEFAULTS.chainMaxLinks}）——同链接续单超限说明链在空转，请先收敛既有单或急停（cancel 首单级联认链）`, { field: "next", root_id: chain.root_id, inflight: inflightNow.length, limit: DEFAULTS.chainMaxLinks });
    }
    if (kind === "rework" && chain.round >= chain.max_rounds) {
      throw new BusError("VALIDATION_ERROR", "round 已满（" + chain.round + "/" + chain.max_rounds + "）：链不再接受返工单建单。末检仍需修订时**不要带 next**（法定路径：链终候裁，转御裁）——带 next 会被丢弃且你无从得知", { field: "next", task_id: task.task_id, round: chain.round, max_rounds: chain.max_rounds });
    }
    return;
  }
  if (chain === undefined) return;
  // ㉔「关闸不伤在飞单」：总闸关＝链冻结，在飞单按普通单收尾（不强求 next）——否则关闸即把
  // 在飞链单卡死在「必须带 next 但带 next 又被拒」的夹缝里，成了关闸反而炸链。
  if (!rt2.autoChain) return;
  if (args.verdict === "revise" && chain.round < chain.max_rounds) {
    throw new BusError("VALIDATION_ERROR", "本单是复核单且 round 未满（" + chain.round + "/" + chain.max_rounds + "）：判 revise 必须带 next:{kind:'rework'}，否则链会静默断在「需修订」——链主以为还在跑。若确要终止链，请改 verdict 为 reject（明确驳）", { field: "next", task_id: task.task_id, verdict: args.verdict, round: chain.round, max_rounds: chain.max_rounds });
  }
  if (task.verdict_required !== true && args.verdict === undefined) {
    throw new BusError("VALIDATION_ERROR", "本单是链内非裁决单：完成后必须带 next:{kind:'review'}（总线据此建复核单），否则链会断在「活干完了没人检」。若确要终止链，请先 bus_fail 或在 summary 说明后请链主急停", { field: "next", task_id: task.task_id });
  }
}
