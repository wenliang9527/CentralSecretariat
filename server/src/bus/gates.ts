// 闸面域：复核类软提醒族＋链单闸警告行共用件——B 级拆分 B3（2026-11-28，拟案 v2 §1.4）
// 迁自 createRuntime 闭包（原 module-private，对外面无——不经 bus.ts re-export）。
// B2 已把闭包可变态收拢为 st：本族函数原引用闭包 rt 处改显式 rt2 首参（与 pushAggregateWarning
// 原形态归一），调用方（opDelegate/spawnChainLink）传 rt——行为等价。
import type { Task } from "../store.js";
import type { Runtime, WorkspaceCtx } from "../bus.js";

/** ㉙（批 1b·v4 §四 软约束）：建单意图命中复核类措辞却未声明 verdict_required → 记告警不拒单。
 *  落 reconcile_warnings（现算展示面，opStatus/SK 随附；非机器闸——章程多条款为纪律同款哲学，
 *  硬闸是 ⑮/⑭ 的显式入参校验，此处只提醒链主「要裁决要显式声明」）。
 *  修红单 t-0205（P1-1，检单 §一）：告警形态两改——
 *  ① **前缀带 [工作区key]**：visibleWarningsOf（bus.ts）的 scope 闸对 `[` 开头行取首个 `]` 前内容
 *     当工作区 key 前缀比对 scopeKeys——旧形态 `[㉙建单提醒]` 被当 key「㉙建单提醒」恒滤掉＝
 *     内存有、bus_status 永不可见（探针 56 次复核类建单可见 0 条）；带真 key 后经 scope 闸可见。
 *  ② **按工作区聚合成一条计数行**（同类重犯只改计数与「最近单号」，不追加新行——治无界累积：
 *     旧形态 40 次建单 40 条无上限；聚合后恒 1 条/工作区，同「外置载荷水合失败」聚合惯例）。
 *  单号溯源走台账（最近单号点进行内，intent 可查），不在告警面堆单号。
 *  v4（t-0322 左相 P2-2·DT 预算）：㉙ 与检级触发面重叠 54/165、同挂双行 579B——两缺陷受众与
 *  修复动作不同（语义不合并），但**同一行带两个独立计数**（行内分段保留计数信息，最坏形态 DT 减半；t-0328 复检 P2-2 第三段并入后三计数——加行必先过 DT 预算断言 acc-50⑭；
 *  行名保留 ㉙ 代号供文档/台账 grep 续链）。
 *  t-0441（2026-12-04 御裁「准」，左相堂议卷）：主判据换结构字段（acceptance/review_tier 非空，
 *  见 nudgeReviewIntentWarning 行内注）——词表精度 8/28 实证不可作主判据，降级补充触发面。 */
