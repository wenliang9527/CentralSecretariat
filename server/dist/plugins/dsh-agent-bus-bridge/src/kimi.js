// kimi.js — kimi 通道（桥 v0.9，《总线唤醒-kimi推启动-需求单-v1》常政 2026-11-18 御批）。
//
// 一句话：payload.to 命中 kimiAgentId 的候选，不再依赖 kimi 侧 hook 环「送达但无法自启」
//（A6 实弹结论，2026-11-18 t-0072 实测），改走 **推启动**——kimi desktop 内嵌 server 的
// `POST /api/v1/sessions/{sid}/prompts` 直开新轮，与 dsh 桥 followup 完全同位。
//
// ── 通道判别＝session_id 形状（物理事实，不认席位名）──────────────────────────
//   · dsh 宿主形状：`session-<uuid>`（连字符）→ 归 dsh 通道（route.js 既有逻辑）
//   · kimi 宿主形状：`session_<uuid>`（下划线）→ 归本通道
// 两道互斥、各自 workspace 匹配；席位怎么叫（访客/池访客）与本通道无关。
//
// ── 服务发现与凭据（需求单 §3 敏感门，常政已授权）────────────────────────────
//   · 活实例：`<kimiHome>/server/instances/*.json`（{port, heartbeat_at}），取心跳最新一个，
//     心跳超过 KIMI_INSTANCE_FRESH_MS 视为 desktop 已关（投递会失败→回落 hook 环，不丢单）
//   · 凭据：`<kimiHome>/server.token`，Bearer 头。**路径固定为 <kimiHome>/server.token，
//     不做任意路径配置**（防「借读 token 读别的凭据文件」）；token 绝不进日志/诊断。
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { SESSION_SHAPE_RES } from "../../../packages/wake-core/src/index.js";
import { normalizeDuty, normalizeWsKey, readOnDuty, readPoolEntries } from "./route.js";

/** kimi 宿主会话 id 形状：`session_<uuid>`（下划线；与 dsh 的 `session-<uuid>` 互斥）。
 *  形状正则收拢至 wake-core shapes.js 唯一真相源（P2 结构批——六副本收口）。 */
export function isKimiSessionId(value) {
  return typeof value === "string" && SESSION_SHAPE_RES.kimi.test(value.trim());
}

/** 实例心跳新鲜窗口：desktop 关掉后 instances 文件还躺着，靠它判「服务还在不在」。 */
export const KIMI_INSTANCE_FRESH_MS = 10 * 60_000;

/** 这些投递失败码＝「暂不投」（服务不在/会话挂了等瞬时态），留队列下轮再试，不当硬失败。 */
export const KIMI_TRANSIENT_CODES = new Set([
  "kimi-unreachable",
  "kimi-server-not-fresh",
  "no-token",
  "kimi-wake-threw",
  "auth-failed", // L1 t-0073 建议①：token 轮换后重读即恢复，重试有意义
]);

/**
 * 瞬时判定（L1 t-0073 建议①采纳）：除 KIMI_TRANSIENT_CODES 外，`auth-failed`（token 轮换后
 * 重读即恢复）、`http-5xx`、`http-429`（限流）都属「重试有意义」——pending 不出队（防丢单）；
 * 新候选与补投两条路径对同一失败码同命运（消除不对称）。
 *
 * @param {unknown} code
 * @returns {boolean}
 */
export function isKimiTransient(code) {
  if (typeof code !== "string") return false;
  return KIMI_TRANSIENT_CODES.has(code) || code.startsWith("http-5") || code === "http-429";
}

/** 路由来源（日志/报告用；与 route.js 的 ROUTE_SOURCE 命名同族但独立）。 */
export const KIMI_ROUTE_SOURCE = {
  /** 命中 kimi 形状条目 */
  onDuty: "on-duty:kimi",
  /** 无 kimi 形状条目／无一匹配本账工作区 → 不投 */
  blocked: "blocked:kimi",
};

/**
 * kimi server token（BOM/空白剥除）。缺失/空 → undefined。**返回值绝不写日志。**
 *
 * @param {string} file
 * @returns {string|undefined}
 */
export function readKimiToken(file) {
  let text;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch {
    return undefined;
  }
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  const token = text.trim();
  return token !== "" ? token : undefined;
}

