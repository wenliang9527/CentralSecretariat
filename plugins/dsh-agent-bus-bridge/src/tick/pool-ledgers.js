// pool-ledgers.js — 池占用派生账本（点卯即活 P-c，常政 2026-12-07 立项「热乎开始」）。
//
// 病灶（t-0453 实锚）：identity-pools 占用里有本机 agentId 的池席工作区不在盯防面——
// 桥路由面（P-b readPoolEntries＋v0.5 两级路由）早已能按池占用 session_id 投递，
// 唯「扫面」只从 config.busDirs/busDirs.json 来，池工作区缺席＝派单躺在看板无人叫醒。
//
// 显式意志依据：busdirs.js 的「清单＝显式意志载体」与点卯同源——占用条目由 server
// bus_checkin 在席位亲至时落盘（session_id 自报），是显式动作的投影，非桥臆测。
// 因此本面与 #5 清单盯防面同权，而非「不自动扩面」要防的臆测扩张。
//
// 语义与 #5 逐字对齐：＋账「首见只养水位不补投」／－账清水位留 pending；派生面只增删
// 「自己派生的账」（runtime.poolLedgerKeys 记账）——config/manifest 账永不撤（单源独权：
// 谁加的谁撤，互不越界）。路由/忙不投/幂等零改动（P-b/v0.5 照旧）——本件只补「扫面」。
import path from "node:path";
import { readPoolEntries, normalizeWsKey } from "../route.js";

/**
 * 从池占用条目派生账本规格（纯函数）。
 *
 * @param {{entries: Array, agentId: string, coveredWsKeys: Set<string>}} params
 *   entries: readPoolEntries(busHome) 的返回（条目含 {agentId, sessionId, routable, workspace, seat}）
 *   coveredWsKeys: 现盯防面已覆盖的归一工作区键（normalizeWsKey 口径）——已覆盖不重复派生
 * @returns {{key:string, busDir:string, workspaceRoot:string, name:string, seat:string}[]}
 */
export function derivePoolLedgerSpecs({ entries, agentId, coveredWsKeys }) {
  const out = [];
  const seen = new Set();
  for (const e of Array.isArray(entries) ? entries : []) {
    if (e === null || typeof e !== "object") continue;
    if (e.agentId !== agentId) continue; // 只认本机 agent 的占用（他席会话不由本桥代醒）
    if (!e.routable || typeof e.sessionId !== "string" || e.sessionId === "") continue;
    const wsKey = normalizeWsKey(typeof e.workspace === "string" ? e.workspace : "");
    if (wsKey === "" || coveredWsKeys.has(wsKey) || seen.has(wsKey)) continue;
    seen.add(wsKey);
    const busDir = `${wsKey}/.agent-bus`;
    out.push({
      key: busDir.toLowerCase(),
      busDir,
      workspaceRoot: wsKey,
      name: wsKey.split("/").pop() ?? wsKey,
      seat: typeof e.seat === "string" ? e.seat : "（池席）",
    });
  }
  return out;
}

/**
 * 池占用 diff 一轮：＋账／－账语义与 #5 逐字对齐（见本文件头）。
 * 每轮重算（池文件小、读盘廉价），实 diff 才换面才落日志；单源独权＝只撤自己派生的账。
 *
 * @param {{config:object, state:object, ledgers:Array, deps?:{poolEntries?:(busHome:string)=>Array},
 *          runtime:object, log:(line:string)=>void}} params
 * @returns {Array} 本轮生效的账清单（可能已被派生面扩/缩）
 */
export function applyPoolLedgerDiff({ config, state, ledgers, deps = {}, runtime, log }) {
  const busHome =
    typeof config.onDutyPath === "string" && config.onDutyPath !== "" ? path.dirname(config.onDutyPath) : "";
  if (busHome === "" || typeof config.agentId !== "string" || config.agentId === "") return ledgers;
  const load = deps.poolEntries ?? readPoolEntries;
  let entries;
  try {
    entries = load(busHome);
  } catch {
    entries = []; // 池目录读不了＝无派生面，现状行为零变化
  }
  const prev = runtime.poolLedgerKeys instanceof Set ? runtime.poolLedgerKeys : (runtime.poolLedgerKeys = new Set());
  // 占用面（占位即意志的真相源）：本机 agent 可路由占用的 ws 集合——加减全以它为准；
  // covered 跳过只防重复派生，绝不作为「占用已清」的判据（自家账上一 tick 已入面＝
  // 会出现在 covered 里，若拿 specKeys 当判据＝自遮蔽误撤，下一 tick 自摆）。
  const occupancyWs = new Set();
  for (const e of Array.isArray(entries) ? entries : []) {
    if (e === null || typeof e !== "object") continue;
    if (e.agentId !== config.agentId) continue;
    if (!e.routable || typeof e.sessionId !== "string" || e.sessionId === "") continue;
    const wsKey = normalizeWsKey(typeof e.workspace === "string" ? e.workspace : "");
    if (wsKey !== "") occupancyWs.add(wsKey);
  }
  const coveredWsKeys = new Set(ledgers.map((l) => normalizeWsKey(l.workspaceRoot)));
  const specs = derivePoolLedgerSpecs({ entries, agentId: config.agentId, coveredWsKeys });

  // ＋账：派生规格里 key 不在现面 → 追加（首见只养水位不补投——scan 侧未知 offset 语义照旧）
  let next = ledgers;
  const fresh = specs.filter((s) => !next.some((l) => l.key === s.key));
  if (fresh.length > 0) {
    next = [...next, ...fresh];
    for (const a of fresh) {
      prev.add(a.key);
      log(`[agent-bus-bridge] 池投递＋账[${a.name}]（${a.seat}）${a.busDir}——点卯面生效（首见只养水位不补投）`);
    }
  }

  // －账：自己派生的账、其占用已消失（以 occupancyWs 为准——covered 跳过≠占用消失）。
  // 同 key 若被显式清单接管：移除派生面后清单 diff 下轮自动补回（新账语义只养水位，不投历史），
  // 此种情况不清水位（他面的账还要用）；仅当 key 全面离场才清水位。
  const specDrop = next.filter((l) => prev.has(l.key) && !occupancyWs.has(normalizeWsKey(l.workspaceRoot)));
  if (specDrop.length > 0) {
    next = next.filter((l) => !specDrop.some((d) => d.key === l.key));
    for (const r of specDrop) {
      const remains = next.some((l) => l.key === r.key);
      if (!remains && state.offsets !== null && typeof state.offsets === "object") delete state.offsets[r.key];
      prev.delete(r.key);
      log(
        `[agent-bus-bridge] 池投递－账[${r.name}] ${r.busDir}——占用已清（${
          remains ? "同键由显式清单接管，水位随他面" : "水位已清：重挂按新账语义"
        }；pending 行保留）`,
      );
    }
  }

  // 就地换面（同 busdirs.js：index.js 闭包与本函数读同一 config 对象）——派生账跨 tick
  // 持久，否则每 tick 重派＝日志复读机；v0.3 兼容字段跟随首账。
  if (fresh.length > 0 || specDrop.length > 0) {
    config.ledgers = next;
    config.busDir = next[0].busDir;
    config.workspaceRoot = next[0].workspaceRoot;
  }

  // 记账面去陈：prev 恒等于「当前在盯的派生账」（防账被 manifest 换面后残留死键）
  for (const k of prev) {
    if (!next.some((l) => l.key === k)) prev.delete(k);
  }
  return next;
}
