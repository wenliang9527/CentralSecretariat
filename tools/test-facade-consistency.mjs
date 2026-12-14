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
  const block = src.match(/const SUITES = \[([\s\S]*?)\n\];/)?.[1];
  assert.ok(block, "test-all.mjs 缺 SUITES 注册表");
  const n = (block.match(/^  \{ name: /gm) ?? []).length;
  assert.ok(n >= 20, `SUITES 注册行解析异常（${n}）——正则失配先修本测试的派生式，勿改断言`);
  return n;
}

/** 验收矩阵卷数与最大卷号（真源＝tests/acceptance 文件名）。 */
function deriveMatrix() {
  const files = fs.readdirSync(path.join(ROOT, "tests", "acceptance")).filter((f) => f.endsWith(".test.ts"));
  const nums = files.map((f) => Number((f.match(/^acc-(\d+)\./) ?? [])[1])).filter(Number.isFinite);
  return { count: files.length, max: Math.max(...nums) };
}

test("engines 下限：server/package.json 单真源，README badge/CONTRIBUTING/随行用户文档同串", () => {
  const engines = JSON.parse(read("server/package.json")).engines.node; // 形如 ">=22.5"
  const floor = engines.replace(">=", "").trim();
  const esc = floor.replace(".", "\\.");
  assert.match(read("README.md"), new RegExp(`node-${esc}(?:%2B|\\+)`), "README badge 未跟上 engines");
  assert.match(read("CONTRIBUTING.md"), new RegExp(`Node ≥ ${esc}`), "CONTRIBUTING 前置未跟上 engines");
  const docs = ["docs/IDE接入指南-新用户快速上手.md", "docs/项目介绍-一页看懂与快速上手.md"].filter(
    (p) => !IS_SNAPSHOT || exists(p),
  );
  if (!IS_SNAPSHOT) assert.equal(docs.length, 2, "主仓两份用户文档必须存在");
  for (const p of docs) assert.match(read(p), new RegExp(`Node ≥\\s*${esc}`), `${p} 未跟上 engines`);
});

test("engines 旧下限残留在门面即红", () => {
  const stale = /Node ≥\s*20(?!\d)|node-20\b/;
  const docs = [
    "README.md",
    "CONTRIBUTING.md",
    "docs/IDE接入指南-新用户快速上手.md",
    "docs/项目介绍-一页看懂与快速上手.md",
  ].filter((p) => !IS_SNAPSHOT || exists(p));
  for (const p of docs) {
    assert.ok(!stale.test(read(p)), `${p} 仍残留 Node 20 旧下限表述（真源以 server engines 为准）`);
  }
});

test("套件数：SUITES 注册行数＝CONTRIBUTING 与 test-all 头注的门面数", () => {
  const n = deriveSuiteCount();
  assert.match(read("CONTRIBUTING.md"), new RegExp(`${n} 套件`), `CONTRIBUTING 套件数未跟上（真源 ${n}）`);
  assert.match(
    read("tools/test-all.mjs"),
    new RegExp(`全部 ${n} 套件矩阵`),
    "test-all 头注套件数未跟上自身 SUITES",
  );
});

test("验收矩阵：卷数与最大卷号派生＝README 门面＋acceptance README 动态口径", () => {
  const { count, max } = deriveMatrix();
  const acceptance = read("tests/acceptance/README.md");
  assert.ok(
    acceptance.includes(`acc-1~acc-${max}`),
    `acceptance README 头注最大卷号未跟上（真源 acc-${max}）`,
  );
  assert.ok(acceptance.includes("卷数以本目录"), "acceptance README 应声明卷数按文件清单动态计算");
  assert.ok(!acceptance.includes("acc-1~acc-59"), "acceptance README 仍残留 acc-59 旧计数");
  if (IS_SNAPSHOT) return; // OSS README 不承载主仓验收卷数；core 快照会裁掉四卷
  const readme = read("README.md");
  assert.ok(
    readme.includes(`acc-1~acc-${max}（${count} 卷）`),
    `README 目录表计数未跟上（真源 acc-1~${max}／${count} 卷）`,
  );
  assert.ok(readme.includes(`acc-1~acc-${max}`), "README 测试命令段计数未跟上");
  assert.ok(!readme.includes("acc-1~acc-59"), "README 仍残留 acc-59 旧计数");
});

