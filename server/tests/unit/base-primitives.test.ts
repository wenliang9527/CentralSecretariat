// base.ts 原语微测（QX-02 覆盖率阈值提额附带件：THRESHOLDS 70/65/70 → 80/80/70 的前提面）。
// base.ts 是叶模块（零仓内 import），全部原语可纯函数直测；本卷按「主干＋边界」最小充分面写，
// 注册进 tools/test-coverage.mjs COVERAGE_SUITES 组合（c8 per-file 数字说话），同时注册进
// tools/test-all.mjs 矩阵（独立行）。
// 纪律：只测现状行为不扩语义——发现的行为疑点记挂账，不在测试里「顺手修」。
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { gzipSync } from "node:zlib";
// 统一从 base.js 直源 import（叶模块唯一真源；store.js 只是 re-export——双链 import 会让 c8
// 把同文件记两份 coverage 记录，合并时数字失真）。
import {
  isPayloadGcExpiredByMtime,
  readJson,
  writeJsonAtomic,
  appendJsonlLine,
  readJsonl,
  readJsonlGz,
  sha256hex,
  truncateUtf8,
  payloadRefOf,
  payloadRefToPath,
  DEFAULTS,
  SCHEMA_VERSION,
} from "../../src/store/base.js";
// readJsonlStream（QX-01① 新增）不在 store.js 67 名公开面（消费方直 import base.js——同 segments.ts 形态）
import { readJsonlStream } from "../../src/store/base.js";

