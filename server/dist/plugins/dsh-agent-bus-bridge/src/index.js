// index.js — 总线桥插件 · Host 半区。
//
// 职责一句话：**只负责「叫醒」，不搬运内容**。
//   轮询每本账的 events.jsonl（进程外、零 token）→ 发现 payload.to === 本机 agentId 的
//   task.created → sessionController.prompt(触发词) → 会话自带 bus MCP 工具走完
//   认领/汇报/完成闭环。
//
// v0.4（M-B）：支持多本账（busDirs[]），**多台账 → 单会话**（提案 §3 方案 A）——
//   所有账的触发词都投给同一个常驻会话，靠触发词里的 workspace_root 区分查哪本账。
//
// 硬约束（需求单 §4，违反任何一条即验收不过）：
//   ① 不改 server 源码；② 只投触发词、不解析内容转述；③ 不重启宿主；
//   ④ 忙不投（宁延勿抢）；⑤ 句柄全探形；⑥ 面板回归零影响（本包无 client 半区、无工具、无 prompt）。
//
// 依赖注入用「探形 + 软依赖」，同面板插件的既有姿势：硬 inject 会在无该服务的组合里
// 让 apply 永不执行；这里靠 ctx.get 探测，运行期缺失只记诊断，不是加载失败。
import fs from "node:fs";
import path from "node:path";
import { resolveConfig, renderTrigger } from "./config.js";
import { runTick } from "./tick.js";
import { loadState, saveState } from "./state.js";
import { probeSessionHandle, selfTestPromptEntry } from "./bridge.js";

export const name = "wenliang9527-agent-bus-bridge";

/** 空 inject 是**有意的**：以 ctx.get 软依赖探测，见文件头。 */
export const inject = [];

/**
 * @param {import('@deepseek-ai/cordis').Context} ctx
 * @param {object} [rawConfig]
 */
