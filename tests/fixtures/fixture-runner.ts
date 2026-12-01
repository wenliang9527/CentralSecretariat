// fixture-runner.ts — 语言中立契约 fixture 运行器（§7.3）
// v1 TS 与 v2 Rust 跑同一组 JSON 用例：ops 词表见下方 executeOp。
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { createHash } from "node:crypto";
import { createRuntime, BusError, type Runtime, type Principal } from "../../server/src/bus.js";
import { wrapToolResult } from "../../server/src/tools.js";
import { SCHEMA_VERSION, writeJsonAtomic, readJsonl, readJsonlGz, type LedgerRow, type BusEvent, type PrincipalsFile } from "../../server/src/store.js";
import { compactLineToDigest } from "../../server/src/digest.js";

export interface FixturePrincipalDef {
  id: string;
  ide: string;
  token: string;
}

export interface FixtureDef {
  id: string;
  title: string;
  streamOpts?: { segmentSize?: number; activeSegments?: number };
  workspaces: string[];
  principals: FixturePrincipalDef[];
  ops: FixtureOp[];
}

export type FixtureOp =
  | { op: "register"; as: string; workspace: string }
  | { op: "call"; as: string; tool: string; args: Record<string, unknown>; expectError?: string }
  | { op: "advance"; ms: number }
  | { op: "scan" }
  | { op: "restart" }
  | { op: "crashArm" }
  | { op: "advanceSeq"; delta: number }
  | { op: "writeFile"; workspace: string; relPath: string; content?: string }
  | { op: "expect"; from: string; path: string; exists?: boolean; equals?: unknown; contains?: unknown; matches?: string; gte?: number; lte?: number; restoresDigestOf?: string; restoresPendingOf?: string; restoresNewOf?: string }
  | { op: "expectLedgerIdentity"; workspace: string }
  | { op: "expectReconcileWarnings"; minCount: number }
  | { op: "drain"; ms?: number };

export interface RunResult {
  ok: boolean;
  captures: Record<string, unknown>;
  error?: string;
}

const T0 = 1_760_000_000_000; // 固定起始时钟（2026 年附近的常量；fixture 确定性）

