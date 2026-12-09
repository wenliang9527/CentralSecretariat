// config.js — 总线桥插件的配置默认值与校验。
//
// 设计纪律（plugin-write §Rules）：任何可能因部署而变的值都必须是可配的 Config 字段，
// 不得硬编码；配置错误必须显式失败，不许静默降级成「不工作但不报错」。
//
// v0.4（M-B 多工作区台账）：
//   · `busDir` 单值 → `busDirs[]` 数组，**单值仍收**（向后兼容，见 collectLedgerSpecs）；
//   · 每本账带自己的 `workspaceRoot` 与显示名，触发词据此写清「查哪本账」；
//   · **多台账 → 单会话**（提案 §3 方案 A）：桥只叫醒一个常驻会话，
//     靠触发词里的 workspace_root 区分查哪本账，不开新 dsh 会话。
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { defaultOnDutyPath } from "./route.js";
import { DEFAULT_IDLE_THRESHOLD_MS } from "./idle.js";

/** 默认值集中一处，README 与 cordis.patch.yml 的注释与这里必须一致。 */
export const DEFAULTS = {
  /** 轮询间隔。30s 是需求单 §2 的默认；下限 5s 防手滑打成 0 空转。 */
  intervalMs: 30_000,
  /** 单轮每本账最多读多少字节，防积压过大时一次性吃满内存。 */
  maxBytesPerCycle: 8 * 1024 * 1024,
  /** 只探形状不投递。首次挂载建议先 true 验通路。 */
  dryRun: false,
  /**
   * 触发词模板（需求单 §3 + v0.4 §3 多账条款）。可用占位符：
   *   {workspace}     账的显示名（工作区目录名）
   *   {workspaceRoot} 账所属工作区绝对路径（正斜杠，直接喂给 bus_status）
   *   {seq} {taskId} {taskTitle}
   * **仍然只带定位信息，不搬任务正文**（硬约束 §4.2）——taskTitle＝task.created 单标题
   * （t-0482 批常政裁：一行标题帮席位判断值不值得立刻查，不点名 to 不搬 intent，零路由风险）。
   */
  triggerTemplate:
    "[总线桥][{workspace}] 台账有新事件（seq={seq}，task_id={taskId}「{taskTitle}」）。请调用 bus_status（workspace_root={workspaceRoot}）查看；若有你可认领的任务，按章程办理；若无，回复一句「无待办」即可，不必展开。",
  /**
   * 合并触发词模板（v1.1 条款 B）：同一本账、同一 tick 的待补投 N≥2 条时用它合成一条。
   * 只报 N / seq 范围 / task_id 列表，**不搬 payload 内容**（§4.2）。
   * 不同账的待补投**不合并**——一条触发词只能指向一本账。
   */
  mergedTriggerTemplate:
    "[总线桥][{workspace}] 台账有 {n} 条新事件（seq={seqFrom}..{seqTo}，task_id={taskIds}）。请调用 bus_status（workspace_root={workspaceRoot}）查看；若有你可认领的任务，按章程办理；若无，回复一句「无待办」即可，不必展开。",
  /** 一次 tick 里最多投递几条，防一批积压事件把会话灌满。 */
  maxInjectPerCycle: 1,
  /**
   * 首次运行（没有状态文件）只养水位、不补投历史。
   * 理由：装桥那一刻台账里躺着的都是历史任务（多半早完成），全投一遍等于给会话灌噪音。
   */
  skipBacklogOnFirstRun: true,
  /** 投递走宿主 prompt 入口的投递模式：queue=排到下一轮（默认），steer=插到当前步之后。 */
  promptMode: "queue",
  /**
   * 挂载时在**一次性探针会话**上验一遍投递形状与唤醒（真机自证），验完立刻 cancel。
   * 默认开：0.1.0 的教训正是「单测全绿、真机当轮失败」，这一步只有真机做得出来。
   */
  selfTestOnMount: true,
  /** 自检等 turn/start 的上限（毫秒）；0 = 只验消息形状，不等开轮。 */
  selfTestWaitTurnMs: 8000,
  /**
   * 投递路由来源（v0.5，提案 §3.1）：
   *   `on-duty`＝先读当值表（无条目时回落 config）；`config`＝只用 config.sessionId（旧行为）。
   * 默认 `on-duty`：装了当值表就按它走；表为空时行为与旧版完全一致（回落 config）。
   */
  routeMode: "on-duty",
  /**
   * 桥侧自动挂印（上朝制 P-b，提案 §2.2）：tick 顺手判失位当值条目并移 superseded。
   * 双判据＝死会话探活 + bridge_seen_at 心跳；判据矩阵见 src/idle.js 文件头。
   */
  idleSweep: true,
  /** 心跳超阈值（默认 6h，提案 §2.2 定案初值；下限 1 分钟防手滑把桥变成每轮屠刀）。 */
  idleThresholdMs: DEFAULT_IDLE_THRESHOLD_MS,
  /**
   * kimi 通道（v0.9 推启动，《总线唤醒-kimi推启动-需求单-v1》）：payload.to 命中 kimiAgentId
   * 的候选改投 kimi desktop 内嵌 server（POST /api/v1/sessions/{sid}/prompts）。
   * 默认关（false）——未配置的部署零行为变化。
   * 【L1 t-0073 建议②】启用后 `maxInjectPerCycle` 语义＝**每通道**投递数：dsh＋kimi 双通道
   * 同开时一 tick 总投递上限＝2 × maxInjectPerCycle，别按「全局硬上限」理解。
   */
  kimiEnabled: false,
  /**
   * kimi 通道的委派对象：bus.ts 解析后的 **agent_id**（非封号；查 duty/池条目的 agent_id，
   * 或台账 task.created 行 payload.to 的实际值）。默认 "kimi-demo"。
   */
  kimiAgentId: "kimi-demo",
  /** kimi home：instances 判活与 server.token 都在它下面。默认 ~/.kimi-code。 */
  kimiHome: undefined,
  /**
   * zcode 通道（v1.0 / Z2 推启动，《总线唤醒-zcode推启动-需求单-v1》常政 2026-11-18 御批）：
   * payload.to 命中 zcodeAgentId 的候选 spawn zcode CLI（--resume/--prompt/--mode yolo/--json）
   * 推启动。默认关（false）——未配置的部署零行为变化。
   * 预算/分诊语义与 kimiEnabled 相同：每通道投递数、独立失败分诊（见 tick.js）。
   */
  zcodeEnabled: false,
  /** zcode 通道的委派对象：台账 task.created 行 payload.to 的实际 agent_id。默认 "zc-demo"。 */
  zcodeAgentId: "zc-demo",
  /**
   * zcode CLI 绝对路径（§4 勘定：桌面版无 PATH shim，ZCode.exe 直参不解析参数；
   * 真入口＝桌面自带 node 脚本，本机为 <Zcode 安装目录>/resources/glm/zcode.cjs）。
   * **机器相关路径不硬编码**——zcodeEnabled 开启时缺它即配置失败（显式报错，不猜）。
   */
  zcodeCliPath: undefined,
  /** 拉起 CLI 的 node 可执行。默认 "node"（按宿主进程 PATH 解析）；异常环境可配绝对路径。 */
  zcodeNodePath: "node",
  /**
   * spawn zcode CLI 时的额外环境变量（叠加在宿主 env 之上）。
   *
   * **为什么必须给**（参议 t-0086 一手实测 2026-11-18，推翻前手「直接 spawn 即可」）：
   * CLI 带 `--prompt` 时会先定位 Built-in Provider Config，桌面安装下它按 entrypoint
   * 上溯五级的路径算错（找 D:/config/provider/…，真实文件在 <Zcode 安装目录>/resources/config/…），
   * 于是**一律 exit 1 失败**——而 `--version` 不走这条分支，拿它验活必假绿。
   * 缺任一枚都在 provider 层失败（且报错文本是「ZCode Built-in skipped」这类噪音，
   * 不能当判据）。两枚路径都是机器相关，故走配置不硬编码：
   *   ZCODE_BUILTIN_PROVIDER_CONFIG_FILE  → <Zcode>/resources/config/provider/zcode-builtin.json
   *   ZCODE_PERSONAL_PROVIDER_CONFIG_FILE → <Zdata>/.zcode/v2/provider_config.json
   */
  zcodeEnv: undefined,
  /**
   * spawn 时的 cwd（CLI 按 cwd 解析项目级配置与会话索引）。缺省＝桥自身 cwd，
   * 一般应配成目标工作区，避免 CLI 在桥的工作目录上误建会话。
   */
  zcodeCwd: undefined,
};

