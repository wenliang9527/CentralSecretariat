// verify-dx.mjs — DX  focused verification 入口，统一 cwd 与 Node/tsx 路径。
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { resolveNpmCli } from "./lib/npm-cli.mjs";

const ROOT = path.resolve(import.meta.dirname, "..");
const SERVER = path.join(ROOT, "server");
const tsx = path.join(SERVER, "node_modules", "tsx", "dist", "cli.mjs");
const cmd = process.argv[2] ?? "list";

function run(label, args, cwd = ROOT) {
  console.log(`\n▶ ${label}`);
  const r = spawnSync(process.execPath, args, { cwd, stdio: "inherit" });
  if (r.status !== 0) process.exit(r.status ?? 1);
}

function tests(label, files) {
  const existing = files.filter((f) => fs.existsSync(path.join(ROOT, f)));
  if (existing.length === 0) { console.log(`（${label}：验收卷尚未创建，跳过）`); return; }
  run(label, [tsx, "--test", ...existing.map((f) => path.join(ROOT, f))], SERVER);
}

function npm(label, args, cwd = ROOT) {
  console.log(`\n▶ ${label}`);
  const r = spawnSync(process.execPath, [resolveNpmCli(), ...args], { cwd, stdio: "inherit" });
  if (r.status !== 0) process.exit(r.status ?? 1);
}

switch (cmd) {
  case "token":
    tests("token 回归", ["tests/acceptance/acc-57.token-hash-issued.test.ts", "tests/acceptance/acc-66.token-output.test.ts"]);
    npm("docs", ["run", "docs:check"]);
    break;
  case "budget":
    tests("token 预算", ["tests/acceptance/acc-35.token-budget.test.ts", "tests/acceptance/acc-67.skill-brief-budget.test.ts"]);
    run("文档锚", ["--test", "tools/test-doc-anchors.mjs", "tools/test-facade-consistency.mjs"]);
    break;
  case "preset":
    tests("preset 回归", ["tests/acceptance/acc-14.delegate-name.test.ts", "tests/acceptance/acc-52.review-tier-gate.test.ts", "tests/acceptance/acc-68.delegate-preset.test.ts"]);
    npm("typecheck", ["run", "typecheck"], SERVER);
    break;
  case "setup":
    tests("setup 回归", ["tests/acceptance/acc-65.setup-wizard.test.ts"]);
    break;
  case "package":
    tests("package bin", ["tests/acceptance/acc-64.package-bin.test.ts"]);
    break;
  case "build":
    npm("build", ["run", "build"], SERVER);
    run("dist help", [path.join(SERVER, "dist", "bus.mjs"), "--help"]);
    run("bench", ["tools/bench-dx.mjs", "--check"]);
    tests("build artifact", ["tests/acceptance/acc-70.build-artifact.test.ts"]);
    break;
  case "cli":
    tests("human cli", ["tests/acceptance/acc-69.cli-readonly.test.ts"]);
    break;
  case "p0":
    npm("typecheck", ["run", "typecheck"], SERVER);
    run("facade", ["--test", "tools/test-facade-consistency.mjs"]);
    npm("docs", ["run", "docs:check"]);
    tests("package", ["tests/acceptance/acc-64.package-bin.test.ts"]);
    tests("token", ["tests/acceptance/acc-57.token-hash-issued.test.ts", "tests/acceptance/acc-66.token-output.test.ts"]);
    tests("setup", ["tests/acceptance/acc-65.setup-wizard.test.ts"]);
    break;
  case "list":
    console.log("用法：node tools/verify-dx.mjs <token|budget|preset|setup|package|build|cli|p0>");
    break;
  default:
    console.error(`未知子命令：${cmd}`);
    process.exit(2);
}
