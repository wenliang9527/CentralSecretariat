// acc-69 — DX-07：人类 CLI 只读、状态枚举、未注册提示与 JSON 输出。
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync, execFile } from "node:child_process";
import { promisify } from "node:util";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { writeJsonAtomic } from "../../server/src/store/base.js";
import { cliStatsView, cliStatusView, cliTasksView, isTaskStatus, resolveCliWorkspace } from "../../server/src/cli-views.js";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const serverDir = path.join(repoRoot, "server");
// tsx 由 server/ 持有（tests 目录无依赖）——从 server 侧解析（acc-70 同款 createRequire 手法）
const tsxCli = path.join(path.dirname(createRequire(path.join(serverDir, "package.json")).resolve("tsx/package.json")), "dist", "cli.mjs");
const execFileAsync = promisify(execFile);

function fixture() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "bus-acc69-home-"));
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), "bus-acc69-ws-"));
  const key = ws.replaceAll("\\", "/").toLowerCase();
  writeJsonAtomic(path.join(home, "workspaces.json"), { schema_version: 1, workspaces: [{ key, root: ws }] });
  fs.mkdirSync(path.join(ws, ".agent-bus"), { recursive: true });
  writeJsonAtomic(path.join(ws, ".agent-bus", "state.json"), {
    schema_version: 1,
    tasks: [
      { task_id: "t-1", status: "ready", delegator: "A", delegatee: "B", created_at: new Date().toISOString(), last_activity_ms: Date.now() },
      { task_id: "t-2", status: "claimed", delegator: "A", delegatee: "B", lease_owner: "B", created_at: new Date().toISOString(), last_activity_ms: Date.now() },
      { task_id: "t-3", status: "completed", delegator: "A", delegatee: "B", created_at: new Date().toISOString(), last_activity_ms: Date.now() },
    ],
  });
  return { home, ws, key };
}

test("acc-69① TaskStatus 枚举无 done/review/rework", () => {
  for (const s of ["ready", "claimed", "working", "blocked", "completed", "failed", "cancelled", "expired"]) assert.ok(isTaskStatus(s));
  for (const s of ["done", "review", "rework"]) assert.ok(!isTaskStatus(s));
});

test("acc-69② 未注册工作区拒绝且不代办注册", () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "bus-acc69-empty-"));
  try {
    writeJsonAtomic(path.join(home, "workspaces.json"), { schema_version: 1, workspaces: [] });
    assert.throws(() => resolveCliWorkspace(home, "D:/missing"), /CLI 不代办注册/);
    const doc = JSON.parse(fs.readFileSync(path.join(home, "workspaces.json"), "utf8"));
    assert.equal(doc.workspaces.length, 0);
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});

test("acc-69③ status/tasks 只读投影与过滤", () => {
  const { home, ws } = fixture();
  try {
    const status = cliStatusView(home, ws);
    assert.equal(status.workspaces[0]!.total, 3);
    const tasks = cliTasksView(home, ws, "completed", undefined, false);
    assert.deepEqual(tasks.tasks.map((t) => t.task_id), ["t-3"]);
    const owned = cliTasksView(home, ws, undefined, "B", false);
    assert.equal(owned.tasks.length, 3);
  } finally { fs.rmSync(home, { recursive: true, force: true }); fs.rmSync(ws, { recursive: true, force: true }); }
});

test("acc-69④ bus tasks 子进程 JSON 输出且不写工作区", () => {
  const { home, ws } = fixture();
  try {
    const before = fs.readFileSync(path.join(home, "workspaces.json"), "utf8");
    // 直接以 tsx 起源码入口：本测只咬 CLI 投影语义，不咬入口形态——bin/bus.mjs 的 dist-first
    // 会让本子进程撞上 acc-70 并发 build() 的 rename 窗口（dist 短暂不存在）＝时序假红
    // （2026-12-05 全矩阵实锚）。入口形态归 acc-70②③ 专测。
    const out = execFileSync(process.execPath, [tsxCli, path.join(serverDir, "bin", "bus.ts"), "tasks", "--workspace", ws, "--status", "completed", "--json"], {
      env: { ...process.env, AGENT_BUS_HOME: home }, encoding: "utf8",
    });
    const doc = JSON.parse(out);
    assert.deepEqual(doc.tasks.map((t: { task_id: string }) => t.task_id), ["t-3"]);
    assert.equal(fs.readFileSync(path.join(home, "workspaces.json"), "utf8"), before);
  } finally { fs.rmSync(home, { recursive: true, force: true }); fs.rmSync(ws, { recursive: true, force: true }); }
});