const REVIEW_INTENT_RE = /(复核|复审|审查|检单|复检|送检|会审|verdict|review)/i;
const NUDGE_REVIEW_MERGED = "复核类提醒（㉙＋检级）：";
export function nudgeReviewMergedWarning(rt2: Runtime, ctx: WorkspaceCtx, task: Task, which: "verdict" | "tier" | "tierVerdict"): void {
  const tag = `[${ctx.key}] ${NUDGE_REVIEW_MERGED}`;
  const idx = rt2.reconcileWarnings.findIndex((w) => w.startsWith(tag));
  const m = idx >= 0 ? /未声明 verdict_required (\d+) 次／缺检级字段标记 (\d+) 次／检级单缺裁决 (\d+) 次/.exec(rt2.reconcileWarnings[idx]!) : null;
  let nV = m ? Number(m[1]) : 0;
  let nT = m ? Number(m[2]) : 0;
  let nD = m ? Number(m[3]) : 0;
  if (which === "verdict") nV += 1;
  else if (which === "tier") nT += 1;
  else nD += 1;
  // t-0328 复检 P2-2：第三计数段（检级单缺裁决）并入本行——独立行形态每工作区 +300B、三工作区
  // overlap 2669B 破 acc-35 门（父 1760），且台账历史 54 张缺 vr 中 46 张同时命中复核类措辞＝
  // 两行说同一句修复话（信息重复、动作重复、预算翻倍）。三段一行行内 ~+28B。
  const line = `${tag}复核类建单缺漏聚合：未声明 verdict_required ${nV} 次／缺检级字段标记 ${nT} 次／检级单缺裁决 ${nD} 次（最近 ${task.task_id}）——裁决请重派并显式 verdict_required:true（检级单缺裁决＝裁决落不了台账）；检级请带 review_tier 字段＋[复核:L*] 标记；L0 档可略；软提醒不拒单`;
  if (idx >= 0) rt2.reconcileWarnings[idx] = line;
  else rt2.reconcileWarnings.push(line);
}
export function nudgeReviewIntentWarning(rt2: Runtime, ctx: WorkspaceCtx, task: Task): void {
  if (task.verdict_required === true) return;
  // t-0441 裁决面口径（左相堂议卷 §4.5，2026-12-04 常政终裁「准」）：主判据从 intent 词表换
  // **结构字段**——`acceptance` 非空 ‖ `review_tier` 非空 ⇒ 未声明 vr 即提醒（词表精度 8/28：
  // 命中 28 张里 20 张是正文顺带提及、另有 11 张真复核单在词表外——自由文本不可机检，章程 §8.7）。
  // 词表降级为补充触发面（软面不拒单，覆盖「既无字段也无验收判据但措辞是真复核单」的残余面）。
  const structural = (Array.isArray(task.acceptance) && task.acceptance.length > 0) || task.review_tier !== undefined;
  if (!structural && !(typeof task.intent === "string" && REVIEW_INTENT_RE.test(task.intent))) return;
  nudgeReviewMergedWarning(rt2, ctx, task, "verdict");
}
// 复核标记↔review_tier 双向闸的反向支（软提醒）v2——t-0321 左相 P2-4 修法：触发面从「有字段
// 无标记」扩为「复核类措辞且（缺字段或缺标记）」（t-0282 原形「措辞＋无标记＋无字段」47/164 张
// 原判据两头沉默——立项要治的第一犯）。
// v4 scanText 参数（t-0322 P2-1）：链返工单的 intent 机器模板恒含「复核方」样板——按判据每次都
// 命中＝无意义噪音；调用方可传自由文本（findings/reworkIntent）作为触发面与标记判据的扫描域，
// 样板不计入。opDelegate 不传＝照旧扫 task.intent。
export const REVIEW_TAG_GATE_RE = /\[复核:\s*(?:L0|L1s|L1|L2)/;
export function pushAggregateWarning(rt2: Runtime, tag: string, countRe: RegExp, body: (n: number) => string): void {
  const idx = rt2.reconcileWarnings.findIndex((w) => w.startsWith(tag));
  if (idx >= 0) {
    const m = countRe.exec(rt2.reconcileWarnings[idx]!);
    rt2.reconcileWarnings[idx] = `${tag}${body(m ? Number(m[1]) + 1 : 1)}`;
  } else {
    rt2.reconcileWarnings.push(`${tag}${body(1)}`);
  }
}
// 链单闸警告行——写（spawnChainLink）/清（opCancel 撤链）/反解（stallWarningsOf 链断聚合）三处
// 共用构造与解析（t-0327 左相 P3-1：格式耦合实为三处，v4 注释只声明了双处、opCancel 一处漏记且
// 不锚前缀——成对提出后改文案只动这里；P3-2 所指旧注释在 cac6d42 已随合并行重构移除，检索零命中）。
export function chainGateTagOf(wsKey: string, sourceId: string, kind: string): string {
  return `[${wsKey}] 敏感门链单：源 ${sourceId} → ${kind}｜`;
}
export function parseChainGateLine(line: string): { wsKey: string; sourceId: string } | null {
  const m = /^\[(.+?)\] 敏感门链单：源 (t-\S+) → \S+｜/.exec(line);
  return m ? { wsKey: m[1]!, sourceId: m[2]! } : null;
}
// t-0327 左相附记（检单 §八，不计 P 计数）：检级单（review_tier 非空）未声明 verdict_required
// ——裁决落不了台账（delegated_updates.verdict 空，lessons §13 类统计把 L1/L2 检单算成「无裁决」；
// t-0327 本身即活例）。同族软提醒不拒单（L0-self 自检档可能不需要裁决）。v4.1 吸收落地；
// t-0328 复检 P2-2：从独立聚合行并入合并行第三计数段（独立行三工作区 overlap 2669B 破门——
// 见 nudgeReviewMergedWarning 行内注）。
export function nudgeTierVerdictWarning(rt2: Runtime, ctx: WorkspaceCtx, task: Task): void {
  if (task.review_tier === undefined || task.verdict_required === true) return;
  nudgeReviewMergedWarning(rt2, ctx, task, "tierVerdict");
}
export function nudgeReviewTierTagWarning(rt2: Runtime, ctx: WorkspaceCtx, task: Task, scanText?: string): void {
  const text = scanText ?? task.intent;
  if (typeof text !== "string") return;
  const hasTag = REVIEW_TAG_GATE_RE.test(text);
  const missing: string[] = [];
  if (task.review_tier === undefined) missing.push("review_tier 字段");
  if (!hasTag) missing.push("[复核:L*] 标记");
  if (missing.length === 0) return; // 双全＝规范单
  // 触发面（P2-4）：复核类措辞（含 verdict 面㉙ 的判据域）或已有字段（②类有字段无标记）——
  // 纯无措辞无字段无标记的普通单不提醒（零误伤）。
  if (!REVIEW_INTENT_RE.test(text) && task.review_tier === undefined) return;
  nudgeReviewMergedWarning(rt2, ctx, task, "tier");
}
