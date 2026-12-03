// roles.js — 席位映射（面板用）：**编制来自席位清单，不再手抄硬编码**
//
// 【数据来源】`~/.agent-bus/seats.json`（提案 docs/席位清单化与新工作区设分堂提案-v1.md §1，
// 2026-11-15 御批已准）。校验规则 V0–V10 见 §1，实现在 `seats.js`。
//
// ── 本文件的三条边界（提案 §6 第 7/8 条定案）────────────────────────────────
//   ① **清单不可用 → 「编制未知」，绝不回落到硬编码旧表**。
//      回落＝静默使用过期数据，比空白更危险。故 `rolesFromSeats` 在清单非法时返回空 roles。
//   ② **章京席保持代码内置 + 台账派生**，不进清单（工位会话无固定封号，见下）。
//   ③ **未封**（`unassigned`）是代码内置的兜底桶，也不是席位。
//
// ── 匹配口径（章程原文）──────────────────────────────────────────────────
//   「agent_id 为 `bus init` 随机铸造、换机即变，编制以**封号**为准」
// 故：① 先按封号（seal）匹配 —— 权威；② 未命中再看清单里的 `agent_id`（本机回退，可空）
//     与 `LOCAL_AGENT_IDS`（机器层回退，换机即失效）；③ 都不中 → unassigned，不伪造席位。
//
// 【重要】席位是「身份的临时封号，不是新 principal」——席位不带来任何总线权限
// （章程 W0：总线层人人平等，唯一例外是取消权归委派方）。故本文件纯展示用，**不参与权限判断**。
//
// 【章京如何解析】章京＝工位会话，无固定封号、无固定 agent_id，章程 v1 §1 口径是
// 「投单 intent 必带 [章京:<slug>]」。故章京**不能靠身份解析**，只能靠任务标记：
// matchZhangjing(intent) 取 slug，再把该任务的 delegatee agent_id 认作「任期内的章京」。
// buildCourt 收 extras＝[{agent_id, slug}] 完成这一步；判定权仍在调用方。

/** 席位层级：用于排序与配色（大臣在前，章京次之，访客再次，去职最后，未封垫底） */
export const RANK = {
  minister: 0, // 大臣（常驻席）
  zhangjing: 1, // 章京（工位会话，临时）
  guest: 2, // 访客席（外差，来了领活就走）
  retired: 3, // 去职名录（在册但无职能）
  unassigned: 9, // 未封
};

/**
 * 已知席位名 → 稳定 id（用于样式与稳定引用）。
 * 未知席位名回落成 `seat:<名>`——**不许丢弃**，清单加了新席位界面也要显示出来。
 */
export const SEAT_IDS = {
  // 宰相制新名（项目本位体制提案 v1.1 批0，2026-11-19 常政钦定：右相 zcode→左相 dsh→御史 kimi）
  右相: "youxiang",
  左相: "zuoxiang",
  御史: "yushi",
  // 旧名键保留（堂议⑥：不可删——旧史档/面板缓存遇旧名仍能落到稳定 id 而非 seat:名 兜底）
  中书: "zhongshu",
  参议: "canyi",
  访客: "fangke",
  去职: "quzhi",
};

/** duty 标签的中文显示名（机器标签见 seats.js DUTY_TAGS）。 */
const DUTY_TEXT = {
  entry: "唯一入口",
  sort: "分拣",
  draft: "拟方案",
  "cross-dispatch": "跨源派单",
  "panel-autonomy": "面板线自治",
  "hidden-clerk-spawn": "孵章京",
};

/** 复核档位的中文显示名。 */
const REVIEW_TEXT = {
  "L0-self": "L0 自检",
  "L1-lead": "L1 主检",
  "L2-second": "L2 第二源",
  none: "无复核",
};

/** 席位名 → 稳定 id。 */
export function seatIdOf(seatName) {
  return SEAT_IDS[seatName] ?? `seat:${seatName}`;
}

/**
 * 把清单里的一席变成面板用的 role 对象。
 *
 * rank 推导（按语义，不按席位名——这样清单加新席位也能自动归位）：
 *   · `entry` 或 `L1-lead` → 大臣（结构性关键席）
 *   · `resident === true`  → 大臣（常驻即核心）
 *   · 其余                 → 访客
 *
 * @param {object} seat seats.js 校验后的席位
 * @param {number} index 清单里的顺序（同 rank 内排序用）
 * @returns {object}
 */
