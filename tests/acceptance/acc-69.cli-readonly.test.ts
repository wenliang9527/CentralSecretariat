// acc-69 — DX-07：人类 CLI 只读、状态枚举、未注册提示与 JSON 输出。
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { writeJsonAtomic } from "../../server/src/store/base.js";
import { cliStatsView, cliStatusView, cliTasksView, isTaskStatus, resolveCliWorkspace } from "../../server/src/cli-views.js";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const serverDir = path.join(repoRoot, "server");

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
    const out = execFileSync(process.execPath, [path.join(serverDir, "bin", "bus.mjs"), "tasks", "--workspace", ws, "--status", "completed", "--json"], {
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
