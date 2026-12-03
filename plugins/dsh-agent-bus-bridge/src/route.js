// route.js — 投递路由层（P1 当值制，桥 v0.5 / t-0028）
//
// 提案：docs/点卯当值制与会话维度提案-v1.md §3.1、§3.3（御批已准）
//
// 一句话：**桥叫醒谁，从「config 写死一个 sessionId」变成「先看当值表」**。
//
// ── 两级规则（提案 §3.1 定案 + 参议审 §2.1 细化，中书已采纳）──────────────
//   ① **无任何当值条目**（空表／全挂印）→ 回落 config.sessionId，**必须留痕**
//      （日志「on-duty 无条目，回落 config」）。这是常态，不是异常。
//   ② **有条目但不可路由**（`session_id` 缺失／格式不合法）→ **跳过该条目，绝不回落**
//      ——「投错会话比不投更坏」。留诊断。
//   ③ 两种情况都留诊断，否则「为什么投给了老会话」永远查不出来。
//
// ── 为什么「不可路由」要跳过而不是回落 ────────────────────────────────────
// 回落看起来「更稳」，实际是最坏选项：当值表存在的意义就是「告诉桥该投谁」，
// 一条脏记录回落 config 会让投递悄悄打到**上一个**会话——那个会话可能已挂印、
// 已换人、甚至已接别人的印。它收到触发词后去 bus_status，会看到一堆不属于它的活，
// 甚至抢走别人的任务。**静默投错 = 制造幽灵当值。**
//
// ── 与 v0.4 的关系 ─────────────────────────────────────────────────────
// 只换「投给哪个 sessionId」，**不动**水位/补投/合并/自检任何逻辑：
//   · tick 每轮解一次路由，把结果作为 `targetSessionId` 传给 tryDeliver；
//   · 路由不可用（有条目但全不可路由）时**不投**，候选进 pending（不丢，下轮再试）。
//
// ── workspace 路由维度（当值×工作区维度提案 §2.3，参议审 t-0036 意见 2）───────
// 不是「透传」，是新增一个路由维度：当值表按 workspace 分条后，「取首条」会投错
// 账（zcode 的中书条目排在前头时，桥会把 dsh 的触发词投给 zcode 会话）。故：
//   · normalizeDuty 加 workspace 提取；
//   · resolveRoute 按「本账 workspace 匹配」筛选，替换取首条策略——调用方带
//     ledgerWorkspace（本账工作区，字符串或数组）时，只认 workspace 归一化 key
//     命中的可路由条目（两账两席并存时各账只投自己的 workspace 条目）；
//   · **无匹配条目＝跳过不回落**（blocked）——「投错会话比不投更坏」铁律的同一语义，
//     与「空表回落 config」是两条不同路径，不混用（提案 §2.3 明示）；
//   · 未带 ledgerWorkspace 的旧调用＝旧行为（取首条），向后兼容。
// 归一化比较口径：正斜杠＋小写＋去尾斜杠（与 server normalizeWorkspaceRoot key、
// 面板 normalizeKey 同口径——workspaces.json 存全小写 key 而真实目录大小写混合，
// t-0035 实测大小写坑：**禁止原始路径字符串相等**）。
//
// ── 只读纪律 ───────────────────────────────────────────────────────────
// 本模块**只读**当值表，一个字节都不写（点卯/挂印/自动挂印的写面在 idle.js——P-0 后读写的都是
// duty.json；本注释由「只读 on-duty.json」随 P-0 改写，t-0048 一般 3 防文档漂移）。
import { SESSION_SHAPE_RES } from "../../../packages/wake-core/src/index.js";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/** 当值表协议版本（提案 §3.1）。读到不认识的版本＝不可用，不猜兼容。 */
export const ON_DUTY_SCHEMA_VERSION = 1;

/** 路由来源，用于日志与报告（别在别处硬编码字符串）。 */
export const ROUTE_SOURCE = {
  /** 命中当值表 */
  onDuty: "on-duty",
  /** 当值表无条目，回落 config */
  config: "config",
  /** 当值表有条目但全不可路由 → 不投 */
  blocked: "blocked",
  /** 当值表读不到/损坏 → 回落 config（并留痕） */
  configAfterReadError: "config(read-error)",
};

