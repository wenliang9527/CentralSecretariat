// sentinel-panel-heartbeat.mjs — 面板心跳哨兵（#8）
//
// 面板（zcode-bus-panel）30s 一跳写 ~/.zcode/cli/plugins/data/bus-panel@centralsecretariat-local/bus-panel-state.json
// 的 log 环形（{ts,phase,...}）。哨兵读此文件判定停跳：超过阈值无新 log ＝ 面板停摆
// （进程换代后旧面板停摆＝已知毛刺，v0.4.0 教训「进程换代旧面板停摆须重调 panel 工具重开」）。
//
// 用法：node tools/sentinel-panel-heartbeat.mjs [--stale-sec 90] [--json]
// 退出码：0=心跳活；1=停摆（提示重开面板）；2=state 文件缺失（未安装/从未开过面板）。
// 用途：值守 automation 定时跑，或排障时手动探（面板排障先读此文件）。
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const argv = process.argv.slice(2);
const staleSec = Number(argv[argv.indexOf("--stale-sec") + 1]) || 90; // 默认 3 跳（30s/跳）
const jsonOut = argv.includes("--json");
const file = path.join(
  os.homedir(),
  ".zcode", "cli", "plugins", "data", "bus-panel@centralsecretariat-local", "bus-panel-state.json",
);

let doc = null;
try {
  doc = JSON.parse(fs.readFileSync(file, "utf8"));
} catch {
  if (jsonOut) console.log(JSON.stringify({ ok: false, code: 2, reason: "state-missing", file }));
  else console.log(`✘ ${file}\n  不存在或不可读——面板未安装或从未开过。开法：会话内调 panel 工具一次。`);
  process.exit(2);
}

const log = Array.isArray(doc.log) ? doc.log : [];
const last = log.length > 0 ? log[log.length - 1] : null;
const lastTs = last?.ts ? Date.parse(last.ts) : null;
const ageSec = lastTs ? (Date.now() - lastTs) / 1000 : null;

const verdict = {
  ok: ageSec !== null && ageSec <= staleSec,
  lastTs: last?.ts ?? null,
  lastPhase: last?.phase ?? null,
  ageSec: ageSec === null ? null : Math.round(ageSec),
  staleSec,
  logLen: log.length,
  lastSeq: doc.lastSeq ?? null,
};

if (jsonOut) { console.log(JSON.stringify(verdict)); process.exit(verdict.ok ? 0 : 1); }
if (verdict.ok) {
  console.log(`✓ 面板心跳活：最后一跳 ${verdict.lastTs}（${verdict.ageSec}s 前，phase=${verdict.lastPhase}，阈值 ${staleSec}s）`);
  process.exit(0);
}
console.log(`✘ 面板心跳停摆：最后一跳 ${verdict.lastTs}（${verdict.ageSec ?? "?"}s 前 > 阈值 ${staleSec}s）。
  已知毛刺：宿主进程换代后旧面板停摆。修法：任一会话里调一次 panel 工具重开。`);
process.exit(1);
