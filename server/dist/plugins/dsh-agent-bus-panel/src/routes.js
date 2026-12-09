// routes.js — Host 半区 HTTP 路由（P3）
//
// 全部 GET、全部只读（方案 §6.1）。注册**一条 prefix 路由**
// `/api/plugins/wenliang9527-agent-bus-panel` —— 与 dsh-plugin.naming.json 声明的
// 单条 prefix 严格对应（宿主 dsh-host-webserver 只实现 exact|prefix 两张表，
// lib/types/index.d.ts:20；`upgrade` 能过 validate-names 但运行期无实现，禁用）。
//
// 六个子路径（§4.2）：
//   GET /workspaces                       白名单工作区（含被 §3.5 折叠项 + 理由）
//   GET /snapshot?ws=<key>                派生快照（任务树/断言/统计/§3.4 差异）
//   GET /events?ws=<key>&limit=&task_id=  事件流（可过滤；payload 已内联）
//   GET /ledger?ws=<key>&limit=           终态台账原样
//   GET /roster                           身份名册（token 一律剔除）
//   GET /bridge                           总线桥心跳（只读桥的 state.json，桥未装则 present:false）
//   GET /health                           总线探活（转发 GET /healthz，2s 超时）
//
// 边界（§6.4）：非 GET → 405；Host/Origin 非本机 → 403；ws 未在 workspaces.json
// 注册 → 400（绝不把参数拼进路径）；limit 越界 → 钳到 [1,10000]。
// 本文件不写任何文件，不调任何 bus_* 工具，不读 principals.json 的 token。
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import {
  loadRegistry,
  findEntry,
  workspaceView,
  taskDetailView,
  rosterView,
  listWorkspaces,
  ledgerOf,
  bridgeView,
} from "./snapshot.js";
import { defaultBridgeStatePath, defaultDshHome } from "./bridge.js";

/** 路由前缀（坐标连字投影 `<namespace>-<plugin>`）。 */
export const PREFIX = "/api/plugins/wenliang9527-agent-bus-panel";

/** 单次返回事件数：默认 2000，硬上限 10000（§6.4）。 */
export const EVENT_LIMIT_DEFAULT = 2000;
export const EVENT_LIMIT_MAX = 10000;
/** 台账行默认/上限。 */
export const LEDGER_LIMIT_DEFAULT = 2000;

/** 桌面壳 Origin：Scheme 在桌面进程内注册，普通网页不可伪造（同 serial-panel 判法）。 */
const DESKTOP_ORIGIN = "dsh-app://app";

/** 本机允许的 Host 字面（含端口）。DNS rebinding 防御。 */
const LOCAL_HOSTNAMES = new Set(["127.0.0.1", "localhost", "[::1]", "::1"]);

function headerOf(headers, name) {
  if (!headers) return undefined;
  const direct = headers[name];
  if (direct !== undefined) return direct;
  const lower = name.toLowerCase();
  if (headers[lower] !== undefined) return headers[lower];
  for (const key of Object.keys(headers)) {
    if (key.toLowerCase() === lower) return headers[key];
  }
  return undefined;
}

function hostnameOf(hostHeader) {
  const s = String(hostHeader).trim().toLowerCase();
  // 去端口：`127.0.0.1:62038` / `[::1]:62038`
  if (s.startsWith("[")) {
    const end = s.indexOf("]");
    return end > 0 ? s.slice(0, end + 1) : s;
  }
  const colon = s.indexOf(":");
  return colon >= 0 ? s.slice(0, colon) : s;
}

/**
 * Host / Origin 守卫（§6.4，语义对齐 server/src/http.ts:163-164 所用
 * `localhostHostValidation()` / `localhostOriginValidation()`）。
 *
 * @returns {string|null} null = 放行；否则为拒绝原因
 */
export function guardReason(req) {
  const headers = req?.headers;
  if (!headers) return null; // 无头部（仅测试桩）→ 不阻断

  const host = headerOf(headers, "host");
  // Host 缺失：HTTP/1.1 必带 Host，缺失即畸形请求
  if (host === undefined || host === null || String(host) === "") {
    return "missing Host header";
  }
  if (!LOCAL_HOSTNAMES.has(hostnameOf(host))) return `Host: ${host}`;

  const origin = headerOf(headers, "origin");
  if (origin === undefined || origin === null) return null;
  const o = String(origin).toLowerCase();
  // 桌面壳走 dsh-app://app（其 forwardWebRequest 通常会剥掉 Origin，这里容错）
  if (o === DESKTOP_ORIGIN) return null;
  let originHost;
  try {
    originHost = new URL(String(origin)).host.toLowerCase();
  } catch {
    return `Origin: ${origin}`; // "null" / 畸形 Origin 一律拒
  }
  if (originHost !== String(host).toLowerCase()) return `Origin: ${origin}`;
  return null;
}

