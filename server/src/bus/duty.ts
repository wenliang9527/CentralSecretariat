// 当值查询域：as_tag 校验链／duty+池双源 sid 解析／跨记录一致性检查——B 级拆分 B5（2026-11-28，拟案 v2 §1.4）
// 迁自 createRuntime 闭包（原 module-private，对外面无——不经 bus.ts re-export）。
// rt 闭包引用改显式 rt2 首参（B2 显式化兑现），调用方传 rt 行为等价。
// 留 bus.ts：opCheckin/opCheckout/opPoolCheckin（emit/emitActivated/emitReleased 消费者——状态机核心区）；
// emitActivated/emitReleased（深依赖 resolveAndObserve+emit）；checkLeaseSession（lease 校验件，紧贴 op 层）。
import { listPools, normalizePoolWsKey } from "../pool.js";
import { normalizeWorkspaceRoot } from "../workspace.js";
import { BusError } from "./sensitive-gate.js";
import type { Runtime, WorkspaceCtx } from "../bus.js";
import type { Principal } from "../store.js";

/** duty/池双源 sessionTag → sid。duty 先（宰相层语义）；池按 workspace_key 归一过滤（scoped 优先，
 *  未命中回退全池——tag 全局唯一时兜底）。 */
export function sessionOfTag(rt2: Runtime, tag: string, wsKey?: string, agentId?: string): string | null {
  const d = rt2.duty.duty.find((e) =>
    e.tag === tag &&
    (agentId === undefined || e.agent_id === agentId) &&
    (wsKey === undefined || !e.workspace || normalizeWorkspaceRoot(e.workspace).key === wsKey));
  if (d?.session_id) return String(d.session_id);
  const pools = listPools(rt2.home);
  const scoped = wsKey !== undefined ? pools.filter((p) => normalizePoolWsKey(p.workspace_key) === wsKey) : [];
  for (const pool of [...scoped, ...pools]) {
    const occ = pool.occupancy.find((o) =>
      (o.seat === tag || o.tag === tag) &&
      (agentId === undefined || o.agent_id === agentId) &&
      !!o.session_id);
    if (occ?.session_id) return String(occ.session_id);
  }
  return null;
}

/** duty/池跨记录源 sid 一致性检查（P2-1 数据源治理，t-0337 左相连带面＋2026-11-28 常政御批
 *  「按右相方式处理」；判据粒度 t-0339 左相 L1 P2-1 修订为**按席配对**）。返回提示句或
 *  undefined。**软警告不拒单**；判据层优先级不动——to_sid 单语义下 duty tag 认领被
 *  CLAIM_SESSION_MISMATCH 拦是 t-0142 护栏设计语义，治数据不治判据。
 *  按席配对的理由（左相 t-0339 §1.4 实证）：agent 级聚合会把「同一 agent 两个不同席各用
 *  各的合法现役会话」误报成割裂（宰相制常态——全局席＋池席双持），且旧修法句「全局席与
 *  池席都刷」在该形态下会毁掉另一窗口的路由。真病＝**同一席**被 duty 与池双记且 sid 无交集
 *  （opCheckin 现行路径不产生此形态——池前缀席被 poolEarly 截走不落 duty；此判据防的是
 *  历史遗留数据与未来写入路径回归，「无病不报」）。 */
