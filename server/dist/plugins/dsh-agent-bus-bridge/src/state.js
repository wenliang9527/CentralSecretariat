// state.js — 桥自己的状态文件（每本账的字节/seq 水位 + 已投记录 + 待补投队列）。
//
// 落盘纪律（DSHBOT STATE.md ②）：独立目录，绝不与面板/宿主其他实例共写。
// 默认 <DSH_HOME>/agent-bus-bridge/state.json。
// 写盘用临时文件 + rename，避免进程被杀时留下半截 JSON（下次启动直接读崩）。
//
// ── v2（M-B 多工作区台账）────────────────────────────────────────────────
// 水位从「全局单值」改为**每本账一条**：`offsets: {<ledgerKey>: {offset, tail, lastSeq}}`。
// 为什么连 lastSeq 也要分账：seq 空间是**每套总线 home 一个**（<home>/seq.json），
// 两个不同 home 的账各自从 1 开始编号；共用一个全局 lastSeq 会让 seq 小的那本账
// 永久被判「陈旧」→ 那本账的单永远叫不醒。分账是唯一正确口径。
//
// v1 → v2 自动升级（提案 §3 定案：**保守跳过，不做迁移脚本**）：
//   旧水位无法确定归属哪本账 → 一律不继承，全部账按「首跑只养水位不补投」处理；
//   `injected` 原样保留（task_id 去重仍然有效，防止历史重投）；
//   `pending` 原样保留（那是没投出去的活，不能丢），账归属由调用方补第一本账。
//   理由同 v0.2.0 的 BOM 坑：**宁可不投历史，不可重投历史**。
import fs from "node:fs";
import path from "node:path";

/** 状态文件协议版本；结构变了就 +1，读到不认识的就当空状态重来（保守但安全）。 */
export const STATE_VERSION = 2;

/** 已投记录保留上限：足够覆盖同任务的重复事件，又不会无限增长。 */
const MAX_INJECTED = 500;
/** 待补投队列上限：宁可丢最老的，也不让状态文件无限膨胀。 */
const MAX_PENDING = 50;

/** 空状态（首次运行，或状态文件损坏时）。 */
export function emptyState() {
  return {
    schema_version: STATE_VERSION,
    /** @type {Record<string, {offset:number, tail:string, lastSeq:number}>} */
    offsets: {},
    injected: [],
    pending: [],
    updated_at: null,
    /** 升级/回落诊断（只在内存里给调用方读，落盘保留最后一次）。 */
    migration: null,
    /**
     * 挂印清扫生效参数下发（t-0044 一般 2）：面板读它对齐休眠判读阈值，
     * 读不到回落默认 6h。纯加字段向后兼容，不升 STATE_VERSION。
     * @type {{thresholdMs:number}|null}
     */
    idle: null,
  };
}

/**
 * 取某本账的水位（不存在就给零值，**不写回**——写入由调用方做，读函数不产生副作用）。
 *
 * @param {object} state
 * @param {string} ledgerKey
 * @returns {{offset:number, tail:string, lastSeq:number}}
 */
export function ledgerOffsetOf(state, ledgerKey) {
  const row = state?.offsets?.[ledgerKey];
  return {
    offset: Number.isFinite(row?.offset) && row.offset >= 0 ? row.offset : 0,
    tail: typeof row?.tail === "string" ? row.tail : "",
    lastSeq: Number.isFinite(row?.lastSeq) && row.lastSeq >= 0 ? row.lastSeq : 0,
  };
}

/**
 * 写回某本账的水位（就地更新）。
 *
 * @param {object} state
 * @param {string} ledgerKey
 * @param {{offset?:number, tail?:string, lastSeq?:number}} patch
 */
export function setLedgerOffset(state, ledgerKey, patch) {
  if (state.offsets === undefined || state.offsets === null || typeof state.offsets !== "object") state.offsets = {};
  const cur = ledgerOffsetOf(state, ledgerKey);
  state.offsets[ledgerKey] = {
    offset: Number.isFinite(patch?.offset) ? /** @type {number} */ (patch.offset) : cur.offset,
    tail: typeof patch?.tail === "string" ? /** @type {string} */ (patch.tail) : cur.tail,
    lastSeq: Number.isFinite(patch?.lastSeq) ? /** @type {number} */ (patch.lastSeq) : cur.lastSeq,
  };
}

