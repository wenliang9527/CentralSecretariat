// store/config.ts — config.json 域：严格校验读取／兼容薄壳／读改写保存
//
// 迁自 store.ts 同段（2026-12-04，t-0443 块1；立项-外审批大文件拆分四件 §二 config 域）。
// **逐字搬迁，零逻辑变更**：行文、注释、报错文案、判据一律原样。
// 出口面经 store.ts 原样 re-export，`from "../store.js"` 的现名导入零改动。
//
// 依赖面：只吃 base 叶（DEFAULTS/SCHEMA_VERSION/readJson/writeJsonAtomic）＋node 内建——
// **不 import ../store.js**，故与主体无环（原段本就不引用任何域内符号，实测为证）。
import fs from "node:fs";
import path from "node:path";
import { DEFAULTS, readJson, SCHEMA_VERSION, writeJsonAtomic } from "./base.js";

/** config.json 已知键集（严格校验面，2026-11-25 外审判读-T3Code 六①）：写了但类型非法→按安全向生效＋报警；
 *  缺键＝合法缺省零噪音（现役配置就没有 auto_chain 键）；未知键点名提醒（_flag_notes 惯例登记键豁免）。 */
export const CONFIG_KNOWN_KEYS: ReadonlySet<string> = new Set([
  "schema_version", "port", "strict_session", "resolve_ws_auto", "as_tag_infer", "auto_chain", "bootstrap_enabled",
  "chain_to_sid_timeout_ms", "chain_nudge_timeout_ms", "chain_nudge_interval_ms", "directed_nudge_timeout_ms", "_flag_notes",
  // SX-01（Phase 2 线 A①／方案卷 §五.3／§五.6 回滚面）：
  //   path_guard_mode＝"enforce"（默认，越界即拒）|"warn"（观察期只告警不拒——先观察再切 enforce）；
  //   path_guard_allow＝额外允许根（跨工作区显式 allowlist，方案卷 §五.3「跨工作区需显式 allowlist 配置」）。
  "path_guard_mode", "path_guard_allow",
  // SX-02（Phase 2 线 B③）：/bootstrap 每分钟新铸上限（默认 20；0＝关闭限流回旧态；幂等复用不计额）
  "bootstrap_rate_limit",
  // RLY-01（Phase 2 线 A②／方案卷 §五·RLY-01 回滚面）：durable outbox 总闸。
  // 缺省 true（outbox 在位＝投递不依赖日志尾窗）；false＝全链路不写不读，回尾窗模式（回滚面）。
  "wake_outbox_enabled",
]);

export interface LoadedConfig {
  schema_version: number;
  port: number;
  strict_session?: boolean;
  resolve_ws_auto?: boolean;
  as_tag_infer?: boolean;
  auto_chain?: boolean;
  bootstrap_enabled?: boolean; // 2026-12-04 SECURITY 件：POST /bootstrap 无 Bearer 铸造开口的关闭开关（默认开；false＝端点 404 掩存在性）
  chain_to_sid_timeout_ms?: number;
  chain_nudge_timeout_ms?: number;
  chain_nudge_interval_ms?: number;
  directed_nudge_timeout_ms?: number;
  /** SX-01 路径约束档位：enforce（默认）| warn（观察期只告警不拒——回滚面，方案卷 §五「guard 可配置为 warn 模式观察，再切 enforce」） */
  path_guard_mode?: "enforce" | "warn";
  /** SX-01 跨工作区显式 allowlist（额外允许的根目录；默认空＝只认调用方工作区根） */
  path_guard_allow?: string[];
  /** SX-02：/bootstrap 每分钟新铸上限（默认 20；0＝关闭限流；幂等复用不计额） */
  bootstrap_rate_limit?: number;
  /** RLY-01：durable outbox 总闸（默认 true；false＝回尾窗模式，回滚面） */
  wake_outbox_enabled?: boolean;
  /** 未知键原样保留（saveConfig 读改写 R1 依赖：整写丢字段病） */
  [key: string]: unknown;
}

export interface ConfigLoad {
  cfg: LoadedConfig;
  /** 「写了但非法」/未知键/解析失败的报警。缺键零噪音——否则天天响最后被人关掉（堂议钉死口径） */
  warnings: string[];
  /** 配置不可信赖（解析失败/顶层非对象/port 非法）——doctor 据此拒绝探测（防拿默认端口探到别人家总线报健康） */
  portUntrusted: boolean;
  /** 盘上端口意图值（非法形态也尽力解析供报警文案；解析失败从原文正则抠，抠不到＝null） */
  portOnDisk: number | null;
}