function sendJson(res, status, body, extraHeaders) {
  const text = JSON.stringify(body);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(text),
    "cache-control": "no-store",
    ...(extraHeaders ?? {}),
  });
  res.end(text);
}

/**
 * B3/P1：条件请求（ETag / If-None-Match）。
 *
 * 为什么需要：面板每 2 秒轮询 4 个端点，实测一轮 71,447 B / 105 ms
 * （an hour = 122.6 MB）。其中绝大多数轮次内容没变——回 304 可以把
 * 常态成本压到近零，同时避免浏览器端重复反序列化。
 *
 * ETag 取值口径：由调用方给一个**能代表数据版本的字符串**（本项目用
 * `<ws>/.agent-bus/events.jsonl` 的 mtime+size 摘要——总线 append 必改 mtime，
 * 所以「数据变了」⇒「mtime 变了」⇒「ETag 变了」，不会漏更新）。
 *
 * @returns {boolean} true＝已发 304（调用方应立即 return）；false＝需正常发 200
 */
function etagGuard(req, res, etag) {
  if (typeof etag !== "string" || etag === "") return false;
  const quoted = `"${etag}"`;
  const inm = headerOf(req.headers, "if-none-match");
  res.setHeader?.("etag", quoted); // 某些桩 res 无 setHeader，容错
  if (typeof inm === "string" && inm.split(",").some((v) => v.trim() === quoted || v.trim() === "*")) {
    res.writeHead(304, { etag: quoted, "cache-control": "no-store" });
    res.end();
    return true;
  }
  return false;
}

/**
 * 桥视图的数据版本（ETag 原料）：桥 state.json 的 mtime+size。
 *
 * 为什么不能用 events.jsonl：/bridge 展示的是「桥活着没有、水位多少」，
 * 这些只随桥自己 tick 而变化。桥停摆时 events 可能仍在变（别的实例写入），
 * 若用 events 作版本会让 /bridge 频繁 200，失去缓存意义。
 *
 * @param {object} model
 * @param {object} opts createHandler 的 opts（含 dshHome / bridgeStatePath）
 * @returns {string|null}
 */
function bridgeDataVersion(model, opts) {
  try {
    const dshHome = opts?.dshHome ?? path.join(os.homedir(), ".dsh");
    const statePath = opts?.bridgeStatePath ?? path.join(dshHome, "agent-bus-bridge", "state.json");
    const st = fs.statSync(statePath);
    return `bridge:${Math.floor(st.mtimeMs)}:${st.size}`;
  } catch {
    // 桥未装/未运行：返回 null ⇒ 不参与条件请求（保持原有 present:false 行为）
    return null;
  }
}

/**
 * 全局数据版本串（ETag 原料）：全部注册工作区 events.jsonl 的 mtime+size 合成摘要。
 *
 * 为什么不能用单文件：`/court`、`/workspaces` 是**跨工作区汇总**视图，
 * 任一工作区的台账变化都会改变它们的输出，故版本必须覆盖全部工作区。
 *
 * @param {object} model loadRegistry 的产物
 * @returns {string|null}
 */