/** DSH home：优先 $DSH_HOME，否则 ~/.dsh。状态目录落在这里（多实例隔离，STATE.md ②）。 */
export function defaultDshHome(env = process.env) {
  const fromEnv = typeof env.DSH_HOME === "string" ? env.DSH_HOME.trim() : "";
  return fromEnv !== "" ? fromEnv : path.join(os.homedir(), ".dsh");
}

/** 路径统一成正斜杠：Windows 上 `d:\a\b` 与 `d:/a/b` 是同一个目录，但字符串不相等。 */
export function slashPath(value) {
  return String(value ?? "").replace(/\\/g, "/");
}

/**
 * 账的稳定键：正斜杠 + 小写 + 去尾斜杠。
 *
 * 为什么不用原串：state.json 的 `offsets` 以它为键，Windows 上大小写/分隔符写法一漂移，
 * 同一本账就会变成两本、水位各走各的（= 重投历史）。归一化是这道防线的唯一实现。
 */
export function ledgerKeyOf(busDir) {
  return slashPath(busDir).replace(/\/+$/, "").toLowerCase();
}

/** 工作区显示名 = 目录名（触发词里那对方括号用的就是它）。 */
export function workspaceNameOf(workspaceRoot) {
  const parts = slashPath(workspaceRoot).replace(/\/+$/, "").split("/");
  const last = parts[parts.length - 1];
  return last !== undefined && last !== "" ? last : slashPath(workspaceRoot);
}

