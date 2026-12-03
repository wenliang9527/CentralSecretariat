// idle.js — 桥侧自动挂印（上朝制 P-b，《项目热插拔与上朝制提案-v1》§2.2）
//
// 一句话：**桥每轮 tick 顺手判「哪些当值条目已经失位」，把它们移进 superseded**
// ——把「KEYuser 红点挂 3 小时靠中书人肉发现」变成机器判定（提案 §1 动机 2）。
//
// ── 判据矩阵（t-0040 P0 定案，取参议建议 B：死会话探活 + 桥自造心跳 双判据）────
//   ① `session_id` 缺失/null → 挂印（今天 KEYuser 红点正主）；
//   ② `sess_*`（zcode 格式）或其他不可探活形状 → 心跳判据豁免，只报警不挂印
//      （t-0025「无法验证 ≠ 验证失败」：账级心跳是唯一证据时用它判死＝推翻该原则——t-0044 须改 2）。
//      2026-12-03 失位闸个体化后细分化：个体源（last_active_ms）可用时 ③-a 先行定判（形状无关），
//      个体超时同样挂印（第二证据补齐了「唯一证据」缺口）；个体源不可用才维持整条豁免原语义；
//   ③ `session-*`（DSH 格式，可探活）→ 失位心跳**双源定判**（失位闸个体化修向，2026-12-03）——
//      ③-a 个体源优先：principals.json 里该条目 agent_id 的 `last_active_ms`（server 权威，
//      业务事件 emit 落行才刷——bus_status 读操作与 canary 探针续不了命）超阈值 → 挂。修的病＝
//      账级心跳被「同账他人活性」架空（御史实证 2026-12-02：kimi-demo 台账最后活动 22h+ 而条目
//      不清——bridge_seen_at 按**账**刷新（本工作区任何人产生 task.*/agent.* 事件就全员续命），
//      高活性工作区里桥扫描批/值守器自己就在产事件 → 五席同值 → 个体失位永不超时。个体活动
//      时刻是失位的本征信号：失位会话不再干总线活，last_active 停止前进、年龄自然累积）；
//      ③-b 账级源回落：principals 册查无此人/无业务活动记录/册不可读 → 用旧 `bridge_seen_at`
//      心跳判据（行为＝个体化之前，向后兼容）；册可读但查无此人＝异常态，alarm 留痕一次
//      （指纹去重防噪）。心跳未超时才探活（probeSessionHandle）：
//      conclusive 死亡码（*not*found* 系）→ 挂印；探活成功 → 不挂；其他失败码
//      （no-session-controller / resolve-threw / bad-handle…）＝无法验证 → 只报警不挂印；
//   ④ **不在本桥盯防面（`inWatched === false`）的条目整条不参与判定**（t-0044 须改 1，
//      §2.5「无桥工作区永不自动挂印」的代码化——「我没看见」不是「它不动」，只报警留痕）。
//   ⓪ **全局编制席豁免（2026-11-20 御批「全局身份不需要自动挂印」）**：seats.json
//      seats[] 里 resident:true 的席（右相/左相/御史）是常设编制不是会话工位——心跳超时
//      只是「没在干活」，探活死亡只是「这台车不在」，都不等于「宰相府裁撤」；判挂一律降
//      keep＋报警，**失位出口＝本人 bus_checkout／常政明旨，机器不代行人事**（与「全局编制
//      变更须常政单独明旨」同构）。名单不可读 → 本轮阻断一切挂印（「看不懂的名单不挂印」，
//      t-0025 家法同源），聚合报警一条。
//
//   判定顺序＝④盯防面外整条跳过（最前，见 sweep）→ ①缺失 → ②形状豁免 → ③个体/账级心跳→探活
//   （仅 DSH 形状）→ ⓪编制映射（终判降级：retire→keep＋报警，包装在 judgeDutyEntry）。
//   心跳维护：桥见到该条目对应工作区有新业务事件（task.*／agent.*，bus.* 不算）即刷新
//   `bridge_seen_at`；首见条目补初值（桥见到你＝你在朝）→ 部署首轮零误挂（6h 宽限）。
//   残余误伤面＝名单外条目（访客并记等）DSH 形状活着但纯本地干活超 6h（显式登记，代价＝重新点卯）。
//
// ── 写盘纪律（t-0040 技术约束 3.1，逐条落实）────────────────────────────────
//   · **读-改-写保留未知字段**：只增改 superseded[] 与 bridge_seen_at，其余原样保留
//     （现状条目带 session/workspace/acting/superseded_reason 等自由字段，静默丢字段
//     ＝ t-0039 硬约束 3 同型病）；
//   · 临时文件 + rename 原子写（照抄 state.js saveState 姿势）；
//   · 写前 `.bak`（改前留底纪律）；
//   · 只在**有变化**时写盘（30s 一轮，无变化不磨盘）。
//
// ── 与 server 的边界（P-0 起改写：两写者同表，靠双端 mtime 护栏共存）──────────
//   P-0 表单化后桥读写的都是 `duty.json`（P2 单表权威，server 的 opCheckin/挂印退役 P1）；
//   server 侧有「写前 mtime 护栏＋操作前 reload」（bus.ts reloadDutyIfChanged／DUTY_CONCURRENT_WRITE），
//   **桥侧对称护栏见 sweepOnDuty**（读时记 mtime、写前比对，变了放弃本轮写——读-改-写窗口含
//   逐条 await probe 的秒级往返，无护栏则桥的 rename 会把 server 整表覆盖回读时旧态）。
import fs from "node:fs";
import path from "node:path";
import { readOnDuty, ON_DUTY_SCHEMA_VERSION, normalizeWsKey, isRoutableSessionId } from "./route.js";
import { probeSessionHandle } from "./bridge.js";

