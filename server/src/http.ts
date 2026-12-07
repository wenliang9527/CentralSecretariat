// http.ts — Streamable HTTP 无状态服务（2026-07-28）+ /healthz + /state + bus.lock（A7）+ 手工 AuthInfo
// 约束（§7.1）：勿用 requireBearerAuth（OAuth RS 语义）；factory 每请求执行 → 状态在 module scope（本文件顶层单例）。
import http from "node:http";
import net from "node:net";
import fs from "node:fs";
import path from "node:path";
import { createMcpHandler, McpServer, type AuthInfo } from "@modelcontextprotocol/server";
import { toNodeHandler, localhostHostValidation, localhostOriginValidation } from "@modelcontextprotocol/node";
import {
  SCHEMA_VERSION,
  acquireBusLock,
  releaseBusLock,
  loadConfig,
  loadConfigChecked,
  saveConfig,
  migratePlainTokens,
  type BusLockContent,
} from "./store.js";
import {
  VERSION,
  createRuntime,
  type Runtime,
} from "./bus.js";
import { normalizeWorkspaceRoot as wsNormalize } from "./workspace.js";
import { registerBusTools } from "./tools.js";
import { bootstrapPrincipal, revokePrincipal } from "./deploy.js";
import { codeFingerprints } from "./codefingerprint.js";
import { resolveBusHome } from "./home.js";

// 源码指纹（B1/S1）：进程启动时算一次并固定——它标识"这份进程跑的是哪份源码"，
// 不该随请求变化。src 主指纹用于阻断，bin 辅助指纹只提示。
const CODE_HASHES = codeFingerprints();

// ---------------------------------------------------------------------------
// module scope 单例状态（SDK 约束 ②）
// ---------------------------------------------------------------------------

let runtime: Runtime | null = null;
let boundPort = 0;
let scanTimer: NodeJS.Timeout | null = null;

export interface StartOptions {
  home?: string;
  port?: number;
  /** 注入已有 runtime（测试用）；缺省自建并 load() */
  runtime?: Runtime;
}

export interface StartResult {
  port: number;
  pid: number;
  lockFile: string;
  runtime: Runtime;
  /** 陌生进程占用首选端口 → +1（A7③） */
  strangerFallback: boolean;
  close(): Promise<void>;
}

/** A7 第①步：先取 bus.lock（持锁者为活进程 → 拒绝启动，不探端口、绝不 +1） */
export function acquireStartupLock(home: string, port: number): { ok: true; lockFile: string } | { ok: false; message: string } {
  const lockFile = path.join(home, "bus.lock");
  const content: BusLockContent = { pid: process.pid, port, started_at: new Date().toISOString(), schema_version: SCHEMA_VERSION };
  const res = acquireBusLock(lockFile, content);
  if (!res.ok) {
    const pid = res.existing?.pid;
    return { ok: false, message: `已有总线实例在运行（pid=${pid ?? "?"}，port=${res.existing?.port ?? "?"}）。拒绝启动：不探端口、不 +1。如确认无实例，删除 ${lockFile} 后重试。` };
  }
  return { ok: true, lockFile };
}

/** 绑定 127.0.0.1:port；被占时探 /healthz——「agent-bus」= 同总线他实例 → 拒绝；陌生进程 → +1 持久化 */
async function bindWithPortChoice(_rt: Runtime, preferred: number): Promise<{ port: number; strangerFallback: boolean }> {
  let port = preferred;
  for (let attempt = 0; attempt < 20; attempt++) {
    const free = await new Promise<boolean>((resolve) => {
      const probe = net.createServer();
      probe.once("error", () => resolve(false));
      probe.once("listening", () => probe.close(() => resolve(true)));
      probe.listen(port, "127.0.0.1");
    });
    if (free) return { port, strangerFallback: port !== preferred };
    // 端口被占：判断是否我们的 bus（A7③ 仅「陌生进程占用」才 +1）
    const ours = await probeHealthz(port);
    if (ours) {
      throw new Error(`端口 ${port} 已有 agent-bus 实例（/healthz name=agent-bus），但 bus.lock 不在——疑似锁文件被删的分裂风险，拒绝启动。请先停止旧实例。`);
    }
    port += 1; // 陌生进程占用 → +1
  }
  throw new Error(`无法找到可用端口（${preferred}..${port}）`);
}

