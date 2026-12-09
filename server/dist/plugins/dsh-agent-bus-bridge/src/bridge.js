// bridge.js — 宿主侧最小机关：把一个常驻会话叫醒（不搬运任务内容）。
//
// ── 0.1.0 的真 bug（2026-11-15 真机踩中，写在这里防止再犯）──────────────────
// 旧版手搓 `agent.followup({id, role:'user', content, source:{kind:'plugin', plugin}})`。
// 宿主 format v4 的 source 准入是**否定式**的：
//   app.asar `lib/types/message-sources.js`：
//     if (!isObject(v) || typeof v.kind !== 'string' || v.kind.length === 0
//         || v.kind === 'plugin') throw new SessionFormatError("format v4 message requires a producer-owned source kind")
// 即 `kind:'plugin'` 已被**明确废弃**（V3 迁移器会把老插件的 'plugin' 改写成 `plugin:<pkg>`，
// 但那是「读旧日志」的迁移路径，不是「写新消息」的合法入口）。
//
// 真实后果（实测，此前一度误判，见下）：`followup` → `inbox.splice` 当场抛
// SessionFormatError，**那一轮直接失败，消息根本没落盘**。UI 上表现为
// 「处理失败 / 本轮运行失败：format v4 message requires a producer-owned source kind」。
//
// 【已纠正的误判，2026-11-15 用户实测推翻】曾判定「不合法消息会冻进会话历史（frozenMessages），
// 此后任何开轮都重放历史过校验 → 会话永久报废」。**这是错的**：
//   · 逐条校验旧会话 823 条消息，source.kind 非法 0 条；
//   · 桥那条消息在会话日志里 0 命中（从未落盘）；
//   · 该会话末轮 `turn/end reason:completed` 正常收尾，且用户后来实测仍可正常对话。
// 误判来源：把 `frozenMessages` 当成污染证据——那其实是**所有 Agent 句柄都有的常规字段**。
// 结论：坏 source 只杀当轮，不污染历史；但「不手搓消息」的修复仍然必要且正确。
//
// ── 现方案：不手搓消息，走宿主自有入口 ─────────────────────────────────
// `sessionController.prompt(request, signal)` 是宿主的 Remote 方法，它在宿主内部
// 自己构造合法 source：app.asar `session-controller`：
//     const source = { kind: content.length === 0 ? 'retry' : 'user', rpcId: request.requestId, ... }
//     return this.commands.prompt(request, source)
// 再由 `commands.prompt` → `createUserMessage({content, source})` → `agent.followup(msg)`
// 落盘（user/message 事件带宿主铸造的 `{kind:'user', rpcId}`，天然过校验）。
// 桥只提供 content 与请求 id，**一个 source 字段都不碰**。
//
// 纪律：本文件绝不 import 任何 @deepseek-ai/* 包（第三方插件在 profile 里解析不到宿主内部包），
// 所有句柄形状先探后调，不合规时抛带 own/proto keys 的诊断，不留一句没用的 "not a function"。
import { randomUUID } from "node:crypto";

/** prompt 请求 id 前缀：便于在会话日志里认出「这条是桥叫醒的」。 */
const REQUEST_ID_PREFIX = "bus-bridge:";

/**
 * 宿主 format v4 对 source.kind 的准入规则（照 app.asar 的断言抄成纯函数，供单测钉住）。
 *
 * @param {unknown} kind
 * @returns {boolean}
 */
export function isAcceptedSourceKind(kind) {
  return typeof kind === "string" && kind.length > 0 && kind !== "plugin";
}

/**
 * 探测并规范化 resolveAgent 的返回。
 *
 * @param {unknown} raw
 * @returns {{ok:true, agent:object} | {ok:false, code:string, detail:string}}
 */
export function normalizeResolved(raw) {
  if (raw === null || typeof raw !== "object") {
    return { ok: false, code: "bad-result", detail: `resolveAgent 返回 ${typeof raw}` };
  }
  const anyRaw = /** @type {Record<string, unknown>} */ (raw);
  if (anyRaw.error !== undefined && anyRaw.error !== null) {
    const error = /** @type {Record<string, unknown>} */ (anyRaw.error);
    const code = typeof error.code === "string" ? error.code : "unknown-error";
    const message = typeof error.message === "string" ? error.message : "";
    return { ok: false, code, detail: message === "" ? code : `${code}: ${message}` };
  }
  const agent = anyRaw.agent;
  if (agent !== null && typeof agent === "object") return { ok: true, agent };
  // 少数宿主版本直接返回 agent 本身（DSHBOT 就兼容过这种形状）。
  if (typeof anyRaw.followup === "function") return { ok: true, agent: anyRaw };
  const keys = Object.keys(anyRaw).sort().join(",");
  return { ok: false, code: "no-agent", detail: `resolveAgent 返回里没有 agent；keys=[${keys}]` };
}