/**
 * 工作区 key 归一化：正斜杠＋小写＋去尾斜杠。
 * 与 server 的 normalizeWorkspaceRoot key、面板 normalizeKey 同口径；匹配一律走它，
 * 绝不用原始路径字符串相等（Windows 大小写/分隔符漂移＝同一目录两把钥匙）。
 *
 * @param {unknown} raw
 * @returns {string}
 */
export function normalizeWsKey(raw) {
  let p = String(raw ?? "").replace(/\\/g, "/").trim();
  while (p.length > 3 && p.endsWith("/")) p = p.slice(0, -1);
  return p.toLowerCase();
}

/**
 * 会话 id 是否形如宿主认可的 id。
 *
 * 只做**形状**判断（`session-` 前缀 + 非空），不校验它是否真存在——
 * 存在性只有宿主知道，桥不猜。形状不对就是不可路由。
 *
 * @param {unknown} value
 * @returns {boolean}
 */
export function isRoutableSessionId(value) {
  return typeof value === "string" && SESSION_SHAPE_RES.dsh.test(value.trim());
}

/**
 * 读 on-duty.json（**只读，任何异常都不抛**）。
 *
 * BOM 坑照旧：PowerShell 5.1 的 `-Encoding UTF8` 会写 BOM，`JSON.parse` 直接抛。
 * 本项目已在桥 state.json、面板 patch、seats.json 三处踩过，这里剥掉再解析。
 *
 * @param {string} file
 * @returns {{doc:object|undefined, reason?:string}}
 */
export function readOnDuty(file) {
  let text;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch (error) {
    const code = error && typeof error === "object" ? error.code : undefined;
    return { doc: undefined, reason: code === "ENOENT" ? "missing" : `read-failed:${String(code ?? error)}` };
  }
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { doc: undefined, reason: "corrupt-json" };
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { doc: undefined, reason: "not-an-object" };
  }
  // P-0 护栏（t-0046 ③）：schema_version **缺失**给显式诊断，不与「版本不匹配/表为空」混在同一文案——
  // 「配错路径」（指到没有 version 字段的文件）与「表为空」在日志里长得一样是本项目老毛病
  if (parsed.schema_version === undefined) {
    return { doc: undefined, reason: "missing-schema_version（疑似配错路径：该文件不是当值表）" };
  }
  const version = Number(parsed.schema_version);
  if (version !== ON_DUTY_SCHEMA_VERSION) {
    return { doc: undefined, reason: `version-mismatch:${String(parsed.schema_version)}` };
  }
  return { doc: parsed };
}

/**
 * 把当值表里的 duty[] 规范化成路由候选（纯函数）。
 *
 * 只做形状校验，不做「这人该不该坐这席」的判定——那是 seats.json 的事（V0–V10），
 * 桥不重复实现编制校验（避免第二个同步点，参见 t-0027 R13 教训）。
 *
 * workspace 提取（当值×工作区维度提案 §2.3）：原样保留 trim 后的字符串；
 * 匹配时由 resolveRoute 走 normalizeWsKey 归一（旧条目无此字段＝undefined，不匹配任何指定工作区）。
 *
 * @param {unknown} duty
 * @returns {{seat:string, seal:string, agentId:string|undefined, tag:string|undefined,
 *            workspace:string|undefined, sessionId:string|undefined, routable:boolean, reason:string}[]}
 */
export function normalizeDuty(duty) {
  if (!Array.isArray(duty)) return [];
  const rows = [];
  for (const raw of duty) {
    if (raw === null || typeof raw !== "object" || Array.isArray(raw)) continue;
    const rec = /** @type {Record<string, unknown>} */ (raw);
    const seat = typeof rec.seat === "string" ? rec.seat.trim() : "";
    const seal = typeof rec.seal === "string" ? rec.seal.trim() : "";
    if (seat === "" && seal === "") continue; // 无身份标识的行无意义

    const rawSession = typeof rec.session_id === "string" ? rec.session_id.trim() : "";
    let routable = false;
    let reason;
    if (rawSession === "") {
      reason = "session_id 缺失";
    } else if (!isRoutableSessionId(rawSession)) {
      reason = `session_id 形状不合法（${rawSession}）`;
    } else {
      routable = true;
      reason = "ok";
    }

    rows.push({
      seat,
      seal,
      agentId: typeof rec.agent_id === "string" && rec.agent_id !== "" ? rec.agent_id : undefined,
      tag: typeof rec.tag === "string" && rec.tag !== "" ? rec.tag : undefined,
      workspace: typeof rec.workspace === "string" && rec.workspace.trim() !== "" ? rec.workspace.trim() : undefined,
      sessionId: rawSession === "" ? undefined : rawSession,
      routable,
      reason,
    });
  }
  return rows;
}

