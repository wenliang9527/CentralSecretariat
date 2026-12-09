// routes.js — 三通道路由解算（dsh v0.5 当值制／kimi v0.9 推启动／zcode v1.0 Z2）：
// 每 tick 各解一次（一轮内不换目标）＋runtime 指纹去重日志（30s 一轮不刷屏）。
// 自 tick.js 抽件（2026-12-04 外审批拆分件②·右相自营；行为零变化＝字面搬运）。
import path from "node:path";
import { loadRoute } from "../route.js";
import { loadKimiRoute } from "../kimi.js";
import { loadZcodeRoute } from "../zcode.js";

/**
 * @param {{config:object, ledgers:Array, deps?:{route?:(args:object)=>object,
 *          kimiRoute?:(args:object)=>object, zcodeRoute?:(args:object)=>object},
 *          runtime:object, log:(line:string)=>void}} params
 * @returns {{route:object, kimiRoute:object|null, zcodeRoute:object|null}}
 */
export function resolveChannelRoutes({ config, ledgers, deps = {}, runtime, log }) {
  const resolveRouteFn = deps.route ?? loadRoute;
  const kimiRouteFn = deps.kimiRoute ?? loadKimiRoute;
  const zcodeRouteFn = deps.zcodeRoute ?? loadZcodeRoute;

  // ── 路由（v0.5 / P1 当值制，提案 §3.1）──────────────────────────────
  // **每 tick 解一次**（不是每账解一次）：当值表是全局的，一轮内不该出现
  // 「前半轮投 A、后半轮投 B」——那会让同一批触发词分裂到两个会话。
  // 30s 轮询延迟是设计内的（提案 §3.3 验收措辞「≤1 轮询周期生效」）。
  // workspace 维度（当值×工作区维度提案 §2.3）：把全部在盯账的工作区一起交给路由做
  // 「本账 workspace 匹配」，排除别人工作区的条目（如 zcode 的中书条目）——
  // 改的是「挑哪个条目」，不改「投给谁」（多台账→单会话，方案 A 不变）。
  const route =
    config.routeMode === "config"
      ? {
          sessionId: config.sessionId,
          source: "config",
          note: "routeMode=config（当值路由未启用）",
          dutyCount: 0,
          routable: [],
          skipped: [],
          diagnostics: [],
        }
      : resolveRouteFn({
          onDutyPath: config.onDutyPath,
          configSessionId: config.sessionId,
          ledgerWorkspace: ledgers.map((l) => l.workspaceRoot),
          // P-b 池路由源（t-0043 (c) 案）：identity-pools 占用并入候选；busHome＝duty.json 所在目录
          // （onDutyPath 缺席＝旧测试/池功能关闭，不读池）
          ...(typeof config.onDutyPath === "string" && config.onDutyPath !== "" ? { busHome: path.dirname(config.onDutyPath) } : {}),
        });

  // 路由诊断只在**有变化**时打（30s 一轮，每轮刷同样三行会淹掉日志）。
  const routeFingerprint = `${route.source}|${route.sessionId ?? "-"}|${route.dutyCount}`;
  if (runtime.lastRouteFingerprint !== routeFingerprint) {
    runtime.lastRouteFingerprint = routeFingerprint;
    for (const line of route.diagnostics ?? []) log(`[agent-bus-bridge] 路由：${line}`);
    log(`[agent-bus-bridge] 路由来源=${route.source} 目标=${route.sessionId ?? "（不投）"} ${route.note}`);
  }

  // ── kimi 通道路由（v0.9，推启动需求单）：与 dsh 路由并行、同样「每 tick 解一次」纪律 ──
  // 目标＝duty/池条目里 **kimi 形状（session_*）** 的 sessionId（通道判别靠 id 形状物理事实，
  // 不认席位名）；无条目/无一匹配 → blocked（不投，绝不回落 config——那是 dsh 的会话）。
  let kimiRoute = null;
  if (config.kimiEnabled === true) {
    kimiRoute = kimiRouteFn({
      onDutyPath: config.onDutyPath,
      ledgerWorkspace: ledgers.map((l) => l.workspaceRoot),
      ...(typeof config.onDutyPath === "string" && config.onDutyPath !== ""
        ? { busHome: path.dirname(config.onDutyPath) }
        : {}),
    });
    const kimiFp = `${kimiRoute.source}|${kimiRoute.sessionId ?? "-"}`;
    if (runtime.lastKimiRouteFp !== kimiFp) {
      runtime.lastKimiRouteFp = kimiFp;
      for (const line of kimiRoute.diagnostics ?? []) log(`[agent-bus-bridge] kimi 路由：${line}`);
      log(`[agent-bus-bridge] kimi 通道路由=${kimiRoute.source} 目标=${kimiRoute.sessionId ?? "（不投）"} ${kimiRoute.note}`);
    }
  }

  // ── zcode 通道路由（v1.0 Z2 推启动需求单）：与 dsh/kimi 路由并行、同样「每 tick 解一次」纪律 ──
  // 目标＝duty/池条目里 **zcode 形状（sess_*）** 的 sessionId（通道判别靠 id 形状物理事实）；
  // 无条目/无一匹配 → blocked（不投，绝不回落 config，也不回落 dsh/kimi 通道——红线③）。
  let zcodeRoute = null;
  if (config.zcodeEnabled === true) {
    zcodeRoute = zcodeRouteFn({
      onDutyPath: config.onDutyPath,
      ledgerWorkspace: ledgers.map((l) => l.workspaceRoot),
      ...(typeof config.onDutyPath === "string" && config.onDutyPath !== ""
        ? { busHome: path.dirname(config.onDutyPath) }
        : {}),
    });
    const zcodeFp = `${zcodeRoute.source}|${zcodeRoute.sessionId ?? "-"}`;
    if (runtime.lastZcodeRouteFp !== zcodeFp) {
      runtime.lastZcodeRouteFp = zcodeFp;
      for (const line of zcodeRoute.diagnostics ?? []) log(`[agent-bus-bridge] zcode 路由：${line}`);
      log(`[agent-bus-bridge] zcode 通道路由=${zcodeRoute.source} 目标=${zcodeRoute.sessionId ?? "（不投）"} ${zcodeRoute.note}`);
    }
  }

  return { route, kimiRoute, zcodeRoute };
}

