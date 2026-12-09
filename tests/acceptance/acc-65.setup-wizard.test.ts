// acc-65 — DX-03：bus setup 支持矩阵、dry-run、写入/备份、AGENTS 投放与隔离验证。
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import {
  applySetup,
  planSetup,
  assertSupportedNode,
  assertNpxRealWriteAllowed,
  npxCacheWarning,
  runtimePaths,
  writeRuntime,
  SUPPORTED_IDES,
  UNSUPPORTED_IDES,
} from "../../server/src/setup.js";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const serverDir = path.join(repoRoot, "server");

// 指针污染文件级守卫（12-09 晚实锚第二犯）：③⑤ 等真写用例（dryRun:false）走 writeRuntime
// 缺省 home——快照树跑本文件时把**全局 runtime.json 写穿指向快照树副本**（version/净化树 hash
// 双陈旧）＝全体经稳定 launcher 的会话 shim 系统性跑旧码。文件级 env 守卫罩住本文件全部用例
// （⑪⑬⑭ 的用例内 saved/restore 语义不变——最终 after 恢复到原始），新增用例默认被罩。
const savedBusHome = process.env.AGENT_BUS_HOME;
const guardedHome = fs.mkdtempSync(path.join(os.tmpdir(), "bus-acc65-guard-"));
process.env.AGENT_BUS_HOME = guardedHome;
after(() => {
  if (savedBusHome === undefined) delete process.env.AGENT_BUS_HOME;
  else process.env.AGENT_BUS_HOME = savedBusHome;
  fs.rmSync(guardedHome, { recursive: true, force: true });
});

function tmpWorkspace(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "bus-acc65-"));
}

function tmpHome(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "bus-acc65-home-"));
}

test("acc-65① 支持矩阵与不支持名单显式", () => {
  for (const ide of [
    "zcode",
    "dsh",
    "kimi",
    "codex",
    "cline",
    "opencode",
    "mcode",
    "mimo",
    "trae",
    "cursor",
    "claude-code",
  ]) {
    assert.ok(SUPPORTED_IDES.includes(ide as never), `缺支持 ${ide}`);
  }
  assert.ok(UNSUPPORTED_IDES.minimax);
  assert.ok(UNSUPPORTED_IDES.step);
  assert.throws(
    () =>
      planSetup({ ide: "minimax", workspace: tmpWorkspace(), dryRun: true, yes: true, withAgents: false }),
    /路径/,
  );
  assert.throws(
    () => planSetup({ ide: "step", workspace: tmpWorkspace(), dryRun: true, yes: true, withAgents: false }),
    /未核实/,
  );
});

test("acc-65② dry-run 零写入", async () => {
  const ws = tmpWorkspace();
  try {
    const r = await applySetup({ ide: "cursor", workspace: ws, dryRun: true, yes: true, withAgents: true });
    assert.equal(r.plan.mode, "json");
    assert.equal(r.written.length, 0);
    assert.equal(fs.existsSync(path.join(ws, ".cursor", "mcp.json")), false);
    assert.equal(fs.existsSync(path.join(ws, "AGENTS.md")), false);
  } finally {
    fs.rmSync(ws, { recursive: true, force: true });
  }
});

test("acc-65③ JSON 合并保留旧条目并备份", async () => {
  const ws = tmpWorkspace();
  try {
    const file = path.join(ws, ".cursor", "mcp.json");
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ mcpServers: { other: { command: "x" } } }));
    const r = await applySetup({ ide: "cursor", workspace: ws, dryRun: false, yes: true, withAgents: false });
    const doc = JSON.parse(fs.readFileSync(file, "utf8"));
    assert.equal(doc.mcpServers.other.command, "x");
    assert.equal(doc.mcpServers["agent-bus"].command, "node");
    assert.equal(r.backups.length, 1);
    assert.ok(fs.existsSync(r.backups[0]!));
  } finally {
    fs.rmSync(ws, { recursive: true, force: true });
  }
});