/**
 * 解一轮路由（**纯函数，不碰 IO**——喂合成 doc 即可单测）。
 *
 * `ledgerWorkspace`（当值×工作区维度提案 §2.3，可选）：本账工作区（字符串或字符串数组）。
 * 给了它＝按 workspace 归一化 key 匹配筛选，替换「取首条」策略；不给＝旧行为（向后兼容）。
 *
 * @param {object|undefined} doc on-duty.json 解析后的对象
 * @param {{configSessionId:string, readReason?:string, ledgerWorkspace?:string|string[]}} opts
 * @returns {{
 *   sessionId:string|undefined,
 *   source:string,
 *   note:string,
 *   dutyCount:number,
 *   routable:object[],
 *   skipped:object[],
 *   diagnostics:string[]
 * }}
 */
export function resolveRoute(doc, { configSessionId, readReason, ledgerWorkspace, poolEntries }) {
  /** @type {string[]} */
  const diagnostics = [];

  // ── 表读不到/损坏 ─────────────────────────────────────────────────────
  // 与「空表」区别对待：读不到是异常（可能文件被删/写坏），要留更醒目的诊断。
  // 但**行为一样回落 config**——否则桥会因一个旁挂文件读不到就彻底不投，
  // 那是把「可选优化」变成了「硬依赖」。这点与 seats.json 在 server 侧的处理
  // （不可读就拒绝 checkin）不同，因为桥不投＝任务永远叫不醒，代价更高。
  // P-0/P-b 注意：duty 表缺失而**池有占用**时仍可路由（池路由源兜底，不因全局表缺席而盲）。
  const poolNorm = (Array.isArray(poolEntries) ? poolEntries : []).map((p) => ({
    ...p,
    tag: undefined,
    seal: "pool",
    agentId: undefined,
  }));
  if (doc === undefined && poolNorm.length === 0) {
    const why = typeof readReason === "string" && readReason !== "" ? readReason : "unknown";
    diagnostics.push(`on-duty 不可用（${why}），回落 config.sessionId`);
    return {
      sessionId: configSessionId,
      source: ROUTE_SOURCE.configAfterReadError,
      note: `on-duty 不可用（${why}）`,
      dutyCount: 0,
      routable: [],
      skipped: [],
      diagnostics,
    };
  }

  const duty = doc === undefined ? [] : normalizeDuty(doc.duty);
  // P-b 池路由源并入候选（同席命中 duty 优先——池条目排后，「取首条」/workspace 匹配天然全局优先）
  const routable = [...duty.filter((r) => r.routable), ...poolNorm.filter((p) => p.routable)];
  const skipped = [...duty.filter((r) => !r.routable), ...poolNorm.filter((p) => !p.routable).map((p) => ({ ...p, seat: `池·${p.seat}` }))];
  const totalEntries = duty.length + poolNorm.length;

  // ── ② 有条目但不可路由 → 跳过，**绝不回落** ───────────────────────────
  if (totalEntries > 0 && routable.length === 0) {
    for (const row of skipped) {
      diagnostics.push(`当值条目不可路由：${row.seat || row.seal}（${row.reason}）——跳过，不回落 config`);
    }
    return {
      sessionId: undefined,
      source: ROUTE_SOURCE.blocked,
      note: `${totalEntries} 条当值条目全部不可路由`,
      dutyCount: duty.length,
      routable: [],
      skipped,
      diagnostics,
    };
  }

  // ── ① 无任何条目（duty＋池均空）→ 回落 config + 留痕 ───────────────────
  if (routable.length === 0) {
    diagnostics.push("on-duty 无条目，回落 config");
    return {
      sessionId: configSessionId,
      source: ROUTE_SOURCE.config,
      note: "当值表为空",
      dutyCount: duty.length,
      routable: [],
      skipped: [],
      diagnostics,
    };
  }

  // ── ③ 本账 workspace 匹配（提案 §2.3，t-0036 意见 2）─────────────────
  // 给了本账工作区 → 只认 workspace 归一化 key 命中的可路由条目（两账两席并存时
  // 各账只投自己的 workspace 条目）；**无匹配＝跳过不回落**（blocked）——投错会话
  // 比不投更坏，与「空表回落 config」是两条不同路径，不混用。
  const wantKeys = (Array.isArray(ledgerWorkspace) ? ledgerWorkspace : [ledgerWorkspace])
    .filter((w) => typeof w === "string" && w.trim() !== "")
    .map((w) => normalizeWsKey(w));
  if (wantKeys.length > 0) {
    const matched = routable.filter((r) => r.workspace !== undefined && wantKeys.includes(normalizeWsKey(r.workspace)));
    if (matched.length === 0) {
      diagnostics.push(
        `当值条目无一匹配本账工作区（本账：${wantKeys.join("、")}）——跳过，不回落 config` +
          `（${totalEntries} 条条目中 ${routable.length} 条可路由但 workspace 均不命中）`,
      );
      return {
        sessionId: undefined,
        source: ROUTE_SOURCE.blocked,
        note: `${totalEntries} 条条目无一匹配本账工作区（${wantKeys.join("、")}）`,
        dutyCount: duty.length,
        routable: [],
        skipped,
        diagnostics,
      };
    }
    const pickedWs = matched[0];
    if (matched.length > 1) {
      diagnostics.push(
        `本账工作区命中 ${matched.length} 条可路由条目，取首条 ${pickedWs.seat || pickedWs.seal}（${pickedWs.sessionId}）`,
      );
    }
    const ignored = routable.length - matched.length;
    if (ignored > 0) {
      diagnostics.push(`另有 ${ignored} 条可路由条目 workspace 不匹配本账，已忽略——各账只投自己的 workspace 条目`);
    }
    for (const row of skipped) {
      diagnostics.push(`当值条目不可路由：${row.seat || row.seal}（${row.reason}）——已跳过`);
    }
    return {
      sessionId: pickedWs.sessionId,
      source: ROUTE_SOURCE.onDuty,
      note: `当值命中（workspace=${pickedWs.workspace}）：${pickedWs.seat || pickedWs.seal}${pickedWs.tag !== undefined ? `／${pickedWs.tag}` : ""}`,
      dutyCount: duty.length,
      routable: matched,
      skipped,
      diagnostics,
    };
  }

  // ── 命中当值表（旧调用，未带本账工作区＝旧行为）──────────────────────────
  // 多条目可路由时取**第一条**：P1 阶段当值表本应「一席一条、且桥只认一个会话」
  // （提案 §3 方案 A：多台账→单会话）。多条并存是过渡态，取首条最可预测；
  // 其余留诊断，别静默吞掉。带本账工作区的新调用走上面的 workspace 匹配，不走这里。
  const picked = routable[0];
  if (routable.length > 1) {
    diagnostics.push(
      `当值表有 ${routable.length} 条可路由条目，取首条 ${picked.seat || picked.seal}（${picked.sessionId}）` +
        `；其余 ${routable.length - 1} 条忽略——P1 口径是多台账→单会话`,
    );
  }
  for (const row of skipped) {
    diagnostics.push(`当值条目不可路由：${row.seat || row.seal}（${row.reason}）——已跳过`);
  }

  return {
    sessionId: picked.sessionId,
    source: ROUTE_SOURCE.onDuty,
    note: `当值命中：${picked.seat || picked.seal}${picked.tag !== undefined ? `／${picked.tag}` : ""}`,
    dutyCount: duty.length,
    routable,
    skipped,
    diagnostics,
  };
}