test("server 测试无需文件级串行：acc-17 源码变异隔离在临时副本", () => {
  const script = JSON.parse(read("server/package.json")).scripts.test;
  assert.doesNotMatch(script, /--test-concurrency=1/, "acc-17 已隔离，不应再强制 server 文件级串行");
  const acc17 = read("tests/acceptance/acc-17.fingerprint.test.ts");
  assert.ok(acc17.includes("makeTempServer"), "acc-17 必须使用临时源码副本");
  assert.ok(!acc17.includes('path.join(srcDir, "workspace.ts")'), "acc-17 不得再变异真实 server/src");
});

test("冒烟计数：文档不硬编码易漂移步数，统一以脚本末行自报为准", () => {
  const contributing = read("CONTRIBUTING.md");
  assert.ok(contributing.includes("以脚本末行自报为准"), "CONTRIBUTING 应说明冒烟步数动态变化");
  assert.ok(!/\d+\/\d+\s*过即环境就绪/.test(contributing), "CONTRIBUTING 不应硬编码冒烟步数");
});

test("活跃文档不得残留已治限制与旧 token 存储口径", () => {
  const usage = read("docs/总线使用指南-框架与流程图-v1.md");
  assert.ok(!usage.includes("同装机跨会话受方暂不支持"), "使用指南仍把 #17 当现役限制");
  assert.ok(
    !/principals\.json\s*\|\s*全局\s*\|\s*身份（agent_id\/token/.test(usage),
    "使用指南仍写 principals.json 存明文 token",
  );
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
  for (const cmd of [
    "up",
    "init",
    "setup",
    "status",
    "tasks",
    "stats",
    "doctor",
    "restart",
    "down",
    "log",
    "revoke",
    "check-staged",
    "forget",
    "watch-enroll",
  ]) {
    assert.equal(typeof scripts[cmd], "string", `server/package.json 缺 ${cmd} script`);
  }
});

test("矩阵测试件全部进入 OSS 导出白名单", () => {
  if (IS_SNAPSHOT) return; // 导出器本体不随快照，白名单守卫只在主仓运行
  const suiteSrc = read("tools/test-all.mjs");
  const testFiles = [
    ...new Set([...suiteSrc.matchAll(/["']tools\/(test-[^"']+\.mjs)["']/g)].map((m) => m[1])),
  ];
  assert.ok(testFiles.length >= 10, `矩阵测试件解析异常（${testFiles.length}）`);
  const exportSrc = read("tools/export-oss.mjs");
  const block = exportSrc.match(/const INCLUDE_TOOLS = \[([\s\S]*?)\n\];/);
  assert.ok(block, "export-oss.mjs 缺 INCLUDE_TOOLS 白名单");
  for (const file of testFiles) {
    assert.ok(block[1].includes(`"tools/${file}"`), `矩阵测试件未导出：tools/${file}`);
  }
});

test("P0 安全与 DX 基建：private 兜底＋快照链接门＋验证脚本随行", () => {
  assert.equal(
    JSON.parse(read("server/package.json")).private,
    true,
    "server/package.json 必须有 private:true 防误 publish",
  );
  assert.match(
    read(".github/workflows/ci.yml"),
    /oss-snapshot\/tools\/test-snapshot-links\.mjs/,
    "快照 CI 必须跑独立相对链接门",
  );
  if (!IS_SNAPSHOT) {
    const exportSrc = read("tools/export-oss.mjs");
    for (const f of ["tools/test-snapshot-links.mjs", "tools/bench-dx.mjs", "tools/verify-dx.mjs"]) {
      assert.ok(exportSrc.includes(`"${f}"`), `DX 基建脚本未导出：${f}`);
    }
  }
});

