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
const exists = (p) => fs.existsSync(path.join(ROOT, p));
const IS_SNAPSHOT = exists(".agent-bus-snapshot");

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

test("engines 下限：server/package.json 单真源，README badge/CONTRIBUTING/随行用户文档同串", () => {
  const engines = JSON.parse(read("server/package.json")).engines.node; // 形如 ">=22.5"
  const floor = engines.replace(">=", "").trim();
  const esc = floor.replace(".", "\\.");
  assert.match(read("README.md"), new RegExp(`node-${esc}(?:%2B|\\+)`), "README badge 未跟上 engines");
  assert.match(read("CONTRIBUTING.md"), new RegExp(`Node ≥ ${esc}`), "CONTRIBUTING 前置未跟上 engines");
  const docs = ["docs/IDE接入指南-新用户快速上手.md", "docs/项目介绍-一页看懂与快速上手.md"].filter((p) => !IS_SNAPSHOT || exists(p));
  if (!IS_SNAPSHOT) assert.equal(docs.length, 2, "主仓两份用户文档必须存在");
  for (const p of docs) assert.match(read(p), new RegExp(`Node ≥\\s*${esc}`), `${p} 未跟上 engines`);
});

test("engines 旧下限残留在门面即红", () => {
  const stale = /Node ≥\s*20(?!\d)|node-20\b/;
  const docs = ["README.md", "CONTRIBUTING.md", "docs/IDE接入指南-新用户快速上手.md", "docs/项目介绍-一页看懂与快速上手.md"].filter((p) => !IS_SNAPSHOT || exists(p));
  for (const p of docs) {
    assert.ok(!stale.test(read(p)), `${p} 仍残留 Node 20 旧下限表述（真源以 server engines 为准）`);
  }
});

test("套件数：SUITES 注册行数＝CONTRIBUTING 与 test-all 头注的门面数", () => {
  const n = deriveSuiteCount();
  assert.match(read("CONTRIBUTING.md"), new RegExp(`${n} 套件`), `CONTRIBUTING 套件数未跟上（真源 ${n}）`);
  assert.match(read("tools/test-all.mjs"), new RegExp(`全部 ${n} 套件矩阵`), "test-all 头注套件数未跟上自身 SUITES");
});

test("验收矩阵：卷数与最大卷号派生＝README 门面＋acceptance README 动态口径", () => {
  const { count, max } = deriveMatrix();
  const acceptance = read("tests/acceptance/README.md");
  assert.ok(acceptance.includes(`acc-1~acc-${max}`), `acceptance README 头注最大卷号未跟上（真源 acc-${max}）`);
  assert.ok(acceptance.includes("卷数以本目录"), "acceptance README 应声明卷数按文件清单动态计算");
  assert.ok(!acceptance.includes("acc-1~acc-59"), "acceptance README 仍残留 acc-59 旧计数");
  if (IS_SNAPSHOT) return; // OSS README 不承载主仓验收卷数；core 快照会裁掉四卷
  const readme = read("README.md");
  assert.ok(readme.includes(`acc-1~acc-${max}（${count} 卷）`), `README 目录表计数未跟上（真源 acc-1~${max}／${count} 卷）`);
  assert.ok(readme.includes(`acc-1~acc-${max}`), "README 测试命令段计数未跟上");
  assert.ok(!readme.includes("acc-1~acc-59"), "README 仍残留 acc-59 旧计数");
});

test("server 测试文件级串行：源码指纹变异不得与 shim 指纹读取并行", () => {
  const script = JSON.parse(read("server/package.json")).scripts.test;
  assert.match(script, /--test-concurrency=1/, "server test 必须文件级串行：acc-17 临时改写 server/src，acc-11 shim 实时读取同一源码，并行会互染");
});

