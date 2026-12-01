// bridge.test.mjs — M4 面板桥心跳（t-0022）
//
// 需求单：docs/面板桥心跳-需求单-v1.md §4 验收四场景
//   ① 正常 state.json（心跳绿、投递列表渲染）
//   ② 文件不存在（「桥未运行」）
//   ③ 损坏 JSON / 缺字段（优雅降级）
//   ④ 桥 lastSeq 落后台账 >5（黄标）
//
// 全部合成数据，无需真桥。派生函数是纯函数，测试直接喂 state 对象。
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import {
  HEARTBEAT_AMBER_MS,
  HEARTBEAT_GREEN_MS,
  RECENT_LIMIT,
  WATERMARK_LAG_THRESHOLD,
  bridgeWatermarkOf,
  deriveBridgeView,
  findBridgePatchFile,
  heartbeatOf,
  loadBridgeView,
  readBridgeConfig,
  readBridgeState,
  shortSessionId,
} from "../src/bridge.js";

function mkTmp(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

const NOW = Date.parse("2026-11-15T12:00:00.000Z");
const iso = (ms) => new Date(NOW - ms).toISOString();

/** 造一份正常状态的桥 state。 */
function healthyState(over = {}) {
  return {
    schema_version: 1,
    offset: 32628,
    tail: "…",
    lastSeq: 120,
    injected: [
      { taskId: "t-0019", seq: 104, at: "2026-11-15T10:48:20.204Z" },
      { taskId: "t-0020", seq: 115, at: "2026-11-15T11:34:25.570Z" },
      { taskId: "t-0021", seq: 120, at: "2026-11-15T12:15:32.445Z" },
    ],
    pending: [],
    updated_at: iso(10_000), // 10 秒前跳过 → 绿
    ...over,
  };
}

// ── 一、心跳判档 ─────────────────────────────────────────────────────────

test("heartbeatOf：<90s 绿、<10min 黄、更久红、缺失/坏值 unknown", () => {
  assert.equal(heartbeatOf(iso(HEARTBEAT_GREEN_MS - 1000), NOW).tone, "green");
  assert.equal(heartbeatOf(iso(HEARTBEAT_GREEN_MS + 1000), NOW).tone, "amber");
  assert.equal(heartbeatOf(iso(HEARTBEAT_AMBER_MS - 1000), NOW).tone, "amber");
  assert.equal(heartbeatOf(iso(HEARTBEAT_AMBER_MS + 1000), NOW).tone, "red");
  assert.equal(heartbeatOf(undefined, NOW).tone, "unknown");
  assert.equal(heartbeatOf("not-a-date", NOW).tone, "unknown");
  // 未来时间（时钟漂移）按「刚跳过」处理，不因几秒偏差报红
  const future = heartbeatOf(new Date(NOW + 5000).toISOString(), NOW);
  assert.equal(future.tone, "green");
  assert.equal(future.age_ms, 0);
});

// ── 二、验收①：正常 state → 心跳绿 + 投递列表 ────────────────────────────

test("验收①：正常 state → present、心跳绿、最近投递最多 5 条且最新在前", () => {
  const view = deriveBridgeView({ state: healthyState(), ledgerSeq: 120, config: { sessionId: "session-de-00001-7a41", intervalMs: 30000 }, nowMs: NOW });
  assert.equal(view.present, true);
  assert.equal(view.heartbeat.tone, "green");
  assert.equal(view.status_text, "桥在跳");
  assert.equal(view.recent.length, 3);
  // 最新在前
  assert.equal(view.recent[0].task_id, "t-0021");
  assert.equal(view.recent[0].seq, 120);
  assert.equal(view.recent[2].task_id, "t-0019");
  // 配置摘要
  assert.equal(view.config.interval_ms, 30000);
  assert.equal(view.config.session_id, "session-de-00001");
  assert.equal(view.schema_version, 1);
  assert.deepEqual(view.warnings, []);
});

test("投递列表上限 5 条（多投也只显示尾部 5 条）", () => {
  const many = Array.from({ length: 9 }, (_, i) => ({ taskId: `t-${i}`, seq: i, at: iso(1000) }));
  const view = deriveBridgeView({ state: healthyState({ injected: many }), ledgerSeq: 120, nowMs: NOW });
  assert.equal(view.recent.length, RECENT_LIMIT);
  assert.equal(view.recent[0].task_id, "t-8", "最新（数组尾部）在前");
});

test("待补投：数量与 taskId 列表", () => {
  const state = healthyState({ pending: [{ taskId: "t-a", seq: 1 }, { taskId: "t-b", seq: 2 }] });
  const view = deriveBridgeView({ state, ledgerSeq: 120, nowMs: NOW });
  assert.equal(view.pending.count, 2);
  assert.deepEqual(view.pending.task_ids, ["t-a", "t-b"]);
});

// ── 三、验收②：文件不存在 → 「桥未运行」──────────────────────────────────

test("验收②：state 缺失 → present:false + 「桥未运行」，不抛", () => {
  const view = deriveBridgeView({ state: undefined, ledgerSeq: 120, config: { intervalMs: 30000 }, nowMs: NOW });
  assert.equal(view.present, false);
  assert.equal(view.status_text, "桥未运行");
  assert.equal(view.heartbeat.tone, "unknown");
  assert.deepEqual(view.recent, []);
  assert.equal(view.pending.count, 0);
  // 台账 seq 仍要如实给出（桥没跑不代表台账没了）
  assert.equal(view.watermark.ledger_seq, 120);
  assert.equal(view.watermark.bridge_seq, null);
  assert.equal(view.watermark.lag, null);
});

test("readBridgeState：文件不存在返回 undefined（不抛）", () => {
  assert.equal(readBridgeState(path.join(mkTmp("abp-br-"), "nope.json")), undefined);
});

// ── 四、验收③：损坏 JSON / 缺字段 → 优雅降级 ──────────────────────────────

test("验收③：state.json 是坏 JSON → undefined → 桥未运行（不崩）", () => {
  const dir = mkTmp("abp-br-");
  const file = path.join(dir, "state.json");
  fs.writeFileSync(file, "{not json", "utf8");
  assert.equal(readBridgeState(file), undefined);
  const view = loadBridgeView({ stateFile: file, ledgerSeq: 5, nowMs: NOW });
  assert.equal(view.present, false);
  assert.equal(view.status_text, "桥未运行");
});

test("验收③：带 BOM 的 state.json 仍能解析（PowerShell 会写 BOM）", () => {
  const dir = mkTmp("abp-br-");
  const file = path.join(dir, "state.json");
  fs.writeFileSync(file, "\uFEFF" + JSON.stringify(healthyState()), "utf8");
  const state = readBridgeState(file);
  assert.notEqual(state, undefined, "BOM 不该被当成损坏文件");
  assert.equal(state.lastSeq, 120);
});

test("验收③：旧版桥无 injected/pending 字段 → 空数组 + warning，不崩", () => {
  const legacy = { schema_version: 1, lastSeq: 120, updated_at: iso(5000) };
  const view = deriveBridgeView({ state: legacy, ledgerSeq: 120, nowMs: NOW });
  assert.equal(view.present, true);
  assert.deepEqual(view.recent, []);
  assert.equal(view.pending.count, 0);
  assert.equal(view.warnings.length, 2, "两个缺字段各留一条 warning");
  assert.ok(view.warnings.every((w) => w.includes("旧版桥")));
});

test("验收③：字段类型离谱（injected 是字符串）→ 不崩，退化为空", () => {
  const weird = healthyState({ injected: "oops", pending: 42 });
  const view = deriveBridgeView({ state: weird, ledgerSeq: 120, nowMs: NOW });
  assert.deepEqual(view.recent, []);
  assert.equal(view.pending.count, 0);
  assert.equal(view.warnings.length, 2);
});

test("验收③：injected 里混入畸形条目 → 被过滤，好的仍渲染", () => {
  const mixed = healthyState({ injected: [null, { taskId: "t-good", seq: 5, at: iso(1000) }, { seq: 6 }, "str"] });
  const view = deriveBridgeView({ state: mixed, ledgerSeq: 120, nowMs: NOW });
  assert.equal(view.recent.length, 1);
  assert.equal(view.recent[0].task_id, "t-good");
});

// ── 五、验收④：水位落后 >5 标黄 ──────────────────────────────────────────

test("验收④：桥 lastSeq 落后台账 >5 → lagging:true + warning", () => {
  const state = healthyState({ lastSeq: 100 });
  const view = deriveBridgeView({ state, ledgerSeq: 120, nowMs: NOW });
  assert.equal(view.watermark.lag, 20);
  assert.equal(view.watermark.lagging, true);
  assert.ok(view.warnings.some((w) => w.includes("桥落后台账 20 条")));
});

test("验收④：落后恰好 5 条不标黄（阈值是 >5）", () => {
  const state = healthyState({ lastSeq: 115 });
  const view = deriveBridgeView({ state, ledgerSeq: 120, nowMs: NOW });
  assert.equal(view.watermark.lag, WATERMARK_LAG_THRESHOLD);
  assert.equal(view.watermark.lagging, false);
  assert.deepEqual(view.warnings, []);
});

test("验收④：桥领先台账（桥读过、面板还没读到）→ lag 为负，不标黄", () => {
  const state = healthyState({ lastSeq: 130 });
  const view = deriveBridgeView({ state, ledgerSeq: 120, nowMs: NOW });
  assert.equal(view.watermark.lag, -10);
  assert.equal(view.watermark.lagging, false);
});

test("台账 seq 未知（null）→ lag:null，不标黄", () => {
  const view = deriveBridgeView({ state: healthyState(), ledgerSeq: null, nowMs: NOW });
  assert.equal(view.watermark.lag, null);
  assert.equal(view.watermark.lagging, false);
});

// ── 六、配置摘要读取 ─────────────────────────────────────────────────────

test("readBridgeConfig：从真实形状的 patch 里抠出 sessionId / intervalMs", () => {
  const dir = mkTmp("abp-br-cfg-");
  const file = path.join(dir, "cordis.patch.yml");
  fs.writeFileSync(
    file,
    [
      "- insert:",
      "    - id: wenliang9527-agent-bus-panel",
      "      name: '@wenliang9527/dsh-agent-bus-panel'",
      "  - id: wenliang9527-agent-bus-bridge",
      "      name: '@wenliang9527/dsh-agent-bus-bridge'",
      "      config:",
      "        workspaceRoot: 'D:/ws'",
      "        sessionId: 'session-de-00001-7a41-4dbe-a30c-3ffb4a1f1b6d'",
      "        intervalMs: 30000",
      "        dryRun: false",
      "",
    ].join("\n"),
    "utf8",
  );
  const cfg = readBridgeConfig(file);
  assert.equal(cfg.sessionId, "session-de-00001-7a41-4dbe-a30c-3ffb4a1f1b6d");
  assert.equal(cfg.intervalMs, 30000);
});

test("readBridgeConfig：文件不存在 / 无桥块 → 空对象（显示「—」）", () => {
  assert.deepEqual(readBridgeConfig(path.join(mkTmp("abp-br-cfg-"), "nope.yml")), {});
  const dir = mkTmp("abp-br-cfg-");
  const file = path.join(dir, "cordis.patch.yml");
  fs.writeFileSync(file, "- insert:\n    - id: other-plugin\n", "utf8");
  assert.deepEqual(readBridgeConfig(file), {});
});

test("shortSessionId：截短成 session-xxxxxxxx；无则「—」", () => {
  assert.equal(shortSessionId("session-de-00001-7a41-4dbe-a30c-3ffb4a1f1b6d"), "session-de-00001");
  assert.equal(shortSessionId(undefined), "—");
  assert.equal(shortSessionId(""), "—");
  assert.equal(shortSessionId("weird-id-longer-than-12"), "weird-id-lon…");
});

test("findBridgePatchFile：在多 profile 里挑出含桥块的那份；都没有则 undefined", () => {
  const dshHome = mkTmp("abp-br-dsh-");
  fs.mkdirSync(path.join(dshHome, "profiles", "aaa-empty"), { recursive: true });
  fs.mkdirSync(path.join(dshHome, "profiles", "zzz-has"), { recursive: true });
  fs.writeFileSync(path.join(dshHome, "profiles", "aaa-empty", "cordis.patch.yml"), "- insert:\n    - id: nope\n", "utf8");
  fs.writeFileSync(path.join(dshHome, "profiles", "zzz-has", "cordis.patch.yml"), "- insert:\n    - id: x-agent-bus-bridge\n", "utf8");
  assert.match(findBridgePatchFile(dshHome), /zzz-has/);

  const empty = mkTmp("abp-br-dsh-");
  assert.equal(findBridgePatchFile(empty), undefined, "无 profiles 目录时返回 undefined，不抛");
});

// ── 七、组合：整份 loadBridgeView ────────────────────────────────────────

test("loadBridgeView：真跑一遍读盘 → 派生（含 state_path 供排障）", () => {
  const dshHome = mkTmp("abp-br-dsh-");
  const dir = path.join(dshHome, "agent-bus-bridge");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "state.json"), JSON.stringify(healthyState()), "utf8");

  const view = loadBridgeView({
    stateFile: path.join(dir, "state.json"),
    ledgerSeq: 120,
    nowMs: NOW,
  });
  assert.equal(view.present, true);
  assert.equal(view.heartbeat.tone, "green");
  assert.equal(view.recent[0].task_id, "t-0021");
  assert.equal(view.state_path, path.join(dir, "state.json"));
});