function tmpDir(prefix: string): { dir: string; cleanup: () => void } {
  const dir = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), prefix));
  return { dir, cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

describe("base.isPayloadGcExpiredByMtime", () => {
  const NOW = 1_000_000_000_000;
  test("超龄 mtime → true；新鲜 → false", () => {
    assert.equal(isPayloadGcExpiredByMtime(NOW - DEFAULTS.payloadGcAgeMs - 1, NOW), true);
    assert.equal(isPayloadGcExpiredByMtime(NOW - DEFAULTS.payloadGcAgeMs + 5_000, NOW), false);
  });
  test("恰等于 maxAge（now-mtime==maxAge）不算过期（严格大于）", () => {
    assert.equal(isPayloadGcExpiredByMtime(NOW - DEFAULTS.payloadGcAgeMs, NOW), false);
  });
  test("非数字／NaN／Infinity → false（防误清面）", () => {
    assert.equal(isPayloadGcExpiredByMtime(undefined, NOW), false);
    assert.equal(isPayloadGcExpiredByMtime("123", NOW), false);
    assert.equal(isPayloadGcExpiredByMtime(Number.NaN, NOW), false);
    assert.equal(isPayloadGcExpiredByMtime(Number.POSITIVE_INFINITY, NOW), false);
  });
  test("自定义 maxAgeMs 生效", () => {
    assert.equal(isPayloadGcExpiredByMtime(NOW - 100, NOW, 50), true);
    assert.equal(isPayloadGcExpiredByMtime(NOW - 100, NOW, 200), false);
  });
});

describe("base.readJson", () => {
  test("正常读＋BOM 剥离（t-0054 §四）＋坏 JSON/不存在 → null", () => {
    const { dir, cleanup } = tmpDir("base-rj-");
    try {
      const f = path.join(dir, "a.json");
      fs.writeFileSync(f, '{"x":1}', "utf8");
      assert.deepEqual(readJson<{ x: number }>(f), { x: 1 });
      fs.writeFileSync(f, "﻿" + '{"x":2}', "utf8"); // U+FEFF BOM 前缀（PowerShell 5.1 写单 BOM 形态） // U+FEFF BOM 前缀
      assert.deepEqual(readJson<{ x: number }>(f), { x: 2 }, "BOM 必须剥离后可解析");
      fs.writeFileSync(f, "{broken", "utf8");
      assert.equal(readJson(f), null);
      assert.equal(readJson(path.join(dir, "nope.json")), null);
    } finally {
      cleanup();
    }
  });
});

describe("base.writeJsonAtomic", () => {
  test("写读回＋嵌套目录自建＋mode 参数", () => {
    const { dir, cleanup } = tmpDir("base-wj-");
    try {
      const deep = path.join(dir, "n1", "n2", "a.json");
      writeJsonAtomic(deep, { k: [1, 2] });
      assert.deepEqual(readJson<{ k: number[] }>(deep), { k: [1, 2] });
      const modeFile = path.join(dir, "m.json");
      writeJsonAtomic(modeFile, {}, 0o600);
      const mode = process.platform === "win32" ? undefined : fs.statSync(modeFile).mode & 0o777;
      if (mode !== undefined) assert.equal(mode, 0o600, "POSIX 下 mode 须生效");
      assert.ok(!fs.existsSync(modeFile + ".tmp-"), "tmp 文件必须已 rename 不残留");
    } finally {
      cleanup();
    }
  });
});

describe("base.appendJsonlLine", () => {
  test("两行追加读回＋嵌套目录自建", () => {
    const { dir, cleanup } = tmpDir("base-aj-");
    try {
      const f = path.join(dir, "n", "l.jsonl");
      appendJsonlLine(f, { i: 1 });
      appendJsonlLine(f, { i: 2 });
      const raw = fs.readFileSync(f, "utf8");
      assert.equal(raw, '{"i":1}\n{"i":2}\n', "逐行 JSON＋换行结尾");
      assert.deepEqual(readJsonl<{ i: number }>(f).rows, [{ i: 1 }, { i: 2 }]);
    } finally {
      cleanup();
    }
  });
});

describe("base.readJsonl", () => {
  test("正常/末尾残行 truncatedTail/中途坏行跳过/空文件/不存在", () => {
    const { dir, cleanup } = tmpDir("base-rjl-");
    try {
      const f = path.join(dir, "a.jsonl");
      fs.writeFileSync(f, '{"i":1}\n{"i":2}\n', "utf8");
      assert.deepEqual(readJsonl<{ i: number }>(f), { rows: [{ i: 1 }, { i: 2 }], truncatedTail: false });

      fs.writeFileSync(f, '{"i":1}\n{"i":2}', "utf8"); // 末行无换行
      const r2 = readJsonl<{ i: number }>(f);
      assert.deepEqual(r2.rows, [{ i: 1 }]);
      assert.equal(r2.truncatedTail, true, "无换行结尾的末行＝截断行，丢弃并标记");

      fs.writeFileSync(f, '{"i":1}\n{broken\n{"i":3}\n', "utf8");
      const r3 = readJsonl<{ i: number }>(f);
      assert.deepEqual(r3.rows, [{ i: 1 }, { i: 3 }]);
      assert.equal(r3.truncatedTail, true, "中途坏行跳过并标记");

      fs.writeFileSync(f, "", "utf8");
      assert.deepEqual(readJsonl(f), { rows: [], truncatedTail: false });
      assert.deepEqual(readJsonl(path.join(dir, "nope.jsonl")), { rows: [], truncatedTail: false });
    } finally {
      cleanup();
    }
  });
});

describe("base.readJsonlStream", () => {
  test("rows 态与 onRow 态等价＋跨块 carry（chunkSize=1）", () => {
    const { dir, cleanup } = tmpDir("base-rjs-");
    try {
      const f = path.join(dir, "a.jsonl");
      const lines = Array.from({ length: 5 }, (_, i) => JSON.stringify({ i }));
      fs.writeFileSync(f, lines.join("\n") + "\n", "utf8");
      const r1 = readJsonlStream<{ i: number }>(f, { chunkSize: 3 }); // 块小于行——carry 逻辑必须拼回
      assert.deepEqual(r1.rows, [{ i: 0 }, { i: 1 }, { i: 2 }, { i: 3 }, { i: 4 }]);
      assert.equal(r1.truncatedTail, false);
      const seen: Array<{ i: number }> = [];
      readJsonlStream<{ i: number }>(f, { chunkSize: 3, onRow: (r) => seen.push(r) });
      assert.deepEqual(seen, r1.rows, "onRow 态与 rows 态结果集一致");
    } finally {
      cleanup();
    }
  });
  test("末尾残行 truncatedTail＋坏行跳过＋preFilter 面摘＋不存在文件", () => {
    const { dir, cleanup } = tmpDir("base-rjs2-");
    try {
      const f = path.join(dir, "a.jsonl");
      fs.writeFileSync(f, '{"k":"a"}\n{broken\n{"k":"b"}', "utf8"); // 末行无换行
      const r = readJsonl<{ k: string }>(f);
      assert.deepEqual(r.rows, [{ k: "a" }], "坏行跳过＋尾残行（无换行）丢弃");
      assert.equal(r.truncatedTail, true);

      const f2 = path.join(dir, "b.jsonl");
      fs.writeFileSync(f2, '{"kind":"task.created","i":1}\n{"kind":"other","i":2}\n', "utf8");
      const r2 = readJsonlStream<{ i: number }>(f2, { preFilter: '"task.created"' });
      assert.deepEqual(r2.rows, [{ kind: "task.created", i: 1 }], "preFilter 行级 substring 预筛");

      assert.deepEqual(readJsonlStream(path.join(dir, "nope.jsonl")), { rows: [], truncatedTail: false });
    } finally {
      cleanup();
    }
  });
});

describe("base.readJsonlGz", () => {
  test("gzip 读写回＋onYield 分批让出（BATCH=2000）＋坏文件", async () => {
    const { dir, cleanup } = tmpDir("base-rjg-");
    try {
      const f = path.join(dir, "a.jsonl.gz");
      const rows = Array.from({ length: 2500 }, (_, i) => JSON.stringify({ i }));
      fs.writeFileSync(f, gzipSync(Buffer.from(rows.join("\n") + "\n", "utf8")));
      let yields = 0;
      const r = await readJsonlGz<{ i: number }>(f, { onYield: () => (yields += 1) });
      assert.equal(r.rows.length, 2500);
      assert.equal(r.truncatedTail, false);
      assert.equal(yields, 1, "2500 行＝i=2000 一次让出（每 2000 行 setImmediate）");
      assert.deepEqual(await readJsonlGz(path.join(dir, "nope.gz")), { rows: [], truncatedTail: false });
    } finally {
      cleanup();
    }
  });
});

describe("base.sha256hex / truncateUtf8 / payloadRef 口径", () => {
  test("sha256hex 已知向量", () => {
    assert.equal(sha256hex("abc"), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
    assert.equal(sha256hex(""), "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
  });
  test("truncateUtf8：不超长原样／多字节边界回退／恰等长", () => {
    assert.equal(truncateUtf8("abcdef", 6), "abcdef");
    assert.equal(truncateUtf8("abcdef", 10), "abcdef", "buf.length ≤ maxBytes 原样返回");
    // 「中」三字节（E4 B8 AD）：maxBytes=2 处切在多字节内部 → 回退到 0
    assert.equal(truncateUtf8("中", 2), "");
    assert.equal(truncateUtf8("中", 3), "中");
    assert.equal(truncateUtf8("中中", 4), "中", "第二字节切进多字节 → 只留完整首字");
    assert.equal(Buffer.from(truncateUtf8("中中", 4), "utf8").length, 3, "截断结果不得含残字节");
  });
  test("payloadRefOf 正斜杠口径＋payloadRefToPath 双历史形态归一", () => {
    assert.equal(payloadRefOf("e123"), "events/e123.json");
    assert.equal(payloadRefToPath("events/e1.json"), "events/e1.json");
    assert.equal(payloadRefToPath("events\\e1.json"), "events/e1.json", "旧反斜杠形态读侧归一");
  });
  test("SCHEMA_VERSION/DEFAULTS 关键值冻结锚（漂移即红）", () => {
    assert.equal(SCHEMA_VERSION, 1);
    assert.equal(DEFAULTS.port, 17341);
    assert.equal(DEFAULTS.segmentSizeEvents, 50_000);
  });
});
