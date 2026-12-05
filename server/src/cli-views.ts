// cli-views.ts — 人类可读只读投影：status/tasks/stats。绝不调用 bus_status、绝不注册工作区。
import path from "node:path";
import { loadWorkspacesFile, readJson, readJsonl, type BusEvent, type LedgerRow, type Task, type TaskStatus } from "./store.js";
import { scanDoctorLedgers } from "./doctor-ledgers.js";

export interface CliTask {
  task_id: string;
  status: TaskStatus;
  owner?: string;
  delegator?: string;
  delegatee?: string;
  created_at?: string;
  last_activity_ms?: number;
  summary?: string;
  result_ref?: string;
}
export interface CliWorkspace {
  key: string;
  root: string;
  tasks: CliTask[];
}

export function resolveCliWorkspace(home: string, param?: string): { key: string; root: string } {
  const all = loadWorkspacesFile(home).workspaces;
  if (param === undefined) {
    if (all.length === 1) return all[0]!;
    throw new Error(all.length === 0 ? "尚无已注册工作区；请先由 agent 调用 bus_status 注册" : "多个已注册工作区，请显式传 --workspace");
  }
  const norm = param.replaceAll("\\", "/").toLowerCase();
  const hit = all.find((w) => w.key.toLowerCase() === norm || w.root.replaceAll("\\", "/").toLowerCase() === norm);
  if (!hit) throw new Error(`工作区未注册：${param}；CLI 不代办注册，请先由 agent 调用 bus_status`);
  return hit;
}

function readTasks(root: string): CliTask[] {
  const dir = path.join(root, ".agent-bus");
  const state = readJson<{ tasks?: Task[] }>(path.join(dir, "state.json"));
  const map = new Map<string, CliTask>();
  for (const t of state?.tasks ?? []) {
    map.set(t.task_id, {
      task_id: t.task_id,
      status: t.status,
      ...(t.lease_owner !== undefined ? { owner: t.lease_owner } : {}),
      ...(t.delegator !== undefined ? { delegator: t.delegator } : {}),
      ...(t.delegatee !== undefined ? { delegatee: t.delegatee } : {}),
      ...(t.created_at !== undefined ? { created_at: t.created_at } : {}),
      ...(t.last_activity_ms !== undefined ? { last_activity_ms: t.last_activity_ms } : {}),
    });
  }
  const ledger = readJsonl<LedgerRow>(path.join(dir, "ledger.jsonl")).rows;
  for (const r of ledger) {
    const prev = map.get(r.task_id) ?? { task_id: r.task_id, status: "ready" as TaskStatus };
    map.set(r.task_id, {
      ...prev,
      status: r.terminal,
      delegator: r.delegator,
      delegatee: r.delegatee,
      ...(r.summary !== undefined ? { summary: r.summary } : {}),
      ...(r.result_ref !== undefined ? { result_ref: r.result_ref } : {}),
    });
  }
  const events = readJsonl<BusEvent>(path.join(dir, "events.jsonl")).rows.sort((a, b) => a.seq - b.seq);
  for (const e of events) {
    if (e.task_id === undefined) continue;
    const prev = map.get(e.task_id) ?? { task_id: e.task_id, status: "ready" as TaskStatus, created_at: e.ts };
    const payload = (e.payload ?? {}) as Record<string, unknown>;
    if (e.kind === "task.claimed") {
      prev.status = "claimed";
      prev.owner = e.agent_id;
    } else if (e.kind === "task.progress") {
      if (typeof payload.summary === "string") prev.summary = payload.summary;
    } else if (e.kind === "task.completed" || e.kind === "task.failed" || e.kind === "task.cancelled" || e.kind === "task.expired") {
      prev.status = e.kind.slice("task.".length) as TaskStatus;
    }
    if (typeof e.ts === "string") prev.last_activity_ms = Date.parse(e.ts);
    map.set(e.task_id, prev);
  }
  return [...map.values()].sort((a, b) => (b.last_activity_ms ?? 0) - (a.last_activity_ms ?? 0));
}

export function readCliWorkspaces(home: string, workspace?: string, all = false): CliWorkspace[] {
  const selected = all ? loadWorkspacesFile(home).workspaces : [resolveCliWorkspace(home, workspace)];
  return selected.map((w) => ({ key: w.key, root: w.root, tasks: readTasks(w.root) }));
}

export function filterCliTasks(tasks: CliTask[], status?: TaskStatus, agent?: string): CliTask[] {
  return tasks.filter((t) => {
    if (status !== undefined && t.status !== status) return false;
    if (agent !== undefined && t.owner !== agent && t.delegator !== agent && t.delegatee !== agent) return false;
    return true;
  });
}

export function cliStatusView(home: string, workspace?: string, all = false, agent?: string) {
  const rows = readCliWorkspaces(home, workspace, all).map((w) => {
    const tasks = filterCliTasks(w.tasks, undefined, agent);
    const counts = tasks.reduce<Record<string, number>>((acc, t) => { acc[t.status] = (acc[t.status] ?? 0) + 1; return acc; }, {});
    return { workspace: w.root, key: w.key, total: tasks.length, counts, recent: tasks.slice(0, 10) };
  });
  return { workspaces: rows };
}

export function cliTasksView(home: string, workspace: string | undefined, status: TaskStatus | undefined, agent: string | undefined, all: boolean) {
  const rows = readCliWorkspaces(home, workspace, all).flatMap((w) => filterCliTasks(w.tasks, status, agent).map((t) => ({ ...t, workspace: w.root })));
  return { tasks: rows };
}

export function cliStatsView(home: string) {
  const scan = scanDoctorLedgers(home);
  const sorted = [...scan.claimMs].sort((a, b) => a - b);
  const q = (p: number) => sorted.length === 0 ? 0 : Math.round((sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))] ?? 0) / 60000);
  return {
    checked_workspaces: scan.checked,
    slow_claims: scan.slowClaims,
    claim_median_min: q(0.5),
    claim_p90_min: q(0.9),
    expired: scan.expiredCount,
    restarts: scan.restartCount,
    problems: scan.problems,
  };
}

export function isTaskStatus(value: string): value is TaskStatus {
  return ["ready", "claimed", "working", "blocked", "completed", "failed", "cancelled", "expired"].includes(value);
}

export function formatAge(task: CliTask): string {
  const ms = task.last_activity_ms === undefined ? 0 : Date.now() - task.last_activity_ms;
  if (!Number.isFinite(ms) || ms < 0) return "-";
  if (ms < 60000) return `${Math.floor(ms / 1000)}s`;
  if (ms < 3600000) return `${Math.floor(ms / 60000)}m`;
  if (ms < 86400000) return `${Math.floor(ms / 3600000)}h`;
  return `${Math.floor(ms / 86400000)}d`;
}

export function printCliStatus(view: ReturnType<typeof cliStatusView>): void {
  for (const w of view.workspaces) {
    console.log(`工作区：${w.workspace}`);
    console.log(`任务：${w.total}｜${Object.entries(w.counts).map(([k, v]) => `${k}=${v}`).join(" ") || "无"}`);
    for (const t of w.recent) console.log(`  ${t.task_id}\t${t.status}\t${formatAge(t)}\t${t.summary ?? ""}`.slice(0, 180));
  }
}

export function printCliTasks(tasks: ReturnType<typeof cliTasksView>["tasks"]): void {
  if (tasks.length === 0) { console.log("无匹配任务"); return; }
  for (const t of tasks) console.log(`${t.task_id}\t${t.status}\t${t.owner ?? "-"}\t${formatAge(t)}\t${t.workspace}\t${t.summary ?? ""}`.slice(0, 220));
}