export async function runFixture(def: FixtureDef): Promise<RunResult> {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), `bus-fixture-${def.id}-`));
  const home = path.join(tmpRoot, "home");
  fs.mkdirSync(home, { recursive: true });
  const wsDirs = new Map<string, string>();
  for (const w of def.workspaces) {
    const dir = path.join(tmpRoot, w);
    fs.mkdirSync(dir, { recursive: true });
    wsDirs.set(w, dir);
  }

  let nowMs = T0;
  const now = (): number => nowMs;

  // principals 固定 token 写入（确定性；不走 mintPrincipal 的随机铸造）
  const principalsFile: PrincipalsFile = { schema_version: SCHEMA_VERSION, principals: [], issued: [] };
  for (const p of def.principals) {
    principalsFile.principals.push({
      agent_id: p.id,
      token_hash: sha256(p.token),
      ide: p.ide,
      cursor: 0,
      workspace_roots: [],
      joined: false,
      created_at: new Date(T0).toISOString(),
      schema_version: SCHEMA_VERSION,
    });
  }
  writeJsonAtomic(path.join(home, "principals.json"), principalsFile);

  let rt: Runtime = createRuntime({ home, now, streamOpts: def.streamOpts });
  rt.load();
  const captures: Record<string, unknown> = {};
  const principalByToken = new Map<string, Principal>();
  for (const p of def.principals) {
    const found = rt.findPrincipal(p.token);
    if (found) principalByToken.set(p.id, found);
  }

  const opIndex = (op: FixtureOp): number => def.ops.indexOf(op);
  /** 占位符替换："$<idx>.<path>" → 捕获引用；"@<ws>/<rel>" → 工作区内绝对路径 */
  const substitute = (v: unknown): unknown => {
    if (typeof v === "string") {
      if (v.startsWith("$")) return resolveFrom(v);
      if (v.startsWith("@")) {
        const slash = v.indexOf("/", 1);
        const ws = v.slice(1, slash);
        const dir = wsDirs.get(ws);
        if (!dir) throw new Error(`占位符引用未知工作区 ${ws}`);
        return path.join(dir, v.slice(slash + 1)).replace(/\\/g, "/");
      }
      return v;
    }
    if (Array.isArray(v)) return v.map(substitute);
    if (v !== null && typeof v === "object") {
      const out: Record<string, unknown> = {};
      for (const [k, x] of Object.entries(v)) out[k] = substitute(x);
      return out;
    }
    return v;
  };
  const resolveFrom = (ref: string): unknown => {
    const m = /^\$(\d+)(?:\.(.+))?$/.exec(ref);
    if (!m) throw new Error(`非法引用：${ref}`);
    const slot = captures[m[1]!];
    if (slot === undefined) throw new Error(`捕获槽 $${m[1]} 为空`);
    if (!m[2]) return slot;
    return getPath(slot, m[2]);
  };

  for (const op of def.ops) {
    const idx = opIndex(op);
    switch (op.op) {
      case "register": {
        const p = principalByToken.get(op.as);
        if (!p) throw new Error(`未知 principal ${op.as}`);
        rt.join(p, wsDirs.get(op.workspace));
        break;
      }
      case "call": {
        const p = principalByToken.get(op.as);
        if (!p) throw new Error(`未知 principal ${op.as}`);
        try {
          const r = callOp(rt, p, op.tool, substitute(op.args)) as { state_digest?: unknown };
          // 与 MCP 工具层同构：structuredContent=digest 本体；content[0]=紧凑单行；content[1]=操作结果
          const { state_digest: digest, ...payload } = r;
          if (digest === undefined) throw new Error(`[${def.id}] op#${idx} 结果缺 state_digest`);
          const shaped = { ...wrapToolResult(digest as never, payload as Record<string, unknown>), payload };
          captures[String(idx)] = shaped;
          if (op.expectError) throw new Error(`[${def.id}] op#${idx} 期望错误 ${op.expectError}，但调用成功`);
        } catch (e) {
          if (op.expectError) {
            const code = e instanceof BusError ? e.code : undefined;
            if (code !== op.expectError) {
              throw new Error(`[${def.id}] op#${idx} 期望错误 ${op.expectError}，实际 ${code ?? String(e)}`);
            }
            captures[String(idx)] = { error: code };
          } else if (e instanceof BusError && e.details["point"] === "after-event-before-ledger") {
            captures[String(idx)] = { crashed: true }; // crashArm 注入的崩溃：按重启流程处理
          } else {
            throw e;
          }
        }
        break;
      }
      case "advance":
        nowMs += op.ms;
        break;
      case "scan":
        rt.scan();
        break;
      case "restart": {
        rt.close();
        rt = createRuntime({ home, now, streamOpts: def.streamOpts });
        rt.load();
        for (const p of def.principals) {
          const found = rt.findPrincipal(p.token);
          if (found) principalByToken.set(p.id, found); // principal 对象在重启后是新实例
        }
        break;
      }
      case "crashArm":
        rt.startCrashAtLedger();
        break;
      case "advanceSeq":
        rt.seq.advanceTo(rt.seq.current + op.delta);
        rt.seq.persist();
        break;
      case "writeFile": {
        const dir = wsDirs.get(op.workspace);
        if (!dir) throw new Error(`未知工作区 ${op.workspace}`);
        const f = path.join(dir, op.relPath);
        fs.mkdirSync(path.dirname(f), { recursive: true });
        fs.writeFileSync(f, op.content ?? "artifact", "utf8");
        break;
      }
      case "expect": {
        const actual = resolveFrom(op.from.startsWith("$") ? op.from : `$${op.from}`);
        let target: unknown = actual;
        if (op.path !== undefined && op.path !== "") target = getPath(actual, op.path);
        if (op.exists === false) {
          // 字段必须不存在（F-D7-1：空组＝字段不存在，非空数组）
          const parentPath = op.path.split(".");
          const leaf = parentPath.pop()!;
          const parent = getPath(actual, parentPath.join("."));
          if (parent !== null && typeof parent === "object" && Object.hasOwn(parent as object, leaf)) {
            throw new Error(`[${def.id}] op#${idx} 期望 ${op.path} 不存在，但存在：${JSON.stringify((parent as Record<string, unknown>)[leaf])}`);
          }
        } else if (op.exists === true) {
          if (target === undefined) throw new Error(`[${def.id}] op#${idx} 期望 ${op.path} 存在，实际 undefined`);
        }
        if ("equals" in op && target !== op.equals) {
          throw new Error(`[${def.id}] op#${idx} 期望 ${op.path}=${JSON.stringify(op.equals)}，实际 ${JSON.stringify(target)}`);
        }
        if ("contains" in op) {
          const arr = Array.isArray(target) ? target : String(target ?? "").split(/[=,\s]+/);
          if (!arr.includes(op.contains as never)) throw new Error(`[${def.id}] op#${idx} 期望 ${op.path} 包含 ${JSON.stringify(op.contains)}，实际 ${JSON.stringify(target)}`);
        }
        if (op.matches !== undefined) {
          if (typeof target !== "string" || !new RegExp(op.matches).test(target)) {
            throw new Error(`[${def.id}] op#${idx} 期望 ${op.path} 匹配 ${op.matches}，实际 ${JSON.stringify(target)}`);
          }
        }
        if (op.gte !== undefined) {
          if (typeof target !== "number" || target < op.gte) throw new Error(`[${def.id}] op#${idx} 期望 ${op.path} ≥ ${op.gte}，实际 ${JSON.stringify(target)}`);
        }
        if (op.lte !== undefined) {
          if (typeof target !== "number" || target > op.lte) throw new Error(`[${def.id}] op#${idx} 期望 ${op.path} ≤ ${op.lte}，实际 ${JSON.stringify(target)}`);
        }
        if (op.restoresDigestOf !== undefined) {
          const digest = resolveFrom(op.restoresDigestOf) as Record<string, unknown>;
          assertRestorable(def.id, idx, target as string, digest);
        }
        if (op.restoresPendingOf !== undefined) {
          // F-D7-4：pending 与 workspaces 汇总值一致（同作用域时）
          const ws = resolveFrom(op.restoresPendingOf) as Record<string, { pending: number; new: number }>;
          const sum = Object.values(ws ?? {}).reduce((a, w) => a + w.pending, 0);
          if (typeof target !== "number" || target !== sum) {
            throw new Error(`[${def.id}] op#${idx} pending=${JSON.stringify(target)} 与 workspaces 汇总 ${sum} 不一致`);
          }
        }
        if (op.restoresNewOf !== undefined) {
          // F-D7-4 对称补锚（t-0180 L1 P2）：new 与 workspaces 汇总值一致——pending 有校验而 new
          // 无＝不对称，workspaces.new 漏裁 bus.started 的缺口正是从这个缝里溜过的
          const ws = resolveFrom(op.restoresNewOf) as Record<string, { pending: number; new: number }>;
          const sum = Object.values(ws ?? {}).reduce((a, w) => a + w.new, 0);
          if (typeof target !== "number" || target !== sum) {
            throw new Error(`[${def.id}] op#${idx} new=${JSON.stringify(target)} 与 workspaces 汇总 ${sum} 不一致`);
          }
        }
        break;
      }
      case "expectLedgerIdentity": {
        const dir = wsDirs.get(op.workspace);
        if (!dir) throw new Error(`未知工作区 ${op.workspace}`);
        const identity = ledgerIdentity(dir);
        if (identity.events !== identity.ledgerRows) {
          throw new Error(`[${def.id}] 台账行数 ${identity.ledgerRows} ≠ 终态事件数 ${identity.events}（不得静默不等）`);
        }
        break;
      }
      case "expectReconcileWarnings":
        if (rt.reconcileWarnings.length < op.minCount) {
          throw new Error(`[${def.id}] 期望对账告警 ≥ ${op.minCount}，实际 ${rt.reconcileWarnings.length}：${JSON.stringify(rt.reconcileWarnings)}`);
        }
        break;
      case "drain":
        await rt.quiesce(); // 在途异步归档归零（确定性）
        await new Promise((r) => setTimeout(r, op.ms ?? 100));
        break;
      default:
        throw new Error(`未知 op：${JSON.stringify(op)}`);
    }
  }

  rt.close();
  fs.rmSync(tmpRoot, { recursive: true, force: true });
  return { ok: true, captures };
}