// ── 八、v0.4 多账兼容（t-0024 桥升级后仍要显示真话）────────────────────

test("bridgeWatermarkOf：v2 offsets 映射 → 取各账 lastSeq 最大值当全局水位，并给出账明细", () => {
  const wm = bridgeWatermarkOf({
    schema_version: 2,
    offsets: {
      "d:/ws-a/.agent-bus": { offset: 100, tail: "a", lastSeq: 11 },
      "d:/ws-b/.agent-bus": { offset: 200, tail: "b", lastSeq: 47 },
    },
  });
  assert.equal(wm.lastSeq, 47, "总线 seq 全局递增，最大值即最新水位");
  assert.equal(wm.schema, 2);
  assert.equal(wm.ledgers.length, 2);
  assert.equal(wm.ledgers.find((l) => l.key === "d:/ws-b/.agent-bus").offset, 200);
});

test("bridgeWatermarkOf：v1 单值 lastSeq 仍认（桥未升级时不显示「水位未知」）", () => {
  const wm = bridgeWatermarkOf({ schema_version: 1, lastSeq: 120 });
  assert.equal(wm.lastSeq, 120);
  assert.deepEqual(wm.ledgers, []);
  assert.equal(wm.schema, 1);
});

test("bridgeWatermarkOf：offsets 为空/畸形 → 水位 null 但不抛", () => {
  assert.equal(bridgeWatermarkOf({ schema_version: 2, offsets: {} }).lastSeq, null);
  assert.equal(bridgeWatermarkOf({ schema_version: 2, offsets: [] }).lastSeq, null);
  assert.equal(bridgeWatermarkOf(undefined).lastSeq, null);
});

