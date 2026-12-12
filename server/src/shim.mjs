// shim.mjs — stdio 自启代理（P0-M2，无状态，走 serveStdio；§7.1-9 不手写 stdio↔HTTP 管道）
// D3：stdio 握手立即完成（绝不等待总线），首次工具调用非阻塞；
// 验收 11：总线未运行 → 工具调用返回可读错误，同时后台拉起 bus up（bus.lock 互斥保证双 IDE 冷启不双实例），
// 之后无需人工干预自动恢复。
// 用法：node <server>/src/shim.mjs [--agent <name>] [--port <port>]
// （批 S 2026-11-24 御批：直启 node——本文件纯 JS 零 TS import；旧 tsx 外层写法仍兼容但纯浪费一进程）
// token 从 ~/.agent-bus/{tokens.json,principals.json} 按 name 解析——token 不进任何 IDE 配置文件（验收 6 M2 条款）。
// #12 v2（2026-12-01）：明文真源在 tokens.json（专用密钥文件，principals.json 只落 hash）；
// 旧 home 未迁移时 issued[].token 退回兼容（双读）。
// 零 init 自铸（2026-12-01 常政令）：带 --agent 启动而无身份 → 不再 exit(2)，首次工具调用时
// 向本机总线 POST /bootstrap 自铸（服务端幂等复用／明文遗失自动重铸），token 不落 IDE 配置。
// 唯一保留的启动期硬错＝未传 --agent 且 home 里没有任何身份（无从推导 name）。
import { parseArgs } from "node:util";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";
import { McpServer } from "@modelcontextprotocol/server";
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { z } from "zod";

const { values } = parseArgs({
  args: process.argv.slice(2),
  options: { agent: { type: "string" }, port: { type: "string" } },
});

/**
 * import 安全守卫（P2 双 schema 一致性断言依赖动态 import 本文件，提案 §5.2 复审 §2.2 定案 A）：
 * 置 AGENT_BUS_SHIM_NO_SERVE=1 时只装载 schema 表供断言/探测，不查 token、不进 stdio 服务。
 * 正常 shim 启动（bus init 部署的命令行）不受影响。
 */
const importOnly = process.env["AGENT_BUS_SHIM_NO_SERVE"] === "1";

const shimDir = path.dirname(fileURLToPath(import.meta.url));
const bundled = path.basename(shimDir) === "dist";
const serverDir = bundled ? path.dirname(shimDir) : path.join(shimDir, ".."); // server/ 或发布包根
const serverSrcDir = bundled ? path.join(serverDir, "dist") : path.join(serverDir, "src"); // dist 发布态以 dist 为源码指纹面
const serverBinDir = path.join(serverDir, "bin"); // bin 亦入指纹（t-0056 §五.1；与 codefingerprint.ts 同口径）
const home = process.env["AGENT_BUS_HOME"] ?? path.join(os.homedir(), ".agent-bus");

// ---- token / 端口解析（全部本机文件，不依赖 IDE 配置携带任何密钥） ----
function loadJson(file) {
  try {
    return JSON.parse(fs.readFileSync(path.join(home, file), "utf8"));
  } catch {
    return null;
  }
}
const issued = (loadJson("principals.json") ?? { issued: [] }).issued ?? [];
const tokens = (loadJson("tokens.json") ?? { tokens: {} }).tokens ?? {};
// #12 v2 双读：tokens.json（`<ide>:<name>` 键）优先 → 旧形态 issued[].token 退回（未迁移 home）。
// 零 init 自铸：有 --agent 而无身份 → 占位 entry（token=null），首次工具调用时 /bootstrap 自铸。
const entry = (() => {
  const base = values.agent
    ? issued.find((i) => i.name === values.agent || i.agent_id === values.agent)
    : issued[0];
  if (!base) {
    if (!values.agent) return null; // 无 --agent 又无任何身份 → 无从自铸，启动期硬错（下方）
    // bus-<ide> 惯例推导 ide（bus-cursor→cursor；非惯例名 ide=name——agent_id 前缀取前 4 字符，deploy 同款）
    return {
      name: values.agent,
      ide: (/^bus-(.+)$/.exec(values.agent) || [])[1] ?? values.agent,
      agent_id: null,
      token: null,
    };
  }
  const t = tokens[`${base.ide}:${base.name}`]?.token;
  const token =
    typeof t === "string" && t !== ""
      ? t
      : typeof base.token === "string" && base.token !== ""
        ? base.token
        : null;
  return { name: base.name, ide: base.ide, agent_id: base.agent_id, token };
})();
if (!importOnly && !entry) {
  console.error(
    `[shim] 未找到 token 且未传 --agent：先运行 bus init --ide <ide> --name <name>（或部署配置里带上 --agent）`,
  );
  process.exit(2);
}