// ---------------------------------------------------------------------------
// 工具调用分发
// ---------------------------------------------------------------------------

function callOp(rt: Runtime, p: Principal, tool: string, args: Record<string, unknown>): unknown {
  switch (tool) {
    case "bus_status":
      return rt.opStatus(p, args as { since?: number; workspace_root?: string });
    case "bus_delegate":
      return rt.opDelegate(p, args as { to: string; intent: string; context_ref?: string; ttl?: number; parent_id?: string; workspace_root?: string });
    case "bus_claim":
      return rt.opClaim(p, args as { task_id: string; workspace_root?: string });
    case "bus_progress":
      return rt.opProgress(p, args as { task_id: string; summary?: string; artifact_ref?: string; files_touched?: string[]; status?: "blocked"; workspace_root?: string });
    case "bus_complete":
      return rt.opComplete(p, args as { task_id: string; result_ref: string; summary?: string; workspace_root?: string });
    case "bus_fail":
      return rt.opFail(p, args as { task_id: string; reason: string; workspace_root?: string });
    case "bus_cancel":
      return rt.opCancel(p, args as { task_id: string; reason?: string; workspace_root?: string });
    default:
      throw new Error(`未知工具 ${tool}`);
  }
}

// ---------------------------------------------------------------------------
// 断言辅助
// ---------------------------------------------------------------------------