/** 心跳超阈值默认 6h（提案 §2.2 定案初值；可经 config.idleThresholdMs 调）。 */
export const DEFAULT_IDLE_THRESHOLD_MS = 6 * 60 * 60 * 1000;
/** bridge_observed_at 刷新粒度（软项①粗粒度化 t-0142）：纯在场证明无须逐 tick 写。 */
export const OBSERVED_GRANULARITY_MS = 10 * 60 * 1000;

/** 自动挂印的落款（superseded_by），事后审计「这条是谁挂的」用。 */
export const RETIRED_BY = "bridge-idle";

/** superseded 保留上限（t-0044 一般 3）：最新的在尾部，超限裁头。 */
const MAX_SUPERSEDED = 200;

/** 文件签名 mtime+size（读不到 → null）——对称护栏的比对基准。只比 mtime 会漏「同毫秒内的写入」
 * （实测：探活回调与 sweep 读间隔 <1ms 时 mtimeMs 相同），补 size 后同毫秒写入也必被察觉。 */
function statMtimeOf(file) {
  try {
    const st = fs.statSync(file);
    return `${Math.floor(st.mtimeMs)}:${st.size}`;
  } catch {
    return null;
  }
}

/**
 * 探活失败码是否**确凿**意味着会话已死。
 *
 * 只有 `*not*found`（sessionNotFound / session-not-found / agent-not-found…）算确凿——
 * 宿主明确说「查无此会话」。no-session-controller／resolve-threw／bad-handle 都只是
 * 「桥这边没能力问」，不是「会话不在了」：按 t-0025「无法验证 ≠ 验证失败」，不挂。
 *
 * @param {unknown} code
 * @returns {boolean}
 */
export function isConclusiveDeath(code) {
  return typeof code === "string" && /not[-_ ]?found/i.test(code);
}

/**
 * 读 server 身份册的个体活动时刻：principals.json principals[] → Map<agent_id, last_active_ms>。
 *
 * 失位闸个体化的数据源（2026-12-03）：**last_active_ms＝最后一次业务事件（emit 落行）时刻**，
 * server 权威、桥只读投影——与 loadGlobalSeats 同款「清单为唯一真相源，桥不私藏」架构姿势。
 * 刻意不吃 last_seen_ms：它刷在每次总线调用含读操作，canary --live 用他席 token 连 MCP 就会
 * 把死会话刷活（每日值守巡检＝架空换宿主复发）；业务事件只有真会话干活动作才产生（bus_status
 * 读操作不进事件流）。读不到册 → null（调用方回落账级心跳判据，行为＝个体化之前）；在册但无
 * last_active_ms（部署后从未产业务事件）→ 不入 Map（判定层按「缺席」回落留痕）。
 *
 * @param {string} busHome 总线 home（principals.json 所在，与 duty.json 同层）
 * @returns {Map<string,number>|null} null＝册不可读（缺失/损坏）——**静默回落**账级判据
 *   （行为不变，不添噪音）；Map＝个体源可用（查无此人由判定层 alarm 留痕）。
 */
export function loadAgentSeen(busHome) {
  let text;
  try {
    text = fs.readFileSync(path.join(busHome, "principals.json"), "utf8");
  } catch {
    return null;
  }
  try {
    const doc = JSON.parse(text.replace(/^\uFEFF/, ""));
    const list = Array.isArray(doc?.principals) ? doc.principals : [];
    const out = new Map();
    for (const p of list) {
      if (p !== null && typeof p === "object" && typeof p.agent_id === "string" && p.agent_id !== "" && Number.isFinite(p.last_active_ms)) {
        out.set(p.agent_id, p.last_active_ms);
      }
    }
    return out;
  } catch {
    return null;
  }
}

/**
 * 判一个当值条目该不该挂印——核心判定（**纯函数**——探活结果由调用方喂进来，便于单测）。
 * 不知编制名单；全局编制豁免的终判降级见 judgeDutyEntry 包装层。
 *
 * @param {object} entry on-duty.json duty[] 里的一条（原样对象）
 * @param {{now:number, idleThresholdMs:number, probeResult?:{ok:boolean, code?:string, detail?:string},
 *           agentSeen?:Map<string,number>|null}} ctx agentSeen＝loadAgentSeen 投影（null＝册不可读，
 *   静默回落账级）；undefined＝未提供（同 null，向后兼容旧调用方/单测）
 * @returns {{verdict:"keep"|"retire", reason?:string, alarm?:string}}
 *   alarm＝「不挂但要人看见」的条目（形状不认识／探活不可验证），由调用方按指纹去重后落日志。
 */