test("新人入口单一口径：零 init＋先 bus_status 后 doctor", () => {
  const intro = read("docs/项目介绍-一页看懂与快速上手.md");
  assert.ok(!/bus init[^\n]*自动写 MCP 配置/.test(intro), "项目介绍仍教 bus init 自动写配置");
  if (!IS_SNAPSHOT) {
    const readme = read("README.md");
    assert.ok(
      readme.indexOf("调用 `bus_status`") < readme.indexOf("npm run doctor -- --check"),
      "README 应先 bus_status 再 doctor",
    );
    assert.ok(readme.includes("公开快照仓"), "README 应说明公开快照仓入口");
  }
});

test("公开新人卷与两索引进入导出白名单", () => {
  if (IS_SNAPSHOT) return;
  const exportSrc = read("tools/export-oss.mjs");
  for (const f of [
    "docs/README.md",
    "docs/项目介绍-一页看懂与快速上手.md",
    "docs/踩坑速览-新用户必读.md",
    "docs/IDE自动接单与唤醒通道指南.md",
    "tools/README.md",
  ])
    assert.ok(exportSrc.includes(`"${f}"`), `公开新人卷未导出：${f}`);
  assert.ok(
    read("docs/README.md").includes("新人入口"),
    "docs 索引缺新人入口段（12-11 起「新人入口」即快照随行面；导出后内部行被裁掉）",
  );
  assert.ok(read("tools/README.md").includes("快照随行入口"), "tools 索引缺快照随行段");
});

test("插件安装器随行且 on-duty 模式名不被误改", () => {
  if (!IS_SNAPSHOT)
    assert.ok(read("tools/export-oss.mjs").includes('"tools/install-host-plugin.mjs"'), "插件安装器未导出");
  const readme = read("plugins/dsh-agent-bus-bridge/README.md");
  const patch = read("plugins/dsh-agent-bus-bridge/cordis.patch.yml");
  assert.ok(!/默认[^\n]*on-duty\.json/.test(readme), "桥 README 仍把 on-duty.json 写成默认文件");
  assert.ok(!/默认[^\n]*on-duty\.json/.test(patch), "桥 patch 仍把 on-duty.json 写成默认文件");
  assert.ok(
    read("plugins/dsh-agent-bus-bridge/src/config.js").includes('routeMode: "on-duty"'),
    "on-duty 模式名必须保留",
  );
});

test("CI 不手抄套件清单：Ubuntu 走同一 test-all 注册表的 POSIX profile", () => {
  const ci = read(".github/workflows/ci.yml");
  assert.match(ci, /node tools\/test-all\.mjs --platform linux/, "Ubuntu job 应调用 test-all POSIX profile");
  assert.ok(!/npx tsx --test/.test(ci), "CI 不应手抄 tsx 测试清单");
  assert.equal(
    typeof JSON.parse(read("server/package.json")).scripts["test:posix"],
    "string",
    "server 缺 test:posix script",
  );
  assert.match(
    read("tools/test-all.mjs"),
    /process\.platform === "win32" \? "windows" : process\.platform === "darwin" \? "darwin" : "linux"/,
    "test-all 默认 profile 应按平台选择",
  );
  assert.match(ci, /^  snapshot:/m, "CI 应有快照矩阵 job");
  assert.match(ci, /hashFiles\('tools\/export-oss\.mjs'\)/, "快照 job 应在缺导出器的公开快照仓跳过");
  assert.match(ci, /oss-snapshot\/tools\/test-all\.mjs/, "快照 job 必须真跑快照矩阵");
  assert.match(ci, /^  macos:/m, "CI 应有 macOS job");
  assert.match(ci, /--platform darwin/, "macOS job 必须走 darwin profile");
  assert.match(read("tools/test-all.mjs"), /"darwin"/, "test-all 必须识别 darwin");
});