export function sidRecordConflictHint(rt2: Runtime, agentId: string, wsKey: string | undefined): string | undefined {
  if (wsKey === undefined) return undefined;
  const wsOf = (w: unknown): string | undefined =>
    typeof w === "string" && w.trim() !== "" ? normalizeWorkspaceRoot(w).key : undefined;
  const dutyBySeat = new Map<string, Set<string>>();
  for (const d of rt2.duty.duty) {
    if (d.agent_id !== agentId || !d.session_id || wsOf(d.workspace) !== wsKey) continue;
    const set = dutyBySeat.get(d.seat) ?? new Set<string>();
    set.add(String(d.session_id));
    dutyBySeat.set(d.seat, set);
  }
  const poolBySeat = new Map<string, Set<string>>();
  for (const pl of listPools(rt2.home)) {
    if (normalizePoolWsKey(pl.workspace_key) !== wsKey) continue; // 同工作区限定（跨项目并行会话不误伤）
    for (const o of pl.occupancy) {
      if (o.agent_id !== agentId || !o.session_id) continue;
      const set = poolBySeat.get(o.seat) ?? new Set<string>();
      set.add(String(o.session_id));
      poolBySeat.set(o.seat, set);
    }
  }
  const conflicts: string[] = [];
  for (const [seat, dutySet] of dutyBySeat) {
    const poolSet = poolBySeat.get(seat);
    if (poolSet === undefined) continue; // 仅单侧有记录＝无矛盾可言
    if ([...dutySet].some((s) => poolSet.has(s))) continue; // 有共同 sid＝基本一致
    conflicts.push(`${seat}：duty=${[...dutySet].join("、")}｜池=${[...poolSet].join("、")}`);
  }
  if (conflicts.length === 0) return undefined;
  return `检测到同席位在 duty 与池的会话记录不一致且两侧无交集——${conflicts.join("；")}；若你即现役会话，请用当前会话 id 重新点卯刷新该席记录后再试`;
}

/** 报错排查线索（信息性枚举，非判据——t-0339 L1 P2-3 吸收的伴生拆分）：agent 级枚举 duty/池
 *  两侧 sid。CLAIM_SESSION_MISMATCH 拒单时帮 agent 看到记录实况；不做「割裂」判定（两席各用
 *  各的会话属宰相制常态，判据面在 sidRecordConflictHint 按席配对）。正文不枚举（t-0339 P2-3：
 *  sid 只进 details 机器可读，单次拒单省 ~265B 重复）。 */
export function sidRecordDutyPoolSids(rt2: Runtime, agentId: string, wsKey: string | undefined): string | undefined {
  if (wsKey === undefined) return undefined;
  const wsOf = (w: unknown): string | undefined =>
    typeof w === "string" && w.trim() !== "" ? normalizeWorkspaceRoot(w).key : undefined;
  const dutySids = [...new Set(rt2.duty.duty
    .filter((d) => d.agent_id === agentId && d.session_id && wsOf(d.workspace) === wsKey)
    .map((d) => String(d.session_id)))];
  const poolSids = [...new Set(listPools(rt2.home)
    .filter((pl) => normalizePoolWsKey(pl.workspace_key) === wsKey)
    .flatMap((pl) => pl.occupancy.filter((o) => o.agent_id === agentId && o.session_id).map((o) => String(o.session_id))))];
  if (dutySids.length === 0 || poolSids.length === 0) return undefined;
  return `duty=${dutySids.join("、")}｜池=${poolSids.join("、")}`;
}

/** as_tag 校验链：必须本 agent 已 checkin 的活跃当值 tag → 返回之；未传返回 undefined；冒用/失效 → UNKNOWN_SESSION。
 *  P-b 池双源（t-0043 件 B）：as_tag=池席名 → 查池 occupancy（该 agent 领的席）——池席 as_tag 即席名本身，
 *  不经 generateTag seal 链；不扩则池席传 as_tag 即 UNKNOWN_SESSION（宽限语义「提供了就必须合法」）＝池席寸步难行。 */