/**
 * 句柄形状诊断字符串（照 DSHBOT agent.ts:326-335 的姿势）。
 *
 * @param {object} agent
 * @returns {{keys:string}} own/proto keys
 */
export function describeHandle(agent) {
  const own = agent !== null && typeof agent === "object" ? Object.keys(agent) : [];
  const proto =
    agent !== null && typeof agent === "object"
      ? Object.getOwnPropertyNames(Object.getPrototypeOf(agent) ?? {})
      : [];
  return { keys: `own=[${own.join(",")}] proto=[${proto.join(",")}]` };
}

/**
 * 探一个 agent 句柄是否可投递，并给出忙/闲判定。
 *
 * @param {object} agent
 * @returns {{ok:true, status:string, busy:boolean, busyReason?:string, pending:number}
 *          | {ok:false, detail:string}}
 */
export function probeAgent(agent) {
  if (agent === null || typeof agent !== "object") {
    return { ok: false, detail: `agent 句柄是 ${typeof agent}，不是对象` };
  }
  const handle = /** @type {Record<string, any>} */ (agent);
  if (typeof handle.followup !== "function") {
    return { ok: false, detail: `agent handle 没有 followup；${describeHandle(agent).keys}` };
  }
  const status = typeof handle.status === "string" ? handle.status : "unknown";
  const inbox = handle.inbox;
  const nextTurn = Array.isArray(inbox?.nextTurn) ? inbox.nextTurn.length : 0;
  const nextStep = Array.isArray(inbox?.nextStep) ? inbox.nextStep.length : 0;
  const pending = nextTurn + nextStep;
  if (status !== "idle" && status !== "unknown") {
    return { ok: true, status, busy: true, busyReason: `status=${status}`, pending };
  }
  if (pending > 0) return { ok: true, status, busy: true, busyReason: `inbox 待处理 ${pending} 条`, pending };
  return { ok: true, status, busy: false, pending };
}

/**
 * 真机句柄形状探针：只解析会话、只看形状，**不投递**（零副作用）。
 *
 * @param {object} host
 * @param {string} sessionId
 * @returns {Promise<{ok:true, status:string, busy:boolean, keys:string, pending:number, promptEntry:boolean}
 *          | {ok:false, code:string, detail:string}>}
 */
export async function probeSessionHandle(host, sessionId) {
  const controller = host?.sessionController;
  if (controller === null || typeof controller !== "object" || typeof controller.resolveAgent !== "function") {
    return { ok: false, code: "no-session-controller", detail: "宿主没有 sessionController.resolveAgent" };
  }
  let raw;
  try {
    raw = await controller.resolveAgent(sessionId);
  } catch (error) {
    return { ok: false, code: "resolve-threw", detail: error instanceof Error ? error.message : String(error) };
  }
  const resolved = normalizeResolved(raw);
  if (!resolved.ok) return { ok: false, code: resolved.code, detail: resolved.detail };
  const probe = probeAgent(resolved.agent);
  const keys = describeHandle(resolved.agent).keys;
  if (!probe.ok) return { ok: false, code: "bad-handle", detail: `${probe.detail} ${keys}` };
  return {
    ok: true,
    status: probe.status,
    busy: probe.busy,
    keys,
    pending: probe.pending,
    promptEntry: typeof controller.prompt === "function",
  };
}

/**
 * 构造传给宿主 `sessionController.prompt` 的请求。
 *
 * **不构造 source**：source 由宿主在 prompt 内部铸造，桥只给 content 与 requestId。
 * requestId 每次新建（uuid），宿主用它做幂等去重（`hasPromptRequest`），
 * 所以「同一 requestId 绝不重投两次」是宿主保证的。
 *
 * @param {string} text 触发词
 * @param {{sessionId:string, mode?:'queue'|'steer', requestId?:string}} params
 * @returns {{requestId:string, sessionId:string, mode:'queue'|'steer', content:{type:'text',text:string}[]}}
 */
export function buildPromptRequest(text, { sessionId, mode = "queue", requestId }) {
  if (typeof sessionId !== "string" || sessionId.trim() === "") {
    throw new TypeError("buildPromptRequest: sessionId 必须是非空字符串");
  }
  if (typeof text !== "string" || text.trim() === "") {
    throw new TypeError("buildPromptRequest: text 必须是非空字符串（宿主 hasPromptContent 会拒绝纯空白）");
  }
  if (mode !== "queue" && mode !== "steer") throw new TypeError(`buildPromptRequest: 不认识的 mode=${String(mode)}`);
  return {
    requestId: typeof requestId === "string" && requestId !== "" ? requestId : `${REQUEST_ID_PREFIX}${randomUUID()}`,
    sessionId,
    mode,
    content: [{ type: "text", text }],
  };
}