test("CI 配置不缺项：最小权限、并发取消、每个 job 有超时、action 主版本不落回已弃用线", () => {
  const ci = read(".github/workflows/ci.yml");
  assert.match(ci, /^permissions:\r?\n  contents: read\r?$/m, "顶层 permissions 应只给 contents: read（不依赖仓库默认令牌权限）");
  assert.match(ci, /^concurrency:\r?\n  group: \S.*\r?\n  cancel-in-progress: true\r?$/m, "应有 concurrency：同分支后一次推送取消前一次");
  const jobs = (ci.match(/^  [a-z][a-z-]*:\r?$/gm) ?? []).length;
  const timeouts = (ci.match(/^    timeout-minutes: \d+\r?$/gm) ?? []).length;
  assert.ok(jobs >= 5, `job 键解析异常（${jobs}）——先修本断言的派生式`);
  assert.equal(timeouts, jobs, "每个 job 都要有 timeout-minutes（挂死不吃满默认的 6 小时）");
  assert.doesNotMatch(ci, /uses: actions\/[a-z-]+@v[1-6]\b/, "action 主版本不得落回 v6 及更早（v4 已被 GitHub 强制切到 Node 24 并告警）");
  // lint 面锚的实跑层需要根级 eslint，只有 lint job 装根依赖——这一层必须在 lint job 里跑
  assert.match(ci, /node --test tools\/test-lint-face\.mjs/, "lint job 应跑 test-lint-face（插件 .js 真跑层）");
});

