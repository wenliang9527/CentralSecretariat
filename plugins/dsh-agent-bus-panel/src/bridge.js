// bridge.js — 面板读「总线桥」状态（M4 / t-0022）
//
// 需求单：docs/面板桥心跳-需求单-v1.md
// 一句话：把「桥活着」变成肉眼可验，不用再翻 bridge.log。
//
// 数据源（全部只读，零新依赖）：
//   <dshHome>/agent-bus-bridge/state.json   桥的周期落盘（每 tick 刷新）
//   profiles/<profile>/cordis.patch.yml      桥的 insert 块（sessionId / intervalMs）
//   台账 events.jsonl 尾 seq                 面板既有数据（算桥是否落后）
//
// 铁律（需求单 §3）：
//   1. **桥零改动**：本模块只读桥的文件，一个字节都不写；
//   2. **面板只读纪律**：不引入任何写路径；
//   3. **文件缺失容错**：桥没装/停用/state.json 损坏 → 优雅降级，绝不抛；
//   4. **字段版本容错**：旧版桥无 injected/pending 字段 → 显示「—」，不得崩。
//
// 为什么把「读」与「算」分开：读要碰文件系统，算要能纯函数单测。
// deriveBridgeView 不碰 IO，测试可以喂任意合成 state。
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/** 桥状态目录默认值（与桥 config.js 的 defaultDshHome 同口径：$DSH_HOME 优先）。 */
export const BRIDGE_DIR_NAME = "agent-bus-bridge";
export const BRIDGE_STATE_FILE = "state.json";

/** 心跳阈值（需求单 §2.1）：<90s 绿 / <10min 黄 / 更久红。 */
export const HEARTBEAT_GREEN_MS = 90 * 1000;
export const HEARTBEAT_AMBER_MS = 10 * 60 * 1000;
/** 水位落后阈值（需求单 §2.2）：差值 >5 标黄「桥落后」。 */
export const WATERMARK_LAG_THRESHOLD = 5;
/** 「最近投递」显示条数上限（需求单 §2.3）。 */
export const RECENT_LIMIT = 5;

/**
 * 桥的 home（DSH_HOME）默认位置。
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {string}
 */
export function defaultDshHome(env = process.env) {
  const fromEnv = typeof env.DSH_HOME === "string" ? env.DSH_HOME.trim() : "";
  return fromEnv !== "" ? fromEnv : path.join(os.homedir(), ".dsh");
}

/**
 * 桥 state.json 的默认路径。
 * @param {string} [dshHome]
 * @returns {string}
 */
export function defaultBridgeStatePath(dshHome = defaultDshHome()) {
  return path.join(dshHome, BRIDGE_DIR_NAME, BRIDGE_STATE_FILE);
}

/**
 * 读桥的 state.json。**任何异常都返回 undefined，绝不抛**（文件不存在是常态）。
 *
 * 【BOM 坑，桥侧也踩过】PowerShell 5.1 的 `-Encoding UTF8` 会写 BOM，
 * `JSON.parse` 直接抛 → 面板会把它当「没有桥」。这里剥掉再解析，
 * 让「文件存在但带 BOM」仍能显示真数据。
 *
 * @param {string} file
 * @returns {object|undefined}
 */
export function readBridgeState(file) {
  let text;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch {
    return undefined;
  }
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  try {
    const parsed = JSON.parse(text);
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return undefined;
    return parsed;
  } catch {
    return undefined;
  }
}

/**
 * 从 profile 的 cordis.patch.yml 里抠出桥那段 insert 的配置摘要。
 *
 * 为什么不用 YAML 解析器：面板是零新依赖插件，而为读两个标量引入 yaml 包不划算；
 * 桥的 insert 块形状固定（id/name/config 三行结构），正则足够且**读不到就返回空对象**，
 * 不会因为宿主 YAML 格式小改就崩。
 *
 * @param {string} file
 * @returns {{sessionId?:string, intervalMs?:number}} 读不到就是 {}
 */
export function readBridgeConfig(file) {
  let text;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch {
    return {};
  }
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);

  // 从 `id: <panel>-agent-bus-bridge` 起，截到下一个同级 id: 或文件末
  const anchor = text.indexOf("agent-bus-bridge");
  if (anchor < 0) return {};
  const rest = text.slice(anchor);
  const nextId = rest.indexOf("\n  - id:");
  const block = nextId > 0 ? rest.slice(0, nextId) : rest;

  const out = {};
  const sid = /sessionId:\s*['"]?([^'"\s]+)['"]?/.exec(block);
  if (sid !== null) out.sessionId = sid[1];
  const iv = /intervalMs:\s*(\d+)/.exec(block);
  if (iv !== null) out.intervalMs = Number(iv[1]);
  // v0.4：busDirs 数组（数一下有几本账）。只数「- 」开头的列表项，读不到就不给该字段。
  const busDirsBlock = /busDirs:\s*\n((?:\s*-\s*[^\n]*\n?)+)/.exec(block);
  if (busDirsBlock !== null) {
    const items = busDirsBlock[1]
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line.startsWith("- "));
    if (items.length > 0) out.busDirs = items;
  }
  return out;
}

