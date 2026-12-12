// bin/bus.ts — CLI：up / down / init / doctor / log / check-staged（§2）
// 启动：node_modules/.bin/tsx bin/bus.ts up ＋ --max-semi-space-size=2（S-b/S-d，见 npm scripts / templates）
import { parseArgs } from "node:util";
import process from "node:process";
import fs from "node:fs";
import path from "node:path";
import { readJson, loadConfig, loadConfigChecked, loadPrincipals, loadTokensFile, loadWorkspacesFile, readJsonl, readJsonlGz, releaseBusLock, isArchiveName, type BusEvent, type BusLockContent, type LedgerRow } from "../src/store.js";
import { maskToken, mintPrincipal, snippetFor, writeMarkedSection, hasAdminCapability, adminCapabilityHint, ADMIN_CAPABILITY_FILE } from "../src/deploy.js";
import { probeWindowsAcl, posixTokenFileMode } from "../../tools/lib/security-probe.mjs";
import { printStaticPaths, checkRuntime } from "../src/doctor.js";
import { resolveBusHome } from "../src/home.js";
import { normalizeWorkspaceRoot } from "../src/workspace.js";
import { listPools, poolPathOf } from "../src/pool.js";
import { cliNodeArgs } from "../src/paths.js";

// 版本单真源（2026-12-09，0.3.0 bump 漏锚课）：运行时读 package.json——不再另写字面量
// （0.2.3/0.3.0 两次 bump 都在此处漏改；单真源原则见 CHANGELOG 版本基线节）。
const VERSION = (JSON.parse(fs.readFileSync(path.join(import.meta.dirname, "..", "package.json"), "utf8")) as { version: string }).version;

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  const cmd = argv[0] ?? "help";
  const lang: "zh" | "en" = argv.includes("--lang=en") || (argv.includes("--lang") && argv[argv.indexOf("--lang") + 1] === "en") ? "en" : "zh";
  const home = resolveBusHome();
  if (cmd === "help" || cmd === "--help" || cmd === "-h" || (cmd === "--lang" && argv.includes("--help"))) {
    printHelp(lang);
    return;
  }

  switch (cmd) {
    case "--version":
    case "-v":
    case "version":
      console.log(`agent-bus v${VERSION}`);
      break;
    case "up":
      await cmdUp(home);
      break;
    case "down":
      await cmdDown(home);
      break;
    case "restart":
      await cmdRestart(home);
      break;
    case "init":
      cmdInit(home, argv);
      break;
    case "setup": {
      const { runSetup } = await import("../src/setup.js");
      await runSetup(argv.slice(1));
      break;
    }
    case "refresh-runtime": {
      const { values } = parseArgs({ args: argv.slice(1), options: { json: { type: "boolean" } } });
      const { writeRuntime } = await import("../src/runtime.js");
      const result = writeRuntime(home);
      if (values.json) console.log(JSON.stringify({ package_root: result.info.package_root, shim: result.info.shim, version: result.info.version, launcher: result.launcher, runtime: result.runtime }, null, 2));
      else {
        console.log(`[runtime] ✓ 稳定 launcher 已刷新：${result.launcher}`);
        console.log(`[runtime] 包根：${result.info.package_root}`);
      }
      break;
    }
    case "quickstart": {
      const { runQuickstart } = await import("../src/quickstart.js");
      const result = await runQuickstart(argv.slice(1));
      if (result.terminal === "help") break;
      if (argv.includes("--json")) console.log(JSON.stringify(result, null, 2));
      else {
        console.log(`[quickstart] ✓ ${result.terminal} task=${result.task_id}`);
        console.log(`[quickstart] 步骤：${result.steps.join(" → ")}`);
        console.log(`[quickstart] 临时环境已清理：${result.cleaned ? "是" : "否"}`);
      }
      break;
    }
    case "status": {
      const { values } = parseArgs({ args: argv.slice(1), options: { workspace: { type: "string" }, agent: { type: "string" }, all: { type: "boolean" }, json: { type: "boolean" } } });
      const mod = await import("../src/cli-views.js");
      const view = mod.cliStatusView(home, values.workspace, Boolean(values.all), values.agent);
      if (values.json) console.log(JSON.stringify(view, null, 2)); else mod.printCliStatus(view);
      break;
    }
    case "tasks": {
      const { values } = parseArgs({ args: argv.slice(1), options: { workspace: { type: "string" }, agent: { type: "string" }, status: { type: "string" }, all: { type: "boolean" }, json: { type: "boolean" } } });
      const mod = await import("../src/cli-views.js");
      if (values.status !== undefined && !mod.isTaskStatus(values.status)) throw new Error(`非法状态：${values.status}`);
      const view = mod.cliTasksView(home, values.workspace, values.status, values.agent, Boolean(values.all));
      if (values.json) console.log(JSON.stringify(view, null, 2)); else mod.printCliTasks(view.tasks);
      break;
    }
    case "stats": {
      const { values } = parseArgs({ args: argv.slice(1), options: { json: { type: "boolean" } } });
      const mod = await import("../src/cli-views.js");
      const view = mod.cliStatsView(home);
      console.log(values.json ? JSON.stringify(view, null, 2) : `工作区=${view.checked_workspaces} 慢认领=${view.slow_claims} 过期=${view.expired} 重启=${view.restarts} median=${view.claim_median_min}m p90=${view.claim_p90_min}m`);
      break;
    }
    case "doctor":
      if (argv.includes("--full")) {
        const { runFullDiagnostics, printFullDiagnostics } = await import("../src/doctor.js");
        printFullDiagnostics(await runFullDiagnostics(home));
      } else {
        await cmdDoctor(home, argv);
      }
      break;
    case "log":
      cmdLog(home, argv);
      break;
    case "revoke":
      await cmdRevoke(home, argv);
      break;
    case "check-staged":
      await cmdCheckStaged(home, argv);
      break;
    case "forget":
      await cmdForget(home, argv);
      break;
    case "watch-enroll":
      cmdWatchEnroll(home, argv);
      break;
    default:
      printHelp(lang);
  }
}