/**
 * 叫醒一个会话：走宿主自有 prompt 入口。成功返回 {ok:true}；失败返回 {ok:false, code, detail}，**绝不抛**。
 *
 * 顺序（每一环都可失败且不互相污染）：
 *   ① 取 sessionController 并要求它有 prompt 方法（0.1.0 的 followup 手搓路径已删，不留回落）
 *   ② resolveAgent 探忙（零副作用）；忙则不投（硬约束 §4.4 宁延勿抢）
 *   ③ controller.prompt(request, signal) —— 宿主自己铸造合法 source 并 followup+wakeDriver
 *
 * @param {object} host 宿主上下文（只用 sessionController）
 * @param {{sessionId:string, text:string, mode?:'queue'|'steer', requestId?:string}} params
 * @returns {Promise<{ok:true, status:string, requestId:string} | {ok:false, code:string, detail:string}>}
 */
export async function wakeSession(host, { sessionId, text, mode = "queue", requestId }) {
  const controller = host?.sessionController;
  if (controller === null || typeof controller !== "object" || typeof controller.resolveAgent !== "function") {
    return {
      ok: false,
      code: "no-session-controller",
      detail: "宿主没有 sessionController.resolveAgent（版本不符或该服务未加载）",
    };
  }
  if (typeof controller.prompt !== "function") {
    return {
      ok: false,
      code: "no-prompt-entry",
      detail:
        "宿主 sessionController 没有 prompt 方法（本插件只走宿主自有入口，不手搓 followup 消息：" +
        "手搓 source 会被 format v4 拒绝并污染会话历史）",
    };
  }

  let request;
  try {
    request = buildPromptRequest(text, { sessionId, mode, requestId });
  } catch (error) {
    return { ok: false, code: "bad-request", detail: error instanceof Error ? error.message : String(error) };
  }

  // ② 探忙（只读）
  let raw;
  try {
    raw = await controller.resolveAgent(sessionId);
  } catch (error) {
    return {
      ok: false,
      code: "resolve-threw",
      detail: error instanceof Error ? `${error.name}: ${error.message}` : String(error),
    };
  }
  const resolved = normalizeResolved(raw);
  if (!resolved.ok) return { ok: false, code: resolved.code, detail: resolved.detail };
  const probe = probeAgent(resolved.agent);
  if (!probe.ok) return { ok: false, code: "bad-handle", detail: probe.detail };
  if (probe.busy) return { ok: false, code: "busy", detail: probe.busyReason ?? "agent 忙" };

  // ③ 宿主自有入口
  try {
    await controller.prompt(request, new AbortController().signal);
  } catch (error) {
    const code =
      error !== null && typeof error === "object" && typeof (/** @type {any} */ (error).code) === "string"
        ? /** @type {any} */ (error).code
        : "prompt-threw";
    const detail = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
    return { ok: false, code, detail };
  }
  return { ok: true, status: probe.status, requestId: request.requestId };
}

/**
 * 真机「投递 + 唤醒」自检：在一个**可丢弃的探针会话**上走一遍完整 prompt 入口，
 * 观察宿主是否①把消息按合法 source 落盘、②真的开了新轮（turn/start），随后立刻 cancel。
 *
 * 为什么要两步都验：0.1.0 的两次误判都出在单测能绿而真机不对——
 * 第一次以为「没叫醒」，第二次以为「叫醒了但消息被拒」。单测都验不出来。
 *
 * @param {object} host
 * @param {object} params
 * @param {(line:string)=>void} params.log
 * @param {string} [params.text]
 * @param {string} [params.cwd]
 * @param {number} [params.waitTurnMs] 等 turn/start 的上限；0=不等（只验形状）
 * @returns {Promise<{ok:boolean, code?:string, detail?:string, sessionId?:string,
 *                    accepted?:boolean, sourceKind?:string, turned?:boolean, cancelled?:boolean}>}
 */