export function globalDataVersion(model, nowMs) {
  try {
    const parts = [];
    for (const w of model.entries) {
      const f = path.join(w.busDir, "events.jsonl");
      try {
        const st = fs.statSync(f);
        parts.push(`${w.key}:${Math.floor(st.mtimeMs)}:${st.size}`);
      } catch {
        parts.push(`${w.key}:missing`);
      }
    }
    // 席位清单也影响 /court（编制灯），一并纳入版本
    try {
      const st = fs.statSync(path.join(model.home, "seats.json"));
      parts.push(`seats:${Math.floor(st.mtimeMs)}:${st.size}`);
    } catch {
      parts.push("seats:missing");
    }
    // 池矩阵也影响 /court（t-0063）：identity-pools/*.json 的占用变化必须改变版本，
    // 否则池席点卯/离席后 /court 恒 304、池矩阵交付即失效（与 seats 同理，一并纳入）。
    // 逐文件 mtime+size；无目录＝尚未设分堂，记一条可辨的 missing。
    try {
      const poolDir = path.join(model.home, "identity-pools");
      const names = fs.readdirSync(poolDir).filter((n) => n.endsWith(".json")).sort();
      if (names.length === 0) {
        parts.push("pools:empty");
      } else {
        for (const n of names) {
          try {
            const st = fs.statSync(path.join(poolDir, n));
            parts.push(`pool:${n}:${Math.floor(st.mtimeMs)}:${st.size}`);
          } catch {
            parts.push(`pool:${n}:missing`);
          }
        }
      }
    } catch {
      parts.push("pools:absent");
    }
    // G-idle 时间桶（t-0044 须改 3）：休眠判读是**随时间流逝成立**的判据——某区 5h59m
    // 不休眠、6h01m 休眠，但磁盘一字节没动，纯 mtime 版本会永远 304，休眠支部交付即失效。
    // 粗粒度 60s 桶：翻转延迟 ≤60s，代价＝每分钟一次 KB 级重拉（细到秒＝每秒重拉，粗到小时＝翻转以小时计）。
    // 缺失显式可辨（t-0045 剩余 2）：「漏传 nowMs」这类回归必须能被测试捕获，不许静默退化。
    parts.push(Number.isFinite(nowMs) ? `activity:${Math.floor(nowMs / 60_000)}` : "activity:absent");
    return parts.sort().join("|");
  } catch {
    return null;
  }
}

/**
 * 取工作区数据版本串（ETag 原料）：events.jsonl 的 mtime+size。
 * 读不到（目录不存在等）→ null（则该端点不参与条件请求，退化为全量）。
 * @param {object} entry listWorkspaces/loadRegistry 里的工作区条目
 * @returns {string|null}
 */
function dataVersionOf(entry) {
  try {
    const f = path.join(entry.busDir, "events.jsonl");
    const st = fs.statSync(f);
    // ⚠ plans/ 目录必须并入版本（v1.4 / t-0033）：/snapshot 现在也读
    // `plans/*-decision.md` 首行的 [复核:]（D2 第二承载面）。若版本只看 events.jsonl，
    // 那么「只改了 decision 文件、台账没动」时服务端会回 304，界面永远显示旧的
    // decision 统计——ETag 优化在这里会静默产出一个错的缓存。
    // 取目录 mtime（新增/删除文件会变）+ 条目数，足以覆盖「改文件内容」之外的场景；
    // 改内容不换 mtime 的情况用 max mtime 补上。
    let plans = "none";
    try {
      const dir = path.join(entry.busDir, "plans");
      const dst = fs.statSync(dir);
      let maxM = 0;
      for (const name of fs.readdirSync(dir)) {
        if (!name.endsWith("-decision.md")) continue;
        try {
          const s = fs.statSync(path.join(dir, name));
          if (s.mtimeMs > maxM) maxM = s.mtimeMs;
        } catch { /* 单个文件消失：忽略 */ }
      }
      plans = `plans:${Math.floor(dst.mtimeMs)}:${Math.floor(maxM)}`;
    } catch {
      plans = "plans:missing";
    }
    return `${Math.floor(st.mtimeMs)}-${st.size}|${plans}`;
  } catch {
    return null;
  }
}

/**
 * 取并钳 `limit` 参数。
 * @returns {{ok:true,value:number}|{ok:false,reason:string}}
 */
export function clampLimit(raw, def, max) {
  if (raw === null || raw === undefined || raw === "") return { ok: true, value: def };
  const s = String(raw).trim();
  if (!/^\d+$/.test(s)) return { ok: false, reason: `limit 必须是正整数：${raw}` };
  const n = Number(s);
  if (n < 1) return { ok: false, reason: `limit 必须 ≥1：${raw}` };
  return { ok: true, value: Math.min(n, max) };
}

/**
 * 探活：转发总线 `GET /healthz`（§6.2「只 GET /healthz」）。
 * @param {number|null} port
 * @param {(port:number)=>Promise<{status:number,body:any}|null>} [probe] 测试可注入
 */