function printHelp(lang: "zh" | "en" = "zh"): void {
  if (lang === "en") {
    console.log(`agent-bus v${VERSION} — multi-IDE / multi-agent coordination bus

Usage:
  bus up                                  Start the local singleton in the foreground
  bus down                                Stop the running instance
  bus restart                             Restart after changing server sources
  bus init --ide <ide> [--name n]          Register an identity for HTTP access
  bus setup [--ide <ide>] [--workspace <path>] [--dry-run] [--yes] [--with-agents] [--lang en|zh]
                                          Configure an IDE, optionally write AGENTS.md, then verify in isolation
  bus refresh-runtime [--json]             Refresh the stable shim launcher pointer
  bus quickstart [--json]                  Run an isolated demo task lifecycle
  bus status [--workspace <root>] [--json]  Read-only task and seat overview
  bus tasks [--workspace <root>] [--json]   Read-only task list
  bus stats [--json]                       Read-only operational statistics
  bus doctor [--check] [--full]            Environment and runtime diagnostics
  bus log [--all] [--json]                 Read aggregated events
  bus revoke --agent <agent_id>           Revoke an identity
  bus check-staged --files <a,b,c>         Warn about pre-commit task conflicts
  bus forget <workspace> [--dry-run]       Remove a workspace from the bus
  bus watch-enroll --ws <root> --agent <id> --ide <kimi|codex|opencode>

Environment: AGENT_BUS_HOME overrides ~/.agent-bus (for tests).`);
    return;
  }
  console.log(`agent-bus v${VERSION} — 多 IDE / 多 Agent 协作总线

用法：
  bus up                                  前台启动全局单例（bus.lock 互斥 + healthz）
  bus down                                停止运行中的实例
  bus restart                             重启全局单例（改过 server/src 后必跑——总线不随 IDE 重启）
  bus init --ide <claude-code|cursor|codex|minimax|...> [--name n] [--write <file>] [--with-seats] [--mask-token]
                                          预注册 principal 并输出配置片段（幂等）；--with-seats＝按刚铸身份
                                          生成过 V0–V10 校验的样例编制 ~/.agent-bus/seats.json（已有不覆盖）
  bus setup --ide <ide> --workspace <绝对路径> [--dry-run] [--yes] [--with-agents]
                                          一键写 stdio shim 配置、可选投放 AGENTS.md，并用隔离实例验证
  bus refresh-runtime [--json]           刷新稳定 shim launcher 与 runtime 指针（升级/换 npm prefix 后）
  bus quickstart [--json]                隔离环境演示一次完整任务闭环，不接触真实总线
  bus status [--workspace <root>] [--agent <id>] [--all] [--json]
                                          人类只读观账：看任务、席位与当值；不注册工作区、不写台账
  bus tasks [--workspace <root>] [--status <ready|claimed|working|blocked|completed|failed|cancelled|expired>] [--agent <id>] [--all] [--json]
                                          只读任务列表；状态枚举与 TaskStatus 一致
  bus stats [--json]                     只读台账运营指标
  bus doctor [--check] [--full]           环境健康与运行时校验（不是任务观账）；--full＝只读全诊断
  bus log [--all] [--json] [--workspace <root>] [--since <iso|30m|2h|1d>]
                                          聚合各工作区事件（--all 含归档段与台账）；--since 只显该时刻
                                          之后的事件（ISO 8601 或相对时长 m/h/d），解析败显式报错 exit 2
  bus revoke --agent <agent_id>           身份吊销即时面（内存＋principals＋tokens 三面同步删，吊销后
                                          该身份全部 token 立即 401；server 未跑时给两路提示）
  bus check-staged --files <a,b,c> [--workspace_root <root>]
                                          pre-commit 冲突检测（warn-only；BUS_STRICT=1 才拒绝）
  bus forget <workspace-key|路径> [--dry-run] [--force] [--purge-data]
                                          工作区退出：安全闸（在飞任务/当值占用拒，--force 放行）→
                                          home 四清（各留 .bak-forget）→ 项目 .agent-bus 默认不删
                                          （审计真源；--purge-data 才删）→ 自动 stop/up
  bus watch-enroll --ws <绝对路径> --agent <id> --ide <kimi|codex|opencode> [--timeoutMs n]
                                          值守覆盖登记：往 hook-state/watch-seats.json 追加席位
                                          （幂等查重，同 ws+agent 已在→exit 0）＋原子写＋audit 行；
                                          ide 白名单只收宿主型席位（池席不入清单）

环境：AGENT_BUS_HOME 覆盖 ~/.agent-bus（测试/隔离用；该目录须自带 config.json 声明端口）
      BUS_DEBUG=1 显示错误堆栈`);
}

async function cmdUp(home: string): Promise<void> {
  const { startServer } = await import("../src/http.js");
  try {
    const res = await startServer({ home });
    if (res.strangerFallback) {
      console.log(`[agent-bus] 端口被陌生进程占用 → +1，已持久化 config.json`);
    }
    console.log(`[agent-bus] 已启动：pid=${res.pid} port=${res.port} home=${home}`);
    console.log(`[agent-bus] 端点：http://127.0.0.1:${res.port}/mcp  ·  healthz：/healthz  ·  Ctrl+C 停止`);
    const shutdown = async (): Promise<void> => {
      await res.close();
      console.log(`[agent-bus] 已停止`);
      process.exit(0);
    };
    process.on("SIGINT", () => void shutdown());
    process.on("SIGTERM", () => void shutdown());
    // 优雅停机标记（t-0051 P0 修复参议建议③）：Windows 下 process.kill = TerminateProcess，
    // SIGTERM/SIGINT handler 实测不执行 → close()（含快照落盘）不跑 → 最近 ≤60s 的任务态随进程消失。
    // 协作式停机：restart/down 先写 <home>/bus.shutdown 标记，本进程 5s 内轮询到 → 走 shutdown() 优雅退出
    // （快照/锁正常落盘）；CLI 侧轮询进程退出、超时才 kill 兜底。启动时清掉上次未消费的残留标记。
    const shutdownMarker = path.join(home, "bus.shutdown");
    try {
      fs.rmSync(shutdownMarker, { force: true });
    } catch {
      /* 清理失败不阻塞启动 */
    }
    const gracefulPoll = setInterval(() => {
      try {
        if (fs.existsSync(shutdownMarker)) {
          clearInterval(gracefulPoll);
          console.log("[agent-bus] 收到优雅停机标记（bus.shutdown）——走 close() 优雅退出（快照落盘）");
          void shutdown();
        }
      } catch {
        /* 轮询失败不计 */
      }
    }, 5_000);
    if (typeof gracefulPoll.unref === "function") gracefulPoll.unref();
  } catch (e) {
    console.error(`[agent-bus] 启动失败：${e instanceof Error ? e.message : String(e)}`);
    process.exit(2);
  }
}

async function cmdDown(home: string): Promise<void> {
  const lockFile = path.join(home, "bus.lock");
  const lock = readJson<BusLockContent>(lockFile);
  if (!lock) {
    console.log("[agent-bus] 未发现运行中的实例（无 bus.lock）");
    return;
  }
  const alive = await new Promise<boolean>((resolve) => {
    try {
      process.kill(lock.pid, 0);
      resolve(true);
    } catch {
      resolve(false);
    }
  });
  if (!alive) {
    fs.unlinkSync(lockFile); // 陈旧锁清理
    console.log(`[agent-bus] 锁指向的进程 pid=${lock.pid} 已死，清理陈旧锁`);
    return;
  }
  // 优雅停机优先（t-0051 P0 修复参议建议③）：写标记让 server 自己走 close()（快照/锁落盘），
  // 轮询 ≤15s（5s 标记轮询 ×3 余量）；超时才 TerminateProcess 兜底（宁可强杀也不 hanging）
  const shutdownMarker = path.join(home, "bus.shutdown");
  fs.writeFileSync(shutdownMarker, new Date().toISOString(), "utf8");
  let graceful = false;
  for (let i = 0; i < 30; i++) {
    await new Promise((r) => setTimeout(r, 500));
    try {
      process.kill(lock.pid, 0);
    } catch {
      graceful = true;
      break;
    }
  }
  try {
    fs.rmSync(shutdownMarker, { force: true });
  } catch {
    /* server 可能已退出并自行清理 */
  }
  if (graceful) {
    console.log(`[agent-bus] 已优雅停止 pid=${lock.pid}（close() 快照落盘完成）`);
    try {
      releaseBusLock(lockFile, lock.pid);
    } catch {
      try {
        fs.unlinkSync(lockFile);
      } catch {
        /* 进程退出钩子已删 */
      }
    }
    return;
  }
  console.log(`[agent-bus] 优雅停机 15s 未退 → TerminateProcess 兜底（最近 ≤60s 任务态将由启动重放重建）`);
  process.kill(lock.pid); // Windows = TerminateProcess
  for (let i = 0; i < 50; i++) {
    await new Promise((r) => setTimeout(r, 100));
    try {
      process.kill(lock.pid, 0);
    } catch {
      break;
    }
  }
  try {
    releaseBusLock(lockFile, lock.pid);
  } catch {
    try {
      fs.unlinkSync(lockFile);
    } catch {
      /* 进程退出钩子已删 */
    }
  }
  console.log(`[agent-bus] 已停止 pid=${lock.pid}`);
}