/** 坏配置统一出口（解析失败／顶层非对象）：端口回落默认＋总闸显式按关（默认开，删键会重新静默开）＋报警（带盘上端口意图值——可行动性） */
function brokenConfigLoad(message: string, portOnDisk: number | null): ConfigLoad {
  const intent = portOnDisk !== null ? `（盘上端口意图值 ${portOnDisk} 未采用）` : "";
  return {
    cfg: { schema_version: SCHEMA_VERSION, port: DEFAULTS.port, auto_chain: false },
    warnings: [`${message}${intent}——按默认端口 ${DEFAULTS.port} 起、总闸按「关」（auto_chain=false）防静默开；修好 config.json 后 bus restart 生效`],
    portUntrusted: true,
    portOnDisk,
  };
}

/** config.json 严格校验读取（六①修法 1：解析失败或开关类型非法→安全向生效＋报警；总线照常起）。
 *  与 T3「拒绝启动」的取舍：它有 launcher 做试探启动与回滚，本项目没有——一坏全瘫更差。 */
export function loadConfigChecked(home: string): ConfigLoad {
  const file = path.join(home, "config.json");
  let text: string;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch {
    // 无配置文件＝合法缺省（端口默认、总闸默认开）——零噪音
    return { cfg: { schema_version: SCHEMA_VERSION, port: DEFAULTS.port }, warnings: [], portUntrusted: false, portOnDisk: null };
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text.replace(/^\uFEFF/, ""));
  } catch (e) {
    const portHint = /"port"\s*:\s*"?(\d+)"?/.exec(text)?.[1];
    return brokenConfigLoad(`config.json 解析失败（${e instanceof Error ? e.message : String(e)}）`, portHint !== undefined ? Number(portHint) : null);
  }
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    // 顶层非对象（null/[]/"串"）＝配置整体未采用——与语法错同路（L1 检单 t-0230 应改 4：null/[] 曾零警告静默放行）
    return brokenConfigLoad(`config.json 顶层不是合法配置对象（${raw === null ? "null" : Array.isArray(raw) ? "数组" : `字符串/数值`}）`, null);
  }
  const warnings: string[] = [];
  const cfg = { schema_version: SCHEMA_VERSION, port: DEFAULTS.port, ...raw } as LoadedConfig; // raw 兜底缺键；未知键原样保留
  let portUntrusted = false;
  let portOnDisk: number | null = null;
  if (cfg.port !== undefined && (typeof cfg.port !== "number" || !Number.isInteger(cfg.port) || cfg.port < 1 || cfg.port > 65535)) {
    // L 案（"18300" 原样放行成字符串）＋L1 检单应改 3（0/-1/65536 类型对但值非法→doctor 照探误导或抛错）
    const n = typeof cfg.port === "number" ? cfg.port : Number(cfg.port);
    portOnDisk = Number.isFinite(n) ? n : null;
    warnings.push(`config.json 的 port 写了但非法（${JSON.stringify(cfg.port)}，须 1–65535 的整数）——按默认端口 ${DEFAULTS.port} 起`);
    portUntrusted = true;
    cfg.port = DEFAULTS.port;
  } else if (typeof cfg.port === "number") {
    portOnDisk = cfg.port;
  }
  // 布尔族统一校验（不只 auto_chain——K 案：strict_session 写字符串 "true" 也静默关，同病同治）
  const boolFlags: { key: "auto_chain" | "strict_session" | "resolve_ws_auto" | "as_tag_infer" | "bootstrap_enabled"; safe: boolean | undefined; label: string }[] = [
    { key: "auto_chain", safe: false, label: "总闸按「关」（默认开，非法必须显式按关防静默开）" },
    { key: "strict_session", safe: undefined, label: "按「关」" },
    { key: "resolve_ws_auto", safe: undefined, label: "按「关」" },
    { key: "as_tag_infer", safe: undefined, label: "按默认「开」" },
    { key: "bootstrap_enabled", safe: undefined, label: "按默认「开」（SECURITY §3 铸造开口开关——非法删键回落开，防误配静默关断新人自铸通道）" },
  ];
  for (const f of boolFlags) {
    const v = cfg[f.key];
    if (v !== undefined && typeof v !== "boolean") {
      warnings.push(`config.json 的 ${f.key} 写了但类型非法（${JSON.stringify(v)}）——${f.label}`);
      if (f.safe === undefined) delete cfg[f.key]; // 删键＝回落默认语义
      else cfg[f.key] = f.safe; // auto_chain 显式按关（默认开，删键会重新静默开）
    }
  }
  for (const key of ["chain_to_sid_timeout_ms", "chain_nudge_timeout_ms", "chain_nudge_interval_ms", "directed_nudge_timeout_ms"] as const) {
    const v = cfg[key];
    if (v !== undefined && (typeof v !== "number" || !Number.isFinite(v) || v <= 0)) {
      warnings.push(`config.json 的 ${key} 写了但非法（${JSON.stringify(v)}）——按默认值`);
    }
  }
  // SX-01 两键校验（同布尔族纪律：写了但非法→按安全向生效＋点名警告，缺键零噪音）
  if (cfg.path_guard_mode !== undefined && cfg.path_guard_mode !== "enforce" && cfg.path_guard_mode !== "warn") {
    warnings.push(`config.json 的 path_guard_mode 写了但非法（${JSON.stringify(cfg.path_guard_mode)}，只认 "enforce"/"warn"）——按安全向「enforce」生效（观察期须显式写 "warn"）`);
    delete cfg.path_guard_mode;
  }
  if (cfg.path_guard_allow !== undefined) {
    const v = cfg.path_guard_allow;
    if (!Array.isArray(v) || v.some((x) => typeof x !== "string" || x.trim() === "")) {
      warnings.push(`config.json 的 path_guard_allow 写了但非法（须为字符串数组）——按空 allowlist 生效`);
      delete cfg.path_guard_allow;
    }
  }
  // RLY-01 outbox 总闸校验（写了但非布尔→按默认 true 生效＋点名警告；不静默关）
  if (cfg.wake_outbox_enabled !== undefined && typeof cfg.wake_outbox_enabled !== "boolean") {
    warnings.push(`config.json 的 wake_outbox_enabled 写了但非法（须布尔；false＝回尾窗模式）——按默认 true（outbox 在位）生效`);
    delete cfg.wake_outbox_enabled;
  }
  // SX-02 限流键校验（写了但非法→安全向按默认 20 生效＋点名警告）
  if (cfg.bootstrap_rate_limit !== undefined && (typeof cfg.bootstrap_rate_limit !== "number" || !Number.isInteger(cfg.bootstrap_rate_limit) || cfg.bootstrap_rate_limit < 0)) {
    warnings.push(`config.json 的 bootstrap_rate_limit 写了但非法（须 ≥0 整数；0＝关闭限流）——按默认 20 生效`);
    delete cfg.bootstrap_rate_limit;
  }
  const unknown = Object.keys(cfg).filter((k) => !CONFIG_KNOWN_KEYS.has(k));
  if (unknown.length > 0) warnings.push(`config.json 有不认识的键：${unknown.join("、")}——是拼写错还是其他版本键？刻意保留请移进 _flag_notes 登记为有意忽略`);
  return { cfg, warnings, portUntrusted, portOnDisk };
}

