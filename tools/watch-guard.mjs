// watch-guard.mjs — bus-watch 总管轻量保活（2026-11-26 御批「现在排产」，池章京甲补 B 蓝本）
//
// 形态：单次执行件（非 daemon）——调度器每 5 分钟拉起跑完即退，零持久占用；
//   与 bus-watch 自身 pid 锁天然互斥安全（重复拉起被对方拒）。
// 判定三支：
//   ①pid 文件缺/坏 → 视死 → 拉起；
//   ②ESRCH/ENOENT → 已死 → 拉起；EPERM → 保守视为活不动作（同 bus-watch P2-1 口径）；
//   ③pid 活但心跳陈旧 >HEARTBEAT_STALE_MS 且 hb.pid 匹配 → 僵尸嫌疑（事件循环卡死类）
//     → SIGTERM 杀之重拉（事故另一半形态：2026-11-26 实锚的是全死类，此支防「活着但停跳」）。
// 拉起动作与 start-daemons 同款：spawn detached，stdio 追加 bus-watch.log，cwd 锚 REPO。
// 红线（补 B 原文）：只探 bus-watch，绝不碰 bus server——bus restart 会打断在飞单；
//   bus server 有 MCP 启动自动复活路径，无需本件管。
// 不依赖 cwd：路径全部由本文件位置锚定（schtasks 默认 cwd 是 System32）。
// 排障实证（2026-11-26 巡检）：ZCode 应用退出连带杀 detached daemon——本件就是断「重启＝断守」的根。
//
// 注册面 platform 分叉（2026-12-01 全排，常政旨；考据卷 26b2cf7 §二）：
//   node tools/watch-guard.mjs install     win32＝schtasks 每 5 分钟（当前用户级，无需管理员；
//                                          动作包 VBS 隐藏壳——2026-12-03 弹窗课，见 installWin）
//                                          POSIX＝systemd user service+timer（OnUnitActiveSec=5min，
//                                                 OnBootSec=2min；免 root——`systemctl --user`）
//   node tools/watch-guard.mjs uninstall   反注册（win 删任务／POSIX disable+删 unit+daemon-reload）
//   node tools/watch-guard.mjs status      查注册态（win schtasks query／POSIX is-active+unit 列表）
//   无参数                                  单次三支判定（调度器拉起形态，原行为不变）
// 非 systemd Linux（无 systemctl --user）＝安装面显式拒＋给 cron 手工行（不静默降级）。
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const HOME = process.env.AGENT_BUS_HOME || path.join(os.homedir(), ".agent-bus");
const HOOK_STATE = path.join(HOME, "hook-state");
const HEARTBEAT_STALE_MS = 10 * 60 * 1000; // 心跳 60s/跳；10min 未跳＝连续 10 轮没写＝僵尸嫌疑
// C2（拟案 §九，御史 P1-3＋甲焦点6 同源口径）：总管每轮必 touch 心跳 ts，"活着但连败"仅凭 ts 永远看不见；
// roundFails≥此值（连续 N 轮全席失败）即判僵尸嫌疑杀之重拉。N 与 bus-watch 的 roundFails 聚合语义同源——
// 两边口径改动须同批（拟案焦点⑥原文），勿单边改。
const ZOMBIE_ROUNDFAILS = 5;
const SCRIPT = path.join(REPO, "tools", "watch-guard.mjs");
const WIN_TASK = "agent-bus watch-guard";
const POSIX_UNIT = "agent-bus-watch-guard"; // service/timer 同名（agent-bus-watch-guard.service/.timer）

function pidAlive(pid) {
  try { process.kill(pid, 0); return true; }
  catch (e) { return e.code === "EPERM"; } // EPERM＝存在但无权探 → 保守视为活
}