/**
 * bus restart（B1/S1，2026-11-16 御批）：改过 `server/src` 后必跑。
 *
 * 为什么需要这个命令：总线守护进程**不随 IDE 重启**（它是独立长命进程），而 tsx 在
 * 启动时编译——源码改了但进程没重启，上游就还在跑旧代码，表现为新工具/新参数"消失"
 * （`Tool bus_seats not found`）。2026-11-16 真实踩过一次，排查了很久才发现是上游没重启。
 *
 * 实现：down → 拉起 → 等 healthz ready → 打印 code_hash，让人一眼确认跑的是新代码。
 */
async function cmdRestart(home: string): Promise<void> {
  await cmdDown(home);
  // 前台拉起会阻塞本进程，因此用 detached 子进程（与 shim 的 spawnBusUp 同思路）
  const nodeArgs = cliNodeArgs();
  if (!fs.existsSync(nodeArgs[0]!)) {
    console.error(`[agent-bus] 找不到 CLI 启动入口（${nodeArgs[0]}），无法 restart。请手动 bus down 后 bus up。`);
    process.exit(2);
  }
  const { spawn } = await import("node:child_process");
  // N2-v2 同款中间人（2026-11-18 真机补）：裸 detached+windowsHide 在「Win11 默认终端=Windows Terminal」
  // 下会被 tsx 内层 spawn 顶穿成可见 WT 窗（svchost COM -Embedding 实证）；shim 的 spawnBusUp 用
  // cmd start /b 中间人压窗（决定性臂 tools/n2v2-m1ts.mjs），此处对齐同款。
  // **不得加 detached**——detached 给 cmd 自开新控制台，照样被 WT 接管（8:38 真机复现）；压窗靠
  // start /b 的控制台继承链，跨中间父退出存活也是 start 语义自带（shim 同款无 detached）。
  // 可复验判据（t-0056 §三——「WT 进程数=0」不可作验收判据，机器上其他 WT 窗会污染；二选一）：
  //   ① 父链：daemon 的 ParentProcessId=tsx node，其 ParentProcessId（cmd 中间人）已退出；
  //   ② 稳定：restart 返回后等 6s+，healthz 仍 ready 且 pid 未变（daemon 未随调用方退出而死）。
  // 平台分叉（2026-12-01 跨平台适配，同 shim spawnBusUp）：Windows＝N2-v2 cmd start /b 中间人
  // （压窗＋跨中间父退出存活）；POSIX＝detached（setsid 语义）脱离调用方——cmd.exe 在 POSIX 无
  // 存在，裸 spawn detached 即可（无 WT 压窗诉求）。**Windows 分支不得加 detached**（detached 给
  // cmd 自开新控制台照样被 WT 接管，8:38 真机复现）。
  const isWin = process.platform === "win32";
  const child = isWin
    ? spawn("cmd.exe", ["/c", "start", "/b", "", process.execPath, ...nodeArgs, "up"], {
        stdio: "ignore",
        windowsHide: true,
        env: { ...process.env, AGENT_BUS_HOME: home },
      })
    : spawn(process.execPath, [...nodeArgs, "up"], {
        stdio: "ignore",
        detached: true,
        env: { ...process.env, AGENT_BUS_HOME: home },
      });
  child.unref();
  // 等就绪：轮询 healthz（最多 20s）
  const cfg = loadConfig(home);
  const port = cfg.port ?? 17341;
  for (let i = 0; i < 100; i += 1) {
    await new Promise((r) => setTimeout(r, 200));
    const info = await new Promise<Record<string, unknown> | null>((resolve) => {
      import("node:http").then(({ default: http }) => {
        const req = http.get({ host: "127.0.0.1", port, path: "/healthz", timeout: 1200 }, (res2) => {
          let body = "";
          res2.on("data", (c: Buffer) => (body += c.toString("utf8")));
          res2.on("end", () => {
            try {
              resolve(JSON.parse(body) as Record<string, unknown>);
            } catch {
              resolve(null);
            }
          });
        });
        req.on("error", () => resolve(null));
        req.on("timeout", () => {
          req.destroy();
          resolve(null);
        });
      });
    });
    if (info !== null && info["status"] === "ready") {
      console.log(`[agent-bus] 已重启：pid=${String(info["pid"])} port=${String(info["port"])} code_hash=${String(info["code_hash"] ?? "unknown")} src_hash=${String(info["src_hash"] ?? "unknown")} bin_hash=${String(info["bin_hash"] ?? "unknown")}`);
      return;
    }
  }
  console.error(`[agent-bus] 重启后 20s 内未就绪（port=${port}）。请查 bus log 或手动 bus up 观察输出。`);
  process.exit(2);
}

function cmdInit(home: string, argv: string[]): void {
  const { values } = parseArgs({
    args: argv.slice(1),
    options: {
      ide: { type: "string" },
      name: { type: "string" },
      write: { type: "string" },
      port: { type: "string" },
      "with-seats": { type: "boolean" },
      "mask-token": { type: "boolean" },
    },
  });
  if (!values.ide) {
    console.error("用法：bus init --ide <claude-code|cursor|codex|minimax|...> [--name n] [--write <file>] [--with-seats] [--mask-token]");
    process.exit(2);
  }
  const minted = mintPrincipal({ home, ide: values.ide, name: values.name });
  const port = values.port ? Number(values.port) : loadConfig(home).port;
  const name = values.name ?? values.ide;
  console.log(`[agent-bus] ${minted.created ? "已注册" : "已存在（幂等复用）"}：agent_id=${minted.agent_id} ide=${values.ide}`);
  if (values["with-seats"]) {
    const r = writeSampleSeats(home, { seal: name, agentId: minted.agent_id, ide: values.ide });
    if (r === "created") {
      console.log(`[agent-bus] 已生成样例编制 ${path.join(home, "seats.json")}（seat=主理，seal=${name}——按本机刚铸名册生成，过 V0–V10 校验，可直接点卯认「主理」席；增删席位直接编辑该文件）`);
    } else {
      console.log(`[agent-bus] 已存在 seats.json——样例编制未覆盖（编辑现有文件即可）`);
    }
  }
  if (!minted.token) {
    // #12 hash-only 复用态：明文只在首次签发打印过，此处无 snippet 可给（Bearer token 缺失）
    console.log(`[agent-bus] 该条目为 hash-only（新签发不落明文）——Bearer token 只在首次 init 的输出里出现过；\n[agent-bus] 若已遗失：删除 principals.json 中该 issued 条目后重新 init 重铸（agent_id 将更换）。`);
  } else {
    console.log(`[agent-bus] token=${maskToken(minted.token)}`);
    const snippet = snippetFor(values.ide, name, minted.token, port);
    const displaySnippet = values["mask-token"] ? snippetFor(values.ide, name, minted.token, port, { maskToken: true }) : snippet;
    console.log(displaySnippet);
    if (values.write) {
      try {
        const r = writeMarkedSection(values.write, snippet);
        console.log(`[agent-bus] ${r.written ? `已写入 ${values.write}（标记段幂等）` : "内容无变化，未写入"}${r.rolledBack ? `；已回滚：${r.rolledBack}` : ""}`);
      } catch (e) {
        console.error(`[agent-bus] 写入被拒绝：${e instanceof Error ? e.message : String(e)}`);
        process.exit(3);
      }
    }
  }
  console.log(`\n[agent-bus] AGENTS.md 强制条（见 templates/AGENTS-fragment.md）与 git hook 片段见 templates/`);
}