/** 每次探测前重读 config.json（bus 可能因陌生端口占用而 +1 并持久化）。
 *  AGENT_BUS_HOME 已显式指定却读不到 config.json → 返回 null（fail-closed，绝不回落 17341）：
 *  默认端口是生产总线，隔离 home 静默回落会连上真总线并铸身份（2026-12-12 实漏事故真因）。 */
function currentPort() {
  if (values.port) return Number(values.port);
  try {
    return Number(JSON.parse(fs.readFileSync(path.join(home, "config.json"), "utf8")).port ?? 17341);
  } catch {
    return process.env["AGENT_BUS_HOME"] ? null : 17341;
  }
}

/** AGENT_BUS_HOME 缺 config.json 的可行动错误（fail-closed 出口） */
function busHomePortError() {
  return (
    `AGENT_BUS_HOME 指向的目录缺少 config.json，无法确定端口：${home}\n` +
    `为避免误连默认端口 17341（可能是生产总线），本次调用已拒绝。\n` +
    `处置：在该目录写入 {"port": <隔离端口>} 后重试；或取消 AGENT_BUS_HOME 使用默认家目录。`
  );
}

// ---- 源码指纹（B1/S1，2026-11-16 御批）----
// 目的：上游总线是独立长命进程，可能跑着旧代码。shim 与上游指纹不一致时明确报
// 「上游是旧代码，请 bus restart」，而不是让工具调用莫名报 `Tool xxx not found`。
//
// ⚠️ 双份同步纪律：本函数与 server/src/codefingerprint.ts 的 codeFingerprints() 必须
// 口径完全一致（src/bin 目录 .ts/.mjs **递归全体**，按相对路径排序，逐文件喂
// 相对路径+NUL 与文件内容，sha256 前 12 位）。src 主指纹不一致阻断；bin 辅助指纹只提示。
// 2026-11-25 御批改内容哈希（原 mtime+size）：旧口径把「内容不变 mtime 变」判成旧码，
// 变异还原/checkout/重存全假红。漂移由 acc-17 B1-b 一致性断言钉死。
const { createHash } = await import("node:crypto");

function collectCodeFilesLocal(dir, relBase, out) {
  const entries = fs
    .readdirSync(dir, { withFileTypes: true })
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  for (const e of entries) {
    const full = path.join(dir, e.name);
    const rel = relBase === "" ? e.name : `${relBase}/${e.name}`;
    if (e.isDirectory()) collectCodeFilesLocal(full, rel, out);
    else if (e.name.endsWith(".ts") || e.name.endsWith(".mjs")) out.push([full, rel]);
  }
}

