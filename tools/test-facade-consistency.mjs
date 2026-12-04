// test-facade-consistency.mjs — 门面数字一致性锚（外审判读 P0「文档说的和实际不一样」制度化，2026-12-04 常政准）
//
// 病理：门面计数散落 README/CONTRIBUTING/头注，改真源不扫同串＝半改（2026-12-04 外审五连实锚：
// README 目录表 acc-59 停留两批、「五套件」、Node ≥20、冒烟 13/13、AGENTS「无 .git」）。
// 判据：全部从单真源**派生**再断言门面同串——本测试红＝「真源变了门面没跟上」，
// 修法是改门面不是改本测试。
// 史档豁免：docs/CentralSecretariat-agent-bus-plan.md（立项决策期记录，其「Node ≥20 下限不升」
// 是当时的决策史）与 docs/archive/** 不在扫面；CHANGELOG 历史段不扫（记的是当时的账）。
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf8");

/** 套件数（真源＝test-all.mjs 的 SUITES 注册行：恰好两空格缩进的注册条目）。 */
function deriveSuiteCount() {
  const src = read("tools/test-all.mjs");
  const n = (src.match(/^  \{ name: /gm) ?? []).length;
  assert.ok(n >= 20, `SUITES 注册行解析异常（${n}）——正则失配先修本测试的派生式，勿改断言`);
  return n;
}

/** 验收矩阵卷数与最大卷号（真源＝tests/acceptance 文件名）。 */
function deriveMatrix() {
  const files = fs.readdirSync(path.join(ROOT, "tests", "acceptance")).filter((f) => f.endsWith(".test.ts"));
  const nums = files
    .map((f) => Number((f.match(/^acc-(\d+)\./) ?? [])[1]))
    .filter(Number.isFinite);
  return { count: files.length, max: Math.max(...nums) };
}

test("engines 下限：server/package.json 单真源，README badge/CONTRIBUTING/两份用户文档同串", () => {
  const engines = JSON.parse(read("server/package.json")).engines.node; // 形如 ">=22.5"
  const floor = engines.replace(">=", "").trim();
  const esc = floor.replace(".", "\\.");
  assert.match(read("README.md"), new RegExp(`node-${esc}(?:%2B|\\+)`), "README badge 未跟上 engines");
  assert.match(read("CONTRIBUTING.md"), new RegExp(`Node ≥ ${esc}`), "CONTRIBUTING 前置未跟上 engines");
  assert.match(read("docs/IDE接入指南-新用户快速上手.md"), new RegExp(`Node ≥ ${esc}`), "接入指南未跟上 engines");
  assert.match(read("docs/项目介绍-一页看懂与快速上手.md"), new RegExp(`Node ≥${esc}`), "项目介绍未跟上 engines");
});

test("engines 旧下限残留在门面即红", () => {
  const stale = /Node ≥\s*20(?!\d)|node-20\b/;
  for (const p of ["README.md", "CONTRIBUTING.md", "docs/IDE接入指南-新用户快速上手.md", "docs/项目介绍-一页看懂与快速上手.md"]) {
    assert.ok(!stale.test(read(p)), `${p} 仍残留 Node 20 旧下限表述（真源以 server engines 为准）`);
  }
});

test("套件数：SUITES 注册行数＝CONTRIBUTING 与 test-all 头注的门面数", () => {
  const n = deriveSuiteCount();
  assert.match(read("CONTRIBUTING.md"), new RegExp(`${n} 套件`), `CONTRIBUTING 套件数未跟上（真源 ${n}）`);
  assert.match(read("tools/test-all.mjs"), new RegExp(`全部 ${n} 套件矩阵`), "test-all 头注套件数未跟上自身 SUITES");
});

test("验收矩阵：卷数与最大卷号派生＝README 两处＋acceptance README 头注同串", () => {
  const { count, max } = deriveMatrix();
  const readme = read("README.md");
  assert.ok(readme.includes(`acc-1~acc-${max}（${count} 卷）`), `README 目录表计数未跟上（真源 acc-1~${max}／${count} 卷）`);
  assert.ok(readme.includes(`acc-1~acc-${max}`), "README 测试命令段计数未跟上");
  assert.ok(read("tests/acceptance/README.md").includes(`${count} 卷`), "acceptance README 头注卷数未跟上");
  assert.ok(!readme.includes("acc-1~acc-59"), "README 仍残留 acc-59 旧计数");
});