/** bus init --with-seats：按刚铸身份生成过 V0–V10 校验的最小样例编制（acc-60；已有不覆盖）。
 *  病根＝「可复制的死 JSON 样例」在全新机必撞 V2（seal 是每机 init 生成的值，左相 t-0414 实弹）——
 *  自动生成让 seal/agent_id 天然与本机名册自洽。 */
function writeSampleSeats(home: string, opts: { seal: string; agentId: string; ide: string }): "created" | "exists" {
  const file = path.join(home, "seats.json");
  if (fs.existsSync(file)) return "exists";
  const doc = {
    schema_version: 1,
    seats: [
      {
        seat: "主理",
        seal: opts.seal,
        agent_id: opts.agentId,
        duty: ["entry"],
        review: "L1-lead",
        resident: true,
        channels: [opts.ide],
        bindings: {},
      },
    ],
    vacated: [],
  };
  fs.writeFileSync(file, JSON.stringify(doc, null, 2) + "\n", "utf8");
  return "created";
}

async function cmdDoctor(home: string, argv: string[]): Promise<void> {
  if (argv.includes("--security")) {
    // SX-02 件三（Phase 2 线B③）：凭据面安全汇总——ACL/权限面＋0600 钉锚＋capability 在位态。
    // 只读汇总不判健康（doctor 是卫生员不是闸门）；每行独立可行动。
    const tokensFile = path.join(home, "tokens.json");
    console.log(`[doctor] ── security 汇总（${home}）──`);
    if (process.platform === "win32") {
      const acl = probeWindowsAcl(tokensFile);
      const icon = acl.verdict === "safe" ? "✓" : acl.verdict === "too-wide" ? "✗" : "⚠";
      console.log(`[doctor] ${icon} tokens.json ACL：${acl.detail}`);
    } else {
      const m = posixTokenFileMode(tokensFile);
      if (m === null) {
        console.log(`[doctor] ⚠ tokens.json 权限：非 Windows 平台——stat mode 面未实现（ACL 探测为 Windows 专属），请手动确认 0600`);
      } else if (m.mode === null) {
        console.log(`[doctor] ⚠ tokens.json 不存在（bus init 前常态——无凭据可保护）`);
      } else if (m.narrow) {
        console.log(`[doctor] ✓ tokens.json 权限 0${m.mode.toString(8)}（owner-only 收敛）`);
      } else {
        console.log(`[doctor] ✗ tokens.json 权限 0${m.mode.toString(8)} 过宽（应 0600）——chmod 600 修复`);
      }
    }
    if (hasAdminCapability(home)) {
      console.log(`[doctor] ⚠ admin capability 在位（${ADMIN_CAPABILITY_FILE}）——跨身份吊销已授权；回收＝删该文件`);
    } else {
      console.log(`[doctor] ✓ admin capability 不在位——跨身份吊销已锁（self-only；授权方式见 SECURITY.md §3）`);
    }
    const cfg = loadConfigChecked(home);
    const lim = cfg.cfg.bootstrap_rate_limit ?? 20;
    console.log(`[doctor] ${lim === 0 ? "⚠" : "✓"} bootstrap 限流：${lim === 0 ? "已关闭（0）——本机进程可无限新铸身份" : `每分钟新铸上限 ${lim} 次`}`);
    return;
  }
  if (argv.includes("--check")) {
    const r = await checkRuntime(home);
    if (r.healthy) {
      // deadlinks 出口（左相互评 P1-2 实锚：字段算了没出口＝可见面未完成）——healthy 行尾恒显，
      // -1＝扫描面不可达也如实显（不静默）
      console.log(`[doctor] ✓ agent-bus v${r.version} @ :${r.port} status=${r.status} tools=${r.tools} bus_status=${r.bus_status_ok ? "ok" : "err"} principals=${r.principals} runtime=${r.runtime_ok ? "ok" : "missing"} deadlinks=${r.deadlinks ?? "?"}${(r.deadlinks ?? 0) > 0 ? "（⚠ 有死链——node tools/scan-deadlinks.mjs 看明细）" : ""}`);
      if (r.runtime_message) console.log(`[doctor] ⚠ ${r.runtime_message}`);
    } else {
      console.error(`[doctor] ✗ ${r.message}`);
      process.exit(4);
    }
    return;
  }
  printStaticPaths();
}

/** bus revoke --agent <agent_id>：身份吊销即时面 CLI（2026-12-04 SECURITY 件，SECURITY §3
 *  「吊销无即时面（stop→改盘→up 三步）」销账）。POST /revoke（Bearer 必须——读 tokens.json
 *  取被吊销者明文，无则取任意一枚）。SX-02 同判据收窄（Phase 2 线B③，2026-12-07）：**默认仅
 *  self**——跨身份吊销须 admin capability（判据单源＝deploy.hasAdminCapability，与 /revoke
 *  端点同闸「修一处红三处」防清单）；无授权且目标非自身凭据对应身份 → 客户端预检显式拒（同
 *  403 叙事），不发出注定 403 的请求。老三步（stop→改盘→up）保留为无授权兜底（SECURITY §3）。
 *  server 未运行时显式报错并给两路（bus up 后重试／老三步仍可用）——静默改盘会把「内存未清」
 *  的半吊销状态伪装成成功（SECURITY §3 既有课）。 */