function getPath(obj: unknown, dotted: string): unknown {
  if (dotted === "") return obj;
  let cur: unknown = obj;
  for (const seg of dotted.split(".")) {
    if (cur === null || cur === undefined) return undefined;
    cur = (cur as Record<string, unknown>)[seg];
  }
  return cur;
}

/** F-D7-2：紧凑单行可独立还原出 digest 的同名字段，且两侧不矛盾 */
function assertRestorable(fid: string, idx: number, line: string, digest: Record<string, unknown>): void {
  const restored = compactLineToDigest(line);
  const cmp: [string, unknown, unknown][] = [
    ["seq", restored["seq"], digest["seq"]],
    ["new", restored["new"], digest["new"]],
    ["pending", restored["pending"], digest["pending"]],
    ["task_status", restored["task_status"], digest["task_status"]],
  ];
  for (const [k, a, b] of cmp) {
    if (a !== b) throw new Error(`[${fid}] op#${idx} text 侧还原 ${k}=${String(a)} ≠ structured ${String(b)}`);
  }
  const holdingLine = restored["holding"] as string[] | undefined;
  const holdingS = digest["holding"] as string[] | undefined;
  if ((holdingLine ?? []).join(",") !== (holdingS ?? []).join(",")) {
    throw new Error(`[${fid}] op#${idx} text 侧还原 holding=${JSON.stringify(holdingLine)} ≠ structured ${JSON.stringify(holdingS)}`);
  }
  const groupsLine = (restored["delegated_updates"] ?? {}) as Record<string, string[]>;
  const groupsS = (digest["delegated_updates"] ?? {}) as Record<string, unknown>;
  for (const [g, ids] of Object.entries(groupsLine)) {
    const sIds = groupsS[g];
    const flat = Array.isArray(sIds)
      ? sIds.map((x) => (typeof x === "string" ? x : (x as { task_id: string }).task_id)).join(",")
      : String(sIds ?? "");
    if (ids.join(",") !== flat) throw new Error(`[${fid}] op#${idx} text 侧还原 ${g}=${ids.join(",")} ≠ structured ${flat}`);
  }
}

/** F-A11-1：终态事件数（活跃段＋已封段＋归档）与台账行数恒等 */
function ledgerIdentity(wsDir: string): { events: number; ledgerRows: number } {
  const busDir = path.join(wsDir, ".agent-bus");
  let events = 0;
  const count = (rows: BusEvent[]): number => rows.filter((e) => e.kind.startsWith("task.completed") || e.kind.startsWith("task.failed") || e.kind.startsWith("task.cancelled") || e.kind.startsWith("task.expired")).length;
  events += count(readJsonl<BusEvent>(path.join(busDir, "events.jsonl")).rows);
  if (fs.existsSync(busDir)) {
    for (const f of fs.readdirSync(busDir).filter((f) => /^events-\d+\.jsonl$/.test(f))) {
      events += count(readJsonl<BusEvent>(path.join(busDir, f)).rows);
    }
    const archiveDir = path.join(busDir, "archive");
    if (fs.existsSync(archiveDir)) {
      for (const f of fs.readdirSync(archiveDir).filter((f) => f.endsWith(".jsonl.gz"))) {
        events += count(readJsonlGz<BusEvent>(path.join(archiveDir, f)).rows);
      }
    }
  }
  const ledger: LedgerRow[] = readJsonl<LedgerRow>(path.join(busDir, "ledger.jsonl")).rows;
  return { events, ledgerRows: ledger.length };
}

function sha256(s: string): string {
  return createHash("sha256").update(s, "utf8").digest("hex");
}
