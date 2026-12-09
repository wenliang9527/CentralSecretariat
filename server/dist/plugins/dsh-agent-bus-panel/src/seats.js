// seats.js — 席位清单 `~/.agent-bus/seats.json` 的读取与校验（M-A / t-0025）
//
// 提案：docs/席位清单化与新工作区设分堂提案-v1.md §1（御批已准 2026-11-15）
// 一句话：**编制从「章程文本＋静态代码」改为「一份机器可校验的席位清单」**。
//
// 本模块只做两件事，且**分成两层**：
//   ① `validateSeats(doc, roster)` —— **纯函数**，不碰 IO，喂任意合成数据即可单测；
//   ② `loadSeats(home)`            —— 读盘 + 调 ①，任何异常都降级不抛。
//
// ── 铁律：清单不可用 → 「编制未知」，**绝不回落到硬编码旧表** ─────────────────
// 提案 §6 第 7 条定案：回落＝静默使用过期数据，比空白更危险。
// 所以本模块的失败态**不产出任何席位**（seats: []），调用方据此显示「编制未知」。
// 测试 `seats.test.mjs` 专门钉住这一条（「缺失/损坏/非法都不许吐出席位」）。
//
// ── V2 三分判定（参议 t-0023 硬约束 1，中书已采纳）──────────────────────────
// **「无法验证」≠「验证失败」**：
//   · 名册文件不存在 / 解析失败  → **降级跳过 V2**，其余规则照验，面板标「名册缺失，V2 未验」；
//   · 名册可读且 issued[] 完整    → **才可**判「查无此人＝清单非法」。
// 理由：reader 的 readJsonFile 读失败返回 undefined 而非抛错，若不分三档，
// 一次瞬时 IO 抖动就会让**整个编制被判非法**——那正是本提案想消灭的静默漂移，只是换了触发源。
import fs from "node:fs";
import path from "node:path";

/**
 * 读 JSON 并剥 BOM。
 *
 * 【为什么不能用 reader.readJsonFile】它直接 `JSON.parse(text)`，而 **PowerShell 5.1 的
 * `-Encoding UTF8` 会写 BOM**（本项目已踩过两次：桥的 state.json、面板的 patch 解析）。
 * seats.json 是「人手/脚本会编辑」的文件，正是最可能带 BOM 的那类。
 * 带 BOM → JSON.parse 抛 → 读成 undefined → **整个编制被判「编制未知」**，
 * 而真实原因是文件内容完全正常。故这里单独剥一次，不动 reader（blast radius 最小）。
 *
 * @param {string} file
 * @returns {any} 读不到/解析失败返回 undefined（与 readJsonFile 同语义）
 */