/**
 * 收集台账声明（兼容三种写法，全部归一成 spec 列表）。
 *
 *   ① `busDirs: ["D:/a/.agent-bus", { busDir, workspaceRoot, name }]`  ← v0.4 主形态
 *   ② `busDirs: "D:/a/.agent-bus"`                                     ← 单值也收
 *   ③ `busDir: "..."` / `workspaceRoot: "..."`                          ← v0.3 旧写法
 *
 * @param {object} cfg
 * @param {(v:unknown)=>string|undefined} str
 * @returns {{busDir?:string, workspaceRoot?:string, name?:string}[]}
 */
function collectLedgerSpecs(cfg, str) {
  /** @type {unknown[]} */
  let raw = [];
  if (Array.isArray(cfg.busDirs)) raw = cfg.busDirs.slice();
  else if (cfg.busDirs !== undefined && cfg.busDirs !== null) raw = [cfg.busDirs];
  else if (str(cfg.busDir) !== undefined) raw = [str(cfg.busDir)];
  else if (str(cfg.workspaceRoot) !== undefined) raw = [{ workspaceRoot: str(cfg.workspaceRoot) }];

  const specs = [];
  for (const item of raw) {
    if (typeof item === "string") {
      const busDir = str(item);
      if (busDir !== undefined) specs.push({ busDir });
      continue;
    }
    if (item !== null && typeof item === "object") {
      const rec = /** @type {Record<string, unknown>} */ (item);
      const busDir = str(rec.busDir);
      const workspaceRoot = str(rec.workspaceRoot);
      if (busDir === undefined && workspaceRoot === undefined) continue; // 空条目跳过，不臆造路径
      specs.push({ busDir, workspaceRoot, name: str(rec.name) });
    }
  }
  return specs;
}

/**
 * 规格列表 → 账列表（busDir↔workspaceRoot 互补、正斜杠、按 key 去重、显示名补全）。
 * resolveConfig 与热插拔清单（readLedgerManifest）共用同一套归一化——两处口径漂移 =
 * 「静态配置的账」与「清单热插的账」键名/名字不一致，路由与水位全乱。
 *
 * @param {{busDir?:string, workspaceRoot?:string, name?:string}[]} specs
 * @returns {{key:string, busDir:string, workspaceRoot:string, name:string}[]}
 */
function normalizeLedgers(specs) {
  /** @type {{key:string, busDir:string, workspaceRoot:string, name:string}[]} */
  const ledgers = [];
  const seenKeys = new Set();
  for (const spec of specs) {
    const busDir = spec.busDir ?? path.join(/** @type {string} */ (spec.workspaceRoot), ".agent-bus");
    const workspaceRoot = spec.workspaceRoot ?? path.dirname(busDir);
    const key = ledgerKeyOf(busDir);
    if (seenKeys.has(key)) continue; // 同一本账写两遍＝重复轮询，去重
    seenKeys.add(key);
    ledgers.push({
      key,
      busDir,
      // 触发词里的 workspace_root 要直接喂给 bus_status，而 AGENTS.md 明确要求**正斜杠**；
      // Windows 的 path 系列返回反斜杠，这里统一成 /，省得会话自己再转一次。
      workspaceRoot: slashPath(workspaceRoot),
      name: spec.name ?? workspaceNameOf(workspaceRoot),
    });
  }
  return ledgers;
}