function main() {
  const pidPath = path.join(HOOK_STATE, "bus-watch.watch.pid");
  let pid = NaN;
  try { pid = Number(fs.readFileSync(pidPath, "utf8").trim()); } catch { /* 无文件/坏内容 */ }

  let reason = "";
  if (!Number.isFinite(pid) || pid <= 0) {
    reason = "无 pid 文件";
  } else if (!pidAlive(pid)) {
    reason = `pid=${pid} 已死`;
  } else {
    // 僵尸检测（双条件，C2 与总管 roundFails 同源；hb.pid 不匹配＝新实例尚未写心跳，视为活）
    try {
      const hb = JSON.parse(fs.readFileSync(path.join(HOOK_STATE, "bus-watch.heartbeat"), "utf8"));
      const age = Date.now() - Date.parse(hb.ts);
      const pidMatch = hb.pid === pid || hb.pid === undefined;
      if (pidMatch && Number.isFinite(age) && age > HEARTBEAT_STALE_MS) {
        reason = `pid=${pid} 活但心跳陈旧 ${Math.round(age / 60000)}min（僵尸嫌疑）`;
      } else if (pidMatch && Number.isFinite(hb.roundFails) && hb.roundFails >= ZOMBIE_ROUNDFAILS) {
        reason = `pid=${pid} 活但 roundFails=${hb.roundFails}（连续 ${ZOMBIE_ROUNDFAILS} 轮全席失败＝僵尸嫌疑）`; // 支③b：ts 恒新鲜时唯此可见
      }
      if (reason) { try { process.kill(pid); } catch { /* 已死无害 */ } }
    } catch { /* 无心跳文件：活体未写，不凭此判死 */ }
  }

  if (!reason) {
    console.log(`[watch-guard] bus-watch 在岗（pid=${pid}），零动作`);
    return;
  }
  const out = fs.openSync(path.join(HOOK_STATE, "bus-watch.log"), "a");
  const p = spawn(process.execPath, [path.join(REPO, "tools", "bus-watch.mjs"), "--watch"], {
    detached: true, stdio: ["ignore", out, out], cwd: REPO, windowsHide: true,
  });
  p.unref();
  console.log(`[watch-guard] ${reason}——已拉起 pid=${p.pid}`);
}

// ---------- 注册面（install/uninstall/status，2026-12-01 platform 分叉） ----------

function systemdUnitFiles() {
  const dir = path.join(os.homedir(), ".config", "systemd", "user");
  const envLine = `Environment=AGENT_BUS_HOME="${HOME}"\n`;
  const service = [
    "[Unit]",
    `Description=agent-bus bus-watch keep-alive guard (single shot)`,
    "",
    "[Service]",
    "Type=oneshot",
    `ExecStart="${process.execPath}" "${SCRIPT}"`,
    envLine,
  ].join("\n");
  const timer = [
    "[Unit]",
    `Description=agent-bus watch-guard timer (every 5 min)`,
    "",
    "[Timer]",
    "OnBootSec=2min",
    "OnUnitActiveSec=5min",
    "",
    "[Install]",
    "WantedBy=timers.target",
  ].join("\n");
  return { dir, servicePath: path.join(dir, `${POSIX_UNIT}.service`), timerPath: path.join(dir, `${POSIX_UNIT}.timer`), service, timer };
}

function sysctl(args) {
  return spawnSync("systemctl", ["--user", ...args], { encoding: "utf8", timeout: 30_000 });
}

function installWin() {
  // 2026-12-03 课：schtasks 用户会话拉起裸 console 件必弹窗（windowsHide 只管注册命令本身，
  // 管不住触发时刻；guard 跑完即退但 WT 默认终端的 COM 嵌入会话窗残留不关 → 每 5 分钟攒空窗，
  // 2026-12-03 实锚两任务×每 5 分钟＝登录后三小时六扇）。修法：动作包 VBS 隐藏壳（Run 第二参
  // 0=隐藏；与本机 Startup cs-daemons.vbs 同款，已实证零弹窗）。
  const launcher = path.join(HOOK_STATE, "watch-guard-launch.vbs");
  fs.mkdirSync(HOOK_STATE, { recursive: true });
  const vbs =
    "' agent-bus watch-guard hidden launcher (generated by watch-guard.mjs install; style 0 = hidden)\r\n" +
    `CreateObject("WScript.Shell").Run """${process.execPath}"" ""${SCRIPT}""", 0, False\r\n`;
  fs.writeFileSync(launcher, vbs, "utf8");
  const action = `wscript.exe "${launcher}"`;
  const r = spawnSync("schtasks", ["/create", "/tn", WIN_TASK, "/tr", action, "/sc", "minute", "/mo", "5", "/f"], { encoding: "utf8", timeout: 30_000, windowsHide: true });
  if (r.status !== 0) throw new Error(`schtasks create 失败（exit=${r.status}）：${(r.stderr ?? r.stdout ?? "").slice(0, 200)}`);
  console.log(`[watch-guard] 已注册 schtasks「${WIN_TASK}」（每 5 分钟，当前用户级；动作包 VBS 隐藏壳，不弹窗）`);
  // lessons §25 注册面改名课：install 顺带查杀已知旧名残留（11-26 手动注册「cs-watch-guard」；幂等无害）
  const legacy = spawnSync("schtasks", ["/delete", "/tn", "cs-watch-guard", "/f"], { encoding: "utf8", timeout: 30_000, windowsHide: true });
  if (legacy.status === 0) console.log(`[watch-guard] 顺手清了旧名残留任务「cs-watch-guard」`);
}