function probeHealthz(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const req = http.get({ host: "127.0.0.1", port, path: "/healthz", timeout: 1500, agent: false }, (res) => {
      let body = "";
      res.on("data", (c: Buffer) => (body += c.toString("utf8")));
      res.on("end", () => {
        try {
          const j = JSON.parse(body) as { name?: string };
          resolve(j.name === "agent-bus");
        } catch {
          resolve(false);
        }
      });
    });
    req.once("error", () => resolve(false));
    req.once("timeout", () => {
      req.destroy();
      resolve(false);
    });
  });
}

/**
 * 启动序列（A7）：① bus.lock 互斥 → ② 绑端口 → 立即 serve /healthz（503 starting）
 * → 加载（重放 JSONL / 对账）→ 翻 ready。
 */
export async function startServer(opts: StartOptions = {}): Promise<StartResult> {
  // 进程内互斥靠 bus.lock（A7）；模块变量仅跟踪「当前服务工具调用的实例」（生产＝单实例）
  const home = opts.home ?? resolveBusHome();
  fs.mkdirSync(home, { recursive: true });

  const cfg = loadConfig(home);
  const preferred = opts.port ?? cfg.port;

  // ① 冷启动互斥（绑端口之前）
  const lock = acquireStartupLock(home, preferred);
  if (!lock.ok) throw new Error(lock.message);

  try {
    runtime = opts.runtime ?? createRuntime({ home });
    if (!opts.runtime) runtime.load();
  } catch (e) {
    releaseBusLock(lock.lockFile, process.pid);
    runtime = null;
    throw e;
  }

  // #12 v2（2026-12-01）：up 时自动迁移——issued[] 旧形态明文搬进 tokens.json（幂等 no-op 二次跑）；
  // 抛错不阻启动（迁移失败＝保持旧形态，宁保留不丢，下次 up 再试）
  try {
    migratePlainTokens(home);
  } catch {
    /* 迁移失败不阻塞总线启动 */
  }

  // ② 绑端口（陌生进程占用才 +1 并持久化）
  let strangerFallback = false;
  try {
    const r = await bindWithPortChoice(runtime, preferred);
    boundPort = r.port;
    strangerFallback = r.strangerFallback;
  } catch (e) {
    releaseBusLock(lock.lockFile, process.pid);
    throw e;
  }
  if (boundPort !== cfg.port) {
    try {
      saveConfig(home, boundPort);
    } catch (e) {
      // saveConfig 拒绝整写（坏配置护面，L1 检单 t-0230 必改 2 的尾款）时释放启动锁再抛——残留锁虽有陈旧自愈，但不留脏
      releaseBusLock(lock.lockFile, process.pid);
      throw e;
    }
  }

  const handler = createMcpHandler((ctx) => {
    // factory：每请求执行一次（SDK 约束 ②）——这里只组装 McpServer，绝不持有状态
    const mcp = new McpServer(
      { name: "agent-bus", version: VERSION },
      { instructions: "多 IDE 协作总线。开始工作先 bus_status；每完成一个子步骤用 bus_progress 汇报（顺带续约租约）；回复用户前若本轮未调总线工具，调用一次 bus_status（强制）。" },
    );
    registerBusTools(mcp, () => runtime!);
    void ctx;
    return mcp;
  });

  const authedFetch: (req: Request) => Promise<Response> = async (req) => {
    const auth = verifyBearer(req.headers.get("authorization") ?? undefined);
    if (!auth) {
      return new Response(JSON.stringify({ error: "UNAUTHENTICATED", message: "token 无效：联系用户重跑 bus init" }), {
        status: 401,
        headers: { "content-type": "application/json" },
      });
    }
    const authInfo: AuthInfo = { token: auth.token, clientId: auth.agent_id, scopes: [] }; // 手工构造（§7.1-7）
    return handler.fetch(req, { authInfo });
  };

  const nodeHandler = toNodeHandler({ fetch: authedFetch });
  const hostGuard = localhostHostValidation();
  const originGuard = localhostOriginValidation();

  const rtRef = runtime!;
  const startedAt = new Date().toISOString(); // P2 结构批（bus doctor 前置）：进程启动时刻——uptime 判「新码旧码」一行 enough（t-0120/0121 两次人工比对进程时间摩擦清账）
  const srv = http.createServer((req, res) => {
    try {
    // host/origin 守卫（§4 加固件，SDK 自带）：返回 false = 已代答（403），不得继续
    if (!hostGuard(req, res)) return;
    if (!originGuard(req, res)) return;
    const url = req.url ?? "/";
    // /healthz：绑端口成功即 serve（加载完成前 503 starting，A7②）；响应体定死（§8）
    // B1/S1（2026-11-16 御批）：增 code_hash——只加字段，旧客户端忽略未知键，向后兼容。
    // 为什么必须加：总线是独立长命进程，跑旧代码时原先只有 version:"0.1.0"（永不变），
    // 导致「shim 新代码 + 上游旧代码」错配只表现为 `Tool xxx not found`，误导排查方向。
    if (url === "/healthz" || url.startsWith("/healthz?")) {
      const starting = rtRef.status !== "ready";
      json(res, starting ? 503 : 200, {
        name: "agent-bus",
        version: VERSION,
        code_hash: CODE_HASHES.combined,
        src_hash: CODE_HASHES.src,
        bin_hash: CODE_HASHES.bin,
        schema_version: SCHEMA_VERSION,
        pid: process.pid,
        port: boundPort,
        started_at: startedAt, // P2 结构批前置小改（御批「先批」）：纯加字段，旧客户端忽略未知键（code_hash B1/S1 同款兼容）
        status: rtRef.status,
      });
      return;
    }
    // GET /state：只读端点（M-a/B20）；bearer 认证；不写事件
    if (url === "/state" || url.startsWith("/state?")) {
      const h = req.headers["authorization"];
      const auth = verifyBearer(typeof h === "string" ? h : undefined);
      if (!auth) {
        json(res, 401, { error: "UNAUTHENTICATED", message: "token 无效：联系用户重跑 bus init" });
        return;
      }
      if (rtRef.status !== "ready") {
        json(res, 503, { schema_version: SCHEMA_VERSION, error: "STARTING", message: "总线加载中" });
        return;
      }
      const params = new URL(url, "http://127.0.0.1").searchParams;
      const wsParam = params.get("workspace_root");
      if (wsParam !== null && wsParam.trim() === "") {
        json(res, 400, { error: "INVALID", message: "workspace_root 不能为空", field: "workspace_root" });
        return;
      }
      const principal = rtRef.findPrincipal(auth.token);
      if (!principal) {
        json(res, 401, { error: "UNAUTHENTICATED", message: "token 无效：联系用户重跑 bus init" });
        return;
      }
      const allowed = new Set(principal.workspace_roots);
      let requestedKey: string | undefined;
      if (wsParam !== null) {
        try {
          requestedKey = wsNormalize(wsParam).key;
        } catch {
          json(res, 400, { error: "INVALID", message: "workspace_root 无效", field: "workspace_root" });
          return;
        }
        if (!allowed.has(requestedKey)) {
          json(res, 403, { error: "WORKSPACE_FORBIDDEN", message: "无权访问该工作区" });
          return;
        }
      }
      const tasks: unknown[] = [];
      for (const w of rtRef.ws.values()) {
        if (!allowed.has(w.key)) continue;
        if (requestedKey !== undefined && w.key !== requestedKey) continue;
        for (const t of w.tasks.values()) {
          if (t.status !== "completed" && t.status !== "failed" && t.status !== "cancelled" && t.status !== "expired") {
            tasks.push({
              task_id: t.task_id,
              workspace_root: t.workspace_root,
              status: t.status,
              lease_owner: t.lease_owner ?? null,
              active_files: [...t.active_files],
            });
          }
        }
      }
      json(res, 200, { schema_version: SCHEMA_VERSION, generated_at: new Date(rtRef.now()).toISOString(), tasks });
      return;
    }
    // POST /bootstrap：零 init 自铸（2026-12-01 常政令，MCP 接入面减负）——本机回环进程（shim 等）
    // 无身份时换一个能用的身份，人不在场。host/origin 守卫已先行（只回环可达）＋ server 只绑
    // 127.0.0.1；语义＝deploy.bootstrapPrincipal（幂等复用／明文遗失自动重铸）。只铸身份，
    // 不读不写台账——认证面的唯一无 Bearer 开口（SECURITY §2 叙事同批改写）。
    if (url === "/bootstrap") {
      // SECURITY §3 开关（2026-12-04 常政旨「继续开工」销账「当前无开关」）：config.json
      // bootstrap_enabled:false → 404 掩存在性（与未知路径同响应，探不到端点存在）；每次请求
      // 现读 config＝改配置免重启即生效（低频端点读盘成本可忽略）
      if (loadConfigChecked(home).cfg.bootstrap_enabled === false) {
        json(res, 404, { error: "NOT_FOUND" });
        return;
      }
      if (req.method !== "POST") {
        json(res, 405, { error: "METHOD_NOT_ALLOWED", message: "bootstrap 只收 POST" });
        return;
      }
      let body = "";
      req.on("data", (c: string) => {
        body += c;
        if (body.length > 4096) req.destroy(); // 体积护栏：自铸请求只有 ide/name 两个字段
      });
      req.on("end", () => {
        try {
          const j = JSON.parse(body || "{}") as { ide?: unknown; name?: unknown };
          const name = typeof j.name === "string" && j.name.trim() !== "" ? j.name.trim() : null;
          if (!name) {
            json(res, 400, { error: "INVALID", message: "name 必填（--agent 名，惯例 bus-<ide>）" });
            return;
          }
          const ide = typeof j.ide === "string" && j.ide.trim() !== "" ? j.ide.trim() : name;
          const m = bootstrapPrincipal({ home, ide, name });
          console.error(`[bootstrap] 自铸 ide=${ide} name=${name} agent_id=${m.agent_id} created=${m.created}`); // 审计留痕（server stdout）
          json(res, 200, { agent_id: m.agent_id, token: m.token, created: m.created });
        } catch (e) {
          json(res, 500, { error: "BOOTSTRAP_FAILED", message: e instanceof Error ? e.message : String(e) });
        }
      });
      return;
    }
    // POST /revoke：身份吊销即时面（2026-12-04 常政旨「继续开工」，SECURITY §3「吊销无即时面
    // （stop→改盘→up 三步）」销账）。Bearer 必须（破坏性操作不进无 Bearer 面——与 /bootstrap
    // 的鸡生蛋理由相反：吊销者必有身份）；单机单用户假设下持任意有效凭据即可吊销任意身份
    // （能读 tokens.json 本就能改盘，同信任级——SECURITY 叙事一致）。语义＝deploy.revokePrincipal：
    // 内存 issued＋tokens.json＋盘三面同步删，吊销后该身份全部 token 立即 401（findPrincipal
    // 即时查不到）。当值/池占用清场不在此面（靠既有桥探活 sessionNotFound→自动挂印闭环），
    // 文档如实。审计＝server stdout [revoke] 行（与 [bootstrap] 同惯例）。
    if (url === "/revoke") {
      const h = req.headers["authorization"];
      const auth = verifyBearer(typeof h === "string" ? h : undefined);
      if (!auth) {
        json(res, 401, { error: "UNAUTHENTICATED", message: "token 无效：吊销须持有效凭据调用" });
        return;
      }
      if (req.method !== "POST") {
        json(res, 405, { error: "METHOD_NOT_ALLOWED", message: "revoke 只收 POST" });
        return;
      }
      let body = "";
      req.on("data", (c: string) => {
        body += c;
        if (body.length > 4096) req.destroy(); // 体积护栏：吊销请求只有 agent_id 一个字段
      });
      req.on("end", () => {
        try {
          const j = JSON.parse(body || "{}") as { agent_id?: unknown };
          const agentId = typeof j.agent_id === "string" && j.agent_id.trim() !== "" ? j.agent_id.trim() : null;
          if (!agentId) {
            json(res, 400, { error: "INVALID", message: "agent_id 必填（bus_seats/duty 可查在编名单）" });
            return;
          }
          const r = revokePrincipal(home, agentId);
          if (!r.ok) {
            json(res, 404, { error: "AGENT_NOT_FOUND", message: r.message });
            return;
          }
          // 内存面同步（SECURITY §3 缺口本体——findPrincipal 先查内存命中，只删盘＝已热身份
          // 仍可用，吊销不即时）：内存双表同步删（`principals` 认证主表＝hash 比对源［删它才
          // 401，acc-63④ 首跑实锚］＋`issued` 签发记录表）。tokens.json 明文只在盘（认证走
          // hash），无需内存面。mem_removed＝认证主表删除数（吊销即时性的直接计数）。
          const rtNow = getRuntime();
          const memBefore = rtNow.principals.principals.length;
          rtNow.principals.principals = rtNow.principals.principals.filter((p) => p.agent_id !== agentId);
          rtNow.principals.issued = rtNow.principals.issued.filter((i) => i.agent_id !== agentId);
          const memRemoved = memBefore - rtNow.principals.principals.length;
          console.error(`[revoke] agent_id=${agentId} issued-=${r.issuedRemoved} tokens-=${r.tokensRemoved} mem-=${memRemoved} by=${auth.agent_id}`); // 审计留痕（server stdout）
          json(res, 200, { ok: true, agent_id: agentId, issued_removed: r.issuedRemoved, tokens_removed: r.tokensRemoved, mem_removed: memRemoved, self_revoked: auth.agent_id === agentId });
        } catch (e) {
          json(res, 500, { error: "REVOKE_FAILED", message: e instanceof Error ? e.message : String(e) });
        }
      });
      return;
    }
    if (url !== "/mcp" && !url.startsWith("/mcp/")) {
      json(res, 404, { error: "NOT_FOUND" });
      return;
    }
    nodeHandler(req, res);
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      console.error(`[http] unhandled request error: ${message}`);
      if (!res.headersSent) json(res, 500, { error: "INTERNAL", message: "内部错误" });
      else res.destroy();
    }
  });

  try {
    await new Promise<void>((resolve, reject) => {
      srv.once("error", reject);
      srv.listen(boundPort, "127.0.0.1", () => resolve()); // 只绑 127.0.0.1（§4）
    });
  } catch (e) {
    releaseBusLock(lock.lockFile, process.pid);
    try { runtime?.close(); } catch { /* 启动失败：保留原始错误 */ }
    runtime = null;
    throw e;
  }

  // 30s 扫描定时器（lease 回收 / 空闲 TTL；不依赖有人 poll）
  scanTimer = setInterval(() => {
    try {
      runtime?.scan();
    } catch {
      /* 扫描失败不致影响请求路径 */
    }
  }, runtime.opts.scanIntervalMs);
  scanTimer.unref?.();

  return {
    port: boundPort,
    pid: process.pid,
    lockFile: lock.lockFile,
    runtime: runtime!,
    strangerFallback,
    async close() {
      if (scanTimer) clearInterval(scanTimer);
      scanTimer = null;
      try {
        runtime?.close();
      } finally {
        releaseBusLock(lock.lockFile, process.pid);
        srv.closeIdleConnections?.(); // keep-alive/半开连接不阻塞关停
        srv.closeAllConnections?.();
        await new Promise<void>((resolve) => srv.close(() => resolve()));
        runtime = null;
      }
    },
  };
}

function json(res: http.ServerResponse, status: number, body: unknown): void {
  // 不返回 CORS 头（§4：堵 loopback DNS rebinding）
  res.writeHead(status, { "content-type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(body));
}

function verifyBearer(headerValue: string | undefined): { token: string; agent_id: string } | null {
  if (!headerValue) return null;
  const m = /^Bearer\s+(\S+)$/i.exec(headerValue.trim());
  if (!m) return null;
  const token = m[1]!;
  const rt = runtime;
  if (!rt) return null;
  const p = rt.findPrincipal(token);
  if (!p) return null;
  p.last_seen_ms = rt.now(); // last_seen 刷新：内存字段，不进事件流（§3.6）
  return { token, agent_id: p.agent_id };
}

export function getRuntime(): Runtime {
  if (!runtime) throw new Error("server 未启动");
  return runtime;
}