/**
 * 会话 id 的短形式：保留 `session-` + 前 8 位，其余省略。
 * @param {string} [sessionId]
 * @returns {string} 无则 "—"
 */
export function shortSessionId(sessionId) {
  if (typeof sessionId !== "string" || sessionId === "") return "—";
  const m = /^session-([0-9a-f-]+)$/i.exec(sessionId);
  if (m === null) return sessionId.length > 12 ? sessionId.slice(0, 12) + "…" : sessionId;
  return `session-${m[1].slice(0, 8)}`;
}

/**
 * 心跳档位。`updated_at` 是桥每 tick 刷新的落盘时间。
 *
 * @param {string|undefined|null} updatedAt ISO 时间串
 * @param {number} nowMs
 * @returns {{tone:'green'|'amber'|'red'|'unknown', age_ms:number|null, label:string}}
 */
export function heartbeatOf(updatedAt, nowMs) {
  if (typeof updatedAt !== "string" || updatedAt === "") {
    return { tone: "unknown", age_ms: null, label: "无心跳记录" };
  }
  const t = Date.parse(updatedAt);
  if (!Number.isFinite(t)) return { tone: "unknown", age_ms: null, label: "心跳时间无法解析" };
  const age = nowMs - t;
  // 未来时间（时钟漂移）按「刚跳过」处理，不因几秒偏差报红
  const ageSafe = age < 0 ? 0 : age;
  if (ageSafe < HEARTBEAT_GREEN_MS) return { tone: "green", age_ms: ageSafe, label: "桥在跳" };
  if (ageSafe < HEARTBEAT_AMBER_MS) return { tone: "amber", age_ms: ageSafe, label: "心跳变慢" };
  return { tone: "red", age_ms: ageSafe, label: "已停止" };
}

/**
 * 从桥 state.json 里取「全局水位」与「按账明细」（v0.4 多账兼容）。
 *
 * 桥 v0.4 把水位改成 `offsets: {<ledgerKey>: {offset, tail, lastSeq}}`（schema_version 2），
 * 旧的单值 `lastSeq` 不再落盘。面板要同时认两种形状：
 *   · v2：取各账 lastSeq 的**最大值**当全局水位（总线 seq 空间全局递增，最大值即最新）；
 *     同时给出每本账的明细，供「桥在盯几本账」展示。
 *   · v1（旧桥）：`lastSeq` 单值，账明细为空。
 * 这样面板在桥升级前后都能显示真话，不会因为换了个字段就报「水位未知」。
 *
 * @param {object|undefined} state
 * @returns {{lastSeq:number|null, ledgers:{key:string, lastSeq:number|null, offset:number|null}[], schema:number|null}}
 */
export function bridgeWatermarkOf(state) {
  const schema = Number.isFinite(state?.schema_version) ? Number(state.schema_version) : null;
  const offsets = state?.offsets;
  if (offsets !== null && typeof offsets === "object" && !Array.isArray(offsets)) {
    const ledgers = [];
    for (const [key, row] of Object.entries(offsets)) {
      if (row === null || typeof row !== "object") continue;
      ledgers.push({
        key,
        lastSeq: Number.isFinite(row.lastSeq) ? Number(row.lastSeq) : null,
        offset: Number.isFinite(row.offset) ? Number(row.offset) : null,
      });
    }
    const seqs = ledgers.map((l) => l.lastSeq).filter((n) => n !== null);
    return { lastSeq: seqs.length > 0 ? Math.max(...seqs) : null, ledgers, schema };
  }
  return {
    lastSeq: Number.isFinite(state?.lastSeq) ? Number(state.lastSeq) : null,
    ledgers: [],
    schema,
  };
}

/**
 * 派生桥区块的完整视图（**纯函数，不碰 IO**）。
 *
 * @param {object} params
 * @param {object|undefined} params.state 桥 state.json 的内容（读不到就是 undefined）
 * @param {number|null} params.ledgerSeq 台账最新 seq（面板既有数据；null = 未知）
 * @param {{sessionId?:string, intervalMs?:number, busDirs?:string[]}} [params.config] 桥配置摘要
 * @param {number} params.nowMs
 * @returns {object}
 */
