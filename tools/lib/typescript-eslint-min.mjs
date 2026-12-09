// tools/lib/typescript-eslint-min.mjs — QX-02 lint 门规则面（线B③ t-0478）
//
// 设计约束（方案卷 §六·QX-02 验收门）：
// - TS 解析用 @typescript-eslint/parser（typescript-eslint meta 包，实锚 8.75.0）。
//   走 parserOptions.projectService（由 tsconfig.json 驱动类型面）——但为守住「lint 不起
//   全仓类型机」的轻量承诺，本规则面**全部不依赖类型信息**（rules-of-thumb：只查语法
//   AST 能判的事），projectService 仅开最小 need无关——实际完全不传 project，纯语法 parser。
// - 规则克制：只管正确性不管风格（风格归 prettier）。
// - 存量白名单过渡（方案卷方案第 2 条）：LINT_ALLOWED 历史文件违规降 warn；
//   新文件（不在白名单）error。白名单只减不增。
// - 本文件自身在白名单内（防自举死锁）。
import tsParser from "@typescript-eslint/parser";

// ── 存量白名单（历史文件，违规降 warn 不阻塞）────────────────────────────
// 生成口径：2026-12-08 QX-02 开工基线全量跑一把，error 项文件整体入册；
// 白名单只减不增——新文件不进册；白名单文件重写修复后可出册。
export const LINT_ALLOWED = [
  "eslint.config.mjs",
  "tools/lib/typescript-eslint-min.mjs",
  // 2026-12-08 QX-02 开工基线：全量跑一把，error 项文件整体入册（只减不增）。
  "plugins/dsh-agent-bus-bridge/test/helpers.mjs",
  "plugins/dsh-agent-bus-bridge/test/kimi.test.mjs",
  "plugins/dsh-agent-bus-bridge/test/tick.test.mjs",
  "plugins/dsh-agent-bus-bridge/test/zcode.test.mjs",
  "plugins/dsh-agent-bus-panel/test/client.test.mjs",
  "plugins/dsh-agent-bus-panel/test/roles.test.mjs",
  "plugins/zcode-bus-panel/panel/build.mjs",
  "plugins/zcode-bus-panel/panel/server/server.mjs",
  "tests/acceptance/acc-6-10.http.test.ts",
  "tools/bus-tidy.mjs",
  "tools/bus-watch.mjs",
  "tools/codex-wake.mjs",
  "tools/e2e-bridge-dryrun.mjs",
  "tools/eval-text.mjs",
  "tools/export-oss.mjs",
  "tools/kimi-bus-stop-hook.mjs",
  "tools/kimi-wake.mjs",
  "tools/ledger-stats.mjs",
  "tools/lib/security-probe.mjs",
  "tools/n2v2-m1ts.mjs",
  "tools/opencode-wake.mjs",
  "tools/scan-deadlinks.mjs",
  "tools/test-canary-wake.mjs",
  "tools/test-detach-liveness.mjs",
  "tools/test-eval-judge.mjs",
  "tools/test-ledger-stats.mjs",
  "tools/test-orphan-sentinel.mjs",
  "tools/verify-bus-stop-hook.mjs",
];

const SOURCES = [
  "server/src/**/*.ts",
  "server/bin/**/*.ts",
  "tests/**/*.ts",
  "tools/**/*.mjs",
  "packages/**/src/**/*.mjs",
  "packages/**/*.mjs",
  "plugins/**/*.mjs",
];

// ── 最小规则集（全部核心内置规则，零 TS 类型依赖）────────────────────────
const CORE_RULES = {
  "no-constant-condition": ["error", { checkLoops: "allExceptWhileTrue" }],
  "no-dupe-keys": "error",
  "no-dupe-args": "error",
  "no-func-assign": "error",
  "no-import-assign": "error",
  "no-loss-of-precision": "error",
  "no-unsafe-negation": "error",
  "no-async-promise-executor": "error",
  "no-compare-neg-zero": "error",
  "no-cond-assign": ["error", "except-parens"],
  "no-const-assign": "error",
  "no-debugger": "error",
  "no-fallthrough": "error",
  "no-inner-declarations": "error",
  "no-prototype-builtins": "error",
  "no-self-assign": "error",
  "no-unreachable": "error",
  "no-unsafe-finally": "error",
  "no-with": "error",
  "use-isnan": "error",
};

// JS 面（.mjs）：额外加 no-unused-vars（纯 JS 无类型注解干扰）。
const RULES_JS = {
  ...CORE_RULES,
  "no-unused-vars": ["error", { args: "none", caughtErrors: "none" }],
};

function warnify(rules) {
  const out = {};
  for (const [k, v] of Object.entries(rules)) out[k] = Array.isArray(v) ? ["warn", ...v.slice(1)] : "warn";
  return out;
}

const TS_BLOCK = {
  files: ["server/src/**/*.ts", "server/bin/**/*.ts", "tests/**/*.ts"],
  languageOptions: {
    parser: tsParser,
    parserOptions: {
      ecmaVersion: 2023,
      sourceType: "module",
      // 不传 project/projectService：规则面零类型依赖，语法解析即可，不拉类型机。
    },
  },
  rules: CORE_RULES,
};

const JS_BLOCK = {
  files: SOURCES.filter((s) => s.includes("*.mjs")),
  languageOptions: { sourceType: "module", ecmaVersion: 2024 },
  rules: RULES_JS,
};

const ALLOWED_BLOCK = {
  files: LINT_ALLOWED,
  languageOptions: { sourceType: "module", ecmaVersion: 2024 },
  rules: warnify({ ...RULES_JS }),
};

// 白名单 TS 文件块：no-unused-vars 对 TS 文件会误报（类型注解），白名单存量一律 warn；
// 历史文件里的 `eslint-disable @typescript-eslint/*` 引用在未启用 plugin 规则面下会报
// 「Definition for rule not found」——注册 no-op 占位规则（off）消掉，保留 disable 行
// 本身的防护意图（未来装 plugin 或编辑器 TS 插件时即刻生效）。
const NOOP_RULE = {
  meta: { schema: [] },
  create() {
    return {};
  },
};

const ALLOWED_TS_BLOCK = {
  files: LINT_ALLOWED.filter((f) => f.endsWith(".ts")),
  plugins: {
    "@typescript-eslint": { rules: { "no-require-imports": NOOP_RULE } },
  },
  languageOptions: {
    parser: tsParser,
    parserOptions: { ecmaVersion: 2023, sourceType: "module" },
  },
  rules: { "no-unused-vars": "warn", "@typescript-eslint/no-require-imports": "off" },
};

const config = [
  // 构建产物与非源码不进 lint 面：dist 是 esbuild 产物（门面锚另有 bundle-fresh 看守）；
  // .agent-bus/plans 是会话工作记录（t0073 那份还是 UTF-16 编码的运行时探针，非仓内源码）。
  { ignores: ["**/dist/**", ".agent-bus/**"] },
  TS_BLOCK,
  JS_BLOCK,
  ALLOWED_BLOCK,
  ALLOWED_TS_BLOCK,
];

export { config };
