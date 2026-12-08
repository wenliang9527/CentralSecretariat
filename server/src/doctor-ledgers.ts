// doctor-ledgers.ts — doctor 台账三探针的共享扫描与格式化。
// 一次读取 workspaces/events/payload-digests，同时产出一致性、不变量、运营指标，避免 --full 三倍 I/O。
import fs from "node:fs";
import path from "node:path";
import { isPayloadGcExpiredByMtime, loadPrincipals } from "./store.js";
import { payloadRefWithin } from "./bus/path-guard.js";

export interface LedgerProbe {
  name: string;
  level: "green" | "yellow" | "red";
  detail: string;
  fix?: string;
  sideEffect?: string;
  since?: string;
  lastOk?: string;
}

interface LedgerEvent {
  event_id?: string;
  seq?: number;
  ts?: string;
  kind?: string;
  task_id?: string;
  agent_id?: string;
  payload_ref?: string;
  payload_mtime_ms?: number;
}

export interface DoctorLedgerScan {
  checked: number;
  problems: string[];
  ghostRows: number;
  ghostTop: string[];
  gcExpiredMissing: number;
  dupTaskId: number;
  exTaskId: string[];
  badFinalOrder: number;
  exFinal: string[];
  dupEventId: number;
  exEvent: string[];
  missingPayload: number;
  slowClaims: number;
  expiredCount: number;
  restartCount: number;
  slowTop: string[];
  claimMs: number[];
}

function isGcExpiredPayload(e: LedgerEvent, now = Date.now()): boolean {
  if (typeof e.payload_mtime_ms === "number") return isPayloadGcExpiredByMtime(e.payload_mtime_ms, now);
  const t = typeof e.ts === "string" ? Date.parse(e.ts) : NaN;
  return Number.isFinite(t) && isPayloadGcExpiredByMtime(t, now);
}

function gcDigestEventIds(workspaceRoot: string): Set<string> {
  const ids = new Set<string>();
  try {
    const text = fs.readFileSync(path.join(workspaceRoot, ".agent-bus", "events", "payload-digests.jsonl"), "utf8");
    for (const line of text.split("\n")) {
      if (line.trim() === "") continue;
      try {
        const row = JSON.parse(line) as { event_id?: unknown };
        if (typeof row.event_id === "string" && row.event_id !== "") ids.add(row.event_id);
      } catch { /* 坏行不阻其余 */ }
    }
  } catch { /* 无摘要文件＝未发生摘要 GC 或旧版直删 */ }
  return ids;
}