function judgeDutyEntryCore(entry, { now, idleThresholdMs, probeResult, agentSeen }) {
  const seat = typeof entry?.seat === "string" && entry.seat !== "" ? entry.seat : typeof entry?.seal === "string" ? entry.seal : "（无席位名）";
  const rawSession = typeof entry?.session_id === "string" ? entry.session_id.trim() : "";

  // ① session_id 缺失 → 挂（判据最便宜、也最确定：桥本就不可路由它）
  if (rawSession === "") {
    return { verdict: "retire", reason: `${seat}：session_id 缺失（会话失位）——桥自动挂印` };
  }

  // ③-a 个体源判据（失位闸个体化修向 2026-12-03）——**形状无关**，放在形状豁免（②）之前：
  //     server 权威的业务事件时刻（last_active_ms，emit 落行才刷——bus_status 读操作与 canary
  //     探针续不了命）是独立于宿主探活的第二证据，把判据②「整条豁免心跳判据」的前提（桥自造
  //     账级心跳是唯一证据）补齐了——个体源可用时 kimi/zcode 形状条目同样适用（御史原景
  //     session_dbfd 形状 43h 失位由此可达）；个体源不可用时②维持原语义（t-0025：
  //     无法验证≠验证失败）。病理全述见文件头判据矩阵。
  const agentKey = typeof entry?.agent_id === "string" && entry.agent_id !== "" ? entry.agent_id : null;
  const seenMs = agentKey !== null && agentSeen instanceof Map ? agentSeen.get(agentKey) : undefined;
  const hours = Math.round(idleThresholdMs / 3600000);
  let fallbackAlarm;
  if (Number.isFinite(seenMs)) {
    if (now - seenMs > idleThresholdMs) {
      return {
        verdict: "retire",
        reason: `${seat}：休眠超时自动失位（台账个体活动超 ${hours}h，agent=${agentKey}）——桥自动挂印（上朝/点卯唤醒）`,
      };
    }
    // 个体活跃：账级嫌疑解除（同账他人活性续不了个体的命）。形状豁免条目由下方② return
    // keep＋形状 alarm（探活本就不做）；DSH 形状直落探活（④）。
  } else if (agentKey !== null && agentSeen instanceof Map) {
    // ③-b 个体源缺席（册可读但查无此人/无业务活动记录）＝异常态：留痕随 DSH 判定带出；
    //     形状豁免条目维持②原语义（kimi/zcode 只报形状 alarm——探活豁免语义优先，且判据
    //     行为＝现行为，无决策影响）。
    fallbackAlarm = `${seat}：个体活动源缺席（principals 册查无 agent=${agentKey} 或其无业务活动记录）——回落账级心跳判据`;
  }
  // agentSeen 非 Map（册不可读/未提供）→ 静默回落账级：行为＝个体化之前，不添噪音

  // ② 不可探活形状（zcode 的 sess_* 等）→ 心跳判据豁免（账级源不可作唯一证据判死，
  //    t-0025／t-0044 须改 2）。个体源可用时上方 ③-a 已先行定判——到这里还 keep 的形状豁免
  //    条目＝个体活跃（或源缺席），探活本就不做，只报警。
  if (!isRoutableSessionId(rawSession)) {
    return {
      verdict: "keep",
      alarm: `${seat}：session_id 形状不认识（${rawSession}），本桥不探活——路由由 kimi/zcode 专用通道承接（如启用），不挂印（心跳判据不适格）`,
    };
  }

  // ③-b' DSH 形状：账级源回落判据（bridge_seen_at）——个体源不可用时的数据源；
  //    个体源可用但未超时的条目已解除账级嫌疑，不再重复判账级（避免「个体活跃却被
  //    被人续命的旧账级心跳误挂」的倒挂）。
  if (!Number.isFinite(seenMs)) {
    const seenAt = Date.parse(typeof entry?.bridge_seen_at === "string" ? entry.bridge_seen_at : "");
    if (Number.isFinite(seenAt) && now - seenAt > idleThresholdMs) {
      const absent = agentKey !== null && agentSeen instanceof Map ? `，个体源缺席（册查无 agent=${agentKey}）` : "";
      return {
        verdict: "retire",
        reason: `${seat}：休眠超时自动失位（bridge_seen_at 心跳超 ${hours}h${absent}）——桥自动挂印（上朝/点卯唤醒）`,
      };
    }
  }

  // ④ 探活判死（个体/账级心跳均未超时才走到这；NotFound 一锤定音，其余失败码＝无法验证）
  if (probeResult === undefined) {
    // 调用方没喂探活结果（单测或探活被跳过）——不猜，视为「无法验证」
    return { verdict: "keep", alarm: fallbackAlarm ?? `${seat}：未探活（无探活结果）——不挂印` };
  }
  if (probeResult.ok === true) {
    return fallbackAlarm !== undefined ? { verdict: "keep", alarm: fallbackAlarm } : { verdict: "keep" };
  }
  if (isConclusiveDeath(probeResult.code)) {
    return { verdict: "retire", reason: `${seat}：会话探活 ${probeResult.code}（session=${rawSession}）——桥自动挂印` };
  }
  return {
    verdict: "keep",
    // 探活失败码文本优先（更具体——说明本轮为何不挂）；fallbackAlarm 只在探活成功/未探活时带出
    alarm: `${seat}：探活不可验证（${probeResult.code ?? "unknown"}: ${probeResult.detail ?? ""}）——无法验证≠验证失败，不挂印`,
  };
}

/**
 * 判一个当值条目该不该挂印（含全局编制豁免，2026-11-20 御批）。
 *
 * `globalSeat=true`（编制名单命中）时核心判定若判挂，一律降为 keep＋报警——
 * 机器不代行人事；原判理由保留在报警文本里（可观测），失位出口写明。
 *
 * @param {object} entry on-duty.json duty[] 里的一条（原样对象）
 * @param {{now:number, idleThresholdMs:number, probeResult?:{ok:boolean, code?:string, detail?:string},
 *           agentSeen?:Map<string,number>|null, globalSeat?:boolean}} opts globalSeat＝该席在全局编制名单（seats.json resident:true）里
 * @returns {{verdict:"keep"|"retire", reason?:string, alarm?:string}}
 */
