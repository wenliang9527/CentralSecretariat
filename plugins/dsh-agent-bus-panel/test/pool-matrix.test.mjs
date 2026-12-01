// pool-matrix.test.mjs — 项目池矩阵（P-b，t-0063）读取层 + 投影层单元测试
//
// 数据源＝`<home>/identity-pools/*.json`（server pool.ts 写入面，与 bus_seats.pools 同源）。
// 面板侧只读文件、零 token（§6.2/§6.3），故这里直接造临时 home 验读取与投影。
//
// 覆盖：
//   ① loadPools：正常读、无目录返回 []、坏 JSON 跳过、坏字段跳过、occupancy 字段过滤
//   ② poolsView：短名、逐席展开（含空席）、可路由形状判据、省审注记、模板外席补列
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { loadPools } from "../src/reader.js";
import { poolsView } from "../src/snapshot.js";

/** 造临时 home＋identity-pools 目录。 */
function mkHome() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "abp-pool-"));
  fs.mkdirSync(path.join(home, "identity-pools"), { recursive: true });
  return home;
}

function writePool(home, name, doc) {
  fs.writeFileSync(path.join(home, "identity-pools", name), JSON.stringify(doc), "utf8");
}

const SEATS5 = [
  { seat: "池中书", desc: "入口" },
  { seat: "池参议", desc: "省审" },
  { seat: "池章京甲", desc: "执行" },
  { seat: "池章京乙", desc: "执行" },
  { seat: "池访客", desc: "机动" },
];

// ── 一、loadPools ────────────────────────────────────────────────────────

