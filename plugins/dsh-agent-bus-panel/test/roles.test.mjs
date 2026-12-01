// roles.test.mjs — 席位解析（编制来自 seats.json 清单，M-A / t-0025）
//
// 要点：
//   ① 编制以**封号**为准，agent_id 只是本机回退 → 两条路都要测
//   ② 未封身份**不伪造席位**（有封号但清单未封）
//   ③ 系统身份（system）不算任何席位、也不算外来代
//   ④ 章京无固定封号 —— **代码内置**，不进清单（提案 §6 第 8 条）
//   ⑤ 清单非法 → **编制未知，绝不回落硬编码旧表**（提案 §6 第 7 条）
import { test } from "node:test";
import assert from "node:assert/strict";

import {
  RANK,
  UNASSIGNED,
  ZHANGJING_ROLE,
  LOCAL_AGENT_IDS,
  matchZhangjing,
  resolveRole,
  roleLabel,
  buildCourt,
  rolesFromSeats,
  roleOfSeat,
  seatIdOf,
} from "../src/roles.js";

/** 造一份「校验通过」的清单模型（等价于 loadSeats 的 ok 态）。 */
function seatsModel(over = {}) {
  return {
    state: "ok",
    label: "编制健康",
    seats: [
      { seat: "中书", seal: "bus-zcode", agent_id: "zc-demo", duty: ["entry", "sort", "draft", "cross-dispatch", "hidden-clerk-spawn"], review: "L0-self", resident: true, channels: ["zcode"], bindings: {} },
      { seat: "参议", seal: "bus-dsh", agent_id: "dsh-demo", duty: ["draft", "cross-dispatch", "panel-autonomy"], review: "L1-lead", resident: true, channels: ["dsh"], bindings: { panel: true } },
      { seat: "访客", seal: "bus-kimi", agent_id: "kimi-demo", duty: [], review: "L2-second", resident: false, channels: ["kimi"], bindings: {} },
    ],
    vacated: [{ seal: "bus-cline", since: "2026-11-15", note: "去职，白身，可点名回归" }],
    checks: [],
    errors: [],
    warnings: [],
    v2_skipped: false,
    ...over,
  };
}

/** 编制未知（清单缺失/损坏/非法）的模型。 */
function unknownModel(state = "missing") {
  return { state, label: "编制未知", seats: [], vacated: [], checks: [], errors: ["x"], warnings: [], v2_skipped: false };
}

// ── 一、席位表来自清单 ────────────────────────────────────────────────────

test("rolesFromSeats：清单三席 + 一条去职 → roles 按清单顺序派生", () => {
  const table = rolesFromSeats(seatsModel());
  assert.equal(table.ok, true);
  assert.deepEqual(table.roles.map((r) => r.seat), ["中书", "参议", "访客"]);
  assert.equal(table.vacated.length, 1);
  assert.equal(table.vacated[0].seal, "bus-cline");
  assert.equal(table.vacated[0].rank, RANK.retired);
  assert.equal(table.label, "编制健康");
});

test("roleOfSeat：rank 按语义推导——entry/L1-lead/resident 是大臣，其余访客", () => {
  const table = rolesFromSeats(seatsModel());
  const zhongshu = table.roles.find((r) => r.seat === "中书");
  const canyi = table.roles.find((r) => r.seat === "参议");
  const fangke = table.roles.find((r) => r.seat === "访客");
  assert.equal(zhongshu.rank, RANK.minister, "entry 席＝大臣");
  assert.equal(canyi.rank, RANK.minister, "L1-lead＋resident＝大臣");
  assert.equal(fangke.rank, RANK.guest, "duty 空 + 非常驻＝访客");
});

test("roleOfSeat：duty 机器标签与中文显示分开——duty_tags 是数组，duty 是人话", () => {
  const table = rolesFromSeats(seatsModel());
  const canyi = table.roles.find((r) => r.seat === "参议");
  assert.deepEqual(canyi.duty_tags, ["draft", "cross-dispatch", "panel-autonomy"], "机器可读标签原样保留");
  assert.match(canyi.duty, /拟方案/);
  assert.match(canyi.duty, /L1 主检/);
  assert.equal(canyi.review, "L1-lead", "复核档位原样带出（安全级字段）");
});

test("roleOfSeat：空 duty＝无固定职能（合法语义，不是数据缺失）", () => {
  const table = rolesFromSeats(seatsModel());
  const fangke = table.roles.find((r) => r.seat === "访客");
  assert.deepEqual(fangke.duty_tags, []);
  assert.match(fangke.duty, /无固定职能/);
});