export function judgeDutyEntry(entry, opts = {}) {
  const judged = judgeDutyEntryCore(entry, opts);
  if (opts === null || typeof opts !== "object" || opts.globalSeat !== true || judged.verdict !== "retire") {
    return judged;
  }
  const seat =
    typeof entry?.seat === "string" && entry.seat !== ""
      ? entry.seat
      : typeof entry?.seal === "string"
        ? entry.seal
        : "（无席位名）";
  return {
    verdict: "keep",
    alarm: `${seat}：全局编制席不自动挂印（机器不代行人事）——原判「${judged.reason ?? ""}」；失位出口＝本人 bus_checkout／常政明旨`,
  };
}

/**
 * 读全局编制席名单：seats.json seats[] 里 resident:true 的席名（右相/左相/御史）。
 *
 * 为什么按 resident 判而不是硬编码席名——批 0 的教训（t-0115：V6 硬编码「参议」，
 * 更名即断）：编制以清单为唯一真相源，桥只投影不私藏。
 *
 * BOM 坑照旧（route.readOnDuty 同款）：剥 \uFEFF 再解析。
 *
 * @param {string} busHome 总线 home（seats.json 所在目录，与 duty.json 同层）
 * @returns {Set<string>|null} null＝名单不可读（缺失/损坏）——调用方须**阻断挂印**而非照旧
 *   （挂印是破坏性动作，无法核编制时不许下手；「看不懂的名单不挂印」同「看不懂的表不改」）
 */
export function loadGlobalSeats(busHome) {
  let text;
  try {
    text = fs.readFileSync(path.join(busHome, "seats.json"), "utf8");
  } catch {
    return null;
  }
  try {
    const doc = JSON.parse(text.replace(/^\uFEFF/, ""));
    const seats = Array.isArray(doc?.seats) ? doc.seats : [];
    const out = new Set();
    for (const s of seats) {
      if (s !== null && typeof s === "object" && s.resident === true && typeof s.seat === "string" && s.seat !== "") {
        out.add(s.seat);
      }
    }
    return out;
  } catch {
    return null;
  }
}

/**
 * 跑一轮挂印清扫：读 on-duty.json → 刷心跳 → 逐条判定 → 有变化才原子写回。
 *
 * @param {object} params
 * @param {string} params.onDutyPath 当值表路径（config.onDutyPath）
 * @param {{key:string, name:string}[]} params.ledgers 本桥盯的账（workspace 归一化 key 匹配用）
 * @param {Set<string>} params.businessLedgerKeys 本轮出现过 task.*／agent.* 事件的账 key
 * @param {Set<string>} [params.globalSeats] 全局编制席名单（显式入参优先，测试/未来接线用）；
 *   缺省时现读 duty 同目录 seats.json（loadGlobalSeats）——读不到 → 本轮阻断一切挂印
 * @param {Map<string,number>} [params.agentSeen] 个体活动时刻投影（loadAgentSeen 形态，失位闸
 *   个体化 2026-12-03；显式入参优先，测试/未来接线用）。缺省时现读 duty 同目录 principals.json
 *   ——读不到 → null＝静默回落账级心跳判据（行为＝个体化之前）
 * @param {number} params.idleThresholdMs
 * @param {number} params.now 本轮起始时刻（Date.now() 口径）
 * @param {(host:object, sessionId:string)=>Promise<object>} [params.probe] 默认 probeSessionHandle
 * @param {object} params.host 宿主上下文（透传给探活）
 * @param {(line:string)=>void} [params.log]
 * @returns {Promise<{changed:boolean, reason?:string, retired:{seat:string,sessionId:string|null,reason:string}[],
 *                     refreshed:number, initialized:number, alarms:{seat:string,text:string}[],
 *                     dutyLeft:number, supersededCount:number}>}
 *   reason＝没清扫的原因（表不可读／版本不认识等），给日志；changed＝是否写了盘。
 */