/**
 * 从 instances 目录挑活实例：心跳最新的一条，且距 now 不超过 freshMs。
 * 坏文件跳过；目录读不到/全不新鲜 → undefined。
 *
 * @param {string} dir
 * @param {number} [nowMs]
 * @param {number} [freshMs]
 * @returns {{port:number, heartbeatAt:number}|undefined}
 */
export function pickKimiInstance(dir, nowMs = Date.now(), freshMs = KIMI_INSTANCE_FRESH_MS) {
  let names;
  try {
    names = fs.readdirSync(dir);
  } catch {
    return undefined;
  }
  let best;
  for (const name of names) {
    if (!name.endsWith(".json")) continue;
    let doc;
    try {
      doc = JSON.parse(fs.readFileSync(path.join(dir, name), "utf8"));
    } catch {
      continue;
    }
    const port = Number(doc?.port);
    const heartbeatAt = Number(doc?.heartbeat_at);
    if (!Number.isFinite(port) || port <= 0 || !Number.isFinite(heartbeatAt)) continue;
    if (best === undefined || heartbeatAt > best.heartbeatAt) best = { port, heartbeatAt };
  }
  if (best === undefined) return undefined;
  if (nowMs - best.heartbeatAt > freshMs) return undefined;
  return best;
}

/**
 * 解 kimi 通道路由（**纯函数**；喂 readOnDuty/readPoolEntries 的产物即可单测）。
 *
 * 在 duty＋池占用里找 **kimi 形状**（session_*）的条目，按 workspace 归一化 key 匹配本账；
 * 无条目／无一匹配 → blocked（不投，绝不回落——「投错会话比不投更坏」同铁律）。
 * kimi 通道没有 config.sessionId 可回落（那是 dsh 的常驻会话）。
 *
 * @param {object|undefined} doc duty.json 解析产物
 * @param {{readReason?:string, ledgerWorkspace?:string|string[], poolEntries?:object[]}} opts
 * @returns {{sessionId:string|undefined, source:string, note:string, routable:object[], skipped:object[], diagnostics:string[]}}
 */
export function resolveKimiRoute(doc, { readReason, ledgerWorkspace, poolEntries } = {}) {
  const diagnostics = [];
  void readReason; // 读失败与「无条目」对 kimi 通道同义（都没有 config 可回落），不细分
  const dutyRows = doc === undefined ? [] : normalizeDuty(doc.duty);
  const poolRows = Array.isArray(poolEntries) ? poolEntries : [];
  const kimiRows = [
    ...dutyRows.filter((r) => isKimiSessionId(r.sessionId)).map((r) => ({ ...r, fromPool: false })),
    ...poolRows.filter((p) => isKimiSessionId(p.sessionId)).map((p) => ({ ...p, fromPool: true })),
  ];
  if (kimiRows.length === 0) {
    return {
      sessionId: undefined,
      source: KIMI_ROUTE_SOURCE.blocked,
      note: "无 kimi 形状（session_*）条目——kimi 未点卯或桌面端未入座",
      routable: [],
      skipped: [],
      diagnostics,
    };
  }

  const wantKeys = (Array.isArray(ledgerWorkspace) ? ledgerWorkspace : [ledgerWorkspace])
    .filter((w) => typeof w === "string" && w.trim() !== "")
    .map((w) => normalizeWsKey(w));
  if (wantKeys.length > 0) {
    const matched = kimiRows.filter((r) => r.workspace !== undefined && wantKeys.includes(normalizeWsKey(r.workspace)));
    if (matched.length === 0) {
      diagnostics.push(`${kimiRows.length} 条 kimi 条目无一匹配本账工作区（${wantKeys.join("、")}）——不投`);
      return {
        sessionId: undefined,
        source: KIMI_ROUTE_SOURCE.blocked,
        note: `kimi 条目无一匹配本账工作区（${wantKeys.join("、")}）`,
        routable: [],
        skipped: kimiRows,
        diagnostics,
      };
    }
    const picked = matched[0];
    if (matched.length > 1) {
      diagnostics.push(`命中 ${matched.length} 条 kimi 条目，取首条 ${picked.seat || "（池席）"}（${picked.sessionId}）`);
    }
    return {
      sessionId: picked.sessionId,
      source: KIMI_ROUTE_SOURCE.onDuty,
      note: `kimi 当值命中（workspace=${picked.workspace}）：${picked.seat || "（池席）"}${picked.fromPool ? "［池］" : ""}`,
      routable: matched,
      skipped: kimiRows.filter((r) => r !== picked),
      diagnostics,
    };
  }

  // 未带本账工作区＝旧行为（取首条），与 resolveRoute 同语义
  const picked = kimiRows[0];
  return {
    sessionId: picked.sessionId,
    source: KIMI_ROUTE_SOURCE.onDuty,
    note: `kimi 当值命中：${picked.seat || "（池席）"}${picked.fromPool ? "［池］" : ""}`,
    routable: kimiRows,
    skipped: [],
    diagnostics,
  };
}

