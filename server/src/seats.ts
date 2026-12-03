// seats.ts — 席位清单 `~/.agent-bus/seats.json` 的 server 侧校验（点卯制 P2，提案 §5.1）
//
// ⚠️ 这是 V0–V10 的**第二份独立实现**（R13）：仓库无 root workspace，server 与面板
// `plugins/dsh-agent-bus-panel/src/seats.js` 无共享模块可用——「同口径」只能靠重写，
// 防线是验收里的「server 与面板对同一份清单判定一致」断言（acc-16 会话维度测试）。
// 本文件逐条对齐面板实现（规则顺序、ok/level、detail 文案），漂移会被该断言当场抓获。
//
// ── 三分判定（参议审硬约束 3 定案）─────────────────────────────────────────
//   · 文件不存在 / 坏 JSON ＝「无法验证」（state missing/corrupt 的 V0 兜底），可读才可判非法；
//   · 可读但 V0–V10 不过 ＝ 非法，返回具体 V 规则名（**不另造错误码**）；
//   · bus_seats 读不到 → 正常返回「编制未知」不报错；bus_checkin 读不到 → 拒绝并给可读原因。
//
// ── V2/V9 查 `issued[].name`（封号），不是 `agent_id`（t-0025 踩过的坑，钉死）──
import fs from "node:fs";
import path from "node:path";
import { loadPrincipals } from "./store.js";