function codeFingerprintsLocal() {
  try {
    const srcHash = createHash("sha256");
    const binHash = createHash("sha256");
    const combinedHash = createHash("sha256");
    for (const [dir, prefix, target] of [
      [serverSrcDir, "", srcHash],
      [serverBinDir, "bin/", binHash],
    ]) {
      const files = []; // [绝对路径, 相对路径]
      collectCodeFilesLocal(dir, prefix, files);
      files.sort((a, b) => (a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0));
      for (const [full, rel] of files) {
        const content = fs.readFileSync(full);
        for (const h of [target, combinedHash]) {
          h.update(`${rel}\0`, "utf8");
          h.update(content);
          h.update("\0", "utf8");
        }
      }
    }
    // dist 兼容面（12-09 晚 DSH 插件批）：build-info 烙值之前的旧 bundled 上游报的是 dist
    // 产物集 hash（codefingerprint.ts 旧 bundled 分支）——shim 双面比对任一命中即放行，
    // 灭「同码死挡」（同仓同码、仅指纹域不同＝每个 shim 进程第一调必红的真根因）。
    let dist = null;
    try {
      const distDir = path.join(serverDir, "dist");
      const distHash = createHash("sha256");
      const distFiles = [];
      collectCodeFilesLocal(distDir, "", distFiles);
      distFiles.sort((a, b) => (a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0));
      if (distFiles.length > 0) {
        for (const [full, rel] of distFiles) {
          distHash.update(`${rel}\0`, "utf8");
          distHash.update(fs.readFileSync(full));
          distHash.update("\0", "utf8");
        }
        dist = distHash.digest("hex").slice(0, 12);
      }
    } catch {
      /* 无 dist（源码安装形态）→ dist=null，不参与比对 */
    }
    // 烙值面（12-12 P0）：bundled 形态读 dist/build-info.json 的 src_hash——上游若是
    // build 时烙值的 bundled server（发布包/手工 dist 启动），本 shim 无 src 可比，
    // 只有烙值面能判「同一次 build」。**仅 bundled 启用**：源码态必须用现算 src，不认旧烙值
    // （否则 src 已改而旧 dist 在跑时会被误放行）。
    let stamp = null;
    if (bundled) {
      try {
        const info = JSON.parse(fs.readFileSync(path.join(serverDir, "dist", "build-info.json"), "utf8"));
        if (typeof info.src_hash === "string" && info.src_hash !== "") stamp = info.src_hash;
      } catch {
        /* 旧 dist 无烙值 */
      }
    }
    return {
      src: srcHash.digest("hex").slice(0, 12),
      bin: binHash.digest("hex").slice(0, 12),
      dist,
      stamp,
      combined: combinedHash.digest("hex").slice(0, 12),
    };
  } catch {
    return { src: "unknown", bin: "unknown", dist: null, stamp: null, combined: "unknown" };
  }
}

/** 上游 /healthz 的完整响应（含 code_hash）；失败/未就绪返回 null */
function healthzInfo(port) {
  return fetch(`http://127.0.0.1:${port}/healthz`, { signal: AbortSignal.timeout(1500) })
    .then((r) => r.json())
    .then((j) => (j?.name === "agent-bus" ? j : null))
    .catch(() => null);
}

function healthz(port) {
  // 1.5s 超时的裸 healthz 探测（非 MCP 请求；S-a 的「不手搓」仅约束 MCP 探测/验收，healthz 是纯运维端点）
  return new Promise((resolve) => {
    const req = healthzInfo(port).then((j) => resolve(j !== null && j.status === "ready"));
    void req;
  });
}

// ---- 后台拉起 bus up（一次性；真互斥由 bus.lock/A7 保证——双 shim 同时代码也只可能产出一个实例） ----
const busEntry =
  process.env["AGENT_BUS_ENTRY"] ??
  (bundled ? path.join(serverDir, "dist", "bus.mjs") : path.join(serverDir, "bin", "bus.ts"));
const tsxCli = path.join(serverDir, "node_modules", "tsx", "dist", "cli.mjs");
const busUpArgs = bundled && !process.env["AGENT_BUS_ENTRY"] ? [busEntry, "up"] : [tsxCli, busEntry, "up"];
let spawning = false;
let lastSpawnAt = 0;

function spawnBusUp() {
  if (spawning || !fs.existsSync(busEntry) || (!bundled && !fs.existsSync(tsxCli))) return;
  if (currentPort() === null) return; // 隔离 home 缺 config.json：拒绝拉起到默认端口（fail-closed，见 currentPort）
  if (Date.now() - lastSpawnAt < 8000) return; // 冷却：避免错误配置下反复 spawn
  spawning = true;
  lastSpawnAt = Date.now();
  console.error(`[shim] 总线未运行 → 后台拉起 bus up（home=${home}）`);
  // 平台分叉（2026-12-01 跨平台适配，常政令）：
  //  Windows：N2-v2（御批 2026-11-14，附录 F）经 cmd start /b 中间人脱钩。开窗者＝tsx 内层 spawn
  //    （非外层 detached——S-B 单层 detached 0 窗实证，tools/n2v2-experiment.mjs）；start /b 在 tsx
  //    真实链上压窗且目标跨中间父退出存活（tools/n2v2-m1ts.mjs 决定性臂）。非 detached 直连会随父死。
  //  POSIX（Linux/macOS）：detached:true（setsid 语义）＋unref 即脱离父会话——cmd start /b 是
  //    Windows 专属（POSIX 上 spawn cmd.exe 必 ENOENT，此即已知限制 #4「shim 冷启失效」真因）。
  const isWin = process.platform === "win32";
  const child = isWin
    ? spawn("cmd.exe", ["/c", "start", "/b", "", process.execPath, ...busUpArgs], {
        stdio: "ignore",
        windowsHide: true,
        env: { ...process.env, AGENT_BUS_HOME: home },
      })
    : spawn(process.execPath, busUpArgs, {
        stdio: "ignore",
        detached: true, // POSIX：新会话组，父（shim）退出不连带
        env: { ...process.env, AGENT_BUS_HOME: home },
      });
  child.on("error", (e) => {
    console.error(`[shim] bus up 拉起失败：${e.message}`);
    spawning = false;
  });
  child.unref();
  // detached 子进程成功与否由 healthz 轮询判定；spawning 标志在就绪后解除
  const timer = setInterval(() => {
    const p = currentPort();
    if (p === null) return;
    void healthz(p).then((ok) => {
      if (ok) {
        spawning = false;
        clearInterval(timer);
      }
    });
  }, 500);
  setTimeout(() => {
    clearInterval(timer);
    spawning = false;
  }, 15000);
}