/**
 * 读盘 + 解 kimi 路由（tick 每轮调；与 route.loadRoute 同构，读同一批文件）。
 *
 * @param {{onDutyPath:string, ledgerWorkspace?:string|string[], busHome?:string}} opts
 * @returns {ReturnType<typeof resolveKimiRoute>}
 */
export function loadKimiRoute({ onDutyPath, ledgerWorkspace, busHome }) {
  const { doc, reason } = readOnDuty(onDutyPath);
  const poolEntries = typeof busHome === "string" && busHome !== "" ? readPoolEntries(busHome) : undefined;
  return resolveKimiRoute(doc, { readReason: reason, ledgerWorkspace, poolEntries });
}

/**
 * kimi 通道投递：POST /api/v1/sessions/{sid}/prompts。成功 {ok:true}；失败 {ok:false,code,detail}，**绝不抛**。
 *
 * token 只从 `<kimiHome>/server.token` 读（敏感门口径：路径白名单、零日志）；请求带 5s 超时。
 * 语义对齐 wakeSession 的返回形状，方便 tick 复用同一套失败分诊（no-route/瞬时/硬失败）。
 *
 * @param {{sessionId:string, text:string, kimiHome?:string, instancesDir?:string, tokenPath?:string,
 *          fetchImpl?:typeof fetch, timeoutMs?:number, nowMs?:number}} params
 * @returns {Promise<{ok:true, status:string, port:number} | {ok:false, code:string, detail:string}>}
 */
export async function wakeKimi({
  sessionId,
  text,
  kimiHome,
  instancesDir,
  tokenPath,
  fetchImpl = fetch,
  timeoutMs = 5_000,
  nowMs = Date.now(),
}) {
  if (!isKimiSessionId(sessionId)) {
    return { ok: false, code: "bad-session-id", detail: `kimi sessionId 形状不对（${String(sessionId)}）` };
  }
  if (typeof text !== "string" || text.trim() === "") {
    return { ok: false, code: "bad-text", detail: "text 必须是非空字符串" };
  }
  const home = typeof kimiHome === "string" && kimiHome !== "" ? kimiHome : path.join(os.homedir(), ".kimi-code");
  const tPath = tokenPath ?? path.join(home, "server.token");
  const token = readKimiToken(tPath);
  if (token === undefined) {
    return { ok: false, code: "no-token", detail: "读不到 kimi server token（desktop 未初始化或 kimiHome 配错）" };
  }
  const inst = pickKimiInstance(instancesDir ?? path.join(home, "server", "instances"), nowMs);
  if (inst === undefined) {
    return {
      ok: false,
      code: "kimi-server-not-fresh",
      detail: `instances 里没有 ${Math.round(KIMI_INSTANCE_FRESH_MS / 60_000)}min 内心跳的活实例——desktop 关了或已僵`,
    };
  }

  let res;
  try {
    res = await fetchImpl(`http://127.0.0.1:${inst.port}/api/v1/sessions/${encodeURIComponent(sessionId)}/prompts`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: JSON.stringify({ content: [{ type: "text", text }] }),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    return { ok: false, code: "kimi-unreachable", detail: error instanceof Error ? error.message : String(error) };
  }
  if (res.status === 401 || res.status === 403) {
    return { ok: false, code: "auth-failed", detail: `kimi server 拒绝凭据（HTTP ${res.status}）——token 轮换了？` };
  }
  if (res.status === 404) {
    return { ok: false, code: "session-not-found", detail: `kimi server 没有会话（HTTP 404）——会话已关，条目该挂印了` };
  }
  if (!res.ok) return { ok: false, code: `http-${res.status}`, detail: `kimi server HTTP ${res.status}` };
  return { ok: true, status: "accepted", port: inst.port };
}