test("DX-11 quick profile：根入口＋固定四件＋边界文档", () => {
  const rootPkg = JSON.parse(read("package.json"));
  assert.equal(rootPkg.scripts["test:quick"], "node tools/test-all.mjs --profile quick");
  const src = read("tools/test-all.mjs");
  assert.match(src, /--profile/, "test-all 必须识别 profile");
  assert.match(src, /QUICK_SUITES/, "quick 必须从单一注册表派生");
  assert.match(src, /smoke-fresh-install\.mjs", "--skip-install"/, "quick 必须包含跳过安装的冒烟");
  const contributing = read("CONTRIBUTING.md");
  assert.ok(contributing.includes("日常快验用 quick"), "CONTRIBUTING 应说明 quick 边界");
  assert.ok(contributing.includes("提交/发布用全矩阵"), "CONTRIBUTING 应说明全矩阵门槛");
});

test("DX-10 构建入口：prepack 构建＋dist 默认＋CI 体验预算", () => {
  const pkg = JSON.parse(read("server/package.json"));
  assert.equal(pkg.scripts.build, "node scripts/build.mjs");
  assert.equal(pkg.scripts.prepack, "npm run build");
  assert.ok(pkg.devDependencies.esbuild, "esbuild 必须显式声明");
  assert.ok(read("server/bin/bus.mjs").includes('"dist", "bus.mjs"'), "bin 启动器应优先 dist");
  assert.match(read(".github/workflows/ci.yml"), /bench-dx\.mjs --check/, "CI 必须运行体验预算门");
});

test("CI pack smoke 不硬编码 scope 包路径", () => {
  const ci = read(".github/workflows/ci.yml");
  assert.doesNotMatch(ci, /agent-bus-\*\.tgz/, "CI 不得硬编码非 scope tarball glob");
  assert.doesNotMatch(ci, /node_modules\/agent-bus\/bin\/bus\.mjs/, "CI 不得硬编码非 scope 安装目录");
  assert.match(ci, /node tools\/ci-pack-smoke\.mjs/, "CI 应调用统一 pack smoke");
  if (!IS_SNAPSHOT)
    assert.ok(
      read("tools/export-oss.mjs").includes('"tools/ci-pack-smoke.mjs"'),
      "pack smoke 必须随快照导出",
    );
});

test("DX-12 发布候选：手动触发＋确认门＋SBOM／校验和", () => {
  if (IS_SNAPSHOT) return; // 发布 workflow 只属主仓
  const wf = read(".github/workflows/release.yml");
  assert.match(wf, /workflow_dispatch:/, "release 必须手动触发");
  assert.doesNotMatch(wf, /^on:\s*\[/m, "release 不得随 push 自动发布");
  assert.match(wf, /dry_run:/, "release 必须默认 dry-run");
  assert.match(wf, /confirm == 'PUBLISH'/, "真实发布必须显式确认");
  assert.match(wf, /release-candidate\.mjs/, "release 必须生成候选产物");
  assert.match(wf, /sbom\.spdx\.json/, "release 必须带 SBOM");
  assert.match(wf, /SHA256SUMS/, "release 必须带校验和");
  assert.equal(
    JSON.parse(read("package.json")).scripts["release:candidate"],
    "node tools/release-candidate.mjs",
  );
  assert.ok(read("tools/export-oss.mjs").includes('"tools/release-candidate.mjs"'), "候选脚本必须随快照导出");
});

test("CHANGELOG 版本标题唯一，Unreleased 只出现一次", () => {
  const headings = [...read("CHANGELOG.md").matchAll(/^## \[([^\]]+)\]/gm)].map((m) => m[1]);
  assert.equal(new Set(headings).size, headings.length, `CHANGELOG 版本标题重复：${headings.join("、")}`);
  assert.equal(headings.filter((h) => h === "Unreleased").length, 1, "CHANGELOG 应恰有一个 Unreleased");
});

test("运行时用例数不硬编码，避免新增测试后门面漂移", () => {
  assert.ok(!/套件\s*\d+\s*用例/.test(read("README.md")), "README 不应硬编码 server 运行时用例数");
  assert.ok(
    !/运行时总数[^\n]*（\d+，/.test(read("tests/acceptance/README.md")),
    "acceptance README 不应硬编码运行时用例数",
  );
});

test("format:check 门行为锚（t-0482 二检 P2 终稿）：解析/判定函数喂样本实测——结构锚是纸老虎（左相实证：保留字样＋badFiles 恒空，锚 22/22 绿而假绿复活）", async () => {
  const gate = await import("./lib/prettier-check.mjs");
  // ①解析行为锚：--check 时代带 ANSI 的 warn 行（病灶输出形态）与 --list-different 纯路径行，都必须提取出文件名
  const ansiWarn = "\x1b[90m[warn]\x1b[39m tests/fmt-probe.ts\n\x1b[90m[warn]\x1b[39m 2 files checked\n";
  const listDiff = "tests/fmt-probe.ts\ntools/other.mjs\n";
  const fakeExists = () => true; // 样本文件不必真实存在——解析行为与文件系统解耦
  const a = gate.parseOffending(ansiWarn, "D:/x", fakeExists);
  const b = gate.parseOffending(listDiff, "D:/x", fakeExists);
  assert.ok(
    a.includes("tests/fmt-probe.ts"),
    `带 ANSI 样本必须解析出文件名（假绿病灶回归即此处为空）——实测 ${JSON.stringify(a)}`,
  );
  assert.deepEqual(
    b,
    ["tests/fmt-probe.ts", "tools/other.mjs"],
    `--list-different 纯路径行必须全量提取——实测 ${JSON.stringify(b)}`,
  );
  // ②解析恒空变异必红：badFiles 恒空（t-0480 P1 原病灶形态）在 parseOffending 行为锚下不可藏
  // （锚喂样本直接打解析函数——任何「恒空/绕过」变异此处断言先红）。
  // ③判定行为锚：status 2（prettier 异常退出）必须显式红——「判不了」不得说成 PASS（t-0482 P2-2）
  const v2 = gate.decideVerdict({ status: 2, raw: "" });
  assert.equal(v2.pass, false, "status 2 必须不 PASS");
  assert.equal(v2.code, 2, "status 2 退出码必须为 2");
  // ④判定行为锚：违规存在时 exit 1／干净时 exit 0
  const v1 = gate.decideVerdict({ status: 1, raw: listDiff }, "D:/x", new Set(), fakeExists);
  assert.equal(v1.pass, false, "有违规必须不 PASS");
  assert.equal(v1.code, 1, "有违规退出码必须为 1");
  const v0 = gate.decideVerdict({ status: 0, raw: "" }, "D:/x", new Set());
  assert.deepEqual([v0.pass, v0.code], [true, 0], "干净必须 PASS exit 0");
  // ⑤源码级守卫保留双保险断言（弱锚作辅助，不承重）
  const src = read("tools/lib/prettier-check.mjs");
  assert.ok(src.includes('"--list-different"'), "prettier-check 必须用 --list-different");
  assert.ok(src.includes("NO_COLOR"), "prettier-check 必须 env NO_COLOR=1 双保险");
});