/**
 * 读状态。任何异常都回落到空状态并给出 reason（不静默吞掉）。
 *
 * @param {string} statePath
 * @returns {{state:object, reason?:string, migrated?:{from:number, note:string}}}
 */
export function loadState(statePath) {
  let text;
  try {
    text = fs.readFileSync(statePath, "utf8");
  } catch (error) {
    const code = error && typeof error === "object" ? error.code : undefined;
    return { state: emptyState(), reason: code === "ENOENT" ? "first-run" : `read-failed:${String(code ?? error)}` };
  }
  // BOM 会让 JSON.parse 直接抛 → 回落空态 → 水位归零 → 把历史任务全重投一遍。
  // 本插件自己写盘不带 BOM，但人手/外部工具改过就可能带上，这里剥掉再解析。
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { state: emptyState(), reason: "corrupt-json" };
  }
  if (parsed === null || typeof parsed !== "object") {
    return { state: emptyState(), reason: "corrupt-json" };
  }

  const version = Number(parsed.schema_version);
  if (version === 1) return migrateV1(parsed);
  if (version !== STATE_VERSION) return { state: emptyState(), reason: "version-mismatch" };

  const state = emptyState();
  if (parsed.offsets !== null && typeof parsed.offsets === "object" && !Array.isArray(parsed.offsets)) {
    for (const [key, row] of Object.entries(parsed.offsets)) {
      if (row === null || typeof row !== "object") continue;
      setLedgerOffset(state, key, {
        offset: Number(row.offset),
        tail: typeof row.tail === "string" ? row.tail : undefined,
        lastSeq: Number(row.lastSeq),
      });
    }
  }
  state.injected = Array.isArray(parsed.injected) ? parsed.injected.filter(isInjectedRow) : [];
  state.pending = Array.isArray(parsed.pending) ? parsed.pending.filter(isPendingRow).map(normalizePendingRow) : [];
  state.updated_at = typeof parsed.updated_at === "string" ? parsed.updated_at : null;
  state.migration = parsed.migration !== null && typeof parsed.migration === "object" ? parsed.migration : null;
  // idle 下发（t-0044 一般 2）：形状对就透传，不对归 null（面板回落默认 6h）
  const idleRaw = parsed.idle;
  const idleThreshold = Number(idleRaw?.thresholdMs);
  state.idle = Number.isFinite(idleThreshold) && idleThreshold > 0 ? { thresholdMs: idleThreshold } : null;
  return { state };
}

/**
 * v1 → v2：水位不继承（保守跳过），injected/pending 保留。
 *
 * @param {object} parsed v1 状态
 * @returns {{state:object, migrated:{from:number, note:string}}}
 */
function migrateV1(parsed) {
  const state = emptyState();
  state.injected = Array.isArray(parsed.injected) ? parsed.injected.filter(isInjectedRow) : [];
  // pending 的账归属未知：ledgerKey 留空，由调用方按第一本账补齐（旧版只有一本账）。
  state.pending = Array.isArray(parsed.pending) ? parsed.pending.filter(isPendingRow).map(normalizePendingRow) : [];
  state.updated_at = typeof parsed.updated_at === "string" ? parsed.updated_at : null;
  const note =
    `state v1→v2：旧水位 offset=${Number(parsed.offset) || 0} lastSeq=${Number(parsed.lastSeq) || 0} ` +
    `无法确定归属哪本账，按首跑跳过补投处理（宁可不投历史，不可重投历史）；` +
    `injected ${state.injected.length} 条、pending ${state.pending.length} 条已保留`;
  state.migration = { from: 1, at: new Date().toISOString(), note };
  return { state, migrated: { from: 1, note } };
}

function isInjectedRow(row) {
  return row !== null && typeof row === "object" && typeof row.taskId === "string" && Number.isFinite(row.seq);
}

function isPendingRow(row) {
  return (
    row !== null &&
    typeof row === "object" &&
    typeof row.taskId === "string" &&
    typeof row.trigger === "string" &&
    Number.isFinite(row.seq)
  );
}

