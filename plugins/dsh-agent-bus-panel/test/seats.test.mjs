// seats.test.mjs — 席位清单校验 V0–V10 + 「编制未知」降级（M-A / t-0025）
//
// 提案：docs/席位清单化与新工作区设分堂提案-v1.md（立项时称「建军」） §1 校验表、§6 第 7/8 条
// 每条规则各一条合成数据用例（验收要求），降级行为另设专测。
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import {
  DUTY_TAGS,
  REVIEW_TIERS,
  SEATS_SCHEMA_VERSION,
  UNKNOWN_LABEL,
  loadSeats,
  seatsHealth,
  validateSeats,
} from "../src/seats.js";

/** 名册集合（可读）。 */
const ROSTER = new Set([
  "bus-zcode",
  "bus-dsh",
  "bus-cline",
  "bus-opencode",
  "bus-mcode",
  "bus-mimo",
  "bus-kimi",
  "bus-trae",
  "bus-codex",
]);

/** 一份合法的清单（每例只改一处来触发对应规则）。 */
function goodDoc(over = {}) {
  return {
    schema_version: SEATS_SCHEMA_VERSION,
    seats: [
      { seat: "中书", seal: "bus-zcode", agent_id: "zc-demo", duty: ["entry", "sort", "draft"], review: "L0-self", resident: true, channels: ["zcode"], bindings: {} },
      { seat: "参议", seal: "bus-dsh", agent_id: "dsh-demo", duty: ["draft", "panel-autonomy"], review: "L1-lead", resident: true, channels: ["dsh"], bindings: { panel: true } },
      { seat: "访客", seal: "bus-kimi", agent_id: "kimi-demo", duty: [], review: "L2-second", resident: false, channels: ["kimi"], bindings: {} },
    ],
    vacated: [{ seal: "bus-cline", since: "2026-11-15", note: "去职" }],
    ...over,
  };
}

/** 找出某条规则的结果。 */
function checkOf(result, rule) {
  return result.checks.find((c) => c.rule === rule);
}

/** 某条规则是否失败（error 级）。 */
function failed(result, rule) {
  const c = checkOf(result, rule);
  return c !== undefined && c.ok === false && c.level === "error";
}