test("seatIdOf：已知席位给稳定 id，未知席位回落 seat:<名>（不许丢弃）", () => {
  assert.equal(seatIdOf("中书"), "zhongshu");
  assert.equal(seatIdOf("参议"), "canyi");
  assert.equal(seatIdOf("军师"), "seat:军师", "清单加新席位也要能显示");
});

// ── 二、清单非法 → 编制未知，绝不回落硬编码 ───────────────────────────────

test("rolesFromSeats：清单非法 → roles 为空（**不回落硬编码五席表**）", () => {
  for (const state of ["missing", "corrupt", "invalid"]) {
    const table = rolesFromSeats(unknownModel(state));
    assert.equal(table.ok, false, state);
    assert.deepEqual(table.roles, [], state + "：非法时不许吐任何席位");
    assert.deepEqual(table.vacated, []);
    assert.equal(table.label, "编制未知");
  }
});

test("resolveRole：编制未知时**不查任何回退表**，一律未封（不拿过期数据猜席位）", () => {
  // zc-demo 在 LOCAL_AGENT_IDS 里有旧映射，但清单不可用时不许用它猜出「中书」
  const r = resolveRole({ agent_id: "zc-demo" }, unknownModel());
  assert.equal(r.role.id, UNASSIGNED.id);
  assert.equal(r.matchedBy, "unassigned");
  // 连封号也不认（封号匹配同样依赖清单）
  const r2 = resolveRole({ agent_id: "zc-demo", name: "bus-zcode" }, unknownModel());
  assert.equal(r2.role.id, UNASSIGNED.id);
});

test("buildCourt：清单非法 → 名册里的人全部落未封，且 seats_ok=false", () => {
  const roster = [{ ide: "zcode", name: "bus-zcode", agent_id: "zc-demo" }];
  const rows = buildCourt(roster, [], [], unknownModel());
  assert.equal(rows.length, 1);
  assert.equal(rows[0].role.id, UNASSIGNED.id);
  assert.equal(rows[0].seats_ok, false, "界面据这个显示「编制未知」");
});

// ── 三、解析：封号优先 ────────────────────────────────────────────────────

test("resolveRole：封号匹配（权威路径）", () => {
  const r = resolveRole({ agent_id: "zc-demo", name: "bus-zcode" }, seatsModel());
  assert.equal(r.role.seat, "中书");
  assert.equal(r.matchedBy, "name");
});

test("resolveRole：只有 agent_id 时走回退（清单里的 agent_id → seal）", () => {
  const r = resolveRole({ agent_id: "dsh-demo" }, seatsModel());
  assert.equal(r.role.seat, "参议");
  assert.equal(r.matchedBy, "agent_id");
  assert.equal(r.name, "bus-dsh", "由 agent_id 反查出封号");
});

test("resolveRole：清单没填 agent_id 时，机器层旧表仍能映射到 seal（换机前的 id）", () => {
  const model = seatsModel();
  model.seats[0].agent_id = undefined; // 中书席没填本机回退
  const r = resolveRole({ agent_id: "zc-demo" }, model);
  assert.equal(r.role.seat, "中书");
  assert.equal(r.matchedBy, "agent_id");
});

test("resolveRole：cline 落去职名录（在册但无复核资格）", () => {
  const r = resolveRole({ agent_id: "clin-demo", name: "bus-cline" }, seatsModel());
  assert.equal(r.role.title, "去职名录");
  assert.equal(r.role.rank, RANK.retired);
});

test("resolveRole：kimi 落访客席（可充 L2 第二源、不得主检）", () => {
  const r = resolveRole({ agent_id: "kimi-demo", name: "bus-kimi" }, seatsModel());
  assert.equal(r.role.seat, "访客");
  assert.equal(r.role.review, "L2-second");
});

test("resolveRole：封号与 agent_id 冲突时**封号优先**（编制以封号为准）", () => {
  const r = resolveRole({ agent_id: "dsh-demo", name: "bus-zcode" }, seatsModel());
  assert.equal(r.role.seat, "中书");
  assert.equal(r.matchedBy, "name");
});

test("resolveRole：换人只改清单一行，解析立即跟着变（热插拔初衷）", () => {
  const model = seatsModel();
  // 常政口谕：中书改由 kimi 的封号担任
  model.seats[0].seal = "bus-kimi";
  model.seats[2].seal = "bus-zcode";
  const r = resolveRole({ name: "bus-kimi" }, model);
  assert.equal(r.role.seat, "中书", "改清单一行，席位即刻跟着换");
});