export function scanDoctorLedgers(home: string): DoctorLedgerScan {
  const j = JSON.parse(fs.readFileSync(path.join(home, "workspaces.json"), "utf8")) as {
    workspaces?: { key: string; root: string }[];
  };
  const roster = new Set(loadPrincipals(home).issued.flatMap((i) => (typeof i?.agent_id === "string" ? [i.agent_id] : [])));
  const scan: DoctorLedgerScan = {
    checked: 0, problems: [], ghostRows: 0, ghostTop: [], gcExpiredMissing: 0,
    dupTaskId: 0, exTaskId: [], badFinalOrder: 0, exFinal: [], dupEventId: 0, exEvent: [], missingPayload: 0,
    slowClaims: 0, expiredCount: 0, restartCount: 0, slowTop: [], claimMs: [],
  };

  for (const w of j.workspaces ?? []) {
    let text: string;
    try {
      text = fs.readFileSync(path.join(w.root, ".agent-bus", "events.jsonl"), "utf8");
    } catch {
      scan.problems.push(`${w.key} 台账不可读`);
      continue;
    }
    scan.checked += 1;
    const gcDigestIds = gcDigestEventIds(w.root);
    const createdCount = new Map<string, number>();
    const finalSeqs = new Map<string, number[]>();
    const expiredMax = new Map<string, number>();
    const eventIdCount = new Map<string, number>();
    const createdAt = new Map<string, number>();
    const claimedAt = new Map<string, number>();

    for (const line of text.split("\n")) {
      if (line.trim() === "") continue;
      let r: LedgerEvent;
      try {
        r = JSON.parse(line) as LedgerEvent;
      } catch {
        scan.problems.push(`${w.key} 台账尾行非 JSON`);
        continue;
      }

      if (typeof r.agent_id === "string" && r.agent_id !== "" && r.agent_id !== "system" && !roster.has(r.agent_id)) {
        scan.ghostRows += 1;
        if (scan.ghostTop.length < 3) scan.ghostTop.push(`${w.key}:${r.agent_id}`);
      }

      if (typeof r.payload_ref === "string" && r.payload_ref !== "") {
        // SX-01⑤（Phase 2 线 A①）：读侧 payload_ref 与 replay 站**同一判据**（path-guard.payloadRefWithin
        // ——插件 scan.js 的 prefix 判据收敛到同一实现）。界外＝台账被外部篡改／R-A7 幽灵行的证据面：
        // 记 problem 而非静默跳过（doctor 的职责就是把这类静默变可观测）。
        const busDir = path.join(w.root, ".agent-bus");
        const refInBounds = payloadRefWithin(busDir, r.payload_ref);
        const p = path.join(busDir, String(r.payload_ref).replace(/\\/g, "/"));
        if (!refInBounds) {
          scan.problems.push(`${w.key} 外置 payload 引用越出 .agent-bus 边界（拒读）：${r.payload_ref}`);
        } else if (!fs.existsSync(p)) {
          const eventId = r.event_id ?? r.payload_ref.split(/[\\/]/).pop()?.replace(/\.json$/, "");
          const gcExpired = isGcExpiredPayload(r) || (eventId !== undefined && gcDigestIds.has(eventId));
          if (gcExpired) scan.gcExpiredMissing += 1;
          else scan.problems.push(`${w.key} 外置 payload 缺失：${r.payload_ref}`);
          if (r.payload_ref.startsWith("events") && !gcExpired) scan.missingPayload += 1;
        }
      }

      if (typeof r.event_id === "string" && r.event_id !== "") {
        eventIdCount.set(r.event_id, (eventIdCount.get(r.event_id) ?? 0) + 1);
      }
      if (typeof r.task_id === "string" && r.task_id !== "") {
        if (r.kind === "task.created") createdCount.set(r.task_id, (createdCount.get(r.task_id) ?? 0) + 1);
        if (r.kind === "task.completed" || r.kind === "task.failed" || r.kind === "task.cancelled") {
          const arr = finalSeqs.get(r.task_id) ?? [];
          if (typeof r.seq === "number") arr.push(r.seq);
          finalSeqs.set(r.task_id, arr);
        }
        if (r.kind === "task.expired" && typeof r.seq === "number") {
          expiredMax.set(r.task_id, Math.max(expiredMax.get(r.task_id) ?? -1, r.seq));
        }
      }

      const tsMs = typeof r.ts === "string" ? Date.parse(r.ts) : NaN;
      if (r.kind === "task.expired") scan.expiredCount += 1;
      if (r.kind === "bus.started") scan.restartCount += 1;
      if (typeof r.task_id !== "string" || r.task_id === "") continue;
      if (r.kind === "task.created" && Number.isFinite(tsMs) && !createdAt.has(r.task_id)) createdAt.set(r.task_id, tsMs);
      if (r.kind === "task.claimed" && Number.isFinite(tsMs) && !claimedAt.has(r.task_id)) claimedAt.set(r.task_id, tsMs);
    }

    for (const [tid, n] of createdCount) {
      if (n > 1) {
        scan.dupTaskId += 1;
        if (scan.exTaskId.length < 3) scan.exTaskId.push(tid);
      }
    }
    for (const [tid, arr] of finalSeqs) {
      const finalMax = arr.length > 0 ? Math.max(...arr) : -1;
      const expired = expiredMax.get(tid);
      if (arr.length > 1 || (expired !== undefined && expired > finalMax)) {
        scan.badFinalOrder += 1;
        if (scan.exFinal.length < 3) scan.exFinal.push(tid);
      }
    }
    for (const [eid, n] of eventIdCount) {
      if (n > 1) {
        scan.dupEventId += 1;
        if (scan.exEvent.length < 3) scan.exEvent.push(eid);
      }
    }
    for (const [tid, cAt] of claimedAt) {
      const madeAt = createdAt.get(tid);
      if (madeAt === undefined) continue;
      const gap = cAt - madeAt;
      if (gap >= 600_000) {
        scan.slowClaims += 1;
        if (scan.slowTop.length < 3) scan.slowTop.push(`${tid}(${Math.round(gap / 60000)}m)`);
      }
      scan.claimMs.push(gap);
    }
  }
  return scan;
}

