// doctor.ts — 静态路径表 + 运行时 --check（经 @modelcontextprotocol/client，不手搓裸 HTTP，S-a）
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { loadConfigChecked, loadPrincipals, loadTokensFile, type PrincipalsFile } from "./store.js";
import { codeFingerprints } from "./codefingerprint.js";
import { probeLedgerSuite } from "./doctor-ledgers.js";
import { inspectRuntime } from "./runtime.js";
import { resolveBusHome } from "./home.js";
export { probeLedgers, probeLedgerInvariants, probeOperationalStats } from "./doctor-ledgers.js";

// 发布态（dist）与源码态文案分型：npm 用户没有 node_modules/.bin/tsx，旧提示是死路（12-12 P1）。
const bundled = path.basename(path.dirname(fileURLToPath(import.meta.url))) === "dist";

/** #12 v2 探针明文双读：tokens.json 第一条 → 旧形态 issued[].token 退回 → null */
function probeToken(home: string, issued: PrincipalsFile["issued"]): string | undefined {
  const tf = loadTokensFile(home);
  const fromTokens = Object.values(tf.tokens).find((t) => typeof t?.token === "string" && t.token !== "")?.token;
  if (fromTokens) return fromTokens;
  return issued.find((i) => typeof i.token === "string" && i.token !== "")?.token;
}

export const STATIC_PATHS: { ide: string; config: string; header: string; certainty: string }[] = [
  { ide: "Claude Code", config: "~/.claude.json (local/user) / .mcp.json (project)", header: "headers ✓ headersHelper ✓", certainty: "官方" },
  { ide: "Cursor", config: ".cursor/mcp.json / ~/.cursor/mcp.json", header: "headers ✓ ${env:NAME} ✓", certainty: "官方" },
  { ide: "Codex", config: "~/.codex/config.toml（原生与 WSL 目录不同）", header: "http_headers ✓ env_http_headers ✓", certainty: "官方" },
  { ide: "MiniMax Code", config: "~/.minimax/mcp.json", header: "http/streamable-http/sse 均 url+headers ✓", certainty: "官方" },
  { ide: "VS Code Copilot", config: "Copilot Global / .mcp.json", header: "待核", certainty: "官方" },
  { ide: "OpenCode", config: "opencode.json mcp 段", header: "待实测", certainty: "社区" },
  { ide: "TRAE CN", config: ".../trae/user/mcp.json", header: "待实测", certainty: "社区" },
  { ide: "Qoder", config: "~/.qoder/settings.json", header: "待实测", certainty: "社区" },
  { ide: "WorkBuddy AI", config: "~/.workbuddy-ai/mcp.json（不是 .mcp.json）", header: "待实测", certainty: "路径已确认" },
];

export function printStaticPaths(): void {
  console.log("agent-bus doctor — IDE 配置路径与 header 能力（静态表）：\n");
  for (const p of STATIC_PATHS) {
    console.log(`  ${p.ide.padEnd(18)} ${p.config.padEnd(48)} ${p.header.padEnd(40)} [${p.certainty}]`);
  }
  console.log(`\n通用：端点 http://127.0.0.1:<port>/mcp · Bearer token · 工作区按 cwd 绝对路径解析`);
}

export interface CheckResult {
  healthy: boolean;
  name?: string;
  version?: string;
  port?: number;
  status?: string;
  tools?: number;
  bus_status_ok?: boolean;
  principals?: number;
  /** 上游源码指纹／本机盘上指纹／是否一致（doctor 与 shim 同判据） */
  code_hash?: string;
  disk_code_hash?: string;
  code_hash_match?: boolean;
  src_hash?: string;
  disk_src_hash?: string;
  src_hash_match?: boolean;
  bin_hash?: string;
  disk_bin_hash?: string;
  bin_hash_match?: boolean;
  /** docs 死链数（卫生档：只登记不判 unhealthy——doctor 是卫生员不是闸门；-1＝扫描面不可达） */
  deadlinks?: number;
  /** 稳定 shim launcher/runtime 指针是否可用 */
  runtime_ok?: boolean;
  runtime_message?: string;
  message?: string;
}

function healthz(port: number): Promise<{ status: number; body: string } | null> {
  return new Promise((resolve) => {
    const req = http.get({ host: "127.0.0.1", port, path: "/healthz", timeout: 2000 }, (res) => {
      let body = "";
      res.on("data", (c: Buffer) => (body += c.toString("utf8")));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, body }));
    });
    req.once("error", () => resolve(null));
    req.once("timeout", () => {
      req.destroy();
      resolve(null);
    });
  });
}