/** 读 JSON 并剥 BOM（PowerShell 5.1 UTF8 会写 BOM——同面板 readJsonNoBom 的理由） */
function readJsonNoBom(file: string): unknown {
  let text: string;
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

/** 清单协议版本；读到不认识的版本一律当「编制未知」（不猜兼容）。与面板 SEATS_SCHEMA_VERSION 同值。 */
export const SEATS_SCHEMA_VERSION = 1;

/** duty 机器可读标签枚举（提案 §1；与面板 DUTY_TAGS 同集） */
export const DUTY_TAGS: ReadonlySet<string> = new Set(["entry", "sort", "draft", "cross-dispatch", "panel-autonomy", "hidden-clerk-spawn"]);

/** 复核档位枚举（V8；与面板 REVIEW_TIERS 同集） */
export const REVIEW_TIERS: ReadonlySet<string> = new Set(["L0-self", "L1-lead", "L2-second", "none"]);

/** 「编制未知」固定文案（与面板 UNKNOWN_LABEL 同串） */
export const UNKNOWN_LABEL = "编制未知";

export interface CheckResult {
  rule: string;
  ok: boolean;
  level: "error" | "warn" | "skip";
  detail: string;
}

export interface NormalizedSeat {
  seat: string;
  seal: string;
  agent_id?: string;
  duty: unknown;
  review: string;
  resident: boolean;
  /** P2 结构批 v2 §2.2：两形态——存量 string[]（仅通道名）｜扩展对象（通道→{sessionIdRe} 形状覆盖）。
   *  V10 校验形状合法（非法＝error 档防静默降级）；消费方经 loadSessionShapes 读注册表。 */
  channels: string[] | Record<string, { sessionIdRe: string }>;
  bindings: Record<string, unknown>;
}

export interface NormalizedVacated {
  seal: string;
  since?: string;
  note?: string;
}

export interface SeatsModel {
  state: "ok" | "missing" | "corrupt" | "invalid";
  seats: NormalizedSeat[];
  vacated: NormalizedVacated[];
  checks: CheckResult[];
  errors: string[];
  warnings: string[];
  v2_skipped: boolean;
  label: string;
}

function firstDuplicate(values: string[]): string | undefined {
  const seen = new Set<string>();
  for (const v of values) {
    if (seen.has(v)) return v;
    seen.add(v);
  }
  return undefined;
}

/** 组装失败态（**席位一律清空**——「不回落硬编码」的落点，与面板 fail() 同语义同签名） */
function fail(state: SeatsModel["state"], checks: CheckResult[], errors: string[], warnings: string[] = [], _seats: NormalizedSeat[] = [], _vacated: NormalizedVacated[] = [], v2Skipped = false): SeatsModel {
  void _seats;
  void _vacated;
  return { state, seats: [], vacated: [], checks, errors, warnings, v2_skipped: v2Skipped, label: UNKNOWN_LABEL };
}

/**
 * 校验一份清单文档（**纯函数，不碰 IO**——与面板 validateSeats 同签名同语义）。
 *
 * @param doc seats.json 解析后的对象（undefined = 文件不存在/坏 JSON）
 * @param issuedSeals 名册 `issued[].name` 的**封号**集合；`null` = 名册读不到（V2/V9 降级跳过）
 */
export function validateSeatsDoc(doc: unknown, issuedSeals: ReadonlySet<string> | null): SeatsModel {
  const checks: CheckResult[] = [];
  const add = (rule: string, ok: boolean, level: CheckResult["level"], detail: string): void => {
    checks.push({ rule, ok, level, detail });
  };

  // ── V0 顶层结构：截断/写坏时整体报「清单非法」，不散落到各规则 ────────────
  if (doc === undefined || doc === null) {
    add("V0", false, "error", "清单文件不存在或无法解析");
    return fail("missing", checks, ["清单文件不存在或无法解析（seats.json）"]);
  }
  if (typeof doc !== "object" || Array.isArray(doc)) {
    add("V0", false, "error", `顶层不是对象（是 ${Array.isArray(doc) ? "数组" : typeof doc}）`);
    return fail("corrupt", checks, ["清单顶层必须是对象"]);
  }
  const docObj = doc as Record<string, unknown>;
  const schemaVersion = Number(docObj.schema_version);
  if (schemaVersion !== SEATS_SCHEMA_VERSION) {
    add("V0", false, "error", `schema_version=${String(docObj.schema_version)}，本面板只认 ${SEATS_SCHEMA_VERSION}`);
    return fail("corrupt", checks, [`清单版本不可识别：${String(docObj.schema_version)}`]);
  }
  if (!Array.isArray(docObj.seats)) {
    add("V0", false, "error", `seats 不是数组（是 ${typeof docObj.seats}）`);
    return fail("corrupt", checks, ["seats 必须是数组"]);
  }

  // 每条必填字段。缺字段＝整体非法（V0 兜底），不逐条降级——半张清单比没有清单更危险。
  const seats: NormalizedSeat[] = [];
  const missingFields: string[] = [];
  const channelProblems: string[] = []; // V10（解析层拟案 v2 §2.2）
  for (const [i, raw] of (docObj.seats as unknown[]).entries()) {
    if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
      missingFields.push(`seats[${i}] 不是对象`);
      continue;
    }
    const rec = raw as Record<string, unknown>;
    const lack: string[] = [];
    if (typeof rec.seat !== "string" || (rec.seat as string).trim() === "") lack.push("seat");
    if (typeof rec.seal !== "string" || (rec.seal as string).trim() === "") lack.push("seal");
    if (rec.duty === undefined) lack.push("duty");
    if (typeof rec.review !== "string" || (rec.review as string).trim() === "") lack.push("review");
    if (lack.length > 0) {
      missingFields.push(`seats[${i}] 缺 ${lack.join("/")}`);
      continue;
    }
    // V10 原值判（解析层拟案 v2 §2.2；御史 L2 意见 5.1）：必须在**归一前**对 rec.channels 原值判形状——
    // 非法形状（如数字）会被下方解析归一成 []，归一后再校验就永远看不见＝静默降级复活。
    if (rec.channels !== undefined && rec.channels !== null && !Array.isArray(rec.channels) && typeof rec.channels !== "object") {
      channelProblems.push(`seats[${i}]「${String(rec.seat)}」channels 既非数组也非对象`);
    } else if (rec.channels !== null && typeof rec.channels === "object" && !Array.isArray(rec.channels)) {
      for (const [chName, chDef] of Object.entries(rec.channels as Record<string, unknown>)) {
        if (chDef === null || typeof chDef !== "object" || typeof (chDef as { sessionIdRe?: unknown }).sessionIdRe !== "string" || (chDef as { sessionIdRe: string }).sessionIdRe === "") {
          channelProblems.push(`seats[${i}]「${String(rec.seat)}」channels.${chName} 缺 sessionIdRe:string`);
        }
      }
    } else if (Array.isArray(rec.channels)) {
      for (const c of rec.channels as unknown[]) {
        if (typeof c !== "string") channelProblems.push(`seats[${i}]「${String(rec.seat)}」channels 数组含非字符串项`);
      }
    }
    seats.push({
      seat: String(rec.seat),
      seal: String(rec.seal),
      agent_id: typeof rec.agent_id === "string" && rec.agent_id !== "" ? rec.agent_id : undefined,
      duty: rec.duty,
      review: String(rec.review),
      resident: rec.resident === true,
      channels:
        Array.isArray(rec.channels)
          ? (rec.channels as unknown[]).filter((c) => typeof c === "string") as string[]
          : rec.channels !== null && typeof rec.channels === "object"
            ? (rec.channels as Record<string, { sessionIdRe: string }>)
            : [], // 两形态透传（V10 已按原值判；解析归一只对合法形状发生）
      bindings: rec.bindings !== null && typeof rec.bindings === "object" ? (rec.bindings as Record<string, unknown>) : {},
    });
  }
  if (missingFields.length > 0) {
    add("V0", false, "error", missingFields.join("；"));
    return fail("corrupt", checks, missingFields);
  }
  add("V0", true, "error", `结构完整，${seats.length} 席`);

  const vacated: NormalizedVacated[] = Array.isArray(docObj.vacated)
    ? (docObj.vacated as unknown[])
        .filter((v) => v !== null && typeof v === "object" && typeof (v as Record<string, unknown>).seal === "string" && (v as Record<string, unknown>).seal !== "")
        .map((v) => {
          const r = v as Record<string, unknown>;
          return { seal: String(r.seal), since: typeof r.since === "string" ? r.since : undefined, note: typeof r.note === "string" ? r.note : undefined };
        })
    : [];

  // ── V1 seat / seal 全局唯一 ─────────────────────────────────────────────
  const dupSeat = firstDuplicate(seats.map((s) => s.seat));
  const dupSeal = firstDuplicate(seats.map((s) => s.seal));
  if (dupSeat === undefined && dupSeal === undefined) {
    add("V1", true, "error", "seat / seal 均唯一");
  } else {
    add("V1", false, "error", [dupSeat && `seat 重复：${dupSeat}`, dupSeal && `seal 重复：${dupSeal}`].filter(Boolean).join("；"));
  }

  // ── V2 三分判定（名册）：issuedSeals === null 表示「名册读不到」→ 降级跳过，不许判非法 ──
  let v2Skipped = false;
  if (issuedSeals === null || issuedSeals === undefined) {
    v2Skipped = true;
    add("V2", false, "skip", "名册（principals.json）读不到，V2 未验——「无法验证」不等于「验证失败」");
  } else {
    const unknown: string[] = [];
    for (const s of seats) if (!issuedSeals.has(s.seal)) unknown.push(`席位「${s.seat}」的封号 ${s.seal}`);
    for (const v of vacated) if (!issuedSeals.has(v.seal)) unknown.push(`去职记录 ${v.seal}`);
    if (unknown.length === 0) add("V2", true, "error", "全部封号在名册中存在");
    else add("V2", false, "error", `名册查无此人：${unknown.join("、")}`);
  }

  // ── V3 entry 席位恰好一个（唯一入口不变式）──────────────────────────────
  const entrySeats = seats.filter((s) => Array.isArray(s.duty) && (s.duty as string[]).includes("entry"));
  if (entrySeats.length === 1) add("V3", true, "error", `entry＝${entrySeats[0]!.seat}`);
  else add("V3", false, "error", `entry 席位必须恰好一个，实际 ${entrySeats.length} 个${entrySeats.length ? `（${entrySeats.map((s) => s.seat).join("、")}）` : ""}`);

  // ── V4 L1-lead 席位恰好一个（主检唯一不变式）────────────────────────────
  const leadSeats = seats.filter((s) => s.review === "L1-lead");
  if (leadSeats.length === 1) add("V4", true, "error", `L1-lead＝${leadSeats[0]!.seat}`);
  else add("V4", false, "error", `L1-lead 席位必须恰好一个，实际 ${leadSeats.length} 个${leadSeats.length ? `（${leadSeats.map((s) => s.seat).join("、")}）` : ""}`);

  // ── V5 vacated 的 seal 不得出现在 seats ─────────────────────────────────
  const seatSeals = new Set(seats.map((s) => s.seal));
  const bothSides = vacated.map((v) => v.seal).filter((seal) => seatSeals.has(seal));
  if (bothSides.length === 0) add("V5", true, "error", "去职名录与在任席位无重叠");
  else add("V5", false, "error", `既在 seats 又在 vacated：${bothSides.join("、")}`);

  // ── V6 L1-lead 席 resident=true（dsh 常驻＝结构性不变式）────────────────
  // 批0（项目本位体制提案 v1.1 §4，堂议 t-0114 戊）：去硬编码席名——原判 `s.seat === "参议"`
  // 在批①名分更替（参议→左相）当刻会落空 → 清单 invalid → 全局三席无法点卯且 6h 桥退役后不可自愈。
  // 改判与 V4 同源（review==="L1-lead" 恰一个由 V4 保证，此处 find 必命中），语义不变、席名无关。
  const leadResident = seats.find((s) => s.review === "L1-lead");
  if (leadResident === undefined) add("V6", false, "error", "清单里没有 L1-lead 席（结构性不变式要求它常驻）");
  else if (leadResident.resident !== true) add("V6", false, "error", "L1-lead 席 resident 必须为 true（dsh 常驻会话是合议制的载体）");
  else add("V6", true, "error", `L1-lead 席（${leadResident.seat}）常驻`);

  // ── V7 duty 必须是数组且元素在枚举内 ────────────────────────────────────
  const dutyProblems: string[] = [];
  for (const s of seats) {
    if (!Array.isArray(s.duty)) {
      dutyProblems.push(`「${s.seat}」duty 是 ${typeof s.duty}，必须是数组（空数组＝无固定职能，合法）`);
      continue;
    }
    const bad = (s.duty as unknown[]).filter((t) => typeof t !== "string" || !DUTY_TAGS.has(t));
    if (bad.length > 0) dutyProblems.push(`「${s.seat}」duty 含枚举外标签：${bad.map((b) => JSON.stringify(b)).join("、")}`);
  }
  if (dutyProblems.length === 0) add("V7", true, "error", "duty 全为合法数组");
  else add("V7", false, "error", dutyProblems.join("；"));

  // ── V8 review 必须枚举内（安全事故级：拼错＝复核静默降级为无）─────────────
  const reviewProblems = seats.filter((s) => !REVIEW_TIERS.has(s.review)).map((s) => `「${s.seat}」review=${JSON.stringify(s.review)}`);
  if (reviewProblems.length === 0) add("V8", true, "error", "review 全为合法档位");
  else add("V8", false, "error", `review 不在枚举内（拼错＝复核静默降级，安全级）：${reviewProblems.join("、")}`);

  // ── V9 vacated[].seal 也须在名册中存在（与 V2 同一套三分判定）─────────────
  if (v2Skipped) {
    add("V9", false, "skip", "名册读不到，V9 未验");
  } else if (vacated.length === 0) {
    add("V9", true, "error", "无去职记录");
  } else {
    const notInRoster = vacated.filter((v) => !(issuedSeals as ReadonlySet<string>).has(v.seal)).map((v) => v.seal);
    if (notInRoster.length === 0) add("V9", true, "error", "去职记录均指向名册内的人");
    else add("V9", false, "error", `去职记录指向名册外的人（疑名册被换）：${notInRoster.join("、")}`);
  }

  // ── V10 channels 形状（解析层拟案 v2 §2.2；御史 L2 意见 5.1）：判据在解析循环内按 rec.channels
  //    **原值**收集（归一后非法形状不可见）；此处只汇总判档。
  if (channelProblems.length === 0) add("V10", true, "error", "channels 形状全合法（数组 of string｜对象 of {sessionIdRe}）");
  else add("V10", false, "error", `channels 形状非法（静默降级，安全级）：${channelProblems.join("；")}`);

  const errors = checks.filter((c) => !c.ok && c.level === "error").map((c) => `${c.rule} ${c.detail}`);
  const warnings = checks.filter((c) => !c.ok && c.level === "skip").map((c) => `${c.rule} ${c.detail}`);

  if (errors.length > 0) return fail("invalid", checks, errors, warnings, seats, vacated, v2Skipped);

  return { state: "ok", seats, vacated, checks, errors: [], warnings, v2_skipped: v2Skipped, label: "编制健康" };
}

