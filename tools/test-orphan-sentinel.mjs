// test-orphan-sentinel.mjs — 测试段孤儿总线哨兵（#1 测试孤儿哨兵）
//
// 背景（复核卷-开源准备批-t0140处置 §三验收注记）：acc-11 冷启族＋收尾孤儿检查属
// spawn+时窗敏感型——失败轮会留 185xx 段孤儿总线进程，连坐后续轮（红轮→下轮同域
// 连坐红→清孤儿复绿）。哨兵在测试启动前清障，CI 与本地连跑都适用。
//
// 判据（绝不误杀真总线）：只盯 18500-18599 测试段端口（默认；可 --port-base N 或
// env BUS_TEST_PORT_BASE=N 换段——检员独立 worktree 并行跑测试时各树分段，防全段
// 击杀误杀他树测试总线）；healthz 返回 name=agent-bus 才确认；真总线默认 17341，不在扫段内。
// 用法：node tools/test-orphan-sentinel.mjs [--quiet] [--port-base N]
// 退出码：0=干净（或清障成功）；1=发现孤儿且无法清除。
import { execSync } from "node:child_process";
import os from "node:os";

const baseArg = process.argv.includes("--port-base")
  ? Number(process.argv[process.argv.indexOf("--port-base") + 1])
  : Number(process.env.BUS_TEST_PORT_BASE ?? 18500);
const LO = Number.isFinite(baseArg) && baseArg > 0 ? baseArg : 18500;
const HI = LO + 99;
const quiet = process.argv.includes("--quiet");

function listListeningPids() {
  if (process.platform !== "win32") return new Map(); // 非 Windows：netstat 语法不同，本机 CI 场景未见
  const out = execSync("netstat -ano -p TCP", { encoding: "utf8" });
  const pids = new Map(); // port -> pid
  for (const line of out.split("\n")) {
    const m = line.match(/^\s*TCP\s+\S+:(\d+)\s+\S+\s+LISTENING\s+(\d+)\s*$/i);
    if (!m) continue;
    const port = Number(m[1]);
    if (port >= LO && port <= HI) pids.set(port, Number(m[2]));
  }
  return pids;
}

async function isTestBus(port) {
  try {
    const j = await fetch(`http://127.0.0.1:${port}/healthz`, { signal: AbortSignal.timeout(800) }).then((r) => r.json());
    return j?.name === "agent-bus";
  } catch {
    return false;
  }
}

const pids = listListeningPids();
if (pids.size === 0) {
  if (!quiet) console.log(`[orphan-sentinel] ${LO}-${HI} 段无监听，干净。`);
  process.exit(0);
}

let killed = 0, stubborn = 0;
for (const [port, pid] of pids) {
  if (!(await isTestBus(port))) continue; // 端口被非总线进程占用：不动（告警但不杀）
  if (!quiet) console.log(`[orphan-sentinel] ${LO}-${HI} 段孤儿总线 port=${port} pid=${pid} → taskkill`);
  try {
    execSync(`taskkill /PID ${pid} /F /T`, { stdio: "ignore" });
    killed++;
  } catch {
    stubborn++;
    console.error(`[orphan-sentinel] 端口 ${port} 的 pid ${pid} 杀不掉，后续测试将连坐——请手工处理`);
  }
}

if (stubborn > 0) process.exit(1);
if (!quiet && killed > 0) console.log(`[orphan-sentinel] 清除 ${killed} 个孤儿总线，段落干净。`);