/** 运行时校验：healthz 判活（name=agent-bus）→ 官方 Client 连 /mcp → listTools → bus_status */
export async function checkRuntime(home: string, opts: { token?: string } = {}): Promise<CheckResult> {
  // 六①修法 1 同批（2026-11-25）：坏配置不探默认端口——否则换了端口后语法错会让这里探到
  // 「别人家总线」还报健康（外审卷 G 案实验坐实）
  const cl = loadConfigChecked(home);
  if (cl.portUntrusted) {
    return { healthy: false, message: `config.json 不可信赖（${cl.warnings[0] ?? "解析失败"}）——端口意图值 ${cl.portOnDisk ?? "未知"} 未采用；按「坏配置不探默认端口」纪律停探。修好 config.json 后 bus restart` };
  }
  const cfg = cl.cfg;
  const h = await healthz(cfg.port);
  if (!h) {
    const startHint = bundled
      ? "运行 bus up 启动（或直接在 IDE 里调任意总线工具，shim 会自动拉起并重试）"
      : "运行 bus up（源码树等价 node_modules/.bin/tsx bin/bus.ts up）";
    return { healthy: false, message: `端口 ${cfg.port} 无响应：总线未运行——${startHint}` };
  }
  let parsed: { name?: string; version?: string; status?: string; pid?: number; code_hash?: string; src_hash?: string; bin_hash?: string } = {};
  try {
    parsed = JSON.parse(h.body);
  } catch {
    return { healthy: false, message: `/healthz 返回非 JSON：端口 ${cfg.port} 被陌生进程占用` };
  }
  if (parsed.name !== "agent-bus") return { healthy: false, message: `/healthz name≠agent-bus：端口被他人占用（config.json 端口应 +1 重选）` };
  const base: CheckResult = { healthy: true, name: parsed.name, version: parsed.version, port: cfg.port, status: parsed.status };
  const runtime = inspectRuntime(home);
  base.runtime_ok = runtime.ok;
  if (!runtime.ok) base.runtime_message = runtime.message;
  if (parsed.status !== "ready") return { ...base, message: `状态 ${parsed.status}（加载中，稍后再测）` };

  const disk = codeFingerprints();
  base.code_hash = parsed.code_hash;
  base.disk_code_hash = disk.combined;
  base.code_hash_match = parsed.code_hash === disk.combined;
  base.src_hash = parsed.src_hash;
  base.disk_src_hash = disk.src;
  base.src_hash_match = parsed.src_hash !== undefined ? parsed.src_hash === disk.src : parsed.code_hash === disk.combined;
  base.bin_hash = parsed.bin_hash;
  base.disk_bin_hash = disk.bin;
  base.bin_hash_match = parsed.bin_hash === undefined ? undefined : parsed.bin_hash === disk.bin;
  if (!base.src_hash_match) {
    return {
      ...base,
      healthy: false,
      message: `上游 ${parsed.src_hash !== undefined ? "src_hash" : "code_hash"}=${parsed.src_hash ?? parsed.code_hash ?? "（旧码无此字段）"} 与盘上 src=${disk.src} 不一致——总线进程在跑旧代码；执行 cd server && npm run restart 后重试`,
    };
  }
  if (base.bin_hash_match === false) {
    base.message = `上游 bin_hash=${parsed.bin_hash} 与盘上 bin=${disk.bin} 不一致——CLI 可能仍是旧版本；工具转发不受影响，择机 cd server && npm run restart 即可`;
  }

  const principals = loadPrincipals(home);
  base.principals = principals.principals.length;
  // #12 v2 双读（2026-12-01）：探针要明文 Bearer——tokens.json（专用密钥文件）优先 →
  // 旧形态 issued[].token 退回（存量兼容）；两者皆无＝无明文可探，明示降级不静默
  const token = opts.token ?? probeToken(home, principals.issued);
  if (!token) {
    const note = principals.issued.length > 0
      ? "无明文探针 token（tokens.json 缺失且 issued 全为 hash-only）——探针须显式传明文 token（checkRuntime opts.token）；健康面（healthz）已验通过"
      : "无已注册 token：先运行 bus init";
    return { ...base, message: base.message ? `${base.message}；${note}` : note };
  }

  // S-a：探针一律走官方 Client（裸 HTTP 2026 纪元形态 406/400×3）
  try {
    const { StreamableHTTPClientTransport } = (await import("@modelcontextprotocol/client")) as unknown as {
      StreamableHTTPClientTransport: new (url: string, opts?: { requestInit?: { headers?: Record<string, string> } }) => unknown;
    };
    const { Client } = (await import("@modelcontextprotocol/client")) as unknown as {
      Client: new (info: { name: string; version: string }, opts?: unknown) => {
        connect(t: unknown): Promise<void>;
        listTools(): Promise<{ tools: unknown[] }>;
        callTool(a: { name: string; arguments?: Record<string, unknown> }): Promise<unknown>;
        close(): Promise<void>;
      };
    };
    const transport = new StreamableHTTPClientTransport(`http://127.0.0.1:${cfg.port}/mcp`, {
      requestInit: { headers: { Authorization: `Bearer ${token}` } },
    }) as never;
    const client = new Client({ name: "agent-bus-doctor", version: "0.1.0" });
    await client.connect(transport);
    const tools = await client.listTools();
    base.tools = tools.tools.length;
    const st = (await client.callTool({ name: "bus_status", arguments: { workspace_root: process.cwd().replaceAll("\\", "/") } })) as { isError?: boolean };
    base.bus_status_ok = !st.isError;
    await client.close();
    // 死链扫描纳入 doctor（清账批 2026-11-25，挂账「死链扫描纳入 doctor/CI」）：docs 引用完整性
    // 入卫生查探——黄档登记不阻塞（卫生员不是闸门），超阈值提示跑全量扫描看明细。
    try {
      const repoRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
      const r = spawnSync(process.execPath, [path.join(repoRoot, "tools", "scan-deadlinks.mjs"), "--quiet"], {
        cwd: repoRoot, encoding: "utf8", timeout: 30_000,
      });
      // 出口两态（脚本 :104/:107）：exit 0＝全活（「N 处引用全活」——N 是活链数不是死链数，
      // 首版正则误抓过 217）；exit 1＝「M 处死链」。以 exit code 分流，死链数只从 ✗ 行抓。
      if (r.status === 0) {
        base.deadlinks = 0;
      } else {
        const m = /(\d+)\s*处死链/.exec(r.stdout ?? "");
        base.deadlinks = m ? Number(m[1]) : -1;
        if ((base.deadlinks ?? 0) > 0) base.message = `docs 死链 ${base.deadlinks} 处（卫生档不阻塞）——node tools/scan-deadlinks.mjs 看明细`;
      }
    } catch {
      base.deadlinks = -1; // 扫描面不可达不阻塞总线健康判定
    }
    return base;
  } catch (e) {
    return { ...base, message: `官方 Client 探测失败：${e instanceof Error ? e.message : String(e)}` };
  }
}