/**
 * 读盘 + 解路由（tick 每轮调它）。P-b 池路由源：busHome 给了就读 identity-pools 占用并入候选。
 *
 * @param {{onDutyPath:string, configSessionId:string, ledgerWorkspace?:string|string[], busHome?:string}} opts
 * @returns {ReturnType<typeof resolveRoute>}
 */
export function loadRoute({ onDutyPath, configSessionId, ledgerWorkspace, busHome }) {
  const { doc, reason } = readOnDuty(onDutyPath);
  const poolEntries = typeof busHome === "string" && busHome !== "" ? readPoolEntries(busHome) : undefined;
  return resolveRoute(doc, { configSessionId, readReason: reason, ledgerWorkspace, poolEntries });
}

/**
 * 读项目池占用为路由候选（P-b 池路由源）。identity-pools/*.json 的 occupancy＝「谁此刻以什么
 * session 在哪个项目当池席」——与 duty 条目同为可路由事实，并入同一候选池做 workspace 匹配。
 * 只读；任何异常回落空数组（池功能缺席＝路由退回纯 duty 表，不是故障）。
 * 自动挂印**不适用**池占用（池休眠随项目整体挂起，提案 §6.6）；写面仅心跳刷新（idle.js）。
 *
 * @param {string} busHome 总线 home（duty.json 所在目录）
 * @returns {{seat:string, sessionId:string|undefined, workspace:string|undefined, routable:boolean, reason:string, fromPool:boolean}[]}
 */
