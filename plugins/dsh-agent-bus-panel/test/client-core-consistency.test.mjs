// client-core-consistency.test.mjs — Client 判据层双真源一致性锚（QX-03 拆分件④，t-0484）
//
// 背景：宿主 ModuleLoader 是单 bundle 硬约束（boot graph 每插件一个 clientPath；浏览器闭包禁
// ESM import；双 load 块的子 id 不在 HMR 失效面）——panel client 的判据纯函数层无法在运行时
// 拆出独立模块。本测试锚钉「双真源」形态的一致性：
//   · 真源 A：src/client-core.js（ESM，Node 测试直 import——判据的可测/可审面）
//   · 真源 B：src/client.js（宿主闭包内的同形实现——运行时唯一执行体）
// 两者的实现体逐 token 同形（抽函数体比对，空白差异容忍）；任一侧改动不同步即红——
// 这是「抽不动但拆了」形态下防漂移的唯一机器闸。
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CORE = path.resolve(HERE, "..", "src", "client-core.js");
const CLIENT = path.resolve(HERE, "..", "src", "client.js");

const coreSrc = fs.readFileSync(CORE, "utf8");
const clientSrc = fs.readFileSync(CLIENT, "utf8");

/** 抽某文件的函数体（四空格缩进版 client.js 与零缩进版 client-core 通用：按 function 名切片到平衡括号）。 */
function extractFn(src, name) {
  const m = src.match(new RegExp(`function ${name}\\([^)]*\\) \\{`));
  if (!m) return null;
  const start = m.index;
  let depth = 0,
    i = start;
  for (; i < src.length; i++) {
    if (src[i] === "{") depth++;
    else if (src[i] === "}") {
      depth--;
      if (depth === 0) break;
    }
  }
  return src.slice(start, i + 1);
}

/** 抽 const 常量表体（到第一个 `}` 行）。 */
function extractConst(src, name) {
  const m = src.match(new RegExp(`(?:var|const|let) ${name} = \\{`));
  if (!m) return null;
  const start = m.index;
  let depth = 0,
    i = start;
  for (; i < src.length; i++) {
    if (src[i] === "{") depth++;
    else if (src[i] === "}") {
      depth--;
      if (depth === 0) break;
    }
  }
  return src.slice(start, i + 1);
}

/** 归一化：剥全部空白＋声明词＋分号＋引号风格差异——格式面不构成漂移（prettier 双引号/分号
 *  vs 宿主闭包单引号/无分号是风格不是语义）；判据语义漂移（token 序变化）才红。 */
const norm = (s) =>
  s
    .replace(/\s+/g, "")
    .replace(/^(var|const|let)/, "")
    .replace(/;/g, "")
    .replace(/["']/g, "");

const FN_PAIRS = [
  "cls",
  "baseName",
  "parentPath",
  "fmtTime",
  "fmtSecs",
  "fmtAgo",
  "shortSession",
  "sameJson",
  "wartimeEnabledOf",
  "shouldShowTab",
  "shouldSendConditional",
  "schemeOf",
  "hitQuery",
];
const CONST_PAIRS = ["STATUS_MARK", "PRESENCE_TEXT"];

test("①判据层真源存在：client-core.js 导出面与 client.js 实现面同名同数", () => {
  for (const name of FN_PAIRS) {
    assert.ok(extractFn(coreSrc, name), `client-core.js 缺 function ${name}`);
    assert.ok(extractFn(clientSrc, name), `client.js 缺 function ${name}（运行时唯一执行体，删侧即断）`);
  }
  for (const name of CONST_PAIRS) {
    assert.ok(extractConst(coreSrc, name), `client-core.js 缺 const ${name}`);
    assert.ok(extractConst(clientSrc, name), `client.js 缺 const ${name}`);
  }
});

test("②逐函数实现体同形（剥空白后全等——任一侧改动不同步即红）", () => {
  const drift = [];
  for (const name of FN_PAIRS) {
    const a = norm(extractFn(coreSrc, name));
    const b = norm(extractFn(clientSrc, name));
    if (a !== b)
      drift.push(`function ${name}：client-core 与 client.js 实现体不同形（改一侧必须同步另一侧）`);
  }
  for (const name of CONST_PAIRS) {
    const a = norm(extractConst(coreSrc, name));
    const b = norm(extractConst(clientSrc, name));
    if (a !== b) drift.push(`const ${name}：两源不同形`);
  }
  assert.deepEqual(drift, [], `判据层双真源漂移：\n${drift.join("\n")}`);
});

test("③行为真源＝client-core（直 import 抽查两代表函数，语义与主壳实现一致）", async () => {
  const core = await import("file:///" + CORE.replaceAll("\\", "/"));
  // sameJson：深比较语义抽查
  assert.equal(core.sameJson({ a: [1, { b: 2 }] }, { a: [1, { b: 2 }] }), true);
  assert.equal(core.sameJson({ a: 1 }, { a: 2 }), false);
  assert.equal(core.sameJson([1, 2], [2, 1]), false, "数组按序");
  // shouldSendConditional：双条件缺一不可（面板重开空屏 bug 的判据）
  assert.equal(core.shouldSendConditional({ etag: "x", has: true }, true), true);
  assert.equal(core.shouldSendConditional({ etag: "x", has: true }, false), false, "本地无数据禁止条件请求");
  assert.equal(core.shouldSendConditional(undefined, true), false);
  // shouldShowTab / wartimeEnabledOf
  assert.equal(core.shouldShowTab({ wartime: true }, false), false);
  assert.equal(core.shouldShowTab({ wartime: false }, false), true);
  assert.equal(
    core.wartimeEnabledOf([
      { ide: "a", presence: "active" },
      { ide: "b", presence: "recent" },
      { ide: "c", presence: "idle" },
    ]),
    false,
    "非在场不计",
  );
  assert.equal(
    core.wartimeEnabledOf([
      { ide: "a", presence: "active" },
      { ide: "b", presence: "active" },
      { ide: "c", presence: "recent" },
    ]),
    true,
  );
});