// ---- 上游 MCP 连接：懒建立 + 失效重建 + 零 init 自铸 ----
let upstream = null;
let bootstrapTried = false; // 一次 shim 会话只试一次自铸（失败不刷屏；下轮调用可重试是进程级——stdio shim 每会话一进程）

/** 无身份 → POST /bootstrap 自铸（服务端幂等复用／明文遗失自动重铸）。成功置 entry.token。 */
async function ensureToken(port) {
  if (entry.token) return;
  if (!bootstrapTried) {
    bootstrapTried = true;
    try {
      const r = await fetch(`http://127.0.0.1:${port}/bootstrap`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ide: entry.ide, name: entry.name }),
        signal: AbortSignal.timeout(5000),
      });
      if (r.ok) {
        const j = await r.json();
        if (typeof j.token === "string" && j.token !== "") {
          entry.token = j.token;
          entry.agent_id = typeof j.agent_id === "string" ? j.agent_id : entry.agent_id;
          console.error(
            `[shim] 零 init 自铸成功（/bootstrap → agent_id=${entry.agent_id}）——身份已落盘，后续会话直接复用`,
          );
        }
      } else {
        console.error(`[shim] /bootstrap 自铸被拒（HTTP ${r.status}）`);
      }
    } catch {
      /* 网络面失败 → 落到下方可读错误 */
    }
  }
  if (!entry.token) {
    throw new Error(
      `身份自铸失败（/bootstrap 未换回 token）——检查总线日志，或运行 bus init --ide <ide> --name ${entry.name}`,
    );
  }
}

async function getUpstream(port) {
  if (upstream) return upstream;
  await ensureToken(port); // 首连前保证有 token（有身份时零开销直过）
  const transport = new StreamableHTTPClientTransport(`http://127.0.0.1:${port}/mcp`, {
    requestInit: { headers: { Authorization: `Bearer ${entry.token}` } },
  });
  const client = new Client({ name: "agent-bus-shim", version: "0.1.0" });
  await client.connect(transport);
  upstream = client;
  return client;
}
function dropUpstream() {
  try {
    upstream?.close();
  } catch {
    /* 已断 */
  }
  upstream = null;
}

function errResult(message, kind = "down") {
  // 分型前缀（12-09 晚 DSH 插件批）：「总线启动中/未运行」只描述 down 态——挂在指纹失配
  // 上会把排查引向「总线没起」（重开 bus/找 CLI 全是死胡同，DSH 会话实锚：连跑两条命令
  // 退出码 1 后乱摸文件）。
  const prefix =
    kind === "down"
      ? "总线启动中/未运行，请重试或运行 bus up："
      : kind === "mismatch"
        ? "总线代码指纹不一致："
        : "";
  return {
    content: [{ type: "text", text: prefix + message }],
    isError: true,
  };
}
// 身份自铸失败 ≠ 总线没起（前缀「总线启动中」会误导排查方向）——原样可读透传
const identityErr = (message) => ({ content: [{ type: "text", text: message }], isError: true });
const isIdentityErr = (e) => String(e?.message ?? e).startsWith("身份自铸失败");