export function readPoolEntries(busHome) {
  const dir = path.join(busHome, "identity-pools");
  let names;
  try {
    names = fs.readdirSync(dir);
  } catch {
    return [];
  }
  const out = [];
  for (const name of names) {
    if (!name.endsWith(".json")) continue;
    let doc;
    try {
      doc = JSON.parse(fs.readFileSync(path.join(dir, name), "utf8"));
    } catch {
      continue; // 坏池文件跳过不抛
    }
    if (doc === null || typeof doc !== "object" || typeof doc.workspace_key !== "string" || !Array.isArray(doc.occupancy)) continue;
    for (const occ of doc.occupancy) {
      if (occ === null || typeof occ !== "object") continue;
      const rawSession = typeof occ.session_id === "string" ? occ.session_id.trim() : "";
      const routable = isRoutableSessionId(rawSession);
      out.push({
        seat: typeof occ.seat === "string" ? occ.seat : "（池席）",
        agentId: typeof occ.agent_id === "string" ? occ.agent_id : undefined, // P-s1 seat 标注用（route 消费方忽略，纯增量）
        sessionId: rawSession === "" ? undefined : rawSession,
        workspace: doc.workspace_key,
        routable,
        reason: routable ? "ok" : rawSession === "" ? "session_id 缺失" : `session_id 形状不合法（${rawSession}）`,
        fromPool: true,
      });
    }
  }
  return out;
}

/**
 * 默认当值表路径（**全局文件，非 per-workspace** —— 提案 §3.1）。
 *
 * P-0 表单化切换（t-0047）：默认读 **duty.json**（P2 单表权威——server 写、迁移后桥也写）；
 * 旧 `on-duty.json` 已由 server 启动时并集迁移并改名 `.migrated-on-duty.json` 退役。
 * 函数名保留 defaultOnDutyPath（config.onDutyPath 兼容字段同源），语义＝「当值表路径」。
 *
 * 注意：总线 home 是 `~/.agent-bus`，**不是** DSH home。桥的 stateDir 落在 DSH 下，
 * 但当值表属于**总线**的全局状态（与 principals/seats/workspaces 同目录），
 * 故走 `AGENT_BUS_HOME` 或 `~/.agent-bus`，与面板 `defaultHome()` 同口径。
 *
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {string}
 */
export function defaultOnDutyPath(env = process.env) {
  const fromEnv = typeof env.AGENT_BUS_HOME === "string" ? env.AGENT_BUS_HOME.trim() : "";
  const busHome = fromEnv !== "" ? fromEnv : path.join(os.homedir(), ".agent-bus");
  return path.join(busHome, "duty.json");
}

/**
 * 委派身份真据解析（t-0157 复检 P1-乙/P3-2 修）：session_tag → 席位显示名。
 * duty tag（全局席，ws 无关）优先 → 池席名/池 tag 次之；**agent_id 维度强制**（P1-乙：他人
 * 同名 tag 不冒认）；未解析 → null 不标（P3-2 口径定案：宁缺毋错——「原 tag 兜底」废止，
 * 与「无真据不标」两句合一）。纯函数可单测（route.test.mjs）。
 * @param {{dutyRows?: Array<object>, poolEntries?: Array<object>, tag: string, agentId: string}} input
 * @returns {string|null}
 */
export function seatNameOfTag({ dutyRows = [], poolEntries = [], tag, agentId }) {
  if (typeof tag !== "string" || tag === "" || typeof agentId !== "string" || agentId === "") return null;
  for (const d of dutyRows) {
    if (d && d.tag === tag && d.agent_id === agentId) return String(d.seat || d.tag);
  }
  for (const e of poolEntries) {
    if (e && (e.tag === tag || e.seat === tag) && e.agentId === agentId) return String(e.seat || e.tag);
  }
  return null;
}