function tmpHome() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "abp-seats-"));
  return { dir, cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

// ── 零、基线：合法清单全绿 ────────────────────────────────────────────────

test("基线：合法清单 → state=ok，V0–V10 全过，无 error", () => {
  const r = validateSeats(goodDoc(), ROSTER);
  assert.equal(r.state, "ok");
  assert.deepEqual(r.errors, []);
  assert.equal(r.seats.length, 3);
  assert.equal(r.vacated.length, 1);
  for (const rule of ["V0", "V1", "V2", "V3", "V4", "V5", "V6", "V7", "V8", "V9"]) {
    const c = checkOf(r, rule);
    assert.ok(c !== undefined, "缺少规则结果 " + rule);
    assert.equal(c.ok, true, rule + " 应当通过：" + c.detail);
  }
  assert.equal(r.label, "编制健康");
});

// ── V0 顶层结构 ───────────────────────────────────────────────────────────

test("V0：文件不存在/解析失败 → state=missing，一条 V0 错误，不散落到各规则", () => {
  const r = validateSeats(undefined, ROSTER);
  assert.equal(r.state, "missing");
  assert.equal(r.checks.length, 1, "整体报非法，不逐条刷错误");
  assert.equal(r.checks[0].rule, "V0");
  assert.equal(r.label, UNKNOWN_LABEL);
});

test("V0：schema_version 不认识 → corrupt（不猜兼容）", () => {
  const r = validateSeats(goodDoc({ schema_version: 99 }), ROSTER);
  assert.equal(r.state, "corrupt");
  assert.ok(failed(r, "V0"));
});

test("V0：seats 不是数组 → corrupt", () => {
  const r = validateSeats(goodDoc({ seats: { a: 1 } }), ROSTER);
  assert.equal(r.state, "corrupt");
  assert.ok(failed(r, "V0"));
});

test("V0：某席缺必填字段 → 整体非法（半张清单比没有清单更危险）", () => {
  const doc = goodDoc();
  delete doc.seats[1].review;
  const r = validateSeats(doc, ROSTER);
  assert.equal(r.state, "corrupt");
  assert.match(r.errors.join(" "), /review/);
  assert.deepEqual(r.seats, [], "失败态不吐任何席位");
});

test("V0：seats 里有非对象条目 → 整体非法", () => {
  const doc = goodDoc();
  doc.seats.push(null);
  assert.equal(validateSeats(doc, ROSTER).state, "corrupt");
});

// ── V1 seat / seal 唯一 ───────────────────────────────────────────────────

test("V1：seat 名重复 → 非法", () => {
  const doc = goodDoc();
  doc.seats[2].seat = "中书";
  const r = validateSeats(doc, ROSTER);
  assert.equal(r.state, "invalid");
  assert.ok(failed(r, "V1"));
  assert.match(checkOf(r, "V1").detail, /seat 重复/);
});

test("V1：seal 重复 → 非法（一个封号不能坐两个席）", () => {
  const doc = goodDoc();
  doc.seats[2].seal = "bus-zcode";
  const r = validateSeats(doc, ROSTER);
  assert.ok(failed(r, "V1"));
  assert.match(checkOf(r, "V1").detail, /seal 重复/);
});

// ── V2 三分判定（参议硬约束 1）────────────────────────────────────────────

test("V2：封号在名册查无此人 → 非法", () => {
  const doc = goodDoc();
  doc.seats[2].seal = "bus-ghost";
  const r = validateSeats(doc, ROSTER);
  assert.equal(r.state, "invalid");
  assert.ok(failed(r, "V2"));
  assert.match(checkOf(r, "V2").detail, /查无此人/);
});

test("V2 三分判定①：名册读不到（null）→ **降级跳过**，不许判非法", () => {
  const r = validateSeats(goodDoc(), null);
  assert.equal(r.state, "ok", "「无法验证」不等于「验证失败」——一次 IO 抖动不能废掉整个编制");
  assert.equal(r.v2_skipped, true);
  const c = checkOf(r, "V2");
  assert.equal(c.ok, false);
  assert.equal(c.level, "skip", "标 skip 而不是 error");
  assert.match(c.detail, /无法验证/);
  assert.ok(r.warnings.some((w) => w.includes("V2")), "警告里要留痕");
});

test("V2 三分判定②：名册可读但 issued 为空（Set()）→ **可以判非法**（真查无此人）", () => {
  const r = validateSeats(goodDoc(), new Set());
  assert.equal(r.state, "invalid", "名册可读且完整，查无此人就是清单非法");
  assert.ok(failed(r, "V2"));
});

test("V2 三分判定③：名册可读且封号都在 → 通过", () => {
  assert.equal(validateSeats(goodDoc(), ROSTER).state, "ok");
});

test("V2：名册读不到时其余规则照验（不因 V2 跳过而放行 V7/V8 等）", () => {
  const doc = goodDoc();
  doc.seats[0].review = "L1_lead"; // 拼错
  const r = validateSeats(doc, null);
  assert.ok(failed(r, "V8"), "V8 与名册无关，必须照验");
  assert.equal(r.state, "invalid");
});

// ── V3 entry 唯一 ─────────────────────────────────────────────────────────

test("V3：两个 entry → 非法（唯一入口不变式）", () => {
  const doc = goodDoc();
  doc.seats[1].duty = ["entry", "draft"];
  const r = validateSeats(doc, ROSTER);
  assert.ok(failed(r, "V3"));
  assert.match(checkOf(r, "V3").detail, /实际 2 个/);
});

test("V3：零个 entry → 非法", () => {
  const doc = goodDoc();
  doc.seats[0].duty = ["sort"];
  assert.ok(failed(validateSeats(doc, ROSTER), "V3"));
});

// ── V4 L1-lead 唯一 ───────────────────────────────────────────────────────

test("V4：两个 L1-lead → 非法（主检唯一不变式）", () => {
  const doc = goodDoc();
  doc.seats[2].review = "L1-lead";
  assert.ok(failed(validateSeats(doc, ROSTER), "V4"));
});

test("V4：零个 L1-lead → 非法（没人主检＝复核链断）", () => {
  const doc = goodDoc();
  doc.seats[1].review = "L2-second";
  assert.ok(failed(validateSeats(doc, ROSTER), "V4"));
});

// ── V5 vacated 与 seats 不重叠 ────────────────────────────────────────────

test("V5：同一封号既在 seats 又在 vacated → 非法", () => {
  const doc = goodDoc();
  doc.vacated.push({ seal: "bus-zcode", since: "2026-11-15" });
  const r = validateSeats(doc, ROSTER);
  assert.ok(failed(r, "V5"));
  assert.match(checkOf(r, "V5").detail, /bus-zcode/);
});

// ── V6 参议常驻 ───────────────────────────────────────────────────────────

test("V6：参议席 resident=false → 非法（dsh 常驻是结构性不变式）", () => {
  const doc = goodDoc();
  doc.seats[1].resident = false;
  const r = validateSeats(doc, ROSTER);
  assert.ok(failed(r, "V6"));
  assert.match(checkOf(r, "V6").detail, /常驻/);
});

test("V6：清单里没有参议席 → 非法", () => {
  const doc = goodDoc();
  doc.seats.splice(1, 1);
  // 同时会导致 V4 缺 L1-lead，两条都该报
  const r = validateSeats(doc, ROSTER);
  assert.ok(failed(r, "V6"));
  assert.ok(failed(r, "V4"));
});

// ── V7 duty 必须是数组且枚举内 ────────────────────────────────────────────

test("V7：duty 是字符串 → 非法（includes 判定会静默失效）", () => {
  const doc = goodDoc();
  doc.seats[0].duty = "entry,sort";
  const r = validateSeats(doc, ROSTER);
  assert.ok(failed(r, "V7"));
  assert.match(checkOf(r, "V7").detail, /必须是数组/);
});

test("V7：duty 含枚举外标签 → 非法", () => {
  const doc = goodDoc();
  doc.seats[0].duty = ["entry", "乱写的标签"];
  const r = validateSeats(doc, ROSTER);
  assert.ok(failed(r, "V7"));
  assert.match(checkOf(r, "V7").detail, /枚举外/);
});

test("V7：空 duty 数组合法（访客席语义＝无固定职能）", () => {
  const r = validateSeats(goodDoc(), ROSTER);
  assert.equal(r.state, "ok");
  assert.deepEqual(r.seats.find((s) => s.seat === "访客").duty, []);
});

test("V7：枚举本身是提案定的 6 个标签（改动须修订提案）", () => {
  assert.deepEqual(
    [...DUTY_TAGS].sort(),
    ["cross-dispatch", "draft", "entry", "hidden-clerk-spawn", "panel-autonomy", "sort"].sort(),
  );
});

// ── V8 review 必须枚举内（安全级）────────────────────────────────────────

test("V8：review 拼成 L1_lead（下划线）→ 非法（复核会静默降级为无，安全级）", () => {
  const doc = goodDoc();
  doc.seats[1].review = "L1_lead";
  const r = validateSeats(doc, ROSTER);
  assert.equal(r.state, "invalid");
  assert.ok(failed(r, "V8"));
  assert.match(checkOf(r, "V8").detail, /静默降级/);
});

test("V8：review 未知值 → 非法", () => {
  for (const bad of ["L3-third", "l1-lead", "主检"]) {
    const doc = goodDoc();
    doc.seats[0].review = bad;
    assert.ok(failed(validateSeats(doc, ROSTER), "V8"), JSON.stringify(bad));
  }
});

test("V0/V8：review 为空串先被 V0 的必填检查拦下（整体非法，不落到 V8）", () => {
  const doc = goodDoc();
  doc.seats[0].review = "";
  const r = validateSeats(doc, ROSTER);
  assert.equal(r.state, "corrupt", "空串＝必填字段缺失，由 V0 兜底");
  assert.match(r.errors.join(" "), /review/);
});

test("V8：四个合法档位都收（含 none）", () => {
  for (const tier of ["L0-self", "L1-lead", "L2-second", "none"]) {
    const doc = goodDoc();
    doc.seats[2].review = tier;
    // L1-lead 改到访客席会导致两个 L1-lead（参议仍是），故只验 V8 本身
    const r = validateSeats(doc, ROSTER);
    assert.equal(checkOf(r, "V8").ok, true, tier);
  }
  assert.deepEqual([...REVIEW_TIERS].sort(), ["L0-self", "L1-lead", "L2-second", "none"].sort());
});

// ── V9 vacated 也须在名册内 ───────────────────────────────────────────────

test("V9：去职记录指向名册外的人 → 非法（掩盖名册被换）", () => {
  const doc = goodDoc();
  doc.vacated.push({ seal: "bus-vanished", since: "2026-11-15" });
  const r = validateSeats(doc, ROSTER);
  assert.ok(failed(r, "V9"));
  assert.match(checkOf(r, "V9").detail, /名册外/);
});

test("V9：名册读不到时也降级跳过（同 V2 三分判定）", () => {
  const r = validateSeats(goodDoc(), null);
  const c = checkOf(r, "V9");
  assert.equal(c.level, "skip");
  assert.equal(c.ok, false);
  assert.equal(r.state, "ok", "V9 跳过不影响整体结论");
});

// ── 降级：绝不回落硬编码旧表 ──────────────────────────────────────────────

test("降级：missing/corrupt/invalid 三种失败态**一律不吐席位**", () => {
  const cases = [
    validateSeats(undefined, ROSTER), // missing
    validateSeats(goodDoc({ schema_version: 2 }), ROSTER), // corrupt
    validateSeats(goodDoc({ seats: [{ seat: "中书", seal: "bus-zcode", duty: ["entry"], review: "L1_lead" }] }), ROSTER), // invalid
  ];
  for (const r of cases) {
    assert.deepEqual(r.seats, [], r.state + "：失败态不许吐席位");
    assert.deepEqual(r.vacated, []);
    assert.equal(r.label, UNKNOWN_LABEL);
  }
});

test("降级：所有失败态的 label 都是「编制未知」而不是空串", () => {
  for (const state of ["missing", "corrupt", "invalid"]) {
    const model = { state, seats: [], vacated: [], checks: [], errors: ["e"], warnings: [] };
    assert.equal(seatsHealth(model).label, UNKNOWN_LABEL);
  }
});

// ── seatsHealth：编制健康灯 ───────────────────────────────────────────────

test("seatsHealth：全绿 → green；名册跳过 → amber；非法/缺失 → red", () => {
  assert.equal(seatsHealth(validateSeats(goodDoc(), ROSTER)).tone, "green");
  assert.equal(seatsHealth(validateSeats(goodDoc(), null)).tone, "amber", "有条目未验＝黄，不是绿");
  assert.equal(seatsHealth(validateSeats(undefined, ROSTER)).tone, "red");
  const bad = goodDoc();
  bad.seats[1].review = "L1_lead";
  assert.equal(seatsHealth(validateSeats(bad, ROSTER)).tone, "red");
});

test("seatsHealth：counts / failed / skipped 字段齐全", () => {
  const okHealth = seatsHealth(validateSeats(goodDoc(), ROSTER));
  assert.deepEqual(okHealth.counts, { seats: 3, vacated: 1 });
  assert.deepEqual(okHealth.failed, []);
  assert.deepEqual(okHealth.skipped, []);

  const amber = seatsHealth(validateSeats(goodDoc(), null));
  assert.deepEqual(amber.skipped, ["V2", "V9"], "跳过的是 V2 与 V9");
});

// ── loadSeats：读盘 + 名册三分判定 ────────────────────────────────────────

test("loadSeats：清单与名册都在 → ok，席位正常派生", () => {
  const t = tmpHome();
  try {
    fs.writeFileSync(path.join(t.dir, "seats.json"), JSON.stringify(goodDoc()), "utf8");
    // 名册的**封号在 issued[].name**，agent_id 是随机铸造的本机 id —— V2 查的是前者
    fs.writeFileSync(
      path.join(t.dir, "principals.json"),
      JSON.stringify({
        schema_version: 1,
        issued: [...ROSTER].map((name) => ({ ide: "x", name, agent_id: `a-${name}` })),
      }),
      "utf8",
    );
    const model = loadSeats(t.dir);
    assert.equal(model.state, "ok");
    assert.equal(model.seats.length, 3);
    assert.equal(model.path, path.join(t.dir, "seats.json"));
  } finally {
    t.cleanup();
  }
});

test("loadSeats：V2 查的是 issued[].name（封号），不是 agent_id —— 取错字段会永远「编制未知」", () => {
  const t = tmpHome();
  try {
    fs.writeFileSync(path.join(t.dir, "seats.json"), JSON.stringify(goodDoc()), "utf8");
    // 名册里封号齐全但 agent_id 与清单里的 agent_id 完全不同（换机场景）
    fs.writeFileSync(
      path.join(t.dir, "principals.json"),
      JSON.stringify({
        schema_version: 1,
        issued: [
          { ide: "zcode", name: "bus-zcode", agent_id: "reminted-1" },
          { ide: "dsh", name: "bus-dsh", agent_id: "reminted-2" },
          { ide: "kimi", name: "bus-kimi", agent_id: "reminted-3" },
          { ide: "cline", name: "bus-cline", agent_id: "reminted-4" },
        ],
      }),
      "utf8",
    );
    const model = loadSeats(t.dir);
    assert.equal(model.state, "ok", "封号在册即合法——agent_id 换机即变，本来就不该拿来校验");
    assert.equal(model.v2_skipped, false);
  } finally {
    t.cleanup();
  }
});

test("loadSeats：名册文件缺失 → V2/V9 降级跳过，编制仍可用（amber）", () => {
  const t = tmpHome();
  try {
    fs.writeFileSync(path.join(t.dir, "seats.json"), JSON.stringify(goodDoc()), "utf8");
    const model = loadSeats(t.dir);
    assert.equal(model.state, "ok", "名册缺失不许废掉整个编制");
    assert.equal(model.v2_skipped, true);
    assert.equal(seatsHealth(model).tone, "amber");
  } finally {
    t.cleanup();
  }
});

test("loadSeats：名册是坏 JSON → 同样降级跳过（readJsonFile 返回 undefined 而非抛）", () => {
  const t = tmpHome();
  try {
    fs.writeFileSync(path.join(t.dir, "seats.json"), JSON.stringify(goodDoc()), "utf8");
    fs.writeFileSync(path.join(t.dir, "principals.json"), "{not json", "utf8");
    const model = loadSeats(t.dir);
    assert.equal(model.state, "ok");
    assert.equal(model.v2_skipped, true, "读不到＝无法验证，不是验证失败");
  } finally {
    t.cleanup();
  }
});

test("loadSeats：名册可读但 issued 缺人 → 真判非法（区别于读不到）", () => {
  const t = tmpHome();
  try {
    fs.writeFileSync(path.join(t.dir, "seats.json"), JSON.stringify(goodDoc()), "utf8");
    fs.writeFileSync(
      path.join(t.dir, "principals.json"),
      JSON.stringify({ schema_version: 1, issued: [{ ide: "zcode", name: "bus-zcode", agent_id: "zc-demo" }] }),
      "utf8",
    );
    const model = loadSeats(t.dir);
    assert.equal(model.state, "invalid", "名册可读且完整，查无此人就是清单非法");
    assert.ok(model.errors.join(" ").includes("bus-dsh"));
  } finally {
    t.cleanup();
  }
});

test("loadSeats：清单文件不存在 → missing，界面显示「编制未知」", () => {
  const t = tmpHome();
  try {
    const model = loadSeats(t.dir);
    assert.equal(model.state, "missing");
    assert.equal(model.label, UNKNOWN_LABEL);
    assert.deepEqual(model.seats, []);
  } finally {
    t.cleanup();
  }
});

test("loadSeats：清单带 BOM 仍能读（PowerShell 5.1 的 -Encoding UTF8 会写 BOM）", () => {
  const t = tmpHome();
  try {
    fs.writeFileSync(path.join(t.dir, "seats.json"), `\uFEFF${JSON.stringify(goodDoc())}`, "utf8");
    fs.writeFileSync(
      path.join(t.dir, "principals.json"),
      JSON.stringify({ schema_version: 1, issued: [...ROSTER].map((name) => ({ ide: "x", name, agent_id: `a-${name}` })) }),
      "utf8",
    );
    // readJsonFile 不做 BOM 剥离——这里如实记录当前行为（若失败说明需要补剥）
    const model = loadSeats(t.dir);
    assert.equal(model.state, "ok", "带 BOM 的清单不该被当成损坏");
  } finally {
    t.cleanup();
  }
});