test("deriveBridgeView：v2 多账 state → 水位算得对、账明细透出、落后判定照旧", () => {
  const view = deriveBridgeView({
    state: {
      schema_version: 2,
      offsets: {
        "d:/ws-a/.agent-bus": { offset: 100, tail: "a", lastSeq: 100 },
        "d:/ws-b/.agent-bus": { offset: 200, tail: "b", lastSeq: 118 },
      },
      injected: [{ taskId: "t-1", seq: 118, at: "2026-11-15T11:59:00.000Z" }],
      pending: [],
      updated_at: iso(5_000),
    },
    ledgerSeq: 120,
    config: { sessionId: "session-abc", intervalMs: 30_000, busDirs: ["d:/ws-a/.agent-bus", "d:/ws-b/.agent-bus"] },
    nowMs: NOW,
  });
  assert.equal(view.present, true);
  assert.equal(view.watermark.bridge_seq, 118);
  assert.equal(view.watermark.lag, 2);
  assert.equal(view.watermark.lagging, false, "落后 2 条未超阈值");
  assert.equal(view.ledgers.length, 2, "多账明细要透给界面");
  assert.equal(view.schema_version, 2);
  assert.equal(view.config.ledger_count, 2);
  assert.equal(view.recent[0].task_id, "t-1");
});