/**
 * 校验并补全配置。
 *
 * @param {object|undefined} raw cordis 传入的 config
 * @param {{env?:NodeJS.ProcessEnv}} [opts]
 * @returns {{ok:true, config:object} | {ok:false, errors:string[]}}
 */
export function resolveConfig(raw, opts = {}) {
  const env = opts.env ?? process.env;
  const cfg = raw !== null && typeof raw === "object" ? raw : {};
  /** @type {string[]} */
  const errors = [];

  const str = (value) => (typeof value === "string" && value.trim() !== "" ? value.trim() : undefined);
  /** 只收 string→string 的映射（zcodeEnv 用）；非法形状整体丢弃，宁可少传不多传。 */
  const strMap = (value) => {
    if (value === null || typeof value !== "object" || Array.isArray(value)) return undefined;
    /** @type {Record<string,string>} */
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if (typeof k === "string" && k.trim() !== "" && typeof v === "string" && v.trim() !== "") out[k.trim()] = v.trim();
    }
    return Object.keys(out).length > 0 ? out : undefined;
  };
  const int = (value, fallback, min, max) => {
    if (value === undefined || value === null) return fallback;
    const n = Number(value);
    if (!Number.isFinite(n)) return fallback;
    return Math.min(Math.max(Math.round(n), min), max);
  };

  // ── 台账清单 ───────────────────────────────────────────────────────────
  const specs = collectLedgerSpecs(cfg, str);
  const ledgers = normalizeLedgers(specs);
  if (ledgers.length === 0) {
    errors.push(
      "缺少台账声明：需要 busDirs（数组，可含多本账）或 workspaceRoot（绝对路径）或 busDir（直接指定 .agent-bus 目录）。" +
        "桥不知道轮询哪个台账就不工作，故不设默认值。",
    );
  }

  const agentId = str(cfg.agentId);
  if (agentId === undefined) {
    errors.push("缺少 agentId（本机 dsh 在总线名册里的 id，例如 dsh-demo）。");
  }

  const sessionId = str(cfg.sessionId);
  if (sessionId === undefined) {
    errors.push(
      "缺少 sessionId（要叫醒的常驻会话 id）。可用 $env:DSH_SESSION_ID 查当前会话，" +
        "或用总线面板/DSH 侧栏里的会话 id 填。",
    );
  }

  const dshHome = str(cfg.dshHome) ?? defaultDshHome(env);
  const stateDir = str(cfg.stateDir) ?? path.join(dshHome, "agent-bus-bridge");

  // v1.0 Z2：zcode 通道开而缺 CLI 路径＝配置错误（显式失败，不静默不投——
  // 「投错会话比不投更坏」的同族纪律：spawn 一个错路径每次都失败还留队，不如启动时就说清）。
  if (cfg.zcodeEnabled === true && str(cfg.zcodeCliPath) === undefined) {
    errors.push(
      "zcodeEnabled=true 但缺 zcodeCliPath（§4 勘定：桌面版无 PATH shim，CLI 入口是桌面自带 node 脚本，" +
        "本机为 <Zcode 安装目录>/resources/glm/zcode.cjs——机器相关路径必须显式配置，不硬编码）。",
    );
  }

  // v1.0 Z2：开通道而缺 provider 两枚 env 也是配置错误。
  // 这不是「建议配」，是**必败**配置：CLI 带 --prompt 时先定位 Built-in Provider Config，
  // 桌面安装下按 entrypoint 上溯算错层级，缺 env 一律 exit 1（首行还是「skipped (not-due)」这类
  // 噪音，看不出真因）。--version 能通只是因为它不走这条分支——**假绿**。
  // 与其开通道后每 30s 静默失败一条、还留个看不懂的 exit 1，不如启动时直接拒绝。
  if (cfg.zcodeEnabled === true) {
    const envPair = strMap(cfg.zcodeEnv);
    const missing = ["ZCODE_BUILTIN_PROVIDER_CONFIG_FILE", "ZCODE_PERSONAL_PROVIDER_CONFIG_FILE"].filter(
      (k) => envPair === undefined || typeof envPair[k] !== "string",
    );
    if (missing.length > 0) {
      errors.push(
        `zcodeEnabled=true 但 zcodeEnv 缺 ${missing.join(" 与 ")}。这两枚 provider 配置路径是通道**必配项**` +
          "（缺任一：CLI 带 --prompt 时在定位 Built-in Provider Config 阶段 exit 1 必败；" +
          "而 --version 不走该分支，故用它验活会假绿）。本机取值见 cordis.patch.yml 注释。",
      );
    }
  }

  if (errors.length > 0) return { ok: false, errors };

  const first = ledgers[0];

  return {
    ok: true,
    config: {
      /** v0.4 权威字段：全部要盯的账。 */
      ledgers,
      /** v0.3 兼容字段：第一本账（老代码/老测试/面板摘要仍读它）。 */
      busDir: first.busDir,
      workspaceRoot: first.workspaceRoot,
      agentId,
      sessionId,
      stateDir,
      statePath: path.join(stateDir, "state.json"),
      logPath: path.join(stateDir, "bridge.log"),
      intervalMs: int(cfg.intervalMs, DEFAULTS.intervalMs, 5_000, 3_600_000),
      maxBytesPerCycle: int(cfg.maxBytesPerCycle, DEFAULTS.maxBytesPerCycle, 64 * 1024, 512 * 1024 * 1024),
      maxInjectPerCycle: int(cfg.maxInjectPerCycle, DEFAULTS.maxInjectPerCycle, 1, 10),
      skipBacklogOnFirstRun: cfg.skipBacklogOnFirstRun === false ? false : DEFAULTS.skipBacklogOnFirstRun,
      promptMode: cfg.promptMode === "steer" ? "steer" : "queue",
      selfTestOnMount: cfg.selfTestOnMount === false ? false : DEFAULTS.selfTestOnMount,
      selfTestWaitTurnMs: int(cfg.selfTestWaitTurnMs, DEFAULTS.selfTestWaitTurnMs, 0, 60_000),
      dryRun: cfg.dryRun === true,
      triggerTemplate: str(cfg.triggerTemplate) ?? DEFAULTS.triggerTemplate,
      mergedTriggerTemplate: str(cfg.mergedTriggerTemplate) ?? DEFAULTS.mergedTriggerTemplate,
      // ── v0.5 路由（P1 当值制）──────────────────────────────────────────
      routeMode: cfg.routeMode === "config" ? "config" : "on-duty",
      /** 当值表路径：全局文件，非 per-workspace；可用 onDutyPath 覆盖（测试与多 home 场景）。 */
      onDutyPath: str(cfg.onDutyPath) ?? defaultOnDutyPath(env),
      // ── v0.6 挂印清扫（上朝制 P-b）────────────────────────────────────
      idleSweep: cfg.idleSweep === false ? false : DEFAULTS.idleSweep,
      idleThresholdMs: int(cfg.idleThresholdMs, DEFAULTS.idleThresholdMs, 60_000, 7 * 24 * 3_600_000),
      // ── v0.9 kimi 通道（推启动，需求单《总线唤醒-kimi推启动-需求单-v1》）──
      // 默认关：未配置的部署零行为变化（tick 里整段 kimi pass 被 kimiEnabled 短路）。
      kimiEnabled: cfg.kimiEnabled === true,
      kimiAgentId: str(cfg.kimiAgentId) ?? DEFAULTS.kimiAgentId,
      kimiHome: str(cfg.kimiHome) ?? DEFAULTS.kimiHome,
      // ── v1.0 zcode 通道（Z2 推启动，需求单《总线唤醒-zcode推启动-需求单-v1》）──
      // 默认关；开启时必须给 zcodeCliPath（机器相关路径不硬编码，缺＝显式失败）。
      zcodeEnabled: cfg.zcodeEnabled === true,
      zcodeAgentId: str(cfg.zcodeAgentId) ?? DEFAULTS.zcodeAgentId,
      zcodeCliPath: str(cfg.zcodeCliPath) ?? DEFAULTS.zcodeCliPath,
      zcodeNodePath: str(cfg.zcodeNodePath) ?? DEFAULTS.zcodeNodePath,
      /** 额外 env（provider 配置两枚路径，见 DEFAULTS.zcodeEnv 注释）；只收 string→string。 */
      zcodeEnv: strMap(cfg.zcodeEnv),
      zcodeCwd: str(cfg.zcodeCwd) ?? DEFAULTS.zcodeCwd,
    },
  };
}

