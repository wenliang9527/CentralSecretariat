// tools/lib/bus-watch-cursor.mjs — bus-watch 游标层（QX-03 线A② 拆分第二层，t-0484）
//
// 拆分纪律（方案卷 §六·QX-03）：bus-watch.mjs 按 discover/deliver/cursor/watch-loop 拆分，
// 保留单一席位表。本模块收游标分域全件：ws slug／游标文件名／碰撞防呆／旧游标迁移／
// presence 影子／principal 游标读。**逐字搬迁，零逻辑变更**（2026-12-08 基线）。
//
// 依赖形态：HOME／HOOK_STATE 等路径态由 init(ctx) 注入（bus-watch 主壳启动时调用一次）；
// debug 回调也由 ctx 注入——本模块零全局态、可独立单测。
import fs from "node:fs";
import path from "node:path";
import { readJson, readTailRows, writeCursor } from "./wake-core.mjs";

let HOME = null;
let HOOK_STATE = null;
let debugFn = null;

/** 主壳启动时注入路径态与 debug 回调（bus-watch.mjs 顶部调用）。 */
export function initCursorLayer(ctx) {
  HOME = ctx.HOME;
  HOOK_STATE = ctx.HOOK_STATE;
  debugFn = ctx.debug ?? (() => {});
}

export const normKey = (p) =>
  String(p ?? "")
    .replace(/\\/g, "/")
    .toLowerCase()
    .replace(/\/+$/, "");
// P0（甲 t-0298）：slug 禁用「末段」——d:/a/iot 与 d:/b/iot 会同 slug 共用游标＝跨项目互推水位静默丢唤醒；
// 全路径归一化。注意 `:` 必须一并剥离（首版只剥 `/` 时 `d:-…` 落盘成了 NTFS ADS 流——Windows 文件名禁冒号，
// 2026-11-26 换防实测翻车后补）——Windows 实路径冒号只出现在盘符位，剥冒号不损注入性（不同路径仍必得不同 slug）
export const wsSlugOf = (ws) => normKey(ws).replace(/[/:]/g, "-") || "root";
export const cursorFileOf = (seat) => `wake-${seat.agent}--${wsSlugOf(seat.ws)}.json`;

// P0 防呆兜底：两席位撞同一游标文件 → 拒启动（全路径 slug 理论不相撞，此处防 agent 名含 "--" 等畸形）
export function assertNoCursorCollision(seatRows) {
  const seen = new Map();
  for (const s of seatRows) {
    const f = cursorFileOf(s);
    if (seen.has(f)) {
      console.error(`✘ 游标文件碰撞：${seen.get(f).agent} 与 ${s.agent} 同落 ${f}——拒启动`);
      process.exit(1);
    }
    seen.set(f, s);
  }
}

// 一次性迁移（幂等）：整份 JSON 拷贝（含 pendingWakeSeq/pendingTasks——甲 C4：只迁 seq 会丢挂起 cue）
// ＋旧平铺名 .migrated 留档（不删，防误判有据）；同 agent 多行席位时旧游标无 ws 维度＝语义歧义，不自动迁。
export function migrateLegacyCursors(seatRows) {
  const byAgent = new Map();
  for (const s of seatRows) byAgent.set(s.agent, (byAgent.get(s.agent) ?? 0) + 1);
  for (const seat of seatRows) {
    const fresh = path.join(HOOK_STATE, cursorFileOf(seat));
    if (fs.existsSync(fresh)) continue;
    const legacy = path.join(HOOK_STATE, `wake-${seat.agent}.json`);
    if (!fs.existsSync(legacy)) continue;
    if ((byAgent.get(seat.agent) ?? 0) > 1) {
      console.error(`✘ [迁移] ${seat.agent} 有多行席位而旧游标无 ws 维度——不自动迁（人工裁决后删旧名重跑）`);
      continue;
    }
    try {
      const v = fs.readFileSync(legacy, "utf8");
      JSON.parse(v); // 坏内容不迁（该席走首装存量扫描，pending 兜底）
      fs.writeFileSync(fresh, v);
      fs.renameSync(legacy, legacy.replace(/\.json$/, ".json.migrated"));
      console.log(
        `[bus-watch] 游标已迁移：wake-${seat.agent}.json → ${cursorFileOf(seat)}（旧名留档 .migrated）`,
      );
    } catch (e) {
      debugFn({ phase: "migrate-fail", seat: seat.agent, err: String(e?.message ?? e).slice(0, 200) });
    }
  }
}

/** 受方在场影子（presence busy 判据数据源，2026-12-01 常政质询「总线没有标志嘛」）：总线每个工具
 *  调用都在刷 principals.json 的 last_seen_ms——值守器此前读不到（内存认知），无单工作期盲投
 *  （t-0379 余响实锚）。读崩/缺文件/缺字段 → undefined 降级不判（宁重投不丢单，同桥查重闸降级形态）。 */
export function lastSeenOf(agent) {
  try {
    const pr = readJson(path.join(HOME, "principals.json"));
    const p = pr?.principals?.find((x) => x.agent_id === agent);
    return Number.isFinite(p?.last_seen_ms) ? p.last_seen_ms : undefined;
  } catch {
    return undefined; // 缺文件/读崩 → 降级不判 presence busy
  }
}

/** principal 游标读（判读层 principalCursor 实参；读崩 → 0 降级）。 */
export function principalCursorOf(agent) {
  const pr = readJson(path.join(HOME, "principals.json"));
  const hit =
    pr && Array.isArray(pr.principals) ? pr.principals.find((p) => p?.agent_id === agent) : undefined;
  return hit && Number.isFinite(hit.cursor) ? hit.cursor : 0;
}

/** reset（游标清理，CLI 层；多 ws 后各归各账——按席位各自 ws 台账尾部 max）。走完 process.exit(0)。 */
export function doReset(seatRows) {
  for (const seat of seatRows) {
    const wsLedger = path.join(seat.ws, ".agent-bus", "events.jsonl");
    if (!fs.existsSync(wsLedger)) {
      console.error(`✘ ${seat.ws} 无台账：${wsLedger}（该席跳过）`);
      continue;
    }
    const tail = readTailRows(wsLedger);
    writeCursor(path.join(HOOK_STATE, cursorFileOf(seat)), { seq: tail.max, pendingWakeSeq: null });
    console.log(`游标已重置（${seat.agent} @ ${seat.ws} → seq=${tail.max}）`);
  }
  process.exit(0);
}