test("loadPools：无 identity-pools 目录 → 返回 []（未设分堂的正常态，不报错）", () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "abp-pool-empty-"));
  try {
    assert.deepEqual(loadPools(home), []);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("loadPools：正常读一个池——workspace_key/seats/occupancy 透传", () => {
  const home = mkHome();
  try {
    writePool(home, "p1.json", {
      schema_version: 1,
      workspace_key: "d:/proj-a",
      seats: SEATS5,
      occupancy: [
        { seat: "池章京甲", agent_id: "A1", session_id: "session-abc12345-ffff", claimed_at: "2026-11-18T00:00:00.000Z", bridge_seen_at: "2026-11-18T01:00:00.000Z" },
      ],
    });
    const pools = loadPools(home);
    assert.equal(pools.length, 1);
    assert.equal(pools[0].workspace_key, "d:/proj-a");
    assert.equal(pools[0].seats.length, 5);
    assert.equal(pools[0].occupancy.length, 1);
    assert.equal(pools[0].occupancy[0].seat, "池章京甲");
    assert.equal(pools[0].occupancy[0].agent_id, "A1");
    assert.equal(pools[0].occupancy[0].session_id, "session-abc12345-ffff");
    assert.equal(pools[0].occupancy[0].bridge_seen_at, "2026-11-18T01:00:00.000Z");
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("loadPools：坏 JSON 跳过不抛（面板不能因一个坏池文件死）——其余池仍读出", () => {
  const home = mkHome();
  try {
    fs.writeFileSync(path.join(home, "identity-pools", "bad.json"), "{ this is not json", "utf8");
    writePool(home, "good.json", { workspace_key: "d:/proj-b", seats: SEATS5, occupancy: [] });
    const pools = loadPools(home);
    assert.equal(pools.length, 1, "坏文件被跳过，好文件仍读出");
    assert.equal(pools[0].workspace_key, "d:/proj-b");
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("loadPools：结构不合格的池跳过（缺 workspace_key / seats 非数组）", () => {
  const home = mkHome();
  try {
    writePool(home, "nokey.json", { seats: SEATS5, occupancy: [] });
    writePool(home, "noseats.json", { workspace_key: "d:/x", seats: "notarray", occupancy: [] });
    writePool(home, "ok.json", { workspace_key: "d:/proj-c", seats: [], occupancy: [] });
    const pools = loadPools(home);
    assert.equal(pools.length, 1);
    assert.equal(pools[0].workspace_key, "d:/proj-c");
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("loadPools：occupancy 缺 seat/agent_id 的条目丢弃；非 json 文件忽略；acting 只认 ===true", () => {
  const home = mkHome();
  try {
    fs.writeFileSync(path.join(home, "identity-pools", "notes.txt"), "ignore me", "utf8");
    writePool(home, "p.json", {
      workspace_key: "d:/proj-d",
      seats: SEATS5,
      occupancy: [
        { seat: "池章京甲", agent_id: "A1", acting: "true" }, // 字符串 true → 不落字段（与 server 同口径）
        { agent_id: "A2" }, // 缺 seat → 丢
        { seat: "池章京乙" }, // 缺 agent_id → 丢
        { seat: "池访客", agent_id: "A3", acting: true },
      ],
    });
    const pools = loadPools(home);
    assert.equal(pools.length, 1, ".txt 被忽略");
    assert.equal(pools[0].occupancy.length, 2, "两条合格条目保留");
    const a1 = pools[0].occupancy.find((o) => o.agent_id === "A1");
    assert.equal(a1.acting, undefined, 'acting:"true" 不得被 truthy 当真（面板与 server 同口径）');
    const a3 = pools[0].occupancy.find((o) => o.agent_id === "A3");
    assert.equal(a3.acting, true);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

// ── 二、poolsView ────────────────────────────────────────────────────────

test("poolsView：空数组 → []（无池不摆空壳）", () => {
  assert.deepEqual(poolsView([]), []);
});

test("poolsView：短名取 workspace_key 尾段；occupied/seats 计数正确", () => {
  const view = poolsView([
    {
      workspace_key: "d:/work/proj-a",
      seats: SEATS5,
      occupancy: [
        { seat: "池章京甲", agent_id: "A1", session_id: "session-aaaaaaaa" },
        { seat: "池访客", agent_id: "A2" },
      ],
    },
  ]);
  assert.equal(view.length, 1);
  assert.equal(view[0].short, "proj-a", "折叠组标题用尾段");
  assert.equal(view[0].workspace_key, "d:/work/proj-a", "全路径保留供 title 悬浮");
  assert.equal(view[0].seats, 5);
  assert.equal(view[0].occupied, 2);
});

test("poolsView：未占席也出行（全编制可见，空位是制度事实）", () => {
  const view = poolsView([{ workspace_key: "d:/p", seats: SEATS5, occupancy: [] }]);
  assert.equal(view[0].rows.length, 5, "5 席全列出");
  assert.equal(view[0].rows.every((r) => r.occupied === false), true);
  assert.equal(view[0].occupied, 0);
});

test("poolsView：可路由形状判据与桥同口径（session- 前缀合法；sess_ / 空 / 缺失均不可路由）", () => {
  const view = poolsView([
    {
      workspace_key: "d:/p",
      seats: SEATS5,
      occupancy: [
        { seat: "池中书", agent_id: "A1", session_id: "session-45e20de9-8b16" }, // 可路由
        { seat: "池参议", agent_id: "A2", session_id: "sess-de-00100-406b" }, // zcode 形状 → 不可路由
        { seat: "池章京甲", agent_id: "A3" }, // 缺 session_id
      ],
    },
  ]);
  const by = Object.fromEntries(view[0].rows.map((r) => [r.seat, r]));
  assert.equal(by["池中书"].routable, true, "session- 形状可路由");
  assert.equal(by["池参议"].routable, false, "sess_ 形状不可路由（桥会跳过）");
  assert.equal(by["池章京甲"].routable, false, "缺 session_id 不可路由");
  assert.equal(by["池章京甲"].occupied, true, "但仍是已占用席");
});

test("poolsView：池参议行带省审标记（不构成跨源 L1），others 不带", () => {
  const view = poolsView([{ workspace_key: "d:/p", seats: SEATS5, occupancy: [] }]);
  const by = Object.fromEntries(view[0].rows.map((r) => [r.seat, r]));
  assert.equal(by["池参议"].provincial, true, "池参议＝省审边界");
  assert.equal(by["池中书"].provincial, false);
  assert.equal(by["池章京甲"].provincial, false);
});

test("poolsView：模板外占用席补列并标 off_template（不隐藏，供事后追）", () => {
  const view = poolsView([
    {
      workspace_key: "d:/p",
      seats: SEATS5,
      occupancy: [{ seat: "池已改名席", agent_id: "A9", session_id: "session-zzzz" }],
    },
  ]);
  assert.equal(view[0].rows.length, 6, "5 模板席 + 1 模板外");
  const extra = view[0].rows.find((r) => r.seat === "池已改名席");
  assert.equal(extra.off_template, true);
  assert.equal(extra.occupied, true);
  assert.equal(view[0].occupied, 1, "模板外也计入占用");
});

test("poolsView：多池按输入顺序逐池输出（每池独立折叠组）", () => {
  const view = poolsView([
    { workspace_key: "d:/a", seats: SEATS5, occupancy: [] },
    { workspace_key: "d:/b", seats: SEATS5, occupancy: [] },
  ]);
  assert.equal(view.length, 2);
  assert.deepEqual(view.map((v) => v.short), ["a", "b"]);
});

test("poolsView：容错——非数组输入不炸", () => {
  assert.deepEqual(poolsView(undefined), []);
  assert.deepEqual(poolsView(null), []);
});