export function probeHealthz(port, probe) {
  if (typeof probe === "function") return probe(port);
  if (typeof port !== "number") return Promise.resolve(null);
  return new Promise((resolve) => {
    const req = http.get(
      { host: "127.0.0.1", port, path: "/healthz", timeout: 2000, agent: false },
      (res) => {
        const chunks = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => {
          const text = Buffer.concat(chunks).toString("utf8");
          let body;
          try {
            body = JSON.parse(text);
          } catch {
            body = text;
          }
          resolve({ status: res.statusCode ?? 0, body });
        });
      },
    );
    req.on("timeout", () => {
      req.destroy();
      resolve(null);
    });
    req.on("error", () => resolve(null));
  });
}

/** 默认装配：读盘 + 派生（每次请求重新读，无缓存）。 */
function defaultLoad(home, opts) {
  return loadRegistry(home, opts);
}

/**
 * 创建路由分发器（纯函数：注入 load 后即可在无宿主环境测试）。
 *
 * @param {object} opts
 * @param {string} opts.home            总线 home
 * @param {string[]} [opts.hiddenWorkspaces] §3.5 G3 显式屏蔽
 * @param {(home:string,opts:object)=>object} [opts.load]  模型装载（测试注入）
 * @param {(port:number|null)=>Promise<any>|any} [opts.probe] 探活（测试注入）
 * @param {()=>number} [opts.now]       时钟（测试注入）
 * @param {string} [opts.dshHome]       DSH home（桥 state.json 所在；测试注入）
 * @param {string} [opts.patchFile]     桥的 cordis.patch.yml（测试注入）
 * @returns {(req:object,res:object)=>Promise<void>}
 */