export function apply(ctx, rawConfig) {
  const resolved = resolveConfig(rawConfig);
  if (!resolved.ok) {
    // 配置错误必须显式失败（plugin-write 规则）：不许静默挂一个不工作的桥。
    const message = `[agent-bus-bridge] 配置无效，未启动：\n  - ${resolved.errors.join("\n  - ")}`;
    ctx.logger?.error?.(message);
    throw new Error(message);
  }
  const config = resolved.config;

  /** 日志同时进宿主 logger 与自管文件（宿主 logger 在某些组合里看不到）。 */
  const log = (line) => {
    ctx.logger?.info?.(line);
    try {
      fs.mkdirSync(config.stateDir, { recursive: true });
      fs.appendFileSync(config.logPath, `${new Date().toISOString()} ${line}\n`, "utf8");
    } catch {
      /* 日志失败不许影响主流程 */
    }
  };

  const loaded = loadState(config.statePath);
  const state = loaded.state;
  if (loaded.reason !== undefined && loaded.reason !== "first-run") {
    log(`[agent-bus-bridge] 状态文件回落到空：${loaded.reason}（路径 ${config.statePath}）`);
  }
  // v1 → v2 自动升级：水位不继承（保守跳过补投），必须留一行诊断让人看得见。
  if (loaded.migrated !== undefined) {
    log(`[agent-bus-bridge] ⚠ 状态升级：${loaded.migrated.note}`);
  }
  // 首跑标记：只在「确实没有状态文件」时为真（损坏/版本不符/升级属异常，按正常轮处理）。
  let firstRun = loaded.reason === "first-run";
  // 挂印阈值下发（t-0044 一般 2）：面板读 state.json 对齐休眠判读阈值——桥调了阈值
  // 而面板还按 6h 算，就会出现「桥已挂印、面板还显示活跃」。config 不变故只在启动时写一次。
  state.idle = { thresholdMs: config.idleThresholdMs };

  // 宿主服务可能在 apply 之后才就位（组合顺序不定），所以每轮现取，不缓存句柄。
  const host = {
    get sessionController() {
      return typeof ctx.get === "function" ? ctx.get("sessionController") : undefined;
    },
  };

  /** 上一轮还没跑完就不叠加新轮（防长轮询下自己踩自己）。 */
  let inFlight = false;
  /** 累计失败轮数：连续失败到阈值就退避，避免刷爆日志。 */
  let consecutiveErrors = 0;
  /**
   * 进程内运行时状态（v1.1 A）：`taskStatus` 是 task_id → 最新终态的内存表。
   * 刻意不落盘——它只是「别白醒」的优化，桥重启后退化成照旧补投，不会更糟。
   */
  const runtime = { taskStatus: {} };

  const tickOnce = async () => {
    if (inFlight) return;
    inFlight = true;
    try {
      const report = await runTick({ config, state, host, runtime, deps: { log }, firstRun });
      saveState(config.statePath, state);
      firstRun = false;
      consecutiveErrors = 0;
      const interesting =
        report.delivered.length > 0 ||
        report.failures.length > 0 ||
        (report.dropped?.length ?? 0) > 0 ||
        report.filter.hit > 0 ||
        report.unresolved.length > 0 ||
        report.reset ||
        report.missing ||
        (report.deferred?.some((d) => d.reason === "no-route") ?? false) ||
        ((report.idle?.retired?.length ?? 0) > 0) ||
        (report.kimi !== null && report.kimi !== undefined &&
          (report.kimi.delivered.length > 0 || report.kimi.failures.length > 0)) ||
        (report.zcode !== null && report.zcode !== undefined &&
          (report.zcode.delivered.length > 0 || report.zcode.failures.length > 0));
      if (interesting) log(`[agent-bus-bridge] tick ${JSON.stringify(report)}`);
    } catch (error) {
      consecutiveErrors += 1;
      const detail = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
      log(`[agent-bus-bridge] tick 异常（第 ${consecutiveErrors} 次）：${detail}`);
    } finally {
      inFlight = false;
    }
  };

  const probeHost = host.sessionController;
  if (probeHost === undefined) {
    log(
      "[agent-bus-bridge] 宿主暂无 sessionController（该服务未加载或尚未就位）——桥无法叫醒会话，" +
        "仍会按间隔轮询并留诊断；每轮会重新探测，服务就位后自动恢复。",
    );
  } else {    // 真机句柄探针（零副作用）：Q2/Q3 的证据就是这一行日志。
    void (async () => {
      const probe = await probeSessionHandle(host, config.sessionId);
      if (probe.ok) {
        log(
          `[agent-bus-bridge] 句柄探针 OK：status=${probe.status} busy=${probe.busy} ` +
            `inbox待处理=${probe.pending} prompt入口=${probe.promptEntry} ${probe.keys}`,
        );
      } else {
        log(`[agent-bus-bridge] 句柄探针失败：${probe.code} — ${probe.detail}`);
      }
      if (config.selfTestOnMount) {
        // 常驻会话零风险的自证：一次性会话上走完整 prompt 入口，验完即 cancel。
        const self = await selfTestPromptEntry(host, {
          log,
          waitTurnMs: config.selfTestWaitTurnMs,
          text: renderTrigger(config.triggerTemplate, {
            seq: 0,
            taskId: "t-SELFTEST",
            workspace: config.ledgers[0]?.name,
            workspaceRoot: config.ledgers[0]?.workspaceRoot,
          }),
        });
        if (!self.ok) {
          log(`[agent-bus-bridge] ⚠ 投递自检未过：${self.code} — ${self.detail}（真机投递大概率也会失败，先查这个）`);
        }
      }
    })();
  }

  const dispose = ctx.effect(() => {
    const timer = setInterval(() => {
      void tickOnce();
    }, config.intervalMs);
    if (typeof timer?.unref === "function") timer.unref(); // 别拖住宿主退出
    // 挂载即跑一轮：冷启动时先把已积压的事件捞出来。
    void tickOnce();
    log(
      `[agent-bus-bridge] 桥已挂载：账=${config.ledgers.map((l) => `${l.name}(${l.busDir})`).join(" + ")} ` +
        `agentId=${config.agentId} session=${config.sessionId} interval=${config.intervalMs}ms dryRun=${config.dryRun}`,
    );
    // v0.5 路由：启动时明确告诉运维「投递目标由谁决定」，否则出问题第一反应会去查 config。
    log(
      config.routeMode === "on-duty"
        ? `[agent-bus-bridge] 投递路由=on-duty（当值表 ${config.onDutyPath}；空表/不可用则回落 config.sessionId）`
        : `[agent-bus-bridge] 投递路由=config（routeMode=config，当值表未启用）`,
    );
    // v0.9 kimi 通道：启用时明示投递对象与凭据口径（token 只读、零日志）。
    if (config.kimiEnabled) {
      log(
        `[agent-bus-bridge] kimi 通道=on（to=${config.kimiAgentId}，home=${config.kimiHome ?? "~/.kimi-code"}）` +
          `——命中即直投 kimi server POST /api/v1/sessions/{sid}/prompts（推启动）；服务不在→回落 kimi 侧 hook 环`,
      );
    }
    // v1.0 zcode 通道（Z2）：启用时明示投递对象与 CLI 入口（spawn，宽限窗裁决）。
    if (config.zcodeEnabled) {
      log(
        `[agent-bus-bridge] zcode 通道=on（to=${config.zcodeAgentId}，cli=${config.zcodeCliPath}）` +
          `——命中即 spawn node <cli> --resume <sid> --prompt <触发词> --mode yolo --json（推启动）；` +
          `CLI 失败按 A4 分诊：瞬时留队、硬失败出队留痕（zcode 侧 hook 环兜底）`,
      );
    }
    return () => clearInterval(timer);
  }, "agent-bus-bridge: poll");

  return dispose;
}

export default { name, inject, apply };