export async function sweepOnDuty({
  onDutyPath,
  ledgers,
  businessLedgerKeys,
  globalSeats,
  agentSeen,
  idleThresholdMs = DEFAULT_IDLE_THRESHOLD_MS,
  now,
  probe = probeSessionHandle,
  host,
  log = () => {},
}) {
  const noop = { changed: false, retired: [], refreshed: 0, initialized: 0, alarms: [], dutyLeft: 0, supersededCount: 0 };
  const { doc, reason } = readOnDuty(onDutyPath);
  if (doc === undefined) {
    // 表读不到/损坏/版本不认识：**不碰**。看不懂的表不改——改了才是事故。
    if (reason !== "missing") log(`[agent-bus-bridge] 挂印清扫跳过：当值表不可用（${reason}）`);
    return { ...noop, reason };
  }
  // 对称 mtime 护栏基线（t-0047 新发现 2）：读时记、写前比——变了说明 server 在读-写窗口内写过，
  // 本轮放弃（下一轮 30s 重来），不把 server 的整表覆盖回读时旧态
  const mtimeAtRead = statMtimeOf(onDutyPath);

  // ── 全局编制豁免名单（2026-11-20 御批「全局身份不需要自动挂印」，判据矩阵 ⓪）──
  // 显式入参优先；缺省现读 seats.json。名单不可读 → rosterUnknown → 本轮阻断一切挂印
  // （破坏性动作无法核编制时不许下手），判挂条目保留并聚合报警一条（指纹去重靠 tick 层）。
  const roster = globalSeats instanceof Set ? globalSeats : loadGlobalSeats(path.dirname(onDutyPath));
  const rosterUnknown = roster === null;
  const isGlobalSeat = (seatName) => !rosterUnknown && roster.has(seatName);
  // 个体活动时刻投影（失位闸个体化 2026-12-03）：显式入参优先，缺省现读同层 principals.json；
  // 册不可读 → null → 判定层静默回落账级心跳（行为＝个体化之前）
  const seenMap = agentSeen instanceof Map ? agentSeen : loadAgentSeen(path.dirname(onDutyPath));
  let blockedRetires = 0;

  // 条目带的是 workspace（工作区根），账本键是 busDir——两把钥匙都得收，
  // 归一化后映射回 ledgerKey（业务事件集合以 ledgerKey 计），否则心跳永远刷不上。
  const watched = new Map(); // wsKey(归一) -> ledgerKey
  for (const l of Array.isArray(ledgers) ? ledgers : []) {
    for (const candidate of [l.workspaceRoot, l.busDir, l.key]) {
      if (typeof candidate !== "string" || candidate === "") continue;
      const k = normalizeWsKey(candidate);
      if (!watched.has(k)) watched.set(k, l.key);
    }
  }
  const business = businessLedgerKeys instanceof Set ? businessLedgerKeys : new Set();
  const duty = Array.isArray(doc.duty) ? doc.duty.filter((d) => d !== null && typeof d === "object" && !Array.isArray(d)) : [];
  const superseded = Array.isArray(doc.superseded) ? doc.superseded.slice() : [];

  /** @type {{seat:string,sessionId:string|null,reason:string}[]} */
  const retired = [];
  const alarms = [];
  const keep = [];
  let refreshed = 0;
  let initialized = 0;

  for (const entry of duty) {
    const seat = typeof entry.seat === "string" && entry.seat !== "" ? entry.seat : entry.seal ?? "（无席位名）";
    const wsKey = typeof entry.workspace === "string" && entry.workspace.trim() !== "" ? normalizeWsKey(entry.workspace) : null;
    const ledgerKeyOfEntry = wsKey !== null ? watched.get(wsKey) : undefined;
    const inWatched = ledgerKeyOfEntry !== undefined;

    // ④ 盯防面外的条目整条不判定（t-0044 须改 1，§2.5「无桥工作区永不自动挂印」的代码化）：
    //    桥看不见这本账 → 永远刷不了它的心跳 → 让心跳判据对它生效＝「我没看见」当成「它不动」
    //    的自证式误杀。不初始化不刷新不判定，只报警留痕（§2.5「如实登记」）。
    if (!inWatched) {
      keep.push(entry);
      alarms.push({ seat, text: `${seat}：workspace（${wsKey ?? "无"}）不在本桥盯防面——不参与挂印判定（无桥工作区永不自动挂印）` });
      continue;
    }

    // 心跳维护（先于判定：本轮有业务事件的账，其条目心跳先刷新，判据 ② 就不会误开）
    const seenRaw = typeof entry.bridge_seen_at === "string" ? entry.bridge_seen_at : "";
    if (seenRaw === "" || !Number.isFinite(Date.parse(seenRaw))) {
      entry.bridge_seen_at = new Date(now).toISOString();
      initialized += 1;
    } else if (inWatched && business.has(ledgerKeyOfEntry)) {
      entry.bridge_seen_at = new Date(now).toISOString();
      refreshed += 1;
    }

    // 探活只对「形状合法且心跳未超时」的条目做（便宜的判据先走，见文件头判定顺序）；
    // 个体源超时同样跳过探活（判据已定挂——同「心跳是活跃度证据，探活不必做」语义）
    const rawSession = typeof entry.session_id === "string" ? entry.session_id.trim() : "";
    let probeResult;
    if (rawSession !== "" && isRoutableSessionId(rawSession)) {
      const seenAt = Date.parse(typeof entry.bridge_seen_at === "string" ? entry.bridge_seen_at : "");
      const entryAgentKey = typeof entry.agent_id === "string" && entry.agent_id !== "" ? entry.agent_id : null;
      const entrySeenMs = entryAgentKey !== null && seenMap instanceof Map ? seenMap.get(entryAgentKey) : undefined;
      const staleLedger = Number.isFinite(seenAt) && now - seenAt > idleThresholdMs;
      const staleAgent = Number.isFinite(entrySeenMs) && now - entrySeenMs > idleThresholdMs;
      if (!staleLedger && !staleAgent) probeResult = await probe(host, rawSession).catch((error) => ({ ok: false, code: "probe-threw", detail: String(error) }));
    }

    const judged = judgeDutyEntry(entry, { now, idleThresholdMs, probeResult, agentSeen: seenMap, globalSeat: isGlobalSeat(seat) });
    if (judged.alarm !== undefined) alarms.push({ seat, text: judged.alarm });
    if (judged.verdict === "retire") {
      if (rosterUnknown) {
        // 名单不可读 → 挂印阻断：本条保留，聚合报警（挂印是破坏性动作，无法核编制时不许下手）
        blockedRetires += 1;
        keep.push(entry);
        continue;
      }
      retired.push({ seat, sessionId: rawSession === "" ? null : rawSession, reason: judged.reason ?? "" });
      superseded.push({ ...entry, superseded_reason: judged.reason ?? "桥自动挂印", superseded_at: new Date(now).toISOString(), superseded_by: RETIRED_BY });
    } else {
      keep.push(entry);
    }
  }

  if (blockedRetires > 0) {
    alarms.push({
      seat: "（清扫）",
      text: `挂印阻断：编制名单不可读（seats.json 缺失或损坏）——本轮 ${blockedRetires} 条判挂全部保留（无法验证编制时不挂印）`,
    });
  }

  const changed = retired.length > 0 || refreshed > 0 || initialized > 0;
  if (!changed) {
    return { ...noop, alarms, dutyLeft: duty.length, supersededCount: superseded.length };
  }

  // 写盘三件套：.bak → 临时文件 → rename（t-0040 3.1；saveState 同款姿势）
  // superseded 设保留上限（t-0044 一般 3）：P1 文件态每挂一次长一条，不设限＝单调膨胀；
  // 取最近 200 条（最新的在尾部，slice(-N) 保尾）；迁移 P2 后由 server 归一化接管。
  const cappedSuperseded = superseded.length > MAX_SUPERSEDED ? superseded.slice(-MAX_SUPERSEDED) : superseded;
  // 写前比对（对称护栏；读不到基线＝文件在读后被删，照样放弃本轮，下轮重来）
  const mtimeNow = statMtimeOf(onDutyPath);
  if (mtimeAtRead !== null && mtimeNow !== mtimeAtRead) {
    log(`[agent-bus-bridge] 挂印清扫放弃本轮写：当值表在读-写窗口内被其他进程（server）更新——下轮重来（P-0 对称护栏）`);
    return { ...noop, reason: "mtime-changed-giveup", alarms, dutyLeft: duty.length, supersededCount: superseded.length };
  }
  try {
    const dir = path.dirname(onDutyPath);
    fs.mkdirSync(dir, { recursive: true });
    try {
      fs.copyFileSync(onDutyPath, `${onDutyPath}.bak`);
    } catch {
      /* 首次写盘时源文件可能尚不存在（读到了内存 doc 但 copy 失败）——不阻塞主写 */
    }
    const next = { ...doc, duty: keep, superseded: cappedSuperseded };
    const tmp = `${onDutyPath}.tmp-${process.pid}`;
    fs.writeFileSync(tmp, JSON.stringify(next, null, 2) + "\n", "utf8");
    fs.renameSync(tmp, onDutyPath);
  } catch (error) {
    const detail = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
    log(`[agent-bus-bridge] 挂印清扫写盘失败（当值表未改动生效）：${detail}`);
    return { ...noop, reason: `write-failed:${detail}`, dutyLeft: duty.length, supersededCount: superseded.length };
  }

  for (const r of retired) log(`[agent-bus-bridge] 挂印：${r.reason}`);
  return {
    changed: true,
    retired,
    refreshed,
    initialized,
    alarms,
    dutyLeft: keep.length,
    supersededCount: cappedSuperseded.length,
  };
}