export function roleOfSeat(seat, index) {
  const duty = Array.isArray(seat.duty) ? seat.duty : [];
  const isMinister = duty.includes("entry") || seat.review === "L1-lead" || seat.resident === true;
  const rank = isMinister ? RANK.minister : RANK.guest;
  const dutyText = duty.map((t) => DUTY_TEXT[t] ?? t).join("／");
  const reviewText = REVIEW_TEXT[seat.review] ?? seat.review;
  return {
    id: seatIdOf(seat.seat),
    /** 席位名（清单原文，`title` 是它的显示形式；两个都留着便于断言与展示各取所需） */
    seat: seat.seat,
    title: seat.seat,
    short: seat.seat,
    rank,
    /** 显示用的一句话（机器可读标签在 seat.duty，这里只给人看） */
    duty: [dutyText === "" ? "无固定职能" : dutyText, reviewText].join("；"),
    agents: [seat.seal],
    /** 清单原始字段原样带出，供面板展示与后续判定 */
    seal: seat.seal,
    agent_id: seat.agent_id,
    duty_tags: duty.slice(),
    review: seat.review,
    resident: seat.resident === true,
    channels: Array.isArray(seat.channels) ? seat.channels.slice() : [],
    bindings: seat.bindings ?? {},
    index,
  };
}

/** 去职名录的一席（`vacated[]` → 一个「无职能」的 role）。 */
export function roleOfVacated(entry, index) {
  return {
    id: seatIdOf("去职"),
    seat: "去职名录",
    title: "去职名录",
    short: "去职",
    rank: RANK.retired,
    duty: entry.note ?? "已去职（名录保留，可点名回归）",
    agents: [entry.seal],
    seal: entry.seal,
    agent_id: undefined,
    duty_tags: [],
    review: "none",
    resident: false,
    channels: [],
    bindings: {},
    index,
    vacated_since: entry.since,
  };
}

/**
 * 章京席（**代码内置**，不进清单）：工位会话，无固定封号、无固定 agent_id。
 * 提案 §6 第 8 条：章京由 roles.js 代码内置 + 台账动态派生（`[章京:<slug>]` 标记），
 * roles.js 改造时保留此逻辑，**不得整表替换**。
 */
export const ZHANGJING_ROLE = {
  id: "zhangjing",
  seat: "章京",
  title: "章京",
  short: "章京",
  rank: RANK.zhangjing,
  duty: "工位会话 · 单任务执行、干完即散；无复核资格",
  agents: [],
  seal: undefined,
  agent_id: undefined,
  duty_tags: [],
  review: "none",
  resident: false,
  channels: [],
  bindings: {},
  index: -1,
};

/** 未封席位的身份（名册在册但清单未封席位，如备用白身）——代码内置兜底桶。 */
export const UNASSIGNED = {
  id: "unassigned",
  seat: "未封",
  title: "未封",
  short: "?",
  rank: RANK.unassigned,
  duty: "名册在册但席位清单未封（备用白身，无复核资格）",
  agents: [],
  seal: undefined,
  agent_id: undefined,
  duty_tags: [],
  review: "none",
  resident: false,
  channels: [],
  bindings: {},
  index: -2,
};

/** 总线合成的系统身份（不属任何席位，也不是「外来代」） */
export const SYSTEM_AGENT = "system";

/**
 * 本机 agent_id → 封号 对照（**机器层回退，不是编制真相**）。
 *
 * 为什么还留着：清单里每席的 `agent_id` 是「本机回退（可空）」，可空就说明它不保证填。
 * 这里补的是「换机前的旧 id 还能认出封号」这一层，**只映射 id→seal**，
 * 没有席位表就什么也映射不出来——所以它**不构成对硬编码五席表的回落**。
 */
export const LOCAL_AGENT_IDS = {
  "zc-demo": "bus-zcode",
  "clin-demo": "bus-cline",
  "dsh-demo": "bus-dsh",
  "oc-demo": "bus-opencode",
  "mcod-demo": "bus-mcode",
  "mimo-demo": "bus-mimo",
  "kimi-demo": "bus-kimi",
  "trae-demo": "bus-trae",
  "codex-demo": "bus-codex",
};

/** 章京标记正则（章程 v1 附录 A：`[章京:<slug>]`） */
const ZHANGJING_RE = /\[章京:([a-z0-9\-]+)\]/;

/**
 * 从任务 intent 里取章京标记的 slug。
 *
 * 为什么必须走标记而不是走身份：章京＝工位会话，每次孵化新铸 agent_id、
 * 无固定封号，身份解析必然落空。章程把可观测性压在 intent 标记上，这里就照章程读。
 *
 * @param {string|undefined} intent
 * @returns {string|undefined} slug（未命中返回 undefined，不臆造）
 */
export function matchZhangjing(intent) {
  if (typeof intent !== "string") return undefined;
  const m = ZHANGJING_RE.exec(intent);
  return m === null ? undefined : m[1];
}

