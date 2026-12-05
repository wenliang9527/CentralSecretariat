// deliver.js — 三通道投递底座：P-s3 委派方直达路由＋dsh/kimi/zcode「投一条」＋M5/B5 恢复跃迁日志。
// 自 tick.js 抽件（2026-12-04 外审批拆分件②·右相自营；行为零变化＝字面搬运；
// channelState 模块单例语义不变——原 tick.js 模块级，今 deliver.js 模块级，同进程同一份）。
import { SESSION_SHAPE_RES } from "../../../../packages/wake-core/src/index.js";

/**
 * P-s3 路由消费（2026-11-23 #4 批·数据面闭环）：回报候选带委派方 session_id 真据（created 行
 * 归档，selectCandidates 随行）时**直达该会话**，跳过 duty/池表「按当前占用猜」——t-0151 投窗
 * 病根（agent_id 级路由分不出全局席 vs 池席，dsh 双活跃时猜错窗）。仅 report 候选消费：定向单
 * 目标是**承办者**，行内 session_id 是委派方的，不适用。形状按通道校验（SESSION_SHAPE_RES）；
 * 未及/不合法→原 route 兜底（零行为变化）。route source 改 "delegation-session" 便于日志判别。
 * @param {{sessionId?:string, source:string, note:string}|null} baseRoute 原通道路由（可为 null）
 * @param {{report?:boolean, session_id?:string}} candidate 候选（report 候选随行 session_id）
 * @param {"dsh"|"kimi"|"zcode"} channel 形状表键
 */
export function delegationRouteFor(baseRoute, candidate, channel) {
  if (baseRoute === null || baseRoute === undefined || candidate?.report !== true) return baseRoute;
  const sid = typeof candidate.session_id === "string" ? candidate.session_id.trim() : "";
  const shape = SESSION_SHAPE_RES[channel];
  if (sid === "" || shape === undefined || !shape.test(sid)) return baseRoute;
  return { ...baseRoute, sessionId: sid, source: "delegation-session", note: "P-s3 行内委派方 session_id 真据直达" };
}

/**
 * kimi 通道投递一条（v0.9）。路由不可用（sessionId 空）→ no-route（调用方当「暂不投」：
 * 留 pending 不丢）；异常压成 kimi-wake-threw，绝不抛出——一轮不因单条失败中断（同 tryDeliver）。
 *
 * @param {{wakeKimiFn:(args:object)=>Promise<object>, config:object,
 *          kimiRoute:{sessionId?:string, source:string, note:string}|null,
 *          taskId:string, trigger:string, log:(line:string)=>void}} params
 */
export async function tryDeliverKimi({ wakeKimiFn, config, kimiRoute, taskId, trigger, log }) {
  if (kimiRoute === null || typeof kimiRoute?.sessionId !== "string" || kimiRoute.sessionId === "") {
    return {
      ok: false,
      code: "no-route",
      detail: `kimi 路由不可用（${kimiRoute?.source ?? "unknown"}：${kimiRoute?.note ?? "无目标会话"}）——不投，避免投错`,
    };
  }
  const result = await wakeKimiFn({ sessionId: kimiRoute.sessionId, text: trigger, kimiHome: config.kimiHome }).catch(
    (error) => {
      const detail = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
      log(`[agent-bus-bridge] kimi wake 抛错 task=${taskId}: ${detail}`);
      return { ok: false, code: "kimi-wake-threw", detail };
    },
  );
  return result;
}

/**
 * zcode 通道投递一条（v1.0 Z2）。路由不可用（sessionId 空）→ no-route（调用方当「暂不投」：
 * 留 pending 不丢）；异常压成 zcode-wake-threw（瞬时态），绝不抛出——一轮不因单条失败中断（同 tryDeliverKimi）。
 *
 * @param {{wakeZcodeFn:(args:object)=>Promise<object>, config:object,
 *          zcodeRoute:{sessionId?:string, source:string, note:string}|null,
 *          taskId:string, trigger:string, zcodeInFlight:Set<string>, log:(line:string)=>void}} params
 */