async function cmdRevoke(home: string, argv: string[]): Promise<void> {
  const { values } = parseArgs({
    args: argv.slice(1),
    options: {
      agent: { type: "string" },
    },
  });
  const agentId = values.agent;
  if (!agentId || agentId.trim() === "") {
    console.error("用法：bus revoke --agent <agent_id>（在编名单看 bus_seats / bus doctor --check）");
    process.exit(2);
  }
  const cl = loadConfigChecked(home);
  if (cl.portUntrusted) {
    console.error(`[revoke] ✗ ${cl.warnings[0] ?? "config.json 不可信赖"}——修好 config.json 后重试`);
    process.exit(2);
  }
  const tf = loadTokensFile(home);
  const entries = Object.values(tf.tokens);
  // T1 修法（t-0463 检单 §一②建议 a）：pick 改**非目标条目优先**。旧策略「被吊销者明文优先」
  // 会在目标＝唯一明文凭据持有者时把 pick 指到目标自己 → bearerAgentId === agentId → 客户端
  // 预检判 self 放行，403 闸被完整架空（左相实弹：无 capability 跨身份吊销 exit 0、目标真死）。
  // 新语义：有他人凭据 → 以他人身份调（跨身份 → 闸拦）；目标自身是唯一明文持有者 → self 轮换
  // 放行；无任何可用凭据 → exit 3（既有分支）。
  const pick = entries.find((e) => e.agent_id !== agentId) ?? entries.find((e) => e.agent_id === agentId);
  if (!pick || typeof pick.token !== "string" || pick.token === "") {
    console.error("[revoke] ✗ tokens.json 无可用凭据——运行中吊销须持有效凭据；或老三步 stop→改盘→up（盘面直删仍有效）");
    process.exit(3);
  }
  // SX-02 吊销闸客户端预检（与 /revoke 端点同判据单源）：凭据自身身份＝self 放行；跨身份须
  // admin capability。bearerAgentId 从 tokens.json 反查凭据归属身份（T1 后 pick 非目标优先，
  // 有他人凭据时必然跨身份 → 闸拦；目标唯一持有者 → self 轮换）。
  const bearerAgentId = entries.find((e) => e.token === pick.token)?.agent_id;
  if (bearerAgentId !== undefined && bearerAgentId !== agentId && !hasAdminCapability(home)) {
    console.error(`[revoke] ✗ 403：默认仅可吊销自己（self）。${adminCapabilityHint()}`);
    process.exit(8);
  }
  let res: Response;
  try {
    res = await fetch(`http://127.0.0.1:${cl.cfg.port}/revoke`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${pick.token}` },
      body: JSON.stringify({ agent_id: agentId }),
    });
  } catch {
    console.error(`[revoke] ✗ 端口 ${cl.cfg.port} 无响应：总线未运行。两路：① bus up 后重试（吊销即时生效含内存面）；② 老三步 stop→改盘→up`);
    process.exit(4);
  }
  if (res.status === 401) {
    console.error("[revoke] ✗ 401：本地凭据与 server 名册不齐（tokens.json 与 principals.json 漂移？）——bus doctor --check 看");
    process.exit(5);
  }
  if (res.status === 403) {
    // 双保险：客户端预检漏判（如 capability 判据漂移）时服务端闸兜底——同一文案可行动性
    const j = (await res.json().catch(() => ({}))) as { message?: string };
    console.error(`[revoke] ✗ 403：${j.message ?? "默认仅 self"}`);
    process.exit(8);
  }
  if (res.status === 404) {
    const j = (await res.json().catch(() => ({}))) as { message?: string };
    console.error(`[revoke] ✗ 404：${j.message ?? "查无此 agent_id"}`);
    process.exit(6);
  }
  if (!res.ok) {
    const j = (await res.json().catch(() => ({}))) as { message?: string };
    console.error(`[revoke] ✗ HTTP ${res.status}：${j.message ?? res.statusText}`);
    process.exit(7);
  }
  const j = (await res.json().catch(() => ({}))) as { agent_id?: string; issued_removed?: number; tokens_removed?: number; mem_removed?: number; self_revoked?: boolean };
  console.log(`[revoke] ✓ agent_id=${j.agent_id} issued-=${j.issued_removed} tokens-=${j.tokens_removed} mem-=${j.mem_removed}——该身份全部 token 即时失效`);
  if (j.self_revoked === true) console.log("[revoke] ⚠ 吊销的是当前 Bearer 身份自身——后续请求将 401（轮换场景：bus init 重铸新身份）");
}

/** --since 解析（2026-12-04 常政旨「三类开工」销账——原仅 parseArgs 声明零消费、传了静默无效）：
 *  接受 ISO 8601 时间戳或相对时长（30m/2h/1d）；解析败显式报错 exit 2（静默丢参比报错危险——
 *  「以为过滤了其实全量」比「报错重敲」贵）。 */
function parseSinceMs(raw: string | undefined, nowMs: number): number | undefined {
  if (raw === undefined) return undefined;
  const rel = raw.match(/^(\d+)([mhd])$/);
  if (rel !== null) {
    const unitMs = rel[2] === "m" ? 60_000 : rel[2] === "h" ? 3_600_000 : 86_400_000;
    return nowMs - Number(rel[1]) * unitMs;
  }
  const t = Date.parse(raw);
  if (Number.isNaN(t)) {
    console.error(`[bus log] --since 无法解析：${raw}（接受 ISO 8601 时间戳或相对时长如 30m/2h/1d）`);
    process.exit(2);
  }
  return t;
}

function cmdLog(home: string, argv: string[]): void {
  const { values } = parseArgs({
    args: argv.slice(1),
    options: {
      since: { type: "string" },
      all: { type: "boolean" },
      json: { type: "boolean" },
      workspace: { type: "string" },
    },
  });
  const asJson = values.json === true;
  const sinceMs = parseSinceMs(values.since, Date.now());
  const inWindow = (iso: string): boolean => sinceMs === undefined || Date.parse(iso) >= sinceMs;
  const registry = loadWorkspacesFile(home);
  const filterWs = values.workspace;
  for (const w of registry.workspaces) {
    if (filterWs && !w.root.includes(filterWs) && !w.key.includes(filterWs.toLowerCase())) continue;
    const busDir = path.join(w.root, ".agent-bus");
    if (!fs.existsSync(busDir)) continue;
    console.log(`\n=== ${w.root} ===`);
    const rows: { kind: string; text: string }[] = [];
    const cur = readJsonl<BusEvent>(path.join(busDir, "events.jsonl"));
    for (const e of cur.rows) {
      if (!inWindow(e.ts)) continue;
      rows.push(asJson ? { kind: e.kind, text: JSON.stringify(e) } : { kind: e.kind, text: formatEvent(e, false) });
    }
    if (values.all) {
      for (const f of fs.readdirSync(busDir).filter((f) => /^events-\d+\.jsonl$/.test(f))) {
        const r = readJsonl<BusEvent>(path.join(busDir, f));
        for (const e of r.rows) if (inWindow(e.ts)) rows.push(...eventLines(e));
      }
      const archiveDir = path.join(busDir, "archive");
      if (fs.existsSync(archiveDir)) {
        for (const f of fs.readdirSync(archiveDir).filter((f) => isArchiveName(f))) {
          void readJsonlGz<BusEvent>(path.join(archiveDir, f)).then((r) => {
            for (const e of r.rows) if (inWindow(e.ts)) console.log(formatEvent(e, asJson));
          });
        }
      }
      const ledger: LedgerRow[] = readJsonl<LedgerRow>(path.join(busDir, "ledger.jsonl")).rows;
      for (const row of ledger) {
        if (!inWindow(row.at)) continue;
        console.log(`[ledger] seq=${row.seq} ${row.task_id} ${row.terminal}${row.result_ref ? ` result_ref=${row.result_ref}` : ""}${row.reason ? ` reason=${row.reason}` : ""}`);
      }
    }
    rows.sort((a, b) => Number((a.text.match(/seq=(\d+)/)?.[1] ?? 0)) - Number((b.text.match(/seq=(\d+)/)?.[1] ?? 0)));
    for (const r of rows) console.log(r.text);
  }
}

function eventLines(e: BusEvent): { kind: string; text: string }[] {
  return [{ kind: e.kind, text: formatEvent(e, false) }];
}

function formatEvent(e: BusEvent, asJson: boolean): string {
  if (asJson) return JSON.stringify(e);
  const task = e.task_id ? ` ${e.task_id}` : "";
  const agent = e.agent_id ? ` by=${e.agent_id}` : "";
  return `seq=${e.seq} ${e.ts} ${e.kind}${task}${agent}`;
}

function pickCheckStagedToken(home: string, workspaceRoot?: string): string {
  const entries = Object.values(loadTokensFile(home).tokens).filter((e) => typeof e.token === "string" && e.token !== "");
  if (entries.length === 0) return "";
  let wantedKey: string | undefined;
  if (workspaceRoot !== undefined) {
    try { wantedKey = normalizeWorkspaceRoot(workspaceRoot).key; } catch { /* 非法路径留给 /state 返回 400 */ }
  }
  const principals = new Map(loadPrincipals(home).principals.map((p) => [p.agent_id, p]));
  const matching = wantedKey === undefined ? [] : entries.filter((e) => principals.get(e.agent_id)?.workspace_roots.includes(wantedKey));
  const pool = matching.length > 0 ? matching : entries;
  pool.sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
  return pool[0]?.token ?? "";
}

async function cmdCheckStaged(home: string, argv: string[]): Promise<void> {
  const { values } = parseArgs({
    args: argv.slice(1),
    options: {
      files: { type: "string" },
      workspace_root: { type: "string" },
    },
  });
  const files = (values.files ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  if (files.length === 0) {
    console.error("用法：bus check-staged --files <a.ts,b.ts> [--workspace_root <git root>]");
    process.exit(2);
  }
  // 新鲜度（B20）：server 健康则查 GET /state，不健康回落 state.json（接受 ≤60s 滞后）
  type TaskState = { task_id: string; status: string; lease_owner: string | null; active_files: string[] };
  let tasks: TaskState[] | null = null;
  let source = "";
  const cfg = loadConfig(home);
  const token = pickCheckStagedToken(home, values.workspace_root);
  if (!token) console.error("[check-staged] 本机无可用凭据，改用 state.json（陈旧面）");
  try {
    const r = await fetch(`http://127.0.0.1:${cfg.port}/state${values.workspace_root ? `?workspace_root=${encodeURIComponent(values.workspace_root)}` : ""}`, {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(1500),
    });
    if (r.ok) {
      const j = (await r.json()) as { tasks: TaskState[] };
      tasks = j.tasks;
      source = `server :${cfg.port}`;
    } else if (r.status === 401) {
      console.error("[check-staged] server 名册不认此凭据，回落 state.json");
    } else if (r.status === 403) {
      console.error("[check-staged] 该身份未观测本工作区，回落 state.json");
    }
  } catch {
    /* 回落 */
  }
  if (!tasks) {
    const wsRoot = values.workspace_root;
    if (!wsRoot) {
      console.error("[check-staged] server 不健康且未传 --workspace_root，无法回落 state.json");
      process.exit(2);
    }
    const stateFile = path.join(wsRoot, ".agent-bus", "state.json");
    const saved = readJson<{ tasks: TaskState[] }>(stateFile);
    tasks = saved?.tasks ?? [];
    source = "state.json（≤60s 滞后）";
  }
  const conflicts: { task_id: string; holder: string | null; files: string[] }[] = [];
  for (const t of tasks) {
    const hit = files.filter((f) => t.active_files.some((a) => a === f || a.endsWith("/" + f) || f.endsWith("/" + a)));
    if (hit.length > 0) conflicts.push({ task_id: t.task_id, holder: t.lease_owner, files: hit });
  }
  if (conflicts.length > 0) {
    console.warn(`[check-staged] ⚠ 冲突检测（来源 ${source}）：以下文件正被其他任务持有：`);
    for (const c of conflicts) {
      console.warn(`  ${c.task_id}（holder=${c.holder ?? "无"}）：${c.files.join(", ")}`);
    }
    if (process.env["BUS_STRICT"] === "1") {
      console.error("[check-staged] BUS_STRICT=1 → 拒绝提交");
      process.exit(1);
    }
    console.warn("[check-staged] warn-only：不阻止提交（BUS_STRICT=1 可改为拒绝）");
  } else {
    console.log(`[check-staged] 无冲突（来源 ${source}，files=${files.length}）`);
  }
}