test("acc-65④ Codex TOML 含 30s 超时与标记段", () => {
  const p = planSetup({
    ide: "codex",
    workspace: tmpWorkspace(),
    dryRun: true,
    yes: true,
    withAgents: false,
  });
  assert.equal(p.mode, "toml");
  assert.match(p.configText ?? "", /# >>> agent-bus setup >>>/);
  assert.match(p.configText ?? "", /startup_timeout_sec = 30/);
});

test("acc-65⑤ 真写＋AGENTS 投放＋隔离 bus_status 验证", async () => {
  const ws = tmpWorkspace();
  try {
    const r = await applySetup({ ide: "cursor", workspace: ws, dryRun: false, yes: true, withAgents: true });
    assert.equal(r.verified, true);
    assert.ok(fs.existsSync(path.join(ws, ".cursor", "mcp.json")));
    const agents = fs.readFileSync(path.join(ws, "AGENTS.md"), "utf8");
    assert.match(agents, /# --- agent-bus begin ---/);
    assert.match(agents, /bus_status/);
  } finally {
    fs.rmSync(ws, { recursive: true, force: true });
  }
});

test("acc-65⑥ 包内 AGENTS 模板存在且含完整标记段", () => {
  const tpl = fs.readFileSync(path.join(serverDir, "templates", "AGENTS-workspace.md"), "utf8");
  assert.match(tpl, /# --- agent-bus begin ---/);
  assert.match(tpl, /# --- agent-bus end ---/);
});

test("acc-65⑦ Node 版本预检：22.5 通过，旧版显式拒绝", () => {
  assert.doesNotThrow(() => assertSupportedNode("v22.5.0"));
  assert.doesNotThrow(() => assertSupportedNode("v24.0.0"));
  assert.throws(() => assertSupportedNode("v22.4.1"), /Node >=22\.5/);
  assert.throws(() => assertSupportedNode("v20.0.0"), /Node >=22\.5/);
});

test("acc-65⑧ npx 缓存运行给显著警告", () => {
  assert.equal(npxCacheWarning({}, "/repo/server/bin/setup.mjs"), undefined);
  const byUa = npxCacheWarning(
    { npm_config_user_agent: "npm/10.9.9 node/v22.5.0 npx/10.9.9" },
    "/repo/server/bin/setup.mjs",
  );
  assert.match(byUa ?? "", /缓存/);
  assert.match(byUa ?? "", /npm install -g/);
  const byPath = npxCacheWarning(
    {},
    "C:/npm-cache/_npx/abc/node_modules/@wenliang9527/agent-bus/bin/bus.mjs",
  );
  assert.match(byPath ?? "", /缓存/);
});

test("acc-65⑨ dry-run 预告 AGENTS 新建／备份追加／跳过", () => {
  const ws = tmpWorkspace();
  try {
    const opts = { ide: "cursor", workspace: ws, dryRun: true, yes: true, withAgents: true };
    assert.ok(planSetup(opts).notes.some((n) => /新建 AGENTS\.md/.test(n)));
    const agents = path.join(ws, "AGENTS.md");
    fs.writeFileSync(agents, "# Existing\n");
    assert.ok(planSetup(opts).notes.some((n) => /备份.*追加/.test(n)));
    fs.writeFileSync(agents, "# --- agent-bus begin ---\n# --- agent-bus end ---\n");
    assert.ok(planSetup(opts).notes.some((n) => /跳过/.test(n)));
  } finally {
    fs.rmSync(ws, { recursive: true, force: true });
  }
});

const NPX_ENV = { npm_config_user_agent: "npm/10.9.9 node/v22.5.0 npx/10.9.9" } as NodeJS.ProcessEnv;

test("acc-65⑩ npx 态真写入 fail-closed：dry-run 放行／--yes 拒绝／guided 豁免", async () => {
  const plan = planSetup({
    ide: "cursor",
    workspace: tmpWorkspace(),
    dryRun: true,
    yes: true,
    withAgents: false,
  });
  // dry-run 恒放行（含 npx 态）——预览零副作用
  assert.doesNotThrow(() =>
    assertNpxRealWriteAllowed(
      { ide: "cursor", workspace: "w", dryRun: true, yes: true, withAgents: false },
      plan,
      NPX_ENV,
      "/c/_npx/x/bin/bus.mjs",
    ),
  );
  // 非 dry-run 非 guided：拒绝且报错带正路（全局安装）与出路（--dry-run）
  try {
    assertNpxRealWriteAllowed(
      { ide: "cursor", workspace: "w", dryRun: false, yes: true, withAgents: false },
      plan,
      NPX_ENV,
      "/c/_npx/x/bin/bus.mjs",
    );
    assert.fail("npx 态真写入应被拒");
  } catch (e) {
    assert.match((e as Error).message, /拒绝在 npx 临时缓存态写入/);
    assert.match((e as Error).message, /npm install -g @wenliang9527\/agent-bus/);
    assert.match((e as Error).message, /--dry-run/);
  }
  // 非 npx 态真写入放行（判据不误伤正常安装）
  assert.doesNotThrow(() =>
    assertNpxRealWriteAllowed(
      { ide: "cursor", workspace: "w", dryRun: false, yes: true, withAgents: false },
      plan,
      {},
      "/usr/lib/node_modules/@wenliang9527/agent-bus/bin/bus.mjs",
    ),
  );
  // 0.2.0：dsh/mimo 已会真实写配置，npx 态同样必须 fail-closed
  for (const ide of ["dsh", "mimo"]) {
    const writing = planSetup({ ide, workspace: tmpWorkspace(), dryRun: true, yes: true, withAgents: false });
    assert.notEqual(writing.mode, "guided");
    assert.throws(
      () =>
        assertNpxRealWriteAllowed(
          { ide, workspace: "w", dryRun: false, yes: true, withAgents: false },
          writing,
          NPX_ENV,
          "/c/_npx/x/bin/bus.mjs",
        ),
      /拒绝在 npx/,
    );
  }
  // 端到端：临时注入 npx UA——npx 态 --yes 真写入在写入前被拒（零落盘）；还原后同路径正常写入
  const ws = tmpWorkspace();
  const savedUa = process.env.npm_config_user_agent;
  process.env.npm_config_user_agent = NPX_ENV.npm_config_user_agent;
  try {
    await assert.rejects(
      () => applySetup({ ide: "cursor", workspace: ws, dryRun: false, yes: true, withAgents: false }),
      /拒绝在 npx 临时缓存态写入/,
    );
    assert.equal(fs.existsSync(path.join(ws, ".cursor", "mcp.json")), false, "npx 态真写入必须零落盘");
  } finally {
    if (savedUa === undefined) delete process.env.npm_config_user_agent;
    else process.env.npm_config_user_agent = savedUa;
    fs.rmSync(ws, { recursive: true, force: true });
  }
});

test("acc-65⑪ setup 写稳定 launcher/runtime 并迁移旧绝对 shim 配置", async () => {
  const home = tmpHome();
  const ws = tmpWorkspace();
  const saved = process.env.AGENT_BUS_HOME;
  process.env.AGENT_BUS_HOME = home;
  try {
    const file = path.join(ws, ".cursor", "mcp.json");
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(
      file,
      JSON.stringify({
        mcpServers: {
          other: { command: "x" },
          "agent-bus": {
            command: "node",
            args: [path.join(serverDir, "src", "shim.mjs"), "--agent", "bus-cursor"],
          },
        },
      }),
    );
    const plan = planSetup({ ide: "cursor", workspace: ws, dryRun: true, yes: true, withAgents: false });
    const paths = runtimePaths(home);
    assert.ok(plan.configText?.includes(paths.launcher.replaceAll("\\", "/")), "IDE 配置应指向稳定 launcher");
    const result = await applySetup({
      ide: "cursor",
      workspace: ws,
      dryRun: false,
      yes: true,
      withAgents: false,
    });
    assert.ok(fs.existsSync(paths.launcher));
    assert.ok(fs.existsSync(paths.runtime));
    assert.ok(result.written.includes(paths.launcher));
    const runtime = JSON.parse(fs.readFileSync(paths.runtime, "utf8"));
    assert.equal(runtime.package_root, serverDir);
    assert.equal(runtime.shim, "src/shim.mjs");
    const doc = JSON.parse(fs.readFileSync(file, "utf8"));
    assert.equal(doc.mcpServers.other.command, "x");
    assert.equal(doc.mcpServers["agent-bus"].args[0], paths.launcher.replaceAll("\\", "/"));
  } finally {
    if (saved === undefined) delete process.env.AGENT_BUS_HOME;
    else process.env.AGENT_BUS_HOME = saved;
    fs.rmSync(home, { recursive: true, force: true });
    fs.rmSync(ws, { recursive: true, force: true });
  }
});

test("acc-65⑫ writeRuntime 修复失效指针且幂等", () => {
  const home = tmpHome();
  try {
    const first = writeRuntime(home);
    assert.ok(fs.existsSync(first.launcher));
    const runtime = JSON.parse(fs.readFileSync(first.runtime, "utf8"));
    runtime.package_root = "D:/missing/package";
    fs.writeFileSync(first.runtime, JSON.stringify(runtime));
    const second = writeRuntime(home);
    const repaired = JSON.parse(fs.readFileSync(second.runtime, "utf8"));
    assert.equal(repaired.package_root, serverDir);
    assert.equal(second.launcher, first.launcher);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("acc-65⑬ DSH setup 在临时 profile 自动安装 panel", async () => {
  const home = tmpHome();
  const ws = tmpWorkspace();
  const profile = path.join(home, "dsh-profile");
  const saved = process.env.AGENT_BUS_HOME;
  process.env.AGENT_BUS_HOME = home;
  try {
    const result = await applySetup({
      ide: "dsh",
      workspace: ws,
      dryRun: false,
      yes: true,
      withAgents: false,
      profile,
    });
    const pkg = JSON.parse(fs.readFileSync(path.join(profile, "package.json"), "utf8"));
    assert.match(pkg.dependencies["@wenliang9527/dsh-agent-bus-panel"], /^(file|link):/);
    const patch = fs.readFileSync(path.join(profile, "cordis.patch.yml"), "utf8");
    assert.match(patch, /wenliang9527-agent-bus-panel/);
    assert.ok(fs.existsSync(path.join(profile, "node_modules", "@wenliang9527", "dsh-agent-bus-panel")));
    assert.equal(result.verified, true);
  } finally {
    if (saved === undefined) delete process.env.AGENT_BUS_HOME;
    else process.env.AGENT_BUS_HOME = saved;
    fs.rmSync(home, { recursive: true, force: true });
    fs.rmSync(ws, { recursive: true, force: true });
  }
});

test("acc-65⑭ MiMo setup 合并 JSONC 注释并写标记段", async () => {
  const home = tmpHome();
  const ws = tmpWorkspace();
  const config = path.join(home, "mimocode.jsonc");
  const savedHome = process.env.AGENT_BUS_HOME;
  const savedConfig = process.env.MIMOCODE_CONFIG;
  process.env.AGENT_BUS_HOME = home;
  process.env.MIMOCODE_CONFIG = config;
  try {
    fs.writeFileSync(
      config,
      '{\n  // keep me\n  "mcp": {\n    "other": { "type": "stdio", "command": ["x"] }\n  }\n}\n',
    );
    await applySetup({ ide: "mimo", workspace: ws, dryRun: false, yes: true, withAgents: false });
    const text = fs.readFileSync(config, "utf8");
    assert.match(text, /keep me/);
    assert.match(text, /other/);
    assert.match(text, /agent-bus setup/);
    assert.match(text, /bus-mimo/);
  } finally {
    if (savedHome === undefined) delete process.env.AGENT_BUS_HOME;
    else process.env.AGENT_BUS_HOME = savedHome;
    if (savedConfig === undefined) delete process.env.MIMOCODE_CONFIG;
    else process.env.MIMOCODE_CONFIG = savedConfig;
    fs.rmSync(home, { recursive: true, force: true });
    fs.rmSync(ws, { recursive: true, force: true });
  }
});

test("acc-65⑮ 插件安装器在 profile 目录执行 install", () => {
  const profile = tmpHome();
  try {
    const r = spawnSync(
      process.execPath,
      [
        path.join(repoRoot, "tools", "install-host-plugin.mjs"),
        "--host",
        "dsh",
        "--plugin",
        "panel",
        "--profile",
        profile,
        "--yes",
      ],
      { encoding: "utf8", timeout: 60_000 },
    );
    assert.equal(r.status, 0, r.stderr);
    assert.ok(fs.existsSync(path.join(profile, "node_modules", "@wenliang9527", "dsh-agent-bus-panel")));
  } finally {
    fs.rmSync(profile, { recursive: true, force: true });
  }
});
