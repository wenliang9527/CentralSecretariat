// doctor.ts — 静态路径表 + 运行时 --check（经 @modelcontextprotocol/client，不手搓裸 HTTP，S-a）
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { isPayloadGcExpiredByMtime, loadConfigChecked, loadPrincipals, loadTokensFile, payloadRefToPath, type PrincipalsFile } from "./store.js";
import { codeFingerprint } from "./codefingerprint.js";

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
  /** docs 死链数（卫生档：只登记不判 unhealthy——doctor 是卫生员不是闸门；-1＝扫描面不可达） */
  deadlinks?: number;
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
  if (!h) return { healthy: false, message: `端口 ${cfg.port} 无响应：总线未运行（node_modules/.bin/tsx bin/bus.ts up）` };
  let parsed: { name?: string; version?: string; status?: string; pid?: number; code_hash?: string } = {};
  try {
    parsed = JSON.parse(h.body);
  } catch {
    return { healthy: false, message: `/healthz 返回非 JSON：端口 ${cfg.port} 被陌生进程占用` };
  }
  if (parsed.name !== "agent-bus") return { healthy: false, message: `/healthz name≠agent-bus：端口被他人占用（config.json 端口应 +1 重选）` };
  const base: CheckResult = { healthy: true, name: parsed.name, version: parsed.version, port: cfg.port, status: parsed.status };
  if (parsed.status !== "ready") return { ...base, message: `状态 ${parsed.status}（加载中，稍后再测）` };

  const diskHash = codeFingerprint();
  base.code_hash = parsed.code_hash;
  base.disk_code_hash = diskHash;
  base.code_hash_match = parsed.code_hash === diskHash;
  if (!base.code_hash_match) {
    return {
      ...base,
      healthy: false,
      message: `上游 code_hash=${parsed.code_hash ?? "（旧码无此字段）"} 与盘上 ${diskHash} 不一致——总线进程在跑旧代码；执行 cd server && npm run restart 后重试`,
    };
  }

  const principals = loadPrincipals(home);
  base.principals = principals.principals.length;
  // #12 v2 双读（2026-12-01）：探针要明文 Bearer——tokens.json（专用密钥文件）优先 →
  // 旧形态 issued[].token 退回（存量兼容）；两者皆无＝无明文可探，明示降级不静默
  const token = opts.token ?? probeToken(home, principals.issued);
  if (!token) {
    return {
      ...base,
      message: principals.issued.length > 0
        ? "无明文探针 token（tokens.json 缺失且 issued 全为 hash-only）——探针须显式传明文 token（checkRuntime opts.token）；健康面（healthz）已验通过"
        : "无已注册 token：先运行 bus init",
    };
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
  return path.join(process.env["AGENT_BUS_HOME"] ?? process.env["USERPROFILE"] ?? process.env["HOME"] ?? ".", ".agent-bus");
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

/** 外置 payload 的缺失是否属于 GC 设计态；新行用写入时持久化的 mtime，旧行才回退事件 ts。 */
function isGcExpiredPayload(e: { payload_mtime_ms?: number; ts?: string }, now = Date.now()): boolean {
  if (typeof e.payload_mtime_ms === "number") return isPayloadGcExpiredByMtime(e.payload_mtime_ms, now);
  const t = typeof e.ts === "string" ? Date.parse(e.ts) : NaN;
  return Number.isFinite(t) && isPayloadGcExpiredByMtime(t, now);
}

/** GC 删前固化的摘要行是「确已 GC」的权威证据；兼容没有 payload_mtime_ms 的旧台账。 */
function gcDigestEventIds(workspaceRoot: string): Set<string> {
  const ids = new Set<string>();
  try {
    const text = fs.readFileSync(path.join(workspaceRoot, ".agent-bus", "events", "payload-digests.jsonl"), "utf8");
    for (const line of text.split("\n")) {
      if (line.trim() === "") continue;
      try {
        const row = JSON.parse(line) as { event_id?: unknown };
        if (typeof row.event_id === "string" && row.event_id !== "") ids.add(row.event_id);
      } catch { /* 坏行不阻其余 */ }
    }
  } catch { /* 无摘要文件＝未发生摘要 GC 或旧版直删 */ }
  return ids;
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
    const j = JSON.parse(body) as { status?: string; code_hash?: string; pid?: number; started_at?: string };
    if (j.status !== "ready") return { name, level: "yellow", detail: `status=${j.status}（加载中？稍后复跑）` };
    const diskHash = codeFingerprint();
    if (j.code_hash !== diskHash) {
      return {
        name,
        level: "red",
        detail: `status=ready pid=${j.pid} 上游 code_hash=${j.code_hash ?? "（旧码无此字段）"} 与盘上 ${diskHash} 不一致——总线进程在跑旧代码`,
        fix: "cd server && npm run restart",
        sideEffect: "重启共用总线进程；会短暂中断工具调用",
      };
    }
    return {
      name,
      level: "green",
      detail: `status=ready pid=${j.pid} code_hash=${diskHash} started_at=${j.started_at ?? "（旧码无此字段——重启后出现）"}`,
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

export async function probeLedgers(home: string): Promise<FullProbe> {
  const name = "台账一致性（行数＋payload 外置抽查＋外来代计数）";
  let wsFile: string;
  try {
    wsFile = path.join(home, "workspaces.json");
    const j = JSON.parse(fs.readFileSync(wsFile, "utf8")) as { workspaces?: { key: string; root: string }[] };
    const problems: string[] = [];
    let checked = 0;
    // 外来代计数（幽灵行根治 2026-11-20）：agent_id 不在本机名册的行——增量复发可见化。
    // cursor-* 临时 home 幽灵行实弹：存量清后测试泄漏又进 28 条（acc-11 传真 repoRoot）；
    // 根因修复后此计数应恒 0，再涨＝有新写入源，黄档提示不阻塞（doctor 是卫生员不是闸门）。
    const roster = new Set(
      loadPrincipals(home).issued.flatMap((i) => (typeof i?.agent_id === "string" ? [i.agent_id] : [])),
    );
    let ghostRows = 0;
    let gcExpiredMissing = 0;
    const ghostTop: string[] = [];
    for (const w of j.workspaces ?? []) {
      const ledger = path.join(w.root, ".agent-bus", "events.jsonl");
      let text = "";
      try {
        text = fs.readFileSync(ledger, "utf8");
      } catch {
        problems.push(`${w.key} 台账不可读`);
        continue;
      }
      checked += 1;
      const gcDigestIds = gcDigestEventIds(w.root);
      const rows = text.trim() === "" ? [] : text.trim().split("\n");
      for (const row of rows) {
        try {
          const e = JSON.parse(row) as { event_id?: string; payload_ref?: string; agent_id?: string; ts?: string; payload_mtime_ms?: number };
          if (typeof e.agent_id === "string" && e.agent_id !== "" && e.agent_id !== "system" && !roster.has(e.agent_id)) {
            ghostRows += 1;
            if (ghostTop.length < 3) ghostTop.push(`${w.key}:${e.agent_id}`);
          }
          if (typeof e.payload_ref === "string" && e.payload_ref !== "") {
            const p = path.join(w.root, ".agent-bus", payloadRefToPath(e.payload_ref));
            if (!fs.existsSync(p)) {
              const eventId = e.event_id ?? e.payload_ref.split(/[\\/]/).pop()?.replace(/\.json$/, "");
              if (isGcExpiredPayload(e) || (eventId !== undefined && gcDigestIds.has(eventId))) gcExpiredMissing += 1;
              else problems.push(`${w.key} 外置 payload 缺失：${e.payload_ref}`);
            }
          }
        } catch {
          problems.push(`${w.key} 台账尾行非 JSON`);
        }
      }
    }
    if (problems.length > 0) return { name, level: "red", detail: `已查 ${checked} 账，问题：${problems.slice(0, 4).join("；")}` };
    if (ghostRows > 0) {
      return {
        name,
        level: "yellow",
        detail: `已查 ${checked} 账：外来代 ${ghostRows} 行（${ghostTop.join("、")}…）——agent_id 不在本机名册；增量复发＝有新写入源（典型：测试传真工作区路径），先查 acc-11③ 类用例`,
      };
    }
    return { name, level: "green", detail: `已查 ${checked} 账（行数可读＋外置 payload 无新鲜缺失＋外来代 0 行${gcExpiredMissing > 0 ? `；超 7 日 GC 缺失 ${gcExpiredMissing} 条按设计豁免` : ""}）` };
  } catch (e) {
    return { name, level: "red", detail: `workspaces.json 不可读：${e instanceof Error ? e.message : String(e)}`, fix: "bus status（首次调用显式传 workspace_root 注册）" };
  }
}

// M10 台账不变量探针（外审全复查 2026-11-23 意见4，常政裁排产）：外审用约 80 行临时脚本查出的
// 三类历史伤固化成一令即检的常驻探针。四查：
// ① 撞号——同 task_id 多行 task.created（t-0169/0170/0172/0173 探针真单撞号形态；A10 治本后
//    不应再增，存量伤登记可见）；
// ② 终局序——completed/failed/cancelled 之后又被 expired 反超（t-0168「先 completed 后 expired」
//    语义颠倒形态），或终局行本身多行。注意 expired→completed 是合法自愈路（27 单重认领实弹），
//    不在判罚面；
// ③ event_id 唯一——A10 治本前 e1133 双行形态（76532cc 随机尾后概率为零，存量伤登记）；
// ④ 意图件缺失计数——首版直删 GC 旧伤（25 单不可恢复）存量一令可见，增量复发立刻涨数。
// 全黄档登记不阻塞——doctor 是卫生员不是闸门；payload 逐件缺失明细由 probeLedgers 红档负责，
// 本探针只管计数与三类新不变量，职责不重叠。
export function probeLedgerInvariants(home: string): FullProbe {
  const name = "台账不变量（撞号/终局序/event_id 唯一/意图件缺失）";
  try {
    const wsFile = path.join(home, "workspaces.json");
    const j = JSON.parse(fs.readFileSync(wsFile, "utf8")) as { workspaces?: { key: string; root: string }[] };
    let checked = 0;
    let dupTaskId = 0;
    let badFinalOrder = 0;
    let dupEventId = 0;
    let missingPayload = 0;
    const exTaskId: string[] = [];
    const exFinal: string[] = [];
    const exEvent: string[] = [];
    for (const w of j.workspaces ?? []) {
      let text = "";
      try {
        text = fs.readFileSync(path.join(w.root, ".agent-bus", "events.jsonl"), "utf8");
      } catch {
        continue; // 台账不可读由 probeLedgers 红档负责
      }
      checked += 1;
      const gcDigestIds = gcDigestEventIds(w.root);
      const createdCount = new Map<string, number>();
      const finalSeqs = new Map<string, number[]>();
      const expiredMax = new Map<string, number>();
      const eventIdCount = new Map<string, number>();
      for (const line of text.split("\n")) {
        const s = line.trim();
        if (s === "") continue;
        let r: { event_id?: string; seq?: number; kind?: string; task_id?: string; payload_ref?: string; ts?: string; payload_mtime_ms?: number };
        try {
          r = JSON.parse(s);
        } catch {
          continue; // 非 JSON 行由 probeLedgers 负责
        }
        if (typeof r.event_id === "string" && r.event_id !== "") {
          eventIdCount.set(r.event_id, (eventIdCount.get(r.event_id) ?? 0) + 1);
        }
        if (typeof r.task_id === "string" && r.task_id !== "") {
          if (r.kind === "task.created") createdCount.set(r.task_id, (createdCount.get(r.task_id) ?? 0) + 1);
          if (r.kind === "task.completed" || r.kind === "task.failed" || r.kind === "task.cancelled") {
            const arr = finalSeqs.get(r.task_id) ?? [];
            if (typeof r.seq === "number") arr.push(r.seq);
            finalSeqs.set(r.task_id, arr);
          }
          if (r.kind === "task.expired" && typeof r.seq === "number") {
            expiredMax.set(r.task_id, Math.max(expiredMax.get(r.task_id) ?? -1, r.seq));
          }
        }
        if (typeof r.payload_ref === "string" && r.payload_ref.startsWith("events")) {
          const p = path.join(w.root, ".agent-bus", payloadRefToPath(r.payload_ref));
          const eventId = r.event_id ?? r.payload_ref.split(/[\\/]/).pop()?.replace(/\.json$/, "");
          if (!fs.existsSync(p) && !isGcExpiredPayload(r) && !(eventId !== undefined && gcDigestIds.has(eventId))) missingPayload += 1;
        }
      }
      for (const [tid, n] of createdCount) {
        if (n > 1) {
          dupTaskId += 1;
          if (exTaskId.length < 3) exTaskId.push(tid);
        }
      }
      for (const [tid, arr] of finalSeqs) {
        const finalMax = arr.length > 0 ? Math.max(...arr) : -1;
        const expired = expiredMax.get(tid);
        if (arr.length > 1 || (expired !== undefined && expired > finalMax)) {
          badFinalOrder += 1;
          if (exFinal.length < 3) exFinal.push(tid);
        }
      }
      for (const [eid, n] of eventIdCount) {
        if (n > 1) {
          dupEventId += 1;
          if (exEvent.length < 3) exEvent.push(eid);
        }
      }
    }
    const total = dupTaskId + badFinalOrder + dupEventId + missingPayload;
    if (checked === 0) return { name, level: "green", detail: "无可查台账（workspaces.json 无已注册工作区）" };
    if (total === 0) {
      return { name, level: "green", detail: `已查 ${checked} 账：四不变量全过（撞号 0／终局序乱 0／event_id 重复 0／意图件缺失 0）` };
    }
    return {
      name,
      level: "yellow",
      detail:
        `已查 ${checked} 账：撞号 ${dupTaskId}${exTaskId.length > 0 ? `（${exTaskId.join("、")}）` : ""}／` +
        `终局序乱 ${badFinalOrder}${exFinal.length > 0 ? `（${exFinal.join("、")}）` : ""}／` +
        `event_id 重复 ${dupEventId}${exEvent.length > 0 ? `（${exEvent.join("、")}）` : ""}／` +
        `意图件缺失 ${missingPayload}——历史伤登记不阻塞，增量复发＝计数上涨（A10 治本/GC 回滚后应恒定）`,
    };
  } catch (e) {
    return { name, level: "red", detail: `workspaces.json 不可读：${e instanceof Error ? e.message : String(e)}` };
  }
}

/** 运营指标探针（外审二轮 C 件·t-0184，常政御裁八件全排 2026-11-23）：只读台账黄档登记不阻塞，
 *  同 probeLedgerInvariants 先例（卫生员不是闸门）。各工作区三指标：
 *  ① 慢认领率——同 task_id created→首个 claimed 间隔 ≥10min（与 stall_warnings unclaimedAlarmMs
 *    同口径）算慢，报计数＋median＋p90（**分母＝有 claimed 的单**，零除防护：无 claimed 单＝不计入）；
 *  ② 过期数——terminal=expired 计数（t-0156 静默回收族可见化）；
 *  ③ 重启数——kind=bus.started 计数（重启风暴量级可见化，acc-40① 实测占 45% 面）。
 *  已知限界如实登记：只扫活跃台账不扫归档段（与 probeLedgers 同口径）；纯只读零写面。 */
export function probeOperationalStats(home: string): FullProbe {
  const name = "运营指标（慢认领率/过期数/重启数）";
  try {
    const wsFile = path.join(home, "workspaces.json");
    const j = JSON.parse(fs.readFileSync(wsFile, "utf8")) as { workspaces?: { key: string; root: string }[] };
    let checked = 0;
    let slowClaims = 0;
    let expiredCount = 0;
    let restartCount = 0;
    const slowTop: string[] = [];
    const claimMs: number[] = [];
    for (const w of j.workspaces ?? []) {
      let text = "";
      try {
        text = fs.readFileSync(path.join(w.root, ".agent-bus", "events.jsonl"), "utf8");
      } catch {
        continue; // 台账不可读由 probeLedgers 红档负责
      }
      checked += 1;
      const createdAt = new Map<string, number>(); // task_id → created ts(ms)
      const claimedAt = new Map<string, number>(); // task_id → 首个 claimed ts(ms)（只记首个）
      for (const line of text.split("\n")) {
        const s = line.trim();
        if (s === "") continue;
        let r: { ts?: string; kind?: string; task_id?: string };
        try {
          r = JSON.parse(s);
        } catch {
          continue; // 非 JSON 行由 probeLedgers 负责
        }
        const tsMs = typeof r.ts === "string" ? Date.parse(r.ts) : NaN;
        // ②③ 计数不依赖 task_id（bus.started 无 task_id——先计数再过滤，①的慢认领才需要单号）
        if (r.kind === "task.expired") expiredCount += 1;
        if (r.kind === "bus.started") restartCount += 1;
        if (typeof r.task_id !== "string" || r.task_id === "") continue;
        if (r.kind === "task.created" && Number.isFinite(tsMs) && !createdAt.has(r.task_id)) {
          createdAt.set(r.task_id, tsMs); // 首个 created（撞号旧伤取最早，慢认领归因同单不双计）
        }
        if (r.kind === "task.claimed" && Number.isFinite(tsMs) && !claimedAt.has(r.task_id)) {
          claimedAt.set(r.task_id, tsMs); // 首个 claimed（重认领自愈路不重复计）
        }
      }
      // 慢认领：created→首个 claimed 间隔 ≥10min（unclaimedAlarmMs 同口径）。分母＝有 claimed 的单
      //（永未被认领的单属 stall_warnings/告警面，不进「认领耗时」统计——零 claimed 单＝零除防护）
      for (const [tid, cAt] of claimedAt) {
        const madeAt = createdAt.get(tid);
        if (madeAt === undefined) continue;
        const gap = cAt - madeAt;
        if (gap >= 600_000) {
          slowClaims += 1;
          if (slowTop.length < 3) slowTop.push(`${tid}(${Math.round(gap / 60000)}m)`);
        }
        claimMs.push(gap);
      }
    }
    if (checked === 0) return { name, level: "green", detail: "无可查台账（workspaces.json 无已注册工作区）" };
    // median/p90 只在有样本时算（零 claimed 单＝无样本，不除零——分母防护与 acc-42① 对应）
    const sorted = [...claimMs].sort((a, b) => a - b);
    const pick = (q: number) => {
      if (sorted.length === 0) return 0; // 零样本＝无分位（acc-42② 零除防护面）
      const v = sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))];
      return Math.round((v ?? 0) / 60000); // noUncheckedIndexedAccess 收窄
    };
    const medianMin = pick(0.5);
    const p90Min = pick(0.9);
    if (slowClaims === 0 && expiredCount === 0 && restartCount === 0) {
      return { name, level: "green", detail: `已查 ${checked} 账：慢认领 0／过期 0／重启 0（认领耗时 median ${medianMin}m·p90 ${p90Min}m）` };
    }
    return {
      name,
      level: "yellow",
      detail:
        `已查 ${checked} 账：慢认领 ${slowClaims}${slowTop.length > 0 ? `（${slowTop.join("、")}）` : ""}（≥10min，median ${medianMin}m·p90 ${p90Min}m）／` +
        `过期 ${expiredCount}／重启 ${restartCount}——黄档登记不阻塞；慢认领阈值与 stall_warnings 同口径（10min）`,
    };
  } catch (e) {
    return { name, level: "red", detail: `workspaces.json 不可读：${e instanceof Error ? e.message : String(e)}` };
  }
}

/** 四探针＋台账抽查并行跑（doctor 本体只读；探针异常一律降级不抛——卫生员不是闸门）。 */
export async function runFullDiagnostics(home: string): Promise<FullProbe[]> {
  const results = await Promise.all([
    probeServerHealthz(home).catch((e) => ({ name: "server /healthz", level: "red" as const, detail: String(e) })),
    Promise.resolve().then(() => probeBridgeLog()).catch((e) => ({ name: "桥 log", level: "yellow" as const, detail: String(e) })),
    Promise.resolve().then(() => probePanelState()).catch((e) => ({ name: "面板 state", level: "yellow" as const, detail: String(e) })),
    Promise.resolve().then(() => probeHookCursors(home)).catch((e) => ({ name: "hook cursor", level: "yellow" as const, detail: String(e) })),
    probeLedgers(home).catch((e) => ({ name: "台账一致性", level: "red" as const, detail: String(e) })),
    Promise.resolve()
      .then(() => probeLedgerInvariants(home))
      .catch((e) => ({ name: "台账不变量", level: "red" as const, detail: String(e) })),
    Promise.resolve()
      .then(() => probeOperationalStats(home))
      .catch((e) => ({ name: "运营指标", level: "yellow" as const, detail: String(e) })),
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