/** 等总线就绪（bounded；握手不等待，只有工具调用内最多等 6s——Codex tool_timeout_sec=60s 预算内） */
async function waitReady(timeoutMs = 6000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const port = currentPort();
    if (port === null) return null;
    if (await healthz(port)) return port;
    await new Promise((r) => setTimeout(r, 250));
  }
  return null;
}

// 工具一行描述（12-12 P1）：IDE/agent 的 tools/list 直接可见（此前零描述＝工具选择靠猜）。
// 与 tools.ts 的 description 对齐（那边是完整条款，这里取首句摘要）；新增/改名工具必须同批更新，
// acc-16 断言 11/11 非空且工具名集合一致。
const TOOL_DESCRIPTIONS = {
  bus_status: "拉增量/待办/持有单/委派结果并续约。",
  bus_delegate: "派任务；日常 preset=simple，复核 review。",
  bus_claim: "认领任务（起租 600s），返回上下文与产物。",
  bus_progress: "报进度并续约；status=blocked 让出。",
  bus_complete: "交卷（仅持有者）；result_ref 须已落盘。",
  bus_fail: "交失败并说明原因。",
  bus_cancel: "仅委派方；默认级联取消子任务。",
  bus_seats: "列席位与当值占用；可传 workspace_root 只看该项目池。",
  bus_checkin: "点卯认席；同席同区被占须 takeover:true。",
  bus_checkout: "挂印释放自己的当值 tag。",
  bus_lease_table: "查在飞租约（撞车诊断）。只读。",
};

// ⚠️ 双份同步（硬约束 4，提案 §5.2）：本表与 tools.ts 的 inputSchema 必须工具名与参数键集合完全相同——
// zod 对未知键静默剥除，漏改＝该参数（如 as_tag）经 shim 时被静默丢弃。
// 一致性由 tests/acceptance 的双 schema 一致性断言钉住（断言失败必须真红）。
const schemas = {
  bus_status: z.object({
    since: z.number().int().nonnegative().optional(),
    presence: z.boolean().optional(),
    skill: z.enum(["brief", "full"]).optional(),
    workspace_root: z.string().optional(),
    as_tag: z.string().optional(),
  }),
  bus_delegate: z.object({
    to: z.string(),
    intent: z.string(),
    preset: z.enum(["simple", "review", "chain"]).optional(),
    context_ref: z.string().optional(),
    ttl: z.number().optional(),
    parent_id: z.string().optional(),
    workspace_root: z.string().optional(),
    as_tag: z.string().optional(),
    cross_project: z.boolean().optional(),
    review_tier: z.enum(["L0-self", "L1-lead", "L2-second"]).optional(),
    verdict_required: z.boolean().optional(),
    auto_next: z.boolean().optional(),
    reviewer: z
      .object({ to: z.string(), tier: z.enum(["L0-self", "L1-lead", "L2-second"]).optional() })
      .optional(),
    acceptance: z.array(z.string()).optional(),
  }),
  bus_claim: z.object({
    task_id: z.string(),
    lease_ms: z.number().int().positive().max(3_600_000).optional(),
    workspace_root: z.string().optional(),
    as_tag: z.string().optional(),
  }),
  bus_progress: z.object({
    task_id: z.string(),
    summary: z.string().optional(),
    artifact_ref: z.string().optional(),
    files_touched: z.array(z.string()).optional(),
    status: z.enum(["blocked"]).optional(),
    workspace_root: z.string().optional(),
    as_tag: z.string().optional(),
  }),
  bus_complete: z.object({
    task_id: z.string(),
    result_ref: z.string(),
    summary: z.string().optional(),
    verdict: z.enum(["pass", "revise", "reject"]).optional(),
    findings: z
      .array(z.object({ level: z.enum(["P0", "P1", "P2"]), text: z.string(), ref: z.string().optional() }))
      .optional(),
    next: z
      .union([
        z.object({ kind: z.literal("review") }),
        z.object({ kind: z.literal("rework"), intent: z.string().optional() }),
      ])
      .optional(),
    workspace_root: z.string().optional(),
    as_tag: z.string().optional(),
  }),
  bus_fail: z.object({
    task_id: z.string(),
    reason: z.string(),
    workspace_root: z.string().optional(),
    as_tag: z.string().optional(),
  }),
  bus_cancel: z.object({
    task_id: z.string(),
    reason: z.string().optional(),
    workspace_root: z.string().optional(),
    as_tag: z.string().optional(),
  }),
  // 点卯制 P2 当值三工具（提案 §5.1）——与 tools.ts 同步
  bus_seats: z.object({ workspace_root: z.string().optional() }),
  bus_checkin: z.object({
    seat: z.string(),
    tag: z.string().optional(),
    takeover: z.boolean().optional(),
    workspace: z.string().optional(),
    acting: z.boolean().optional(),
    session_id: z.string().optional(),
  }),
  bus_checkout: z.object({ tag: z.string() }),
  // 在飞租约诊断视图（E2 EV-09 御批落地面 2026-11-25）——与 tools.ts 同步
  bus_lease_table: z.object({ task_id: z.string().optional(), all_workspaces: z.boolean().optional() }),
};