function probeLedgersFromScan(scan: DoctorLedgerScan): LedgerProbe {
  const name = "台账一致性（行数＋payload 外置抽查＋外来代计数）";
  if (scan.problems.length > 0) {
    return { name, level: "red", detail: `已查 ${scan.checked} 账，问题：${scan.problems.slice(0, 4).join("；")}` };
  }
  if (scan.ghostRows > 0) {
    return {
      name, level: "yellow",
      detail: `已查 ${scan.checked} 账：外来代 ${scan.ghostRows} 行（${scan.ghostTop.join("、")}…）——agent_id 不在本机名册；增量复发＝有新写入源（典型：测试传真工作区路径），先查 acc-11③ 类用例`,
    };
  }
  return {
    name, level: "green",
    detail: `已查 ${scan.checked} 账（行数可读＋外置 payload 无新鲜缺失＋外来代 0 行${scan.gcExpiredMissing > 0 ? `；超 7 日 GC 缺失 ${scan.gcExpiredMissing} 条按设计豁免` : ""}）`,
  };
}

function probeLedgerInvariantsFromScan(scan: DoctorLedgerScan): LedgerProbe {
  const name = "台账不变量（撞号/终局序/event_id 唯一/意图件缺失）";
  const total = scan.dupTaskId + scan.badFinalOrder + scan.dupEventId + scan.missingPayload;
  if (scan.checked === 0) return { name, level: "green", detail: "无可查台账（workspaces.json 无已注册工作区）" };
  if (total === 0) {
    return { name, level: "green", detail: `已查 ${scan.checked} 账：四不变量全过（撞号 0／终局序乱 0／event_id 重复 0／意图件缺失 0）` };
  }
  return {
    name, level: "yellow",
    detail:
      `已查 ${scan.checked} 账：撞号 ${scan.dupTaskId}${scan.exTaskId.length > 0 ? `（${scan.exTaskId.join("、")}）` : ""}／` +
      `终局序乱 ${scan.badFinalOrder}${scan.exFinal.length > 0 ? `（${scan.exFinal.join("、")}）` : ""}／` +
      `event_id 重复 ${scan.dupEventId}${scan.exEvent.length > 0 ? `（${scan.exEvent.join("、")}）` : ""}／` +
      `意图件缺失 ${scan.missingPayload}——历史伤登记不阻塞，增量复发＝计数上涨（A10 治本/GC 回滚后应恒定）`,
  };
}

function probeOperationalStatsFromScan(scan: DoctorLedgerScan): LedgerProbe {
  const name = "运营指标（慢认领率/过期数/重启数）";
  if (scan.checked === 0) return { name, level: "green", detail: "无可查台账（workspaces.json 无已注册工作区）" };
  const sorted = [...scan.claimMs].sort((a, b) => a - b);
  const pick = (q: number) => {
    if (sorted.length === 0) return 0;
    const v = sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))];
    return Math.round((v ?? 0) / 60000);
  };
  const medianMin = pick(0.5);
  const p90Min = pick(0.9);
  if (scan.slowClaims === 0 && scan.expiredCount === 0 && scan.restartCount === 0) {
    return { name, level: "green", detail: `已查 ${scan.checked} 账：慢认领 0／过期 0／重启 0（认领耗时 median ${medianMin}m·p90 ${p90Min}m）` };
  }
  return {
    name, level: "yellow",
    detail:
      `已查 ${scan.checked} 账：慢认领 ${scan.slowClaims}${scan.slowTop.length > 0 ? `（${scan.slowTop.join("、")}）` : ""}（≥10min，median ${medianMin}m·p90 ${p90Min}m）／` +
      `过期 ${scan.expiredCount}／重启 ${scan.restartCount}——黄档登记不阻塞；慢认领阈值与 stall_warnings 同口径（10min）`,
  };
}

function errorProbe(name: string, e: unknown): LedgerProbe {
  return { name, level: "red", detail: `workspaces.json 不可读：${e instanceof Error ? e.message : String(e)}` };
}

export function probeLedgerSuite(home: string): [LedgerProbe, LedgerProbe, LedgerProbe] {
  try {
    const scan = scanDoctorLedgers(home);
    return [probeLedgersFromScan(scan), probeLedgerInvariantsFromScan(scan), probeOperationalStatsFromScan(scan)];
  } catch (e) {
    return [
      errorProbe("台账一致性（行数＋payload 外置抽查＋外来代计数）", e),
      errorProbe("台账不变量（撞号/终局序/event_id 唯一/意图件缺失）", e),
      errorProbe("运营指标（慢认领率/过期数/重启数）", e),
    ];
  }
}

export async function probeLedgers(home: string): Promise<LedgerProbe> {
  return probeLedgerSuite(home)[0];
}

export function probeLedgerInvariants(home: string): LedgerProbe {
  return probeLedgerSuite(home)[1];
}

export function probeOperationalStats(home: string): LedgerProbe {
  return probeLedgerSuite(home)[2];
}