/** 当值表协议版本再出口（tick/index 引用判断用；与 route.js 同源，防漂移）。 */
export { ON_DUTY_SCHEMA_VERSION };

// ── 池心跳（P-b 池路由源配套；《项目身份池与会话级身份提案-v1》§3 桥行）────────
// 池 occupancy 的 bridge_seen_at 与 duty 条目同用途（路由活跃度可观测），但**自动挂印不适用**
// （池休眠随项目整体挂起，§6.6——占用可见＋显式接印，无 idle 判定）。写面仅心跳刷新；
// 签名护栏与 duty 同款（读-写窗口防覆盖 server/别的写者）。

/**
 * 刷池心跳＋池占用探活（#4，御批 2026-11-21）：本轮有业务事件的账，其对应池文件的
 * occupancy 全员刷新 bridge_seen_at；并对每个占用条目做会话探活（occupant 级失位信号）。
 * 只在确有刷新时写盘（签名护栏＋原子写＋.bak 同款纪律）；无池目录＝零操作。
 * @param {object} params
 * @param {string} params.busHome 总线 home（identity-pools 所在）
 * @param {Set<string>} params.observedWsKeys 本轮桥盯防面（扫描过）的账 workspace 归一化 key 集合
 * @param {Set<string>} params.businessSeenWsKeys 本轮真有 task.* 或 agent.* 业务动静的账归一化 key 集合
 * @param {number} params.now
 * @param {(host:object, sessionId:string)=>Promise<object>} [params.probe] 默认 probeSessionHandle
 * @param {object} params.host 宿主上下文（透传给探活）
 * @param {(line:string)=>void} [params.log]
 * @returns {Promise<{changed:boolean, poolsTouched:number, alarms:{seat:string,text:string}[]}>}
 *   alarms＝池占用陈旧报警（#2）＋占用会话探活死亡报警（#4）。**双时间戳语义（左相 t-0136 R1 甲案）**：
 *   · bridge_seen_at＝桥上次见到该池工作区**业务动静**的时刻——只在 businessSeenWsKeys 轮刷新，
 *     「业务静默时长」才可累积（首版每轮刷新＝age 恒 0＝报警只报一次后永久静默，P0 实锤）；
 *   · bridge_observed_at＝桥见到该池**当前**的时刻（盯防面在即刷，纯在场证明）。
 *   陈旧判据＝bridge_seen_at 超 6h（与 duty 心跳阈值同源）＋占用仍挂 → 报警不挂（§6.6 不自动挂池）。
 *   无 bridge_seen_at 的条目不报（池从未有过业务动静＝无基线）。
 *
 *   【#4 占用探活（occupant 级）】工作区级陈旧报警（#2）看不出「同工作区他者活跃而特定占用者
 *   已死」——补逐占用探活：仅 DSH 形状可探（sess_* 形状豁免，同 duty 判据 3「无法验证≠验证失败」），
 *   **确凿死亡（not-found 系）→ 报警**；探活不可验证（probe-threw 等非 conclusive 失败码）不报
 *   （#2 工作区级报警已覆盖静默面，逐轮「没法问」报警是噪音）。**只报不清场**：占用的清理出口
 *   仍是接印方 bus_checkout（§6.6 桥不自动挂池——御批批的是「探」这个信号，不是「挂」这个动作，
 *   显式接印原则在动作面上原样保留）。无 session_id 的占用不探（#2 兜底）。 */