export function deriveBridgeView({ state, ledgerSeq, config, nowMs }) {
  const cfg = config ?? {};
  const cfgSummary = {
    interval_ms: typeof cfg.intervalMs === "number" ? cfg.intervalMs : null,
    session_id: shortSessionId(cfg.sessionId),
    ledger_count: Array.isArray(cfg.busDirs) ? cfg.busDirs.length : null,
  };

  // ── 桥未运行 / state 缺失 ──────────────────────────────────────────────
  if (state === undefined || state === null) {
    return {
      present: false,
      status_text: "桥未运行",
      heartbeat: { tone: "unknown", age_ms: null, label: "无状态文件" },
      watermark: { bridge_seq: null, ledger_seq: ledgerSeq ?? null, lag: null, lagging: false },
      recent: [],
      pending: { count: 0, task_ids: [] },
      config: cfgSummary,
      ledgers: [],
      schema_version: null,
      warnings: [],
    };
  }

  const warnings = [];

  // ── 心跳 ──────────────────────────────────────────────────────────────
  const heartbeat = heartbeatOf(state.updated_at, nowMs);

  // ── 水位（v1/v2 双形状兼容）────────────────────────────────────────────
  const wm = bridgeWatermarkOf(state);
  const bridgeSeq = wm.lastSeq;
  const ledger = Number.isFinite(ledgerSeq) ? Number(ledgerSeq) : null;
  let lag = null;
  if (bridgeSeq !== null && ledger !== null) lag = ledger - bridgeSeq;
  const lagging = lag !== null && lag > WATERMARK_LAG_THRESHOLD;
  if (lagging) warnings.push(`桥落后台账 ${lag} 条`);

  // ── 最近投递（尾部最多 5 条，最新在前）────────────────────────────────
  const injectedRaw = Array.isArray(state.injected) ? state.injected : [];
  if (!Array.isArray(state.injected)) warnings.push("状态无 injected 字段（旧版桥）");
  const recent = injectedRaw
    .filter((r) => r !== null && typeof r === "object" && typeof r.taskId === "string")
    .slice(-RECENT_LIMIT)
    .reverse()
    .map((r) => ({
      task_id: r.taskId,
      seq: Number.isFinite(r.seq) ? Number(r.seq) : null,
      at: typeof r.at === "string" ? r.at : null,
    }));

  // ── 待补投 ────────────────────────────────────────────────────────────
  const pendingRaw = Array.isArray(state.pending) ? state.pending : [];
  if (!Array.isArray(state.pending)) warnings.push("状态无 pending 字段（旧版桥）");
  const pendingTaskIds = pendingRaw
    .filter((r) => r !== null && typeof r === "object" && typeof r.taskId === "string")
    .map((r) => r.taskId);

  return {
    present: true,
    status_text: heartbeat.tone === "red" ? "桥已停止" : heartbeat.label,
    heartbeat,
    watermark: { bridge_seq: bridgeSeq, ledger_seq: ledger, lag, lagging },
    recent,
    pending: { count: pendingRaw.length, task_ids: pendingTaskIds },
    config: cfgSummary,
    /** v0.4：桥在盯的账明细（旧桥无 offsets → 空数组） */
    ledgers: wm.ledgers,
    schema_version: wm.schema,
    warnings,
  };
}

/**
 * 在 <dshHome>/profiles/ 各 profile 的 cordis.patch.yml 里找到含桥 insert 块的那一份。
 *
 * 为什么扫而不是写死 profile 名：用户可能在 desktop / web / 自定义 profile 里挂桥，
 * 写死会读错文件。多份都含时取**第一份**（按目录名排序，结果稳定可复现）。
 *
 * @param {string} [dshHome]
 * @returns {string|undefined}
 */
export function findBridgePatchFile(dshHome = defaultDshHome()) {
  const profilesDir = path.join(dshHome, "profiles");
  let names;
  try {
    names = fs.readdirSync(profilesDir).sort();
  } catch {
    return undefined;
  }
  for (const name of names) {
    const file = path.join(profilesDir, name, "cordis.patch.yml");
    let text;
    try {
      text = fs.readFileSync(file, "utf8");
    } catch {
      continue;
    }
    if (text.includes("agent-bus-bridge")) return file;
  }
  return undefined;
}

/**
 * 一步到位：读盘 + 派生（Host 路由直接调它）。
 *
 * @param {object} params
 * @param {string} params.stateFile
 * @param {string} [params.patchFile]
 * @param {number|null} params.ledgerSeq
 * @param {number} params.nowMs
 * @returns {object}
 */
export function loadBridgeView({ stateFile, patchFile, ledgerSeq, nowMs }) {
  const state = readBridgeState(stateFile);
  const config = typeof patchFile === "string" ? readBridgeConfig(patchFile) : {};
  const view = deriveBridgeView({ state, ledgerSeq, config, nowMs });
  return { ...view, state_path: stateFile };
}