/**
 * 读 home 下的 seats.json ＋ 名册并校验（同面板 loadSeats 的口径）。
 *
 * 名册三分判定的中间态：`null` = 读不到（降级跳过 V2/V9），`Set` = 可读。
 * 【V2 查 `issued[].name`（封号），不是 `issued[].agent_id`】——封号在 name，agent_id 是
 * 随机铸造的本机 id；取错字段＝每一席都判查无此人→checkin 永拒（t-0025 同型坑）。
 */
export function loadSeatsModel(home: string): SeatsModel & { path: string; issued_seals_available: boolean } {
  const file = path.join(home, "seats.json");
  const doc = readJsonNoBom(file);
  const principals = readJsonNoBom(path.join(home, "principals.json"));
  let issuedSeals: ReadonlySet<string> | null = null;
  if (principals !== null && principals !== undefined && typeof principals === "object" && Array.isArray((principals as Record<string, unknown>).issued)) {
    issuedSeals = new Set(
      ((principals as Record<string, unknown>).issued as unknown[])
        .map((i) => (i as Record<string, unknown> | null)?.name)
        .filter((name) => typeof name === "string" && name !== "") as string[],
    );
  }
  const model = validateSeatsDoc(doc, issuedSeals);
  return { ...model, path: file, issued_seals_available: issuedSeals !== null };
}