test("冒烟计数：文档不硬编码易漂移步数，统一以脚本末行自报为准", () => {
  const contributing = read("CONTRIBUTING.md");
  assert.ok(contributing.includes("以脚本末行自报为准"), "CONTRIBUTING 应说明冒烟步数动态变化");
  assert.ok(!/\d+\/\d+\s*过即环境就绪/.test(contributing), "CONTRIBUTING 不应硬编码冒烟步数");
});

test("活跃文档不得残留已治限制与旧 token 存储口径", () => {
  const usage = read("docs/总线使用指南-框架与流程图-v1.md");
  assert.ok(!usage.includes("同装机跨会话受方暂不支持"), "使用指南仍把 #17 当现役限制");
  assert.ok(!/principals\.json\s*\|\s*全局\s*\|\s*身份（agent_id\/token/.test(usage), "使用指南仍写 principals.json 存明文 token");
  assert.ok(usage.includes("tokens.json"), "使用指南缺少 tokens.json 专用凭据文件说明");
  assert.ok(!/\d+\s*条 BusError/.test(read("CONTRIBUTING.md")), "CONTRIBUTING 不应硬编码 BusError 条数");
});

test("发布元数据：五个包均声明 MIT license", () => {
  for (const p of [
    "server/package.json",
    "packages/wake-core/package.json",
    "plugins/dsh-agent-bus-bridge/package.json",
    "plugins/dsh-agent-bus-panel/package.json",
    "plugins/zcode-bus-panel/panel/package.json",
  ]) {
    assert.equal(JSON.parse(read(p)).license, "MIT", `${p} 缺 license`);
  }
});

test("CLI 子命令均有 npm script，文档简写可落地", () => {
  const scripts = JSON.parse(read("server/package.json")).scripts;
  for (const cmd of ["up", "init", "doctor", "restart", "down", "log", "revoke", "check-staged", "forget", "watch-enroll"]) {
    assert.equal(typeof scripts[cmd], "string", `server/package.json 缺 ${cmd} script`);
  }
});

test("矩阵测试件全部进入 OSS 导出白名单", () => {
  if (IS_SNAPSHOT) return; // 导出器本体不随快照，白名单守卫只在主仓运行
  const suiteSrc = read("tools/test-all.mjs");
  const testFiles = [...new Set([...suiteSrc.matchAll(/["']tools\/(test-[^"']+\.mjs)["']/g)].map((m) => m[1]))];
  assert.ok(testFiles.length >= 10, `矩阵测试件解析异常（${testFiles.length}）`);
  const exportSrc = read("tools/export-oss.mjs");
  const block = exportSrc.match(/const INCLUDE_TOOLS = \[([\s\S]*?)\n\];/);
  assert.ok(block, "export-oss.mjs 缺 INCLUDE_TOOLS 白名单");
  for (const file of testFiles) {
    assert.ok(block[1].includes(`"tools/${file}"`), `矩阵测试件未导出：tools/${file}`);
  }
});

test("CI 不手抄套件清单：Ubuntu 走同一 test-all 注册表的 POSIX profile", () => {
  const ci = read(".github/workflows/ci.yml");
  assert.match(ci, /node tools\/test-all\.mjs --platform linux/, "Ubuntu job 应调用 test-all POSIX profile");
  assert.ok(!/npx tsx --test/.test(ci), "CI 不应手抄 tsx 测试清单");
  assert.equal(typeof JSON.parse(read("server/package.json")).scripts["test:posix"], "string", "server 缺 test:posix script");
});

test("CHANGELOG 版本标题唯一，Unreleased 只出现一次", () => {
  const headings = [...read("CHANGELOG.md").matchAll(/^## \[([^\]]+)\]/gm)].map((m) => m[1]);
  assert.equal(new Set(headings).size, headings.length, `CHANGELOG 版本标题重复：${headings.join("、")}`);
  assert.equal(headings.filter((h) => h === "Unreleased").length, 1, "CHANGELOG 应恰有一个 Unreleased");
});
