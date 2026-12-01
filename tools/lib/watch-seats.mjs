// watch-seats.mjs — 值守圈席位清单加载器（t-0364 外置主体戊案，常政三裁「1 可以／3 批准」）。
//
// 设计书＝御史堂议卷 docs/堂议意见-值守圈编制外置化-御史-20261130.md（三问全答）＋汇同卷 §五。
// 三条纪律（与 busDirs.json 热插拔先例、config.json #21 安全向同源）：
//   ① 盯防面＝常政显式意志——清单只由人手/章程流程写，本模块永不自动扩面；
//   ② 坏配置按安全向降级＋报警——「看不懂的清单不改」：坏 JSON/形状不对/零有效席位 → 保留
//      上一份有效席位集（或内置默认）＋逐条报警，绝不因清单坏而清空投递；
//   ③ ide 白名单只收宿主型席位（kimi/codex/opencode）——池席不入清单仍走池占用语义（堂议
//      问①口径边界，汇同卷 #23 候档）。
//
// 形状：<AGENT_BUS_HOME>/hook-state/watch-seats.json
//   {"seats":[{"ws":"D:/x/y","agent":"kimi-demo","ide":"kimi","timeoutMs":8000}, …]}
//   或裸数组 [ … ]（宽容两种形态，busDirs 同款）。
// 四字段必填 {ws, agent, ide}（timeoutMs 可选，缺省按 kind 默认表）；多余字段忽略。
// 双判据（汇同卷 §五.2）：席位 ws 须台账在场且 workspaces.json 在册——调用方喂两集合（本模块只做
// 纯校验与 diff，不读盘台账，保持纯函数可测）。
import fs from "node:fs";
import path from "node:path";

export const WATCH_SEATS_FILENAME = "watch-seats.json";
export const IDE_WHITELIST = new Set(["kimi", "codex", "opencode"]);
export const DEFAULT_TIMEOUT_MS = new Map([["kimi", 8_000], ["codex", 60_000], ["opencode", 60_000]]);
/** 席数硬上限（汇同卷 §五.2）：防手滑写进千行把值守器拖垮。 */
export const MAX_SEATS = 16;

/**
 * 读清单（纯加载＋校验，IO 仅一次 readFileSync）。
 * @param {string} home 形如 ~/.agent-bus
 * @returns {{present:boolean, ok:boolean, seats:{ws:string,agent:string,ide:string,timeoutMs:number}[],
 *            reasons:string[], skipped:object[]} | {present:false}}
 *   present:false ＝清单不存在（热加载未启用，调用方用内置默认）；
 *   ok:false ＝坏配置（调用方保留上一次有效席位集＋把 reasons 报警）；
 *   ok:true ＝新席位集（可能带 skipped 坏行点名——行级坏不拖累整单）。
 */
export function readWatchSeatsManifest(home) {
  const file = path.join(home, "hook-state", WATCH_SEATS_FILENAME);
  let text;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch (error) {
    const code = error && typeof error === "object" ? error.code : undefined;
    if (code === "ENOENT") return { present: false };
    return { present: true, ok: false, seats: [], reasons: [`read-failed:${String(code ?? error)}`], skipped: [] };
  }
  // BOM 坑照旧（busDirs/route.readOnDuty/state.loadState 三处先例）：人手写文件可能带 BOM。
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { present: true, ok: false, seats: [], reasons: ["corrupt-json"], skipped: [] };
  }
  const rawList = Array.isArray(parsed) ? parsed : (parsed !== null && typeof parsed === "object" && Array.isArray(parsed.seats)) ? parsed.seats : null;
  if (rawList === null) {
    return { present: true, ok: false, seats: [], reasons: ["bad-shape:须为 {\"seats\":[…]} 或裸数组"], skipped: [] };
  }
  return validateSeatList(rawList);
}

/**
 * 校验席位条目数组（纯函数——测试锚与热加载 diff 共用）。
 * 坏行跳行不拖累整单（逐行点名进 skipped）；整单性坏（超上限/零有效）才 ok:false。
 */