/**
 * bus forget（t-0358 件②，常政 11-29 批准；方案卷 §件2）：工作区退出命令，收拢手工五步。
 *
 * 执行序（方案卷定案）：
 *   ① 预览（默认 dry-run 语义：无 --force 时只列将执行的动作清单即止）；
 *   ② 安全校验（任一命中即拒，--force 显式放行）：该区在飞/未终态任务；duty 该区当值条目或池占用；
 *   ③ home 侧四清：workspaces.json 删注册／principals.json 清 cursor／duty.json 清条目／池文件删——
 *      各留 .bak-forget 一份（回滚面）；
 *   ④ 项目 .agent-bus/ 默认不删（审计真源底线）——--purge-data 显式才连目录删除；
 *   ⑤ 总线生命周期：forget 前自动 stop、清后自动 up（workspaces.json 无 mtime 热重载铁课）。
 *
 * 底线（方案卷三件共守）：events/ledger/payload-digests 审计真源不删。
 */
async function cmdForget(home: string, argv: string[]): Promise<void> {
  const { values, positionals } = parseArgs({
    args: argv.slice(1),
    options: {
      "dry-run": { type: "boolean" },
      force: { type: "boolean" },
      "purge-data": { type: "boolean" },
    },
    allowPositionals: true,
  });
  const target = (positionals as string[])[0];
  if (!target) {
    console.error("用法：bus forget <workspace-key|路径> [--dry-run] [--force] [--purge-data]");
    process.exit(2);
  }
  const dryRun = values["dry-run"] === true;
  const force = values.force === true;
  const purgeData = values["purge-data"] === true;
  const { key } = normalizeWorkspaceRoot(target);
  const registry = loadWorkspacesFile(home);
  const entry = registry.workspaces.find((w) => w.key === key || normalizeWorkspaceRoot(w.root).key === key);
  if (!entry) {
    console.error(`[forget] 注册表无此工作区：${key}（bus doctor 看现役清单）`);
    process.exit(2);
  }
  const root = entry.root;
  const busDir = path.join(root, ".agent-bus");
  const actions: string[] = [];
  console.log(`[forget] 目标工作区：key=${entry.key} root=${root}`);

  // ② 安全校验：在飞/未终态任务（state.json tasks 非 terminal）＋ 当值占用（duty 条目/池占用）
  const stateFile = path.join(busDir, "state.json");
  const saved = readJson<{ tasks?: { task_id: string; status: string }[] }>(stateFile);
  const inflight = (saved?.tasks ?? []).filter((t) => !["completed", "failed", "cancelled", "expired"].includes(t.status));
  if (inflight.length > 0 && !force) {
    console.error(`[forget] ✘ 拒绝：该区有 ${inflight.length} 张在飞/未终态任务（${inflight.map((t) => `${t.task_id}:${t.status}`).join("、")}）——先办结或 --force`);
    process.exit(3);
  }
  const duty = loadDutyForForget(home);
  const dutyHits = duty.filter((d) => (d.workspace ?? "").toLowerCase() === entry.key);
  if (dutyHits.length > 0 && !force) {
    console.error(`[forget] ✘ 拒绝：duty 有该区当值条目（${dutyHits.map((d) => d.seat).join("、")}）——先挂印（bus_checkout）或 --force`);
    process.exit(3);
  }
  const poolHit = listPools(home).find((p) => p.workspace_key === entry.key && Array.isArray(p.occupancy) && p.occupancy.length > 0);
  if (poolHit && !force) {
    console.error(`[forget] ✘ 拒绝：池 ${poolHit.workspace_key} 有占用（${(poolHit.occupancy ?? []).length} 席）——先挂印或 --force`);
    process.exit(3);
  }
  if (force && (inflight.length > 0 || dutyHits.length > 0 || poolHit)) {
    console.log(`[forget] ⚠ --force 放行安全闸（在飞=${inflight.length} duty=${dutyHits.length} 池占用=${poolHit ? "有" : "无"}）`);
  }

  // ③ 动作清单（dry-run/预览即止）
  actions.push(`workspaces.json 删注册条目 ${entry.key}`);
  actions.push(`principals.json 清该区拉档 cursor`);
  if (dutyHits.length > 0) actions.push(`duty.json 删该区当值条目 ×${dutyHits.length}`);
  if (fs.existsSync(poolPathOf(home, entry.key))) actions.push(`identity-pools 池文件删（${path.basename(poolPathOf(home, entry.key))}）`);
  if (purgeData) actions.push(`⚠ 项目 .agent-bus/ 整目录删除（--purge-data，审计真源随删——含 events/ledger/payload-digests）`);
  else actions.push(`项目 .agent-bus/ 保留（审计真源；--purge-data 才删）`);
  actions.push(`总线 stop → 清 → up（workspaces.json 无 mtime 热重载铁课）`);

  if (dryRun || !force) {
    console.log(`[forget] ${dryRun ? "dry-run 预览" : "预览（未传 --force，只列不动）"}——将执行：`);
    for (const a of actions) console.log(`  · ${a}`);
    if (!dryRun) console.log(`[forget] 确认无误后加 --force 执行（或 --dry-run 保持只读）`);
    return;
  }

  // ⑤ stop 先行（写面在 server 停机窗进行）
  console.log(`[forget] [1/4] 总线 stop…`);
  await cmdDown(home);

  // ③ home 四清（各留 .bak-forget）
  console.log(`[forget] [2/4] home 四清…`);
  const bak = (file: string): string => {
    const bakPath = `${file}.bak-forget`;
    try { fs.copyFileSync(file, bakPath); } catch { /* 原文件缺则无备份 */ }
    return bakPath;
  };
  // 3a workspaces.json
  const wsFile = path.join(home, "workspaces.json");
  bak(wsFile);
  const kept = registry.workspaces.filter((w) => w.key !== entry.key);
  saveWorkspacesForget(home, kept);
  console.log(`  · workspaces.json：${registry.workspaces.length} → ${kept.length} 条（.bak-forget 已留）`);
  // 3b principals.json cursor
  const prFile = path.join(home, "principals.json");
  bak(prFile);
  const prRaw = readJson<Record<string, unknown>>(prFile);
  if (prRaw && Array.isArray(prRaw["principals"])) {
    let cleaned = 0;
    for (const p of prRaw["principals"] as Record<string, unknown>[]) {
      if (typeof p["workspace_key"] === "string" && p["workspace_key"].toLowerCase() === entry.key) { delete p["cursor"]; cleaned += 1; }
    }
    fs.writeFileSync(prFile, JSON.stringify(prRaw, null, 2), "utf8");
    console.log(`  · principals.json：清 ${cleaned} 条该区 cursor（.bak-forget 已留）`);
  }
  // 3c duty.json 条目
  const dutyFile = path.join(home, "duty.json");
  if (dutyHits.length > 0) {
    bak(dutyFile);
    const dutyRaw = readJson<Record<string, unknown>>(dutyFile);
    if (dutyRaw && Array.isArray(dutyRaw["duty"])) {
      const dutyArr = dutyRaw["duty"] as Record<string, unknown>[];
      const before = dutyArr.length;
      dutyArr.filter((d) => String(d["workspace"] ?? "").toLowerCase() !== entry.key);
      const keptDuty = dutyArr.filter((d) => String(d["workspace"] ?? "").toLowerCase() !== entry.key);
      dutyRaw["duty"] = keptDuty;
      fs.writeFileSync(dutyFile, JSON.stringify(dutyRaw, null, 2), "utf8");
      console.log(`  · duty.json：${before} → ${keptDuty.length} 条（.bak-forget 已留）`);
    }
  }
  // 3d 池文件
  const poolFile = poolPathOf(home, entry.key);
  if (fs.existsSync(poolFile)) {
    bak(poolFile);
    fs.rmSync(poolFile, { force: true });
    console.log(`  · 池文件删：${path.basename(poolFile)}（.bak-forget 已留）`);
  }

  // ④ 项目 .agent-bus（默认保留）
  if (purgeData) {
    console.log(`[forget] [3/4] --purge-data：删除项目 ${busDir}（审计真源随删——已二次确认语义）…`);
    fs.rmSync(busDir, { recursive: true, force: true });
  } else {
    console.log(`[forget] [3/4] 项目 .agent-bus/ 保留（审计真源底线）`);
  }

  // ⑤ up 恢复
  console.log(`[forget] [4/4] 总线 up…`);
  const nodeArgs = cliNodeArgs();
  const { spawn } = await import("node:child_process");
  // 平台分叉（2026-12-01 跨平台适配，同 shim spawnBusUp）：Windows＝N2-v2 cmd start /b 中间人
  // （压窗＋跨中间父退出存活）；POSIX＝detached（setsid 语义）脱离调用方——cmd.exe 在 POSIX 无
  // 存在，裸 spawn detached 即可（无 WT 压窗诉求）。**Windows 分支不得加 detached**（detached 给
  // cmd 自开新控制台照样被 WT 接管，8:38 真机复现）。
  const isWin = process.platform === "win32";
  const child = isWin
    ? spawn("cmd.exe", ["/c", "start", "/b", "", process.execPath, ...nodeArgs, "up"], {
        stdio: "ignore",
        windowsHide: true,
        env: { ...process.env, AGENT_BUS_HOME: home },
      })
    : spawn(process.execPath, [...nodeArgs, "up"], {
        stdio: "ignore",
        detached: true,
        env: { ...process.env, AGENT_BUS_HOME: home },
      });
  child.unref();
  const cfg = loadConfig(home);
  const port = cfg.port ?? 17341;
  for (let i = 0; i < 100; i += 1) {
    await new Promise((r) => setTimeout(r, 200));
    const ok = await new Promise<boolean>((resolve) => {
      import("node:http").then(({ default: http }) => {
        const req = http.get({ host: "127.0.0.1", port, path: "/healthz", timeout: 1200 }, (res2) => {
          let body = "";
          res2.on("data", (c: Buffer) => (body += c.toString("utf8")));
          res2.on("end", () => {
            try { resolve((JSON.parse(body) as Record<string, unknown>)["status"] === "ready"); } catch { resolve(false); }
          });
        });
        req.on("error", () => resolve(false));
        req.on("timeout", () => { req.destroy(); resolve(false); });
      });
    });
    if (ok) { console.log(`[forget] ✓ 完成：bus_status 已不再出现 ${entry.key}（port=${port} ready）`); return; }
  }
  console.error(`[forget] up 后 20s 未就绪（port=${port}）——手动 bus up 观察输出`);
  process.exit(2);
}