// 解析层拟案 v2（t-0122 堂议甲案）：全部工具 schema 附 client_cwd——callTool 时自动附带
// process.cwd() 作归属解析提示（args 显式传入可覆盖）。server 只读作提示非凭证；
// 双 schema 一致性断言（P2-a）对 tools.ts wsParam 同款字段（acc 解析层批钉死）。
const withClientCwd = (s) => z.object({ ...s.shape, client_cwd: z.string().optional() });
for (const [name, s] of Object.entries(schemas)) schemas[name] = withClientCwd(s);

// ---- 上游代码一致性校验（B1/S1）----
// shim 随 IDE 重启（新代码），总线是独立长命进程（可能仍是旧代码）。两者指纹不一致时，
// 上游缺的正是新工具/新参数，直接转发只会得到 `Tool xxx not found` 或参数被静默丢弃，
// 排查方向全错（看起来像工具没注册）。这里提前拦下并说清原因。
//
// 指纹**每次调用现算**（2026-11-18 连环事故根治）：启动时烙死一份的话，每次部署新码
// 都会废掉所有活会话的 shim（「本 shim=旧 hash」连环撞，当日四次），要人逐 IDE 树杀重拉。
// 现算成本＝~20 文件 stat，亚毫秒级；现算后 shim 恒等于盘上源码，「shim 旧」方向消失，
// 只剩「server 旧」一个真危险方向——报错文案的处置（bus restart）在该方向上永远正确。
let lastMismatchNotice = ""; // 同一 upstream+disk 组合只报一次；匹配轮清空，允许后续再次错配重新提示
let lastBinMismatchNotice = ""; // bin-only 错配只提示一次，不阻断

/**
 * @returns {Promise<string|null>} null＝一致可转发；否则返回给模型的可读错误文案
 */