/** 待补投行补全账归属字段（v1 老行没有这些字段）。 */
function normalizePendingRow(row) {
  return {
    ...row,
    ledgerKey: typeof row.ledgerKey === "string" ? row.ledgerKey : "",
    workspace: typeof row.workspace === "string" ? row.workspace : "",
    workspaceRoot: typeof row.workspaceRoot === "string" ? row.workspaceRoot : "",
  };
}

/**
 * 原子写状态。
 *
 * @param {string} statePath
 * @param {object} state
 */
export function saveState(statePath, state) {
  const dir = path.dirname(statePath);
  fs.mkdirSync(dir, { recursive: true });
  const next = {
    schema_version: STATE_VERSION,
    offsets: state.offsets ?? {},
    injected: state.injected.slice(-MAX_INJECTED),
    pending: state.pending.slice(-MAX_PENDING),
    updated_at: new Date().toISOString(),
    migration: state.migration ?? null,
    idle: state.idle ?? null,
  };
  const tmp = `${statePath}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify(next, null, 0), "utf8");
  fs.renameSync(tmp, statePath);
  return next;
}

/**
 * 记一条「已投」。同一 task_id 只保留最新一条（旧记录没有信息量）。
 *
 * @param {object} state 会被就地修改
 * @param {{taskId:string, seq:number, ledgerKey?:string}} row
 */
export function markInjected(state, { taskId, seq, ledgerKey }) {
  state.injected = state.injected.filter((row) => row.taskId !== taskId);
  state.injected.push({
    taskId,
    seq,
    at: new Date().toISOString(),
    ...(typeof ledgerKey === "string" && ledgerKey !== "" ? { ledgerKey } : {}),
  });
  if (state.injected.length > MAX_INJECTED) state.injected = state.injected.slice(-MAX_INJECTED);
}

/**
 * 把一条候选放进待补投队列（会话忙 / 干跑 / 投递失败时用）。
 *
 * channel（v0.9 kimi 通道）：缺省＝dsh 通道；"kimi"＝kimi 通道（tick 分道投递的依据）。
 *
 * @param {object} state 会被就地修改
 * @param {{taskId:string, seq:number, trigger:string, reason?:string,
 *          ledgerKey?:string, workspace?:string, workspaceRoot?:string, channel?:string,
 *          report?:boolean}} row report=true＝完成回报候选（补投须走单条回报文案，不参与合并）
 */
export function enqueuePending(state, { taskId, seq, trigger, reason, ledgerKey, workspace, workspaceRoot, channel, report }) {
  if (state.pending.some((row) => row.taskId === taskId)) return false;
  state.pending.push({
    taskId,
    seq,
    trigger,
    // 完成回报标记（t-0118 §4 窄尾款收口）：report 候选补投必须走**单条回报文案**（trigger 入队时
    // 已渲染），且不得参与合并模板（合并＝任务版「去看总线」，会吞 K1 收据）——tick.js 补投分道
    // 依赖本字段识别回报行。load 侧 normalizePendingRow 以 ...row 展开原样保留（持久化不丢）。
    ...(report === true ? { report: true } : {}),
    reason: typeof reason === "string" ? reason : "unknown",
    queued_at: new Date().toISOString(),
    ledgerKey: typeof ledgerKey === "string" ? ledgerKey : "",
    workspace: typeof workspace === "string" ? workspace : "",
    workspaceRoot: typeof workspaceRoot === "string" ? workspaceRoot : "",
    ...(typeof channel === "string" && channel !== "" ? { channel } : {}),
  });
  if (state.pending.length > MAX_PENDING) state.pending = state.pending.slice(-MAX_PENDING);
  return true;
}

/**
 * 取待补投队首，并从队列里移除（成功投递后由调用方 markInjected）。
 *
 * @param {object} state 会被就地修改
 * @returns {{taskId:string, seq:number, trigger:string, reason:string}|undefined}
 */
export function takePending(state) {
  return state.pending.shift();
}

/** 已投 task_id 集合（喂给 filter.selectCandidates）。 */
export function injectedTaskIds(state) {
  return new Set(state.injected.map((row) => row.taskId));
}