export async function sweepPoolHeartbeats({ busHome, observedWsKeys, businessSeenWsKeys, now, idleThresholdMs = DEFAULT_IDLE_THRESHOLD_MS, probe = probeSessionHandle, host, log = () => {} }) {
  const dir = path.join(busHome, "identity-pools");
  const staleAlarms = [];
  let names;
  try {
    names = fs.readdirSync(dir);
  } catch {
    return { changed: false, poolsTouched: 0, alarms: [] }; // 无池目录＝池功能未启用，零操作
  }
  // 入参自防（双层防御之二）：契约「归一化 key 集合」——tick 调用侧已归一化，此处兜底防再违约
  // （P1 实锤：Windows 大小写失配致池心跳上线以来零触达）。
  const observed = new Set([...(observedWsKeys instanceof Set ? observedWsKeys : [])].map((k) => normalizeWsKey(k)));
  const bizSeen = new Set([...(businessSeenWsKeys instanceof Set ? businessSeenWsKeys : [])].map((k) => normalizeWsKey(k)));
  let poolsTouched = 0;
  for (const name of names) {
    if (!name.endsWith(".json")) continue;
    const file = path.join(dir, name);
    let doc;
    try {
      doc = JSON.parse(fs.readFileSync(file, "utf8"));
    } catch {
      continue;
    }
    // 签名护栏基线＝**读后即取样**（t-0142 反核 A：原 sig0 写前才取样，#4 探活的逐占用 await 把
    // 「读 doc→取样」窗口拉宽到毫秒级——server 在窗口内写池（opCheckin/opCheckout）会被旧 doc
    // 覆盖丢更新。duty sweep 同款全窗口姿势：读后记基线、写前比对。）
    const mtimeAtRead = statMtimeOf(file);
    if (doc === null || typeof doc !== "object" || typeof doc.workspace_key !== "string" || !Array.isArray(doc.occupancy)) continue;
    const wsKey = normalizeWsKey(doc.workspace_key);
    if (!observed.has(wsKey) && !bizSeen.has(wsKey)) continue;
    const stamp = new Date(now).toISOString();
    let touched = false;
    const wsShort = String(doc.workspace_key ?? "").split("/").filter(Boolean).pop() ?? String(doc.workspace_key ?? "");
    for (const occ of doc.occupancy) {
      if (occ === null || typeof occ !== "object") continue;
      // 陈旧判定用**刷新前**的 bridge_seen_at（首版先刷再判龄＝年龄抹成 0——测试当场抓）；
      // 且 seen 只在业务轮刷新（左相 t-0136 R1 甲案）：刷新权挪到业务信号，「业务静默时长」才可累积。
      const prevSeen = typeof occ.bridge_seen_at === "string" ? occ.bridge_seen_at : "";
      if (bizSeen.has(wsKey) && occ.bridge_seen_at !== stamp) {
        occ.bridge_seen_at = stamp;
        touched = true;
      }
      // 软项①粗粒度化（t-0142 知情项，2026-11-23 批三）：bridge_observed_at 是纯在场证明（零
      // 判据消费方），无须 30s 粒度——原「每轮必写」致 touched 恒真→盯防面池文件每 tick 重写。
      // 10 分钟粒度：值缺失或超龄才刷（写频 1/20，在场证明语义不变）。
      const prevObservedMs = Date.parse(typeof occ.bridge_observed_at === "string" ? occ.bridge_observed_at : "");
      if (observed.has(wsKey) && (!Number.isFinite(prevObservedMs) || now - prevObservedMs > OBSERVED_GRANULARITY_MS)) {
        occ.bridge_observed_at = stamp;
        touched = true;
      }
      // 业务轮不报（动静到达＝静默结束——本轮 seen 已刷新；占用特定失位由下方 #4 探活补位）
      if (prevSeen !== "" && !bizSeen.has(wsKey)) {
        const age = now - Date.parse(prevSeen);
        // 软项②（t-0142，2026-11-23 批三）：原硬编码 DEFAULT_IDLE_THRESHOLD_MS 未接 config——
        // sweepOnDuty 接了，改阈值即两源分叉。参数化同源（tick 调用点传 config.idleThresholdMs）。
        if (Number.isFinite(age) && age > idleThresholdMs) {
          const hours = Math.round((age / 3600000) * 10) / 10;
          staleAlarms.push({
            seat: `池·${wsShort}·${occ.seat ?? "?"}`,
            text: `池·${wsShort}·${occ.seat ?? "?"}：业务静默 ${hours}h 而占用仍挂——会话可能已失位；显式接印确认或 bus_checkout 清场（桥不自动挂池）`,
          });
        }
      }
      // #4 占用探活（御批 2026-11-21）：逐占用探活（DSH 形状；sess_* 豁免同 duty 判据 3「无法
      // 验证≠验证失败」），确凿死亡（not-found 系）→ occupant 级报警。**只报不清场**（§6.6 桥不
      // 自动挂池——御批批的是「探」这个信号，「显式接印原则的例外」在「探」不在「挂」，占用清理
      // 仍走接印方 bus_checkout）。探活不可验证（probe-threw 等非 conclusive）不报：#2 工作区级
      // 报警已覆盖静默面，逐轮「没法问」报警是噪音（与 duty 侧判据 ④ 同族口径）。
      const occSession = typeof occ.session_id === "string" ? occ.session_id.trim() : "";
      if (occSession !== "" && isRoutableSessionId(occSession)) {
        const pr = await probe(host, occSession).catch((error) => ({ ok: false, code: "probe-threw", detail: String(error) }));
        if (pr !== null && typeof pr === "object" && pr.ok !== true && isConclusiveDeath(pr.code)) {
          staleAlarms.push({
            seat: `池·${wsShort}·${occ.seat ?? "?"}`,
            text: `池·${wsShort}·${occ.seat ?? "?"}：占用会话探活死亡（${pr.code}，session=${occSession}）——占用已失效，宜接印方 bus_checkout 清场（桥不自动挂池）`,
          });
        }
      }
    }
    if (!touched) continue;
    // 签名护栏（读-写全窗口防覆盖）：比对基线用**读后取样**（非写前重取样——重取样会把
    // 探活 await 窗口内的他人写洗成 sig1==sig0）
    const sig0 = mtimeAtRead;
    const tmp = `${file}.tmp-${process.pid}`;
    try {
      fs.writeFileSync(tmp, JSON.stringify(doc, null, 2) + "\n", "utf8");
      const sig1 = statMtimeOf(file);
      if (sig0 !== null && sig1 !== sig0) {
        fs.rmSync(tmp, { force: true });
        log(`[agent-bus-bridge] 池心跳放弃（${name}）：写前发现池文件被其他进程更新——下轮重来（P-0 对称护栏同款）`);
        continue;
      }
      try {
        fs.copyFileSync(file, `${file}.bak`);
      } catch {
        /* 首写无源文件不阻塞 */
      }
      fs.renameSync(tmp, file);
      poolsTouched += 1;
    } catch (error) {
      try {
        fs.rmSync(tmp, { force: true });
      } catch {
        /* 清理失败不影响主流程 */
      }
      log(`[agent-bus-bridge] 池心跳写盘失败（${name}）：${error instanceof Error ? error.message : String(error)}`);
    }
  }
  if (poolsTouched > 0) log(`[agent-bus-bridge] 池心跳刷新：${poolsTouched} 个池文件`);
  return { changed: poolsTouched > 0, poolsTouched, alarms: staleAlarms };
}