export function validateSeatList(rawList) {
  const reasons = [];
  const skipped = [];
  const seats = [];
  const seen = new Set();
  for (const raw of rawList) {
    const label = typeof raw === "object" && raw !== null ? String(raw.agent ?? JSON.stringify(raw).slice(0, 40)) : String(raw).slice(0, 40);
    if (raw === null || typeof raw !== "object") { skipped.push({ row: label, reason: "not-object" }); continue; }
    const ws = typeof raw.ws === "string" ? raw.ws.replace(/\\/g, "/").trim().replace(/\/+$/, "").toLowerCase() : "";
    const agent = typeof raw.agent === "string" ? raw.agent.trim() : "";
    const ide = typeof raw.ide === "string" ? raw.ide.trim() : "";
    if (ws === "" || agent === "" || ide === "") { skipped.push({ row: label, reason: "missing-field:ws/agent/ide 必填" }); continue; }
    if (!IDE_WHITELIST.has(ide)) { skipped.push({ row: label, reason: `ide-not-whitelisted:${ide}（池席不入清单——堂议问①口径）` }); continue; }
    const dupKey = `${agent}@${ws}`;
    if (seen.has(dupKey)) { skipped.push({ row: label, reason: "duplicate:同 agent@ws 重复" }); continue; }
    seen.add(dupKey);
    let timeoutMs = DEFAULT_TIMEOUT_MS.get(ide);
    if (raw.timeoutMs !== undefined) {
      const t = Number(raw.timeoutMs);
      if (!Number.isFinite(t) || t <= 0) { skipped.push({ row: label, reason: `bad-timeoutMs:${String(raw.timeoutMs)}` }); continue; }
      timeoutMs = t;
    }
    seats.push({ ws, agent, ide, timeoutMs });
  }
  if (rawList.length > MAX_SEATS) {
    reasons.push(`too-many:${rawList.length} 条超硬上限 ${MAX_SEATS}`);
    return { present: true, ok: false, seats: [], reasons, skipped };
  }
  if (seats.length === 0) {
    reasons.push("zero-valid:零有效席位");
    return { present: true, ok: false, seats: [], reasons, skipped };
  }
  return { present: true, ok: true, seats, reasons, skipped };
}

/**
 * ws 双判据过滤（汇同卷 §五.2：台账在场 且 workspaces.json 在册）——纯函数。
 * @param {{ws:string,agent:string,ide:string,timeoutMs:number}[]} seats
 * @param {Set<string>} ledgerKeys 台账在场的归一 ws key 集合（调用方读盘喂入）
 * @param {Set<string>} registryKeys workspaces.json 在册的归一 ws key 集合
 * @returns {{kept:…, held:…[]}} held＝挂起席（ws 缺席，不删条目——目录临时迁走不是退出意志）
 */
export function filterByWsPresence(seats, ledgerKeys, registryKeys) {
  const norm = (p) => String(p ?? "").replace(/\\/g, "/").trim().replace(/\/+$/, "").toLowerCase();
  const kept = [];
  const held = [];
  for (const s of seats) {
    const ws = norm(s.ws); // 归一在函数内做（防调用方忘归一——D:/a/b vs d:/a/b 大小写坑，t-0035 课）
    const inRegistry = registryKeys.has(ws);
    const inLedger = ledgerKeys.has(ws);
    if (inRegistry && inLedger) kept.push(s);
    else held.push({ seat: s, missing: !inRegistry ? "not-in-registry" : "no-ledger" });
  }
  return { kept, held };
}

/**
 * 席位集 diff（热加载每轮调——mtime 已变才进本函数，diff 便宜）。
 * @returns {{added:…, removed:…, unchanged:…}} diff 键＝agent@ws
 */
export function diffSeats(prev, next) {
  const key = (s) => `${s.agent}@${s.ws}`;
  const prevK = new Set(prev.map(key));
  const nextK = new Set(next.map(key));
  return {
    added: next.filter((s) => !prevK.has(key(s))),
    removed: prev.filter((s) => !nextK.has(key(s))),
    unchanged: next.filter((s) => prevK.has(key(s))),
  };
}