/** 热插拔清单文件名（#5 busDirs 热插拔）：位于桥状态目录，与 state.json / bridge.log 同层。 */
export const LEDGER_MANIFEST_FILENAME = "busDirs.json";

/**
 * 读热插拔清单（#5，御批 2026-11-21）：`<stateDir>/busDirs.json`。
 *
 * 设计要点（上朝制 §2.5「盯防面＝常政显式意志」的热加载化，**不做任何自动扩面**）：
 *   · 文件存在且合法 → 盯防面以清单为准（建军 SOP ④「桥 busDirs 加一行」从
 *     「改 cordis.patch.yml＋重启 DSH」降为「写清单，≤1 轮询周期生效」）；
 *   · 文件不存在 → 盯防面＝cordis config（现状行为零变化，存量部署零迁移）；
 *   · 存在但读不了/解析不了/零有效账 → ok:false，调用方**保留现盯防面**＋报警
 *     （「看不懂的清单不改」同编制名单纪律——清单坏了就清空盯防面等于自断投递，
 *     比「不生效」严重得多）。
 *
 * 形状：`{"ledgers":[…]}` 或裸数组 `[…]`；条目与 config.busDirs 同形
 * （字符串 busDir，或 {busDir, workspaceRoot, name}）。归一化与 resolveConfig 同源
 * （normalizeLedgers）：key 正斜杠小写、busDir↔workspaceRoot 互补、按 key 去重。
 *
 * @param {string} stateDir
 * @returns {{present:true, ok:true, ledgers:{key:string,busDir:string,workspaceRoot:string,name:string}[]}
 *           |{present:true, ok:false, reason:string}
 *           |{present:false}}
 */