test("acc-69⑤ stats 复用只读台账扫描", () => {
  const { home, ws } = fixture();
  try {
    fs.writeFileSync(path.join(ws, ".agent-bus", "events.jsonl"), "");
    const stats = cliStatsView(home);
    assert.equal(stats.checked_workspaces, 1);
    assert.equal(typeof stats.claim_median_min, "number");
  } finally { fs.rmSync(home, { recursive: true, force: true }); fs.rmSync(ws, { recursive: true, force: true }); }
});

test("acc-69⑥ refresh-runtime 刷新稳定 launcher 指针且不注册工作区", () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "bus-acc69-runtime-"));
  try {
    const out = execFileSync(process.execPath, [tsxCli, path.join(serverDir, "bin", "bus.ts"), "refresh-runtime", "--json"], {
      env: { ...process.env, AGENT_BUS_HOME: home }, encoding: "utf8",
    });
    const doc = JSON.parse(out);
    assert.equal(doc.package_root, serverDir);
    assert.ok(fs.existsSync(doc.launcher));
    assert.ok(fs.existsSync(doc.runtime));
    assert.equal(fs.existsSync(path.join(home, "workspaces.json")), false);
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});

test("acc-69⑧ check-staged 从 tokens.json 取凭据并优先 server 新鲜面", async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "bus-acc69-check-staged-"));
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), "bus-acc69-check-ws-"));
  let srv: import("../../server/src/http.js").StartResult | null = null;
  try {
    writeJsonAtomic(path.join(home, "config.json"), { schema_version: 1, port: 18313 });
    const { mintPrincipal } = await import("../../server/src/deploy.js");
    const { createRuntime } = await import("../../server/src/bus.js");
    const { startServer } = await import("../../server/src/http.js");
    const m = mintPrincipal({ home, ide: "cursor", name: "bus-check-staged" });
    const rt = createRuntime({ home });
    rt.load();
    rt.join(rt.findPrincipal(m.token)!, ws);
    srv = await startServer({ home, runtime: rt, port: 18313 });
    const direct = await fetch(`http://127.0.0.1:18313/state?workspace_root=${encodeURIComponent(ws)}`, {
      headers: { Authorization: `Bearer ${m.token}` },
    });
    assert.equal(direct.status, 200, "测试座架应先能直连 /state");

    const { stdout, stderr } = await execFileAsync(process.execPath, [tsxCli, path.join(serverDir, "bin", "bus.ts"), "check-staged", "--files", "a.ts", "--workspace_root", ws], {
      env: { ...process.env, AGENT_BUS_HOME: home }, encoding: "utf8",
    });
    assert.match(stdout, /server :18313/, `健康 home 必须从 tokens.json 取凭据并直连 server，不得回落 state.json；stdout=${stdout} stderr=${stderr}`);
  } finally {
    if (srv) await srv.close();
    fs.rmSync(home, { recursive: true, force: true });
    fs.rmSync(ws, { recursive: true, force: true });
  }
});

test("acc-69⑦ resolveBusHome 与 homeOf 对 AGENT_BUS_HOME 口径一致", async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "bus-acc69-home-resolve-"));
  const saved = process.env.AGENT_BUS_HOME;
  process.env.AGENT_BUS_HOME = home;
  try {
    const { resolveBusHome } = await import("../../server/src/home.js");
    const { homeOf } = await import("../../server/src/doctor.js");
    assert.equal(resolveBusHome(), path.resolve(home));
    assert.equal(homeOf(), path.resolve(home));
  } finally {
    if (saved === undefined) delete process.env.AGENT_BUS_HOME;
    else process.env.AGENT_BUS_HOME = saved;
    fs.rmSync(home, { recursive: true, force: true });
  }
});
