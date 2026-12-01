// state.test.mjs — 状态文件：原子写、损坏回落、v1→v2 自动升级、去重集合、待补投队列。
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  STATE_VERSION,
  emptyState,
  enqueuePending,
  injectedTaskIds,
  ledgerOffsetOf,
  loadState,
  markInjected,
  saveState,
  setLedgerOffset,
  takePending,
} from "../src/state.js";

const KEY = "d:/ws/.agent-bus";

function tmpDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bus-bridge-state-"));
  return { dir, file: path.join(dir, "sub", "state.json"), cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

test("首次运行：ENOENT 回落空状态并给 reason", () => {
  const t = tmpDir();
  try {
    const r = loadState(t.file);
    assert.equal(r.reason, "first-run");
    assert.equal(r.state.schema_version, STATE_VERSION);
    assert.deepEqual(r.state.offsets, {});
    assert.deepEqual(ledgerOffsetOf(r.state, KEY), { offset: 0, tail: "", lastSeq: 0 });
  } finally {
    t.cleanup();
  }
});

test("带 BOM 的状态文件仍能读出（否则回落空态 → 水位归零 → 历史任务全重投）", () => {
  const t = tmpDir();
  try {
    fs.mkdirSync(path.dirname(t.file), { recursive: true });
    const body = JSON.stringify({
      schema_version: STATE_VERSION,
      offsets: { [KEY]: { offset: 28184, tail: "T", lastSeq: 109 } },
      injected: [],
      pending: [],
    });
    fs.writeFileSync(t.file, `\uFEFF${body}`, "utf8");
    const r = loadState(t.file);
    assert.equal(r.reason, undefined, "BOM 不该被当成损坏");
    assert.deepEqual(ledgerOffsetOf(r.state, KEY), { offset: 28184, tail: "T", lastSeq: 109 });
  } finally {
    t.cleanup();
  }
});

test("损坏 JSON / 版本不符 → 空状态，不抛", () => {
  const t = tmpDir();
  try {
    fs.mkdirSync(path.dirname(t.file), { recursive: true });
    fs.writeFileSync(t.file, "{not json", "utf8");
    assert.equal(loadState(t.file).reason, "corrupt-json");

    fs.writeFileSync(t.file, JSON.stringify({ schema_version: 99 }), "utf8");
    assert.equal(loadState(t.file).reason, "version-mismatch");
  } finally {
    t.cleanup();
  }
});

test("v1 状态自动升级：水位不继承（保守跳过），injected/pending 保留，并留诊断", () => {
  const t = tmpDir();
  try {
    fs.mkdirSync(path.dirname(t.file), { recursive: true });
    fs.writeFileSync(
      t.file,
      JSON.stringify({
        schema_version: 1,
        offset: 38305,
        tail: "OLDTAIL",
        lastSeq: 137,
        injected: [{ taskId: "t-0020", seq: 115, at: "2026-11-15T11:34:25.570Z" }],
        pending: [{ taskId: "t-old", seq: 50, trigger: "x", reason: "busy", queued_at: "2026-11-15T00:00:00Z" }],
        updated_at: "2026-11-15T14:12:15.492Z",
      }),
      "utf8",
    );
    const r = loadState(t.file);
    assert.equal(r.reason, undefined, "升级不是损坏，不许回落到空态");
    assert.ok(r.migrated, "必须报告迁移事实");
    assert.equal(r.migrated.from, 1);
    assert.match(r.migrated.note, /宁可不投历史/);
    // 关键：旧水位**不继承**——这正是「宁可不投历史，不可重投历史」的落点
    assert.deepEqual(ledgerOffsetOf(r.state, KEY), { offset: 0, tail: "", lastSeq: 0 });
    assert.equal(r.state.offsets[KEY], undefined, "不许把旧水位塞给第一本账（那等于猜归属）");
    // 但已投记录与未投出去的活必须保住
    assert.deepEqual(r.state.injected.map((row) => row.taskId), ["t-0020"]);
    assert.deepEqual(r.state.pending.map((row) => row.taskId), ["t-old"]);
    assert.equal(r.state.pending[0].ledgerKey, "", "账归属留空，由 tick 按第一本账补齐");
  } finally {
    t.cleanup();
  }
});

test("save → load 往返保真（多账水位互不干扰），且目录不存在时自动建", () => {
  const t = tmpDir();
  try {
    const state = emptyState();
    setLedgerOffset(state, KEY, { offset: 1234, tail: "tail", lastSeq: 93 });
    setLedgerOffset(state, "d:/other/.agent-bus", { offset: 7, tail: "x", lastSeq: 3 });
    saveState(t.file, state);
    const back = loadState(t.file);
    assert.deepEqual(ledgerOffsetOf(back.state, KEY), { offset: 1234, tail: "tail", lastSeq: 93 });
    assert.deepEqual(ledgerOffsetOf(back.state, "d:/other/.agent-bus"), { offset: 7, tail: "x", lastSeq: 3 });
    assert.equal(typeof back.state.updated_at, "string");
  } finally {
    t.cleanup();
  }
});

test("setLedgerOffset 局部更新：只改传进来的字段，其余保持", () => {
  const state = emptyState();
  setLedgerOffset(state, KEY, { offset: 100, tail: "A", lastSeq: 5 });
  setLedgerOffset(state, KEY, { offset: 200 });
  assert.deepEqual(ledgerOffsetOf(state, KEY), { offset: 200, tail: "A", lastSeq: 5 });
});

test("写盘不留临时文件", () => {
  const t = tmpDir();
  try {
    saveState(t.file, emptyState());
    const leftovers = fs.readdirSync(path.dirname(t.file)).filter((name) => name.includes(".tmp-"));
    assert.equal(leftovers.length, 0);
  } finally {
    t.cleanup();
  }
});

test("markInjected 同任务只留最新一条，且进 injectedTaskIds", () => {
  const state = emptyState();
  markInjected(state, { taskId: "t-1", seq: 10 });
  markInjected(state, { taskId: "t-1", seq: 11, ledgerKey: KEY });
  markInjected(state, { taskId: "t-2", seq: 12 });
  assert.equal(state.injected.length, 2);
  assert.deepEqual([...injectedTaskIds(state)].sort(), ["t-1", "t-2"]);
  assert.equal(state.injected.find((row) => row.taskId === "t-1").ledgerKey, KEY, "账归属要记下来（面板按账看投递）");
});

test("待补投队列：去重、出队、上限裁剪", () => {
  const state = emptyState();
  assert.equal(enqueuePending(state, { taskId: "t-1", seq: 1, trigger: "a", reason: "busy" }), true);
  assert.equal(enqueuePending(state, { taskId: "t-1", seq: 1, trigger: "a", reason: "busy" }), false);
  assert.equal(state.pending.length, 1);

  const head = takePending(state);
  assert.equal(head.taskId, "t-1");
  assert.equal(state.pending.length, 0);
  assert.equal(takePending(state), undefined);

  for (let i = 0; i < 60; i += 1) enqueuePending(state, { taskId: `t-${i}`, seq: i, trigger: "x" });
  assert.ok(state.pending.length <= 50, "队列超过 50 时裁掉最老的");
  assert.equal(state.pending.at(-1).taskId, "t-59");
});

test("坏行过滤：injected/pending 里的畸形条目被丢弃", () => {
  const t = tmpDir();
  try {
    fs.mkdirSync(path.dirname(t.file), { recursive: true });
    fs.writeFileSync(
      t.file,
      JSON.stringify({
        schema_version: STATE_VERSION,
        offsets: {},
        injected: [{ taskId: "t-1", seq: 1 }, { taskId: 42, seq: 1 }, null],
        pending: [{ taskId: "t-2", seq: 2, trigger: "x" }, { taskId: "t-3" }],
      }),
      "utf8",
    );
    const { state } = loadState(t.file);
    assert.equal(state.injected.length, 1);
    assert.equal(state.pending.length, 1);
  } finally {
    t.cleanup();
  }
});

// ── idle 阈值下发字段（t-0044 一般 2：面板读桥 state 对齐休眠判读阈值）────────

test("idle 字段 round-trip：合法 thresholdMs 透传，非法归 null（纯加字段向后兼容）", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "state-idle-"));
  const file = path.join(dir, "state.json");
  const s1 = emptyState();
  s1.idle = { thresholdMs: 7200000 };
  saveState(file, s1);
  const loaded1 = loadState(file);
  assert.equal(loaded1.state.idle?.thresholdMs, 7200000, "合法值 round-trip 存活");
  assert.equal(loaded1.reason, undefined);
  // 旧版文件（无 idle 字段）→ null，不炸
  fs.writeFileSync(file, JSON.stringify({ schema_version: 2, offsets: {}, injected: [], pending: [], updated_at: "x", migration: null }), "utf8");
  const loaded2 = loadState(file);
  assert.equal(loaded2.state.idle, null, "旧文件无 idle → null（面板回落默认 6h）");
  // 非法值（负数/字符串）→ null
  fs.writeFileSync(file, JSON.stringify({ schema_version: 2, offsets: {}, injected: [], pending: [], updated_at: "x", migration: null, idle: { thresholdMs: -5 } }), "utf8");
  const loaded3 = loadState(file);
  assert.equal(loaded3.state.idle, null, "非法 thresholdMs 归 null");
  fs.rmSync(dir, { recursive: true, force: true });
});