function readJsonNoBom(file) {
  let text;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch {
    return undefined;
  }
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/** 清单协议版本；读到不认识的版本一律当「编制未知」（不猜兼容）。 */
export const SEATS_SCHEMA_VERSION = 1;

/**
 * duty 机器可读标签枚举（提案 §1，扩展须修订提案）。
 * 注意：`duty` 必须是**数组**——字符串 `"entry,sort"` 会让 includes 判定静默失效（V7）。
 */
export const DUTY_TAGS = new Set([
  "entry", // 唯一入口／转呈目标
  "sort", // 分拣权
  "draft", // 拟方案
  "cross-dispatch", // 跨源派单
  "panel-autonomy", // 面板线自治
  "hidden-clerk-spawn", // 孵章京
]);

/**
 * 复核档位枚举（V8）。**安全事故级**：拼错（如 `L1_lead`）会让复核档位静默降级为「无」，
 * 而复核是这套合议制唯一的防自我豁免机制 → 必须显式报错，不许容错。
 */
export const REVIEW_TIERS = new Set(["L0-self", "L1-lead", "L2-second", "none"]);

/** 面板「编制未知」时的固定文案（测试与界面共用一份，防两处措辞漂移）。 */
export const UNKNOWN_LABEL = "编制未知";

/**
 * 一条校验结果。
 * @typedef {{rule:string, ok:boolean, level:'error'|'warn'|'skip', detail:string}} CheckResult
 */

/**
 * 校验一份清单文档（**纯函数，不碰 IO**）。
 *
 * @param {unknown} doc seats.json 解析后的对象（可能 undefined / 畸形）
 * @param {Set<string>|null|undefined} issuedSeals 名册 `issued[].name` 的**封号**集合；
 *        `null` = 名册读不到（V2/V9 降级跳过），`Set` = 可读（含空集，空集也算「可读但无人」）
 * @returns {{
 *   state:'ok'|'missing'|'corrupt'|'invalid',
 *   seats:object[], vacated:object[],
 *   checks:CheckResult[],
 *   errors:string[], warnings:string[],
 *   v2_skipped:boolean,
 *   label:string
 * }}
 */
export function validateSeats(doc, issuedSeals) {
  /** @type {CheckResult[]} */
  const checks = [];
  const add = (rule, ok, level, detail) => checks.push({ rule, ok, level, detail });

  // ── V0 顶层结构：截断/写坏时整体报「清单非法」，不散落到各规则 ────────────
  if (doc === undefined || doc === null) {
    add("V0", false, "error", "清单文件不存在或无法解析");
    return fail("missing", checks, ["清单文件不存在或无法解析（seats.json）"]);
  }
  if (typeof doc !== "object" || Array.isArray(doc)) {
    add("V0", false, "error", `顶层不是对象（是 ${Array.isArray(doc) ? "数组" : typeof doc}）`);
    return fail("corrupt", checks, ["清单顶层必须是对象"]);
  }
  const schemaVersion = Number(doc.schema_version);
  if (schemaVersion !== SEATS_SCHEMA_VERSION) {
    add("V0", false, "error", `schema_version=${String(doc.schema_version)}，本面板只认 ${SEATS_SCHEMA_VERSION}`);
    return fail("corrupt", checks, [`清单版本不可识别：${String(doc.schema_version)}`]);
  }
  if (!Array.isArray(doc.seats)) {
    add("V0", false, "error", `seats 不是数组（是 ${typeof doc.seats}）`);
    return fail("corrupt", checks, ["seats 必须是数组"]);
  }

  // 每条必填字段。**缺字段＝整体非法**（V0 兜底），不逐条降级——
  // 半张清单比没有清单更危险：界面会显示一个「看起来正常」的残缺编制。
  const seats = [];
  const missingFields = [];
  const channelProblems = []; // V10 原值判（解析前——非法形状归一成 [] 后校验看不见＝静默降级复活）
  for (const [i, raw] of doc.seats.entries()) {
    // 只**收集** channels 形状问题、不 continue——非对象条目仍要落进下方 V0 收集
    //（「非对象条目→整体 corrupt」回归锁不许被旁路）
    if (raw !== null && typeof raw === "object" && raw.channels !== undefined && raw.channels !== null) {
      if (Array.isArray(raw.channels)) {
        for (const c of raw.channels) {
          if (typeof c !== "string") channelProblems.push(`seats[${i}]「${String(raw.seat)}」channels 数组含非字符串项`);
        }
      } else if (typeof raw.channels === "object") {
        for (const [chName, chDef] of Object.entries(raw.channels)) {
          if (chDef === null || typeof chDef !== "object" || typeof chDef.sessionIdRe !== "string" || chDef.sessionIdRe === "") {
            channelProblems.push(`seats[${i}]「${String(raw.seat)}」channels.${chName} 缺 sessionIdRe:string`);
          }
        }
      } else {
        channelProblems.push(`seats[${i}]「${String(raw.seat)}」channels 既非数组也非对象`);
      }
    }
    if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
      missingFields.push(`seats[${i}] 不是对象`);
      continue;
    }
    const rec = /** @type {Record<string, unknown>} */ (raw);
    const lack = [];
    if (typeof rec.seat !== "string" || rec.seat.trim() === "") lack.push("seat");
    if (typeof rec.seal !== "string" || rec.seal.trim() === "") lack.push("seal");
    if (rec.duty === undefined) lack.push("duty");
    if (typeof rec.review !== "string" || rec.review.trim() === "") lack.push("review");
    if (lack.length > 0) {
      missingFields.push(`seats[${i}] 缺 ${lack.join("/")}`);
      continue;
    }
    seats.push({
      seat: String(rec.seat),
      seal: String(rec.seal),
      agent_id: typeof rec.agent_id === "string" && rec.agent_id !== "" ? rec.agent_id : undefined,
      duty: rec.duty,
      review: String(rec.review),
      resident: rec.resident === true,
      // P2 结构批 v2 §2.2：两形态保留（V10 已在解析前按 rec.channels 原值判形状——与 server
      // seats.ts 同款 R13 双实现同改；归一只对合法形状发生，非法形状由 V10 error 档挡下）。
      channels: Array.isArray(rec.channels)
        ? rec.channels.filter((c) => typeof c === "string")
        : rec.channels !== null && typeof rec.channels === "object"
          ? rec.channels
          : [],
      bindings: rec.bindings !== null && typeof rec.bindings === "object" ? rec.bindings : {},
    });
  }
  if (missingFields.length > 0) {
    add("V0", false, "error", missingFields.join("；"));
    return fail("corrupt", checks, missingFields);
  }
  add("V0", true, "error", `结构完整，${seats.length} 席`);

  const vacated = Array.isArray(doc.vacated)
    ? doc.vacated
        .filter((v) => v !== null && typeof v === "object" && typeof v.seal === "string" && v.seal !== "")
        .map((v) => ({ seal: String(v.seal), since: typeof v.since === "string" ? v.since : undefined, note: typeof v.note === "string" ? v.note : undefined }))
    : [];

  // ── V1 seat / seal 全局唯一 ─────────────────────────────────────────────
  const dupSeat = firstDuplicate(seats.map((s) => s.seat));
  const dupSeal = firstDuplicate(seats.map((s) => s.seal));
  if (dupSeat === undefined && dupSeal === undefined) {
    add("V1", true, "error", "seat / seal 均唯一");
  } else {
    add("V1", false, "error", [dupSeat && `seat 重复：${dupSeat}`, dupSeal && `seal 重复：${dupSeal}`].filter(Boolean).join("；"));
  }

  // ── V2 三分判定（名册）──────────────────────────────────────────────────
  // issuedSeals === null 表示「名册读不到」→ 降级跳过，**不许**判非法。
  let v2Skipped = false;
  if (issuedSeals === null || issuedSeals === undefined) {
    v2Skipped = true;
    add("V2", false, "skip", "名册（principals.json）读不到，V2 未验——「无法验证」不等于「验证失败」");
  } else {
    const unknown = [];
    for (const s of seats) if (!issuedSeals.has(s.seal)) unknown.push(`席位「${s.seat}」的封号 ${s.seal}`);
    for (const v of vacated) if (!issuedSeals.has(v.seal)) unknown.push(`去职记录 ${v.seal}`);
    if (unknown.length === 0) add("V2", true, "error", "全部封号在名册中存在");
    else add("V2", false, "error", `名册查无此人：${unknown.join("、")}`);
  }

  // ── V3 entry 席位恰好一个（唯一入口不变式）──────────────────────────────
  const entrySeats = seats.filter((s) => Array.isArray(s.duty) && s.duty.includes("entry"));
  if (entrySeats.length === 1) add("V3", true, "error", `entry＝${entrySeats[0].seat}`);
  else add("V3", false, "error", `entry 席位必须恰好一个，实际 ${entrySeats.length} 个${entrySeats.length ? `（${entrySeats.map((s) => s.seat).join("、")}）` : ""}`);

  // ── V4 L1-lead 席位恰好一个（主检唯一不变式）────────────────────────────
  const leadSeats = seats.filter((s) => s.review === "L1-lead");
  if (leadSeats.length === 1) add("V4", true, "error", `L1-lead＝${leadSeats[0].seat}`);
  else add("V4", false, "error", `L1-lead 席位必须恰好一个，实际 ${leadSeats.length} 个${leadSeats.length ? `（${leadSeats.map((s) => s.seat).join("、")}）` : ""}`);

  // ── V5 vacated 的 seal 不得出现在 seats ─────────────────────────────────
  const seatSeals = new Set(seats.map((s) => s.seal));
  const bothSides = vacated.map((v) => v.seal).filter((seal) => seatSeals.has(seal));
  if (bothSides.length === 0) add("V5", true, "error", "去职名录与在任席位无重叠");
  else add("V5", false, "error", `既在 seats 又在 vacated：${bothSides.join("、")}`);

  // ── V6 L1-lead 席 resident=true（dsh 常驻＝结构性不变式）────────────────
  // 批0（项目本位体制提案 v1.1 §4，堂议 t-0114 戊）：与 server/src/seats.ts 同步去硬编码席名
  // （原判「参议」在批①名分更替当刻会落空→清单 invalid）。双实现必须逐字同判（acc-19 B3-5 差分）。
  const leadResident = seats.find((s) => s.review === "L1-lead");
  if (leadResident === undefined) add("V6", false, "error", "清单里没有 L1-lead 席（结构性不变式要求它常驻）");
  else if (leadResident.resident !== true) add("V6", false, "error", "L1-lead 席 resident 必须为 true（dsh 常驻会话是合议制的载体）");
  else add("V6", true, "error", `L1-lead 席（${leadResident.seat}）常驻`);

  // ── V7 duty 必须是数组且元素在枚举内 ────────────────────────────────────
  const dutyProblems = [];
  for (const s of seats) {
    if (!Array.isArray(s.duty)) {
      // 字符串 "entry,sort" 会让 includes 判定静默失效 —— 这条必须硬报
      dutyProblems.push(`「${s.seat}」duty 是 ${typeof s.duty}，必须是数组（空数组＝无固定职能，合法）`);
      continue;
    }
    const bad = s.duty.filter((t) => typeof t !== "string" || !DUTY_TAGS.has(t));
    if (bad.length > 0) dutyProblems.push(`「${s.seat}」duty 含枚举外标签：${bad.map((b) => JSON.stringify(b)).join("、")}`);
  }
  if (dutyProblems.length === 0) add("V7", true, "error", "duty 全为合法数组");
  else add("V7", false, "error", dutyProblems.join("；"));

  // ── V8 review 必须枚举内（安全事故级：拼错＝复核静默降级为无）─────────────
  const reviewProblems = seats.filter((s) => !REVIEW_TIERS.has(s.review)).map((s) => `「${s.seat}」review=${JSON.stringify(s.review)}`);
  if (reviewProblems.length === 0) add("V8", true, "error", "review 全为合法档位");
  else add("V8", false, "error", `review 不在枚举内（拼错＝复核静默降级，安全级）：${reviewProblems.join("、")}`);

  // ── V9 vacated[].seal 也须在名册中存在 ──────────────────────────────────
  // 与 V2 同一套三分判定：名册读不到时**不许**拿它判去职记录非法。
  if (v2Skipped) {
    add("V9", false, "skip", "名册读不到，V9 未验");
  } else if (vacated.length === 0) {
    add("V9", true, "error", "无去职记录");
  } else {
    const notInRoster = vacated.filter((v) => !/** @type {Set<string>} */ (issuedSeals).has(v.seal)).map((v) => v.seal);
    if (notInRoster.length === 0) add("V9", true, "error", "去职记录均指向名册内的人");
    else add("V9", false, "error", `去职记录指向名册外的人（疑名册被换）：${notInRoster.join("、")}`);
  }

  // ── V10 channels 形状（判据在解析循环内按 rec.channels 原值收集；此处只汇总判档）──
  if (channelProblems.length === 0) add("V10", true, "error", "channels 形状全合法（数组 of string｜对象 of {sessionIdRe}）");
  else add("V10", false, "error", `channels 形状非法（静默降级，安全级）：${channelProblems.join("；")}`);

  const errors = checks.filter((c) => !c.ok && c.level === "error").map((c) => `${c.rule} ${c.detail}`);
  const warnings = checks.filter((c) => !c.ok && c.level === "skip").map((c) => `${c.rule} ${c.detail}`);

  if (errors.length > 0) return fail("invalid", checks, errors, warnings, seats, vacated, v2Skipped);

  return {
    state: "ok",
    seats,
    vacated,
    checks,
    errors: [],
    warnings,
    v2_skipped: v2Skipped,
    label: "编制健康",
  };
}

