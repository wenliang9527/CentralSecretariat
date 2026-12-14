// test-lint-face.mjs — lint 面锚：插件源码（.js）必须在静态检查面内，且全局按运行环境分（2026-12-13）。
// 背景：插件约 1.2 万行 .js 此前不在任何 lint 面内（规则面只收 .mjs）。本件两层：
// ① 静态层——现存的每个插件 .js 源文件都被规则块命中，且恰好落一个运行环境块。
//    匹配面一律从 config 数组里按 name 取真块，不另抄一份——块被摘掉、ignores 被删，本层要能看见。
// ② 实跑层（需根级 eslint 已装）——用 ESLint Node API 对探针文本真跑：服务端引用 window、
//    浏览器端引用 process、声明未用，都必须报 error。
// 依赖注意：规则面模块顶层 import @typescript-eslint/parser 与 globals（根 devDependencies）。
// CI 的 test/crossplatform/macos job 只装 server 依赖，这里动态 import 失败必须整件跳过——
// 2026-12-14 实锚：静态 import 让这五个 job 全红（ERR_MODULE_NOT_FOUND）；真正的看守由
// lint job（根依赖齐）单独跑本件。
// 用法：node --test tools/test-lint-face.mjs
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

let config = null;
try {
  ({ config } = await import("./lib/typescript-eslint-min.mjs"));
} catch (err) {
  // 只认「根依赖未装」（ERR_MODULE_NOT_FOUND）一种失败；规则面自身坏了必须炸出来，不能静默跳过。
  if (err?.code !== "ERR_MODULE_NOT_FOUND") throw err;
}

/** 只认本规则面用到的三种写法：双星加斜杠（零或多层目录）、双星、单星（不跨目录）。 */
const toRe = (glob) =>
  new RegExp(
    "^" +
      glob
        .replace(/[.*+?^${}()|[\]\\]/g, (c) => (c === "*" ? "\u0000" : `\\${c}`))
        .replace(/\u0000\u0000\//g, "(?:.*/)?")
        .replace(/\u0000\u0000/g, ".*")
        .replace(/\u0000/g, "[^/]*") +
      "$",
  );
const blockApplies = (block, rel) =>
  Array.isArray(block.files) &&
  block.files.some((g) => toRe(g).test(rel)) &&
  !(block.ignores ?? []).some((g) => toRe(g).test(rel));

function listPluginJs(dir = path.join(ROOT, "plugins"), rel = "plugins") {
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name === "node_modules" || e.name === "dist") continue;
    const r = `${rel}/${e.name}`;
    if (e.isDirectory()) out.push(...listPluginJs(path.join(dir, e.name), r));
    else if (e.name.endsWith(".js")) out.push(r);
  }
  return out.sort();
}