/** 当值/池报警逐条指纹去重（热插拔检查批 #3）：组级指纹的病＝组内任一条进出→整组重发＋
 *  DSH 重启指纹归零全量重发（检查报告 P3：644 行日志 121 行是报警）。逐条语义＝新指纹才落
 *  日志；消失的条目出集合（真复发会再报一次——新发生值得报）。
 *  @param {{lastIdleAlarmSet?:Set<string>}} runtime 跨轮状态载体（tick 层 runtime 对象）
 *  @param {{seat?:string,text:string}[]} alarms 当值＋池两源合并
 *  @param {(line:string)=>void} [log]
 *  @returns {{total:number}} 本轮现存报警条数（诊断用） */
export function dedupeAlarms(runtime, alarms, log = () => {}) {
  const set = runtime.lastIdleAlarmSet instanceof Set ? runtime.lastIdleAlarmSet : (runtime.lastIdleAlarmSet = new Set());
  const current = new Set();
  for (const a of Array.isArray(alarms) ? alarms : []) {
    if (a === null || typeof a !== "object" || typeof a.text !== "string" || a.text === "") continue;
    const fp = `${a.seat ?? ""}|${a.text}`;
    current.add(fp);
    if (!set.has(fp)) {
      set.add(fp);
      const prefix = typeof a.seat === "string" && a.seat.startsWith("池·") ? "池占用报警" : "当值报警"; // R6：检索面分域
      log(`[agent-bus-bridge] ${prefix}：${a.text}`);
    }
  }
  // 空轮**保持集合不清**（热插拔检查批勘定）：空轮多来自清扫异常/瞬时零（tick catch 兜底路径），
  // 若清集合，下一轮全量重发＝P3 组级重发病回魂。代价＝真已消解的同文案报警复发时静默——
  // 可接受：池陈旧文案内嵌小时数（7h→13h 必换指纹自然升级提醒），duty 形状报警文案随会话 id 定（持续期稳定）。
  if ((alarms ?? []).length > 0) {
    for (const fp of [...set]) {
      if (!current.has(fp)) set.delete(fp);
    }
  }
  return { total: current.size };
}
