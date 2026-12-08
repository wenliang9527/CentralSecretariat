// busdirs.js — 盯防面热插拔（#5，御批 2026-11-21）：`<stateDir>/busDirs.json` 清单 diff。
// 自 tick.js 抽件（2026-12-04 外审批拆分件②·右相自营；行为零变化＝字面搬运，
// R2 源码锚「normalizeWsKey(l.workspaceRoot)」在 tick.js 池心跳调用侧留守不受影响）。
import { readLedgerManifest } from "../config.js";

/** 兼容层：config 没有 ledgers 时，用 v0.3 的 busDir/workspaceRoot 合成一本账。 */
function ledgersOf(config) {
  if (Array.isArray(config.ledgers) && config.ledgers.length > 0) return config.ledgers;
  const busDir = typeof config.busDir === "string" ? config.busDir : "";
  const workspaceRoot =
    typeof config.workspaceRoot === "string" && config.workspaceRoot !== "" ? config.workspaceRoot : busDir;
  const name = workspaceRoot.replace(/\\/g, "/").replace(/\/+$/, "").split("/").pop() ?? workspaceRoot;
  return [{ key: busDir.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase(), busDir, workspaceRoot, name }];
}
export { ledgersOf };

/**
 * 清单 diff 一轮：＋账下轮即盯／－账停盯＋清水位（pending 保留）／损坏保留现面＋指纹去重报警。
 * 就地改写 config（ledgers/busDir/workspaceRoot 三字段随首账——index.js 闭包与本函数读同一对象）。
 *
 * @param {{config:object, state:object, ledgers:Array, deps?:{ledgerManifest?:(stateDir:string)=>object},
 *          runtime:object, log:(line:string)=>void}} params
 * @returns {Array} 本轮生效的账清单（可能已被清单换面）
 */
export function applyLedgerManifestDiff({ config, state, ledgers, deps = {}, runtime, log }) {
  // ── busDirs 热插拔（#5，御批 2026-11-21）：清单文件 diff 盯防面 ──────────────────
  // `<stateDir>/busDirs.json` 存在且合法 → 盯防面以清单为准（建军 SOP ④「桥 busDirs 加一行」
  // 从「改 cordis.patch.yml＋重启 DSH」降为「写清单，≤1 轮询周期生效」）；不存在 → 现状行为
  // 零变化（存量部署零迁移）。解析失败/零有效账 → **保留现盯防面**＋报警（runtime 指纹去重防
  // 30s 复读机）——「看不懂的清单不改」同编制名单纪律（挂印清扫 loadGlobalSeats 同款）：
  // 清单坏了就清空盯防面＝自断投递，比「不生效」严重得多。**不自动扩面**：清单是显式意志的
  // 载体（上朝制 §2.5「盯防面＝常政显式意志」），桥只投影不臆测。拔下的账同时清 state 水位：
  // 重挂时走「新账只养水位不补投」语义（宁可不投历史——重挂后的历史动静不是投递理由）；
  // pending 行**不清**：那是没投出去的活，账重挂后 re-validate 照常清洗（终态的丢、活的照投）。
  const manifest =
    typeof config.stateDir === "string" && config.stateDir !== ""
      ? (deps.ledgerManifest ?? readLedgerManifest)(config.stateDir)
      : { present: false };
  if (manifest !== null && typeof manifest === "object" && manifest.present === true) {
    if (manifest.ok === true && Array.isArray(manifest.ledgers) && manifest.ledgers.length > 0) {
      const curKeys = new Set(ledgers.map((l) => l.key));
      const nextKeys = new Set(manifest.ledgers.map((l) => l.key));
      const added = manifest.ledgers.filter((l) => !curKeys.has(l.key));
      // 单源独权（P-c 点卯即活）：池占用派生账由池面自撤（tick/pool-ledgers.js），
      // 清单不代撤——否则两面对同一账各自加删＝每 tick 振荡＋日志复读机。
      const removed = ledgers.filter(
        (l) => !nextKeys.has(l.key) && !(runtime.poolLedgerKeys instanceof Set && runtime.poolLedgerKeys.has(l.key)),
      );
      if (added.length > 0 || removed.length > 0) {
        config.ledgers = manifest.ledgers; // 就地换面（index.js 闭包与本函数读同一 config 对象）
        config.busDir = manifest.ledgers[0].busDir; // v0.3 兼容字段跟随首账（ledgersOf 回落面）
        config.workspaceRoot = manifest.ledgers[0].workspaceRoot;
        for (const a of added) log(`[agent-bus-bridge] 热插拔＋账[${a.name}] ${a.busDir}——下轮起轮询（首见只养水位不补投）`);
        for (const r of removed) {
          if (state.offsets !== null && typeof state.offsets === "object") delete state.offsets[r.key];
          log(`[agent-bus-bridge] 热插拔－账[${r.name}] ${r.busDir}——停止轮询（水位已清：重挂按新账语义；pending 行保留）`);
        }
        ledgers = manifest.ledgers;
      }
    } else {
      const fp = typeof manifest.reason === "string" ? manifest.reason : "unknown";
      if (runtime.lastManifestFp !== fp) {
        runtime.lastManifestFp = fp;
        log(`[agent-bus-bridge] ⚠ 热插拔清单不可用（${fp}）——保留现盯防面不变（看不懂的清单不改）`);
      }
    }
  }
  return ledgers;
}