export function homeOf(): string {
  return resolveBusHome();
}

// ═══════════════════════════════════════════════════════════════════════════
// bus doctor --full（P2 结构批拟案 v2 §2.3；御批「继续」）：一站式诊断——
// 四探针（server healthz／桥 log／zcode 面板 state／hook cursor）＋台账一致性抽查，
// 绿/黄/红三档输出；红项＝可执行命令＋副作用标注＋异常持续时长（堂议意见 6.1）。
// 本体只读：不写任何状态文件（doctor 是卫生员不是闸门）。
// ═══════════════════════════════════════════════════════════════════════════

export interface FullProbe {
  name: string;
  level: "green" | "yellow" | "red";
  detail: string;
  /** 红项的可执行修复命令（有副作用的必须标 sideEffect——堂议意见 6.1） */
  fix?: string;
  sideEffect?: string;
  /** 异常持续时长提示素材（如桥 log 首条报警时刻距今） */
  since?: string;
  /** 最近一次正常心跳时刻（探针黄时的素材，如面板心跳停跳前的最后一跳） */
  lastOk?: string;
}

function readTailLines(file: string, n: number): string[] {
  try {
    const text = fs.readFileSync(file, "utf8");
    return text.trim().split("\n").slice(-n);
  } catch {
    return [];
  }
}

function hoursSince(iso: string | undefined, now = Date.now()): string {
  if (typeof iso !== "string" || iso === "") return "";
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return "";
  const h = Math.max(0, Math.round(((now - t) / 3600000) * 10) / 10);
  return `${h}h 前`;
}