/** 组装失败态（**席位一律清空**——这是「不回落硬编码」的落点）。 */
function fail(state, checks, errors, warnings = [], seats = [], vacated = [], v2Skipped = false) {
  return {
    state,
    seats: [], // 关键：失败态绝不吐席位，调用方据此显示「编制未知」
    vacated: [],
    checks,
    errors,
    warnings,
    v2_skipped: v2Skipped,
    label: UNKNOWN_LABEL,
  };
}

/** 找出第一个重复值（无重复返回 undefined）。 */
function firstDuplicate(values) {
  const seen = new Set();
  for (const v of values) {
    if (seen.has(v)) return v;
    seen.add(v);
  }
  return undefined;
}

/**
 * 读 `~/.agent-bus/seats.json` 并校验。
 *
 * @param {string} home 形如 ~/.agent-bus
 * @returns {ReturnType<typeof validateSeats> & {path:string, home:string}}
 */
export function loadSeats(home) {
  const file = path.join(home, "seats.json");
  const doc = readJsonNoBom(file);

  // 名册三分判定的中间态：`null` = 读不到（降级跳过 V2/V9），`Set` = 可读。
  // 注意读失败返回 undefined 而**不抛**——这正是必须分三档的原因。
  const principals = readJsonNoBom(path.join(home, "principals.json"));
  //
  // 【关键：取 `issued[].name`（封号），不是 `issued[].agent_id`】
  // 提案 V2 的原话是「每个 seal 必须在名册中存在（查无此人＝清单非法）」，
  // 而清单里的 `seal` 是**封号**（如 bus-zcode），名册里封号在 `issued[].name`，
  // `agent_id` 是随机铸造的本机 id（如 zc-demo）。取错字段会让**每一席都判查无此人**，
  // 结果是永远「编制未知」——一个静默失效的校验等于没有校验。
  let issuedSeals = null;
  if (principals !== null && typeof principals === "object" && Array.isArray(principals.issued)) {
    issuedSeals = new Set(
      principals.issued.map((i) => i?.name).filter((name) => typeof name === "string" && name !== ""),
    );
  }

  const result = validateSeats(doc, issuedSeals);
  return { ...result, path: file, home };
}

/**
 * 面板用的紧凑健康摘要（编制健康灯的数据源）。
 *
 * @param {ReturnType<typeof validateSeats>} model
 * @returns {{state:string, label:string, tone:'green'|'amber'|'red', counts:object,
 *            failed:string[], skipped:string[]}}
 */
export function seatsHealth(model) {
  const checks = Array.isArray(model?.checks) ? model.checks : [];
  const failed = checks.filter((c) => !c.ok && c.level === "error").map((c) => c.rule);
  const skipped = checks.filter((c) => !c.ok && c.level === "skip").map((c) => c.rule);
  const state = typeof model?.state === "string" ? model.state : "missing";
  // 绿＝全部通过；黄＝通过但有条目未验（V2/V9 降级，说明名册读不到）；红＝非法/缺失/损坏。
  const tone = state === "ok" ? (skipped.length > 0 ? "amber" : "green") : "red";
  return {
    state,
    label: typeof model?.label === "string" ? model.label : UNKNOWN_LABEL,
    tone,
    counts: { seats: Array.isArray(model?.seats) ? model.seats.length : 0, vacated: Array.isArray(model?.vacated) ? model.vacated.length : 0 },
    failed,
    skipped,
  };
}