/** config.json：选定端口持久化（仅在实际变化时重写各 IDE 配置，§8）；strict_session＝点卯制 P2 严格模式开关（提案 §5.2，默认 off）；
 *  resolve_ws_auto（解析层拟案 v2，默认 **false** 待 client_cwd 通路实测）／as_tag_infer（同案，默认 **true**——前置 availableTagsOf 已在位）：
 *  两 flag 语义与 rollback 口径见《总线摩擦消除-解析层拟案-v1.md》§3（config.json 侧以 _flag_notes 键登记）。
 *  读侧一律走 loadConfigChecked（严格校验＋报警面）；本函数是兼容薄壳（sanitize 后的 cfg，未知键保留）。 */
export function loadConfig(home: string): LoadedConfig {
  return loadConfigChecked(home).cfg;
}

export function saveConfig(home: string, port: number, strictSession?: boolean): void {
  // strict_session 未显式给出时保留盘上现值（防「改端口把手工开启的严格开关抹掉」）
  // R1（御史 t-0127，名册缩编并窗批）：**读改写保留未知键**——端口迁移路径（http.ts
  // strangerFallback → saveConfig）曾整写三键，把 resolve_ws_auto/_flag_notes 等手工配置
  // 静默抹掉（与 principals 回写覆盖同构的「整写丢字段」病）。合并基＝盘上现值。
  // 合并基必须读**盘上原文**而非 loadConfig（L1 检单 t-0230 必改 2）：loadConfig 现返回
  // sanitize 后 cfg——语法错时 prev 会缩成三键默认值、类型错时非法值被固化成合法值，R1 破防。
  const file = path.join(home, "config.json");
  const prev = readJson<Record<string, unknown>>(file);
  if (prev === null && fs.existsSync(file)) {
    // 盘上有文件但解析失败：拒绝整写——宁可让端口协商失败也不冲掉用户配置
    throw new Error(`config.json 解析失败——saveConfig 拒绝整写（防冲掉用户配置）；修好 config.json 后重试`);
  }
  const carry = strictSession !== undefined ? strictSession : prev?.strict_session;
  const merged: Record<string, unknown> = { ...(prev ?? {}), schema_version: SCHEMA_VERSION, port, ...(carry !== undefined ? { strict_session: carry } : {}) };
  writeJsonAtomic(file, merged);
}
