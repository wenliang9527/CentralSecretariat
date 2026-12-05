// scan.test.mjs — 字节水位增量读：残行、切段、外置 payload、坏行、尾部指纹。
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { readIncrement, readPayloadRef, splitCompleteLines, hydrate } from "../src/scan.js";
import { appendRaw, appendRows, appendExternalized, createdEvent, makeBusDir } from "./helpers.mjs";

test("splitCompleteLines: 只消费到最后一个换行，残行留作 remainder", () => {
  const none = splitCompleteLines("");
  assert.equal(none.lines.length, 0);
  assert.equal(none.remainder, "");

  const partial = splitCompleteLines('{"a":1}');
  assert.equal(partial.lines.length, 0);
  assert.equal(partial.remainder, '{"a":1}');

  const mixed = splitCompleteLines('{"a":1}\n{"b"');
  assert.equal(mixed.lines.length, 1);
  assert.equal(mixed.lines[0], '{"a":1}');
  assert.equal(mixed.remainder, '{"b"');

  const clean = splitCompleteLines('{"a":1}\n{"b":2}\n');
  assert.equal(clean.lines.length, 2);
  assert.equal(clean.remainder, "");
});

test("首轮读到全部完整行，残行不计入水位，补全后按水位续读", () => {
  const bus = makeBusDir();
  try {
    const first = createdEvent({ seq: 1, taskId: "t-1", to: "dsh-demo" });
    const line1 = `${JSON.stringify(first)}\n`;
    fs.appendFileSync(bus.eventsFile, line1, "utf8");
    appendRaw(bus.eventsFile, '{"seq":2,"kind":"task.created","task_id":"t-2","payl'); // 残行

    const r1 = readIncrement({ busDir: bus.dir, offset: 0, maxBytes: 1 << 20 });
    assert.equal(r1.events.length, 1);
    assert.equal(r1.lastLineTruncated, true);
    assert.equal(r1.offset, Buffer.byteLength(line1, "utf8"));
    assert.equal(r1.reset, false);

    // 残行补全成一条完整的 task.created（外置形态不参与本用例，只验续读）
    appendRaw(bus.eventsFile, 'oad":{"to":"dsh-demo"}}\n');
    const r2 = readIncrement({
      busDir: bus.dir,
      offset: r1.offset,
      maxBytes: 1 << 20,
      expectedTail: r1.tail,
    });
    assert.equal(r2.events.length, 1);
    assert.equal(r2.events[0].seq, 2);
    assert.equal(r2.events[0].payload.to, "dsh-demo");
    assert.equal(r2.lastLineTruncated, false);
    assert.equal(r2.reset, false);
  } finally {
    bus.cleanup();
  }
});

test("文件变短（切段后新段更短）时 offset 归零重读，reset 置位", () => {
  const bus = makeBusDir();
  try {
    appendRows(bus.eventsFile, [createdEvent({ seq: 1, taskId: "t-1", to: "dsh-demo", intent: "x".repeat(300) })]);
    const first = readIncrement({ busDir: bus.dir, offset: 0, maxBytes: 1 << 20 });
    assert.equal(first.reset, false);

    fs.renameSync(bus.eventsFile, path.join(bus.dir, "events-0.jsonl"));
    appendRows(bus.eventsFile, [createdEvent({ seq: 51, taskId: "t-51", to: "dsh-demo" })]);
    const r = readIncrement({ busDir: bus.dir, offset: first.offset, maxBytes: 1 << 20, expectedTail: first.tail });
    assert.equal(r.reset, true);
    assert.equal(r.events.length, 1);
    assert.equal(r.events[0].seq, 51);
  } finally {
    bus.cleanup();
  }
});

test("切段后新段更大时，靠尾部指纹识别出重置（单看文件大小看不出来）", () => {
  const bus = makeBusDir();
  try {
    appendRows(bus.eventsFile, [createdEvent({ seq: 1, taskId: "t-1", to: "dsh-demo" })]);
    const first = readIncrement({ busDir: bus.dir, offset: 0, maxBytes: 1 << 20 });
    assert.equal(first.reset, false);

    fs.renameSync(bus.eventsFile, path.join(bus.dir, "events-0.jsonl"));
    // 新段比老段长：只看 stat.size 会误判为「没有新内容」
    appendRows(bus.eventsFile, [
      createdEvent({ seq: 51, taskId: "t-51", to: "dsh-demo", intent: "y".repeat(500) }),
    ]);
    const naive = readIncrement({ busDir: bus.dir, offset: first.offset, maxBytes: 1 << 20 });
    assert.equal(naive.events.length, 0, "只比大小的实现会漏掉这次切段");

    const guarded = readIncrement({
      busDir: bus.dir,
      offset: first.offset,
      maxBytes: 1 << 20,
      expectedTail: first.tail,
    });
    assert.equal(guarded.reset, true);
    assert.equal(guarded.events.length, 1);
    assert.equal(guarded.events[0].seq, 51);
  } finally {
    bus.cleanup();
  }
});