// ── 四、未封 / 系统 ───────────────────────────────────────────────────────

test("resolveRole：未封身份不伪造席位", () => {
  const r = resolveRole({ agent_id: "trae-demo", name: "bus-trae" }, seatsModel());
  assert.equal(r.role.id, UNASSIGNED.id);
  assert.equal(r.matchedBy, "unassigned");
  assert.equal(r.name, "bus-trae", "封号保留，只是没席位");
});

test("resolveRole：章京会话（无封号的陌生 id）落 unassigned，不硬猜成章京", () => {
  const r = resolveRole({ agent_id: "ws-3f2a" }, seatsModel());
  assert.equal(r.role.id, UNASSIGNED.id);
  assert.equal(r.agent_id, "ws-3f2a");
});

test("resolveRole：system 标记为系统身份，不冒充席位", () => {
  const r = resolveRole({ agent_id: "system" }, seatsModel());
  assert.equal(r.matchedBy, "system");
});

test("roleLabel：已封显示「席位·封号」，未封只显示封号", () => {
  assert.equal(roleLabel({ agent_id: "zc-demo", name: "bus-zcode" }, seatsModel()), "中书·bus-zcode");
  assert.equal(roleLabel({ agent_id: "dsh-demo", name: "bus-dsh" }, seatsModel()), "参议·bus-dsh");
  assert.equal(roleLabel({ agent_id: "trae-demo", name: "bus-trae" }, seatsModel()), "bus-trae");
  assert.equal(roleLabel({ agent_id: "system" }, seatsModel()), "系统");
});

// ── 五、buildCourt：名册 + 事件合成 ───────────────────────────────────────

test("buildCourt：名册全进，按 大臣→章京→访客→去职→未封 排序", () => {
  const roster = [
    { ide: "zcode", name: "bus-zcode", agent_id: "zc-demo" },
    { ide: "dsh", name: "bus-dsh", agent_id: "dsh-demo" },
    { ide: "kimi", name: "bus-kimi", agent_id: "kimi-demo" },
    { ide: "cline", name: "bus-cline", agent_id: "clin-demo" },
    { ide: "trae", name: "bus-trae", agent_id: "trae-demo" },
  ];
  const rows = buildCourt(roster, [], [], seatsModel());
  assert.equal(rows.length, 5);
  assert.deepEqual(
    rows.map((r) => r.role.title),
    ["中书", "参议", "访客", "去职名录", "未封"],
    "按 rank 与清单顺序",
  );
  const ranks = rows.map((r) => r.role.rank);
  assert.deepEqual(ranks, [...ranks].sort((a, b) => a - b), "必须按 rank 升序");
  assert.ok(rows.every((r) => r.in_roster === true));
  assert.ok(rows.every((r) => r.seats_ok === true));
});

test("buildCourt：事件里出现但名册没有的身份（章京会话/外来代）也列出，in_roster=false", () => {
  const roster = [{ ide: "zcode", name: "bus-zcode", agent_id: "zc-demo" }];
  const events = [
    { agent_id: "zc-demo", ts: "2026-11-14T00:00:00.000Z", kind: "task.created" },
    { agent_id: "cursor-9d53", ts: "2026-11-14T00:01:00.000Z", kind: "agent.joined" },
  ];
  const rows = buildCourt(roster, events, [], seatsModel());
  assert.equal(rows.length, 2, "未解析身份不能被吞掉（§5.1 口径）");
  const foreign = rows.find((r) => r.agent_id === "cursor-9d53");
  assert.equal(foreign.in_roster, false);
});

test("buildCourt：system 不列入值房（它不是人）", () => {
  const rows = buildCourt([], [{ agent_id: "system", ts: "2026-11-14T00:00:00.000Z", kind: "bus.started" }], [], seatsModel());
  assert.equal(rows.length, 0);
});

// ── 六、章京：代码内置，只能靠 intent 标记认 ──────────────────────────────

test("matchZhangjing：从 intent 取 [章京:<slug>]，未命中返回 undefined", () => {
  assert.equal(matchZhangjing("[章京:w-001] 修一个面板 bug"), "w-001");
  assert.equal(matchZhangjing("[分拣:自营] [章京:pp-3] 干"), "pp-3");
  assert.equal(matchZhangjing("[分拣:自营] 无标记"), undefined, "没标记就是没标记，不许臆造");
  assert.equal(matchZhangjing(undefined), undefined);
  assert.equal(matchZhangjing("[章京:大写A] x"), undefined, "slug 限小写字母数字连字符（附录 A 正则）");
});