export async function probeServerHealthz(home: string): Promise<FullProbe> {
  const name = "server /healthz";
  try {
    const cl = loadConfigChecked(home); // 六①同批：坏配置早退（不拿默认端口去探）
    if (cl.portUntrusted) {
      return { name, level: "red", detail: `config.json 不可信赖（${cl.warnings[0] ?? "解析失败"}），端口意图值 ${cl.portOnDisk ?? "未知"} 未采用——不探默认端口`, fix: "修好 config.json 后 bus restart" };
    }
    const cfg = cl.cfg;
    const body = await new Promise<string>((resolve) => {
      const req = http.get({ host: "127.0.0.1", port: cfg.port, path: "/healthz", timeout: 2000 }, (res) => {
        let data = "";
        res.on("data", (c) => (data += c));
        res.on("end", () => resolve(data));
      });
      req.on("error", () => resolve(""));
      req.on("timeout", () => {
        req.destroy();
        resolve("");
      });
    });
    if (body === "") return { name, level: "red", detail: `:${cfg.port} /healthz 不可达`, fix: "bus up", sideEffect: "会拉起总线进程（无中断）" };
    const j = JSON.parse(body) as { status?: string; code_hash?: string; src_hash?: string; bin_hash?: string; pid?: number; started_at?: string };
    if (j.status !== "ready") return { name, level: "yellow", detail: `status=${j.status}（加载中？稍后复跑）` };
    const disk = codeFingerprints();
    const srcMatch = j.src_hash !== undefined ? j.src_hash === disk.src : j.code_hash === disk.combined;
    if (!srcMatch) {
      return {
        name,
        level: "red",
        detail: `status=ready pid=${j.pid} 上游 ${j.src_hash !== undefined ? "src_hash" : "code_hash"}=${j.src_hash ?? j.code_hash ?? "（旧码无此字段）"} 与盘上 src=${disk.src} 不一致——总线进程在跑旧代码`,
        fix: "cd server && npm run restart",
        sideEffect: "重启共用总线进程；会短暂中断工具调用",
      };
    }
    if (j.bin_hash !== undefined && j.bin_hash !== disk.bin) {
      return {
        name,
        level: "yellow",
        detail: `status=ready pid=${j.pid} src_hash=${disk.src}；上游 bin_hash=${j.bin_hash} 与盘上 bin=${disk.bin} 不一致——CLI 可能仍旧，工具转发不受影响`,
        fix: "cd server && npm run restart",
        sideEffect: "重启共用总线进程；会短暂中断工具调用",
      };
    }
    return {
      name,
      level: "green",
      detail: `status=ready pid=${j.pid} src_hash=${disk.src} bin_hash=${disk.bin} started_at=${j.started_at ?? "（旧码无此字段——重启后出现）"}`,
    };
  } catch (e) {
    return { name, level: "red", detail: `探针异常：${e instanceof Error ? e.message : String(e)}`, fix: "bus up" };
  }
}

function probeBridgeLog(): FullProbe {
  const name = "桥（dsh-agent-bus-bridge）log";
  const dshHome = process.env["DSH_HOME"] ?? path.join(os.homedir(), ".dsh");
  const logFile = path.join(dshHome, "agent-bus-bridge", "bridge.log");
  const lines = readTailLines(logFile, 60);
  if (lines.length === 0) return { name, level: "yellow", detail: `log 不可读或为空（${logFile}）——DSH 未跑或桥未挂载` };
  const alarms = lines.filter((l) => l.includes("当值报警") || l.includes("挂印："));
  const uniqueAlarms = [...new Set(alarms.map((l) => l.replace(/^\S+\s/, "")))];
  if (uniqueAlarms.length === 0) return { name, level: "green", detail: `尾部无挂印/报警（${lines.length} 行采样）` };
  const oldest = alarms[0]?.match(/^(\S+T\S+Z)/)?.[1];
  return { name, level: "yellow", detail: `尾部 ${uniqueAlarms.length} 条报警/挂印（最早 ${hoursSince(oldest)}）：${uniqueAlarms[0]?.slice(0, 100)}…`, since: oldest };
}

