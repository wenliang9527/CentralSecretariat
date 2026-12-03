// start-daemons.mjs — 值守圈自启动（2026-11-26 御批「准」；v2 合并批改两件：bus server＋bus-watch 总管）
//
// 起两件：bus server（restart＝幂等冷启/无实例即启动/有实例换新码）＋bus-watch 总管（--watch，
//   单进程多席值守——席位表在 bus-watch.mjs 顶部，加 IDE＝加席位行，零新进程）。
// 旧三器（codex/opencode/kimi-wake）已退役不在此起（--watch 被拒防双投）。
// 幂等保证：重复执行安全——bus.lock 单例互斥＋总管 pid 锁拒绝双开，schtasks 重触发/手动重跑无副作用。
// 不依赖 cwd：路径全部由本文件位置锚定（schtasks/启动件默认 cwd 是 System32）。
// 日志：stdout/stderr 追加进 ~/.agent-bus/hook-state/（与手动起的 daemon 同目录同文件——
//   pid 锁保证同一时刻只有一个实例在写）。
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const NODE = process.execPath;
const TSX = path.join(REPO, "server", "node_modules", "tsx", "dist", "cli.mjs");
const HOME = process.env.AGENT_BUS_HOME || path.join(os.homedir(), ".agent-bus");
const HOOK_STATE = path.join(HOME, "hook-state");
fs.mkdirSync(HOOK_STATE, { recursive: true });

const jobs = [
  { log: "bus-server-startup.log", cmd: NODE, args: [TSX, path.join(REPO, "server", "bin", "bus.ts"), "restart"], cwd: path.join(REPO, "server") },
  { log: "bus-watch.log", cmd: NODE, args: [path.join(REPO, "tools", "bus-watch.mjs"), "--watch"], cwd: REPO },
];

for (const j of jobs) {
  const out = fs.openSync(path.join(HOOK_STATE, j.log), "a");
  const p = spawn(j.cmd, j.args, { detached: true, stdio: ["ignore", out, out], cwd: j.cwd, windowsHide: true });
  p.unref();
  console.log(`[start-daemons] ${path.basename(j.log)} spawned pid=${p.pid}`);
}
console.log("[start-daemons] 两件已拉起（幂等：bus.lock 单例＋总管 pid 锁防双开，重复执行无害）");