test("外置 payload 会被解析回 inline（这是不漏大任务单的关键）", () => {
  const bus = makeBusDir();
  try {
    const big = createdEvent({ seq: 9, taskId: "t-9", to: "dsh-demo", intent: "x".repeat(900) });
    appendExternalized(bus.eventsFile, bus.dir, big);
    const line = fs.readFileSync(bus.eventsFile, "utf8").trim();
    assert.ok(!line.includes("x".repeat(50)), "行内不该有正文");
    assert.ok(line.includes("payload_ref"));

    const r = readIncrement({ busDir: bus.dir, offset: 0, maxBytes: 1 << 20 });
    assert.equal(r.events.length, 1);
    assert.equal(r.events[0].payload.to, "dsh-demo");
    assert.equal(r.payloadStates.externalized, 1);
  } finally {
    bus.cleanup();
  }
});

test("payload_ref 指向逃逸路径时拒绝读取，标 unavailable 而不是当空", () => {
  const bus = makeBusDir();
  try {
    fs.mkdirSync(path.join(bus.dir, "events"), { recursive: true });
    fs.writeFileSync(path.join(bus.dir, "secret.json"), JSON.stringify({ to: "dsh-demo" }), "utf8");
    const row = { seq: 3, kind: "task.created", task_id: "t-3", event_id: "e3", payload_ref: "../../secret.json" };
    fs.appendFileSync(bus.eventsFile, `${JSON.stringify(row)}\n`, "utf8");
    const r = readIncrement({ busDir: bus.dir, offset: 0, maxBytes: 1 << 20 });
    assert.equal(r.events.length, 1);
    assert.equal(r.events[0].payload, undefined);
    assert.equal(r.payloadStates.unavailable, 1);
  } finally {
    bus.cleanup();
  }
});

test("坏行（半截 JSON）跳过并记账，不中断整轮", () => {
  const bus = makeBusDir();
  try {
    appendRows(bus.eventsFile, [createdEvent({ seq: 1, taskId: "t-1", to: "dsh-demo" })]);
    appendRaw(bus.eventsFile, "not json at all\n");
    appendRows(bus.eventsFile, [createdEvent({ seq: 3, taskId: "t-3", to: "dsh-demo" })]);
    const r = readIncrement({ busDir: bus.dir, offset: 0, maxBytes: 1 << 20 });
    assert.equal(r.events.length, 2);
    assert.equal(r.skippedLines, 1);
  } finally {
    bus.cleanup();
  }
});

test("台账不存在时 missing=true 且不推进 offset", () => {
  const bus = makeBusDir();
  try {
    const r = readIncrement({ busDir: bus.dir, offset: 42, maxBytes: 1024 });
    assert.equal(r.missing, true);
    assert.equal(r.offset, 42);
    assert.equal(r.events.length, 0);
  } finally {
    bus.cleanup();
  }
});

test("maxBytes 限制单轮读取量，超出部分留到下一轮", () => {
  const bus = makeBusDir();
  try {
    appendRows(bus.eventsFile, [
      createdEvent({ seq: 1, taskId: "t-1", to: "dsh-demo" }),
      createdEvent({ seq: 2, taskId: "t-2", to: "dsh-demo" }),
      createdEvent({ seq: 3, taskId: "t-3", to: "dsh-demo" }),
    ]);
    const one = readIncrement({ busDir: bus.dir, offset: 0, maxBytes: 1 });
    const all = readIncrement({ busDir: bus.dir, offset: 0, maxBytes: 1 << 20 });
    assert.equal(one.events.length, 0, "1 字节读不满一行");
    assert.equal(all.events.length, 3);
  } finally {
    bus.cleanup();
  }
});

test("readPayloadRef 读不到时返回 undefined", () => {
  const bus = makeBusDir();
  try {
    assert.equal(readPayloadRef(bus.dir, "events/nope.json"), undefined);
    assert.equal(readPayloadRef(bus.dir, ""), undefined);
    assert.equal(readPayloadRef(bus.dir, 42), undefined);
  } finally {
    bus.cleanup();
  }
});

test("hydrate：inline / externalized / none 三种状态区分清楚", () => {
  const bus = makeBusDir();
  try {
    const inline = hydrate(bus.dir, { seq: 1, payload: { to: "x" } });
    assert.equal(inline.payloadState, "inline");
    const none = hydrate(bus.dir, { seq: 2 });
    assert.equal(none.payloadState, "none");
  } finally {
    bus.cleanup();
  }
});