/**
 * 单账精确路由（P-c 路由粒度，t-0454 防线）：ledgerWorkspace 只给本账工作区——
 * 命中即投、blocked 即不投，绝不回落联合路由（联合首条会把 A 账的单配给 B 账当值席＝
 * 跨项目接单）。安静版：无指纹日志（tick 级联合路由承担日志面，本函数每 tick 每池账各解）。
 * routeMode=config → 与联合路由同构（该部署哲学本就是单会话）。
 */
export function resolveLedgerChannelRoutes({ config, ledger, deps = {} }) {
  const resolveRouteFn = deps.route ?? loadRoute;
  const kimiRouteFn = deps.kimiRoute ?? loadKimiRoute;
  const zcodeRouteFn = deps.zcodeRoute ?? loadZcodeRoute;
  const hasDuty = typeof config.onDutyPath === "string" && config.onDutyPath !== "";
  const withBusHome = hasDuty ? { busHome: path.dirname(config.onDutyPath) } : {};
  const route =
    config.routeMode === "config"
      ? {
          sessionId: config.sessionId,
          source: "config",
          note: "routeMode=config（当值路由未启用）",
          dutyCount: 0,
          routable: [],
          skipped: [],
          diagnostics: [],
        }
      : resolveRouteFn({
          onDutyPath: config.onDutyPath,
          configSessionId: config.sessionId,
          ledgerWorkspace: ledger.workspaceRoot,
          ...withBusHome,
        });
  const kimiRoute =
    config.kimiEnabled === true
      ? kimiRouteFn({ onDutyPath: config.onDutyPath, ledgerWorkspace: ledger.workspaceRoot, ...withBusHome })
      : null;
  const zcodeRoute =
    config.zcodeEnabled === true
      ? zcodeRouteFn({ onDutyPath: config.onDutyPath, ledgerWorkspace: ledger.workspaceRoot, ...withBusHome })
      : null;
  return { route, kimiRoute, zcodeRoute };
}