export function readLedgerManifest(stateDir) {
  const file = path.join(stateDir, LEDGER_MANIFEST_FILENAME);
  let text;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch (error) {
    const code = error && typeof error === "object" ? error.code : undefined;
    if (code === "ENOENT") return { present: false }; // 无清单＝热插拔未启用，盯防面照旧
    return { present: true, ok: false, reason: `read-failed:${String(code ?? error)}` };
  }
  // BOM 坑照旧（route.readOnDuty／state.loadState／loadGlobalSeats 三处先例）：人手/外部工具
  // 写过就可能带 BOM，JSON.parse 直接抛——剥掉再解析。
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { present: true, ok: false, reason: "corrupt-json" };
  }
  const rawList =
    Array.isArray(parsed)
      ? parsed
      : parsed !== null && typeof parsed === "object" && Array.isArray(parsed.ledgers)
        ? parsed.ledgers
        : null;
  if (rawList === null) {
    return { present: true, ok: false, reason: 'not-a-list（需 {"ledgers":[…]} 或裸数组）' };
  }
  const str = (value) => (typeof value === "string" && value.trim() !== "" ? value.trim() : undefined);
  const ledgers = normalizeLedgers(collectLedgerSpecs({ busDirs: rawList }, str));
  if (ledgers.length === 0) {
    return { present: true, ok: false, reason: "zero-valid-ledgers（清单至少要有一条有效账；不盯任何账＝删清单文件而不是写空清单）" };
  }
  return { present: true, ok: true, ledgers };
}

/**
 * 渲染触发词。刻意只带定位信息（seq / task_id / 工作区），桥不搬运任务内容（硬约束 §4.2）。
 *
 * 【替换顺序有讲究】`{workspace}` 是 `{workspaceRoot}` 的前缀，
 * 先换长的再换短的，否则 `{workspaceRoot}` 会被拆成「<名>Root}」——静默产出错误路径。
 *
 * @param {string} template
 * @param {{seq:number, taskId:string, workspace?:string, workspaceRoot?:string}} params
 * @returns {string}
 */
export function renderTrigger(template, { seq, taskId, workspace, workspaceRoot, taskTitle }) {
  return String(template)
    .split("{workspaceRoot}")
    .join(workspaceRoot ?? "")
    .split("{workspace}")
    .join(workspace ?? "")
    .split("{seq}")
    .join(String(seq))
    .split("{taskId}")
    .join(String(taskId))
    .split("{taskTitle}")
    .join(String(taskTitle ?? ""));
}