test("lint-face① 插件 .js 源文件全部在 lint 面内，且恰好落一个运行环境块", (t) => {
  if (!config) return t.skip("根依赖未装（CI 的 test/crossplatform/macos job）——本件由 lint job 跑");
  // 匹配器自检：三种写法的边界先钉住，免得下面「全部命中」是匹配器放水
  const anyJs = toRe("plugins/**/*.js");
  assert.ok(anyJs.test("plugins/a.js") && anyJs.test("plugins/x/y/b.js"));
  assert.ok(!anyJs.test("plugins/x/y/b.mjs") && !anyJs.test("src/plugins/a.js"));
  assert.ok(toRe("plugins/**/client.js").test("plugins/dsh-agent-bus-panel/src/client.js"));
  assert.ok(!toRe("plugins/**/client.js").test("plugins/dsh-agent-bus-panel/src/client-core.js"));

  const files = listPluginJs();
  assert.ok(files.length >= 30, `插件 .js 源文件应有三四十个（实得 ${files.length}）——列目录逻辑坏了`);
  const ruleBlocks = config.filter((b) => b.name === "cs/plugin-js");
  assert.equal(ruleBlocks.length, 1, "插件 .js 应恰有一个规则块（name=cs/plugin-js）");
  const { rules } = ruleBlocks[0];
  assert.equal(rules["no-undef"], "error", "插件 .js 必须开 no-undef（未定义变量）");
  assert.deepEqual(rules["no-unused-vars"], ["error", { args: "none", caughtErrors: "none" }]);
  for (const core of ["no-dupe-keys", "no-unreachable", "no-constant-condition", "no-self-assign"]) {
    assert.ok(rules[core] === "error" || rules[core]?.[0] === "error", `${core} 应为 error`);
  }
  const envBlocks = config.filter(
    (b) => typeof b.name === "string" && b.name.startsWith("cs/plugin-js-env/"),
  );
  assert.deepEqual(
    envBlocks.map((b) => b.name),
    ["cs/plugin-js-env/node", "cs/plugin-js-env/browser"],
    "应恰有服务端、浏览器端两个环境块",
  );
  // 环境互斥的全局各归各：服务端有 process 无 window，浏览器端反之。
  // （globals 包的全局值是 true／false——false＝只读、仍然启用；"off" 才是禁用。）
  const [nodeEnv, browserEnv] = envBlocks;
  const has = (block, name) => {
    const v = block.languageOptions.globals[name];
    return v !== undefined && v !== "off";
  };
  assert.ok(has(nodeEnv, "process") && !has(nodeEnv, "window"), "服务端环境块应只给 Node 全局");
  assert.ok(has(browserEnv, "window") && !has(browserEnv, "process"), "浏览器端环境块应只给浏览器全局");
  for (const rel of files) {
    assert.ok(blockApplies(ruleBlocks[0], rel), `${rel} 不在 lint 面内`);
    const hit = envBlocks
      .filter((b) => blockApplies(b, rel))
      .map((b) => b.name.slice("cs/plugin-js-env/".length));
    assert.equal(hit.length, 1, `${rel} 应恰好落一个运行环境块（实得 ${hit.length}：${hit.join(", ")}）`);
  }
});

test("lint-face② 真跑：未定义变量按环境报 error、声明未用报 error（需根级 eslint）", async (t) => {
  if (!config) return t.skip("根依赖未装（CI 的 test/crossplatform/macos job）——本件由 lint job 跑");
  let ESLint;
  try {
    ({ ESLint } = await import("eslint"));
  } catch {
    t.skip("根级依赖未装（test job 不装根依赖）——本层由 lint job 跑");
    return;
  }
  const linter = new ESLint({ cwd: ROOT });
  const errorsOf = async (code, rel) => {
    const [res] = await linter.lintText(code, { filePath: path.join(ROOT, rel) });
    return res.messages.filter((m) => m.severity === 2).map((m) => m.ruleId);
  };
  const NODE_FILE = "plugins/dsh-agent-bus-bridge/src/__probe__.js";
  const SHELL_FILE = "plugins/dsh-agent-bus-panel/src/client.js";
  const PANEL_FILE = "plugins/zcode-bus-panel/panel/src/__probe__.js";
  // 干净代码零 error
  assert.deepEqual(await errorsOf("export const ok = 1;\n", NODE_FILE), []);
  // 服务端文件引用浏览器全局
  assert.deepEqual(await errorsOf("window.alert(1);\n", NODE_FILE), ["no-undef"]);
  // 浏览器端引用 Node 全局（面板壳与 zcode 面板前端）
  assert.deepEqual(await errorsOf("process.exit(1);\n", SHELL_FILE), ["no-undef"]);
  assert.deepEqual(await errorsOf("process.exit(1);\n", PANEL_FILE), ["no-undef"]);
  // 声明未用
  assert.deepEqual(await errorsOf("const unusedX = 1;\n", NODE_FILE), ["no-unused-vars"]);
  // 重复键等核心规则同样生效
  assert.deepEqual(await errorsOf("export const dup = { a: 1, a: 2 };\n", NODE_FILE), ["no-dupe-keys"]);
});