async function checkUpstreamCode(port) {
  const info = await healthzInfo(port);
  if (info === null) return null; // 探不到（未就绪/正在起）——交给原流程的错误处理
  const upHash = typeof info.code_hash === "string" ? info.code_hash : null;
  const upSrcHash = typeof info.src_hash === "string" ? info.src_hash : null;
  const upBinHash = typeof info.bin_hash === "string" ? info.bin_hash : null;
  if (upHash === null && upSrcHash === null) {
    // 旧上游没有指纹字段：它一定早于本次改动，即确凿的旧代码。
    return (
      `上游总线是旧代码（/healthz 无 code_hash/src_hash，说明该进程启动早于代码指纹支持）。\n` +
      `它缺少新工具/新参数（如 bus_seats），所以本调用会失败。\n` +
      `处置：在终端运行 bus restart（或 bus down 后 bus up）重启总线，再重试。`
    );
  }
  const mine = codeFingerprintsLocal(); // 每次现算：shim 永远反映盘上源码，不随进程寿命烙死
  // 双面比对（12-09 晚 DSH 插件批）：新 bundled 上游报 build-info 烙值＝「build 时 src 面」
  // →与 mine.src 同域必可比；旧 bundled 上游报 dist 产物集 hash→与 mine.dist 兼容面比。
  // 任一命中即放行——同仓同码不再因指纹域分叉死挡。
  const srcMatch =
    upSrcHash !== null
      ? upSrcHash === mine.src ||
        (mine.dist !== null && upSrcHash === mine.dist) ||
        (mine.stamp !== null && upSrcHash === mine.stamp)
      : upHash === mine.combined;
  if (!srcMatch) {
    const noticeKey = `${upSrcHash ?? upHash}:${mine.src}`;
    if (lastMismatchNotice === noticeKey) return null; // 同一错配组合不重复阻断（避免死循环）
    lastMismatchNotice = noticeKey;
    const distFace = mine.dist !== null ? `，磁盘 dist=${mine.dist}` : "";
    const detail = `上游 ${upSrcHash !== null ? "src_hash" : "code_hash"}=${upSrcHash ?? upHash}，磁盘 src=${mine.src}${distFace}`;
    if (bundled) {
      // 发布包（终端用户）文案：不给内部值守话术，只给可行动的两步（12-12 P0 文案分型）。
      return (
        `总线代码指纹不一致（${detail}）。\n` +
        `本机总线可能仍在运行旧版本：请运行 bus restart 重启总线（升级或换包后必须）；\n` +
        `若重启后仍报，重开当前 IDE 会话（或运行 bus setup --ide <ide> 重铸 launcher）。`
      );
    }
    return (
      `上游跑的码与磁盘源码不是同一份（${detail}）。\n` +
      `总线是共享长命进程，大概率跑着旧代码：新工具/新参数会失效。\n` +
      `处置（按序）：① 本席未改 server 时勿自行 restart（AGENTS ⑤ 纪律）——报告常政或总线值守，\n` +
      `在其终端运行：npm --prefix ${serverDir} run restart；\n` +
      `② 若 restart 后仍报＝本侧 shim 陈旧——退出该 IDE 运行 bus setup --ide <ide> 重铸后重开会话即愈。`
    );
  }
  lastMismatchNotice = "";
  if (upBinHash !== null && upBinHash !== mine.bin) {
    const binKey = `${upBinHash}:${mine.bin}`;
    if (lastBinMismatchNotice !== binKey) {
      lastBinMismatchNotice = binKey;
      console.error(
        `[shim] 上游 bin 指纹=${upBinHash} 与磁盘 bin=${mine.bin} 不一致；CLI 可能仍是旧版本，工具转发继续（择机 bus restart 即可）。`,
      );
    }
  } else {
    lastBinMismatchNotice = "";
  }
  return null;
}

function makeFactory() {
  return () => {
    const mcp = new McpServer({ name: "agent-bus-shim", version: "0.1.0" });
    for (const [name, schema] of Object.entries(schemas)) {
      mcp.registerTool(name, { description: TOOL_DESCRIPTIONS[name], inputSchema: schema }, async (args) => {
        // ① 总线已就绪？先验代码一致性，再转发
        let port = currentPort();
        if (port === null) return errResult(busHomePortError(), "down");
        if (await healthz(port)) {
          const mismatch = await checkUpstreamCode(port);
          if (mismatch !== null) return errResult(mismatch, "mismatch");
          try {
            const client = await getUpstream(port);
            return await client.callTool({ name, arguments: { client_cwd: process.cwd(), ...args } });
          } catch (e) {
            dropUpstream(); // 连接失效：下一轮重建
            if (isIdentityErr(e)) return identityErr(String(e?.message ?? e));
            return errResult(`转发失败：${e?.message ?? e}`);
          }
        }
        // ② 未运行 → 后台拉起（非阻塞），并在本调用内等一小段（恢复无需人工干预）
        spawnBusUp();
        port = await waitReady(6000);
        if (port === null) {
          return errResult("后台拉起中，模型可稍后重试同一次动作；或由用户运行 bus up");
        }
        const mismatch2 = await checkUpstreamCode(port);
        if (mismatch2 !== null) return errResult(mismatch2);
        try {
          const client = await getUpstream(port);
          return await client.callTool({ name, arguments: { client_cwd: process.cwd(), ...args } });
        } catch (e) {
          dropUpstream();
          if (isIdentityErr(e)) return identityErr(String(e?.message ?? e));
          return errResult(`拉起后转发失败：${e?.message ?? e}`);
        }
      });
    }
    return mcp;
  };
}

const factory = makeFactory();
if (!importOnly) {
  try {
    await serveStdio(factory);
  } catch (e) {
    console.error(`[shim] serveStdio 失败：${e?.message ?? e}`);
    process.exit(1);
  }
}

// P2（复审 §2.2 定案 A）：导出 schema 表供双 schema 一致性断言动态 import（此前零 export＝断言不可执行）
export { schemas, TOOL_DESCRIPTIONS };