test("readBridgeConfig：v0.4 的 busDirs 列表能数出账数（旧的 workspaceRoot 写法则无该字段）", () => {
  const dir = mkTmp("abp-br-cfg4-");
  const file = path.join(dir, "cordis.patch.yml");
  fs.writeFileSync(
    file,
    [
      "- insert:",
      "    - id: wenliang9527-agent-bus-bridge",
      "      name: '@wenliang9527/dsh-agent-bus-bridge'",
      "      config:",
      "        busDirs:",
      "          - 'D:/ws-a/.agent-bus'",
      "          - 'D:/ws-b/.agent-bus'",
      "        sessionId: 'session-de-00001-7a41-4dbe-a30c-3ffb4a1f1b6d'",
      "        intervalMs: 30000",
      "",
    ].join("\n"),
    "utf8",
  );
  const cfg = readBridgeConfig(file);
  assert.equal(cfg.busDirs.length, 2);
  assert.equal(cfg.intervalMs, 30000);

  const legacy = path.join(mkTmp("abp-br-cfg4-"), "cordis.patch.yml");
  fs.writeFileSync(
    legacy,
    ["- insert:", "    - id: x-agent-bus-bridge", "      config:", "        workspaceRoot: 'D:/ws'", ""].join("\n"),
    "utf8",
  );
  assert.equal(readBridgeConfig(legacy).busDirs, undefined, "旧写法没有 busDirs 字段，不臆造");
});