export function createHandler(opts) {
  const home = opts.home;
  const load = opts.load ?? defaultLoad;
  const now = opts.now ?? (() => Date.now());
  const loadOpts = {
    hiddenWorkspaces: opts.hiddenWorkspaces ?? [],
    // 挂印阈值下发（t-0044 一般 2／t-0045 剩余 1，检方 (b) 案）：默认值下沉到 createHandler
    // 内部——生产与测试同一路径，面板 HOST 半区零新增配置面。默认 defaultDshHome()
    // （$DSH_HOME 优先），读不到桥 state 时 loadRegistry 回落默认 6h。
    bridgeStateFile: opts.bridgeStateFile ?? defaultBridgeStatePath(opts.dshHome ?? defaultDshHome()),
    // G-idle 判读时钟与路由同一注入源（否则测试注入 now 而分组仍走真实时钟，语义裂开）
    nowMs: now(),
  };
  const probe = opts.probe;

  return async function handler(req, res) {
    // ① 只读：任何非 GET 一律 405（不区分是否存在该子路径）
    const method = String(req?.method ?? "GET").toUpperCase();
    if (method !== "GET") {
      sendJson(res, 405, { ok: false, error: "GET only" });
      return;
    }

    // ② 边界：Host / Origin
    const bad = guardReason(req);
    if (bad !== null) {
      sendJson(res, 403, { ok: false, error: "local only", detail: bad });
      return;
    }

    let url;
    try {
      url = new URL(String(req.url ?? "/"), "http://127.0.0.1");
    } catch {
      sendJson(res, 400, { ok: false, error: "malformed url" });
      return;
    }

    const pathname = url.pathname;
    if (pathname !== PREFIX && !pathname.startsWith(PREFIX + "/")) {
      sendJson(res, 404, { ok: false, error: "not found" });
      return;
    }
    const sub = pathname.slice(PREFIX.length);

    try {
      const model = load(home, loadOpts);

      // ── /workspaces ──
      if (sub === "/workspaces") {
        // B3/P1：加 ETag（全局视图，版本 = 全部工作区 events.jsonl 的 mtime+size 合成）
        if (etagGuard(req, res, globalDataVersion(model, now()))) return;
        sendJson(res, 200, { ok: true, home: model.home, ...listWorkspaces(model) });
        return;
      }

      // ── /roster ──
      if (sub === "/roster") {
        // 白名单投影：ide/name/agent_id；token 从不出现在模型里（reader 层即剔除）
        sendJson(res, 200, { ok: true, roster: model.roster });
        return;
      }

      // ── /court ──（V7 值房：政事堂五席都是谁 + 谁在干什么）
      if (sub === "/court") {
        // B3/P1：/court 是第二大头（实测 33KB，跨全部工作区汇总），必须参与条件请求
        if (etagGuard(req, res, globalDataVersion(model, now()))) return;
        sendJson(res, 200, { ok: true, ...rosterView(model, { nowMs: now() }) });
        return;
      }

      // ── /bridge ──（M4 总线桥心跳：桥活着没有、水位、最近投递、待补投）
      // 只读桥的 state.json + patch 摘要；桥未装/停用 → present:false，绝不 5xx
      if (sub === "/bridge") {
        // B3/P1：/bridge 的版本源是**桥的 state.json**（不是 events.jsonl）——
        // 桥每 tick 刷新该文件，故 mtime+size 能反映「桥有没有动静」。
        if (etagGuard(req, res, bridgeDataVersion(model, opts))) return;
        sendJson(res, 200, {
          ok: true,
          ...bridgeView(model, { nowMs: now(), dshHome: opts.dshHome, patchFile: opts.patchFile }),
        });
        return;
      }

      // ── /health ──
      if (sub === "/health") {
        const h = await probeHealthz(model.bus.port, probe);
        sendJson(res, 200, {
          ok: true,
          bus: {
            ...model.bus,
            // null = 探活失败/未运行；绝不编造「正常」
            healthz: h === null || h === undefined ? null : h,
          },
        });
        return;
      }

      // 以下三条都需要 ws
      if (sub === "/snapshot" || sub === "/events" || sub === "/ledger" || sub === "/task") {
        const rawWs = url.searchParams.get("ws");
        if (rawWs === null || rawWs.trim() === "") {
          sendJson(res, 400, { ok: false, error: "missing ws" });
          return;
        }
        // §6.4：只认 workspaces.json 里注册过的 key（含被折叠项——它们仍在册），
        // 绝不把 ws 拼进文件路径；findEntry 用 normalizeKey 精确比对。
        const entry = findEntry(model, rawWs);
        if (entry === undefined) {
          sendJson(res, 400, { ok: false, error: "ws not registered", ws: rawWs });
          return;
        }

        if (sub === "/snapshot") {
          // B3/P1：条件请求——内容未变直接 304，常态轮询成本压到近零
          if (etagGuard(req, res, dataVersionOf(entry))) return;
          const view = workspaceView(model, entry.key, { nowMs: now() });
          sendJson(res, 200, { ok: true, ...view });
          return;
        }

        // B3/P1：单任务详情（intent 全文 / progress 自述 / owner_history）
        if (sub === "/task") {
          const taskId = url.searchParams.get("id");
          if (taskId === null || taskId.trim() === "") {
            sendJson(res, 400, { ok: false, error: "missing id" });
            return;
          }
          const view = taskDetailView(model, entry.key, taskId);
          if (view === undefined) {
            sendJson(res, 404, { ok: false, error: "task not found", id: taskId });
            return;
          }
          if (etagGuard(req, res, dataVersionOf(entry))) return;
          sendJson(res, 200, { ok: true, ...view });
          return;
        }

        if (sub === "/ledger") {
          const lim = clampLimit(url.searchParams.get("limit"), LEDGER_LIMIT_DEFAULT, EVENT_LIMIT_MAX);
          if (!lim.ok) {
            sendJson(res, 400, { ok: false, error: lim.reason });
            return;
          }
          sendJson(res, 200, { ok: true, ...ledgerOf(entry, { limit: lim.value }) });
          return;
        }

        // /events
        const lim = clampLimit(url.searchParams.get("limit"), EVENT_LIMIT_DEFAULT, EVENT_LIMIT_MAX);
        if (!lim.ok) {
          sendJson(res, 400, { ok: false, error: lim.reason });
          return;
        }
        const taskId = url.searchParams.get("task_id");
        let rows = entry.events;
        if (taskId !== null && taskId !== "") rows = rows.filter((e) => e.task_id === taskId);
        sendJson(res, 200, {
          ok: true,
          key: entry.key,
          total: rows.length,
          limit: lim.value,
          // 取**最新** limit 条（面板关心近况；起居注要全量请显式调大 limit）
          events: rows.slice(-lim.value),
        });
        return;
      }

      sendJson(res, 404, { ok: false, error: "not found", sub });
    } catch (error) {
      sendJson(res, 500, { ok: false, error: error instanceof Error ? error.message : String(error) });
    }
  };
}

/**
 * 把路由挂到宿主 webServer（单条 prefix，§4.2 注）。
 * @param {object} webServer ctx.get('webServer')
 * @param {object} opts createHandler 的入参
 * @returns {() => void} 反注册
 */
export function registerRoutes(webServer, opts) {
  const handler = createHandler(opts);
  return webServer.register({ kind: "prefix", path: PREFIX, handler });
}