export function sessionTagOf(rt2: Runtime, p: Principal, asTag: string | undefined, workspaceRoot?: string): string | undefined {
  if (asTag === undefined) return undefined; // 不传＝旧语义（无 session_tag）
  if (typeof asTag !== "string" || asTag === "") throw new BusError("UNKNOWN_SESSION", "as_tag 必须为非空字符串", { field: "as_tag", got: asTag });
  const entry = rt2.duty.duty.find((d) => d.tag === asTag);
  if (entry && entry.agent_id === p.agent_id) return entry.tag;
  // 池双源：池席名（或池 occupancy 的 tag）属本 agent → 放行，返回池席名（session_tag 落台账＝池席名）。
  // **按项目绑定**（t-0060 §四，常政 2026-11-18 裁定乙）：池席是项目编制非人的属性——PX 领的池席
  // 不得认领 PY 任务（workspaceRoot 可比时按 pool.workspace_key 归一过滤；未传＝无法比对，宽限放行，
  // 归因靠台账 workspace 字段）。归一走 normalizePoolWsKey（含 realpath，t-0061 §三：与点卯侧同一收口，
  // junction/尾斜杠/点段形态不再误拒）
  const wsNorm = workspaceRoot ? normalizePoolWsKey(workspaceRoot) : undefined;
  for (const pool of listPools(rt2.home)) {
    if (wsNorm !== undefined && pool.workspace_key.toLowerCase() !== wsNorm) continue;
    const occ = pool.occupancy.find((o) => o.agent_id === p.agent_id && (o.seat === asTag || o.tag === asTag));
    if (occ !== undefined) return occ.seat;
  }
  // 配套三件之三（P-c，排产单批次⑤；参议 t-0041 一般 2.5）：报错给出「你当前可用 tag 是 X」
  const avail = availableTagsOf(rt2, p, workspaceRoot);
  const hint = avail.length > 0 ? `你当前可用 tag：${avail.join("、")}` : "你当前无任何当值 tag（先 bus_checkin 点卯认席）";
  throw new BusError("UNKNOWN_SESSION", `as_tag 不是你已 checkin 的活跃当值 tag：${asTag}。${hint}（先 bus_checkin 点卯；注意 checkout/接印会使旧 tag 失效）`, { field: "as_tag", as_tag: asTag, available_tags: avail });
}

/** P-3 必要前置（项目本位 v1.1 批③，堂议 t-0114 己-1）：session_tag 解析来源判定。
 *  agent_id 分不出宰相层与池席（t-0113 seq 645 实证：同 agent 同持右相＋池中书）——按解析来源判：
 *  duty.json 命中＝宰相层；池 occupancy 命中＝项目班子。判据与 sessionTagOf 同源（duty 先、池后、
 *  ws 归一过滤同款）；undefined＝未传 as_tag 或两边皆未命中（此时不判层，P-3 不拦）。 */
export function sessionTagSourceOf(rt2: Runtime, p: Principal, asTag: string | undefined, workspaceRoot?: string): "duty" | "pool" | undefined {
  if (asTag === undefined) return undefined;
  const dutyHit = rt2.duty.duty.find((d) => d.tag === asTag && d.agent_id === p.agent_id);
  if (dutyHit) return "duty";
  const wsNorm = workspaceRoot ? normalizePoolWsKey(workspaceRoot) : undefined;
  for (const pool of listPools(rt2.home)) {
    if (wsNorm !== undefined && pool.workspace_key.toLowerCase() !== wsNorm) continue;
    const occ = pool.occupancy.find((o) => o.agent_id === p.agent_id && (o.seat === asTag || o.tag === asTag));
    if (occ !== undefined) return "pool";
  }
  return undefined;
}

export function availableTagsOf(rt2: Runtime, p: Principal, workspaceRoot?: string): string[] {
  const tags = rt2.duty.duty.filter((d) => d.agent_id === p.agent_id).map((d) => d.tag);
  const wsNorm = workspaceRoot ? normalizePoolWsKey(workspaceRoot) : undefined;
  for (const pool of listPools(rt2.home)) {
    if (wsNorm !== undefined && pool.workspace_key.toLowerCase() !== wsNorm) continue;
    for (const o of pool.occupancy) {
      if (o.agent_id !== p.agent_id) continue;
      for (const t of [o.seat, o.tag]) {
        if (typeof t === "string" && t !== "" && !tags.includes(t)) tags.push(t);
      }
    }
  }
  return tags;
}