/** forget 专用：loadDuty 的轻量版（只取 duty 数组的 workspace/seat，容错七形态照旧）。 */
function loadDutyForForget(home: string): { seat: string; workspace: string }[] {
  const saved = readJson<{ duty?: unknown }>(path.join(home, "duty.json"));
  if (!saved || !Array.isArray(saved["duty"])) return [];
  const out: { seat: string; workspace: string }[] = [];
  for (const raw of saved["duty"] as unknown[]) {
    if (raw !== null && typeof raw === "object" && typeof (raw as Record<string, unknown>)["workspace"] === "string") {
      out.push({ seat: String((raw as Record<string, unknown>)["seat"] ?? "?"), workspace: String((raw as Record<string, unknown>)["workspace"]) });
    }
  }
  return out;
}

/** forget 专用：workspaces.json 原位重写（schema_version 保留，temp+rename 同 saveWorkspacesFile 语义）。 */function saveWorkspacesForget(home: string, kept: { key: string; root: string }[]): void {
  const file = path.join(home, "workspaces.json");
  const raw = readJson<Record<string, unknown>>(file);
  const out = { ...(raw ?? {}), schema_version: typeof raw?.["schema_version"] === "number" ? raw["schema_version"] : 1, workspaces: kept };
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(out, null, 2), "utf8");
  fs.renameSync(tmp, file);
}

