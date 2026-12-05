// acc-65 — DX-03：bus setup 支持矩阵、dry-run、写入/备份、AGENTS 投放与隔离验证。
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { applySetup, planSetup, assertSupportedNode, assertNpxRealWriteAllowed, npxCacheWarning, SUPPORTED_IDES, UNSUPPORTED_IDES } from "../../server/src/setup.js";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const serverDir = path.join(repoRoot, "server");

function tmpWorkspace(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "bus-acc65-"));
}

test("acc-65① 支持矩阵与不支持名单显式", () => {
  for (const ide of ["zcode", "dsh", "kimi", "codex", "cline", "opencode", "mcode", "mimo", "trae", "cursor", "claude-code"]) {
    assert.ok(SUPPORTED_IDES.includes(ide as never), `缺支持 ${ide}`);
  }
  assert.ok(UNSUPPORTED_IDES.minimax);
  assert.ok(UNSUPPORTED_IDES.step);
  assert.throws(() => planSetup({ ide: "minimax", workspace: tmpWorkspace(), dryRun: true, yes: true, withAgents: false }), /路径/);
  assert.throws(() => planSetup({ ide: "step", workspace: tmpWorkspace(), dryRun: true, yes: true, withAgents: false }), /未核实/);
});

test("acc-65② dry-run 零写入", async () => {
  const ws = tmpWorkspace();
  try {
    const r = await applySetup({ ide: "cursor", workspace: ws, dryRun: true, yes: true, withAgents: true });
    assert.equal(r.plan.mode, "json");
    assert.equal(r.written.length, 0);
    assert.equal(fs.existsSync(path.join(ws, ".cursor", "mcp.json")), false);
    assert.equal(fs.existsSync(path.join(ws, "AGENTS.md")), false);
  } finally { fs.rmSync(ws, { recursive: true, force: true }); }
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
  } finally { fs.rmSync(ws, { recursive: true, force: true }); }
});

test("acc-65④ Codex TOML 含 30s 超时与标记段", () => {
  const p = planSetup({ ide: "codex", workspace: tmpWorkspace(), dryRun: true, yes: true, withAgents: false });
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
  } finally { fs.rmSync(ws, { recursive: true, force: true }); }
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
  const byUa = npxCacheWarning({ npm_config_user_agent: "npm/10.9.9 node/v22.5.0 npx/10.9.9" }, "/repo/server/bin/setup.mjs");
  assert.match(byUa ?? "", /缓存/);
  assert.match(byUa ?? "", /npm install -g/);
  const byPath = npxCacheWarning({}, "C:/npm-cache/_npx/abc/node_modules/@wenliang9527/agent-bus/bin/bus.mjs");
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
  } finally { fs.rmSync(ws, { recursive: true, force: true }); }
});

const NPX_ENV = { npm_config_user_agent: "npm/10.9.9 node/v22.5.0 npx/10.9.9" } as NodeJS.ProcessEnv;

test("acc-65⑩ npx 态真写入 fail-closed：dry-run 放行／--yes 拒绝／guided 豁免", async () => {
  const plan = planSetup({ ide: "cursor", workspace: tmpWorkspace(), dryRun: true, yes: true, withAgents: false });
  // dry-run 恒放行（含 npx 态）——预览零副作用
  assert.doesNotThrow(() => assertNpxRealWriteAllowed({ ide: "cursor", workspace: "w", dryRun: true, yes: true, withAgents: false }, plan, NPX_ENV, "/c/_npx/x/bin/bus.mjs"));
  // 非 dry-run 非 guided：拒绝且报错带正路（全局安装）与出路（--dry-run）
  try {
    assertNpxRealWriteAllowed({ ide: "cursor", workspace: "w", dryRun: false, yes: true, withAgents: false }, plan, NPX_ENV, "/c/_npx/x/bin/bus.mjs");
    assert.fail("npx 态真写入应被拒");
  } catch (e) {
    assert.match((e as Error).message, /拒绝在 npx 临时缓存态写入/);
    assert.match((e as Error).message, /npm install -g @wenliang9527\/agent-bus/);
    assert.match((e as Error).message, /--dry-run/);
  }
  // 非 npx 态真写入放行（判据不误伤正常安装）
  assert.doesNotThrow(() => assertNpxRealWriteAllowed({ ide: "cursor", workspace: "w", dryRun: false, yes: true, withAgents: false }, plan, {}, "/usr/lib/node_modules/@wenliang9527/agent-bus/bin/bus.mjs"));
  // guided 模式（dsh/mimo）不写配置文件：npx 态也不拦
  const guided = planSetup({ ide: "dsh", workspace: tmpWorkspace(), dryRun: true, yes: true, withAgents: false });
  assert.equal(guided.mode, "guided");
  assert.doesNotThrow(() => assertNpxRealWriteAllowed({ ide: "dsh", workspace: "w", dryRun: false, yes: true, withAgents: false }, guided, NPX_ENV, "/c/_npx/x/bin/bus.mjs"));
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