export async function tryDeliverZcode({ wakeZcodeFn, config, zcodeRoute, taskId, trigger, zcodeInFlight, log }) {
  if (zcodeRoute === null || typeof zcodeRoute?.sessionId !== "string" || zcodeRoute.sessionId === "") {
    return {
      ok: false,
      code: "no-route",
      detail: `zcode 路由不可用（${zcodeRoute?.source ?? "unknown"}：${zcodeRoute?.note ?? "无目标会话"}）——不投，避免投错`,
    };
  }
  const result = await wakeZcodeFn({
    sessionId: zcodeRoute.sessionId,
    text: trigger,
    zcodeCliPath: config.zcodeCliPath,
    nodePath: config.zcodeNodePath,
    // provider 配置两枚路径必须随 spawn 注入，否则 CLI 带 --prompt 一律在定位阶段失败
    // （--version 假绿，详见 zcode.js 文件头勘定偏差②）。
    env: config.zcodeEnv,
    cwd: config.zcodeCwd,
    inFlight: zcodeInFlight,
    onLateExit: (verdict) => {
      log(`[agent-bus-bridge] zcode 迟到收尾 task=${taskId} ${verdict.code}: ${verdict.detail}（投递已成立，仅留痕）`);
    },
  }).catch((error) => {
    const detail = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
    log(`[agent-bus-bridge] zcode wake 抛错 task=${taskId}: ${detail}`);
    return { ok: false, code: "zcode-wake-threw", detail };
  });
  return result;
}

/**
 * 投递一条，把异常也压成 result（绝不抛出，故一轮不会因单条失败中断）。
 *
 * v0.5：目标会话由 `route` 决定，不再直接读 `config.sessionId`。
 * **路由不可用（`route.sessionId` 为空）时不投**，返回 `no-route`——
 * 调用方会把它当「暂不投」处理（进 pending，不丢），而不是硬失败。
 */
export async function tryDeliver({ wake, host, config, route, taskId, trigger, log }) {
  if (typeof route?.sessionId !== "string" || route.sessionId === "") {
    return {
      ok: false,
      code: "no-route",
      detail: `路由不可用（${route?.source ?? "unknown"}：${route?.note ?? "无目标会话"}）——不投，避免投错会话`,
    };
  }
  const result = await wake(host, { sessionId: route.sessionId, text: trigger, mode: config.promptMode }).catch(
    (error) => {
      const detail = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
      log(`[agent-bus-bridge] wake 抛错 task=${taskId}: ${detail}`);
      return { ok: false, code: "wake-threw", detail };
    },
  );
  // M5/B5：**恢复要有正向信号**。
  // 原先只有失败留日志（no-session-controller 等），成功静默——于是「通道已恢复」永远看不见，
  // 运维只能靠「不再报错」反推。这里在「上一次失败 → 这次成功」的跃迁上打一行。
  noteChannelTransition(result, log);
  return result;
}

/**
 * M5/B5：sessionController 通道的失败→成功跃迁日志。
 *
 * 为什么需要：宿主 sessionController 在 apply 之后才就位（组合顺序不定），桥每轮现取
 * （index.js 的 host 是 getter，bridge.js:191 每次读 host?.sessionController），
 * 所以**功能上一直会自愈**——但日志里只有「暂无」，恢复时一声不响。
 * 实测 2026-11-16 04:35Z 挂载时报「宿主暂无」，之后无声恢复，看日志无法判断何时通的。
 */
const channelState = { lastFailedCode: null };

function noteChannelTransition(result, log) {
  const code = result?.ok === true ? null : (result?.code ?? "unknown");
  const wasFailed = channelState.lastFailedCode;
  if (code === null && wasFailed !== null) {
    log(`[agent-bus-bridge] 通道已恢复：此前失败 ${wasFailed}，本轮投递成功`);
  }
  channelState.lastFailedCode = code;
}