export async function selfTestPromptEntry(host, { log, text = "[总线桥] 投递形状自检，可忽略。", cwd, waitTurnMs = 0 }) {
  const controller = host?.sessionController;
  if (controller === null || typeof controller !== "object") {
    return { ok: false, code: "no-session-controller", detail: "宿主没有 sessionController" };
  }
  for (const method of ["create", "prompt", "cancel", "events"]) {
    if (typeof controller[method] !== "function") {
      return { ok: false, code: `no-${method}`, detail: `sessionController 没有 ${method}（自检需要它）` };
    }
  }

  let probeSessionId;
  try {
    const created = await controller.create(cwd === undefined ? {} : { cwd });
    probeSessionId = created?.sessionId;
  } catch (error) {
    return { ok: false, code: "probe-create-threw", detail: error instanceof Error ? error.message : String(error) };
  }
  if (typeof probeSessionId !== "string" || probeSessionId === "") {
    return { ok: false, code: "probe-create-empty", detail: "sessionController.create 没返回 sessionId" };
  }
  log(`[agent-bus-bridge] 自检：已建探针会话 ${probeSessionId}`);

  const request = buildPromptRequest(text, { sessionId: probeSessionId });

  /**
   * 读探针会话事件，收两样证据：桥那条消息的 source.kind、以及有没有 turn/start。
   * 【踩过的坑】只找 `user/message` 会漏：桥投完立刻 cancel，消息还停在 inbox 里，
   * 落盘形态是 `agent/inbox/spliced` 的 `data.inserted[]`（实测 {kind:'user', rpcId:'bus-bridge:...'}）。
   * 宿主自己的 hasPromptRequest 也同时扫这两种事件类型，这里照抄。
   */
  const inspect = async () => {
    let kind;
    let rpcId;
    let turned = false;
    try {
      const page = await controller.events(
        { address: { kind: "session", sessionId: probeSessionId }, maxMessages: 40 },
        new AbortController().signal,
      );
      for (const record of page?.records ?? []) {
        const event = record?.event;
        const data = event?.data;
        if (event === null || typeof event !== "object") continue;
        if (event.type === "turn/start") turned = true;
        if (data === null || typeof data !== "object") continue;
        /** @type {unknown[]} */
        let messages = [];
        if (event.type === "user/message") messages = [data];
        else if (event.type === "agent/inbox/spliced" && Array.isArray(data.inserted)) messages = data.inserted;
        for (const message of messages) {
          if (message === null || typeof message !== "object") continue;
          const messageKind = /** @type {any} */ (message).source?.kind;
          const messageRpcId = /** @type {any} */ (message).source?.rpcId;
          // 只认我们自己那一条（rpcId 是我们发出去的 requestId）。
          if (typeof messageKind === "string" && messageRpcId === request.requestId) {
            kind = messageKind;
            rpcId = messageRpcId;
          }
        }
      }
    } catch (error) {
      log(`[agent-bus-bridge] 自检：读探针会话事件失败 — ${error instanceof Error ? error.message : String(error)}`);
    }
    return { kind, rpcId, turned };
  };

  let accepted = false;
  try {
    const value = await controller.prompt(request, new AbortController().signal);
    accepted = value?.accepted === true;
  } catch (error) {
    const code =
      error !== null && typeof error === "object" && typeof (/** @type {any} */ (error).code) === "string"
        ? /** @type {any} */ (error).code
        : "prompt-threw";
    const detail = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
    log(`[agent-bus-bridge] 自检：prompt 被拒 ${code} — ${detail}`);
    return { ok: false, code, detail, sessionId: probeSessionId, accepted: false };
  }

  // 等宿主开轮（turn/start 在模型调用之前落盘，所以看到它就立刻 cancel，几乎不烧 token）。
  let seen = await inspect();
  const deadline = Date.now() + Math.max(0, waitTurnMs);
  while (!seen.turned && waitTurnMs > 0 && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 200));
    seen = await inspect();
  }

  // 立刻掐掉这一轮：自检只想验「收下了 + 叫醒了」，不想跑完一整轮。
  let cancelled = false;
  try {
    controller.cancel({ sessionId: probeSessionId });
    cancelled = true;
  } catch {
    /* 取消失败不影响判据 */
  }
  if (seen.kind === undefined) {
    const after = await inspect();
    seen = { ...seen, kind: after.kind, rpcId: after.rpcId };
  }

  const legal = seen.kind === undefined ? false : isAcceptedSourceKind(seen.kind);
  const wantTurn = waitTurnMs > 0;
  const ok = accepted && legal && (!wantTurn || seen.turned);
  log(
    `[agent-bus-bridge] 自检结果：accepted=${accepted} turned=${seen.turned} cancelled=${cancelled} ` +
      `session=${probeSessionId} source.kind=${seen.kind ?? "（未读到）"} 合法=${legal} → ${ok ? "绿" : "红"}`,
  );
  return {
    ok,
    code: ok ? undefined : !legal ? "source-kind-missing-or-illegal" : !accepted ? "not-accepted" : "turn-not-started",
    detail:
      `accepted=${accepted} turned=${seen.turned} cancelled=${cancelled} ` +
      `sourceKind=${seen.kind ?? "none"} rpcId=${seen.rpcId ?? "none"}`,
    sessionId: probeSessionId,
    accepted,
    sourceKind: seen.kind,
    sourceRpcId: seen.rpcId,
    turned: seen.turned,
    cancelled,
  };
}