function uninstallWin() {
  const r = spawnSync("schtasks", ["/delete", "/tn", WIN_TASK, "/f"], { encoding: "utf8", timeout: 30_000, windowsHide: true });
  if (r.status !== 0) throw new Error(`schtasks delete 失败（exit=${r.status}）：${(r.stderr ?? r.stdout ?? "").slice(0, 200)}`);
  try { fs.rmSync(path.join(HOOK_STATE, "watch-guard-launch.vbs"), { force: true }); } catch { /* 无害 */ }
  console.log(`[watch-guard] 已注销 schtasks「${WIN_TASK}」（隐藏壳件随手清）`);
}

function statusWin() {
  const r = spawnSync("schtasks", ["/query", "/tn", WIN_TASK], { encoding: "utf8", timeout: 30_000, windowsHide: true });
  console.log(r.status === 0 ? `[watch-guard] schtasks「${WIN_TASK}」已注册` : `[watch-guard] schtasks「${WIN_TASK}」未注册（query exit=${r.status}）`);
  return r.status === 0;
}

function installPosix() {
  const probe = sysctl(["--version"]);
  if (probe.status !== 0) {
    throw new Error(
      "systemctl --user 不可用（非 systemd Linux/无 user 实例）——install 显式拒不静默。\n" +
      "  手工兜底（cron）：crontab -e 加一行：\n" +
      `  */5 * * * * ${process.execPath} ${SCRIPT} >> ${path.join(HOOK_STATE, "watch-guard-cron.log")} 2>&1`
    );
  }
  const { dir, servicePath, timerPath, service, timer } = systemdUnitFiles();
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(servicePath, service.endsWith("\n") ? service : service + "\n", "utf8");
  fs.writeFileSync(timerPath, timer.endsWith("\n") ? timer : timer + "\n", "utf8");
  for (const args of [["daemon-reload"], ["enable", "--now", `${POSIX_UNIT}.timer`]]) {
    const r = sysctl(args);
    if (r.status !== 0) throw new Error(`systemctl --user ${args.join(" ")} 失败：${(r.stderr ?? r.stdout ?? "").slice(0, 200)}`);
  }
  console.log(`[watch-guard] 已注册 systemd user timer「${POSIX_UNIT}.timer」（OnUnitActiveSec=5min）\n  unit：${servicePath}\n        ${timerPath}`);
}

function uninstallPosix() {
  const probe = sysctl(["--version"]);
  if (probe.status !== 0) throw new Error("systemctl --user 不可用——本机非 systemd，POSIX uninstall 不适用（cron 手工装的话自行 crontab -e 摘行）");
  const { servicePath, timerPath } = systemdUnitFiles();
  sysctl(["disable", "--now", `${POSIX_UNIT}.timer`]); // 未注册时 disable 非零——不视为错（幂等注销）
  for (const f of [timerPath, servicePath]) { try { fs.rmSync(f, { force: true }); } catch { /* 无害 */ } }
  sysctl(["daemon-reload"]);
  console.log(`[watch-guard] 已注销 systemd user timer「${POSIX_UNIT}.timer」（unit 已删＋daemon-reload）`);
}

function statusPosix() {
  const t = sysctl(["is-active", `${POSIX_UNIT}.timer`]);
  const active = t.stdout?.trim() === "active";
  console.log(`[watch-guard] systemd timer「${POSIX_UNIT}.timer」${active ? "active" : `非 active（${(t.stdout ?? t.stderr ?? "").trim() || "unknown"}）`}`);
  return active;
}

const sub = process.argv[2];
if (sub === "install" || sub === "uninstall" || sub === "status") {
  const isWin = process.platform === "win32";
  try {
    if (sub === "install") isWin ? installWin() : installPosix();
    else if (sub === "uninstall") isWin ? uninstallWin() : uninstallPosix();
    else isWin ? statusWin() : statusPosix();
  } catch (e) {
    console.error(`[watch-guard] ${e?.message ?? e}`);
    process.exit(2);
  }
} else {
  if (sub !== undefined) console.error(`[watch-guard] ⚠ 未知子命令「${sub}」——按单次三支判定执行（可用：install/uninstall/status；t-0402 P3-1：拼错子命令不得静默）`);
  main(); // 无参数＝单次三支判定（调度器拉起形态，原行为）
}
