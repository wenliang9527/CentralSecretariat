// test-import-graph.mjs — bus-watch 导入面冒烟（2026-12-01 全排互检 t-0403 左相 P1 根治件）。
//
// 咬住什么：①模块图完整——bus-watch.mjs 被**真 import**时不炸（ERR_MODULE_NOT_FOUND 即红）。
//   存量盲区实证（左相 t-0403）：矩阵十行全是「抽源码字符串」或 import 树内已有件，bus-watch
//   在 OSS 导出树里 import 断了矩阵照样满绿——没有任何一行真 import 它。本行补上该面。
// ②import 守卫在位——源码结构锚断言 `import.meta.url === pathToFileURL` 判据在源（左相实弹事故：
//   无守卫时 await import 即真起值守器一轮、抬五席游标；守卫在位＝import 冒烟本身才安全）。
//   结构锚排在 import 动作**之前**：守卫被拆时先红，不会先把真值守器跑起来。
// 用法：node --test tools/test-import-graph.mjs（主仓与 OSS 导出树都可跑——两树都带全套件）。
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

const HERE = path.dirname(fileURLToPath(import.meta.url));

test("结构锚：bus-watch import 守卫在位（无守卫＝import 即真起值守器——t-0403 左相实弹事故面）", () => {
  const src = readFileSync(path.join(HERE, "bus-watch.mjs"), "utf8");
  assert.match(src, /import\.meta\.url === pathToFileURL\(path\.resolve\(process\.argv\[1\]\)\)\.href/, "import 守卫判据在源（被拆即红）");
  assert.match(src, /if \(invokedDirectly\)/, "守卫分支包裹 main() 调用");
});

test("导入面冒烟：bus-watch.mjs 真 import 不炸（模块图完整——OSS 树残件即红）", async () => {
  const mod = await import("./bus-watch.mjs");
  assert.ok(mod !== undefined, "import 成功（守卫在位：不执行守卫动作，只验模块图）");
});