function probePanelState(): FullProbe {
  const name = "zcode 面板心跳 state";
  const stateFile = path.join(os.homedir(), ".zcode", "cli", "plugins", "data", "bus-panel@centralsecretariat-local", "bus-panel-state.json");
  try {
    const j = JSON.parse(fs.readFileSync(stateFile, "utf8")) as { lastSeq?: number; log?: { ts: string; phase: string; hit?: number; done?: number }[]; bell?: { lastAt?: number } };
    const tail = (j.log ?? []).slice(-10);
    const hits = tail.reduce((acc, l) => acc + (l.hit ?? 0), 0);
    const dones = tail.reduce((acc, l) => acc + (l.done ?? 0), 0);
    const lastTs = tail.at(-1)?.ts ?? "";
    const ageMin = lastTs === "" ? -1 : Math.round(((Date.now() - Date.parse(lastTs)) / 60000) * 10) / 10;
    if (ageMin > 5) return { name, level: "yellow", detail: `心跳停跳：最后一跳 ${ageMin}min 前（宿主面板半区未跑？重开面板 surface）`, lastOk: lastTs };
    return { name, level: "green", detail: `心跳正常（尾 10 跳 hit=${hits} done=${dones}）lastSeq=${j.lastSeq ?? "?"}` };
  } catch {
    return { name, level: "yellow", detail: "state 不可读（面板从未跑过或路径漂移）" };
  }
}

function probeHookCursors(home: string): FullProbe {
  const name = "hook cursor（Stop-hook 对账态）";
  const dir = path.join(home, "hook-state");
  let entries: string[] = [];
  try {
    entries = fs.readdirSync(dir).filter((f) => f.endsWith(".json") && f !== "debug.log");
  } catch {
    return { name, level: "green", detail: "hook-state 目录不存在＝hook 从未启用（非故障）" };
  }
  const pending: string[] = [];
  for (const f of entries) {
    try {
      const j = JSON.parse(fs.readFileSync(path.join(dir, f), "utf8")) as { pendingWakeSeq?: number | null };
      if (typeof j.pendingWakeSeq === "number") pending.push(`${f} pending=${j.pendingWakeSeq}`);
    } catch {
      /* 单文件坏不拦整体 */
    }
  }
  if (pending.length === 0) return { name, level: "green", detail: `${entries.length} 个 cursor 全部清账` };
  return { name, level: "yellow", detail: `${pending.length} 个会话有 pendingWakeSeq 未消费（下一 Stop 会重报一次，自愈收敛）：${pending.join("；")}` };
}

/** 七探针并行跑；台账三探针共享一次扫描（doctor 本体只读，异常降级不抛）。 */
export async function runFullDiagnostics(home: string): Promise<FullProbe[]> {
  const ledgerSuite = Promise.resolve().then(() => probeLedgerSuite(home));
  const results = await Promise.all([
    probeServerHealthz(home).catch((e) => ({ name: "server /healthz", level: "red" as const, detail: String(e) })),
    Promise.resolve().then(() => probeBridgeLog()).catch((e) => ({ name: "桥 log", level: "yellow" as const, detail: String(e) })),
    Promise.resolve().then(() => probePanelState()).catch((e) => ({ name: "面板 state", level: "yellow" as const, detail: String(e) })),
    Promise.resolve().then(() => probeHookCursors(home)).catch((e) => ({ name: "hook cursor", level: "yellow" as const, detail: String(e) })),
    ledgerSuite.then((p) => p[0]),
    ledgerSuite.then((p) => p[1]),
    ledgerSuite.then((p) => p[2]),
  ]);
  return results;
}

export function printFullDiagnostics(probes: FullProbe[]): void {
  const mark = (lv: string) => (lv === "green" ? "✓" : lv === "yellow" ? "△" : "✗");
  console.log("agent-bus doctor --full（只读诊断）：\n");
  for (const p of probes) {
    console.log(`  [${mark(p.level)}] ${p.name}：${p.detail}${p.since !== undefined && p.since !== "" ? `（异常自 ${p.since}）` : ""}${p.lastOk !== undefined ? `（最后正常：${p.lastOk}）` : ""}`);
    if (p.level === "red" && p.fix !== undefined) {
      console.log(`      ↳ 处置：${p.fix}${p.sideEffect !== undefined ? `（副作用：${p.sideEffect}）` : ""}`);
    }
  }
  const reds = probes.filter((p) => p.level === "red").length;
  const yellows = probes.filter((p) => p.level === "yellow").length;
  console.log(`\n汇总：${probes.length} 探针——绿 ${probes.length - reds - yellows}／黄 ${yellows}／红 ${reds}（黄＝提示不阻塞，红＝按处置命令择时执行）`);
}