/**
 * 从清单模型派生「可用的席位表」。
 *
 * **清单非法时返回空 roles**（只剩章京与未封两个代码内置桶）——这是提案 §6 第 7 条
 * 「不得回落硬编码旧表」的落点。调用方据 `ok:false` 显示「编制未知」。
 *
 * @param {object|undefined} seatsModel seats.js `loadSeats`/`validateSeats` 的输出
 * @returns {{ok:boolean, label:string, roles:object[], bySeal:Map<string,object>,
 *            order:Map<string,number>, vacated:object[]}}
 */
export function rolesFromSeats(seatsModel) {
  const ok = seatsModel !== undefined && seatsModel !== null && seatsModel.state === "ok" && Array.isArray(seatsModel.seats);
  if (!ok) {
    return {
      ok: false,
      label: typeof seatsModel?.label === "string" ? seatsModel.label : "编制未知",
      roles: [],
      bySeal: new Map(),
      order: new Map(),
      vacated: [],
    };
  }
  const roles = seatsModel.seats.map((seat, i) => roleOfSeat(seat, i));
  const vacated = (seatsModel.vacated ?? []).map((v, i) => roleOfVacated(v, roles.length + i));
  const bySeal = new Map();
  for (const role of roles) for (const seal of role.agents) bySeal.set(seal, role);
  for (const role of vacated) for (const seal of role.agents) bySeal.set(seal, role);
  const order = new Map();
  for (const [i, role] of [...roles, ...vacated].entries()) order.set(role.id, i);
  return { ok: true, label: seatsModel.label ?? "编制健康", roles, bySeal, order, vacated };
}

/** 兼容导出：当前生效的席位表（**清单健康时才有内容**，非法即空）。 */
export const ROLES = [];

/**
 * 解析一个身份属于哪个席位。
 *
 * @param {{agent_id?:string, name?:string}} who 身份（name 可缺）
 * @param {object|undefined} seatsModel seats.js 的输出；缺省＝编制未知（只认章京/未封）
 * @returns {{role:object, name:string|undefined, agent_id:string|undefined,
 *            matchedBy:"name"|"agent_id"|"unassigned"|"system"}}
 *   role 永不为 undefined（未封返回 UNASSIGNED，系统身份返回 UNASSIGNED＋matchedBy="system"）
 */
export function resolveRole(who, seatsModel) {
  const agentId = who?.agent_id;
  const givenName = who?.name;

  if (agentId === SYSTEM_AGENT) {
    return { role: UNASSIGNED, name: undefined, agent_id: SYSTEM_AGENT, matchedBy: "system" };
  }

  const table = rolesFromSeats(seatsModel);

  // ① 封号匹配（权威）
  if (typeof givenName === "string" && table.bySeal.has(givenName)) {
    return { role: table.bySeal.get(givenName), name: givenName, agent_id: agentId, matchedBy: "name" };
  }
  if (!table.ok) {
    // 编制未知：不查任何回退表（那等于用过期数据猜席位），直接未封。
    return { role: UNASSIGNED, name: givenName, agent_id: agentId, matchedBy: "unassigned" };
  }

  // ② 回退：先清单里的 agent_id，再机器层旧表（都只映射到 seal，再查席位表）
  let derivedName;
  if (typeof agentId === "string") {
    const seat = table.roles.find((r) => r.agent_id === agentId);
    if (seat !== undefined) derivedName = seat.seal;
    else derivedName = LOCAL_AGENT_IDS[agentId];
  }
  if (derivedName !== undefined && table.bySeal.has(derivedName)) {
    return { role: table.bySeal.get(derivedName), name: derivedName, agent_id: agentId, matchedBy: "agent_id" };
  }

  return { role: UNASSIGNED, name: givenName ?? derivedName, agent_id: agentId, matchedBy: "unassigned" };
}

/**
 * 给一个身份取「席位 · 封号」的紧凑标签，供表格/树使用。
 * 未封时只显示封号或原 id，**不伪造席位**。
 *
 * @param {{agent_id?:string, name?:string}} who
 * @param {object} [seatsModel]
 * @returns {string}
 */
export function roleLabel(who, seatsModel) {
  const r = resolveRole(who, seatsModel);
  if (r.matchedBy === "system") return "系统";
  const who2 = r.name ?? r.agent_id ?? "?";
  if (r.role.id === UNASSIGNED.id) return who2;
  return `${r.role.short}·${who2}`;
}