test("matchZhangjing：只认方括号标记，正文里提「章京」不算", () => {
  assert.equal(matchZhangjing("让章京干这个"), undefined, "自然语言提及不能当标记");
});

test("buildCourt：章京靠 extras 进前排，且席位是章京不是未封", () => {
  const roster = [{ ide: "zcode", name: "bus-zcode", agent_id: "zc-demo" }];
  const events = [{ agent_id: "ws-77aa", ts: "2026-11-15T00:00:00.000Z", kind: "task.claimed" }];
  const extras = [{ agent_id: "ws-77aa", slug: "w-001" }];
  const rows = buildCourt(roster, events, extras, seatsModel());
  const zj = rows.find((r) => r.agent_id === "ws-77aa");
  assert.equal(zj.role.id, "zhangjing", "有标记＝章京，不再落未封");
  assert.equal(zj.matchedBy, "zhangjing");
  assert.equal(zj.name, "w-001", "name 只放 slug，席位前缀交给 role_short");
  assert.equal(zj.role.short + "·" + zj.name, "章京·w-001", "不得渲染成「章京·章京:w-001」");
});

test("buildCourt：**清单非法时章京仍能靠标记认出**（章京是代码内置，不依赖清单）", () => {
  const events = [{ agent_id: "ws-77aa", ts: "2026-11-15T00:00:00.000Z", kind: "task.claimed" }];
  const rows = buildCourt([], events, [{ agent_id: "ws-77aa", slug: "w-001" }], unknownModel());
  const zj = rows.find((r) => r.agent_id === "ws-77aa");
  assert.equal(zj.role.id, "zhangjing", "提案 §6 第 8 条：章京保持代码内置 + 台账派生");
  assert.equal(zj.seats_ok, false, "但同表仍要如实标注编制未知");
});

test("buildCourt：没有 extras 时章京会话仍落未封（不猜）", () => {
  const rows = buildCourt([], [{ agent_id: "ws-77aa", ts: "2026-11-15T00:00:00.000Z", kind: "task.claimed" }], [], seatsModel());
  const zj = rows.find((r) => r.agent_id === "ws-77aa");
  assert.equal(zj.role.id, UNASSIGNED.id, "拿不到标记就不许猜成章京");
});

test("ZHANGJING_ROLE 是代码内置常量，且不在清单派生的 roles 里", () => {
  assert.deepEqual(ZHANGJING_ROLE.agents, [], "章京无固定封号");
  assert.equal(ZHANGJING_ROLE.id, "zhangjing");
  const table = rolesFromSeats(seatsModel());
  assert.ok(!table.roles.some((r) => r.id === "zhangjing"), "章京不进清单（§6 第 8 条）");
});

test("buildCourt：退役章京落 zj_retired，且在任章京排它前面", () => {
  const events = [
    { agent_id: "ws-a", ts: "2026-11-15T00:00:00Z", kind: "task.completed", task_id: "t-1" },
    { agent_id: "ws-b", ts: "2026-11-15T00:00:01Z", kind: "task.claimed", task_id: "t-2" },
  ];
  const extras = [
    { agent_id: "ws-a", slug: "w-dead", retired: true },
    { agent_id: "ws-b", slug: "w-live", retired: false },
  ];
  const rows = buildCourt([], events, extras, seatsModel());
  const live = rows.find((r) => r.agent_id === "ws-b");
  const dead = rows.find((r) => r.agent_id === "ws-a");
  assert.equal(live.zj_retired, false);
  assert.equal(dead.zj_retired, true);
  assert.ok(rows.indexOf(live) < rows.indexOf(dead), "在任章京必须排在退役章京之前");
});

test("LOCAL_AGENT_IDS 仍是 9 个封号的机器层映射（只映射 id→seal，不含席位）", () => {
  assert.equal(Object.keys(LOCAL_AGENT_IDS).length, 9);
  assert.equal(LOCAL_AGENT_IDS["zc-demo"], "bus-zcode");
  assert.equal(LOCAL_AGENT_IDS["dsh-demo"], "bus-dsh");
  assert.equal(LOCAL_AGENT_IDS["clin-demo"], "bus-cline");
});
