// acc-71 — 0.2.0：交互式 setup 默认值与隔离 quickstart。
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { runQuickstart } from "../../server/src/quickstart.js";
import { applySetup } from "../../server/src/setup.js";

// 指针污染文件级守卫（12-09 晚实锚）：⑦ 等真写 applySetup 用例走 writeRuntime 缺省 home
// ＝快照树跑时把全局 runtime.json 写穿指向快照树副本（acc-65 同族第二犯的另一半）。
// quickstart 本身自带临时 home/端口全隔离不受影响；守卫罩住本文件全部用例。
const savedBusHome = process.env.AGENT_BUS_HOME;
const guardedHome = fs.mkdtempSync(path.join(os.tmpdir(), "bus-acc71-guard-"));
process.env.AGENT_BUS_HOME = guardedHome;
after(() => {
  if (savedBusHome === undefined) delete process.env.AGENT_BUS_HOME;
  else process.env.AGENT_BUS_HOME = savedBusHome;
  fs.rmSync(guardedHome, { recursive: true, force: true });
});

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const serverDir = path.join(repoRoot, "server");
const tsxCli = path.join(
  path.dirname(createRequire(path.join(serverDir, "package.json")).resolve("tsx/package.json")),
  "dist",
  "cli.mjs",
);
const busTs = path.join(serverDir, "bin", "bus.ts");

test("acc-71① quickstart 隔离跑通任务闭环并清理临时环境", async () => {
  const result = await runQuickstart([]);
  assert.equal(result.terminal, "completed");
  assert.match(result.task_id, /^t-/);
  assert.deepEqual(result.steps, [
    "bus_status",
    "bus_delegate",
    "bus_claim",
    "bus_progress",
    "bus_complete",
    "delegator_status",
  ]);
  assert.equal(result.cleaned, true);
  assert.equal(fs.existsSync(result.temp_root), false);
});

test("acc-71② bus quickstart --json 输出机器可读摘要", () => {
  const r = spawnSync(process.execPath, [tsxCli, busTs, "quickstart", "--json"], {
    encoding: "utf8",
    timeout: 60_000,
  });
  assert.equal(r.status, 0, r.stderr);
  const doc = JSON.parse(r.stdout);
  assert.equal(doc.terminal, "completed");
  assert.equal(doc.cleaned, true);
});

test("acc-71③ setup 省略 workspace 时默认当前目录", () => {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), "bus-acc71-ws-"));
  try {
    const r = spawnSync(process.execPath, [tsxCli, busTs, "setup", "--ide", "cursor", "--dry-run"], {
      cwd: ws,
      encoding: "utf8",
      timeout: 30_000,
    });
    assert.equal(r.status, 0, r.stderr);
    const plan = JSON.parse(r.stdout);
    assert.equal(path.resolve(plan.workspace), path.resolve(ws));
  } finally {
    fs.rmSync(ws, { recursive: true, force: true });
  }
});

test("acc-71④ setup 省略 ide 且非 TTY 时显式列出支持名单", () => {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), "bus-acc71-ws-"));
  try {
    const r = spawnSync(process.execPath, [tsxCli, busTs, "setup", "--workspace", ws, "--dry-run"], {
      encoding: "utf8",
      timeout: 30_000,
    });
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /cursor/);
    assert.match(r.stderr, /dsh/);
  } finally {
    fs.rmSync(ws, { recursive: true, force: true });
  }
});

test("acc-71⑤ bus --help --lang en 输出英文帮助", () => {
  const r = spawnSync(process.execPath, [tsxCli, busTs, "--help", "--lang", "en"], {
    encoding: "utf8",
    timeout: 30_000,
  });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /Usage:/);
  assert.match(r.stdout, /bus quickstart/);
  assert.match(r.stdout, /bus setup/);
});

test("acc-71⑥ bus setup --help --lang en 输出英文安装引导", () => {
  const r = spawnSync(process.execPath, [tsxCli, busTs, "setup", "--help", "--lang", "en"], {
    encoding: "utf8",
    timeout: 30_000,
  });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /Usage:/);
  assert.match(r.stdout, /Node >=22\.5/);
  assert.match(r.stdout, /npx/);
});

test("acc-71⑦ setup --lang en 投放英文 AGENTS 模板", async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "bus-acc71-home-"));
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), "bus-acc71-ws-"));
  const saved = process.env.AGENT_BUS_HOME;
  process.env.AGENT_BUS_HOME = home;
  try {
    await applySetup({
      ide: "cursor",
      workspace: ws,
      dryRun: false,
      yes: true,
      withAgents: true,
      lang: "en",
    });
    const agents = fs.readFileSync(path.join(ws, "AGENTS.md"), "utf8");
    assert.match(agents, /# --- agent-bus begin ---/);
    assert.match(agents, /bus_status/);
    assert.match(agents, /Call `bus_status`/);
  } finally {
    if (saved === undefined) delete process.env.AGENT_BUS_HOME;
    else process.env.AGENT_BUS_HOME = saved;
    fs.rmSync(home, { recursive: true, force: true });
    fs.rmSync(ws, { recursive: true, force: true });
  }
});

test("acc-71⑧ help/dry-run/status/quickstart 不创建真实 home", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "bus-acc71-no-home-"));
  const ws = path.join(root, "workspace");
  fs.mkdirSync(ws, { recursive: true });
  try {
    const cases = [
      { name: "help", args: ["--help"], cwd: root },
      { name: "dry-run", args: ["setup", "--ide", "cursor", "--dry-run"], cwd: ws },
      { name: "status", args: ["status", "--json"], cwd: root },
      { name: "quickstart", args: ["quickstart", "--json"], cwd: root },
    ];
    for (const c of cases) {
      const home = path.join(root, `home-${c.name}`);
      const r = spawnSync(process.execPath, [tsxCli, busTs, ...c.args], {
        cwd: c.cwd,
        env: { ...process.env, AGENT_BUS_HOME: home },
        encoding: "utf8",
        timeout: 60_000,
      });
      if (c.name === "status") assert.equal(r.status, 1, `${c.name}: ${r.stderr}`);
      else assert.equal(r.status, 0, `${c.name}: ${r.stderr}`);
      assert.equal(fs.existsSync(home), false, `${c.name} 不应创建 AGENT_BUS_HOME`);
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
