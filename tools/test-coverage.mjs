// tools/test-coverage.mjs — QX-02 coverage 门（线B③ t-0478）
//
// 方案卷 §六·QX-02 方案第 3 条：核心模块（安全／持久化域）设 V8 coverage 阈值。
// 实现：c8（V8 coverage）包 tsx --test，跑「coverage 套件集」——不是全矩阵（全矩阵跑一遍
// 太重，且部分套件与覆盖无关），而是实锚过组合优化出的 10 套件集（对四核心文件覆盖率
// 最大化，见 docs/执行卷-t-0478-QX02工程门-御史-20261208.md §coverage 组合实锚）。
// 核心文件 include 面（安全/持久化域）：
//   src/store/base.ts / segments.ts / snapshot.ts（持久化域）＋ src/bus/sensitive-gate.ts（安全域）
// 阈值单一真源（t-0480 左相必改 4）：THRESHOLDS 常量是唯一字面量——头注与 args 都引用它。
// 提额沿革：首期 70/65/70（临时档）→ 75/78/71（t-0480，微测补面）→ **80/80/70**（2026-12-09
// 右相治本合并丢失后兑现方案卷目标）。
//
// **合并丢失治本（12-09 右相，双轮确定性实锚）**：根 package.json 曾无 "type" 字段＝根树默认
// CJS 语境——根树测试（tests/**）import server src 时，tsx 按导入方语境把目标编译成 **CJS 形**
// （esbuild __export/__copyProps interop 助手），server 内部链则编译成 **ESM 形**＝同 URL 出现
// 两种函数块形状的覆盖条目，c8 对同 URL 异形条目合并对不齐＝覆盖**非确定性丢失**（segments
// 实测 72.58~76.07 逐轮漂移；子进程真实 replay 覆盖整段吞掉；ubuntu CI 上 sensitive-gate
// 59 vs 本地 96 同根因）。治本＝根 package.json 补 `"type": "module"`（根树 .js 载荷面只有
// packages/wake-core，自带嵌套 type:module，零波及）——治本后每 URL 单形条目，两轮全量门
// 逐字节一致，per-file min：lines 89.51（segments）／funcs 88.88（snapshot）／branches 81.81
// （snapshot），80/80/70 各留 ≥8.8 点余量。早前「微测迁 server/tests 单链」是该病的点状缓解
// （导入方语境翻 ESM），根级 type 修复后不再依赖套件迁徙。
const THRESHOLDS = { lines: 80, functions: 80, branches: 70 };
// 退出码：任一核心文件任一指标未达阈值即非 0。报告落 $TMPDIR（coverage-summary.json
// ＋lcov.info＋html），CI 侧作为 artifact 上传。
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SERVER = path.join(ROOT, "server");
// c8/tsx 都是 server cwd 相对路径（spawn cwd=SERVER；根绝对路径会被 c8 以 server 为基再拼一次）。
const C8 = "node_modules/c8/bin/c8.js";
const TSX = "node_modules/tsx/dist/cli.mjs";

// coverage 套件集（相对 server cwd）。增删套件须重跑组合实锚并更新执行卷。
const COVERAGE_SUITES = [
  "./tests/unit/base-primitives.test.ts",
  "./tests/unit/sensitive-gate.test.ts",
  "../tests/fixtures/contract.test.ts",
  "../tests/fixtures/pool-guard-session.test.ts",
  "../tests/fixtures/principals-hotreload.test.ts",
  "../tests/fixtures/watch-coverage.test.ts",
  "../tests/acceptance/acc-1-8.functional.test.ts",
  "../tests/acceptance/acc-6-10.http.test.ts",
  "../tests/acceptance/acc-11-13.rotation.test.ts",
  "../tests/acceptance/acc-15.delegated-summary.test.ts",
  "../tests/acceptance/acc-17.fingerprint.test.ts",
  "../tests/acceptance/acc-21.etag-coverage.test.ts",
  "../tests/acceptance/acc-41.payload-ref-slash.test.ts",
  "../tests/acceptance/acc-56.payload-digest-gc.test.ts",
  "../tests/acceptance/acc-74.persistence-crash-consistency.test.ts",
  // TX-01A 故障注入卷（Phase 3 线A①正式门）：唯一成体系的 replay/水位/段元数据触发面——
  // 不进组合则 segments.ts replay 主循环在 coverage 里恒 0（首期档暗破的根因之一）。
  "../tests/injection/tx-01a.fault-injection.test.ts",
];

const tmpRoot = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), "cov-"));
const reportsDir = process.env.COVERAGE_DIR || tmpRoot;

const args = [
  C8,
  "--check-coverage",
  "--lines",
  String(THRESHOLDS.lines),
  "--functions",
  String(THRESHOLDS.functions),
  "--branches",
  String(THRESHOLDS.branches),
  "--per-file",
  "--include",
  "src/store/base.ts",
  "--include",
  "src/store/segments.ts",
  "--include",
  "src/store/snapshot.ts",
  "--include",
  "src/bus/sensitive-gate.ts",
  "--reporter",
  "text",
  "--reporter",
  "json-summary",
  "--reporter",
  "lcov",
  "--reports-dir",
  reportsDir,
  // 以下均为 server cwd 相对路径（c8 与 tsx 都从 server/node_modules 解析）。
  TSX,
  "--test",
  // 串行（12-09 CI 首跑实锚）：16 套件并行在 2 核 ubuntu runner 上把时序敏感用例卷进跨套件竞态
  // （acc-12⑤ hooks.log 三进程滚动「三个 writer 都有保留行」红／acc-17 B1-g mkdtemp ENOTEMPTY 红
  // ——6e208b9 豁免时代 12⑤ 同红＝存量非本轮引入）。coverage 门要决定论：串行后本地图表与并行
  // 形态逐字节一致（覆盖面只增不减——并发跑的服务器子进程 dump 照常汇入）。
  "--test-concurrency",
  "1",
  ...COVERAGE_SUITES,
];

const env = { ...process.env, BUS_TEST_PORT_BASE: process.env.BUS_TEST_PORT_BASE || "18900" };
const r = spawnSync(process.execPath, args, {
  cwd: SERVER,
  encoding: "utf8",
  env,
  maxBuffer: 32 * 1024 * 1024,
});

// 输出保留全量文本（含覆盖率表），同时把 artifact 面路径打出来供 CI 上传。
const out = (r.stdout || "") + (r.stderr || "");
console.log(out);
console.log(`[coverage] 报告目录：${reportsDir}（coverage-summary.json / lcov.info / lcov-report/）`);

const summaryPath = path.join(reportsDir, "coverage-summary.json");
if (fs.existsSync(summaryPath)) {
  const s = JSON.parse(fs.readFileSync(summaryPath, "utf8"));
  const total = s.total || {};
  console.log(
    `[coverage] 汇总：lines ${total.lines?.pct ?? "?"}% / functions ${total.functions?.pct ?? "?"}% / branches ${total.branches?.pct ?? "?"}%（核心 include 四文件 --per-file 门控）`,
  );
}

process.exit(r.status ?? 1);