/**
 * 把名册（principals 投影）+ 事件流里出现过的身份，合成一张「值房牌位」表。
 * 纯函数，不判在线真伪（在线是推断，见 deriveCourt 的 last_seen 说明）。
 *
 * @param {{ide:string,name:string,agent_id:string}[]} roster
 * @param {object[]} events
 * @param {{agent_id:string, ide?:string, slug:string, retired?:boolean}[]} [extras] 章京
 * @param {object} [seatsModel] seats.js 的输出；**不给＝编制未知**（不回落硬编码）
 * @param {Set<string>} [archivedIds] 归档席集合（名册缩编重做 2026-11-20，左相 t-0126 R4）：
 *   in_roster/group 一律按**全量名册**判定（调用方须传全量 roster），归档席只附加
 *   archived:true 标记供 deriveCourt 分组到独立「已归档」组——**绝不落 foreign**（归档席
 *   有正式出身与历史，与外来代是两种语义；实弹：归档席带历史事件时按旧法会掉进外来代）。
 * @returns {{role:object, name?:string, agent_id?:string, ide?:string, matchedBy:string}[]}
 */
export function buildCourt(roster, events, extras = [], seatsModel, archivedIds) {
  const table = rolesFromSeats(seatsModel);
  const seen = new Map(); // agent_id -> {agent_id, ide, name, zhangjing}
  for (const r of roster) {
    if (typeof r?.agent_id !== "string") continue;
    seen.set(r.agent_id, { agent_id: r.agent_id, ide: r.ide, name: r.name });
  }
  // 章京（工位会话）：靠 [章京:<slug>] 标记认出，优先级高于「未封」。
  // 由调用方（snapshot 层）跑 deriveTasks 取 intent 后传入，本文件不猜。
  for (const ex of extras ?? []) {
    if (typeof ex?.agent_id !== "string") continue;
    const cur = seen.get(ex.agent_id);
    if (cur === undefined) {
      seen.set(ex.agent_id, { agent_id: ex.agent_id, ide: ex.ide, name: undefined, zhangjing: ex.slug, zjRetired: ex.retired === true });
    } else {
      if (cur.zhangjing === undefined) cur.zhangjing = ex.slug;
      if (ex.retired === true) cur.zjRetired = true;
    }
  }
  // 事件里出现但名册没有的（章京会话 / 外来代），也列出来——不隐藏（§5.1 V1 外来代口径）
  for (const ev of events) {
    const id = ev?.agent_id;
    if (typeof id !== "string" || id === SYSTEM_AGENT) continue;
    if (!seen.has(id)) {
      seen.set(id, { agent_id: id, ide: ev.ide, name: undefined });
    } else {
      const cur = seen.get(id);
      if (cur.ide === undefined && ev.ide !== undefined) cur.ide = ev.ide;
    }
  }

  const rows = [];
  for (const who of seen.values()) {
    // 章京优先于身份解析：标记是章程唯一的章京凭据（身份必然解析不出来）
    const marked = typeof who.zhangjing === "string";
    // name 只放 slug（不重复席位名）：client 的 whoLabel/roleLabel 会自己拼「章京·<name>」，
    // 这里再带「章京:」前缀就会渲染成「章京·章京:w-001」（实测过的双前缀 bug）。
    const r = marked
      ? { role: ZHANGJING_ROLE, name: who.zhangjing, agent_id: who.agent_id, matchedBy: "zhangjing" }
      : resolveRole(who, seatsModel);
    rows.push({
      role: r.role,
      name: r.name,
      agent_id: r.agent_id,
      ide: who.ide,
      matchedBy: r.matchedBy,
      in_roster: roster.some((x) => x?.agent_id === who.agent_id),
      // 显式归档标记（左相 t-0126 R4）：与 in_roster 正交——归档席仍在册（出身不变），
      // 只是编制面上退居独立折叠组；不设此标记时 undefined（存量行为逐字节不变）。
      archived: archivedIds?.has(who.agent_id) === true,
      /** 章京专属：名下已无在跑任务＝退役（落折叠区，不删——台账要能事后查） */
      zj_retired: who.zjRetired === true,
      /** 清单健康与否——界面据此显示「编制未知」而不是假装有编制 */
      seats_ok: table.ok,
    });
  }
  // 排序：大臣 → 章京 → 访客 → 去职 → 未封；同层按清单顺序；再按封号
  rows.sort((a, b) => {
    const ra = a.role.rank;
    const rb = b.role.rank;
    if (ra !== rb) return ra - rb;
    const oa = table.order.get(a.role.id) ?? 99;
    const ob = table.order.get(b.role.id) ?? 99;
    if (oa !== ob) return oa - ob;
    // 同席内：在任章京排在退役章京之前（退役的往下沉，别占前排视线）
    if (a.zj_retired !== b.zj_retired) return a.zj_retired ? 1 : -1;
    return String(a.name ?? a.agent_id).localeCompare(String(b.name ?? b.agent_id));
  });
  return rows;
}