/**
 * bus watch-enroll（t-0365 丙，常政裁「乙＋丙一起」）：值守覆盖登记 CLI 正路。
 *
 * 行为：读 hook-state/watch-seats.json（缺＝空清单起步）→ 幂等查重（同 ws+agent 已在 →
 * 「已在圈」exit 0，零写盘）→ 追加 → 原子写（temp+rename，写失败不动原文件＝#21 安全向）→
 * audit 行 hook-state/watch-seats-enroll.log（防静默）。ide 白名单 kimi/codex/opencode
 * （池席不入清单——已知限制 #23）。热加载面（bus-watch 每轮 mtime diff）自动拾取，≤1 轮询周期生效。
 */
function cmdWatchEnroll(home: string, argv: string[]): void {
  const { values } = parseArgs({
    args: argv.slice(1),
    options: {
      ws: { type: "string" },
      agent: { type: "string" },
      ide: { type: "string" },
      timeoutMs: { type: "string" },
    },
  });
  if (!values.ws || !values.agent || !values.ide) {
    console.error("用法：bus watch-enroll --ws <绝对路径正斜杠> --agent <agent_id> --ide <kimi|codex|opencode> [--timeoutMs n]");
    process.exit(2);
  }
  const IDE_WHITELIST = ["kimi", "codex", "opencode"];
  if (!IDE_WHITELIST.includes(values.ide)) {
    console.error(`[watch-enroll] ✘ ide=${values.ide} 不在白名单（${IDE_WHITELIST.join("/")}）——池席不入清单（已知限制 #23：池席走池占用在场门卫语义）`);
    process.exit(3);
  }
  const ws = values.ws.replace(/\\/g, "/").trim().replace(/\/+$/, "").toLowerCase();
  const agent = values.agent.trim();
  let timeoutMs: number | undefined;
  if (values.timeoutMs !== undefined) {
    const t = Number(values.timeoutMs);
    if (!Number.isFinite(t) || t <= 0) {
      console.error(`[watch-enroll] ✘ --timeoutMs 须为正数（got=${values.timeoutMs}）`);
      process.exit(2);
    }
    timeoutMs = t;
  }
  const hookState = path.join(home, "hook-state");
  fs.mkdirSync(hookState, { recursive: true });
  const manifestFile = path.join(hookState, "watch-seats.json");
  let seats: { ws: string; agent: string; ide: string; timeoutMs?: number }[] = [];
  if (fs.existsSync(manifestFile)) {
    try {
      let text = fs.readFileSync(manifestFile, "utf8");
      if (text.charCodeAt(0) === 0xfeff) text = text.slice(1); // BOM 坑照旧三先例
      const parsed = JSON.parse(text);
      const rawList = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.seats) ? parsed.seats : null;
      if (rawList === null) {
        console.error(`[watch-enroll] ✘ 清单形状不对（须 {"seats":[…]} 或裸数组）——保留原文件不动（#21 安全向），人工修后重跑`);
        process.exit(3);
      }
      seats = rawList;
    } catch (e) {
      console.error(`[watch-enroll] ✘ 清单坏 JSON（${String((e as Error)?.message ?? e).slice(0, 80)}）——保留原文件不动（#21 安全向），人工修后重跑`);
      process.exit(3);
    }
  }
  const norm = (p: string) => p.replace(/\\/g, "/").trim().replace(/\/+$/, "").toLowerCase();
  if (seats.some((s) => s.agent === agent && norm(s.ws) === ws)) {
    console.log(`[watch-enroll] 已在圈：${agent}@${ws}（幂等，零写盘）`);
    process.exit(0);
  }
  const newSeat: { ws: string; agent: string; ide: string; timeoutMs?: number } = { ws, agent, ide: values.ide };
  if (timeoutMs !== undefined) newSeat.timeoutMs = timeoutMs;
  const next = { schema_version: 1, seats: [...seats, newSeat] };
  const tmp = `${manifestFile}.tmp`;
  try {
    fs.writeFileSync(tmp, JSON.stringify(next, null, 2), "utf8");
    fs.renameSync(tmp, manifestFile);
  } catch (e) {
    try { fs.rmSync(tmp, { force: true }); } catch { /* 半成品清理尽力 */ }
    console.error(`[watch-enroll] ✘ 原子写失败：${String((e as Error)?.message ?? e).slice(0, 120)}——原文件未动（#21 安全向）`);
    process.exit(4);
  }
  // audit 行（防静默）：登记动作留痕
  try {
    fs.appendFileSync(path.join(hookState, "watch-seats-enroll.log"), `${new Date().toISOString()} enroll agent=${agent} ws=${ws} ide=${values.ide}${timeoutMs !== undefined ? ` timeoutMs=${timeoutMs}` : ""}\n`);
  } catch { /* 留痕失败不回滚登记（主线已落盘） */ }
  console.log(`[watch-enroll] ✓ 已登记：${agent}@${ws}（ide=${values.ide}${timeoutMs !== undefined ? ` timeoutMs=${timeoutMs}` : ""}）`);
  console.log(`[watch-enroll] 热加载 ≤1 轮询周期生效（值守器在跑即免重启）；bus_status 显式传 workspace_root 可核 watch_coverage=enrolled`);
}

main().catch((e) => {
  const msg = e instanceof Error ? e.message : String(e);
  // 用法/环境类错误只给一行可行动文案（不再甩内部堆栈）；排障需要时 BUS_DEBUG=1 看全栈。
  if (process.env.BUS_DEBUG === "1" || process.argv.includes("--debug")) {
    console.error(`[agent-bus] ${e instanceof Error ? e.stack ?? msg : msg}`);
  } else {
    console.error(`[agent-bus] ${msg}`);
  }
  process.exit(1);
});
